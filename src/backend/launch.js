"use strict";

const fs = require("fs");
const crypto = require("crypto");
const path = require("path");
const { spawnSync } = require("child_process");
const { Client } = require("minecraft-launcher-core");
const settingsStore = require("./settings");
const packManager = require("./packManager");
const remotePack = require("./remotePack");
const curseforgePack = require("./curseforgePack");
const neoforge = require("./neoforge");
const fabric = require("./fabric");
const userMods = require("./userMods");
const endpoint = require("./endpoint");
const javaManager = require("./javaManager");
const serverList = require("./serverList");
const configStore = require("./config");
const paths = require("./paths");

/** Numéro de version majeur d'un exécutable Java (0 si introuvable/illisible). */
function javaMajorVersion(exe) {
  try {
    // `java -version` écrit sur stderr. (javaw n'écrit rien -> on sonde via java.)
    const r = spawnSync(exe, ["-version"], { timeout: 8000, encoding: "utf8", windowsHide: true });
    if (r.error) return 0;
    const text = (r.stdout || "") + (r.stderr || "");
    const m = text.match(/version "(\d+)(?:\.(\d+))?/);
    if (!m) return 0;
    let major = parseInt(m[1], 10);
    if (major === 1 && m[2]) major = parseInt(m[2], 10); // 1.8 -> 8
    return major || 0;
  } catch {
    return 0;
  }
}

/** Pour SONDER la version, utilise java.exe (console) plutôt que javaw.exe (muet). */
function probeExe(javaw) {
  if (process.platform !== "win32") return javaw;
  if (javaw === "javaw.exe" || javaw === "javaw") return "java";
  if (/javaw\.exe$/i.test(javaw)) {
    const j = javaw.replace(/javaw\.exe$/i, "java.exe");
    return fs.existsSync(j) ? j : javaw;
  }
  return javaw;
}

/** Liste ordonnée des candidats javaw.exe (Windows) / java (autres). */
function javaCandidates(userPath) {
  const win = process.platform === "win32";
  const exe = win ? "javaw.exe" : "java";
  const out = [];
  const add = (p) => p && out.push(p);

  const set = (userPath || "").trim();
  if (set) {
    try {
      if (fs.statSync(set).isDirectory()) add(path.join(set, "bin", exe));
      else add(win ? set.replace(/java\.exe$/i, "javaw.exe") : set);
    } catch {
      add(set);
    }
  }
  if (process.env.JAVA_HOME) add(path.join(process.env.JAVA_HOME, "bin", exe));

  if (win) {
    const roots = [
      "C:\\Program Files\\Eclipse Adoptium",
      "C:\\Program Files\\Eclipse Foundation",
      "C:\\Program Files\\Java",
      "C:\\Program Files\\Microsoft",
      "C:\\Program Files\\Zulu",
      "C:\\Program Files\\Amazon Corretto",
      "C:\\Program Files\\BellSoft",
      "C:\\Program Files\\Semeru",
    ];
    for (const root of roots) {
      let dirs = [];
      try {
        dirs = fs.readdirSync(root);
      } catch {}
      for (const d of dirs) add(path.join(root, d, "bin", "javaw.exe"));
    }
  }
  add(exe); // PATH en dernier recours
  return [...new Set(out)];
}

/**
 * Trouve un Java SYSTÈME dont la version majeure correspond EXACTEMENT à `major`,
 * ou null (on téléchargera alors un Java géré). Le major doit être exact : une
 * version plus récente casse le chargement des mods (ex. NeoForge 21.1.x n'accepte
 * pas Java 22+, ce qui provoque des crashs d'initialisation). Un Java système
 * trop récent est donc ignoré au profit du Java géré à la bonne version.
 */
function findSystemJava(major, userPath) {
  for (const cand of javaCandidates(userPath)) {
    if (javaMajorVersion(probeExe(cand)) === major) return cand;
  }
  return null;
}

/**
 * Version majeure de Java requise par le modpack. Minecraft 1.20.5+ / 1.21+
 * exige Java 21 ; les versions antérieures tournent en Java 17. Peut être forcée
 * via config.minecraft.javaMajor.
 */
function requiredJavaMajor(mc) {
  if (mc && mc.javaMajor) return mc.javaMajor | 0;
  const parts = String((mc && mc.version) || "1.20.1").split(".").map((n) => parseInt(n, 10) || 0);
  const minor = parts[1] || 0;
  const patch = parts[2] || 0;
  if (minor > 20) return 21;
  if (minor === 20 && patch >= 5) return 21;
  return 17;
}

/**
 * Logo du serveur (PNG 64x64 en base64) pour l'entrée du menu multijoueur, à
 * partir du logo du thème. Renvoie "" si indisponible (jamais bloquant).
 */
function serverIconBase64(config) {
  try {
    const { nativeImage } = require("electron");
    const t = config.theme || {};
    const rel = t.serverIcon || t.logo || "assets/logo.png";
    const img = nativeImage.createFromPath(path.join(paths.themeDir, rel));
    if (img.isEmpty()) return "";
    return img.resize({ width: 64, height: 64, quality: "best" }).toPNG().toString("base64");
  } catch {
    return "";
  }
}

/** Normalise les événements de progression MCLC (download-status n'a pas 'task'). */
function normProgress(p) {
  if (p && p.task === undefined && p.current !== undefined) {
    return { type: p.type, task: p.current, total: p.total };
  }
  return p;
}

/**
 * Lancement de Minecraft Forge 1.20.1 via minecraft-launcher-core.
 *
 * @param {object} token    token Minecraft msmc (expose .mclc())
 * @param {object} config   config/launcher.json chargée
 * @param {(e:{type:string,payload:any})=>void} emit  callback d'événements UI
 * @param {object} [options] { directConnect:boolean }
 */
async function launchGame(token, config, emit, options = {}) {
  const settings = settingsStore.load();
  const gameDir =
    settings.gameDir && settings.gameDir.trim() ? settings.gameDir : paths.defaultGameDir;

  // 0) Java : version majeure requise par le modpack (17 pour 1.20.1, 21 pour
  //    1.21.1). On cherche un Java système compatible ; sinon on télécharge un
  //    Java géré (une seule fois) pour ne dépendre d'aucune install côté joueur.
  const mc = config.minecraft || {};
  const javaMajor = requiredJavaMajor(mc);
  emit({ type: "status", payload: "Vérification de Java…" });
  let javaExe = findSystemJava(javaMajor, settings.javaPath);
  if (!javaExe) {
    emit({ type: "log", payload: `Aucun Java ${javaMajor} système : utilisation du Java géré par le launcher.` });
    javaExe = await javaManager.ensureJava(javaMajor, emit);
  }
  emit({ type: "log", payload: `Java ${javaMajor} : ${javaExe}` });

  // 1) Synchronise le modpack.
  //    CurseForge (proxy serveur) prioritaire -> serveur de pack -> local.
  const remoteCfg = config.remote || {};
  const cfCfg = config.curseforge || {};
  const remoteUrl =
    remoteCfg.url && remoteCfg.url.trim() ? remoteCfg.url.trim() : endpoint.remoteUrl();
  try {
    const off = userMods.reconcileTarget(mc.version, mc.loader);
    if (off.length) emit({ type: "log", payload: `Nouvelle version du jeu : ${off.length} mod(s) perso désactivé(s) (${off.join(", ")}).` });
  } catch {}
  const userModNames = new Set(userMods.enabledFileNames());

  let synced = false;

  if (cfCfg.enabled && remoteUrl) {
    const r = await curseforgePack.sync(gameDir, { baseUrl: remoteUrl, userModFileNames: userModNames }, emit);
    if (r.ok) {
      synced = true;
      emit({
        type: "log",
        payload:
          `Modpack CurseForge synchronisé : ${r.downloaded} téléchargé(s), ${r.removed} supprimé(s)` +
          (r.fallback ? `, ${r.fallback} via serveur de pack` : ""),
      });
    } else {
      emit({ type: "log", payload: `CurseForge indisponible (${r.reason}) : bascule sur le serveur de pack.` });
    }
  }

  if (!synced && remoteCfg.enabled && remoteUrl) {
    const r = await remotePack.sync(gameDir, { url: remoteUrl, userModFileNames: userModNames }, emit);
    if (r.ok) {
      synced = true;
      emit({
        type: "log",
        payload: `Modpack v${r.packVersion} : ${r.downloaded} téléchargé(s), ${r.removed} supprimé(s)`,
      });
    } else {
      emit({ type: "log", payload: `Serveur de modpack injoignable (${r.reason}).` });
    }
  }

  if (!synced) {
    emit({ type: "status", payload: "Préparation du modpack local…" });
    const local = await packManager.sync(gameDir, emit);
    emit({ type: "log", payload: `Modpack local v${local.packVersion}` });
  }

  // 1ter) Fusionne les mods perso du joueur (jamais supprimés par la synchro).
  try {
    const n = await userMods.applyTo(gameDir);
    if (n) emit({ type: "log", payload: `${n} mod(s) perso ajouté(s).` });
  } catch (e) {
    emit({ type: "log", payload: "Mods perso ignorés : " + (e.message || e) });
  }

  // 1bis) Pré-inscrit les serveurs RE:CRAFT à la liste multijoueur (en tête, dans
  // l'ordre), sans écraser ceux du joueur. Idempotent -> rejoué à chaque lancement.
  try {
    const servers = configStore.serversOf(config);
    if (servers.length) {
      const icon = serverIconBase64(config);
      const aliases = Array.isArray(config.serverAliases) ? config.serverAliases : [];
      const r = serverList.ensureServers(gameDir, servers, { aliases, icon });
      if (r.changed) {
        emit({ type: "log", payload: `Serveurs multijoueur à jour : ${servers.map((s) => s.address).join(", ")}` });
      }
    }
  } catch (e) {
    emit({ type: "log", payload: "Inscription des serveurs multijoueur ignorée : " + (e.message || e) });
  }

  // 2) Prépare le loader : Forge (géré par MCLC) ou NeoForge (installé via son
  //    installateur officiel, puis lancé en version custom).
  let forgeInstaller = null;   // -> opts.forge (Forge uniquement)
  let neoforgeSetup = null;    // -> { versionId, minecraftJar, customArgs } (NeoForge)
  let fabricSetup = null;      // -> { versionId } (Fabric)

  if (mc.loader === "fabric") {
    fabricSetup = await fabric.prepare(
      gameDir,
      { mcVersion: mc.version || "1.20.1", loaderVersion: mc.fabricLoader },
      emit
    );
  } else if (mc.loader === "neoforge") {
    const installer = packManager.resolveForgeInstaller(mc.neoforgeInstaller, gameDir);
    if (!installer) {
      throw new Error(
        "Installateur NeoForge introuvable. Si c'est la première installation, " +
          "vérifie ta connexion et réessaie."
      );
    }
    const versionId = mc.loaderVersionId || "neoforge-" + (mc.neoforgeVersion || "");
    neoforgeSetup = await neoforge.prepare(
      gameDir,
      { installerPath: installer, javaExe, versionId, mcVersion: mc.version || "1.21.1" },
      emit
    );
  } else if (mc.loader === "forge") {
    forgeInstaller = packManager.resolveForgeInstaller(mc.forgeInstaller, gameDir);
    if (!forgeInstaller) {
      throw new Error(
        "Installateur Forge introuvable. Si c'est la première installation, " +
          "vérifie ta connexion : le serveur de modpack doit être joignable pour " +
          "télécharger Forge et les mods. Réessaie."
      );
    }
    // MCLC caches the Forge profile per Minecraft version and never checks it
    // against the installer, so a season switch would keep the old Forge build.
    const wanted = (path.basename(forgeInstaller).match(/forge-([\d.]+-[\d.]+)-installer/) || [])[1];
    const cached = path.join(gameDir, "forge", mc.version || "1.20.1", "version.json");
    try {
      const id = JSON.parse(fs.readFileSync(cached, "utf-8")).id || "";
      if (wanted && !id.endsWith(wanted.split("-")[1])) {
        fs.rmSync(cached, { force: true });
        emit({ type: "log", payload: `Profil Forge ${id} obsolète, réinstallation de Forge ${wanted}.` });
      }
    } catch {
      /* no cached profile yet */
    }
    // MCLC only checks that a library file exists, so a truncated or blocked
    // download (antivirus, network cut) is never repaired and Forge fails with
    // ClassNotFoundException. Invalid downloadable libraries are deleted here so
    // MCLC fetches them again.
    try {
      const profile = JSON.parse(fs.readFileSync(cached, "utf-8"));
      let bad = 0;
      for (const lib of profile.libraries || []) {
        const a = lib.downloads && lib.downloads.artifact;
        if (!a || !a.url || !a.path || !a.sha1) continue;
        const file = path.join(gameDir, "libraries", a.path);
        let ok = false;
        try {
          const buf = fs.readFileSync(file);
          ok = (!a.size || buf.length === a.size) &&
            crypto.createHash("sha1").update(buf).digest("hex") === a.sha1;
        } catch {
          continue; // missing: MCLC downloads it anyway
        }
        if (!ok) {
          fs.rmSync(file, { force: true });
          bad += 1;
        }
      }
      if (bad) emit({ type: "log", payload: `${bad} librairie(s) Forge corrompue(s), nouveau téléchargement.` });
    } catch {
      /* no cached profile yet */
    }
  }

  // 3) Clamp mémoire : ramMin ne doit jamais dépasser ramMax (sinon la JVM refuse).
  const ramMax = Math.max(512, settings.ramMaxMb | 0);
  const ramMin = Math.min(Math.max(512, settings.ramMinMb | 0), ramMax);

  const jvmArgs = (settings.jvmArgs || "").split(/\s+/).filter(Boolean);

  const opts = {
    authorization: token.mclc(),
    root: gameDir,
    version: { number: mc.version || "1.20.1", type: "release" },
    memory: { max: `${ramMax}M`, min: `${ramMin}M` },
    javaPath: javaExe,
    window: {
      width: settings.width,
      height: settings.height,
      fullscreen: !!settings.fullscreen,
    },
    overrides: { maxSockets: 4 },
  };

  // Loader : Forge (opts.forge géré par MCLC) ou NeoForge (version custom + les
  // arguments JVM du profil, que MCLC n'injecte pas pour une version custom).
  let loaderCustomArgs = [];
  if (fabricSetup) {
    opts.version.custom = fabricSetup.versionId;
  } else if (neoforgeSetup) {
    opts.version.custom = neoforgeSetup.versionId;
    opts.overrides.minecraftJar = neoforgeSetup.minecraftJar;
    loaderCustomArgs = neoforgeSetup.customArgs || [];
  } else if (forgeInstaller) {
    opts.forge = forgeInstaller;
  }

  // customArgs = arguments JVM du loader (NeoForge) puis ceux du joueur.
  const allCustomArgs = [...loaderCustomArgs, ...jvmArgs];
  if (allCustomArgs.length) opts.customArgs = allCustomArgs;

  // Connexion directe au serveur choisi (Minecraft 1.20+ : --quickPlayMultiplayer).
  // options.serverAddress = serveur sélectionné ; sinon 1er serveur si directConnect.
  const servers = configStore.serversOf(config);
  const directAddr = options.serverAddress
    ? String(options.serverAddress).trim()
    : options.directConnect && servers[0]
    ? servers[0].address
    : "";
  if (directAddr) {
    opts.customLaunchArgs = ["--quickPlayMultiplayer", directAddr];
    emit({ type: "log", payload: `Connexion directe au serveur : ${directAddr}` });
  }

  // 4) Lance et relaie les événements.
  const launcher = new Client();
  let lastDebug = "";

  // Masque les secrets (jeton d'accès Minecraft, session) qui apparaissent dans
  // la ligne de commande émise par MCLC : un joueur qui copie/screenshote ses
  // logs pour du support ne doit jamais exposer son jeton de session.
  const redactSecrets = (s) =>
    String(s)
      .replace(/(--accessToken|--session|--clientId|--xuid|--uuid)\s+\S+/gi, "$1 ***")
      .replace(/(access_?token|session_?token)["'=:\s]+[A-Za-z0-9._-]{12,}/gi, "$1 ***");

  launcher.on("debug", (m) => {
    const s = redactSecrets(m);
    if (/Failed to start|Couldn't start|Error|Exception|not found/i.test(s)) lastDebug = s;
    emit({ type: "log", payload: s });
  });
  launcher.on("data", (m) => emit({ type: "log", payload: redactSecrets(m) }));
  // Barre de progression : UNIQUEMENT 'progress' (compteur de fichiers, monotone).
  // On IGNORE 'download-status' (octets du fichier en cours) qui ferait repartir
  // la barre de 0 à 100% à CHAQUE petit fichier -> effet "monte et descend".
  launcher.on("progress", (p) => emit({ type: "progress", payload: normProgress(p) }));
  launcher.on("arguments", () => emit({ type: "status", payload: "Démarrage du jeu…" }));
  launcher.on("close", (code) => emit({ type: "close", payload: code }));

  emit({ type: "status", payload: "Préparation de Minecraft / Forge…" });

  // MCLC.launch() ne rejette jamais : il renvoie le process enfant, ou null en échec
  // (en n'émettant la vraie cause qu'en 'debug' -> capturée dans lastDebug).
  const child = await launcher.launch(opts);
  if (!child) {
    throw new Error(
      "Échec du démarrage du jeu" +
        (lastDebug ? ". Détail : " + lastDebug : ". Consulte les logs ci-dessous.")
    );
  }

  // Échec de spawn tardif (binaire Java injoignable) -> remonté au renderer.
  if (typeof child.on === "function") {
    child.on("error", (e) =>
      emit({ type: "error", payload: "Échec du processus Java : " + (e && e.message ? e.message : e) })
    );
  }

  emit({ type: "launched", payload: true });
  return launcher;
}

module.exports = { launchGame };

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
const paths = require("./paths");
const remoteConfig = require("./remoteConfig");
const preflight = require("./preflight");
const seasons = require("./seasons");
const { redactSecrets } = require("./redact");
const { LauncherError, classify, describe } = require("./errors");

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
 * Game folder of the active season (each season has its own folder). Without
 * a config, the folder chosen in the settings or the default instance folder.
 */
function gameDirOf(settings, config) {
  if (config) return seasons.gameDirOf(seasons.active(config, settings), settings);
  return settings.gameDir && settings.gameDir.trim() ? settings.gameDir : paths.defaultGameDir;
}

/**
 * Everything the launch needs for the active season: the config with the
 * season's minecraft block and pack host, its game folder and its personal
 * mods folder.
 */
function seasonContext(rawConfig, settings) {
  const { config, entry } = seasons.effectiveConfig(rawConfig, settings);
  return {
    config,
    entry,
    gameDir: seasons.gameDirOf(entry, settings),
    userModsDir: seasons.userModsDirOf(entry),
  };
}

/**
 * Download hosts probed before a first install: Mojang always, then the host
 * of the season's loader (a NeoForge season must not fail on the Forge maven).
 */
function cdnUrlsFor(mc, rc) {
  const base = Array.isArray(rc.cdnCheckUrls) ? rc.cdnCheckUrls : [];
  const isForgeHost = (u) => /minecraftforge\.net/i.test(String(u));
  const isNeoHost = (u) => /neoforged\.net/i.test(String(u));
  const urls = base.filter((u) => (mc.loader === "forge" ? !isNeoHost(u) : !isForgeHost(u) && !isNeoHost(u)));
  if (mc.loader === "neoforge") {
    urls.push("https://maven.neoforged.net/releases/net/neoforged/neoforge/maven-metadata.xml");
  }
  return urls;
}

function remoteUrlOf(config) {
  const remoteCfg = config.remote || {};
  return remoteCfg.url && remoteCfg.url.trim() ? remoteCfg.url.trim() : endpoint.remoteUrl();
}

/** Wraps any error into a LauncherError, keeping an existing code. */
function asLauncherError(e, fallback) {
  if (e instanceof LauncherError) return e;
  return new LauncherError(classify(e, fallback), (e && e.message) || String(e));
}

/**
 * Java of the exact major version the pack needs. A system Java is preferred,
 * otherwise a managed Java is downloaded once.
 * @param {boolean} [repair] probe the managed Java and reinstall it if broken
 * @returns {Promise<{exe:string, fixed:boolean}>}
 */
async function prepareJava(mc, settings, emit, repair = false) {
  const javaMajor = requiredJavaMajor(mc);
  emit({ type: "status", payload: "Vérification de Java…" });
  try {
    const system = findSystemJava(javaMajor, settings.javaPath);
    if (system) {
      emit({ type: "log", payload: `Java ${javaMajor} : ${system}` });
      return { exe: system, fixed: false };
    }
    if ((settings.javaPath || "").trim()) {
      emit({ type: "log", payload: `Le Java choisi dans les paramètres n'est pas un Java ${javaMajor}, il est ignoré.` });
    }
    let fixed = false;
    const managed = javaManager.existingManagedJava(javaMajor);
    if (repair && managed && javaMajorVersion(probeExe(managed)) !== javaMajor) {
      emit({ type: "log", payload: `Java géré ${javaMajor} défectueux, réinstallation.` });
      await javaManager.reinstallJava(javaMajor, emit);
      fixed = true;
    }
    if (!managed) {
      emit({ type: "log", payload: `Aucun Java ${javaMajor} système : utilisation du Java géré par le launcher.` });
    }
    const exe = await javaManager.ensureJava(javaMajor, emit);
    emit({ type: "log", payload: `Java ${javaMajor} : ${exe}` });
    return { exe, fixed };
  } catch (e) {
    throw asLauncherError(e, "E-JAVA");
  }
}

/**
 * Pre-flight run before an install or an update: disk space, memory and the
 * Minecraft and Forge download hosts (only when the game itself is missing).
 */
async function runPreflight(gameDir, mc, settings, manifest, emit) {
  const rc = remoteConfig.get();
  emit({ type: "status", payload: "Vérifications avant installation…" });
  preflight.checkDisk(gameDir, manifest ? remotePack.packBytes(manifest) : null, rc);
  preflight.checkRam(settings, rc);
  const mcVersion = mc.version || "1.20.1";
  const clientJar = path.join(gameDir, "versions", mcVersion, mcVersion + ".jar");
  const forgeProfile = path.join(gameDir, "forge", mcVersion, "version.json");
  const neoProfile = mc.loader === "neoforge" && mc.loaderVersionId
    ? path.join(gameDir, "versions", mc.loaderVersionId, mc.loaderVersionId + ".json")
    : null;
  if (
    !fs.existsSync(clientJar) ||
    (mc.loader === "forge" && !fs.existsSync(forgeProfile)) ||
    (neoProfile && !fs.existsSync(neoProfile))
  ) {
    await preflight.checkCdn(cdnUrlsFor(mc, rc));
  }
}

/**
 * Pack synchronisation. With a remote pack host configured there is no silent
 * fallback: if the host cannot be reached, the installed pack is only started
 * when it matches the last version the host announced.
 * @returns {Promise<{packVersion:string|null, offline:boolean, downloaded:number, removed:number, checked:number}>}
 */
async function syncPack(gameDir, config, settings, emit, repair = false, userModsDir = null) {
  const mc = config.minecraft || {};
  const remoteCfg = config.remote || {};
  const cfCfg = config.curseforge || {};
  const remoteUrl = remoteUrlOf(config);
  const userModNames = new Set(userMods.enabledFileNames(userModsDir));

  if (!repair && cfCfg.enabled && remoteUrl) {
    const r = await curseforgePack.sync(gameDir, { baseUrl: remoteUrl, userModFileNames: userModNames }, emit);
    if (r.ok) {
      emit({
        type: "log",
        payload:
          `Modpack CurseForge synchronisé : ${r.downloaded} téléchargé(s), ${r.removed} supprimé(s)` +
          (r.fallback ? `, ${r.fallback} via serveur de pack` : ""),
      });
      return { packVersion: null, offline: false, downloaded: r.downloaded, removed: r.removed, checked: 0 };
    }
    emit({ type: "log", payload: `CurseForge indisponible (${r.reason}), bascule sur le serveur de pack.` });
  }

  if (remoteCfg.enabled && remoteUrl) {
    emit({ type: "status", payload: "Vérification des mises à jour…" });
    let manifest;
    try {
      manifest = await remotePack.fetchManifest(remoteUrl);
    } catch (e) {
      const err = asLauncherError(e, "E-NET-PACK");
      emit({ type: "log", payload: `Serveur de modpack injoignable (${err.detail || err.message}).` });
      const off = await remotePack.offlineStatus(gameDir, remoteUrl);
      if (repair || !off.ok) {
        if (off.installed && off.expected && off.installed !== off.expected) {
          emit({ type: "log", payload: `Modpack installé v${off.installed}, version attendue v${off.expected}. Lancement refusé.` });
        }
        throw err;
      }
      emit({ type: "log", payload: `Lancement hors ligne avec le modpack v${off.installed}, identique à la dernière version publiée.` });
      emit({ type: "track", payload: { e: "sync_fail", c: err.code } });
      return { packVersion: off.installed, offline: true, downloaded: 0, removed: 0, checked: 0 };
    }

    const marker = await remotePack.readMarker(gameDir);
    if (repair || marker.packVersion !== manifest.packVersion) {
      try {
        await runPreflight(gameDir, mc, settings, manifest, emit);
      } catch (e) {
        const err = asLauncherError(e, "E-NET-CDN");
        err.preflight = true;
        throw err;
      }
    }
    try {
      const r = await remotePack.sync(
        gameDir,
        { url: remoteUrl, manifest, repair, userModFileNames: userModNames },
        emit
      );
      emit({
        type: "log",
        payload: `Modpack v${r.packVersion} : ${r.downloaded} téléchargé(s), ${r.removed} supprimé(s)`,
      });
      emit({ type: "track", payload: { e: "sync_ok" } });
      return { packVersion: r.packVersion, offline: false, downloaded: r.downloaded, removed: r.removed, checked: r.checked };
    } catch (e) {
      throw asLauncherError(e, "E-NET-PACK");
    }
  }

  // No pack host configured (development build): embedded pack only.
  emit({ type: "status", payload: "Préparation du modpack local…" });
  const local = await packManager.sync(gameDir, emit);
  emit({ type: "log", payload: `Modpack local v${local.packVersion}` });
  return { packVersion: local.packVersion, offline: false, downloaded: 0, removed: 0, checked: 0 };
}

/**
 * Forge profile and libraries. MCLC caches the Forge profile per Minecraft
 * version and never checks it against the installer, and only checks that a
 * library file exists, so a truncated or blocked download (antivirus, network
 * cut) is never repaired and Forge fails with ClassNotFoundException.
 * Invalid libraries are deleted (MCLC fetches them again) or, in repair mode,
 * downloaded again right away.
 * @returns {Promise<number>} number of libraries found corrupt or missing
 */
async function checkForgeFiles(gameDir, mc, forgeInstaller, emit, redownload = false) {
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
  let profile;
  try {
    profile = JSON.parse(fs.readFileSync(cached, "utf-8"));
  } catch {
    return 0; // no cached profile yet
  }
  let bad = 0;
  for (const lib of profile.libraries || []) {
    const a = lib.downloads && lib.downloads.artifact;
    if (!a || !a.url || !a.path || !a.sha1) continue;
    const file = path.join(gameDir, "libraries", a.path);
    let ok = false;
    let missing = false;
    try {
      const buf = fs.readFileSync(file);
      ok = (!a.size || buf.length === a.size) &&
        crypto.createHash("sha1").update(buf).digest("hex") === a.sha1;
    } catch {
      missing = true;
    }
    if (ok || (missing && !redownload)) continue; // missing: MCLC downloads it anyway
    fs.rmSync(file, { force: true });
    bad += 1;
    if (!redownload) continue;
    try {
      const res = await fetch(a.url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      if (crypto.createHash("sha1").update(buf).digest("hex") !== a.sha1) throw new Error("empreinte invalide");
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, buf);
    } catch (e) {
      emit({ type: "log", payload: `Librairie ${a.path} non récupérée (${e.message}), elle sera retéléchargée au lancement.` });
    }
  }
  if (bad) emit({ type: "log", payload: `${bad} librairie(s) Forge manquante(s) ou corrompue(s), nouveau téléchargement.` });
  return bad;
}

/**
 * Multiplayer list: open servers of the season (else of the remote config),
 * closed ones removed.
 */
function writeServerList(gameDir, config, emit, entry = null) {
  try {
    const { open, closed } = seasons.serverListsOf(entry);
    const icon = open.length ? serverIconBase64(config) : "";
    const aliases = [...(Array.isArray(config.serverAliases) ? config.serverAliases : []), ...closed];
    const r = serverList.ensureServers(gameDir, open, { aliases, icon });
    if (r.changed) {
      emit({ type: "log", payload: `Serveurs multijoueur à jour : ${open.map((s) => s.address).join(", ") || "aucun"}` });
    }
  } catch (e) {
    emit({ type: "log", payload: "Inscription des serveurs multijoueur ignorée : " + (e.message || e) });
  }
}

/**
 * Lancement de Minecraft Forge 1.20.1 via minecraft-launcher-core.
 *
 * @param {object} token    token Minecraft msmc (expose .mclc())
 * @param {object} config   config/launcher.json chargée
 * @param {(e:{type:string,payload:any})=>void} emit  callback d'événements UI
 * @param {object} [options] { directConnect:boolean, serverAddress:string }
 * @throws {LauncherError}
 */
async function launchGame(token, rawConfig, emit, options = {}) {
  const settings = settingsStore.load();
  const { config, entry, gameDir, userModsDir } = seasonContext(rawConfig, settings);
  const mc = config.minecraft || {};
  if (entry) {
    emit({
      type: "log",
      payload: `Saison ${entry.n} (${entry.name || entry.id}) : Minecraft ${mc.version}, ${seasons.loaderLabel(mc)}, Java ${requiredJavaMajor(mc)}, dossier ${gameDir}`,
    });
  }

  try {
    const off = userMods.reconcileTarget(mc.version, mc.loader, userModsDir);
    if (off.length) emit({ type: "log", payload: `Nouvelle version du jeu : ${off.length} mod(s) perso désactivé(s) (${off.join(", ")}).` });
  } catch {}

  // 1) Pack first: an unreachable host or a failed pre-flight stops here,
  //    before anything (Java included) is downloaded.
  await syncPack(gameDir, config, settings, emit, false, userModsDir);

  // 2) Java of the exact major version the pack needs.
  const javaExe = (await prepareJava(mc, settings, emit)).exe;

  // 2bis) Player mods are merged in (never deleted by the sync).
  try {
    const n = await userMods.applyTo(gameDir, userModsDir);
    if (n) emit({ type: "log", payload: `${n} mod(s) perso ajouté(s).` });
  } catch (e) {
    emit({ type: "log", payload: "Mods perso ignorés : " + (e.message || e) });
  }

  // 2ter) Recraft servers at the top of the multiplayer list.
  writeServerList(gameDir, config, emit, entry);

  // 3) Loader: Forge (handled by MCLC), NeoForge (official installer then a
  //    custom version) or Fabric.
  let forgeInstaller = null;   // -> opts.forge (Forge uniquement)
  let neoforgeSetup = null;    // -> { versionId, minecraftJar, customArgs } (NeoForge)
  let fabricSetup = null;      // -> { versionId } (Fabric)

  try {
    if (mc.loader === "fabric") {
      fabricSetup = await fabric.prepare(
        gameDir,
        { mcVersion: mc.version || "1.20.1", loaderVersion: mc.fabricLoader },
        emit
      );
    } else if (mc.loader === "neoforge") {
      const installer = packManager.resolveForgeInstaller(mc.neoforgeInstaller, gameDir);
      if (!installer) throw new LauncherError("E-LOADER", "installateur NeoForge introuvable");
      const versionId = mc.loaderVersionId || "neoforge-" + (mc.neoforgeVersion || "");
      neoforgeSetup = await neoforge.prepare(
        gameDir,
        { installerPath: installer, javaExe, versionId, mcVersion: mc.version || "1.21.1" },
        emit
      );
    } else if (mc.loader === "forge") {
      forgeInstaller = packManager.resolveForgeInstaller(mc.forgeInstaller, gameDir);
      if (!forgeInstaller) throw new LauncherError("E-LOADER", "installateur Forge introuvable");
      await checkForgeFiles(gameDir, mc, forgeInstaller, emit);
    }
  } catch (e) {
    throw asLauncherError(e, "E-LOADER");
  }

  // 4) Clamp mémoire : ramMin ne doit jamais dépasser ramMax (sinon la JVM refuse).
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

  // Direct connect (Minecraft 1.20+ --quickPlayMultiplayer): the chosen server,
  // otherwise the join host from the remote config.
  const directAddr = options.serverAddress
    ? String(options.serverAddress).trim()
    : options.directConnect
    ? seasons.joinHostOf(entry)
    : "";
  if (directAddr) {
    opts.customLaunchArgs = ["--quickPlayMultiplayer", directAddr];
    emit({ type: "log", payload: `Connexion directe au serveur : ${directAddr}` });
  }

  // 5) Lance et relaie les événements.
  const launcher = new Client();
  let lastDebug = "";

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
    const net = /fetch failed|ENOTFOUND|ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang up/i.test(lastDebug);
    throw new LauncherError(net ? "E-NET-CDN" : classify(lastDebug, "E-LOADER"), lastDebug || "échec de MCLC");
  }

  // Échec de spawn tardif (binaire Java injoignable) -> remonté au renderer.
  if (typeof child.on === "function") {
    child.on("error", (e) =>
      emit({ type: "error", payload: describe("E-JAVA", e && e.message ? e.message : String(e)) })
    );
  }

  emit({ type: "launched", payload: true });
  return launcher;
}

/**
 * Repair: re-verifies every managed pack file against the manifest hashes,
 * downloads missing or corrupt ones, re-checks Forge libraries and Java.
 * Needs the pack host.
 * @returns {Promise<{javaFixed:boolean, checked:number, downloaded:number, removed:number, libsFixed:number}>}
 * @throws {LauncherError}
 */
async function repairInstall(rawConfig, emit) {
  const settings = settingsStore.load();
  const { config, entry, gameDir, userModsDir } = seasonContext(rawConfig, settings);
  const mc = config.minecraft || {};

  const pack = await syncPack(gameDir, config, settings, emit, true, userModsDir);
  const java = await prepareJava(mc, settings, emit, true);

  let libsFixed = 0;
  if (mc.loader === "forge") {
    emit({ type: "status", payload: "Vérification des librairies Forge…" });
    const installer = packManager.resolveForgeInstaller(mc.forgeInstaller, gameDir);
    if (!installer) throw new LauncherError("E-LOADER", "installateur Forge introuvable");
    try {
      libsFixed = await checkForgeFiles(gameDir, mc, installer, emit, true);
    } catch (e) {
      throw asLauncherError(e, "E-LOADER");
    }
  }
  writeServerList(gameDir, config, emit, entry);
  return {
    javaFixed: java.fixed,
    checked: pack.checked,
    downloaded: pack.downloaded,
    removed: pack.removed,
    libsFixed,
  };
}

module.exports = { launchGame, repairInstall, gameDirOf, seasonContext, cdnUrlsFor, requiredJavaMajor };

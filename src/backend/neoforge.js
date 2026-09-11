"use strict";

/**
 * Installation et préparation du lancement NeoForge (Minecraft 1.20.5+/1.21+).
 *
 * minecraft-launcher-core (MCLC) ne gère que Forge, pas NeoForge : son chemin
 * "forge" cible en dur les artefacts net.minecraftforge. On procède donc comme
 * le launcher officiel :
 *
 *   1) On lance l'installateur NeoForge officiel en mode client (--installClient)
 *      une seule fois : il télécharge le client vanilla, exécute les "processors"
 *      (patch du client, mappings…) et écrit versions/<id>/<id>.json.
 *   2) On lance ensuite cette version via le mode "custom" de MCLC, en lui
 *      fournissant NOUS-MÊMES les arguments JVM du JSON NeoForge (module-path,
 *      --add-modules/opens/exports, -DignoreList…) que MCLC n'injecte pas pour
 *      une version custom. Les processors ayant déjà tourné, ForgeWrapper est
 *      inutile : BootstrapLauncher est lancé directement.
 *
 * Le jar vanilla est posé à versions/<mc>/<mc>.jar : MCLC le met sur le
 * classpath sous ce nom, ce qui correspond à `-DignoreList=...,<mc>.jar` (sinon
 * le client vanilla serait chargé en double comme module -> crash).
 */

const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");
const crypto = require("crypto");
const { spawn } = require("child_process");

/** SHA-1 d'un fichier (empreinte pour vérifier l'intégrité d'un jar). */
function sha1File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash("sha1");
    const s = fs.createReadStream(file);
    s.on("error", reject);
    s.on("data", (d) => h.update(d));
    s.on("end", () => resolve(h.digest("hex")));
  });
}

/** javaw.exe -> java.exe (Windows) pour récupérer la sortie console de l'installateur. */
function consoleJava(javaExe) {
  if (process.platform !== "win32") return javaExe;
  if (/javaw\.exe$/i.test(javaExe)) {
    const j = javaExe.replace(/javaw\.exe$/i, "java.exe");
    return fs.existsSync(j) ? j : javaExe;
  }
  return javaExe;
}

function run(cmd, args, emit) {
  return new Promise((resolve) => {
    let out = "";
    let child;
    try {
      child = spawn(cmd, args, { windowsHide: true });
    } catch (e) {
      return resolve({ code: -1, out: String(e && e.message ? e.message : e) });
    }
    const onData = (d) => {
      const s = d.toString();
      out += s;
      // Ne relaie que les lignes utiles (évite de noyer le log avec la liste des classes).
      for (const line of s.split(/\r?\n/)) {
        if (/error|exception|fail|invalid|success|installing|processor/i.test(line) && line.trim()) {
          if (emit) emit({ type: "log", payload: "[neoforge] " + line.trim() });
        }
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("error", (e) => resolve({ code: -1, out: out + "\n" + (e && e.message ? e.message : e) }));
    child.on("close", (code) => resolve({ code, out }));
  });
}

async function fileExists(p) {
  try { await fsp.stat(p); return true; } catch { return false; }
}

/** Garantit un launcher_profiles.json (requis par l'installateur). */
async function ensureLauncherProfiles(gameDir) {
  const f = path.join(gameDir, "launcher_profiles.json");
  if (await fileExists(f)) return;
  await fsp.writeFile(f, JSON.stringify({ profiles: {}, selectedProfile: "", clientToken: "recraft" }, null, 2), "utf8");
}

// Manifeste officiel des versions Minecraft (repli si l'installateur NeoForge n'a
// pas écrit le profil vanilla).
const MOJANG_VERSION_MANIFEST = "https://piston-meta.mojang.com/mc/game/version_manifest_v2.json";

/**
 * Récupère le profil vanilla (versions/<mc>/<mc>.json) depuis Mojang et l'écrit
 * sur le disque. Sert quand l'installateur NeoForge s'est arrêté avant de créer
 * ce fichier (installation partielle), ce qui laissait l'instance bloquée.
 */
async function fetchVanillaVersionJson(gameDir, mcVersion, emit) {
  if (emit) emit({ type: "status", payload: `Récupération du profil Minecraft ${mcVersion}…` });
  const manRes = await fetch(MOJANG_VERSION_MANIFEST, { cache: "no-store" });
  if (!manRes.ok) throw new Error(`Manifeste Mojang inaccessible (HTTP ${manRes.status}).`);
  const man = await manRes.json();
  const entry = (man.versions || []).find((v) => v.id === mcVersion);
  if (!entry || !entry.url) throw new Error(`Version Minecraft ${mcVersion} absente du manifeste Mojang.`);
  const vRes = await fetch(entry.url);
  if (!vRes.ok) throw new Error(`Profil Minecraft ${mcVersion} inaccessible (HTTP ${vRes.status}).`);
  const vjson = await vRes.json();
  const dest = path.join(gameDir, "versions", mcVersion, mcVersion + ".json");
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  await fsp.writeFile(dest, JSON.stringify(vjson), "utf8");
  return vjson;
}

/** Télécharge le jar client vanilla à versions/<mc>/<mc>.jar s'il manque. */
async function ensureVanillaJar(gameDir, mcVersion, emit) {
  const dest = path.join(gameDir, "versions", mcVersion, mcVersion + ".jar");
  const vjsonPath = path.join(gameDir, "versions", mcVersion, mcVersion + ".json");

  // Lit le profil vanilla ; s'il manque ou est incomplet (installation NeoForge
  // partielle), on le récupère depuis Mojang pour ne pas rester bloqué.
  let j = null;
  try { j = JSON.parse(await fsp.readFile(vjsonPath, "utf8")); } catch {}
  if (!j || !j.downloads || !j.downloads.client || !j.downloads.client.url) {
    j = await fetchVanillaVersionJson(gameDir, mcVersion, emit);
  }
  const client = j && j.downloads && j.downloads.client;
  const url = client && client.url;
  if (!url) throw new Error(`Client Minecraft ${mcVersion} introuvable (URL client absente du profil).`);

  // Un jar déjà présent est VÉRIFIÉ (taille + sha1), pas seulement supposé exister :
  // un client tronqué/corrompu d'une tentative précédente casse tout le classpath
  // (net.minecraft introuvable -> le mod 'minecraft' manque -> tous les mods échouent).
  if (await fileExists(dest)) {
    let ok = true;
    try {
      if (client.size) { const st = await fsp.stat(dest); if (st.size !== client.size) ok = false; }
      if (ok && client.sha1) { ok = (await sha1File(dest)) === client.sha1; }
    } catch { ok = false; }
    if (ok) return dest;
    if (emit) emit({ type: "log", payload: `Client Minecraft ${mcVersion} corrompu -> re-téléchargement.` });
    await fsp.rm(dest, { force: true }).catch(() => {});
  }

  if (emit) emit({ type: "status", payload: `Téléchargement du client Minecraft ${mcVersion}…` });
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Téléchargement du client ${mcVersion} échoué (HTTP ${res.status}).`);
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  await fsp.writeFile(dest, Buffer.from(await res.arrayBuffer()));
  // Vérifie l'intégrité du téléchargement : un jar tronqué ne doit jamais rester.
  if (client.sha1) {
    const got = await sha1File(dest);
    if (got !== client.sha1) {
      await fsp.rm(dest, { force: true }).catch(() => {});
      throw new Error(`Client Minecraft ${mcVersion} corrompu après téléchargement (empreinte invalide).`);
    }
  }
  return dest;
}

/**
 * Vrai si le client patché produit par les "processors" de l'installateur NeoForge
 * est présent : libraries/net/minecraft/client/<neoform>/client-<neoform>-srg.jar
 * (les classes net.minecraft du jeu). Son absence = installation INCOMPLÈTE malgré
 * un profil neoforge écrit -> net.minecraft introuvable au lancement, tous les mods
 * échouent. On considère un jar > 4 Mo comme valide.
 */
function processedClientPresent(gameDir) {
  const base = path.join(gameDir, "libraries", "net", "minecraft", "client");
  let dirs = [];
  try { dirs = fs.readdirSync(base); } catch { return false; }
  for (const d of dirs) {
    const srg = path.join(base, d, `client-${d}-srg.jar`);
    try { if (fs.statSync(srg).size > 4_000_000) return true; } catch { /* absent */ }
  }
  return false;
}

/**
 * Lance l'installateur NeoForge si la version n'est pas installée OU si son client
 * patché est manquant (install partielle : profil écrit mais processors non aboutis,
 * souvent à cause d'un antivirus ou d'un téléchargement interrompu). Dans ce dernier
 * cas on nettoie les sorties partielles pour forcer une régénération propre.
 */
async function install(gameDir, { installerPath, javaExe, versionId }, emit) {
  const versionJson = path.join(gameDir, "versions", versionId, versionId + ".json");
  const hasJson = await fileExists(versionJson);
  if (hasJson && processedClientPresent(gameDir)) return; // installé ET complet

  if (!installerPath || !(await fileExists(installerPath))) {
    throw new Error("Installateur NeoForge introuvable. Réessaie (le serveur de pack doit être joignable au premier lancement).");
  }

  // Install partielle détectée : purge les sorties (profil + client patché + neoform)
  // pour que l'installateur refasse réellement les processors au lieu de les sauter.
  if (hasJson) {
    if (emit) emit({ type: "log", payload: "Installation NeoForge incomplète (client patché absent) -> réinstallation propre." });
    for (const rel of [path.join("versions", versionId), path.join("libraries", "net", "minecraft", "client"), path.join("libraries", "net", "neoforged", "neoform")]) {
      await fsp.rm(path.join(gameDir, rel), { recursive: true, force: true }).catch(() => {});
    }
  }

  await fsp.mkdir(gameDir, { recursive: true });
  await ensureLauncherProfiles(gameDir);

  if (emit) emit({ type: "status", payload: "Installation de NeoForge (première fois, peut prendre une minute)…" });
  const java = consoleJava(javaExe);
  const r = await run(java, ["-jar", installerPath, "--installClient", gameDir], emit);
  // Succès = code 0 + profil écrit + client patché réellement produit (sinon net.minecraft
  // manquerait au lancement, ce qui est plus déroutant qu'une erreur claire ici).
  if (r.code !== 0 || !(await fileExists(versionJson)) || !processedClientPresent(gameDir)) {
    const tail = (r.out || "").split(/\r?\n/).filter(Boolean).slice(-6).join(" | ");
    const why = !processedClientPresent(gameDir) ? " (client Minecraft patché non généré : antivirus ou téléchargement interrompu ?)" : "";
    throw new Error("Installation de NeoForge échouée" + why + (tail ? " : " + tail : "."));
  }
  if (emit) emit({ type: "log", payload: "NeoForge installé." });
}

/**
 * Prépare le lancement NeoForge et renvoie de quoi configurer MCLC.
 * @returns {Promise<{ versionId:string, minecraftJar:string, customArgs:string[] }>}
 */
async function prepare(gameDir, { installerPath, javaExe, versionId, mcVersion }, emit) {
  await install(gameDir, { installerPath, javaExe, versionId }, emit);
  const minecraftJar = await ensureVanillaJar(gameDir, mcVersion, emit);

  // Args JVM du JSON NeoForge (module-path, add-modules/opens/exports, -DignoreList…)
  // que MCLC n'ajoute pas pour une version custom. On résout les placeholders.
  const versionJson = path.join(gameDir, "versions", versionId, versionId + ".json");
  let jvm = [];
  try {
    const j = JSON.parse(await fsp.readFile(versionJson, "utf8"));
    const raw = (j.arguments && j.arguments.jvm) || [];
    const libraryDirectory = path.join(gameDir, "libraries");
    const sep = path.delimiter;
    jvm = raw
      .filter((a) => typeof a === "string") // ignore d'éventuelles règles OS (aucune en 1.21.1)
      .map((a) =>
        a
          .split("${library_directory}").join(libraryDirectory)
          .split("${classpath_separator}").join(sep)
          .split("${version_name}").join(mcVersion)
      );
  } catch (e) {
    throw new Error("Lecture du profil NeoForge impossible : " + (e && e.message ? e.message : e));
  }

  return { versionId, minecraftJar, customArgs: jvm };
}

module.exports = { prepare };

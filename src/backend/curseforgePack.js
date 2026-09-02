"use strict";

const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");
const crypto = require("crypto");
const AdmZip = require("adm-zip");

// Clé PUBLIQUE de signature du manifeste (la privée ne vit que sur le serveur
// de pack). Sert à vérifier que la liste des mods vient bien du serveur RE:CRAFT
// et n'a pas été falsifiée (serveur compromis ou interception réseau).
const PACK_PUBKEY =
  "-----BEGIN PUBLIC KEY-----\n" +
  "MCowBQYDK2VwAyEA1wWdLNNZaoBNJCf0YBl1HsG1TzAvmdjEqEQ+G7Gsacc=\n" +
  "-----END PUBLIC KEY-----\n";
let pubKeyObj = null;

// Vérifie la signature Ed25519 du payload. Le serveur signe JSON.stringify du
// payload SANS les champs sig/sigAlg ; on re-sérialise à l'identique ici.
function verifyManifest(payload, sigB64) {
  try {
    if (!pubKeyObj) pubKeyObj = crypto.createPublicKey(PACK_PUBKEY);
    return crypto.verify(null, Buffer.from(JSON.stringify(payload), "utf8"), pubKeyObj, Buffer.from(sigB64, "base64"));
  } catch {
    return false;
  }
}

// SHA-1 d'un fichier en streaming (sans charger tout le fichier en RAM).
function sha1File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash("sha1");
    const s = fs.createReadStream(file);
    s.on("error", reject);
    s.on("data", (d) => h.update(d));
    s.on("end", () => resolve(h.digest("hex")));
  });
}

/**
 * Synchronisation du modpack depuis CurseForge, en mode HYBRIDE.
 *
 * Le launcher n'a PAS la clé API : il interroge le proxy du serveur de pack
 * (`<base>/cf/manifest`), qui résout le modpack CurseForge et renvoie, pour
 * chaque mod, soit une URL du CDN CurseForge, soit `url:null` (mod bloqué) :
 * auquel cas on le récupère sur le serveur de pack (`<base>/mods/<fichier>`).
 *
 * Les `overrides/` (config, kubejs, …) sont extraits du zip du modpack
 * (téléchargé depuis le CDN CurseForge, sans clé).
 *
 * Les mods AJOUTÉS MANUELLEMENT par le joueur (usermods) sont préservés :
 * on ne supprime que les .jar qui ne sont ni dans le modpack ni des mods perso.
 */

const CF_MARKER = ".recraft-cf.json";
const CONCURRENCY = 6;

// Dossiers d'overrides = 100% contenu du pack (aucun fichier joueur) : on les
// PURGE avant de réextraire, sinon des fichiers d'un ANCIEN pack subsistent
// (scripts kubejs orphelins -> crash, branding SkyFactory -> écran de chargement
// et packs de ressources erronés). config/ n'est PAS purgé en entier (réglages
// joueur + configs générées à l'exécution) : seuls ses sous-dossiers de branding.
const CLEAN_ON_UPDATE = ["kubejs", "global_packs", "config/fancymenu", "config/drippyloadingscreen"];

function joinUrl(base, rel) {
  return base.replace(/\/+$/, "") + "/" + rel.replace(/^\/+/, "");
}
function delay(ms) { return new Promise((r) => setTimeout(r, ms)); }

// Sécurité : empêche la traversée de chemin. Renvoie le chemin absolu si `rel`
// reste STRICTEMENT dans `baseDir`, sinon null (entrée à rejeter). Gère les
// chemins absolus et les segments ".." (via path.resolve + vérif du préfixe).
function safeResolve(baseDir, rel) {
  if (typeof rel !== "string" || !rel || path.isAbsolute(rel)) return null;
  const baseAbs = path.resolve(baseDir);
  const destAbs = path.resolve(baseAbs, rel);
  if (destAbs !== baseAbs && !destAbs.startsWith(baseAbs + path.sep)) return null;
  return destAbs;
}

async function downloadTo(url, dest, attempts = 3) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error("HTTP " + res.status);
      const buf = Buffer.from(await res.arrayBuffer());
      await fsp.mkdir(path.dirname(dest), { recursive: true });
      await fsp.writeFile(dest, buf);
      return;
    } catch (e) {
      lastErr = e;
      if (i < attempts - 1) await delay(400 * (i + 1));
    }
  }
  throw lastErr;
}

async function runPool(items, concurrency, worker) {
  let idx = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (idx < items.length) {
      const i = idx++;
      await worker(items[i]);
    }
  });
  await Promise.all(runners);
}

async function readMarker(gameDir) {
  try { return JSON.parse(await fsp.readFile(path.join(gameDir, CF_MARKER), "utf-8")); }
  catch { return { modpackFileId: null }; }
}
async function writeMarker(gameDir, modpackFileId) {
  await fsp.writeFile(
    path.join(gameDir, CF_MARKER),
    // overridesClean : marque que les dossiers d'overrides ont été purgés+réextraits
    // proprement depuis le pack (voir CLEAN_ON_UPDATE). Absent sur les anciennes
    // instances (y compris 1.4.1 qui ne nettoyait que kubejs) -> un nettoyage unique
    // est forcé au prochain lancement.
    JSON.stringify({ modpackFileId, overridesClean: true, syncedAt: new Date().toISOString() }, null, 2),
    "utf-8"
  );
}

async function listJars(dir) {
  try { return (await fsp.readdir(dir)).filter((f) => f.toLowerCase().endsWith(".jar")); }
  catch { return []; }
}

/** Extrait overrides/* du zip du modpack vers gameDir. Renvoie le set des mods d'override. */
async function applyOverrides(zipBuf, gameDir, emit) {
  const overrideMods = new Set();
  const zip = new AdmZip(zipBuf);
  const entries = zip.getEntries();
  let count = 0;
  for (const e of entries) {
    if (e.isDirectory) continue;
    if (!e.entryName.startsWith("overrides/")) continue;
    const rel = e.entryName.slice("overrides/".length);
    if (!rel) continue;
    // Anti-zip-slip : rejette toute entrée qui sortirait de gameDir.
    const dest = safeResolve(gameDir, rel);
    if (!dest) { if (emit) emit({ type: "log", payload: `Override ignoré (chemin non sûr) : ${e.entryName}` }); continue; }
    await fsp.mkdir(path.dirname(dest), { recursive: true });
    await fsp.writeFile(dest, e.getData());
    count++;
    if (/^mods\/.+\.jar$/i.test(rel)) overrideMods.add(path.basename(rel));
  }
  if (emit) emit({ type: "log", payload: `Overrides appliqués : ${count} fichier(s)` });
  return overrideMods;
}

/**
 * @param {string} gameDir
 * @param {{ baseUrl:string, userModFileNames?:Set<string> }} opts
 * @param {(e:{type:string,payload:any})=>void} emit
 * @returns {Promise<{ok:boolean, reason?:string, modpackFileId?:number, downloaded?:number, removed?:number, fallback?:number, minecraft?:string, forge?:string}>}
 */
async function sync(gameDir, opts, emit) {
  const base = opts.baseUrl;
  const userMods = opts.userModFileNames || new Set();

  emit({ type: "status", payload: "Récupération du modpack CurseForge…" });
  let payload;
  try {
    const res = await fetch(joinUrl(base, "cf/manifest"), { cache: "no-store" });
    const outer = await res.json();
    if (!res.ok || !outer || !outer.ok) {
      return { ok: false, reason: (outer && outer.error) || `HTTP ${res.status}` };
    }
    // Signature obligatoire : on refuse tout manifeste non signé ou dont la
    // signature ne correspond pas (protège d'un serveur/réseau compromis).
    const { sig, sigAlg, ...signed } = outer;
    if (sigAlg !== "ed25519" || !sig || !verifyManifest(signed, sig)) {
      return { ok: false, reason: "Signature du manifeste invalide : mise à jour refusée par sécurité." };
    }
    payload = signed;
  } catch (e) {
    return { ok: false, reason: e.message };
  }

  const marker = await readMarker(gameDir);
  const isUpdate = marker.modpackFileId !== payload.modpackFileId;
  await fsp.mkdir(path.join(gameDir, "mods"), { recursive: true });

  // 1) Overrides (config, kubejs, …) : à l'installation/mise à jour, OU une fois
  //    sur les instances synchronisées avant le correctif (marker.overridesClean
  //    absent) pour purger d'éventuels fichiers d'overrides obsolètes.
  let overrideMods = new Set();
  const doOverrides = isUpdate || !marker.overridesClean;
  if (doOverrides) {
    emit({ type: "status", payload: "Téléchargement des configs (overrides)…" });
    try {
      const zipBuf = Buffer.from(await (await fetch(payload.modpackUrl)).arrayBuffer());
      // Empreinte du modpack (signée) : rejette un zip d'overrides altéré.
      if (payload.modpackSha1) {
        const got = crypto.createHash("sha1").update(zipBuf).digest("hex");
        if (got !== payload.modpackSha1) throw new Error("intégrité du modpack");
      }
      // Purge les dossiers d'overrides de l'ANCIEN pack avant de réextraire ceux
      // du nouveau : évite les fichiers orphelins (scripts kubejs -> crash,
      // branding d'une saison précédente -> écran de chargement erroné). On ne le
      // fait qu'après avoir téléchargé+vérifié le zip (sinon on ne réextrait pas).
      for (const rel of CLEAN_ON_UPDATE) {
        await fsp.rm(path.join(gameDir, rel), { recursive: true, force: true }).catch(() => {});
      }
      overrideMods = await applyOverrides(zipBuf, gameDir, emit);
    } catch (e) {
      emit({ type: "log", payload: "Overrides ignorés (" + e.message + ")" });
    }
  }

  // 2) Mods : cible = manifeste CF. URL = CDN, ou serveur de pack si bloqué.
  const targets = [];
  let blocked = 0;
  for (const m of payload.mods || []) {
    if (!m.fileName) continue; // mod non résolu -> on saute
    // Sécurité : le nom doit être un simple nom de fichier (pas de séparateur
    // ni "..") pour ne jamais écrire hors de mods/.
    const safeName = path.basename(m.fileName);
    if (!safeName || safeName === "." || safeName === ".." || safeName !== m.fileName) {
      emit({ type: "log", payload: `Mod ignoré (nom non sûr) : ${m.fileName}` });
      continue;
    }
    const url = m.url || joinUrl(base, "mods/" + safeName);
    if (!m.url) blocked++;
    targets.push({ fileName: safeName, url, size: m.size || 0, sha1: m.sha1 || null });
  }

  // À télécharger : absent ou taille différente.
  const toDownload = [];
  for (const t of targets) {
    const dest = path.join(gameDir, "mods", t.fileName);
    let stat = null;
    try { stat = await fsp.stat(dest); } catch {}
    if (!stat || (t.size > 0 && stat.size !== t.size)) toDownload.push(t);
  }

  let done = 0;
  const total = toDownload.length;
  if (total) emit({ type: "status", payload: `Téléchargement des mods (${total})…` });
  const failed = [];
  await runPool(toDownload, CONCURRENCY, async (t) => {
    const dest = path.join(gameDir, "mods", t.fileName);
    try {
      await downloadTo(t.url, dest);
      // Empreinte signée : un CDN/serveur compromis ne peut pas glisser un .jar
      // modifié (le SHA-1 provient du manifeste signé).
      if (t.sha1) {
        const got = await sha1File(dest);
        if (got !== t.sha1) { await fsp.unlink(dest).catch(() => {}); throw new Error("intégrité"); }
      }
    } catch {
      failed.push(t.fileName);
      return;
    }
    done++;
    emit({ type: "progress", payload: { type: "mods", task: done, total } });
  });

  if (failed.length) {
    const sample = failed.slice(0, 4).join(", ");
    return {
      ok: false,
      reason:
        `${failed.length} mod(s) introuvable(s) (ex : ${sample}). ` +
        `Vérifie que le serveur de pack héberge bien les mods bloqués par CurseForge, puis réessaie.`,
    };
  }

  // 3) Miroir : supprime les .jar qui ne sont ni du modpack ni des mods perso.
  const keep = new Set([
    ...targets.map((t) => t.fileName.toLowerCase()),
    ...[...overrideMods].map((n) => n.toLowerCase()),
    ...[...userMods].map((n) => n.toLowerCase()),
  ]);
  let removed = 0;
  for (const jar of await listJars(path.join(gameDir, "mods"))) {
    if (!keep.has(jar.toLowerCase())) {
      try { await fsp.unlink(path.join(gameDir, "mods", jar)); removed++; } catch {}
    }
  }

  await writeMarker(gameDir, payload.modpackFileId);
  return {
    ok: true,
    modpackFileId: payload.modpackFileId,
    downloaded: total,
    removed,
    fallback: blocked,
    minecraft: payload.minecraft,
    forge: payload.forge,
  };
}

module.exports = { sync };

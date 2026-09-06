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

// Version du schéma d'extraction des overrides. À incrémenter quand un correctif
// doit RÉPARER les instances déjà synchronisées : une instance dont le marqueur
// porte un schéma inférieur force une réextraction unique au prochain lancement.
// v2 : soigne les instances figées par l'ancien bug (un échec d'extraction par
// fichier avortait tout, puis le marqueur était écrit "propre" -> kubejs/fancymenu
// définitivement manquants -> désync de registre au join + menu non personnalisé).
const OVERRIDES_SCHEMA = 2;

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

/**
 * Télécharge une URL en Buffer AVEC progression et anti-blocage. Émet des events
 * `progress {type: phase, task: octets reçus, total}` pour alimenter la barre du
 * launcher (sinon l'étape overrides de 136 Mo paraît figée). Un silence réseau de
 * plus de STALL_MS annule et relance le téléchargement (jusqu'à `attempts` fois),
 * pour ne pas rester bloqué indéfiniment sur une connexion qui a calé.
 */
async function fetchBufferProgress(url, emit, phase, attempts = 3) {
  const STALL_MS = 30000;
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    let reader;
    try {
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const total = Number(res.headers.get("content-length")) || 0;
      if (!res.body || typeof res.body.getReader !== "function") {
        return Buffer.from(await res.arrayBuffer()); // repli sans streaming
      }
      reader = res.body.getReader();
      const chunks = [];
      let received = 0, lastTick = 0;
      for (;;) {
        let timer;
        const timeoutP = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error("délai dépassé")), STALL_MS); });
        let r;
        try { r = await Promise.race([reader.read(), timeoutP]); }
        finally { clearTimeout(timer); }
        if (r.done) break;
        chunks.push(Buffer.from(r.value));
        received += r.value.length;
        const now = Date.now();
        if (emit && total && now - lastTick > 150) {
          lastTick = now;
          emit({ type: "progress", payload: { type: phase, task: received, total } });
        }
      }
      if (emit && total) emit({ type: "progress", payload: { type: phase, task: total, total } });
      return Buffer.concat(chunks);
    } catch (e) {
      lastErr = e;
      try { if (reader) await reader.cancel(); } catch { /* ignore */ }
      if (i < attempts - 1) {
        if (emit) emit({ type: "log", payload: `Overrides : reprise du téléchargement (${e.message})` });
        await delay(800 * (i + 1));
      }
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
async function writeMarker(gameDir, modpackFileId, overridesClean = true) {
  // Le schéma n'est estampillé QUE si les overrides sont propres : une extraction
  // ratée laisse un schéma < courant -> réextraction forcée au prochain lancement.
  const overridesSchema = overridesClean ? OVERRIDES_SCHEMA : 0;
  await fsp.writeFile(
    path.join(gameDir, CF_MARKER),
    // overridesClean : marque que les dossiers d'overrides ont été purgés+réextraits
    // proprement depuis le pack (voir CLEAN_ON_UPDATE). Absent sur les anciennes
    // instances (y compris 1.4.1 qui ne nettoyait que kubejs) -> un nettoyage unique
    // est forcé au prochain lancement. Mis à false si l'extraction des overrides a
    // échoué (téléchargement/zip illisible) -> une nouvelle tentative est forcée au
    // prochain lancement plutôt que de figer une instance aux overrides manquants.
    JSON.stringify({ modpackFileId, overridesClean, overridesSchema, syncedAt: new Date().toISOString() }, null, 2),
    "utf-8"
  );
}

async function listJars(dir) {
  try { return (await fsp.readdir(dir)).filter((f) => f.toLowerCase().endsWith(".jar")); }
  catch { return []; }
}

/**
 * Extrait overrides/* du zip du modpack vers gameDir. Renvoie le set des mods
 * d'override. TOLÉRANT AUX ÉCHECS PAR FICHIER : un fichier illisible dans le zip
 * ou verrouillé/en lecture seule sur le disque (ex. config/*.data.json généré à
 * l'exécution) est ignoré et journalisé, mais N'INTERROMPT PAS l'extraction des
 * autres (kubejs, fancymenu…). Un échec global de cette fonction laisserait
 * l'instance avec des dossiers purgés puis vides (kubejs manquant -> désync de
 * registre au join, layout fancymenu manquant), c'est donc à éviter absolument.
 * @param {import("adm-zip")} zip archive déjà ouverte (validée avant la purge).
 */
async function applyOverrides(zip, gameDir, emit) {
  const overrideMods = new Set();
  // Fichiers d'overrides uniquement (pour une progression fiable côté launcher :
  // extraire ~9300 fichiers prend du temps et paraissait figé sans retour).
  const files = zip.getEntries().filter(
    (e) => !e.isDirectory && e.entryName.startsWith("overrides/") && e.entryName.slice("overrides/".length)
  );
  const totalFiles = files.length;
  let count = 0, lastTick = 0;
  const failed = [];
  for (const e of files) {
    const rel = e.entryName.slice("overrides/".length);
    // Anti-zip-slip : rejette toute entrée qui sortirait de gameDir.
    const dest = safeResolve(gameDir, rel);
    if (!dest) { if (emit) emit({ type: "log", payload: `Override ignoré (chemin non sûr) : ${e.entryName}` }); continue; }
    try {
      await fsp.mkdir(path.dirname(dest), { recursive: true });
      const data = e.getData();
      try {
        await fsp.writeFile(dest, data);
      } catch (werr) {
        // Fichier existant verrouillé ou en lecture seule : on le retire (force
        // ignore l'attribut lecture seule sous Windows) puis on réécrit une fois.
        await fsp.rm(dest, { force: true }).catch(() => {});
        await fsp.writeFile(dest, data);
      }
      count++;
      if (/^mods\/.+\.jar$/i.test(rel)) overrideMods.add(path.basename(rel));
    } catch (err) {
      failed.push(rel);
      if (emit && failed.length <= 5) {
        emit({ type: "log", payload: `Override ignoré (${err.code || err.message}) : ${rel}` });
      }
    }
    // Progression d'extraction (throttlée) : la barre avance au lieu de figer.
    const now = Date.now();
    if (emit && now - lastTick > 200) {
      lastTick = now;
      emit({ type: "progress", payload: { type: "extraction", task: count + failed.length, total: totalFiles } });
    }
  }
  if (emit) emit({ type: "progress", payload: { type: "extraction", task: totalFiles, total: totalFiles } });
  if (emit) {
    emit({ type: "log", payload: `Overrides appliqués : ${count} fichier(s)` + (failed.length ? `, ${failed.length} ignoré(s)` : "") });
  }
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
  // Réextraction si : nouveau pack, instance jamais nettoyée, OU marqueur d'un
  // schéma antérieur (migration one-shot qui répare les instances figées, cf.
  // OVERRIDES_SCHEMA).
  const doOverrides = isUpdate || !marker.overridesClean || marker.overridesSchema !== OVERRIDES_SCHEMA;
  // Vrai seulement si les overrides ont été (ré)appliqués avec succès. Si l'étape
  // échoue AVANT extraction (téléchargement/intégrité/zip illisible), on ne marque
  // PAS l'instance comme propre -> nouvelle tentative au prochain lancement, plutôt
  // que de figer une instance aux dossiers d'overrides purgés puis vides.
  let overridesApplied = !doOverrides;
  if (doOverrides) {
    emit({ type: "status", payload: "Téléchargement des configs (overrides)…" });
    try {
      const zipBuf = await fetchBufferProgress(payload.modpackUrl, emit, "overrides");
      // Empreinte du modpack (signée) : rejette un zip d'overrides altéré.
      if (payload.modpackSha1) {
        const got = crypto.createHash("sha1").update(zipBuf).digest("hex");
        if (got !== payload.modpackSha1) throw new Error("intégrité du modpack");
      }
      // Ouvre+valide l'archive AVANT la purge : un zip illisible ne doit jamais
      // laisser l'instance avec des dossiers d'overrides vides.
      const zip = new AdmZip(zipBuf);
      zip.getEntries();
      // Purge les dossiers d'overrides de l'ANCIEN pack avant de réextraire ceux
      // du nouveau : évite les fichiers orphelins (scripts kubejs -> crash,
      // branding d'une saison précédente -> écran de chargement erroné).
      for (const rel of CLEAN_ON_UPDATE) {
        await fsp.rm(path.join(gameDir, rel), { recursive: true, force: true }).catch(() => {});
      }
      overrideMods = await applyOverrides(zip, gameDir, emit);
      overridesApplied = true;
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

  await writeMarker(gameDir, payload.modpackFileId, overridesApplied);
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

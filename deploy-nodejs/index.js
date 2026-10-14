"use strict";

/**
 * Serveur d'hébergement du modpack RE:CRAFT (instance Node.js Pterodactyl/AMP).
 * Sert ./pack en HTTP + 2 nouveautés :
 *
 *  1) Régénération AUTO de manifest.remote.json au démarrage / via GET /rebuild.
 *
 *  2) PROXY CurseForge (GET /cf/manifest) : avec la clé API stockée UNIQUEMENT
 *     ici (variable d'environnement CF_API_KEY), résout le modpack CurseForge
 *     et renvoie la liste des mods avec leurs URLs de téléchargement.
 *       - mods autorisés -> URL du CDN CurseForge (publique, sans clé) ;
 *       - mods bloqués (downloadUrl null) -> url=null + fallback:true
 *         (le launcher les prendra sur CE serveur, /mods/<fichier>).
 *     => La clé NE QUITTE JAMAIS le serveur. Le launcher n'en a pas besoin.
 *
 * Variables d'environnement :
 *   SERVER_PORT / PORT  : port d'écoute (défaut 7777)
 *   PACK_DIR            : dossier servi (défaut ./pack)
 *   CF_API_KEY          : clé API CurseForge (OBLIGATOIRE pour /cf/manifest)
 *   CF_PROJECT_ID       : id du projet modpack (défaut 1576387)
 *
 * Sans dépendance : http/https/zlib natifs + mini-lecteur ZIP intégré.
 */

const http = require("http");
const https = require("https");
const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");
const crypto = require("crypto");
const zlib = require("zlib");

const HOST = "0.0.0.0";
const PORT = Number(process.env.SERVER_PORT || process.env.PORT || 7777);
const ROOT = path.resolve(process.env.PACK_DIR || path.join(__dirname, "pack"));
const MANIFEST = path.join(ROOT, "manifest.remote.json");
const CF_PROJECT_ID = process.env.CF_PROJECT_ID || "1576387";

// Clé API CurseForge : variable d'env CF_API_KEY, sinon fichier cf_key.txt
// placé À CÔTÉ de index.js. Reste UNIQUEMENT sur le serveur.
// IMPORTANT : ne JAMAIS lire la clé depuis ROOT (le dossier servi en HTTP),
// sinon elle serait téléchargeable via /cf_key.txt.
function cfKey() {
  if (process.env.CF_API_KEY && process.env.CF_API_KEY.trim()) return process.env.CF_API_KEY.trim();
  try {
    const v = fs.readFileSync(path.join(__dirname, "cf_key.txt"), "utf8").trim();
    if (v) return v;
  } catch {}
  return "";
}

const TYPES = {
  ".json": "application/json; charset=utf-8",
  ".jar": "application/java-archive",
  ".zip": "application/zip",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".txt": "text/plain; charset=utf-8",
  ".toml": "text/plain; charset=utf-8",
  ".cfg": "text/plain; charset=utf-8",
  ".js": "text/plain; charset=utf-8",
};

/* ----------------------------- HTTPS helpers ----------------------------- */
// Compatibles toutes versions de Node (pas de dépendance à fetch global).
function httpsJson(url, { method = "GET", headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const h = { ...headers };
    if (body) h["Content-Length"] = Buffer.byteLength(body);
    const req = https.request(
      { hostname: u.hostname, path: u.pathname + u.search, method, headers: h },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          return resolve(httpsJson(res.headers.location, { method, headers, body }));
        }
        let d = "";
        res.on("data", (c) => (d += c));
        res.on("end", () => {
          try { resolve(JSON.parse(d)); }
          catch { reject(new Error("Réponse JSON invalide (HTTP " + res.statusCode + ")")); }
        });
      }
    );
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

// Plafond de taille (défaut 600 Mo) : évite qu'une réponse anormalement grosse
// n'épuise la mémoire du serveur.
function httpsBuffer(url, maxBytes = 600 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const r = https
      .get({ hostname: u.hostname, path: u.pathname + u.search }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          return resolve(httpsBuffer(res.headers.location, maxBytes));
        }
        if (res.statusCode !== 200) { res.resume(); return reject(new Error("HTTP " + res.statusCode)); }
        const chunks = [];
        let total = 0;
        res.on("data", (c) => {
          total += c.length;
          if (total > maxBytes) { res.destroy(); reject(new Error("réponse trop volumineuse")); return; }
          chunks.push(c);
        });
        res.on("end", () => resolve(Buffer.concat(chunks)));
      });
    r.on("error", reject);
  });
}

/* -------------------------- Mini-lecteur ZIP ----------------------------- */
// Extrait UNE entrée d'un buffer ZIP (assez pour lire manifest.json du modpack).
function readZipEntry(buf, targetName) {
  let eocd = -1;
  const minScan = Math.max(0, buf.length - 22 - 65535);
  for (let i = buf.length - 22; i >= minScan; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("ZIP: EOCD introuvable");
  const cdCount = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < cdCount; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const lho = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    if (name === targetName) {
      const lNameLen = buf.readUInt16LE(lho + 26);
      const lExtraLen = buf.readUInt16LE(lho + 28);
      const dataStart = lho + 30 + lNameLen + lExtraLen;
      const data = buf.subarray(dataStart, dataStart + compSize);
      if (method === 0) return Buffer.from(data);
      if (method === 8) return zlib.inflateRawSync(data);
      throw new Error("ZIP: méthode de compression non gérée " + method);
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  throw new Error("ZIP: entrée introuvable " + targetName);
}

/* -------------------- Signature Ed25519 du manifeste --------------------- */
// La clé PRIVÉE ne vit que sur CE serveur (/etc/pack/ed25519_priv.pem). La clé
// PUBLIQUE est embarquée dans le launcher, qui vérifie la signature : un serveur
// ou un réseau compromis ne peut donc pas falsifier la liste des mods.
let PRIV_KEY;
function privKey() {
  if (PRIV_KEY !== undefined) return PRIV_KEY;
  for (const p of [process.env.PACK_SIGN_KEY, "/etc/pack/ed25519_priv.pem"]) {
    try { if (p) { PRIV_KEY = crypto.createPrivateKey(fs.readFileSync(p, "utf8")); return PRIV_KEY; } } catch {}
  }
  PRIV_KEY = null;
  return PRIV_KEY;
}
// Signe le payload et ajoute sig + sigAlg EN DERNIER : le launcher retire ces
// deux champs et re-sérialise à l'identique pour vérifier. Sans clé -> non signé.
function signResponse(payload) {
  const body = JSON.stringify(payload);
  const key = privKey();
  if (!key) return body;
  const sig = crypto.sign(null, Buffer.from(body), key).toString("base64");
  return JSON.stringify({ ...payload, sig, sigAlg: "ed25519" });
}

/* --------------------------- Proxy CurseForge ---------------------------- */
const CF_API = "https://api.curseforge.com";

// Overrides de version : épingle un mod à une version précise, HÉBERGÉE SUR CE
// serveur (pack/mods/<fileName>), pour remplacer celle fournie par le modpack
// CurseForge (mod obsolète côté pack alors que le serveur de jeu tourne une
// version plus récente). Clé = id de projet CurseForge (modId). Le fichier vit
// À CÔTÉ de index.js (hors dossier servi -> jamais exposé en HTTP).
//   { "mods": { "282001": { "fileName": "...jar", "size": 123, "sha1": "..." } } }
// `mods`   : overrides de version (remplacent un mod du modpack, clé = projectID).
// `extras` : mods AJOUTÉS (absents du modpack CF), hébergés ici (pack/mods/) et
//            injectés dans le manifeste signé (ex : dépendance oubliée par le pack).
function loadOverrides() {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(__dirname, "overrides.json"), "utf8"));
    return {
      mods: (j && j.mods) || {},
      extras: (j && Array.isArray(j.extras)) ? j.extras : [],
    };
  } catch { return { mods: {}, extras: [] }; }
}

async function buildCfPayload() {
  const key = cfKey();
  if (!key) throw new Error("Clé CurseForge absente (CF_API_KEY ou cf_key.txt)");
  const H = { "x-api-key": key, Accept: "application/json" };

  // 1) Projet -> fichier principal (dernière version publiée).
  const proj = await httpsJson(`${CF_API}/v1/mods/${CF_PROJECT_ID}`, { headers: H });
  const fileId = proj.data.mainFileId;

  // 2) Infos du fichier modpack -> URL du zip (CDN).
  const fInfo = await httpsJson(`${CF_API}/v1/mods/${CF_PROJECT_ID}/files/${fileId}`, { headers: H });
  const zipUrl = fInfo.data.downloadUrl;
  const zipName = fInfo.data.fileName;
  if (!zipUrl) throw new Error("Le fichier modpack n'est pas téléchargeable via l'API (downloadUrl null)");
  const modpackSha1 = ((fInfo.data.hashes || []).find((h) => h.algo === 1) || {}).value || null;

  // 3) Télécharge le zip, lit manifest.json.
  const zipBuf = await httpsBuffer(zipUrl);
  const manifest = JSON.parse(readZipEntry(zipBuf, "manifest.json").toString("utf8"));
  const mc = manifest.minecraft.version;
  const loader = (manifest.minecraft.modLoaders.find((l) => l.primary) || manifest.minecraft.modLoaders[0] || {}).id || "";
  const forge = loader.replace(/^forge-/, "");

  // 4) Résout les URLs de tous les mods (par paquets de 50).
  const ids = manifest.files.map((f) => f.fileID);
  const resolved = new Map();
  for (let i = 0; i < ids.length; i += 50) {
    const chunk = ids.slice(i, i + 50);
    const r = await httpsJson(`${CF_API}/v1/mods/files`, {
      method: "POST",
      headers: { ...H, "Content-Type": "application/json" },
      body: JSON.stringify({ fileIds: chunk }),
    });
    for (const file of r.data || []) resolved.set(file.id, file);
  }

  // Empreinte SHA-1 fournie par CurseForge (algo 1) : signée avec le manifeste,
  // elle permet au launcher de vérifier chaque .jar téléchargé (CDN ou fallback).
  const sha1Of = (file) => {
    const h = (file.hashes || []).find((x) => x.algo === 1);
    return h ? String(h.value).toLowerCase() : null;
  };
  const ovCfg = loadOverrides();
  const overrides = ovCfg.mods;
  let overridden = 0;
  const mods = manifest.files.map((f) => {
    // Override de version : remplace ce mod par la version épinglée, hébergée
    // ici. url=null => le launcher la prend sur CE serveur (/mods/<fileName>) et
    // vérifie l'empreinte (signée). Remplace l'entrée du modpack : pas de doublon.
    const ov = overrides[String(f.projectID)];
    if (ov && ov.fileName) {
      overridden++;
      return {
        fileId: f.fileID,
        fileName: ov.fileName,
        url: null,
        size: Number(ov.size) || 0,
        sha1: ov.sha1 ? String(ov.sha1).toLowerCase() : null,
        fallback: true,
        override: true,
      };
    }
    const file = resolved.get(f.fileID);
    if (!file) return { fileId: f.fileID, fileName: null, url: null, size: 0, sha1: null, fallback: true, missing: true };
    return {
      fileId: file.id,
      fileName: file.fileName,
      url: file.downloadUrl || null, // null => le launcher prendra /mods/<fileName> sur CE serveur
      size: file.fileLength || 0,
      sha1: sha1Of(file),
      fallback: !file.downloadUrl,
    };
  });
  if (overridden) console.log(`[cf] ${overridden} mod(s) override(s) de version appliqué(s)`);

  // Extras : mods AJOUTÉS (absents du modpack CF), hébergés sur CE serveur et
  // vérifiés par empreinte comme les mods bloqués (ex : dépendance oubliée).
  for (const e of ovCfg.extras) {
    if (!e || !e.fileName) continue;
    mods.push({
      fileId: null,
      fileName: path.basename(String(e.fileName)),
      url: null,
      size: Number(e.size) || 0,
      sha1: e.sha1 ? String(e.sha1).toLowerCase() : null,
      fallback: true,
      extra: true,
    });
  }
  if (ovCfg.extras.length) console.log(`[cf] ${ovCfg.extras.length} mod(s) extra(s) ajouté(s)`);

  const blocked = mods.filter((m) => m.fallback).length;
  return {
    ok: true,
    modpackFileId: fileId,
    modpackName: zipName,
    modpackUrl: zipUrl,
    modpackSha1: modpackSha1 ? String(modpackSha1).toLowerCase() : null,
    minecraft: mc,
    forge,
    generatedAt: new Date().toISOString(),
    counts: { total: mods.length, cdn: mods.length - blocked, fallback: blocked },
    mods,
  };
}

let cfCache = null; // { fileId, payload }
let cfBuilding = null;
let cfLastCheck = 0; // dernière vérification de version auprès de CurseForge

// Durée min. entre deux appels CurseForge pour vérifier la version (anti quota-
// drain) : dans cette fenêtre, on sert le cache sans rappeler CF.
const CF_CHECK_TTL = 60000;

async function getCfPayload(force) {
  const key = cfKey();
  if (!key) return { ok: false, error: "Clé CurseForge absente sur le serveur (CF_API_KEY ou cf_key.txt)" };

  // Si on a déjà un cache et qu'aucune nouvelle version n'est sortie -> on le sert.
  if (!force && cfCache) {
    // Anti quota-drain : ne rappelle CF que si le dernier check date de plus de
    // CF_CHECK_TTL. Sinon on sert directement le cache (fraîcheur < 60 s).
    if (Date.now() - cfLastCheck < CF_CHECK_TTL) return cfCache.payload;
    try {
      const proj = await httpsJson(`${CF_API}/v1/mods/${CF_PROJECT_ID}`, {
        headers: { "x-api-key": key, Accept: "application/json" },
      });
      cfLastCheck = Date.now();
      if (proj.data && proj.data.mainFileId === cfCache.fileId) return cfCache.payload;
    } catch {
      return cfCache.payload; // CF injoignable -> on sert le cache
    }
  }
  if (cfBuilding) return cfBuilding;
  cfBuilding = (async () => {
    try {
      const p = await buildCfPayload();
      cfCache = { fileId: p.modpackFileId, payload: p };
      console.log(`[cf] manifeste résolu : ${p.mods.length} mods (${p.counts.cdn} CDN, ${p.counts.fallback} fallback), modpack ${p.modpackName}`);
      return p;
    } catch (e) {
      console.error("[cf] échec :", e.message);
      return cfCache ? cfCache.payload : { ok: false, error: String(e.message || e) };
    } finally {
      cfBuilding = null;
    }
  })();
  return cfBuilding;
}

/* ----------------------- Génération du manifeste pack -------------------- */
function sha1Stream(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash("sha1");
    const s = fs.createReadStream(file);
    s.on("error", reject);
    s.on("data", (d) => h.update(d));
    s.on("end", () => resolve(h.digest("hex")));
  });
}

async function walk(dir, base, out) {
  // A managed entry may also be a single file (options.txt, servers.dat).
  try {
    const st = await fsp.stat(dir);
    if (st.isFile()) {
      out.push({ path: path.relative(base, dir).split(path.sep).join("/"), full: dir, size: st.size });
      return out;
    }
  } catch { return out; }
  let entries;
  try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (e.name.startsWith(".")) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) await walk(full, base, out);
    else {
      const rel = path.relative(base, full).split(path.sep).join("/");
      let size = 0;
      try { size = (await fsp.stat(full)).size; } catch {}
      out.push({ path: rel, full, size });
    }
  }
  return out;
}

let rebuilding = false;
let lastResult = null;
async function rebuildManifest() {
  if (rebuilding) return lastResult || { ok: false, reason: "rebuild déjà en cours" };
  rebuilding = true;
  const t0 = Date.now();
  try {
    let local;
    try { local = JSON.parse(await fsp.readFile(path.join(ROOT, "manifest.json"), "utf-8")); }
    catch {
      rebuilding = false;
      lastResult = { ok: false, reason: "pack/manifest.json introuvable" };
      console.warn("[manifest] " + lastResult.reason);
      return lastResult;
    }
    const mirror = local.mirror || ["mods"];
    const copyOnUpdate = local.copyOnUpdate || [];
    const always = local.always || [];
    const firstInstall = local.firstInstall || [];
    const firstInstallTag = local.firstInstallTag || null;
    const managedDirs = [...new Set([...mirror, ...copyOnUpdate, ...always, ...firstInstall])];

    const oldHashes = new Map();
    try {
      const prev = JSON.parse(await fsp.readFile(MANIFEST, "utf-8"));
      for (const f of prev.files || []) oldHashes.set(f.path + "|" + f.size, f.sha1);
    } catch {}

    const raw = [];
    for (const rel of managedDirs) await walk(path.join(ROOT, rel), ROOT, raw);
    const seen = new Set();

    const files = [];
    let hashed = 0;
    for (const f of raw) {
      if (seen.has(f.path)) continue;
      seen.add(f.path);
      let sha1 = oldHashes.get(f.path + "|" + f.size);
      if (!sha1) { sha1 = await sha1Stream(f.full); hashed++; }
      files.push({ path: f.path, sha1, size: f.size });
    }
    files.sort((a, b) => a.path.localeCompare(b.path));

    const remote = { packVersion: local.packVersion, generatedAt: new Date().toISOString(), mirror, copyOnUpdate, always, firstInstall, firstInstallTag, files };
    const tmp = MANIFEST + ".tmp";
    await fsp.writeFile(tmp, JSON.stringify(remote, null, 2), "utf-8");
    await fsp.rename(tmp, MANIFEST);

    const totalMb = (files.reduce((s, f) => s + f.size, 0) / (1024 * 1024)).toFixed(1);
    lastResult = { ok: true, packVersion: remote.packVersion, files: files.length, hashed, totalMb: Number(totalMb), ms: Date.now() - t0 };
    console.log(`[manifest] régénéré : ${files.length} fichiers (${totalMb} Mo), ${hashed} (re)hashés, ${lastResult.ms} ms`);
    return lastResult;
  } catch (e) {
    lastResult = { ok: false, reason: String(e && e.message ? e.message : e) };
    console.error("[manifest] échec :", lastResult.reason);
    return lastResult;
  } finally {
    rebuilding = false;
  }
}

/* ------------------------------ Serveur HTTP ----------------------------- */
// Anti-spam sur les routes coûteuses (protège le quota API et le CPU/disque).
let lastForcedCf = 0;
let lastRebuild = 0;

const server = http.createServer(async (req, res) => {
  let urlPath;
  try { urlPath = decodeURIComponent(req.url.split("?")[0]); }
  catch { res.writeHead(400).end("Bad request"); return; }

  // Proxy CurseForge.
  if (urlPath === "/cf/manifest") {
    let force = /[?&]refresh\b/.test(req.url);
    // Le forçage n'est honoré qu'une fois toutes les 30 s (évite qu'un client
    // ne boucle sur ?refresh pour vider le quota CurseForge et la bande passante).
    if (force) {
      if (Date.now() - lastForcedCf < 30000) force = false;
      else lastForcedCf = Date.now();
    }
    const p = await getCfPayload(force);
    res.writeHead(p && p.ok ? 200 : 503, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-cache" });
    res.end(p && p.ok ? signResponse(p) : JSON.stringify(p));
    return;
  }

  // Régénération du manifeste du pack à la demande (limitée à 1 fois / 15 s).
  if (urlPath === "/rebuild") {
    if (Date.now() - lastRebuild < 15000) {
      res.writeHead(429, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ ok: false, reason: "rate limited" }));
      return;
    }
    lastRebuild = Date.now();
    const r = await rebuildManifest();
    res.writeHead(r.ok ? 200 : 500, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(r, null, 2));
    return;
  }

  // Fichiers statiques.
  const safe = path.normalize(urlPath).replace(/^(\.\.[/\\])+/, "").replace(/^[/\\]+/, "");
  const filePath = path.join(ROOT, safe);
  // Confinement strict à ROOT (le +sep évite qu'un dossier frère "ROOT-x" passe).
  if (filePath !== ROOT && !filePath.startsWith(ROOT + path.sep)) { res.writeHead(403).end("Forbidden"); return; }
  // Ne jamais servir de fichiers sensibles (clé API, secrets, dotfiles).
  const baseName = path.basename(filePath).toLowerCase();
  if (baseName === "cf_key.txt" || baseName.startsWith(".") || /\.(key|pem|env)$/i.test(baseName)) {
    res.writeHead(404).end("Not found"); return;
  }

  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) { res.writeHead(404).end("Not found"); return; }
    const type = TYPES[path.extname(filePath).toLowerCase()] || "application/octet-stream";
    res.writeHead(200, { "Content-Type": type, "Content-Length": stat.size, "Cache-Control": "no-cache" });
    fs.createReadStream(filePath).pipe(res);
  });
});

server.listen(PORT, HOST, () => {
  console.log("================================================");
  console.log(" Serveur pack RE:CRAFT démarré");
  console.log("   dossier servi : " + ROOT);
  console.log("   écoute        : http://" + HOST + ":" + PORT);
  console.log("   pack manifest : /manifest.remote.json   (régénérer: /rebuild)");
  console.log("   proxy CF      : /cf/manifest" + (cfKey() ? "" : "   [CLÉ CF ABSENTE -> ajoute cf_key.txt]"));
  console.log("   signature     : " + (privKey() ? "Ed25519 active" : "[CLÉ PRIVÉE ABSENTE -> manifeste non signé]"));
  console.log("================================================");
  if (fs.existsSync(ROOT)) {
    console.log("[manifest] régénération au démarrage…");
    rebuildManifest();
  } else {
    console.warn("\n[!] Dossier 'pack' introuvable à côté de index.js — envoie ton dossier pack/.\n");
  }
  if (cfKey()) {
    console.log("[cf] préchauffage du manifeste CurseForge…");
    getCfPayload(true).catch(() => {});
  }
});

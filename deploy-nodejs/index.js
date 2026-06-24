"use strict";

/**
 * Serveur d'hébergement du modpack RE:CRAFT pour instance Node.js (Pterodactyl/AMP).
 * Sert le dossier ./pack (placé À CÔTÉ de ce fichier) en HTTP, sans dépendance.
 *
 * NOUVEAU : régénère AUTOMATIQUEMENT `manifest.remote.json` au démarrage en
 * scannant les fichiers réellement présents. Workflow admin = juste :
 *   1. modifier les mods/configs dans le dossier pack/ de l'instance ;
 *   2. REDÉMARRER l'instance (ou appeler GET /rebuild).
 * -> les joueurs reçoivent les changements au prochain lancement du launcher.
 *
 * (Le launcher se fie au manifeste, PAS au contenu live du dossier : sans
 *  régénération, les nouveaux mods ne seraient pas téléchargés et les mods
 *  retirés provoqueraient une erreur "Pack incomplet" côté joueur.)
 *
 * Écoute sur 0.0.0.0 et le port fourni par le panel (SERVER_PORT), sinon 7777.
 */

const http = require("http");
const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");
const crypto = require("crypto");

const HOST = "0.0.0.0";
const PORT = Number(process.env.SERVER_PORT || process.env.PORT || 7777);
// Dossier servi : ./pack par défaut (modifiable via la variable PACK_DIR).
const ROOT = path.resolve(process.env.PACK_DIR || path.join(__dirname, "pack"));
const MANIFEST = path.join(ROOT, "manifest.remote.json");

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

/* ----------------------- Génération du manifeste ------------------------- */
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
  let entries;
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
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
    const localManifestPath = path.join(ROOT, "manifest.json");
    let local;
    try {
      local = JSON.parse(await fsp.readFile(localManifestPath, "utf-8"));
    } catch {
      rebuilding = false;
      lastResult = { ok: false, reason: "pack/manifest.json introuvable — manifeste NON régénéré" };
      console.warn("[manifest] " + lastResult.reason);
      return lastResult;
    }

    const mirror = local.mirror || ["mods"];
    const copyOnUpdate = local.copyOnUpdate || [];
    const managedDirs = [...mirror, ...copyOnUpdate];

    // Réutilise les SHA-1 existants quand le chemin+taille sont inchangés
    // (cohérent avec la synchro par TAILLE côté launcher) -> redémarrage rapide.
    const oldHashes = new Map();
    try {
      const prev = JSON.parse(await fsp.readFile(MANIFEST, "utf-8"));
      for (const f of prev.files || []) oldHashes.set(f.path + "|" + f.size, f.sha1);
    } catch {}

    const raw = [];
    for (const rel of managedDirs) await walk(path.join(ROOT, rel), ROOT, raw);

    const files = [];
    let hashed = 0;
    for (const f of raw) {
      let sha1 = oldHashes.get(f.path + "|" + f.size);
      if (!sha1) { sha1 = await sha1Stream(f.full); hashed++; }
      files.push({ path: f.path, sha1, size: f.size });
    }
    files.sort((a, b) => a.path.localeCompare(b.path));

    const remote = {
      packVersion: local.packVersion,
      generatedAt: new Date().toISOString(),
      mirror,
      copyOnUpdate,
      files,
    };

    // Écriture atomique (tmp + rename) pour ne jamais servir un manifeste partiel.
    const tmp = MANIFEST + ".tmp";
    await fsp.writeFile(tmp, JSON.stringify(remote, null, 2), "utf-8");
    await fsp.rename(tmp, MANIFEST);

    const totalMb = (files.reduce((s, f) => s + f.size, 0) / (1024 * 1024)).toFixed(1);
    const ms = Date.now() - t0;
    lastResult = { ok: true, packVersion: remote.packVersion, files: files.length, hashed, totalMb: Number(totalMb), ms };
    console.log(`[manifest] régénéré : ${files.length} fichiers (${totalMb} Mo), ${hashed} (re)hashés, ${ms} ms, packVersion ${remote.packVersion}`);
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
const server = http.createServer(async (req, res) => {
  let urlPath;
  try {
    urlPath = decodeURIComponent(req.url.split("?")[0]);
  } catch {
    res.writeHead(400).end("Bad request");
    return;
  }

  // Endpoint utilitaire : régénère le manifeste à la demande (sans redémarrer).
  if (urlPath === "/rebuild") {
    const r = await rebuildManifest();
    res.writeHead(r.ok ? 200 : 500, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(r, null, 2));
    return;
  }

  // Neutralise le path traversal (../) et les slashs de tête.
  const safe = path
    .normalize(urlPath)
    .replace(/^(\.\.[/\\])+/, "")
    .replace(/^[/\\]+/, "");
  const filePath = path.join(ROOT, safe);

  if (!filePath.startsWith(ROOT)) {
    res.writeHead(403).end("Forbidden");
    return;
  }

  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404).end("Not found");
      return;
    }
    const type = TYPES[path.extname(filePath).toLowerCase()] || "application/octet-stream";
    res.writeHead(200, {
      "Content-Type": type,
      "Content-Length": stat.size,
      "Cache-Control": "no-cache",
    });
    fs.createReadStream(filePath).pipe(res);
  });
});

server.listen(PORT, HOST, () => {
  console.log("================================================");
  console.log(" Serveur pack RE:CRAFT démarré");
  console.log("   dossier servi : " + ROOT);
  console.log("   écoute        : http://" + HOST + ":" + PORT);
  console.log("   manifeste     : /manifest.remote.json");
  console.log("   régénérer     : /rebuild  (ou redémarrer l'instance)");
  console.log("================================================");
  if (!fs.existsSync(ROOT)) {
    console.warn("\n[!] ATTENTION : le dossier 'pack' est introuvable à côté de index.js.");
    console.warn("    Envoie ton dossier pack/ dans le même répertoire que ce fichier.\n");
    return;
  }
  // Régénère le manifeste au démarrage (en arrière-plan : l'écoute est déjà active).
  console.log("[manifest] régénération au démarrage…");
  rebuildManifest();
});

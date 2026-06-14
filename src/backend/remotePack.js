"use strict";

const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");
const crypto = require("crypto");

/**
 * Mise à jour du modpack depuis le serveur web.
 *
 * Optimisations (audit) :
 *  - Marker DÉDIÉ (.recraft-remote.json) indépendant du pack local.
 *  - Vérification par TAILLE (stat) au lieu de re-hasher tous les mods à
 *    chaque lancement : seuls les fichiers manquants ou de taille différente
 *    sont (re)téléchargés.
 *  - Téléchargements PARALLÈLES (concurrence bornée).
 *  - Vérification d'intégrité SHA-1 uniquement sur les fichiers téléchargés
 *    (en streaming, sans charger le fichier entier en RAM).
 */

const REMOTE_MARKER = ".recraft-remote.json";
const CONCURRENCY = 6;

function joinUrl(base, rel) {
  return base.replace(/\/+$/, "") + "/" + rel.replace(/^\/+/, "");
}

function sha1Stream(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash("sha1");
    const s = fs.createReadStream(file);
    s.on("error", reject);
    s.on("data", (d) => h.update(d));
    s.on("end", () => resolve(h.digest("hex")));
  });
}

async function listLocalFiles(dir, base, out) {
  let entries;
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.name.startsWith(".")) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) await listLocalFiles(full, base, out);
    else out.push(path.relative(base, full).split(path.sep).join("/"));
  }
  return out;
}

async function fetchJson(url) {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status} sur ${url}`);
  return res.json();
}

async function downloadTo(url, dest) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} sur ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  await fsp.writeFile(dest, buf);
}

async function readMarker(gameDir) {
  try {
    return JSON.parse(await fsp.readFile(path.join(gameDir, REMOTE_MARKER), "utf-8"));
  } catch {
    return { packVersion: null };
  }
}

async function writeMarker(gameDir, version) {
  await fsp.writeFile(
    path.join(gameDir, REMOTE_MARKER),
    JSON.stringify({ packVersion: version, syncedAt: new Date().toISOString() }, null, 2),
    "utf-8"
  );
}

/** Exécute `worker` sur `items` avec une concurrence bornée. */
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

/**
 * @returns {Promise<{ok:boolean, packVersion?:string, downloaded?:number, removed?:number, reason?:string}>}
 */
async function sync(gameDir, remoteCfg, emit) {
  const base = remoteCfg.url;
  emit({ type: "status", payload: "Vérification des mises à jour…" });

  let manifest;
  try {
    manifest = await fetchJson(joinUrl(base, "manifest.remote.json"));
  } catch (e) {
    return { ok: false, reason: e.message };
  }

  const marker = await readMarker(gameDir);
  const isUpdate = marker.packVersion !== manifest.packVersion;
  const mirror = manifest.mirror || ["mods"];
  const copyOnUpdate = manifest.copyOnUpdate || [];
  const files = manifest.files || [];

  const inDirs = (rel, dirs) => dirs.some((d) => rel === d || rel.startsWith(d + "/"));

  // Cibles : tout le miroir + (si nouvelle version) les dossiers copyOnUpdate.
  const targets = files.filter(
    (f) => inDirs(f.path, mirror) || (isUpdate && inDirs(f.path, copyOnUpdate))
  );

  await fsp.mkdir(gameDir, { recursive: true });

  // À télécharger : fichier absent OU taille différente (pas de re-hash global).
  const toDownload = [];
  for (const f of targets) {
    const dest = path.join(gameDir, f.path);
    let stat = null;
    try {
      stat = await fsp.stat(dest);
    } catch {}
    if (!stat || stat.size !== f.size) toDownload.push(f);
  }

  // Téléchargement parallèle + vérification d'intégrité du fichier reçu.
  let done = 0;
  const total = toDownload.length;
  if (total) emit({ type: "status", payload: `Téléchargement du modpack (${total} fichiers)…` });

  await runPool(toDownload, CONCURRENCY, async (f) => {
    const dest = path.join(gameDir, f.path);
    await downloadTo(joinUrl(base, f.path), dest);
    if (f.sha1) {
      const got = await sha1Stream(dest);
      if (got !== f.sha1) throw new Error(`Intégrité échouée pour ${f.path}`);
    }
    done += 1;
    emit({ type: "progress", payload: { type: "modpack", task: done, total } });
  });

  // Suppression dans les dossiers miroir des fichiers absents du manifeste.
  let removed = 0;
  if (files.length) {
    const wanted = new Set(files.filter((f) => inDirs(f.path, mirror)).map((f) => f.path));
    for (const dir of mirror) {
      const localFiles = await listLocalFiles(path.join(gameDir, dir), gameDir, []);
      for (const rel of localFiles) {
        if (!wanted.has(rel)) {
          try {
            await fsp.unlink(path.join(gameDir, rel));
            removed += 1;
          } catch {}
        }
      }
    }
  }

  await writeMarker(gameDir, manifest.packVersion);
  return { ok: true, packVersion: manifest.packVersion, downloaded: total, removed };
}

module.exports = { sync };

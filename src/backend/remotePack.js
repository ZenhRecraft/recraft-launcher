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

// Sécurité : empêche la traversée de chemin. Renvoie le chemin absolu si `rel`
// reste STRICTEMENT dans `baseDir`, sinon null (entrée à rejeter).
function safeResolve(baseDir, rel) {
  if (typeof rel !== "string" || !rel || path.isAbsolute(rel)) return null;
  const baseAbs = path.resolve(baseDir);
  const destAbs = path.resolve(baseAbs, rel);
  if (destAbs !== baseAbs && !destAbs.startsWith(baseAbs + path.sep)) return null;
  return destAbs;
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

function delay(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// Télécharge avec réessais (gère les coupures réseau transitoires).
async function downloadTo(url, dest, attempts = 3) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      await fsp.mkdir(path.dirname(dest), { recursive: true });
      // Windows refuses to overwrite a hidden file in place (EPERM), so the
      // old file is removed first.
      await fsp.rm(dest, { force: true });
      await fsp.writeFile(dest, buf);
      return;
    } catch (e) {
      lastErr = e;
      if (i < attempts - 1) await delay(400 * (i + 1));
    }
  }
  throw lastErr;
}

async function readMarker(gameDir) {
  try {
    return JSON.parse(await fsp.readFile(path.join(gameDir, REMOTE_MARKER), "utf-8"));
  } catch {
    return { packVersion: null };
  }
}

async function writeMarker(gameDir, version, firstInstallTag) {
  await fsp.writeFile(
    path.join(gameDir, REMOTE_MARKER),
    JSON.stringify({ packVersion: version, firstInstallTag, syncedAt: new Date().toISOString() }, null, 2),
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
  const mirror = [...(manifest.mirror || ["mods"])];
  // KubeJS scripts left over from a previous season break the new pack at
  // startup, so they are always mirrored (extra files removed).
  for (const d of ["kubejs/startup_scripts", "kubejs/server_scripts", "kubejs/client_scripts"]) {
    if (!mirror.includes(d)) mirror.push(d);
  }
  const copyOnUpdate = manifest.copyOnUpdate || [];
  // always: re-checked by hash on every launch (server list, menu layout).
  // firstInstall: player settings, written once per firstInstallTag (e.g. a new
  // season), then left to the player even across pack updates.
  const always = manifest.always || [];
  const firstInstall = manifest.firstInstall || [];
  const firstInstallTag = manifest.firstInstallTag || null;
  const applyFirstInstall = !!firstInstallTag && marker.firstInstallTag !== firstInstallTag;
  // Sécurité : rejette toute entrée dont le chemin sortirait de gameDir
  // (traversée). Un serveur/manifeste compromis ne peut donc pas écrire
  // ailleurs (ex : dossier Démarrage de Windows).
  const files = (manifest.files || []).filter((f) => {
    if (f && f.path && safeResolve(gameDir, f.path)) return true;
    if (f && f.path) emit({ type: "log", payload: `Fichier ignoré (chemin non sûr) : ${f.path}` });
    return false;
  });

  const inDirs = (rel, dirs) => dirs.some((d) => rel === d || rel.startsWith(d + "/"));

  // Cibles : le miroir + l'installateur Forge (TOUJOURS, pour qu'il soit
  // récupérable même si supprimé/en quarantaine) + (si nouvelle version) le
  // reste des dossiers copyOnUpdate. La vérif par taille évite tout re-DL inutile.
  const isFirstInstall = (f) => inDirs(f.path, firstInstall);
  const isAlways = (f) => inDirs(f.path, always);
  const targets = files.filter((f) => {
    if (isFirstInstall(f)) return applyFirstInstall;
    return (
      inDirs(f.path, mirror) ||
      inDirs(f.path, ["forge"]) ||
      isAlways(f) ||
      (isUpdate && inDirs(f.path, copyOnUpdate))
    );
  });

  await fsp.mkdir(gameDir, { recursive: true });

  // Modpack change (new firstInstallTag on an existing install): everything the
  // pack manages is wiped first, so nothing from the previous pack (scripts,
  // datapacks, configs, mods) survives. Worlds, screenshots, resource packs,
  // shaders and player mods are kept.
  if (applyFirstInstall && marker.packVersion) {
    emit({ type: "status", payload: "Nouveau modpack : nettoyage de l'ancienne installation…" });
    const keepMods = remoteCfg.userModFileNames instanceof Set ? remoteCfg.userModFileNames : new Set();
    const wipeDirs = ["kubejs", "config", "defaultconfigs", "configureddefaults", "patchouli_books", "modernfix"];
    for (const d of wipeDirs) {
      const abs = safeResolve(gameDir, d);
      if (abs) await fsp.rm(abs, { recursive: true, force: true }).catch(() => {});
    }
    for (const rel of await listLocalFiles(path.join(gameDir, "mods"), gameDir, [])) {
      if (keepMods.has(path.basename(rel))) continue;
      await fsp.unlink(path.join(gameDir, rel)).catch(() => {});
    }
  }

  // À télécharger : fichier absent OU taille différente (pas de re-hash global).
  const toDownload = [];
  for (const f of targets) {
    const dest = path.join(gameDir, f.path);
    let stat = null;
    try {
      stat = await fsp.stat(dest);
    } catch {}
    if (!stat || stat.size !== f.size) toDownload.push(f);
    else if (f.sha1 && (isUpdate || isAlways(f) || (applyFirstInstall && isFirstInstall(f)))) {
      // On a new pack version, house jars are often replaced under the same
      // name, so a matching size is not enough: verify the content too.
      if ((await sha1Stream(dest)) !== f.sha1) toDownload.push(f);
    }
  }

  // Téléchargement parallèle + vérification d'intégrité du fichier reçu.
  let done = 0;
  const total = toDownload.length;
  if (total) emit({ type: "status", payload: `Téléchargement du modpack (${total} fichiers)…` });

  const failed = [];
  await runPool(toDownload, CONCURRENCY, async (f) => {
    const dest = path.join(gameDir, f.path);
    try {
      await downloadTo(joinUrl(base, f.path), dest);
      if (f.sha1) {
        const got = await sha1Stream(dest);
        if (got !== f.sha1) throw new Error("intégrité");
      }
    } catch {
      failed.push(f.path);
      return;
    }
    done += 1;
    emit({ type: "progress", payload: { type: "modpack", task: done, total } });
  });

  // Échec persistant après réessais : le pack hébergé est incomplet/injoignable.
  if (failed.length) {
    const sample = failed.slice(0, 4).join(", ");
    throw new Error(
      `Pack incomplet sur le serveur : ${failed.length} fichier(s) introuvable(s) ` +
        `(ex : ${sample}). Ré-uploade le dossier pack/ COMPLET sur le serveur, puis réessaie.`
    );
  }

  // Suppression dans les dossiers miroir des fichiers absents du manifeste :
  // SAUF les mods ajoutés manuellement par le joueur (préservés).
  const userModNames = remoteCfg.userModFileNames instanceof Set ? remoteCfg.userModFileNames : new Set();
  let removed = 0;
  if (files.length) {
    const wanted = new Set(files.filter((f) => inDirs(f.path, mirror)).map((f) => f.path));
    for (const dir of mirror) {
      const localFiles = await listLocalFiles(path.join(gameDir, dir), gameDir, []);
      for (const rel of localFiles) {
        if (wanted.has(rel)) continue;
        if (userModNames.has(path.basename(rel))) continue; // mod perso -> préservé
        try {
          await fsp.unlink(path.join(gameDir, rel));
          removed += 1;
        } catch {}
      }
    }
  }

  await writeMarker(gameDir, manifest.packVersion, applyFirstInstall ? firstInstallTag : marker.firstInstallTag || null);
  return { ok: true, packVersion: manifest.packVersion, downloaded: total, removed };
}

module.exports = { sync };

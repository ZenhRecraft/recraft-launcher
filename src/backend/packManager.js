"use strict";

const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");
const paths = require("./paths");

/**
 * Gestion du modpack LOCAL embarqué (chemin de secours).
 *
 * Utilisé uniquement quand la synchro distante est désactivée ou injoignable.
 * Le dossier `pack/` (source de vérité de l'admin) est synchronisé vers
 * l'instance de jeu. I/O asynchrone (fs.promises) pour ne pas bloquer le
 * process principal. Marker DÉDIÉ, distinct de celui de la synchro distante.
 */

const LOCAL_MARKER = ".recraft-local.json";

const DEFAULT_MANIFEST = {
  packVersion: "1.0.0",
  mirror: ["mods"],
  copyOnUpdate: [
    "config", "defaultconfigs", "kubejs", "scripts", "resourcepacks", "shaderpacks",
    "patchouli_books", "quests_structures", "fancymenu_data", "skyblockbuilder", "forge",
  ],
};

async function readManifest() {
  try {
    const raw = await fsp.readFile(path.join(paths.packDir, "manifest.json"), "utf-8");
    return { ...DEFAULT_MANIFEST, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULT_MANIFEST };
  }
}

async function readMarker(gameDir) {
  try {
    return JSON.parse(await fsp.readFile(path.join(gameDir, LOCAL_MARKER), "utf-8"));
  } catch {
    return { packVersion: null };
  }
}

async function writeMarker(gameDir, manifest) {
  await fsp.writeFile(
    path.join(gameDir, LOCAL_MARKER),
    JSON.stringify({ packVersion: manifest.packVersion, syncedAt: new Date().toISOString() }, null, 2),
    "utf-8"
  );
}

/** Liste récursive (chemins relatifs POSIX), en réutilisant les Dirent. */
async function listFiles(dir, base, out) {
  let entries;
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.name.startsWith(".")) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) await listFiles(full, base, out);
    else out.push(path.relative(base, full).split(path.sep).join("/"));
  }
  return out;
}

/** Synchronise src -> dest à l'identique (copie nouveautés/modifs, supprime le reste). */
async function mirrorDir(src, dest) {
  if (!fs.existsSync(src)) return;
  await fsp.mkdir(dest, { recursive: true });

  const srcFiles = new Set(await listFiles(src, src, []));
  const destFiles = await listFiles(dest, dest, []);

  for (const rel of destFiles) {
    if (!srcFiles.has(rel)) {
      try { await fsp.unlink(path.join(dest, rel)); } catch {}
    }
  }

  for (const rel of srcFiles) {
    const s = path.join(src, rel);
    const d = path.join(dest, rel);
    let needsCopy = true;
    try {
      const [ss, ds] = await Promise.all([fsp.stat(s), fsp.stat(d)]);
      needsCopy = ss.size !== ds.size || ss.mtimeMs > ds.mtimeMs;
    } catch {
      needsCopy = true;
    }
    if (needsCopy) {
      await fsp.mkdir(path.dirname(d), { recursive: true });
      await fsp.copyFile(s, d);
    }
  }
}

/**
 * Synchronise le pack local embarqué vers le dossier de jeu.
 * @returns {Promise<{changed:boolean, packVersion:string}>}
 */
async function sync(gameDir, emit) {
  const manifest = await readManifest();
  const marker = await readMarker(gameDir);
  const isUpdate = marker.packVersion !== manifest.packVersion;

  await fsp.mkdir(gameDir, { recursive: true });

  for (const rel of manifest.mirror || []) {
    if (emit) emit({ type: "status", payload: `Préparation : ${rel}…` });
    await mirrorDir(path.join(paths.packDir, rel), path.join(gameDir, rel));
  }

  if (isUpdate) {
    for (const rel of manifest.copyOnUpdate || []) {
      const src = path.join(paths.packDir, rel);
      if (!fs.existsSync(src)) continue;
      await fsp.cp(src, path.join(gameDir, rel), { recursive: true });
    }
  }

  await writeMarker(gameDir, manifest);
  return { changed: isUpdate, packVersion: manifest.packVersion };
}

/** Résout l'installateur Forge : instance de jeu d'abord, puis pack embarqué. */
function resolveForgeInstaller(relativePath, gameDir) {
  if (!relativePath) return null;
  const candidates = [];
  if (gameDir) candidates.push(path.join(gameDir, relativePath));
  candidates.push(path.isAbsolute(relativePath) ? relativePath : path.join(paths.packDir, relativePath));
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

/** Compte les mods installés (instance de jeu) ou embarqués (fallback). */
function countMods(gameDir) {
  for (const dir of [gameDir && path.join(gameDir, "mods"), path.join(paths.packDir, "mods")]) {
    if (!dir) continue;
    try {
      const n = fs.readdirSync(dir).filter((f) => f.endsWith(".jar")).length;
      if (n > 0) return n;
    } catch {}
  }
  return 0;
}

async function readManifestVersion() {
  return (await readManifest()).packVersion;
}

module.exports = { sync, readManifest, readManifestVersion, resolveForgeInstaller, countMods, mirrorDir };

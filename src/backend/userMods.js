"use strict";

const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");
const paths = require("./paths");

/**
 * Mods ajoutés MANUELLEMENT par le joueur (mods client de confort).
 * Stockés dans %APPDATA%/RecraftLauncher/usermods/ : JAMAIS supprimés par la
 * synchro du modpack. Fusionnés dans l'instance à chaque lancement.
 *
 * Sur le disque : "mon-mod.jar" = activé, "mon-mod.jar.disabled" = désactivé.
 *
 * Each season has its own folder (see seasons.js), passed as the last
 * argument. Without it the historic usermods/ folder is used.
 *
 * Author: zenh
 */

const DISABLED = ".disabled";

/** Folder of the personal mods: the given season folder, else the historic one. */
function dirOf(dir) {
  return dir || paths.userModsDir;
}

function ensureDir(dir) {
  fs.mkdirSync(dirOf(dir), { recursive: true });
}

function safeName(name) {
  const b = path.basename(String(name || ""));
  if (!/\.jar$/i.test(b)) throw new Error("Nom de mod invalide (.jar attendu).");
  return b;
}

function sizeOf(p) {
  try { return fs.statSync(p).size; } catch { return 0; }
}

/** Liste les mods perso : [{ name, enabled, size }]. */
function list(dir) {
  const d = dirOf(dir);
  ensureDir(d);
  let entries = [];
  try { entries = fs.readdirSync(d); } catch {}
  const out = [];
  for (const e of entries) {
    if (/\.jar$/i.test(e)) out.push({ name: e, enabled: true, size: sizeOf(path.join(d, e)) });
    else if (e.toLowerCase().endsWith(".jar.disabled"))
      out.push({ name: e.slice(0, -DISABLED.length), enabled: false, size: sizeOf(path.join(d, e)) });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Noms de fichiers des mods ACTIVÉS (pour le keep-set de la synchro + fusion). */
function enabledFileNames(dir) {
  return list(dir).filter((m) => m.enabled).map((m) => m.name);
}

/** Ajoute un .jar (copie dans usermods/). */
function add(srcPath, dir) {
  if (!srcPath || !/\.jar$/i.test(srcPath)) throw new Error("Sélectionne un fichier .jar.");
  const d = dirOf(dir);
  ensureDir(d);
  const base = path.basename(srcPath);
  const dest = path.join(d, base);
  fs.copyFileSync(srcPath, dest);
  try { if (fs.existsSync(dest + DISABLED)) fs.unlinkSync(dest + DISABLED); } catch {}
  return { name: base, enabled: true, size: sizeOf(dest) };
}

/** Supprime un mod perso (activé ou désactivé). */
function remove(name, dir) {
  const base = safeName(name);
  const d = dirOf(dir);
  for (const p of [path.join(d, base), path.join(d, base + DISABLED)]) {
    try { fs.unlinkSync(p); } catch {}
  }
  return true;
}

/** Active / désactive un mod perso (renommage). */
function setEnabled(name, on, dir) {
  const base = safeName(name);
  const en = path.join(dirOf(dir), base);
  const dis = en + DISABLED;
  try {
    if (on) { if (fs.existsSync(dis)) fs.renameSync(dis, en); }
    else if (fs.existsSync(en)) fs.renameSync(en, dis);
  } catch {}
  return true;
}

/**
 * Disables every personal mod when the game target (Minecraft version +
 * loader) changes, e.g. on a new season: mods built for the previous target
 * crash the game. They stay listed so the player can re-enable them.
 * Returns the names that were disabled.
 */
function reconcileTarget(mcVersion, loader, dir) {
  const d = dirOf(dir);
  ensureDir(d);
  const tagFile = path.join(d, ".target");
  const target = `${mcVersion}|${loader || "vanilla"}`;
  let previous = null;
  try { previous = fs.readFileSync(tagFile, "utf-8").trim(); } catch {}
  const disabled = [];
  if (previous !== target) {
    for (const name of enabledFileNames(d)) {
      setEnabled(name, false, d);
      disabled.push(name);
    }
    try { fs.writeFileSync(tagFile, target, "utf-8"); } catch {}
  }
  return disabled;
}

/** Copie les mods perso activés dans l'instance (après la synchro du modpack). */
async function applyTo(gameDir, dir) {
  const d = dirOf(dir);
  const modsDir = path.join(gameDir, "mods");
  await fsp.mkdir(modsDir, { recursive: true });
  let applied = 0;
  for (const name of enabledFileNames(d)) {
    const src = path.join(d, name);
    const dest = path.join(modsDir, name);
    try {
      const ss = await fsp.stat(src);
      let ds = null;
      try { ds = await fsp.stat(dest); } catch {}
      if (!ds || ds.size !== ss.size) await fsp.copyFile(src, dest);
      applied++;
    } catch {}
  }
  return applied;
}

module.exports = { list, enabledFileNames, add, remove, setEnabled, applyTo, reconcileTarget, ensureDir };

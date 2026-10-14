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
 */

const DISABLED = ".disabled";

function ensureDir() {
  fs.mkdirSync(paths.userModsDir, { recursive: true });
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
function list() {
  ensureDir();
  let entries = [];
  try { entries = fs.readdirSync(paths.userModsDir); } catch {}
  const out = [];
  for (const e of entries) {
    if (/\.jar$/i.test(e)) out.push({ name: e, enabled: true, size: sizeOf(path.join(paths.userModsDir, e)) });
    else if (e.toLowerCase().endsWith(".jar.disabled"))
      out.push({ name: e.slice(0, -DISABLED.length), enabled: false, size: sizeOf(path.join(paths.userModsDir, e)) });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Noms de fichiers des mods ACTIVÉS (pour le keep-set de la synchro + fusion). */
function enabledFileNames() {
  return list().filter((m) => m.enabled).map((m) => m.name);
}

/** Ajoute un .jar (copie dans usermods/). */
function add(srcPath) {
  if (!srcPath || !/\.jar$/i.test(srcPath)) throw new Error("Sélectionne un fichier .jar.");
  ensureDir();
  const base = path.basename(srcPath);
  const dest = path.join(paths.userModsDir, base);
  fs.copyFileSync(srcPath, dest);
  try { if (fs.existsSync(dest + DISABLED)) fs.unlinkSync(dest + DISABLED); } catch {}
  return { name: base, enabled: true, size: sizeOf(dest) };
}

/** Supprime un mod perso (activé ou désactivé). */
function remove(name) {
  const base = safeName(name);
  for (const p of [path.join(paths.userModsDir, base), path.join(paths.userModsDir, base + DISABLED)]) {
    try { fs.unlinkSync(p); } catch {}
  }
  return true;
}

/** Active / désactive un mod perso (renommage). */
function setEnabled(name, on) {
  const base = safeName(name);
  const en = path.join(paths.userModsDir, base);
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
function reconcileTarget(mcVersion, loader) {
  ensureDir();
  const tagFile = path.join(paths.userModsDir, ".target");
  const target = `${mcVersion}|${loader || "vanilla"}`;
  let previous = null;
  try { previous = fs.readFileSync(tagFile, "utf-8").trim(); } catch {}
  const disabled = [];
  if (previous !== target) {
    for (const name of enabledFileNames()) {
      setEnabled(name, false);
      disabled.push(name);
    }
    try { fs.writeFileSync(tagFile, target, "utf-8"); } catch {}
  }
  return disabled;
}

/** Copie les mods perso activés dans l'instance (après la synchro du modpack). */
async function applyTo(gameDir) {
  const modsDir = path.join(gameDir, "mods");
  await fsp.mkdir(modsDir, { recursive: true });
  let applied = 0;
  for (const name of enabledFileNames()) {
    const src = path.join(paths.userModsDir, name);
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

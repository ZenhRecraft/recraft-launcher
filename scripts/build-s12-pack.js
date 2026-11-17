"use strict";

/**
 * Builds the self-hosted Season 12 pack (Society: Sunlit Valley base).
 *
 * Sources:
 *  - an unpacked CurseForge client pack (manifest.json + overrides/), already
 *    branded for Recraft, gives the configs, house mods and options;
 *  - a folder of downloaded CurseForge jars plus resolved.json (fileID to
 *    fileName) gives every CurseForge file of the manifest.
 *
 * Output: pack-s12/ with manifest.json + manifest.remote.json. pack-s11/ is
 * never touched. Re-runnable: the output is rebuilt from scratch on each run.
 *
 * Usage:
 *   node scripts/build-s12-pack.js <packDir> <jarsDir> <resolved.json> <packVersion>
 *
 * @author zenh
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const OUT = path.join(__dirname, "..", "pack-s12");

// Player settings: written once per season, then left to the player.
const FIRST_INSTALL = ["options.txt", "config/embeddium-options.json", "config/oculus.properties"];
// Re-checked on every launch.
const ALWAYS = ["servers.dat", "config/fancymenu"];
// Server-authoritative files that must never reach players.
const NEVER_SHIP = ["config/recraftcore/market.json"];
// Client-irrelevant mods dropped from the base pack (server-side login).
const DROP_JARS = [/^NeoAuth-/i];
// FancyMenu layouts are mirrored so layouts from a previous season are removed.
const MIRROR = ["mods", "config/fancymenu/customization"];
const COPY_ON_UPDATE = [
  "config", "defaultconfigs", "configureddefaults", "kubejs", "patchouli_books",
  "modernfix", "resourcepacks", "shaderpacks", "forge",
];
// Forge installer the launcher runs, resolved from minecraft.forgeInstaller.
const FORGE_INSTALLER = path.join(__dirname, "..", "..", "s12", "forge", "forge-1.20.1-47.4.0-installer.jar");
const FIRST_INSTALL_TAG = "s12";

function die(msg) {
  console.error("ERROR: " + msg);
  process.exit(1);
}

function sha1(file) {
  return crypto.createHash("sha1").update(fs.readFileSync(file)).digest("hex");
}

function walk(dir, base, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith(".")) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, base, out);
    else out.push(path.relative(base, full).split(path.sep).join("/"));
  }
  return out;
}

function copy(src, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
}

// Non-jar CurseForge files go to the folder matching their type.
function dirFor(name) {
  if (/\.jar$/i.test(name)) return "mods";
  if (/shader/i.test(name)) return "shaderpacks";
  return "resourcepacks";
}

function main() {
  const [packDir, jarsDir, resolvedPath, packVersion] = process.argv.slice(2);
  if (!packDir || !jarsDir || !resolvedPath || !packVersion) {
    die("usage: node scripts/build-s12-pack.js <packDir> <jarsDir> <resolved.json> <packVersion>");
  }
  const cf = JSON.parse(fs.readFileSync(path.join(packDir, "manifest.json"), "utf-8"));
  console.log(`Base: ${cf.name} ${cf.version} (MC ${cf.minecraft.version}), ${cf.files.length} CurseForge files`);

  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });

  // 1. Overrides.
  const ovr = path.join(packDir, "overrides");
  const ovrFiles = walk(ovr, ovr, []);
  for (const rel of ovrFiles) {
    if (NEVER_SHIP.includes(rel)) continue;
    copy(path.join(ovr, rel), path.join(OUT, rel));
  }
  // The launcher seeds options.txt at the root on first install.
  const seed = path.join(ovr, "configureddefaults", "options.txt");
  if (!fs.existsSync(path.join(OUT, "options.txt")) && fs.existsSync(seed)) copy(seed, path.join(OUT, "options.txt"));
  console.log(`Overrides: ${ovrFiles.length} files`);
  if (!fs.existsSync(FORGE_INSTALLER)) die("Forge installer missing: " + FORGE_INSTALLER);
  copy(FORGE_INSTALLER, path.join(OUT, "forge", path.basename(FORGE_INSTALLER)));

  // 2. CurseForge files.
  const byId = new Map(JSON.parse(fs.readFileSync(resolvedPath, "utf-8")).map((r) => [r.fileID, r.fileName]));
  const missing = [];
  const dropped = [];
  const counts = {};
  for (const f of cf.files) {
    const name = byId.get(f.fileID);
    const src = name && path.join(jarsDir, name);
    if (!src || !fs.existsSync(src)) {
      missing.push(`${f.projectID}/${f.fileID}`);
      continue;
    }
    if (DROP_JARS.some((re) => re.test(name))) {
      dropped.push(name);
      continue;
    }
    const dir = dirFor(name);
    copy(src, path.join(OUT, dir, name));
    counts[dir] = (counts[dir] || 0) + 1;
  }
  if (missing.length) die(`${missing.length} CurseForge file(s) not found: ${missing.join(", ")}`);
  console.log("CurseForge files:", counts, "dropped:", dropped);

  // 3. Sync rules + remote manifest.
  const local = {
    packVersion,
    mirror: MIRROR,
    copyOnUpdate: COPY_ON_UPDATE,
    always: ALWAYS,
    firstInstall: FIRST_INSTALL,
    firstInstallTag: FIRST_INSTALL_TAG,
  };
  fs.writeFileSync(path.join(OUT, "manifest.json"), JSON.stringify(local, null, 2), "utf-8");

  const managed = [...MIRROR, ...COPY_ON_UPDATE, ...ALWAYS, ...FIRST_INSTALL];
  const inManaged = (rel) => managed.some((d) => rel === d || rel.startsWith(d + "/"));
  const all = walk(OUT, OUT, []).filter((rel) => rel !== "manifest.json");
  const unmanaged = all.filter((rel) => !inManaged(rel));
  if (unmanaged.length) console.warn("WARNING: not distributed (outside sync rules):", unmanaged.slice(0, 10));

  const files = all
    .filter(inManaged)
    .sort()
    .map((rel) => {
      const full = path.join(OUT, rel);
      return { path: rel, sha1: sha1(full), size: fs.statSync(full).size };
    });
  const remote = { ...local, generatedAt: new Date().toISOString(), files };
  fs.writeFileSync(path.join(OUT, "manifest.remote.json"), JSON.stringify(remote, null, 2), "utf-8");

  const mb = (files.reduce((s, f) => s + f.size, 0) / 1048576).toFixed(1);
  console.log(`Done: pack-s12/ packVersion ${packVersion}, ${files.length} files (${mb} MB)`);
}

main();

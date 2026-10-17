"use strict";

/**
 * Builds the self-hosted Season 11 pack (temporary, until the CurseForge
 * project is published and approved).
 *
 * Sources:
 *  - the CurseForge client export (manifest.json + overrides/) is the source
 *    of truth for the file list, configs and house mods;
 *  - the CurseForge instance provides the real jars/zips for every CurseForge
 *    file id referenced by the export (mods, resourcepacks, shaderpacks,
 *    datapacks), matched through minecraftinstance.json.
 *
 * Output: pack-s11/ with manifest.json + manifest.remote.json, ready to be
 * uploaded as the pack server's PACK_DIR. Re-runnable: the output is rebuilt
 * from scratch on each run.
 *
 * Usage:
 *   node scripts/build-s11-pack.js <client.zip> <instanceDir> <packVersion> [extraFiles.json]
 *
 * extraFiles.json maps a CurseForge fileID to a local jar path (relative to
 * the JSON file), for files not installed through the instance.
 *
 * @author zenh
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execFileSync } = require("child_process");
const os = require("os");

const OUT = path.join(__dirname, "..", "pack-s11");

// Player settings: written once per season, then left to the player.
const FIRST_INSTALL = [
  "options.txt",
  "config/yosbr/options.txt",
  "config/sodium-options.json",
  "config/sodium-extra-options.json",
  "config/iris.properties",
  "config/immediatelyfast.json",
];
// Re-checked on every launch.
const ALWAYS = ["servers.dat", "config/ServerBrowser/serverbrowser.conf", "config/fancymenu", "config/paxi"];
// Server-authoritative files that must never reach players.
const NEVER_SHIP = ["config/recraftcore/market.json"];
// FancyMenu layouts are mirrored so layouts from a previous season are removed.
const MIRROR = ["mods", "config/fancymenu/customization"];
const COPY_ON_UPDATE = ["config", "defaultconfigs", "modernfix", "datapacks", "resourcepacks", "shaderpacks"];
const FIRST_INSTALL_TAG = "s11";

function die(msg) {
  console.error("ERROR: " + msg);
  process.exit(1);
}

function sha1(file) {
  return crypto.createHash("sha1").update(fs.readFileSync(file)).digest("hex");
}

function walk(dir, base, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    // Dotfiles are skipped like the pack server does (hidden on players' disks).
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

function main() {
  const [zipPath, instDir, packVersion, extraPath] = process.argv.slice(2);
  if (!zipPath || !instDir || !packVersion) {
    die("usage: node scripts/build-s11-pack.js <client.zip> <instanceDir> <packVersion> [extraFiles.json]");
  }

  // 1. Extract the export into a temp dir (tar ships with Windows 10+).
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "s11-"));
  // Use the Windows bsdtar explicitly: a GNU tar from Git Bash reads "C:" as a remote host.
  const tar = process.platform === "win32" ? path.join(process.env.SystemRoot || "C:\Windows", "System32", "tar.exe") : "tar";
  execFileSync(tar, ["-xf", path.resolve(zipPath), "-C", tmp]);
  const cf = JSON.parse(fs.readFileSync(path.join(tmp, "manifest.json"), "utf-8"));
  const loader = (cf.minecraft.modLoaders || []).find((l) => l.primary) || {};
  console.log(`Export: ${cf.name} ${cf.version} (MC ${cf.minecraft.version}, ${loader.id}), ${cf.files.length} CurseForge files`);

  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });

  // 2. Overrides (configs, house mods, options, servers.dat...).
  const ovr = path.join(tmp, "overrides");
  const ovrFiles = fs.existsSync(ovr) ? walk(ovr, ovr, []) : [];
  for (const rel of ovrFiles) {
    if (NEVER_SHIP.includes(rel)) continue;
    copy(path.join(ovr, rel), path.join(OUT, rel));
  }
  console.log(`Overrides: ${ovrFiles.length} files`);

  // 3. CurseForge files, taken from the instance.
  const inst = JSON.parse(fs.readFileSync(path.join(instDir, "minecraftinstance.json"), "utf-8"));
  const byFileId = new Map();
  for (const a of inst.installedAddons || []) {
    const f = a.installedFile || {};
    const dir = (a.categorySection && a.categorySection.path) || "mods";
    byFileId.set(f.id, { name: f.fileNameOnDisk, dir });
  }
  const extra = extraPath ? JSON.parse(fs.readFileSync(extraPath, "utf-8")) : {};
  for (const [id, jar] of Object.entries(extra)) {
    const abs = path.resolve(path.dirname(extraPath), jar);
    // "resourcepacks/x.zip" targets that folder; a bare file name goes to mods.
    const dir = jar.includes("/") ? jar.split("/")[0] : "mods";
    byFileId.set(Number(id), { name: path.basename(abs), dir, src: abs });
  }
  const missing = [];
  const counts = {};
  for (const f of cf.files) {
    const hit = byFileId.get(f.fileID);
    const src = hit && (hit.src || path.join(instDir, hit.dir, hit.name));
    if (!hit || !fs.existsSync(src)) {
      missing.push(`${f.projectID}/${f.fileID}`);
      continue;
    }
    copy(src, path.join(OUT, hit.dir, hit.name));
    counts[hit.dir] = (counts[hit.dir] || 0) + 1;
  }
  if (missing.length) die(`${missing.length} CurseForge file(s) not found in the instance: ${missing.join(", ")}`);
  console.log("CurseForge files:", counts);

  fs.rmSync(tmp, { recursive: true, force: true });

  // 4. Sync rules + remote manifest.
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
  console.log(`Done: pack-s11/ packVersion ${packVersion}, ${files.length} files (${mb} MB)`);
}

main();

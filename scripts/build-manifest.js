"use strict";

/**
 * Génère pack/manifest.remote.json : la liste de tous les fichiers du pack
 * avec leur empreinte SHA-1 et leur taille. C'est ce fichier qui permet aux
 * launchers déjà installés de savoir quoi télécharger/supprimer.
 *
 * Workflow admin pour pousser une mise à jour à TOUS les joueurs :
 *   1. Modifiez pack/ (ajout/retrait de mods, configs…).
 *   2. Incrémentez "packVersion" dans pack/manifest.json.
 *   3. node scripts/build-manifest.js   (ou: npm run build-manifest)
 *   4. Uploadez le dossier pack/ sur votre hébergement, à l'URL configurée
 *      dans config/launcher.json -> remote.url
 *
 * Aucun rebuild du launcher n'est nécessaire : les joueurs se mettent à jour
 * automatiquement au prochain lancement.
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const PACK_DIR = path.join(__dirname, "..", "pack");

function sha1(file) {
  const buf = fs.readFileSync(file);
  return crypto.createHash("sha1").update(buf).digest("hex");
}

function walk(dir, base, out) {
  // A managed entry may also be a single file (options.txt, servers.dat).
  let st;
  try {
    st = fs.statSync(dir);
  } catch {
    return out;
  }
  if (st.isFile()) {
    out.push({ path: path.relative(base, dir).split(path.sep).join("/"), sha1: sha1(dir), size: st.size });
    return out;
  }
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.name.startsWith(".")) continue; // ignore .gitkeep et fichiers cachés
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, base, out);
    else {
      const rel = path.relative(base, full).split(path.sep).join("/");
      out.push({ path: rel, sha1: sha1(full), size: fs.statSync(full).size });
    }
  }
  return out;
}

function main() {
  const manifestPath = path.join(PACK_DIR, "manifest.json");
  const local = JSON.parse(fs.readFileSync(manifestPath, "utf-8"));

  const mirror = local.mirror || ["mods"];
  const copyOnUpdate = local.copyOnUpdate || [];
  const always = local.always || [];
  const firstInstall = local.firstInstall || [];
  const firstInstallTag = local.firstInstallTag || null;
  const managedDirs = [...new Set([...mirror, ...copyOnUpdate, ...always, ...firstInstall])];

  const all = [];
  for (const rel of managedDirs) {
    walk(path.join(PACK_DIR, rel), PACK_DIR, all);
  }
  const files = [...new Map(all.map((f) => [f.path, f])).values()];

  const remote = {
    packVersion: local.packVersion,
    generatedAt: new Date().toISOString(),
    mirror,
    copyOnUpdate,
    always,
    firstInstall,
    firstInstallTag,
    files: files.sort((a, b) => a.path.localeCompare(b.path)),
  };

  const out = path.join(PACK_DIR, "manifest.remote.json");
  fs.writeFileSync(out, JSON.stringify(remote, null, 2), "utf-8");

  const totalMb = (files.reduce((s, f) => s + f.size, 0) / (1024 * 1024)).toFixed(1);
  console.log(`✓ manifest.remote.json généré`);
  console.log(`  packVersion : ${remote.packVersion}`);
  console.log(`  fichiers    : ${files.length} (${totalMb} Mo)`);
  console.log(`\n→ Uploadez maintenant le dossier pack/ sur votre hébergement.`);
}

main();

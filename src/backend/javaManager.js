"use strict";

/**
 * Java géré par le launcher : si le joueur n'a pas le bon Java, on télécharge un
 * JRE (Adoptium/Temurin) une seule fois dans le dossier de données, et on
 * l'utilise. Plus aucune dépendance au Java système du joueur.
 *
 * La version majeure requise dépend du modpack (Minecraft 1.20.1 -> Java 17 ;
 * 1.20.5+ / 1.21+ -> Java 21). Chaque version est installée dans son propre
 * sous-dossier (jre/<major>) pour pouvoir coexister.
 */

const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");
const { spawnSync } = require("child_process");
const AdmZip = require("adm-zip");
const paths = require("./paths");

const JRE_ROOT = path.join(paths.dataDir, "jre");
function jreDir(major) {
  return path.join(JRE_ROOT, String(major));
}

function platformArch() {
  const osMap = { win32: "windows", linux: "linux", darwin: "mac" };
  const archMap = { x64: "x64", arm64: "aarch64" };
  return { osName: osMap[process.platform] || "windows", arch: archMap[process.arch] || "x64" };
}

function javaExeName() {
  return process.platform === "win32" ? "javaw.exe" : "java";
}

/** Cherche récursivement le binaire java(w) dans un dossier (.../bin/java[w]). */
function findJavaBin(dir) {
  const target = javaExeName();
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) stack.push(full);
      else if (e.name === target && path.basename(d) === "bin") return full;
    }
  }
  return null;
}

/** Chemin du Java géré (version <major>) s'il est déjà installé, sinon null. */
function existingManagedJava(major) {
  return findJavaBin(jreDir(major));
}

async function downloadJava(major, emit) {
  const { osName, arch } = platformArch();
  const url = `https://api.adoptium.net/v3/binary/latest/${major}/ga/${osName}/${arch}/jre/hotspot/normal/eclipse`;
  const dir = jreDir(major);

  if (emit) emit({ type: "status", payload: `Téléchargement de Java ${major} (~45 Mo, une seule fois)…` });
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok) throw new Error(`Téléchargement de Java ${major} échoué (HTTP ${res.status}).`);
  const buf = Buffer.from(await res.arrayBuffer());

  await fsp.rm(dir, { recursive: true, force: true });
  await fsp.mkdir(dir, { recursive: true });
  if (emit) emit({ type: "status", payload: `Installation de Java ${major}…` });

  if (process.platform === "win32") {
    new AdmZip(buf).extractAllTo(dir, true);
  } else {
    const tmp = path.join(dir, "jre.tar.gz");
    await fsp.writeFile(tmp, buf);
    const r = spawnSync("tar", ["-xzf", tmp, "-C", dir], { timeout: 180000 });
    if (r.status !== 0) throw new Error(`Extraction de Java ${major} échouée.`);
    try {
      await fsp.unlink(tmp);
    } catch {}
  }

  const bin = findJavaBin(dir);
  if (!bin) throw new Error(`Java ${major} installé mais binaire introuvable.`);
  return bin;
}

/** Renvoie un Java géré de la version <major> (téléchargé si absent). */
async function ensureJava(major, emit) {
  const existing = existingManagedJava(major);
  if (existing) return existing;
  return downloadJava(major, emit);
}

/** Deletes and downloads the managed Java again (repair). */
async function reinstallJava(major, emit) {
  return downloadJava(major, emit);
}

module.exports = { ensureJava, existingManagedJava, reinstallJava };

"use strict";

/**
 * Java géré par le launcher : si le joueur n'a pas Java 17, on télécharge un
 * JRE 17 (Adoptium/Temurin) une seule fois dans le dossier de données, et on
 * l'utilise. Plus aucune dépendance au Java système du joueur.
 */

const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");
const { spawnSync } = require("child_process");
const AdmZip = require("adm-zip");
const paths = require("./paths");

const JRE_DIR = path.join(paths.dataDir, "jre");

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

/** Chemin du Java géré s'il est déjà installé, sinon null. */
function existingManagedJava() {
  return findJavaBin(JRE_DIR);
}

async function downloadJava17(emit) {
  const { osName, arch } = platformArch();
  const url = `https://api.adoptium.net/v3/binary/latest/17/ga/${osName}/${arch}/jre/hotspot/normal/eclipse`;

  if (emit) emit({ type: "status", payload: "Téléchargement de Java 17 (~45 Mo, une seule fois)…" });
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok) throw new Error("Téléchargement de Java 17 échoué (HTTP " + res.status + ").");
  const buf = Buffer.from(await res.arrayBuffer());

  await fsp.rm(JRE_DIR, { recursive: true, force: true });
  await fsp.mkdir(JRE_DIR, { recursive: true });
  if (emit) emit({ type: "status", payload: "Installation de Java 17…" });

  if (process.platform === "win32") {
    new AdmZip(buf).extractAllTo(JRE_DIR, true);
  } else {
    const tmp = path.join(JRE_DIR, "jre.tar.gz");
    await fsp.writeFile(tmp, buf);
    const r = spawnSync("tar", ["-xzf", tmp, "-C", JRE_DIR], { timeout: 180000 });
    if (r.status !== 0) throw new Error("Extraction de Java 17 échouée.");
    try {
      await fsp.unlink(tmp);
    } catch {}
  }

  const bin = findJavaBin(JRE_DIR);
  if (!bin) throw new Error("Java 17 installé mais binaire introuvable.");
  return bin;
}

/** Renvoie un Java 17 géré (téléchargé si absent). */
async function ensureJava17(emit) {
  const existing = existingManagedJava();
  if (existing) return existing;
  return downloadJava17(emit);
}

module.exports = { ensureJava17, existingManagedJava };

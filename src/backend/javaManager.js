"use strict";

/**
 * Java géré par le launcher : si le joueur n'a pas le bon Java, on télécharge un
 * JRE (Azul Zulu, sinon Microsoft OpenJDK) une seule fois dans le dossier de
 * données, et on l'utilise. Plus aucune dépendance au Java système du joueur.
 *
 * La version majeure requise dépend du modpack (Minecraft 1.20.1 -> Java 17 ;
 * 1.20.5+ / 1.21+ -> Java 21). Chaque version est installée dans son propre
 * sous-dossier (jre/<major>) pour pouvoir coexister.
 */

const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");
const crypto = require("crypto");
const { spawnSync } = require("child_process");
const AdmZip = require("adm-zip");
const paths = require("./paths");

const JRE_ROOT = path.join(paths.dataDir, "jre");
function jreDir(major) {
  return path.join(JRE_ROOT, String(major));
}

const AZUL_API = "https://api.azul.com/metadata/v1/zulu/packages/";
const MICROSOFT_BASE = "https://aka.ms/download-jdk/";
const META_TIMEOUT_MS = 20000;
const DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000;

const isWindows = process.platform === "win32";
const isMac = process.platform === "darwin";
const archiveExt = isWindows ? "zip" : "tar.gz";
const cpuArch = process.arch === "arm64" ? "aarch64" : "x64";

async function request(url, timeoutMs) {
  const res = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res;
}

/**
 * Java vendors, tried in order. Each one returns the archive address and the
 * sha256 the vendor publishes for it. One vendor being offline must never keep
 * a player out of the game.
 */
const JAVA_SOURCES = [
  {
    name: "Azul",
    async resolve(major) {
      const query = new URLSearchParams({
        java_version: String(major),
        os: isWindows ? "windows" : isMac ? "macos" : "linux-glibc",
        arch: cpuArch,
        archive_type: archiveExt,
        java_package_type: "jre",
        javafx_bundled: "false",
        crac_supported: "false",
        latest: "true",
        release_status: "ga",
        page_size: "1",
        include_fields: "sha256_hash",
      });
      const list = await (await request(`${AZUL_API}?${query}`, META_TIMEOUT_MS)).json();
      const build = Array.isArray(list) ? list[0] : null;
      if (!build || !build.download_url) throw new Error("aucune version disponible");
      return { url: build.download_url, sha256: build.sha256_hash };
    },
  },
  {
    name: "Microsoft",
    async resolve(major) {
      const os = isWindows ? "windows" : isMac ? "macos" : "linux";
      const url = `${MICROSOFT_BASE}microsoft-jdk-${major}-${os}-${cpuArch}.${archiveExt}`;
      const sum = await (await request(`${url}.sha256sum.txt`, META_TIMEOUT_MS)).text();
      return { url, sha256: sum.trim().split(/\s+/)[0] };
    },
  },
];

/** Downloads the archive from the first vendor that answers with an intact file. */
async function fetchArchive(major, emit) {
  const failures = [];
  for (const source of JAVA_SOURCES) {
    try {
      const { url, sha256 } = await source.resolve(major);
      if (!/^[0-9a-f]{64}$/i.test(sha256 || "")) throw new Error("empreinte absente");
      const buf = Buffer.from(await (await request(url, DOWNLOAD_TIMEOUT_MS)).arrayBuffer());
      const actual = crypto.createHash("sha256").update(buf).digest("hex");
      if (actual !== sha256.toLowerCase()) throw new Error("fichier corrompu");
      return buf;
    } catch (e) {
      const reason = `${source.name} : ${(e && e.message) || e}`;
      failures.push(reason);
      if (emit) emit({ type: "log", payload: `Java ${major} indisponible chez ${reason}` });
    }
  }
  throw new Error(`Téléchargement de Java ${major} échoué (${failures.join(", ")}).`);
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
  const dir = jreDir(major);

  if (emit) emit({ type: "status", payload: `Téléchargement de Java ${major} (~45 Mo, une seule fois)…` });
  const buf = await fetchArchive(major, emit);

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

"use strict";

const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");
const crypto = require("crypto");
const paths = require("./paths");
const { LauncherError, isBanStatus } = require("./errors");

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

const MANIFEST = "manifest.remote.json";
const STATE_FILE = "sync-state.json";
const HEADERS_TIMEOUT_MS = 5000;

/** Error tagged with a failure kind used to pick the player facing code. */
function tagged(kind, message) {
  const e = new Error(message);
  e.kind = kind;
  return e;
}

/** Maps a fetch status to a failure kind (403/429 from our host means a ban). */
function httpKind(status) {
  return isBanStatus(status) ? "ban" : "http";
}

/** Error codes from fs that mean another process (antivirus) grabbed the file. */
function isBlockedFsError(e) {
  return !!e && ["EPERM", "EBUSY", "EACCES", "ENOENT"].includes(e.code);
}

/**
 * Downloads the remote manifest. The pack host must send headers within 5 s.
 * @throws {LauncherError} E-NET-PACK or E-BAN
 */
async function fetchManifest(base) {
  const url = joinUrl(base, MANIFEST);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), HEADERS_TIMEOUT_MS);
  let res;
  try {
    res = await fetch(url, { cache: "no-store", signal: ctrl.signal });
  } catch (e) {
    throw new LauncherError("E-NET-PACK", e && e.name === "AbortError" ? "délai dépassé" : String((e && e.cause && e.cause.code) || (e && e.message) || e));
  } finally {
    clearTimeout(timer);
  }
  if (isBanStatus(res.status)) throw new LauncherError("E-BAN", `HTTP ${res.status}`);
  if (!res.ok) throw new LauncherError("E-NET-PACK", `HTTP ${res.status}`);
  let manifest;
  try {
    manifest = await res.json();
  } catch {
    throw new LauncherError("E-NET-PACK", "manifeste illisible");
  }
  if (!manifest || !Array.isArray(manifest.files)) throw new LauncherError("E-NET-PACK", "manifeste invalide");
  return manifest;
}

/** Total size in bytes of the files listed in a manifest (null if unknown). */
function packBytes(manifest) {
  let total = 0;
  for (const f of (manifest && manifest.files) || []) total += Number(f && f.size) || 0;
  return total > 0 ? total : null;
}

function statePath() {
  return path.join(paths.dataDir, STATE_FILE);
}

/** Last pack version announced by the pack host, kept across runs. */
function readState() {
  try {
    return JSON.parse(fs.readFileSync(statePath(), "utf-8")) || {};
  } catch {
    return {};
  }
}

function writeState(patch) {
  try {
    fs.mkdirSync(paths.dataDir, { recursive: true });
    fs.writeFileSync(statePath(), JSON.stringify({ ...readState(), ...patch }, null, 2), "utf-8");
  } catch {
    /* state is best effort */
  }
}

/**
 * Whether the installed pack may be started without the pack host: only when
 * it matches the last version the host announced. A first install, a local
 * embedded pack or an install older than a known update is refused.
 * @returns {{ok:boolean, installed:string|null, expected:string|null}}
 */
async function offlineStatus(gameDir, url) {
  const marker = await readMarker(gameDir);
  const state = readState();
  const installed = marker.packVersion || null;
  // One announced version per pack host, since each season has its own host.
  // Older launchers kept a single lastRemoteVersion. It still applies to an
  // install of the same season family (same "sNN-" prefix).
  const byUrl = (state.byUrl && typeof state.byUrl === "object" && state.byUrl) || {};
  const legacy = state.lastRemoteVersion || null;
  const family = (v) => String(v || "").split("-")[0];
  const expected = (url && byUrl[url]) ||
    (legacy && installed && family(legacy) === family(installed) ? legacy : installed);
  return { ok: !!installed && installed === expected, installed, expected };
}

function delay(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Downloads with retries and checks the received file. A hash mismatch is
 * retried like a network cut. Throws a tagged error (kind: net, http, ban,
 * hash, av) after the last attempt.
 */
async function downloadTo(url, dest, sha1, attempts = 3) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      let res;
      try {
        res = await fetch(url);
      } catch (e) {
        throw tagged("net", String((e && e.message) || e));
      }
      if (!res.ok) throw tagged(httpKind(res.status), `HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      try {
        await fsp.mkdir(path.dirname(dest), { recursive: true });
        // Windows refuses to overwrite a hidden file in place (EPERM), so the
        // old file is removed first.
        await fsp.rm(dest, { force: true });
        await fsp.writeFile(dest, buf);
      } catch (e) {
        if (e && e.code === "ENOSPC") throw tagged("disk", e.message);
        throw tagged(isBlockedFsError(e) ? "av" : "io", e.message);
      }
      if (sha1) {
        let got;
        try {
          got = await sha1Stream(dest);
        } catch (e) {
          // The file vanished or got locked right after being written.
          throw tagged(isBlockedFsError(e) ? "av" : "io", e.message);
        }
        if (got !== sha1) throw tagged("hash", "empreinte invalide");
      }
      return;
    } catch (e) {
      lastErr = e;
      if (e.kind === "ban" || e.kind === "disk") break;
      if (i < attempts - 1) await delay(400 * (i + 1));
    }
  }
  throw lastErr;
}

/** Picks the error code for a set of failed downloads. */
function failureError(failed) {
  const kinds = new Set(failed.map((f) => f.kind));
  const sample = failed.slice(0, 3).map((f) => f.path).join(", ");
  const detail = `${failed.length} fichier(s), ex ${sample}`;
  if (kinds.has("disk")) return new LauncherError("E-DISK", detail);
  if (kinds.has("ban")) return new LauncherError("E-BAN", detail);
  if (kinds.has("av")) return new LauncherError("E-AV", detail);
  if (kinds.has("hash")) return new LauncherError("E-HASH", detail);
  return new LauncherError("E-NET-PACK", detail);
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
 * Brings the game folder in line with the remote manifest.
 *
 * @param {string} gameDir
 * @param {{url:string, manifest?:object, repair?:boolean, userModFileNames?:Set<string>}} remoteCfg
 *   manifest: already fetched manifest (otherwise fetched here).
 *   repair: hash every managed file, not only new or resized ones.
 * @returns {Promise<{ok:true, packVersion:string, downloaded:number, removed:number, checked:number}>}
 * @throws {LauncherError} E-NET-PACK, E-BAN, E-AV, E-HASH or E-DISK
 */
async function sync(gameDir, remoteCfg, emit) {
  const base = remoteCfg.url;
  const repair = !!remoteCfg.repair;
  emit({ type: "status", payload: repair ? "Vérification complète des fichiers…" : "Vérification des mises à jour…" });

  const manifest = remoteCfg.manifest || (await fetchManifest(base));
  const prevState = readState();
  const byUrl = { ...((prevState.byUrl && typeof prevState.byUrl === "object" && prevState.byUrl) || {}) };
  byUrl[base] = manifest.packVersion || null;
  writeState({ lastRemoteVersion: manifest.packVersion || null, byUrl, seenAt: new Date().toISOString() });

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

  // Repair mode also restores missing copyOnUpdate files (never overwrites
  // existing ones, which the player may have tuned).
  if (repair && !isUpdate) {
    for (const f of files) {
      if (targets.includes(f) || !inDirs(f.path, copyOnUpdate) || isFirstInstall(f)) continue;
      if (!fs.existsSync(path.join(gameDir, f.path))) targets.push(f);
    }
  }

  // À télécharger : fichier absent OU taille différente (pas de re-hash global).
  const toDownload = [];
  let checked = 0;
  for (const f of targets) {
    const dest = path.join(gameDir, f.path);
    let stat = null;
    try {
      stat = await fsp.stat(dest);
    } catch {}
    checked += 1;
    if (repair && checked % 25 === 0) {
      emit({ type: "progress", payload: { type: "verify", task: checked, total: targets.length } });
    }
    if (!stat || stat.size !== f.size) toDownload.push(f);
    else if (f.sha1 && (repair || isUpdate || isAlways(f) || (applyFirstInstall && isFirstInstall(f)))) {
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
      await downloadTo(joinUrl(base, f.path), dest, f.sha1);
    } catch (e) {
      failed.push({ path: f.path, kind: (e && e.kind) || "net" });
      return;
    }
    done += 1;
    emit({ type: "progress", payload: { type: "modpack", task: done, total } });
  });

  // Persistent failure after retries: one error code for the whole batch.
  if (failed.length) {
    emit({ type: "log", payload: "Fichiers en échec : " + failed.map((f) => `${f.path} (${f.kind})`).join(", ") });
    throw failureError(failed);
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
  return { ok: true, packVersion: manifest.packVersion, downloaded: total, removed, checked };
}

module.exports = { sync, fetchManifest, packBytes, offlineStatus, readMarker };

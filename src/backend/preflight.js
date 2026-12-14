"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { LauncherError } = require("./errors");

/**
 * Checks run before any install or update, so a player gets one clear error
 * code instead of a half installed game.
 *
 * @author zenh
 */

const GB = 1024 * 1024 * 1024;
const REACH_TIMEOUT_MS = 5000;

/** Free bytes on the drive holding `dir` (walks up to an existing parent). */
function freeBytes(dir) {
  let p = path.resolve(dir);
  for (;;) {
    try {
      const s = fs.statfsSync(p);
      return Number(s.bavail) * Number(s.bsize);
    } catch {
      const parent = path.dirname(p);
      if (parent === p) return null;
      p = parent;
    }
  }
}

/**
 * @param {string} gameDir
 * @param {number|null} packBytes total pack size from the manifest, null if unknown
 * @param {{diskMarginGb:number, defaultPackSizeGb:number}} rc
 */
function checkDisk(gameDir, packBytes, rc) {
  const free = freeBytes(gameDir);
  if (free === null) return; // cannot measure: do not block
  const pack = packBytes && packBytes > 0 ? packBytes : rc.defaultPackSizeGb * GB;
  const needed = pack + rc.diskMarginGb * GB;
  if (free < needed) {
    throw new LauncherError(
      "E-DISK",
      `${(free / GB).toFixed(1)} Go libres, ${(needed / GB).toFixed(1)} Go nécessaires`
    );
  }
}

/**
 * @param {{ramMaxMb:number}} settings
 * @param {{minPhysicalRamGb:number}} rc
 */
function checkRam(settings, rc) {
  const totalMb = os.totalmem() / (1024 * 1024);
  // Windows reports a bit less than the installed amount (reserved memory),
  // so a 5 percent tolerance avoids refusing a machine sold with exactly the minimum.
  if (totalMb < rc.minPhysicalRamGb * 1024 * 0.95) {
    throw new LauncherError(
      "E-RAM",
      `${(totalMb / 1024).toFixed(1)} Go de mémoire physique, ${rc.minPhysicalRamGb} Go minimum`
    );
  }
  const alloc = settings.ramMaxMb | 0;
  // The OS and the launcher need room too: allocation must leave 1 GB free.
  if (alloc > totalMb - 1024) {
    throw new LauncherError(
      "E-RAM",
      `${alloc} Mo alloués pour ${Math.floor(totalMb)} Mo de mémoire physique`
    );
  }
}

/**
 * HEAD then GET fallback with a 5 s timeout.
 * @returns {Promise<{ok:boolean, status:number, error?:string}>}
 */
async function probe(url) {
  for (const method of ["HEAD", "GET"]) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), REACH_TIMEOUT_MS);
    try {
      const res = await fetch(url, { method, cache: "no-store", signal: ctrl.signal });
      try { await res.body?.cancel(); } catch {}
      if (method === "HEAD" && res.status === 405) continue;
      return { ok: true, status: res.status };
    } catch (e) {
      if (method === "GET") return { ok: false, status: 0, error: e && e.name === "AbortError" ? "timeout" : String(e && e.message || e) };
    } finally {
      clearTimeout(timer);
    }
  }
  return { ok: false, status: 0, error: "unreachable" };
}

/** Download hosts of Minecraft and Forge: any HTTP answer counts as reachable. */
async function checkCdn(urls) {
  for (const url of urls || []) {
    const r = await probe(url);
    if (!r.ok) throw new LauncherError("E-NET-CDN", `${new URL(url).host} ${r.error}`);
  }
}

module.exports = { checkDisk, checkRam, checkCdn, freeBytes, probe, GB };

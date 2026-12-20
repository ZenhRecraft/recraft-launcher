"use strict";

const fs = require("fs");
const path = require("path");
const paths = require("./paths");

/**
 * Remote launcher configuration.
 *
 * Fetched from `<remote.url>/launcher-config.json` (under the pack prefix, so
 * the pack host firewall already allows it). The last good copy is cached in
 * the data folder so a launcher started while the pack host is down keeps the
 * previous values. Missing keys fall back to DEFAULTS.
 *
 * @author zenh
 */

const FILE_NAME = "launcher-config.json";
const CACHE_FILE = path.join(paths.dataDir, "remote-config.json");
const TIMEOUT_MS = 5000;

const DEFAULTS = {
  // Anonymous usage statistics (fire and forget GET).
  telemetry: true,
  telemetryUrl: "https://pack.recraft.fr/t",
  // Player log upload (POST text/plain, answers {"ref":"..."}).
  logUploadUrl: "https://pack.recraft.fr/journal",
  // Hostname used by the Join button and direct connect.
  joinHost: "play.recraft.fr",
  // Multiplayer list written to servers.dat. Only entries with open:true are
  // added. Closed entries are actively removed from the player's list.
  servers: [{ name: "Recraft", address: "play.recraft.fr", open: true }],
  // Pre-flight thresholds.
  minPhysicalRamGb: 6,
  diskMarginGb: 1.5,
  defaultPackSizeGb: 3,
  // Minecraft and Forge download hosts checked before a first install. Any HTTP
  // answer counts as reachable, only network failures are reported.
  cdnCheckUrls: [
    "https://piston-meta.mojang.com/mc/game/version_manifest_v2.json",
    "https://maven.minecraftforge.net/",
  ],
  // Season packs (see seasons.js). defaultSeason is the season installed when
  // the player has not picked one; seasonPacks overrides or adds catalog
  // entries by id. Launchers up to 1.5.13 ignore both keys.
  defaultSeason: "",
  seasonPacks: [],
};

let current = null;
let fetchedThisRun = false;

function sanitize(raw) {
  const out = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const key of Object.keys(DEFAULTS)) {
    if (!(key in raw)) continue;
    const def = DEFAULTS[key];
    const val = raw[key];
    if (Array.isArray(def)) {
      if (Array.isArray(val)) out[key] = val;
    } else if (typeof val === typeof def) {
      out[key] = val;
    }
  }
  return out;
}

function readCache() {
  try {
    return sanitize(JSON.parse(fs.readFileSync(CACHE_FILE, "utf-8")));
  } catch {
    return {};
  }
}

function writeCache(obj) {
  try {
    fs.mkdirSync(paths.dataDir, { recursive: true });
    fs.writeFileSync(CACHE_FILE, JSON.stringify(obj, null, 2), "utf-8");
  } catch {
    /* cache is optional */
  }
}

/** Current merged config (defaults, then cached remote values). */
function get() {
  if (!current) current = { ...DEFAULTS, ...readCache() };
  return current;
}

/**
 * Fetches the remote file once per run. Never throws: on any failure the
 * cached or default values stay in use.
 * @param {string} baseUrl pack base URL (config.remote.url)
 * @param {boolean} [force] fetch again even if already done this run
 */
async function refresh(baseUrl, force = false) {
  if (!baseUrl || (fetchedThisRun && !force)) return get();
  const url = baseUrl.replace(/\/+$/, "") + "/" + FILE_NAME;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { cache: "no-store", signal: ctrl.signal });
    if (res.ok) {
      const clean = sanitize(await res.json());
      writeCache(clean);
      current = { ...DEFAULTS, ...clean };
      fetchedThisRun = true;
    }
  } catch {
    /* offline or host down: keep cached values */
  } finally {
    clearTimeout(timer);
  }
  return get();
}

/**
 * Multiplayer servers split into the ones to show (open) and the addresses
 * to remove from the player's list (closed).
 * @returns {{open:{name:string,address:string}[], closed:string[]}}
 */
function serverLists() {
  const list = Array.isArray(get().servers) ? get().servers : [];
  const open = [];
  const closed = [];
  const seen = new Set();
  list.forEach((s, i) => {
    if (!s || typeof s.address !== "string" || !s.address.trim()) return;
    const address = s.address.trim();
    const key = address.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    if (s.open === true) open.push({ name: String(s.name || `Serveur ${i + 1}`), address });
    else closed.push(key);
  });
  return { open, closed };
}

function joinHost() {
  const h = get().joinHost;
  return typeof h === "string" && h.trim() ? h.trim() : DEFAULTS.joinHost;
}

module.exports = { DEFAULTS, get, refresh, serverLists, joinHost };

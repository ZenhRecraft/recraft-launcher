"use strict";

/**
 * Season packs installed side by side.
 *
 * Each season pack has its own game folder, personal mods folder, Minecraft
 * version, loader, Java major and pack host. Login, RAM and the other
 * settings are shared.
 *
 * The catalog comes from config/launcher.json (`seasonPacks`, `defaultSeason`)
 * and the remote launcher-config.json can override it (same keys), so the
 * owner can change the default season or add a season without a release.
 * The season picked by the player is stored in settings.season. An empty
 * value follows the default season.
 *
 * Author: zenh
 */

const path = require("path");
const paths = require("./paths");
const remoteConfig = require("./remoteConfig");

const ID_RE = /^[a-z0-9][a-z0-9-]{0,19}$/;
const DIR_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;
const INSTALLER_RE = /^forge\/[A-Za-z0-9._+-]+\.jar$/;
const HOST_RE = /^[A-Za-z0-9.-]{1,253}(:\d{1,5})?$/;
const LOADERS = new Set(["forge", "neoforge", "fabric"]);

function str(v, max = 200) {
  return typeof v === "string" && v.length <= max ? v : undefined;
}

/** Keeps only well formed Minecraft fields; installer paths stay inside forge/. */
function cleanMinecraft(mc) {
  if (!mc || typeof mc !== "object" || Array.isArray(mc)) return null;
  const version = str(mc.version, 20);
  const loader = str(mc.loader, 20);
  if (!version || !/^\d+\.\d+(\.\d+)?$/.test(version) || !LOADERS.has(loader)) return null;
  const out = { version, loader };
  for (const k of ["forgeVersion", "neoforgeVersion", "loaderVersionId", "fabricLoader"]) {
    const v = str(mc[k], 60);
    if (v && /^[A-Za-z0-9._+-]+$/.test(v)) out[k] = v;
  }
  for (const k of ["forgeInstaller", "neoforgeInstaller"]) {
    const v = str(mc[k], 120);
    if (v && INSTALLER_RE.test(v)) out[k] = v;
  }
  const jm = Number(mc.javaMajor);
  if (Number.isInteger(jm) && jm >= 8 && jm <= 40) out.javaMajor = jm;
  if (loader === "forge" && !out.forgeInstaller) return null;
  if (loader === "neoforge" && !out.neoforgeInstaller) return null;
  return out;
}

function cleanServers(list) {
  if (!Array.isArray(list)) return undefined;
  const out = [];
  for (const s of list) {
    if (!s || typeof s !== "object") continue;
    const address = str(s.address, 260);
    if (!address || !HOST_RE.test(address.trim())) continue;
    out.push({ name: str(s.name, 60) || "Recraft", address: address.trim(), open: s.open !== false });
  }
  return out;
}

/**
 * Validates one catalog entry (local or remote). Partial entries are allowed
 * when `base` is given: missing fields come from the local entry of the same id.
 * @returns {object|null}
 */
function cleanEntry(raw, base) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const id = str(raw.id, 20);
  if (!id || !ID_RE.test(id)) return null;
  const e = { ...(base || {}), id };
  if (raw.n !== undefined) {
    const n = Number(raw.n);
    if (Number.isInteger(n) && n > 0 && n < 1000) e.n = n;
  }
  for (const k of ["name", "slogan", "style"]) {
    const v = str(raw[k], 400);
    if (v !== undefined) e[k] = v;
  }
  if (raw.url !== undefined) {
    const u = str(raw.url, 300);
    // https only, plain http for a pack served on this machine (tests).
    if (u && (/^https:\/\/[^\s]+$/.test(u) || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/[^\s]*$/.test(u))) {
      e.url = u.replace(/\/+$/, "");
    }
  }
  if (raw.minecraft !== undefined) {
    const mc = cleanMinecraft(raw.minecraft);
    if (mc) e.minecraft = mc;
  }
  for (const k of ["instanceDir", "userModsDir"]) {
    const v = str(raw[k], 40);
    if (v && DIR_RE.test(v)) e[k] = v;
  }
  if (raw.joinHost !== undefined) {
    const h = str(raw.joinHost, 260);
    if (h && HOST_RE.test(h)) e.joinHost = h;
  }
  if (raw.servers !== undefined) {
    const s = cleanServers(raw.servers);
    if (s) e.servers = s;
  }
  if (raw.statusServers !== undefined) {
    const s = cleanServers(raw.statusServers);
    if (s) e.statusServers = s.map(({ name, address }) => ({ name, address }));
  }
  if (raw.enabled === false) e.enabled = false;
  if (!e.n || !e.url || !e.minecraft) return null;
  if (!e.instanceDir) e.instanceDir = "instance-" + id;
  if (!e.userModsDir) e.userModsDir = "usermods-" + id;
  return e;
}

/**
 * Season catalog: local entries, then the remote entries merged by id (a
 * remote entry overrides fields of the local one, or adds a new season).
 * Entries with enabled:false are dropped. Newest season first.
 */
function catalog(config) {
  const byId = new Map();
  for (const raw of Array.isArray(config.seasonPacks) ? config.seasonPacks : []) {
    const e = cleanEntry(raw);
    if (e) byId.set(e.id, e);
  }
  const rc = remoteConfig.get();
  for (const raw of Array.isArray(rc.seasonPacks) ? rc.seasonPacks : []) {
    const id = raw && typeof raw.id === "string" ? raw.id : "";
    const e = cleanEntry(raw, byId.get(id));
    if (e) byId.set(e.id, e);
  }
  return [...byId.values()].filter((e) => e.enabled !== false).sort((a, b) => b.n - a.n);
}

/** Default season id: remote setting first, then the local one, then the newest. */
function defaultId(config, list) {
  const rc = remoteConfig.get();
  for (const id of [rc.defaultSeason, config.defaultSeason]) {
    if (id && list.some((e) => e.id === id)) return id;
  }
  return list.length ? list[0].id : null;
}

/**
 * Active season: the one the player picked if it still exists, else the default.
 * @returns {object|null} catalog entry, null when no catalog is configured
 */
function active(config, settings) {
  const list = catalog(config);
  if (!list.length) return null;
  const picked = settings && settings.season;
  return list.find((e) => e.id === picked) || list.find((e) => e.id === defaultId(config, list));
}

/**
 * Game folder of a season. The season whose instanceDir is "instance" keeps
 * the historic folder (or the custom folder from the settings), so existing
 * installs are not downloaded again. Other seasons get their own folder, next
 * to the custom one when the player chose one.
 */
function gameDirOf(entry, settings) {
  const custom = settings && settings.gameDir && settings.gameDir.trim() ? settings.gameDir.trim() : "";
  if (!entry) return custom || paths.defaultGameDir;
  if (entry.instanceDir === "instance") return custom || paths.defaultGameDir;
  if (custom) return custom.replace(/[\\/]+$/, "") + "-" + entry.id;
  return path.join(paths.dataDir, entry.instanceDir);
}

/** Personal mods folder of a season ("usermods" stays the historic one). */
function userModsDirOf(entry) {
  if (!entry || entry.userModsDir === "usermods") return paths.userModsDir;
  return path.join(paths.dataDir, entry.userModsDir);
}

/**
 * Config as the launch code expects it, for the active season: its minecraft
 * block, pack host, slogan, servers and season number.
 */
function effectiveConfig(config, settings) {
  const entry = active(config, settings);
  if (!entry) return { config, entry: null };
  const eff = {
    ...config,
    minecraft: { ...entry.minecraft },
    remote: { ...(config.remote || {}), enabled: true, url: entry.url },
    seasons: { ...(config.seasons || {}) },
    content: { ...(config.content || {}) },
  };
  if (entry.slogan) eff.content.slogan = entry.slogan;
  if (entry.statusServers && entry.statusServers.length) eff.statusServers = entry.statusServers;
  return { config: eff, entry };
}

/** Join host of a season, else the global one from the remote config. */
function joinHostOf(entry) {
  return (entry && entry.joinHost) || remoteConfig.joinHost();
}

/** Multiplayer list of a season, else the global one from the remote config. */
function serverListsOf(entry) {
  if (entry && Array.isArray(entry.servers) && entry.servers.length) {
    return {
      open: entry.servers.filter((s) => s.open).map(({ name, address }) => ({ name, address })),
      closed: entry.servers.filter((s) => !s.open).map((s) => s.address),
    };
  }
  return remoteConfig.serverLists();
}

/** Short loader label shown to the player, e.g. "NeoForge 21.1.268". */
function loaderLabel(mc) {
  if (!mc) return "";
  if (mc.loader === "fabric") return `Fabric ${mc.fabricLoader || ""}`.trim();
  if (mc.loader === "neoforge") return `NeoForge ${mc.neoforgeVersion || ""}`.trim();
  const v = mc.forgeVersion || (String(mc.forgeInstaller || "").match(/forge-[\d.]+-([\d.]+)-installer/) || [])[1];
  return `Forge ${v || ""}`.trim();
}

module.exports = {
  catalog,
  active,
  defaultId,
  gameDirOf,
  userModsDirOf,
  effectiveConfig,
  joinHostOf,
  serverListsOf,
  loaderLabel,
  cleanEntry,
};

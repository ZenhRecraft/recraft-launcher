"use strict";

const crypto = require("crypto");
const remoteConfig = require("./remoteConfig");

/**
 * Anonymous usage statistics.
 *
 * One fire and forget GET per event, for example
 *   https://pack.recraft.fr/t?e=sync_fail&c=E-NET-PACK&v=1.5.12&os=win32&p=12&s=3f9a0c1d2b4e5f60
 * Parameters are e (event), c (error code, optional), v (launcher version),
 * os (platform), p (pack id or season), s (random id of this run, kept in
 * memory only and never written to disk). No account name, UUID or other
 * persistent identifier is ever sent. Errors are ignored and nothing waits on
 * the request.
 *
 * @author zenh
 */

const EVENTS = new Set([
  "app_start",
  "preflight_fail",
  "login_ok",
  "login_fail",
  "sync_start",
  "sync_ok",
  "sync_fail",
  "repair",
  "launch",
  "game_crash",
  "game_exit",
]);
const TIMEOUT_MS = 3000;
const RUN_ID = crypto.randomBytes(8).toString("hex");

let ctx = { version: "", pack: "", enabled: () => true };

/**
 * @param {{version:string, pack:string|number, enabled:()=>boolean}} c
 *   enabled: reads the player's "Statistiques anonymes" setting
 */
function init(c) {
  ctx = { ...ctx, ...c };
}

/** Builds the URL, or null when telemetry is off. Exposed for tests. */
function buildUrl(event, code) {
  const rc = remoteConfig.get();
  if (!EVENTS.has(event) || rc.telemetry === false || !ctx.enabled()) return null;
  let url;
  try {
    url = new URL(rc.telemetryUrl);
  } catch {
    return null;
  }
  url.searchParams.set("e", event);
  if (code) url.searchParams.set("c", String(code).slice(0, 16));
  url.searchParams.set("v", String(ctx.version || ""));
  url.searchParams.set("os", process.platform);
  url.searchParams.set("p", String(ctx.pack || ""));
  url.searchParams.set("s", RUN_ID);
  return url.toString();
}

/** Sends one event. Never throws, never blocks the caller. */
function track(event, code) {
  let url;
  try {
    url = buildUrl(event, code);
  } catch {
    return;
  }
  if (!url) return;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  fetch(url, { method: "GET", cache: "no-store", signal: ctrl.signal })
    .then((res) => res.body && res.body.cancel().catch(() => {}))
    .catch(() => {})
    .finally(() => clearTimeout(timer));
}

module.exports = { init, track, buildUrl, EVENTS };

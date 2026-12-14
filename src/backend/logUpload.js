"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const remoteConfig = require("./remoteConfig");
const { redactSecrets } = require("./redact");

/**
 * "Envoyer mon journal": uploads the launcher log and the end of the game log
 * so support can read them from a short reference.
 *
 * Contract: POST <logUploadUrl>, Content-Type text/plain; charset=utf-8, body
 * at most 512 KB, headers X-Recraft-Code (error code or "none") and
 * X-Recraft-Version (launcher version). The server answers 2xx with JSON
 * {"ref":"ABC123"}.
 *
 * @author zenh
 */

const MAX_BYTES = 512 * 1024;
const GAME_LOG_LINES = 400;
const BUFFER_LINES = 2000;
const TIMEOUT_MS = 20000;

const lines = [];

/** Keeps the launcher log of this run in memory (main process side). */
function record(line) {
  const ts = new Date().toISOString().slice(11, 19);
  lines.push(`[${ts}] ${String(line)}`);
  if (lines.length > BUFFER_LINES) lines.splice(0, lines.length - BUFFER_LINES);
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Secrets plus the Windows account folder name found in paths. */
function clean(text) {
  let out = redactSecrets(text);
  const home = os.homedir();
  if (home) {
    for (const v of new Set([home, home.replace(/\\/g, "/")])) {
      out = out.replace(new RegExp(escapeRe(v), "gi"), "<home>");
    }
  }
  return out;
}

function tailLines(file, n) {
  try {
    const all = fs.readFileSync(file, "utf-8").split(/\r?\n/);
    return all.slice(-n).join("\n");
  } catch {
    return "(latest.log introuvable)";
  }
}

/** Keeps the end of a string within `max` bytes. */
function tailBytes(s, max) {
  const buf = Buffer.from(s, "utf-8");
  if (buf.length <= max) return s;
  return "(début tronqué)\n" + buf.subarray(buf.length - max + 32).toString("utf-8");
}

/** Builds the exact text that will be sent (shown nowhere else). */
function buildReport({ code, version, gameDir }) {
  const header = [
    `Recraft Launcher ${version}`,
    `Code ${code || "none"}`,
    `OS ${process.platform} ${os.release()} ${process.arch}`,
    `RAM ${Math.round(os.totalmem() / (1024 * 1024))} Mo`,
    "",
  ].join("\n");
  const game = tailBytes(clean(tailLines(path.join(gameDir, "logs", "latest.log"), GAME_LOG_LINES)), 300 * 1024);
  const sectionGame = `===== latest.log (${GAME_LOG_LINES} dernières lignes) =====\n${game}\n`;
  const budget = MAX_BYTES - Buffer.byteLength(header + sectionGame, "utf-8") - 128;
  const launcher = tailBytes(clean(lines.join("\n")), Math.max(1024, budget));
  const sectionLauncher = `===== launcher =====\n${launcher}\n`;
  return tailBytes(header + sectionLauncher + sectionGame, MAX_BYTES);
}

/**
 * @returns {Promise<{ok:true, ref:string}|{ok:false, error:string}>}
 */
async function upload({ code, version, gameDir }) {
  const url = remoteConfig.get().logUploadUrl;
  const body = buildReport({ code, version, gameDir });
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "X-Recraft-Code": /^E-[A-Z-]{2,12}$/.test(code || "") ? code : "none",
        "X-Recraft-Version": String(version || ""),
      },
      body,
      signal: ctrl.signal,
    });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    const json = await res.json().catch(() => null);
    const ref = json && typeof json.ref === "string" ? json.ref.trim() : "";
    if (!/^[A-Za-z0-9-]{3,32}$/.test(ref)) return { ok: false, error: "réponse invalide" };
    return { ok: true, ref };
  } catch (e) {
    return { ok: false, error: e && e.name === "AbortError" ? "délai dépassé" : String((e && e.message) || e) };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { record, upload, buildReport, MAX_BYTES };

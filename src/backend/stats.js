"use strict";

const fs = require("fs");
const paths = require("./paths");

/**
 * Statistiques personnelles suivies PAR LE LAUNCHER (par compte/UUID), stockées
 * dans %APPDATA%/RecraftLauncher/stats.json. Le temps de jeu réel côté serveur
 * n'est pas accessible sans API dédiée : on mesure ici le temps entre le
 * lancement et la fermeture du jeu (honnête, libellé "via le launcher").
 *
 * Forme : { [uuid]: { name, playtimeMs, launches, firstSeen, lastPlayed } }
 */

function readAll() {
  try {
    return JSON.parse(fs.readFileSync(paths.statsFile, "utf-8")) || {};
  } catch {
    return {};
  }
}

function writeAll(all) {
  try {
    fs.mkdirSync(paths.dataDir, { recursive: true });
    fs.writeFileSync(paths.statsFile, JSON.stringify(all, null, 2), "utf-8");
  } catch {}
}

function ensure(all, uuid, name) {
  if (!all[uuid]) {
    all[uuid] = { name: name || "", playtimeMs: 0, launches: 0, firstSeen: Date.now(), lastPlayed: 0 };
  }
  if (name) all[uuid].name = name;
  return all[uuid];
}

/** À appeler quand le jeu démarre réellement. */
function recordLaunch(uuid, name) {
  if (!uuid) return;
  const all = readAll();
  const e = ensure(all, uuid, name);
  e.launches += 1;
  e.lastPlayed = Date.now();
  writeAll(all);
}

/** À appeler à la fermeture du jeu, avec la durée de session (ms). */
function recordSession(uuid, durationMs) {
  if (!uuid || !(durationMs > 0)) return;
  const all = readAll();
  const e = ensure(all, uuid);
  e.playtimeMs += Math.round(durationMs);
  e.lastPlayed = Date.now();
  writeAll(all);
}

/** Stats d'un compte (avec valeurs par défaut). */
function get(uuid) {
  if (!uuid) return null;
  const all = readAll();
  return all[uuid] || { name: "", playtimeMs: 0, launches: 0, firstSeen: Date.now(), lastPlayed: 0 };
}

module.exports = { recordLaunch, recordSession, get };

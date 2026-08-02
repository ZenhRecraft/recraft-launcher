"use strict";

const fs = require("fs");
const paths = require("./paths");

/**
 * Statistiques personnelles suivies PAR LE LAUNCHER (par compte/UUID), stockees
 * dans %APPDATA%/RecraftLauncher/stats.json. Le temps de jeu reel cote serveur
 * n'est pas accessible sans API dediee : on mesure ici le temps entre le
 * lancement et la fermeture du jeu (honnete, libelle "via le launcher").
 *
 * Forme : { [uuid]: { name, playtimeMs, launches, firstSeen, lastPlayed,
 *                     bySeason: { [numeroSaison]: ms } } }
 *
 * bySeason : temps de jeu ventile par saison. Les heures enregistrees AVANT
 * l'ajout de ce suivi sont attribuees a la saison 8 (Project Infinity 0.1) lors
 * de la migration ; les sessions suivantes sont imputees a la saison en cours.
 */

// Saison a laquelle tout l'historique pre-migration est attribue.
const LEGACY_SEASON = "8";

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

// Ajoute bySeason aux anciennes entrees : tout le temps deja compte va a la
// saison 8 (Project Infinity 0.1). Idempotent.
function migrate(e) {
  if (e && !e.bySeason) {
    e.bySeason = {};
    if (e.playtimeMs > 0) e.bySeason[LEGACY_SEASON] = e.playtimeMs;
  }
  return e;
}

function defaults(name) {
  return {
    name: name || "",
    playtimeMs: 0,
    launches: 0,
    firstSeen: Date.now(),
    lastPlayed: 0,
    bySeason: {},
  };
}

function ensure(all, uuid, name) {
  if (!all[uuid]) all[uuid] = defaults(name);
  migrate(all[uuid]);
  if (name) all[uuid].name = name;
  return all[uuid];
}

/** A appeler quand le jeu demarre reellement. */
function recordLaunch(uuid, name) {
  if (!uuid) return;
  const all = readAll();
  const e = ensure(all, uuid, name);
  e.launches += 1;
  e.lastPlayed = Date.now();
  writeAll(all);
}

/**
 * A appeler a la fermeture du jeu, avec la duree de session (ms).
 * `season` (numero, optionnel) impute la duree a une saison precise.
 */
function recordSession(uuid, durationMs, season) {
  if (!uuid || !(durationMs > 0)) return;
  const all = readAll();
  const e = ensure(all, uuid);
  const ms = Math.round(durationMs);
  e.playtimeMs += ms;
  if (season !== undefined && season !== null && season !== "") {
    const key = String(season);
    e.bySeason[key] = (e.bySeason[key] || 0) + ms;
  }
  e.lastPlayed = Date.now();
  writeAll(all);
}

/** Stats d'un compte (avec valeurs par defaut + migration bySeason). */
function get(uuid) {
  if (!uuid) return null;
  const all = readAll();
  const e = all[uuid];
  return e ? migrate(e) : defaults();
}

module.exports = { recordLaunch, recordSession, get };

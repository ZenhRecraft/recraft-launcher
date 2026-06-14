"use strict";

const fs = require("fs");
const os = require("os");
const paths = require("./paths");

/**
 * Réglages utilisateur persistés dans %APPDATA%/RecraftLauncher/settings.json.
 * Ce sont les paramètres "essentiels" d'un launcher : RAM, fenêtre, Java, etc.
 */

function defaultMaxRamMb() {
  // Moitié de la RAM physique, bornée entre 2 et 8 Go par défaut.
  const totalMb = Math.floor(os.totalmem() / (1024 * 1024));
  const half = Math.floor(totalMb / 2);
  return Math.min(8192, Math.max(2048, half));
}

const DEFAULTS = {
  // Mémoire allouée à la JVM (en Mo)
  ramMinMb: 2048,
  ramMaxMb: defaultMaxRamMb(),

  // Fenêtre de jeu
  width: 1280,
  height: 720,
  fullscreen: false,

  // Arguments JVM additionnels (avancé). Chaque argument est séparé par un espace.
  jvmArgs: "-XX:+UseG1GC -XX:MaxGCPauseMillis=50",

  // Chemin Java personnalisé (vide = Java auto/PATH). Forge 1.20.1 = Java 17+.
  javaPath: "",

  // Dossier d'installation du jeu (vide = dossier par défaut)
  gameDir: "",

  // Garder le launcher ouvert après le lancement du jeu
  keepLauncherOpen: false,
};

let cache = null;

function load() {
  if (cache) return cache;
  try {
    const raw = fs.readFileSync(paths.settingsFile, "utf-8");
    cache = { ...DEFAULTS, ...JSON.parse(raw) };
  } catch {
    cache = { ...DEFAULTS };
  }
  return cache;
}

function save(patch) {
  const next = { ...load(), ...patch };
  cache = next;
  fs.mkdirSync(paths.dataDir, { recursive: true });
  fs.writeFileSync(paths.settingsFile, JSON.stringify(next, null, 2), "utf-8");
  return next;
}

function reset() {
  cache = { ...DEFAULTS };
  save({});
  return cache;
}

module.exports = { load, save, reset, DEFAULTS };

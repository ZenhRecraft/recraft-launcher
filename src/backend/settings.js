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

// Arguments JVM optimisés pour Minecraft moddé ("Aikar's flags", G1GC réglé).
// Adaptés à un tas mémoire usuel (~4-12 Go), sans -Xmx/-Xms (gérés à part).
const OPTIMIZED_JVM_ARGS =
  "-XX:+UseG1GC -XX:+ParallelRefProcEnabled -XX:MaxGCPauseMillis=200 " +
  "-XX:+UnlockExperimentalVMOptions -XX:+DisableExplicitGC -XX:+AlwaysPreTouch " +
  "-XX:G1NewSizePercent=30 -XX:G1MaxNewSizePercent=40 -XX:G1HeapRegionSize=8M " +
  "-XX:G1ReservePercent=20 -XX:G1HeapWastePercent=5 -XX:G1MixedGCCountTarget=4 " +
  "-XX:InitiatingHeapOccupancyPercent=15 -XX:G1MixedGCLiveThresholdPercent=90 " +
  "-XX:G1RSetUpdatingPauseTimePercent=5 -XX:SurvivorRatio=32 -XX:+PerfDisableSharedMem " +
  "-XX:MaxTenuringThreshold=1";

// Anciennes valeurs par défaut de jvmArgs ; remplacées automatiquement par les
// flags optimisés (migration douce) si le joueur ne les a jamais personnalisées.
const LEGACY_JVM_ARGS = new Set([
  "",
  "-XX:+UseG1GC -XX:MaxGCPauseMillis=50",
]);

// Version du schéma de réglages : permet d'appliquer des migrations ponctuelles
// (ex: activer keepLauncherOpen par défaut) sans écraser les choix du joueur.
const SETTINGS_VERSION = 2;

const DEFAULTS = {
  // Mémoire allouée à la JVM (en Mo)
  ramMinMb: 2048,
  ramMaxMb: defaultMaxRamMb(),

  // Fenêtre de jeu
  width: 1280,
  height: 720,
  fullscreen: false,

  // Arguments JVM additionnels (avancé). Chaque argument est séparé par un espace.
  jvmArgs: OPTIMIZED_JVM_ARGS,

  // Chemin Java personnalisé (vide = Java auto/PATH). Forge 1.20.1 = Java 17+.
  javaPath: "",

  // Dossier d'installation du jeu (vide = dossier par défaut)
  gameDir: "",

  // Garder le launcher ouvert après le lancement du jeu (coché par défaut)
  keepLauncherOpen: true,

  // Season pack picked on the home screen (empty = the season chosen by the
  // server, remote launcher-config.json defaultSeason).
  season: "",

  // Le serveur RE:CRAFT a-t-il déjà été pré-ajouté à la liste multijoueur ?
  defaultServerAdded: false,

  // Anonymous usage statistics ("Statistiques anonymes"), on by default.
  telemetry: true,
  // One time notice explaining what the statistics contain.
  telemetryNoticeShown: false,

  // Version du schéma (migrations)
  settingsVersion: SETTINGS_VERSION,
};

let cache = null;

// Applique les migrations sur des réglages chargés depuis le disque.
function migrate(s) {
  const prev = s.settingsVersion || 0;
  if (prev < 2) {
    // v2 : flags JVM optimisés (si jamais personnalisés) + launcher gardé ouvert.
    if (LEGACY_JVM_ARGS.has((s.jvmArgs || "").trim())) s.jvmArgs = OPTIMIZED_JVM_ARGS;
    s.keepLauncherOpen = true;
  }
  s.settingsVersion = SETTINGS_VERSION;
  return s;
}

function load() {
  if (cache) return cache;
  try {
    const raw = fs.readFileSync(paths.settingsFile, "utf-8");
    const onDisk = JSON.parse(raw);
    const merged = migrate({ ...DEFAULTS, ...onDisk });
    cache = merged;
    // Persiste la migration une seule fois (si elle a changé quelque chose).
    if ((onDisk.settingsVersion || 0) < SETTINGS_VERSION) {
      try {
        fs.mkdirSync(paths.dataDir, { recursive: true });
        fs.writeFileSync(paths.settingsFile, JSON.stringify(cache, null, 2), "utf-8");
      } catch {}
    }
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

module.exports = { load, save, reset, DEFAULTS, OPTIMIZED_JVM_ARGS };

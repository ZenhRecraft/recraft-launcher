"use strict";

const path = require("path");
const fs = require("fs");
const os = require("os");
const { app } = require("electron");

/**
 * Centralise tous les chemins utilisés par le launcher.
 *
 * - En développement (npm start) : la racine du projet.
 * - En production (app packagée)  : les ressources embarquées + un dossier
 *   de données utilisateur persistant.
 */

const isDev = !app.isPackaged;

// Racine de l'application (là où vivent config/, theme/, src/).
// En prod, app.getAppPath() pointe vers app.asar ; fs lit de façon
// transparente à l'intérieur de l'archive. (NE PAS utiliser resourcesPath/app
// qui n'existe pas quand asar est activé -> config & thème introuvables.)
const appRoot = isDev ? path.join(__dirname, "..", "..") : app.getAppPath();

// En dev : le pack complet (racine du projet). En prod : seul pack/forge est
// embarqué via extraResources (repli hors-ligne) ; les mods/config viennent du
// serveur distant. packDir pointe donc vers resourcesPath/pack en prod.
const packDir = isDev
  ? path.join(__dirname, "..", "..", "pack")
  : path.join(process.resourcesPath, "pack");

// Dossier de données persistant (settings, instance Minecraft, comptes)
const dataDir = path.join(app.getPath("appData"), "RecraftLauncher");

// Instance de jeu (où Minecraft + Forge + mods sont installés/lancés)
const defaultGameDir = path.join(dataDir, "instance");

// Mods ajoutés manuellement par le joueur (préservés à chaque synchro)
const userModsDir = path.join(dataDir, "usermods");

const paths = {
  isDev,
  appRoot,
  packDir,
  dataDir,
  defaultGameDir,
  userModsDir,
  configDir: path.join(appRoot, "config"),
  themeDir: path.join(appRoot, "theme"),
  launcherConfig: path.join(appRoot, "config", "launcher.json"),
  themeCss: path.join(appRoot, "theme", "theme.css"),
  settingsFile: path.join(dataDir, "settings.json"),
  accountFile: path.join(dataDir, "account.json"),
  statsFile: path.join(dataDir, "stats.json"),
};

function ensureDirs() {
  for (const dir of [paths.dataDir, paths.defaultGameDir]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

module.exports = { ...paths, ensureDirs, os };

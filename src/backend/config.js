"use strict";

const fs = require("fs");
const paths = require("./paths");

/**
 * Charge la configuration de branding/contenu du launcher
 * (config/launcher.json). Tout le contenu visible et les infos du modpack
 * y sont définis pour rester éditables sans toucher au code.
 */

const FALLBACK = {
  appName: "Recraft Launcher",
  serverName: "Recraft",
  minecraft: {
    version: "1.21.1",
    loader: "neoforge",
    neoforgeVersion: "21.1.248",
    loaderVersionId: "neoforge-21.1.248",
    neoforgeInstaller: "forge/neoforge-21.1.248-installer.jar",
    javaMajor: 21,
  },
  theme: { colors: {}, background: "assets/background.png", logo: "assets/logo.png" },
  content: { slogan: "", news: [], links: [] },
  server: { address: "" },
  servers: [],
  // Mise à jour distante du modpack (auto-update). Désactivé par défaut.
  remote: { enabled: false, url: "" },
  // Téléchargement du modpack via CurseForge (proxy serveur). Désactivé par défaut.
  curseforge: { enabled: false },
  // Compteur de joueurs en ligne (via API JSON, pas de ping serveur).
  counter: { enabled: false, url: "", jsonPath: "online", refreshSeconds: 60 },
  // Auth Microsoft : client_id d'une app Azure (avec redirect http://localhost)
  // pour la connexion dans le navigateur. Vide = ancienne fenêtre intégrée.
  auth: { clientId: "" },
};

function load() {
  try {
    const raw = fs.readFileSync(paths.launcherConfig, "utf-8");
    return { ...FALLBACK, ...JSON.parse(raw) };
  } catch (e) {
    return { ...FALLBACK };
  }
}

/**
 * Liste normalisée des serveurs de jeu : utilise config.servers s'il existe,
 * sinon retombe sur config.server (rétro-compat). Toujours [{name, address}].
 */
function serversOf(config) {
  const list = Array.isArray(config.servers) ? config.servers : [];
  const seen = new Set();
  const out = [];
  list.forEach((s, i) => {
    if (!s || !s.address || !String(s.address).trim()) return;
    const address = String(s.address).trim();
    const key = address.toLowerCase();
    if (seen.has(key)) return; // dédup par adresse (garde le 1er nom rencontré)
    seen.add(key);
    out.push({ name: s.name || `Serveur ${i + 1}`, address });
  });
  if (out.length) return out;
  const addr = config.server && config.server.address ? String(config.server.address).trim() : "";
  return addr ? [{ name: config.serverName || "Serveur", address: addr }] : [];
}

module.exports = { load, FALLBACK, serversOf };

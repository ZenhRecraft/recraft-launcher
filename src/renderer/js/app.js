"use strict";

/* Renderer : pilote l'UI. Aucun accès Node direct — tout via window.api. */

const $ = (sel) => document.querySelector(sel);
let CONFIG = null;
let THEME_DIR = "";
let connected = false;
let launching = false;

/* ----------------------------- Utilitaires ------------------------- */
function fileUrl(relOrAbs) {
  if (!relOrAbs) return "";
  // Chemin relatif au dossier theme/.
  const path = relOrAbs.replace(/\\/g, "/");
  if (/^([a-zA-Z]:|\/)/.test(path)) return "file:///" + path.replace(/^\/+/, "");
  return "file:///" + (THEME_DIR.replace(/\\/g, "/") + "/" + path).replace(/^\/+/, "");
}

function setStatus(text) { $("#status-text").textContent = text || ""; }

// Ajout via noeud texte (évite la concaténation O(n²)) + buffer borné.
function appendLog(line) {
  const log = $("#log");
  log.appendChild(document.createTextNode(line + "\n"));
  while (log.childNodes.length > 400) log.removeChild(log.firstChild);
  if (!log.classList.contains("hidden")) log.scrollTop = log.scrollHeight;
}

// Réserve dynamiquement la largeur réelle de la zone compte/compteur (haut droite)
// pour que le contenu de l'accueil ne passe jamais dessous.
function updateToprightReserve() {
  requestAnimationFrame(() => {
    const el = document.querySelector(".topright");
    if (el) document.documentElement.style.setProperty("--topright-w", el.offsetWidth + "px");
  });
}

/* --------------------------- Application thème --------------------- */
function applyTheme(themeCss) {
  const t = CONFIG.theme || {};
  const root = document.documentElement;

  // Variables de couleur définies dans launcher.json.
  for (const [k, v] of Object.entries(t.colors || {})) {
    root.style.setProperty(k, v);
  }
  // Image de fond + logo.
  if (t.background) root.style.setProperty("--bg-image", `url("${fileUrl(t.background)}")`);
  if (t.backgroundSize) root.style.setProperty("--bg-size", t.backgroundSize);
  if (t.logo) $("#logo").src = fileUrl(t.logo);

  // CSS éditable de l'utilisateur (a le dernier mot).
  $("#theme-style").textContent = themeCss || "";
}

/* --------------------------- Contenu / branding -------------------- */
function applyContent() {
  const c = CONFIG.content || {};
  $("#titlebar-title").textContent = CONFIG.appName || "Recraft Launcher";
  $("#brand-name").textContent = CONFIG.serverName || "Recraft";
  document.title = CONFIG.appName || "Recraft Launcher";
  $("#slogan").textContent = c.slogan || "";

  // News
  const news = $("#news");
  news.innerHTML = "";
  for (const n of c.news || []) {
    const card = document.createElement("div");
    card.className = "news-card";
    card.innerHTML = `<h3></h3><div class="date"></div><p></p>`;
    card.querySelector("h3").textContent = n.title || "";
    card.querySelector(".date").textContent = n.date || "";
    card.querySelector("p").textContent = n.body || "";
    news.appendChild(card);
  }

  // Liens
  const links = $("#links");
  links.innerHTML = "";
  for (const l of c.links || []) {
    const a = document.createElement("a");
    a.textContent = l.label || l.url;
    a.href = "#";
    a.onclick = (e) => { e.preventDefault(); window.api.openExternal(l.url); };
    links.appendChild(a);
  }
}

/* ----------------------------- Navigation -------------------------- */
function setupNav() {
  document.querySelectorAll(".nav-item").forEach((btn) => {
    btn.onclick = () => {
      document.querySelectorAll(".nav-item").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      const view = btn.dataset.view;
      $("#view-home").classList.toggle("hidden", view !== "home");
      $("#view-settings").classList.toggle("hidden", view !== "settings");
    };
  });
}

/* ----------------------------- Réglages ---------------------------- */
async function loadSettingsUI() {
  const s = await window.api.getSettings();
  $("#ramMaxMb").value = s.ramMaxMb;
  $("#ramMinMb").value = s.ramMinMb;
  $("#width").value = s.width;
  $("#height").value = s.height;
  $("#fullscreen").checked = s.fullscreen;
  $("#jvmArgs").value = s.jvmArgs;
  $("#javaPath").value = s.javaPath;
  $("#gameDir").value = s.gameDir;
  $("#keepLauncherOpen").checked = s.keepLauncherOpen;

  $("#ramMaxMb").oninput = syncRam;
  $("#ramMinMb").oninput = syncRam;
  syncRam();
}

// Maintient ramMin <= ramMax (sinon la JVM refuse de démarrer) et met à jour l'affichage.
function syncRam() {
  const max = +$("#ramMaxMb").value;
  let min = +$("#ramMinMb").value;
  if (min > max) { min = max; $("#ramMinMb").value = max; }
  $("#ramMaxOut").textContent = max;
  $("#ramMinOut").textContent = min;
}

function setupSettingsActions() {
  $("#save-settings").onclick = async () => {
    syncRam();
    await window.api.saveSettings({
      ramMaxMb: +$("#ramMaxMb").value,
      ramMinMb: +$("#ramMinMb").value,
      width: +$("#width").value,
      height: +$("#height").value,
      fullscreen: $("#fullscreen").checked,
      jvmArgs: $("#jvmArgs").value,
      javaPath: $("#javaPath").value,
      gameDir: $("#gameDir").value,
      keepLauncherOpen: $("#keepLauncherOpen").checked,
    });
    const hint = $("#saved-hint");
    hint.textContent = "✓ Enregistré";
    setTimeout(() => (hint.textContent = ""), 2000);
  };

  $("#reset-settings").onclick = async () => { await window.api.resetSettings(); loadSettingsUI(); };
  $("#pick-java").onclick = async () => {
    const p = await window.api.pickFile([{ name: "Java", extensions: ["exe"] }, { name: "Tous", extensions: ["*"] }]);
    if (p) $("#javaPath").value = p;
  };
  $("#pick-gamedir").onclick = async () => { const p = await window.api.pickDir(); if (p) $("#gameDir").value = p; };
  $("#open-gamedir").onclick = () => window.api.openPath($("#gameDir").value || "");
  $("#reload-theme").onclick = async () => {
    const { config, themeCss } = await window.api.reloadTheme();
    if (config) CONFIG = config;
    applyTheme(themeCss);
    applyContent();
    updateToprightReserve();
  };
}

/* --------------------------- Authentification ---------------------- */
// Affiche le skin du joueur avec repli si un service est indisponible.
// (onerror attaché en JS : la CSP bloque les handlers inline.)
function setupSkin(img, uuid) {
  if (!img || !uuid) return;
  const sources = [
    `https://mc-heads.net/body/${uuid}`,
    `https://api.mineatar.io/body/full/${uuid}?scale=8`,
  ];
  let i = 0;
  img.onerror = () => {
    i += 1;
    if (i < sources.length) img.src = sources[i];
    else img.style.display = "none";
  };
  img.src = sources[0];
}

function renderAccount(profile) {
  const box = $("#device-box");
  if (box) box.classList.add("hidden"); // connexion terminée -> on masque l'overlay
  const el = $("#account");
  if (profile) {
    connected = true;
    el.classList.add("connected");
    el.innerHTML = `
      <img class="skin" id="skin-img" alt="skin"/>
      <div class="acc-info">
        <div class="acc-label">Connecté</div>
        <div class="pseudo">${profile.name}</div>
        <button class="logout" id="btn-logout">Se déconnecter</button>
      </div>`;
    setupSkin($("#skin-img"), profile.uuid);
    $("#btn-logout").onclick = async () => {
      await window.api.authLogout();
      connected = false;
      renderAccount(null);
    };
  } else {
    connected = false;
    el.classList.remove("connected");
    el.innerHTML = `<button class="btn" id="btn-login">Se connecter avec Microsoft</button>`;
    $("#btn-login").onclick = doLogin;
  }
  updatePlayButton();
  updateToprightReserve();
}

/* --------------------------- Compteur joueurs ---------------------- */
async function refreshCounter() {
  const el = $("#online-counter");
  try {
    const r = await window.api.getCounter();
    if (r && Number.isFinite(r.count)) {
      el.textContent = `${r.count} en ligne`;
      el.classList.remove("hidden");
      updateToprightReserve();
      return;
    }
  } catch {}
  el.classList.add("hidden");
  updateToprightReserve();
}

let counterTimer = null;
function setupCounter() {
  const cfg = (CONFIG && CONFIG.counter) || {};
  if (!cfg.enabled || !cfg.url) return;
  const ms = Math.max(15, cfg.refreshSeconds || 60) * 1000;
  const start = () => {
    if (!counterTimer) { refreshCounter(); counterTimer = setInterval(refreshCounter, ms); }
  };
  const stop = () => {
    if (counterTimer) { clearInterval(counterTimer); counterTimer = null; }
  };
  // Pause le rafraîchissement quand la fenêtre n'est pas visible (perf/réseau).
  document.addEventListener("visibilitychange", () => (document.hidden ? stop() : start()));
  start();
}

async function doLogin() {
  setStatus("Connexion Microsoft en cours…");
  try {
    const profile = await window.api.authLogin();
    renderAccount(profile);
    setStatus("Connecté en tant que " + profile.name);
  } catch (e) {
    const box = $("#device-box");
    if (box) box.classList.add("hidden");
    const msg = (e.message || String(e)).replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, "");
    setStatus("Échec de connexion : " + msg);
  }
}

function updatePlayButton() {
  $("#btn-play").disabled = !connected || launching;
  const hasServer = !!(CONFIG && CONFIG.server && CONFIG.server.address);
  const joinBtn = $("#btn-join");
  joinBtn.style.display = hasServer ? "" : "none";
  joinBtn.disabled = !connected || launching;
}

/* ------------------------------ Jeu -------------------------------- */
async function startLaunch(directConnect) {
  if (launching) return;
  launching = true;
  updatePlayButton();
  $("#progress").classList.remove("hidden");
  setStatus(directConnect ? "Connexion au serveur…" : "Initialisation…");
  try {
    await window.api.launch({ directConnect: !!directConnect });
  } catch (e) {
    setStatus("Erreur : " + (e.message || e));
    launching = false;
    updatePlayButton();
  }
}

function setupLaunch() {
  $("#btn-play").onclick = () => startLaunch(false);
  $("#btn-join").onclick = () => startLaunch(true);

  window.api.onLaunchEvent(({ type, payload }) => {
    switch (type) {
      case "status": setStatus(payload); break;
      case "device-code": {
        const info = payload || {};
        $("#device-code").textContent = info.userCode || "--------";
        const link = $("#device-link");
        if (link) link.onclick = (e) => { e.preventDefault(); if (info.url) window.api.openExternal(info.url); };
        const copy = $("#device-copy");
        if (copy) copy.onclick = () => {
          if (navigator.clipboard && info.userCode) navigator.clipboard.writeText(info.userCode);
          copy.textContent = "Copié ✓";
          setTimeout(() => (copy.textContent = "Copier le code"), 1500);
        };
        const cancel = $("#device-cancel");
        if (cancel) cancel.onclick = () => {
          $("#device-box").classList.add("hidden");
          setStatus("Connexion annulée.");
        };
        $("#device-box").classList.remove("hidden");
        setStatus("Connexion : saisis le code " + (info.userCode || "") + " sur microsoft.com/link.");
        break;
      }
      case "log": appendLog(payload); break;
      case "progress": {
        const p = payload || {};
        const total = p.total || 0, task = p.task || 0;
        if (total > 0) $("#progress-bar").style.width = Math.min(100, (task / total) * 100) + "%";
        if (p.type) setStatus(`Téléchargement : ${p.type} (${task}/${total})`);
        break;
      }
      case "launched":
        setStatus("Jeu lancé ✓");
        $("#progress-bar").style.width = "100%";
        // Réactive les boutons (sinon ils restent bloqués si 'close' n'arrive jamais).
        launching = false;
        updatePlayButton();
        break;
      case "close":
        setStatus("Jeu fermé.");
        $("#progress").classList.add("hidden");
        $("#progress-bar").style.width = "0%";
        launching = false;
        updatePlayButton();
        break;
      case "error":
        setStatus("Erreur : " + payload);
        // Déplie les logs pour que le joueur voie le détail de l'échec.
        $("#log").classList.remove("hidden");
        $("#progress").classList.add("hidden");
        launching = false;
        updatePlayButton();
        break;
    }
  });
}

/* ----------------------------- Bootstrap --------------------------- */
async function init() {
  // Barre de titre
  $("#btn-min").onclick = () => window.api.minimize();
  $("#btn-close").onclick = () => window.api.close();

  // Logs repliables
  $("#toggle-log").onclick = () => $("#log").classList.toggle("hidden");

  const data = await window.api.getConfig();
  CONFIG = data.config;
  THEME_DIR = data.themeDir;

  applyTheme(data.themeCss);
  applyContent();
  $("#pack-info").innerHTML =
    `Minecraft ${CONFIG.minecraft?.version || "?"}<br>` +
    `Forge ${CONFIG.minecraft?.forgeVersion || "?"}<br>` +
    `${data.modCount} mods · pack v${data.packVersion}`;

  setupNav();
  await loadSettingsUI();
  setupSettingsActions();
  setupLaunch();
  setupCounter();

  // Reconnexion silencieuse (ne doit jamais casser l'init en cas d'échec).
  let profile = null;
  try {
    profile = await window.api.authSilent();
  } catch (e) {
    appendLog("auth silencieuse: " + (e.message || e));
  }
  renderAccount(profile);
  if (profile) setStatus("Reconnecté en tant que " + profile.name);
}

init();

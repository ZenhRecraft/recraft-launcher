"use strict";

/* Renderer : pilote l'UI. Aucun accès Node direct : tout via window.api. */

const $ = (sel) => document.querySelector(sel);
let CONFIG = null;
let THEME_DIR = "";
let OPTIMIZED_JVM = "";
let connected = false;
let launching = false;
let lastProfile = null;

/* ----------------------------- Utilitaires ------------------------- */
function fileUrl(relOrAbs) {
  if (!relOrAbs) return "";
  const path = relOrAbs.replace(/\\/g, "/");
  if (/^([a-zA-Z]:|\/)/.test(path)) return "file:///" + path.replace(/^\/+/, "");
  return "file:///" + (THEME_DIR.replace(/\\/g, "/") + "/" + path).replace(/^\/+/, "");
}

function setStatus(text) { $("#status-text").textContent = text || ""; }

// Libellé lisible de la phase de téléchargement (barre de progression).
const PHASE_LABELS = {
  mods: "mods", modpack: "modpack",
  overrides: "configs", extraction: "extraction des configs",
  assets: "ressources Minecraft", "assets-copy": "ressources Minecraft",
  natives: "bibliothèques natives", classes: "bibliothèques", libraries: "bibliothèques",
  forge: "Forge", client: "client Minecraft",
};
function phaseLabel(t) { return PHASE_LABELS[t] || t || "fichiers"; }

function appendLog(line) {
  const log = $("#log");
  log.appendChild(document.createTextNode(line + "\n"));
  while (log.childNodes.length > 400) log.removeChild(log.firstChild);
  if (!log.classList.contains("hidden")) log.scrollTop = log.scrollHeight;
}

function updateToprightReserve() {
  requestAnimationFrame(() => {
    const el = document.querySelector(".topright");
    if (el) document.documentElement.style.setProperty("--topright-w", el.offsetWidth + "px");
  });
}

/* ----------------------------- Dates ------------------------------- */
const MONTHS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet",
  "août", "septembre", "octobre", "novembre", "décembre"];

function formatFR(dateStr) {
  const d = new Date(dateStr + "T00:00:00");
  if (isNaN(d)) return dateStr;
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

function daysUntil(dateStr) {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const t = new Date(dateStr + "T00:00:00");
  if (isNaN(t)) return null;
  return Math.round((t - today) / 86400000);
}

function daysLabel(n) {
  if (n === null) return "";
  if (n < 0) return "Terminé";
  if (n === 0) return "Aujourd'hui";
  if (n === 1) return "Demain";
  return `Dans ${n} jours`;
}

function formatFRDayMonth(dateStr) {
  const d = new Date(dateStr + "T00:00:00");
  if (isNaN(d)) return dateStr;
  return `${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

/* --------------------------- Application thème --------------------- */
function applyTheme(themeCss) {
  const t = CONFIG.theme || {};
  const root = document.documentElement;
  for (const [k, v] of Object.entries(t.colors || {})) root.style.setProperty(k, v);
  if (t.background) root.style.setProperty("--bg-image", `url("${fileUrl(t.background)}")`);
  if (t.backgroundSize) root.style.setProperty("--bg-size", t.backgroundSize);
  if (t.logo) $("#logo").src = fileUrl(t.logo);
  const wordmark = fileUrl(t.logoFull || "assets/logo-full.png");
  $("#brand-logo").src = wordmark;
  const splashWord = $("#splash-word");
  if (splashWord) splashWord.src = wordmark;
  $("#theme-style").textContent = themeCss || "";
}

/* --------------------------- Contenu / branding -------------------- */
function applyContent() {
  const c = CONFIG.content || {};
  $("#titlebar-title").textContent = CONFIG.appName || "Recraft Launcher";
  $("#brand-name").textContent = CONFIG.serverName || "Recraft";
  document.title = CONFIG.appName || "Recraft Launcher";

  // Slogan : la première ligne est le titre, les suivantes le sous-titre.
  const sloganLines = String(c.slogan || "").split("\n").filter((l) => l.trim());
  $("#slogan").textContent = sloganLines[0] || "";
  const sub = $("#slogan-sub");
  if (sub) {
    sub.textContent = sloganLines.slice(1).join(" ");
    sub.classList.toggle("hidden", sloganLines.length < 2);
  }

  // Season kicker above the slogan: the season pack installed and launched.
  const s = CONFIG.seasons || {};
  const act = CONFIG.activeSeason;
  const shownN = act ? act.n : s.current;
  const cur = (s.list || []).find((x) => x.n === shownN);
  const shownName = (act && act.name) || (cur && cur.name) || "";
  $("#hero-kicker").textContent = shownN ? `Saison ${shownN}` + (shownName ? ` : ${shownName}` : "") : "";

  // Links: compact icon buttons, label shown as tooltip.
  const links = $("#links");
  links.innerHTML = "";
  for (const l of c.links || []) {
    const a = document.createElement("a");
    const label = String(l.label || l.url).replace(/[^\p{L}\p{N}\s'.:-]/gu, "").trim();
    a.title = label;
    a.setAttribute("aria-label", label);
    a.innerHTML = px(linkIcon(l));
    a.href = "#";
    a.onclick = (e) => { e.preventDefault(); window.api.openExternal(l.url); };
    links.appendChild(a);
  }

  renderCountdown();
  renderSeasons();
}

function linkIcon(l) {
  if (l.icon && PIXEL_ICONS[l.icon]) return l.icon;
  const u = String(l.url || "").toLowerCase();
  if (u.includes("discord")) return "discord";
  if (u.includes("shop") || u.includes("boutique")) return "cart";
  if (/^https?:\/\/[^/]+\/?$/.test(u)) return "web";
  return "link";
}

/* --------------------------- News ---------------------------- */
// The home "Nouveautés" section shows the latest launcher patch notes.
const HOME_PATCHNOTES = 2;
function renderNews() {
  fillPatchNotes($("#news"), HOME_PATCHNOTES);
}

/* --------------------------- Compte à rebours ---------------------- */
function renderCountdown() {
  const box = $("#countdown");
  const s = CONFIG.seasons || {};
  const schedule = (s.schedule || []).filter((x) => x && x.date);
  if (!schedule.length) { box.classList.add("hidden"); return; }

  box.innerHTML = "";
  const title = document.createElement("div");
  title.className = "countdown-title";
  title.innerHTML = `${px("calendar")} <b>Saison ${s.current || ""}</b> échéances à venir`;
  box.appendChild(title);

  const row = document.createElement("div");
  row.className = "countdown-row";
  for (const item of schedule) {
    // Échéance simple (date) ou période (date + endDate).
    const start = daysUntil(item.date);
    const end = item.endDate ? daysUntil(item.endDate) : null;
    let days, dateTxt, soon, past;
    if (end !== null) {
      if (start !== null && start > 0) days = daysLabel(start);
      else if (end >= 0) days = "En cours";
      else days = "Terminé";
      dateTxt = `Du ${formatFRDayMonth(item.date)} au ${formatFR(item.endDate)}`;
      soon = (start !== null && start >= 0 && start <= 3) || (start !== null && start <= 0 && end >= 0);
      past = end < 0;
    } else {
      days = daysLabel(start);
      dateTxt = formatFR(item.date);
      soon = start !== null && start >= 0 && start <= 3;
      past = start !== null && start < 0;
    }
    const pill = document.createElement("div");
    pill.className = "cd-pill" + (soon ? " soon" : "") + (past ? " past" : "");
    pill.innerHTML =
      `<div class="cd-days">${days}</div>` +
      `<div class="cd-label">${item.label || ""}</div>` +
      `<div class="cd-date">${dateTxt}</div>`;
    row.appendChild(pill);
  }
  box.appendChild(row);

  // Bloc proposition de modpack (texte + bouton) ou note libre.
  if (s.proposal && s.proposal.url) {
    const wrap = document.createElement("div");
    wrap.className = "countdown-note propose";
    const txt = document.createElement("span");
    txt.className = "propose-text";
    txt.textContent = s.proposal.text || "";
    const btn = document.createElement("button");
    btn.className = "mbtn sm c-orange propose-btn";
    btn.textContent = s.proposal.label || "Proposer un modpack";
    btn.onclick = () => window.api.openExternal(s.proposal.url);
    wrap.append(txt, btn);
    box.appendChild(wrap);
  } else if (s.note) {
    const note = document.createElement("div");
    note.className = "countdown-note";
    note.textContent = s.note;
    box.appendChild(note);
  }

  box.classList.remove("hidden");
}

/* ------------------------------ Saisons ---------------------------- */
async function renderSeasons() {
  const grid = $("#seasons-grid");
  const s = CONFIG.seasons || {};
  const list = s.list || [];
  // Temps de jeu par saison (via le launcher) pour le compte connecté.
  let bySeason = {};
  try {
    const st = await window.api.getStats();
    if (st && st.bySeason) bySeason = st.bySeason;
  } catch {}
  grid.innerHTML = "";
  // Plus récentes en premier.
  const ordered = [...list].sort((a, b) => (b.n || 0) - (a.n || 0));
  for (const season of ordered) {
    const isCurrent = season.n === s.current;
    const ms = bySeason[String(season.n)] || 0;
    const timeHtml = ms > 0
      ? `<div class="season-playtime">${px("clock")} ${formatPlaytime(ms)} de jeu</div>`
      : "";
    const card = document.createElement("div");
    card.className = "season-card panel" + (isCurrent ? " current" : "");
    card.innerHTML =
      `<div class="season-badge">S${season.n}</div>` +
      `<div class="season-info">` +
        `<div class="season-name">${season.name || ""}${isCurrent ? `<span class="season-now">Saison actuelle</span>` : ""}</div>` +
        `<div class="season-style"></div>` +
        timeHtml +
      `</div>`;
    card.querySelector(".season-style").textContent = season.style || "";
    grid.appendChild(card);
  }
}

/* --------------------------- Notes de version ---------------------- */
function renderPatchNotes() {
  fillPatchNotes($("#patchnotes-list"));
}

function fillPatchNotes(box, limit) {
  const all = (CONFIG && CONFIG.patchNotes) || [];
  const notes = limit ? all.slice(0, limit) : all;
  box.innerHTML = "";
  if (!notes.length) {
    box.innerHTML = `<p class="empty">Aucune note de version pour le moment.</p>`;
    return;
  }
  for (const n of notes) {
    const card = document.createElement("div");
    card.className = "patchnote-card panel";
    const changes = (n.changes || []).map((c) => `<li></li>`).join("");
    card.innerHTML =
      `<div class="pn-head"><span class="pn-version">v${n.version || ""}</span>` +
      `<span class="pn-date">${n.date || ""}</span></div>` +
      `<ul class="pn-changes">${changes}</ul>`;
    // Texte injecté via textContent pour éviter toute interprétation HTML.
    const lis = card.querySelectorAll(".pn-changes li");
    (n.changes || []).forEach((c, i) => { if (lis[i]) lis[i].textContent = c; });
    box.appendChild(card);
  }
}

/* ----------------------------- Navigation -------------------------- */
function setupNav() {
  document.querySelectorAll(".nav-item").forEach((btn) => {
    btn.onclick = () => {
      document.querySelectorAll(".nav-item").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      const view = btn.dataset.view;
      for (const v of ["home", "seasons", "patchnotes", "mods", "settings"]) {
        $("#view-" + v).classList.toggle("hidden", v !== view);
      }
      if (view === "mods") renderUserMods();
      if (view === "seasons") renderSeasons();
      if (view === "patchnotes") renderPatchNotes();
    };
  });
}

/* ------------------------------ Mods perso ------------------------------- */
async function renderUserMods() {
  const box = $("#usermods-list");
  let mods = [];
  try { mods = await window.api.listUserMods(); } catch {}
  box.innerHTML = "";
  if (!mods.length) {
    box.innerHTML = `<p class="empty">Aucun mod perso. Clique sur « Ajouter des mods » pour en installer (ils resteront même après les mises à jour).</p>`;
    return;
  }
  for (const m of mods) {
    const kb = Math.round((m.size || 0) / 1024);
    const row = document.createElement("div");
    row.className = "usermod-row panel" + (m.enabled ? "" : " off");
    row.innerHTML =
      `<div class="um-info">${px("cube")}<div><div class="um-name"></div>` +
      `<div class="um-meta">${kb} Ko · ${m.enabled ? "activé" : "désactivé"}</div></div></div>` +
      `<div class="um-actions">` +
      `<button class="mbtn sm ${m.enabled ? "c-dark" : "c-green"} um-toggle">${m.enabled ? "Désactiver" : "Activer"}</button>` +
      `<button class="mbtn sm c-red um-remove">Supprimer</button></div>`;
    row.querySelector(".um-name").textContent = m.name;
    row.querySelector(".um-toggle").onclick = async () => { await window.api.toggleUserMod(m.name, !m.enabled); renderUserMods(); };
    row.querySelector(".um-remove").onclick = async () => { await window.api.removeUserMod(m.name); renderUserMods(); };
    box.appendChild(row);
  }
}

function setupMods() {
  $("#usermods-add").onclick = async () => { await window.api.addUserMods(); renderUserMods(); };
  $("#usermods-folder").onclick = () => window.api.openUserModsDir();
}

/* --------------------------- Vote de saison ------------------------------ */
function setupVote() {
  const url = (CONFIG && CONFIG.content && CONFIG.content.voteUrl) || "";
  const btn = $("#btn-vote");
  if (!btn) return;
  if (url) {
    btn.classList.remove("hidden");
    btn.onclick = () => window.api.openExternal(url);
  } else {
    btn.classList.add("hidden");
  }
  updateToprightReserve();
}

/* ------------------------- Vote (récompense) ----------------------------- */
function setupVoteReward() {
  const url = (CONFIG && CONFIG.content && CONFIG.content.voteRewardUrl) || "";
  const btn = $("#btn-vote-reward");
  if (!btn) return;
  if (url) {
    btn.classList.remove("hidden");
    btn.onclick = () => window.api.openExternal(url);
  } else {
    btn.classList.add("hidden");
  }
  updateToprightReserve();
}

/* ----------------------------- Réglages ---------------------------- */
let saveTimer = null;

function collectSettings() {
  return {
    ramMaxMb: +$("#ramMaxMb").value,
    ramMinMb: +$("#ramMinMb").value,
    width: +$("#width").value,
    height: +$("#height").value,
    fullscreen: $("#fullscreen").checked,
    jvmArgs: $("#jvmArgs").value,
    javaPath: $("#javaPath").value,
    gameDir: $("#gameDir").value,
    keepLauncherOpen: $("#keepLauncherOpen").checked,
    telemetry: $("#telemetry").checked,
  };
}

// Enregistrement AUTOMATIQUE (anti-rebond) : plus besoin de bouton "Enregistrer".
function autoSave() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    saveTimer = null;
    await window.api.saveSettings(collectSettings());
    const hint = $("#saved-hint");
    hint.innerHTML = `${px("check")} Enregistré`;
    hint.classList.add("show");
    setTimeout(() => hint.classList.remove("show"), 1400);
  }, 350);
}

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
  $("#telemetry").checked = s.telemetry !== false;
  syncRam();
}

function syncRam() {
  const max = +$("#ramMaxMb").value;
  let min = +$("#ramMinMb").value;
  if (min > max) { min = max; $("#ramMinMb").value = max; }
  $("#ramMaxOut").textContent = max;
  $("#ramMinOut").textContent = min;
}

function setupSettingsActions() {
  // Sauvegarde instantanée sur toute modification.
  $("#ramMaxMb").oninput = () => { syncRam(); autoSave(); };
  $("#ramMinMb").oninput = () => { syncRam(); autoSave(); };
  for (const id of ["#width", "#height", "#jvmArgs", "#javaPath", "#gameDir"]) {
    $(id).oninput = autoSave;
  }
  $("#fullscreen").onchange = autoSave;
  $("#keepLauncherOpen").onchange = autoSave;
  $("#telemetry").onchange = autoSave;
  $("#btn-repair").onclick = () => doRepair();
  $("#btn-journal").onclick = () => openJournal(lastErrorCode);

  $("#jvm-optimize").onclick = () => { $("#jvmArgs").value = OPTIMIZED_JVM; autoSave(); };

  $("#reset-settings").onclick = async () => { await window.api.resetSettings(); await loadSettingsUI(); };
  $("#pick-java").onclick = async () => {
    const p = await window.api.pickFile([{ name: "Java", extensions: ["exe"] }, { name: "Tous", extensions: ["*"] }]);
    if (p) { $("#javaPath").value = p; autoSave(); }
  };
  $("#pick-gamedir").onclick = async () => { const p = await window.api.pickDir(); if (p) { $("#gameDir").value = p; autoSave(); } };
  $("#open-instancedir").onclick = () => window.api.openInstanceDir();
  $("#open-launcherdir").onclick = () => window.api.openLauncherDir();
  $("#reload-theme").onclick = async () => {
    const { config, themeCss } = await window.api.reloadTheme();
    if (config) CONFIG = config;
    applyTheme(themeCss);
    applyContent();
    renderNews();
    updateToprightReserve();
  };
}

/* --------------------------- Authentification ---------------------- */
function setupSkin(img, uuid) {
  if (!img || !uuid) return;
  const sources = [
    `https://mc-heads.net/body/${uuid}`,
    `https://api.mineatar.io/body/full/${uuid}?scale=8`,
  ];
  let i = 0;
  img.onerror = () => { i += 1; if (i < sources.length) img.src = sources[i]; else img.style.display = "none"; };
  img.src = sources[0];
}

function renderAccount(profile) {
  lastProfile = profile;
  $("#device-box").classList.add("hidden");
  const el = $("#account");
  if (profile) {
    connected = true;
    el.classList.add("connected");
    el.innerHTML = `
      <button class="account-row" id="btn-profile" title="Voir mon profil">
        <div class="head"><img class="skin" id="skin-img" alt="skin"/></div>
        <div class="acc-info">
          <div class="acc-label">Mon profil</div>
          <div class="pseudo" id="acc-pseudo"></div>
        </div>
      </button>
      <button class="acc-logout" id="btn-logout" title="Déconnexion">${px("logout")}</button>`;
    $("#acc-pseudo").textContent = profile.name;
    setupSkin($("#skin-img"), profile.uuid);
    $("#btn-profile").onclick = openProfile;
    $("#btn-logout").onclick = async () => {
      await window.api.authLogout();
      connected = false;
      renderAccount(null);
    };
  } else {
    connected = false;
    el.classList.remove("connected");
    el.innerHTML = `<button class="mbtn c-green" id="btn-login">${px("user")}<span>Connexion</span></button>`;
    $("#btn-login").onclick = doLogin;
  }
  updatePlayButton();
  updateToprightReserve();
}

/* ------------------------------ Profil ----------------------------- */
function formatPlaytime(ms) {
  const totalMin = Math.floor((ms || 0) / 60000);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h === 0 && m === 0) return "Moins d'une minute";
  return (h > 0 ? `${h} h ` : "") + `${m} min`;
}

function formatDate(ts) {
  if (!ts) return "Jamais";
  const d = new Date(ts);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

// Badges calculés à partir des stats locales (temps de jeu, sessions, saisons).
function computeBadges(stats) {
  const hours = (stats.playtimeMs || 0) / 3600000;
  const launches = stats.launches || 0;
  const bySeason = stats.bySeason || {};
  const seasonsPlayed = Object.values(bySeason).filter((ms) => ms > 0).length;
  const s8 = bySeason["8"] || 0;
  const s9 = bySeason["9"] || 0;
  return [
    { icon: "hand", name: "Bienvenue", desc: "Lancer le jeu une fois", earned: launches >= 1 },
    { icon: "sprout", name: "Explorateur", desc: "1 h de jeu", earned: hours >= 1 },
    { icon: "pickaxe", name: "Habitué", desc: "10 h de jeu", earned: hours >= 10 },
    { icon: "flame", name: "Vétéran", desc: "50 h de jeu", earned: hours >= 50 },
    { icon: "crown", name: "Légende", desc: "100 h de jeu", earned: hours >= 100 },
    { icon: "calendar", name: "Fidèle", desc: "Jouer sur 2 saisons", earned: seasonsPlayed >= 2 },
    { icon: "factory", name: "Bâtisseur S9", desc: "Jouer à SkyFactory 5", earned: s9 > 0 },
    { icon: "infinity", name: "Ancien S8", desc: "Avoir joué à Project Infinity", earned: s8 > 0 },
    { icon: "target", name: "Assidu", desc: "25 sessions lancées", earned: launches >= 25 },
  ];
}

function renderBadges(stats) {
  const box = $("#profile-badges");
  if (!box) return;
  const badges = computeBadges(stats || {});
  box.innerHTML = "";
  for (const b of badges) {
    const el = document.createElement("div");
    el.className = "badge " + (b.earned ? "earned" : "locked");
    el.title = b.desc;
    el.innerHTML = `${px(b.icon)}<span class="badge-name"></span>`;
    el.querySelector(".badge-name").textContent = b.name;
    box.appendChild(el);
  }
  const earned = badges.filter((b) => b.earned).length;
  const title = $(".profile-badges-title");
  if (title) title.textContent = `Badges (${earned}/${badges.length})`;
}

async function openProfile() {
  const box = $("#profile-box");
  let s = null;
  try { s = await window.api.getStats(); } catch {}
  const p = lastProfile || {};
  $("#profile-name").textContent = p.name || (s && s.name) || "Joueur";
  $("#profile-uuid").textContent = p.uuid ? p.uuid : "";
  setupSkin($("#profile-skin"), p.uuid);

  const stats = s || { playtimeMs: 0, launches: 0, firstSeen: 0, lastPlayed: 0 };
  const tiles = [
    { label: "Temps de jeu (via launcher)", value: formatPlaytime(stats.playtimeMs) },
    { label: "Sessions lancées", value: String(stats.launches || 0) },
    { label: "Première connexion", value: formatDate(stats.firstSeen) },
    { label: "Dernière session", value: formatDate(stats.lastPlayed) },
  ];
  $("#profile-stats").innerHTML = tiles.map((t) =>
    `<div class="stat-tile"><div class="stat-value">${t.value}</div><div class="stat-label">${t.label}</div></div>`
  ).join("");

  renderBadges(stats);
  box.classList.remove("hidden");
}

/* --------------------------- Serveurs / statut --------------------- */
let lastServerStatus = null;

// Open servers only, as sent by the main process from the remote config.
function serversList() {
  if (CONFIG && Array.isArray(CONFIG.servers)) {
    return CONFIG.servers
      .filter((s) => s && s.address)
      .map((s, i) => ({ name: s.name || `Serveur ${i + 1}`, address: s.address }));
  }
  return [];
}

// Statut (depuis le dernier ping) d'un serveur donné, ou null.
function serverStatusOf(address) {
  if (!lastServerStatus || !lastServerStatus.servers) return null;
  return lastServerStatus.servers.find((x) => x.address === address) || null;
}

async function refreshServer() {
  const box = $("#server-box");
  try {
    const r = await window.api.getServerStatus();
    if (r && r.total && Number.isFinite(r.total.online)) {
      lastServerStatus = r;
      $("#server-players").textContent = r.total.max ? `${r.total.online} / ${r.total.max}` : `${r.total.online}`;
      // Détail par serveur (affiché au survol).
      $("#server-tooltip").innerHTML = (r.servers || []).map((s) => {
        const val = s.reachable ? (s.max ? `${s.online} / ${s.max}` : `${s.online}`) : "hors ligne";
        return `<div class="st-row"><span class="st-name">${s.name}</span><span class="st-val ${s.reachable ? "" : "off"}">${val}</span></div>`;
      }).join("");
      box.classList.remove("hidden");
      if (!$("#server-menu").classList.contains("hidden")) buildServerMenu(); // rafraîchit les compteurs du menu ouvert
      return;
    }
  } catch {}
  box.classList.add("hidden");
}

let serverTimer = null;
function setupServerStatus() {
  const start = () => { if (!serverTimer) { refreshServer(); serverTimer = setInterval(refreshServer, 60000); } };
  const stop = () => { if (serverTimer) { clearInterval(serverTimer); serverTimer = null; } };
  document.addEventListener("visibilitychange", () => (document.hidden ? stop() : start()));
  start();
}

/* ------------------ Menu de sélection de serveur (Rejoindre) -------- */
function buildServerMenu() {
  const menu = $("#server-menu");
  const servers = serversList();
  menu.innerHTML = "";
  for (const s of servers) {
    const st = serverStatusOf(s.address);
    let countHtml = "";
    if (st && st.reachable) {
      const c = st.max ? `${st.online} / ${st.max}` : `${st.online}`;
      countHtml = `<span class="smi-count">${c} en ligne</span>`;
    } else if (st && !st.reachable) {
      countHtml = `<span class="smi-count off">hors ligne</span>`;
    }
    const item = document.createElement("button");
    item.className = "server-menu-item";
    item.innerHTML = `<span class="smi-name">${s.name}</span>${countHtml}`;
    item.onclick = (e) => { e.stopPropagation(); hideServerMenu(); startLaunch(s.address); };
    menu.appendChild(item);
  }
}
function toggleServerMenu() {
  const menu = $("#server-menu");
  if (menu.classList.contains("hidden")) { buildServerMenu(); menu.classList.remove("hidden"); }
  else hideServerMenu();
}
function hideServerMenu() { $("#server-menu").classList.add("hidden"); }

async function doLogin() {
  setStatus("Connexion Microsoft en cours…");
  let r;
  try {
    r = await window.api.authLogin();
  } catch (e) {
    r = { ok: false, error: { code: "E-AUTH", title: "Connexion au compte impossible", detail: String(e.message || e) } };
  }
  if (r && r.ok) {
    renderAccount(r.profile);
    renderSeasons();
    setStatus("Connecté en tant que " + r.profile.name);
    return;
  }
  $("#device-box").classList.add("hidden");
  showError(r && r.error, doLogin);
}

function updatePlayButton() {
  $("#btn-play").disabled = !connected || launching;
  const seasonBtn = $("#btn-season");
  if (seasonBtn) seasonBtn.disabled = launching;
  const joinBtn = $("#btn-join");
  joinBtn.style.display = serversList().length ? "" : "none";
  joinBtn.disabled = !connected || launching;
  if (launching) hideServerMenu();
}

/* --------------------------- Mise à jour --------------------------- */
function handleUpdate(info) {
  const banner = $("#update-banner");
  const text = $("#update-text");
  const action = $("#update-action");
  action.style.display = "none";
  switch (info.state) {
    case "available":
      text.textContent = `Mise à jour ${info.version || ""} disponible, téléchargement…`;
      banner.classList.remove("hidden");
      break;
    case "downloading":
      text.textContent = `Téléchargement de la mise à jour… ${info.percent || 0}%`;
      banner.classList.remove("hidden");
      break;
    case "ready":
      text.textContent = `Mise à jour ${info.version || ""} prête à installer.`;
      action.textContent = "Redémarrer";
      action.style.display = "";
      action.onclick = () => window.api.installUpdate();
      banner.classList.remove("hidden");
      break;
    case "installing":
      text.textContent = `Installation de la mise à jour ${info.version || ""}…`;
      banner.classList.remove("hidden");
      break;
    default:
      break; // 'error' : on reste silencieux (pas de bruit côté joueur)
  }
}

/* ------------------------------ Jeu -------------------------------- */
// serverAddress falsy = lancement simple ; chaîne = connexion directe à ce serveur.
async function startLaunch(serverAddress) {
  if (launching) return;
  lastRetry = () => startLaunch(serverAddress);
  launching = true;
  hideServerMenu();
  updatePlayButton();
  $("#progress").classList.remove("hidden");
  setStatus(serverAddress ? "Connexion au serveur…" : "Initialisation…");
  try {
    const opts = serverAddress ? { directConnect: true, serverAddress } : {};
    const r = await window.api.launch(opts);
    // Failures arrive as an "error" event (shown in the error box).
    if (r && (r.alreadyRunning || r.ok === false)) { launching = false; updatePlayButton(); }
  } catch (e) {
    showError({ code: "E-LAUNCH", title: "Le jeu n'a pas pu être lancé", detail: String(e.message || e) }, lastRetry);
    launching = false;
    updatePlayButton();
  }
}

/* ------------------------- Errors and support ---------------------- */
const HELP_URL = "https://recraft.fr/launcher";
let lastErrorCode = "";
let lastRetry = null;

// info: {code, title, cause, action, help, detail} from the main process,
// or a plain string from older code paths.
function showError(info, retry) {
  const e = typeof info === "string" || !info ? { code: "E-LAUNCH", title: "Erreur", detail: String(info || "") } : info;
  lastErrorCode = e.code || "";
  if (retry) lastRetry = retry;
  setStatus(`Erreur ${e.code || ""}, ${e.title || ""}`.trim());
  appendLog(`ERREUR [${e.code || "?"}] ${e.title || ""}${e.detail ? " (" + e.detail + ")" : ""}`);
  $("#error-code").textContent = e.code || "Erreur";
  $("#error-title").textContent = e.title || "Erreur";
  $("#error-cause").textContent = e.cause || "";
  $("#error-action").textContent = e.action || "";
  const det = $("#error-detail");
  det.textContent = e.detail ? "Détail technique " + e.detail : "";
  det.classList.toggle("hidden", !e.detail);
  $("#error-help").onclick = (ev) => { ev.preventDefault(); window.api.openExternal(e.help || HELP_URL); };
  $("#error-retry").style.display = lastRetry ? "" : "none";
  $("#error-retry").onclick = () => { hideError(); if (lastRetry) lastRetry(); };
  $("#error-repair").onclick = () => { hideError(); doRepair(); };
  $("#error-journal").onclick = () => { hideError(); openJournal(e.code); };
  $("#error-close").onclick = hideError;
  $("#error-box").classList.remove("hidden");
}
function hideError() { $("#error-box").classList.add("hidden"); }

function openJournal(code) {
  $("#journal-ask").classList.remove("hidden");
  $("#journal-result").classList.add("hidden");
  $("#journal-send").disabled = false;
  $("#journal-cancel").onclick = () => $("#journal-box").classList.add("hidden");
  $("#journal-close").onclick = () => $("#journal-box").classList.add("hidden");
  $("#journal-send").onclick = async () => {
    $("#journal-send").disabled = true;
    $("#journal-send").textContent = "Envoi…";
    let r;
    try { r = await window.api.uploadLog(code || ""); }
    catch (e) { r = { ok: false, error: String(e.message || e) }; }
    $("#journal-send").textContent = "Envoyer";
    $("#journal-ask").classList.add("hidden");
    $("#journal-result").classList.remove("hidden");
    const ref = $("#journal-ref");
    if (r && r.ok) {
      $("#journal-msg").textContent = "Journal envoyé. Donne cette référence dans le salon d'aide du Discord Recraft.";
      ref.textContent = r.ref;
      ref.classList.remove("hidden");
      appendLog("Journal envoyé, référence " + r.ref);
    } else {
      $("#journal-msg").textContent =
        "L'envoi a échoué (" + ((r && r.error) || "erreur inconnue") + "). Réessaie plus tard, ou copie les logs du launcher et poste-les dans le salon d'aide du Discord.";
      ref.classList.add("hidden");
    }
  };
  $("#journal-box").classList.remove("hidden");
}

async function doRepair() {
  if (launching) return;
  launching = true;
  lastRetry = () => doRepair();
  updatePlayButton();
  $("#btn-repair").disabled = true;
  $("#progress").classList.remove("hidden");
  setStatus("Réparation en cours…");
  let r;
  try { r = await window.api.repair(); }
  catch (e) { r = { ok: false, error: { code: "E-LAUNCH", title: "Réparation impossible", detail: String(e.message || e) } }; }
  launching = false;
  $("#btn-repair").disabled = false;
  $("#progress").classList.add("hidden");
  $("#progress-bar").style.width = "0%";
  updatePlayButton();
  if (r && r.busy) { setStatus("Le jeu est lancé, ferme-le avant de réparer."); return; }
  if (!r || !r.ok) return; // the error box is opened by the "error" event
  const rep = r.report || {};
  const parts = [`${rep.checked || 0} fichier(s) vérifié(s)`, `${rep.downloaded || 0} retéléchargé(s)`];
  if (rep.removed) parts.push(`${rep.removed} en trop supprimé(s)`);
  parts.push(`${rep.libsFixed || 0} librairie(s) Forge réparée(s)`);
  parts.push(rep.javaFixed ? "Java réinstallé" : "Java en ordre");
  const msg = "Réparation terminée, " + parts.join(", ") + ".";
  setStatus(msg);
  appendLog(msg);
}

async function maybeShowTelemetryNotice() {
  let s;
  try { s = await window.api.getSettings(); } catch { return; }
  if (!s || s.telemetryNoticeShown || s.telemetry === false) return;
  const box = $("#telemetry-box");
  const close = async (enabled) => {
    box.classList.add("hidden");
    await window.api.saveSettings({ telemetryNoticeShown: true, telemetry: enabled });
    $("#telemetry").checked = enabled;
  };
  $("#telemetry-ok").onclick = () => close(true);
  $("#telemetry-off").onclick = () => close(false);
  box.classList.remove("hidden");
}

function setupLaunch() {
  $("#btn-play").onclick = () => startLaunch(null);
  // "Rejoindre": direct connect to the join host from the remote config.
  $("#btn-join").onclick = (e) => {
    e.stopPropagation();
    const servers = serversList();
    const addr = (CONFIG && CONFIG.joinHost) || (servers.length ? servers[0].address : "play.recraft.fr");
    startLaunch(addr);
  };

  window.api.onLaunchEvent(({ type, payload }) => {
    switch (type) {
      case "status": setStatus(payload); break;
      case "update": handleUpdate(payload || {}); break;
      case "device-code": {
        const info = payload || {};
        $("#device-code").textContent = info.userCode || "--------";
        const link = $("#device-link");
        if (link) link.onclick = (e) => { e.preventDefault(); if (info.url) window.api.openExternal(info.url); };
        const cancel = $("#device-cancel");
        if (cancel) cancel.onclick = () => { $("#device-box").classList.add("hidden"); setStatus("Connexion annulée."); };
        $("#device-box").classList.remove("hidden");
        setStatus("Connexion : valide la connexion Microsoft dans ton navigateur.");
        break;
      }
      case "log": appendLog(payload); break;
      case "progress": {
        const p = payload || {};
        const total = p.total || 0, task = p.task || 0;
        if (total > 0) {
          const pct = Math.min(100, Math.round((task / total) * 100));
          $("#progress-bar").style.width = pct + "%";
          setStatus(`Téléchargement : ${phaseLabel(p.type)} ${pct}%`);
        }
        break;
      }
      case "launched":
        setStatus("Jeu lancé, bon jeu !");
        $("#progress-bar").style.width = "100%";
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
        // Also written to the log panel, so players can copy it when reporting.
        showError(payload, lastRetry);
        $("#log").classList.remove("hidden");
        $("#progress").classList.add("hidden");
        launching = false;
        updatePlayButton();
        break;
    }
  });
}

/* --------------------------- Brand easter egg --------------------------- */
// Clicking the sidebar logo makes it hop and releases a burst of pixel sparks.
function setupBrand() {
  const logo = $("#brand-logo");
  if (!logo) return;
  logo.title = "Recraft";
  logo.addEventListener("click", () => {
    logo.classList.remove("brand-pop");
    void logo.offsetWidth; // restart the animation
    logo.classList.add("brand-pop");
    const box = logo.parentElement;
    const colors = ["#fff269", "#ffc961", "#a71cb1", "#f669ff", "#d2c8f0"];
    for (let i = 0; i < 14; i++) {
      const spark = document.createElement("span");
      spark.className = "brand-spark";
      const angle = (Math.PI * 2 * i) / 14 + Math.random() * 0.4;
      const dist = 50 + Math.random() * 40;
      spark.style.setProperty("--dx", `${Math.cos(angle) * dist}px`);
      spark.style.setProperty("--dy", `${Math.sin(angle) * dist}px`);
      spark.style.background = colors[i % colors.length];
      box.appendChild(spark);
      setTimeout(() => spark.remove(), 800);
    }
  });
}

/* ----------------------------- Splash ------------------------------ */
function hideSplash(startedAt) {
  const splash = $("#splash");
  if (!splash) return;
  const elapsed = Date.now() - startedAt;
  const wait = Math.max(0, 1400 - elapsed); // garde le logo visible ~1,4 s mini
  setTimeout(() => {
    splash.classList.add("splash-hide");
    setTimeout(() => splash.remove(), 600);
  }, wait);
}

/* -------------------------- Update bootstrap ----------------------- */
// Runs behind the splash screen before anything else. Resolves false when the
// launcher can start (up to date, offline or failed update). When an update is
// installed the app restarts by itself, so the promise never resolves.
async function bootstrapUpdate() {
  let res = { updating: false };
  try { res = await window.api.bootstrapUpdate(); } catch {}
  if (!res || !res.updating) return false;
  const status = $("#splash-status");
  status.classList.remove("hidden");
  status.textContent = "Mise à jour du launcher…";
  return new Promise((resolve) => {
    window.api.onLaunchEvent(({ type, payload }) => {
      if (type !== "update") return;
      const u = payload || {};
      if (u.state === "downloading") status.textContent = `Mise à jour du launcher… ${u.percent || 0}%`;
      else if (u.state === "installing") status.textContent = "Installation de la mise à jour…";
      else if (u.state === "error") { status.classList.add("hidden"); resolve(false); }
    });
  });
}

/* --------------------------- Season packs -------------------------- */
let seasonChoicesCache = [];

/** Sidebar line and Java hint for the active season pack. */
function renderPackInfo(data) {
  const mcInfo = CONFIG.minecraft || {};
  const loaderLabel = (CONFIG.activeSeason && CONFIG.activeSeason.loader) ||
    (mcInfo.loader === "fabric"
      ? `Fabric ${mcInfo.fabricLoader || "?"}`
      : mcInfo.loader === "neoforge"
      ? `NeoForge ${mcInfo.neoforgeVersion || "?"}`
      : `Forge ${mcInfo.forgeVersion || "?"}`);
  $("#pack-info").innerHTML = "";
  const lines = [
    `Minecraft ${mcInfo.version || "?"}`,
    loaderLabel,
    data.packVersion ? `${data.modCount} mods · pack v${data.packVersion}` : "Pas encore installé",
  ];
  lines.forEach((l, i) => {
    if (i) $("#pack-info").appendChild(document.createElement("br"));
    $("#pack-info").appendChild(document.createTextNode(l));
  });
  const jm = $("#java-major");
  if (jm) jm.textContent = String(mcInfo.javaMajor || (/^1\.(2[1-9]|[3-9]\d)/.test(mcInfo.version || "") ? 21 : 17));
}

/** Shows the home button only when there is a choice to make. */
async function setupSeasonPicker() {
  const btn = $("#btn-season");
  try { seasonChoicesCache = (await window.api.listSeasons()) || []; } catch { seasonChoicesCache = []; }
  btn.classList.toggle("hidden", seasonChoicesCache.length < 2);
  btn.onclick = () => openSeasonPicker();
  $("#season-close").onclick = () => $("#season-box").classList.add("hidden");
  updateToprightReserve();
}

function renderSeasonChoices() {
  const box = $("#season-choices");
  box.innerHTML = "";
  for (const c of seasonChoicesCache) {
    const b = document.createElement("button");
    b.className = "season-card season-choice panel" + (c.active ? " current" : "");
    b.innerHTML =
      `<div class="season-badge">S${c.n}</div>` +
      `<div class="season-info"><div class="season-name"></div><div class="season-choice-meta"></div></div>` +
      `<div class="season-choice-state"></div>`;
    b.querySelector(".season-name").textContent = `Saison ${c.n} : ${c.name}`;
    b.querySelector(".season-choice-meta").textContent = `Minecraft ${c.mc} · ${c.loader}`;
    b.querySelector(".season-choice-state").textContent = c.active
      ? "Sélectionnée"
      : c.installed ? "Installée" : "À installer";
    b.disabled = c.active || launching;
    b.onclick = () => selectSeason(c);
    box.appendChild(b);
  }
}

async function openSeasonPicker() {
  if (launching) return;
  $("#season-picker-hint").textContent = "";
  try { seasonChoicesCache = (await window.api.listSeasons()) || seasonChoicesCache; } catch {}
  renderSeasonChoices();
  $("#season-box").classList.remove("hidden");
}

async function selectSeason(choice) {
  const hint = $("#season-picker-hint");
  let r = null;
  try { r = await window.api.selectSeason(choice.id); } catch {}
  if (!r || !r.ok) {
    hint.textContent = r && r.busy
      ? "Impossible de changer pendant que le jeu est lancé ou en cours d'installation."
      : "Ce modpack n'est pas disponible.";
    return;
  }
  CONFIG = r.payload.config;
  seasonChoicesCache = r.seasons || seasonChoicesCache;
  applyContent();
  renderPackInfo(r.payload);
  renderUserMods();
  refreshServer();
  updatePlayButton();
  $("#season-box").classList.add("hidden");
  setStatus(
    `Modpack choisi : Saison ${choice.n} (${choice.name}). ` +
    (choice.installed ? "Prêt à jouer." : "Il sera installé au prochain lancement.")
  );
}

/* ----------------------------- Bootstrap --------------------------- */
async function init() {
  const startedAt = Date.now();
  setupBrand();
  hydrateIcons();

  $("#btn-min").onclick = () => window.api.minimize();
  $("#btn-close").onclick = () => window.api.close();
  $("#toggle-log").onclick = () => $("#log").classList.toggle("hidden");
  $("#profile-close").onclick = () => $("#profile-box").classList.add("hidden");

  const data = await window.api.getConfig();
  CONFIG = data.config;
  THEME_DIR = data.themeDir;
  OPTIMIZED_JVM = data.optimizedJvmArgs || "";

  applyTheme(data.themeCss);
  if (await bootstrapUpdate()) return;
  applyContent();
  renderPackInfo(data);

  setupNav();
  await loadSettingsUI();
  setupSettingsActions();
  setupLaunch();
  setupServerStatus();
  setupMods();
  setupVote();
  setupVoteReward();
  await setupSeasonPicker();
  renderNews();

  try {
    const v = await window.api.appVersion();
    $("#app-version").textContent = "Version " + v;
  } catch {}

  let profile = null;
  try { profile = await window.api.authSilent(); }
  catch (e) { appendLog("auth silencieuse: " + (e.message || e)); }
  renderAccount(profile);
  if (profile) { setStatus("Reconnecté en tant que " + profile.name); renderSeasons(); }

  hideSplash(startedAt);
  setTimeout(maybeShowTelemetryNotice, 1600);
}

init();

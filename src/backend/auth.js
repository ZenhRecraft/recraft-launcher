"use strict";

const fs = require("fs");
const { shell } = require("electron");
const { Auth } = require("msmc");
const paths = require("./paths");
const configStore = require("./config");

// client_id d'une app Azure (config/launcher.json -> auth.clientId).
// Si défini -> connexion dans le navigateur système (nécessite que l'app Azure
// autorise la redirection http://localhost). Sinon -> ancienne fenêtre intégrée.
function authClientId() {
  const c = configStore.load();
  return (c.auth && c.auth.clientId ? c.auth.clientId : "").trim();
}

function makeAuth() {
  const clientId = authClientId();
  if (clientId) {
    return new Auth({
      client_id: clientId,
      redirect: "https://login.live.com/oauth20_desktop.srf",
      prompt: "select_account",
    });
  }
  return new Auth("select_account");
}

/**
 * Authentification Microsoft / Minecraft via msmc.
 *
 * - login()   : connexion via le NAVIGATEUR SYSTÈME (et non une webview
 *               embarquée, que Microsoft bloque de plus en plus avec l'erreur
 *               « Bad user credential or too many signin attempts »). msmc lance
 *               un mini-serveur local, on ouvre la page Microsoft dans le vrai
 *               navigateur, et la redirection localhost récupère le résultat.
 * - silent()  : tente de reconnecter sans interaction via le refresh token.
 * - logout()  : supprime le compte stocké.
 *
 * Les objets retournés exposent .mclc() pour minecraft-launcher-core.
 */

const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;

/** Traduit les codes d'erreur msmc en messages clairs (+ code brut pour diagnostic). */
function friendlyAuthError(e) {
  let code = "";
  if (typeof e === "string") code = e;
  else if (e && typeof e.ts === "string") code = e.ts;
  else if (e && typeof e.message === "string") code = e.message;

  let msg;
  if (code === "error.auth.microsoft")
    msg = "Échec de la connexion Microsoft. Vérifie tes identifiants.";
  else if (code === "error.auth.xboxLive" || code === "error.auth.xsts.userNotFound")
    msg = "Aucun profil Xbox sur ce compte. Crée-en un sur xbox.com.";
  else if (code === "error.auth.xsts.bannedCountry")
    msg = "Xbox Live n'est pas disponible dans le pays de ce compte.";
  else if (code.startsWith("error.auth.xsts.child"))
    msg = "Compte enfant : il doit être rattaché à une famille Microsoft.";
  else if (code === "error.auth.minecraft.login")
    msg = "Échec de l'authentification Minecraft (jeton refusé) — problème technique, pas la possession du jeu.";
  else if (code === "error.auth.minecraft.profile" || code === "error.auth.minecraft.entitlements")
    msg = "Impossible de récupérer le profil Minecraft — réessaie (service Mojang peut-être indisponible), ou vérifie que ce compte possède bien Minecraft Java.";
  else if (code.startsWith("error.auth.minecraft"))
    msg = "Ce compte ne possède pas Minecraft : Java Edition (ou ce n'est pas le bon compte).";
  else if (code.startsWith("error.gui"))
    msg = "Connexion annulée.";
  else if (e && e.message && !code.startsWith("error."))
    msg = e.message;
  else
    msg = "Échec de la connexion Microsoft. Réessaie.";

  // Code brut entre crochets pour diagnostiquer (à retirer une fois résolu).
  return code && code.startsWith("error.") ? `${msg} [${code}]` : msg;
}

function saveRefresh(xboxManager) {
  try {
    const refresh = xboxManager.save();
    fs.mkdirSync(paths.dataDir, { recursive: true });
    fs.writeFileSync(paths.accountFile, JSON.stringify({ refresh }), "utf-8");
  } catch (e) {
    // Non bloquant : l'utilisateur devra juste se reconnecter.
    console.warn("[auth] impossible de sauvegarder le compte:", e.message);
  }
}

function loadRefresh() {
  try {
    const raw = fs.readFileSync(paths.accountFile, "utf-8");
    return JSON.parse(raw).refresh;
  } catch {
    return null;
  }
}

function profileFrom(mcToken) {
  const mclc = mcToken.mclc();
  return {
    name: mclc.name,
    uuid: mclc.uuid,
    // Évite d'exposer les tokens au renderer.
  };
}

async function login(onBrowserOpened) {
  // Sans app Azure configurée : ancien flux fenêtre intégrée (client par défaut).
  if (!authClientId()) {
    try {
      const auth = new Auth("select_account");
      const xbox = await auth.launch("electron");
      const mcToken = await xbox.getMinecraft();
      saveRefresh(xbox);
      return { token: mcToken, profile: profileFrom(mcToken) };
    } catch (e) {
      throw new Error(friendlyAuthError(e));
    }
  }

  // Avec app Azure : connexion dans le navigateur système (redirection localhost).
  const authManager = makeAuth();

  return new Promise((resolve, reject) => {
    let done = false;
    const finish = (action) => {
      if (done) return;
      done = true;
      try {
        if (authManager.app) authManager.app.close();
      } catch {}
      action();
    };

    authManager
      .setServer(async (xboxManager) => {
        try {
          const mcToken = await xboxManager.getMinecraft();
          saveRefresh(xboxManager);
          finish(() => resolve({ token: mcToken, profile: profileFrom(mcToken) }));
        } catch (e) {
          finish(() => reject(new Error(friendlyAuthError(e))));
        }
      })
      .then(({ link }) => {
        // Ouvre la page de connexion Microsoft dans le navigateur par défaut.
        shell.openExternal(link);
        if (typeof onBrowserOpened === "function") onBrowserOpened(link);
        setTimeout(() => {
          finish(() => reject(new Error("Délai de connexion dépassé (5 min). Réessaie.")));
        }, LOGIN_TIMEOUT_MS);
      })
      .catch((e) => finish(() => reject(new Error(friendlyAuthError(e)))));
  });
}

async function silent() {
  const refresh = loadRefresh();
  if (!refresh) return null;
  try {
    const authManager = makeAuth();
    const xboxManager = await authManager.refresh(refresh);
    const mcToken = await xboxManager.getMinecraft();
    saveRefresh(xboxManager);
    return { token: mcToken, profile: profileFrom(mcToken) };
  } catch (e) {
    console.warn("[auth] reconnexion silencieuse échouée:", e.message);
    return null;
  }
}

function logout() {
  try {
    fs.unlinkSync(paths.accountFile);
  } catch {
    /* déjà absent */
  }
}

module.exports = { login, silent, logout };

"use strict";

/**
 * Authentification Microsoft → Minecraft via le flux "DEVICE CODE".
 *
 * Pourquoi ce flux ?
 *  - PAS de fenêtre intégrée -> évite le blocage Microsoft « Bad user credential ».
 *  - Utilise le client Minecraft DE CONFIANCE (00000000402b5328), seul accepté
 *    par login_with_xbox (une app Azure custom donne un HTTP 403). Pas besoin
 *    d'app Azure.
 *  - L'utilisateur entre un code court sur microsoft.com/link dans SON navigateur.
 *
 * Chaîne : device code -> jeton MS -> Xbox Live -> XSTS -> login Minecraft ->
 * profil. Renvoie un token avec .mclc() (pour minecraft-launcher-core) et
 * .save() (refresh token).
 */

const crypto = require("crypto");

const CLIENT_ID = "00000000402b5328"; // client Minecraft de confiance (login_with_xbox OK)
const SCOPE = "XboxLive.signin offline_access";
const CONNECT_URL = "https://login.live.com/oauth20_connect.srf";
const TOKEN_URL = "https://login.live.com/oauth20_token.srf";

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

async function postForm(url, params) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params).toString(),
  });
  const json = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, json };
}

async function postJson(url, obj) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(obj),
  });
  const json = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, json };
}

/* --------------------- Xbox Live → XSTS → Minecraft ------------------------ */
async function xboxLive(msAccessToken) {
  const { ok, status, json } = await postJson("https://user.auth.xboxlive.com/user/authenticate", {
    Properties: { AuthMethod: "RPS", SiteName: "user.auth.xboxlive.com", RpsTicket: "d=" + msAccessToken },
    RelyingParty: "http://auth.xboxlive.com",
    TokenType: "JWT",
  });
  if (!ok) throw new Error("Xbox Live a refusé la connexion (HTTP " + status + ").");
  return json.Token;
}

async function xsts(xblToken) {
  const { ok, status, json } = await postJson("https://xsts.auth.xboxlive.com/xsts/authorize", {
    Properties: { SandboxId: "RETAIL", UserTokens: [xblToken] },
    RelyingParty: "rp://api.minecraftservices.com/",
    TokenType: "JWT",
  });
  if (!ok) {
    const xerr = json && json.XErr;
    if (xerr === 2148916233)
      throw new Error("Aucun profil Xbox sur ce compte Microsoft. Crée-en un sur xbox.com, puis réessaie.");
    if (xerr === 2148916235) throw new Error("Xbox Live n'est pas disponible dans le pays de ce compte.");
    if (xerr === 2148916238 || xerr === 2148916236 || xerr === 2148916237)
      throw new Error("Compte enfant : il doit être rattaché à une famille Microsoft (contrôle parental).");
    throw new Error("Xbox (XSTS) a refusé la connexion (HTTP " + status + (xerr ? ", XErr " + xerr : "") + ").");
  }
  return { token: json.Token, uhs: json.DisplayClaims.xui[0].uhs };
}

async function minecraftLogin(uhs, xstsToken) {
  const { ok, status, json } = await postJson(
    "https://api.minecraftservices.com/authentication/login_with_xbox",
    { identityToken: "XBL3.0 x=" + uhs + ";" + xstsToken }
  );
  if (!ok) throw new Error("Minecraft a refusé l'authentification (HTTP " + status + ").");
  return json.access_token;
}

async function minecraftProfile(mcToken) {
  const res = await fetch("https://api.minecraftservices.com/minecraft/profile", {
    headers: { Authorization: "Bearer " + mcToken, Accept: "application/json" },
  });
  if (res.status === 404 || res.status === 401) {
    throw new Error("Ce compte ne possède pas Minecraft : Java Edition (ou ce n'est pas le bon compte).");
  }
  if (!res.ok) throw new Error("Impossible de récupérer le profil Minecraft (HTTP " + res.status + "). Réessaie.");
  return res.json();
}

function parseXuid(mcToken) {
  try {
    const part = mcToken.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(Buffer.from(part, "base64").toString("utf8")).xuid || "";
  } catch {
    return "";
  }
}

function buildToken(mcToken, profile, refresh) {
  const uuid = profile.id;
  const name = profile.name;
  const xuid = parseXuid(mcToken);
  return {
    profile: { name, uuid },
    save() {
      return refresh;
    },
    mclc() {
      return {
        access_token: mcToken,
        client_token: crypto.randomUUID(),
        uuid,
        name,
        user_properties: {},
        meta: { type: "msa", xuid, demo: false },
      };
    },
  };
}

async function msTokenToMinecraft(ms) {
  const xbl = await xboxLive(ms.access_token);
  const x = await xsts(xbl);
  const mcToken = await minecraftLogin(x.uhs, x.token);
  const profile = await minecraftProfile(mcToken);
  return buildToken(mcToken, profile, ms.refresh_token);
}

/* ------------------------------ Device code -------------------------------- */
/**
 * Connexion interactive (device code).
 * @param {(info:{userCode:string,url:string})=>void} onCode  appelé pour afficher le code
 * @returns token launcher
 */
async function deviceLogin(onCode) {
  const start = await postForm(CONNECT_URL, {
    client_id: CLIENT_ID,
    scope: SCOPE,
    response_type: "device_code",
  });
  if (!start.ok || !start.json.device_code) {
    throw new Error("Impossible de démarrer la connexion Microsoft (HTTP " + start.status + ").");
  }
  const { device_code, user_code, verification_uri, interval, expires_in } = start.json;
  if (typeof onCode === "function") {
    // "otc" pre-fills the code on microsoft.com/link, so the player has nothing to type.
    const base = verification_uri || "https://www.microsoft.com/link";
    const url = base + (base.includes("?") ? "&" : "?") + "otc=" + encodeURIComponent(user_code);
    onCode({ userCode: user_code, url });
  }

  let waitMs = (interval || 5) * 1000;
  const deadline = Date.now() + (expires_in || 900) * 1000;

  while (Date.now() < deadline) {
    await delay(waitMs);
    const { ok, json } = await postForm(TOKEN_URL, {
      client_id: CLIENT_ID,
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      device_code,
    });
    if (ok && json.access_token) return msTokenToMinecraft(json);

    switch (json.error) {
      case "authorization_pending":
        break;
      case "slow_down":
        waitMs += 5000;
        break;
      case "authorization_declined":
        throw new Error("Connexion refusée dans le navigateur.");
      case "expired_token":
        throw new Error("Code expiré. Relance la connexion.");
      case "bad_verification_code":
        break;
      default:
        throw new Error("Microsoft : " + (json.error_description || json.error || "erreur de connexion"));
    }
  }
  throw new Error("Délai de connexion dépassé. Réessaie.");
}

/** Reconnexion via refresh token (sans interaction). */
async function refresh(refreshToken) {
  const { ok, json } = await postForm(TOKEN_URL, {
    client_id: CLIENT_ID,
    grant_type: "refresh_token",
    refresh_token: refreshToken,
    scope: SCOPE,
  });
  if (!ok || !json.access_token) throw new Error("Refresh Microsoft échoué.");
  return msTokenToMinecraft(json);
}

module.exports = { deviceLogin, refresh };

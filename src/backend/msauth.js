"use strict";

/**
 * Authentification Microsoft → Minecraft MODERNE (OAuth 2.0 v2 + PKCE), via le
 * NAVIGATEUR SYSTÈME et une app Azure (client public).
 *
 * Pourquoi ce module ? msmc utilise les anciens endpoints login.live.com, qui
 * ne fonctionnent pas avec une app Azure custom (Minecraft refuse le jeton à
 * l'étape login_with_xbox). On réimplémente donc le flux avec les endpoints
 * v2.0 (login.microsoftonline.com), exactement comme les launchers de référence
 * (Prism, etc.), ce qui débloque la connexion navigateur sans fenêtre intégrée.
 *
 * Chaîne : code OAuth (navigateur+loopback) → jeton MS → Xbox Live → XSTS →
 * login Minecraft → profil. Renvoie un token avec .mclc()/.save() compatible
 * avec le reste du launcher (minecraft-launcher-core).
 */

const http = require("http");
const crypto = require("crypto");
const { shell } = require("electron");

const AUTH_BASE = "https://login.microsoftonline.com/consumers/oauth2/v2.0";
const SCOPE = "XboxLive.signin offline_access";
const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;

function b64url(buf) {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function makePkce() {
  const verifier = b64url(crypto.randomBytes(32));
  const challenge = b64url(crypto.createHash("sha256").update(verifier).digest());
  return { verifier, challenge };
}

async function postForm(url, params) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params).toString(),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error("Microsoft : " + (json.error_description || json.error || "HTTP " + res.status));
  }
  return json;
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

/* ----------------------- OAuth navigateur + loopback ----------------------- */
function donePage(ok, detail) {
  const msg = ok
    ? "Connexion réussie ! Tu peux fermer cet onglet et revenir au launcher."
    : "Échec de connexion : " + (detail || "inconnu");
  return (
    "<!doctype html><html><head><meta charset='utf-8'><title>RE:CRAFT</title></head>" +
    "<body style='font-family:Segoe UI,sans-serif;background:#100a18;color:#ece7f3;text-align:center;padding-top:64px'>" +
    "<h1 style='color:#b026ff'>RE:CRAFT</h1><p style='font-size:18px'>" + msg + "</p></body></html>"
  );
}

/** Ouvre la connexion Microsoft dans le navigateur et récupère le code OAuth. */
function getAuthCode(clientId, onBrowserOpened) {
  const { verifier, challenge } = makePkce();
  return new Promise((resolve, reject) => {
    let redirect = "";
    let settled = false;
    const finish = (fn) => {
      if (settled) return;
      settled = true;
      try { server.close(); } catch {}
      clearTimeout(timer);
      fn();
    };

    const server = http.createServer((req, res) => {
      const u = new URL(req.url, redirect || "http://localhost");
      const code = u.searchParams.get("code");
      const err = u.searchParams.get("error_description") || u.searchParams.get("error");
      if (!code && !err) {
        res.writeHead(204).end();
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(donePage(!!code, err));
      if (code) finish(() => resolve({ code, verifier, redirect }));
      else finish(() => reject(new Error("Connexion Microsoft refusée : " + (err || "inconnu"))));
    });

    server.on("error", (e) => finish(() => reject(e)));

    const timer = setTimeout(
      () => finish(() => reject(new Error("Délai de connexion dépassé (5 min). Réessaie."))),
      LOGIN_TIMEOUT_MS
    );

    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      redirect = "http://localhost:" + port;
      const url =
        AUTH_BASE +
        "/authorize?" +
        new URLSearchParams({
          client_id: clientId,
          response_type: "code",
          redirect_uri: redirect,
          scope: SCOPE,
          code_challenge: challenge,
          code_challenge_method: "S256",
          prompt: "select_account",
        }).toString();
      shell.openExternal(url);
      if (typeof onBrowserOpened === "function") onBrowserOpened(url);
    });
  });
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
    if (xerr === 2148916235)
      throw new Error("Xbox Live n'est pas disponible dans le pays de ce compte.");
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
  if (!res.ok) {
    throw new Error("Impossible de récupérer le profil Minecraft (HTTP " + res.status + "). Réessaie.");
  }
  return res.json();
}

function parseXuid(mcToken) {
  try {
    const part = mcToken.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const payload = JSON.parse(Buffer.from(part, "base64").toString("utf8"));
    return payload.xuid || "";
  } catch {
    return "";
  }
}

/** Construit un token compatible launcher (.mclc() pour MCLC, .save() pour le refresh). */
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

/** Jeton MS (v2.0) -> chaîne Xbox/Minecraft -> token launcher. */
async function msTokenToMinecraft(ms) {
  const xbl = await xboxLive(ms.access_token);
  const x = await xsts(xbl);
  const mcToken = await minecraftLogin(x.uhs, x.token);
  const profile = await minecraftProfile(mcToken);
  return buildToken(mcToken, profile, ms.refresh_token);
}

/* ------------------------------- API publique ------------------------------ */
/** Connexion interactive (navigateur). @returns token launcher */
async function login(clientId, onBrowserOpened) {
  const { code, verifier, redirect } = await getAuthCode(clientId, onBrowserOpened);
  const ms = await postForm(AUTH_BASE + "/token", {
    client_id: clientId,
    grant_type: "authorization_code",
    code,
    redirect_uri: redirect,
    code_verifier: verifier,
    scope: SCOPE,
  });
  return msTokenToMinecraft(ms);
}

/** Reconnexion via refresh token (sans interaction). @returns token launcher */
async function refresh(clientId, refreshToken) {
  const ms = await postForm(AUTH_BASE + "/token", {
    client_id: clientId,
    grant_type: "refresh_token",
    refresh_token: refreshToken,
    scope: SCOPE,
  });
  return msTokenToMinecraft(ms);
}

module.exports = { login, refresh };

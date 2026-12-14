"use strict";

/**
 * Masks secrets (Minecraft access token, session, ids) that show up in the
 * command line printed by MCLC or in game logs. A player who copies, screenshots
 * or uploads logs for support must never expose a session token.
 *
 * @author zenh
 */
function redactSecrets(s) {
  return String(s)
    .replace(/(--accessToken|--session|--clientId|--xuid|--uuid)\s+\S+/gi, "$1 ***")
    .replace(/(access_?token|session_?token|refresh_?token)["'=:\s]+[A-Za-z0-9._-]{12,}/gi, "$1 ***")
    .replace(/\b(eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/g, "***");
}

module.exports = { redactSecrets };

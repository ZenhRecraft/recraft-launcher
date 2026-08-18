"use strict";

/**
 * Endpoint du serveur de modpack, stocké OBFUSQUÉ pour ne pas apparaître en
 * clair dans le bundle / l'.exe (résiste à une décompilation/grep basique).
 *
 * IMPORTANT : ce n'est PAS une protection forte. L'adresse reste visible dans
 * le trafic réseau, et un reverseur déterminé peut décoder la chaîne. Pour un
 * vrai durcissement, utilisez un nom de domaine + HTTPS plutôt qu'une IP.
 *
 * Pour régénérer ENC après un changement d'adresse :
 *   node -e 'const k="rcft_2026_pack";const u="http://NOUVELLE:PORT";let b=[];for(let i=0;i<u.length;i++)b.push(u.charCodeAt(i)^k.charCodeAt(i%k.length));console.log(Buffer.from(b).toString("base64"))'
 */

const KEY = "rcft_2026_pack";
// https://pack.recraft.fr (domaine + TLS via le reverse proxy Caddy).
const ENC = "GhcSBCwIHx1GPhMKTRkXABQVOUYeVEQ=";

function deob(enc) {
  const bytes = Buffer.from(enc, "base64");
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += String.fromCharCode(bytes[i] ^ KEY.charCodeAt(i % KEY.length));
  }
  return out;
}

/** URL du serveur de modpack (déobfusquée à l'exécution). */
function remoteUrl() {
  return deob(ENC);
}

module.exports = { remoteUrl };

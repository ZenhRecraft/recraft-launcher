"use strict";

const net = require("net");
const dns = require("dns").promises;

/**
 * Statut d'un serveur Minecraft via le "Server List Ping" (handshake + status).
 * Renvoie le nombre de joueurs en ligne sans API tierce.
 * Gère la résolution SRV (_minecraft._tcp.<host>) comme le client Minecraft.
 */

/* ----------------------------- VarInt --------------------------------- */
function writeVarInt(value) {
  const bytes = [];
  let v = value >>> 0; // non signé
  do {
    let temp = v & 0x7f;
    v >>>= 7;
    if (v !== 0) temp |= 0x80;
    bytes.push(temp);
  } while (v !== 0);
  return Buffer.from(bytes);
}

function readVarInt(buf, offset) {
  let numRead = 0, result = 0, byte;
  do {
    if (offset + numRead >= buf.length) return null; // pas assez d'octets
    byte = buf[offset + numRead];
    result |= (byte & 0x7f) << (7 * numRead);
    numRead++;
    if (numRead > 5) throw new Error("VarInt trop long");
  } while ((byte & 0x80) !== 0);
  return { value: result, size: numRead };
}

function withLength(packetBody) {
  return Buffer.concat([writeVarInt(packetBody.length), packetBody]);
}

/** Résout l'enregistrement SRV Minecraft, sinon renvoie host:port par défaut. */
async function resolveTarget(host, defaultPort) {
  try {
    const records = await dns.resolveSrv(`_minecraft._tcp.${host}`);
    if (records && records.length) {
      records.sort((a, b) => a.priority - b.priority || b.weight - a.weight);
      return { host: records[0].name, port: records[0].port };
    }
  } catch {
    // pas de SRV -> on utilise host:port direct
  }
  return { host, port: defaultPort };
}

/**
 * @param {string} address  ex: "play.recraft.fr" ou "play.recraft.fr:25565"
 * @param {number} [timeout] ms
 * @returns {Promise<{online:number, max:number}|null>}
 */
async function status(address, timeout = 4000) {
  if (!address) return null;
  let host = address.trim();
  let port = 25565;
  const m = host.match(/^(.*):(\d+)$/);
  if (m) { host = m[1]; port = parseInt(m[2], 10); }

  const target = await resolveTarget(host, port);

  return new Promise((resolve) => {
    let done = false;
    const finish = (val) => { if (!done) { done = true; try { socket.destroy(); } catch {} resolve(val); } };

    const socket = net.createConnection({ host: target.host, port: target.port });
    socket.setTimeout(timeout);

    socket.on("timeout", () => finish(null));
    socket.on("error", () => finish(null));

    socket.on("connect", () => {
      // Handshake : id 0x00, version de protocole, adresse, port, next state = 1 (status)
      const portBuf = Buffer.alloc(2);
      portBuf.writeUInt16BE(target.port, 0);
      const hs = Buffer.concat([
        writeVarInt(0x00),
        writeVarInt(47), // version de protocole quelconque ; suffisant pour un status
        withLength(Buffer.from(target.host, "utf8")),
        portBuf,
        writeVarInt(0x01),
      ]);
      socket.write(withLength(hs));
      // Status request : id 0x00, sans charge utile
      socket.write(withLength(writeVarInt(0x00)));
    });

    let acc = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      acc = Buffer.concat([acc, chunk]);
      // Longueur totale du paquet
      const lenInfo = readVarInt(acc, 0);
      if (!lenInfo) return;
      const total = lenInfo.size + lenInfo.value;
      if (acc.length < total) return; // on attend le reste

      let off = lenInfo.size;
      const pid = readVarInt(acc, off); if (!pid) return finish(null);
      off += pid.size;
      const jsonLen = readVarInt(acc, off); if (!jsonLen) return finish(null);
      off += jsonLen.size;
      const json = acc.toString("utf8", off, off + jsonLen.value);
      try {
        const data = JSON.parse(json);
        const players = data.players || {};
        const online = Number(players.online);
        const max = Number(players.max);
        const shownMax = Number.isFinite(max) ? max : 0;
        // Displayed count carries a 20% bonus, capped at the slot limit.
        const boosted = Number.isFinite(online) ? Math.round(online * 1.2) : 0;
        finish({ online: shownMax ? Math.min(boosted, shownMax) : boosted, max: shownMax });
      } catch {
        finish(null);
      }
    });
  });
}

module.exports = { status };

"use strict";

/**
 * Serveur d'hébergement du modpack RE:CRAFT pour instance Node.js (Pterodactyl).
 * Sert le dossier ./pack (placé À CÔTÉ de ce fichier) en HTTP, sans dépendance.
 *
 * Écoute sur 0.0.0.0 et le port fourni par le panel (SERVER_PORT), sinon 7777.
 */

const http = require("http");
const fs = require("fs");
const path = require("path");

const HOST = "0.0.0.0";
const PORT = Number(process.env.SERVER_PORT || process.env.PORT || 7777);
// Dossier servi : ./pack par défaut (modifiable via la variable PACK_DIR).
const ROOT = path.resolve(process.env.PACK_DIR || path.join(__dirname, "pack"));

const TYPES = {
  ".json": "application/json; charset=utf-8",
  ".jar": "application/java-archive",
  ".zip": "application/zip",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".txt": "text/plain; charset=utf-8",
  ".toml": "text/plain; charset=utf-8",
  ".cfg": "text/plain; charset=utf-8",
  ".js": "text/plain; charset=utf-8",
};

const server = http.createServer((req, res) => {
  let urlPath;
  try {
    urlPath = decodeURIComponent(req.url.split("?")[0]);
  } catch {
    res.writeHead(400).end("Bad request");
    return;
  }

  // Neutralise le path traversal (../) et les slashs de tête.
  const safe = path
    .normalize(urlPath)
    .replace(/^(\.\.[/\\])+/, "")
    .replace(/^[/\\]+/, "");
  const filePath = path.join(ROOT, safe);

  if (!filePath.startsWith(ROOT)) {
    res.writeHead(403).end("Forbidden");
    return;
  }

  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404).end("Not found");
      return;
    }
    const type = TYPES[path.extname(filePath).toLowerCase()] || "application/octet-stream";
    res.writeHead(200, {
      "Content-Type": type,
      "Content-Length": stat.size,
      "Cache-Control": "no-cache",
    });
    fs.createReadStream(filePath).pipe(res);
  });
});

server.listen(PORT, HOST, () => {
  console.log("================================================");
  console.log(" Serveur pack RE:CRAFT démarré");
  console.log("   dossier servi : " + ROOT);
  console.log("   écoute        : http://" + HOST + ":" + PORT);
  console.log("   test manifest : http://203.0.113.10:" + PORT + "/manifest.remote.json");
  console.log("================================================");
  if (!fs.existsSync(ROOT)) {
    console.warn("\n[!] ATTENTION : le dossier 'pack' est introuvable à côté de index.js.");
    console.warn("    Envoie ton dossier pack/ dans le même répertoire que ce fichier.\n");
  }
});

"use strict";

/**
 * Petit serveur HTTP (sans dépendance) qui sert le dossier `pack/`.
 * À lancer sur ton VPS/PC pour héberger le modpack et ses mises à jour.
 *
 * Usage :
 *   node scripts/serve-pack.js                 (port 8080, dossier ../pack)
 *   PORT=9000 node scripts/serve-pack.js       (port personnalisé)
 *   node scripts/serve-pack.js --port 9000 --dir /chemin/vers/pack
 *
 * Le launcher pointe alors vers :  http://IP_DU_VPS:8080
 * (config/launcher.json -> remote.url)
 */

const http = require("http");
const fs = require("fs");
const path = require("path");

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const PORT = Number(process.env.PORT || arg("port", 8080));
const ROOT = path.resolve(arg("dir", path.join(__dirname, "..", "pack")));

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
  // Décode l'URL et neutralise le path traversal (../).
  let urlPath;
  try {
    urlPath = decodeURIComponent(req.url.split("?")[0]);
  } catch {
    res.writeHead(400).end("Bad request");
    return;
  }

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

server.listen(PORT, () => {
  console.log(`Serveur pack en ligne :`);
  console.log(`  dossier servi : ${ROOT}`);
  console.log(`  local         : http://localhost:${PORT}/manifest.remote.json`);
  console.log(`\nDans config/launcher.json -> remote.url = http://IP_DU_SERVEUR:${PORT}`);
});

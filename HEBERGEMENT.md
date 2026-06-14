# Héberger le modpack et faire les mises à jour — guide pas à pas

Ce guide explique **précisément** comment publier le dossier `pack/` en ligne
pour que tous les joueurs reçoivent automatiquement le modpack et ses mises à
jour, **sans réinstaller le launcher**.

---

## 0. Avant tout : nettoyer le dossier `pack/`

En copiant l'instance CurseForge, tu as amené des fichiers **personnels** qui
ne doivent PAS être distribués (ils sont propres à ton PC). Supprime-les de
`pack/` pour garder un dossier propre et léger :

**À SUPPRIMER de `pack/` :**
- Dossiers : `saves/`, `logs/`, `local/`, `journeymap/`, `ldlib/`,
  `profileImage/`, `observable_announce/`, `.curseclient/`
- Fichiers : `usercache.json`, `minecraftinstance.json`, `servers.dat_old`,
  `rhino.local.properties`, `modlist.html`, `patchouli_data.json`

**À GARDER dans `pack/` :**
- `manifest.json` (réglages de synchro — ne pas supprimer)
- `manifest.remote.json` (généré, pour l'hébergement)
- `forge/` (l'installateur Forge)
- `mods/`
- Tout ce qui est listé dans `manifest.json` → `copyOnUpdate` :
  `config`, `defaultconfigs`, `kubejs`, `scripts`, `resourcepacks`,
  `shaderpacks`, `patchouli_books`, `quests_structures`, `fancymenu_data`,
  `skyblockbuilder`

> Seuls `mods` + les dossiers de `copyOnUpdate` sont synchronisés chez les
> joueurs. Si un dossier de contenu manque à l'appel, ajoute-le dans
> `copyOnUpdate` ; s'il est en trop, retire-le.

Après le ménage, **régénère le manifeste** :
```
npm run build-manifest
```

---

## 1. Choisir où héberger

Tu as besoin d'un serveur qui sert des **fichiers statiques** en HTTP(S).
Deux cas détaillés ci-dessous : **VPS (nginx)** et **Azuriom**.

> Le pack pèse ~675 Mo. Vérifie que ton hébergement a la place.

---

## 2A. Héberger sur un VPS (avec nginx)

### Étape 1 — Envoyer le dossier `pack/` sur le VPS
Depuis ton PC Windows (PowerShell), avec `scp` (remplace `user` et `IP`) :
```powershell
scp -r "C:\Users\user\Desktop\Perso\Serveur Recraft\Recraft\launcher\pack" user@IP:/var/www/recraft/pack
```
(ou utilise WinSCP / FileZilla en glisser-déposer vers `/var/www/recraft/pack`.)

### Étape 2 — Configurer nginx
Sur le VPS :
```bash
sudo nano /etc/nginx/sites-available/recraft
```
Colle (adapte `server_name` à ton domaine, ou mets l'IP) :
```nginx
server {
    listen 80;
    server_name recraft.fr;

    location /pack/ {
        alias /var/www/recraft/pack/;
        autoindex off;
    }
}
```
Active et recharge :
```bash
sudo ln -s /etc/nginx/sites-available/recraft /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
```

### Étape 3 — (Recommandé) HTTPS gratuit
```bash
sudo apt install certbot python3-certbot-nginx -y
sudo certbot --nginx -d recraft.fr
```

### Étape 4 — Vérifier
Ouvre dans un navigateur :
```
https://recraft.fr/pack/manifest.remote.json
```
Tu dois voir du texte JSON. ✅ Si oui, l'hébergement marche.

---

## 2B. Héberger sur Azuriom

Azuriom est installé dans un dossier web (souvent `public_html/` ou
`www/`). Les fichiers publics sont servis depuis le sous-dossier **`public/`**.

### Étape 1 — Se connecter en FTP
Avec **FileZilla** (ou le gestionnaire de fichiers de ton hébergeur),
connecte-toi à ton hébergement et va dans le dossier d'Azuriom, puis dans
`public/`.

### Étape 2 — Envoyer le pack
Crée un dossier `pack` **dans `public/`**, puis glisse-y tout le contenu de
ton dossier `pack/` local (mods, config, manifest.remote.json, etc.).

Chemin final sur le serveur :
```
.../public/pack/manifest.remote.json
.../public/pack/mods/...
```

### Étape 3 — Vérifier
Ouvre dans un navigateur :
```
https://TON-SITE-AZURIOM/pack/manifest.remote.json
```
Tu dois voir du JSON. ✅

> ⚠️ Quota disque : sur de l'hébergement mutualisé, 675 Mo peut être beaucoup.
> Si ça ne passe pas, prends un VPS (section 2A) ou un stockage objet
> (Cloudflare R2 / Backblaze B2, ~gratuit pour ce volume).

---

## 2C. Héberger avec un serveur Node.js (le plus simple)

Un petit serveur Node (fourni, **sans dépendance**) sert le dossier `pack/`.

### En local / pour tester
```
npm run serve
```
Le pack est servi sur `http://localhost:8080`. Vérifie :
`http://localhost:8080/manifest.remote.json` → JSON. ✅

### Sur un VPS (pour de vrai)
1. **Installe Node.js** sur le VPS :
   ```bash
   curl -fsSL https://deb.nodesource.com/setup_20.x | sudo bash -
   sudo apt install -y nodejs
   ```
2. **Envoie** ton dossier `pack/` (+ `scripts/serve-pack.js`) sur le VPS,
   par ex. dans `/opt/recraft/`.
3. **Lance le serveur** (port 8080 par défaut) :
   ```bash
   node /opt/recraft/scripts/serve-pack.js --dir /opt/recraft/pack --port 8080
   ```
4. **Garde-le allumé en permanence** avec pm2 (redémarre tout seul) :
   ```bash
   sudo npm install -g pm2
   pm2 start "node /opt/recraft/scripts/serve-pack.js --dir /opt/recraft/pack --port 8080" --name recraft-pack
   pm2 save
   pm2 startup        # suis la ligne affichée pour le démarrage auto au boot
   ```
5. **Ouvre le port** dans le pare-feu :
   ```bash
   sudo ufw allow 8080
   ```
6. **Vérifie** depuis un navigateur :
   `http://IP_DU_VPS:8080/manifest.remote.json` → JSON. ✅

→ Dans `config/launcher.json` : `"url": "http://IP_DU_VPS:8080"`.

> HTTPS n'est **pas obligatoire** : le launcher télécharge via Node (pas de
> navigateur, donc pas de blocage HTTP). Si tu veux quand même du HTTPS propre,
> mets nginx en reverse proxy devant ce serveur Node (section 2A) et fais
> pointer `remote.url` sur `https://recraft.fr/pack`.

---

## 3. Régler l'adresse du serveur (une seule fois)

L'adresse du serveur de modpack est stockée **obfusquée** dans
`src/backend/endpoint.js` (pour ne pas l'exposer en clair dans l'`.exe`).
Elle est déjà réglée sur `http://203.0.113.10:7777`.

**Pour la changer** (ex. passage à un domaine + HTTPS), régénère la valeur :
```powershell
node -e "const k='rcft_2026_pack';const u='https://recraft.fr/pack';let b=[];for(let i=0;i<u.length;i++)b.push(u.charCodeAt(i)^k.charCodeAt(i%k.length));console.log(Buffer.from(b).toString('base64'))"
```
Copie la chaîne affichée dans `ENC` de `src/backend/endpoint.js`.

> `config/launcher.json` → `remote.url` est laissé **vide** exprès (pas d'IP en
> clair dans le bundle). Le renseigner ne sert que pour un test en dev (il
> surcharge alors l'endpoint obfusqué).

Puis génère l'exécutable et distribue-le **une fois** :
```
npm run dist
```
L'installateur est dans `dist/`. C'est cette version que tes joueurs installent.

> ⚠️ Le pack n'est **PAS** embarqué dans l'`.exe` (installeur léger). Au
> **premier** lancement, le launcher télécharge tout depuis ton serveur (Forge,
> mods, configs — ~680 Mo). **Ton serveur doit donc être allumé** pour que les
> joueurs puissent installer la première fois.

---

## 4. Faire une mise à jour (changer le modpack / ajouter / retirer des mods)

À refaire **à chaque fois** que tu veux modifier le contenu :

1. **Modifie `pack/`** :
   - Ajouter un mod → mets le `.jar` dans `pack/mods/`
   - Retirer un mod → supprime le `.jar` de `pack/mods/`
   - Changer une config → édite le fichier dans `pack/config/`, etc.
   - Changer complètement de modpack → remplace `pack/mods/` + `pack/config/`
     (garde la même version de Forge, sinon voir la note plus bas)

2. **Incrémente `packVersion`** dans `pack/manifest.json`
   (ex. `"1.0.0"` → `"1.0.1"`). **C'est ce qui déclenche la mise à jour** chez
   les joueurs.

3. **Régénère le manifeste** :
   ```
   npm run build-manifest
   ```

4. **Ré-uploade le dossier `pack/`** au même endroit (VPS ou Azuriom).
   - Le plus simple : ré-uploade tout `pack/` en écrasant.
   - Tu peux n'uploader que les fichiers changés + **toujours**
     `manifest.remote.json` (c'est lui qui fait foi).

→ Au prochain lancement, chaque joueur télécharge **uniquement** ce qui a
changé, et les mods retirés sont **supprimés** automatiquement. Rien à
réinstaller. 🎉

### Cas particulier : changer la version de Forge
La version de Forge est figée dans le launcher (`config/launcher.json` →
`minecraft.forgeInstaller` / `forgeVersion`). Si tu changes de version de
Forge, il faut **rebuild + redistribuer** le launcher (`npm run dist`). Pour
de simples ajouts/retraits de mods, ce n'est PAS nécessaire.

---

## Récap express

| Action | Rebuild launcher ? | Étapes |
|--------|:--:|--------|
| Ajouter / retirer un mod | ❌ | éditer `pack/mods/` → bump `packVersion` → `npm run build-manifest` → uploader `pack/` |
| Changer des configs | ❌ | éditer `pack/config/…` → bump `packVersion` → `build-manifest` → uploader |
| Changer tout le modpack (même Forge) | ❌ | remplacer `pack/` → bump `packVersion` → `build-manifest` → uploader |
| Changer la version de Forge | ✅ | éditer `launcher.json` + `pack/forge/` → `npm run dist` → redistribuer |
| Changer le thème / logo / textes | ✅ | éditer `theme/` + `config/launcher.json` → `npm run dist` → redistribuer |

# Mises à jour automatiques du launcher

Le launcher se met à jour **tout seul** via les **Releases GitHub** : les joueurs
n'ont plus jamais besoin de retélécharger le `.exe`. Au démarrage, le launcher
vérifie s'il existe une version plus récente, la télécharge en arrière-plan, puis
propose un bouton **« Redémarrer »** pour l'installer.

Techniquement : `electron-updater` lit les Releases d'un dépôt **public** dédié
(`ZenhRecraft/recraft-launcher-releases`). On utilise un dépôt **séparé et public**
pour les releases (et non le dépôt source qui est privé) afin que les joueurs
puissent télécharger les mises à jour **sans authentification**, tout en gardant
l'IP du serveur privée (elle reste uniquement dans le dépôt source).

---

## ⚙️ Configuration (une seule fois)

1. **Créer le dépôt public des releases**
   - Sur GitHub : nouveau dépôt **public** nommé `recraft-launcher-releases`
     (compte `ZenhRecraft`). Il peut rester vide, ne mettez **aucun code** dedans.

2. **Créer un token d'accès** (pour que le CI puisse y publier)
   - GitHub → *Settings* → *Developer settings* → *Personal access tokens* →
     **Tokens (classic)** → *Generate new token (classic)*.
   - Cochez la case **`repo`**. Validez et **copiez le token**.

3. **Ajouter le token comme secret dans le dépôt source** (`recraft-launcher`)
   - *Settings* → *Secrets and variables* → *Actions* → *New repository secret*.
   - Nom : **`GH_RELEASE_TOKEN`** — Valeur : le token copié.

C'est terminé. Vous n'aurez plus jamais à refaire ces étapes.

---

## 🚀 Publier une nouvelle version

À chaque fois que vous modifiez le launcher :

1. **Incrémentez le numéro de version** dans `package.json`
   (champ `"version"`, ex. `1.1.0` → `1.1.1`). Mettez aussi à jour
   `config/launcher.json` (champ `"version"`) si vous voulez l'afficher.

2. **Validez et poussez** :
   ```bash
   git add -A
   git commit -m "Launcher v1.1.1"
   git push
   ```

3. **Créez et poussez le tag** correspondant (c'est lui qui déclenche la build) :
   ```bash
   git tag v1.1.1
   git push origin v1.1.1
   ```

4. **GitHub Actions** compile automatiquement Windows / Linux / macOS et publie
   une **Release brouillon** sur `recraft-launcher-releases`, avec les fichiers
   d'installation **et** les métadonnées d'auto-update
   (`latest.yml`, `latest-linux.yml`, `latest-mac.yml`).

5. Allez sur le dépôt **`recraft-launcher-releases`** → onglet *Releases* →
   ouvrez le brouillon `v1.1.1` → cliquez **« Publish release »**.

   ➡️ Dès qu'elle est publiée, **tous les joueurs reçoivent la mise à jour**
   automatiquement au prochain lancement du launcher.

> 💡 Pour le **tout premier** lien à donner aux joueurs, prenez le `.exe`
> (et `.AppImage` / `.dmg`) dans cette release. Les fois suivantes, la mise à
> jour est automatique.

---

## 📰 Mettre à jour les actualités (sans nouvelle version)

Les actualités de la page d'accueil n'ont **pas** besoin d'une mise à jour du
launcher : éditez le fichier `news.json` côté serveur de pack.

- Déposez un fichier **`news.json`** à la racine de votre serveur de pack
  (la même adresse qui héberge `mods/`, `config/`, etc.).
- Format (identique à `config/news.json`) :
  ```json
  {
    "news": [
      { "title": "Titre", "date": "20 juin 2026", "body": "Texte…", "image": "https://exemple.com/image.png" }
    ]
  }
  ```
- `image` est optionnel : soit une **URL** (téléchargée et mise en cache
  automatiquement), soit un chemin local livré avec le launcher
  (`assets/news/mon-image.png` après l'avoir déposé dans `theme/assets/news/`).

Si aucun `news.json` distant n'est trouvé, le launcher utilise celui embarqué
(`config/news.json`).

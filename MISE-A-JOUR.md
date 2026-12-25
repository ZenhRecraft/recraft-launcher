# Launcher updates / Mises à jour du launcher

## English

The launcher updates itself through `electron-updater` with the `generic` provider. It reads
`https://recraft.fr/telechargements/latest.yml`, downloads the installer in the background and
offers a restart. The stable public link `https://recraft.fr/download` always resolves to the
installer named in `latest.yml`, so nothing else needs editing when a version ships.

### Publishing a version

1. Bump `version` in `package.json`, `package-lock.json` (two places) and `config/launcher.json`,
   and add a `patchNotes` entry at the top of `config/launcher.json`.
2. Check the UI. Run `npm start`, or render it off screen when a recording is in progress.
3. Build with `CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --win --publish never`.
4. Upload `Recraft-Launcher-Setup-<version>.exe`, its `.blockmap`, then `latest.yml` last, into
   `/var/www/azuriom/public/telechargements` of the `azuriom` container. Keep the previous
   `latest.yml` as `latest.yml.<old version>` and restore the owner of each file.
5. Check over HTTPS that `latest.yml` shows the new version, that `/download` redirects to the new
   installer and that the sha512 of the downloaded installer matches `latest.yml`.
6. Commit, tag `v<version>` and push. The tag starts the GitHub Actions build, which publishes
   nothing.
7. Submit the new installer to Microsoft as a false positive at
   `https://www.microsoft.com/en-us/wdsi/filesubmission` (Software developer, Microsoft Defender
   Antivirus, "Incorrectly detected as malware/malicious"), signed in with the owner's Microsoft
   account. Do it for every version, because the installer is not signed yet.

### Code signing

Free signing was requested from the SignPath Foundation on 2026-12-25 for this public MIT repository. Until it is
granted, step 7 is the only way to reduce SmartScreen and Defender warnings.

## Français

Le launcher se met à jour tout seul avec `electron-updater` et le fournisseur `generic`. Il lit
`https://recraft.fr/telechargements/latest.yml`, télécharge l'installateur en arrière plan puis
propose de redémarrer. Le lien public `https://recraft.fr/download` suit toujours l'installateur
indiqué dans `latest.yml`, il n'y a donc rien d'autre à modifier à chaque version.

### Publier une version

1. Monter `version` dans `package.json`, `package-lock.json` (deux endroits) et
   `config/launcher.json`, et ajouter une entrée `patchNotes` en tête de `config/launcher.json`.
2. Vérifier l'interface avec `npm start`, ou la rendre hors écran pendant un enregistrement.
3. Compiler avec `CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --win --publish never`.
4. Déposer `Recraft-Launcher-Setup-<version>.exe`, son `.blockmap`, puis `latest.yml` en dernier,
   dans `/var/www/azuriom/public/telechargements` du conteneur `azuriom`. Garder l'ancien
   `latest.yml` sous `latest.yml.<ancienne version>` et remettre le propriétaire de chaque fichier.
5. Vérifier en HTTPS que `latest.yml` annonce la nouvelle version, que `/download` redirige vers le
   nouvel installateur et que le sha512 de l'installateur téléchargé correspond à `latest.yml`.
6. Commiter, taguer `v<version>` et pousser. Le tag lance la compilation GitHub Actions, qui ne
   publie rien.
7. Soumettre le nouvel installateur à Microsoft comme faux positif sur
   `https://www.microsoft.com/en-us/wdsi/filesubmission` (Software developer, Microsoft Defender
   Antivirus, "Incorrectly detected as malware/malicious"), connecté avec le compte Microsoft du
   propriétaire. À faire à chaque version, tant que l'installateur n'est pas signé.

### Signature du code

La demande de signature gratuite à la SignPath Foundation a été envoyée le 25/12/2026 (dépôt public, licence MIT).
En attendant, l'étape 7 est le seul moyen de réduire les avertissements SmartScreen et Defender.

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

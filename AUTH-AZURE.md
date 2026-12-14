> **Obsolete.** The launcher no longer needs an Azure app. Sign-in uses the Microsoft device code flow with the trusted Minecraft client id (`src/backend/msauth.js`). This page is kept for history only.
>
> **Obsolète.** Le launcher n'a plus besoin d'une app Azure. La connexion passe par le code d'appareil Microsoft avec le client Minecraft de confiance (`src/backend/msauth.js`). Cette page n'est gardée que pour l'historique.

# Connexion Microsoft via le navigateur — créer ton app Azure

Pour que le launcher fasse la connexion Microsoft **dans le navigateur** (au lieu
de la fenêtre intégrée que Microsoft bloque parfois avec « Bad user credential »),
il faut **ta propre application Microsoft** qui autorise la redirection
`http://localhost`. C'est **gratuit** et ça prend ~5 minutes.

## Étapes
1. Va sur **https://entra.microsoft.com** (connecte-toi avec n'importe quel compte
   Microsoft — c'est juste le **propriétaire** de l'app, pas un compte joueur).
2. Menu : **Identité → Applications → Inscriptions d'applications** →
   **+ Nouvelle inscription**.
3. Remplis :
   - **Nom** : `Recraft Launcher`
   - **Types de comptes pris en charge** :
     **« Comptes Microsoft personnels uniquement »** (les comptes Minecraft sont
     des comptes Microsoft personnels).
   - **URI de redirection** : choisis **« Client public/natif (mobile et bureau) »**
     et mets exactement : `http://localhost`
4. Clique **Inscrire**.
5. Sur la page **Vue d'ensemble**, copie l'**ID d'application (client)**
   (un identifiant du type `xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx`).
6. (Vérification) Menu **Authentification** :
   - Sous « Applications mobiles et de bureau », `http://localhost` doit être listé.
   - Active **« Autoriser les flux de client public »** = **Oui**, puis **Enregistrer**.

## Ensuite
Colle l'**ID d'application (client)** dans `config/launcher.json` :
```json
"auth": { "clientId": "TON-ID-CLIENT-ICI" }
```
Puis rebuild le launcher (`npm run dist`). La connexion se fera alors dans le
navigateur pour tous les joueurs.

## Notes
- L'ID client **n'est pas un secret** (c'est un identifiant public, normal de
  l'embarquer dans l'app). Pas de « client secret » nécessaire.
- Si `clientId` est **vide**, le launcher utilise l'ancienne fenêtre intégrée
  (comportement d'origine).

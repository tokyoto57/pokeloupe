# PokéLoupe

Appli perso (PWA) pour collection Pokémon TCG : scan par IA, prix Cardmarket, historique des prix, classeur, extensions à compléter, pré-grading.

- `index.html`, `app.js`, `style.css`, `sw.js`, `manifest.webmanifest` : l'appli
- `scripts/snapshot.mjs` + `.github/workflows/prices.yml` : robot qui relève les prix chaque jour dans `history/`
- `tracked.json` : extensions suivies par le robot (toutes celles des 3 dernières années + `sets` en plus)

Données : [TCGdex](https://tcgdex.dev) (Cardmarket, TCGplayer). Reconnaissance : Google Gemini (clé de l'utilisateur, stockée sur l'appareil).
Appli non officielle, sans lien avec The Pokémon Company.

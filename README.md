# PokéLoupe

Appli perso (PWA) pour collection Pokémon TCG : scan en direct sur l'appareil, prix Cardmarket, historique des prix, classeur, extensions à compléter.

- `index.html`, `app.js`, `style.css`, `sw.js`, `manifest.webmanifest` : l'appli
- `scripts/snapshot.mjs` + `.github/workflows/prices.yml` : robot qui relève les prix chaque jour dans `history/`
- `tracked.json` : extensions suivies par le robot (toutes celles des 3 dernières années + `sets` en plus)
- `data/dex.json` : index Pokédex (noms FR, types, génération, taille, poids) construit à partir des données de [PokéAPI](https://github.com/PokeAPI/pokeapi) — licence dans `data/LICENSE-pokeapi.txt`
- `PACK.md` + `pack-template.json` : pack graphique personnel (images de l'utilisateur, stockées sur l'appareil ou chargées depuis ses adresses, jamais dans ce dépôt)

Données : [TCGdex](https://tcgdex.dev) (Cardmarket, TCGplayer). Reconnaissance : réseaux entraînés pour l'appli, exécutés sur l'appareil (data/vision).
Appli non officielle, sans lien avec The Pokémon Company.

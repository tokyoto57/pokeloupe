# Pack graphique PokéLoupe

Le pack graphique permet de remplacer les images de l'interface par tes propres ressources.
Il est **vide par défaut** : chaque emplacement vide garde le design de base de l'appli.

Les images du pack **ne sont jamais stockées dans ce dépôt** :
- soit elles sont importées depuis tes fichiers et restent **sur l'appareil** (stockage du navigateur) ;
- soit tu indiques une **adresse https** et le navigateur les charge directement depuis cette adresse
  (elles sont ensuite gardées en cache pour le hors ligne quand le serveur le permet).

Tu es responsable des images que tu ajoutes : vérifie leurs conditions d'utilisation.

## Où le régler

Appli → **Réglages** → **Pack graphique**. Pour chaque emplacement :
- **Fichier** : choisir une image sur l'appareil ;
- **Adresse** (ou **Modèle** pour les Pokémon) : coller une adresse `https://…` ;
- **✕** : revenir au design de base.

Les boutons du haut permettent d'**importer** un `.zip`, des images ou un `pack.json`,
d'**exporter** tout le pack dans un seul fichier (pour le copier sur un autre appareil)
et de **tout réinitialiser**.

L'option **Pixel art net** garde les sprites nets quand ils sont agrandis (pas de flou).

Formats acceptés : PNG (transparent conseillé), WebP, GIF (animé ou non), JPEG, SVG, AVIF. 8 Mo maximum par image.

## Emplacements

| Clé | Emplacement |
|---|---|
| `ui.logo` | Logo du bandeau |
| `ui.loader` | Icône de chargement (elle tourne) |
| `ui.bg` | Fond d'écran (affiché en filigrane) |
| `ui.owned` | Badge « carte possédée » (à côté du ×2) |
| `ui.setdone` | Badge « set complété » |
| `ui.empty` | Image du classeur vide |
| `tab.scan`, `tab.classeur`, `tab.extensions`, `tab.reglages` | Icônes des onglets |
| `deco.scan` | Image dans le bouton photo du Scanner |
| `deco.classeur` | Icône du titre « Mes cartes » |
| `deco.pokemon` | Icône des titres « Pokédex » |
| `deco.sets` | Icône des titres d'extensions |
| `deco.grade` | Icône du titre « Pré-grading » |
| `pkm.sprite` | Sprite de chaque Pokémon (par numéro de Pokédex) |
| `pkm.shiny` | Sprite chromatique (bouton « Chromatique » sur la fiche) |
| `pkm.art` | Illustration grand format (fiche carte) |
| `type.normal`, `type.fire`, `type.water`, `type.grass`, `type.electric`, `type.ice`, `type.fighting`, `type.poison`, `type.ground`, `type.flying`, `type.psychic`, `type.bug`, `type.rock`, `type.ghost`, `type.dragon`, `type.dark`, `type.steel`, `type.fairy` | Icônes des types |

## Sprites des Pokémon

Deux façons, combinables (les fichiers locaux passent en priorité) :

**Modèle d'adresse** — une adresse avec des variables :

| Variable | Exemple pour Pikachu |
|---|---|
| `{dex}` | `25` |
| `{dex3}` | `025` |
| `{dex4}` | `0025` |
| `{name}` | `pikachu` (nom anglais) |
| `{name_fr}` | `pikachu` (nom français simplifié) |

Exemple de forme : `https://mon-serveur.example/sprites/{dex}.png`

**Fichiers locaux** — des images nommées par numéro de Pokédex : `25.png`, `025.png`, `25-pikachu.png`…
Bouton **Fichiers** de l'emplacement, ou dans un `.zip` (voir ci-dessous).

Le numéro de Pokédex de chaque carte vient de la base de cartes (TCGdex) ou, à défaut, du nom de la carte.

## Importer un .zip

Structure reconnue (les noms de dossiers ne sont pas sensibles à la casse) :

```
mon-pack.zip
├── pack.json            (facultatif : nom, options, adresses)
├── ui/logo.png          → ui.logo   (aussi : loader, fond|background|bg, owned, setdone, empty|vide)
├── tabs/scan.png        → tab.scan  (classeur, extensions, reglages)
├── deco/classeur.png    → deco.classeur (scan, pokemon, sets, grade)
├── types/fire.png       → type.fire (noms anglais ou français : feu.png, eau.png, electrik.png…)
├── sprites/25.png       → sprite du n° 25
├── shiny/25.png         → sprite chromatique du n° 25
└── art/25.png           → illustration du n° 25
```

Un fichier dont le nom n'est pas reconnu est ignoré (il est listé après l'import).

## pack.json

```json
{
  "format": "pokeloupe-pack",
  "version": 1,
  "name": "Mon pack",
  "pixelArt": true,
  "slots": {
    "ui.logo": "https://mon-serveur.example/logo.png",
    "ui.loader": { "file": "ui/loader.png" },
    "pkm.sprite": "https://mon-serveur.example/sprites/{dex}.png"
  }
}
```

Valeur d'un emplacement :
- une adresse `https://…` (ou un modèle avec `{dex}` pour `pkm.*`) ;
- `{ "file": "chemin/dans/le/zip.png" }` quand le `pack.json` est dans un `.zip` ;
- `{ "data": "data:image/png;base64,…" }` (format utilisé par l'export).

L'export ajoute aussi `localSprites` (les sprites importés en fichiers) pour tout retrouver sur un autre appareil.

Un modèle vide est fourni : `pack-template.json`.

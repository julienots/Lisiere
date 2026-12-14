# Lisière

Survival horror mobile à la première personne. Une nuit, la lisière d'une forêt de cèdres, un village abandonné. Aki doit rallumer quatre tōrō avant l'aube. Chaque flamme recoud un fil sur la poitrine de l'Errant, et le rend plus dangereux.

## Installer sur Android

1. Copier `release/Lisiere.apk` sur le téléphone.
2. L'ouvrir et autoriser l'installation depuis cette source si Android le demande.
3. Jouer en paysage, au casque de préférence.

Android 6.0 minimum (API 23), WebGL 2 requis.

## Contrôles

| Tactile | Clavier | Action |
| --- | --- | --- |
| Moitié gauche (joystick flottant) | ZQSD / WASD | Marcher |
| Moitié droite (glisser) | Souris | Regarder |
| Courir | Maj | Courir (endurance) |
| Accroupie | C / Ctrl | S'accroupir, se cacher dans les herbes hautes |
| 灯 | F | Lanterne allumée / éteinte |
| Allumer (maintenir) | E (maintenir) | Rallumer un tōrō |
| 霊 (maintenir) | R (maintenir) | Vision spirituelle : l'Errant en rouge à travers la brume (jauge, il sent ton regard) |
| 札 | G | Ofuda. Errant devant toi à moins de 10 m : la main droite le lance et le scelle quelques secondes. Sinon, s'il rôde à moins de 26 m : la main frappe le sol et trace un kekkai (cercle de protection de 15 s qu'il ne peut pas franchir) |
| 狐 | V | Kitsunebi : une flamme bleue naît dans la paume (coûte 40 % de jauge 霊), la main la lance. L'Errant va la chercher et l'éteindre, ce qui sert de leurre |
| Retenir (maintenir) | E (maintenir) | Caché dans les herbes, retenir son souffle quand il passe tout près |
| ❚❚ | Échap / P | Pause |

Se cacher : accroupie dans les herbes hautes, lanterne éteinte.

Ofuda : un au départ, un par tōrō rallumé, un sur chacun des deux jizō isolés (3 au maximum).

## Développement

```bash
npm install
npm run dev          # serveur Vite local
npm run build        # build web dans dist/
npm run test:rig     # test numérique du rig procédural (glissement, étirement, cadence)
```

APK :

```bash
npm run build
npx cap sync android
cd android && ./gradlew assembleDebug    # ANDROID_HOME doit pointer vers le SDK
cp app/build/outputs/apk/debug/app-debug.apk ../release/Lisiere.apk
```

## Organisation

- `src/core` rendu (post-process, brume au sol animée + brume volumétrique), entrées, audio synthétisé
- `src/world` terrain, végétation, herbe dense GPU qui se couche sous les pas (Grass.js), props, ciel, navigation
- `src/creature` modèle, rig procédural et IA de l'Errant
- `src/player` contrôleur à la première personne, lanterne, mains réalistes animées (Hands.js : main gauche sur le bâton, main droite qui fait les pouvoirs)
- `src/game` boucle de jeu, cinématiques, fin
- `tools` optimisation du GLB, tests
- `docs/CAHIER_DES_CHARGES.md` spécification complète
- `rig/` outils Blender (rig adaptatif au terrain, audit) avec leur rapport d'audit

# LISIÈRE — Cahier des charges

## 0. Prompt directeur

Faire de l'Errant (le yokai fourni par le développeur dans `Errant.glb`) la menace centrale d'un survival horror mobile à la première personne. Il se joue la nuit, à la lisière d'une forêt de cèdres japonaise, et dure 15 à 25 minutes. Chaque élément doit tenir la comparaison avec les références du genre sur mobile et PC indé (Dead by Daylight Mobile pour la traque, Fatal Frame et Kona pour l'ambiance, les productions de Puppet Combo pour la tension) sans en copier aucun. Priorité absolue : la présence de la créature, son mouvement, le son et la lumière. Aucun écran vide, aucun placeholder, aucun bouton sans effet. Le jeu se termine, se gagne et se perd.

## 1. Pitch

Village de Kurogane, nuit d'automne. Il y a cent ans, les moines ont cousu la gueule de l'Errant (la vraie, celle de sa poitrine) avec quatre fils vermillon, et lui ont planté un masque de nô sur le visage pour qu'il oublie qu'il avait faim. Ce soir, les quatre tōrō (lanternes de pierre) qui entretiennent la couture se sont éteints. Tu es Aki, la gardienne du sanctuaire. Tu as une lanterne en papier, des allumettes, et jusqu'à l'aube.

Allume les quatre tōrō. À chaque flamme, un fil se resserre mais l'Errant le sent, et il vient. Quand les quatre brûlent, rejoins le torii du sanctuaire avant lui.

## 2. Boucle de jeu

1. Explorer la lisière (environ 220 m × 220 m) dans le brouillard, avec la lanterne.
2. Trouver un tōrō (indice : lueur lointaine, ofuda accrochés, chemin de pierres) et l'allumer en restant appuyé 3 s, sans bouger.
3. L'Errant monte en agressivité à chaque tōrō allumé (vitesse, ouïe, durée de traque).
4. Se cacher (accroupi dans les hautes herbes, lanterne éteinte), fuir (sprint limité par l'endurance), casser sa ligne de vue (troncs, rochers).
5. Les quatre allumés : le chemin du sanctuaire s'éclaire et la poursuite finale commence jusqu'au torii.
6. Être attrapé : jumpscare (la gueule de la poitrine s'ouvre, les fils claquent), puis on recommence au dernier tōrō allumé.

## 3. Contrôles (mobile d'abord, clavier et souris en secours)

| Action | Tactile | Clavier |
|---|---|---|
| Se déplacer | joystick flottant, moitié gauche | ZQSD / WASD |
| Regarder | glisser sur la moitié droite (sensibilité réglable) | souris (pointer lock) |
| Courir | pousser le joystick au bout, ou bouton | Shift |
| S'accroupir | bouton | Ctrl / C |
| Lanterne on/off | bouton 灯 | F |
| Interagir (allumer) | bouton contextuel, maintenu | E maintenu |
| Vision spirituelle 霊 | bouton maintenu | R maintenu |
| Ofuda 札 (lancer ou kekkai) | bouton | G |
| Kitsunebi 狐 | bouton | V |

### 3.1 Mains à la première personne et pouvoirs

- Deux mains réalistes rendues dans l'espace caméra : maillage de main open source (WebXR generic-hand, MIT) subdivisé dans Blender (14k triangles), avec 25 os et des chaînes de doigts reconstruites. Les poses sont décrites par 20 paramètres (3 flexions par doigt, écartements, opposition du pouce) et pilotées par des ressorts amortis critiques, jamais par des interpolations raides.
- Peau sans texture : masques par sommet (ongles, jointures, plis, paume, zones fines), pores et plis en bump, diffusion qui déborde du terminateur (le rouge va le plus loin), translucidité à contre-jour, lumière de la lanterne compressée et spéculaire rasant plafonné pour éviter l'effet néon. Sceau 霊 et veines qui s'illuminent sur le dos de la main quand on utilise le 霊力.
- Main gauche : poing refermé sur le bâton de la lanterne (canal du poing calculé à partir des os). Main droite : elle fait les pouvoirs. Manche de kimono indigo (kasuri) qui pend.
- Couches d'animation : balancement de marche, respiration, retard sur les rotations de caméra, tremblement de peur. Poses contextuelles : sprint, accroupi, 霊視 (mudra kenin), interaction, main levée devant le visage quand on retient son souffle, bras levé en protection pendant une prise.
- Pouvoirs, chacun piloté par un geste dont les événements se déclenchent au bon moment de l'animation :
  - 札 lancé : la main tire l'ofuda entre index et majeur, l'arme puis le lance (le vol part du bout des doigts) ; il scelle l'Errant.
  - 札 kekkai : si l'Errant rôde à moins de 26 m sans être visé, la main plaque l'ofuda au sol et trace un cercle de protection de 15 s (anneaux, pentagramme de Seimei, voile qui monte). L'Errant tourne autour, frappe la barrière puis renonce.
  - 狐 kitsunebi : une flamme bleue naît dans la paume (40 % de jauge), la main la lance en cloche. Elle flotte 16 s et attire l'Errant, qui va l'éteindre : c'est un leurre.
- Sons synthétisés pour chaque geste (lever, lancer, frapper le sol), l'apparition, le vol, la boucle et l'extinction du kitsunebi, ainsi que la pose, le bourdon, les impacts et la rupture du kekkai.

Retour haptique (vibration) : battement de cœur quand il est proche, prise, allumage réussi.

## 4. L'Errant : créature, rig et animation

- Modèle : `Errant.glb` du développeur, environ 600 000 triangles réduits à environ 80 000 pour le mobile sans changer la silhouette (masque, ramure, griffes, gueule et fils gardés intacts en priorité).
- Rig d'origine : 20 joints à points (pas de hiérarchie, des segments interpolés entre deux joints). On ne refait pas le skin : le **rig procédural runtime** (`src/creature/ErrantRig.js`) pilote ces joints :
  - jambes digitigrades à 3 segments (bassin, genou, cheville, pied) résolues en IK analytique avec un pôle, sans jamais dépasser 98,5 % de la longueur de la jambe ;
  - rotation des joints = moyenne des rotations des segments voisins, pour que les volumes tournent au lieu de se cisailler ;
  - **pieds adaptés au terrain** (portage runtime du Terrain Adaptive Rig de ChatGPT) : 4 sondes par pied pour le plan du sol, semelle rigide, pied posé fixe dans le monde (erreur visée inférieure à 2 mm), bassin abaissé du décalage minimal lissé ;
  - démarche asymétrique de créature : rythme irrégulier, pas plus long à droite, arrêts brusques, tête qui précède le corps (cascade tête, torse, bassin, pieds de 2 à 4 frames) ;
  - états animés : idle (respiration, tics de tête, griffes qui se plient, clip d'origine mélangé), rôder, traquer (accroupi bas, lent), charger (quadrupède partiel, mains au sol), attaquer, crier (la tête bascule en arrière, la gueule s'entrouvre), fuir la lumière ;
  - overlap : cheveux et franges en ressorts secondaires (vertex shader de vent et d'inertie).
- Gueule de poitrine : les fils vermillon se tendent ou se cassent (shader) selon le nombre de tōrō allumés ; les crocs s'écartent à l'attaque.
- Yeux de braise : émissifs avec bloom, visibles de loin dans le brouillard (le joueur les voit avant le corps).

## 5. IA

États : `dormant` → `wander` → `investigate` (bruit) → `stalk` (suit à 12-25 m, se cache derrière un tronc si regardé) → `chase` → `attack` ; et `recoil` quand il est pris dans la lumière d'un tōrō allumé.
- Perception : vue (cône de 110°, portée réduite par le brouillard, augmentée si la lanterne est allumée), ouïe (sprint 25 m, marche 9 m, accroupi 3 m, lanterne +30 %).
- Navigation : grille de navigation sur le terrain avec A* qui contourne arbres, rochers et bâtiments.
- Directeur de tension : pas de traque permanente. Des phases calmes (60 à 120 s), des fausses alertes (bruits, silhouettes au loin), puis des pics. L'agressivité monte avec les tōrō.
- Équité : jamais d'apparition dans le champ de vision, toujours un signe avant (souffle, craquement, yeux).

## 6. Monde et rendu

- Terrain en carte de hauteur (bruit fractal plus chemins creusés), sol mélangé (terre, mousse, aiguilles de cèdre, pierre) par shader.
- Végétation instanciée : cèdres (tronc et étages de feuillage), bambous, fougères, hautes herbes (cachette, ondulant au vent dans le vertex shader), rochers moussus.
- Repères : 4 tōrō (pierre détaillée, ofuda, flamme volumétrique avec lumière ponctuelle qui vacille), sanctuaire (honden, shimenawa, cloche), grand torii vermillon, maisons abandonnées en lisière de village, jizō, puits.
- Lumière : lune froide, brouillard exponentiel en hauteur, lanterne chaude (lumière ponctuelle et spot qui balance avec les pas), lucioles, rayons de lune.
- Post-traitement léger pour le mobile : bloom, vignette, grain, aberration chromatique et distorsion quand l'Errant est proche, tone mapping ACES.
- Performance : 60 i/s visés sur un téléphone moyen de gamme récent, 30 i/s minimum. Résolution dynamique, réglages Bas, Moyen et Haut, frustum culling, LOD par distance pour la végétation.

## 7. Son (entièrement synthétisé en WebAudio, aucun fichier sous licence)

- Ambiance : vent dans les cèdres (bruit filtré modulé), grillons (FM), hibou lointain, craquements de bois, bambous qui s'entrechoquent, ruisseau.
- Joueuse : pas selon la surface (terre, mousse, pierre, bois, herbes), respiration qui suit l'endurance, cœur qui suit la proximité.
- Errant : souffle grave, cliquetis de griffes, craquements d'os, claquement de dents, cri (formants plus distorsion plus réverbération), pas lourds spatialisés en HRTF.
- Musique : drone (koto et shakuhachi synthétiques, tension en accords dissonants), stingers de taiko quand il te repère, silence complet juste avant un pic.
- Réverbération à convolution générée (impulsion de forêt).

## 8. Interface et méta

- Écran titre : la scène en direct, le titre en calligraphie, « Toucher pour commencer ».
- Introduction : 4 cartons de texte sur fond noir, sons d'ambiance.
- HUD minimal : point central, endurance en arc discret, 4 kanji 灯 qui s'allument, invite contextuelle.
- Pause : reprendre, réglages (sensibilité, qualité, volume, vibrations, inverser l'axe Y), recommencer, quitter.
- Fin : victoire (aube, l'Errant se fige et son masque tombe), défaite (jumpscare puis « Il t'a trouvée »), statistiques (temps, nombre de fois repérée).
- Sauvegarde locale : réglages et meilleur temps.

## 9. Livrables

- `Lisiere.apk` Android (Capacitor, WebView), signé avec une clé de débogage pour l'installation directe.
- Version web jouable (`npm run dev`).
- Pipeline d'assets : `tools/` (optimisation glTF, scripts Blender headless, audit du rig).
- `rig/` : les outils de ChatGPT testés pour de vrai dans Blender 5.3 headless, avec leurs corrections.

## 10. Critères d'acceptation

- [ ] L'APK s'installe et se lance en paysage plein écran, sans barre système.
- [ ] Le jeu se termine en victoire et en défaite, et le bouton recommencer marche.
- [ ] Aucun pied de l'Errant ne glisse ni ne flotte en marche ; aucun genou ne se tend à fond.
- [ ] Aucune erreur dans la console en 10 minutes de jeu automatisé.
- [ ] 4 tōrō accessibles et le chemin vers le torii praticable (vérifié par l'A* automatique).
- [ ] Toutes les interactions tactiles testées en émulation mobile.
- [ ] Captures d'écran relues image par image : pas de z-fighting, de trou dans le terrain, d'arbre qui flotte ni de texture étirée.

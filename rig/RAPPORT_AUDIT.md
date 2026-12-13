# Audit du toolkit de rigging Blender (ChatGPT) : Terrain Adaptive Rig + rig_audit.py

Environnement de vérification : Blender 5.3.1 en module Python (`bpy`), headless. Pas d'exécutable Blender.

## Contexte Lisière

Le jeu **n'utilise pas** d'animation cuite dans Blender. L'Errant est animé à l'exécution par un rig procédural, `src/creature/ErrantRig.js` : IK digitigrade à deux os, sondes de terrain, pieds verrouillés au sol. Ce choix vient du GLB : `Errant.glb` n'a que 20 joints ponctuels sans hiérarchie et un seul clip idle. Le toolkit Blender reste un **outil de pipeline hors ligne**. Il sert pour des rigs à vraies chaînes de jambe, des cinématiques ou un futur rig de l'Errant.

## Ce que fait le toolkit

- **Add-on `terrain_adaptive_rig`** (extension 4.2+, panneau Sidebar > Terrain Rig). Il prend une locomotion animée sur sol plat et la cuit sur un vrai terrain dans une copie `<action>_terrain`. Le traitement comprend :
  - un plan de sol ajusté par 4 sondes par pied ;
  - l'inclinaison de la cheville, limitée à 35° ;
  - une semelle rigide sans pénétration ;
  - l'enfoncement selon la surface, avec tassement ;
  - le glissement selon la friction ;
  - une micro-inclinaison de rugosité ;
  - un pied en swing qui suit le sol lissé ;
  - des phases aériennes balistiques ;
  - un bassin abaissé avec une garantie de portée de jambe (98,5 %) ;
  - des événements de pas en JSON.

  Les profils de surface se lisent dans cet ordre : propriétés du matériau, puis nom du matériau (en anglais ou en français), puis masque de texture, puis attributs de maillage (`tar_wetness`…). Opérateurs : `tar.detect_bones`, `tar.bake`, `tar.assign_preset`, plus un panneau.
- **`rig_audit.py`** vérifie : l'échelle et la rotation de l'objet, la symétrie (positions et roll), la hiérarchie des os deform, les cibles de contraintes, les IK sans pole ou droites, les poids (non normalisés, plus de 4 influences, sommets sans poids).

Les copies en double (dossier add-on, `knowledge/terrain_adaptive_rig__*.py`, skill `scripts/`, deux `.zip`) sont **identiques octet pour octet**. La base retenue est donc l'unique version.

## Ce qui marchait déjà

- L'enregistrement, les opérateurs et le panneau fonctionnent sous Blender 5.3.1. Aucune API cassée : les actions à slots sont bien gérées, `Action.fcurves` n'est jamais utilisé, pas de `bgl`, pas d'override de contexte.
- Sur un rig de test correct (IK 2 os + pole, marche de 4 cycles, pente de 6° avec bosses, marche de pierre de 20 cm) :
  - contact du pied posé : 0,12 mm ;
  - pénétration : 0,12 mm ;
  - portée de jambe : 0,985 ;
  - écart d'inclinaison avec un plan ajusté indépendamment : 1,4° (la rugosité ajoute jusqu'à 1,5°) ;
  - saut balistique : erreur de 0,48 mm/frame² par rapport à g ;
  - masque de texture et attribut d'humidité : OK ;
  - noms français (`Boue`, `Neige`) : OK.

## Bugs trouvés et corrigés

Les numéros de ligne renvoient aux fichiers d'origine.

| # | Fichier:ligne | Symptôme | Correction |
|---|---|---|---|
| 1 | `core.py:178-179` | La plage cuite est celle de la **scène**, pas celle de l'action. Rig de test : 250 frames cuites pour une action de 1 à 97. Errant : frame 0 ignorée, frames 145 à 250 cuites dans le vide. | La plage par défaut est maintenant `action.frame_range` ; `frame_start`/`frame_end` restent possibles. |
| 2 | `core.py:169-170, 447-450` | Re-cuire alors que `_terrain` est active **recuit le résultat** : offsets appliqués deux fois (152,7 mm d'écart sur les pieds) et accumulation de `Walk_terrain.001`, `.002`… | La copie cuite stocke `tar_source`. Le bake repart toujours de l'action source et remplace l'ancienne copie si elle n'a plus d'utilisateur. |
| 3 | `sampler.py:451` + `__init__.py:152-153` | **Assign Surface sans effet sur le bake.** Le sampler lit le matériau *évalué*, une copie qui n'a pas les propriétés ajoutées depuis la dernière mise à jour du depsgraph. La boue s'enfonçait de 7,8 mm (valeur de la terre, devinée par le nom) au lieu de 30 à 60 mm. La glace ne glissait pas. | Lecture de `material.original` et `mat.update_tag()` dans l'opérateur. Cause vérifiée isolément : la copie évaluée renvoie `None`, l'original renvoie `mud`. |
| 4 | `core.py:386` | **Le pied posé glisse** de 2,67 mm au poser et au lever, sur terre, où aucun glissement n'est attendu. La cheville était décalée de `rest·n` le long de la normale, interpolé par le poids de contact. | La cheville reste à l'aplomb du point de contact source, à `z = sol + rest / n.z`. La passe « semelle rigide » ferme l'écart. |
| 5 | `core.py:197-201` | Sans contrainte IK sur la jambe (cas de l'Errant), le bake **réussit en silence** et ne déplace que l'os du pied. Mesure sur l'Errant avec une marche de 9 cm : `Pied_G` monte de 9 cm, `Cheville_G` reste en place, le métatarse s'étire de 4,2 cm (maillage déchiré). | Erreur explicite (`require_ik=True` par défaut) qui dit ce qu'il faut : une chaîne cuisse > tibia > pied et une IK ciblant le contrôle du pied. |
| 6 | `rig_audit.py:15-22` | Suffixes français `_G`/`_D` ignorés par `flip_name` : aucun contrôle de symétrie sur l'Errant, résultat « 0 avertissement ». | Les suffixes `_G/_D`, `.G/.D` et `Gauche/Droite` sont reconnus. L'audit trouve 7 paires asymétriques au repos (genoux, chevilles, pieds, mains). |
| 7 | `rig_audit.py` (absent) | L'audit ne voit ni la hiérarchie plate, ni l'absence d'IK, ni l'écart de plage action/scène, alors que ce sont les causes réelles d'échec. | Nouveaux codes : `flat_hierarchy` (warn), `no_ik` (info), `frame_range` (info) ; le nombre de paires miroir s'affiche dans `counts`. CLI utilisable en module bpy : `python rig_audit.py modele.glb`. |

Promesses de la doc non tenues :
- La doc 03 cite des tests `tests/test_terrain_rig.py` et `tests/test_jump.py`, et elle affiche des mesures (« 0,0 mm », « deux bakes identiques »). **Aucun test n'est livré.** « Deux bakes identiques » était faux dès qu'on recuisait depuis l'action active (bug 2).
- « Assign Surface » ne changeait rien au bake (bug 3).
- Le panneau « Detect Controls » ne connaît que des noms anglais. C'est normal pour l'Errant, qui n'a de toute façon pas de contrôles IK.

## Résultats mesurés

Commande : `python rig/tests/run_headless_test.py assets_src/Errant.glb`, 34 vérifications.

| Mesure | Avant (ChatGPT) | Après |
|---|---|---|
| Vérifications réussies | 24 / 34 | **34 / 34** |
| Frames cuites (action 1 à 97) | 250 | 97 |
| Glissement du pied posé, terre | 2,67 mm | 0,04 mm |
| Erreur de contact, pied posé | 0,12 mm | 0,11 mm |
| Pénétration max (toutes frames) | 0,12 mm | 0,11 mm |
| Écart après une re-cuisson | 152,7 mm | 0,000 mm |
| Enfoncement boue (Assign Surface) | 7,8 mm (terre) | 41,2 mm |
| Glissement sur glace, pente 6° | 0,5 mm (glace ignorée) | 51,6 mm (≤ slide_max 80 mm) |
| Saut : contact à la réception / balistique | 0,06 mm / 0,48 mm·f⁻² | 0,06 mm / 0,48 mm·f⁻² |
| Errant : bake | réussit, déchire la jambe | refusé, avec la raison |
| Errant : audit | 0 avertissement | flat_hierarchy, no_ik, 7 asymétries, frame_range |

Durée d'un bake : environ 0,1 s pour 97 frames et 2 pieds.

## Pourquoi l'Errant est incompatible, et ce qu'il faudrait

- Les 20 joints sont presque tous enfants directs de `Racine` (profondeur max : 2). Il n'existe pas de chaîne bassin > genou > cheville > pied, ni d'IK, ni de contrôle de pied ou de corps.
- Il faudrait :
  1. reconstruire une hiérarchie qui garde les noms des os pour conserver les vertex groups : `Bassin` > `Genou_*` > `Cheville_*` > `Pied_*`, avec une IK sur 3 os pour la jambe digitigrade, un pole et des contrôles `foot_ik` / `torso` ;
  2. appliquer l'échelle 0,18 (unités modèle vers mètres), car les réglages de l'add-on (talon 6 cm, `max_step` 0,6 m…) sont en mètres de scène ;
  3. animer un vrai cycle de locomotion : le seul clip existant est un idle de 0 à 144.

## Limites restantes

- La semelle est supposée à plat dans la source pendant l'appui. Un pied tangué dans la source (heel-off, toe-off) est conservé tel quel, et les sondes ne tiennent pas compte de ce tangage. Constaté sur un pied source incliné de 8,7° : 7 mm de pénétration.
- Masque de texture sans carte UV : il est ignoré sans avertissement.
- Distances absolues en unités de scène : il faut appliquer l'échelle avant de cuire.
- Le torse ne s'incline pas en pente et les orteils ne se plient pas : limites déjà annoncées par la doc.
- Le panneau n'est testé qu'avec un layout factice : pas d'UI en headless.
- Le `.zip` d'origine n'a pas été régénéré. Pour l'installer, zipper `rig/terrain_adaptive_rig/`.

## Fichiers

- `rig/terrain_adaptive_rig/` : add-on corrigé (v1.0.1).
- `rig/rig_audit.py` : audit corrigé.
- `rig/tests/run_headless_test.py` : vérification de bout en bout ; code de sortie ≠ 0 en cas d'échec. Les options `--addon-dir` et `--audit` permettent de rejouer la version d'origine.
- `rig/docs/` : docs ChatGPT 01 à 04 et 06, copiées sans modification. La doc 05 (export Godot) est retirée : le projet utilise three.js.

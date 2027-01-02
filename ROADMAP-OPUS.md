# Sillage — Roadmap pour Claude Opus

Audit du 12 décembre 2026 sur `main` à `7a739e1`. Les repères de lignes renvoient à cette révision. L’ancienne [roadmap](ROADMAP.md) décrit `d48e8d2`. Relever les dépendances dans le code actuel avant de reprendre ses hypothèses techniques.

## Direction produit

La force de Sillage est de pouvoir passer d’une image spectaculaire à une expérience de physique en quelques gestes. Je garderais la toile immersive, la galerie illustrée, les commandes de lecture fixes et le bouton orange de réinitialisation. Aujourd’hui, plusieurs commandes annoncent un état différent de celui du moteur. C’est la première chose à corriger.

Le parcours à réussir est simple. Je choisis une scène, je pose un vortex, je règle sa force, je compare deux variantes et je rouvre mon travail demain. Chaque lot doit améliorer une étape de ce parcours sans alourdir la toile.

| Ordre | Lot | Résultat vérifiable |
| --- | --- | --- |
| 1 · P0 | Compatibilité WebGPU | La scène par défaut démarre sur les deux hôtes de référence. Une panne de Coulée reste locale. |
| 2 · P1 | Commandes et menus | Caméra, mesures, clavier et galerie passent leurs tests de régression. |
| 3 · P1 | Retour arrière | Le bouton décrit exactement ce qu’il restaure. Le budget mémoire est respecté. |
| 4 · P1 | Performances | Les mesures couvrent les passes annoncées. Chaque optimisation conserve le rendu et la réactivité. |
| 5 · P2 | Interface et accessibilité | On trouve une scène et on règle un objet à la souris, au clavier et au toucher. |
| 6 · P2 | Projets puis comparaison A/B | Une composition se rouvre et deux variantes se comparent avec les mêmes gestes. |

**Consigne d’exécution pour Opus** — Commencer par 1a et les tests du lot 2, livrer de petits changements indépendants. Distinguer à chaque livraison le problème reproduit, le changement, les preuves avant/après et les hôtes non testés. Garder la version WebGPU autonome et le pont natif. Aucun changement de framework, de modèle physique ou de format de sauvegarde dans les lots de correction.

## 8 · Pinceau, menus et grand écran (25 décembre 2026)

Cette section passe devant les autres. Elle part de `dc6c0a5` et d’un audit de l’interface en 1280 × 800, 1024 × 640 et 390 × 844.

**Règle ajoutée.** Une commande ne s’affiche que si elle change l’image. On le mesure sur les préréglages, on ne le devine pas : même scène, même geste, deux valeurs du réglage, puis l’écart entre les deux images.

### 8a · Fait dans ce lot

| Sujet | Changement | Preuve |
| --- | --- | --- |
| Poils du pinceau | Un curseur de 0 à 200 %. À 100 %, l’image d’avant. | Écart nul à 100 % sur Plasma. |
| Couleur du trait sur les coulées | Le trait saute les couleurs presque noires de la palette. Les palettes ne changent pas. | Digitations Émeraude, avant et après. |
| Réglages sans effet | `showsBrushHairs` et `showsBrushColour` dans `solver.js` décident de l’affichage. « Passer en Couleur » n’est plus proposé là où il casse la scène. | 76 préréglages mesurés. |
| Recherche de la galerie | Elle regarde partout, quel que soit l’onglet. L’onglet revient quand le champ est vide. | Scénario `creations`. |
| Récents | Les créations personnelles y entrent. | Contrôle temporaire. |
| Menu Exporter | Trois onglets : Image, Vidéo, Projet. Le bouton en double est retiré. | Plus aucun défilement en 1280 × 800. |
| Barre d’outils | Une flèche signale les outils cachés et y conduit. | 1024 × 640 et 390 × 844. |
| Téléphone | Onglets de la galerie sur une ligne, noms des vues en entier, raccourcis clavier retirés. | Captures 390 × 844. |
| Quitter Zen | Le bouton se lit sur une scène claire. | Encre sur papier. |
| Ondes & Interférences | Les vagues fortes s’amortissent à l’échelle d’une cellule. Plus d’écailles après un geste. | Figure d’interférence au repos conservée. |
| Avalanche | La poudreuse a du volume et une ombre. | Capture après un geste. |

**Écarté après vérification.** Partition ouverte sur téléphone : elle couvre le titre en entier, rien ne se chevauche à l’image. Boutons de 40 à 43 px de large : ils font 44 px de haut, et huit boutons doivent tenir sur 390 px.

### 8a bis · Second audit d’Antigravity (25 décembre 2026)

Chaque remarque a été vérifiée dans le code ou mesurée avant d’être suivie.

| Remarque | Décision |
| --- | --- |
| Sous-titre vide sur Laque Rouge et Cuivre & Turquoise | Corrigé : « PEINTURE ÉPAISSE ». |
| « Passer en Pigment » casse la scène | Corrigé. La note ne vient que si le halo ou les rayons sont allumés, et le bouton est retiré. |
| « Mes créations » incomplètes | Corrigé. Une création garde son rendu, ses éléments et ses murs. Son nom sert de titre et elle n’entre qu’une fois dans les récents. Les anciennes créations restent lisibles. |
| Étiquette d’outil qui flotte | Corrigé. Elle suit la barre et disparaît avec l’outil. |
| Carte de variation active après Annuler | Corrigé, aussi pour Rétablir. |
| Variations sans effet sur les Tableaux | Mesuré sur les 76 préréglages : l’essai C ne changeait rien sur les six Tableaux et sur une quinzaine d’autres scènes. Chaque scène fait maintenant varier ses propres réglages (`SCENE_TRIALS` dans `contracts.js`). L’essai A est grisé quand la scène garde ses couleurs. |
| Familles et vues mélangées | Fait. Une colonne à gauche : quatre vues personnelles, puis dix familles rangées par ce que l’on voit. Une phrase par famille. |
| Étiquette « Au toucher » | Fait, sur les quatorze scènes où un toucher a sa propre réponse. |
| Noms des Tableaux dans le sous-titre | Suivi autrement : « TABLEAU ». Répéter « LANTERNES » au-dessus de « Lanternes sur l’eau » n’apprend rien. |
| Papier avec Fumée & Feu, Coulées en deux sous-familles | Non suivi. Le papier et le feu n’ont rien en commun à l’œil. Seize coulées tiennent en six rangées. |
| Onglets du téléphone | Le bord droit s’efface : on voit qu’il reste des familles. |
| Étiquettes A et B dans les exports du Laboratoire | Fait, dans l’image et la vidéo. |
| Palette suivante au clavier | Fait : touche C. |
| Palette tirée d’une photo | Fait : « Prendre ses couleurs », à côté de « Charger une photo ». |
| Diaporama des favoris, projection | Hors du périmètre choisi (pas de second écran). |
| Gravité au téléphone, pochoirs | Reporté. Le téléphone n’est pas urgent, et le texte et la maquette font déjà office de pochoir. |

**Poils du pinceau, scène par scène.** Cinq valeurs comparées sur 24 scènes, avec le même trait. 150 % : Soie irisée, Plasma spectral, Bille d’encre, Rubans de soie, Billes flottantes, Arcs Plasma. 175 % : Aurore. 50 % : Encres pastel. 40 % : les trois fumées. Le curseur est retiré de Bain moussant, Bombe de bain et Poussière boréale, où l’écart ne se voit pas. Les autres restent à 100 % : aucune valeur n’y est meilleure.

### 8a ter · Goutte d’encre dans un verre d’eau (25 décembre 2026)

Le premier moteur de l’atelier où l’eau est un volume ([inkdrop.js](web/inkdrop.js)). Une grille de 160 × 100 × 64 cellules porte la vitesse, une pression la garde sans divergence, et un million de grains porte l’encre et son poids. L’image additionne l’ombre de chaque grain, puis laisse passer la lumière selon la loi de Beer-Lambert. L’anneau, les lobes et les voiles sortent du calcul. Le retour en arrière copie aussi les textures en trois dimensions.

### 8a quater · Réglages sans effet (25 décembre 2026)

Chaque curseur visible a été poussé à ses deux extrêmes dans les 77 préréglages, avec le même trait de pinceau. Une règle par réglage (`settingRules` dans [solver.js](web/solver.js)) cache sa ligne quand il ne change rien à l’image, et la ramène dès qu’il agit : allumer le halo rend ses curseurs, activer la soufflerie rend la vitesse d’entrée. Une scène montre 19 curseurs en moyenne au lieu de 43. Un réglage qui agit plus tard (cadence des tirs, remise en place du mur) reste visible. Dans le doute, le curseur reste.

### 8a quinquies · Coulées : la couleur choisie (25 décembre 2026)

La couleur fixe du pinceau agit dans les seize coulées. En couleur auto, rien ne change : 37 images de référence sur 37 identiques.

| Coulée | Ce que fait la couleur |
|---|---|
| Ebru | Le pinceau pose une goutte qui grandit et repousse les autres couleurs. Le peigne remue sans rien poser, et le menu de couleur propose alors le pinceau |
| Laque Rouge, Cuivre & Turquoise | La même goutte, avec ses propres stries, emportée par la coulée |
| Encre Turing | L’encre versée prend la couleur et la garde en dérivant |
| Lave Noire, Vitrail Opale (chalumeau) | La couleur passe sous le voile : on la voit dans les cellules que la flamme ouvre |

La couleur posée vit dans une texture transportée (`carryColour` dans [pour.js](web/pour.js)), calculée seulement après le premier trait. La gomme l’efface, et reculer d’une image la rend au pixel près.

### 8a sexies · Caustiques sans pointillés (25 décembre 2026)

Les lignes de lumière sont souvent plus fines qu’un pixel. Une seule lecture par pixel les coupait en points et laissait des bords en escalier. La courbure du verre est maintenant calculée une fois par image dans une texture (`causticBend` dans [fluid.wgsl](web/fluid.wgsl)), et chaque pixel la lit seize fois. À 2048 × 1280, comparé à une image de référence à 36 lectures par pixel, il reste 44 pixels faux au lieu de 47 233. Coût mesuré : environ 0,4 ms par image en qualité Équilibrée.

### 8a septies · Reflets et lignes fines sans pointillés (25 décembre 2026)

Le même défaut touchait d’autres vues. Seize scènes ont été comparées à une image de 36 lectures par pixel. Quatre rendus coupaient leurs lignes, les autres n’y gagnaient rien. Le nombre de lectures dépend donc de la vue (`readings` dans [fluid.wgsl](web/fluid.wgsl)).

| Vue | Lectures | Pixels faux à 1920 × 1200, avant et après | Coût par image à 2048 × 1280 |
|---|---|---|---|
| Couleur, peinture épaisse | 4 | 650 et 2 | non mesurable |
| Optique Schlieren | 4 | 909 et 2 | 0,1 ms |
| Mercure, Ferrofluide | 4 | 302 et 0 (Mercure) | 0,2 ms |
| Aurore | 2 | 47 et 0 | 0,3 ms |

### 8a octies · Les scènes qui ont leur propre dessin (25 décembre 2026)

Les 77 scènes ont été comparées à la moyenne de seize images décalées d’une fraction de pixel. Bulles, vitrail, méduses et rubans étaient déjà nets. Douze avaient de vrais points ou de vraies marches.

| Scène | Pixels faux à 1600 × 1000, avant et après | Remède | Coût par image à 2048 × 1280 |
|---|---|---|---|
| Gel & Chrome 3D | 23 976 et 933 | 4 lectures ([pour.js](web/pour.js), `pourLook`) | 0,5 ms |
| Swipe Nacré, Nervures Or & Cobalt, Argile Craquelée, Géode & Porcelaine | 2 298, 1 053, 995, 477, puis 0 ou 1 | 4 lectures | 0,4 à 0,7 ms |
| Cuivre & Turquoise | 9 410 et 566 | 4 lectures, relief tiré de ces lectures et non plus par blocs de 2 × 2 pixels | 1,5 ms |
| Laque Rouge | 338 et 210 | la même chose | 0,9 ms |
| Rayleigh-Taylor, Barrage bicolore, Sablier liquide | 2 381, 357, 794, puis 291, 20, 68 | 4 lectures du reflet seul, bord doux sous le verre | non mesuré |
| Coulée de lave | 1 561 et 11 | 4 lectures | 0,4 ms |
| Drapeau au vent | 231 et 0 | bord fondu sur le dernier pixel | non mesuré |

Les trois plus chères lisent une seule fois ce qui varie lentement (courbure des couches, veines, plaque de lave, lueur). Les plis du cuivre gardent leurs quatre lectures complètes : sinon des marches reviennent.

Laissés tels quels, car leur grain est voulu : sable, neige, paillettes, poussière, bombe de bain, essaims, braises, reflets sur l’eau.

### 8a novies · Vignettes à jour, tore sans lignes, fumée sans carrés (fait)

- **Vignettes.** Les 80 images de la galerie montrent le rendu actuel. Elles sont prises en 1440 × 900 puis réduites avec un filtre Lanczos : la réduction faite par le navigateur créait des pointillés.
- **Essaims.** Une poussière qui visait hors de l’image s’arrêtait au bord. Elles formaient une ligne en haut et en bas du Tore. Elles reviennent maintenant dans l’image, comme dans un miroir (`fold` dans [swarm.js](web/swarm.js)).
- **Feu d’artifice.** La fumée lisait des copies de la lumière larges de quelques cases, et ces cases se voyaient. Elles sont lues avec une courbe cubique, une taille après l’autre (`glow` dans [fireworks.js](web/fireworks.js)). Coût : 0,13 ms en 2048 × 1280.

### 8a decies · Les scènes en mouvement (fait)

Les 77 scènes ont été simulées image par image pendant 20 secondes, et celles qui ont un cycle pendant une minute. On cherche une image très différente de ses voisines (saut) et des pixels qui clignotent d’une image à l’autre.

- **Arcs Plasma.** Chaque éclair était redessiné 19 fois par seconde et battait à 13 Hz. Il vit maintenant environ une demi-seconde et ondule sans coupure. Images où la clarté change de plus de 3 % : 77 sur 1 200, contre 512.
- **Goutte d’encre.** La goutte apparaissait entière sous l’eau. Elle traverse la surface peu à peu, et reste ronde jusqu’à ce qu’elle soit toute dans l’eau. Saut : 0,6 au lieu de 3,7.
- **Bombe de bain.** Elle surgissait au milieu de l’image. Elle arrive floue, près de l’œil, puis tombe. Saut : 1,0 au lieu de 4,9.
- **Ondes.** Le reflet du soleil, plus fin qu’un pixel, clignotait en points blancs. Il a maintenant la largeur du pixel.
- **Deux liquides.** Le reflet de la fenêtre s’efface là où la surface tourne trop vite : il y formait des pointillés le long des bords.

Rien trouvé ailleurs. Le grain des scènes à un million de points se déplace avec le fluide : il est voulu.

### 8a undecies · Passage d’une scène à l’autre (fait)

Les 81 scènes (77 rendus et 4 scènes de base) ont été enchaînées image par image en direct, en vérifiant les réglages, la mémoire GPU, les menus et l’entrée dans le Laboratoire.

- **Départs noirs.** Feu & Corps noir (`seedCombust` dans [fluid.wgsl](web/fluid.wgsl)) affiche ses flammes dès la première image au lieu de 16 images noires. Ondes & Interférences (`resetWaves` dans [waves.js](web/waves.js)) démarre avec des ondes visibles au lieu de 4 images noires. Réseau Physarum ([physarum.js](web/physarum.js)) marque son dépôt initial dès la première image. Éclaboussures et Choc des vagues partent sans délai (`waveNext = 0` dans [app.js](web/app.js)) et s’éclairent dès la deuxième image au lieu de 22 à 23 images noires.
- **Restes de l’ancienne scène.** Le solveur vide les textures de couleur `c0`/`c1` en quittant les modes couleur, coupe les forces externes des moteurs désactivés pendant la remise à zéro et teste les indicateurs de la scène active pour `fluidStill` ([solver.js](web/solver.js)). Les doigts de la boule plasma sont remis à zéro ([lightning.js](web/lightning.js)). Les compteurs de gouttes, de bille, de soufflerie et la parallaxe sont remis à zéro dans `restart()` ([app.js](web/app.js)).
- **Fuites de réglages.** `leaveLook` compare maintenant à la valeur réellement appliquée (`appliedValues`), même en profil Éco, et `sceneBase` remet à zéro les variantes de rendu et de maquette. Résultat : zéro fuite sur les 81 scènes, y compris Éco (0 grain sur la scène 0 après `foam`, 262 144 après `swarm`), `sumi` modifié puis `paper`, et `karman` après déplacement du cylindre de `panache`.
- **Interface et contraste.** La bille `#orb` disparaît dès la sortie de Bille d’encre et les menus flottants se ferment au changement de scène. `syncGround` s’exécute sur la première image après chaque changement ou bascule Zen, même en pause : le titre passe aussitôt en clair sur `silk` après `sumi` (en 200 ms au lieu de rester sombre).
- **Laboratoire.** L’écran ne se coupe en deux qu’au moment où les deux moteurs sont prêts et dessinent ensemble (`showSplit` dans [app.js](web/app.js)). La moitié droite ne passe plus au noir à l’ouverture (avant : 9,5 à 40 ms et 7,3 / 6,3 à 160 ms ; après : scène complète intacte jusqu’au partage synchronisé).

### 8a duodecies · Vitesse : trois pistes mesurées, une retenue (fait)

Profil de 77 scènes sur la RTX 4080, en Ultra, 2560 × 1440 (`node tests/ab.mjs <scènes> --profile`). Aucune ne dépasse 5 ms par image. L’affichage prend 47 % du temps cumulé, les grains 11 % environ.

- **Grains rangés en mémoire (retenu).** Le tri par tuiles existait déjà, mais il ne rangeait que les numéros. Les grains sont maintenant recopiés dans l’ordre du tri, les sous-pas travaillent sur cette copie, puis chaque grain reprend sa place (`orderByTile`, `g2pTiled`, `putBack` dans [mpm.js](web/mpm.js)). Temps médian par image, en blocs alternés contre `e9f49a7` : Rayleigh-Taylor 3,09 → 2,55 ms, sablier à deux liquides 1,99 → 1,66, mur 2,78 → 2,46, neige 2,20 → 1,93, rupture de barrage 1,91 → 1,70, sable 0,63 → 0,60. Les dix scènes de grains sont identiques au bit près après 90 images. Prix : une copie des grains en mémoire vidéo, 32 Mo pour 500 000 grains.
- **Calcul en `f16` (écarté ici).** Bruit fractal en 2560 × 1440 : 0,58 ms en f32, 0,61 ms en f16. Neuf lectures de texture par pixel : 0,030 ms dans les deux cas.
- **Textures `r16float` et `rg16float` (écarté ici).** Neuf lectures et une écriture par pixel : 0,030 ms en `rgba16float`, 0,029 en `rg16float`, 0,028 en `r16float`. WebGPU ne les accepte en écriture qu’avec la fonction optionnelle `texture-formats-tier1`.
- **Carte de surface lue dans la copie rangée (essayé, non gardé).** 0,34 → 0,31 ms.
- **`subgroups` (non essayé).** Après le rangement, le dépôt des grains sur la grille coûte environ 0,5 ms sur 2,2 pour 500 000 grains. Il faudrait un tri par cellule et un second chemin de code.

### 8a terdecies · Éclairage global 2D (Radiance Sweeping) et Moulin à eau (fait)

Ajout de deux moteurs WebGPU chargés à la demande (zéro mémoire et zéro coût quand ils sont éteints) :

- **Éclairage global 2D (`radiance.js`).** Balayage directionnel en mémoire partagée par groupe de travail (`sweepH`, `sweepV`, 4 quadrants × 16 à 32 pentes selon le profil, 64 à 128 directions), loi de Beer-Lambert exacte sur le pas de marche, 2e rebond diffus optionnel (`buildBounce`), et composition linéaire/sRGB sur `sceneHDR` avant le halo et AgX. Activable sur n'importe quelle scène depuis **Effets** ou **Cette scène** (`giEnabled`, `giLamps`, `giStrength`, `giBounce`, `giEmit`, `giDensity`, `giBackdrop`), y compris lampe mobile déplaçable à l'outil Déplacer (`V`). Mesure sur `panache` + GI : 0,45 ms GPU à 165 IPS (1280 × 800, RTX 4080).
- **Moulin à eau, sable et flotteurs lumineux (`watermill.js`).** Simulation MLS-MPM biphasique (eau translucide + sable granulaire lourd) couplée dans les deux sens à une roue à 6 pales et à 5 flotteurs rigides lumineux soumis à la poussée d'Archimède, aux collisions et au geste de la souris. Expose un champ optique pour `radiance.js` et un champ de brume pour la fumée volumétrique de `solver.js`.
- **Deux nouveaux préréglages et vignettes.** `watermill` (**Moulin à eau · GI**, catégorie *Eau, sable & neige*) et `giatelier` (**Atelier lumière & fumée**, catégorie *Fumée, feu & éclairs*).

### 8a quaterdecies · GI : particules émissives, ombres de contact haute résolution et mesure GPU complète (fait)

- **Instrumentation GPU complète ([solver.js](web/solver.js), [radiance.js](web/radiance.js)).** Le passe `gi:radianceSweeping` n’était pas inclus dans le `querySet` (les 0,45 à 0,79 ms initiaux n’en tenaient pas compte). Il dispose maintenant de ses propres horodatages (`giMs`, intégré dans `postMs` et `frameMs`). Mesure réelle en 1280 × 800 Équilibrée sur RTX 4080 : `watermill` 1,09 à 1,62 ms total dont ~0,55 à 1,05 ms pour la GI ; `giatelier` 1,33 ms total (161 à 165 IPS).
- **Particules émissives sans perte ni clignotement (`buildMedium` dans [radiance.js](web/radiance.js)).** Remplacement des 4 lectures bilinéaires par une réduction exacte sur l’empreinte entière de pixels pleins (bornée à 6 × 6) avec seuil émissif par pixel avant moyennage et compression douce. À 2 000 grains lumineux de 1 px sans lampe de plafond : luminance moyenne 56,2 (0 % saturé) contre 3,75 avant (quasi noir). Coût de `gi:buildMedium` inchangé : 0,010 à 0,012 ms.
- **Suréchantillonnage bilatéral et ombres de contact haute résolution (`sampleGiBilateral`, `compositeGI` dans [radiance.js](web/radiance.js)).** Filtrage bilatéral à 9 points guidé par `mediumSrc` et test d’obstacle intermédiaire (`solidTex`, `wmMediumTex`) pour bloquer les fuites de lumière à travers les murs fins et les pales, complété par un micro-rayon d’ombre de contact à 4 pas le long du gradient d’irradiance local (sans assombrir les émetteurs néon ou flotteurs lumineux). Coût de `gi:compositeGI` : 0,052 ms (+0,02 ms).
- **Couverture de tests ([run.mjs](tests/run.mjs), scénario `gi_et_moulin`).** Vérifie l’allocation paresseuse, l’animation de `watermill` et `giatelier`, l’inclusion de `giMs` dans le temps GPU, l’absence de fuite derrière un obstacle opaque et l’éclairage par des milliers de particules.

### 8a quindecies · Coût de l’affichage : Lanternes, Patine et Laque (fait)

Temps médian par image en Ultra, 2560 × 1440, RTX 4080, blocs alternés contre `a00de2a` (6 blocs gagnés sur 6) : Lanternes 4,24 → 2,22 ms (-48 %), Patine 4,34 → 3,44 (-21 %), Laque 2,80 → 2,52 (-10 %).

- **Lanternes ([lanterns.js](web/lanterns.js)).** La position, la teinte et la flamme de chaque lampe sont calculées une fois par image (`DrawLamp`), et non plus à chaque pixel. Les neuf vagues du vent ont leurs constantes écrites en dur. Le lotus ne cherche ses pétales que dans la sphère qui les contient.
- **Patine et Laque ([pour.js](web/pour.js)).** Ce qui varie lentement (corps des couches, zone, courbure et forme des plis) est calculé au milieu du pixel, puis prolongé en ligne droite vers les quatre lectures. Les ondes des plis restent lues quatre fois. Les petites bulles et les paillettes ne sont cherchées que là où elles peuvent se voir.
- **Piège.** La forme des plis (`foldShape`) doit être prolongée elle aussi. Gardée constante dans le pixel, elle fausse le relief : 13,8 % des pixels s’écartaient de plus de 1/255, contre 0,5 % une fois corrigée.
- **Écart avec l’ancienne image (part des pixels à plus de 1/255).** Lanternes 0,7 %, Patine 0,5 %, Laque 0,1 % en 2560 × 1440. En 1280 × 800 : 0,5 %, 1,8 % et 0,35 %. Aucune différence visible sur les blocs les plus touchés, agrandis quatre fois.

### 8a sexdecies · L’Établi : corps rigides et dix matériaux (première version)

Une deuxième page, `/etabli`, avec ses propres modules dans [web/etabli](web/etabli). Sillage ne la charge pas et n’a pas changé.

- **Corps rigides ([world.js](web/etabli/world.js)).** Rapier 0.21 (Apache-2.0, 3,4 Mo, copié dans le dépôt), 120 pas par seconde. Blocs, boules, triangles, étoiles, anneaux, planches, roues à pales, engrenages, chaînes, axes et moteurs.
- **Eau ([water.js](web/etabli/water.js)).** Jusqu’à 5 000 gouttes sur le processeur, 240 pas par seconde. L’eau pousse les corps : le bois flotte, l’acier coule, la roue tourne.
- **Dix matériaux ([materials.js](web/etabli/materials.js)).** Densité, frottement et rebond des solides ; attirance, freinage, rebond et absorption des gouttes. Une même goutte s’étale sur 1,59 m de verre et sur 0,79 m de caoutchouc. La brique en boit 91 %.
- **Lumière.** `radiance.js` sans aucune modification : [render.js](web/etabli/render.js) lui donne l’image et une texture « lumière + opacité ».
- **Mesures.** RTX 4080, 1600 × 1000 : 165 IPS, 1,0 à 1,9 ms de GPU selon la scène. Calcul le plus lourd dans Node : 6 ms par image (Bassin, 3 500 gouttes).
- **Piège.** Un mur de boîtes décrites comme enveloppes convexes (`convexHull`) explose ; les mêmes en `cuboid` tiennent. `node tests/etabli.mjs` le vérifie, en quelques secondes et sans carte graphique.

### 8a septdecies · L’Établi : eau plate, matières, réglages de l’image, aller-retour

- **Eau plate.** Au repos, les gouttes se figeaient en rangées comme un cristal et gardaient 6 à 11 cm de relief. Gouttes plus souples et moins collantes, plus de film au-dessus des corps immergés : le relief baisse, sans disparaître. Le reste est corrigé **à l’image seulement** (`settle` et `lift` dans [water.js](web/etabli/water.js)) : chaque colonne calme est ramenée au niveau de son bassin. Vagues et filets d’eau ne sont pas touchés. Résultat : 0,8 cm d’écart sur 6 m, 1,2 à 1,6 cm dans le Bassin. Essayé sans succès : gouttes de tailles inégales, portée plus longue.
- **Matières ([render.js](web/etabli/render.js)).** Une couleur et une hauteur par matière, éclairées depuis le haut à gauche : veines et nœuds du bois, joints et cuisson des briques, granit, émail, acier brossé. Ombre douce des corps sur le mur.
- **Réglages de l’image ([image.js](web/etabli/image.js)).** Qualité, lumières, ombres, matières, eau, tons. Gardés dans le navigateur.
- **Aller-retour.** Un bouton dans chaque page. L’Établi garde ses corps, ses attaches et son eau tant que l’onglet vit (`save` et `load` dans [world.js](web/etabli/world.js)).

### 8a octodecies · L’Établi : chaînes à deux bouts

- **Un objet à part ([chains.js](web/etabli/chains.js)).** Une chaîne garde son départ, son arrivée et sa longueur. Chaque bout tient au mur, à un objet, ou pend. Avant, une arrivée posée dans le vide retombait.
- **Tracer.** Glisser, ou cliquer les deux points, avec l’aperçu de la courbe. **Retoucher.** Tirer une pastille, ou régler longueur et bouts dans la barre. Une chaîne raccourcie hisse sa charge. La gomme sur un maillon la coupe en deux.
- **Physique.** Une corde invisible relie les deux bouts et porte le poids : 0 cm d’écart sous un boulet. Une chaîne traverse les objets qui la tiennent, elle peut donc partir de leur milieu.

### 8a novodecies · L’Établi : bords nets, ombre lisse, sable fin

- **Lumière dans les objets.** Elle se lisait en carreaux près des bords : les poids du lissage ne tombaient pas à zéro au bout de la fenêtre. Option `giSoftMatter` de [radiance.js](web/radiance.js), demandée par l’Établi seul ; l’image de Sillage ne change pas. Elle retire aussi le liseré noir crénelé (pixels du bord assombris deux fois).
- **Ombre au mur.** Une silhouette au quart de la taille, adoucie en deux passes, remplace 25 lectures par pixel qui laissaient des rayures.
- **Sable.** Pincées de 3 à 4 cm de rayon au lieu de 5,5 à 8, dessinées comme une masse de grains d’un centimètre.

### 8a vicies · L’Établi : feu, vapeur, eau récupérée

- **Feu et gamelle.** Deux formes de plus dans Poser. La gamelle tient sur les deux montants du feu. L’outil Lampe allume et éteint le feu, et l’eau l’éteint quand elle le couvre.
- **Chaleur.** [heat.js](web/etabli/heat.js) : le feu chauffe l’objet qu’il touche, l’objet chauffe l’eau selon son matériau (acier vite, bois très lentement), les gouttes se passent la chaleur. À 100 °C, une goutte doit encore recevoir de la chaleur avant de partir en vapeur.
- **Vapeur.** Bulles dans l’eau, puis volutes qui montent et refroidissent. Elle redevient une goutte sur une surface froide (moins de 70 °C), ou toute seule sous 45 °C. Une goutte donne une vapeur, une vapeur rend une goutte : la quantité d’eau ne change pas.
- **Scène Distillation.** En 80 s environ, plus de 80 % de l’eau passe de la gamelle au bol.
- **Simplifications voulues.** Un objet a une seule température. La vapeur ne réchauffe pas la surface où elle se condense. Le feu ne brûle rien.
- **Gouttes seules.** Elles étaient trop faibles pour être dessinées ; une pluie fine se voit maintenant.

### 8a unvicies · L’Établi : loupe, prisme, lumière qui allume le feu

- **Rayons.** [optics.js](web/etabli/optics.js) : un projecteur envoie 56 rayons, calculés 60 fois par seconde. Chaque face de verre les courbe (loi de Snell), les autres objets les arrêtent et chauffent. Tout objet de verre compte : bloc, boule, anneau.
- **Loupe.** Deux faces courbes exactes. Le foyer et la caustique viennent du calcul, rien n’est dessiné à la main.
- **Allumer le feu.** Il faut 5,5 fois plus de lumière que le rayon nu, sur 8 cm, pendant 1 à 3 secondes. Le point rougit et fume, puis le feu prend.
- **Prisme.** Quatorze couleurs, séparées plus que dans la nature pour que l’arc-en-ciel tienne sur l’établi.
- **Main.** Loupe, prisme et projecteur flottent. On les déplace par le milieu, on les incline par un bout ou à la molette.
- **Limite.** Seul un brûleur s’allume.

### 8a duovicies · Changer d’application par le logo

- Le logo ouvre un menu, le même sur les deux pages : Sillage ou Établi. Il remplace le bouton Établi et le lien Sillage.
- L’Établi a son logo : un rouage (`i-gear`).

### 8a trevicies · L’Établi : miroirs, et l’eau courbe la lumière

- **Miroir.** Une plaque qui flotte et renvoie 96 % de la lumière. Tout objet d’acier en renvoie 80 %, sauf le brûleur, la gamelle, le projecteur et les chaînes, trop sombres.
- **Eau.** [surface.js](web/etabli/surface.js) pose les gouttes sur une grille de 4 cm, avec la même somme que le dessin. Un rayon à 45° descend à 32,1° dans l’eau calme, comme dans la nature. Les vagues font danser la lumière au fond. Une loupe sous l’eau concentre moins.
- **Scène Miroir et eau.** Une roue fait des vagues dans un bac ; à droite, un miroir à tourner pour allumer le feu à travers la loupe.
- **Limites.** L’eau ne sépare pas les couleurs, et la lumière ne la chauffe pas directement.

### 8a quatervicies. Eau et flammes plus réalistes

- **Eau.** Elle n'est plus peinte : la dernière passe (`throughWater`, `render.js`) reprend l'image de derrière, la déforme, la teinte selon la quantité d'eau (le rouge part d'abord), puis ajoute la lumière dansante, les rais, le reflet sous la surface et l'écume. Chaque goutte porte sa profondeur et son écume (`water.js`, `depth` et `whip`).
- **Feu.** Les flammes d'un brûleur versent leur gaz dans une même image (`fsGas`), puis `burning` en dessine un seul feu : base bleue, coeur clair, pointes déchirées. Le feu s'arrête au premier objet au-dessus. L'air chaud fait trembler l'image.
- **Limites.** La physique ne change pas. L'écume est un dessin, pas des bulles calculées.

### 8a quinvicies. Sable, huile, colorant, et objets qui brûlent

- **Sable.** Il coule, forme un tas et prend la place de l'eau : un bac plein déborde (`fillUp`, `water.js`). Un grain est plus petit qu'une goutte, donc `world.js` calcule sa poussée et sa résistance au lieu de laisser les gouttes le porter.
- **Huile.** Même moteur que l'eau, avec des gouttes plus légères qui repoussent l'eau. Elle remonte et reste à part.
- **Colorant.** Chaque goutte porte ce qu'elle retire au rouge, au vert et au bleu. Les gouttes voisines échangent leur colorant. Il n'entre pas dans l'huile, et l'eau qui bout le laisse dans la gamelle.
- **Brûler.** [burning.js](web/etabli/burning.js) : le bois, le plastique et le caoutchouc prennent feu au-dessus d'une flamme, au contact d'un objet en feu ou sous la loupe. Ils noircissent, fument, puis tombent en braises. L'eau les éteint, et un objet mouillé sèche d'abord. `safe` protège les plateaux en bois des scènes.
- **Image.** Vapeur et fumée passent par un même gaz (8a novovicies). Les objets immergés sont teintés et bougent avec les vagues (`sunk`).
- **Scènes.** « Sable, huile, colorant » et « Bois et plastique au feu ».
- **Limites.** L'huile ne bout pas. La lumière des projecteurs traverse l'huile et l'eau colorée comme de l'eau claire.

### 8a sexvicies. Ventilateur

- **Vent.** [wind.js](web/etabli/wind.js) : un jet de 11 rayons qui s'élargit et ralentit. Le premier objet touché l'arrête et reçoit la poussée : les boules roulent, les roues tournent.
- **Fumée, vapeur, flammes.** Elles suivent l'air. Une flamme couchée chauffe ce qui se trouve dans sa nouvelle direction.
- **Il attise le feu.** Un objet en feu dans le vent est plus chaud et plus vif, et brûle jusqu'à deux fois plus vite. Ses étincelles volent jusqu'à 3 m et allument ce qui brûle. Le brûleur, lui, a un débit de gaz fixe.
- **Vagues.** Le vent tire l'eau de surface. Ses rafales avancent à la vitesse des vagues, qui grossissent donc en route et blanchissent à la crête. Sans vent, l'eau est plate en 6 s environ. Une eau peu profonde fait de plus petites vagues.
- **Scènes.** « Vent et vagues » : un radeau, des balles, une plage. « Fumée et ventilateur » : la caisse au loin ne s'allume que si le vent souffle. Le combustible revient dès qu'il est brûlé.
- **Limites.** Le vent ne contourne pas les obstacles. Il n'arrache pas d'embruns. Un vent fort n'éteint pas une petite flamme.

### 8a septvicies. Annuler

- **Annuler et Rétablir.** Deux boutons, Ctrl+Z et Ctrl+Y, 40 étapes. Chaque action garde d'abord tout l'établi. Annuler le remet comme il était juste avant l'action : objets, attaches, chaînes, eau, vapeur. Cela marche aussi pour « Recommencer » et le choix d'une scène.
- **Limites.** Le temps passé depuis l'action est annulé aussi. La fumée en l'air disparaît. Brasser l'eau avec la Main ne compte pas comme une action. L'historique ne survit pas au rechargement de la page.

### 8a octovicies. Le feu qui ronge

- **Cases.** [cells.js](web/etabli/cells.js) : un objet qui prend feu reçoit une grille de cases de 5 cm (48 de côté au plus). Le feu part du point chauffé, passe de case en case, plus vite vers le haut, au bord et dans le sens du vent. Le bois a des zones plus tendres : le front n'est jamais droit.
- **Vraie perte de matière.** Une case consumée quitte la physique et le dessin. L'objet s'allège, se troue, casse. Chaque morceau devient un objet. Un axe ou une chaîne lâche quand son point d'attache a brûlé. L'eau arrête le feu, les trous restent.
- **Dessin.** Une couche de texture de 48 × 48 par objet touché, 96 au plus. Au-delà, l'objet garde son contour entier à l'image.
- **Scène.** « Le feu ronge le bois » : un pont chargé, un panneau, un anneau.
- **Limites.** Une boule rongée roule mal : ses bords deviennent des marches de 5 cm. Le plastique goutte un peu, mais se consume comme le bois. Un morceau ne casse pas sous un poids posé.

### 8a novovicies. La fumée qui coule

- **Un vrai gaz.** [smoke.js](web/etabli/smoke.js) : la fumée et la vapeur coulent sur deux grilles, sur la carte graphique. Vitesse : 1 case pour 3 cm. Matière : 1 case pour 1,5 cm. Pas fixe de 1/60 s, 20 tours de pression.
- **La physique ne change pas.** Les bouffées de `burning.js` et `heat.js` guident le gaz : où il naît, où il va, quand il finit. Vent, condensation, Annuler et tests restent donc les mêmes. Les volutes ne servent qu'à l'image.
- **Lumière.** Clair du côté de la lampe, sombre derrière, lueur du feu à la base, couleur des lampes autour, ombre douce au mur. Un faisceau se voit mieux dans la fumée.
- **Au repos.** Trois secondes sans bouffée, et le calcul s'arrête.
- **Limites.** Une grille suit la taille de l'écran : changer la taille de la fenêtre efface la fumée.

### 8a tricies. Glace et cire

- **Fondre.** [melt.js](web/etabli/melt.js) : la glace et la cire ont les mêmes cases qu'un objet qui brûle. La chaleur ronge l'endroit où elle entre : flamme, eau, contact, air. Chaque part perdue part en gouttes.
- **Geler.** Une goutte assez froide prend avec ses voisines. Elles forment un objet (`lump`), ou l'objet touché grandit, jusqu'à 2,3 m. Une goutte prise rend une goutte : rien ne se perd.
- **Plaque froide.** Un nouvel objet à −60 °C. Il refroidit ce qui le touche. L'outil Lampe l'arrête.
- **Gouttes.** Quatre sortes dans [water.js](web/etabli/water.js) (`KINDS`) : eau, huile, cire fondue, plastique fondu. Le plastique qui brûle goutte et reprend au sol.
- **Scène.** « Glace et cire ».
- **Limites.** La cire ne brûle pas. Des cires de couleurs différentes donnent une couleur moyenne en reprenant. La glace n'adhère pas aux objets. Un faisceau traverse le verre, pas la glace.

### 8a untricies. Casse sous le choc

- **Quand.** [breaking.js](web/etabli/breaking.js) : un corps qui perd beaucoup de vitesse d’un coup a reçu un choc. L’énergie du choc se compare à ce que tient la matière (`breaks` dans [materials.js](web/etabli/materials.js)). Un objet mince cède plus vite. Un poids posé ne casse rien.
- **Comment.** Les fissures suivent un découpage de Voronoï, plus serré là où l’objet est frappé. Le bois se fend dans le sens des fibres. Un morceau garde la forme de départ, coupée par 8 droites au plus (`cut`). Son bord reste net, et il peut casser encore.
- **Matières.** Verre, glace et céramique éclatent. Brique, pierre, bois et cire se fendent. Acier, plastique et caoutchouc tiennent.
- **Après.** Ce qui frappe continue avec l’énergie qui reste. Un objet fixe se détache quand il casse. Un bol plein se vide. Annuler recolle tout.
- **Vitesse limite.** Aucun corps ne dépasse 35 m/s, un éclat 14 m/s. Une chaîne coincée qui se libérait lançait sa charge à 400 m/s.
- **Scène.** « Casse sous le choc ».
- **Limites.** Les lampes, les outils d’optique et les chaînes ne cassent pas. Une fissure traverse toujours : pas de fêlure visible avant la casse. Un poids posé, même énorme, n’écrase rien. Les plus petites miettes disparaissent, environ 3 % de la matière.

### 8a duotricies. Braises

- **Un tas de braises.** [embers.js](web/etabli/embers.js) : une case consumée tombe en une ou deux braises. Elles s’empilent, glissent sur une pente et s’arrêtent. Le tas tient à environ 27°. Elles remplacent les cendres, qui étaient de petites boules.
- **Un calcul à part.** 4 000 braises au plus, hors de Rapier : grille, contacts deux à deux, frottement, sommeil. Environ 1,8 ms par pas pour 3 600 braises en mouvement, bien moins au repos.
- **Chaleur.** Elles brillent, éclairent autour d’elles et les plus chaudes gardent une petite flamme. Elles allument le bois qu’elles touchent. Le vent les ravive, les pousse et les use. L’eau les éteint et donne un peu de vapeur.
- **Fin.** Elles noircissent, rétrécissent et disparaissent après 40 à 90 s. La gomme les enlève, Annuler les rend.
- **Un objet brûlé à moitié tombe d’un coup.** S’il est en feu partout et qu’il a perdu 55 % de sa matière, il s’effondre en braises.
- **Scène.** « Brasero ».
- **Limites.** Les objets poussent les braises, mais les braises ne poussent pas les objets et ne les portent pas. Au-delà de 4 000, les plus vieilles partent.

### 8a tertricies. Huile en feu

- **Le feu court sur l’huile.** [oilfire.js](web/etabli/oilfire.js) : chaque goutte d’huile garde son feu et ce qui lui reste à brûler. Le feu passe de goutte en goutte, mais seulement à l’air libre. Une goutte brûle 12 à 24 s, donc une nappe s’use couche par couche. Fumée noire, flammes plus hautes sur une grande nappe.
- **Ce qui l’allume.** Une flamme, un objet en feu, une braise, ou sa propre chaleur vers 310 °C. L’huile monte maintenant jusqu’à 380 °C, et fume dès 190 °C.
- **Ce qui l’éteint.** Pas l’eau : elle passe à travers et coule. Un couvercle, oui : sans air au-dessus, le feu meurt en 5 à 15 secondes. Si l’huile est encore très chaude, elle se rallume quand on l’enlève.
- **De l’eau dans l’huile très chaude.** Elle bout d’un coup, projette l’huile à 1,5 ou 2 m et fait une boule de feu.
- **Eau sur huile.** Avant, l’eau versée sur l’huile restait posée dessus. Une goutte lourde échange maintenant sa place avec la goutte légère du dessous (`SINK` dans [water.js](web/etabli/water.js)).
- **Scène.** « Huile en feu ».
- **Limites.** Un objet qui trempe dans l’eau ne prend pas feu, même au milieu de la nappe. Le vent couche les flammes mais ne pousse pas le feu plus vite.

### 8a quatertricies. Poudre et mèche

- **La mèche.** Outil Chaîne, bouton « Mèche ». Elle se tend, s’accroche et se règle comme une chaîne, et porte une charge. Elle brûle de maillon en maillon, à 50 cm par seconde, puis allume ce que son bout tient. Allumée au milieu, elle brûle des deux côtés. L’eau l’éteint.
- **La poudre.** Une matière à verser. Les grains utilisent le calcul des braises, avec un `fuel` en plus ([embers.js](web/etabli/embers.js)). Une traînée brûle à 2 ou 3 m par seconde. Mouillée, elle ne prend plus feu, puis sèche en 25 s.
- **Le tonneau.** Dans Poser. Une mèche, une flamme, la poudre, la loupe ou un autre tonneau l’allume. [powder.js](web/etabli/powder.js) envoie 240 rayons depuis son centre. Chaque rayon s’arrête sur le premier objet : un mur protège ce qui est derrière. Le souffle casse, pousse, éclabousse, disperse les braises et met le feu tout près.
- **Deux temps.** Le souffle casse d’abord les corps. Il pousse les morceaux au pas suivant, quand Rapier les connaît.
- **Lampe.** Elle allume une mèche, un tonneau ou de la poudre.
- **Scène.** « Poudre et mèche ».
- **Limites.** Un tas de poudre enfermé dans une boîte brûle, il n’explose pas : seul le tonneau explose. Un choc ne fait pas sauter un tonneau. Un souffle casse 16 corps au plus.

### 8a quintricies. Vapeur sous pression

- **La pression.** [pressure.js](web/etabli/pressure.js) : tous les 4 pas, l’établi est posé sur une grille de 6 cm. Elle montre les endroits pleins de vapeur coupés de l’air libre. Plus il y a de vapeur dans peu de place, plus elle pousse sur chaque face autour d’elle.
- **Ce qui en sort tout seul.** Un couvercle se soulève, retombe et recommence. Une boule part d’un canon. Une cuve bouchée ne bouge pas, car les poussées s’annulent. Une cuve percée d’un côté part de l’autre côté.
- **Le jet.** La vapeur sort par le trou avec une vitesse qui suit la pression. Le jet pousse les objets comme un ventilateur : il fait tourner une roue et ses engrenages.
- **L’eau.** Elle transmet la pression. Si un tube la relie à l’air libre, elle monte dedans et jaillit.
- **Casse.** Une cuve en verre éclate vers une pression de 15, en céramique vers 23. L’acier tient.
- **Objets.** Dans Poser : « Couvercle » et « Cuve à vapeur », avec un cadran qui montre la pression.
- **Scènes.** « Vapeur sous pression » et « Canon à vapeur ».
- **Matière.** Une goutte donne toujours une vapeur, et une vapeur une goutte. Dans une cuve fermée, la vapeur qui se condense réchauffe la paroi.
- **Limites.** Un trou de moins de 7 cm est fermé pour la vapeur. Un trou de plus de 32 cm est une ouverture : la pression ne monte pas. La pression ne change pas la température à laquelle l’eau bout. L’air enfermé n’a pas de pression, seule la vapeur compte.

### 8a sextricies. Ballons et air chaud

- **Le ballon.** [air.js](web/etabli/air.js) : l’air le pousse vers le haut, selon sa taille. Trois ballons lèvent une petite caisse. L’air de l’établi est bien plus lourd que le vrai, sinon un ballon ne porterait rien. Le vent l’emporte. En haut de la scène, il s’arrête.
- **Ce qui l’éclate.** Un coin pointu (triangle, étoile, prisme, éclat de verre), une flamme, un objet très chaud, un souffle ou un choc. Un bloc ou une boule ne l’éclate pas. Le caoutchouc ne pique pas. Les lambeaux partent après 8 secondes.
- **La ficelle.** C’est la mèche de l’outil Chaîne. Une chaîne en acier est trop lourde pour un ballon. Si la mèche brûle jusqu’au ballon, il éclate.
- **La montgolfière.** Son brûleur chauffe l’air de l’enveloppe, et plus il est chaud, plus elle porte. Éteinte, elle refroidit et redescend. L’outil Lampe commande le brûleur. On pose des objets dans la nacelle.
- **Scène.** « Ballons et montgolfière » : un pilote rallume le brûleur près du sol et l’éteint en haut.
- **Limites.** Un ballon ne se déforme pas. Il ne se dégonfle pas. La toile de la montgolfière ne brûle pas et ne se perce pas. Le brûleur n’allume pas ce qui est dans la nacelle.

### 8a septicies. Aimants et électricité

- **Le circuit.** [electric.js](web/etabli/electric.js) : pile, ampoule, moteur, interrupteur et électroaimant ont deux bornes. Les lois de Kirchhoff donnent le courant partout. Deux lampes en file éclairent moins que deux lampes côte à côte. Des points de lumière courent le long des fils et montrent le sens du courant.
- **Le fil.** Outil Chaîne, bouton « Fil ». Il va seul à la borne la plus proche et passe devant les objets, sans rien accrocher. Il tient aussi sur l’acier. L’acier conduit : une bille qui touche deux plaques ferme le circuit. Une chaîne en acier conduit aussi.
- **Le moteur.** Il fait tourner ce qui est fixé à son arbre avec l’outil Axe. C’est la même formule dans l’autre sens : si le vent, l’eau ou la vapeur le tourne, il donne du courant.
- **Ventilateur et projecteur.** Sans fil, ils marchent seuls. Avec un fil, ils suivent le courant.
- **Aimants.** [magnet.js](web/etabli/magnet.js) : deux bouts de même couleur se repoussent. L’acier vient aux deux bouts. L’électroaimant n’attire que sous courant.
- **Lampe.** Elle ouvre et ferme un interrupteur.
- **Objets qui flottent.** Ils pèsent maintenant 400 kg pour le reste du monde : un fil ne les tire plus.
- **Scènes.** « Pile, lampes et dynamo » et « Aimants et grue ».
- **Limites.** Une pile ne se vide pas. Un court-circuit fait seulement fumer la pile. L’eau ne conduit pas. L’acier ne devient pas un aimant, et un aimant qui bouge ne crée pas de courant.

### 8a octotricies. Gelée, mousse et toile

- **Le principe.** [soft.js](web/etabli/soft.js) : un corps souple est un groupe de petites billes. Chaque bille et ses voisines reviennent vers leur forme de départ, tournée comme elles le sont maintenant. Les billes sont des corps comme les autres : l’eau, le vent, les chaînes, l’outil Axe et la main marchent sans code à part.
- **Gelée.** Elle s’écrase, tremble et gonfle sur les côtés. Une petite gelée est plus ferme : elle tombe d’aussi haut qu’une grande et se froisserait.
- **Mousse.** Elle amortit et garde l’empreinte quelques secondes. Un verre qui casse sur la pierre reste entier sur la mousse.
- **Toile.** Une rangée de billes tenues par des ressorts, vue par la tranche : trampoline, hamac, drapeau. « Fixe » tient ses deux bouts. L’outil Axe tient un point.
- **Formes.** Bloc, boule, triangle, étoile, anneau et planche. Les autres formes restent rigides, même en gelée.
- **L’image.** Le dessin habituel de la forme, étiré par une grille qui suit les billes. La matière, la lumière et les ombres sont donc celles des autres corps.
- **Repos.** Un corps souple s’endort et se réveille en entier.
- **Scènes.** « Gelée et mousse » et « Toile et trampoline ».
- **Limites.** La gelée, la mousse et la toile ne brûlent pas, ne fondent pas et ne se déchirent pas. Un corps souple ne se touche pas lui-même.

### 8a novotricies. Une création dans un fichier

- **Enregistrer** (Ctrl+S) met tout l’établi dans un fichier : objets, eau, chaînes, axes, feu, corps souples, scène, éclairage et largeur. **Ouvrir** (Ctrl+O) le rend tel quel. On peut aussi déposer le fichier sur la page. Annuler rend la construction d’avant.
- **Contrôle.** [file.js](web/etabli/file.js) vérifie tout le fichier avant de toucher à la construction. Si la lecture échoue quand même, la construction revient.
- **Écrans.** Une création faite sur un écran large se voit en entier sur un téléphone.
- **Limites.** Le fichier garde aussi la scène de départ, et donc ce qu’elle fait tomber ou verser.

### 8a quadragies. La toile et la mousse qui brûlent

- **Le feu court de boule en boule** ([softfire.js](web/etabli/softfire.js)) : plus vite vers le haut et dans le sens du vent. La toile brûle vite, avec une fumée claire. La mousse brûle plus longtemps, avec une fumée noire.
- **Ce qui a brûlé s’en va.** Une boule consumée laisse un trou. Le corps se coupe en morceaux, et chaque morceau vit sa vie (`lose` dans [soft.js](web/etabli/soft.js)). Le bord du trou rougit tant que le feu mange.
- **L’eau protège.** Une boule mouillée ne prend pas feu. Un hamac plein d’eau cède donc par son bout sec.
- **Scène « Rideau, matelas et hamac en feu ».** Le hamac cède, son eau tombe sur le feu de bois et l’éteint.
- **Limites.** La gelée ne brûle pas. La montgolfière non plus : son brûleur la détruirait.

### 8a unquadragies. La gelée que l’on coupe et qui fond

- **La lame.** Une nouvelle forme dans « Poser ». Sa pointe tranche tout corps souple qui tombe dessus, ou contre lequel on la pousse : gelée, mousse, toile ([blade.js](web/etabli/blade.js)). Elle flotte, comme la loupe : la molette la tourne.
- **La coupe.** Une ligne droite traverse tout le corps. Chaque côté reçoit ses propres boules, à la place et à la vitesse où il était (`slice` dans [soft.js](web/etabli/soft.js)). Il se recoupe, jusqu’à huit lignes et 2 dm². Axes, chaînes et main passent au morceau le plus proche.
- **La fonte.** À 40 degrés, chaque boule rend sa matière goutte à goutte et maigrit ([softmelt.js](web/etabli/softmelt.js)). Le sirop est épais et garde la couleur. Rien ne se perd : autant de gouttes que de gelée.
- **L’eau chaude.** Elle dissout la gelée : pas de sirop, mais de l’eau colorée.
- **Fichier.** Les coupes s’enregistrent. Une coupe ou une sorte de goutte abîmée est refusée.
- **Scène « Gelée coupée et fondue ».**
- **Limites.** La coupe est complète, jamais une entaille. La lame ne coupe ni chaîne ni mèche.

### 8a duoquadragies. Une image ou une vidéo de l’Établi

- **Un bouton, deux choix.** L’appareil photo ouvre un petit menu : **Garder une image** (touche P) et **Filmer la scène** (touche V). Pendant le film, le bouton devient rouge avec le temps qui passe. Un clic ou V l’arrête et enregistre le fichier. Une minute au plus ([shot.js](web/etabli/shot.js)).
- **Seulement la scène.** Ni boutons, ni étiquettes, ni contour jaune, ni objet fantôme sous la souris. La page, elle, continue de les montrer.
- **L’image** est redessinée plus finement que l’écran quand c’est possible, jusqu’à 3840 pixels de long. La fumée garde sa place quand la finesse change (`bind` dans [smoke.js](web/etabli/smoke.js)).
- **La vidéo** reprend les réglages de Sillage (`recordingOptions`, `withDuration`) : MP4, ou WebM si le navigateur ne sait pas faire de MP4. 2560 pixels de long au plus.
- **Départ sans gel.** L’enregistreur de Chrome met environ 0,6 s à se réveiller et jette les images de ce temps. Un premier enregistreur, jeté, le réveille. Le temps ne compte qu’à partir de là : le bouton montre « … » puis « 0:00 ».
- **Limites.** Pas de son. Changer d’onglet arrête le film et l’enregistre, car la scène ne bouge plus.

### 8a tertioquadragies. Le moule à gelée

- **Le sirop reprend.** Sous 31 degrés, un sirop calme redevient une gelée ([softmelt.js](web/etabli/softmelt.js)). Il attend 4 secondes sans nouvelle goutte : un moule que l’on remplit donne une seule gelée. Moins de 20 gouttes, ou une couche de moins de 22 cm, restent du sirop.
- **La forme du moule.** Le contour suit le sirop et s’arrête aux parois ([form.js](web/etabli/form.js)). C’est une grille qui dit, pour chaque place, à quelle profondeur elle est sous la surface. La physique, le dessin, la lame et le fichier lisent la même grille.
- **Rien ne se perd.** La gelée garde le nombre de gouttes et leur couleur moyenne. Elle fond et reprend autant de fois que l’on veut.
- **La forme « Moule à gelée »** dans « Poser » : trois pointes, ouvert en bas et en haut. Il est graissé, donc le sirop n’y colle pas. On le remplit par l’entonnoir, puis on le soulève. Une gamelle sert aussi de moule.
- **Scène « Moule à gelée ».** À gauche, un filet de sirop remplit un moule. Au milieu, une gelée fond sur une pente et remplit un moule posé sur une plaque froide. À droite, une lame.
- **Limites.** Une gelée de plus de 4,5 mètres ne se forme pas. Deux couleurs versées ensemble donnent une seule teinte. Une gelée neuve ne se soude pas à une ancienne.

### 8a quaterquadragies. La loupe allume l’huile

- **Au foyer, l’huile fume, puis prend feu.** Il faut environ 2,3 secondes quand la tache est au plus petit. La règle est la même que pour le bois : 5,5 fois la lumière du rayon seul (`kindleOil` dans [optics.js](web/etabli/optics.js)). Avec la grande loupe, cela marche à une distance de 1,2 à 1,6 mètre.
- **Seulement l’huile, à l’air libre.** L’eau et le sirop ne s’allument pas. L’huile sous un couvercle de verre non plus. Une couche d’huile sur l’eau, oui.
- **Scène « Loupe et huile ».** À gauche, la lumière au plus petit traverse l’eau. À droite, la loupe est trop basse : on la monte.
- **Limites.** La lumière chauffe l’huile seulement là où elle entre par la surface, depuis l’air. Un rayon qui arrive à travers la paroi d’un bac de verre ne l’allume pas. Avant le feu, la température de l’huile ne monte pas.

### 8a quinquadragies. L’eau bue pèse, et l’éponge

- **L’eau bue pèse.** Le bois, la pierre et la brique qui boivent deviennent plus lourds, du poids exact des gouttes bues (`weigh` dans [world.js](web/etabli/world.js)). Pleins d’eau, la brique prend 20 % et le bois 24 %.
- **L’éponge.** Un nouveau matériau dans « Poser ». Sèche, elle est très légère. Pleine, elle pèse environ huit fois plus, un peu plus que l’eau.
- **Sécher.** Un objet sèche en une minute à l’air. Quelques gouttes posées dessus le ralentissent. Avant, une seule goutte l’arrêtait, et plus rien ne séchait quand il ne restait plus d’eau libre dans la scène.
- **Scène « Éponge et balance ».** Un filet d’eau remplit une éponge pendue : la balance penche, puis revient quand l’éponge sèche. À droite, deux radeaux portent le même acier : celui d’éponge coule, celui de bois flotte.
- **Limites.** L’eau qui sèche disparaît sans vapeur. Le sable ne change pas de poids. L’éponge ne se plie pas. Elle se presse depuis le 31 décembre : voir plus bas.

### 8a sexquadragies. La physique de l’Établi, un quart plus rapide

- **Même mouvement, moins de calcul.** L’eau range les gouttes voisines côte à côte et ne cherche plus que le long des parois ([water.js](web/etabli/water.js)). Le résultat est le même au bit près sur toutes les scènes, à 16 et 21 m.
- **La lumière sort du verre sans le moteur physique** ([optics.js](web/etabli/optics.js)). Au départ des trois scènes éclairées, les rayons tracés s’écartent de moins de 0,03 mm.
- **Mesure (12900K, ms par image, médiane) :** Loupe et huile 8,3 à 6,0 ; Sable, huile, colorant 7,1 à 5,1 ; Éponge et balance 5,3 à 3,9 ; Vent et vagues à 21 m 7,0 à 4,9 ; Miroir et eau 7,4 à 5,9.
- **L’essai de vitesse** prend l’image habituelle (médiane) au lieu de la moyenne, et refait une scène trop lente. La limite reste 12 ms.

### 8a septquadragies. Le sens de l’axe, et la barre « Poser »

- **Ce que ça fait.** Avec l’outil Axe, une barre donne le choix : libre, sens horaire, sens antihoraire, fixe, ou retirer l’axe. L’état s’affiche sur chaque axe et un message le confirme. Le premier clic sur un axe déjà posé montre son état, les suivants le changent.
- **Le piège.** Dans Rapier, un moteur ramené à une vitesse nulle bloque son axe au lieu de le libérer. `rest` dans [world.js](web/etabli/world.js) refait donc la charnière : tournante pour « libre », soudée pour « fixe ». L’axe fixe est gardé dans les fichiers et par Annuler.
- **La barre.** Sur un écran large, les matières sont sur une ligne, les formes et leurs réglages sur la suivante. Les matières qui se versent gardent une seule ligne.

### 8a octoquadragies. L’eau vraiment liquide, et la poignée qui tourne

- **Viscosité.** L’eau échangeait 6 % de sa vitesse entre gouttes voisines à chaque pas : environ vingt fois le miel. Elle en échange 2 %. Du plus fluide au plus épais : eau, huile, cire, gelée fondue, plastique. Les liquides épais accrochent aussi à ce qu’ils touchent (sauf un moule graissé).
- **À plat, même peu profonde.** La mise à plat ignorait l’eau de moins de 36 cm. Elle vaut partout, et une petite poussée suit la pente des eaux calmes (`LEVEL`, `CALM` dans [water.js](web/etabli/water.js)).
- **Pièges.** Une colonne peut contenir deux eaux : celle du bol et celle qui pend sous une plaque. Il faut prendre celle qui repose sur quelque chose, sinon le bassin est coupé en deux et garde une marche. L’eau sous un corps flottant n’est pas une surface : la pousser soulève le corps. Moins de cohésion (`HOLD`) aplatit mieux, mais l’eau gonfle et le plastique coule.
- **Poignée.** Outil Main : un clic sur un objet montre une poignée ronde qui le tourne, même fixe ou en pause. Maj avance de 15 en 15 degrés.

### 8a novoquadragies. Presser l’éponge

- **Ce qui presse.** Seule compte la force qui trouve une résistance en face : un poids et le sol, deux blocs, la main contre un mur ([sponge.js](web/etabli/sponge.js)). Une éponge posée ou pendue garde donc son eau.
- **Ce qui sort.** Plus la pression est forte, moins l’éponge peut garder d’eau. Le reste sort en vraies gouttes, là où rien ne la couvre, le plus bas possible. Une couleur bue ressort. Aucune goutte ne se crée ni ne se perd.
- **À l’œil.** L’éponge s’aplatit pour de vrai : le poids descend avec elle. Lâchée, elle reprend sa forme en quelques secondes et boit de nouveau. Elle reste un corps rigide.
- **Scène « Presser l’éponge ».** Bois, pierre et acier sur trois éponges pareilles, et une presse qui serre puis relâche.
- **Piège.** Changer la forme d’un objet sans refaire son `collider` : Rapier garde les anciens points de contact, et le poids reste en l’air.
- **Limites.** Elle s’aplatit d’un bloc, même sous un petit poids posé dans un coin. Elle ne se plie pas.

<a id="sable-mouille"></a>
### 8a quinquagies. Le sable mouillé tient

- **Ce qui colle.** Entre deux grains voisins et humides, un petit pont d’eau retient la place de chacun ([sand.js](web/etabli/sand.js)). Il résiste un peu, cède si l’on tire trop, et se refait plus loin. Un grain sec n’a pas de pont. Un grain noyé non plus : trop d’eau, et le tas coule.
- **L’eau dans le tas.** Elle passe d’un grain au voisin et descend. La surface sèche en une minute, le cœur dix fois moins vite. Chaque goutte bue se retrouve dans le sable.
- **Mesure.** Colonne de 1,3 m, planches retirées, hauteur gardée après 30 s, trois essais : sèche 40 % (comme avant), un peu mouillée 86 %, bien mouillée 92 à 96 %. Détrempée, avec de l’eau libre autour, elle s’affaisse à 68 %.
- **Coût.** 1 300 pincées : 4 à 5 ms par pas pendant la chute, comme avant, puis 0,24 ms au repos à sec et 0,41 ms mouillées. Un tas mouillé s’endort d’un bloc.
- **À l’œil.** Une pincée est un semis de petits grains, plus une pièce ronde. Le sable mouillé est nettement plus foncé. Contre la paroi d’un bac, il prend enfin la couleur de l’eau.
- **Scène « Sable sec, sable mouillé ».** Deux moules pareils à soulever : l’un s’écroule, l’autre laisse un château.
- **Pourquoi pas le calcul de la poudre.** Ses grains ne repoussent pas les objets : une bille y coulerait. Et 4 000 vrais corps Rapier de 1,8 cm coûtent 15 à 19 ms par pas. Les pincées restent donc, avec un dessin plus fin.
- **Pièges.** Une attraction constante entre grains fait trembler le tas sans fin : il faut un pont qui se souvient de sa place. Un grain effacé reste dans la liste des voisins jusqu’au relevé suivant : le moteur plantait.
- **Limites.** L’eau en trop reste dans le sable, sans ruisseler au pied du tas. Le sable mouillé ne pèse pas plus lourd. Un château que l’on n’arrose pas sèche et s’écroule après une minute et demie environ.

<a id="fumee-piece"></a>
### 8a unquinquagies. La fumée qui remplit la pièce

- **Elle vit seule.** Ses bouffées finies, la fumée reste sur sa grille ([smoke.js](web/etabli/smoke.js)). Une chaleur lente la fait monter, le plafond et les murs la retiennent, puis, froide, elle redescend en plis. La vapeur, elle, finit comme avant.
- **Ce qui la brasse.** Le ventilateur et les objets rapides l’entraînent, même loin du feu. Elle n’entre ni dans l’eau ni dans l’huile.
- **Couleur.** Elle prend presque toute la couleur de la lumière autour d’elle : chaude à gauche, bleue à droite, verte près d’une lampe verte.
- **Réglage.** « Image », « Fumée », « Durée ». À 0 %, elle s’efface comme avant. À 75 % (par défaut), la pièce se voile puis redevient claire une trentaine de secondes après le feu. À 100 %, elle y reste plus d’une minute.
- **Coût.** De 0,04 à 0,24 ms de plus par image en 1920 × 1080 (RTX 4080, 1,8 à 2,0 ms au total). Le calcul du gaz tourne aussi plus longtemps après le feu : jusqu’à une minute de plus par défaut.
- **Leçon.** Une vieille bouffée avance lentement et retenait la fumée à mi-hauteur. Elle lâche maintenant prise en deux secondes.
- **Limites.** Changer la taille de la fenêtre efface toujours la fumée. Annuler et les fichiers ne la gardent pas.

<a id="chocs-sons"></a>
### 8a duoquinquagies. Des chocs qui sonnent juste

- **Deux matières.** Un choc fait sonner les deux corps, et le plus mou décide de l’éclat ([sounds.js](web/etabli/sounds.js), timbres dans [effects.js](web/effects.js)). Une boule d’acier sur du bois donne un tintement et un coup sourd. Sur du caoutchouc, presque plus d’aigus. Le sol et la gelée ne sonnent pas.
- **Timbres.** Brique, céramique et glace ont le leur. L’acier tinte deux fois plus longtemps (0,64 s). La pierre claque plus clair, pour ne plus ressembler au bois.
- **Plusieurs chocs.** Jusqu’à quatre par pas et 36 par seconde, les plus forts d’abord. Avant, un seul par pas, et le mélangeur refusait encore des chocs forts. Dans « Tours et boulet », 126 sons joués en 8 s, contre 53.
- **Pluie.** Une goutte rapide donne un petit bruit selon ce qu’elle touche, dix fois par seconde environ. Une eau calme se tait.
- **Niveau.** Crête de -5,2 dB dans « Tours et boulet », au volume maximal : aucune saturation.
- **Limites.** Gelée, mousse et toile ne sonnent pas : leurs nœuds ne signalent pas de choc. Une poutre d’acier fixe tinte comme si elle était libre.

### 8a terquinquagies. Six coulées redessinées

- **Pourquoi.** Le relevé des 80 scènes classait six coulées parmi les moins belles : Lacing Néon, Swipe Nacré, Nervures Or & Cobalt, Digitations Émeraude, Lave Noire, Gel & Chrome 3D. Elles partageaient les mêmes anneaux, qui donnaient de grands aplats.
- **Un dessin par scène** (`seedPour` dans [pour.js](web/pour.js)) : cellules rondes de deux tailles, voile de perle déchiré par la raclette, nervures d’or qui se divisent, doigts qui se dédoublent, plaques de croûte sur la lave, rubans de chrome sur le gel. Les scènes enregistrées repartent du nouveau dessin.
- **Le reflet.** Une constante contre la division par zéro dépassait le dénominateur : la lampe devenait un disque gris. `lampImage` dessine maintenant une lampe douce, déformée par la surface. Elle sert à toutes les coulées à cellules.
- **Les escaliers près du reflet** venaient des différences entre pixels, calculées par carrés de deux. La courbure se lit maintenant sur la grille.
- **Piège.** Une épaisseur arrondie à chaque image ne finit jamais de se lisser : des rayures apparaissent dans le vernis. Sa pente se lit sur un cercle large.

### 8a quaterquinquagies. Atelier lumière & fumée redessiné

- **Pourquoi.** L’eau était un aplat turquoise qui éclairait toute la pièce. La roue était une tache blanche aux bords en escalier.
- **L’image** (`composeWorkshop` dans [watermill.js](web/watermill.js)). La scène ne passe plus par l’image commune de l’éclairage global : elle lit seulement son champ de lumière. L’eau est claire, déforme ce qui est derrière elle et porte des rides qui suivent le courant. La roue a six tubes à filament, un moyeu de métal sombre, et le fond est un lit de braises.
- **L’eau qui coulait comme du miel.** Les vitesses voyagent en nombres entiers, et chaque conversion arrondit vers zéro. Avec un pas grossier, la gravité d’un pas de calcul ne valait que quelques unités : l’arrondi freinait tout. Le pas est 64 fois plus fin dans l’Atelier.
- **Le volume.** La pression se lit sur le nombre de grains autour de chaque grain, et non sur un volume tenu grain par grain. L’eau garde son volume et les jets restent fins.
- **Coût :** 2,97 → 2,16 ms par image en Ultra 2560 × 1440 (-27 %). La lumière de cette pièce est douce : la grille moyenne suffit.

### 8a quinquinquagies. Moulin à eau réparé et redessiné

- **Pourquoi.** Le bassin se vidait en trois minutes environ, et l’eau coulait comme du miel. L’image était un aplat turquoise.
- **Un vrai circuit d’eau.** Le trop-plein passe par-dessus le petit barrage, puis une pompe remonte cette eau, et elle seule, dans le réservoir. L’eau ne se perd plus. Contrôle en images de 1 s à 5 min : bassin et réservoir pleins, roue qui tourne.
- **Même calcul que l’Atelier.** Pas de vitesse 64 fois plus fin, volume lu sur le nombre de grains autour de chaque grain. Sans ce second point, l’eau devenue fluide vidait la scène en 30 secondes.
- **Flotteurs et sable.** Les flotteurs lisent l’eau juste à côté d’eux, car il n’y en a pas à l’intérieur : ils flottent au lieu de couler. Le lit de sable ne glisse plus. Au bout de quelques minutes, le courant pousse les flotteurs vers la gauche : accepté.
- **L’image.** `composeScene` dessine les deux scènes : eau claire, grains de sable, roue en planches peintes avec un moyeu de fer, flotteurs qui éclairent l’eau. L’Atelier garde son image.
- **Coût :** aucun chiffre retenu. Les deux mesures ont été dérangées par d’autres programmes.

### 8a sexquinquagies. Eau libre 2D devient une piscine la nuit

- **Pourquoi.** L’eau était un dégradé bleu bordé d’un trait clair de largeur constante, sur un fond noir.
- **L’image** (`fragWater` dans [mpm.js](web/mpm.js)). L’eau est claire : on voit à travers elle un mur de petits carreaux, courbé par les rides. Un filet de lumière danse sur le mur, sous l’eau et au-dessus. La cuve est vue d’un peu plus haut : le dessus de l’eau se voit derrière le bord avant.
- **Les rides et l’écume suivent le courant.** L’image lit la vitesse dans la grille du moteur. L’air entre seulement à la surface, là où l’eau est rapide et déchirée, puis le courant l’emporte.
- **Plus fin.** 131 072 grains au lieu de 65 536, et une carte de surface de 448 × 280 au lieu de 320 × 200. Le balancement passe de 1 à 0,65 : l’eau touche moins souvent le plafond.
- **Réglage « Mur de la piscine ».** À 0, pas de mur. Les créations déjà enregistrées ne l’ont pas. Le mur est une lumière ajoutée au fond de la scène.
- **Coût :** environ 0,55 → 1,1 ms par image en Ultra 2560 × 1440. Chiffre indicatif : quatre relevés donnent la même valeur, mais d’autres programmes utilisaient la carte.

### 8a septquinquagies. Verre & Caustiques calcule sa vraie lumière

- Constat : après 10 secondes, des lignes blanches couvraient presque tout. Le calcul estimait la lumière en chaque point, sans la conserver : rien ne s'assombrissait quand une ligne s'allumait.
- `web/caustics.js` (nouveau moteur) : l'encre devient une couche de verre à la surface lisse. Quatre rayons partent de chaque case, se courbent, et tombent sur le sol. Là où ils se rassemblent, le sol brille. Là où ils partent, il s'assombrit. Rouge, vert et bleu se courbent différemment.
- `causticsShade` (`web/fluid.wgsl`) : sol en enduit clair à la place de la grille lilas, verre teinté par la palette, reflet du soleil. La photo et la caméra servent toujours de sol.
- Le soleil se prend avec l’outil « Déplacer » dans cette scène, comme dans les scènes à rayons.
- Pièges : la hauteur du verre doit être en `rgba32float`, sinon ses paliers se voient dans la lumière. Un seul rayon par case dessine un moiré là où le verre écarte la lumière.
- Contrôles : 242/242, inventaire 28/28, images à 3, 12, 30 et 90 s, huit palettes, photo, soleil déplacé, obstacle, geste, réglages extrêmes, volume 2,5D, éco, recul d'une image. Vitrail, Givre et Méduses s'affichent toujours.
- Coût : environ 1,2 → 1,4 ms par image en Ultra 2560 × 1440. Chiffre indicatif : deux relevés de chaque version concordent, mais d’autres programmes utilisaient la carte.

### 8b · Ensuite, dans l’ordre

1. **Matériel réel.** Un téléphone WebGPU, un GPU intégré, macOS. Rien de cela n’est couvert par les tests de ce PC. Y refaire les mesures `f16` et petites textures : le gain possible est là, pas sur une carte de bureau NVIDIA.
2. **Sillage et Établi.** [Tester le chargement et la fluidité](#performance-deux-ateliers). Commencer par le premier geste et le retour à une scène déjà visitée.
   - **Établi, contenu.** [Rattraper la vidéo de xima](#face-a-la-video) : sable mouillé (fait), fumée qui remplit la pièce (faite), sons (faits), pantin.
3. **Scène « Cristal liquide » (faite).** Des filaments qui s’alignent avec leurs voisins, se plient et forment des tourbillons, avec des reflets colorés. On les peint à la souris.
   - **Ce qui manque à Sillage :** un champ d’orientation sans tête ni queue, `Q = (cos 2θ, sin 2θ)`, avec une raideur en largeur et une autre en longueur.
   - **Départ :** un moteur à part, chargé à la demande comme les autres, couplé à la vitesse du fluide. Les autres scènes ne changent pas.
   - **Référence :** [Nematic Reintegration Tracking](https://github.com/VirtualOrganics/Aether-Deflection-Spirals), licence MIT, auteur à citer si du code est repris. Ne rien prendre de la version Shadertoy sans lire sa licence. La théorie de l’« éther » de l’auteur n’est pas reprise.
   - **Critère de sortie :** plus beau que la vidéo de référence, 3 ms au plus par image en Ultra 2560 × 1440, aucun filament qui se casse en points.
   - **Fait :** [nematic.js](web/nematic.js), écrit sans reprendre de code. Le champ d’orientation est porté et tourné par le fluide, puis il pousse le fluide là où les filaments se plient. Les filaments sont deux images (fils et mèches) portées par le courant, affûtées en largeur et fondues en longueur.
   - **Mesure :** 0,98 ms par image en Ultra 2560 × 1440 (RTX 4080), dont 0,23 ms pour le moteur et 0,33 ms pour le dessin.
   - **Leçons :** un filtre trop sélectif donne un « velours côtelé » régulier, un peu de poussière fraîche rend chaque brin différent. La pente le long d’un filament allumait un point blanc à chaque bout : seule la pente en travers est éclairée.
   - **Au repos :** la poussière ne tombe plus que là où le fluide bouge. Les fils les plus fins ne tremblent plus (variation d’une image à l’autre : 1,10 à 0,07 niveau sur 255 après une minute), et ils restent tous différents.

**Hors du périmètre, par choix.** Second écran et OBS, nouveaux « tableaux », partie musicale.

<a id="performance-deux-ateliers"></a>
### 8c · Chargement et fluidité de Sillage et de l’Établi (31 décembre 2026)

**À tester sur la base de `90b773e`.** Les comptages ci-dessous portent sur le code actuel. Les gains dans Chrome restent à mesurer. Garder la qualité, le pas physique et la fréquence du retour arrière.

#### D’abord, mesurer le premier geste

Étendre [le test de démarrage](tests/startup.mjs) aux deux pages. Il force aujourd’hui `solver.warmUp()` après la première image. Réserver cet appel à une série distincte pour observer le comportement normal pendant les cinq premières secondes.

- Ouvrir Soie irisée et Engrenages avec un profil neuf. Refaire le trajet avec des créations enregistrées, puis passer de Sillage à l’Établi et revenir. Tester aussi la copie statique avec une latence réseau fixe. Le serveur local en `no-store` ne mesure pas le bénéfice du cache public.
- Relever séparément la fin des téléchargements indispensables, la disponibilité du périphérique, la première image terminée sur le GPU et la première image qui tient compte du geste. Tracer un trait ou tirer un objet. Mesurer aussi la première ouverture de la galerie et le premier changement de scène.
- Alterner les versions selon [le protocole P1](ROADMAP-SILLAGE.md#performance). Sous Windows, utiliser Chrome sans fenêtre et `gpu mesure`. Garder une piste si l’écart dépasse la dispersion et atteint 10 % du coût ciblé ou 1 ms sur le p95 complet. Rejeter un gain qui décale une saccade au premier clic ou change le résultat.

#### Premier lot, un essai à la fois

1. **Les deux pages, raccourcir la chaîne de chargement.** Le graphe statique compte 58 modules pour Sillage et 40 pour l’Établi, entrée comprise. Dans les deux cas, certains modules sont à trois imports de l’entrée. Tester dans [Sillage](web/index.html) et [l’Établi](web/etabli.html) quelques liens `modulepreload` pour les fichiers indispensables découverts tard, par exemple `solver.js`, `pressure.js`, `etabli/world.js` et `etabli/render.js`. Choisir d’après la chronologie réseau. Vérifier les octets reçus avant le premier geste et l’absence de double requête. Si Rapier passe en import dynamique, lancer son téléchargement dès le début. Son initialisation et le rendu démarrent déjà ensemble une fois le périphérique prêt.

2. **Sillage, éviter que les scènes visitées alourdissent les suivantes.** Dans [le solveur](web/solver.js), `historyFields()` se fie à `colourReady` et `combReady`. À taille constante, les textures peuvent rester allouées après leur remise à zéro. Comparer Soie seule à Cyanotype → Feu & Corps noir → Soie, en Ultra. Une copie couleur de 2 048 × 1 280 représente 20 Mio et une copie de combustion de 960 × 600 représente 4,39 Mio. Compter les octets par capture et les secondes d’historique disponibles. Omettre seulement les champs dont on sait reconstruire l’état vide. Vérifier au pixel près le retour arrière, le marque-page, les variations, la photo importée et la réactivation des deux effets.

3. **Sillage, réutiliser les liaisons de l’éclairage.** Dans [Radiance](web/radiance.js), un changement de `dyeView` efface les onze groupes alors que seuls `buildMedium` et `composite` lisent cette vue. Sur 60 appels à `apply` avec un périphérique simulé, une vue fixe entraîne 11 créations et deux vues alternées en entraînent 660. Mesurer la fréquence réelle avec l’éclairage global actif, en peignant puis au repos. Garder les neuf groupes stables et deux variantes des autres. Invalider les références au changement de taille, de grille ou de périphérique. Contrôler le p95 CPU et les images avec et sans rebond.

4. **Établi, ne dessiner pour la vidéo qu’au rythme utile.** Pendant un film, [la boucle](web/etabli/app.js) copie une image propre à chaque rafraîchissement. Elle redessine la scène si un objet est surligné ou prévisualisé. [La capture](web/etabli/shot.js) demande 60 images/s. À 120 ou 165 Hz, réserver les copies et le second dessin aux échéances vidéo. Garder le suivi de la main à la fréquence de l’écran. Décoder dix secondes de film avec déplacement et pose d’objet. Comparer la régularité des images, le début, la durée et l’absence de surlignage dans le fichier.

#### Ensuite, selon les profils

5. **Établi, supprimer la copie de fumée à chaque pas.** [Le solveur de fumée](web/etabli/smoke.js) recopie `matterB` dans `matter`. À 16 × 10 m, un périphérique simulé compte 300 Mio de copies demandées sur 60 pas actifs (1 024 × 640 en `rgba16float`). Alterner les deux textures en lecture et en écriture. Faire suivre la bonne vue à la lumière, au fond et à la passe finale dans [le rendu](web/etabli/render.js). Comparer fumée et vapeur après zéro, un et deux pas par image, puis après extinction, photo et redimensionnement. Mesurer le temps GPU, car le volume de copies seul ne donne pas le gain.

6. **Établi, économiser le rendu en pause.** [La boucle de dessin](web/etabli/app.js) continue de peindre en pause. Commencer par les scènes entièrement fixes. Réveiller le rendu dès qu’un geste, un réglage, un pas manuel ou un changement de taille modifie l’image. Conserver les animations dépendantes de l’horloge et la capture. Sur Table vide, viser zéro soumission après stabilisation et une réponse dès la prochaine image au survol d’un outil de pose.

7. **Établi, éviter de construire une scène juste avant de l’effacer.** À la reprise et à l’ouverture d’un fichier, [`open`](web/etabli/app.js) construit la scène, puis [`world.load`](web/etabli/world.js) la vide. Sur Tours et boulet, cela crée 352 corps provisoires à 16 m. Essai CPU local sous Node 22, 50 paires après chauffe, hors lecture du fichier et interface. La médiane passe de 4,56 ms pour construction et chargement à 2,27 ms pour le chargement seul. Réserver cette piste aux reprises où le coût se voit. Préserver les légendes et les actions programmées dans [les scènes](web/etabli/scenes.js), notamment la chute des poids dans Presser l’éponge. Vérifier aussi un fichier refusé et l’annulation entre scènes.

<a id="face-a-la-video"></a>
### 8d · L’Établi face à « A new kind of 2D Physics Solver » (1er janvier 2027)

**Référence.** [Vidéo de xima](https://youtu.be/l5iYPwAlrKA), 2 min 35. Un seul calcul sur la carte graphique pour les solides, l’eau, le sable et les gaz. Ni code ni démo publics à ce jour : on reprend des idées de scènes, rien d’autre.

**Constat.** La section 8c rend l’application plus rapide. Elle ne comble aucun des écarts ci-dessous. Comparaison faite sur huit scènes de l’Établi en 1600 × 900, base `90b773e`, toutes à 165 images/s.

| Sujet | Dans la vidéo | Dans l’Établi | Écart |
|---|---|---|---|
| Sable | Des milliers de petits grains. Mouillé, il fonce et tient en paquets. | Semis de petits grains. Mouillé, il fonce et tient debout (fait le 1er janvier). Avant : pincées rondes, aucune tenue. | Petit |
| Fumée | Elle roule dans toute la pièce et prend la couleur des lampes. | Elle monte au plafond, s’étale et prend la couleur des lampes (fait le 1er janvier). Avant : elle s’effaçait à mi-hauteur. | Aucun |
| Sons | Chaque matière sonne, même sous la pluie. | Neuf timbres, les deux matières d’un choc s’entendent, la pluie aussi (fait le 1er janvier). Avant : six timbres, un choc gardé par pas. La gelée et la toile restent muettes. | Petit |
| Articulations | Pantins, pont de maillons, planches qui plient. | Chaînes, toile et gelée. Ni pantin, ni planche raide qui plie. | Moyen |
| Scènes | Eau, fumée, lampes et objets dans la même image. | Presque toujours un phénomène par scène. | Moyen |
| Décor | Grotte aux parois courbes. | Murs droits et blocs. | Petit |
| Lumière, piles, objets creux | Lumière 2D qui rebondit, tours stables. | Même famille de lumière ([radiance.js](web/radiance.js)). Une tour de 30 blocs dévie de 5 mm en 20 s, avec mise en sommeil. | Aucun |

**Déjà mieux chez nous, à préserver.** Matières détaillées, contours nets (les siens montrent leurs pixels), casse, électricité, aimants, optique, vapeur sous pression, enregistrement et Annuler. L’auteur dit que ses corps mous sont expérimentaux et que la casse n’existe pas encore.

#### Dans l’ordre

1. **Sable fin, qui tient quand il est mouillé (fait).** La colonne mouillée garde 86 à 96 % de sa hauteur, contre 43 à 47 % avant. Détail, mesures et limites : [Le sable mouillé tient](#sable-mouille).
   - **Critère changé.** « 4 000 grains sous 3 ms » n’est pas atteint et ne peut pas l’être avec de vrais corps. 1 300 pincées tiennent le même volume de sable. Elles coûtent 0,24 à 0,41 ms au repos, et non 5,5 ms comme écrit d’abord : cette mesure était prise pendant que le tas s’étalait.

2. **Une fumée qui remplit la pièce (faite).** Elle touche le plafond et s’étale, et les objets restent lisibles après une minute. Détail, réglage et limites : [La fumée qui remplit la pièce](#fumee-piece).

3. **Des chocs qui sonnent juste (fait).** Les deux matières s’entendent, quatre chocs par pas au plus, et la pluie a son bruit. Détail et limites : [Des chocs qui sonnent juste](#chocs-sons).

4. **Pantin et planche qui plie.**
   - **Pantin.** Un objet à poser : tête, buste, bras et jambes, avec des charnières qui s’arrêtent à un angle. Rapier sait le faire, le code ne s’en sert pas encore. Il flotte, brûle et s’accroche comme le reste.
   - **Planche.** Une matière raide de plus dans [soft.js](web/etabli/soft.js). Elle plie sous un poids et revient.
   - **Accepter si** vingt pantins en tas restent calmes après 10 s, sous 3 ms par pas, et reviennent intacts après Annuler et après réouverture d’un fichier.

5. **Une scène qui réunit tout.** Roue à eau, feu, fumée, lampes de couleur et objets en vrac, dans une seule image. À faire après les points 1 et 2, pour qu’elle en profite. **Accepter si** elle tient 60 images/s au 95e centile et si l’on a envie d’y toucher sans lire la consigne.

6. **Dessiner une paroi.** Un trait à main levée devient un mur courbe, pour faire une grotte ou un toboggan. À garder pour plus tard.

**Ne pas faire.** Remplacer notre physique par un calcul unique sur grille. Il faudrait refaire électricité, aimants, chaînes, casse et fichiers, pour des contours moins nets.

## 1 · Démarrage et confinement des erreurs

### 1a · Corriger le shader de Coulée

**Observé selon l’hôte.** L’aperçu T3 a signalé une erreur de compilation dans `pour.wgsl` vers la ligne 483 sur une écriture dans `bs.rgb`. Chrome 159 sous Windows, adaptateur NVIDIA, a démarré sur **Soie irisée** avec les sources inchangées. Le navigateur, sa version et le moteur WebGPU de l’hôte doivent figurer dans le rapport de reproduction.

- Dans [pour.js](web/pour.js#L511), réécrire les deux affectations des lignes 511 et 514 sous la forme `bs = vec4f(mixKubelkaMunk(…), bs.a)`. Garder les deux coefficients actuels et l’alpha.
- Vérifier le démarrage à froid sur l’hôte qui échouait et sur Chrome. Compiler aussi les variantes facultatives lors des tests. Capturer deux images différentes en lecture, vérifier un trait de pinceau, puis ouvrir une Coulée et Encre Turing. Une page chargée avec le statut « En direct » ne suffit pas.

### 1b · Éviter qu’un effet optionnel bloque tout l’atelier

**Confirmé dans le code.** [solver.js](web/solver.js#L118) attend treize fabriques ensemble. Le rejet de l’une d’elles rejoint [failure](web/app.js#L2111), qui désactive presque toutes les commandes.

- Garder le noyau, la pression et les dépendances indispensables au démarrage. Isoler d’abord Coulée. Créer une promesse par module et par périphérique, avec états « chargement », « prêt » et « indisponible ». Étendre le mécanisme progressivement, en mesurant le premier usage de chaque effet.
- Traiter les erreurs de validation WebGPU dans le module concerné. Réserver la panne globale aux erreurs du noyau et à la perte du périphérique. Afficher un diagnostic copiable, une action de reprise et une scène sûre. Conserver le projet et les préférences.
- Cartographier les dépendances, notamment [Encre Turing](web/solver.js#L652) qui combine réaction-diffusion et Coulée. Ignorer une ancienne réponse si la scène a changé pendant le chargement. Vérifier le Laboratoire et la fenêtre de projection.

**Test de sortie** — Provoquer en test un rejet de Coulée. Soie reste animée, les outils fonctionnent, les scènes concernées expliquent leur indisponibilité. Enchaîner dix changements rapides de scène et simuler une perte du périphérique sans boucle de tentatives.

## 2 · Corriger les commandes avant de réorganiser l’interface

Les quatre cas suivants ont été reproduits dans Chrome 159 sur la révision auditée.

| Problème et reproduction | Cause et intervention | Critère de sortie |
| --- | --- | --- |
| **Caméra** — Activer la webcam puis modifier « Couplage caméra ». La piste passe de `live` à `ended`, la case reste cochée. La croix laisse aussi la case cochée. Test avec source vidéo simulée. | [index.html](web/index.html#L116) donne l’identifiant `camera` à la section et à la case. [app.js](web/app.js#L1497) reçoit aussi les changements des curseurs. Conserver l’identifiant de section pour les onglets, nommer la case `cameraEnabled` et centraliser activation, arrêt et synchronisation. | Les deux curseurs laissent la piste active. Croix, Essaim et réinitialisation arrêtent la piste et synchronisent tous les témoins. Tester également refus et réponse tardive après annulation. |
| **Soufflerie** — Ouvrir la scène puis décocher « Mesures sur la toile ». Le graphique reste affiché. | `aeroHud` désigne le graphique et la case aux lignes [11](web/index.html#L11) et [264](web/index.html#L264). [settings.js](web/settings.js#L366) lie le changement au premier. Renommer le conteneur et adapter [renderAero](web/app.js#L1356), conserver la clé de réglage. | L’état initial correspond au visuel. Deux clics masquent puis réaffichent les mesures. Après rechargement, la préférence est respectée. Vérifier automatiquement l’unicité des identifiants du DOM. |
| **Clavier** — En lecture, donner le focus à la vitesse ×1 et presser →. La simulation se met en pause et la valeur reste à 0 sur l’échelle logarithmique. Sur la toile, → déclenche aussi la pause. | [Gestionnaire global](web/app.js#L2005) et [toile](web/app.js#L882) traitent la même touche. Respecter `defaultPrevented`, les dialogues et les contrôles natifs. Donner ensuite priorité à la sélection, à la toile puis aux raccourcis globaux. | → règle le curseur sans pause, Espace coche une case, une flèche déplace une sélection sans peindre. Sur la toile en lecture, le pinceau répond seul. En pause sans sélection, → avance de 1/60 s. Une action par frappe, y compris en natif. |
| **Galerie** — Ouvrir « Préréglages » sous le logo et descendre tout en bas. Le panneau finit à 822 px sur 800 et à 866 px sur 844, soit environ 22 px hors écran dans les deux cas. | [placePopover](web/app.js#L341) choisit le côté sans borner la hauteur restante. Remplacer la déduction fixe de [style.css](web/style.css#L472) par la hauteur disponible entre l’ancre et le bord visible, avec défilement interne. | Marge de 8 px en haut et en bas, dernière action entièrement accessible depuis les deux points d’ouverture. Recalculer au redimensionnement, au changement d’orientation et à l’ouverture du clavier virtuel. |

Les dimensions vérifiées sont 1280 × 800 et 390 × 844 en fenêtre simulée, DPR 1. Refaire le parcours sur téléphone physique avant de valider le tactile.

## 3 · Rendre le retour arrière fiable

**Constat dans le code.** [snapshot et stepBack](web/solver.js#L227) recopient l’encre, la vitesse, la pression et, selon les allocations, la couleur et la combustion. Les états des grains, de la gelée MPM, des corps rigides ou des vagues ne sont pas inclus. [La boucle](web/app.js#L2196) capture avant un pas manuel et espace les captures automatiques d’au moins 1/30 s simulée. La promesse « Reculer d’une image » peut donc être trompeuse. La fidélité de restauration de chaque mode reste à tester.

1. Déclarer les capacités de restauration par mode. Garder la commande fixe, la griser avec une raison explicite si une couche active ne se restaure pas intégralement. Éviter les copies inutiles dans ce cas. Distinguer « Annuler la modification » et « Revenir à l’état précédent ».
2. Pour les modes compatibles, afficher le temps réellement disponible à partir des horodatages. Mettre à jour le bouton immédiatement après ajout, retour, réinitialisation ou changement de profil. Invalider les états incompatibles, y compris les textures en réserve.
3. Corriger le minimum forcé de quatre entrées. En Ultra avec encre et couleur à 2048 × 1280, vitesse et pression à 320 × 200, quatre instantanés en `rgba16float` occupent **163,9 Mio** pour un budget de 160 Mio. C’est le volume théorique des textures, hors surcoût du pilote. Compter l’historique et sa réserve ensemble, y compris quand il reste moins de quatre places.

**Test de sortie** — Sur une scène de fluide seul, avancer d’un pas puis revenir, comparer les champs à la référence et reprendre la lecture. Tester aussi le passage Éco → Ultra → Éco, la réinitialisation en pause, la gelée et la sortie du Laboratoire. Aucune restauration partielle silencieuse. Journaliser les octets alloués et libérés.

## 4 · Mesurer puis optimiser

### 4a · Définir les indicateurs

**Sondage local.** Windows, Chrome 159 sans fenêtre, adaptateur annoncé NVIDIA, page visible pour le navigateur, toile 1280 × 800, DPR 1, profil Équilibrée. Soie irisée, Gelée élastique, Encre Turing, Éolienne Kármán puis retour à Soie. Après 2,5 s de stabilisation par scène, 7 s de mesure sans geste. Environ **165 appels de `tick` par seconde**, intervalle médian de 6,1 ms, 95e centile de 6,2 ms, aucun intervalle supérieur à 33,3 ms. Cette cadence proche d’un plafond ne permet ni de classer les scènes par coût GPU ni de déduire la fréquence réelle de présentation sur écran ou sur mobile.

**Problème confirmé.** Le « total » affiché additionne les trois plages de calcul [avant, pendant et après la pression](web/solver.js#L745). Les requêtes sont résolues [avant le rendu](web/solver.js#L663). Elles excluent notamment la scène HDR, le halo, les rayons, la passe finale et les copies d’historique séparées.

- Renommer immédiatement la valeur « Calcul GPU mesuré » puis instrumenter séparément simulation, pression incluse, rendu et post-traitement. Éviter de compter deux fois la pression. Indiquer séparément les copies en Mio et leur fréquence. Afficher « non mesuré » sans `timestamp-query`.
- Relever le délai jusqu’au premier mouvement, le coût de la première activation d’un effet, les intervalles entre images, la latence du pinceau et le temps CPU. Distinguer une toile et les deux côtés du Laboratoire. Exclure les onglets masqués.
- Constituer une référence reproductible par machine. Fixer version, GPU, fréquence écran, taille, DPR, profil, scène, graine et gestes. Faire trois séries de 30 s après 5 s de chauffe et trois démarrages à froid. Relever médiane, 95e centile et part des images au-delà de 33 ms. Ajouter Essaim, Laboratoire et export au sondage ci-dessus.
- **Cibles proposées** sur la machine de référence en Équilibrée à 1280 × 800 et écran ≥ 60 Hz — viser 60 images/s, un 95e centile ≤ 18 ms et moins de 1 % des intervalles au-delà de 33 ms. Reprendre la cible historique de 10 ms GPU seulement une fois le périmètre instrumenté. Publier des résultats distincts pour le GPU intégré et le téléphone.

### 4b · Expériences classées par priorité

Ces pistes sont à mesurer. Garder un changement si son gain dépasse la variabilité des séries et si la qualité, les commandes et les mesures physiques restent stables.

| Expérience | Modification isolée | Validation |
| --- | --- | --- |
| Coût de l’historique | Comparer capture active et suspendue sur la même séquence, puis appliquer le lot 3. | Mesurer mémoire, copies/s et 95e centile en Couleur Ultra. Vérifier la durée de retour réellement offerte. |
| Attente GPU par image | [tick](web/app.js#L2234) attend [la fin de la file](web/solver.js#L982) avant de demander l’image suivante. Comparer à une file bornée à deux images avec freinage si le GPU prend du retard. | Mesurer aussi la latence geste → image. Garder la synchronisation stricte pour les lectures GPU, les pas manuels et l’export. Revenir à une image si la réactivité baisse. |
| Repos et gros dessins | [commitEdit](web/app.js#L1641) sérialise réglages, murs et objets lors du contrôle périodique de [280 ms](web/app.js#L2121). Signaler les modifications au moment de l’édition et regrouper les gestes. | En pause sans action, zéro sérialisation d’édition après stabilisation. Un déplacement continu équivaut à une annulation. Tester 100 modifications et rétablissements. |
| Laboratoire | [Le deuxième solveur](web/app.js#L2122) est créé au premier usage. Inventorier ses ressources après fermeture et comparer conservation, libération différée et recréation. | Faire dix allers-retours. Mesurer mémoire résiduelle et délai de réouverture. Libérer explicitement si le coût le justifie. |
| Soufflerie lente | [Le pas fixe](web/app.js#L2188) exécute au plus un pas de 1/60 s par image avec maquette. Comparer 30, 60 et 120 Hz à vitesse ×1. | Comparer temps simulé et temps réel, fréquence de détachement et traînée à temps simulé égal. Si nécessaire, rattrapage borné avec pas fixe. Signaler le retard si le matériel sature. |

Si les mesures montrent un besoin, proposer un profil **Auto** réversible qui réduit d’abord les effets optiques, puis la résolution de présentation, avec un délai avant remontée. Toujours indiquer la qualité effective. Conserver la grille physique, le pas et les paramètres choisis pour le Laboratoire, la soufflerie et les exports.

## 5 · UX et UI

### Retrouver une scène en quelques secondes

La galerie réunit quatre scènes et cinquante variations réparties en [cinq familles](web/experiments.js#L116). Garder les vignettes. Mettre la recherche et les filtres en tête, puis « Mes créations », les favoris et les récents. Mémoriser le filtre et le défilement. Une recherche sans accents comme « eolienne » doit retrouver « Éolienne Kármán ». Prévoir un état vide avec effacement du filtre.

**Validation** — Ouvrir la galerie au clavier, filtrer, choisir une scène, revenir au même endroit et fermer avec Échap. Le focus revient au déclencheur. Vérifier le dernier champ de sauvegarde avec le clavier virtuel ouvert.

### Savoir ce que l’on modifie

- **Objet sélectionné** — Afficher son nom et ses réglages à proximité de la sélection. Séparer explicitement « ce vortex » et « prochain vortex ». Dans Calques, synchroniser la surbrillance, ajouter nom et verrouillage, préserver les commandes d’inversion et de duplication et intégrer les changements à Annuler.
- **Outil** — Conserver le clic droit et l’appui long existants. Rendre leur accès visible par un petit chevron activable au clavier et au toucher. Réserver trois réglages principaux à la première vue et ranger le reste sous « Avancé ». Pendant le réglage de taille, conserver le cercle d’aperçu.
- **Lecture** — Garder les commandes à position fixe et la réinitialisation orange unique. Clarifier [Zen et plein écran](web/app.js#L1838). Aujourd’hui H masque l’interface et le bouton demande aussi le plein écran. Rendre le raccourci affiché fidèle au clic et laisser une sortie évidente au toucher.
- **Mobile** — À 390 px, les treize commandes du rail et la rangée supérieure occupent beaucoup de place. Tester des zones tactiles de 44 px, un rail défilable qui garde l’outil courant visible et une feuille basse pour les réglages. Préserver la zone de dessin, le mode de couleur et l’état de lecture. Renforcer localement le contraste du titre sur fond clair et respecter la réduction des animations pour les repères.

**Validation** — Poser un vortex, le déplacer sans émettre d’encre, inverser son sens, le verrouiller, sélectionner un jet et annuler. Répéter à la souris, au clavier et au toucher. Comparer les captures sur une scène sombre et une scène claire, en portrait et paysage. Vérifier que le focus reste visible et que les menus ne se chevauchent pas.

## 6 · Deux évolutions à forte valeur

### 6a · Rouvrir sa composition

[Les préréglages](web/settings.js#L432) et [le lien](web/app.js#L2085) reposent sur les réglages. Les éléments et murs sont gérés séparément. Une écriture locale peut échouer silencieusement. Corriger d’abord ce retour utilisateur et avertir avant d’écraser un nom existant.

Ajouter un projet versionné contenant scène, réglages, palette, éléments, murs, graine et ressources importées explicitement choisies. Valider intégralement le fichier avant de remplacer la composition. Ne conserver ni flux caméra ni permissions. Distinguer dans l’interface le lien de réglages, le projet éditable et une éventuelle sauvegarde future de l’état GPU exact.

**Test** — Exporter une scène avec deux vortex, un jet, un mur et une image. Réimporter dans un profil vierge et comparer la composition. Un fichier invalide, une ressource absente ou un stockage plein doit produire un message exploitable et laisser le travail courant intact.

### 6b · « Comparer ma scène » dans le Laboratoire

C’est l’évolution que je prioriserais après la fiabilisation. Dupliquer la composition dans le Laboratoire, lier graine, temps et gestes, puis faire varier un seul paramètre. Exemple pédagogique proposé, Euler à gauche et MacCormack à droite avec un trait identique. Afficher le paramètre qui diffère, permettre de permuter A et B puis d’adopter la variante choisie en une action annulable.

**Test** — À réglages identiques, les deux côtés reçoivent la même série d’entrées et avancent du même nombre de pas. Sur le même matériel, contrôler l’écart d’image avec une tolérance documentée. Désactiver ou signaler les entrées non reproductibles. Quitter sans appliquer doit conserver l’original.

## 7 · Étalonner les solveurs contre une référence

[PhysStudio](https://github.com/zju3dv/PhysStudio) sert ici d’étalon hors ligne. Il ne devient pas une dépendance : ni code ni ressources de ce dépôt n’entrent dans Sillage.

- **Ce que c’est.** Des solveurs Warp/CUDA de publications récentes, sous licence Apache-2.0. Révision 70338d9 du 16 décembre 2026.
- **Où il tourne.** L’environnement `physstudio-bh` est installé dans WSL2 sur le PC Windows.
- **Pourquoi une adaptation.** Ses scènes sont en 3D et Sillage est en 2D. On compare donc des lois et des ordres de grandeur, pas des images.

### 7a · Lois de comportement MPM

[mpm.js](web/mpm.js) applique quatre lois :

- l’eau, par l’équation de Tait ;
- la gelée, néo-hookéenne et corotationnelle ;
- le sable, par Drucker-Prager ;
- la neige, par le modèle de Stomakhin, avec écrêtage θc/θs et durcissement.

Les modules `snowy_gs/mpm.py`, `water_sand`, `implicit_mixture` et `magnetic_mpm` implémentent les mêmes modèles.

**Test** — Extraire une table d’entrées `F` et `Jp` (compression, cisaillement, traction, cas proches de la singularité). Passer cette table dans la projection plastique WGSL, en compute WebGPU sans fenêtre, puis dans la fonction Python ou Warp correspondante, restreinte à 2×2. Comparer Σ projeté, `Jp` et la contrainte. Tolérance : relative 1e-4 en f32, sur les cas non dégénérés.

### 7b · Scènes analytiques avant les scènes spectaculaires

- **Effondrement d’un barrage d’eau.** Comparer la position du front au cours du temps à la courbe de Martin et Moyce. Comparer aussi à une simulation de référence de même rapport hauteur/largeur.
- **Tas de sable.** Comparer l’angle de repos obtenu à l’angle de frottement réglé.
- **Ferrofluide (mode 15).** Comparer l’espacement des pics à la longueur d’onde de Rosensweig, λ = 2π·√(σ/(ρg)). Utiliser `magnetic_mpm` comme référence qualitative.

### 7c · Livraison

Enregistrer pour chaque loi trois éléments : le script de comparaison, la révision PhysStudio et l’écart obtenu. Les ranger dans `tests/` et `.runtime/physstudio/`.

Corriger uniquement les écarts qui changent le comportement visible. Ne pas viser l’exactitude au détriment du budget GPU de la §6.2 de [ROADMAP.md](ROADMAP.md).

## Livraison et garde-fous

- Partir de `node serve.mjs` à la racine. Si un nouveau module web est créé, vérifier la liste des fichiers servis dans [serve.mjs](serve.mjs#L3), la distribution statique et l’intégration native.
- Versionner dans `tests/` les scénarios minimaux de démarrage, d’unicité des identifiants, de caméra factice, de soufflerie, de clavier et de géométrie des menus. Les scripts locaux de `.runtime/` sont ignorés par Git. Vérifier leurs sélecteurs, notamment le bouton unique `#resetAllButton`.
- Pour chaque lot, joindre la révision, le protocole, les résultats, les captures pertinentes et une procédure de retour arrière. Séparer tests automatisés, rendu WebGPU observé et validation sur matériel réel.
- Avant diffusion, vérifier Chrome, l’aperçu T3 concerné, la coque native Windows et un téléphone WebGPU. Ajouter un GPU intégré et macOS selon disponibilité. Tester aussi le refus d’accès caméra, la perte du périphérique, le partage de réglages, la projection et un export. Signaler les environnements encore à couvrir.

**Premier jalon utilisable** — Une ouverture fiable, quatre interactions réparées et couvertes par des tests, un retour arrière honnête et une mesure GPU correctement nommée. Évaluer alors les performances avant d’engager les changements de file GPU ou de qualité automatique.

## Suivi d’exécution — lot 4b (Opus)

Mesures sur la machine de développement (GPU NVIDIA, écran 165 Hz). Les tests sont dans `tests/run.mjs`.

| Expérience | Décision | Preuve |
| --- | --- | --- |
| Coût de l’historique | Le budget dépend du profil : Éco 48 Mio, Équilibrée 160 Mio, Ultra 320 Mio. Il est divisé par deux sur un téléphone ou une machine de 4 Go ou moins. | `retour` : Ultra 314,6 Mio pour 15 copies, soit environ 0,5 s. Éco 46,9 Mio pour 16 copies. |
| Attente GPU par image | Pas de changement. Toutes les scènes plafonnent à environ 165 images/s, limitées par la synchronisation verticale, avec 1 à 1,5 ms de GPU même en Ultra 2560 × 1440. Le gain d’une file à deux images ne peut pas être mesuré ici. | `node tests/bench.mjs` : Silk 0,93 ms, Turbine 1,36 ms, gelée MPM 1,54 ms. À refaire sur un GPU intégré. |
| Repos et gros dessins | `commitEdit` ne sérialise plus pendant un geste en cours. La comparaison ne se fait qu’après la fin du geste ou si le numéro des murs a changé. | Scénarios `retour` et `projet`. |
| Laboratoire | La seconde vue libère son périphérique GPU 20 s après la sortie du Labo. Un aller-retour plus rapide la réutilise. | `labo_memoire` : première ouverture 108 ms, réouverture après libération 55 ms, sans erreur. |
| Soufflerie lente | Rattrapage borné à trois pas de 1/60 s par image, avec une dette plafonnée à 4/60 s. Les pas silencieux ne dessinent pas et ne rejouent pas le pinceau. Le panneau aéro signale quand l’affichage ne suit plus. | `soufflerie_lente` : à 30 Hz, 0,99 × le temps réel sans avertissement. À 15 Hz, 0,56 × le temps réel avec l’avertissement. |

Profil **Auto** : non engagé. Aucune mesure ne montre de besoin sur cette machine. À réévaluer avec des mesures sur un GPU intégré et sur un téléphone.

## Suivi d’exécution — lots 1 à 3, 5 et 6 (Opus)

- **Lots 1 et 2** — Les sorties sont couvertes par des tests :
  - Coulée en panne (`coulee_en_panne`) ;
  - perte du périphérique sans rechargement en boucle (`perte_gpu`) ;
  - refus de la caméra et réponse tardive après annulation (`camera_refus`) ;
  - préférence des mesures aéro conservée après rechargement (`soufflerie`) ;
  - unicité des identifiants du DOM (`demarrage`).
- **Lot 3** — Un pas en arrière restaure exactement l’état d’avant le pas : énergie identique au bit près (`retour`).
- **Lot 5** :
  - galerie : onglet « Mes créations » avec vignette capturée à l’enregistrement, recherche et suppression ; Échap ferme la galerie et rend le focus au bouton (`creations`) ;
  - outils : le coin marqué d’un bouton d’outil ouvre ses réglages, au toucher comme à la souris (`coin_outil`) ;
  - Calques : survoler une ligne éclaire l’élément sur la toile, et inversement (`calques`).
- **Lot 6a** — Les murs et les éléments mal formés sont refusés avec un message. Avant, un mur invalide arrêtait le moteur. La photo fait l’aller-retour dans le projet (`projet`).
- **Lot 6b** :
  - à réglages identiques, les deux vues donnent le même champ, avec un écart mesuré nul et une tolérance documentée de 1e-4 (`comparer_identique`) ;
  - la caméra, la photo et le logo ou le modèle 3D de l’essaim n’alimentent que la vue A ; le Labo le signale (`labo_avertissement`).
- **Reste à valider sur du matériel réel** : téléphone WebGPU, aperçu T3, coque native Windows, GPU intégré et macOS. Il faut aussi faire la série de référence du lot 4a sur ces machines : trois séries de 30 s, médiane et 95e centile.

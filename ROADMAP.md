# Sillage · Feuille de route

## Premier lot créatif

Le mode Liquide propose un film mince réglable en nanomètres et en intensité. La couleur dépend de la densité et de la pente locale de la surface. Les braises utilisent la vitesse des traceurs, une fusion additive et la chaîne de bloom existante.

**H** ouvre et ferme Zen. Sous **Effets → Sunrays**, choisir **Placer le soleil sur la scène**, puis faire glisser la source. Sous **Scène**, **Surprends-moi** combine une variation avec une phase de palette et une intensité de tourbillons. **Réglages → Lien** encode les réglages et la scène dans le fragment de l’adresse. Pour ouvrir un lien localhost sur une autre machine, il faut y servir Sillage à la même adresse. **REC** enregistre les surfaces WebGPU sans les menus. Le second clic télécharge la vidéo au format choisi par MediaRecorder. Le débit d’images dépend du rendu et de l’encodeur.

## Second lot créatif (livré)

| Lot | Livré | Vérification |
| --- | --- | --- |
| Gestes | Les contacts fixes sont remplacés par un buffer de 256 traits (`web/strokes.js`, binding 8). Geste principal, quatre doigts, salves, copies symétriques, dents du peigne et éléments persistants y partagent un même format. | `qa.mjs pixels` et `test` inchangés : remise à zéro et pause identiques au pixel près. |
| Outils de dessin | Symétries miroir, radiales × 3, 4, 6, 8 et kaléidoscope × 12, avec rotation des vecteurs de vitesse et inversion du sens de rotation dans les copies miroir. Peigne d’ebru de 2 à 16 dents. Pression du stylet (largeur et charge) et inclinaison (teinte, tourbillon). Vortex, trou noir, jet et source persistants : ils relaxent le flux local vers leur propre champ cible, ce qui les borne quelle que soit leur durée. Le trou noir garde sa rotation et absorbe l’encre, une attraction radiale pure étant annulée par la projection. | `studio-check.mjs` : 6 s d’éléments simultanés, énergie bornée. Placement à la souris dans `studio-ui.mjs`. |
| Studio VJ | Fichier audio ou micro : les basses gonflent les tourbillons et le halo, les médiums le débit, les aigus la phase de palette. Les attaques de basse déclenchent des salves. Les prises enregistrent chaque pas de temps, les gestes, la symétrie, l’outil, les éléments et la modulation audio. Elles repartent d’une scène réinitialisée et s’exportent en JSON. | Deux rejeux d’une même séquence donnent une différence de 0 pixel. |
| Couleur transportée | Texture couleur dédiée en absorbance de Beer-Lambert. Les pigments s’additionnent donc en mélange soustractif : jaune et cyan donnent du vert. Une photo déposée sur la toile ou chargée est convertie en absorbance, transportée par MacCormack limité et réfractée canal par canal par la couche d’encre. La vue Aquarelle traite l’encre comme de l’eau. Le papier sec fige le pigment, la granulation suit le grain du papier et un liseré marque le bord des lavis qui sèchent. | Photo : remise à zéro et pause à 0 pixel d’écart. Aquarelle : 0 pixel modifié une fois le lavis sec. |
| Rendu avancé | Courbe AgX filmique avec le réglage « punchy », sortie HDR étendue (`rgba16float`, `toneMapping: extended`) et aberration chromatique pilotée par la vorticité. | Les deux courbes et l’aberration produisent des images distinctes sans erreur de validation. |
| Expérimental | Flot optique de Lucas-Kanade (fenêtre 5 × 5) entre deux images miroir de la webcam, en cellules de référence par seconde. Il entraîne le fluide et dépose de l’encre là où l’image bouge. | Une mire qui se déplace vers la droite pousse la vitesse vers la droite. |

### Fenêtre native

Native Shell 0.7.2 expose `<Window>` dans `nsh/desktop`. La fenêtre native masque désormais la barre de titre du système et dessine la sienne avec `TitleBar`. Celle-ci déplace la fenêtre et laisse la place aux boutons du système. Il faut accorder `capabilities.windows` dans `native/nsh.json`. L’attribut `transparent` existe pour la fenêtre, mais le composant `WebView` n’expose ni couleur de fond ni gestion des autorisations. La surface WebView2 reste donc opaque et la transparence de bureau n’est pas réalisable avec cette version. Le micro et la caméra passent par l’invite d’autorisation standard de WebView2. Cette invite n’a pas été testée.

### Spécificités Windows et macOS

| Fonction | Windows | macOS | Vérification |
| --- | --- | --- | --- |
| Son du système | **Son du système** capte ce que joue l’ordinateur par `getDisplayMedia` avec `systemAudio: "include"`. Chromium et WebView2 utilisent la boucle WASAPI. L’utilisateur coche « Partager l’audio du système ». | Même bouton. Sur macOS 14.2+, Chromium passe par ScreenCaptureKit. Dans WKWebView, l’audio de l’écran n’est pas garanti et le bouton affiche alors une erreur. | Bouton et badge présents dans WebView2. La capture réelle demande un clic et une sélection de l’utilisateur. Elle n’a pas été automatisée. |
| Vidéo matérielle | **REC** choisit d’abord H.264 High en MP4 (Media Foundation), avec un débit de 8 à 80 Mb/s selon la surface. | Même ordre de préférence : VideoToolbox encode le H.264. | WebView2 : `video/mp4;codecs=avc1.640033` accepté. WebCodecs confirme un encodeur matériel H.264 High 1080p60. |
| Stylet | Bout gomme Windows Ink (`button 5` / `buttons 32`) : il efface l’encre et calme le flux (trait de type 5 dans `fluid.wgsl`). Sur les murs, il efface les obstacles. Le bouton latéral inverse le sens du tourbillon. | Même code pour les tablettes qui exposent la gomme. | `studio-check.mjs` : un passage de gomme modifie environ 36 000 pixels et baisse la luminance. |
| Trackpad | Le pincement arrive en Ctrl + molette et règle la taille du pinceau de 1 à 12. | `gesturestart`/`gesturechange` règlent la taille du pinceau. La force du clic Force Touch charge l’encre comme une pression. Un retour haptique marque le clic appuyé. | Windows : code des évènements relu, sans test au trackpad. macOS : non testé. |
| Matériau de la barre de titre | **Matériau Mica de la barre de titre** (Réglages → Fenêtre ou menu Fenêtre) passe `backdrop: "window"` à la fenêtre. La barre de titre devient alors translucide. | Le même réglage donne la vibrance. | Bascule par le pont natif dans la fenêtre GPUI, capture d’écran vérifiée. |
| Partage d’image | Pas de feuille de partage dans nsh 0.7.2 sous Windows. Il reste **Copier l’image**. | **Partager l’image (AirDrop…)** écrit le PNG dans `${dataDir}` (`capabilities.fs`), puis ouvre `Share.show`. | macOS : non testé, faute de Mac. Le bouton reste masqué ailleurs. |

Le menu natif gagne aussi un menu **Fichier** : PNG (Ctrl/⌘ S), copie (Ctrl/⌘ ⇧ C), partage sur macOS (⌘ ⇧ S) et enregistrement vidéo (Ctrl/⌘ ⇧ R).

## Interface compacte et moniteurs (livré)

| Lot | Livré | Vérification |
| --- | --- | --- |
| Icônes | Jeu d’icônes SVG en ligne (`<symbol>` dans `index.html`). Laboratoire, Réglages, REC, PNG, pas à pas, recommencer et pause deviennent des boutons carrés à infobulle. Les onglets des réglages n’affichent que leur icône, sauf l’onglet actif. Les tuiles d’outils, les boutons du son et des prises, et le pied du panneau reçoivent aussi des icônes. | `studio-ui.mjs`, `qa.mjs mobile` : aucun débordement à 390 px. |
| Barre d’outils | Dock vertical sur la toile : pinceau, peigne, vortex, trou noir, jet, source, mur et gomme. Il propose aussi un menu de symétrie avec un badge (×3, ×6…), un réglage de taille, la couleur du pigment, la teinte cyclique et l’annulation du dernier élément. Les boutons partagent `data-tool` avec le panneau, qui reste synchronisé. | Choisir ×6 dans le menu change la symétrie du panneau et le badge du dock. |
| Fenêtre caméra | L’image 320 × 200 que lit le flot optique s’affiche en miroir dans une carte au-dessus des commandes. La carte se décale quand les réglages sont ouverts. | Chrome avec caméra simulée : la mire s’affiche et le flux pousse le fluide. |
| Spectre audio | 40 bandes logarithmiques de 40 Hz à 16 kHz avec crêtes retombantes. Les basses sont chaudes, les médiums cyan, les aigus roses. La FFT passe à 4096 points, soit 11 Hz par case. | Accord synthétique de test : basses, médiums et aigus apparaissent séparément. |
| Bain moussant | Mode de traceurs 4 : grains passifs posés sur une grille régulière, sans fin de vie, en mélange additif, colorés du violet au bleu azur puis au blanc selon la vitesse. Le buffer passe de 200 000 à 1 048 576 traceurs seulement à la demande. La variation **Bain moussant** l’associe à la vue Fumée et à une encre atténuée. | 1 048 576 grains à 165 i/s sur RTX. Les tests `pixels`, `studio-check` et `neon-regression` passent. |

## Organisation, raccourcis et HUD caméra (livré)

| Lot | Livré | Vérification |
| --- | --- | --- |
| HUD caméra | `web/camera-hud.js` analyse sur le CPU l’image 320 × 200 envoyée au solveur : Lucas–Kanade sur une image grise de 80 × 50, regroupé en 16 × 10 cellules. La divergence de ce champ tient lieu de pression. Les cellules en mouvement sont regroupées en formes, les quatre plus grandes encadrées et annotées. Il y a cinq couches commutables (Vecteurs, Pression, Formes, Fluide, HUD), mémorisées par navigateur. La fenêtre s’agrandit à 460 px. | Chrome avec caméra simulée : la mire en mouvement produit des vecteurs, une forme F1 et des cellules rouges et bleues, à 129 analyses/s. |
| Raccourcis | Une seule table sert le clavier et l’aide. Les actions qu’un accélérateur natif et la WebView reçoivent toutes deux ne s’exécutent qu’une fois en 250 ms. Les chiffres sont lus par touche physique (AZERTY sans Maj), et AltGr n’est pas pris pour Ctrl. Ctrl/⌘ + R ne recommence la scène que dans la fenêtre native : dans le navigateur, il recharge la page. | Frappes CDP : Espace, 1 à 8, [, ], Y, Ctrl + virgule, Ctrl + E, ?, H. Frappes Windows réelles dans la fenêtre native : Ctrl + P ne bascule qu’une fois, et H, Ctrl + virgule et Ctrl + E répondent après un clic dans la toile. |
| Plein écran natif | `setMode("fullScreen")` de nsh 0.7.2 reste sans effet sur l’hôte GPUI Windows. Le menu Fenêtre utilise donc le rôle système `toggleFullScreen` (F11, ⌃⌘F sur macOS). Dans la fenêtre native, la page laisse F11 à ce menu. | F11 réel : 1248 × 808 passe à 3440 × 1419, puis revient. La case « Plein écran » des réglages et la touche F restent inopérantes sous Windows. |
| Exporter | Un menu remplace REC et PNG. Il regroupe l’image (PNG, copie, partage, fond transparent), la vidéo (qualité ×0,55, ×1 ou ×2 du débit, 30 ou 60 i/s, codec détecté) et le partage (lien, prise JSON). Une pastille REC affiche la durée. | `qa.mjs pixels`, `studio-check`, `studio-ui` et `neon-regression` passent. |
| Réglages repliables | Chaque groupe devient un dossier repliable, dont l’état est mémorisé. Les curseurs tiennent sur une ligne (nom, piste remplie, valeur) et les cases sont des interrupteurs. Les réglages épars sont regroupés : Palette, Fond, Grains, Solveur, Appareil, Préréglages. | 22 dossiers. Aucun débordement à 390 px. |

## Réglages machine à gauche, inspecteur créatif à droite (livré)

| Lot | Livré | Vérification |
| --- | --- | --- |
| Calcul | La section Calcul entière quitte l’inspecteur et devient le menu du compteur d’IPS (mêmes contrôles, mêmes identifiants), avec le GPU, les IPS et le temps GPU en tête. | Capture : précision, solveur, mémoire de pression, projection, vecteurs, tailles et temps GPU. `qa pixels`, `neon-regression` passent. |
| Profil | Liste déroulante Éco, Équilibrée, Ultra à droite du compteur, avec la taille du pigment et les itérations de chaque profil. Masquée sous 480 px, où le menu Calcul la remplace. | Capture du menu ouvert, profil actif surligné. |
| Appareil | Icône à droite du profil : matériel, écran, vidéo, fenêtre native et verre liquide. | Capture du menu. |
| Effets | Le bouton Rendu de l’inspecteur devient Effets (icône étincelle, G) et n’a plus qu’un onglet. Menu natif : Effets, Calcul et performances…, Appareil et interface…. | CDP : panneau « Effets », onglet `effects` seul ; réglages créatifs inchangés. `nsh build` réussi. |

### Suite : un seul inspecteur, entrées à gauche (livré)

| Lot | Livré | Vérification |
| --- | --- | --- |
| Effets | Effets devient le dernier onglet des réglages créatifs ; le bouton étincelle disparaît, il ne reste que Réglages à droite. G ouvre l’onglet Effets, ou ferme le panneau s’il y est déjà. | CDP : onglets color, fluid, aero, studio, tracers, effects ; G ouvre puis ferme. |
| Vecteurs | « Afficher les vecteurs » quitte le menu Calcul, doublon du bouton flèches. La case reste masquée dans le DOM pour la synchronisation des réglages. | CDP : interrupteur invisible, bouton flèches inchangé. |
| Son et caméra | Icône à droite d’Appareil, menu latéral « Entrées » avec bascule Son / Caméra (mêmes contrôles, mêmes identifiants). M l’ouvre ; menu natif « Son et caméra… ». | Captures bureau et 390 px : menu de 360 px, pas de défilement horizontal. QA pixels, studio, interface, régressions et pont : OK ; build nsh OK. |

## Retour arrière, visualisation et outil toujours visibles (livré)

| Lot | Livré | Vérification |
| --- | --- | --- |
| Retour arrière | `solver.snapshot()` copie l’encre, la couleur, la vitesse et la pression dans des textures GPU (anneau dans 160 Mo, 4 à 90 entrées selon la résolution), toutes les 1/30 s et avant chaque pas manuel. `solver.stepBack()` les remet en place avec l’horloge du solveur. Boutons Reculer et Avancer toujours visibles, touches ← et →, menu natif. | Captures CDP : 6 pas en avant puis 6 en arrière, écart moyen 0,0 avec l’image de départ (14,7 après les pas en avant). |
| Barre du haut | Préréglages sous le logo, bouton Visualisation (mode courant, menu des vues) à gauche de Laboratoire, pastille de profil cliquable qui fait tourner Éco → Équilibrée → Ultra. | CDP : libellé juste pour Encre sur papier, Éclaboussures, Soufflerie, Soie ; profil Ultra puis retour. Mobile 390 px sans débordement. |
| Dock | Pastille de l’outil actif et de la symétrie à droite du dock ; le bouton Annuler du dock est retiré (il est dans la barre du bas). | Captures bureau et mobile. |
| Curseurs du menu d’élément | Leur remplissage suit la valeur (il restait à 50 % par défaut). | `--p` = 65,5 % pour une taille de 5 sur 1,2–7. |

## Barre de lecture, historique, compteur IPS et choc des vagues (livré)

| Lot | Livré | Vérification |
| --- | --- | --- |
| Choc des vagues | Nouvelle variation : à intervalle de 3,4 à 4,6 s, deux fronts de cinq jets courts partent des bords opposés et se percutent au centre. Chaque côté garde sa couleur : la teinte du contact (`hue`, nouveau champ facultatif transmis par `strokes.js` et enregistré par le studio) est calculée contre l’horloge du cycle d’encre. Vue Couleur, palette Houles, `colourPersistence: 1` pour que la couleur s’estompe avec l’encre. | Série de captures sur 20 s à 165 IPS : choc au centre, puis retour au noir entre deux houles. Vignette rendue au moment du choc. |
| Barre du bas | Au centre : Annuler, Rétablir, Recommencer, Lecture (vert), Pause (rouge), vitesse du temps (×¼ à ×2, aimantée sur ×½, ×1, ×2), flèches de direction, Brasser, Réinitialiser…. Le titre de la scène se tronque pour laisser la place à la barre ; sous 1 000 px, la barre passe sur sa propre ligne. | CDP : pause → `#pause` rouge, lecture → `#play` vert ; vitesse ×0,5 → ×1 → ×2 ; flèches ON/OFF. Captures à 1 384, 1 584 et 390 px. |
| Historique | Annuler et Rétablir couvrent les réglages, les éléments posés et les murs. L’état est échantillonné ; un réglage stable 0,4 s devient une étape, même fenêtre masquée. L’outil, la vitesse, les flèches et la qualité en sont exclus. Changer de scène ou de variation vide l’historique. Suppr et Retour arrière retirent l’élément choisi. | CDP : tourbillons 40 → 16, Annuler → 40, Rétablir → 16. Tout effacer, Annuler → l’élément revient. |
| Compteur IPS | Le compteur ouvre un menu Rendu et calcul : profils, grille, pression, itérations, transport de la vitesse et temps GPU, reliés aux réglages du panneau. « EN DIRECT » n’est plus affiché (le texte reste pour les lecteurs d’écran). | CDP : profil Éco puis Équilibrée, grille 128 puis 320 via le menu. |
| Exporter | Une icône seule en haut à droite ; le menu s’ouvre en dessous. | Position du menu sous le bouton, dans la fenêtre. |
| Éléments | Le panneau Studio compte les éléments posés et nomme clairement ses boutons : Supprimer le dernier posé, Supprimer tous les éléments. | Capture du panneau. |
| Natif | Menu Édition (Annuler, Rétablir, Supprimer l’élément choisi) ; Atelier gagne Ralentir, Accélérer, Flèches de direction et Rendu et performances. Ctrl/⌘ + Z reste à la page pour ne pas voler l’annulation des champs texte. | `nsh build` réussi. `qa pixels`, `studio-check`, `studio-ui`, `neon-regression` et `bridge-check` passent. |

## Préréglages illustrés, laboratoire on/off, menu des éléments (livré)

| Lot | Livré | Vérification |
| --- | --- | --- |
| Préréglages | Le bouton Préréglages (P) se place à gauche de Laboratoire. Il ouvre une galerie : 4 scènes et 10 variations avec vignettes WebP rendues par le moteur (`web/presets/`, servies par une route stricte `/presets/<nom>.webp`). Nouvelles variations : Bombe de bain (palette des bombes de bain, un million de grains), Éclaboussures (départ noir `initial: 2` et volée de 14 éclaboussures relancée à chaque redémarrage), Coulée de lave, Aurore. | Galerie à 1424 px et 390 px. Les vignettes s’affichent. Aucun débordement. |
| Laboratoire | Voyant ON/OFF, interrupteur et liste groupée, bandeau « Laboratoire · phénomène · Quitter ». Le dernier phénomène est mémorisé. | Activer, Quitter : retour à la scène, OFF. `neon-regression` passe. |
| Éléments | Avec n’importe quel outil, un clic sur l’icône sélectionne l’élément au lieu d’en créer un. Il s’ouvre un menu contextuel (taille, force, direction, couleur, inverser, dupliquer, supprimer), aussi au clic droit. Glisser déplace, les flèches décalent. | CDP : trou noir posé, puis clic au pinceau : 1 élément, menu ouvert. Glisser, dupliquer, supprimer et clic droit fonctionnent. |
| Soufflerie | Les vignettes des maquettes sont dessinées à partir des profils du solide : métal brossé, liseré, route et lignes de courant. Elles remplacent les icônes au trait dans le panneau, le cadre de la maquette et le bandeau des mesures. | Capture du panneau. |
| Lecture | Recommencer, Pause et Réinitialiser… sont centrés en bas. Le menu natif Atelier gagne Préréglages… et Laboratoire comparatif…. | `nsh build` réussi. `studio-check`, `studio-ui`, `qa pixels`, `neon-regression` et `bridge-check` passent. |

## Outils déplaçables, panneaux séparés, soufflerie automobile et aéronautique, verre liquide (livré)

| Lot | Livré | Vérification |
| --- | --- | --- |
| Éléments reconnaissables | Chaque vortex, trou noir, jet ou source porte sur la toile une pastille avec l’icône de son outil et son nom. Il montre aussi son cercle d’influence (pointillés tournants, sens inversé visible) et une flèche de direction. Survol et sélection les mettent en relief. | `studio-ui` : 3 éléments posés, marques présentes. |
| Outil Déplacer (V) | Il vient en tête de la barre d’outils, comme la flèche de Photoshop. On glisse un élément, la maquette ou le soleil. La poignée ronde règle le rayon et la direction, la poignée carrée la taille de la maquette. Flèches (Maj : ×5), Suppr, Échap, double-clic pour inverser un vortex. Une maquette de sol lâchée près du sol s’y recolle. | Glisser, poignées et flèches vérifiés au CDP. La boîte de la maquette coïncide avec la silhouette rendue. |
| Panneaux séparés | Trois boutons et trois panneaux : Réglages créatifs, Rendu et calcul (Effets, Calcul, Appareil), Caméra et son (Son, Caméra). Chaque panneau retient son dernier onglet. Un onglet d’un autre panneau ouvert par raccourci ou par script entraîne son panneau. Menu natif Atelier : Réglages créatifs, Rendu et calcul, Caméra et son, Outil Déplacer, Réinitialiser… | `nsh build` réussi. Toutes les actions du menu natif existent dans `runAction`. |
| Réinitialiser | Un menu à trois niveaux : tout remettre par défaut, réglages seulement, recommencer la simulation. | Camion et outil Déplacer, puis « Tout » : retour à Soie irisée, pinceau, bandeau masqué, deux clés locales restantes, aucune erreur. |
| Soufflerie | Onze maquettes rastérisées en SDF exact (Canvas 2D, puis EDT) : berline, sportive, camion, corps d’Ahmed, avion de ligne, fusée, immeubles, en plus du cylindre, de l’aile et du texte. Les véhicules sont posés à leur garde au sol, en fraction de hauteur : berline 0,10, sportive 0,08, camion 0,10, Ahmed 0,17. En soufflerie, la vue garde le sol et recadre le haut. Le bandeau affiche Re, Cx, Cz, St et la courbe de Cz. Les efforts sont intégrés face par face sur la pression de la projection, avec P/ρ = p·h/dt. | Pas fixe de 1/60 s : à 165 Hz, le transport semi-lagrangien diffusait assez pour éteindre l’allée de Kármán. Avec `dt = 1/160`, $v_y$ retombait de ±5 à 0. Cylindre Re 150 en direct : Cx 1,43, St 0,18. Aile à 12° : Cz +0,63. Avion de ligne : Cx 0,18. Strouhal robuste aux pics isolés : médiane sur 3 échantillons et amplitude prise entre les déciles. |
| Verre liquide | Flou de 18 px, saturation ×1,8, dégradé spéculaire et liseré intérieur sur la barre, le dock, les menus, les panneaux et le bandeau. Un seul filtre par surface. On peut le couper (Appareil → Interface), et il est coupé par défaut avec `prefers-reduced-transparency`. | Soufflerie avec panneau ouvert : 165 i/s, p99 = 12 ms par image, aucune image au-delà de 50 ms. |

Limites :
- Les coefficients sont des coefficients de pression en 2D, sans frottement visqueux.
- La portance des véhicules au sol est fortement surestimée, puisque l’air ne peut pas passer sur les côtés des roues (berline : Cz ≈ +3).
- Cz n’est pas affiché pour une maquette posée sur le sol.
- En portrait, le recadrage horizontal coupe les maquettes longues.
- Non vérifié sur macOS et Linux.

## Lot réservé à neon · Obstacles solides et soufflerie (livré)

1. **Référence sans obstacle et instrumentation GPU** — Instrumentation matérielle WebGPU `timestamp-query` (calcul, pression, total) et lecture des champs (`solver.inspect()`) sur pas fixe `dt = 1/60 s` :
   - Boîte fermée (scène 0, Jacobi 20 passes, pression persistante) : `128×80` → `div_RMS = 0,106`, `u_n paroi = 0`, `0,13 ms` GPU ; `320×200` → `div_RMS = 0,196`, `u_n paroi = 0`, `0,15 ms` GPU.
   - Non-régression vérifiée sur les 16 expériences existantes (`stability`, `heat`, `diffusion`, `residual`, `pressure`, `resolution`, `pixels`, `mobile`).
2. **Faces solides sur la grille MAC et confinement** — Champ SDF + normales sortantes (`web/obstacles.js`) intégré de façon cohérente dans la divergence, les conductances de faces du système de pression, la projection, l’advection, la viscosité (no-slip par réflexion fantôme), le confinement des tourbillons, le pigment, les sunrays (ombres portées) et les 200k traceurs (`web/particles.js`).
   - Vérification sur cylindre, profil d’aile NACA 2415, texte (`SILLAGE`) et murs dessinés en direct (en pause et en mouvement) : `max |u_n|` sur faces solides = **0**, pigment intérieur = **0**, traceurs intérieurs = **0 / 20 000**.
3. **Soufflerie et détachement alterné de von Kármán** — Entrée prescrite à gauche ($U_{\text{in}} = 70\text{ c/s} = 0{,}35\,H/\text{s}$), parois haute/basse glissantes, sortie ouverte à droite (pression Dirichlet $p = 0$), viscosité cinématique explicite ($\nu = 2{,}917 \times 10^{-4}\,H^2/\text{s}$), cylindre de diamètre $D = 0{,}125\,H$ (blocage $12{,}5\,\%$, $Re = U D / \nu = 150$, référence Williamson $St(150) \approx 0{,}1838$) :
   - `128×80` ($10$ cellules/$D$) : $v_y \in [-43{,}5 ; +45{,}2]$, $f = 0{,}480\text{ Hz}$, **$St = 0{,}1714$** (DFT) / `0,1707` (zéros), erreur de bilan de flux `0,040 %`.
   - `320×200` ($25$ cellules/$D$) : $v_y \in [-45{,}3 ; +44{,}6]$, $f = 0{,}510\text{ Hz}$, **$St = 0{,}1821$** (DFT) / `0,1797` (zéros), erreur de bilan de flux `0,039 %`.
   - `512×320` ($40$ cellules/$D$) : $v_y \in [-46{,}3 ; +46{,}0]$, $f = 0{,}515\text{ Hz}$, **$St = 0{,}1839$** (DFT) / `0,1818` (zéros), erreur de bilan de flux `0,031 %`.
4. **Solveurs de pression (`f32`) et dissipation du transport de vitesse** (`web/pressure.js`, `web/fluid.wgsl`) :
   - Pression en soufflerie (`320×200` / `512×320`, cylindre, pression persistante) :
     - **Jacobi (20 passes)** : `div_RMS = 0,0689 / 0,0802`, erreur de flux `15,3 % / 10,1 %`, `0,06–0,07 ms`.
     - **Jacobi (60 passes)** : `div_RMS = 0,0363 / 0,0437`, erreur de flux `4,4 % / 14,2 %`, `0,13–0,18 ms`.
     - **Red-Black SOR (20 passes, $\omega = 1{,}82$)** : `div_RMS = 0,110 / 0,0680`, erreur de flux `3,9 % / 0,81 %`, `0,08–0,12 ms`.
     - **Multigrille Galerkin variationnel ($A_c = P^T A_f P$, niveau grossier en mémoire partagée workgroup)** : 1 cycle F à chaud (`retention = 1`) → `div_RMS = 0,0222`, erreur de flux **`0,045 %`**, **`0,28 ms`** GPU sur `320×200` ; 2 cycles F → `div_RMS = 0,0217 / 0,0215` (plancher `float16`), erreur de flux **`0,036 % / 0,038 %`**.
   - Transport de vitesse à solveur de pression fixé (Multigrille, `320×200`, $Re = 150$, 540 pas) :
     - **Euler** : $v_{y,\text{RMS}} = 11{,}01$, $\omega_{\text{RMS}} = 2{,}26$, $St = 0{,}1643$.
     - **RK2** : $v_{y,\text{RMS}} = 8{,}09$, $\omega_{\text{RMS}} = 1{,}57$, $St = 0{,}1625$.
     - **MacCormack limité** : $v_{y,\text{RMS}} = 16{,}65$ (`+51 %` vs Euler), $\omega_{\text{RMS}} = 3{,}45$ (`+53 %`), $St = 0{,}1696$.
5. **Scène Soufflerie, géométries interactives et laboratoire avant/après** — Nouvelle scène **Soufflerie**, outils **Fluide / Mur / Gomme** + effacement des murs, obstacles **Cylindre**, **Profil d’aile NACA 2415** (incidence réglable) et **Texte** éditable (EDT 2D exact), lecture du nombre de Reynolds et du temps GPU, et quatre expériences comparatives synchronisées (**Allée de von Kármán**, **Profil d’aile NACA**, **Solveur de pression**, **Transport de vitesse**).


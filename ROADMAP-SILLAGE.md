# Sillage · De la scène à la séquence

Plan proposé le 20 décembre 2026 à partir de `1eb7be0` · WebGPU dans le navigateur et dans Native Shell / GPUI.

**Objectif de la prochaine version** — Partir de « Panache de fumée », déplacer la lumière, essayer trois interprétations, garder un instant, animer la lumière sur six secondes, exporter, puis rouvrir le projet le lendemain pour modifier la deuxième seconde. Ce parcours doit rester possible au clavier et à la souris. Sur téléphone, privilégier la création et la lecture, puis valider le montage selon l’espace disponible.

**Priorité immédiate** — Préserver ce que l’on crée. Le moteur produit déjà des images riches. Les premiers investissements portent sur les sources, la fidélité des réglages, le temps de simulation et le rendu des détails. La qualité d’une version se juge aussi au fichier rouvert et à la vidéo décodée.

[Diagnostic et mesures](docs/DIAGNOSTIC-SILLAGE.md) · [Suivi](#suivi) · [Jalons](#jalons) · [Fiabilité](#fiabilite) · [Architecture](#architecture) · [Création](#creation) · [Image](#image) · [Performance](#performance) · [Physique et Rattle](#physique) · [Sorties](#sorties) · [Validation](#validation)

<a id="suivi"></a>
## 0. Suivi d’exécution & gains rapides

| Lot | Statut | Livré dans le code | Reste à faire |
|---|---|---|---|
| **F0** · Inventaire & contrats | **Partiel (base prête)** | Inventaire auto des 56 rendus + vignettes (≥ 1 000 octets) + liste blanche `serve.mjs` + tests de contrats purs ([tests/inventory.mjs](tests/inventory.mjs), [web/contracts.js](web/contracts.js)) | Séquences Playwright enregistrées (trait S, double contact, relâchement) |
| **F1** · Sources & Panache | **Fait (cœur + reset)** | Persistance `elements`/`initial` au rechargement, clonage profond des recettes, survie des suppressions volontaires et bouton **Repartir du préréglage** (`web/app.js`, `web/index.html`) | Séparation UI « réglages » vs « composition » |
| **F2** · Labo & itérations | **Fait** | Liste d’itérations unifiée (`0,4,8,12,20,36,40,60,80`), relecture de A au changement de paramètre, export/ouverture portable de `mine` (`web/app.js`, `web/settings.js`, `web/index.html`) | Récupération guidée des anciens fichiers v1 sans objet `mine` |
| **F3** · Peigne & symétries | **Correctif borné fait** | Réservation par groupes complets, priorité aux éléments persistants avant le peigne, compteur `stats()` + avertissement UI non bloquant (`web/strokes.js`, `web/app.js`) | Option tuilage si > 256 traits requis |
| **F4 + E1** · Temps MPM & GIF | **Correctifs cœur faits** | Sous-division export hors ligne (`≤ 1/60 s`) pour temps MPM exact à 24/30 Hz (`web/app.js`) + délais GIF par arrondis cumulés exacts (`web/loop-export.js`) ; image lue dans la même tâche que son rendu : les boucles n’étaient que des images noires | Horloge unifiée direct/export (A2). **Fait** : MP4 horodaté image par image (`web/mp4.js`, WebCodecs), MediaRecorder en secours, avec une durée ajoutée au WebM (`web/webm.js`) ; bille de « Bille d’encre » peinte dans les fichiers et sur le second écran (`web/orb.js`) ; flux direct du second écran réparé, reprise après rechargement (scénario `second_ecran`) |
| **G1** · Bifluide 1440p/4K | **Fait (cœur + thèmes)** | Mode Continu dessiné comme deux surfaces nettes (carte de densité, sans trous, bord lissé), avec volume, lumière filtrée par les liquides et reflets, mode Grains à rayon adaptatif 16:10, tension de surface réglable, volume conservé (eau et sable compris) et cuve qui se retourne pour toutes les matières, sablier de verre (sable, eau ou deux liquides), sable mouillé (château), mur de briques qui casse avec de la poussière dans le vrai fluide, vraies ombres entre les grains (carte de hauteur), neige qui durcit et casse en blocs (avalanche), bord lissé entre l’eau et l’air, gelée transparente dont les corps glissent et rebondissent sans se coller, rigidité active sur toute la course du curseur, thèmes A/B (*Or & Ardoise*, *Indigo & Ivoire*, *Corail & Émeraude*, *Palette active*) (`web/mpm.js`, `web/contracts.js`, `web/index.html`, `web/settings.js`) | Option d’accumulation bi-couverture si besoin |
| **G2** · Panaches & fumée | **Fait (cœur + recettes)** | Activation explicite `smokeVolumetric` découplée des curseurs (bit `8192`), migration de *Poussière boréale* et *Bain moussant*, + 2 nouvelles recettes **Scène noire** et **Fumée aurore** avec vignettes `.webp`, feu refait : flammes en nappes qui brûlent au contact de l’air, fumée visible, étincelles (`web/fluid.wgsl`, `web/solver.js`, `web/experiments.js`) | Prototype ombre demi-résolution si requis par P1 |
| **A3 + P3** · Registre des moteurs & VRAM | **Fait (registre)** | 11 moteurs optionnels compilés à la demande ([web/engines.js](web/engines.js)) : promesses partagées, préchauffage après la première image, panne isolée, perte GPU ; l’ancienne scène continue pendant la compilation. Allocation paresseuse des textures MPM, plafond Éco `32 768` | Rien d’urgent : inventaire fait, aucune fuite (voir « Mémoire de la carte ») |
| **C2** · Variations dirigées | **Livré** | Générateur déterministe `generateVariations` (A Couleur, B Lumière, C Mouvement), panneau **Variations A/B/C** dans la galerie avec verrous et annulation en 1 clic (`Ctrl+Z`), testé sur 100 tirages. Chaque carte montre une image calculée depuis la scène affichée : l’instant même pour A et B, deux secondes plus tard pour C (`web/trials.js`). La scène ne change pas d’un pixel (vérifié sur les 56 préréglages) (`web/contracts.js`, `web/app.js`, `web/index.html`, `tests/inventory.mjs`) | Rien d’indispensable |
| **C3** · Partition temporelle | **Partiel (v1 livrée)** | Tiroir Timeline 4/6/8 s (`#timelineDrawer`, 4 pistes : Lumière X/Y, Densité, Phase en arc court), exemple **« Phare »** 6 s, lecture live, évaluation dans l’export de boucle et sauvegarde/validation dans `.sillage.json` (`web/contracts.js`, `web/app.js`, `web/index.html`) | Pistes de force par identifiant d’élément & journal étendu des prises |
| **G3 + E2** · Cyanotype, cadrage & planche | **Fait (cœur + UI)** | Palette & rendu **Cyanotype** sur papier (`mode 10`), contrat `computeCropRect`, guides **Toile / 1:1 / 16:9 / 9:16**, export PNG recadré et **Planche 4 instants (2×2 PNG)** (`web/contracts.js`, `web/app.js`, `web/experiments.js`) | Peigne Ebru éditable |
| **C4** · Marque-page d’instant | **Livré** (une case) | Le marque-page, « Reculer d’une image » et les images des variations remettent toute la scène en état : le fluide, la pression de départ du calcul et les onze moteurs (grains, Essaim, matière MPM, Physarum, ondes, réaction, Coulée, pétales, corps rigides, rubans, arcs). Chaque moteur confie ses copies GPU et ses compteurs par `keep()` et `recall()`. Retour exact au pixel sur les 56 préréglages. Boutons **★ Garder / ↺ Retrouver** dans la Timeline ; le second attend si le moteur, la quantité ou la qualité ont changé (`web/solver.js`, `web/timeline.js`) | Plusieurs cases, si le besoin se confirme |
| **C5** · Parcours Labo & CSV | **Partiel (v1 livrée)** | 3 parcours guidés (*Pourquoi le panache monte-t-il ?*, *Que change la pression ?*, *Quand deux couches s’inversent-elles ?*) avec prédiction & limite 2D + bouton **CSV** d’export des mesures A/B (`web/contracts.js`, `web/app.js`, `web/index.html`) | Étude utilisateurs (courbe en direct livrée : `web/lab-curve.js`) |
| **A1 + A2** · Extraction & sentinelles | **Partiel (partition, galerie, exports et sortie extraits)** | [web/timeline.js](web/timeline.js), [web/gallery.js](web/gallery.js) (galerie et variations), [web/project-io.js](web/project-io.js), [web/export-menu.js](web/export-menu.js) (fichiers exportés) et [web/output-link.js](web/output-link.js) (second écran) sortis de `app.js` (3 165 → 2 656 lignes) ; sentinelle d’alignement `Settings` (`640 B`) / `Stroke` (`64 B`) WGSL↔JS ([tests/inventory.mjs](tests/inventory.mjs)) | `parameter-schema.js`, `frame-plan.js` |
| **G4** · Commandes lisibles | **Partiel (contraste, clavier, exclusion livrés)** | Titre de scène en encre sombre ou claire selon l’image (`readGround`, copie GPU sans blocage), verre assombri derrière les commandes, retour du focus sur Échap, commandes qui s’écartent d’une source sélectionnée, menu **Cette scène** (réglages de ce qui est à l’image, options sans effet et leur issue, matières à ajouter ; `web/scene-menu.js`), **menus sur la toile** (lumière, maquette, murs, pétales, corps rigides, tissus : clic avec Déplacer ou clic droit avec tout outil ; `web/object-menu.js`), maquettes et sources des préréglages ramenées dans l’écran en portrait (`viewSpan`, `elementsInView`), cibles de 44 px au doigt (`web/solver.js`, `web/app.js`, `web/style.css`), scénarios `clavier`, `cette_scene` et `objets` | Zoom 200 % vérifié (640 × 400 et 960 × 540, aucun bouton coupé ou caché). Stylet, projecteur ; 11 boutons de 39 à 43 px de large à 390 px ; cylindre de Drapeau au vent hors écran au téléphone (voulu : il toucherait le mât) |
| **P1** · Collecte GPU brute | **Partiel (instrumentation livrée)** | Tampon circulaire 240 échantillons bruts par passe + `droppedQueries` + `getGpuStats()` avec `p50`/`p95`/`p99`/`max` sans faux 0 ms (`web/solver.js`, `web/contracts.js`) | Campagne multi-machines (mobile, Mac M4, iGPU) |
| **C1** · Récupération locale IndexedDB | **Partiel (2 générations livrées)** | Sauvegarde automatique IndexedDB (`latest` + `previous`) uniquement sur édition validée + bouton **Récupération locale** dans Exporter (`web/project-io.js`, `web/app.js`, `web/index.html`) | Format projet v2 avec branche parente & reconnexion de médias |
| **Q1** · Banc numérique local | **Partiel (premier périmètre livré)** | [tests/physics-bench.mjs](tests/physics-bench.mjs) : MAC boîte fermée (`noProj 3,95 → Jacobi 0,84 → Multigrille 0,069`), soufflerie cylindre (`v_n = 0,0000`, `relDiv = 3,89 %`), bifluide 262k/500k sans erreur GPU sur 90 pas et chronométré image par image, transfert par tuiles comparé au transfert direct mot à mot, bornes `i32` Q1a | Étalonnage PhysStudio & angle du sable |
| **P2** · Optimisations isolées | **Bifluide et drapeau faits** | Bifluide 500k : transfert P2G par tuiles, fluide sauté tant qu’il est exactement au repos → 4,77 → 2,27 ms par image à 1440p Ultra, résultat identique au bit près (`web/mpm.js`, `web/solver.js`). Drapeau : 5,6 → 2,1 ms | Après un geste, le fluide (≈ 0,3 ms) tourne jusqu’à la remise à zéro |
| **E3** · Second écran & OBS | **Partiel (flux, reprise et lien OBS livrés)** | Lien OBS : la page suivait l’atelier par `BroadcastChannel`, qui ne sort pas du navigateur, alors qu’OBS a le sien. Elle montrait donc une scène sans rapport. Le serveur local transmet maintenant les messages ([web/relay.js](web/relay.js), `/relay` dans `serve.mjs`, réservé à ses propres pages). Le second calcul reçoit aussi la palette, le motif de départ et la photo, qui manquaient (scénario `lien_obs`, deux navigateurs) | Caméra, logo et modèle importés de l’Essaim non transmis ; essai dans OBS même ; projecteur longue durée |
| **J2–J6** · Restant (matériel / fond) | **À faire** | — | V1 (recette Mac/mobile/natif) |

### Bilan du 22 décembre 2026

Défauts reproduits, corrigés, puis couverts par un test ou un contrat :

| Domaine | Ce qui n’allait pas | Garde-fou |
|---|---|---|
| Composition | Les sources de Panache restaient dans la scène suivante | `sources_recette` |
| Partition | Les clés animaient aussi les autres scènes ; pistes écrasées et clés superposées | `partition` |
| Export | La boucle GIF ignorait le cadrage ; la planche affichait « full » | `export_cadre` |
| Labo | L’énergie cinétique était nommée « vitesse max » ; une seule ligne, à t = 0 | `labo_mesures` |
| Récupération | La session précédente disparaissait après deux modifications | `recuperation` et contrat C1 exhaustif |
| Variations | Les essais s’empilaient au lieu de partir du même original | `variations` |
| Ondes & Interférences | Ondes invisibles ; longueur d’onde dépendante de la fréquence de l’écran | `niveaux`, propriété `fixedSteps` |
| Ondes, Encre Turing | Disque gris : reflet du soleil sur un fond vide | Contrôle visuel |
| Drapeau, Physarum | Images brûlées, sans relief | `niveaux`, `drapeau` |
| Banc Q1 | Le coût affiché du bifluide (0,214 ms) était celui d’une autre scène | Au moins 30 mesures exigées par scène |

Coût GPU mesuré le même jour (RTX 4080, 2560×1440, Ultra, médiane par image) : 1,5 ms pour la scène médiane, 2,7 ms pour Kármán. Le bifluide figure dans le tableau ci-dessous. La carte change de fréquence selon la charge : comparer deux versions en alternance, jamais deux mesures isolées.

### Moteurs, démarrage et cadence · 22 décembre 2026

Comparaisons avec `3aa1827`, versions alternées sur la même RTX 4080.

**Bifluide et MPM** (`node tests/ab.mjs`, 2560×1440, médiane des blocs, tous les blocs gagnés) :

| Scène | p50 avant → après | p95 avant → après |
|---|---|---|
| Rayleigh-Taylor 500k, Ultra (8 blocs) | 4,77 → 2,27 ms (−52 %) | 4,84 → 2,34 ms |
| Rayleigh-Taylor, Équilibrée | 4,20 → 1,91 ms (−55 %) | 4,97 → 2,39 ms |
| Barrage bicolore, Ultra | 3,02 → 1,37 ms (−55 %) | 3,30 → 1,63 ms |
| Gelée, Ultra | 1,84 → 0,75 ms (−59 %) | 2,99 → 0,83 ms |
| Soie et Kármán (témoins) | inchangées | inchangées |

- La passe P2G prenait 3,65 ms sur 4,8 : les particules se disputaient les mêmes additions atomiques. Elles sont maintenant classées par tuile une fois par image et additionnées dans la mémoire du groupe. Le fluide invisible ne coûtait que 0,25 ms environ ; le levier (a) était donc secondaire.
- Une seconde série, carte à fréquence plus basse, donne 9,25 → 3,31 ms : le rapport compte plus que la valeur absolue.

**Première ouverture** (`node tests/startup.mjs`, 4 profils neufs par version) :

| Mesure | Avant | Après |
|---|---|---|
| Navigation → première image | 5,56 s (5,04–5,83) | 2,88 s (2,56–6,11) |
| Carte prête → première image | 3,62 s (3,12–3,94) | 0,89 s (0,82–0,94) |
| Tous les moteurs prêts | 5,58 s (5,05–5,85) | 5,87 s (5,50–9,20) |

- Une première série donnait 6,73 → 3,45 s, soit le même rapport. Un des quatre profils a attendu la carte graphique plus longtemps (6,11 s) ; le temps après son ouverture est resté stable.
- Le diagnostic précédent était faux : les 11 moteurs ne pesaient que 0,5 à 1,2 s. Le shader d’affichage complet prenait 2,7 s à lui seul. Une variante limitée au rendu demandé sert la première image, puis le shader complet arrive en arrière-plan.
- L’objectif de 1,5 s est tenu à partir du moment où la carte est ouverte, pas depuis la navigation : le navigateur prend environ 2 s avant de la fournir dans ce banc. Un profil neuf ne vide pas le cache de shaders du pilote ; une machine qui n’a jamais ouvert Sillage attendra plus.

**Mémoire de la carte** (textures et tampons comptés un par un, 1600×900) :

| Parcours | Après 1 passage | Après le dernier |
|---|---|---|
| Essaim → MPM → Labo → Soie, 30 fois, Équilibrée | 266,2 Mio, 168 ressources | identique |
| Six moteurs → Soie, 15 fois, Ultra | 525,4 Mio, 168 ressources | identique |
| Essaim → MPM → deux changements de taille → Soie, 15 fois, Ultra | 462,8 Mio, 161 ressources | identique |

- L’historique est le premier poste, et une scène qui ne s’en sert pas le rend. Les moteurs gardés après usage prennent au plus 112 Mio dans ces parcours : les libérer imposerait une recompilation à chaque retour. Décision : ne rien changer.

**Cadence d’écran** (luminance moyenne entre 1 et 4 s simulées, 2 et 8 s pour Physarum ; écart à 60 Hz) :

| Scène | Avant, 30 Hz / 120 Hz | Après, 30 Hz / 120 Hz |
|---|---|---|
| Corail Turing | −31 % / −34 % | 0 / 0 |
| Encre Turing | −25 % / −28 % | 0 / 0 |
| Swipe Pailleté | −3,9 % / +8,9 % | −0,2 % / +0,2 % |
| Lacing Néon | −2,4 % / +5,6 % | +0,1 % / −0,2 % |
| Gel & Chrome 3D | −1,9 % / +3,3 % | −0,2 % / +0,2 % |
| Réseau Physarum | +5,2 % / −7,3 % | non modifié |

- `fixedSteps` règle les sous-pas de Gray-Scott et de Cahn-Hilliard. L’advection et les gestes restent calculés à chaque image, avec une dose rapportée au temps. À 60 Hz, l’image et le coût ne changent pas ; à 30 Hz le nombre de sous-pas double, et en dessous le motif ralentit.
- Physarum normalise déjà dépôt, évaporation et rotation par le temps, contrairement à ce qu’indiquait la version précédente de ce document. L’écart restant vient de la longueur des sauts d’agents. Un pas fixe à 60 Hz saccaderait à 120 Hz et doublerait le coût à 30 Hz : laissé tel quel.
- Un geste qui pousse le fluide reste sensible à la cadence, car le fluide lui-même avance une fois par image.

**Défauts trouvés par le parcours complet** : la boucle exportée était noire ou figée et les quatre images de la planche étaient noires. Une toile WebGPU se vide dès que le navigateur a pris son image, et l’export la lisait après une attente. Corrigé pour les deux, y compris dans un onglet masqué.

| Garde-fou | Où |
|---|---|
| Transfert par tuiles identique au bit près, fluide sauté seulement au repos exact | `tests/physics-bench.mjs` |
| 20 sélections rapides et retour pendant la compilation, Labo, moteur en panne, perte GPU | `moteurs`, `moteurs_labo`, `moteurs_panne`, `moteurs_perte` |
| Contrats du registre | `tests/inventory.mjs` |
| Même énergie du fluide à 30, 60 et 165 Hz : la vitesse garde un pas proche de 1/60 s (`makeFlowClock`, `web/strokes.js`), l’encre avance à chaque image. Avant : jusqu’à 40 % d’énergie en moins à 165 Hz. Coût : 8 à 13 % de moins à 165 Hz, inchangé à 60 Hz, jusqu’à 23 % de plus à 30 Hz | `cadence` |
| Même image à 30, 60 et 120 Hz (7 des 8 vérifications échouent sur `3aa1827`) | `cadence` |
| Parcours d’en-tête : lumière, variations, instant gardé, partition 6 s, boucle décodée, projet rouvert dans un profil neuf, clé à 2 s modifiée | `parcours` |
| Clavier : focus dans chaque tiroir, Échap le referme et rend le focus ; une source sous les commandes se déplace | `clavier` |
| Planche remplie, export en onglet masqué | `export_cadre` |
| Onglets ouverts par les extensions de la machine refermés : ils masquaient la page testée et figeaient des scénarios | `tests/harness.mjs` |

**Priorités suivantes**

1. **Boucle vidéo** (`web/loop-export.js`) : le GIF est décodé et vérifié par `parcours`, le MP4 par `boucle_video` (nombre d’images, durée, raccord). Le WebM de secours annonce sa durée.
2. **V1, vrais appareils** : Mac M4 et téléphone. Toutes les mesures actuelles viennent d’une seule RTX 4080.
3. **G4, sources hors écran au téléphone** : le cadre 1,6 est rogné en portrait. Signaler ces sources ou proposer un cadrage, sans toucher au repère physique.
4. **A1, suite** : `parameter-schema.js` et `frame-plan.js`, seulement quand un réglage ou un moteur nouveau en a besoin.

<a id="jalons"></a>
## 1. Jalons et décisions

Les références de fichiers désignent le code de départ. Les noms sous « créer » sont des propositions. Les charges sont des **jours de développement d’une personne**, essais et documentation du lot inclus, hors attente de matériel. Les intervalles servent à découper le travail. Réestimer après J1, en particulier le montage temporel et le portage des anciennes prises. Aucun gain chiffré ci-dessous n’est acquis.

| Jalon | Expérience livrable | Lots, dans l’ordre | Charge | Condition pour continuer |
|---|---|---|---:|---|
| J0 | Scènes de référence et défauts rejouables | F0 | 2–3 j | Deux exécutions produisent des fiches comparables |
| J1 | Sources, comparaison et cadence préservées | F1, F2, F3, F4 | 8–14 j | Les cas F1 à F4 du diagnostic deviennent des tests qui passent |
| J2 | Enregistrer et décliner une composition | A1, A2, C1, C2 | 12–20 j | Une variante se rouvre dans un profil vierge, sans altérer l’original |
| J3 | Fumée, bifluide et papier prêts à être montrés | G1, G2, G3, G4 | 11–19 j | Comparaisons à état égal, en mouvement et à deux résolutions |
| J4 | Animer, retrouver un instant, exporter | C3, C4, E1, E2 | 17–29 j | Le parcours de six secondes est réalisable de bout en bout |
| J5 | Démarrage, mémoire et coût des scènes lourdes | P1, A3, P2, P3 | 12–22 j | Chaque optimisation retenue passe les seuils de la section 6 |
| J6 | Atelier pédagogique et diffusion | C5, Q1, E3, V1 | 12–22 j | Présentation sur deux écrans et rapport de compatibilité daté |

**Découpe conseillée.** J0 et J1 constituent une mise à jour autonome de 10 à 17 jours. J2 est la première version créative. Pour obtenir rapidement une démonstration animée, avancer C3 et E1 juste après J2 et ne prendre que G1 et G2 de J3. P1 peut commencer dès F0 si des machines plus lentes révèlent un blocage. Les essais Rattle, Rune, volume 3D et les variantes de recherche sont hors estimation et hors chemin critique.

**Continuité.** [ROADMAP.md](ROADMAP.md) explique les choix optiques et les moteurs. [ROADMAP-OPUS.md](ROADMAP-OPUS.md) garde la trace des corrections, des budgets et de l’étalonnage restant en section 7. Ne pas rouvrir comme nouveautés la galerie, le retour arrière du fluide, le Labo A/B, l’Auto‑VJ, la projection ou les boucles. [PLAN-RUNE.md](PLAN-RUNE.md) reste une hypothèse de portage indépendante. Conserver les deux lanceurs et la distribution statique.

<a id="fiabilite"></a>
## 2. Fiabilité des compositions

### F0 · Construire la référence locale — 2–3 j, priorité immédiate

- [ ] Créer une commande Playwright locale dans `tests/` en conservant les scénarios de [run.mjs](tests/run.mjs). Faire tourner cette commande sur le vrai [serve.mjs](serve.mjs) et, séparément, sur une copie de `web/` servie comme un site statique. Le serveur de [harness.mjs](tests/harness.mjs) sait servir un fichier oublié dans la liste blanche du lanceur.
- [ ] Séparer les tests du modèle, la lecture GPU à nombre de pas fixé, les parcours utilisateur et les mesures de temps. Définir quatre entrées enregistrées sans média privé, un trait en S, un double contact, un passage de la lumière et un relâchement hors toile. Noter la résolution physique, les pas et la graine.
- [ ] Établir le format d’un résultat avec révision, version de navigateur, adaptateur, profil demandé et effectif, dimensions, état actif, erreurs, p50/p95/p99 et couverture des requêtes. Faire échouer une scène inconnue, un moteur inactif ou un test sans échantillons. Conserver les fichiers lourds sous `.runtime/`.
- [x] Ajouter un inventaire automatique des 53 rendus et 22 expériences définis au départ. Tester clés uniques, catégorie, vignette décodable, option de sélection, démarrage puis retour à Soie. Distinguer les expériences construites à la volée.
- **Sortie** — Les tests F1–F4 décrivent le défaut sur la référence avant chaque correction. Simuler aussi l’absence de chronométrage GPU et le refus d’un effet optionnel. Ne jamais afficher 0 ms pour une mesure absente.

### F1 · Retrouver les sources et les gestes — 2–3 j, priorité immédiate

**Fichiers** — [app.js](web/app.js#L716), [settings.js](web/settings.js#L274), [experiments.js](web/experiments.js#L84), [studio.js](web/studio.js#L111).

- [ ] Écrire une fonction pure qui résout une scène dans cet ordre, valeurs initiales → base de scène → recette copiée en profondeur → modifications explicites → contraintes de l’appareil. Extraire d’abord `initial`, `elements`, `auto`, `obstacle`, puis les autres champs. Un tableau vide signifie « tout effacé ». Une clé absente d’un ancien enregistrement demande la valeur de la recette.
- [ ] Au rechargement, restaurer uniquement les données destinées à reprendre la session. Enregistrer les modifications par rapport à la recette avec son identifiant et sa révision. Ne pas placer photo, son ou vidéo dans le stockage des préférences. Prévoir une action « Repartir du préréglage » explicite.
- [ ] Distinguer dans l’interface « réglages » et « composition ». Une vignette de réglages ne doit pas laisser croire qu’elle contient les sources, les murs ou l’image. Pour une composition complète, proposer le fichier projet puis C1.
- [ ] Tester Panache neuf, source déplacée, deux sources supprimées, rechargement, Soie → Panache → Soie, projet v1, stockage plein. Vérifier positions, débit, premier état et présence d’encre après 180 pas. Les suppressions volontaires survivent.
- **Repli** — Lire les anciennes clés sans les écraser, n’activer l’écriture enrichie qu’après aller-retour réussi. Ne recréer les sources par défaut que si aucune modification n’a été enregistrée.

### F2 · Unifier les choix du Labo et les fichiers — 2–3 j, priorité immédiate

**Fichiers** — [comparaison](web/app.js#L660), [projet](web/app.js#L2398), [choix et restauration](web/settings.js#L219), [branches A/B](web/experiments.js#L51).

- [x] Définir une seule liste d’itérations proposée au Labo, à l’inspecteur, au stockage et à la restauration. Accepter les valeurs existantes et celles déjà produites par « Adopter B ». Garder le sens de 0, « selon le profil ». Distinguer cycles multigrille et passes Jacobi.
- [x] Modéliser une comparaison personnelle par sa base, le paramètre, A et B. Reconstruire cet objet avant de sélectionner l’expérience. Si l’ancien fichier contient seulement `mine`, proposer de récupérer la composition en expliquant les données manquantes.
- [x] Au changement de paramètre pendant une comparaison, relire A dans la base pour la **nouvelle** clé. Échanger deux fois doit retrouver l’état d’origine. « Adopter B » modifie une seule propriété et crée une seule annulation.
- [ ] Tester 8, 20, 40 et 80, puis pression → viscosité, export, fermeture complète et ouverture dans un contexte vierge. Contrôler valeur du menu, valeur de configuration et paramètre effectivement consommé. Ne jamais reprendre une autre comparaison présente en mémoire.
- **Repli** — Si une comparaison ne peut pas être représentée, proposer explicitement l’enregistrement de la scène de base seule avant de créer le fichier.

### F3 · Éviter la disparition de sources sous le peigne — 2–4 j, priorité immédiate

**Fichiers** — [strokes.js](web/strokes.js#L51), [solver.js](web/solver.js#L179), [fluid.wgsl](web/fluid.wgsl#L426), et tous les consommateurs de `strokeCount`, dont MPM, rigides, rubans, ondes, arcs, Physarum et réaction-diffusion.

- [ ] Compter avant de remplir. Les cinq gestes possibles, seize dents, douze copies et vingt-quatre éléments exigent jusqu’à **1 248 enregistrements de 64 octets**, soit 78 Kio. Les gommes ne multiplient pas les dents. Distinguer capacité de stockage et coût des boucles par cellule.
- [x] Premier correctif borné à 256 entrées. Réserver les groupes complets, annoncer la saturation avant le premier trait perdu et proposer de réduire les dents ou la symétrie. Si les éléments seuls dépassent la limite, conserver la scène précédente et expliquer le conflit. Aucune éviction silencieuse d’un élément verrouillé lors d’un ajout ou d’une duplication.
- [ ] Tester une deuxième voie, séparer éléments persistants et gestes, pré-calculer les influences locales par tuiles avec marge pour le rayon. Conserver les forces à longue portée dans une liste globale. Garder l’ordre de mélange, y compris pour la gomme. Comparer à une liste complète lente pour les cas limites. Ne lever le plafond que lorsque **tous** les consommateurs concordent.
- [ ] Tests de propriétés pour 0 à 24 éléments, 0 à 5 contacts, symétries et dents 2 à 16. Vérifier groupes entiers, équilibre gauche/droite, présence des sources, limites de tampon et valeur annoncée. Cas fixes du diagnostic, 288, 264, 408 et 1 248 entrées.
- **Sortie** — Aucun préréglage existant ne change à charge normale. Pour une surcharge, résultat intégral ou refus explicite et réversible. Revenir au correctif borné si le coût dépasse les budgets.

### F4 · Donner le même temps physique au direct et à l’export — 2–4 j, priorité immédiate

**Fichiers** — [tick](web/app.js#L2533), [export](web/app.js#L846), [MPM](web/mpm.js#L1901), [boucle](web/loop-export.js#L162), [sortie](web/output.js).

- [ ] Séparer horloge murale, durée demandée par la séquence, durée intégrée par moteur et images livrées. Rendre ces quatre valeurs lisibles lors des tests. Commencer par le trajet hors ligne.
- [x] À 30 images/s, exécuter deux pas de 1/60 s par image. À 24, utiliser une base de temps commune permettant de tomber exactement sur chaque sortie, par exemple cinq pas de 1/120 s par image. Comparer à 60 images/s sur la même grille temporelle de référence. Dessiner seulement le dernier pas. Recalculer les sous-pas internes compatibles avec la stabilité après validation numérique.
- [ ] Évaluer les paramètres continus à chaque pas. Répartir le segment du pinceau et l’impulsion sur la durée, maintenir les sources et ne déclencher les événements discrets qu’une fois. Éviter de doubler le rattrapage déjà présent en soufflerie. A/B reçoit le même calendrier.
- [ ] En direct, borner la dette, signaler un ralentissement réel au lieu d’avancer une horloge fictive. Conserver pause, pas manuel, vitesse, reprise après onglet masqué. En export hors ligne, attendre autant que nécessaire. Ne jamais augmenter simplement la limite du pas MPM.
- **Sortie** — Pour 1 puis 6 secondes, erreur de temps intégré < 0,1 % à 24/30/60, pas manquants et impulsions doubles = 0. Comparer centre de masse, fronts et largeur de mélange à dates physiques égales. Isoler l’amorçage du fondu. Conserver le lecteur v1 tant que la conversion des prises n’est pas validée.

<a id="architecture"></a>
## 3. Refactoring progressif

**Règle de découpe** — Extraire une responsabilité lorsqu’un lot en a besoin. Garder les sélecteurs DOM, les identifiants de scènes, les messages natifs et les points d’entrée de test stables. Un changement de structure et un changement d’image se valident séparément. Chaque extraction ajoute son fichier à [serve.mjs](serve.mjs#L3) dans le même changement.

### A1 · Un modèle commun des réglages — 3–5 j, après F1–F2

1. Créer `web/parameter-schema.js`. Décrire clé, type, défaut, plage ou choix, unité, conversion UI, sérialisation, interpolation, moteur requis et effet d’un changement (redessiner, invalider une ressource, réinitialiser). Commencer avec Fumée et les itérations. Les modes numériques restent lisibles par les projets v1.
2. Exposer des fonctions pures de normalisation et de comparaison. Faire dériver d’une même définition les contrôles, les bornes du lecteur, les paramètres A/B et la future animation. Une valeur d’unité inconnue déclenche un diagnostic localisé.
3. Séparer document, préférences de l’appareil, sélection temporaire et état GPU. Une action d’édition porte une cause et une limite de transaction. Le glisser met à jour l’aperçu à chaque image, sa fin publie une seule annulation. Aucun enregistrement de préférences depuis une automatisation.
4. Sortir `project-io.js`, puis `gallery.js` et `lab-controller.js` de [app.js](web/app.js). Extraire le routage des pointeurs seulement après les tests écran tactile. Garder le shell dans [native/App.tsx](native/App.tsx) et les actions dans [bridge.js](web/bridge.js).
5. **Acceptation** — Parité sur les 53 recettes et les anciennes valeurs restaurées, test de migration deux fois, sélecteurs uniques, une action native = une action web, aucune boucle de synchronisation. Repli par adaptateur vers `setupSettings`.

### A2 · Séparer l’avancement de la simulation et l’affichage — 3–5 j, après F4

- Créer `web/frame-plan.js`. Entrées immuables par pas, temps, gestes, événements, configuration effective, indicateur de rendu et cible. Sorties, temps intégré, travaux effectués, statut et diagnostics optionnels. Adapter successivement l’export, le direct, les prises, le Labo et la projection indépendante.
- Extraire le remplissage des uniformes dans `web/pack-settings.js`. Établir un test sentinelle par bloc du [struct Settings](web/fluid.wgsl#L1), y compris les quatre valeurs réutilisées aux indices 148–151 selon le mode. Garder les 160 flottants, soit 640 octets, jusqu’à une migration explicite. Contrôler aussi les traits de 64 octets.
- Découper le WGSL par frontières testables, d’abord fonctions de couleur et fumée, puis transport, affichage, optique. Utiliser un assemblage déterministe avec table fichier/ligne pour les diagnostics. Si la distribution statique complique ce découpage, conserver un fichier WGSL unique et séparer seulement l’orchestration JS.
- **Acceptation** — Un même journal de 120 pas produit les mêmes champs avant et après l’extraction sur le même appareil. Tester un changement de résolution, les modes 4/14/15/16 successifs, un moteur en échec et une perte GPU. Aucun nouvel aller-retour CPU pour la simulation.

### A3 · Cycle de vie des moteurs optionnels — 3–5 j, après A2 et référence P1

- Réunir [les 11 constructeurs](web/solver.js#L125), les raisons de blocage du retour arrière et les messages d’indisponibilité dans un registre. Chaque entrée expose ses dépendances, son état (absent, en préparation, prêt, échec), ses ressources et sa capacité de reprise. Donner une interface explicite à un moteur en échec.
- Pilote avec MPM. Charger uniquement à la demande, préchauffer sur intention forte ou au repos, dédupliquer les promesses par appareil. Si la sélection change pendant la compilation, invalider le résultat pour la scène courante. L’ancienne scène reste dessinable et le curseur reste disponible.
- Conserver les dépendances réelles. Encre Turing a besoin de la réaction-diffusion avant la Coulée. Les forces renvoyées vers le fluide par les moteurs couplés sont lues avant leur mise à jour suivante. Tester la première et la dernière image à chaque transition. Préserver les opérations de désactivation, même si un moteur ne dessine rien.
- Isoler la validation WebGPU. Dans [le chemin de diagnostic](web/solver.js#L151), `error ??= await device.popErrorScope()` saute le dépilage si le constructeur a déjà levé une erreur. Garantir un dépilage par empilage, également en cas de double défaut. Ne pas imbriquer des portées de validation parallèles non coordonnées sur le même appareil.
- **Acceptation** — 20 sélections rapides, retour en arrière pendant compilation, perte du périphérique, deux vues, défaut de deux moteurs. Mesurer premier trait et première apparition. Si le coût est seulement déplacé vers le premier clic, essayer le préchauffage puis garder l’initialisation actuelle en cas d’échec.

<a id="creation"></a>
## 4. Création et expérience de l’atelier

### C1 · Projet réouvrable, variantes et récupération — 3–5 j, après A1

- **Parcours** — Enregistrer sous un nom, dupliquer, retrouver la branche d’origine, comparer, restaurer. Dans « Mes créations », distinguer vignette de réglages, projet éditable et prise. Afficher date, source manquante et action « Reconnecter ». Conserver favoris, recherche et raccourcis.
- **Format proposé** — `version: 2`, identifiant, parent facultatif, scène et version de recette, graine, valeurs artistiques, identifiants stables d’éléments, murs, médias, comparaison facultative, prise et pistes facultatives. Décrire le cadrage indépendamment de la résolution physique. Le projet garde l’intention. L’appareil calcule ses limites à l’ouverture.
- **Lecture** — Décoder et valider à part, migrer v1 en mémoire, vérifier plages, références, taille et longueur des tableaux, borner la résolution décodée des images, puis remplacer le document d’un seul geste. Sur erreur, conserver la composition active et indiquer le champ. Un préréglage supprimé reste lisible par ses valeurs résolues.
- **Stockage** — Garder les préférences légères dans le stockage existant. Proposer une récupération locale par IndexedDB avec deux générations et un budget affiché. N’écrire qu’après modification, jamais à chaque image. Prévoir export fichier, suppression et gestion du quota. Aucun flux caméra, micro ou chemin local dans le lien de partage.
- **Validation** — Panache avec un mur, une photo et une source renommée, Essaim avec logo indisponible, projet corrompu, ancien lien, origine de stockage différente, interruption et quota simulé. Distinguer « retrouver ma composition » et « reprendre cet instant » qui relève de C4.

### C2 · Variations dirigées et outils contextuels — 3–5 j, après A1 et C1

- **Action centrale** — Depuis une scène, « Variations » produit trois essais cadrés à l’identique. A garde les mouvements et change la couleur, B garde les couleurs et change l’éclairage, C change le rythme ou le geste dans des limites bornées. Une variante expose les valeurs modifiées. Un clic l’applique, une seule annulation restaure l’original.
- **Méthode** — Remplacer localement le hasard dispersé des [salves](web/app.js#L1150), [vagues](web/app.js#L1913) et [tirage de scène](web/app.js#L2390) par des flux pseudo-aléatoires reproductibles séparés. Enregistrer la graine et les valeurs finales. Rejouer les anciennes prises avec leurs valeurs déjà enregistrées.
- **Interface** — Afficher trois ou quatre contrôles selon la sélection, avec une commande vers tous les réglages. Pour Panache, proposer lumière, densité, ombre et couleur. Pour un bifluide, palettes A/B, gravité et netteté. Pour du papier, humidité, charge et grain. Expliquer les commandes sans effet dans la vue active.
- **Budget** — Générer les petites vignettes en série au repos dans un aperçu réutilisable. Annuler les demandes périmées, ne jamais réinitialiser la toile principale. Commencer par les variations de rendu sur un même état. Pour une modification physique, annoncer la durée de recalcul et repartir de la même prise.
- **Validation** — Trois essais visuellement distincts et reproductibles sur une machine. Une clé verrouillée reste inchangée sur 100 tirages. Le retour à l’original préserve murs, calques, cadrage et sélection. Pas de nouvelle série de simulations si le panneau est fermé.

### C3 · Partition de gestes et lumière — 5–8 j, après A2 et C1

1. **Version courte.** Ajouter un tiroir temporel sous la toile, fermé par défaut. Durée 4/6/8 s, tête de lecture, quatre pistes maximales visibles, image clé, lecture, arrêt, annulation. Aucun recouvrement des sources pendant une manipulation.
2. **Pistes.** Commencer par position XY de lumière, densité de fumée, force d’une source et phase de palette. Les objets ont des identifiants persistants. Convertir les temps en indices entiers de la grille de F4. Pour la phase, interpoler par l’arc court. Pour les choix discrets, changer à la clé. Bloquer les modifications de grille et de nombre de particules au milieu d’un segment.
3. **Prises.** Étendre [makeGestureTake](web/studio.js#L111) avec journal des paramètres et événements de scène. Stocker les changements, les contacts ordonnés et la modulation finale. Garder les enveloppes audio locales sur demande. Lorsque le fichier est rejoué, couper le double pilotage par l’Auto‑VJ et la caméra.
4. **Résolution des conflits.** Document de base → pistes → modulation enregistrée ou en direct → manipulation de l’utilisateur. À la fin du geste, choisir explicitement entre écrire une clé et revenir à la piste. Une piste supprimée ou un objet absent laisse un avertissement réparable.
5. **Exemple à livrer.** « Phare » commence à 0 s avec deux panaches gris. À 1,5 s la lumière passe derrière le cylindre. À 3 s la source droite prend une teinte cyan. À 4,5 s le flux gauche diminue. À 6 s les réglages reviennent au point de départ. Le fluide ayant évolué, proposer une transition de boucle en E1.
6. **Acceptation.** Altération de la clé à 2 s, lecture aller-retour, suppression de la source, annulation, sauvegarde et réouverture. Même chronologie à 30 et 60 images/s. Le déplacement dans le temps reconstitue la physique par C4 ou indique le temps de recalcul.

### C4 · Marque-pages d’état et retour ciblé — 3–6 j, après A3 ou adaptateur A2

- Distinguer **annuler une modification**, **reculer d’un pas** et **retrouver un instant enregistré**. Préserver le retour actuel du fluide et ses limites affichées. Premier pilote MPM seul pour le marque-page.
- Inventorier particules, compteurs de gouttes, temps, graine, champs couplés, parois, configuration et événements déjà consommés. Classer chaque donnée comme persistante, dérivable ou externe. Vérifier si la grille est intégralement reconstruite au pas suivant avant d’en exclure la copie.
- Un tampon de 500 000 particules de 64 octets représente **30,52 Mio actifs**. À capacité 524 288, il réserve **32 Mio**. Écarter les copies systématiques à 30 Hz. Un point complet inclut aussi le fluide. N’allouer que si le budget restant le permet, sinon rejouer depuis l’origine avec progression et annulation.
- Tester la restauration après une perturbation, puis 60 pas supplémentaires. Comparer positions, vitesses, état de déformation, phases et champs. Invalider les points postérieurs à une modification. Si un moteur manque, griser l’action avec sa raison. Garder les marque-pages GPU locaux à la session tant que le format portable n’est pas validé.

### C5 · Atelier pédagogique et scène en direct — 3–5 j, après C2 et F2

- Décliner le Labo en trois parcours courts « Pourquoi le panache monte-t-il ? », « Que change la pression ? », « Quand deux couches s’inversent-elles ? ». Chaque fiche contient une prédiction, une variable isolée, un geste commun, une mesure et une explication des limites du modèle 2D.
- Superposer à la demande un profil vertical, une courbe et l’écart A/B. Donner l’unité ou indiquer « unité de simulation ». Échantillonner à faible fréquence. Exporter un petit CSV avec paramètres et version, sans média. Conserver « Adopter B » et sa commande d’annulation.
- Pour la scène, autoriser une liste blanche de variations, verrouillage des niveaux lumineux et répétition sur un signal enregistré. Réutiliser [autovj.js](web/autovj.js#L985), y compris ses enveloppes et sa détection de mesures. En cas de perte du son, conserver le dernier état puis revenir doucement au niveau de base.
- **Validation** — Quatre utilisateurs sur cinq doivent pouvoir isoler une variable et revenir à leur projet sans aide en moins de deux minutes. Objectif d’étude à organiser. Ne pas compter une inspection technique comme un essai utilisateur.

<a id="image"></a>
## 5. Direction graphique

**Fil conducteur** — Offrir un geste reconnaissable par matière. La fumée se sculpte avec la lumière, les liquides avec leur interface, le papier avec les réserves laissées par le geste. Préserver la typographie des scènes, les commandes en surimpression et la vue Zen. Pour les comparaisons, verrouiller l’état physique, l’exposition, le cadrage et la graine avant de toucher au rendu.

### G1 · Deux liquides lisibles en pleine résolution — 3–5 j, priorité haute

**Constat visuel** — À 2 560 × 1 440, les bandes noires de Rayleigh-Taylor dessinent des vagues parasites dans les deux couches, surtout aux endroits étirés. Le [rayon actuel](web/mpm.js#L1919) dépend du nombre et du DPR. À DPR égal, agrandir la toile écarte les centres en pixels sans agrandir suffisamment les disques. Sur la bande dense testée, passer de 1,45 à 2,03 px a fait passer la proportion de pixels sombres de 24,71 % à 0,19 %. Les [trois captures](docs/DIAGNOSTIC-SILLAGE.md#L86) montrent aussi pourquoi un rayon global ne suffit pas.

1. Garder « Grains » comme témoin. Ajouter une variante « Continu » qui calcule le rayon à partir de la surface projetée du domaine réellement occupé et du nombre de particules, puis le borne. Appliquer le recadrage 16:10 et le facteur de projection une seule fois.
2. Sur un même état, comparer disque actuel, disque corrigé avec bord d’un pixel et accumulation de deux couvertures distinctes. Dans la troisième voie, reconstruire la couleur en fonction des poids A/B. Ne pas combler le vide légitime entre des gouttes. Éviter les halos noirs en compositant correctement l’alpha.
3. En cas de coût excessif, rester sur les disques. Pour le barrage, tester séparément la crête et les gouttes isolées. Pour Rayleigh-Taylor, mesurer dans les couches homogènes et sur les filaments. Valider le nombre de bras et l’épaisseur, prévenir le scintillement et la disparition des vides intentionnels.
4. Donner accès aux deux couleurs indépendamment de la palette or/ardoise. Ajouter « Indigo et ivoire » et une combinaison différenciée aussi par la luminance. Préserver le réglage historique à l’ouverture.
5. **Acceptation proposée** — Sous 1 % de pixels de fond dans une zone dense de référence, variation d’épaisseur médiane des filaments ≤ 1 px à 1 280, pas de pont entre deux gouttes séparées de quatre pixels ou plus sur la mire. Surcoût p95 GPU du rendu ≤ 1 ms à 1 440p sur RTX. Préserver les champs de simulation à l’identique.

### G2 · Rendre les panaches plus lisibles — 3–5 j, priorité haute

- [smokeShade](web/fluid.wgsl#L1193) calcule déjà une ombre sur 16 points, une couronne ambiante de 8 lectures et des volutes transportées. Étudier d’abord la répartition des tons. La source droite est très sombre au début. La commande de lecture jouxte les émetteurs en bas.
- Préparer trois recettes. « Encre de Chine » sur gris perle avec lumière rasante et densité neutre. « Aurore » avec cyan et violet, seconde source moins écrasée et cône d’ombre lisible. « Scène noire » avec lumière mobile, filet de contre-jour et espace pour un titre.
- Découpler l’activation du rendu de la valeur des curseurs. Actuellement, ombre et volutes à zéro réactivent le rendu ancien dans [fluid.wgsl](web/fluid.wgsl#L1257). Migrer explicitement Poussière boréale et Bain moussant vers la variante historique. Tester la continuité d’une animation qui atteint zéro.
- Prototyper une carte d’ombre à demi-résolution, avec remontée guidée par la densité et le masque des solides. Garder les volutes au rendu final. Ne l’activer que si les mesures P1 montrent que le calcul d’ombre est coûteux. Repli immédiat sur le shader actuel.
- **Validation** — Séquence de 8 s, source sous l’obstacle, lumière devant/derrière et deux fonds. Mesurer contraste du panache droit, écrêtage et fluctuation sur état figé. Visionner le mouvement à vitesse normale et ralentie. Préserver la finesse en bordure, vérifier les transitions sans vibration ni fuite à travers le cylindre.

### G3 · Matières et couleur jusqu’au fichier — 3–5 j, priorité haute

1. **Contrat couleur.** Inventorier pour [finishFrame](web/fluid.wgsl#L2270), [Coulée](web/pour.js), [Essaim](web/swarm.js) et MPM l’espace d’entrée, les opérations de mélange, le traitement des hautes lumières et la convention alpha. Tester une mire de 18 gris, primaires, dégradés, bords translucides et valeurs HDR. Comparer les résultats sur noir, blanc et damier.
2. **Soie.** Atténuer les pointillés sur les filaments les plus brillants par filtrage adapté à la taille du pixel avant halo. Comparer l’énergie des reflets et l’épaisseur de ligne. Maintenir les noirs de l’original. Les vues scientifiques ne reçoivent aucun étalonnage décoratif.
3. **Papier.** Créer « Cyanotype » avec réserves blanches, pigments absorbants, liseré de séchage et grain fixe dans le papier. Réutiliser les champs d’aquarelle. Tester un grain lié au support et un dépôt lié au fluide. Un trait sec ne doit pas faire glisser la texture de fond.
4. **Ebru.** Ajouter un peigne à profil éditable et une alternance aller/retour enregistrable. Respecter les groupes de F3. Livrer « Peigne de paon » avec 3 étapes de geste et une variante à charge réduite. Observer les filets après 30 s, sans brouillage continu ni croissance de l’exposition.
5. **Acceptation** — Export PNG transparent recomposé sur les deux fonds, niveaux SDR fidèles et aucun contour sombre inattendu. Comparer les images décodées, l’aperçu et le projecteur. L’affichage HDR exige un contrôle sur écran compatible. Prévoir une conversion SDR explicite.

### G4 · Commandes lisibles et espace de dessin — 2–4 j, priorité haute

- Conserver les emplacements habituels. Ajouter dans la barre « scène » l’accès rapide aux contrôles de C2. Survol ou focus relie le paramètre à la zone concernée. Le panneau avancé s’ouvre sur le bon groupe. Réutiliser le jeu SVG interne.
- Donner aux poignées et au transport des zones d’exclusion réciproques. Lorsqu’une source est sélectionnée sous les commandes, déplacer temporairement le transport et le restaurer après le geste. Tester les deux sources de Panache, les coins et le recadrage vertical. Aucune modification du repère physique.
- Tester 390 × 844, 844 × 390, 1 280 × 800 et 2 560 × 1 440, zoom 200 %, clavier seul, mouvement réduit et stylet. Viser 44 px tactiles, texte courant contrasté à 4,5:1 sur la scène claire et sombre, focus visible, retour d’Échap au déclencheur. Ne pas sommer plusieurs panneaux sur le téléphone.
- **Sortie** — Charger, modifier, annuler, comparer et exporter sans cible masquée. Dans Zen et dans le fichier, aucune poignée, aide ni trace de focus. Vérifier aussi un projecteur indépendant.

### Recherche facultative · Fumée 3D

Conserver la fumée 2D comme solution de production. Si le besoin devient d’observer le panache sous plusieurs angles, réserver une étude indépendante de 3 à 5 jours. Prototype avec grille 64³ puis 96³, vitesse, densité, température, pression, obstacle sphérique, rendu par intégration le long des rayons et ombre à basse résolution. Localiser l’injection sur un plan déplaçable avec repère de profondeur. À 128³, un seul champ RGBA16F coûte 16 Mio, avant copies et pression. Inventorier les champs avant toute montée. Poursuivre seulement si l’orbite révèle un détail utile, si l’on sait placer le geste et si le p95 reste sous 33,3 ms à la résolution de démonstration documentée. Ne jamais charger ce moteur à l’ouverture de l’atelier.

<a id="performance"></a>
## 6. Performance, latence et mémoire

### P1 · Savoir ce qui coûte une image — 3–5 j, instrumentation de base dès F0

- **Mesurer séparément** navigation → première image utile, sélection → premier mouvement, événement de pinceau → première soumission contenant le geste, CPU de préparation, attente de file, durée des passes GPU, intervalles de `tick`, rapport secondes simulées / secondes réelles. La soumission est une borne partielle de latence. Pour le délai écran réel, prévoir un essai physique distinct.
- **Corriger la collecte.** Dans [solver.js](web/solver.js#L795), conserver la moyenne lissée pour le panneau. Ajouter en mode mesure un tampon circulaire de valeurs brutes avec numéro d’image, vue A/B, sous-pas, profil, moteur et temps de lecture. Compter les requêtes ignorées quand `readPending` est vrai. Mesurer séparément les copies d’historique, les pas sans affichage et les exportations. Aucun blocage pour récupérer un résultat.
- **Attribuer la charge.** Sur une exécution diagnostique, isoler fluide, pression, MPM et autres moteurs, dessin, halo, rayons et passe finale. Pour MPM séparer mise à zéro, transfert particules → grille, mise à jour de grille et transfert inverse. Refaire une série sans séparation pour quantifier le coût des sondes. Les transferts et la présentation ne sont pas couverts par la somme des passes.
- **Protocole.** Trois démarrages à froid en profils vierges, puis cinq secondes de chauffe et trois séries de trente secondes par scène. Alterner A/B et B/A, mêmes entrées et période depuis le démarrage, même résolution physique. Exclusivement en local. Rapporter les trois p95, leur médiane, le maximum et les intervalles >33,3 ms. Grouper par machine et version.
- **Matrice.** Soie et Panache, MPM 262 144/500 000, Essaim nœud, Encre Turing, soufflerie cylindre, Labo identique, dessin dense, changement de profil, lecture et projection. Équilibrée 1 280 × 800, Ultra 2 560 × 1 440, Éco à dimensions réelles du téléphone. Tester les paliers dans les deux sens.
- **Cibles proposées** — Sur RTX, Équilibrée p95 ≤ 18 ms et moins de 1 % au-delà de 33,3 ms. Pour le téléphone en Éco, p95 ≤ 35 ms après dix minutes, ratio de temps ≥ 0,95 à vitesse normale. Sur PC, viser un premier geste pris en compte sous 33 ms au p95, hors présentation. Fixer un budget de démarrage après les trois mesures à froid.
- **Décision** — Une optimisation doit dépasser la dispersion des répétitions et apporter ≥ 10 % sur le coût ciblé ou ≥ 1 ms sur le p95 complet. Si l’affichage plafonne, utiliser les valeurs GPU brutes ou un scénario plus lourd. Refuser toute perte visuelle non annoncée, régression de latence > 5 % confirmée ou changement de comportement physique non documenté.

### P2 · Trois optimisations isolées — 3–6 j, après P1

| Hypothèse à vérifier | Expérience à une variable | Risque et décision |
|---|---|---|
| Le MPM pur paie pour des champs invisibles | Tracer les lectures des textures de vitesse, encre, solides et arrière-plan. Sans vent, médias, couplages ni surimpression, comparer à une voie simplifiée qui préserve collisions, gestes et fond. Réactiver les champs proprement si une option en a besoin. | Un champ devenu visible ne doit pas revenir figé. Ne rien désactiver tant que le rendu et les usages ne sont pas prouvés équivalents. |
| Le coût des transferts domine à 500 000 particules | En Équilibrée, 10 sous-pas × 4 dispatchs et au plus 135 millions d’additions atomiques P2G par image avant rejets. Mesurer la distribution des contributions par nœud. Essayer un regroupement local par tuile seulement si la contention est observée. | Comparer aussi les faibles densités et le coût de classement. Conserver l’implémentation actuelle si le gain dépend d’un cas artificiel ou déplace les fronts. |
| La file est trop sérialisée sur certaines machines | Comparer [l’attente actuelle](web/app.js#L2675) à deux images en vol au maximum, avec uniformes par soumission, rattrapage borné et synchronisation explicite aux lectures, captures, changements de scène et pertes de périphérique. | Mesurer p95 de latence du trait et mémoire, y compris à 60 Hz. Abandonner si la file augmente le retard. Maintenir une image en vol pour le Labo et l’export avant preuve de parité. |

Ordre conseillé sur la RTX, mesurer les transferts MPM puis la voie simplifiée. La file est moins prioritaire tant que le rythme plafonne. Tester `shader-f16` uniquement sur des données de rendu tolérantes et garder une voie classique. Aucune conversion automatique des accumulateurs de pression, contraintes ou masses.

### P3 · Mémoire et qualité effective — 3–6 j, après A3 et P1

1. **Compter.** Déclarer les allocations de chaque texture et tampon avec taille, format, capacité et propriétaire. Séparer espace logique, capacité réservée, pic temporaire et mesure système. Pour le Labo, cumuler A et B. Les 158/315 Mio observés dans le panneau ne couvrent que l’historique.
2. **Libérer.** Contrôler [la croissance des tampons MPM](web/mpm.js#L1674), les groupes de liaison qui conservent leurs références et les ressources de surface allouées même en bifluide. Décaler l’allocation de surface jusqu’au premier matériau qui la consomme. Remplacer puis libérer les anciennes ressources après leur dernière utilisation. L’absence de destruction explicite ne prouve pas une fuite.
3. **Tester les pics.** 30 cycles Soie → Essaim → MPM 500k → Labo → Soie, redimensionnement, 20 s de délai du Labo et marge de stabilisation. Vérifier absence de dérive des compteurs après chauffe et de ressources actives orphelines. Tester un échec d’allocation sans abandonner le document.
4. **Résoudre le profil.** Une seule fonction fournit valeurs demandées, effectives et motif de plafonnement, utilisée par la galerie, le lecteur, l’export et le panneau. Le chemin Équilibrée → Éco doit converger avec la sélection directe en Éco. Préserver la demande de 500 000 au retour. Avertir si un changement de nombre réinitialise la matière.
5. **Auto facultatif.** Seulement après échec des budgets sur un appareil cible. Sur plusieurs fenêtres de mesure, diminuer d’abord les échantillons de lumière, puis le halo et la résolution de présentation. Remontée plus lente que la descente. Geler pendant export, comparaison, enregistrement et mesure scientifique. Ne toucher ni à la grille physique, ni aux particules, ni au pas sans consentement explicite. Afficher ce qui a changé et permettre le verrouillage.

<a id="physique"></a>
## 7. Physique, vérification et choix de technologie

### Q1 · Banc de référence numérique — 4–7 j pour le premier périmètre, après F4 et P1

- **Fluide MAC.** Reprendre [inspect](web/solver.js#L938) sur une boîte fermée, une injection et un cylindre. Suivre divergence RMS et maximale, vitesse normale sur paroi, flux et énergie. Comparer Jacobi, SOR et multigrille à coût égal, puis à résidu égal. Distinguer une tolérance sur cas contrôlé d’une vérité sur un modèle réel.
- **MPM.** Créer un jeu de petites entrées CPU en double précision, y compris repos, compression, cisaillement, impacts et déformation presque singulière. Comparer les kernels WGSL réels sur un petit tampon en lecture différée. Distinguer cas réguliers et protections. Pour les cas réguliers, commencer à `|gpu-ref| ≤ 1e-6 + 1e-4 × |ref|`. Ajuster par grandeur et publier les écarts.
- **Bifluide.** À 0,5/1/2/3 s suivre les centroïdes des deux phases, la largeur de la zone mélangée, le nombre de particules actives et les valeurs non finies avant correction. Pour le barrage, relever le front et la première collision. Inclure les deux préréglages dans la suite locale. L’image seule ne détecte pas un décalage d’horloge.
- **Étalonnage ultérieur.** Reprendre [la section 7 de la roadmap Opus](ROADMAP-OPUS.md#L124) pour PhysStudio, hors ligne, après vérification de la révision et des conventions 2D/3D. Ajouter progressivement l’angle du sable et la plasticité de la neige. Les pics stylisés du ferrofluide ne doivent pas être présentés comme une mesure de tension superficielle sans modèle dimensionné.
- **Soufflerie.** Fixer la fenêtre d’établissement, puis mesurer sur plusieurs périodes. Tester 30/60/120/165 Hz et le retard volontaire. Rapporter Re, St, coefficients de pression et limites 2D. La condition actuelle de pas fixe exige un obstacle, alors que Turbine déclare `obstacle: "none"`. Comparer explicitement Turbine et cylindre avant d’unifier leur calendrier.

### Rattle · Décision technique

**Décision proposée** — Conserver JavaScript et WGSL pour l’application, adopter des contrats testables dès F0, réserver Rattle à un éventuel essai numérique indépendant. Aucun bénéfice de cadence démontré pour Sillage. Aucun outil Rattle installé ou exécuté pendant cet audit.

- Le [dépôt officiel d’Anthropic à la révision consultée](https://github.com/anthropics/rattle/tree/3237c1496bb7566637d2bacf51c67d8c984d4e56) décrit un langage proche de Rust et un assistant de preuve, AnTT. Le projet est un aperçu de recherche non maintenu. Ses auteurs déconseillent son emploi en production et documentent les limites de confiance.
- Le [guide de construction](https://github.com/anthropics/rattle/blob/main/rattle/README.md#limitations) indique Linux x86‑64, AVX2, Bazel et, pour la compilation depuis les sources, 32 Gio et quatre à six heures estimées par les auteurs. Le compilateur ne cible ni WGSL, ni les navigateurs de Sillage, ni directement les applications Windows ou Apple Silicon. Un éventuel essai sur Linux x86‑64 exige de vérifier les prérequis locaux.
- Le [lanceur de rayons vérifié](https://github.com/anthropics/rattle/blob/main/rattle/examples/ray_tracer/README.md) illustre la séparation entre modèle mathématique, approximation numérique et réalisation machine. Une preuve portant sur ce code ne couvre ni les calculs WGSL de Sillage ni les pilotes. Le passage par une bibliothèque externe ne transfère pas automatiquement les garanties. Voir les [hypothèses et questions ouvertes](https://github.com/anthropics/rattle#security-considerations).

**Cas concret où cette méthode est utile.** Dans [p2g](web/mpm.js#L623), le commentaire attribue l’absence de débordement à la borne de chaque contribution. Il faut aussi borner leur somme. À l’échelle 65 536, une composante de quantité de mouvement peut ajouter 8 × 65 536 = 524 288 par contribution. Un entier signé 32 bits accepte au plus 4 095 contributions positives de cette taille. La 4 096e atteindrait 2³¹. Pour la masse bornée à 2, le plafond conservateur est 16 383 contributions maximales. Ces calculs identifient une hypothèse manquante. Aucun débordement en scène réelle n’a été observé.

| Étape | Livrable local | Poursuivre si… |
|---|---|---|
| Q1a, avant Rattle | Tester avec entiers larges la somme quantifiée, les signes et les cas limites. En mode diagnostic GPU compter les contributions maximales par nœud et les bornes en valeur absolue, sans faire déborder le compteur de diagnostic lui-même. | Un invariant précis manque encore ou le test révèle une marge insuffisante. |
| Étude isolée, plafond de 2 jours humains hors compilation | Sur un jeu d’entrées synthétiques de confiance, écrire un petit accumulateur CPU et son contrat. Si la somme des valeurs absolues quantifiées est ≤ 2³¹−1, prouver que tout ordre d’addition reste dans les bornes et donne la même somme. Inclure les contre-exemples hors domaine. | Le contrat est vérifié, relisible, reproductible hors ligne après préparation et plus utile qu’un test exhaustif du domaine borné. |
| Retour éventuel | Reporter hypothèses, bornes et cas de test dans les tests JS/CPU et comparer aux sorties WGSL. Si nécessaire, tester une accumulation par blocs avec contrôle de plage. | Le shader respecte les hypothèses **mesurées**. La preuve reste limitée au modèle CPU. Aucun remplacement du noyau à partir du seul résultat de l’étude. |

**Arrêt immédiat** si l’effort consiste à dupliquer l’application, si la compilation dépasse le budget d’étude ou si le modèle ignore le point à vérifier. Les tests de bornes restent utiles seuls. Une égalité bit à bit CPU/GPU pour tout le MPM demanderait aussi de traiter les étapes flottantes, les arrondis et les mises à jour de particules.

**Source d’inspiration plus pragmatique : `cargo-antt` (AnTT sur Rust standard).** L’approche de [Gavin Ray (`cargo-antt`)](https://gavinray97.github.io/blog/bringing-anthropics-rattle-proof-checker-rust) consiste à garder du **Rust standard** (compilé normalement avec `cargo build`, annotations effacées à l’exécution) et à ne brancher Charon → Aeneas (`-emit-pure-json`) → AnTT qu’en vérification hors ligne. Trois principes en sont **directement transposables dès aujourd’hui dans Sillage** (en JS/WGSL, sans dépendance lourde) :

1. **Obligations linéaires de ressources (`#[linear]` · `#[produces]` / `#[consumes]`)** — Empêcher par construction les fuites d’appariement qui surviennent sur retour anticipé ou exception : `pushErrorScope` / `popErrorScope` (corrigé en A3), `mapAsync` / `unmap` des requêtes GPU, `createImageBitmap` / `.close()`, création / `.destroy()` des tampons et textures lors d’un redimensionnement ou de la sortie du Labo (`P3`). En JS, cela se traduit par de petits garde-fous `withErrorScope` / `using`-like à fermeture garantie.
2. **Décodeurs *fail-closed* & invariants de bornes (`pure.py`, `byterange`, `Meter`)** — Valider en-tête, version, clés, bornes et types avant toute mutation d’état, et refuser toute forme inconnue (`validateProject` en C1, invariant `used <= capacity` par groupe complet dans [strokes.js](web/strokes.js), bornes d’accumulateurs entiers MPM en Q1a, sentinelles d’uniformes en A2).
3. **Frontière IR JSON versionnée sans forker le cœur (`-emit-pure-json`)** — Exposer un instantané JSON versionné propre (projet v2, plan d’image `A2`, traces de pas `F0`) que des validateurs externes, tests de propriétés ou une petite crate Rust vérifiée par `cargo-antt` peuvent auditer indépendamment, sans jamais alourdir le moteur WebGPU.
4. **Migration incrémentale fonction par fonction ([Anveio/typescript-rattle](https://github.com/Anveio/typescript-rattle))** — Ce pont TypeScript 7.1 / Bun montre qu’il n’est pas nécessaire de réécrire une application pour prouver ses calculs entiers critiques : on peut isoler une seule fonction totale pure (ex. `frame_count`, `gifFrameDelaysCs`, `strokeGroupBudget`, `mpmAtomicBoundCheck`) avec ses clauses `requires`/`ensures` tout en gardant tous ses appelants en JS/TS. [web/contracts.js](web/contracts.js) et [tests/inventory.mjs](tests/inventory.mjs) adoptent dès maintenant cette découpe en JS pur (zéro outil de build requis), prête pour une vérification formelle ultérieure si besoin.

**Rune et Rust** — Aucune migration nécessaire pour les jalons ci-dessus. Si un coût lié à l’hôte est isolé, comparer dans une branche dédiée une scène, une entrée stylet, un export et la mémoire à shader identique. Un port complet requiert une amélioration mesurée et la parité des usages. Préserver le WebGPU autonome et le shell actuel pendant l’étude.

<a id="sorties"></a>
## 8. Export, diffusion et reprise

### E1 · Une boucle fidèle — 5–8 j, après F4 et A2

1. **Correctif court à avancer en J1 (fait).** Dans [loop-export.js](web/loop-export.js#L275), répartir les centièmes GIF par différence d’arrondis cumulés. Pour l’image i à 24 Hz, employer `round((i+1)×100/24) − round(i×100/24)`. [gif-encoder.js](web/gif-encoder.js) accepte déjà un tableau de délais. Sur 96 images, 80 délais de 4 et 16 de 5 centièmes donnent exactement 4 s. Vérifier également 6 et 8 s.
2. **Choix du point de départ.** Proposer « début de la scène », « prise » ou « instant marqué » selon les données disponibles. Préparer l’état d’export à part. Si un second solveur excède le budget, utiliser un état restaurable ou la relecture. En l’absence de reprise fiable, prévenir avant de faire avancer la scène.
3. **Séparer les traitements.** L’amorçage alimente le fondu, sa durée ne doit pas se retrouver dans la durée annoncée. Distinguer « boucle avec fondu », « aller-retour » et « séquence sans transition ». Réserver le terme périodique aux séquences dont les états et les vitesses raccordent. Éviter les silhouettes doublées en privilégiant une coupe choisie au minimum d’écart entre extrémités.
4. **Temps et mémoire.** Remplacer les attentes liées à l’horloge murale par une suite d’images horodatées pour l’export précis si le navigateur, le codec et un conteneur validé le permettent. Maintenir MediaRecorder pour la capture directe. À 2 560 × 1 440, 45 images RGBA8 représentent environ 633 Mio bruts. Mesurer les copies réelles et plafonner les images en attente. Tester l’encodage GIF progressif pour éviter de conserver toutes les images.
5. **Acceptation.** Décoder les fichiers et vérifier cadence, durée, taille, nombre d’images et première/dernière image. GIF à ± 1 centième, vidéo à ± 1 image sur le chemin précis. Contrôler absence d’image noire, de double contour gênant et d’interface. Tester arrêt à 10 %, 50 % et pendant l’encodage. Après succès, erreur ou annulation, document, horloge, pause et sélection reviennent à leur état initial.

### E2 · Cadrage et livraison — 4–7 j, après G3 et E1

- Proposer format de la toile, carré, paysage 16:9 et vertical 9:16. Superposer les guides sans modifier les coordonnées du fluide. Choisir explicitement recadrage ou marges, point d’ancrage et taille de sortie. Conserver la résolution physique du solveur quand seule la sortie change.
- Afficher dimensions effectives, transparence, profil couleur, cadence, format de fichier réel et mémoire estimée. Désactiver les options impossibles avec leur raison. Réserver la haute résolution à une cible dédiée. Ne promettre aucune définition supplémentaire au-delà d’un simple rééchantillonnage non signalé.
- Ajouter une planche de contacts de quatre instants et une fiche de recette facultative avec version, graine et modifications. Distinguer les droits et crédits d’inspiration dans l’aide. Exclure les informations locales et les médias du partage de paramètres.
- **Validation** — Labo A/B, composition verticale avec cercle non déformé, pinceau en bordure, image transparente relue dans une autre application, orientation mobile et zoom. Contrôler l’absence de bandes de recadrage imprévues, la position des sujets et le rendu des tons moyens.

### E3 · Projecteur et shell natif — 2–4 j, après A2 et C3

- Nommer clairement les deux chemins de [output.js](web/output.js), copie du flux et seconde simulation. Préférer la copie quand la fidélité exacte du geste ou des médias est essentielle. Dans l’autre cas, synchroniser numéro de séquence, graine, temps, événements et changements de profil. Signaler les entrées absentes.
- Tester ouverture tardive, masquage de l’atelier, fermeture de la projection, reprise, perte de l’écran externe et changement de DPI. Vérifier le nettoyage des pistes et des abonnements. Mesurer dérive et coût d’un second solveur sur dix minutes.
- Vérifier les messages de [bridge.js](web/bridge.js) et les actions de [native/App.tsx](native/App.tsx), disponibilité des menus et retour clavier. Prévoir un test sans hôte et un hôte aux capacités partielles. Les archives statiques doivent rester autonomes.
- **Sortie** — Aucune commande visible sur le projecteur, aucune activation implicite de média. Distinguer ouverture de la fenêtre, réception d’événements et fidélité observée sur l’écran cible.

<a id="validation"></a>
## 9. Validation et ordre de livraison

### V1 · Recette finale — 3–6 j, critères appliqués dès le premier lot

| Environnement | Parcours obligatoire | Preuve |
|---|---|---|
| Windows, Chrome RTX 4080 | Démarrage froid, 53 rendus et Labo, F1–F4, export et benchmarks | Résultats locaux, JSON, extraits de mouvement utiles, fichiers décodés |
| Windows Native Shell / GPUI | Clavier, stylet, DPI, menus, reprise, export et projection | Essai réel du shell et du dialogue de fichier |
| Mac mini M4 | WebGPU, mémoire partagée, transparence, trackpad et codecs | Même prise, temps et résolution réelle |
| GPU intégré et téléphone WebGPU | Éco, chaud après 10 min, rotation, contacts, interruption, récupération | Appareil, mémoire, cadence et comportement thermique |
| Linux si distribution ciblée | Chargement local, WebGPU, clavier et sortie | Adaptateur annoncé, capacités et limites |
| Distribution statique et aperçu T3 | Modules, WGSL, vignettes, liens et projet en contexte neuf | Comparaison au manifeste et essai dans chaque hôte visé |

Toute la validation automatisée s’exécute localement. Pour le navigateur, Playwright, Chrome sans fenêtre, `headless: true`, `channel: 'chrome'`, `--enable-unsafe-webgpu` et `--ignore-gpu-blocklist`. Lire les états via `page.evaluate`. Réserver les images aux comparaisons graphiques et aux défauts. Déclarer explicitement tout environnement indisponible. Aucune publication ou modification d’audience implicite.

**Ordre des cinq premiers changements**, chacun réversible et testable indépendamment

1. F0, figer les recettes, le chargement via le serveur réel et le journal de pas. Conserver les reproductions séparées des tests qui passent déjà.
2. F1, corriger la reprise de Panache puis vérifier les sources supprimées et les anciennes compositions.
3. F2, réunir les choix d’itérations et rendre les comparaisons personnelles portables.
4. F3, livrer le signalement de surcharge et le traitement de groupes complets avant toute optimisation spatiale.
5. F4, corriger le temps MPM, puis intégrer le petit correctif de durée GIF d’E1 dans un changement isolé. Valider le fichier décodé avant de lancer les travaux de montage.

**Fiche à joindre à chaque lot** — Révision de départ et d’arrivée, cas utilisateur, hypothèse, fichiers, régressions possibles, procédure reproductible, avant/après, limites et repli. Joindre une comparaison au même instant pour une modification graphique. Garder la version antérieure si les seuils ne sont pas atteints ou si une prise connue ne se rouvre plus. Pour les formats de document, conserver l’original v1 et tester la migration sur copie.

**Critère de réussite final** — Une personne crée la séquence « Phare », la sauvegarde, la rouvre dans une autre session, remplace sa lumière à 2 s et livre une boucle de 6 s. Une autre personne peut reprendre les réglages, observer la différence dans le Labo et retrouver le geste sans dépendre de l’historique de la session précédente.

# Sillage — Feuille de route technique (Phases 1 à 4)

> **Base de référence vérifiée** : commit `d48e8d2` (*Fold Effects into the inspector, move sound and camera to the left*).  
> **Périmètre validé** : Phases 1, 2, 3 et 4 complètes — **sans WebMIDI ni MIDI Learn**.  
> **Cible de performance** : **≥ 60 IPS** (`≤ 16,6 ms` / image, budget GPU calcul + rendu `≤ 10 ms`) sur toile `1280 × 800` (profil *Équilibrée*, WebGPU discret ou Apple Silicon), avec **zéro régression** sur les scènes, variations, soufflerie CFD et 20 expériences du laboratoire existantes.

---

## 0. Socle architectural vérifié (`d48e8d2`) et garde-fous

### 0.1 État actuel des fichiers clés

| Fichier | Rôle actuel (`d48e8d2`) | Contraintes critiques à respecter |
| --- | --- | --- |
| `serve.mjs` | Serveur HTTP local (`127.0.0.1:8731`) à **liste blanche stricte** (`Map files`) + route regex `/^\/presets\/([a-z0-9]+)\.webp$/` | Tout nouveau `.js`, `.wgsl`, `.html` ou asset dans `web/` **doit** être ajouté à `files`. Les clés de variations dans `looks` doivent rester **strictement `[a-z0-9]+`** (sans tiret ni underscore) pour servir `web/presets/<cle>.webp`. |
| `web/fluid.wgsl` | Solveur Navier-Stokes MAC, advection MacCormack, viscosité implicite, couleur transportée Beer-Lambert, flot optique caméra, rendu `display`, bloom, sunrays, AgX/HDR (`finishFrame`) | `Settings` fait actuellement **576 octets** (`144 × f32`, 36 `vec4f`, slots `0..143`). `obstacleExtra.w` (slot `131`) est libre (`0`). Bindings `@group(0)` : `0..8`. Modes de rendu `cfg.flags.y` : `0..11` (`9` réservé labo Stabilité). |
| `web/solver.js` | Orchestrateur WebGPU, allocation des textures (`d0/d1`, `v0..v3`, `p0`, `curl`, `c0/c1`, `photo`, `cam0/cam1/camFlow`, `sceneHDR`), `timestamp-query` (6 marqueurs), historique GPU 160 Mo (`snapshot`/`stepBack`), `inspect()`, `aero()` | `neon-regression.mjs` intercepte le bind group de `display` via la signature `has(4) && has(6) && has(7) && !has(5)` et lit les bindings `1` (`vel`) et `2` (`dye`). **Ne jamais supprimer ni réassigner les bindings `0,1,2,3,4,6,7` de `display`.** |
| `web/swarm.js` | Moteur volumétrique 2,5D SDF (Étoile 4 branches + couronne), jusqu’à `1 048 576` grains (`Grain` = 32 octets), splat atomique `320×200`, mip pyramide 4 niveaux, lancer de rayons auto-ombré 20 pas, bokeh macro, flou cinétique analytique | `SwarmParams` = 224 octets (`56 × f32`). Bindings `0..11`. |
| `web/particles.js` | Traceurs lagrangiens (200k → 1M grains, `Tracer` = 56 octets, modes couleur `0..4` dont bain moussant) avec confinement SDF strict | Conserver intact le confinement `sampleSolid(p).g > margin`. |
| `web/obstacles.js` | SDF analytique (cylindre, NACA 2415), EDT 2D exacte CPU (`edt2d`, Felzenszwalb-Huttenlocher), 11 maquettes, tamponnage de murs sur GPU (`rgba16float` : `isSolid, sdf, nx, ny`) | Exporter `edt2d` et `floatToHalf` pour réutilisation en Phase 2 (Essaim Texte/Logo). |
| `web/strokes.js` | Buffer GPU unique `maxStrokes = 256` (`Stroke` = 64 octets, binding `8`), symétries (`none..k6`), peigne, stylet, éléments persistants (`vortex=1, blackhole=2, jet=3, source=4, eraser=5`) | Réutilisable tel quel par Ferrofluide, Gray-Scott et MLS-MPM. |
| `web/index.html` | **Disposition `d48e8d2`** : **À gauche (machine & entrées)** : `#perfButton` (Calcul), `#perfProfile`, `#deviceButton` (Appareil), `#mediaButton` (`M`, Entrées : onglets `Son` / `Caméra`), `#presetButton` (`P`, galerie `#scenes`). **À droite (création)** : `#vectorsButton` (`A`), `#viewButton` (auto-rempli depuis `#settings [data-mode]`), `#labButton` (`L`), un **unique** bouton `#settingsButton` ouvrant l’inspecteur `#settings` à **6 onglets** (`color`, `fluid`, `aero`, `studio`, `tracers`, `effects` — *Effets replié dans l’inspecteur*), `#exportButton` (`Ctrl/⌘+E`), `#creditsButton` (`?`). **Dock gauche** (`#toolDock`), **barre basse** (`.playback`), **moniteurs** (`#monitors`). | Tout nouveau contrôle doit s’intégrer dans ces zones existantes (dossiers repliables `fieldset.folder`, sous-groupes contextuels `hidden`, aucune nouvelle barre ni débordement à `390 px`). |
| `web/settings.js` | Table déclarative `ranges`, `defaults`, `checks`, `selects`, `stringSelects`, persistance `localStorage` (`sillage.atelier.settings.v1`), `sync()` | Maintenir la rétrocompatibilité stricte des clés `localStorage` et des URL `#atelier=...`. |

### 0.2 Règles strictes WGSL & non-régression

1. **Mots réservés WGSL interdits** : ne jamais nommer de variable, champ de struct, paramètre ou binding `target`, `meta`, `active`, `self`, `in`, `out`, `type`, `ref`, `filter`, `move`, `set`, `mod`, `shared`, `smooth`, `pass`, `static`, `uniform`, `storage`. Privilégier `dstPos`, `goalBuf`, `simCfg`, `isEnabled`, `slotInfo`, `srcVel`, `dstVel`, `stageCfg`, `modeId`, `shapeId`.
2. **Allocation paresseuse (zéro coût hors utilisation)** : toute texture ou tout buffer spécifique à une nouvelle vue ou physique (combustion, Gray-Scott, Physarum, MLS-MPM, pétales, cibles CDF) n’est alloué qu’à la première activation et libéré ou sauté (`return` immédiat) lorsqu’inactif.
3. **Suite de non-régression obligatoire après chaque lot** :
   - Compilation WGSL sans erreur ni avertissement (`getCompilationInfo()`).
   - `.runtime/neon-regression.mjs` : 6 expériences fermées (`stability`, `heat`, `diffusion`, `residual`, `pressure`, `resolution`) + soufflerie von Kármán ($St \in [0{,}17 ; 0{,}19]$, `maxSolidNormalVel === 0`, fuite pigment/traceurs = `0`).
   - `.runtime/qa.mjs pixels`, `.runtime/studio-check.mjs`, `.runtime/studio-ui.mjs`, `.runtime/bridge-check.mjs` et vérification responsive `390 px`.

---

## 1. Tableau de bord des phases et étiquettes d’effort

> **Convention d’effort** :  
> - `[Neon Medium]` : plomberie JS/WebGPU, intégration UI/settings, shaders directs ou effets de complexité modérée.  
> - `[Neon High]` : réservé aux solveurs et shaders mathématiquement exigeants (LIC bidirectionnel, caustiques/dispersion, Rosensweig PBR, combustion corps noir auto-ombrée, morphing CDF GPU/CPU, Gray-Scott couplé, Physarum bidirectionnel, MLS-MPM 2D P2G/G2P/SVD, suivi BPM/drops temps réel).

| Phase | Sous-tâche | Effort | Dépendances |
| --- | --- | --- | --- |
| **Phase 1** | **1.0** Socle uniformes `Settings` (624 o) & `binding(9)` `display` | `[Neon Medium]` | `d48e8d2` |
| **Phase 1** | **1.1** Mode Schlieren (mode `12`) | `[Neon Medium]` | 1.0 |
| **Phase 1** | **1.2** Mode LIC — Line Integral Convolution (mode `13`) | `[Neon High]` | 1.0 |
| **Phase 1** | **1.3** Mode Verre liquide & Caustiques (mode `14`) | `[Neon High]` | 1.0 |
| **Phase 1** | **1.4** Mode Ferrofluide & Métal liquide (mode `15`) | `[Neon High]` | 1.0 |
| **Phase 1** | **1.5** Mode Combustion & Corps noir (mode `16`) | `[Neon High]` | 1.0 |
| **Phase 2** | **2.1** Architecture `GoalSample` & morphing générique de l’essaim | `[Neon Medium]` | `d48e8d2` |
| **Phase 2** | **2.2** Formes géométriques (Étoile, Tore, Galaxie, Rosace) + morphing | `[Neon High]` | 2.1 |
| **Phase 2** | **2.3** Mode Texte en direct (EDT 2D + CDF 2D + relief velours) | `[Neon High]` | 2.1 |
| **Phase 2** | **2.4** Mode Logo SVG / PNG (glisser-déposer + CDF alpha/couleur) | `[Neon Medium]` | 2.1, 2.3 |
| **Phase 2** | **2.5** Mode Silhouette Webcam en direct (CDF 100 % GPU) | `[Neon High]` | 2.1 |
| **Phase 3** | **3.1** Réaction-Diffusion Gray-Scott couplée + relief 2,5D | `[Neon High]` | 1.0 |
| **Phase 3** | **3.2** Physarum 250k–500k agents (couplage bidirectionnel fluide) | `[Neon High]` | 1.0 |
| **Phase 3** | **3.3** MLS-MPM 2D surface libre (Eau, Sable, Gelée, Neige + SDF) | `[Neon High]` | 1.0 |
| **Phase 3** | **3.4** Corps flottants rigides (Pétales & Confettis dans tourbillons) | `[Neon Medium]` | `d48e8d2` |
| **Phase 3** | **3.5** Orchestration multi-physique, UI & historique | `[Neon Medium]` | 3.1–3.4 |
| **Phase 4** | **4.1** Auto-VJ synchro BPM & détection de drops (sans MIDI) | `[Neon High]` | `d48e8d2` |
| **Phase 4** | **4.2** Sortie plein écran détachée (Dual-Screen / Projecteur / OBS) | `[Neon Medium]` | `d48e8d2` |
| **Phase 4** | **4.3** Export Boucle parfaite (MP4/WebM + GIF pur JS) | `[Neon Medium]` | `d48e8d2` |
| **Phase 4** | **4.4** Galerie de préréglages, vignettes `.webp` & suite de régression | `[Neon Medium]` | Phases 1–4 |

---

## 2. Phase 1 — Optique, Soufflerie 2.0 & Matériaux 2,5D

### 1.0 Socle uniformes & pipeline multi-mode `[Neon Medium]`

- **Fichiers à modifier** : `web/fluid.wgsl`, `web/solver.js`, `web/settings.js`, `web/index.html`, `web/app.js`.
- **Architecture GPU** :
  - Étendre `struct Settings` dans `web/fluid.wgsl` de `576` à **`624` octets** (`Float32Array(156)` dans `web/solver.js`, buffer `size: 624`) en ajoutant **à la fin** (aucun décalage des slots `0..143`) :
    - `144..147` `optLab: vec4f` — `[schlierenAngleRad, schlierenGain, licLength, licContrast]`
    - `148..151` `material: vec4f` — `[matVariant, iorOrMagGain, dispersionOrSpikeFreq, roughnessOrCausticGain]`
    - `152..155` `combustion: vec4f` — `[ignitionThresh, burnRate, tempScale, sootOpacity]`
  - Utiliser `obstacleExtra.w` (slot `131`, actuellement `0`) pour transporter un bitmask/entier `extraFlag` (ex. `1` = source Schlieren pression, `2` = source Caustiques webcam, `4` = combustion active).
  - Ajouter `@group(0) @binding(9) var extraTex: texture_2d<f32>` dans `web/fluid.wgsl`, et étendre `kernels.display` à `[0, 1, 2, 3, 4, 6, 7, 9]` (dans `solver.js`, tableau `ids` étendu avec un 10e élément `fields.x ?? "empty"`). Les bindings `0,1,2,3,4,6,7` restent strictement inchangés → `neon-regression.mjs` intact.
  - Mettre à jour les listes de modes dans `solver.js` (`artistic`, `paperLike` dans `finishFrame`), `settings.js` (modes autorisés `0..8, 10..16`, libellés `#field`).
- **Placement UI (`d48e8d2`)** :
  - Ajouter les 5 boutons `data-mode="12"` à `"16"` dans `#color` → `Visualisation` (`.modes`). Le menu supérieur `#viewMenu` (`#viewList`) les récupère automatiquement au démarrage via `app.js:1247`.
- **Budget & garde-fous** : surcoût `0,00 ms` sur les modes `0..11`.

---

### 1.1 Mode Schlieren (couteau de Foucault optique, mode `12`) `[Neon Medium]`

- **Fichiers à modifier** : `web/fluid.wgsl`, `web/solver.js`, `web/settings.js`, `web/index.html`.
- **Architecture GPU** :
  - Mode `cfg.flags.y == 12` dans `shade(uv)` / `display`.
  - Échantillonnage du champ scalaire $\phi$ selon `schlierenSource` (`cfg.material.x`) :
    - `0` : densité optique `dye.x` (filets de fumée et panaches thermiques),
    - `1` : pression hydrodynamique `pressure.x` (ondes de pression et tourbillons de von Kármán même sans fumée),
    - `2` : hybride `0.65 * dye.x + 0.35 * pressure.x * 0.08`.
  - Gradient centré normalisé à la grille `1280×800`, projeté sur le vecteur couteau $\mathbf{k} = (\cos\theta, \sin\theta)$ (`cfg.optLab.x`) :
    $$g = \mathbf{k} \cdot \nabla\phi, \qquad I = \text{clamp}\!\left(0.5 + \frac{\text{gain}}{\pi}\operatorname{atan}\!\left(k_s \cdot g\right),\; 0,\; 1\right)$$
  - Option *Schlieren couleur* (couteau arc-en-ciel quand `cfg.grading.w > 0` ou palette ≠ `graphite`) vs *Schlieren laboratoire* (gris argent / sépia haute dynamique).
  - Traitement `paperLike` dans `finishFrame` quand en mode monochrome (`bloom = 0` par défaut sauf activation explicite).
- **Placement UI (`d48e8d2`)** :
  - Bouton `Schlieren` (`data-mode="12"`) dans `#color` (`.modes`) **et** raccourci direct dans `#aero` → `Écoulement` (`.view-modes`, passer la grille CSS de 4 à 3 colonnes sur 2 lignes : Fumée, Vitesse, Pression, Néon, Schlieren, LIC).
  - Sous-groupe contextuel `#schlierenGroup` dans `#color` (affiché si `mode === 12`) : sélecteur `#schlierenSource` (`Densité`, `Pression`, `Hybride`), curseurs `schlierenAngle` (`0–360°`), `schlierenGain` (`0,2–4×`).
- **Budget & garde-fous** : `< 0,15 ms` fragment @ `1280×800`, aucune texture supplémentaire.

---

### 1.2 Mode LIC — Line Integral Convolution (mode `13`) `[Neon High]`

- **Fichiers à modifier** : `web/fluid.wgsl`, `web/solver.js`, `web/settings.js`, `web/index.html`, `web/style.css`.
- **Architecture GPU** :
  - Texture de bruit haute fréquence `licNoise` (`512×512`, `rgba16float`, générée une seule fois par un nouveau kernel compute `seedLicNoise` au premier passage en mode `13` : bruit blanc/bleu lissé + fréquence radiale, stockée dans `textures.licNoise` et liée sur `extraTex` `@binding(9)`).
  - Dans `display` (`cfg.flags.y == 13`) : intégration bidirectionnelle RK2 sur la ligne de courant passant par `uv` dans `vel` :
    - $N = \text{clamp}(\text{u32}(\text{cfg.optLab.z}), 8u, 24u)$ pas en avant et $N$ pas en arrière, pas $\Delta s = \text{texelSize} \times 1.25$ le long de $\hat{\mathbf{v}} = \mathbf{v} / \max(\|\mathbf{v}\|, \varepsilon)$.
    - Arrêt propre aux obstacles solides (`cfg.obstacleExtra.y > 0.5 && sampleSolid(p).g <= 0.0`) et aux bords du domaine.
    - Pondération par fenêtre de Hann + modulation de phase animée $w_k(t) = \text{hann}(k) \cdot \left(0.65 + 0.35\cos(0.6\,k - 4.5\,t)\right)$ pour rendre visible le **sens d’écoulement** (aval/amont) en temps réel !
    - Contraste sigmoïde (`cfg.optLab.w`) + colorisation au choix : vitesse (`length(v)`), vorticité locale, ou teinte de palette (`spectrum`).
- **Placement UI (`d48e8d2`)** :
  - Bouton `LIC` (`data-mode="13"`) dans `#color` (`.modes`) **et** dans `#aero` → `Écoulement` (`.view-modes`).
  - Sous-groupe contextuel `#licGroup` dans `#color` (affiché si `mode === 13`) : curseurs `licSteps` (`8–24`), `licContrast` (`0,5–3×`), interrupteur `licAnimate` (flux animé), sélecteur `licTint` (`Vitesse`, `Vorticité`, `Monochrome`).
- **Budget & garde-fous** : 32 à 48 lectures filtrées par pixel (`licNoise` + `vel`), `~0,6–1,1 ms` @ `1280×800` (profil Éco plafonné à 12 pas max). Zéro impact sur les autres modes.

---

### 1.3 Mode Verre liquide & Caustiques (mode `14`) `[Neon High]`

- **Fichiers à modifier** : `web/fluid.wgsl`, `web/solver.js`, `web/settings.js`, `web/index.html`, `web/app.js`.
- **Architecture GPU** :
  - Source réfractée liée sur `extraTex` (`@binding(9)` dans `display`) selon `causticsSource` (`cfg.material.x`) :
    - `0` : photo chargée (`textures.photo`, si présente),
    - `1` : webcam en direct (`textures["cam" + cameraIdx]`, si active),
    - `2` (ou repli automatique) : fond de studio caustique procédural (damiers optiques doux + dégradé de palette) afin que le mode soit immédiatement spectaculaire sans photo ni caméra.
  - Champ de hauteur fluide $h(\mathbf{u}) = 0.78 \cdot \text{dye}(\mathbf{u}).x + 0.22 \cdot \text{clamp}(\text{pressure}(\mathbf{u}).x \cdot 0.04, -1, 1)$.
  - Normale 2,5D $\mathbf{n} = \text{normalize}(-s_n \nabla h, 1)$ et **réfraction chromatique RGB** (Cauchy) :
    - $\mathbf{u}_R = \mathbf{u} - \Delta_R$, $\mathbf{u}_G = \mathbf{u} - \Delta_G$, $\mathbf{u}_B = \mathbf{u} - \Delta_B$ avec $\Delta_c = \eta_c \cdot \mathbf{n}_{xy}$ et écart de dispersion `cfg.material.z`.
  - **Caustiques analytiques par convergence du Hessien 2D** :
    - Calcul des dérivées secondes $(h_{xx}, h_{yy}, h_{xy})$ par différences finies sur 9 points, évaluation du déterminant Jacobien du faisceau réfracté $J_{\text{ray}} = |(1 + \alpha h_{xx})(1 + \alpha h_{yy}) - (\alpha h_{xy})^2|$, intensité caustique $C = \text{clamp}(1 / \max(J_{\text{ray}}, 0.14) - 1, 0, 5)$ avec léger décalage spectral RGB pour des arcs caustiques irisés réalistes !
    - Ajout de la réflexion de Fresnel (Schlick $F_0 = 0.04$) + reflet spéculaire GGX vers le soleil déplaçable (`cfg.sun.xy`).
- **Placement UI (`d48e8d2`)** :
  - Bouton `Caustiques` (`data-mode="14"`) dans `#color` (`.modes`).
  - Sous-groupe contextuel `#causticsGroup` dans `#color` (affiché si `mode === 14`) : sélecteur `#causticsSource` (`Auto`, `Photo`, `Caméra`, `Studio`), raccourci bouton `Charger une photo` (réutilise `#photoFile`), curseurs `causticIor` (`1,05–2,0`), `causticDispersion` (`0–2×`), `causticGain` (`0–3×`).
- **Budget & garde-fous** : `~0,45 ms` @ `1280×800`, 100 % fragment + réutilisation directe des textures `photo` et `cam0/cam1` déjà gérées par `solver.js`.

---

### 1.4 Mode Ferrofluide & Métal liquide (mode `15`) `[Neon High]`

- **Fichiers à modifier** : `web/fluid.wgsl`, `web/solver.js`, `web/settings.js`, `web/index.html`.
- **Architecture GPU** :
  - Nouvelle passe compute légère `ferroHeight` (`640×400` standard, `320×200` éco, `rgba16float` stockée dans `textures.ferroMap`, allouée à la demande) :
    - Bindings : `[0, 1, 2, 5, 6, 7, 8]` (`cfg`, `vel`, `dye`, `result`, `linearSampler`, `solid`, `strokes`).
    - Calcule le potentiel magnétique $B(\mathbf{u})$ créé par le pointeur actif (`strokes` de type `0`) et les éléments persistants (`vortex`, `blackhole`, `source`, `jet`) : $B(\mathbf{u}) = \sum_i \frac{s_i}{r_i^2 + r_0^2}$.
    - Au-delà du seuil critique de Rosensweig $B > B_c$, génère un motif hexagonal de pics magnétiques orientés radialement autour des pôles et légèrement advectés par la vitesse locale :
      $$H_{\text{spike}}(\mathbf{u}) = A_{\text{mag}} \cdot \text{smoothstep}(B_c, 3 B_c, B) \cdot \left[\frac{1}{3}\sum_{m=0}^{2}\cos\!\left(\mathbf{k}_m \cdot \mathbf{u}_{\text{warp}}\right)\right]_+^{2.2}$$
    - Combine le relief fluide (`dye.x`) et `H_spike`, écrit `(height, nx, ny, magMask)` dans `ferroMap` (lié sur `extraTex` `@binding(9)` de `display`).
  - Rendu PBR 2,5D dans `display` (`cfg.flags.y == 15`) :
    - 4 variantes (`ferroPreset` dans `cfg.material.x`) :
      - `0` **Ferrofluide noir** (albédo `#050608`, $F_0 = 0.08$, pics Rosensweig accentués, reflets studio froids),
      - `1` **Mercure** (métal liquide $F_0 = (0.95, 0.96, 0.98)$, rugosité `0.06`),
      - `2` **Or liquide** ($F_0 = (1.0, 0.78, 0.34)$, rugosité `0.12`),
      - `3` **Nacre / Bismuth** (Fresnel métallique + interférence de film mince sur angle rasant).
    - Environnement **HDRI synthétique analytique** (softbox zénithale, bande d’horizon studio, deux rim-lights colorés pilotés par la palette active, aucune image externe requise) + BRDF GGX Cook-Torrance vers `cfg.sun.xy`.
    - Compatible AgX + Bloom + HDR étendu (`artistic = true`).
- **Placement UI (`d48e8d2`)** :
  - Bouton `Ferrofluide` (`data-mode="15"`) dans `#color` (`.modes`).
  - Sous-groupe contextuel `#ferroGroup` dans `#color` (affiché si `mode === 15`) : sélecteur `#ferroPreset` (`Ferrofluide`, `Mercure`, `Or liquide`, `Nacre`), curseurs `ferroMag` (`0–2,5×`), `ferroFreq` (`15–90` fréquence des pics), `ferroRoughness` (`0,03–0,55`).
- **Budget & garde-fous** : passe `ferroHeight` `~0,25 ms` + fragment PBR `~0,35 ms` = `~0,60 ms` total @ `1280×800`. Aucun changement sur les autres modes.

---

### 1.5 Mode Combustion & Corps noir (mode `16`) `[Neon High]`

- **Fichiers à créer / modifier** :
  - **Modifier** : `web/fluid.wgsl`, `web/solver.js`, `web/settings.js`, `web/index.html`.
- **Architecture GPU** :
  - Paire de textures ping-pong `comb0`/`comb1` (`rgba16float`, résolution `min(inkSize, [640, 400])`, allouées paresseusement uniquement quand `mode === 16`) + texture d’auto-ombrage `combShadow` (`320×200`, `rgba16float`).
  - Canaux `comb` : `.r` = carburant $F$, `.g` = température normalisée $T \in [0, 6]$, `.b` = suie/fumée opaque $S$, `.a` = taux de réaction instantané $\dot{\omega}$.
  - **3 nouveaux kernels compute** dans `web/fluid.wgsl` (exécutés en Pass 3 uniquement quand `mode === 16`) :
    1. `advectReactCombust` (bindings `[0, 1, 2, 3, 5, 6, 7, 8]`, où `dye` = `combSrc`, `aux` = `d` encre pour compatibilité) :
       - Advection semi-lagrangienne RK2 de $(F, T, S)$ par `vel` (confinement strict `solid` SDF).
       - Injection carburant + étincelle thermique par les `strokes` (pinceau, jets, sources, auto-émetteurs en scène Incandescence).
       - Cinétique d’Arrhenius bornée : $\dot{\omega} = k_{\text{burn}} \cdot F \cdot \text{smoothstep}(T_{\text{ign}}, T_{\text{ign}} + 0.45, T) \cdot \Delta t$, $F \leftarrow \max(0, F - \dot{\omega})$, $T \leftarrow T + 3.2\,\dot{\omega} - c_{\text{cool}} T \Delta t - c_{\text{rad}} \min(T^4, 80) \Delta t$, $S \leftarrow S + 0.85\,\dot{\omega} \cdot e^{-0.22 \Delta t}$.
    2. `combustBuoyancy` (ou couplage direct dans `advectVelocity` via `combSrc` sur `binding(2)` ou `aux` quand `mode === 16`) : applique la flottabilité ascendante proportionnelle à $(T - 0.15 S)$ sur `vel.y`, garantissant des panaches de flamme crédibles sans modifier le solveur de pression.
    3. `combustLight` (`320×200`, bindings `[0, 2, 5, 6, 7]` où `dye` = `combDst`) : lancer de rayons Beer-Lambert 14 pas vers `cfg.sun.xy` pour l’auto-ombrage de la fumée + diffusion douce de la lumière émise par les flammes voisines sur la suie (illumination interne chaude de la fumée par le feu !).
  - **Rendu corps noir de Planck dans `display` (`cfg.flags.y == 16`)** :
    - Conversion température physique $T_K = 900 + T \cdot 620\,\text{K}$ → chromaticité corps noir en linéaire HDR (fit analytique CIE $1000\text{ K} \to 6500\text{ K}$, intensité proportionnelle à $T^{3.2}$ pour un éclat naturel sous AgX + Bloom + HDR).
    - Composition physique fumée opaque + flamme : transmittance $\tau = \exp(-\sigma_s S)$, diffusion de la fumée éclairée par `combShadow` (lumière solaire + lueur interne des flammes) + émission corps noir transmise.
- **Placement UI (`d48e8d2`)** :
  - Bouton `Combustion` (`data-mode="16"`) dans `#color` (`.modes`).
  - Sous-groupe contextuel `#combustionGroup` dans `#color` (affiché si `mode === 16`) : curseurs `combIgnition` (`0,1–1,2`), `combBurnRate` (`0,5–5`), `combTempScale` (`0,5–2,5×`), `combSoot` (`0–3×`).
- **Budget & garde-fous** : `~0,45 ms` advection/réaction (`640×400`) + `~0,30 ms` `combustLight` (`320×200`) + `~0,20 ms` `display` = `< 1,0 ms` @ `1280×800`. Historique GPU (`snapshot`/`stepBack`) étendu pour inclure `comb` lorsque `combReady === true`.

---

## 3. Phase 2 — Essaim 2,5D Universel (`web/swarm.js`)

### 2.1 Architecture `GoalSample` & morphing générique `[Neon Medium]`

- **Fichiers à créer / modifier** :
  - **Créer** : `web/swarm-shapes.js` (générateurs CPU texte/SVG/PNG → EDT + CDF 2D).
  - **Modifier** : `web/swarm.js`, `web/obstacles.js` (exporter `edt2d`, `floatToHalf`), `web/solver.js`, `web/settings.js`, `web/index.html`, `web/app.js`, `serve.mjs` (**ajouter `"/swarm-shapes.js"`**).
- **Architecture GPU (`web/swarm.js`)** :
  - Étendre `SwarmParams` de `224` à **`256` octets** (`Float32Array(64)`) en ajoutant :
    - `morph: vec4f` — `[shapeId, morphProgress (0..1), morphSpeed, rosePetalsOrParam]`
    - `shapeOpt: vec4f` — `[hasGoalBuf (0/1), hasTintTex (0/1), webcamEdgeWeight, colorMix]`
  - Nouveau buffer storage par grain : `struct GoalSample { dstPos: vec2f, dstDepth: f32, roleWeight: f32 }` (16 octets × `capacity`, soit `4 Mo` à `262k` grains, `16 Mo` à `1M`, alloué uniquement quand l’essaim est actif).
  - Dans `Grain` (32 octets inchangés !) : `home` conserve l’ancienne position de repos, et `goalBuf[i]` fournit la nouvelle cible lors d’un changement de forme.
  - **Morphing organique sans claquement** : chaque grain $i$ possède un retard déterministe $d_i = 0.35 \cdot \text{hash}(i \cdot 193u + 7u)$ ; son facteur local est $m_i = \text{smoothstep}(d_i, d_i + 0.65, \text{morphProgress})$, combiné à un léger arc tangentiel (`swirlArc`) pendant le transit pour un effet nuée d’oiseaux / velours fluide. À `morphProgress >= 1.0`, `g.home` est verrouillé sur `dstPos`.
  - **Règle WGSL** : utiliser `goalBuf`, `dstPos`, `dstDepth`, `shapeId`, `morphMix` (jamais `target`, `meta` ni `active`).
- **Placement UI (`d48e8d2`)** :
  - Dans `#tracers` → renommer le dossier `Essaim 2,5D · Étoile` en **`Essaim 2,5D`**.
  - Dans `#swarmControls` : sélecteur `#swarmShape` (`Étoile`, `Tore`, `Galaxie`, `Rosace`, `Texte`, `Logo SVG/PNG`, `Webcam`) + curseur `swarmMorphSpeed` (`0,3–3,0×`).
- **Budget & garde-fous** : rétrocompatibilité à 100 % sur la variation `Essaim · Étoile` existante (`shapeId == 0`).

---

### 2.2 Formes géométriques analytiques & morphing continu `[Neon High]`

- **Fichiers à modifier** : `web/swarm.js`, `web/settings.js`, `web/index.html`.
- **Architecture GPU** :
  - Nouveau kernel compute `buildGeoGoals` (`@workgroup_size(128)`, exécuté **uniquement** lors d’un changement de forme ou de paramètre géométrique — coût `0,00 ms` en régime permanent !) écrivant `goalBuf[i]` :
    - `shapeId == 0` (**Étoile + couronne**) : reprend exactement la loi analytique actuelle (`role 0..3`).
    - `shapeId == 1` (**Tore / Anneau 2,5D**) : paramétrage toroïdal $(R, r)$ avec inclinaison perspective 3D (`tilt = 32°`), vraie profondeur `dstDepth = sin(v) * cos(tilt)` pour un auto-ombrage volumétrique de l’anneau avant sur l’anneau arrière et bokeh macro naturel !
    - `shapeId == 2` (**Spirale Galaxie**) : 2 à 4 bras logarithmiques $\theta(r) = k \ln(r / r_0) + \frac{2\pi m}{N_{\text{arms}}}$ + dispersion gaussienne transverse + bulbe central 2,5D en dôme (`dstDepth = exp(-r^2 / \sigma^2)`).
    - `shapeId == 3` (**Rosace polaire**) : courbe $r(\theta) = R_0 \cos(k \theta)$ ($k \in \{3, 5, 6, 7\}$ réglable via `#swarmParam`) avec crêtes sculpturales 2,5D le long des pétales et fins filaments de contour.
  - Dans `advanceSwarm`, la dynamique vivante (respiration, rotation lente, rappel élastique, cisaillement par Navier-Stokes) s’adapte automatiquement à `shapeId` (ex. rotation différentielle képlérienne pour la Galaxie, précession douce pour le Tore).
- **Placement UI (`d48e8d2`)** :
  - Sous `#swarmControls`, curseur contextuel `swarmShapeParam` (affiché pour Galaxie = nb de bras, Rosace = nb de pétales, Tore = épaisseur du tube).
- **Budget & garde-fous** : `< 0,12 ms` ponctuel au changement de forme ; `< 0,05 ms` de delta en régime permanent vs `swarm.js` actuel (`≥ 110 IPS` @ `262k` grains).

---

### 2.3 Mode Texte en direct (CDF 2D + relief EDT 2,5D) `[Neon High]`

- **Fichiers à modifier** : `web/swarm-shapes.js`, `web/swarm.js`, `web/obstacles.js`, `web/settings.js`, `web/index.html`, `web/app.js`.
- **Architecture GPU + CPU** :
  - **CPU (`web/swarm-shapes.js`, ~1–2 ms à la frappe, débouncé 120 ms)** :
    1. Rastérisation du mot (`1..20` caractères) sur un canevas hors écran `320×200` (police grasse géométrique ou serif au choix), ajustement automatique de la taille pour occuper 78 % de la largeur.
    2. Calcul de la **distance signée exacte 2D** via `edt2d` importé de `web/obstacles.js` → donne le **relief bombé 2,5D** `z(x,y) = pow(clamp(-sdf / maxThickness, 0, 1), 0.55)` pour que chaque lettre ait des arêtes sculptées qui projettent de vraies ombres !
    3. Construction d’une **CDF 2D séparable** sur `320×200` : densité $p(x,y)$ renforcée légèrement sur les contours (pour une lisibilité rasoir), CDF marginale par ligne `rowCdf[200]` (`f32`) et CDF conditionnelle par pixel `colCdf[320×200]` (`f32`) + carte de relief `reliefTex` (`rgba16float`, `320×200`).
  - **GPU (`sampleCdfGoals` dans `web/swarm.js`, `@workgroup_size(128)`)** :
    - Recherche dichotomique $O(\log 200 + \log 320)$ = 17 comparaisons par grain dans `rowCdf` puis `colCdf` à partir de deux nombres quasi-aléatoires stratifiés (séquence de R2 / Halton par indice `i`) → zéro bruit d’agrégation, répartition velours parfaitement homogène en `< 0,15 ms` pour `524k` grains !
    - 92 % des grains forment les lettres sculptées (`role = 0/1`), 8 % forment une brume de poussières macro autour (`role = 3`).
- **Placement UI (`d48e8d2`)** :
  - Groupe contextuel `#swarmTextGroup` dans `#swarmControls` (affiché si `swarmShape === "text"`) : champ `#swarmText` (défaut `"SILLAGE"`), sélecteur de style typographique (`Sans Gras`, `Serif`, `Mono`).
- **Budget & garde-fous** : `0,00 ms` par image après génération (seul `advanceSwarm` tourne) ; upload CDF `~260 Ko` une seule fois par édition.

---

### 2.4 Mode Logo SVG / PNG (glisser-déposer + CDF) `[Neon Medium]`

- **Fichiers à modifier** : `web/swarm-shapes.js`, `web/swarm.js`, `web/app.js`, `web/settings.js`, `web/index.html`.
- **Architecture GPU + CPU** :
  - Réutilise **exactement** le pipeline GPU `sampleCdfGoals` de la tâche 2.3 !
  - **CPU (`web/swarm-shapes.js`)** :
    - Charge un fichier SVG, PNG ou WebP (`createImageBitmap` ou `Image` pour SVG avec détection `viewBox`), centré avec marge 10 % dans `320×200`.
    - Détecte automatiquement si l’image possède une couche alpha utile (`alpha < 250` présent) → poids PDF = `alpha` ; sinon poids PDF = luminance inversée ou détection de contours Sobel (commutable).
    - Calcule `edt2d` pour le relief 2,5D + upload optionnel de la texture couleur `swarmTintTex` (`320×200`, `rgba8unorm`) lue dans `spriteSwarm` pour teinter les grains velours aux couleurs réelles du logo (mix réglable `0–100 %` avec la palette Sillage).
  - Gestion du **glisser-déposer** (`app.js:980`) : si `config.swarm && config.swarmShape === "logo"`, déposer un SVG/PNG/WebP alimente l’essaim au lieu de basculer en vue Couleur (et mettre à jour `#dropHint` en conséquence : *« Déposez un logo SVG/PNG pour l’essaim 2,5D »*).
- **Placement UI (`d48e8d2`)** :
  - Groupe contextuel `#swarmLogoGroup` dans `#swarmControls` : bouton `Charger un logo (SVG / PNG)`, sélecteur mode masque (`Alpha`, `Luminance`, `Contours`), curseur `swarmLogoColor` (mix couleurs du logo `0–100 %`).
- **Budget & garde-fous** : identique au mode Texte (`0,00 ms` CPU après chargement).

---

### 2.5 Mode Silhouette Webcam en direct (CDF 100 % GPU) `[Neon High]`

- **Fichiers à modifier** : `web/swarm.js`, `web/solver.js`, `web/settings.js`, `web/index.html`, `web/app.js`.
- **Architecture GPU (zéro aller-retour CPU !)** :
  - Réutilise la texture webcam `cam0`/`cam1` (`320×200`) déjà uploadée par `solver.setCamera(frame)` (active automatiquement la webcam via `#mediaMenu` si l’utilisateur choisit le mode Webcam).
  - Grille CDF GPU réduite `160 × 100` (`16 000` cellules, `64 Ko`) pour une construction ultra-rapide à chaque nouvelle image caméra (`30 IPS`) :
    1. `webcamPdf` (`@workgroup_size(8, 8)`) : calcule luminance + magnitude Sobel (`grad`) + lissage temporel EMA ($\alpha = 0.25$ contre le scintillement) → écrit le poids $w(x,y)$ dans `pdfBuf` et la pseudo-profondeur 2,5D (luminance lissée + relief de contour) dans `webcamReliefTex`.
    2. `scanRowsCdf` (`@workgroup_size(256)`, 100 workgroups — 1 workgroup par ligne de 160 pixels) : scan préfixe parallèle (Hillis-Steele en `var<workgroup> rowTmp: array<f32, 256>`) produisant la CDF conditionnelle normalisée de chaque ligne + la somme de ligne `rowSums[y]`.
    3. `scanMarginalCdf` (`@workgroup_size(128)`, 1 workgroup) : scan préfixe parallèle sur `rowSums[0..99]` → CDF marginale `rowCdf[100]`.
    4. `sampleCdfGoals` : met à jour `goalBuf[i]` avec des coordonnées stratifiées **fixes par grain** (triées par courbe de Morton/Hilbert sur l’indice `i`), garantissant que les grains suivent la silhouette avec cohérence temporelle au lieu de sauter aléatoirement !
- **Placement UI (`d48e8d2`)** :
  - Groupe contextuel `#swarmWebcamGroup` dans `#swarmControls` : bouton raccourci `Activer la caméra` (synchronisé avec `#camera`), curseurs `swarmCamThreshold` (seuil silhouette `0–1`), `swarmCamEdge` (accentuation des contours `0–2×`).
- **Budget & garde-fous** : `webcamPdf` + `scanRowsCdf` + `scanMarginalCdf` + `sampleCdfGoals` = `< 0,35 ms` GPU (exécuté uniquement sur frame caméra fraîche, 30 Hz).

---

## 4. Phase 3 — Nouvelles Physiques Couplées

> **Principe d’architecture** : chaque nouvelle physique est implémentée dans son propre module autonome (`web/reaction-diffusion.js`, `web/physarum.js`, `web/mpm.js`, `web/petals.js`), exactement sur le modèle de `web/swarm.js` et `web/particles.js`, instancié par `web/solver.js` et composé dans `sceneHDR` afin de bénéficier automatiquement du Bloom, des Sunrays, de l’aberration chromatique, d’AgX et de la sortie HDR !

### 3.1 Réaction-Diffusion Gray-Scott couplée + relief 2,5D `[Neon High]`

- **Fichiers à créer / modifier** :
  - **Créer** : `web/reaction-diffusion.js`.
  - **Modifier** : `web/solver.js`, `web/settings.js`, `web/index.html`, `web/app.js`, `serve.mjs` (**ajouter `"/reaction-diffusion.js"`**).
- **Architecture GPU (`web/reaction-diffusion.js`)** :
  - Textures ping-pong `rd0`/`rd1` (`rgba16float`, `320×200` éco, `640×400` standard, `960×600` ultra, allouées à la demande) : `.r = U`, `.g = V`, `.b = V_smooth`, `.a = age`.
  - Uniform `RdParams` (192 octets) : `simCfg` (`dt, time, feed, kill`), `diffCfg` (`du, dv, advectGain, reliefScale`), `optCfg` (`sunX, sunY, blendMode, substeps`), `colors[8]`.
  - Bindings compute : `0` uniform, `1` `vel` (Navier-Stokes), `2` `rdSrc`, `3` `solid` (SDF obstacles), `4` `strokes` (pinceau/éléments/symétries), `5` `rdDst` (`storage_2d`), `6` `linearSampler`.
  - **Kernels compute** :
    1. `seedRd` : initialise $U = 1, V = 0$ avec quelques germes centraux (ou bordures d’obstacles).
    2. `advectSeedRd` (1 passe/image) : transporte $(U, V)$ par `vel` (scaled par `rdAdvect`, Neumann nul sur `solid.g <= 0`) et sème du réactif $V$ sous les `strokes` actifs (pinceau, peigne, symétries, jets, sources !).
    3. `stepGrayScott` (6 à 8 sous-pas ping-pong par image pour des motifs Turing rapides et stables) : Laplacien isotrope 9 points ($[0.05, 0.2, 0.05; 0.2, -1, 0.2; 0.05, 0.2, 0.05]$) respectant les murs solides (`solid.x > 0.5` → flux nul), équations :
       $$\frac{\partial U}{\partial t} = D_u \nabla^2 U - U V^2 + F(1 - U), \qquad \frac{\partial V}{\partial t} = D_v \nabla^2 V + U V^2 - (F + k)V$$
  - **Passe rendu `drawRd`** (fullscreen triangle dans `sceneHDR`, alpha-blend sur le fluide) : normale 2,5D depuis $\nabla V$, éclairage Blinn-Phong vers `sunX/sunY`, colorisation via la palette active (`spectrum`).
- **Placement UI (`d48e8d2`)** :
  - Dans `#fluid` → nouveau dossier repliable **`Réaction-Diffusion`** : interrupteur `#rdEnabled`, sélecteur de préréglages `#rdPreset` (`Corail`, `Mitose`, `Labyrinthe`, `Taches`, `Ondes`), curseurs `rdFeed` (`0,010–0,080`), `rdKill` (`0,040–0,075`), `rdAdvect` (`0–2×`), `rdRelief` (`0–2×`).
- **Budget & garde-fous** : 8 sous-pas à `640×400` ≈ `0,45 ms` GPU + rendu `0,15 ms` = `~0,60 ms`.

---

### 3.2 Physarum — Moisissure WebGPU (250k–500k agents bidirectionnels) `[Neon High]`

- **Fichiers à créer / modifier** :
  - **Créer** : `web/physarum.js`.
  - **Modifier** : `web/fluid.wgsl` (ajout kernel `applyExternalForce`), `web/solver.js`, `web/settings.js`, `web/index.html`, `web/app.js`, `serve.mjs` (**ajouter `"/physarum.js"`**).
- **Architecture GPU (`web/physarum.js`)** :
  - **Buffer d’agents** : `struct SlimeAgent { pos: vec2f, heading: f32, energy: f32 }` (16 octets/agent ; `131 072` éco / `262 144` standard / `524 288` ultra → `2 à 8 Mo`).
  - **Piste chimique** : `trail0`/`trail1` (`rgba16float`, `640×400` standard) + buffer atomique de dépôt `depositAtomic` (`640×400 × u32`) pour éliminer toute course d’écriture.
  - **Couplage bidirectionnel fluide ↔ agents** :
    - Buffer atomique de force `forceAtomic` (`320×200 × 2 × atomic<i32>`, virgule fixe $S = 10^4$) accumulant la poussée moyenne des agents lors de leur déplacement.
    - *Fluide → Agents* (`stepAgents`, `@workgroup_size(128)`) : 3 capteurs (gauche, centre, droite à `sensorAngle` et `sensorDist`) sur `trail0`, braquage stochastique, advection par `physarumFluidPull * faceVelocity(pos)`, rebond exact contre `solid` SDF (normale `s.ba`), attraction/répulsion par les `strokes` actifs, dépôt atomique dans `depositAtomic` + dépôt de quantité de mouvement dans `forceAtomic`.
    - *Agents → Fluide* : nouveau kernel léger `applyExternalForce` dans `fluid.wgsl` (exécuté en Pass 1 **avant** la projection de pression dans `solver.js`, garantissant un champ toujours à divergence nulle !) lisant `forceAtomic` (ou une texture `physarumForce` `320×200` résolue par `physarum.js`) et ajoutant `dt * physarumPush * force` à `vel`.
    - `diffuseDecayTrail` (`@workgroup_size(8, 8)`) : combine `depositAtomic` + filtre 3×3 + évaporation exponentielle + légère advection fluide de la piste chimique.
  - **Rendu `drawPhysarum`** (fullscreen triangle dans `sceneHDR`, fusion additive ou alpha) : courbe de contraste non-linéaire + coloration palette + lueur chaude sur les nœuds denses.
- **Placement UI (`d48e8d2`)** :
  - Dans `#tracers` → nouveau dossier repliable **`Physarum (Moisissure)`** : interrupteur `#physarum`, sélecteur `#physarumCount` (`131k`, `262k`, `524k`), curseurs `physarumSensorAngle` (`10–75°`), `physarumSensorDist` (`3–30 px`), `physarumDecay` (`0,5–12 /s`), `physarumFluidToAgent` (`0–2×`), `physarumAgentToFluid` (`0–2×`).
- **Budget & garde-fous** : `stepAgents` (262k) `~0,45 ms` + `diffuseDecayTrail` `~0,15 ms` + `drawPhysarum` `~0,15 ms` = `~0,75 ms` @ `1280×800` (524k ≈ `1,3 ms`, largement > 60 IPS).

---

### 3.3 MLS-MPM 2D à surface libre (Eau, Sable, Gelée, Neige + SDF) `[Neon High]`

- **Fichiers à créer / modifier** :
  - **Créer** : `web/mpm.js`.
  - **Modifier** : `web/solver.js`, `web/settings.js`, `web/index.html`, `web/app.js`, `serve.mjs` (**ajouter `"/mpm.js"`**).
- **Architecture GPU (`web/mpm.js` — Moving Least Squares MPM, Hu et al. 2018)** :
  - **Grille carrée 16:10** : `160×100` (éco), `256×160` (standard), `320×200` (ultra) ; pas uniforme $\Delta x = 1 / H_{\text{grid}}$.
  - **Particules** : `32 768` (éco), `65 536` (standard), `131 072` (ultra).
  - **Struct `MpmParticle` (64 octets, aligné 16 o)** :
    - `pos: vec2f, vel: vec2f`
    - `c0: vec2f, c1: vec2f` (matrice affine $C$)
    - `f0: vec2f, f1: vec2f` (gradient de déformation $F$, ou $F_{00} = J$ pour l’eau)
    - `jp: f32, matKind: f32, huePhase: f32, mass: f32`
  - **Grille atomique virgule fixe** : `gridAtomic: array<atomic<i32>>` (3 `i32` par nœud : `mass_fp`, `px_fp`, `py_fp`, facteur d’échelle $S = 65536.0$, bornage vitesse/masse pour éviter tout débordement `i32`). Grille flottante résolue `gridVel: array<vec4f>` (`vx, vy, mass, pad`).
  - **4 lois constitutives unifiées dans le kernel `p2g` (`@workgroup_size(128)`)** :
    - **0 · Eau libre** : équation d’état de Tait $p = K(J^{-7} - 1)$ avec $J \in [0.6, 1.5]$ + terme de viscosité de cisaillement.
    - **1 · Gelée élastique** : élasticité néo-hookéenne / corotative via décomposition SVD 2×2 analytique exacte $F = U \Sigma V^T$ ($R = U V^T$, 4 rotations de Givens/Jacobi sans boucle divergente) :
      $$\mathbf{P} = 2\mu(F - R) + \lambda(J - 1) J F^{-T}, \qquad \boldsymbol{\sigma} = \frac{1}{J}\mathbf{P}F^T$$
    - **2 · Sable granulaire** : plasticité de Drucker-Prager (Klar et al. 2016) par projection logarithmique des valeurs singulières $\boldsymbol{\epsilon} = \ln\boldsymbol{\Sigma}$ sur le cône de frottement ($\phi = 30^\circ$, cohésion nulle, dilatation plastique).
    - **3 · Neige / Mousse** : modèle Stomakhin et al. 2013 avec écrêtage des valeurs singulières $\sigma_i \in [1 - \theta_c, 1 + \theta_s]$ ($\theta_c = 2.5\times 10^{-2}, \theta_s = 7.5\times 10^{-3}$) et écrouissage exponentiel $e^{\xi(1 - J_p)}$.
  - **Boucle par image (`4` sous-pas en éco, `6` en standard, $\Delta t_{\text{sub}} = \Delta t / N_{\text{sub}}$)** :
    1. `clearMpmGrid` (`@workgroup_size(256)`).
    2. `p2g` (`@workgroup_size(128)`): poids B-spline quadratiques 3×3 ($w_0, w_1, w_2$), transfert masse + quantité de mouvement + contrainte de Cauchy $-\Delta t_{\text{sub}} \frac{4}{\Delta x^2} V_p \boldsymbol{\sigma}_p (\mathbf{x}_i - \mathbf{x}_p)$ par `atomicAdd`.
    3. `updateMpmGrid` (`@workgroup_size(8, 8)`) : conversion fixe → `f32`, division par masse, **gravité** `(gx, gy)`, **impulsions des `strokes`** (pinceau, vortex, jets, trous noirs), **couplage vent de soufflerie** optionnel, **collisions exactes avec les obstacles SDF et murs peints de Sillage** (`solidTex` : projection normale $v_n \ge 0$ + frottement de Coulomb tangentiel $\mu_{\text{wall}}$ sur `sdf <= margin`), et bords du domaine.
    4. `g2p` (`@workgroup_size(128)`) : interpolation B-spline 3×3 de `vel` et `C`, mise à jour de $F$ + projection plastique SVD, intégration de position et poussée hors solide SDF (`pushOutOfSolid`).
  - **Rendu haute qualité (`splatMpmSurface` + `drawMpm`)** :
    - Pour **Eau** : splat de densité sur `320×200` + flou bilatéral rapide + extraction de normale 2,5D + spéculaire eau/air + écume blanche dans les zones rapides/aérées + composition dans `sceneHDR`.
    - Pour **Sable / Gelée / Neige** : rendu instancié (`draw(6, count)`) de grains ombrés 2,5D (auto-ombrage léger via la grille de densité `320×200` + teinte par compression/vitesse et palette active) dans `sceneHDR`.
- **Placement UI (`d48e8d2`)** :
  - Dans `#fluid` → nouveau dossier repliable **`Matière libre (MLS-MPM)`** : interrupteur `#mpmEnabled`, sélecteur de matériau `#mpmMaterial` (`Eau`, `Sable`, `Gelée`, `Neige / Mousse`), sélecteur `#mpmCount` (`32k`, `65k`, `131k`), curseurs `mpmGravity` (`-2` à `+2 g`), `mpmStiffness` (`0,3–2,5×`), bouton `Verser une vague` (`#mpmDrop` qui lâche un bloc de matière au centre ou sous le curseur).
  - Compatible directement avec les outils **Mur** (`7`), **Gomme** (`8`), et les **11 maquettes** de l’onglet Soufflerie !
- **Budget & garde-fous** : 6 sous-pas × `65k` particules sur grille `256×160` ≈ `2,6–3,8 ms` GPU total (`> 90 IPS` sur GPU discret, `≥ 60 IPS` sur iGPU/Apple Silicon). En profil Éco, plafond `32k` particules et `4` sous-pas.

---

### 3.4 Corps flottants rigides : Pétales & Confettis `[Neon Medium]`

- **Fichiers à créer / modifier** :
  - **Créer** : `web/petals.js`.
  - **Modifier** : `web/solver.js`, `web/settings.js`, `web/index.html`, `web/app.js`, `serve.mjs` (**ajouter `"/petals.js"`**).
- **Architecture GPU (`web/petals.js`)** :
  - Buffer de corps (`256` à `4 096` instances) : `struct RigidBody { pos: vec2f, vel: vec2f, yaw: f32, yawVel: f32, pitch: f32, pitchVel: f32, sizePx: f32, shapeKind: f32, hue: f32, life: f32 }` (48 octets → `< 200 Ko`).
  - Kernel compute `advancePetals` (`@workgroup_size(64)`) :
    - Advection inertielle vers `faceVelocity(pos)` (traînée aérodynamique exponentielle).
    - **Couplage vorticité** : lit `curl` (`textures.curl` déjà calculée par `solver.js` !) pour entraîner la rotation `yawVel` dans les tourbillons (magnifique dans une allée de von Kármán !).
    - **Tangage 3D (`pitch`)** : oscillateur aérodynamique couplé à la vitesse et à la vorticité pour un voltigement réaliste.
    - Rebond élastique sur le champ SDF `solid` + ré-injection à l’entrée (`x = 0.005`) en mode Soufflerie.
  - Rendu instancié `drawPetals` dans `sceneHDR` (avant le bloom) : SDF analytique fragment selon `shapeKind` (`0` Pétale organique, `1` Confetti rectangulaire, `2` Feuille, `3` Flocon) avec raccourcissement perspectif `cos(pitch)`, double face légèrement nuancée et reflet spéculaire vers `sunX/sunY`.
- **Placement UI (`d48e8d2`)** :
  - Dans `#tracers` → dossier repliable **`Corps flottants`** : interrupteur `#petalsEnabled`, sélecteur de forme `#petalShape` (`Pétales`, `Confettis`, `Feuilles`, `Flocons`), curseurs `petalCount` (`256–4096`), `petalSize` (`4–24 px`), `petalSpin` (`0–3×` sensibilité aux tourbillons).
- **Budget & garde-fous** : `< 0,15 ms` GPU pour `4 096` corps. Zéro coût si désactivé.

---

### 3.5 Orchestration multi-physique, UI & historique `[Neon Medium]`

- **Fichiers à modifier** : `web/solver.js`, `web/app.js`, `web/settings.js`, `web/experiments.js`.
- **Règles de composition & sécurité** :
  - *Compositions autorisées* : Navier-Stokes + Gray-Scott + Pétales ; Navier-Stokes + Physarum + Pétales ; Soufflerie + LIC/Schlieren + Pétales ; MLS-MPM + Obstacles SDF/Murs peints.
  - *Exclusions propres* : `comparisonConfig()` (`web/experiments.js`) désactive explicitement `rdEnabled: false`, `physarum: false`, `mpmEnabled: false`, `petalsEnabled: false` afin de garantir **zéro régression** sur les 20 expériences du Laboratoire.
  - Ajout dans `resetEverything` (`app.js`), dans l’historique Annuler/Rétablir (`edits`), dans le lien de partage `#atelier=...` et dans les prises de gestes JSON.
  - En mode `mpmEnabled` seul (sans fluide sous-jacent), sauter les passes de pression/advection fluide inutiles pour économiser le GPU ; si `tunnel` est actif avec MPM, conserver le vent Navier-Stokes couplé.
- **Budget & garde-fous** : aucune fuite mémoire sur bascule rapide entre physiques (réutilisation des buffers alloués, destruction sur changement de taille de grille uniquement).

---

## 5. Phase 4 — Studio Pro, Auto-VJ (sans MIDI) & Export

> **Rappel périmètre** : **aucune fonctionnalité WebMIDI / MIDI Learn** dans cette phase.

### 4.1 Auto-VJ synchro BPM & détection de drops `[Neon High]`

- **Fichiers à créer / modifier** :
  - **Créer** : `web/autovj.js`.
  - **Modifier** : `web/studio.js`, `web/app.js`, `web/settings.js`, `web/index.html`, `web/style.css`, `serve.mjs` (**ajouter `"/autovj.js"`**).
- **Architecture DSP & Chorégraphie (`web/autovj.js`)** :
  - **Analyse spectrale temps réel** (branchée sur l’`AnalyserNode` 4096 pts existant de `makeAudio()` dans `web/studio.js`, fonctionne sur Fichier audio, Microphone **et** Son du système WASAPI/ScreenCaptureKit !) :
    1. **Flux spectral redressé** $SF(t) = \sum_{k} \max(0, |X_k(t)| - |X_k(t-1)|)$ pondéré sur 3 bandes (sub-basses `30–110 Hz`, percussions `110–400 Hz`, brillance `2–10 kHz`).
    2. **Estimateur de BPM par autocorrélation / filtre en peigne** sur fenêtre glissante de `6 s` (`360` échantillons à 60 Hz) dans `[70, 170]` BPM avec pondération gaussienne centrée autour de `120 BPM` (anti-doublement d’octave) + verrouillage de phase PLL (`beatPhase ∈ [0, 1)`, `beatCount`, `barCount`).
    3. **Détecteur de *drops*** : repère une chute d’énergie (breakdown ≥ 2 s sous `-6 dB`) suivie d’une montée brusque des basses et du RMS (`> +7 dB` en `< 250 ms`), avec temps réfractaire de `8 s`.
    4. **Tap Tempo manuel** : moyenne glissante des 4 derniers intervalles de clic/touche pour forcer ou recaler instantanément le BPM.
  - **Moteur de chorégraphie Auto-VJ** :
    - *Sur chaque temps (beat)* : micro-impulsion sur `bloom`, `curl` ou `fringe` (lissée par enveloppe exponentielle).
    - *Toutes les `N` mesures (`4`, `8`, `16`)* : rotation douce de `phase` palette, changement de symétrie (`none → mirror → r4 → r6 → k6`) ou transition vers la variation suivante d’une playlist curatée (en conservant la fluidité sans pause).
    - *Sur un drop* : salve radiale puissante (`burst`), bascule de symétrie kaléidoscopique + pic temporaire de luminosité/aberration.
- **Placement UI (`d48e8d2`)** :
  - Dans `#mediaMenu` → onglet **Son** (`#audio`, à gauche sous `Entrées`) :
    - Nouveau dossier / bloc **`Auto-VJ · Synchro BPM`** sous `#audioBursts` : interrupteur `#autoVj`, affichage `BPM` en direct + voyant de battement pulsant + bouton **`Tap`** (`#tapTempo`), sélecteur de cadence (`4 mesures`, `8 mesures`, `16 mesures`), interrupteurs `autoVjVariations` (changement auto de variation), `autoVjSymmetry` (symétries auto), `autoVjDrops` (effets sur drops).
  - Dans la carte moniteur `#audioMonitor` : pastille discrète `128 BPM` à droite du titre.
- **Budget & garde-fous** : `< 0,25 ms` CPU/image, zéro allocation GC dans la boucle `sample()` (buffers `Float32Array` préalloués).

---

### 4.2 Sortie plein écran détachée (Dual-Screen / Projecteur / OBS) `[Neon Medium]`

- **Fichiers à créer / modifier** :
  - **Créer** : `web/output.html`, `web/output.js`.
  - **Modifier** : `web/app.js`, `web/index.html`, `native/App.tsx` (entrée de menu `Fenêtre → Sortie plein écran…`), `serve.mjs` (**ajouter `"/output"`, `"/output.html"`, `"/output.js"`**).
- **Architecture à double mode** :
  1. **Mode Flux direct (Projecteur / 2e écran — `0,0 ms` de surcoût GPU !)** :
     - Ouvert depuis le bouton **`Sortie plein écran`** (`window.open("/output?mode=stream", "sillage-output", "popup,width=1280,height=800")`).
     - La fenêtre principale transmet directement `canvas.captureStream(60)` (ou `composite()` en mode Labo) à la fenêtre enfant via un canal direct `window.opener` → affiché dans un `<video autoplay playsinline muted>` couvrant `100vw × 100vh` (`object-fit: contain`, fond noir pur).
     - Avantage majeur : le GPU ne calcule la simulation **qu’une seule fois** (60–165 IPS préservés même avec Essaim 512k ou MLS-MPM !).
  2. **Mode OBS / URL autonome (`/output?mode=sync`)** :
     - Conçu pour une **Source Navigateur OBS** (`http://127.0.0.1:8731/output?mode=sync`, qui n’a pas de `window.opener`).
     - Synchronisé via `BroadcastChannel("sillage.output.v1")` : `app.js` diffuse à la demande les snapshots de `config`, scène, éléments, murs, et les impulsions gestuelles/audio à 60 Hz ; `output.js` instancie son propre `makeSolver` en plein cadre sans aucune interface.
  - Confort scène : zéro UI, curseur masqué automatiquement après 2 s d’inactivité, double-clic ou `F` pour basculer en plein écran, badge discret *« Sortie active »* dans la fenêtre principale.
- **Placement UI (`d48e8d2`)** :
  - Dans `#exportMenu` → nouvelle section **`Diffusion`** (ou sous `Partage`) : bouton **`Ouvrir une sortie plein écran`** (`#openOutput`), bouton **`Copier l’URL OBS`** (`#copyObsUrl`, copie `http://127.0.0.1:8731/output?mode=sync`).
  - Raccourci optionnel dans `#deviceMenu` (`Appareil`).
- **Budget & garde-fous** : `< 0,3 ms` en mode Flux direct ; aucune perturbation du redimensionnement de la fenêtre principale.

---

### 4.3 Export Boucle parfaite (Seamless Loop MP4/WebM & GIF) `[Neon Medium]`

- **Fichiers à créer / modifier** :
  - **Créer** : `web/loop-export.js`, `web/gif-encoder.js`.
  - **Modifier** : `web/app.js`, `web/index.html`, `web/style.css`, `serve.mjs` (**ajouter `"/loop-export.js"`, `"/gif-encoder.js"`**).
- **Architecture de boucle sans couture (zéro dépendance externe)** :
  - **Principe mathématique** : pour une boucle de durée $T$ (`4 s`, `6 s`, `8 s`, `10 s`) à cadence fixe $f$ (`30` ou `60` IPS pour vidéo ; `24` ou `30` IPS pour GIF), on simule à pas **déterministe** $\Delta t = 1/f$ sur une durée totale $T + T_{\text{fade}}$ (avec $T_{\text{fade}} = \min(1.5\text{ s},\; T / 3)$) :
    - Les $N_{\text{fade}}$ premières images (en-tête) sont stockées dans un anneau d’`ImageBitmap` / `OffscreenCanvas`.
    - Les $N_{\text{body}} = N_{\text{total}} - N_{\text{fade}}$ images principales sont encodées normalement.
    - Sur les $N_{\text{fade}}$ dernières images (queue), chaque image $k$ est fondue de façon lissée (`smoothstep`) avec l’image d’en-tête $k$ :
      $$I_{\text{out}}(k) = (1 - \alpha_k)\,I_{\text{tail}}(k) + \alpha_k\,I_{\text{head}}(k), \qquad \alpha_k = \text{smoothstep}\!\left(0, 1, \frac{k + 1}{N_{\text{fade}}}\right)$$
    - Résultat : transition rigoureusement invisible entre la dernière image et la première, sans saccade !
  - **Encodeur vidéo** : `MediaRecorder` H.264 MP4 / VP9 WebM sur un canevas composite dédié recevant les images fondues à cadence maîtrisée (avec barre de progression dans `#recIndicator`).
  - **Encodeur GIF89a pur JS (`web/gif-encoder.js`, ~220 lignes, zéro npm)** :
    - Redimensionnement plafonné (`640×400` ou `480×300` au choix pour un poids maîtrisé `< 8 Mo`), quantification globale/par image *Median-Cut* 256 couleurs, tramage ordonné Bayer 4×4 (zéro fourmillement temporel), compression LZW complète + bloc `NETSCAPE2.0` (boucle infinie).
- **Placement UI (`d48e8d2`)** :
  - Dans `#exportMenu` → nouvelle section **`Boucle parfaite`** sous `Vidéo` :
    - Sélecteur segmenté de durée (`4 s`, `6 s`, `8 s`),
    - Bouton **`Exporter boucle vidéo`** (`#exportLoopVideo`) et **`Exporter boucle GIF`** (`#exportLoopGif`),
    - Indicateur de progression réutilisant la pastille `#recIndicator` (`Boucle 42 %`).
- **Budget & garde-fous** : mémoire tampon bornée (`N_fade ≤ 45` images `640×400` en GIF ≈ `45 Mo`, libérées immédiatement via `.close()` après encodage). L’enregistrement libre `#record` existant reste inchangé.

---

### 4.4 Galerie de préréglages curatés, vignettes `.webp` & suite de non-régression `[Neon Medium]`

- **Fichiers à créer / modifier** :
  - **Créer** : `.runtime/render-presets.mjs` (capture automatisée des vignettes `web/presets/<cle>.webp` à `640×400`), `.runtime/roadmap-regression.mjs` (suite de tests quantitative des Phases 1–4), nouvelles vignettes `web/presets/*.webp`.
  - **Modifier** : `web/experiments.js` (nouvelles entrées dans `looks` + 2 nouvelles expériences de laboratoire comparatives : `schlierenLic` et `grayScott`), `web/solver.js` (nouvelles palettes optionnelles si besoin, ex. `mercury`, `magma`, `slime`).
- **Nouvelles variations curatées dans `looks` (clés strictement `[a-z0-9]+` pour `serve.mjs`)** :

| Clé `looks` | Nom affiché | Vignette (`web/presets/`) | Fonctionnalité mise en valeur |
| --- | --- | --- | --- |
| `schlieren` | Optique Schlieren | `schlieren.webp` | Phase 1.1 — Soufflerie NACA / cylindre, couteau de Foucault |
| `lic` | Lignes de courant | `lic.webp` | Phase 1.2 — LIC animé sur sillage de von Kármán |
| `caustics` | Verre & Caustiques | `caustics.webp` | Phase 1.3 — Réfraction dispersive RGB + caustiques |
| `mercury` | Mercure liquide | `mercury.webp` | Phase 1.4 — Métal liquide chrome PBR + HDRI |
| `ferrofluid` | Ferrofluide | `ferrofluid.webp` | Phase 1.4 — Pics magnétiques Rosensweig + pôles |
| `combustion` | Feu & Corps noir | `combustion.webp` | Phase 1.5 — Flamme Planck + fumée auto-ombrée |
| `swarmtorus` | Essaim · Tore | `swarmtorus.webp` | Phase 2.2 — Anneau volumétrique 2,5D velours |
| `swarmgalaxy` | Essaim · Galaxie | `swarmgalaxy.webp` | Phase 2.2 — Spirale logarithmique 2,5D auto-ombrée |
| `swarmtext` | Essaim · Texte | `swarmtext.webp` | Phase 2.3 — Typographie sculptée 2,5D par CDF |
| `coral` | Corail Turing | `coral.webp` | Phase 3.1 — Gray-Scott advecté + relief éclairé |
| `physarum` | Réseau Physarum | `physarum.webp` | Phase 3.2 — 262k agents couplés au fluide |
| `mpmwater` | Eau libre 2D | `mpmwater.webp` | Phase 3.3 — MLS-MPM eau + obstacles & gravité |
| `mpmsand` | Sable granulaire | `mpmsand.webp` | Phase 3.3 — MLS-MPM Drucker-Prager sur maquette |
| `mpmjelly` | Gelée élastique | `mpmjelly.webp` | Phase 3.3 — MLS-MPM néo-hookéen rebondissant |
| `petals` | Pluie de pétales | `petals.webp` | Phase 3.4 — Pétales tournoyant dans Kármán |

- **Couverture de tests automatisés (`.runtime/roadmap-regression.mjs`)** :
  1. **Validation WebGPU & WGSL** : 0 erreur de compilation et 0 `uncapturederror` sur les 17 modes (`0..16`), les 7 formes d’essaim, et les 4 moteurs physiques couplés.
  2. **Invariants physiques quantitatifs** :
     - Non-régression complète de `.runtime/neon-regression.mjs` (6 expériences labo + Strouhal Kármán $St \in [0{,}17;0{,}19]$ + `maxSolidNormalVel === 0`).
     - Schlieren & LIC : variance non nulle, pixels distincts du mode Pigment, confinement solide strict.
     - Combustion : conservation de positivité ($F, T, S \ge 0$), refroidissement radiatif borné, zéro `NaN`/`Inf`.
     - Essaim CDF : 100 % des grains dans `[0, 1]^2`, convergence vers la bounding box du texte `"SILLAGE"` après 2 s.
     - MLS-MPM : zéro particule `NaN`, masse totale conservée à `< 10^{-4}`, `0` particule à l’intérieur d’un obstacle SDF (`sdf < -2/H`), gravité déplaçant le centre de masse vers le bas.
     - Physarum : énergie cinétique fluide bornée sous couplage bidirectionnel prolongé (10 s).
     - Auto-VJ : signal synthétique 120 BPM (impulsions sinusoïdales 60 Hz toutes les 500 ms) → BPM estimé dans `[118, 122]`.
     - Boucle GIF : en-tête valide `GIF89a`, présence du bloc `NETSCAPE2.0`, taille non nulle.
  3. **Budget performances & UI** : mesure `gpuTiming.totalMs <= 10 ms` (et FPS `≥ 60`) sur `1280×800` profil Équilibrée, et vérification de zéro débordement horizontal à `390 px` sur tous les onglets/menus.

---

## 6. Synthèse des ajouts dans `serve.mjs` & budgets mémoire/GPU

### 6.1 Mises à jour de la liste blanche `serve.mjs`

Fichiers à ajouter progressivement à `files` dans `serve.mjs` :

- **Phase 2** : `"/swarm-shapes.js"`
- **Phase 3** : `"/reaction-diffusion.js"`, `"/physarum.js"`, `"/mpm.js"`, `"/petals.js"`
- **Phase 4** : `"/autovj.js"`, `"/output"` (`output.html`), `"/output.html"`, `"/output.js"`, `"/loop-export.js"`, `"/gif-encoder.js"`
- Les 15 nouvelles vignettes `web/presets/*.webp` sont automatiquement servies par la route regex existante `/^\/presets\/([a-z0-9]+)\.webp$/`.

### 6.2 Budget global performances & VRAM (`1280 × 800`, profil *Équilibrée*)

| Module actif | Budget GPU cible / image | Surcoût VRAM (si actif) | Surcoût si inactif |
| --- | --- | --- | --- |
| Solveur fluide base (MAC + Multigrille + Bloom) | `~1,8 ms` | `~28 Mo` | — |
| Schlieren (`12`) | `+0,15 ms` | `0 Mo` | `0 ms / 0 Mo` |
| LIC (`13`) | `+0,80 ms` | `~2 Mo` (`licNoise`) | `0 ms / 0 Mo` |
| Verre & Caustiques (`14`) | `+0,45 ms` | `0 Mo` (réutilise `photo`/`cam`) | `0 ms / 0 Mo` |
| Ferrofluide & Métal (`15`) | `+0,60 ms` | `~2 Mo` (`ferroMap`) | `0 ms / 0 Mo` |
| Combustion & Corps noir (`16`) | `+0,95 ms` | `~4,5 Mo` (`comb0/1` + `combShadow`) | `0 ms / 0 Mo` |
| Essaim 2,5D Universel (`262k` grains) | `~2,4 ms` | `+4 Mo` (`goalBuf`) | `0 ms / 0 Mo` |
| Gray-Scott (`640×400`, 8 sous-pas) | `+0,60 ms` | `~4 Mo` (`rd0/1`) | `0 ms / 0 Mo` |
| Physarum (`262k` agents) | `+0,75 ms` | `~8,5 Mo` | `0 ms / 0 Mo` |
| MLS-MPM 2D (`65k` part., `256×160`, 6 sous-pas) | `~3,2 ms` | `~6,5 Mo` | `0 ms / 0 Mo` |
| Pétales / Confettis (`2048` corps) | `+0,12 ms` | `< 0,2 Mo` | `0 ms / 0 Mo` |
| Auto-VJ + Sortie détachée (mode Flux direct) | `+0,5 ms` CPU | négligeable | `0 ms / 0 Mo` |

> Même en combinant fluide + un moteur lourd + Bloom + AgX, le temps GPU total reste sous **`5–6 ms`** (soit **> 120 IPS** sur GPU discret et **≥ 60 IPS** confortables sur GPU intégré / Apple Silicon).

---

## 7. Historique des lots livrés (jusqu’au commit `d48e8d2`)

Pour mémoire, les fondations déjà livrées et vérifiées sur `main` (`d48e8d2`) incluent :
- **Solveur CFD & Soufflerie** : grille MAC `f32`, solveurs de pression Jacobi / Red-Black SOR / Multigrille Galerkin variationnel (cycle F, niveau grossier en mémoire partagée), advection MacCormack limitée, viscosité implicite no-slip, 11 maquettes SDF/EDT + murs peints, télémétrie $Re, C_x, C_z, St$ (cylindre $Re=150$ : $St \approx 0{,}182$), instrumentation `timestamp-query`.
- **Rendu & Studio** : 11 modes de rendu (Pigment, Néon, Vitesse, Papier, Fumée, Liquide film mince, Cosinus, Divergence, Pression, Aquarelle, Couleur transportée Beer-Lambert), Bloom multi-échelle, Sunrays occlus, courbe filmique AgX, sortie HDR étendue, aberration de vorticité, symétries jusqu’au kaléidoscope ×12, peigne d’ebru, éléments persistants manipulables, prises de gestes JSON, réactivité audio (fichier, micro, son système) + spectre 40 bandes, flot optique caméra + HUD 5 couches.
- **Particules & Essaim** : jusqu’à 1 M traceurs lagrangiens (dont *Bain moussant*) + moteur *Essaim · Étoile* 2,5D SDF auto-ombré par lancer de rayons volumétrique.
- **Interface & Natif** : disposition `d48e8d2` (réglages machine & entrées son/caméra à gauche, inspecteur créatif unique à 6 onglets dont Effets à droite, dock vertical, barre de lecture avec retour arrière GPU 160 Mo, verre liquide désactivable), pont Native Shell 0.7.2 (Windows/macOS/Linux).

---

## 8. Phase 5 — Coulées Cellulaires, Reliefs 2,5D & Marbrure Ebru (Acrylic Pouring & Surfaces Organiques)

> **Objectif & synergie** : Exploiter le solveur Navier-Stokes MAC + Multigrille Galerkin `f32`, le peigne Ebru, les symétries (`none..k6`), les outils de `strokes.js` et l’historique GPU 160 Mo de Sillage pour reproduire fidèlement la peinture fluide cellulaire (*acrylic pouring*, cellules de silicone, dentelle / *lacing*, digitations visqueuses de Saffman-Taylor), les reliefs cellulaires 2,5D PBR (vernis résine épaisse, membrane métal/gel, argile craquelée), l’encre Turing brillante et la marbrure Ebru ultra-fine sans diffusion numérique.
> **Isolation architecture & compatibilité Naga 30 / `wgpu 30`** :
> - Module autonome **`web/pour.js`** doté de son propre buffer uniforme **`PourParams`** (256 octets, 16 `vec4f`, alignement strict 16 octets) : **aucune modification** des slots `0..155` de `Settings` (`web/fluid.wgsl`) ni des bindings `0..7` protégés par `.runtime/neon-regression.mjs`.
> - Allocation strictement paresseuse (`0 ms / 0 Mo` lorsque désactivé), enregistrement dans la liste blanche `serve.mjs` (`"/pour.js"`) et exclusion explicite dans `comparisonConfig()` (`web/experiments.js`) en fin de phase.
> - Respect strict des mots réservés WGSL (§ 0.2) et des contraintes **Naga 30 / `wgpu 30`** (aucun mot-clé réservé, pas de `textureSample` dans un flux de contrôle non uniforme, buffers uniformes alignés 16 octets sans `vec3f` nu en frontière, `workgroupBarrier` uniforme) afin de permettre une réutilisation directe dans `PLAN-RUNE.md` et le socle natif NHS (`Liquid-balls/native`).

| Sous-tâche | Intitulé | Effort | Dépendances |
| --- | --- | --- | --- |
| **5.1** | Solveur de Coulée Multi-Couches & Cellules de Silicone (`web/pour.js`) | `[Neon High]` | `d48e8d2`, 1.0 |
| **5.2** | Rendu Surface 2,5D PBR, Alvéoles Épaisses & Craquelure Multi-Échelle | `[Neon High]` | 5.1 |
| **5.3** | Marbrure Ebru Ultra-Fine sans Diffusion (*Reference Map*) (`web/pour.js`) | `[Neon High]` | 5.1 |
| **5.4** | Passerelle Encre Turing Brillante (réutilisation Phase 3.1) | `[Neon Medium]` | 3.1, 5.2 |
| **5.5** | Intégration UI, 9 Préréglages Curatés, `serve.mjs` & Non-Régression | `[Neon Medium]` | 5.1–5.4 |

---

### 5.1 Solveur de Coulée Multi-Couches & Cellules de Silicone (`web/pour.js`) `[Neon High]`

- **Fichiers à créer / modifier** :
  - **Créer** : `web/pour.js`.
  - **Modifier** : `web/solver.js` (point d’injection de force capillaire/flottabilité avant la projection de pression Multigrille, identique à `3.2 Physarum`, + appel `pour.step()` / `pour.render()` conditionnel), `serve.mjs` (**ajouter `"/pour.js"`**).
- **Modèle physique & structures GPU (`web/pour.js`)** :
  - **Grille dédiée** : résolution `640×400` (profil *Équilibrée*, `512×320` en *Éco*, `960×600` en *Haute*), 3 paires ping-pong `rgba16float` allouées paresseusement :
    1. `pourPhase0/1` (`rgba16float`) : `r = phi` (champ de phase conservatif $\phi \in [0, 1]$, `0` = sous-couche/pigments profonds, `1` = voile *cell activator*), `g = silicone` (concentration locale d’huile de silicone tensioactive), `b = thickness` (épaisseur cumulée du film liquide), `a = chemPot` (potentiel chimique $\mu$ pour Cahn-Hilliard).
    2. `pourBase0/1` (`rgba16float`) : stratification pigmentaire opaque des couches 0–2 (`rgb` = pigment Kubelka-Munk / teinte stratifiée, `a` = canal **mica / métallique**).
    3. `pourVeil0/1` (`rgba16float`) : voile supérieur *cell activator* (`rgb` = noir/blanc/or/cuivre, `a` = densité de couverture effective du voile + âge thermique).
  - **Uniforme autonome `PourParams`** (256 octets, 16 `vec4f`, compatible Naga 30) :
    - `gridCfg`, `cahnCfg` (mobilité $M$, largeur d’interface $\varepsilon$, tension de surface $\sigma$, taux de coalescence), `buoyCfg` (gravité tilt `gx, gy`, contraste de densité $\Delta\rho$, vitesse angulaire de tournette $\omega$, rayon centrifuge), `opticalCfg` (finition `0..2`, indice de réfraction, rugosité de base, intensité AO), `micaCfg` (densité paillettes, anisotropie de cisaillement, échelle craquelure), `ebruCfg` (seuil d’étirement Jacobien, taux de ré-ancrage, mode Reference Map).
  - **Dynamique Cahn-Hilliard conservatif + séparation de phase** :
    - Potentiel à double puits $f'(\phi) = \phi(\phi - 1)(2\phi - 1)$ et potentiel chimique $\mu = f'(\phi) - \varepsilon^2 \nabla^2 \phi - \beta_{\text{sil}} \cdot \text{silicone}$ :
      $$\frac{\partial \phi}{\partial t} + \mathbf{u} \cdot \nabla \phi = \nabla \cdot \bigl(M(\text{silicone})\,\nabla \mu\bigr) - \gamma_{\text{break}}(\text{heat}, \text{silicone})\,\phi(1-\phi)$$
    - Advection semi-lagrangienne bornée par le champ de vitesse MAC de Sillage (`vel`), suivie de 2 sous-pas Cahn-Hilliard stabilisés (splitting convexe-concave d’Eyre) → préserve la masse globale, forme des **cellules rondes puis polyédriques** qui grossissent, se repoussent et s’aplatissent en **cloisons nettes** (*foam-like packing*) et **dentelle (*lacing*)**.
  - **Couplage bidirectionnel avec Navier-Stokes (point d’injection `3.2 Physarum`)** :
    - **Force capillaire** $\mathbf{f}_{\text{cap}} = \sigma\,\kappa\,\nabla\phi$ (courbure $\kappa = -\nabla \cdot (\nabla\phi / |\nabla\phi|)$ régularisée) + **flottabilité Rayleigh-Taylor** $\mathbf{f}_{\text{RT}} = \Delta\rho(\phi, \text{silicone})\,\mathbf{g}_{\text{tilt}}$ + **digitations visqueuses (Saffman-Taylor)** via modulation locale du contraste de viscosité entre voile fluide et sous-couche dense.
    - Injectée dans `vel` avant la projection de pression Multigrille Galerkin (confinement SDF intact sur les obstacles et murs).
  - **Mélange pigmentaire opaque Kubelka-Munk + paillettes mica** :
    - Conversion sRGB ↔ coefficients d’absorption/diffusion $(K, S)$ selon Kubelka-Munk (en complément du Beer-Lambert translucide de Sillage) : évite le « gris boueux » lors du mélange de pigments complémentaires (ex. cobalt + or/jaune) et produit des dégradés couvrants réalistes.
    - **Canal mica / métallique** : micro-facettes procédurales orientées le long du vecteur propre principal du tenseur de cisaillement $\nabla \mathbf{u}$ → scintillement directionnel qui suit les veines d’écoulement.
  - **Outils dédiés réutilisant `web/strokes.js` (binding `8`, symétries et peigne natifs)** :
    1. **Verser / *Flip Cup*** : dépôt multi-strates concentriques (sous-couche + 2 pigments médians + voile activateur + gouttes de silicone en anneaux).
    2. **Raclette (*Swipe Card*)** : bande directionnelle large qui étire le voile activateur sur les couches profondes avec cisaillement contrôlé → déclenche des vagues progressives de cellules et de *lacing*.
    3. **Chalumeau (*Torch*)** : impulsion thermique locale abaissant la tension interfaciale sur la carte de silicone → éclosion instantanée de grappes de micro-cellules.
    4. **Souffle (*Dutch Pour*)** : jet radial divergent basse pression poussant les couches vers l’extérieur en pétales/digitations fines.
    5. **Tournette centrifuge (*Spin Table*)** : champ de force centrifuge $\mathbf{f}_{\text{spin}} = \omega^2 (\mathbf{x} - \mathbf{c})$ + Coriolis léger étirant radialement les cellules en spirales.
    6. **Inclinaison gravitaire (*Tilt*)** : vecteur gravité 2D manipulable (pad/curseur ou inclinaison) faisant glisser la nappe visqueuse avec conservation des frontières.
- **Budget & garde-fous** : `~1,1–1,5 ms` GPU (`640×400`, 2 sous-pas Cahn-Hilliard + injection de force). Énergie cinétique bornée (`clamp` sur force capillaire/RT), zéro `NaN`/`Inf`, zéro fuite dans les obstacles SDF.

---

### 5.2 Rendu Surface 2,5D PBR, Alvéoles Épaisses & Craquelure Multi-Échelle (`web/pour.js` + `display`) `[Neon High]`

- **Fichiers à modifier** : `web/pour.js` (kernel `pourHeight` + passe fragment `drawPour` dans `sceneHDR` avant Bloom/AgX), `web/solver.js` (aiguillage du rendu composite).
- **Champ de hauteur physique & parallaxe multi-couches** :
  - Reconstruction d’une carte de hauteur physique `pourHeight` (`r16float` ou canal `r` d’une texture auxiliaire) par couche :
    - **Cloisons en crête** sur les frontières de phase $|\nabla\phi|$ (bourrelets capillaires),
    - **Ménisques bombés** à l’intérieur de chaque cellule ouverte (`smoothstep` sur $\phi$ + épaisseur `thickness`),
    - **Parallaxe optique** (*parallax offset mapping* 2 couches) entre le voile supérieur percé et la sous-couche profonde → impression immédiate de profondeur dans les alvéoles,
    - **Occlusion ambiante locale (AO)** calculée sur 8 directions radiales autour de la crête des alvéoles + éclairage PBR GGX couplé à `sunX/sunY` et à l’environnement lumineux de Sillage.
- **3 finitions artistiques dédiées (`finishKind = 0..2`)** :
  1. **Vernis Résine Épaisse (`0`)** : couche de vernis transparent (*clearcoat* GGX rugosité `0,06`, Fresnel `F0 = 0,04`) sur peinture fraîche bombée, reflets spéculaires nets sur les ménisques et bords de cellules tranchants.
  2. **Membrane Métal / Gel 3D (`1`)** : parois cellulaires métalliques épaisses (`metallic = 0,92`, teinte chrome/or/cuivre, forte AO dans les cavités) posées sur une sous-couche gel translucide ondulée à réflexion spéculaire douce.
  3. **Argile / Terre Cuite Craquelée (`2`)** : surface mate minérale (`roughness = 0,72–0,88`) combinant **double échelle cellulaire** (macro-cellules issues de $\phi$) et **micro-craquelures Voronoi internes** modulées par l’épaisseur et le gradient de séchage (creusement normal + AO dans les fissures).
- **Budget & garde-fous** : `~0,55–0,75 ms` GPU à `1280×800`. Composition directe dans `sceneHDR` (compatible Bloom, Sunrays et AgX existants), sans toucher aux bindings `0..7` de `display`.

---

### 5.3 Marbrure Ebru Ultra-Fine sans Diffusion (*Reference Map*) (`web/pour.js`) `[Neon High]`

- **Fichiers à modifier** : `web/pour.js`, `web/solver.js`.
- **Principe mathématique (*Reference Map* $\psi(\mathbf{x}, t)$)** :
  - Au lieu d’advecter directement des pixels de couleur (qui subissent une diffusion numérique après quelques dizaines d’étirements), on advecte le champ de **coordonnées matérielles d’origine** $\psi(\mathbf{x}, t) \in \mathbb{R}^2$ stocké en **`rg32float`** (précision 32 bits indispensable pour préserver des filaments d’épaisseur sub-pixel) :
    $$\frac{\partial \psi}{\partial t} + (\mathbf{u} \cdot \nabla)\psi = \mathbf{0}$$
  - Advection RK2 / BFECC limitée dans le champ de vitesse MAC de Sillage (couplée directement au **peigne Ebru** et aux **symétries `none..k6`**).
  - **Injection analytique de gouttes nettes** : chaque nouvelle goutte Ebru de centre $\mathbf{c}_k$ et rayon $R_k$ applique la transformation analytique incompressible (préservant l’aire, *area-preserving marbling map*) directement sur $\psi$ :
    $$\psi_{\text{new}}(\mathbf{x}) = \mathbf{c}_k + (\psi(\mathbf{x}) - \mathbf{c}_k)\,\sqrt{1 - \frac{R_k^2}{\|\psi(\mathbf{x}) - \mathbf{c}_k\|^2}} \quad (\text{pour } \|\psi - \mathbf{c}_k\| > R_k)$$
    et enregistre la couleur/anneau de la goutte dans la table de strates analytiques (`maxDrops = 128`, buffer uniforme/storage compact) → **strates concentriques multicolores haute fréquence tranchantes au pixel près**, sans aucun flou même après des dizaines de passages de peigne !
  - **Ré-ancrage progressif sous fort étirement** : suivi du déterminant et de la valeur singulière maximale $\sigma_{\max}(\nabla\psi)$ ; au-delà d’un seuil configurable ($\sigma_{\max} > 24$), cuisson progressive (*baking*) dans une texture haute résolution `ebruBaked` (`rgba16float`, `1280×800`) + réinitialisation locale de $\psi \leftarrow \mathbf{x}$ sans saut visuel, permettant des sessions longues illimitées.
- **Budget & garde-fous** : `~0,45–0,65 ms` GPU (`rg32float` à `640×400` ou `1280×800` selon profil). Ré-ancrage sans artéfact de couture, anti-aliasing analytique `fwidth(psi)` sur les frontières de strates.

---

### 5.4 Passerelle Encre Turing Brillante (réutilisation de Phase 3.1) `[Neon Medium]`

- **Fichiers à modifier** : `web/pour.js`, `web/solver.js`, `web/settings.js`.
- **Architecture zéro duplication** :
  - Ne **pas** dupliquer `web/reaction-diffusion.js` : lorsque la passerelle *Encre Turing* est active, `web/pour.js` lit directement la texture de sortie `rdTex` (`u, v` de Gray-Scott `3.1`) comme champ de phase/hauteur d’entrée de la passe PBR `5.2` (finition *Vernis Résine Épaisse*).
  - Enrichissement visuel dédié :
    - Relief bombé brillant sur les crêtes de $v$ (effet encre visqueuse fraîchement déposée),
    - **Micro-bulles interstitielles** procédurales le long de l’isocontour $v \approx 0{,}22$ modulées par la vitesse locale du fluide,
    - Palette encre dense Kubelka-Munk (noir de Chine / indigo / or liquide / carmin).
- **Budget & garde-fous** : `+0,15 ms` au-dessus du coût de `3.1 Gray-Scott` + `5.2` (aucun solveur supplémentaire).

---

### 5.5 Intégration UI, Préréglages & Non-Régression `[Neon Medium]`

- **Fichiers à modifier** : `web/index.html`, `web/settings.js`, `web/app.js`, `web/experiments.js`, `serve.mjs`, `.runtime/roadmap-regression.mjs`, `.runtime/render-presets.mjs`, vignettes `web/presets/*.webp`.
- **Placement UI (`d48e8d2`, cohérent avec `3.5`)** :
  - Dans `#fluid` → nouveau dossier repliable **`Coulée & Marbrure`** (`#pourFolder`) :
    - Interrupteur `#pourEnabled`, sélecteur de moteur `#pourMode` (`Coulée Cellulaire`, `Marbrure Ebru`, `Encre Turing`),
    - Sélecteur de finition 2,5D `#pourFinish` (`Vernis Résine`, `Métal / Gel 3D`, `Argile Craquelée`),
    - Sélecteur d’outil actif réutilisant la gestuelle de `strokes.js` (`Verser / Flip Cup`, `Raclette / Swipe`, `Chalumeau`, `Souffle / Dutch Pour`, `Tournette`, `Inclinaison`),
    - Curseurs compacts (`pourSilicone`, `pourTension`, `pourRelief`, `pourMica`, `pourSpin`, `pourTiltX`, `pourTiltY`) + bouton `Nouvelle coulée` (`#pourReset`).
  - Intégration propre dans `comparisonConfig()` (`web/experiments.js` : `pourEnabled: false`, `ebruRefMap: false`), `resetEverything` (`app.js`), historique Annuler/Rétablir (`edits`), liens `#atelier=...` et prises de gestes JSON.
- **9 préréglages curatés dans `looks` (clés strictement `[a-z0-9]+` pour `serve.mjs`)** :

| Clé `looks` | Nom affiché | Vignette (`web/presets/`) | Fonctionnalité mise en valeur |
| --- | --- | --- | --- |
| `lacingneon` | Lacing Néon | `lacingneon.webp` | 5.1 — Dentelle fine *lacing* néon sur fond sombre + Kubelka-Munk |
| `swipeglitter` | Swipe Pailleté | `swipeglitter.webp` | 5.1 — Raclette *Swipe Card* + paillettes mica orientées par cisaillement |
| `goldcobalt` | Nervures Or & Cobalt | `goldcobalt.webp` | 5.1 + 5.2 — Voile or métallique sur cobalt opaque + vernis résine épaisse |
| `emeraldfingers` | Digitations Émeraude | `emeraldfingers.webp` | 5.1 — Digitations visqueuses Saffman-Taylor + souffle *Dutch Pour* |
| `blacklava` | Lave Noire | `blacklava.webp` | 5.1 + 5.2 — Croûte noire cellulaire + chalumeau sur braises opaques |
| `gelchrome` | Gel & Chrome 3D | `gelchrome.webp` | 5.2 — Finition Membrane Métal / Gel 3D à forte AO + parallaxe |
| `crackedclay` | Argile Craquelée | `crackedclay.webp` | 5.2 — Finition Argile / Terre Cuite à double échelle + craquelures Voronoi |
| `ebrustrata` | Ebru Strates Fines | `ebrustrata.webp` | 5.3 — Marbrure *Reference Map* sans diffusion + peigne Ebru |
| `turingink` | Encre Turing | `turingink.webp` | 5.4 — Passerelle Gray-Scott (`3.1`) + vernis humide & micro-bulles |

- **Budget performances & VRAM Phase 5 (`1280 × 800`, profil *Équilibrée*)** :

| Module Phase 5 | Budget GPU cible / image | Surcoût VRAM (si actif) | Surcoût si inactif |
| --- | --- | --- | --- |
| Solveur Coulée Multi-Couches (`640×400`, 2 sous-pas CH) | `+1,30 ms` | `~6,0 Mo` (`pourPhase/Base/Veil`) | `0 ms / 0 Mo` |
| Rendu Surface 2,5D PBR + AO + Craquelure | `+0,65 ms` | `~1,5 Mo` (`pourHeight`) | `0 ms / 0 Mo` |
| Marbrure Ebru *Reference Map* (`rg32float` + bake) | `+0,55 ms` | `~6,0 Mo` (`psi0/1` + `ebruBaked`) | `0 ms / 0 Mo` |
| Passerelle Encre Turing (réutilise `rdTex` de 3.1) | `+0,15 ms` | `0 Mo` | `0 ms / 0 Mo` |

> Total GPU combiné (fluide base + Coulée/Ebru + Rendu 2,5D + Bloom + AgX) : **`~4,2–5,0 ms`**, soit **`≥ 60 IPS` garantis à `1280×800`** (et `> 120 IPS` sur GPU discret).

- **Critères de sortie & validation Phase 5** :
  - [ ] Compilation WGSL **0 erreur / 0 avertissement** dans WebGPU (`getCompilationInfo()`) **et** validation syntaxique/alignement **Naga 30 / `wgpu 30`** (aucun mot réservé WGSL, `PourParams` aligné 16 octets, portabilité vérifiée pour `PLAN-RUNE.md` et `Liquid-balls/native`).
  - [ ] Isolation stricte : slots `0..155` de `Settings` et bindings `0..7` de `display` intacts ; `.runtime/neon-regression.mjs` passe à 100 % (6 expériences labo + Strouhal Kármán $St \in [0{,}17 ; 0{,}19]$ + `maxSolidNormalVel === 0`).
  - [ ] Invariants quantitatifs dans `.runtime/roadmap-regression.mjs` :
    - Conservation approchée de la phase $\phi$ (`0` `NaN`/`Inf`, bornes $[0, 1]$ respectées après 10 s de simulation + outils Swipe/Torch/Spin),
    - Contraste d’interface net en mode *Reference Map* (gradient haute fréquence préservé après 5 passages de peigne, ré-ancrage sans décrochage),
    - Zéro régression UI responsive `390 px` et `gpuTiming.totalMs <= 10 ms` (`≥ 60 IPS @ 1280×800`) sur chacun des 9 préréglages.
  - [ ] Entrée `"/pour.js"` ajoutée à `serve.mjs`, exclusions ajoutées à `comparisonConfig()`, et 9 vignettes `web/presets/*.webp` générées via `.runtime/render-presets.mjs`.

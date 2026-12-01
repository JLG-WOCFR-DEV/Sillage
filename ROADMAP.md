# Sillage · Feuille de route

## Premier lot créatif

Le mode Liquide propose un film mince réglable en nanomètres et en intensité. La couleur dépend de la densité et de la pente locale de la surface. Les braises utilisent la vitesse des traceurs, une fusion additive et la chaîne de bloom existante.

**H** ouvre et ferme Zen. Sous **Effets → Sunrays**, choisir **Placer le soleil sur la scène**, puis faire glisser la source. Sous **Scène**, **Surprends-moi** combine une variation avec une phase de palette et une intensité de tourbillons. **Réglages → Lien** encode les réglages et la scène dans le fragment de l’adresse. Pour ouvrir un lien localhost sur une autre machine, il faut y servir Sillage à la même adresse. **REC** enregistre les surfaces WebGPU sans les menus. Le second clic télécharge la vidéo au format choisi par MediaRecorder. Le débit d’images dépend du rendu et de l’encodeur.

## Lots suivants

| Lot | Dépendance et validation |
| --- | --- |
| Instrumentation et gestes | Mesurer les passes avec timestamp-query lorsque le GPU le permet. Remplacer les cinq contacts fixes par un buffer de traits. Tester souris, cinq doigts et salves simultanées dans les deux vues. |
| Outils de dessin | Ajouter symétries radiales et miroir, peigne d’Ebru, pression et inclinaison du stylet, vortex et sources persistantes. Transformer aussi les vecteurs de vitesse de chaque copie du geste. |
| Studio VJ | Piloter forces, palette et lumière avec un fichier audio puis un micro autorisé. Enregistrer les gestes horodatés, la graine et les réglages pour le rejeu. Vérifier les permissions dans WebView2. |
| Couleur transportée | Ajouter une texture couleur pour la photo importée, son advection et sa réfraction. Prototyper séparément le dépôt pigmentaire, le mélange soustractif et le séchage sur papier. |
| Rendu avancé | Comparer AgX et le rendu actuel sur chaque palette. Évaluer le HDR sur écran compatible et le décalage chromatique piloté par la vorticité. |
| Expérimental | Flot optique webcam, transparence et fenêtre sans bordure après essai du runtime natif. |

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


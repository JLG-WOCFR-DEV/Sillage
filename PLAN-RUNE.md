# Sillage · Plan de passage à Rune et au solveur Rust

État au 2 décembre 2026. Ce plan remplace Native Shell (nsh) et la WebView par [Rune](https://github.com/anomalyco/rune), un framework d’interface natif en Rust doté de son propre moteur de rendu GPU. Le pilotage du solveur passe de JavaScript à Rust.

## 1. Décisions et hypothèses

| Sujet | Décision proposée | Raison |
| --- | --- | --- |
| « Solveur en Rust » | Le solveur devient une crate Rust qui pilote le GPU par `wgpu`. Les noyaux WGSL actuels sont conservés et découpés en modules. Une seconde crate, purement CPU, sert de référence pour les tests. | Un solveur entièrement CPU ne tient pas la charge : pigment 2 048 × 1 280 avec MacCormack, multigrille et 1 048 576 traceurs à 60 i/s. Le WGSL existe et a été validé, Rune expose `wgpu` aux apps et `naga` valide le WGSL à la compilation. |
| Version de Rune | Dépendance git épinglée sur une révision de la branche `dev` (aujourd’hui `72250ec`), toolchain `1.99.1` imposée par Rune, et bloc `[patch.crates-io]` recopié depuis Rune. | Rune est en préversion, sans tag ni politique de stabilité, et n’accepte pas de pull request. |
| Hôte GPU | Fenêtre : DX12 sous Windows, Vulkan sous Linux, backend Metal propre à Rune sous macOS. Web : WebGPU. | Ce sont les choix par défaut de Rune. Si le backend Metal de Rune refuse un noyau, `default-features = false` revient à `wgpu` sur Metal. |
| Version web | La version JavaScript actuelle reste en ligne jusqu’à la parité. Elle est ensuite remplacée par la même app Rune compilée en WebAssembly. | La cible web de Rune est expérimentale. Il lui manque l’audio, l’enregistreur, les menus natifs et les fenêtres multiples. |
| Dépôt | Branche `rune` dans ce dépôt, avec un espace de travail Cargo à la racine. `web/` et `native/` restent intacts jusqu’à la phase 7. | La version JS sert d’oracle de non-régression pendant tout le portage. |

## 2. Ce que Rune apporte, et ce qui manque

Ce bilan vient de la lecture du README, de `WEB.md`, de `examples/gpu-compute` et de `crates/rune/src/frame/compositor.rs`, à la révision `72250ec`.

| Besoin de Sillage | Dans Rune | Écart |
| --- | --- | --- |
| Passes de calcul et de rendu propres à l’app | `App::compositor(impl Compositor<S>)`. `Frame` fournit `device`, `queue`, `encoder`, `target`, `dt`, `gpu_handle()` (pour construire les pipelines sur un autre thread) et `request_redraw()`. `Renderer::draw_with` peint une texture de l’app à l’emplacement `rune::effect(SLOT)` de l’arbre. `examples/gpu-compute` fait exactement cela. | Aucun. C’est la pièce centrale du plan. |
| Interface (barre, dock, réglages repliables, menus contextuels) | `row`, `col`, `el`, `text`, `rune-kit` (contrôles, `shortcut_recorder`), animations à ressort, AccessKit. | Il faut tout réécrire : 940 lignes de `app.js`, 290 de `settings.js`, 282 de `style.css`. |
| Clavier, raccourcis, menus | `App::shortcuts`, `App::global_shortcut`, `El::on_key`, `App::menu`, `Tx::popup_menu`. | La table de raccourcis de `app.js` se transpose directement. Les doubles déclenchements entre WebView et accélérateur natif disparaissent. |
| Plein écran | `Tx::set_full_screen`, `Cx::is_full_screen`. | Corrige la limite actuelle sous Windows : la touche F et la case des réglages remarchent. |
| Fichiers, glisser-déposer, presse-papiers | `Tx::open_files`, `El::on_drop_files`, `Tx::copy(ClipboardContent)`. | À vérifier : la copie d’une image dans le presse-papiers. |
| Matériau de fenêtre | `system_material` : acrylique sous Windows, matériau macOS, flou d’arrière-plan sous Wayland. | Le Mica n’est pas nommé. L’acrylique le remplace, sinon on passe par la crate `window-vibrancy`. |
| Affichage d’images CPU (caméra, spectre, HUD) | `Pixels::from_shared` / `set_shared` : tampon RGBA partagé sans copie, mis à jour sans relancer `view`. | Aucun écart pour 320 × 200 à 60 i/s. |
| Stylet (pression, inclinaison, gomme) | `PointerInput` : position, boutons, molette. Ni pression ni inclinaison. | **Écart.** Gomme et bouton latéral restent possibles par les boutons. Pression et inclinaison : ouvrir une issue chez Rune, ou lire Windows Ink et NSEvent depuis le handle de fenêtre. |
| Pincement du trackpad | Molette en points précis. | À vérifier : le pincement et le Force Touch de macOS. |
| Caméra | Absente. | `nokhwa` en natif (Media Foundation, AVFoundation, V4L2), `web-sys` `getUserMedia` sur le web. |
| Micro, son du système | `rune-media` : `Player`, `AudioOutput`. L’enregistreur ne vise que macOS. | `cpal` pour le micro sous les trois systèmes. Son du système : boucle WASAPI par `cpal` sous Windows, ScreenCaptureKit sous macOS, source *monitor* PipeWire ou Pulse sous Linux. Décodage de fichiers par `symphonia`, FFT par `realfft`. |
| Vidéo H.264 | Aucun encodeur de vidéo pour une texture de l’app. | Relecture GPU asynchrone des images, puis encodeur matériel : Media Foundation sous Windows, VideoToolbox sous macOS, `ffmpeg` installé ou GStreamer sous Linux. Sur le web : `canvas.captureStream()` avec `MediaRecorder`. C’est le lot le plus coûteux. |
| Sortie HDR étendue (`rgba16float`, `extended`) | Pas d’option exposée. | Abandonnée au départ. Le tone mapping AgX reste. |
| Feuille de partage macOS | Absente. | `objc2` avec `NSSharingServicePicker`. |
| Tests d’interface | `--snap out.png`, `--tree tree.json`, `--script x.json --frames N`, `App::headless_runtime` dans `cargo test`, horloge virtuelle déterministe. | Remplace les scripts CDP (`qa.mjs`, `studio-ui.mjs`, `keys-test.mjs`). |

## 3. Architecture cible

```
Cargo.toml                 espace de travail, patch Rune, toolchain 1.99.1
crates/
  sillage-core/            sans GPU : réglages (serde), scènes, variations, expériences,
                           palettes, profils de qualité, encodage des traits (strokes.js),
                           format des prises JSON (compatible avec la version JS),
                           table des raccourcis
  sillage-solver/          wgpu seul, indépendant de Rune
    shaders/               fluid.wgsl découpé : advect, forces, confine, dye, colour,
                           pressure (Jacobi, SOR, multigrille), obstacles, particles,
                           bloom, rays, display
    src/fields.rs          textures et tampons, changement de profil par rééchantillonnage
    src/step.rs            un pas de temps (l’orchestration de solver.js)
    src/pressure.rs        pressure.js
    src/obstacles.rs       obstacles.js (SDF, normales, murs dessinés)
    src/particles.rs       particles.js (traceurs, filés, bain moussant)
    src/display.rs         vues, bloom, sunrays, AgX, aberration
    src/inspect.rs         relecture des champs, requêtes d’horodatage
  sillage-ref/             solveur CPU f64 pour petites grilles, oracle des tests
  sillage-media/           audio (cpal, symphonia, realfft), caméra (nokhwa),
                           flot optique et HUD caméra (camera-hud.js), PNG, vidéo
  sillage-app/             l’app Rune : State, view, Compositor, entrées, menus
    src/compositor.rs      pas du solveur, puis peinture aux emplacements d’effet
    src/ui/                barre, dock, dossiers de réglages, moniteurs, export, aide
    src/platform/          windows.rs, macos.rs, linux.rs, web.rs
tools/
  sillage-bench/           CLI sans fenêtre : pas fixe, métriques JSON, PNG
```

Flux d’un frame :

1. `view` est relancé seulement quand l’état change.
2. `Compositor::render` met à jour l’uniforme, lit les traits du frame, enchaîne les passes du solveur dans `f.encoder`, puis prépare la texture d’affichage.
3. `f.ui.draw_with` peint l’interface Rune et, à l’emplacement `SLOT_CANVAS` (deux emplacements en Laboratoire), la texture finale.

Le solveur reçoit seulement `&wgpu::Device`, `&wgpu::Queue` et un `CommandEncoder`. Il se teste donc sans Rune, et `sillage-bench` le lance seul.

## 4. Phases

Chaque phase se termine par une porte de validation mesurable. La version JS sert d’oracle : ses mesures déjà publiées dans `ROADMAP.md` servent de valeurs de référence.

### Phase 0 · Repérage technique (go / no-go)

- Compiler et lancer `examples/hello` et `examples/gpu-compute` de Rune sous Windows, en DX12, avec `--snap`.
- Porter un seul noyau, `advectVelocity`, avec sa texture `rgba16float` en stockage, et l’afficher à un emplacement d’effet.
- Vérifier sur DX12, Vulkan (Linux), le Metal de Rune et WebGPU (`scripts/web-build.sh`) :
  - les textures de stockage `rgba16float` en écriture ;
  - la mémoire partagée de groupe (niveau grossier de la multigrille) ;
  - `timestamp-query` ;
  - le dispatch indirect.
- Vérifier l’affichage d’un tampon `Pixels` à 60 i/s et l’existence d’un champ de pression du pointeur.

**Porte :** les quatre backends exécutent le noyau sans erreur de validation. Sinon, on bascule macOS sur `wgpu` Metal ou on reste sur nsh.

### Phase 1 · `sillage-solver` sans interface

- Porter `solver.js`, `pressure.js`, `obstacles.js`, `particles.js` et les noyaux de `fluid.wgsl` (23 points d’entrée de calcul, plus l’affichage).
- `sillage-core` : réglages, scènes, profils Éco, Équilibrée et Ultra.
- `sillage-bench` : pas fixe `dt = 1/60`, export de `div_RMS`, `max |u_n|`, temps GPU et PNG.
- `sillage-ref` : advection, diffusion et projection sur 64 × 40 en f64, comparées au GPU.

**Porte :**
- Boîte fermée 320 × 200, Jacobi 20 : `div_RMS` à ±5 % de 0,196.
- Soufflerie 320 × 200, multigrille : St = 0,18 ± 0,005, flux à moins de 0,05 %.
- Faces solides : `max |u_n| = 0`, aucun traceur dans les solides.
- Temps GPU inférieur ou égal à celui de la version JS sur la même carte.
- Deux exécutions à pas fixe identiques au bit près.

### Phase 2 · Coquille Rune minimale

- Fenêtre, toile plein cadre, `Compositor` et pas du solveur.
- Pointeur vers traits : geste, cinq contacts, symétries, peigne.
- Pause, pas à pas, recommencer, plein écran, raccourcis principaux.
- Menus natifs Fichier, Édition et Fenêtre.

**Porte :**
- Remise à zéro et pause identiques au pixel près.
- F11 et F fonctionnent sous Windows.
- `--script` rejoue un geste et `--snap` donne une image stable.

### Phase 3 · Parité de l’interface

- Barre d’icônes, dock d’outils avec popovers de symétrie et de taille, réglages en dossiers repliables générés depuis un schéma unique (le portage de `settings.js`), onglets, variations, scènes.
- Laboratoire en double vue : deux emplacements, horloge et gestes partagés.
- Préréglages personnels et dossiers ouverts, en JSON dans `rune::dirs::AppDirs`. Lien des réglages : même encodage que le fragment web.
- Aide et crédits, liste des raccourcis.

**Porte :**
- Toutes les commandes de `README.md` sont présentes.
- `--tree` montre 22 dossiers.
- Pas de débordement à 390 px de large.
- Les seize expériences du Laboratoire tournent.

### Phase 4 · Médias et export

- Son : fichier, micro, spectre de 40 bandes, modulation et salves sur les attaques de basse.
- Caméra : capture, flot optique de Lucas–Kanade, HUD à cinq couches (le portage de `camera-hud.js`).
- Prises : enregistrement et rejeu, JSON compatible avec la version JS.
- Export : PNG, fond transparent, copie, vidéo.

**Porte :**
- Une prise enregistrée en JS se rejoue à l’identique en Rust.
- Une mire en mouvement pousse le fluide vers la droite.
- Un accord synthétique sépare basses, médiums et aigus.
- Une vidéo de 10 s à 60 i/s se lit sans image perdue.

### Phase 5 · Spécificités des plateformes et paquets

| | Windows | macOS | Linux |
| --- | --- | --- | --- |
| Matériau | Acrylique (`system_material`) ou Mica (`window-vibrancy`) | Vibrance (`system_material`) | Flou Wayland si disponible |
| Son du système | Boucle WASAPI | ScreenCaptureKit (14.2+) | Source *monitor* PipeWire ou Pulse |
| Vidéo matérielle | Media Foundation H.264 | VideoToolbox H.264 | GStreamer ou `ffmpeg` |
| Stylet | Gomme et bouton latéral, pression par Windows Ink si Rune ne l’expose pas | Pression, Force Touch, pincement | Gomme par les boutons |
| Partage | Copier l’image | `NSSharingServicePicker` | Copier l’image |
| Paquet | `.zip` signé ou MSIX | `.app` (`scripts/mac-app.md` de Rune), notarisation | AppImage ou Flatpak |

Les scripts T3 deviennent :
- `cargo run -p sillage-app --release` pour la fenêtre native ;
- la construction wasm suivie du serveur statique pour le web.

### Phase 6 · Version web Rune

- Construire `sillage-app` en `wasm32-unknown-unknown`, avec WebGPU par défaut.
- Fournir les médias par `web-sys` : `getUserMedia` pour la caméra et le micro, `getDisplayMedia` pour le son du système, `MediaRecorder` pour la vidéo.
- Fournir le lien des réglages par le fragment d’URL.
- `serve.mjs` sert le `.wasm`.

**Porte :**
- Mêmes mesures qu’en phase 1 dans Chrome.
- Démarrage en moins de 2 s.
- Taille du `.wasm` compressé mesurée et acceptée.

### Phase 7 · Retrait de l’ancienne pile

- Supprimer `native/`, le mode natif de `launch.ps1` et `launch.mjs`, ainsi que `.runtime/nsh*`.
- Supprimer `web/*.js`, une fois la phase 6 validée.
- Mettre à jour `README.md` et `ROADMAP.md`.

## 5. Correspondance des fichiers

| Aujourd’hui | Demain |
| --- | --- |
| `web/fluid.wgsl` (1 123 lignes) | `sillage-solver/shaders/*.wgsl`, mêmes noyaux, modules séparés |
| `web/solver.js`, `pressure.js`, `obstacles.js`, `particles.js` | `sillage-solver/src/*.rs` |
| `web/strokes.js`, `experiments.js`, `settings.js` (schéma) | `sillage-core` |
| `web/app.js`, `settings.js` (interface), `index.html`, `style.css` | `sillage-app/src/ui/` |
| `web/studio.js`, `camera-hud.js` | `sillage-media` |
| `web/bridge.js`, `native/App.tsx`, `native/nsh.json` | `sillage-app/src/platform/` (les appels deviennent directs, le pont disparaît) |
| `.runtime/*.mjs` (QA par CDP) | `cargo test`, `--snap`, `--tree`, `--script`, `sillage-bench` |

## 6. Risques

| Risque | Effet | Parade |
| --- | --- | --- |
| API de Rune instable | Casse à chaque mise à jour | Révision épinglée. Montées de version volontaires, une fois par lot. Le solveur ne dépend que de `wgpu`. |
| Backend Metal maison de Rune incomplet pour le calcul | Noyaux refusés sous macOS | Phase 0 sur Mac. Sinon `default-features = false`. |
| Pas de pression du stylet | Perte d’une fonction du Studio | Issue chez Rune. Lecture native en dernier recours. |
| Encodage vidéo par plateforme | Lot long et fragile | Relecture asynchrone partagée. Encodeur derrière un trait. Linux passe d’abord par `ffmpeg`. |
| Web Rune expérimental | Régressions dans le navigateur | Version JS conservée jusqu’à la porte de la phase 6. |
| Aucun Mac ni Linux sur ce poste | macOS et Linux non vérifiés | Intégration continue GitHub Actions (macOS, Ubuntu 24.04) avec `cargo test` et `--snap`. Tests manuels sur une machine prêtée. |

## 7. Ordre de grandeur

| Phase | Taille relative |
| --- | --- |
| 0 | S |
| 1 | L |
| 2 | M |
| 3 | L |
| 4 | L |
| 5 | M à L, selon la vidéo |
| 6 | M |
| 7 | S |

Le chemin critique va de la phase 1 aux phases 3 et 4. Les phases 4 (médias) et 3 (interface) peuvent avancer en parallèle dès la fin de la phase 2.

# Sillage · Diagnostic de départ

20 décembre 2026 · [Retour à la roadmap](../ROADMAP-SILLAGE.md) · Code local `1eb7be0dbfb96687f05187555c1181c4e802acce`.

Les observations ci-dessous concernent cette révision. Les sondes Playwright ont vécu dans un profil de test. L’essai de rayon a changé une valeur d’uniforme dans cette seule page. Aucune modification du moteur, de l’interface ou des fichiers utilisateur.

## 1. Cadence et coûts

**Machine et protocole.** Windows, GeForce RTX 4080 identifiée par `nvidia-smi`, pilote 621.47. Chrome 159.0.8154.108 lancé sans fenêtre par Playwright, canal Chrome, WebGPU activé, liste de blocage GPU ignorée. L’adaptateur déclare NVIDIA Lovelace, sans repli logiciel, avec `timestamp-query`. DPR 1. Serveur réel `node serve.mjs`, origine locale 127.0.0.1:8731.

**Données par série** — [Équilibrée, 9 séries de 30 s](mesures-equilibree.json) et [Ultra, 15 séries de 10 s](mesures-ultra.json). Soit 420 secondes de collecte hors chauffe. Aucun moteur déclaré indisponible, aucune erreur de page ou de console enregistrée dans ces mesures.

| Profil et résolution | Scène | Appels/s¹ | p50¹ ms | p95 par série, ms | Intervalles > 33,33 ms² | GPU lissé¹ ms | Historique Mio |
|---|---|---:|---:|---|---:|---:|---:|
| Équilibrée 1 280 × 800 | Soie irisée | 164,8 | 6,1 | 6,2 / 6,2 / 6,2 | 0 | 0,87 | 158,2 |
| Équilibrée 1 280 × 800 | Panache | 158,4 | 6,1 | 11,8 / 6,3 / 6,5 | 0 | 0,72 | 158,2 |
| Équilibrée 1 280 × 800 | Rayleigh-Taylor 500k | 158,8 | 6,1 | 9,0 / 7,4 / 7,1 | 5 | 4,41 | 0 |
| Ultra 2 560 × 1 440 | Soie irisée | 164,6 | 6,1 | 6,2 / 6,2 / 6,3 | 0 | 1,05 | 314,6 |
| Ultra 2 560 × 1 440 | Panache | 163,9 | 6,1 | 6,2 / 6,2 / 8,3 | 0 | 1,27 | 314,6 |
| Ultra 2 560 × 1 440 | Rayleigh-Taylor 500k | 122,6 | 7,5 | 13,2 / 13,0 / 14,2 | 0 | 5,08 | 0 |
| Ultra 2 560 × 1 440 | Essaim · Nœud | 164,7 | 6,1 | 6,2 / 6,2 / 6,6 | 0 | 1,24 | 0 |
| Ultra 2 560 × 1 440 | Encre Turing | 164,0 | 6,1 | 6,2 / 6,3 / 6,7 | 0 | 1,07 | 0 |

¹ Médiane des trois résultats de série pour la colonne concernée. Le GPU est la médiane des **trois dernières valeurs lissées**, sans distribution brute. ² Somme sur trois séries. Les cinq intervalles longs de Rayleigh-Taylor sont sur la première série. Ils ne suffisent pas à identifier une cause.

**Reproduction de la collecte.**

1. Un profil de navigation vierge par résolution. Avant navigation, envelopper `requestAnimationFrame` pour relever `performance.now()` à l’entrée du rappel nommé `tick`, comme dans [bench.mjs](../tests/bench.mjs#L15). Attendre `window.__sillage`, appliquer le profil via `[data-quality]` puis attendre 1,5 s.
2. Choisir les clés par `#looks` avec événement `change`. Ordre de départ `silk, panache, mpmrayleigh`, puis en Ultra ajouter `swarmknot, turingink`. Décaler le départ d’un cran à chaque répétition. Attendre 3 s par scène. Première répétition avec capture de contrôle avant remise à zéro du compteur.
3. Sans geste, relever les intervalles pendant la durée indiquée. Trier les différences successives et prendre l’indice entier inférieur de `p × nombre` pour p50, p95 et p99. La cadence est le nombre d’intervalles divisé par la durée du premier au dernier horodatage. Le champ `frames` dénombre les intervalles. Contrôler la scène, le profil, les dimensions de `#primary` et les erreurs.
4. Via `page.evaluate`, relever `__sillage.solver.getGpuTiming()`, `historyBytes()`, `unavailable()` et la variation de `__sillage.simClock`. Vérifier les valeurs actives. En cas d’absence de requêtes, ne pas interpréter le coût GPU.

**Lecture.** Plusieurs scènes atteignent un plafond voisin de 165 rappels/s. Le p95 de Rayleigh‑Taylor en Ultra laisse moins de marge que les autres scènes de la même série. Sur les trois fins de série Ultra de Rayleigh‑Taylor, le poste de calcul hors pression est de 4,57 à 4,81 ms contre environ 0,36 ms de dessin. Ce poste regroupe le fluide et les moteurs optionnels. Il justifie de mesurer les transferts MPM séparément avant de réduire la qualité des effets.

**Limites.** Ces relevés évaluent la cadence de la boucle, sans mesure de présentation physique ni de latence écran. Les copies d’historique, les pas sans rendu et les transferts hors des passes horodatées ne sont pas inclus dans [frameMs](../web/solver.js#L795). Une valeur nulle d’historique signale ici le blocage volontaire du retour sur certains moteurs. Aucune mesure de VRAM totale. Les deux profils changent simultanément de taille, de charge et de durée de test. Ne pas déduire qu’Ultra accélère Panache. Ces sondages ne couvrent ni démarrage froid, ni appareil mobile, ni Mac, ni hôte natif, ni vraie projection. Ils ne remplacent pas la campagne P1.

## 2. Défauts reproduits et décisions

### F1 · Rechargement de Panache

Choisir Panache, attendre, relever `__sillage.config`, conserver la sortie de `__sillageProject.data()`, recharger la page à la même origine, puis rouvrir le projet avec `__sillageProject.open`.

| État | Clé active | Mode | Sources | initial | Injection automatique |
|---|---|---:|---:|---:|---|
| Sélection | panache | 4 | 2 | 2 | désactivée |
| Rechargement | panache | 4 | 0 | absent | désactivée |
| Projet rouvert | panache | 4 | 2 | 2 | désactivée |

La recette est disponible. La [restauration de navigation](../web/app.js#L745) remet le titre et la sélection, tandis que le [snapshot des réglages](../web/settings.js#L274) laisse de côté les sources et l’initialisation. Le [lecteur de projet](../web/app.js#L2424) emprunte un autre chemin. Le fichier projet testé restaure les deux sources.

### F2 · Labo et itérations

- Depuis Panache, comparer les itérations avec B = 40. Garder la sortie du projet pendant la comparaison. Après « Adopter B », la valeur de configuration est 40, la liste affiche une valeur vide et les données de projet contiennent 40. Au rechargement, la configuration revient à 0, donc au profil. Les [options du Labo](../web/app.js#L661) et [du lecteur](../web/settings.js#L219) diffèrent.
- Ouvrir le projet de comparaison dans une page neuve. Message obtenu « expérience “mine” absente de cette version ». L’expérience est [construite à la volée](../web/app.js#L678). Le nom seul ne donne ni la base ni les valeurs A et B.

### F3 · Perte de groupes de traits

Essai Node sur le vrai [makeStrokeList](../web/strokes.js#L51), symétrie `k6`, chaque source identifiée par un indice de teinte. Lecture du type et de la teinte dans les flottants 8 et 10 de chaque enregistrement de 16 flottants. Il s’agit du tampon produit, sans estimation visuelle.

| Entrées | Demandé | Produit | Copies par source |
|---|---:|---:|---|
| 24 sources seules | 288 | 256 | 21 complètes, puis 4, 0, 0 |
| 6 sources, peigne 16 dents | 264 | 256 | 12, 12, 12, 12, 12, 4 |
| 2 sources, deux contacts au peigne | 408 | 256 | 0, 0 |
| 24 sources, cinq contacts au peigne | 1 248 | 256 | Toutes à zéro |

Les gestes sont ajoutés avant les sources. La limite est appliquée pendant la copie et peut couper un groupe au milieu. Une hausse isolée de la taille du tampon laisserait des limites locales dans d’autres modules.

### F4 et E1 · Deux écarts de temps indépendants

**Intégration.** Mettre Rayleigh-Taylor en pause en Équilibrée. Appeler `solver.frame(config,1/fps,false)` exactement `fps` fois. Lire le premier flottant de chaque écriture du tampon `mpmParams` dans une sonde Playwright, puis multiplier par les 10 sous-pas du profil. La quantité observée est la durée envoyée au noyau, indépendamment du temps réel d’exécution.

| Cadence demandée | 24 | 30 | 60 | 120 |
|---|---:|---:|---:|---:|
| Durée attendue en s | 1 | 1 | 1 | 1 |
| Durée intégrée MPM en s | 0,40 | 0,50 | 1,00 | 1,00 |

[Le moteur borne chaque appel à 1/60 s](../web/mpm.js#L1901), alors que [l’export avance son horloge du pas demandé](../web/app.js#L869). La lecture à 24 ou 30 images/s ralentit donc la **simulation MPM** dans ce chemin.

**Fichier.** Export réel du bouton GIF sur Rayleigh-Taylor 500 000, durée choisie 4 s. Décodage avec Pillow, 480 × 300, 96 images de 40 ms, total **3,84 s**. Les 125 appels incluent 29 images d’amorçage. L’horloge de l’atelier avance de 5,208 s, le MPM reçoit 2,083 s en incluant cet amorçage. Sur les 96 pas de sortie seuls, le MPM reçoit 1,6 s. Le [délai GIF unique](../web/loop-export.js#L275) explique la durée du fichier. Corriger le pas physique et les délais GIF séparément. Aucune vidéo MP4/WebM décodée dans cette étude.

### P3 · Profil Éco

En partant de Rayleigh-Taylor en Équilibrée, basculer en Éco donne 500 000 dans la configuration et 65 536 dans le tampon GPU. Resélectionner ensuite la même recette en Éco donne 32 768 aux deux endroits. L’[adaptation à la sélection](../web/app.js#L729) et le [plafonnement du moteur](../web/mpm.js#L1865) s’additionnent différemment selon le parcours. La sonde a lu le nombre actif au troisième flottant du tampon, sans extrapolation depuis le menu.

## 3. Rayleigh-Taylor · Essai de couverture à état égal

Ultra, DPR 1, toile 2 560 × 1 440, 500 000 particules. Réinitialisation puis 180 pas de 1/60 s sans affichage. Rendu du même état à pas nul. La sonde remplace le flottant d’indice 30 de la copie de `mpmParams` envoyée au GPU. Elle ne modifie ni les positions ni les vitesses. La dernière mesure rétablit le rayon initial.

| Rayon | Pixels sombres dans la bande dense | Moyenne du maximum RVB sur 255 |
|---|---:|---:|
| 1,45 px, origine | 24,713 % | 63,14 |
| 2,03 px, ×1,4 | 0,189 % | 97,34 |
| 2,61 px, ×1,8 | 0 % | 102,28 |
| 2,90 px, ×2 | 0 % | 102,72 |
| 3,48 px, ×2,4 | 0 % | 102,88 |
| 1,45 px, retour | 24,713 % | 63,14 |

Bande dense située en (380, 320), 1 800 × 160 pixels, lecture de la toile sans interface. Seuil de contrôle `max(R,V,B) < 18`. Ce test local mesure un symptôme de sous-couverture. Il ne donne ni la porosité physique ni une mesure sur toute l’image.

**Détail de l’interface entre les fluides** — Captures sans redimensionnement de la zone (1 080, 350), 400 × 380 px. Cliquer pour examiner chaque fichier à 100 %.

| Origine | ×1,4 | ×1,8 |
|---|---|---|
| [![Origine](rayleigh-100.png)](rayleigh-100.png) | [![Rayon multiplié par 1,4](rayleigh-140.png)](rayleigh-140.png) | [![Rayon multiplié par 1,8](rayleigh-180.png)](rayleigh-180.png) |

**Interprétation.** Le rayon explique une grande partie du défaut dans la bande dense. Des lignes noires subsistent dans les zones étirées jusque sur le troisième extrait. La luminance augmente sensiblement quand les particules se recouvrent. Commencer par une couverture adaptative normalisée, contrôler les gouttelettes et les filaments sur le barrage, puis mesurer le surcoût en mouvement. Aucun multiplicateur global retenu.

## 4. Limites de l’audit

Les observations s’appuient sur les sources, les sondes ciblées et les captures décrites ici. Le nombre de 53 rendus et 22 expériences est issu de [experiments.js](../web/experiments.js), hors comparaison dynamique. Chaque rendu possède une vignette sur disque et une catégorie. L’ouverture exhaustive, la suite historique complète, le calibrage PhysStudio et la compilation de Rattle n’ont pas été réalisés dans cette étude. Les décisions, hypothèses de coût et validations à mener figurent dans la [roadmap](../ROADMAP-SILLAGE.md).

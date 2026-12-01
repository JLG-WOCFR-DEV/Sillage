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

## Lot réservé à neon · Obstacles solides et soufflerie

1. Établir une référence sans obstacle sur un pas de temps fixe. Instrumenter le flux aux faces, la divergence résiduelle et le temps GPU. Conserver les conditions fermées des expériences existantes.
2. Introduire les faces solides sur la grille MAC. Rendre cohérents divergence, coefficients du système de pression, projection, advection et confinement. Vérifier la vitesse normale aux murs et le confinement du pigment et des traceurs, y compris lors de l’édition du masque.
3. Construire une soufflerie à entrée prescrite et sortie ouverte. Commencer par un cylindre résolu, avec vitesse, diamètre et viscosité documentés. Valider le détachement alterné à plusieurs résolutions, comparer le nombre de Strouhal au régime de Reynolds testé.
4. Comparer Jacobi à pression persistante, SOR et multigrille si les mesures de convergence le justifient. Évaluer séparément la dissipation du transport de vitesse avant de changer son schéma.
5. Introduire ensuite murs dessinés, profil d’aile et texte. Livrer un avant/après synchronisé, les mesures et la régression des expériences existantes.


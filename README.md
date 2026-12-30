# Sillage — Atelier de fluides

Démo interactive de fluides 2D inspirée de [l’article de Volodymyr Shcherbiuk](https://vlsch.com/blog/fluid-simulation-navier-stokes) et de [sa publication sur X](https://x.com/VL_Shch/status/2127848190577930744).

## Lancement

| Version | Sous Windows | Exécution |
| --- | --- | --- |
| WebGPU seule | Double-cliquer sur `Lancer-WebGPU.cmd` | Le navigateur ouvre http://127.0.0.1:8731/ |
| Établi | Ouvrir http://127.0.0.1:8731/etabli quand le serveur tourne | Bac à sable : objets, engrenages, chaînes, eau et dix matériaux |
| Fenêtre native | Double-cliquer sur `Lancer-Natif.cmd` | Native Shell 0.7.2, backend GPUI Fast, barre de titre propre à Sillage et surface WebGPU dans WebView2 |

Les deux lanceurs utilisent Node.js et partagent le serveur local. Le lanceur natif cible Windows x64 et télécharge, si nécessaire, les deux archives officielles de [Native Shell](https://github.com/longbridge/nsh/releases/tag/v0.7.2). Il vérifie leurs empreintes SHA-256 avant extraction. WebView2 et un pilote graphique prenant en charge WebGPU sont requis pour la fenêtre native.

Sur toutes les plateformes, `node launch.mjs web` ouvre la version navigateur et `node launch.mjs native` ouvre la fenêtre native. La fenêtre native fonctionne sous Windows, macOS (Apple Silicon ou Intel) et Linux (x86_64 ou arm64). Le lanceur choisit les archives nsh 0.7.2 de la plateforme, vérifie leurs empreintes, les range dans `.runtime/` et arrête le serveur qu’il a démarré quand la fenêtre se ferme. Sous Linux, l’hôte natif demande GTK 4.14 ou plus récent. `NSH=/chemin/vers/nsh` utilise un nsh déjà installé et `SILLAGE_NSH_TARGET` change l’hôte, `gpui` par défaut. Dans T3 Code, le projet propose deux scripts : **Sillage · Web**, avec aperçu intégré, et **Sillage · Natif**.

Pour lancer uniquement le serveur, exécuter `node serve.mjs` depuis ce dossier. Le contenu de `web/` peut aussi être servi directement par un hébergement statique HTTPS.

## Commandes

Glisser sur l’image injecte du pigment et transmet la direction du geste au fluide. Au clavier, donner le focus au canevas avec Tab, utiliser les flèches pour peindre et Espace pour suspendre ou reprendre la simulation.

**Confluence** fait se rencontrer trois jets dans des tourbillons contrarotatifs. **Marée polaire** étire les encres en nappes latérales. **Incandescence** injecte l’encre depuis le bas et ajoute une poussée ascendante dépendante de sa concentration.

La simulation occupe la fenêtre dès l’ouverture. Glisser sur l’image injecte du pigment et de la vitesse. Les surfaces tactiles acceptent jusqu’à cinq contacts simultanés. **Brasser** dessine un geste continu, **Salve de jets** lance quatre impulsions, et **Recommencer** restaure le champ de départ. En pause, **▸│** avance de 1/60 s, ou d’une itération visible dans l’expérience de stabilité. **PNG ↓** enregistre les surfaces de rendu à leur résolution courante, y compris les deux vues du laboratoire.

### Studio

L’onglet **Studio** des réglages regroupe les outils de création.

| Outil | Usage |
| --- | --- |
| Déplacer (V) | Saisit un élément, la maquette de la soufflerie ou le soleil. Les poignées règlent le rayon et la direction d’un élément ou la taille de la maquette. Les flèches déplacent l’objet choisi (Maj pour aller plus vite), Suppr le retire, un double-clic inverse un vortex. Une maquette posée au sol y revient d’elle-même |
| Pinceau, Peigne | Le pinceau pousse et teinte le fluide. Avec un stylet, la pression règle la largeur et la charge, et l’inclinaison décale la teinte. Le bout gomme efface l’encre et calme le flux, et le bouton latéral inverse le tourbillon. Un pincement au trackpad règle la taille du pinceau. Le peigne d’ebru tire de 2 à 16 dents parallèles |
| Symétrie | Miroir, radiale × 3, 4, 6 ou 8 et kaléidoscope × 12. Chaque copie reçoit la vitesse du geste tournée avec elle |
| Vortex, Trou noir, Jet, Source | Cliquer pose un élément permanent. Glisser règle la taille et le sens d’un vortex, ou la direction d’un jet et d’une source. Le trou noir avale l’encre. Sur la toile, chaque élément montre son icône, son nom, son cercle d’influence et une flèche pour sa direction. Quel que soit l’outil, cliquer sur l’icône d’un élément le sélectionne au lieu d’en créer un autre. On le glisse pour le déplacer, et les flèches le décalent. Son menu contextuel, qui s’ouvre aussi au clic droit, règle la taille, la force, la direction et la couleur. Il propose aussi Inverser, Dupliquer et Supprimer. Suppr ou Retour arrière retire l’élément choisi, sinon le dernier posé. Sous la liste des outils, un compteur détaille les éléments posés, avec **Supprimer le dernier posé** et **Supprimer tous les éléments** |
| Couleur transportée | Les vues **Aquarelle** et **Couleur** transportent une vraie couleur. Les pigments se mélangent par absorption, comme des encres. Une image déposée sur la toile devient de la peinture que le fluide emporte et que l’encre réfracte |
| Couleur dans les coulées | Avec une couleur fixe, le pinceau verse cette couleur dans toutes les coulées. Dans **Ebru**, **Laque Rouge** et **Cuivre & Turquoise**, la goutte repousse les autres couleurs. Dans **Encre Turing**, elle teint l’encre. Au chalumeau, elle apparaît dans les cellules ouvertes. Dans Ebru et dans ces deux peintures, le peigne remue sans poser de couleur |
| Son | Un fichier audio, le micro ou, sur Windows et macOS, le son du système module les tourbillons, le débit, la lumière et la palette. Les attaques de basse peuvent lancer des salves. Pendant l’écoute, un spectre de 40 bandes s’affiche au-dessus des commandes |
| Gestes enregistrés | **Enregistrer** repart d’une scène réinitialisée et note chaque pas de temps. **Rejouer** reproduit le même fluide à l’identique. Une prise s’exporte et s’importe en JSON |
| Caméra | Expérimental. Le flot optique de la webcam pousse le fluide. Une petite fenêtre, agrandissable, montre l’image analysée en miroir. Cinq couches peuvent s’y superposer : vecteurs du flux, pression (rouge quand le mouvement converge, bleu quand il diverge), formes en mouvement avec leur vitesse, fluide, et HUD (viseur, flux, poussée, boussole). L’image reste sur l’appareil |

Le bouton **Exporter** (icône ↓, en haut à droite) a trois onglets. **Image** : PNG, planche de quatre instants, copie et partage. **Vidéo** : enregistrement, qualité, cadence et boucle parfaite. **Projet** : fichier de projet, lien des réglages, prise de gestes et sortie plein écran. Pendant l’enregistrement, une pastille rouge affiche la durée et arrête la vidéo. Les réglages sont rangés en dossiers repliables. Chaque curseur tient sur une ligne, avec son nom, sa piste et sa valeur. **?** ou **F1** affiche tous les raccourcis : Espace, F11, H, Ctrl/⌘ + S, Ctrl/⌘ + Maj + R, Ctrl/⌘ + E, Ctrl/⌘ + Z et Ctrl/⌘ + Maj + Z, A pour les flèches, − et + pour la vitesse, [ et ], 1 à 8 pour les outils…

La barre d’outils à gauche de la toile affiche en permanence l’outil actif (et la symétrie) dans une pastille à sa droite. Elle donne accès au pinceau, au peigne, aux éléments, aux murs, à la symétrie, à la taille du pinceau, à la couleur du pigment et à la teinte cyclique, sans ouvrir les réglages. La variation **Million de grains**, inspirée de GPU Fluid Experiments de haxiomic, lâche un million de grains sur une grille régulière. Le courant les serre en filaments de mousse violette et cyan.

Un nouveau profil démarre sur **Soie irisée**. Le bouton **Préréglages** (P), juste sous le logo Sillage, ouvre une galerie illustrée : les quatre scènes, puis douze variations. Chaque vignette est rendue par le moteur.

| Variation | Inspiration |
| --- | --- |
| Soie irisée, Volutes noires, Plasma spectral, Aurore, Panache de braises | Variations maison |
| Eau libre 2D, Sable granulaire, Barrage bicolore | Matière en particules dans une cuve qui se balance. Le réglage **Balancement** va de 0 (cuve immobile) à 1. **Retournement de la cuve** la bascule comme un sablier toutes les 5 à 120 secondes (0 : jamais ; sans effet avec un obstacle). Le sable se retourne toutes les 30 secondes et reprend alors des couches de couleur nettes |
| Château de sable | Du sable mouillé qui tient debout. Le pinceau le tranche, et il se brise en blocs quand la cuve se retourne, toutes les 20 secondes. **Humidité** colle les grains entre eux (0 : sable sec ; dans un sablier, le sable humide bouche le col), **Frottement des grains** règle la pente des tas. Avec de l’humidité, le sable repart toujours en château |
| Mur de briques | Une boule d’acier démolit un mur. Les briques restent entières et le mortier s’effrite. La poussière part dans le vrai fluide : elle tourbillonne et monte. Un clic maintenu sur la toile guide la boule. **Solidité** règle la tenue du mortier et des briques, **Poussière** la quantité de fumée, **Remise en place** le temps avant que les briques reprennent leur place (0 : jamais). **Ombres entre les grains** donne du relief au sable, au château, au sablier, au mur et à l’avalanche : chaque grain a sa profondeur et cache la lumière à ses voisins, 0 rend l’image plate d’avant |
| Gelée élastique | Cinq gelées transparentes tombent, rebondissent et glissent l’une sur l’autre sans se coller. La lumière du soleil les traverse et colore ce qui est derrière. **Rigidité** va de la gelée molle, qui peut se déchirer, à la gomme. **Verser une vague** remplace une gelée par un bloc de la même taille |
| Avalanche | Une plaque de neige attend sur une pente de roche, puis glisse, casse en blocs, soulève un nuage dans le vrai fluide et emporte le bonhomme de neige. La neige durcit quand on la tasse, et le pinceau y laisse des creux. **Solidité** va de la poudreuse (0,2) aux gros blocs (3), **Remise en place** ramène la neige en haut toutes les 12 secondes (0 : jamais) |
| Sablier | Un vrai sablier : le sable passe un col étroit en 25 secondes environ, chaque grain y prend la couleur du moment et le tas grandit en strates. Le sablier se retourne toutes les 30 secondes. **Forme de la cuve** donne aussi ce verre à l’eau et au sable des autres préréglages |
| Sablier liquide | Le même verre rempli de deux liquides : le lourd descend par le col pendant que le léger monte en bulles. Il se retourne toutes les minutes. **Tension de surface** règle la taille des gouttes, **Couleurs A / B** les teintes |
| Barrage bicolore, Rayleigh-Taylor | Deux liquides qui se mélangent. **Rendu bifluide** : *Continu* dessine deux liquides clairs : le soleil les traverse et prend leur couleur, leurs bords sont ronds et brillent. **Source** (horizontale, verticale) déplace le soleil, donc les reflets et les ombres. *Grains fins* montre les particules. **Tension de surface** regroupe chaque liquide en gouttes : 0 laisse le mélange se faire. Rayleigh-Taylor se retourne toutes les 40 secondes |
| Coulée de lave | Un lac de lave vu de dessus. Des plaques de croûte noire dérivent sur la roche en fusion. Là où elles s’écartent, la roche neuve sort, jaune, puis rougit et noircit avec l’âge. Là où elles se serrent, une plaque s’enfonce. Un clic glissé casse la croûte et jette des étincelles. **Vitesse de la coulée**, **Taille des plaques** et **Chaleur** se règlent dans **Combustion** |
| Encre sur papier | Un pinceau, de l’encre de Chine et une feuille dont les fibres boivent. Lent, le trait est large et mouillé, et l’encre s’étale avec un bord plus sombre. Rapide, il est fin et sec, et on voit les poils. Le pinceau se vide sur la longueur du geste et se recharge à chaque appui. Sans geste, il peint seul un cercle, puis des bambous, puis des montagnes. Dès le premier trait, la feuille reste à l’utilisateur. **Dessin**, **Diffusion dans le papier** et **Charge du pinceau** se règlent dans **Papier**, et la **couleur du pinceau** marche aussi |
| Aquarelle | Le même pinceau sur un papier à grain. Les pigments sont transparents, fusent les uns dans les autres tant que la feuille est mouillée, puis se déposent dans les creux. Le sel tombe derrière le pinceau et laisse des étoiles claires. Sans geste, le pinceau peint un ciel du soir, puis des fleurs, puis des ronds de couleur. En couleur automatique, chaque trait prend un autre pigment. **Dessin** et **Sel derrière le pinceau** se règlent dans **Papier** |
| Vitrail | Une nef sombre. Le soleil passe par des fenêtres de verre coloré, dessine des rayons dans la poussière et pose les couleurs sur le sol de pierre, qui reflète la fenêtre. Un geste déplace le soleil et laisse une fumée d’encens, visible là où la lumière la traverse. Sans geste, le soleil bouge seul et les feuilles d’un arbre passent devant. **Fenêtre** (rosace ou soleil sur les vagues), **Force du soleil**, **Poussière dans l’air** et **Course du soleil** se règlent dans **Verre liquide & Caustiques**. La palette change la couleur du verre |
| Givre | Un soir de neige derrière une vitre. Des fougères de glace poussent depuis le cadre, se ramifient et s’arrêtent où elles se rencontrent. Un geste fait fondre la glace : la vitre s’éclaircit, l’eau se rassemble en gouttes qui coulent et ouvrent un chemin, puis le givre revient. **Étendue du givre**, **Vitesse du gel** et **Chaleur du doigt** se règlent dans **Verre liquide & Caustiques**. La taille du pinceau règle la largeur de la fonte |
| Feu d’artifice | Une nuit au bord d’un lac. Des fusées montent et éclatent en neuf sortes de gerbes : pivoine, chrysanthème, saule pleureur, palmier, anneau, crépitante, croisette, cœur et éventail sur l’eau. Leur lumière éclaire la fumée, les collines et le village, et se reflète dans l’eau. Un toucher lance une fusée vers le doigt, un geste en lance une série, et un toucher sur le lac ouvre un éventail. Sans geste, le spectacle continue seul, avec un bouquet de temps en temps. **Type de gerbe**, **Cadence des tirs** (0 : seulement au doigt), **Taille des gerbes**, **Vent** et **Fumée** se règlent dans **Combustion & Corps noir**. La palette change les couleurs, et un geste remue la fumée |
| Méduses | Des méduses translucides nagent dans une eau sombre, sous des rayons de jour. Leur ombrelle bat, les pousse, et le courant porte leurs filaments et leurs bras. Un toucher les illumine : la lumière part du sommet et descend le long des filaments. Un geste les pousse et réveille de petites lueurs dans l’eau. **Espèce** (mélange, méduse lune, ortie de mer, pélagie mauve, méduse cristal), **Nombre de méduses**, **Taille**, **Rythme des battements** et **Lueur** se règlent dans **Verre liquide & Caustiques**. La palette change les couleurs |
| Aurore sur la banquise | De grands voiles de lumière dansent au-dessus d’une mer gelée, avec un igloo allumé et quelqu’un qui regarde le ciel. La glace reflète l’aurore et laisse voir ses vieilles fissures. Un geste dans le ciel plie les voiles, qui reviennent doucement. Un geste sur la glace ouvre des fissures lumineuses, qui se ramifient, s’éteignent, puis laissent une trace blanche. **Force de l’aurore**, **Vitesse de la danse**, **Ampleur des plis** et **Longueur des fissures** se règlent dans **Contours néon**. La palette change les couleurs |
| Lanternes sur l’eau | Des lanternes en papier descendent une rivière la nuit, devant un grand portique et la pleine lune. Leur lumière se brise dans les vagues. Un toucher sur l’eau pose une lanterne, un toucher sur une lanterne la fait s’envoler, puis elle devient une étoile. Un geste pousse l’eau : les lanternes suivent, penchent et se cognent. Le type de lanterne, le **Nombre de lanternes**, leur **Taille**, le **Courant de la rivière**, les **Vagues** et les **Envols** se règlent dans **Combustion**. La palette change les couleurs |
| Feu & Corps noir | Cinq foyers en bas de la toile. Le combustible brûle là où il touche l’air : la flamme est une fine nappe autour d’un cœur plus sombre, puis elle devient de la fumée, éclairée par le feu et par le soleil. Le pinceau ajoute du feu. **Opacité de la suie** règle la fumée. Dans les traceurs, la couleur **Braises** donne les étincelles, et leur nombre se règle |
| Scène noire, Fumée aurore, Panache de fumée | De la fumée éclairée comme dans un studio : une lampe chaude, un contre-jour froid et l’air qui luit un peu autour. La bille coupe la lumière et laisse un cône d’ombre. Chaque source change de teinte pendant qu’elle souffle. La lampe se déplace à la souris. **Ombre propre** règle le contraste, **Volutes fines** effiloche les bords, **Couleur de la palette** va du gris argenté aux teintes de la palette |
| Cyanotype | Un photogramme : le soleil bleuit le papier et les plantes posées dessus y laissent leur silhouette blanche. Fougère, ombelle, eucalyptus et ginkgo changent de pose et laissent un fantôme pâle. Le pinceau rince le bleu à l’eau, puis le soleil le refait. **Force du soleil** règle la vitesse, **Balancement des plantes** l’ampleur des poses. Une photo chargée devient un tirage bleu |
| Boule plasma | Une boule de verre sur son socle noir. Des filaments violets partent de l’électrode, montent avec le gaz chaud, se ramifient et finissent en taches roses sur le verre. Ils viennent vers la souris, et plus fort quand on appuie. Plusieurs doigts marchent aussi. Le préréglage Arcs Plasma garde les éclairs libres dans l’encre |
| Poussière boréale | Trois rubans d’aurore traversent un ciel étoilé. La lumière monte de leur bord bas, verte puis violette, et 300 000 paillettes scintillent dedans. Le pinceau plisse les rubans, qui se remettent en place peu à peu. **Hauteur des rideaux** et **Rayons** sont dans « Contours néon » |
| Lignes de courant | Un satin changeant, peigné par la soufflerie. Les fils suivent le courant sans se rompre, les plis se drapent derrière le cylindre, et la soie passe du bleu au cuivre quand le courant tourne. **Coloration : Soie** marche aussi dans les scènes libres |
| Soie libre | La même étoffe, sans soufflerie. Chaque geste couche les fils et laisse un pli, bleu ou cuivre selon son sens. Les plis s’effacent peu à peu, en une minute environ. **Coloration : Soie qui garde les plis** marche aussi dans les autres scènes |
| Cristal liquide | Des filaments vivants. Chacun s’aligne sur ses voisins, se plie et pousse le fluide : les tourbillons naissent seuls. Un geste peigne les filaments dans le sens de la main. La couleur suit la direction, comme entre deux filtres polarisants. **Vie propre**, **Raideur**, **Largeur** et **Relief** se règlent dans « Lignes de courant ». |
| Goutte d’encre | Des gouttes d’encre tombent dans un verre d’eau éclairé par derrière. Chaque goutte s’enroule en anneau, l’anneau se fend, et ses morceaux refont des anneaux plus petits reliés par des voiles. Rien n’est dessiné d’avance : l’eau est un vrai volume, calculé en trois dimensions, et l’encre est un peu plus lourde qu’elle. Le pinceau verse un filet d’encre et brasse l’eau. **Taille des gouttes**, **Poids de l’encre** et **Temps entre deux gouttes** (0 : le pinceau seul) se règlent dans **Film nacré**, et la couleur du pinceau colore aussi les gouttes |
| Bain moussant | Une vraie mousse de savon, vue de dessus. Les bulles dérivent avec l’eau, se collent et partagent des parois droites. Leur film s’amincit avec le temps : les couleurs passent, il devient argenté, puis la bulle éclate. Un clic glissé les crève, le pointeur les écarte. **Taille des bulles** et **Quantité de mousse** se règlent dans **Film nacré** |
| Million de grains | Un million de grains, d’après GPU Fluid Experiments de haxiomic |
| Bombe de bain | Une boule de poudre tombe dans l’eau, pétille, tourne et se dissout en rubans pastel. La mousse qui fond teinte le bain, et des bulles de savon naissent autour. Un clic lance une autre boule, un clic maintenu sur une boule la déplace. **Bombes à la fois**, **Durée d’une bombe** et **Pétillement** se règlent dans **Film nacré** |
| Encres pastel | Encres pastel aux couleurs des bombes de bain et un million de grains de mousse colorés par la vitesse, d’après [BathBombFluidDynamics](https://ollyc2015.github.io/BathBombFluidDynamics/) |
| Éclaboussures | Des gouttes de peinture épaisse et brillante tombent sur un fond noir, une toutes les 1,2 à 2,3 secondes, chacune avec sa couleur. Là où deux couleurs se touchent, le mélange reste vif. **Peinture épaisse** règle le relief et les reflets, et sert aussi aux autres préréglages en vue **Couleur**. D’après la [WebGL Fluid Simulation](https://paveldogreat.github.io/WebGL-Fluid-Simulation/) de Pavel Dobryakov |
| Choc des vagues | Deux houles partent des bords opposés, chacune avec sa couleur, et se percutent au centre. Leurs crêtes s’enroulent en tourbillons, puis l’encre s’estompe avant la vague suivante. Chaque houle est un front de cinq jets courts, légèrement décalés pour que le choc ne soit jamais symétrique |
| Bille d’encre | Une bille brillante erre sur fond noir et laisse une encre froissée en relief, dont la teinte tourne avec le temps. Dès qu’on dessine, elle suit le pointeur. D’après les démos « bille dans l’encre » |
| Laque Rouge | Une peinture rouge et noire coule lentement, filmée de très près, avec des paillettes argentées et des bulles d’air qui montrent la peinture à l’envers. Elle coule sans fin et le pinceau l’enroule. **Inclinaison Y** règle sa vitesse, **Bulles d’air** et **Paillettes mica** ce qu’elle transporte, la palette ses couleurs. Dans le style du clip [Forgiveness I + II](https://youtu.be/LC1MMex9LX8) de Billy Talent |
| Cuivre & Turquoise | La même peinture en version métallisée : cuivre, bronze et ardoise, avec des veines turquoise et lilas et un grain de mica. Elle se plisse là où elle se tasse. C’est la finition **Membrane métal** avec la palette **Cuivre patiné** : les deux dernières couleurs de la palette font les veines |
| Corail Turing | Un corail pousse sur un fond marin éclairé par le soleil. De larges zones se dissolvent lentement, puis repoussent. **Renouvellement** règle cet effet ; à 0, le motif se fige une fois la toile pleine |
| Encre Turing | Des gouttes d’encre vernie bouillonnent sur un papier clair : elles s’étirent, se divisent et disparaissent sans jamais se figer |
| Soufflerie Kármán | Allée de tourbillons derrière un cylindre. La fumée arrive en filets fins : chaude au-dessus de la maquette, froide au-dessous, pâle plus loin. Chaque tourbillon garde la couleur du côté d’où il vient. **Forme des filets** (réglages Soufflerie) donne cette fumée à toutes les maquettes, ou revient aux rubans larges |

Le bouton **Laboratoire** (L) affiche un voyant **ON**/**OFF** :
- son menu a un interrupteur et la liste des phénomènes, groupés par thème ;
- pendant une comparaison, un bandeau vert en haut de la toile rappelle le phénomène et propose **Quitter**.

La barre du bas, au centre, regroupe :
- **Annuler** et **Rétablir** (Ctrl/⌘ + Z, Ctrl/⌘ + Maj + Z ou Ctrl/⌘ + Y) : réglages, éléments posés et murs peints. Un réglage compte comme une étape quand il reste stable un instant, si bien qu’un glissé de curseur s’annule d’un coup. L’outil, la vitesse, les flèches et la qualité n’entrent pas dans l’historique. Changer de scène ou de variation repart d’un historique vide ;
- au-dessus des boutons de lecture, la **vitesse du temps** ; dessous, dans l’ordre : **Recommencer**, **Reculer d’une image** (←), **Lecture**, **Pause** et **Avancer d’une image** (→). Les pas d’une image sont toujours affichés ; ils mettent en pause si besoin. Pendant l’animation, le solveur garde une copie GPU de toute la scène (encre, couleur, vitesse, pression, et l’état des moteurs : grains, Essaim, matière MPM, ondes…) toutes les 1/30 s, et avant chaque pas manuel, dans un budget de 160 Mo : environ 9 images en vue Couleur et 18 en vue Pigment au profil Équilibrée, moins avec beaucoup de particules (4 pour l’inversion de Rayleigh-Taylor). Avancer de six images puis reculer de six redonne l’image de départ au pixel près. Changer de moteur, de quantité, de grille ou de profil vide cette mémoire, et le laboratoire ne l’utilise pas ;
- **Recommencer**, **Lecture** (vert pendant l’animation) et **Pause** (rouge quand le fluide est suspendu) ;
- la **vitesse du temps**, un curseur de ×¼ à ×2 qui s’aimante sur ×½, ×1 et ×2. Un clic sur la valeur passe à ×½, ×1 puis ×2 ;
- **Brasser** et **Réinitialiser…**.

Les réglages sont répartis en deux côtés :
- **à gauche, ce qui concerne la machine.** Le compteur d’IPS ouvre tout le menu **Calcul** : précision, grille de vitesse, solveur et itérations de pression, transport de la vitesse, mémoire de pression, projection, tailles des grilles et temps GPU (les vecteurs ont leur bouton flèches dans la barre du haut). À sa droite, la liste déroulante du **profil** (Éco, Équilibrée, Ultra) et l’icône **Appareil** : matériel détecté, écran, encodage vidéo, réglages de la fenêtre native et verre liquide. Juste après, l’icône **Son et caméra** (M) regroupe les entrées qui pilotent le fluide : fichier audio, micro, son du système, webcam ;
- **à droite, l’inspecteur créatif**, un seul bouton : Couleur, Fluide, Soufflerie, Studio, Particules et **Effets** (G : halo, rayons, relief).

Le bouton des **flèches de direction** du courant (A) est en haut, à gauche du bouton **Visualisation** (icône œil). Celui-ci, à gauche de Laboratoire, affiche le mode de rendu courant et permet d’en changer.

Sur Windows et macOS, **REC** produit du MP4 H.264 encodé par le matériel quand il est disponible. La fenêtre native propose aussi une barre de titre en Mica ou en vibrance. Sur macOS, elle partage l’image par AirDrop. Le détail et l’état des vérifications sont dans [ROADMAP.md](ROADMAP.md#spécificités-windows-et-macos).

### Soufflerie

L’onglet **Soufflerie** des réglages créatifs propose onze maquettes : cylindre, aile NACA 2415, berline, sportive, camion, corps d’Ahmed, avion de ligne, fusée, immeubles et texte. Choisir une maquette ouvre la scène Soufflerie. Les véhicules roulent à leur garde au sol. Quand la fenêtre est plus large que le domaine, la vue garde le sol et recadre le haut. **Écoulement** règle la vitesse, la viscosité et les filets de fumée, et propose quatre vues : fumée, vitesse, pression et néon.

Un bandeau au-dessus de la toile affiche la maquette, la vitesse, Re, Cx, Cz, le nombre de Strouhal et la courbe de Cz sur 12 s. Les coefficients sont mesurés sur la pression que la projection vient de résoudre, intégrée face par face sur le contour solide, puis moyennés sur 2 s. Ils sont rapportés à la hauteur frontale, ou à la longueur pour l’aile, l’avion et la fusée. Le Strouhal vient des passages à zéro de la portance. Pour que ces valeurs ne dépendent pas de l’écran, la soufflerie avance par pas fixes de 1/60 s. Cylindre à Re 150 : Cx ≈ 1,4 et St ≈ 0,18, contre 0,184 pour la référence de Williamson.

Ce sont des coefficients de pression en 2D. Le frottement visqueux n’est pas compté. Sous un véhicule, l’air ne peut pas contourner les roues par les côtés, donc la portance au sol est fortement surestimée. Une maquette posée sur le sol, comme les immeubles, n’a pas de face inférieure : Cz n’est pas affiché.

### Laboratoire

Les deux vues partagent l’état initial, l’horloge et tous les gestes. Dessiner dans l’une agit aussi sur l’autre. Les légendes indiquent la variable comparée.

| Expériences | À observer |
| --- | --- |
| Grille de vitesse, injection | Direction des vecteurs et différence entre une impulsion seule et un apport de pigment |
| Diffusion, stabilité de la diffusion | Étalement de deux taches, puis comparaison cellule par cellule des schémas explicite et implicite. Au coefficient 0,4, le premier pas explicite donne une densité centrale négative, affichée en rouge |
| Advection, auto-advection | Transport d’un filament par le champ de vitesse, puis transport de la vitesse par elle-même |
| Projection, divergence résiduelle, mémoire de pression | Effet de la projection sur l’encre et sur la divergence signée. Comparaison de deux solveurs à quatre passes avec et sans réutilisation de la pression |
| Résolution du pigment | Même grille de vitesse de 128 × 80 et même geste, pigment à 128 × 80 à gauche et 768 × 480 à droite |
| Confinement des tourbillons, flottabilité thermique | Effet du confinement sur les petites rotations, puis ascension d’une source chauffée face à une encre passive |
| Bloom, Sunrays | Comparaison synchronisée avec et sans halo ou faisceaux radiaux |
| Palette cosinus, contours lumineux | Transformation d’une même densité en bandes colorées et en contours néon |

Dans le bandeau du Laboratoire, **Courbe** suit les deux vues en direct sur les 20 dernières secondes : énergie du mouvement ou erreur de divergence, avec l’écart de B par rapport à A. **CSV** exporte la courbe affichée. Sans courbe, il mesure les deux vues pendant 4 s.

### Réglages en surimpression

Le bouton **Réglages** (Ctrl/⌘ + ,) ouvre l’inspecteur : Couleur, Fluide, Soufflerie, Studio, Particules, Effets. G ouvre directement l’onglet Effets. Calcul, Appareil et Son et caméra sont des menus à gauche, sous l’identité.

Le bouton orange **Réinitialiser** (Ctrl/⌘ + Maj + Retour arrière) propose trois niveaux :
- **Tout remettre par défaut** arrête le son, la caméra et l’enregistrement, retire les éléments, les murs et la photo, puis revient à Soie irisée. Les préréglages personnels restent.
- **Réglages seulement** garde la scène, les éléments et les murs.
- **Recommencer la simulation** relance la scène sans rien changer.

Les menus et panneaux ont un fond en verre liquide : flou et saturation de l’arrière-plan, reflet sur le bord. C’est un seul `backdrop-filter` par surface. **Appareil → Interface** le remplace par un fond opaque. Le fond est opaque par défaut si le système demande moins de transparence.

Le panneau ne montre que les réglages qui changent l’image dans la scène en cours. Les autres reviennent dès qu’ils agissent : allumer le halo rend ses curseurs, activer la soufflerie rend la vitesse d’entrée.

| Onglet | Commandes |
| --- | --- |
| Couleur | Onze visualisations, dont Aquarelle et Couleur, cinq palettes et huit couleurs éditables, phases RVB du cosinus, cycle de couleurs, saturation, luminosité, éclairage, fond et transparence |
| Effets | Bloom multi-échelle avec seuil progressif, intensité et étendue. Sunrays avec source mobile, intensité, longueur, atténuation et ombre portée par le pigment. Courbe de tons classique ou AgX filmique, sortie HDR étendue et aberration chromatique des tourbillons |
| Soufflerie | Maquettes, taille et incidence, position, vitesse d’entrée, viscosité, filets de fumée et leur forme, vues, mesures et murs dessinés |
| Studio | Outils de dessin, symétrie, éléments persistants, couleur transportée et photo, prises de gestes et préréglages personnels |
| Son, Caméra | Bruitages de la scène, volume, source audio, sensibilité et salves. Webcam, gain et couches du HUD |
| Fluide | Vitesse du temps, tourbillons, débit, sources animées, diffusion, dissipation du pigment, amortissement de la vitesse, poussée thermique, refroidissement et pinceau |
| Particules | Nombre entier de **0 à 200 000 par vue**, rayon, couleur, opacité, lien à la densité d’encre et longueur des filés. Le champ numérique accepte une valeur exacte et le curseur avance par milliers |
| Calcul | Trois profils, grille de vitesse de 64 × 40 à 512 × 320, solveur et itérations de pression, mémoire de pression, transport de la vitesse, projection et vecteurs |
| Appareil | Adaptateur GPU, fonctions du système et fond des menus |

Les **bruitages** sont désactivés au départ. Dans Sillage, ouvre **Son et caméra** (M), puis **Son**. Dans l’Établi, clique sur le haut-parleur en haut à droite. Chaque application garde son propre réglage de volume. Le son suit l’action à gauche et à droite. La pause et le changement d’onglet coupent les bruitages. Dans Sillage, une entrée audio active les coupe aussi. Les vidéos exportées restent muettes.

Les réglages et la scène sont mémorisés dans le profil local. La galerie (P) conserve plusieurs scènes nommées dans **Mes créations** : réglages, éléments et murs. Une photo n’y entre pas, elle se garde dans un fichier de projet. La touche C passe à la palette suivante, et **Prendre ses couleurs** fait une palette avec une photo. Les comparaisons imposent les paramètres nécessaires au phénomène choisi.

## Calcul

Le même shader WGSL pilote les deux versions. Une grille décalée, par défaut de 320 × 200 cellules, porte les vitesses aux faces. Chaque pas transporte la vitesse, applique les forces et le confinement de vorticité, puis projette la vitesse avec des parois imperméables. Le solveur peut réutiliser la pression au pas suivant. La chaleur est un champ transporté et refroidi qui agit sur la vitesse verticale. La correction de MacCormack pour le pigment est bornée par les quatre cellules donneuses.

| Qualité | Grille du pigment | Itérations de Jacobi | Côté maximal du rendu |
| --- | --- | --- | --- |
| Éco | 640 × 400 | 12 | 1 280 px |
| Équilibrée | 1 280 × 800 | 20 | 2 048 px |
| Ultra | 2 048 × 1 280 | 32 | 4 096 px |

Au premier lancement, Équilibrée est sélectionnée sur ordinateur et Éco sur les fenêtres de moins de 600 pixels de large. Changer de profil rééchantillonne le pigment sur le GPU et conserve la vitesse, la pression et le temps de simulation. Une baisse de résolution peut lisser les filaments les plus fins.

`native/App.tsx` masque la barre de titre du système, dessine celle de Sillage avec `TitleBar` et étend la surface WebView2 au reste de la fenêtre GPUI Fast. `web/settings.js` pilote les commandes en surimpression. `web/solver.js` orchestre les passes GPU et `web/fluid.wgsl` contient les noyaux de calcul et d’affichage. `web/strokes.js` convertit gestes, symétries, dents du peigne et éléments persistants en un buffer de traits. `web/studio.js` gère le son, les prises de gestes et la webcam.

La couleur transportée vit dans deux textures à la résolution du pigment. Elles contiennent l’absorbance RVB et la charge de pigment. En vue Aquarelle, l’encre joue le rôle de l’eau : seul le pigment mouillé se déplace et le papier sec le fige.


Les traceurs de `web/particles.js` échantillonnent la vitesse avec une intégration au point milieu et conservent quatre positions pour les filés. Leur population est indépendante des textures de vitesse et de pigment.

## Références visuelles

- [Fluid Simulation — From the Navier-Stokes Equations to Code, VlSch](https://vlsch.com/blog/fluid-simulation-navier-stokes)
- [WebGL Fluid Simulation, Pavel Dobryakov](https://paveldogreat.github.io/WebGL-Fluid-Simulation/)
- [Forma](https://youtu.be/3gRDa1qe5sk) et [Magic Fluids](https://www.youtube.com/watch?v=XjILd9lIyYw)

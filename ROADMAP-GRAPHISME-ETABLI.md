# Établi | Feuille de route graphique

30 décembre 2026 · Base `0332035` · Propositions pour `/etabli`

**Première livraison recommandée** · Prendre « Éponge et balance » comme scène témoin. En regardant le film sans texte, on doit voir où l’eau tombe, quelle éponge se gorge d’eau, pourquoi la balance bascule et quel radeau coule. Commencer par les ombres : une fois le mur éclairci, les gouttes se voient déjà mieux. Régler ensuite les gouttes et la matière humide sur cette même scène.

Garder la vue de face, les objets manipulables et les aplats de lumière chaude et froide. Réserver les contrastes les plus forts aux endroits où quelque chose se passe. Un reflet bref sur une goutte ou sur le bord d’une lame donne un repère utile. Un liseré permanent autour de chaque objet les mettrait tous au même niveau.

Cette feuille complète la [section 8a](ROADMAP-OPUS.md) et la [feuille de route de Sillage](ROADMAP-SILLAGE.md). Elle couvre le rendu WebGPU de l’Établi, ses repères à l’écran et les fichiers exportés. Presser l’éponge reste un chantier de physique indépendant.

## Ce que montrent les captures existantes

| Scène | Ce qui fonctionne | Ce qui gêne la lecture |
|---|---|---|
| [Éponge et balance](http://127.0.0.1:8731/etabli#eponge) | Le mouvement du fléau et la différence entre les deux radeaux se voient bien. | Les petites gouttes se perdent devant la zone sombre du mur. La teinte verte du radeau immergé mélange l’effet de l’eau et celui de l’humidité. Les noms restent en hauteur quand les objets descendent. |
| [Moule à gelée](http://127.0.0.1:8731/etabli#moule) | Les trois pointes restent lisibles au démoulage. | Le sirop paraît opaque. La gelée s’assombrit au moment de la prise. Le moule soulevé passe devant la consigne. |
| [Loupe et huile](http://127.0.0.1:8731/etabli#loupehuile) | On voit le foyer, la première fumée et la propagation de la flamme. | Une fois l’huile allumée, le faisceau, la loupe et le feu se confondent par endroits. Le mot « Loupe » reste au niveau des flammes. |

Ces constats viennent des planches de développement. Les lots suivants incluent des essais en mouvement et sur petit écran. Leurs gains restent à mesurer.

## Déroulé commun à chaque lot

1. **Avant.** Prendre les images de départ avec le script du lot 0.
2. **Essai.** Injecter le changement dans la page de test, avec deux ou trois valeurs. Le code livré ne bouge pas.
3. **Choix.** Garder la valeur la plus discrète qui règle le défaut. Si l’image ne gagne rien, abandonner l’essai et le noter.
4. **Code.** Écrire la version choisie, la plus courte possible.
5. **Contrôle.** Rejouer les scènes témoins et les scènes voisines, mesurer le temps, lancer `verify.ps1` et le scénario `etabli`.
6. **Validation.** Montrer l’avant et l’après, attendre le « ok », puis un commit par lot.

## Ordre de réalisation

| Lot | Priorité | Dépend de | Temps de l’agent, hors attente |
|---|---|---|---|
| 0. Références et mesures | P0 | Aucune | 20 min |
| 1. Gouttes et matières humides | P0 | 2 | 30 min |
| 2. Lumière, ombres et appuis (à faire en premier) | P0 | 0 | 20 min |
| 3. Repères et petit écran | P0 | 0 | 40 min |
| 4. Eau, huile et verre | P1 | 1 et 2 | 45 min |
| 5. Sirop, gelée et cire | P1 | 4 | 1 h |
| 6. Feu, fumée et optique | P1 | 2 | 40 min |
| 7. Cohérence des scènes et des exports | P2 | 3 à 6 | 45 min |

La première livraison (lots 0 à 3) demande environ **2 heures** de travail de l’agent. L’ensemble demande environ **5 heures**. Ce sont des ordres de grandeur, tirés des chantiers précédents de l’Établi. S’y ajoutent l’attente de la carte graphique et la validation de chaque lot.

### 0. Fixer le point de comparaison

- [x] Reprendre [les scénarios du navigateur](tests/run.mjs) et les points d’accès `window.__etabli` de [app.js](web/etabli/app.js). Fixer le cadrage, le réglage de lumière, la qualité, la position du pointeur et la suite des gestes. Ouvrir explicitement chaque scène pour écarter la reprise de session.
- [x] Pour comparer deux rendus, utiliser la même graine dans le script d’essai, avant le démarrage. L’arrosage de l’éponge utilise `Math.random()`. Rejouer les mêmes pas de physique et le même temps d’affichage dans `paint`. Le bouton Pause seul laisse évoluer le temps transmis aux effets.
- [x] Garder une vue complète, un détail à taille réelle et un extrait en mouvement par phénomène. Conserver les fichiers sous `.runtime/` avec la révision et les réglages. Vérifier les états indiqués ci-dessous avant de comparer les images.

| Scène | Instants indicatifs en temps simulé | État à retrouver |
|---|---|---|
| `eponge` | 2,5 / 14 / 34 / 58 s | Début du filet, bascule, radeau immergé, remontée. Relever `wet`, masse, angle du fléau et hauteur des deux radeaux. |
| `moule` | 3 / 38 / 40,5 / 48 s | Coulée, prise, moule gauche soulevé de 1,9 m, puis moule droit retiré. Contrôler le nombre de gelées et leur contour. |
| `loupehuile` | 3 / 5,6 / 7 / 12 s | Dès 3 s, monter la loupe droite de 0,8 m à 1,2 m/s. Comparer foyer, fumée, départ du feu et flaque allumée. Relever `oilfire.lit`. |

**Décision** · Si les deux prises diffèrent déjà avec le même code, corriger la répétition du geste ou comparer des états équivalents. Pour la fumée, laisser tourner le rendu pendant toute la séquence.

**Comment faire**

1. Partir du script d’essai `.runtime/etabli-outils/repere.mjs`. Il remplace l’horloge et le hasard de la page avant son démarrage. Une image avance seulement quand le script le demande. Vérifié sur `eponge` à 14 s : deux passages donnent exactement les mêmes images, aucun pixel de différence.
2. L’étendre aux trois scènes témoins, avec leurs gestes (loupe montée, moule soulevé), puis au téléphone en portrait et en paysage.
3. Servir la version de départ avec `.runtime/etabli-outils/version.mjs`, et l’essai avec `rewrite` de [harness.mjs](tests/harness.mjs). Ne pas utiliser `exportRevision` : il oublie le dossier `web/etabli`, et l’« avant » prendrait le code en cours. Un essai de rendu se fait ainsi dans la page de test, sans toucher au code livré.
4. Sortir une planche par essai : avant, après, différence agrandie huit fois, et la clarté moyenne de quelques zones fixes.
5. Garder un second mode avec la vraie horloge pour mesurer le temps. L’horloge tenue par le script ne permet aucune mesure de vitesse.

**Piège** · Une image identique prouve que rien n’a changé. Elle ne prouve pas que l’image est belle : regarder aussi la planche.

### 1. Voir une goutte entrer dans l’éponge

Dans [render.js](web/etabli/render.js), `vsSpot` allonge déjà les gouttes en vol. `throughWater` lie leur éclat à la clarté du fond. `fsBody` assombrit les matières humides et renforce leur reflet.

- [x] Essayer un reflet court du côté éclairé et une légère réfraction du côté opposé. Moduler cet effet avec le bord et la faible épaisseur du liquide. Le couper contre les parois. Garder la silhouette et la trajectoire.
- [x] Pour l’éponge, faire foncer les creux avant les reliefs avec les mêmes motifs dans `height` et `matter`. Atténuer séparément les pores fins et les gros pores à distance. Garder la mousse plus régulière. Comparer ensuite bois et brique.
- [x] Utiliser le taux d’humidité réel de [world.js](web/etabli/world.js). Il est global à l’objet. Une tache qui progresse depuis le point d’impact demanderait une donnée locale supplémentaire. Reporter cet effet.

**Accepter si** on suit le filet sur fond clair et sombre, si l’on classe trois éponges identiques de la plus sèche à la plus humide à l’air libre, et si le séchage restitue la teinte initiale. Vérifier aussi `bassin` pour exclure un bord blanc autour de toute l’eau.

**Comment faire**

1. Reconnaître une goutte en vol dans `throughWater`. Sa profondeur (`pool.g / pool.r`) vaut zéro et son épaisseur `inner` est faible. Aucune donnée nouvelle n’est nécessaire.
2. Corriger la cause de la perte. Tous les reflets sont multipliés par `light`, la clarté de ce qui est derrière. Devant une zone sombre, ils disparaissent. Pour ces gouttes seulement, lire aussi la lumière un peu plus haut à gauche et garder la plus forte des deux.
3. Ajouter un arc clair en haut à gauche et renverser légèrement le décor à l’opposé, comme dans une vraie goutte.
4. Pour l’éponge, transmettre `wet` à `matter` et à `height`. Le même bruit dessine déjà les trous : s’en servir pour foncer d’abord les creux, puis les reliefs quand `wet` approche de 1.
5. Rendre le reflet dépendant de l’humidité : aucun à sec, large et doux une fois mouillé. Appliquer ensuite la même règle au bois, à la pierre et à la brique.
6. Contrôler avec une rangée de quatre éponges fixes à 0, 33, 66 et 100 %. La clarté moyenne doit baisser à chaque pas.

**Piège** · Un reflet trop fort transforme un filet d’eau en perles blanches. Juger en mouvement, à taille réelle.

**Résultat** · Une goutte ou un filet se reconnaît à sa faible largeur (moins de 44 cm), pas seulement à sa profondeur nulle : le haut d’un bassin a aussi une profondeur nulle. La lumière est lue à 1,2 m et à 2,9 m, en haut à gauche. Clarté par rapport à la même matière sèche, à 28, 61 et 95 % d’eau : éponge 88, 83, 75 % ; bois 86, 73, 55 % ; brique 86, 76, 60 % ; pierre 86, 76, 62 %. `bassin` ne montre aucun bord blanc.

### 2. Distinguer une ombre au mur d’un point d’appui

- [x] Trouver la cause du grand pan sombre sous le fléau, avant de modifier le flou.
- [x] Laisser passer une partie de la lumière autour des pièces fines, dans [render.js](web/etabli/render.js).
- [x] Tester une ombre courte sous les points d’appui proches du sol, avec le masque des solides existant. La faire disparaître quand on soulève l’objet. Préserver la transparence du verre et les espaces entre les dents des engrenages.

**Accepter si** la corde reste visible des deux côtés de la balance, si un bloc posé se distingue d’un bloc suspendu et si la scène `electricite` reste sombre quand les lampes s’éteignent. Écarter toute correction qui éclaircit uniformément le mur.

**Cause trouvée** · Sur `eponge` à 14 s, couper « Ombre au mur » ne change rien : clarté de 57 puis 58 sous le fléau. Pousser les rebonds non plus : 58. Laisser la lumière traverser les objets la fait monter à 141. Le pan sombre vient donc des pièces fines (fléau, pied, cordes). La lumière se calcule à plat : une corde arrête tout, comme un mur. En vrai, la lumière passe devant et derrière.

**Comment faire**

1. Baisser l’opacité à la lumière des pièces fines dans `fsBody` (valeur `dim`), selon leur épaisseur. Le [calcul partagé](web/radiance.js) avec Sillage ne change pas.
2. Partir de 0,25, puis comparer avec 0,10. Essai déjà fait dans la page de test :

   | Opacité des pièces fines | Clarté sous le fléau | Clarté du mur à côté |
   |---|---|---|
   | Aujourd’hui | 57 | 128 |
   | 0,25 | 85 | 133 |
   | 0,10 | 107 | 143 |
   | 0,03 | 123 | 153 |

3. Appliquer la même règle aux cordes, chaînes et fils. Les objets épais et les murs gardent leur ombre actuelle.
4. Ajouter une ombre d’appui sur la bande du sol : lire le masque `solid` sur les 12 cm au-dessus (six hauteurs), seulement pour les pixels du sol. L’ombre s’efface à mesure que l’objet monte.
5. Ne toucher ni au flou ni au réglage « Ombre au mur » : ils ne sont pas en cause.

**Piège** · À 0,10, l’étagère sous une lampe de `bricabrac` ne fait presque plus d’ombre. C’est pourquoi je pars de 0,25. Contrôler aussi `electricite` et une boîte fermée faite de planches fines : la lumière ne doit pas en sortir trop.

**Résultat** · Valeur gardée : 0,25. Sur `eponge` à 14 s, la clarté sous le fléau passe de 61 à 86, le mur à côté de 124 à 125. Sol sous un bloc posé : 40 puis 25 ; à 5 cm : 47 puis 37 ; à 40 cm : inchangé. Lampes éteintes : 51,9 avant et après. Temps de la carte graphique : 1,74 puis 1,82 ms sur `eponge`, 1,90 puis 1,72 ms sur `bricabrac` ; 95 % des images en moins de 6,2 ms.

### 3. Garder les repères près du geste

- [x] Dans [scenes.js](web/etabli/scenes.js), distinguer les noms attachés à un objet des consignes liées à un lieu. Dans `placeLabels` de [app.js](web/etabli/app.js), suivre la loupe et les radeaux. Masquer une consigne accomplie et retirer le nom d’un objet supprimé. Garder les étiquettes fixes existantes compatibles.
- [x] Éviter les recouvrements avec les outils, le foyer lumineux et le bord de l’écran. Déplacer les repères par transformation CSS. Si deux noms se gênent, privilégier l’objet manipulé. Ne jamais intercepter le pointeur.
- [x] Sous 760 px, [style.css](web/etabli/style.css) masque les étiquettes. Tester une indication unique à la sélection. Pour « Poser », afficher le nom du colorant choisi dans l’espace disponible, sans agrandir la rangée de pastilles. Garder les noms accessibles au clavier.

**Accepter si** le moule se soulève sans traverser sa consigne, si le nom de la loupe suit la lentille, et si l’on peut encore verser huile et colorant au point du test navigateur. Vérifier aussi le panneau ouvert en portrait et en paysage.

**Comment faire**

1. Donner un nom à l’objet (`name`), gardé dans les fichiers et par Annuler. L’étiquette porte ce nom (`on`) et retrouve l’objet dans la scène avec `named`. Ne pas garder l’objet lui-même : Annuler, rouvrir un fichier ou recharger la page recrée tous les objets.
2. Au passage, corriger le même défaut dans `eponge`. Après Annuler, son filet d’eau surveille encore l’ancienne éponge et ne coule plus.
3. Déplacer les étiquettes mobiles à chaque image avec `transform`. Les étiquettes fixes gardent leur fonctionnement actuel.
4. Essayer quatre places dans l’ordre : dessus, dessous, droite, gauche. Garder la place choisie tant qu’elle reste libre, sinon le texte saute d’un côté à l’autre.
5. Ajouter `until` pour une consigne accomplie, par exemple « Soulève le moule ». Elle s’efface quand la condition devient vraie.
6. Sur téléphone, montrer seulement le nom de l’objet tenu ou touché. Afficher le nom du colorant choisi une seule fois, à côté des pastilles.
7. Convertir d’abord `eponge`, `moule`, `loupe` et `loupehuile`. Laisser les scènes où rien ne bouge.

**Contrôle à garder** · Un seul test navigateur : le nom suit la loupe tirée à la souris, aussi après Annuler.

**Résultat** · [labels.js](web/etabli/labels.js) place les étiquettes. Un nom essaie dessus, dessous, droite, gauche, et évite les barres, les bords et les autres noms. Sur téléphone, seul l’objet tenu est nommé, au-dessus du doigt. Le filet de `eponge` reprend après Annuler. Les autres scènes animées (`canon`, `toile`) surveillent encore leur premier objet : à reprendre au lot 7. Le foyer lumineux n’est pas détecté : dans `loupehuile`, le nom se place à droite pour le laisser libre.

### 4. Lire la surface de l’eau et l’épaisseur du verre

- [x] Reprendre `throughWater`, `sunk` et `web`. L’eau possède déjà réfraction, écume et motifs lumineux au fond. Lier davantage ces motifs à la pente mesurée de la surface. Les calmer dans un bac immobile. Limiter la réfraction au voisinage du contour des objets.
- [x] Sur `melanges`, conserver la séparation huile/eau et les colorants. Sur `vagues`, concentrer l’écume là où les gouttes portent déjà un signal `foam`. Éviter une bande blanche continue.
- [x] Dans `fsBody`, réduire les stries répétées du verre. Donner un éclat aux arêtes exposées et conserver un bord lisible sur fond clair. Contrôler le raccord avec [surface.js](web/etabli/surface.js), utilisé par les rayons.

**Accepter si** la ligne d’eau rejoint le bac sans jour, si un objet à moitié immergé garde un contour continu, et si le rayon de `miroirs` change de direction au niveau de la surface visible. Vérifier au repos, en mouvement et en pause.

**Comment faire**

1. Mesurer l’agitation de chaque colonne d’eau dans `settle` de [water.js](web/etabli/water.js), qui calcule déjà la vitesse près de la surface. L’envoyer dans une case libre du tableau `pools`.
2. Multiplier les motifs lumineux `web` et `shaft` par cette agitation, lissée sur une seconde. Un bac calme garde un motif faible et lent.
3. Réduire la déformation des objets immergés dans `sunk` : forte près de leur contour, presque nulle au centre.
4. Resserrer le seuil de l’écume dans `throughWater`. Elle doit former des paquets sur les crêtes, pas une bande.
5. Pour le verre, retirer la rayure répétée (`streak`) de `fsBody`. La remplacer par un seul reflet placé selon la forme de l’objet, et un bord un peu sombre qui reste visible sur fond clair.
6. Avancer un effet à la fois, avec une planche pour chacun. Cinq changements mêlés ne se jugent pas.

**Piège** · Ne pas déplacer la ligne d’eau. Les rayons lisent la même surface dans [surface.js](web/etabli/surface.js) : la règle de Snell reste contrôlée par les tests de physique.

**Résultat** · `settle` mesure l’agitation de chaque colonne d’eau (case 3 de `pools`), lissée sur une seconde. Les motifs lumineux et la déformation du fond la suivent : faibles au repos, forts dans les vagues. Ils suivent la vitesse près de la surface, pas la forme de chaque vague. Un objet immergé ne bouge plus qu’à son contour (`rim`). Le verre a un seul reflet, parallèle à son contour côté lampe, et un trait sombre dans son bord. L’écume demande un signal `foam` plus fort. En plus : les 14 derniers centimètres d’un objet posé au fond n’étaient pas teintés par l’eau. `bed` suit maintenant les gouttes les plus basses.

**Mesures** · Carte graphique, médianes de trois passages alternés : `bassin` 1,76 puis 1,78 ms, `vagues` 1,70 puis 1,80 ms.

### 5. Rendre visible la prise de la gelée

[water.js](web/etabli/water.js) distingue cire, plastique et sirop par les valeurs 2, 3 et 4. Dans `frame`, `Math.min(2, water.oil[i])` les rend identiques pour le dessin, à couleur égale. `fsSpot` les cumule ensuite dans une seule composante.

- [x] Transmettre d’abord la part de sirop séparément au rendu, dans une case déjà existante si possible. Accumuler les contributions pondérées de chaque goutte. Une moyenne des identifiants confondrait un mélange avec un autre liquide.
- [x] Donner au sirop une transmission teintée et un reflet plus large. Garder la cire opaque. Rapprocher sa version liquide de sa version solide dans `glace`. Différencier le plastique seulement après validation du coût du masque.
- [x] Aligner la teinte du sirop épais sur celle du bord de la gelée. Conserver les bulles dans les coordonnées de la matière et le contour fourni par [form.js](web/etabli/form.js). Contrôler le passage dans [softmelt.js](web/etabli/softmelt.js) sans déplacer la prise.

**Accepter si** deux coulées de même couleur, cire et sirop, se distinguent devant une mire. Au démoulage, les trois pointes restent en place. À la coupe et à la fonte, aucun double contour ni éclair d’une image. En cas de coût excessif, réserver le masque à Ultra et conserver le rendu actuel ailleurs.

**Comment faire**

1. Commencer sans nouvelle texture. La case de l’écume ne sert pas aux liquides fondus. Y écrire leur transparence : 0 pour la cire, 1 pour le sirop, une valeur faible pour le plastique. La part `melted` dit déjà comment lire cette case.
2. Vérifier les mélanges avec une mire : eau et sirop, cire et sirop, eau avec écume et sirop. Ajouter un masque à demi-taille seulement si l’un des trois est faux.
3. Dessiner le sirop avec ce qu’il laisse passer : le décor derrière, teinté selon l’épaisseur, plus un peu de lumière propre. La fonction `drink` fait déjà ce calcul pour l’eau colorée.
4. Régler la gelée ensuite. À même couleur et même épaisseur, viser moins de 10 % d’écart de clarté entre sirop et gelée.
5. Filmer l’instant de la prise image par image. Si l’on voit un éclair, fondre l’ancien dessin dans le nouveau pendant 0,3 s, dans le rendu seulement.
6. Finir par la cire : même teinte et même reflet, solide ou liquide.

**Piège** · La gelée et l’eau ne se dessinent pas au même moment. La gelée ne peut pas lire ce qui est derrière elle : on accorde les couleurs, on ne partage pas le même calcul.

**Résultat** · Sans nouvelle texture. La case de l’écume porte, en négatif, la transparence de ce qui a fondu : `clear` dans `KINDS`, 1 pour le sirop, rien pour la cire et le plastique. Le sirop laisse voir le mur à travers sa couleur et arrête la lumière comme la gelée (`soaks`). À la prise, `fresh` fait passer le dessin du sirop à la gelée en 0,3 s. La cire liquide a la clarté de la cire solide. Un objet plongé dans le sirop ou la cire prend leur couleur, plus celle de l’eau (`goo`). Le plastique fondu garde le dessin de la cire.

**Mesures** · Clarté du liquide sur celle du solide, même place : sirop et gelée 0,92 (rouge) et 0,99 (jaune), cire 0,99 pour les deux. Carte graphique, médianes : `moule` 1,81 puis 1,79 ms, `bassin` 1,76 puis 1,77 ms.

### 6. Préserver le foyer au milieu du feu

- [x] Dans `fsEnd`, comparer séparément le faisceau, la fumée et la flamme. Le faisceau s’ajoute après la flamme et se renforce dans la fumée. Limiter ce renfort dans les zones déjà très claires. Préserver la finesse du foyer avant l’allumage.
- [x] Comparer la base bleue du brûleur, le feu de surface de l’huile et les braises du bois. Utiliser la densité et la suie de [smoke.js](web/etabli/smoke.js) pour distinguer fumée et vapeur. Garder le métal visible à travers les volutes fines.
- [x] Rejouer `loupehuile`, `fumee`, `braises` et `ventilateur`. Conserver les décisions d’allumage de [optics.js](web/etabli/optics.js) et [oilfire.js](web/etabli/oilfire.js).

**Accepter si** on repère le foyer avant le feu, la lentille après le feu et le sens du vent dans la fumée. Le bac d’eau témoin reste sans flamme. Vérifier le mouvement sur une séquence de dix secondes.

**Comment faire**

1. Ajouter dans la page de test trois vues séparées : faisceau seul, fumée seule, flamme seule. On voit alors quelle couche efface le foyer.
2. Dans `fsEnd`, limiter le faisceau là où l’image est déjà claire. Le renfort dans la fumée (`1.0 + 2.2 * …`) reçoit un plafond.
3. Atténuer le faisceau derrière une flamme épaisse, sans le couper. La lentille et le cône restent lisibles au-dessus du feu.
4. Régler séparément la flamme d’huile et celle du bois. La base bleue reste réservée au brûleur : `fsGas` sait déjà les distinguer.
5. Régler la fumée en dernier, car elle change la lecture des deux autres. Vapeur claire et légère, fumée d’huile sombre et dense.
6. Contrôler une séquence de dix secondes. Une bonne image fixe peut clignoter en mouvement.

**Piège** · Ne pas changer la force réelle des rayons. L’allumage du bois et de l’huile en dépend.

**Résultat** · Sans nouvelle texture. Dans la fumée, le faisceau gagne au plus 0,22 de clarté : le foyer reste le point le plus clair. La fumée noire en absorbe jusqu’à 60 %, une flamme épaisse aussi. L’huile a une flamme plus rouge, avec des pointes de suie : sa part voyage dans la case libre de `beams`. La base du brûleur est bleue, celle de l’huile et du bois non. La vapeur est plus fine que la fumée. Près d’une paroi, la flamme d’huile est plus étroite et ne sort plus du bac (`thin` dans [oilfire.js](web/etabli/oilfire.js)). L’allumage ne change pas.

**Mesures** · Dix secondes de `loupehuile`, 150 images : même variation moyenne d’une image à l’autre, 0,79 avant et après. Le seul saut est l’allumage, présent dans les deux versions. Carte graphique, médianes : `friture` 1,96 puis 1,94 ms (3 passages), `fumee` 1,81 puis 1,83 ms, `loupehuile` avant le feu 1,76 puis 1,82 ms (6 passages). La carte change de régime entre les passages : ces écarts restent dans le bruit.

### 7. Vérifier les réglages et les fichiers livrés

- [x] Comparer Léger, Normal et Ultra dans [image.js](web/etabli/image.js). Garder les mêmes indices essentiels sur les trois profils. Réduire d’abord les détails sous le pixel et les reflets secondaires. Vérifier les valeurs extrêmes et « Tout remettre ».
- [x] Avec [shot.js](web/etabli/shot.js), produire un PNG et une courte vidéo pendant un geste. Les rouvrir, contrôler les dimensions, la durée et les images de début, milieu et fin. Chercher une image noire, un gel, des outils visibles ou un déplacement de fumée au changement de résolution.
- [x] Repasser les scènes `engrenages`, `bricabrac`, `souple` et `toile`. Comparer les contours fins en mouvement et les textures sur une matière déformée. Vérifier qu’une création déjà enregistrée se rouvre avec les mêmes positions et les mêmes couleurs choisies.
- [x] Dans `canon` et `toile`, retrouver l’objet surveillé par son nom, comme dans `eponge`. Aujourd’hui, Annuler les laisse surveiller l’ancien objet.

**Comment faire**

1. Produire une planche de toutes les scènes, une image chacune, dans les trois qualités. Repérer celles qui sortent du lot, puis corriger seulement celles-là.
2. Vérifier que Léger garde le reflet des gouttes et la couleur humide. Il peut perdre les petits pores, l’écume fine et les reflets secondaires.
3. Garder un PNG et une vidéo pendant un geste, les rouvrir et comparer leur première image à l’écran.
4. Rouvrir une création enregistrée avant le lot 1 et comparer positions et couleurs.
5. Relancer toutes les suites, puis mesurer le temps d’image contre `0332035`, la version de départ.

**Résultat** · Aucune image à corriger. 90 images (30 scènes, trois qualités), aucune erreur. Léger garde les gouttes, la matière mouillée et les reflets ; il perd de la finesse et ses rais de lumière sont plus rayés. Réglages au minimum et au maximum : pas d’image cassée. « Tout remettre » rend les valeurs de départ. La photo correspond à l’écran, la fumée ne bouge pas. Vidéo sur grand écran, sur format téléphone et pendant un changement de taille : durée juste, aucune image noire. 31 créations enregistrées avec `0332035` se rouvrent aux mêmes places et avec les mêmes couleurs.

**Correction** · Le défaut d’Annuler touchait huit scènes, pas deux : `aimants`, `ballons`, `canon`, `gelee`, `poudre`, `souple`, `tissus` et `toile`. Elles retrouvent maintenant leurs objets par leur nom. Un test permanent couvre cinq d’entre elles ; il échoue sur les anciennes scènes.

**Mesures** · Carte graphique, `0332035` puis maintenant, médianes de trois passages : `eponge` 1,76 puis 1,77 ms, `bassin` 1,74 puis 1,79 ms, `friture` 1,97 puis 1,96 ms, `moule` 1,79 puis 1,97 ms (95e centile 1,98 puis 2,03 ms). Contours en mouvement, écart d’une image à ses voisines : `engrenages`, `bricabrac` et `souple` inchangés, `toile` 0,27 puis 0,29. Reste à essayer : un vrai téléphone.

## Règles de décision pour chaque livraison

1. **Image.** Comparer avant et après à 1600 × 1000, 390 × 844 et 844 × 390. Noter le rapport de pixels, la taille réelle du canevas et le profil. Ajouter un essai à 2560 × 1440 pour les détails fins. Identifier séparément les essais sur téléphone réel.
2. **Temps.** Sur Windows, lancer Chrome sans fenêtre en arrière-plan via `gpu essai` pour les contrôles et `gpu mesure` pour les mesures. Alterner ancien et nouveau rendu trois fois. Par passage, laisser chauffer 5 s puis mesurer 20 s sans capture. Relever la médiane et le 95e centile du temps entre images, du calcul et du rendu GPU quand il est disponible.
3. **Mesure fiable.** `gpuMs` et `stepMs` sont lissés. Recueillir les durées brutes dans le banc d’essai avant lissage, avec le nombre d’échantillons valides. Sans horodatage GPU, indiquer « indisponible ». Écarter les mesures perturbées. Compter aussi les textures ajoutées et leur taille à la résolution de l’export.
4. **Seuils proposés.** Sur une scène qui tenait 60 images/s, viser 16,7 ms ou moins au 95e centile entre images, hors marge de synchronisation de l’écran. Examiner toute hausse reproductible de plus de 10 % du temps GPU au 95e centile. Si le bénéfice visuel reste faible ou le coût trop élevé, simplifier l’effet ou garder la version précédente.
5. **Régression.** Exécuter [verify.ps1](scripts/verify.ps1) et le scénario `etabli` de [run.mjs](tests/run.mjs). Ajouter [les tests de physique](tests/etabli.mjs) si le lot touche aux données simulées. Relancer Sillage au complet si une ressource partagée change. Garder les essais en local.

Pour chaque lot, joindre les prises comparables, les chiffres bruts, la décision et les appareils encore à tester. Un lot peut s’arrêter à un essai rejeté si les images n’apportent rien.

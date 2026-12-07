// Both sides start from the same fields. Only the listed parameters differ.
export const experiments = {
  grid: {name:"Grille de vitesse", a:"Densité", b:"Densité et vecteurs", initial:1, left:{},right:{vectors:true}},
  add: {name:"Injection", a:"Impulsion seule", b:"Impulsion et pigment", initial:2, left:{deposit:0,vectors:true},right:{deposit:2,vectors:true}},
  diffusion: {name:"Diffusion", a:"Encre immobile", b:"Diffusion moléculaire", initial:3, left:{diffusion:0},right:{diffusion:65}},
  stability: {name:"Stabilité de la diffusion", a:"Explicite · seuil 0,25", b:"Implicite · 13 itérations", initial:6, left:{mode:9,implicit:false,inkSize:[32,20]},right:{mode:9,implicit:true,inkSize:[32,20]}},
  advection: {name:"Advection", a:"Densité fixe", b:"Densité transportée", initial:1, left:{transport:false},right:{}},
  self: {name:"Auto-advection", a:"Sans auto-advection", b:"Vitesse transportée", initial:1, left:{selfAdvection:false},right:{}},
  projection: {name:"Projection", a:"Champ divergent", b:"Champ projeté", initial:4, left:{projection:false},right:{iterations:36}},
  residual: {name:"Divergence résiduelle", a:"Avant projection", b:"Après projection", initial:4,left:{projection:false,mode:7},right:{projection:true,iterations:36,mode:7}},
  resolution: {name:"Résolution du pigment", a:"Pigment 128 × 80", b:"Pigment 768 × 480", initial:1, left:{grid:128,inkSize:[128,80]},right:{grid:128,inkSize:[768,480]}},
  pressure: {name:"Mémoire de pression", a:"Pression effacée · 4 passes", b:"Pression conservée · 4 passes", initial:4, left:{retention:0,iterations:4},right:{retention:1,iterations:4}},
  curl: {name:"Confinement des tourbillons", a:"Confinement nul", b:"Confinement renforcé", initial:1, left:{curl:0},right:{curl:30}},
  heat: {name:"Flottabilité thermique", a:"Encre passive", b:"Encre chauffée", initial:5, left:{buoyancy:0},right:{buoyancy:160}},
  palette: {name:"Palette cosinus", a:"Densité brute", b:"Palette cosinus", initial:1, left:{mode:3},right:{mode:6}},
  bloomStudy:{name:"Bloom",a:"Sans halo",b:"Bloom multi-échelle",initial:1,left:{mode:1,bloomEnabled:false,raysEnabled:false},right:{mode:1,bloomEnabled:true,raysEnabled:false}},
  raysStudy:{name:"Sunrays",a:"Sans rayons",b:"Rayons avec occlusion",initial:1,left:{mode:5,bloomEnabled:false,raysEnabled:false},right:{mode:5,bloomEnabled:false,raysEnabled:true}},
  neon: {name:"Contours lumineux", a:"Pigment", b:"Néon et halo", initial:1, left:{mode:0},right:{mode:1,bloom:1.55}},
  karman: {
    name:"Allée de von Kármán", a:"Sans obstacle · écoulement libre", b:"Cylindre · Re 150", initial:0,
    left:{tunnel:true,obstacle:"none",obstacleX:0.35,inflow:70,viscosity:0.000292,obstacleSize:0.125,curl:0,drag:0,decay:0.005,pressureSolver:"multigrid",advectionScheme:"maccormack",mode:0,palette:"aero",bloomEnabled:true,raysEnabled:false},
    right:{tunnel:true,obstacle:"cylinder",obstacleX:0.35,inflow:70,viscosity:0.000292,obstacleSize:0.125,curl:0,drag:0,decay:0.005,pressureSolver:"multigrid",advectionScheme:"maccormack",mode:0,palette:"aero",bloomEnabled:true,raysEnabled:false}
  },
  airfoil: {
    name:"Profil d’aile NACA", a:"Incidence 0° · laminaire", b:"Incidence 18° · décrochage", initial:0,
    left:{tunnel:true,obstacle:"airfoil",obstacleX:0.36,obstacleAngle:0,obstacleSize:0.12,inflow:70,viscosity:0.00026,curl:0,drag:0,decay:0.005,pressureSolver:"multigrid",advectionScheme:"maccormack",mode:0,palette:"aero",bloomEnabled:true,raysEnabled:false},
    right:{tunnel:true,obstacle:"airfoil",obstacleX:0.36,obstacleAngle:18,obstacleSize:0.12,inflow:70,viscosity:0.00026,curl:0,drag:0,decay:0.005,pressureSolver:"multigrid",advectionScheme:"maccormack",mode:0,palette:"aero",bloomEnabled:true,raysEnabled:false}
  },
  pressureSolvers: {
    name:"Solveur de pression", a:"Jacobi · 20 passes", b:"Multigrille · 2 cycles F", initial:0,
    left:{tunnel:true,obstacle:"cylinder",obstacleX:0.35,inflow:70,viscosity:0.000292,obstacleSize:0.125,curl:0,drag:0,decay:0.005,pressureSolver:"jacobi",iterations:20,retention:0,mode:7},
    right:{tunnel:true,obstacle:"cylinder",obstacleX:0.35,inflow:70,viscosity:0.000292,obstacleSize:0.125,curl:0,drag:0,decay:0.005,pressureSolver:"multigrid",mgCycles:2,retention:0,mode:7}
  },
  velAdvection: {
    name:"Transport de vitesse", a:"Euler · semi-lagrangien", b:"MacCormack · faible dissipation", initial:0,
    left:{tunnel:true,obstacle:"cylinder",obstacleX:0.35,inflow:70,viscosity:0.00024,obstacleSize:0.125,curl:0,drag:0,decay:0.004,pressureSolver:"multigrid",advectionScheme:"euler",mode:0,palette:"aero",bloomEnabled:true,raysEnabled:false},
    right:{tunnel:true,obstacle:"cylinder",obstacleX:0.35,inflow:70,viscosity:0.00024,obstacleSize:0.125,curl:0,drag:0,decay:0.004,pressureSolver:"multigrid",advectionScheme:"maccormack",mode:0,palette:"aero",bloomEnabled:true,raysEnabled:false}
  },
  schlierenLic: {
    name:"Schlieren vs LIC", a:"Schlieren · gradient optique", b:"LIC · lignes de courant", initial:0,
    left:{tunnel:true,obstacle:"cylinder",obstacleX:0.35,inflow:70,viscosity:0.000292,obstacleSize:0.125,curl:0,drag:0,decay:0.005,pressureSolver:"multigrid",advectionScheme:"maccormack",mode:12,schlierenSource:2,schlierenAngle:45,schlierenGain:1.8,palette:"graphite",bloomEnabled:false,raysEnabled:false},
    right:{tunnel:true,obstacle:"cylinder",obstacleX:0.35,inflow:70,viscosity:0.000292,obstacleSize:0.125,curl:0,drag:0,decay:0.005,pressureSolver:"multigrid",advectionScheme:"maccormack",mode:13,licSteps:16,licContrast:1.6,licAnimate:true,licTint:0,palette:"aero",bloomEnabled:false,raysEnabled:false}
  },
  grayScott: {
    name:"Réaction-Diffusion", a:"Gray-Scott statique", b:"Gray-Scott advecté par le fluide", initial:1,
    left:{mode:0,rdEnabled:true,rdPreset:"coral",rdFeed:0.0545,rdKill:0.062,rdAdvect:0,rdRelief:1.25,palette:"orchid",bloomEnabled:false,raysEnabled:false},
    right:{mode:0,rdEnabled:true,rdPreset:"coral",rdFeed:0.0545,rdKill:0.062,rdAdvect:1.2,rdRelief:1.25,palette:"orchid",bloomEnabled:false,raysEnabled:false}
  }
};

export function comparisonConfig(config, experiment, right) {
  // Preserve closed-box baseline for original experiments; tunnel experiments explicitly opt in.
  return {...config,scene:0,initial:experiment.initial,mode:3,auto:experiment.initial===5,
    decay:0.017,curl:3,diffusion:0,buoyancy:0,vectors:false,projection:true,
    transport:true,selfAdvection:true,tunnel:false,obstacle:"none",viscosity:0,
    pressureSolver:"jacobi",advectionScheme:"euler",wallStrokes:[],wallVersion:0,
    elements:[],symmetry:"none",camera:false,swarm:false,
    rdEnabled:false,physarum:false,mpmEnabled:false,petalsEnabled:false,pourEnabled:false,
    ...experiment[right?"right":"left"]};
}

export const looks={
  swarm:{name:"Essaim · Étoile",blurb:"Étoile 2,5D auto-ombrée",scene:0,initial:2,mode:0,swarm:true,swarmShape:"star",palette:"crimson",toneMap:"agx",background:"#020105",auto:false,deposit:0,curl:12,drag:.42,force:2.0,radius:6.0,sunX:.74,sunY:.24,bloomEnabled:true,bloom:.52,threshold:.70,raysEnabled:false,particles:0,particleSize:1.05,particleOpacity:.62,swarmStarSize:.175,swarmElasticity:1,swarmShadow:1.15,swarmDof:.75,swarmBlur:1.5,swarmCount:262144},
  dust:{name:"Poussière boréale",blurb:"Grains dans les nappes",scene:1,mode:4,palette:"boreal",particles:90000,particleSize:1.2,trail:1.25,particleOpacity:.78,particleInk:.9,bloomEnabled:true,raysEnabled:true,rays:.35,bloom:1.1},
  silk:{name:"Soie irisée",blurb:"Reflets et rayons",scene:0,mode:5,palette:"orchid",particles:0,bloomEnabled:true,raysEnabled:true,rays:.38,bloom:.85},
  paper:{name:"Encre sur papier",blurb:"Encre de Chine",scene:2,mode:3,palette:"graphite",particles:0,raysEnabled:false,bloomEnabled:false},
  foam:{name:"Bain moussant",blurb:"Un million de grains",scene:0,mode:4,palette:"boreal",particles:1048576,particleColor:4,particleSize:.9,trail:0,particleOpacity:.55,particleInk:0,deposit:.45,bloomEnabled:true,bloom:.75,raysEnabled:false},
  bathbomb:{name:"Bombe de bain",blurb:"Encres pastel et mousse",scene:0,mode:0,palette:"bathbomb",background:"#000000",particles:1048576,particleColor:4,particleSize:.8,trail:0,particleOpacity:.42,particleInk:0,deposit:1.25,decay:.03,curl:4,drag:.1,bloomEnabled:false,raysEnabled:false},
  splash:{name:"Éclaboussures",blurb:"Couleurs vives, relief, halo",burst:14,scene:0,initial:2,mode:11,inkCycle:true,background:"#000000",palette:"spectrum",curl:30,drag:.2,decay:.12,force:1.6,deposit:1.6,shading:true,particles:0,bloomEnabled:true,bloom:.8,threshold:.6,raysEnabled:true,rays:1},
  plasma:{name:"Plasma spectral",blurb:"Cosinus et filés",scene:0,mode:6,palette:"scene",particles:36000,particleSize:1.4,trail:2.4,particleOpacity:.68,particleInk:.95,bloomEnabled:true,raysEnabled:true,rays:.6,bloom:1.4},
  lava:{name:"Coulée de lave",blurb:"Panaches et braises",scene:2,mode:0,palette:"ember",particles:60000,particleColor:3,particleSize:1.3,trail:1.4,particleOpacity:.7,particleInk:.8,bloomEnabled:true,bloom:1.3,raysEnabled:true,rays:.45},
  waves:{name:"Choc des vagues",blurb:"Deux houles se percutent au centre",waves:true,scene:0,initial:2,mode:11,inkCycle:true,palette:"tide",background:"#000000",curl:16,drag:.03,decay:.3,colourPersistence:1,radius:2.4,force:1.3,deposit:.25,shading:true,particles:0,bloomEnabled:true,bloom:.7,threshold:.6,raysEnabled:false},
  orb:{name:"Bille d’encre",blurb:"Une bille erre et teinte l’encre",wander:true,scene:0,initial:2,mode:0,palette:"orb",background:"#000000",curl:28,drag:.12,decay:.01,radius:4.4,force:1.4,deposit:1.8,shading:true,colorRate:0,particles:0,bloomEnabled:true,bloom:.35,threshold:.85,raysEnabled:false},
  aurora:{name:"Aurore",blurb:"Contours néon boréaux",scene:1,mode:1,palette:"boreal",particles:0,bloomEnabled:true,bloom:1.5,raysEnabled:true,rays:.5},
  karman:{name:"Soufflerie Kármán",blurb:"Allée de tourbillons",scene:3,mode:0,palette:"aero",tunnel:true,obstacle:"cylinder",obstacleSize:0.125,inflow:70,viscosity:0.000292,curl:0,drag:0,decay:0.005,pressureSolver:"multigrid",advectionScheme:"maccormack",particles:20000,particleColor:1,particleSize:1.0,trail:1.1,particleOpacity:.55,particleInk:.35,bloomEnabled:true,bloom:.85,raysEnabled:false},
  schlieren:{name:"Optique Schlieren",blurb:"Couteau de Foucault en soufflerie",scene:3,mode:12,palette:"graphite",tunnel:true,obstacle:"airfoil",obstacleAngle:14,obstacleSize:0.13,inflow:72,viscosity:0.00028,curl:0,drag:0,decay:0.005,pressureSolver:"multigrid",advectionScheme:"maccormack",schlierenSource:2,schlierenAngle:45,schlierenGain:1.85,particles:0,bloomEnabled:false,raysEnabled:false},
  lic:{name:"Lignes de courant",blurb:"LIC animé sur sillage de Kármán",scene:3,mode:13,palette:"aero",tunnel:true,obstacle:"cylinder",obstacleSize:0.125,inflow:70,viscosity:0.000292,curl:0,drag:0,decay:0.005,pressureSolver:"multigrid",advectionScheme:"maccormack",licSteps:18,licContrast:1.7,licAnimate:true,licTint:0,particles:0,bloomEnabled:true,bloom:.45,raysEnabled:false},
  caustics:{name:"Verre & Caustiques",blurb:"Réfraction dispersive et arcs lumineux",scene:0,mode:14,palette:"tide",causticsSource:3,causticIor:1.42,causticDispersion:1.0,causticGain:1.75,curl:14,drag:.14,decay:.05,particles:0,bloomEnabled:true,bloom:.65,raysEnabled:false},
  mercury:{name:"Mercure liquide",blurb:"Métal liquide chrome PBR",scene:0,mode:15,palette:"mercury",toneMap:"agx",ferroPreset:1,ferroMag:.65,ferroFreq:38,ferroRoughness:.06,curl:12,drag:.16,decay:.055,particles:0,bloomEnabled:true,bloom:.55,threshold:.65,raysEnabled:false},
  ferrofluid:{name:"Ferrofluide",blurb:"Pics magnétiques de Rosensweig",scene:0,mode:15,palette:"mercury",toneMap:"agx",ferroPreset:0,ferroMag:2.25,ferroFreq:54,ferroRoughness:.11,exposure:1.35,curl:10,drag:.18,decay:.05,particles:0,bloomEnabled:true,bloom:.6,threshold:.62,raysEnabled:false},
  combustion:{name:"Feu & Corps noir",blurb:"Flamme Planck et fumée auto-ombrée",scene:2,mode:16,palette:"magma",toneMap:"agx",combIgnition:.32,combBurnRate:2.6,combTempScale:1.35,combSoot:1.25,buoyancy:65,curl:16,drag:.14,decay:.06,particles:0,bloomEnabled:true,bloom:.95,threshold:.65,raysEnabled:false},
  swarmtorus:{name:"Essaim · Tore",blurb:"Anneau volumétrique 2,5D velours",scene:0,initial:2,mode:0,swarm:true,swarmShape:"torus",swarmShapeParam:4,swarmCount:262144,palette:"orchid",toneMap:"agx",background:"#030208",auto:false,deposit:0,curl:10,drag:.4,force:1.8,radius:5.5,sunX:.72,sunY:.24,bloomEnabled:true,bloom:.55,threshold:.7,raysEnabled:false,particles:0,particleSize:1.05,particleOpacity:.64,swarmElasticity:1,swarmShadow:1.2,swarmDof:.8,swarmBlur:1.4},
  swarmknot:{name:"Essaim · Nœud 3D",blurb:"Nœud de tore trié en Z & ombres 2,5D",scene:0,initial:2,mode:0,swarm:true,swarmShape:"knot",swarmShapeParam:3,swarmCount:262144,volume25d:true,volumeParallax:true,volumeDepth:1.35,volumeTiltX:14,volumeTiltY:-10,palette:"crimson",toneMap:"agx",background:"#030106",auto:false,deposit:0,curl:10,drag:.4,force:1.8,radius:5.5,sunX:.74,sunY:.22,bloomEnabled:true,bloom:.52,threshold:.70,raysEnabled:false,particles:0,particleSize:1.05,particleOpacity:.66,swarmElasticity:1.05,swarmShadow:1.25,swarmDof:.8,swarmBlur:1.4},
  swarmgalaxy:{name:"Essaim · Galaxie",blurb:"Spirale logarithmique 2,5D",scene:0,initial:2,mode:0,swarm:true,swarmShape:"galaxy",swarmShapeParam:3,swarmCount:262144,palette:"boreal",toneMap:"agx",background:"#02030a",auto:false,deposit:0,curl:14,drag:.38,force:1.8,radius:5.5,sunX:.5,sunY:.22,bloomEnabled:true,bloom:.65,threshold:.68,raysEnabled:false,particles:0,particleSize:1.0,particleOpacity:.66,swarmElasticity:.9,swarmShadow:1.1,swarmDof:.7,swarmBlur:1.7},
  swarmtext:{name:"Essaim · Texte",blurb:"Typographie sculptée 2,5D par CDF",scene:0,initial:2,mode:0,swarm:true,swarmShape:"text",swarmText:"SILLAGE",swarmFont:"sans",swarmCount:262144,palette:"crimson",toneMap:"agx",background:"#040108",auto:false,deposit:0,curl:8,drag:.45,force:1.8,radius:5.5,sunX:.74,sunY:.22,bloomEnabled:true,bloom:.5,threshold:.72,raysEnabled:false,particles:0,particleSize:1.05,particleOpacity:.7,swarmElasticity:1.15,swarmShadow:1.25,swarmDof:.55,swarmBlur:1.2},
  coral:{name:"Corail Turing",blurb:"Gray-Scott advecté et relief 2,5D",scene:0,initial:2,mode:0,rdEnabled:true,rdPreset:"coral",rdFeed:.0545,rdKill:.062,rdAdvect:.55,rdRelief:1.45,palette:"orchid",toneMap:"agx",background:"#06030d",auto:false,curl:8,drag:.18,deposit:.2,particles:0,bloomEnabled:true,bloom:.45,threshold:.72,raysEnabled:false},
  physarum:{name:"Réseau Physarum",blurb:"Moisissure couplée au fluide",scene:0,initial:2,mode:0,physarum:true,physarumCount:262144,physarumSensorAngle:32,physarumSensorDist:14,physarumDecay:3.8,physarumFluidToAgent:.85,physarumAgentToFluid:.75,palette:"slime",toneMap:"agx",background:"#020606",auto:false,deposit:0,curl:6,drag:.2,particles:0,bloomEnabled:true,bloom:.4,threshold:.82,raysEnabled:false},
  mpmwater:{name:"Eau libre 2D",blurb:"MLS-MPM eau, gravité et obstacles",scene:0,initial:2,mode:0,mpmEnabled:true,mpmMaterial:0,mpmCount:65536,mpmGravity:1.0,mpmStiffness:1.1,palette:"tide",toneMap:"agx",background:"#03060d",auto:false,deposit:0,particles:0,bloomEnabled:true,bloom:.45,threshold:.72,raysEnabled:false},
  mpmsand:{name:"Sable granulaire",blurb:"MLS-MPM Drucker-Prager sur maquette",scene:0,initial:2,mode:0,mpmEnabled:true,mpmMaterial:2,mpmCount:65536,mpmGravity:1.1,mpmStiffness:1.25,palette:"ember",toneMap:"agx",background:"#060405",auto:false,deposit:0,particles:0,bloomEnabled:false,raysEnabled:false},
  mpmjelly:{name:"Gelée élastique",blurb:"MLS-MPM néo-hookéen rebondissant",scene:0,initial:2,mode:0,mpmEnabled:true,mpmMaterial:1,mpmCount:65536,mpmGravity:.95,mpmStiffness:1.15,palette:"orchid",toneMap:"agx",background:"#05030b",auto:false,deposit:0,particles:0,bloomEnabled:true,bloom:.45,threshold:.72,raysEnabled:false},
  petals:{name:"Pluie de pétales",blurb:"Pétales tournoyant dans Kármán",scene:3,mode:0,petalsEnabled:true,petalShape:0,petalCount:1536,petalSize:13,petalSpin:1.5,palette:"orchid",tunnel:true,obstacle:"cylinder",obstacleSize:0.125,inflow:70,viscosity:0.000292,curl:0,drag:0,decay:0.006,pressureSolver:"multigrid",advectionScheme:"maccormack",particles:0,bloomEnabled:true,bloom:.6,raysEnabled:false},
  lacingneon:{name:"Lacing Néon",blurb:"Dentelle cellulaire Kubelka-Munk",scene:0,initial:2,mode:0,pourEnabled:true,pourMode:0,pourFinish:0,pourTool:1,pourVariant:0,pourSilicone:.95,pourTension:1.2,pourRelief:1.35,pourMica:.25,pourSpin:.15,palette:"spectrum",toneMap:"agx",auto:false,deposit:0,curl:8,drag:.28,particles:0,bloomEnabled:true,bloom:.55,threshold:.72,raysEnabled:false},
  swipeglitter:{name:"Swipe Pailleté",blurb:"Raclette et paillettes mica",scene:0,initial:2,mode:0,pourEnabled:true,pourMode:0,pourFinish:0,pourTool:1,pourVariant:1,pourSilicone:.75,pourTension:1.05,pourRelief:1.25,pourMica:1.25,pourSpin:0,palette:"orchid",toneMap:"agx",auto:false,deposit:0,curl:6,drag:.25,particles:0,bloomEnabled:true,bloom:.65,threshold:.68,raysEnabled:false},
  goldcobalt:{name:"Nervures Or & Cobalt",blurb:"Voile or sur cobalt verni",scene:0,initial:2,mode:0,pourEnabled:true,pourMode:0,pourFinish:0,pourTool:0,pourVariant:2,pourSilicone:.85,pourTension:1.15,pourRelief:1.5,pourMica:.85,pourSpin:.12,palette:"mineral",toneMap:"agx",auto:false,deposit:0,curl:6,drag:.3,particles:0,bloomEnabled:true,bloom:.5,threshold:.74,raysEnabled:false},
  emeraldfingers:{name:"Digitations Émeraude",blurb:"Saffman-Taylor & Dutch Pour",scene:0,initial:2,mode:0,pourEnabled:true,pourMode:0,pourFinish:0,pourTool:3,pourVariant:3,pourSilicone:.9,pourTension:1.4,pourRelief:1.3,pourMica:.45,pourSpin:.22,palette:"slime",toneMap:"agx",auto:false,deposit:0,curl:10,drag:.24,particles:0,bloomEnabled:true,bloom:.5,threshold:.74,raysEnabled:false},
  blacklava:{name:"Lave Noire",blurb:"Croûte cellulaire et chalumeau",scene:0,initial:2,mode:0,pourEnabled:true,pourMode:0,pourFinish:0,pourTool:2,pourVariant:4,pourSilicone:1.1,pourTension:1.25,pourRelief:1.55,pourMica:.5,pourSpin:0,palette:"magma",toneMap:"agx",auto:false,deposit:0,curl:8,drag:.3,particles:0,bloomEnabled:true,bloom:.75,threshold:.68,raysEnabled:false},
  gelchrome:{name:"Gel & Chrome 3D",blurb:"Membrane métallique et gel 3D",scene:0,initial:2,mode:0,pourEnabled:true,pourMode:0,pourFinish:1,pourTool:0,pourVariant:5,pourSilicone:.8,pourTension:1.15,pourRelief:1.65,pourMica:.35,pourSpin:.1,palette:"boreal",toneMap:"agx",auto:false,deposit:0,curl:6,drag:.28,particles:0,bloomEnabled:true,bloom:.55,threshold:.72,raysEnabled:false},
  crackedclay:{name:"Argile Craquelée",blurb:"Terre cuite et fissures Voronoi",scene:0,initial:2,mode:0,pourEnabled:true,pourMode:0,pourFinish:2,pourTool:5,pourVariant:6,pourSilicone:.65,pourTension:.9,pourRelief:1.75,pourMica:.2,pourSpin:0,palette:"ember",toneMap:"agx",auto:false,deposit:0,curl:4,drag:.35,particles:0,bloomEnabled:false,raysEnabled:false},
  ebrustrata:{name:"Ebru Strates Fines",blurb:"Marbrure sans diffusion & peigne",scene:0,initial:2,mode:0,pourEnabled:true,pourMode:1,pourFinish:0,pourTool:0,pourVariant:0,pourRelief:1.0,pourSpin:0,palette:"orb",toneMap:"agx",tool:"comb",auto:false,deposit:0,curl:5,drag:.22,particles:0,bloomEnabled:true,bloom:.35,threshold:.82,raysEnabled:false},
  turingink:{name:"Encre Turing",blurb:"Gray-Scott verni & micro-bulles",scene:0,initial:2,mode:0,pourEnabled:true,pourMode:2,pourFinish:0,pourTool:0,pourVariant:0,rdPreset:"coral",rdFeed:.0545,rdKill:.062,rdAdvect:.5,pourRelief:1.5,palette:"mineral",toneMap:"agx",auto:false,deposit:0,curl:6,drag:.22,particles:0,bloomEnabled:true,bloom:.45,threshold:.76,raysEnabled:false},
  neonribbon:{name:"Ruban Néon & Noir",blurb:"Ruban prisme cellulaire & résine",scene:0,initial:2,mode:0,pourEnabled:true,pourMode:0,pourFinish:0,pourTool:1,pourVariant:7,pourSilicone:.85,pourTension:1.15,pourRelief:1.65,pourMica:.15,pourSpin:0,palette:"spectrum",toneMap:"agx",auto:false,deposit:0,curl:6,drag:.3,particles:0,bloomEnabled:true,bloom:.45,threshold:.76,raysEnabled:false},
  opalcells:{name:"Vitrail Opale",blurb:"Cellules auréolées & résille noire",scene:0,initial:2,mode:0,pourEnabled:true,pourMode:0,pourFinish:0,pourTool:2,pourVariant:8,pourSilicone:.8,pourTension:1.2,pourRelief:1.55,pourMica:.25,pourSpin:0,palette:"orchid",toneMap:"agx",auto:false,deposit:0,curl:5,drag:.32,particles:0,bloomEnabled:true,bloom:.5,threshold:.74,raysEnabled:false},
  pearlfoam:{name:"Écume & Galets",blurb:"Dentelle crème & galets turquoise",scene:0,initial:2,mode:0,pourEnabled:true,pourMode:0,pourFinish:0,pourTool:1,pourVariant:9,pourSilicone:.9,pourTension:1.15,pourRelief:1.6,pourMica:.3,pourSpin:0,palette:"mineral",toneMap:"agx",auto:false,deposit:0,curl:6,drag:.3,particles:0,bloomEnabled:false,raysEnabled:false},
  solarcobalt:{name:"Vortex Solaire",blurb:"Résille or-orange sur cobalt vif",scene:0,initial:2,mode:0,pourEnabled:true,pourMode:0,pourFinish:0,pourTool:3,pourVariant:10,pourSilicone:.85,pourTension:1.25,pourRelief:1.5,pourMica:.35,pourSpin:.08,palette:"spectrum",toneMap:"agx",auto:false,deposit:0,curl:9,drag:.26,particles:0,bloomEnabled:true,bloom:.55,threshold:.72,raysEnabled:false},
  geoderaku:{name:"Géode & Porcelaine",blurb:"Porcelaine craquelée & rivière turquoise",scene:0,initial:2,mode:0,pourEnabled:true,pourMode:0,pourFinish:0,pourTool:0,pourVariant:11,pourSilicone:.65,pourTension:1.0,pourRelief:1.45,pourMica:.55,pourSpin:0,palette:"mineral",toneMap:"agx",auto:false,deposit:0,curl:4,drag:.34,particles:0,bloomEnabled:false,raysEnabled:false}
};

export const lookCategories=[
  {id:"fluids",label:"Fluides & Encres",keys:["silk","dust","paper","foam","bathbomb","splash","plasma","lava","waves","orb","aurora","petals"]},
  {id:"pour",label:"Coulées & Ebru",keys:["neonribbon","opalcells","pearlfoam","solarcobalt","geoderaku","lacingneon","swipeglitter","goldcobalt","emeraldfingers","blacklava","gelchrome","crackedclay","ebrustrata","turingink"]},
  {id:"swarm",label:"Essaim 2,5D",keys:["swarm","swarmknot","swarmtorus","swarmgalaxy","swarmtext"]},
  {id:"optics",label:"Optique & Matières",keys:["schlieren","lic","caustics","mercury","ferrofluid","combustion"]},
  {id:"physics",label:"Physique & Bio",keys:["karman","coral","physarum","mpmwater","mpmsand","mpmjelly"]}
];

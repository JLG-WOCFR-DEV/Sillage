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
  }
};

export function comparisonConfig(config, experiment, right) {
  // Preserve closed-box baseline for original experiments; tunnel experiments explicitly opt in.
  return {...config,scene:0,initial:experiment.initial,mode:3,auto:experiment.initial===5,
    decay:0.017,curl:3,diffusion:0,buoyancy:0,vectors:false,projection:true,
    transport:true,selfAdvection:true,tunnel:false,obstacle:"none",viscosity:0,
    pressureSolver:"jacobi",advectionScheme:"euler",wallStrokes:[],wallVersion:0,
    elements:[],symmetry:"none",camera:false,swarm:false,
    ...experiment[right?"right":"left"]};
}

export const looks={
  swarm:{name:"Essaim · Étoile",blurb:"Étoile 2,5D auto-ombrée",scene:0,mode:0,swarm:true,palette:"crimson",toneMap:"agx",background:"#020105",auto:false,deposit:0,curl:12,drag:.42,force:2.0,radius:6.0,sunX:.74,sunY:.24,bloomEnabled:true,bloom:.52,threshold:.70,raysEnabled:false,particles:0,particleSize:1.05,particleOpacity:.62,swarmStarSize:.175,swarmElasticity:1,swarmShadow:1.15,swarmDof:.75,swarmBlur:1.5,swarmCount:262144},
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
  karman:{name:"Soufflerie Kármán",blurb:"Allée de tourbillons",scene:3,mode:0,palette:"aero",tunnel:true,obstacle:"cylinder",obstacleSize:0.125,inflow:70,viscosity:0.000292,curl:0,drag:0,decay:0.005,pressureSolver:"multigrid",advectionScheme:"maccormack",particles:20000,particleColor:1,particleSize:1.0,trail:1.1,particleOpacity:.55,particleInk:.35,bloomEnabled:true,bloom:.85,raysEnabled:false}
};

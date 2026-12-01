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
  neon: {name:"Contours lumineux", a:"Pigment", b:"Néon et halo", initial:1, left:{mode:0},right:{mode:1,bloom:1.55}}
};

export function comparisonConfig(config, experiment, right) {
  // A jet from the same origin feeds both halves of the heat experiment.
  return {...config,scene:0,initial:experiment.initial,mode:3,auto:experiment.initial===5,
    decay:0.017,curl:3,diffusion:0,buoyancy:0,vectors:false,projection:true,
    transport:true,selfAdvection:true, ...experiment[right?"right":"left"]};
}

export const looks={
  dust:{name:"Poussière boréale", scene:1,mode:4,palette:"boreal",particles:90000,particleSize:1.2,trail:1.25,particleOpacity:.78,particleInk:.9,bloomEnabled:true,raysEnabled:true,rays:.35,bloom:1.1},
  silk:{name:"Soie irisée",scene:0,mode:5,palette:"orchid",particles:0,bloomEnabled:true,raysEnabled:true,rays:.38,bloom:.85},
  paper:{name:"Encre sur papier",scene:2,mode:3,palette:"graphite",particles:0,raysEnabled:false,bloomEnabled:false},
  plasma:{name:"Plasma spectral",scene:0,mode:6,palette:"scene",particles:36000,particleSize:1.4,trail:2.4,particleOpacity:.68,particleInk:.95,bloomEnabled:true,raysEnabled:true,rays:.6,bloom:1.4}
};

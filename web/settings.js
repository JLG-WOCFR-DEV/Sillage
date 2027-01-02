import { palettes, scenePalettes, qualityProfiles, settingRules, drawsScenery } from "./solver.js";
import { obstacleShapes, obstaclePlacement } from "./obstacles.js";
import { rdPresets } from "./reaction-diffusion.js";

const el=id=>document.getElementById(id);
const storageKey="sillage.atelier.settings.v1";
// [key, label, min, max, step, default, display format]
const ranges={
  colorRanges:[
    ["phase","Décalage de palette",0,360,1,0,"deg"],
    ["saturation","Saturation",0,2,.05,1,"%"],
    ["exposure","Luminosité",.25,2,.05,1,"%"],
    ["colorRate","Cycle des couleurs",0,2,.05,0,"×"]
  ],
  filmRanges:[["film","Iridescence",0,1,.01,0,"%"],["filmThickness","Épaisseur du film",120,1100,10,480," nm"]],
  foamRanges:[["foamSize","Taille des bulles",.6,1.8,.05,1,"×"],["foamCover","Quantité de mousse",.3,1.5,.05,1,"×"]],
  inkRanges:[["dropSize","Taille des gouttes",.5,1.8,.05,1,"×"],["dropWeight","Poids de l’encre",.2,2.5,.05,1,"×"],["dropPause","Temps entre deux gouttes",0,15,.5,5," s"]],
  bombRanges:[["bombCount","Bombes à la fois",1,4,1,2,""],["bombLife","Durée d’une bombe",10,60,1,28," s"],["bombFizz","Pétillement",.3,2,.05,1,"×"]],
  schlierenRanges:[
    ["schlierenAngle","Angle du couteau",0,360,1,0,"deg"],
    ["schlierenGain","Sensibilité",.2,4,.05,1.4,"×"]
  ],
  crystalRanges:[["crystalLife","Vie propre",0,2.5,.05,1,"×"],["crystalStiff","Raideur",.3,2.5,.05,1,"×"],["crystalWidth","Largeur des filaments",.7,1.8,.05,1,"×"],["crystalRelief","Relief",0,2,.05,1,"×"]],
  licRanges:[
    ["licSteps","Longueur des lignes",8,24,1,16,""],
    ["licContrast","Contraste",.5,3,.05,1.5,"×"]
  ],
  causticsRanges:[
    ["causticIor","Indice optique (IOR)",1.05,2,.01,1.33,""],
    ["causticDispersion","Dispersion chromatique",0,2,.05,.65,"×"],
    ["causticGain","Intensité caustique",0,3,.05,1.2,"×"]
  ],
  ferroRanges:[
    ["ferroMag","Champ magnétique",0,2.5,.05,1.2,"×"],
    ["ferroFreq","Fréquence des pics",15,90,1,42,""],
    ["ferroRoughness","Rugosité",.03,.55,.01,.14,""]
  ],
  smokeRanges:[
    ["smokeShadow","Ombre propre",0,2,.05,1,"×"],
    ["smokeDensity","Densité",.2,3,.05,1,"×"],
    ["smokeBillows","Volutes fines",0,1.5,.05,.6,"×"],
    ["smokeTint","Couleur de la palette",0,1,.05,.65,"%"]
  ],
  glassRanges:[["glassSun","Force du soleil",.2,2.5,.05,1,"×"],["glassDust","Poussière dans l’air",0,3,.05,1,"×"],["glassDrift","Course du soleil",0,4,.05,1,"×"]],
  frostRanges:[["frostReach","Étendue du givre",.3,2.5,.05,1,"×"],["frostSpeed","Vitesse du gel",.2,3,.05,1,"×"],["frostThaw","Chaleur du doigt",.3,2.5,.05,1,"×"]],
  jellyRanges:[["jellyCount","Nombre de méduses",1,14,1,8,""],["jellySize","Taille",.5,1.8,.05,1,"×"],["jellyPulse","Rythme des battements",.2,2.5,.05,1,"×"],["jellyGlow","Lueur",.2,2.5,.05,1,"×"]],
  sumiRanges:[["sumiSpread","Diffusion dans le papier",.2,2.5,.05,1,"×"],["sumiLoad","Charge du pinceau",.3,3,.05,1,"×"]],
  saltRanges:[["paperSalt","Sel derrière le pinceau",0,3,.05,1,"×"]],
  lampRanges:[["lampCount","Nombre de lanternes",4,128,4,64,""],["lampSize","Taille des lanternes",.5,1.8,.05,1,"×"],["lampDrift","Courant de la rivière",0,5,.05,1,"×"],["lampWaves","Vagues",0,2.5,.05,1,"×"],["lampRise","Envols",0,6,.1,1,"×"]],
  fireRanges:[["fireRate","Cadence des tirs",0,3,.05,1,"×"],["fireSize","Taille des gerbes",.5,1.8,.05,1,"×"],["fireWind","Vent",-2,2,.05,.3,""],["fireSmoke","Fumée",0,2.5,.05,1,"×"]],
  lavaRanges:[["lavaFlow","Vitesse de la coulée",0,3,.05,1,"×"],["lavaPlates","Taille des plaques",.6,1.8,.05,1,"×"],["lavaHeat","Chaleur",.3,3,.05,1,"×"]],
  combustionRanges:[
    ["combIgnition","Seuil d’ignition",.1,1.2,.02,.35,""],
    ["combBurnRate","Vitesse de combustion",.5,5,.1,2.2,""],
    ["combTempScale","Échelle thermique",.5,2.5,.05,1.2,"×"],
    ["combSoot","Opacité de la suie",0,3,.05,1.1,"×"]
  ],
  bloomRanges:[
    ["bloom","Intensité du halo",0,2,.05,1,"%"],["threshold","Seuil lumineux",0,1.5,.05,.5,"%"],
    ["bloomKnee","Douceur du seuil",0,1,.05,.55,"%"],["bloomRadius","Étendue du halo",0,1,.02,.78,"%"]
  ],
  rayRanges:[
    ["rays","Intensité des rayons",0,2,.05,1,"%"],["rayLength","Longueur",.05,1,.01,.72,"%"],
    ["rayFalloff","Atténuation",0,4,.05,1.25,""],["rayOcclusion","Ombre du pigment",0,3,.05,1,"×"],
    ["sunX","Source · horizontale",0,1,.01,.50,"%"],["sunY","Source · verticale",0,1,.01,.27,"%"]
  ],
  giRanges:[
    ["giStrength","Intensité GI",0,2.5,.05,1.1,"×"],
    ["giBounce","Rebonds de lumière",0,1.5,.05,.55,"×"],
    ["giEmit","Émission du fluide",0,2.5,.05,.9,"×"],
    ["giDensity","Densité des ombres",.2,3,.05,1.2,"×"],
    ["giBackdrop","Fond studio mat",0,1,.05,0,"%"]
  ],
  cosineRanges:[["phaseR","Rouge",0,1,.01,.31,"%"],["phaseG","Vert",0,1,.01,.52,"%"],["phaseB","Bleu",0,1,.01,.57,"%"]],
  cellRanges:[["cellDiffusion","Coefficient par pas",.05,.8,.05,.4,""]],
  flowRanges:[
    ["inflow","Vitesse d’entrée",10,140,2,70," c/s"],
    ["viscosity","Viscosité ν",0,0.002,0.00001,0,"nu"]
  ],
  modelRanges:[
    ["obstacleSize","Taille",0.06,0.45,0.005,0.125,"%"],
    ["obstacleAngle","Incidence",-35,35,1,12,"deg"]
  ],
  motionRanges:[
    ["speed","Vitesse du temps",.25,2,.05,1,"×"],
    ["curl","Tourbillons",0,50,1,6,""],
    ["flow","Débit des jets",0,2,.05,1,"%"],
    ["drag","Amortissement de la vitesse",0,3,.05,.15,"/s"],
    ["diffusion","Diffusion du pigment",0,100,1,0," px²/s"],
    ["buoyancy","Poussée thermique",-100,200,1,0,""],["cooling","Refroidissement",0,3,.05,.65,"/s"],
    ["decay","Dissipation de l’encre",0,.3,.005,.065,"/s"]
  ],
  tracerRanges:[["particleSize","Rayon des grains",.4,4,.1,1.25," px"],["trail","Longueur des filés",0,3,.05,0,"×"],["particleOpacity","Opacité",.05,1,.05,.7,"%"],["particleInk","Lien à la densité d’encre",0,1,.05,.55,"%"]],
  swarmRanges:[
    ["swarmStarSize","Taille de l’étoile",.10,.26,.005,.175,"%"],
    ["swarmMorphSpeed","Vitesse de morphing",.3,3,.05,1,"×"],
    ["swarmShapeParam","Paramètre de forme",2,7,1,4,""],
    ["swarmElasticity","Rappel élastique",.2,2.2,.05,1,"×"],
    ["swarmShadow","Auto-ombrage",0,2.2,.05,1.15,"×"],
    ["swarmDof","Flou macro",0,1.6,.05,.75,"%"],
    ["swarmBlur","Filé cinétique",0,2.6,.05,1.5,"×"]
  ],
  swarmLogoRanges:[["swarmLogoColor","Couleurs du logo",0,1,.05,.5,"%"]],
  swarmWebcamRanges:[
    ["swarmCamThreshold","Seuil silhouette",0,1,.02,.35,"%"],
    ["swarmCamEdge","Contours",0,2,.05,.8,"×"]
  ],
  rdRanges:[
    ["rdFeed","Alimentation F",.01,.08,.0005,.0545,""],
    ["rdKill","Élimination k",.04,.075,.0005,.062,""],
    ["rdAdvect","Advection fluide",0,2,.05,.85,"×"],
    ["rdRelief","Relief 2,5D",0,2,.05,1,"×"],
    ["rdLife","Renouvellement",0,1.5,.05,0,"%"]
  ],
  mpmRanges:[
    ["mpmGravity","Gravité",-2,2,.05,1," g"],
    ["mpmStiffness","Rigidité",.3,2.5,.05,1,"×"],
    ["mpmSway","Balancement",0,1,.05,0,"×"]
  ],
  mpmShadeRanges:[
    ["mpmShadow","Ombres entre les grains",0,1.2,.05,1,"×"]
  ],
  mpmTurnRanges:[
    ["mpmTurn","Retournement de la cuve",0,120,5,0," s"]
  ],
  mpmWaterRanges:[
    ["mpmRoom","Mur de la piscine",0,1.5,.05,0,"%"]
  ],
  mpmSandRanges:[
    ["mpmWetness","Humidité",0,1,.05,0,"%"],
    ["mpmFriction","Frottement des grains",10,45,1,30,"°"]
  ],
  mpmWallRanges:[
    ["mpmSolid","Solidité",.2,3,.1,1,"×"],
    ["mpmDust","Poussière",0,2,.05,1,"×"],
    ["mpmRebuild","Remise en place",0,60,1,12," s"]
  ],
  mpmBifluidRanges:[
    ["mpmTension","Tension de surface",0,2,.05,0,"×"]
  ],
  watermillRanges:[
    ["watermillGravity","Gravité",.2,2.2,.05,1," g"],
    ["watermillFlow","Débit du courant",0,2,.05,1,"×"],
    ["watermillGlow","Éclat lumineux",0,2.5,.05,1.1,"×"],
    ["watermillWheelGlow","Lueur de la roue",0,1.8,.05,0,"%"]
  ],
  physarumRanges:[
    ["physarumSensorAngle","Angle capteurs",10,75,1,32,"deg"],
    ["physarumSensorDist","Portée capteurs",3,30,.5,11," px"],
    ["physarumDecay","Évaporation",.5,12,.1,3.2,"/s"],
    ["physarumFluidToAgent","Fluide → Agents",0,2,.05,.85,"×"],
    ["physarumAgentToFluid","Agents → Fluide",0,2,.05,.75,"×"]
  ],
  petalsRanges:[
    ["petalCount","Nombre de corps",256,4096,64,1024,""],
    ["petalSize","Taille",4,24,.5,12," px"],
    ["petalSpin","Rotation tourbillons",0,3,.05,1.2,"×"]
  ],
  autoVjRanges:[["vjIntensity","Intensité VJ",.2,2,.05,1,"×"]],
  pourRanges:[
    ["pourSilicone","Silicone (cellules)",0,1.5,.05,.7,"%"],
    ["pourTension","Tension capillaire",0,2.5,.05,1,"×"],
    ["pourRelief","Relief 2,5D",0,2.5,.05,1.2,"×"],
    ["pourMica","Mica (nacre, paillettes)",0,1.5,.05,.35,"%"],
    ["pourBubbles","Bulles d’air",0,1.5,.05,.85,"%"],
    ["pourSpin","Tournette",-2,2,.05,0,"×"],
    ["pourTiltX","Inclinaison X",-1.5,1.5,.05,0,""],
    ["pourTiltY","Inclinaison Y",-1.5,1.5,.05,0,""]
  ],
  rigidsRanges:[
    ["rigidsCoupling","Couplage fluide",0,2,.05,1,"×"],
    ["rigidsSize","Taille",.5,1.8,.05,1,"×"]
  ],
  ribbonsRanges:[
    ["ribbonsStiffness","Rigidité",.3,2,.05,1,"×"],
    ["ribbonsDrag","Traînée fluide",.2,2,.05,1,"×"]
  ],
  wavesRanges:[
    ["wavesFreq","Fréquence",1,12,.1,4.5," Hz"],
    ["wavesDamping","Amortissement",.002,.06,.001,.012,""]
  ],
  chladniRanges:[
    ["chladniM","Mode M",1,9,1,3,""],
    ["chladniN","Mode N",1,9,1,5,""]
  ],
  lightningRanges:[
    ["lightningIntensity","Intensité",.2,2.5,.05,1.2,"×"],
    ["lightningBranches","Ramifications",1,5,1,3,""],
    ["lightningRate","Cadence",.2,3,.05,1.2,"×"]
  ],
  solverRanges:[["retention","Mémoire de pression",0,1,.05,1,"%"]],
  renderRanges:[["fringe","Aberration des tourbillons",0,2,.05,0,"%"],["hdrPeak","Crête HDR",1,6,.1,2.5,"×"]],
  volumeRanges:[
    ["volumeDepth","Profondeur 2,5D",.2,2.2,.05,1,"×"],
    ["volumeTiltX","Inclinaison horiz.",-25,25,1,0,"deg"],
    ["volumeTiltY","Inclinaison vert.",-25,25,1,0,"deg"]
  ],
  combRanges:[
    ["combTines","Dents du peigne",2,16,1,7,""],
    ["combSpacing","Écart des dents",.02,.15,.005,.06,"%"]
  ],
  elementRanges:[
    ["elementStrength","Puissance des éléments",0,3,.05,1,"%"]
  ],
  paintRanges:[
    ["wetness","Seuil d’humidité",.02,1,.01,.18,"%"],
    ["edgeDarkening","Liseré de séchage",0,2,.05,.7,"%"],
    ["granulation","Granulation du papier",0,1.5,.05,.6,"%"],
    ["refraction","Réfraction de l’encre",0,3,.05,.8,"%"],
    ["impasto","Peinture épaisse",0,1,.05,0,"%"],
    ["colourPersistence","Évanescence de la couleur",0,1,.05,.25,"%"]
  ],
  boreRanges:[["boreForce","Force de l’aurore",.2,2.5,.05,1,"×"],["boreDance","Vitesse de la danse",0,4,.05,1,"×"],["boreFolds","Ampleur des plis",0,2,.05,1,"×"],["iceCracks","Longueur des fissures",.2,2.5,.05,1,"×"]],
  curtainRanges:[["curtainHeight","Hauteur des rideaux",.3,2.5,.05,1,"×"],["curtainRays","Rayons",0,1,.05,1,"%"]],
  printRanges:[["printSun","Force du soleil",0,3,.05,1,"×"],["printSway","Balancement des plantes",0,3,.05,1,"×"]],
  audioRanges:[["audioGain","Sensibilité au son",0,3,.05,1,"%"]],
  cameraRanges:[["cameraGain","Couplage caméra",0,3,.05,1,"%"],["cameraScale","Amplitude du flux",.25,3,.05,1,"×"]],
  hueRanges:[["hueSpeed","Vitesse",.1,5,.1,1,"×"]],
  brushRanges:[
    ["radius","Rayon du pinceau",1,12,.5,4,"radius"],
    ["force","Force du geste",0,3,.05,1,"%"],
    ["deposit","Charge d’encre",0,3,.05,1,"%"],
    ["brushHairs","Poils du pinceau",0,2,.05,1,"%"]
  ]
};

function formatted(value,unit){
  if(unit==="%") return Math.round(value*100)+" %";
  if(unit==="deg") return value+"°";
  if(unit==="radius") return value.toLocaleString("fr-FR")+" %";
  if(unit==="/s") return value.toLocaleString("fr-FR")+" s⁻¹";
  if(unit==="nu") return value===0 ? "0" : (value*1e4).toLocaleString("fr-FR",{maximumFractionDigits:2})+"×10⁻⁴";
  if(unit==="" && value!==0 && Math.abs(value)<0.1) return value.toLocaleString("fr-FR",{maximumFractionDigits:4});
  return value.toLocaleString("fr-FR")+unit;
}

const maxGrains=1048576;
// Filled track: the slider's position as a CSS variable read by style.css.
export function paintRange(input){
  const min=Number(input.min||0),max=Number(input.max||100),value=Number(input.value);
  input.style.setProperty("--p",((value-min)/(max-min||1)*100).toFixed(2)+"%");
}
document.addEventListener("input",e=>{if(e.target.matches?.("input[type=range]"))paintRange(e.target);});
export function setupSettings(config,onChange,onPreset){
  const defaults={
    quality:innerWidth<600?"eco":"standard",palette:"scene",auto:true,mode:0,particles:0,particleColor:0,
    grid:0,iterations:0,projection:true,vectors:false,overlayWalls:false,overlayCurl:false,overlayHeat:false,overlayPressure:false,overlayStreams:false,overlayEddies:false,overlayError:false,overlayInfluence:false,overlayProbe:false,shading:true,background:"#020308",transparent:false,
    bloomEnabled:true,raysEnabled:false,giEnabled:false,giLamps:1,tunnel:false,obstacle:"none",obstacleText:"SILLAGE",tool:"fluid",
    pressureSolver:"jacobi",advectionScheme:"euler",
    symmetry:"none",toneMap:"classic",hdr:false,inkCycle:true,inkColor:"#d24a2c",audioBursts:true,
    smokeRake:true,smokeLines:0,paperPrint:0,neonCurtain:0,filmFoam:0,combLava:0,fireShell:0,lampKind:0,paperInk:0,glassWindow:0,jellyKind:0,aeroHud:true,obstacleX:null,obstacleY:null,rigidsX:null,rigidsY:null,ribbonsX:null,ribbonsY:null,obstacleShader:0,wallPhysics:0,swarm:false,swarmCount:262144,
    swarmShape:"star",swarmText:"SILLAGE",swarmFont:"sans",swarmLogoMask:"auto",
    rdEnabled:false,rdPreset:"coral",
    mpmEnabled:false,mpmMaterial:0,mpmTank:0,mpmCount:65536,mpmBifluidStyle:0,mpmBifluidTheme:0,
    watermillEnabled:false,watermillMode:0,
    physarum:false,physarumCount:262144,
    petalsEnabled:false,petalShape:0,
    pourEnabled:false,pourMode:0,pourFinish:0,pourTool:0,pourVariant:0,
    rigidsEnabled:false,rigidsMode:0,
    ribbonsEnabled:false,ribbonsMode:0,
    wavesEnabled:false,wavesMode:0,
    lightningEnabled:false,lightningMode:0,
    volume25d:false,volumeParallax:true,
    autoVj:false,vjAutoScene:true,vjAutoPalette:true,vjAutoSymmetry:true,vjAutoBursts:true,
    seedAngle:0,schlierenSource:0,licTint:0,licAnimate:true,causticsSource:0,ferroPreset:0,smokeVolumetric:true
  };
  const specs=Object.values(ranges).flat();
  for(const spec of specs) defaults[spec[0]]=spec[5];
  let custom=[...palettes.mineral];
  function read(key,fallback){
    try{return JSON.parse(localStorage.getItem(key)) ?? fallback;}catch{return fallback;}
  }
  const checks=["auto","projection","vectors","overlayWalls","overlayCurl","overlayHeat","overlayPressure","overlayStreams","overlayEddies","overlayError","overlayInfluence","overlayProbe","shading","transparent","bloomEnabled","raysEnabled","giEnabled","tunnel","hdr","inkCycle","audioBursts","smokeRake","aeroHud","swarm","licAnimate","smokeVolumetric","rdEnabled","mpmEnabled","watermillEnabled","physarum","petalsEnabled","pourEnabled","rigidsEnabled","ribbonsEnabled","wavesEnabled","lightningEnabled","volume25d","volumeParallax","autoVj","vjAutoScene","vjAutoPalette","vjAutoSymmetry","vjAutoBursts"];
  const selects={grid:[0,64,128,224,320,512],smokeLines:[0,1],paperPrint:[0,1],fireShell:[0,1,2,3,4,5,6,7,8,9],lampKind:[0,1,2,3],iterations:[0,4,8,12,20,36,40,60,80],particleColor:[0,1,2,3,4,5],swarmCount:[131072,262144,524288,1048576],schlierenSource:[0,1,2],licTint:[0,1,2,3,4,5],causticsSource:[0,1,2,3,4,5,6],glassWindow:[0,1],jellyKind:[0,1,2,3,4],ferroPreset:[0,1,2,3],mpmMaterial:[0,1,2,3,4,5,6],mpmTank:[0,1],mpmCount:[32768,65536,131072,262144,500000],mpmBifluidStyle:[0,1],mpmBifluidTheme:[0,1,2,3],watermillMode:[0,1],giLamps:[0,1,2,3],physarumCount:[131072,262144,524288],petalShape:[0,1,2,3],pourMode:[0,1,2,3],pourFinish:[0,1,2],pourTool:[0,1,2,3,4,5],rigidsMode:[0,1,2],ribbonsMode:[0,1,2],wavesMode:[0,1],lightningMode:[0,1],neonCurtain:[0,1,2],filmFoam:[0,1,2,3],combLava:[0,1,2,3],paperInk:[0,1,2,3,4],obstacleShader:[0,1,2,3,4,5,6,7],wallPhysics:[0,1,2,3,4]};
  const stringSelects={
    obstacle:["none","cylinder","airfoil","text",...Object.keys(obstacleShapes)],
    pressureSolver:["jacobi","sor","multigrid"],
    advectionScheme:["euler","rk2","maccormack"],
    symmetry:["none","mirror","r3","r4","r6","r8","k6"],
    toneMap:["classic","agx"],
    swarmShape:["star","torus","knot","galaxy","rose","text","logo","webcam","obj"],
    swarmFont:["sans","serif","mono"],
    swarmLogoMask:["auto","alpha","luma","edges"],
    rdPreset:["coral","mitosis","labyrinth","spots","waves"]
  };
  const tools=["move","fluid","wall","erase","comb","vortex","blackhole","jet","source"];
  const toolHints={
    move:"Saisissez un élément, la maquette de la soufflerie ou le soleil pour le déplacer. Les poignées règlent la taille et la direction. Suppr retire l’élément choisi.",
    fluid:"Glissez pour pousser et teinter le fluide. Un stylet module la largeur avec la pression et la teinte avec l’inclinaison.",
    comb:"Le peigne d’ebru tire plusieurs dents parallèles à travers l’encre déjà posée.",
    vortex:"Cliquez pour poser un vortex permanent. Glissez vers la gauche pour l’inverser, la distance règle sa taille.",
    blackhole:"Un trou noir tourne et avale l’encre autour de lui. La distance du glissé règle sa taille.",
    jet:"Glissez dans la direction du jet. Il souffle et teinte en continu.",
    source:"Glissez dans la direction de la source. Elle diffuse une encre chaude et douce.",
    wall:"Peignez des murs solides.",erase:"Effacez les murs peints."
  };
  let qualityManual=false;
  function restore(saved){
    Object.assign(config,defaults);
    custom=[...palettes.mineral];
    for(const [key,,min,max] of specs){
      if(Number.isFinite(saved[key])) config[key]=Math.max(min,Math.min(max,saved[key]));
    }
    for(const [toggle,strength] of [["bloomEnabled","bloom"],["raysEnabled","rays"]]){
      if(typeof saved[toggle]!=="boolean" && Number.isFinite(saved[strength])){
        config[toggle]=saved[strength]>0;
        if(!config[toggle])config[strength]=defaults[strength];
      }
    }
    if(Object.hasOwn(qualityProfiles,saved.quality)) config.quality=saved.quality;
    if(typeof saved.qualityManual==="boolean") qualityManual=saved.qualityManual;
    else qualityManual=Object.hasOwn(qualityProfiles,saved.quality);
    if(["scene","custom",...Object.keys(palettes)].includes(saved.palette)) config.palette=saved.palette;
    if([0,1,2,3,4,5,6,7,8,10,11,12,13,14,15,16].includes(saved.mode)) config.mode=saved.mode;
    for(const key of checks)if(typeof saved[key]==="boolean")config[key]=saved[key];
    for(const [key,allowed] of Object.entries(selects))if(allowed.includes(saved[key]))config[key]=saved[key];
    for(const [key,allowed] of Object.entries(stringSelects))if(allowed.includes(saved[key]))config[key]=saved[key];
    if(tools.includes(saved.tool)) config.tool=saved.tool;
    if(/^#[0-9a-f]{6}$/i.test(saved.inkColor))config.inkColor=saved.inkColor;
    if(Number.isFinite(saved.seedAngle))config.seedAngle=saved.seedAngle%360;
    if(Number.isInteger(saved.pourVariant) && saved.pourVariant>=0 && saved.pourVariant<12)config.pourVariant=saved.pourVariant;
    for(const key of ["obstacleX","obstacleY","rigidsX","rigidsY","ribbonsX","ribbonsY"])if(Number.isFinite(saved[key]))config[key]=Math.max(0,Math.min(1,saved[key]));
    if(typeof saved.obstacleText==="string" && saved.obstacleText.trim()) config.obstacleText=saved.obstacleText.slice(0,18);
    if(typeof saved.swarmText==="string" && saved.swarmText.trim()) config.swarmText=saved.swarmText.slice(0,20);
    if(Number.isInteger(saved.particles))config.particles=Math.max(0,Math.min(maxGrains,saved.particles));
    if(/^#[0-9a-f]{6}$/i.test(saved.background))config.background=saved.background;
    if(Array.isArray(saved.custom)&&saved.custom.length===8&&saved.custom.every(c=>/^#[0-9a-f]{6}$/i.test(c))) custom=saved.custom;
  }
  restore(read(storageKey,{}));
  function refreshColors(){
    config.colors=config.palette==="custom"?custom:palettes[config.palette==="scene"?(scenePalettes[config.scene]??"mineral"):config.palette];
    el("palette").value=config.palette;
    [...el("swatches").children].forEach((input,i)=>input.value=config.colors[i]);
  }
  function snapshot(){return {...Object.fromEntries(Object.keys(defaults).map(key=>[key,config[key]])),qualityManual,custom:[...custom]};}
  function save(){
    try{localStorage.setItem(storageKey,JSON.stringify(snapshot()));}catch{}
    onChange();
  }
  function highlight(attr,value){
    for(const button of document.querySelectorAll("[data-"+attr+"]")){
      button.setAttribute("aria-pressed",String(button.dataset[attr]===String(value)));
    }
  }
  function updateReynolds(){
    const out = el("reynoldsValue");
    if(!out) return;
    if(!config.tunnel || config.obstacle==="none"){ out.textContent="—"; return; }
    const uPhys = config.inflow / 200;
    // Diameter of the cylinder, chord of the wing, length of the other models.
    const place = obstaclePlacement(config);
    const lenPhys = config.obstacle==="cylinder" ? config.obstacleSize : config.obstacleSize * place.aspect;
    if(config.viscosity <= 0){ out.textContent="∞ (non visqueux)"; return; }
    const re = Math.round((uPhys * lenPhys) / config.viscosity);
    out.textContent = "Re ≈ " + re.toLocaleString("fr-FR");
  }
  // Shows the settings that change the picture as it is, and hides the others.
  function syncRows(){
    for(const [key,matters] of Object.entries(settingRules)){
      const hidden=!matters(config);el(key).closest(".range,.switch,select").hidden=hidden;
      if(key==="toneMap")document.querySelector('label[for="toneMap"]').hidden=hidden;
    }
  }
  function sync(){
    refreshColors();
    for(const [key,,,,,,unit] of specs){
      el(key).value=config[key];el(key+"Value").value=formatted(config[key],unit);
    }
    for(const key of checks)el(key).checked=config[key];
    for(const key of Object.keys(selects))el(key).value=config[key];
    for(const key of Object.keys(stringSelects))el(key).value=config[key];
    el("obstacleText").value=config.obstacleText;
    el("obstacleTextGroup").hidden=config.obstacle!=="text";
    el("background").value=config.background;el("particles").value=config.particles;el("particleSlider").value=config.particles;
    highlight("quality",config.quality);
    highlight("mode",config.mode);
    highlight("tool",config.tool);
    highlight("model",config.obstacle);
    document.body.classList.toggle("painting-wall",config.tool==="wall"||config.tool==="erase");
    document.body.classList.toggle("moving-elements",config.tool==="move");
    document.body.classList.toggle("placing-elements",["vortex","blackhole","jet","source"].includes(config.tool));
    if(el("toolHint"))el("toolHint").textContent=toolHints[config.tool]??"";
    el("inkColor").value=config.inkColor;el("inkColor").disabled=config.inkCycle;
    syncRows();
    el("filmGroup").hidden=config.mode!==5;el("foamRanges").hidden=![1,2].includes(config.filmFoam);el("inkRanges").hidden=config.filmFoam!==3;el("bombRanges").hidden=config.filmFoam!==2;
    el("cosineGroup").hidden=config.mode!==6 && el("experiment").value!=="palette";
    el("schlierenGroup").hidden=config.mode!==12;
    el("licGroup").hidden=config.mode!==13;el("licOptions").hidden=config.licTint===5;el("crystalRanges").hidden=config.licTint!==5;
    el("causticsGroup").hidden=config.mode!==14;el("causticsRanges").hidden=el("causticsPhoto").hidden=config.causticsSource>=4;el("glassOptions").hidden=config.causticsSource!==4;el("jellyOptions").hidden=config.causticsSource!==6;el("frostRanges").hidden=config.causticsSource!==5;
    el("ferroGroup").hidden=config.mode!==15;
    el("combustionGroup").hidden=config.mode!==16;el("combustionRanges").hidden=!!config.combLava;el("lavaRanges").hidden=config.combLava!==1;el("fireOptions").hidden=config.combLava!==2;el("lampOptions").hidden=config.combLava!==3;el("paperGroup").hidden=config.mode!==3;el("sumiRanges").hidden=!config.paperInk;el("saltRanges").hidden=config.paperInk<3;
    el("smokeGroup").hidden=config.mode!==4;el("neonGroup").hidden=config.mode!==1;el("printRanges").hidden=!config.paperPrint;el("curtainRanges").hidden=config.neonCurtain!==1;el("boreRanges").hidden=config.neonCurtain!==2;
    el("swarmControls").hidden=!config.swarm;
    el("swarmText").value=config.swarmText;
    el("swarmTextGroup").hidden=config.swarmShape!=="text";
    el("swarmLogoGroup").hidden=config.swarmShape!=="logo";
    el("swarmWebcamGroup").hidden=config.swarmShape!=="webcam";
    el("swarmObjGroup").hidden=config.swarmShape!=="obj";
    el("rdControls").hidden=!config.rdEnabled;
    el("mpmControls").hidden=!config.mpmEnabled;
    el("mpmTankGroup").hidden=![0,2,5].includes(Number(config.mpmMaterial??0));
    el("mpmWaterRanges").hidden=Number(config.mpmMaterial??0)!==0||Number(config.mpmTank??0)===1;
    el("mpmSandRanges").hidden=Number(config.mpmMaterial??0)!==2;
    el("mpmWallRanges").hidden=![3,6].includes(Number(config.mpmMaterial??0));
    el("mpmShadeRanges").hidden=![2,3,6].includes(Number(config.mpmMaterial??0));
    el("mpmTurnRanges").hidden=[3,6].includes(Number(config.mpmMaterial??0));
    el("mpmBifluidGroup").hidden=!config.mpmEnabled || ![4,5].includes(Number(config.mpmMaterial??0));
    el("watermillControls").hidden=!config.watermillEnabled;
    el("giControls").hidden=!config.giEnabled;
    el("physarumControls").hidden=!config.physarum;
    el("petalsControls").hidden=!config.petalsEnabled;
    el("pourControls").hidden=!config.pourEnabled;
    el("rigidsControls").hidden=!config.rigidsEnabled;
    el("ribbonsControls").hidden=!config.ribbonsEnabled;
    el("wavesControls").hidden=!config.wavesEnabled;
    el("chladniRanges").hidden=!config.wavesEnabled || Number(config.wavesMode??0)!==1;
    el("lightningControls").hidden=!config.lightningEnabled;
    el("volumeControls").hidden=!config.volume25d;
    el("autoVjControls").hidden=!config.autoVj;
    el("field").textContent=el("experiment").value?"COMPARAISON":config.watermillEnabled?"MOULIN · GI":config.pourEnabled?["COULÉE 2,5D","MARBRURE EBRU","ENCRE TURING","PEINTURE ÉPAISSE"][config.pourMode??0]:config.wavesEnabled?(Number(config.wavesMode??0)===1?"CHLADNI":"ONDES 2D"):config.lightningEnabled?"PLASMA":config.rigidsEnabled?"CORPS RIGIDES":config.ribbonsEnabled?"TISSU VERLET":config.swarm?"ESSAIM 2,5D":config.mpmEnabled?"MLS-MPM":config.physarum?"PHYSARUM":config.rdEnabled?"TURING":drawsScenery(config)?"TABLEAU":config.mode===16&&config.combLava===1?"LAVE":config.mode===10&&config.paperPrint?"CYANOTYPE":["PIGMENT","NÉON","VITESSE","PAPIER","FUMÉE","LIQUIDE","COSINUS","DIVERGENCE","PRESSION","GRILLE","AQUARELLE","COULEUR","SCHLIEREN","LIC","CAUSTIQUES","FERROFLUIDE","COMBUSTION"][config.mode];
    const profile=qualityProfiles[config.quality];
    el("qualityInk").textContent=profile.ink.join(" × ");
    el("qualityPressure").textContent=config.pressureSolver==="multigrid"?(config.retention>0?"1 cycle F":"2 cycles F"):(config.iterations||profile.pressure);
    updateReynolds();
    for(const range of document.querySelectorAll("input[type=range]"))paintRange(range);
  }
  for(const [group,controls] of Object.entries(ranges)){
    for(const [key,name,min,max,step,,unit] of controls){
      const row=document.createElement("div");row.className="range";
      // One compact row: name, slider, value (as in DialKit or Tweakpane).
      const label=document.createElement("label");label.htmlFor=key;label.textContent=name;label.title=name;
      const out=document.createElement("output");out.id=key+"Value";out.htmlFor=key;
      const input=document.createElement("input");
      Object.assign(input,{id:key,type:"range",min,max,step});
      input.oninput=()=>{config[key]=input.valueAsNumber;out.value=formatted(config[key],unit);paintRange(input);updateReynolds();onChange();};
      // On release: rows that come and go under a moving finger would shift the slider.
      input.onchange=()=>{syncRows();save();};
      row.append(label,input,out);el(group).append(row);
    }
  }
  for(let i=0;i<8;i++){
    const input=document.createElement("input");input.type="color";
    input.title="Modifier la couleur "+(i+1);input.setAttribute("aria-label",input.title);
    input.oninput=()=>{
      custom=[...config.colors];custom[i]=input.value;config.palette="custom";
      refreshColors();onChange();
    };
    input.onchange=save;el("swatches").append(input);
  }
  el("palette").onchange=e=>{config.palette=e.target.value;refreshColors();save();};
  for(const key of checks)el(key).onchange=e=>{config[key]=e.target.checked;sync();save();};
  for(const key of Object.keys(selects))el(key).onchange=e=>{config[key]=Number(e.target.value);sync();save();};
  for(const key of Object.keys(stringSelects))el(key).onchange=e=>{
    config[key]=e.target.value;
    if(key==="obstacle"){
      if(config.obstacle==="text")config.obstacleAngle=0;
      else if(config.obstacle==="airfoil" && config.obstacleAngle===0)config.obstacleAngle=12;
    }else if(key==="rdPreset" && rdPresets[config.rdPreset]){
      config.rdFeed=rdPresets[config.rdPreset].feed;
      config.rdKill=rdPresets[config.rdPreset].kill;
    }
    sync();save();
  };
  el("obstacleText").oninput=e=>{config.obstacleText=e.target.value;onChange();};
  el("obstacleText").onchange=save;
  let swarmTextTimer=0;
  el("swarmText").oninput=e=>{
    clearTimeout(swarmTextTimer);
    const val=e.target.value;
    swarmTextTimer=setTimeout(()=>{config.swarmText=val;onChange();},120);
  };
  el("swarmText").onchange=e=>{clearTimeout(swarmTextTimer);config.swarmText=e.target.value;save();};
  for(const button of document.querySelectorAll("[data-tool]")){
    button.onclick=()=>{config.tool=button.dataset.tool;sync();save();};
  }
  el("background").oninput=e=>{config.background=e.target.value;onChange();};el("background").onchange=save;
  el("inkColor").oninput=e=>{config.inkColor=e.target.value;onChange();};el("inkColor").onchange=save;
  function setCount(n){config.particles=Math.trunc(Math.max(0,Math.min(maxGrains,n||0)));sync();save();}

  el("particles").onchange=e=>setCount(e.target.valueAsNumber);
  el("particleSlider").oninput=e=>setCount(e.target.valueAsNumber);
  for(const b of document.querySelectorAll("[data-count]"))b.onclick=()=>setCount(Number(b.dataset.count));
  for(const button of document.querySelectorAll("[data-mode]")){
    button.onclick=()=>{config.mode=Number(button.dataset.mode);sync();save();};
  }
  for(const [key,profile] of Object.entries(qualityProfiles)){
    const button=document.createElement("button");button.dataset.quality=key;
    button.textContent=profile.label;
    const size=document.createElement("span");size.textContent=profile.ink.join(" × ");
    button.append(size);button.onclick=()=>{config.quality=key;qualityManual=true;sync();save();};
    el("profiles").append(button);
  }
  const sectionButtons=[...document.querySelectorAll("[data-section]")];
  for(const button of sectionButtons){
    button.onclick=()=>{
      const section=button.dataset.section;
      highlight("section",section);
      for(const other of sectionButtons) el(other.dataset.section).hidden=other.dataset.section!==section;
      document.querySelector(".panel-scroll").scrollTop=0;
      document.dispatchEvent(new CustomEvent("sillage:section",{detail:{section,panel:button.dataset.panel}}));
    };
  }
  const presetsKey="sillage.atelier.presets.v1";
  const library=read(presetsKey,[]);
  const presets=Array.isArray(library)?library.filter(p=>p && typeof p.name==="string" && p.values):[];
  function listPresets(){
    const select=el("savedPresets");
    select.replaceChildren(new Option(presets.length?"Choisir…":"Aucun préréglage",""));
    presets.forEach((p,i)=>select.add(new Option(p.name,String(i))));
    select.disabled=!presets.length;
    // The gallery shows the same list as "Mes créations".
    document.dispatchEvent(new CustomEvent("sillage:presets"));
  }
  // Writes the whole library or nothing; the caller keeps the old list on failure.
  function writePresets(next){
    try{localStorage.setItem(presetsKey,JSON.stringify(next));return true;}
    catch{
      // Full storage: thumbnails are the first thing to give up.
      try{localStorage.setItem(presetsKey,JSON.stringify(next.map(({thumb,...rest})=>rest)));next.forEach(p=>delete p.thumb);return true;}
      catch{return false;}
    }
  }
  listPresets();
  el("presetName").oninput=e=>{el("savePreset").disabled=!e.target.value.trim();};
  el("savePreset").onclick=async()=>{
    const name=el("presetName").value.trim();
    if(!name)return;
    const previous=presets.findIndex(p=>p.name===name);
    if(previous>=0 && !window.confirm(`Un préréglage s’appelle déjà « ${name} ». Le remplacer ?`))return;
    const preset={name,scene:config.scene,values:snapshot(),...onPreset.composition(),saved:Date.now()};
    const thumb=await apply.thumbnail?.().catch(()=>null);
    if(thumb)preset.thumb=thumb;
    const next=[...presets];
    if(previous<0)next.push(preset);else next[previous]=preset;
    // Nothing changes on screen unless the browser really kept it (private mode, full storage).
    if(!writePresets(next)){window.alert("Préréglage non enregistré : le stockage du navigateur est plein ou désactivé. Vos préréglages existants sont intacts.");return;}
    presets.length=0;presets.push(...next);
    listPresets();el("savedPresets").value=String(presets.indexOf(preset));
    const button=el("savePreset"),label="Enregistrer";button.textContent="Enregistré";setTimeout(()=>{button.textContent=label;},1400);
  };
  function loadPreset(index){
    const preset=presets[index];
    if(!preset)return;
    onPreset.open(preset);
    el("presetName").value=preset.name;el("savePreset").disabled=false;
  }
  function removePreset(index){
    const preset=presets[index];
    if(!preset || !window.confirm(`Supprimer le préréglage « ${preset.name} » ?`))return false;
    const next=presets.filter((_,i)=>i!==index);
    if(!writePresets(next)){window.alert("Suppression impossible : le stockage du navigateur est désactivé.");return false;}
    presets.length=0;presets.push(...next);listPresets();
    return true;
  }
  el("savedPresets").onchange=e=>{
    if(e.target.value==="")return;
    loadPreset(Number(e.target.value));
  };
  sync();
  const apply=overrides=>{
    if(overrides){
      if(Object.hasOwn(overrides,"quality"))qualityManual=true;
      Object.assign(config,overrides);sync();save();
    }else refreshColors();
  };
  apply.snapshot=snapshot;
  apply.rows=syncRows;
  apply.isQualityManual=()=>qualityManual;
  apply.applyRecommendedQuality=key=>{
    if(qualityManual||!Object.hasOwn(qualityProfiles,key)||config.quality===key)return false;
    config.quality=key;sync();save();return true;
  };
  apply.palette=colors=>{custom=[...colors];config.palette="custom";sync();save();};
  apply.presets={list:()=>presets,load:loadPreset,remove:removePreset};
  apply.restore=values=>{restore(values);sync();save();};
  apply.resetDefaults=()=>{
    qualityManual=false;
    Object.assign(config,defaults);custom=[...palettes.mineral];
    try{localStorage.removeItem(storageKey);}catch{}
    sync();save();
  };
  return apply;
}

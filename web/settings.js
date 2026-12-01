import { palettes, scenePalettes, qualityProfiles } from "./solver.js";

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
  bloomRanges:[
    ["bloom","Intensité du halo",0,2,.05,1,"%"],["threshold","Seuil lumineux",0,1.5,.05,.5,"%"],
    ["bloomKnee","Douceur du seuil",0,1,.05,.55,"%"],["bloomRadius","Étendue du halo",0,1,.02,.78,"%"]
  ],
  rayRanges:[
    ["rays","Intensité des rayons",0,2,.05,1,"%"],["rayLength","Longueur",.05,1,.01,.72,"%"],
    ["rayFalloff","Atténuation",0,4,.05,1.25,""],["rayOcclusion","Ombre du pigment",0,3,.05,1,"×"],
    ["sunX","Source · horizontale",0,1,.01,.50,"%"],["sunY","Source · verticale",0,1,.01,.27,"%"]
  ],
  cosineRanges:[["phaseR","Rouge",0,1,.01,.31,"%"],["phaseG","Vert",0,1,.01,.52,"%"],["phaseB","Bleu",0,1,.01,.57,"%"]],
  cellRanges:[["cellDiffusion","Coefficient par pas",.05,.8,.05,.4,""]],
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
  solverRanges:[["retention","Mémoire de pression",0,1,.05,1,"%"]],
  brushRanges:[
    ["radius","Rayon du pinceau",1,12,.5,4,"radius"],
    ["force","Force du geste",0,3,.05,1,"%"],
    ["deposit","Charge d’encre",0,3,.05,1,"%"]
  ]
};

function formatted(value,unit){
  if(unit==="%") return Math.round(value*100)+" %";
  if(unit==="deg") return value+"°";
  if(unit==="radius") return value.toLocaleString("fr-FR")+" %";
  if(unit==="/s") return value.toLocaleString("fr-FR")+" s⁻¹";
  return value.toLocaleString("fr-FR")+unit;
}

export function setupSettings(config,onChange,onPresetScene){
  const defaults={quality:innerWidth<600?"eco":"standard",palette:"scene",auto:true,mode:0,particles:0,particleColor:0,grid:320,iterations:0,projection:true,vectors:false,shading:true,background:"#020308",transparent:false,bloomEnabled:true,raysEnabled:false};
  const specs=Object.values(ranges).flat();
  for(const spec of specs) defaults[spec[0]]=spec[5];
  let custom=[...palettes.mineral];
  function read(key,fallback){
    try{return JSON.parse(localStorage.getItem(key)) ?? fallback;}catch{return fallback;}
  }
  const checks=["auto","projection","vectors","shading","transparent","bloomEnabled","raysEnabled"];
  const selects={grid:[64,128,320,512],iterations:[0,4,12,20,36,60],particleColor:[0,1,2,3]};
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
    if(["scene","custom",...Object.keys(palettes)].includes(saved.palette)) config.palette=saved.palette;
    if([0,1,2,3,4,5,6,7,8].includes(saved.mode)) config.mode=saved.mode;
    for(const key of checks)if(typeof saved[key]==="boolean")config[key]=saved[key];
    for(const [key,allowed] of Object.entries(selects))if(allowed.includes(saved[key]))config[key]=saved[key];
    if(Number.isInteger(saved.particles))config.particles=Math.max(0,Math.min(200000,saved.particles));
    if(/^#[0-9a-f]{6}$/i.test(saved.background))config.background=saved.background;
    if(Array.isArray(saved.custom)&&saved.custom.length===8&&saved.custom.every(c=>/^#[0-9a-f]{6}$/i.test(c))) custom=saved.custom;
  }
  restore(read(storageKey,{}));
  function refreshColors(){
    config.colors=config.palette==="custom"?custom:palettes[config.palette==="scene"?scenePalettes[config.scene]:config.palette];
    el("palette").value=config.palette;
    [...el("swatches").children].forEach((input,i)=>input.value=config.colors[i]);
  }
  function snapshot(){return {...Object.fromEntries(Object.keys(defaults).map(key=>[key,config[key]])),custom:[...custom]};}
  function save(){
    try{localStorage.setItem(storageKey,JSON.stringify(snapshot()));}catch{}
    onChange();
  }
  function highlight(attr,value){
    for(const button of document.querySelectorAll("[data-"+attr+"]")){
      button.setAttribute("aria-pressed",String(button.dataset[attr]===String(value)));
    }
  }
  function sync(){
    refreshColors();
    for(const [key,,,,,,unit] of specs){
      el(key).value=config[key];el(key+"Value").value=formatted(config[key],unit);
    }
    for(const key of checks)el(key).checked=config[key];
    for(const key of Object.keys(selects))el(key).value=config[key];
    el("background").value=config.background;el("particles").value=config.particles;el("particleSlider").value=config.particles;
    highlight("quality",config.quality);
    highlight("mode",config.mode);
    el("filmGroup").hidden=config.mode!==5;
    el("cosineGroup").hidden=config.mode!==6 && el("experiment").value!=="palette";
    el("field").textContent=el("experiment").value?"COMPARAISON":["PIGMENT","NÉON","VITESSE","PAPIER","FUMÉE","LIQUIDE","COSINUS","DIVERGENCE","PRESSION"][config.mode];
    const profile=qualityProfiles[config.quality];
    el("qualityInk").textContent=profile.ink.join(" × ");
    el("qualityPressure").textContent=config.iterations||profile.pressure;
  }
  for(const [group,controls] of Object.entries(ranges)){
    for(const [key,name,min,max,step,,unit] of controls){
      const row=document.createElement("div");row.className="range";
      const label=document.createElement("label");label.htmlFor=key;label.textContent=name;
      const out=document.createElement("output");out.id=key+"Value";out.htmlFor=key;label.append(out);
      const input=document.createElement("input");
      Object.assign(input,{id:key,type:"range",min,max,step});
      input.oninput=()=>{config[key]=input.valueAsNumber;out.value=formatted(config[key],unit);onChange();};
      input.onchange=save;
      row.append(label,input);el(group).append(row);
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
  for(const key of checks)el(key).onchange=e=>{config[key]=e.target.checked;save();};
  for(const key of Object.keys(selects))el(key).onchange=e=>{config[key]=Number(e.target.value);sync();save();};
  el("background").oninput=e=>{config.background=e.target.value;onChange();};el("background").onchange=save;
  function setCount(n){config.particles=Math.trunc(Math.max(0,Math.min(200000,n||0)));sync();save();}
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
    button.append(size);button.onclick=()=>{config.quality=key;sync();save();};
    el("profiles").append(button);
  }
  for(const button of document.querySelectorAll("[data-section]")){
    button.onclick=()=>{
      const section=button.dataset.section;
      highlight("section",section);
      for(const id of ["color","effects","fluid","tracers","quality"]) el(id).hidden=id!==section;
      document.querySelector(".panel-scroll").scrollTop=0;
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
  }
  listPresets();
  el("presetName").oninput=e=>{el("savePreset").disabled=!e.target.value.trim();};
  el("savePreset").onclick=()=>{
    const name=el("presetName").value.trim();
    if(!name)return;
    const preset={name,scene:config.scene,values:snapshot()};
    const previous=presets.findIndex(p=>p.name===name);
    if(previous<0)presets.push(preset);else presets[previous]=preset;
    try{localStorage.setItem(presetsKey,JSON.stringify(presets));}catch{}
    listPresets();el("savedPresets").value=String(presets.indexOf(preset));
  };
  el("savedPresets").onchange=e=>{
    if(e.target.value==="")return;
    const preset=presets[Number(e.target.value)];
    onPresetScene(preset.scene);
    restore(preset.values);el("presetName").value=preset.name;
    el("savePreset").disabled=false;sync();save();
  };
  el("defaults").onclick=()=>{Object.assign(config,defaults);custom=[...palettes.mineral];sync();save();};
  sync();
  const apply=overrides=>{
    if(overrides){Object.assign(config,overrides);sync();save();}
    else refreshColors();
  };
  apply.snapshot=snapshot;
  apply.restore=values=>{restore(values);sync();save();};
  return apply;
}

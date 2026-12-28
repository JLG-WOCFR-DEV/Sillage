// "Cette scène": the settings that matter for what is on screen, next to the image.
// It borrows the groups of the settings panel while it is open (no second copy to keep in step),
// says which settings have no effect here with a way out, and lists the matters that can be added.
import { makeBorrower } from "./borrow.js";
import { showsGlow, showsFluid, showsBrushColour, canShowBrushColour } from "./solver.js";

const el=id=>document.getElementById(id);
// Settings that open a group: the engine's switch, the box it reveals, its name and "turn it off".
const matters=[
  ["swarm","swarmControls","Essaim","l’essaim"],["petalsEnabled","petalsControls","Corps flottants","les corps flottants"],
  ["ribbonsEnabled","ribbonsControls","Tissu et algues","le tissu"],["rigidsEnabled","rigidsControls","Corps rigides","les corps rigides"],
  ["mpmEnabled","mpmControls","Eau, gelée, sable","la matière libre"],["watermillEnabled","watermillControls","Moulin à eau","le moulin à eau"],["pourEnabled","pourControls","Coulée","la coulée"],
  ["wavesEnabled","wavesControls","Ondes","les ondes"],["lightningEnabled","lightningControls","Arcs électriques","les arcs"],
  ["physarum","physarumControls","Physarum","le Physarum"],["rdEnabled","rdControls","Turing","la réaction-diffusion"],
  ["giEnabled","giControls","Éclairage global 2D","l’éclairage global"],["volume25d","volumeControls","Volume 2,5D","le volume 2,5D"]
];
const viewGroups={1:"neonGroup",3:"paperGroup",4:"smokeGroup",5:"filmGroup",6:"cosineGroup",12:"schlierenGroup",13:"licGroup",14:"causticsGroup",15:"ferroGroup",16:"combustionGroup"};

export function makeSceneMenu({config,refreshColors,historyBlocker,openSection,onOpen}){
  const menu=el("sceneSettings"),borrower=makeBorrower(el("sceneGroups"),"« Cette scène »");
  const isOpen=()=>menu.matches(":popover-open");

  const groupOf=id=>el(id).closest("fieldset");
  function wantedGroups(){
    const groups=[];
    if(config.tunnel)groups.push(document.querySelector("#aero fieldset"));
    if(viewGroups[config.mode])groups.push(el(viewGroups[config.mode]));
    for(const [key,box] of matters)if(config[key])groups.push(groupOf(box));
    if(config.mode===10||config.mode===11)groups.push(groupOf("paintRanges"));
    if(config.particles>0)groups.push(groupOf("tracerRanges"));
    // The fluid alone: its movement is what there is to set.
    return groups.length?groups:[groupOf("motionRanges")];
  }
  // What has no effect on this scene, and the button that changes that.
  function blocked(){
    const list=[];
    const covering=matters.find(([key])=>["swarm","pourEnabled","wavesEnabled"].includes(key)&&config[key]);
    if(!showsFluid(config))list.push([`La visualisation du fluide est cachée par ${covering[3]}.`,`Couper ${covering[3]}`,()=>el(covering[0]).click()]);
    // Only when a colour was chosen: with the automatic one there is nothing to miss.
    else if(config.inkCycle===false&&!showsBrushColour(config)&&canShowBrushColour(config))list.push(["La couleur choisie pour le pinceau ne se voit pas dans cette vue.","Passer en Couleur",()=>refreshColors({mode:11})]);
    // Said only when one of them is on. No button: changing the view would lose the scene.
    if((config.bloomEnabled||config.raysEnabled)&&!showsGlow(config))list.push(["Le halo et les rayons sont sans effet dans cette visualisation."]);
    const history=historyBlocker();
    if(history)list.push([`« Reculer d’une image » est ${history}.`]);
    return list;
  }
  function sync(){
    // A group stays while the menu is open, even turned off, so its switch does not run away.
    for(const group of wantedGroups())borrower.take(group);
    const notes=blocked();
    el("sceneBlocked").hidden=!notes.length;
    el("sceneBlockedList").replaceChildren(...notes.map(([text,label,act])=>{
      const row=document.createElement("p");row.className="color-no-effect";row.append(text+" ");
      if(act){const button=document.createElement("button");button.type="button";button.textContent=label;button.onclick=()=>{act();sync();menu.focus();};row.append(button);}
      return row;
    }));
    for(const chip of el("sceneAdd").children)chip.hidden=!!config[chip.dataset.matter]||borrower.has(groupOf(chip.dataset.matter));
  }
  for(const [key,,name] of matters){
    const chip=document.createElement("button");
    chip.type="button";chip.className="chip";chip.dataset.matter=key;chip.textContent="+ "+name;
    chip.onclick=()=>{
      el(key).click();sync();
      groupOf(key).scrollIntoView({block:"nearest"});el(key).focus({preventScroll:true});
    };
    el("sceneAdd").append(chip);
  }
  el("sceneAll").onclick=()=>{
    const section=borrower.homeOf(borrower.first())?.closest("section").id??"color";
    menu.hidePopover();openSection(section);
  };
  // Filled before it opens, so that it is placed at its real size.
  menu.addEventListener("beforetoggle",e=>{if(e.newState==="open"){onOpen();sync();}});
  menu.addEventListener("toggle",e=>{if(e.newState==="closed")borrower.giveBack();});
  return {refresh(){if(isOpen())sync();}};
}

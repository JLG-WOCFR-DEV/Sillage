// The small menu beside a thing picked on the canvas: the light, the model of the wind tunnel, a wall,
// or bodies that live on the graphics card (petals, buoys, cloth). Placed elements have their own menu.
import { makeBorrower } from "./borrow.js";

const el=id=>document.getElementById(id);
const petals=["Ces pétales","Ces confettis","Ces feuilles","Ces flocons"];
const rigids=["Cette éolienne","Ces bouées","Cette girouette"];
const cloths=["Ce drapeau","Ces rubans","Ces algues"];

// The nodes that make one setting: a slider row, a switch, or a list with its label.
function partsOf(id){
  const input=el(id),row=input.closest(".range,label.switch");
  return row?[row]:[document.querySelector(`label[for="${id}"]`),input];
}

// actions: what a button does outside this menu. place(menu,type) puts it beside its object.
export function makeObjectMenu({config,modelName,place,actions}){
  const menu=el("objectMenu"),borrower=makeBorrower(el("omRows"),"un objet de la toile");
  let shown="";

  function describe(type){
    const off=key=>["Retirer","trash",()=>el(key).click(),true];
    const home=(x,y)=>config[x]===null&&config[y]===null?[]:[["Position d’origine","center",()=>actions.center(x,y)]];
    switch(type){
      case "sun": return {title:"Cette lumière",icon:"sun",rows:[
        ...(config.swarm?["swarmShadow"]:config.mode===4?["smokeShadow","smokeDensity","smokeTint"]:[]),
        ...(config.swarm?[]:["raysEnabled",...(config.raysEnabled?["rays","rayLength"]:[])])],
        buttons:[["Position d’origine","center",actions.centerLight]]};
      case "model": return {title:modelName(),icon:"wind",rows:["obstacleSize","obstacleAngle","obstacleShader"],
        buttons:[["Position d’origine","center",actions.centerModel],["Changer de maquette","sliders",actions.moreModels],["Retirer","trash",actions.removeModel,true]]};
      case "wall": return {title:"Ces murs",icon:"wall",rows:["wallPhysics","wallTexture"],buttons:[["Effacer les murs","trash",actions.clearWalls,true]]};
      case "petalsEnabled": return {title:petals[config.petalShape]??petals[0],icon:"dots",rows:["petalShape","petalCount","petalSize","petalSpin"],buttons:[off(type)]};
      case "rigidsEnabled": return {title:rigids[config.rigidsMode]??rigids[0],icon:"fluid",rows:["rigidsMode","rigidsSize","rigidsCoupling"],buttons:[...home("rigidsX","rigidsY"),off(type)]};
      case "ribbonsEnabled": return {title:cloths[config.ribbonsMode]??cloths[0],icon:"wave",rows:["ribbonsMode","ribbonsStiffness","ribbonsDrag"],buttons:[...home("ribbonsX","ribbonsY"),off(type)]};
    }
    return null;
  }
  function hide(){
    if(menu.hidden)return;
    const inside=menu.contains(document.activeElement);
    borrower.giveBack();menu.hidden=true;shown="";
    if(inside)actions.leave();
  }
  function show(type){
    const what=describe(type);
    if(!what){hide();return;}
    el("omTitle").textContent=what.title;el("omIcon").setAttribute("href","#i-"+what.icon);
    // Rows change with the settings themselves (rays on, for instance): only then are they moved again.
    const wanted=[type,...what.rows,...what.buttons.map(b=>b[0])].join();
    if(wanted!==shown){
      const focused=menu.contains(document.activeElement)?document.activeElement:null;
      borrower.giveBack();shown=wanted;
      for(const id of what.rows)for(const node of partsOf(id))borrower.take(node);
      el("omActions").replaceChildren(...what.buttons.map(([label,icon,act,danger])=>{
        const button=document.createElement("button");
        button.type="button";button.className="chip"+(danger?" danger":"");button.title=label;button.setAttribute("aria-label",label);
        button.innerHTML=`<svg class="icon" aria-hidden="true"><use href="#i-${icon}"/></svg>`;
        button.onclick=act;return button;
      }));
      if(focused&&menu.contains(focused))focused.focus({preventScroll:true});
    }
    menu.hidden=false;place(menu,type);
  }
  el("omClose").onclick=()=>actions.close();
  return {show,hide};
}

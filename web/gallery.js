// The presets gallery: cards by category, search, favourites, recents, the
// user's own presets, and the directed variations (C2) shown above them.
// app.js applies a scene or a look; this module only asks for it.
import { looks, lookCategories, touchLooks } from "./experiments.js";
import { generateVariations, sceneTrialKeys } from "./contracts.js";

const el=id=>document.getElementById(id);

// refreshColors applies settings and holds the saved presets; commitEdit marks
// an undo step; onChange asks for a new frame; trials draws the pictures of the variations.
// creation() is the name of the user's preset on screen, or null.
export function makeGallery({config,refreshColors,commitEdit,trials,creation,onChange}){
  const scenes=el("scenes");
  // The gallery is a manual popover (it stays open while scenes are tried), so
  // Escape is handled here; focus goes back to the button that opened it.
  let opener=null;
  for(const id of ["presetButton","sceneButton"])el(id).addEventListener("click",()=>{opener=el(id);});
  function close(){
    if(!scenes.matches(":popover-open"))return false;
    const openers=[el("presetButton"),el("sceneButton")];
    const inside=scenes.contains(document.activeElement)||openers.includes(document.activeElement);
    scenes.hidePopover();
    if(inside)(openers.includes(opener)?opener:openers[0]).focus();
    return true;
  }
  el("closeScenes").onclick=()=>close();
  const lookCards=[];
  const lookCategoryByKey=new Map();
  const assignedLooks=new Set();
  const resolvedCategories=lookCategories.map(cat=>{
    const keys=cat.keys.filter(k=>Object.hasOwn(looks,k));
    for(const k of keys){assignedLooks.add(k);lookCategoryByKey.set(k,cat.id);}
    return {...cat,keys};
  });
  const extraLooks=Object.keys(looks).filter(k=>!assignedLooks.has(k));
  if(extraLooks.length){
    const target=resolvedCategories[0];
    for(const k of extraLooks){target.keys.push(k);lookCategoryByKey.set(k,target.id);}
  }
  // The four base scenes sit in the same filtered grid, as their own category.
  const sceneCount=scenes.querySelectorAll("[data-scene]").length;
  const totalLooks=sceneCount+resolvedCategories.reduce((sum,cat)=>sum+cat.keys.length,0);
  let activeLookCategory="all";
  try{
    const savedCat=localStorage.getItem("sillage.presetCat.v1");
    if(["all","scenes","mine","favorites","recents"].includes(savedCat) || resolvedCategories.some(c=>c.id===savedCat))activeLookCategory=savedCat;
  }catch{}
  const lookTabsEl=el("lookTabs"), lookGridEl=el("lookGrid"), lookCountEl=el("lookCount");
  // "Mes créations": the presets saved on this device, first in the gallery.
  const mineSection=document.createElement("section");
  mineSection.className="gallery-cat";mineSection.dataset.cat="mine";
  mineSection.innerHTML=`<div class="gallery-cat-head"><h4>Mes créations</h4><small>0</small></div><div class="gallery-grid"></div>`;
  lookGridEl.prepend(mineSection);
  const catSections=[...lookGridEl.querySelectorAll(".gallery-cat")];
  for(const cat of resolvedCategories){
    const sec=document.createElement("section");
    sec.className="gallery-cat";sec.dataset.cat=cat.id;
    sec.innerHTML=`<div class="gallery-cat-head"><h4>${cat.label}</h4><small>${cat.keys.length}</small><p>${cat.note}</p></div>`;
    const grid=document.createElement("div");grid.className="gallery-grid";
    for(const key of cat.keys){
      const item=looks[key];
      const card=document.createElement("button");
      card.dataset.look=key;card.dataset.cat=cat.id;card.setAttribute("aria-pressed","false");
      card.innerHTML=`<img src="presets/${key}.webp" alt="" loading="lazy"><span>${item.name}<small>${item.blurb??""}</small></span>${touchLooks.has(key)?'<em class="touch-tag">Au toucher</em>':""}`;
      card.onclick=()=>{el("looks").value=key;el("looks").dispatchEvent(new Event("change"));};
      grid.append(card);lookCards.push(card);
    }
    sec.append(grid);lookGridEl.append(sec);catSections.push(sec);
  }
  // Favourites and recently opened presets, kept on this device.
  const fold=text=>String(text??"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase();
  const readList=key=>{try{const v=JSON.parse(localStorage.getItem(key));return Array.isArray(v)?v:[];}catch{return [];}};
  const writeList=(key,list)=>{try{localStorage.setItem(key,JSON.stringify(list));}catch{}};
  const favorites=new Set(readList("sillage.favorites.v1"));
  let recents=readList("sillage.recents.v1");
  const cardId=card=>card.dataset.look?"look:"+card.dataset.look:card.dataset.preset?"preset:"+card.dataset.name:"scene:"+card.dataset.scene;
  // Every card gets a wrapper holding a favourite star beside it (a button cannot nest a button).
  const galleryCards=[...lookGridEl.querySelectorAll("[data-look],[data-scene]")];
  for(const card of galleryCards){
    const wrap=document.createElement("div");wrap.className="gallery-card";
    card.replaceWith(wrap);wrap.append(card);
    card.dataset.search=fold(card.textContent);
    const star=document.createElement("button");
    star.type="button";star.className="fav";
    const name=card.querySelector("span")?.firstChild?.textContent?.trim()||card.dataset.name||"";
    const sync=()=>{const on=favorites.has(cardId(card));star.setAttribute("aria-pressed",String(on));star.title=on?"Retirer des favoris":"Ajouter aux favoris";star.setAttribute("aria-label",(on?"Retirer des favoris : ":"Ajouter aux favoris : ")+name);star.textContent=on?"★":"☆";};
    star.onclick=e=>{e.stopPropagation();const id=cardId(card);favorites.has(id)?favorites.delete(id):favorites.add(id);writeList("sillage.favorites.v1",[...favorites]);sync();applyLookCategory(activeLookCategory);};
    sync();wrap.append(star);
  }
  // The user's own presets come first; each card can be deleted.
  function renderMine(){
    const list=refreshColors.presets.list();
    const grid=mineSection.querySelector(".gallery-grid");
    grid.replaceChildren();
    list.forEach((preset,index)=>{
      const wrap=document.createElement("div");wrap.className="gallery-card";
      const card=document.createElement("button");card.type="button";card.dataset.preset=String(index);card.dataset.name=preset.name;
      const when=preset.saved?new Date(preset.saved).toLocaleDateString("fr-FR",{day:"numeric",month:"short"}):"";
      card.innerHTML=`<img alt="" ${preset.thumb?"":"class=\"no-thumb\""}><span></span>`;
      if(preset.thumb)card.querySelector("img").src=preset.thumb;
      const label=card.querySelector("span");label.textContent=preset.name;
      const small=document.createElement("small");small.textContent=["Ma création",when].filter(Boolean).join(" · ");label.append(small);
      card.dataset.search=fold(preset.name+" ma creation mes creations");
      card.onclick=()=>refreshColors.presets.load(index);
      const del=document.createElement("button");del.type="button";del.className="fav del";del.textContent="×";
      del.title="Supprimer ce préréglage";del.setAttribute("aria-label","Supprimer le préréglage : "+preset.name);
      del.onclick=e=>{e.stopPropagation();if(refreshColors.presets.remove(index))(lookGridEl.querySelector("[data-preset]")??searchInput).focus();};
      wrap.append(card,del);grid.append(wrap);
    });
    mineSection.querySelector(".gallery-cat-head small").textContent=list.length;
  }
  const searchInput=el("lookSearch");
  let searchText="";
  try{searchText=sessionStorage.getItem("sillage.presetSearch.v1")??"";}catch{}
  searchInput.value=searchText;
  // Two groups: the views (what I opened, kept or made), then the families of presets.
  const tabGroups=[
    ["Mes vues",[{id:"all",label:"Tout",count:totalLooks},{id:"favorites",label:"★ Favoris"},{id:"recents",label:"Récents"},{id:"mine",label:"Mes créations"}]],
    ["Familles",[{id:"scenes",label:"Scènes de base",count:sceneCount},...resolvedCategories.map(c=>({id:c.id,label:c.label,count:c.keys.length}))]]
  ];
  const catTabs=[];
  function applyLookCategory(catId){
    activeLookCategory=catId;
    try{localStorage.setItem("sillage.presetCat.v1",catId);}catch{}
    for(const tab of catTabs)tab.setAttribute("aria-selected",String(tab.dataset.cat===catId));
    const query=fold(searchText).trim().split(/\s+/).filter(Boolean);
    const recentSet=new Set(recents);
    let shown=0;
    for(const sec of catSections){
      let visibleInSection=0;
      for(const card of sec.querySelectorAll("[data-look],[data-scene],[data-preset]")){
        const id=cardId(card);
        const ok=(catId==="all"||catId==="favorites"||catId==="recents"||sec.dataset.cat===catId)
          &&(catId!=="favorites"||favorites.has(id))&&(catId!=="recents"||recentSet.has(id))
          &&query.every(word=>card.dataset.search.includes(word));
        card.parentElement.hidden=!ok;
        if(ok)visibleInSection++;
      }
      sec.hidden=!visibleInSection;
      shown+=visibleInSection;
    }
    const mineCount=refreshColors.presets.list().length;
    // In "Mes créations", the field that saves the scene comes first and is open.
    const mine=catId==="mine";
    el("userPresets").classList.toggle("first",mine);if(mine)el("userPresets").open=true;
    // A deleted creation leaves its name in the list of recents.
    const known=new Set([...lookGridEl.querySelectorAll("[data-look],[data-scene],[data-preset]")].map(cardId));
    for(const tab of catTabs)if(["favorites","recents","mine"].includes(tab.dataset.cat)){
      const n=tab.dataset.cat==="favorites"?favorites.size:tab.dataset.cat==="recents"?recents.filter(id=>known.has(id)).length:mineCount;tab.querySelector("small").textContent=n;
    }
    const total=totalLooks+mineCount;
    if(lookCountEl)lookCountEl.textContent=shown===total?`${total}`:`${shown} / ${total}`;
    const empty=el("lookEmpty");
    empty.hidden=shown>0;el("lookClearFilter").hidden=!query.length;
    if(!shown)el("lookEmptyText").textContent=catId==="favorites"&&!query.length?"Aucun favori pour l’instant : touchez ☆ sur une vignette.":catId==="recents"&&!query.length?"Aucune scène ouverte récemment.":catId==="mine"&&!query.length?"Aucune création pour l’instant : donnez un nom à votre scène ci-dessus, puis « Enregistrer ».":"Aucun préréglage ne correspond.";
  }
  // A search looks everywhere, whatever the open tab; the tab comes back with an empty field.
  let tabBeforeSearch=null;
  for(const [title,tabs] of tabGroups){
    const heading=document.createElement("span");heading.className="gallery-tabs-title";heading.setAttribute("role","presentation");heading.textContent=title;
    lookTabsEl.append(heading);
    for(const t of tabs){
      const tab=document.createElement("button");
      tab.type="button";tab.role="tab";tab.dataset.cat=t.id;tab.setAttribute("aria-selected",String(t.id===activeLookCategory));
      tab.innerHTML=`<span>${t.label}</span><small>${t.count??0}</small>`;
      tab.onclick=()=>{
        tabBeforeSearch=null;applyLookCategory(t.id);
        // Another family starts from its first card, not from the middle of the previous one.
        scenes.scrollTop=Math.min(scenes.scrollTop,el("lookSearch").closest(".gallery-search").offsetTop);
        tab.scrollIntoView({block:"nearest",inline:"nearest"});
      };
      lookTabsEl.append(tab);catTabs.push(tab);
    }
  }
  searchInput.oninput=()=>{
    const searched=!!searchText.trim(),searches=!!searchInput.value.trim();
    searchText=searchInput.value;try{sessionStorage.setItem("sillage.presetSearch.v1",searchText);}catch{}
    if(searches&&!searched&&activeLookCategory!=="all"){tabBeforeSearch=activeLookCategory;applyLookCategory("all");}
    else if(!searches&&tabBeforeSearch){applyLookCategory(tabBeforeSearch);tabBeforeSearch=null;}
    else applyLookCategory(activeLookCategory);
  };
  searchInput.onkeydown=e=>{if(e.key!=="Escape")return;e.preventDefault();e.stopPropagation();if(searchInput.value){searchInput.value="";searchInput.oninput();}else close();};
  el("lookClearFilter").onclick=()=>{searchInput.value="";searchText="";try{sessionStorage.removeItem("sillage.presetSearch.v1");}catch{}tabBeforeSearch=null;applyLookCategory("all");searchInput.focus();};
  // The gallery reopens where it was left: same filter, same scroll position.
  let galleryScroll=0;
  scenes.addEventListener("scroll",()=>{galleryScroll=scenes.scrollTop;},{passive:true});
  scenes.addEventListener("toggle",e=>{if(e.newState==="open")requestAnimationFrame(()=>{scenes.scrollTop=galleryScroll;});});
  renderMine();
  applyLookCategory(activeLookCategory);
  document.addEventListener("sillage:presets",()=>{renderMine();applyLookCategory(activeLookCategory);sync();});
  let lastRecent=null;
  function remember(id){recents=[id,...recents.filter(other=>other!==id)].slice(0,12);writeList("sillage.recents.v1",recents);}
  function sync(){
    const look=el("looks").value;
    const mine=creation();
    const activeCat=mine?"mine":look?lookCategoryByKey.get(look)||"":(scenes.querySelector('[data-scene][aria-pressed="true"]')?"scenes":"");
    for(const card of lookCards)card.setAttribute("aria-pressed",String(!mine&&card.dataset.look===look));
    for(const card of mineSection.querySelectorAll("[data-preset]"))card.setAttribute("aria-pressed",String(card.dataset.name===mine));
    if(mine)for(const card of scenes.querySelectorAll("[data-scene]"))card.setAttribute("aria-pressed","false");
    for(const tab of catTabs)tab.classList.toggle("has-active",tab.dataset.cat!=="all" && tab.dataset.cat===activeCat);
    const current=mine?"preset:"+mine:look?"look:"+look:scenes.querySelector('[data-scene][aria-pressed="true"]')?"scene:"+scenes.querySelector('[data-scene][aria-pressed="true"]').dataset.scene:null;
    if(current&&current!==lastRecent){
      lastRecent=current;remember(current);
      if(activeLookCategory==="recents"||activeLookCategory==="all")applyLookCategory(activeLookCategory);
    }
  }

  // C2 · Directed Variations (A Color, B Light, C Motion) with lockable groups and 1-step Ctrl+Z undo.
  // The three trials start from the same scene: choosing one replaces the previous one, and
  // choosing it again returns to the scene as it was.
  let variationSeed=1,variationBase={},variationActive=null,variationList=[];
  function lockedVariationKeys(){
    const keys=[];
    if(el("lockVarColor")?.checked)keys.push("palette","phase","saturation","smokeTint","mpmBifluidTheme");
    if(el("lockVarLight")?.checked)keys.push("sunX","sunY","exposure","bloom","smokeShadow","smokeDensity",...sceneTrialKeys(config,"light"));
    if(el("lockVarMotion")?.checked)keys.push("curl","drag","symmetry",...sceneTrialKeys(config,"motion"));
    return keys;
  }
  function pressVariations(){
    for(const card of el("variationsGrid").children)card.setAttribute("aria-pressed",String(card.dataset.variation===variationActive));
  }
  // After an undo or a redo: the card on screen is the one whose values are all there. Neither a trial nor
  // the scene they start from: the trials are drawn again from what is on screen.
  function syncVariations(){
    if(el("variationsPanel").hidden)return;
    const shows=values=>Object.entries(values).every(([key,value])=>config[key]===value);
    const active=variationList.find(item=>Object.keys(item.patch).length&&shows({...variationBase,...item.patch}));
    if(!active&&!shows(variationBase)){renderVariations();return;}
    variationActive=active?.id??null;pressVariations();
  }
  function renderVariations(){
    const grid=el("variationsGrid");
    if(!grid)return;
    const list=variationList=generateVariations(config,variationSeed,lockedVariationKeys());
    variationActive=null;
    variationBase=Object.fromEntries(list.flatMap(item=>Object.keys(item.patch)).map(key=>[key,config[key]]));
    grid.replaceChildren(...list.map(item=>{
      const btn=document.createElement("button");
      btn.type="button";btn.className="var-card";btn.dataset.variation=item.id;
      btn.innerHTML=`<span class="var-shot"><img alt="" hidden><em></em></span><strong>${item.label}</strong><small>${item.summary}</small>`;
      btn.title=item.blurb;btn.setAttribute("aria-pressed","false");
      btn.disabled=!Object.keys(item.patch).length;
      btn.onclick=()=>{
        if(!Object.keys(item.patch).length)return;
        commitEdit(true);
        variationActive=variationActive===item.id?null:item.id;
        refreshColors({...variationBase,...(variationActive?item.patch:{})});commitEdit(true);onChange();
        pressVariations();
      };
      return btn;
    }));
    if(!scenes.matches(":popover-open"))return;
    // The motion changes with time: its picture is the scene two seconds later.
    trials.ask(list.filter(item=>Object.keys(item.patch).length).map(item=>{
      const moves=item.id==="C",shot=grid.querySelector(`[data-variation=${item.id}] .var-shot`);
      shot.lastChild.textContent="…";
      return {values:{...variationBase,...item.patch},moves,done(image,reason){
        if(image)Object.assign(shot.firstChild,{src:image,hidden:false});
        shot.lastChild.textContent=!image?`Aperçu ${reason}. Ouvrez l’essai pour voir.`:moves?"dans 2 s":"";
      }};
    }));
  }
  el("variationsToggle").onclick=()=>{
    const panel=el("variationsPanel");
    const open=panel.hidden;
    panel.hidden=!open;
    el("variationsToggle").setAttribute("aria-expanded",String(open));
    if(open)renderVariations();else trials.ask([]);
  };
  // Closed, the gallery draws nothing; reopened, the trials start from the scene as it is now.
  scenes.addEventListener("toggle",e=>{
    if(el("variationsPanel").hidden)return;
    if(e.newState!=="open")trials.ask([]);
    else if(!variationActive)renderVariations();
  });
  el("variationsRoll").onclick=()=>{variationSeed=(variationSeed+1)&0x7fffffff;renderVariations();};
  for(const id of ["lockVarColor","lockVarLight","lockVarMotion"])el(id).onchange=renderVariations;
  // Another look is on screen: the open trials start again from it.
  function refreshVariations(){if(!el("variationsPanel").hidden)renderVariations();}

  // Chrome compiles its own shaders the first time it draws these rounded pictures and shadows, and shows no
  // new image meanwhile (0.14 s). Drawn once unseen while the studio loads, the gallery then opens at once.
  // Only the four scenes are drawn: the other pictures still load when someone looks at them.
  async function warmUp(){
    const pictures=[...scenes.querySelectorAll("[data-scene] img")];
    await Promise.all(pictures.map(img=>img.decode().catch(()=>{})));
    if(document.querySelector(":popover-open"))return; // a menu opened meanwhile must stay
    scenes.classList.add("unseen");scenes.inert=true;scenes.showPopover();
    for(let i=0;i<3;i++)await new Promise(resolve=>requestAnimationFrame(resolve));
    scenes.hidePopover();scenes.classList.remove("unseen");scenes.inert=false;
  }

  return {close,sync,refreshVariations,syncVariations,warmUp};
}

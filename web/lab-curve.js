// The Lab's live curve (C5): the same measurement on both views, over the last twenty seconds of the scene.
const el=id=>document.getElementById(id);
const span=20;        // seconds of the scene on the graph
const every=250;      // ms between two measurements: each one reads both velocity fields back
const colors=["#8fe3ff","#f0b46c"];
const measures={energy:["aEnergy","bEnergy"],divergence:["aDiv","bDiv"]};
// These comparisons are about pressure: what it leaves behind says more than the speed.
const aboutPressure=item=>["pressureSolver","iterations"].includes(item.param)
  ||["projection","pressureSolver","retention"].some(key=>item.left[key]!==item.right[key]);

const number=v=>v.toLocaleString("fr-FR",{maximumSignificantDigits:3});
// B compared with A: a percentage, or a factor once that reads better.
export function compare(a,b){
  if(!(a>0)||!(b>=0))return "—";
  const ratio=b/a;
  if(ratio>=4)return "× "+number(ratio);
  if(ratio>0&&ratio<=.25)return "÷ "+number(1/ratio);
  const percent=Math.round((ratio-1)*100);
  return (percent>0?"+":"")+percent+" %";
}

// measure() resolves to one row {t,aEnergy,bEnergy,aDiv,bDiv}; ready() tells whether both views exist.
export function makeLabCurve({measure,ready}){
  const panel=el("labCurve"),button=el("labCurveButton"),choice=el("labCurveMeasure"),canvas=el("labCurveGraph"),g=canvas.getContext("2d");
  let rows=[],item=null,shown=false,busy=false,asked=0;
  function render(){
    const last=rows.at(-1),keys=measures[choice.value];
    const value=key=>Number.isFinite(last?.[key])?number(last[key]):"…";
    el("labCurveA").textContent=value(keys[0]);el("labCurveB").textContent=value(keys[1]);
    el("labCurveGap").textContent=last?compare(last[keys[0]],last[keys[1]]):"…";
    const w=canvas.width=Math.round(canvas.clientWidth*devicePixelRatio),h=canvas.height=Math.round(canvas.clientHeight*devicePixelRatio),px=devicePixelRatio;
    const peak=Math.max(0,...rows.flatMap(row=>keys.map(key=>row[key]??0)));
    el("labCurveNote").textContent=rows.length>3&&!peak?"Rien ne bouge encore : dessinez dans une des vues.":`${span} dernières secondes · unité de simulation`;
    g.strokeStyle="#ffffff26";g.lineWidth=px;g.beginPath();g.moveTo(0,h-px);g.lineTo(w,h-px);g.stroke();
    if(rows.length<2||!peak)return;
    keys.forEach((key,i)=>{
      g.strokeStyle=colors[i];g.lineWidth=(i?1.5:2.5)*px;g.beginPath();
      rows.forEach((row,n)=>{const x=w-(last.t-row.t)/span*w,y=h-px-(row[key]??0)/peak*(h-5*px);n?g.lineTo(x,y):g.moveTo(x,y);});
      g.stroke();
    });
  }
  function sync(){
    // Diffusion between still cells: the speed of the fluid plays no part in it.
    button.hidden=!item||!!item.left.inkSize&&item.left.mode===9;
    const open=shown&&!button.hidden;
    button.setAttribute("aria-pressed",String(open));
    panel.hidden=!open;if(open)render();
  }
  button.onclick=()=>{shown=!shown;rows=[];sync();};
  choice.onchange=render;
  return {
    // Another comparison, or null when the Lab closes.
    follow(next){
      item=next;rows=[];
      if(next){choice.value=aboutPressure(next)?"divergence":"energy";el("labCurveNameA").textContent=next.a;el("labCurveNameB").textContent=next.b;}
      sync();
    },
    // What is on the graph, for the CSV: empty while it is closed.
    get rows(){return panel.hidden?[]:rows;},
    tick(now,clock){
      if(panel.hidden||busy||now-asked<every||clock===rows.at(-1)?.t||!ready())return;
      if(clock<rows.at(-1)?.t)rows=[];
      const list=rows;asked=now;busy=true;
      measure().then(row=>{
        if(list!==rows||panel.hidden)return;
        rows.push(row);
        while(rows[0].t<row.t-span)rows.shift();
        render();
      }).catch(()=>{}).finally(()=>{busy=false;});
    }
  };
}

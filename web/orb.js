// The glossy ball of "Bille d'encre", painted into exported images. On screen it is an element of the page
// (.orb in style.css): this is the same drawing, so a change to one goes with the other.
// x, y: centre; d: diameter; k: pixels of the image for one pixel of the page.
export function drawOrb(ctx,x,y,d,k){
  const r=d/2,disc=()=>{ctx.beginPath();ctx.arc(x,y,r,0,7);};
  const shade=(fx,fy,stops)=>{
    const cx=x-r+fx*d,cy=y-r+fy*d,reach=Math.hypot(Math.max(fx,1-fx),Math.max(fy,1-fy))*d;
    const paint=ctx.createRadialGradient(cx,cy,0,cx,cy,reach);
    for(const [at,colour] of stops)paint.addColorStop(at,colour);
    ctx.fillStyle=paint;disc();ctx.fill();
  };
  const shadow=(dx,dy,blur,colour)=>{ctx.shadowOffsetX=dx*k;ctx.shadowOffsetY=dy*k;ctx.shadowBlur=blur*k;ctx.shadowColor=colour;};
  ctx.save();
  // Drop shadow, halo and ring, outside the disc.
  ctx.fillStyle="#05070d";
  shadow(0,10,26,"#000c");disc();ctx.fill();
  shadow(0,0,18,"#6fd0ff40");disc();ctx.fill();
  shadow(0,0,0,"transparent");
  ctx.strokeStyle="#7fd8ff66";ctx.lineWidth=1.5*k;ctx.beginPath();ctx.arc(x,y,r+.75*k,0,7);ctx.stroke();
  shade(.38,.32,[[0,"#8ea4cc"],[.28,"#3a4a70"],[.62,"#141b30"],[1,"#05070d"]]);
  shade(.66,.3,[[0,"#fff7e0"],[.035,"#fff7e0"],[.05,"#ffd9a0"],[.09,"#ffd9a000"]]);
  // Inner shadows: what surrounds the disc casts them inwards.
  disc();ctx.clip();ctx.fillStyle="#000";
  for(const inner of [[3,4,10,"#b8ccf033"],[0,-6,14,"#000d"]]){
    shadow(...inner);
    ctx.beginPath();ctx.rect(x-2*d,y-2*d,4*d,4*d);ctx.arc(x,y,r,0,7);ctx.fill("evenodd");
  }
  ctx.restore();
}

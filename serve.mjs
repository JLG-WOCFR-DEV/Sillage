import {createServer} from "node:http";
import {readFile} from "node:fs/promises";
const files = new Map([
  ["/",["index.html","text/html"]],["/output",["output.html","text/html"]],["/output.html",["output.html","text/html"]],
  ["/style.css",["style.css","text/css"]],
  // The workbench (web/etabli): a second page with its own modules; it shares radiance.js.
  ["/etabli",["etabli.html","text/html"]],["/etabli.html",["etabli.html","text/html"]],["/etabli/style.css",["etabli/style.css","text/css"]],
  ...["app","world","water","shapes","materials","scenes","render","image","labels","chains","heat","optics","surface","burning","cells","melt","breaking","embers","oilfire","powder","pressure","air","electric","file","shot","magnet","smoke","soft","softfire","softmelt","form","blade","sponge","sand","wind","sounds","rapier"].map(name=>["/etabli/"+name+".js",["etabli/"+name+".js","text/javascript"]]),
  ["/settings.js",["settings.js","text/javascript"]],["/app.js",["app.js","text/javascript"]],["/solver.js",["solver.js","text/javascript"]],
  ...["experiments.js","contracts.js","engines.js","gallery.js","timeline.js","scene-menu.js","object-menu.js","borrow.js","mp4.js","webm.js","orb.js","export-menu.js","output-link.js","relay.js","trials.js","lab-curve.js","project-io.js","particles.js","foam.js","bomb.js","inkdrop.js","lava.js","sumi.js","glass.js","frost.js","fireworks.js","jellies.js","icefield.js","lanterns.js","swarm.js","swarm-shapes.js","obstacles.js","pressure.js","strokes.js","studio.js","effects.js","bridge.js","camera-hud.js","reaction-diffusion.js","physarum.js","mpm.js","petals.js","pour.js","rigids.js","ribbons.js","waves.js","lightning.js","aurora.js","satin.js","nematic.js","caustics.js","radiance.js","watermill.js","autovj.js","output.js","loop-export.js","gif-encoder.js"].map(name=>["/"+name,[name,"text/javascript"]]),
  ["/fluid.wgsl",["fluid.wgsl","text/plain"]],
  ...["confluence","polaire","incandescence"].map(name=>["/"+name+".webp",[name+".webp","image/webp"]]),
  ["/soufflerie.png",["soufflerie.png","image/png"]]
]);
// The relay (web/relay.js): what one page of Sillage posts, one message a line, goes to the others.
// Only for this server's own pages: another site open in the browser can neither listen nor speak.
const listeners=new Set(),relayLimit=8<<20;
async function relay(req,res){
  if(req.headers["sec-fetch-site"]!=="same-origin" || !/^(127\.0\.0\.1|localhost)(:|$)/.test(req.headers.host??"")){res.writeHead(403);res.end();return;}
  if(req.method==="POST"){
    let body="",size=0;
    try{
      req.setEncoding("utf8");
      for await(const part of req){size+=part.length;if(size>relayLimit){res.writeHead(413);res.end();return;}body+=part;}
    }catch{return;}
    const text=body.split(/[\r\n]+/).filter(Boolean).map(line=>"data: "+line+"\n\n").join("");
    // A page that no longer reads is dropped; its EventSource comes back when it wakes up.
    for(const out of listeners)if(out.writableLength>relayLimit)out.destroy();else out.write(text);
    res.writeHead(204);res.end();return;
  }
  res.writeHead(200,{"Content-Type":"text/event-stream","Cache-Control":"no-store"});res.write("retry: 1000\n\n");
  listeners.add(res);res.on("close",()=>listeners.delete(res));
}
const server=createServer(async(req,res)=>{
  const path=req.url.split("?")[0];
  if(path==="/health"){res.writeHead(200,{"Content-Type":"text/plain"});res.end("sillage-webgpu-v1");return;}
  if(path==="/relay"){await relay(req,res);return;}
  // Preset thumbnails: web/presets/<lowercase name>.webp, nothing else.
  const preset=/^\/presets\/([a-z0-9]+)\.webp$/.exec(path);
  if(!files.has(path) && !preset){res.writeHead(404);res.end();return;}
  const [file,type]=preset?["presets/"+preset[1]+".webp","image/webp"]:files.get(path);
  try{
    const body=await readFile(new URL("./web/"+file,import.meta.url));
    res.writeHead(200,{"Content-Type":type.startsWith("text/")?type+"; charset=utf-8":type,"Cache-Control":"no-store"});res.end(body);
  }catch{res.writeHead(500);res.end("Lecture impossible");}
});
server.on("error",err=>{console.error(err.message);process.exit(1);});
const port=Number(process.env.PORT)||8731;
server.listen(port,"127.0.0.1",()=>console.log(`Sillage · http://127.0.0.1:${port}/`));


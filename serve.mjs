import {createServer} from "node:http";
import {readFile} from "node:fs/promises";
const files = new Map([
  ["/",["index.html","text/html"]],["/output",["output.html","text/html"]],["/output.html",["output.html","text/html"]],
  ["/style.css",["style.css","text/css"]],
  ["/settings.js",["settings.js","text/javascript"]],["/app.js",["app.js","text/javascript"]],["/solver.js",["solver.js","text/javascript"]],
  ...["experiments.js","contracts.js","engines.js","gallery.js","timeline.js","scene-menu.js","object-menu.js","borrow.js","mp4.js","webm.js","orb.js","export-menu.js","output-link.js","project-io.js","particles.js","swarm.js","swarm-shapes.js","obstacles.js","pressure.js","strokes.js","studio.js","bridge.js","camera-hud.js","reaction-diffusion.js","physarum.js","mpm.js","petals.js","pour.js","rigids.js","ribbons.js","waves.js","lightning.js","autovj.js","output.js","loop-export.js","gif-encoder.js"].map(name=>["/"+name,[name,"text/javascript"]]),
  ["/fluid.wgsl",["fluid.wgsl","text/plain"]],
  ...["confluence","polaire","incandescence"].map(name=>["/"+name+".webp",[name+".webp","image/webp"]]),
  ["/soufflerie.png",["soufflerie.png","image/png"]]
]);
const server=createServer(async(req,res)=>{
  const path=req.url.split("?")[0];
  if(path==="/health"){res.writeHead(200,{"Content-Type":"text/plain"});res.end("sillage-webgpu-v1");return;}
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
server.listen(8731,"127.0.0.1",()=>console.log("Sillage · http://127.0.0.1:8731/"));


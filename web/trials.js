// Pictures of settings that are not applied: the thumbnails of the variations (C2).
// Each one starts from the scene on screen, which keeps going untouched (see solver.aside).
const settle=2.5;   // seconds a scene plays before its first picture: a new one starts almost empty
const ahead=2;      // seconds simulated before the picture of another motion
// Steps of that simulation done on each displayed image: what fits in about 6 ms of graphics card.
const perImage=timing=>timing.samples?Math.min(8,Math.max(1,Math.floor(6/timing.totalMs))):4;

// picture() returns the image just drawn; blocker() says why the scene cannot be put back, or null.
export function makeTrials({picture,blocker}){
  let queue=[],step=0,borrowed=null;
  function free(){borrowed?.clearBookmark("trial");borrowed?.clearBookmark("scene");borrowed=null;step=0;}
  function finish(image,reason=""){free();queue.shift().done(image,reason);}
  return {
    get waiting(){return queue.length>0;},
    // Each trial is {values, moves, done(image, reason)}; a new list replaces the one under way.
    ask(list){free();queue=[...list];},
    refuse(reason){while(queue.length)finish(null,reason);},
    // Called before the display draws `live`; `clock` is null in pause.
    run(solver,live,clock){
      const trial=queue[0];
      if(!trial||(clock!==null&&clock<settle))return;
      const wanted={...live,...trial.values,drawing:false,contacts:[],singleStep:false,brush:[...live.brush.slice(0,2),0,0]};
      const reason=trial.moves?blocker():null;
      if(reason||!solver.isReady(wanted)){finish(null,reason??"indisponible");return;}
      let image=null,done=!trial.moves;
      if(trial.moves)borrowed=solver;
      solver.aside(()=>{
        if(trial.moves){
          if(step)solver.restoreBookmark("trial");
          const steps=Math.min(perImage(solver.getGpuTiming()),ahead*60-step);
          for(let i=0;i<steps;i++)solver.frame(wanted,1/60,false,{render:false});
          step+=steps;done=step>=ahead*60;
          if(!done){solver.saveBookmark({},"trial");return;}
        }
        solver.frame(wanted,0,false);
        image=picture();
      },trial.moves);
      if(done)finish(image);
    }
  };
}

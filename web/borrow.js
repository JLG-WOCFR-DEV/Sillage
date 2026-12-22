// Shows existing controls somewhere else for a while. A control has one copy in the page, so there is
// nothing to keep in step: it moves into the borrower's box, and goes back to its exact place after.
export function makeBorrower(box,name){
  const homes=new Map();
  return {
    has:node=>homes.has(node),
    first:()=>homes.keys().next().value,
    homeOf:node=>homes.get(node)?.parentElement,
    take(node){
      if(!node||homes.has(node))return;
      const home=document.createComment("prêté à "+name);
      node.before(home);homes.set(node,home);box.append(node);
    },
    giveBack(){
      for(const [node,home] of homes)home.replaceWith(node);
      homes.clear();
    }
  };
}

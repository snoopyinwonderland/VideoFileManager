// Only the latest request can attach a view. Failed loads are never cached.
class ToolSelection {
  constructor(load,attach){this.load=load;this.attach=attach;this.revision=0;this.loading=new Map();}
  async select(tool){
    const revision=++this.revision;
    let loading=this.loading.get(tool);
    if(!loading){
      loading=Promise.resolve().then(()=>this.load(tool));
      this.loading.set(tool,loading);
      loading.finally(()=>{if(this.loading.get(tool)===loading)this.loading.delete(tool);}).catch(()=>{});
    }
    const view=await loading;
    if(revision!==this.revision)return null;
    this.attach(tool,view);
    return tool;
  }
}
module.exports={ToolSelection};

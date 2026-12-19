const {test}=require('node:test');
const assert=require('node:assert/strict');
const {handleReloadKey}=require('./electron/tool-actions.cjs');
test('refresh shortcuts reload only the active screen',()=>{
  const reloaded=[];let intercepted=0;
  const event={preventDefault(){intercepted++;}};
  for(const input of [{type:'keyDown',key:'r',control:true},{type:'keyDown',key:'F5'},{type:'keyDown',key:'R',control:true,shift:true}])handleReloadKey(event,input,ignore=>reloaded.push(ignore));
  for(const input of [{type:'keyUp',key:'r',control:true},{type:'keyDown',key:'r'},{type:'keyDown',key:'r',control:true,alt:true}])handleReloadKey(event,input,ignore=>reloaded.push(ignore));
  assert.deepEqual(reloaded,[false,false,true]);assert.equal(intercepted,3);
});
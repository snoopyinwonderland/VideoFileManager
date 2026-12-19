const {test}=require('node:test');
const assert=require('node:assert/strict');
const {ToolSelection}=require('./electron/tool-selection.cjs');
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject};};
test('slow earlier tab cannot replace the latest tab',async()=>{
  const slow=deferred(),shown=[];
  const tabs=new ToolSelection(t=>t==='dates'?slow.promise:Promise.resolve(t),(t)=>shown.push(t));
  const old=tabs.select('dates');await tabs.select('multi');slow.resolve('dates');
  assert.equal(await old,null);assert.deepEqual(shown,['multi']);
});
test('repeated clicks share a load and failed loads can be retried',async()=>{
  const first=deferred();let calls=0;const shown=[];
  const tabs=new ToolSelection(()=>++calls===1?first.promise:Promise.resolve('ok'),(t)=>shown.push(t));
  const a=tabs.select('capture'),b=tabs.select('capture');
  first.reject(new Error('connection reset'));await assert.rejects(a);await assert.rejects(b);
  assert.equal(calls,1);assert.equal(await tabs.select('capture'),'capture');assert.equal(calls,2);assert.deepEqual(shown,['capture']);
});

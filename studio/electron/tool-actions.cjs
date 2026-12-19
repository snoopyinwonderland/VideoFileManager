function handleReloadKey(event,input,reload){
  if(input.type!=='keyDown'||input.alt)return;
  if(input.key==='F5'||((input.control||input.meta)&&input.key.toLowerCase()==='r')){
    event.preventDefault();reload(Boolean(input.shift));
  }
}
module.exports={handleReloadKey};
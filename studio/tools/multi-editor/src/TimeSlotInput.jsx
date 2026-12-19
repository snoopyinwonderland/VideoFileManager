import {memo,useLayoutEffect,useRef,useState} from 'react';

// Keep the native editor and its selected time part alive while typing.
// Committing a partial hour would also shift all following timetable slots.
export default memo(function TimeSlotInput({value,index,label,disabled,onCommit}){
  const [draft,setDraft]=useState(value);
  const focused=useRef(false);
  useLayoutEffect(()=>{if(!focused.current)setDraft(value);},[value]);

  function commit(input){
    if(input.validity.badInput){setDraft(value);return;}
    if(input.value!==value)onCommit(index,input.value);
  }
  return <input
    aria-label={label}
    type="time"
    step="0.001"
    value={draft}
    onFocus={()=>{focused.current=true;}}
    onChange={event=>setDraft(event.target.value)}
    onBlur={event=>{focused.current=false;commit(event.currentTarget);}}
    onKeyDown={event=>{if(event.key==='Enter'){event.preventDefault();commit(event.currentTarget);}}}
    disabled={disabled}
  />;
});

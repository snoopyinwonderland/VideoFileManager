import React,{useCallback,useState} from 'react';
import {createRoot} from 'react-dom/client';
import TimeSlotInput from '../src/TimeSlotInput.jsx';
import {shiftSubsequentSlotsForHourChange} from '../src/scheduler.js';
window.inputTest={commits:[],renders:0};
function Fixture(){
  window.inputTest.renders++;
  const [slots,setSlots]=useState(['06:10:04.007','07:10:04.169',...Array(93).fill('08:10:04.007')]);
  const commit=useCallback((index,value)=>{window.inputTest.commits.push({index,value});setSlots(s=>shiftSubsequentSlotsForHourChange(s,index,value));},[]);
  window.inputTest.slots=slots;
  return <><h1>시간표 숫자 연속 입력 검사</h1>{slots.map((value,index)=><TimeSlotInput key={index} index={index} value={value} label={`시간표 ${index+1}번 시각`} onCommit={commit}/>)}<button id="leave">입력 완료</button><button id="paste" onClick={()=>setSlots(s=>s.map((v,i)=>i===1?'08:22:33.444':v))}>다른 슬롯 변경</button></>;
}
createRoot(document.getElementById('root')).render(<Fixture/>);

import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import './styles.css';

async function start(){
try{
  const response=await fetch('/api/preferences',{signal:AbortSignal.timeout(8000)});
  const result=await response.json();if(!response.ok)throw new Error(result.error||'시간표를 불러오지 못했습니다.');
  window.__multiSavedState=result.value;
}catch(error){window.__multiLoadError=error.message;}
createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
}
start();

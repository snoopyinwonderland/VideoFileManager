// Build the actual React input, then exercise native keys in Electron.
import {build} from 'vite';
import {spawn} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import fs from 'node:fs';
const studio=path.dirname(fileURLToPath(import.meta.url));
const output=path.join(studio,'data','qa','time-input-build');
const resultFile=path.join(studio,'data','qa','time-input-result.json');
fs.rmSync(resultFile,{force:true});
await build({root:path.join(studio,'tools','multi-editor'),base:'./',build:{outDir:output,emptyOutDir:true,rollupOptions:{input:path.join(studio,'tools','multi-editor','test','time-input.html')}}});
const env={...process.env,STUDIO_INPUT_FIXTURE:path.join(output,'test','time-input.html')};
delete env.ELECTRON_RUN_AS_NODE;
const electron=path.join(studio,'..','node_modules','electron','dist',process.platform==='win32'?'electron.exe':'electron');
const child=spawn(electron,[path.join(studio,'test_time_input.cjs')],{env,windowsHide:true,stdio:'inherit'});
child.on('error',error=>{console.error(error);process.exitCode=1;});
child.on('exit',code=>{process.exitCode=code===0&&fs.existsSync(resultFile)?0:1;});

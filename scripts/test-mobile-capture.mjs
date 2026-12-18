import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
const output=new URL('../test-results/mobile-capture.mjs',import.meta.url);
await fs.mkdir(new URL('../test-results/',import.meta.url),{recursive:true});
await build({entryPoints:['src/lib/mobile-capture.ts'],outfile:fileURLToPath(output),bundle:true,format:'esm',platform:'node',plugins:[{name:'storage',setup(b){b.onResolve({filter:/^\.\/storage$/},()=>({path:'storage',namespace:'mock'}));b.onLoad({filter:/.*/,namespace:'mock'},()=>({contents:'export const owner=async()=>globalThis.testOwner;export const saveRecording=async(blob,info,owner)=>({blob,...info,owner});'}));}}]});
let instances=[];
globalThis.MediaRecorder=class{
 static isTypeSupported(type){return type.startsWith('video/mp4');}
 constructor(stream,options){this.stream=stream;this.mimeType=options?.mimeType||'video/mp4';this.state='inactive';instances.push(this);}
 start(){this.state='recording';}
 stop(){this.state='inactive';queueMicrotask(()=>{this.ondataavailable({data:new Blob(['clip bytes'],{type:this.mimeType})});this.onstop();});}
};
globalThis.testOwner='original-user';
const {MobileCapture,MobileScanGate,mobileFilename,persistMobileClip}=await import(output.href);
const stream={getAudioTracks:()=>[],getVideoTracks:()=>[{getSettings:()=>({width:1280})}]};let cleanups=0;
const capture=new MobileCapture();await capture.start(stream,'OLD/ORDER',true,()=>cleanups++);assert(capture.recording);
await assert.rejects(capture.start(stream,'SECOND',false),/đang/);
globalThis.testOwner='different-user';
const clip=await capture.stop();assert.equal(clip.owner,'original-user');assert.equal(clip.info.filename,'OLD_ORDER_Return.mp4');assert.equal(await clip.blob.text(),'clip bytes');assert.equal(cleanups,1);assert(!capture.recording);assert.equal(await capture.stop(),null);
assert.equal((await persistMobileClip(clip)).owner,'original-user');
await capture.start(stream,'SECOND',false);await capture.stop();assert.equal(instances.length,2);
await capture.start(stream,'ENCODER-STOP',false);instances.at(-1).stop();await new Promise(resolve=>setTimeout(resolve,0));assert(!capture.recording);const spontaneous=await capture.stop();assert.equal(spontaneous.info.code,'ENCODER-STOP','unexpected encoder stop must retain its clip for the caller to save');assert.equal(await spontaneous.blob.text(),'clip bytes');
assert.equal(mobileFilename('A:B','video/webm',false),'A_B.webm');
const gate=new MobileScanGate();assert.equal(gate.decide('LEAVEIT',true,1000),'none');assert.equal(gate.decide('SNV-123',true,1000),'none');assert.equal(gate.decide('ORDER1',true,1000),'start');gate.begin('ORDER1',1000);
assert.equal(gate.decide('ORDER1',true,4500),'none','stationary label must not stop');assert.equal(gate.decide('ORDER2',true,2000),'none');assert.equal(gate.decide('ORDER2',false,5000),'none');assert.equal(gate.decide('ORDER2',true,5000),'switch');
gate.decide(null,true,6500);assert.equal(gate.decide('ORDER1',true,7000),'stop','same code stops only after removal and return');gate.ended(7000);
assert.equal(gate.decide('ORDER1',true,15000),'none','same label must not restart even after cooldown while still in view');gate.decide(null,true,17000);assert.equal(gate.decide('ORDER1',true,17500),'start');
gate.begin('ORDER1',18000);assert.equal(gate.decide('LEAVEIT',true,18001),'stop');
console.log('PASS: mobile MP4/WebM names, recording ownership, chunk bytes, stop cleanup, start guard, sequential orders; stable QR does not toggle; remove/re-present, LEAVEIT and new-code transitions');

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
const output=new URL('../test-results/export-controller.mjs',import.meta.url);
await fs.mkdir(new URL('../test-results/',import.meta.url),{recursive:true});
await build({entryPoints:['src/lib/export-videos.ts'],outfile:fileURLToPath(output),bundle:true,platform:'node',format:'esm',plugins:[{name:'download-boundary',setup(b){b.onResolve({filter:/^\.\/storage$/},()=>({path:'storage',namespace:'mock'}));b.onLoad({filter:/.*/,namespace:'mock'},()=>({contents:'export function downloadBlob(blob,name){globalThis.downloads.push({blob,name});}'}));}}]});
const {exportVideos}=await import(output.href);
const rows=[{id:'a',owner:'a',filename:'A.webm',folder:'12-11-2026',size:3,createdAt:'2026-11-12T00:00:00Z',hasBlob:true}];
let mode='ok',pickerCalls=0,closed=0,aborted=0,written=[],worker,delayedWrite;
globalThis.downloads=[];
const writable={async write(chunk){if(mode==='disk')throw new Error('disk full');if(mode==='backpressure')await new Promise(resolve=>delayedWrite=resolve);written.push([...chunk]);},async close(){closed++;},async abort(){aborted++;}};
globalThis.window={showSaveFilePicker(){pickerCalls++;return Promise.resolve({createWritable:async()=>writable});}};
class FakeWorker{
 constructor(){worker=this;this.terminated=false;this.acks=0;}
 postMessage(message){if(message.type==='start'){assert(!('blob' in message.rows[0]));this.start=message;if(mode!=='cancel')queueMicrotask(()=>this.onmessage({data:{type:'chunk',sequence:1,chunk:new Uint8Array([1,2,3])}}));}if(message.type==='ack'){this.acks++;queueMicrotask(()=>this.onmessage({data:{type:'done',result:{saved:1,skipped:[]}}}));}}
 terminate(){this.terminated=true;}
}
globalThis.Worker=FakeWorker;
function options(controller=new AbortController()){return {directory:null,level:0,signal:controller.signal,onProgress(){}};}
const first=exportVideos(rows,'all.zip',options());assert.equal(pickerCalls,1,'save picker runs in original click');assert.equal((await first).saved,1);assert.equal(closed,1);assert.deepEqual(written,[[1,2,3]]);assert(worker.terminated);
mode='backpressure';const backpressured=exportVideos(rows,'all.zip',options());await new Promise(resolve=>setTimeout(resolve,10));assert.equal(worker.acks,0,'do not ack before disk accepted chunk');delayedWrite();await backpressured;assert.equal(worker.acks,1);
mode='disk';await assert.rejects(exportVideos(rows,'all.zip',options()),/disk full/);assert.equal(aborted,1);assert.equal(closed,2);
mode='cancel';const abort=new AbortController(),pending=exportVideos(rows,'all.zip',options(abort));await new Promise(resolve=>setTimeout(resolve,10));abort.abort();await assert.rejects(pending,error=>error.name==='AbortError');assert(worker.terminated);assert.equal(aborted,2);
window.showSaveFilePicker=()=>{throw new Error('picker denied');};await assert.rejects(exportVideos(rows,'all.zip',options()),/picker denied/);
delete window.showSaveFilePicker;mode='ok';await exportVideos(rows,'fallback.zip',options());assert.equal(downloads.length,1);assert.equal(downloads[0].blob.size,3);
await assert.rejects(exportVideos([{...rows[0],size:600*1024*1024}],'large.zip',options()),/512 MB/);
console.log('PASS: gesture-safe picker, metadata-only worker messages, disk backpressure, close after completion, abort on error/cancel, safe Blob fallback and large-export guard');

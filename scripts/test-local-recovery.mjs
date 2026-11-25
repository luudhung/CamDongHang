import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import 'fake-indexeddb/auto';
const output=new URL('../test-results/local-recovery.mjs',import.meta.url);
await fs.mkdir(new URL('../test-results/',import.meta.url),{recursive:true});
await build({entryPoints:['src/lib/storage.ts'],outfile:fileURLToPath(output),bundle:true,platform:'node',format:'esm',plugins:[{name:'auth',setup(b){b.onResolve({filter:/^\.\/config$/},()=>({path:'auth',namespace:'mock'}));b.onLoad({filter:/.*/,namespace:'mock'},()=>({contents:'export const session=async()=>globalThis.testSession;export const getClient=async()=>null;export const driveToken=async()=>null;'}));}}]});
const requestedDownloads=[];globalThis.window=new EventTarget();globalThis.document={createElement:()=>({click(){requestedDownloads.push(this.download);}})};
Object.defineProperty(globalThis,'navigator',{value:{onLine:false}});
globalThis.testSession={user:{id:'owner-a'}};
const storage=await import(output.href),database=await storage.db();
// FileSystemHandle is browser-native and structured-cloneable. Replace only that boundary.
const nativeGet=database.get.bind(database),handles=new Map();
database.get=async(store,key,...args)=>store==='preferences'&&handles.has(key)?handles.get(key):nativeGet(store,key,...args);
let permission='prompt',prompted=false,failWrite=false,failClose=false,aborts=0,concurrentDrive=false;
const files=new Map();
const directory={name:'Remembered folder',queryPermission:async()=>permission,requestPermission(){prompted=true;permission='granted';return Promise.resolve('granted');},async getFileHandle(name,options){
  if(!options?.create&&!files.has(name))throw new Error('missing file');
  return {async getFile(){return files.get(name);},async createWritable(){let pending;return {async write(blob){if(failWrite)throw new Error('disk full');pending=blob;if(concurrentDrive){const tx=database.transaction('recordings','readwrite');const row=(await tx.store.getAll()).find(row=>row.filename===name);row.driveId='concurrent-upload';row.uploadStatus='uploaded';await tx.store.put(row);await tx.done;}},async close(){if(failClose)throw new Error('disk disconnected on close');files.set(name,pending);},async abort(){aborts++;}};}};
}};
handles.set('owner-a:directory',directory);
const blob=new Blob(['original video bytes'],{type:'video/webm'}),info={filename:'TEST.webm',code:'TEST',cameraId:1,employee:'',duration:2};
assert.equal((await storage.directoryStatus()).permission,'prompt');
const row=await storage.saveRecording(blob,info);
assert.equal(row.localSaved,false);assert.match(row.localSaveError,/Quyền ghi/);assert.equal((await storage.recordingBlob(row)).size,blob.size);assert.equal(files.size,0);
const request=storage.renewDirectoryPermission(directory);assert.equal(prompted,true,'permission must be requested before first await');await request;
concurrentDrive=true;
const retry=await storage.retryLocalSaves([row.id],directory);assert.equal(retry.saved,1);
const recovered=await storage.getRecording(row.id);assert.equal(recovered.localSaved,true);assert.equal(recovered.localSaveError,undefined);assert.equal(recovered.driveId,'concurrent-upload','local retry must not overwrite concurrent Drive state');assert(recovered.blob);assert.equal(await files.get(row.filename).text(),await blob.text());
concurrentDrive=false;
const automaticAfterRestore=await storage.saveRecording(blob,info);assert.equal(automaticAfterRestore.localSaved,true,'new clips must still save automatically to the remembered folder');assert.equal(await files.get(automaticAfterRestore.filename).text(),await blob.text());
failWrite=true;
const failed=await storage.saveRecording(blob,info);assert.equal(failed.localSaved,false);assert.equal(failed.localSaveError,'disk full');assert(failed.blob);assert(aborts>0);
failWrite=false;failClose=true;
const closeFailed=await storage.saveRecording(blob,info);assert.equal(closeFailed.localSaved,false);assert.match(closeFailed.localSaveError,/close/);assert(closeFailed.blob);
failClose=false;
const summaries=await storage.listRecordingSummaries();assert.equal(summaries.length,4);assert(summaries.every(row=>row.hasBlob&&!('blob' in row)));
await storage.removeCachedVideo(recovered);assert.equal(await(await storage.recordingBlob(await storage.getRecording(row.id))).text(),await blob.text());
// Direct export keeps original filenames/bytes, reuses the remembered folder,
// skips confirmed files, and does not claim a browser download has hit the disk.
prompted=false;const directJob=storage.saveRecordingsDirect([row.id,failed.id,closeFailed.id,failed.id],directory);assert(prompted,'request permission in the click');
const direct=await directJob;assert.equal(direct.saved,2);assert.equal(direct.existing,1);assert.equal(direct.failed.length,0);assert.equal(direct.downloads,0);
assert.equal(await files.get(failed.filename).text(),await blob.text());assert.equal((await storage.getRecording(failed.id)).localSaved,true);assert((await storage.getRecording(failed.id)).blob);
const beforeDownloads=requestedDownloads.length;
const downloads=await storage.saveRecordingsDirect([failed.id,closeFailed.id],null);assert.equal(downloads.downloads,2);assert.equal(downloads.saved,0);assert.deepEqual(requestedDownloads.slice(beforeDownloads),[failed.filename,closeFailed.filename]);
// Re-export a file removed from disk: only the affected original is restored.
files.delete(failed.filename);const restoredFile=await storage.saveRecordingsDirect([failed.id],directory);assert.equal(restoredFile.saved,1);assert.equal(await files.get(failed.filename).text(),await blob.text());
const stop=new AbortController();const cancelled=await storage.saveRecordingsDirect([failed.id,closeFailed.id],null,{signal:stop.signal,onProgress:progress=>{if(progress.done===1)stop.abort();}});assert.equal(cancelled.downloads,1);assert.equal(cancelled.cancelled,true);
const diskFailed=await storage.saveRecording(blob,info);files.delete(diskFailed.filename);failWrite=true;
const failure=await storage.saveRecordingsDirect([diskFailed.id,failed.id],directory);assert.equal(failure.saved,0);assert.equal(failure.failed.length,1);assert((await storage.getRecording(diskFailed.id)).blob);failWrite=false;
globalThis.testSession={user:{id:'owner-b'}};
assert.equal((await storage.listRecordingSummaries()).length,0);await assert.rejects(storage.getRecording(row.id));
const isolation=await storage.retryLocalSaves([diskFailed.id],directory).catch(error=>error);assert(isolation instanceof Error);assert.equal((await nativeGet('recordings',diskFailed.id)).localSaved,false);
const directIsolation=await storage.saveRecordingsDirect([failed.id],directory);assert.equal(directIsolation.saved,0);assert.equal(directIsolation.failed.length,1);
console.log('PASS: revoked handle retains video; click renews permission; retry saves exact bytes; disk/close failures retain originals; metadata omits blobs; account isolation; concurrent Drive state preserved');
console.log('PASS: direct folder export exact bytes/names, deduplication, existing-file skip, missing-file recovery, Downloads dispatch, cancel, full-disk retention and cross-account guard');
process.exit(0);

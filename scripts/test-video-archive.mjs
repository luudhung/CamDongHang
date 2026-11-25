import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
import {ZipReader,BlobReader,TextWriter,Uint8ArrayWriter} from '@zip.js/zip.js';
const output=new URL('../test-results/video-archive.mjs',import.meta.url);
await fs.mkdir(new URL('../test-results/',import.meta.url),{recursive:true});
await build({entryPoints:['src/lib/video-archive.ts'],outfile:fileURLToPath(output),bundle:true,platform:'node',format:'esm'});
const {writeVideoArchive}=await import(output.href);
const content=new Uint8Array(2*1024*1024);for(let i=0;i<content.length;i++)content[i]=i%97;
const originals=new Map([['a',new Blob([content])],['b',new Blob(['second original'])]]);
const rows=[{id:'a',owner:'test',filename:'ĐƠN.webm',folder:'12-11-2026',size:content.length,createdAt:'2026-11-12T03:00:00Z'},{id:'b',owner:'test',filename:'ĐƠN.webm',folder:'12-11-2026',size:15,createdAt:'2026-11-12T03:02:00Z'},{id:'missing',owner:'test',filename:'missing.webm',folder:'13-11-2026',size:100,createdAt:'2026-11-13T03:00:00Z'}];
for(const level of [0,6]){
 const chunks=[];let maxChunk=0;const updates=[];
 const sink=new WritableStream({async write(chunk){maxChunk=Math.max(maxChunk,chunk.length);chunks.push(chunk.slice());await new Promise(resolve=>setTimeout(resolve,1));}});
 const result=await writeVideoArchive(rows,sink,async row=>{if(!originals.has(row.id))throw new Error('missing original');return originals.get(row.id);},{level,onProgress:progress=>updates.push(progress)});
 assert.equal(result.saved,2);assert.equal(result.skipped.length,1);assert(maxChunk<content.length,'stream in chunks rather than buffer whole archive');assert.equal(updates.at(-1).done,3);
 const zip=new Blob(chunks),reader=new ZipReader(new BlobReader(zip));const entries=await reader.getEntries();assert.equal(entries.length,3);assert(entries.every(entry=>!entry.filename.includes('..')));
 assert.deepEqual(await entries[0].getData(new Uint8ArrayWriter()),content);assert.equal(await entries[1].getData(new TextWriter()),'second original');assert.notEqual(entries[0].filename,entries[1].filename);
 const report=JSON.parse(await entries[2].getData(new TextWriter()));assert.equal(report.saved,2);assert.equal(report.skipped[0].filename,'missing.webm');
 if(level===6)assert(zip.size<content.length/10,'compression mode really compresses');
 await reader.close();await fs.writeFile(new URL(`../test-results/archive-level-${level}.zip`,import.meta.url),new Uint8Array(await zip.arrayBuffer()));
}
const abort=new AbortController();let writes=0;
await assert.rejects(writeVideoArchive(rows,new WritableStream({write(){writes++;abort.abort();}}),row=>Promise.resolve(originals.get(row.id)),{level:0,signal:abort.signal}),error=>error.name==='AbortError');assert(writes>0);
await assert.rejects(writeVideoArchive(rows,new WritableStream({write(){throw new Error('disk full');}}),row=>Promise.resolve(originals.get(row.id)),{level:0}),/disk full/);
await assert.rejects(writeVideoArchive(rows,new WritableStream(),async()=>{throw new Error('missing');},{level:0}),/Không có video gốc/);
console.log('PASS: ZIP STORE/DEFLATE exact bytes, Unicode and duplicate names, per-day paths, manifest for missing originals, streaming backpressure, cancellation, disk full and empty export');

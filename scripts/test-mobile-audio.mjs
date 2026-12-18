import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
const output=new URL('../test-results/mobile-audio.mjs',import.meta.url);
await fs.mkdir(new URL('../test-results/',import.meta.url),{recursive:true});
await build({entryPoints:['src/lib/mobile-audio.ts'],outfile:fileURLToPath(output),bundle:true,format:'esm',platform:'node'});
let contexts=0,resumes=0,starts=[],stops=0,closed=false;
globalThis.window={AudioContext:class{
  constructor(){contexts++;this.state='suspended';this.sampleRate=48000;this.destination={};}
  resume(){resumes++;this.state='running';return Promise.resolve();}
  createBuffer(){return {silent:true};}
  createBufferSource(){return {connect(){},start(){starts.push(this.buffer);},stop(){stops++;}};}
  decodeAudioData(bytes){return Promise.resolve({bytes:bytes.byteLength});}
  close(){closed=true;this.state='closed';return Promise.resolve();}
}};
let fetched=[];
globalThis.fetch=async path=>{
  fetched.push(path);
  // Read the deployed voice assets, not a fake empty sound.
  const bytes=await fs.readFile(new URL('../public'+path,import.meta.url));
  assert.equal(bytes.subarray(0,4).toString(),'RIFF');assert(bytes.length>10000);
  return new Response(bytes);
};
const {MobileAudio}=await import(output.href);
const audio=new MobileAudio();assert.equal(contexts,0,'do not create an audio session before user gesture');
const unlocked=audio.unlock();assert.equal(contexts,1);assert.equal(resumes,1,'resume synchronously in the button gesture');assert(starts[0].silent);assert(await unlocked);
await audio.play('start');await audio.play('stop');assert.equal(starts.length,3);assert(starts[1].bytes>10000);assert(starts[2].bytes>10000);assert.equal(stops,1);
await audio.play('start');assert.equal(fetched.length,2,'cache both voice prompts instead of downloading for every order');
audio.dispose();assert(closed);assert.equal(stops,3);
window.AudioContext=undefined;const unsupported=new MobileAudio();assert.equal(await unsupported.unlock(),false);await unsupported.play('start');unsupported.dispose();
console.log('PASS: gesture unlock before async work; real start/stop WAV assets; sequential voice playback; cache reuse; audio cleanup; unsupported output never breaks capture');

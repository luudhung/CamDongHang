import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
const output=new URL('../test-results/mobile-camera.mjs',import.meta.url);
await fs.mkdir(new URL('../test-results/',import.meta.url),{recursive:true});
await build({entryPoints:['src/lib/mobile-camera.ts'],outfile:fileURLToPath(output),bundle:true,format:'esm',platform:'node'});
const {openMobileCamera,showMobilePreview,mobileCameraError}=await import(output.href);
Object.defineProperty(globalThis,'navigator',{configurable:true,value:{mediaDevices:{}}});
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function media(...kinds){const tracks=kinds.map(kind=>({kind,readyState:'live',stopped:false,stop(){this.stopped=true;this.readyState='ended';}}));return {getTracks:()=>tracks,getVideoTracks:()=>tracks.filter(t=>t.kind==='video'),getAudioTracks:()=>tracks.filter(t=>t.kind==='audio'),addTrack(track){tracks.push(track);}};}
class Video extends EventTarget{
  readyState=0;videoWidth=0;videoHeight=0;paused=true;attrs={};mode='normal';
  setAttribute(name,value){this.attrs[name]=value;}
  play(){
    assert(this.muted&&this.defaultMuted&&this.playsInline,'mute and inline DOM properties must precede playback');
    if(this.mode==='denied')return Promise.reject(new DOMException('play rejected','NotAllowedError'));
    if(this.mode==='stalled')return new Promise(()=>{});
    this.readyState=2;this.videoWidth=720;this.videoHeight=1280;this.paused=false;
    this.dispatchEvent(new Event('playing'));
    return this.mode==='frames-with-pending-play'?new Promise(()=>{}):Promise.resolve();
  }
}
let calls=[],resolveMic;
const camera=media('video'),mic=media('audio'),video=new Video();let preview=false;
navigator.mediaDevices.getUserMedia=options=>{calls.push(options);return options.video?Promise.resolve(camera):new Promise(resolve=>resolveMic=resolve);};
const pending=openMobileCamera({facingMode:'environment'},true,{onVideo:async stream=>{await showMobilePreview(video,stream);preview=true;}});
assert.equal(calls.length,1,'request camera synchronously in the click, without waiting for sound initialization');assert.equal(calls[0].audio,false);
await tick();assert(preview,'camera must be visible before waiting for microphone permission');assert.equal(calls[1].video,false);assert(calls[1].audio.echoCancellation);
resolveMic(mic);const opened=await pending;assert.equal(opened.microphoneMissing,false);assert.equal(camera.getAudioTracks()[0],mic.getAudioTracks()[0]);assert(!camera.getVideoTracks()[0].stopped);
// Camera denial surfaces the actual cause and never requests a microphone.
calls=[];navigator.mediaDevices.getUserMedia=async options=>{calls.push(options);throw new DOMException('blocked','NotAllowedError');};
await assert.rejects(openMobileCamera({},true),{name:'NotAllowedError'});assert.equal(calls.length,1);assert.match(mobileCameraError(new DOMException('','NotAllowedError')),/Camera đang bị chặn/);
// A refused mic must leave camera and its preview running.
const deniedCamera=media('video');navigator.mediaDevices.getUserMedia=async options=>{if(options.video)return deniedCamera;throw new DOMException('mic denied','NotAllowedError');};
const denied=await openMobileCamera({},true,{onVideo:stream=>showMobilePreview(new Video(),stream)});assert(denied.microphoneMissing);assert(!deniedCamera.getVideoTracks()[0].stopped);
// Ignoring the camera permission prompt cannot hold the button forever, and a
// late permission grant must release its camera instead of overwriting a retry.
let resolveCamera;navigator.mediaDevices.getUserMedia=()=>new Promise(resolve=>resolveCamera=resolve);
await assert.rejects(openMobileCamera({},false,{timeoutMs:10}),{name:'TimeoutError'});
const lateCamera=media('video');resolveCamera(lateCamera);await tick();assert(lateCamera.getTracks().every(t=>t.stopped));
// Mic prompt timeout keeps the already-visible camera; discard a late mic grant.
const micTimeoutCamera=media('video');let grantLateMic;
navigator.mediaDevices.getUserMedia=options=>options.video?Promise.resolve(micTimeoutCamera):new Promise(resolve=>grantLateMic=resolve);
const micTimedOut=await openMobileCamera({},true,{microphoneTimeoutMs:10,onVideo:stream=>showMobilePreview(new Video(),stream)});
assert(micTimedOut.microphoneMissing);assert(!micTimeoutCamera.getVideoTracks()[0].stopped);
const lateMic=media('audio');grantLateMic(lateMic);await tick();assert(lateMic.getTracks()[0].stopped);assert.equal(micTimeoutCamera.getAudioTracks().length,0);
// Cancel/retry while permission is pending must not leave a hidden live capture.
let grantCancelled;const attempt=new AbortController();navigator.mediaDevices.getUserMedia=()=>new Promise(resolve=>grantCancelled=resolve);
const cancelled=openMobileCamera({},false,{signal:attempt.signal});attempt.abort();await assert.rejects(cancelled,{name:'AbortError'});
const cancelledCamera=media('video');grantCancelled(cancelledCamera);await tick();assert(cancelledCamera.getTracks()[0].stopped);
const cancelledMicCamera=media('video');let grantCancelledMic;const micAttempt=new AbortController();
navigator.mediaDevices.getUserMedia=options=>options.video?Promise.resolve(cancelledMicCamera):new Promise(resolve=>grantCancelledMic=resolve);
const cancelledMic=openMobileCamera({},true,{signal:micAttempt.signal,onVideo:stream=>showMobilePreview(new Video(),stream)});await tick();micAttempt.abort();await assert.rejects(cancelledMic,{name:'AbortError'});assert(cancelledMicCamera.getVideoTracks()[0].stopped);
const cancelledAudio=media('audio');grantCancelledMic(cancelledAudio);await tick();assert(cancelledAudio.getTracks()[0].stopped);
// Safari can deliver frames without settling play(): do not hide those frames.
const pendingPlay=new Video();pendingPlay.mode='frames-with-pending-play';await showMobilePreview(pendingPlay,media('video'),{timeoutMs:30});
const stalled=new Video();stalled.mode='stalled';await assert.rejects(showMobilePreview(stalled,media('video'),{timeoutMs:10}),{name:'TimeoutError'});
const autoplayDenied=new Video();autoplayDenied.mode='denied';await assert.rejects(showMobilePreview(autoplayDenied,media('video')),{name:'NotAllowedError'});
const failedPreviewCamera=media('video');navigator.mediaDevices.getUserMedia=async()=>failedPreviewCamera;
await assert.rejects(openMobileCamera({},false,{onVideo:stream=>showMobilePreview(stalled,stream,{timeoutMs:10})}),{name:'TimeoutError'});assert(failedPreviewCamera.getVideoTracks()[0].stopped);
console.log('PASS: synchronous camera permission request; visible preview before mic prompt; explicit Safari muted/inline properties; denied mic keeps camera; ignored prompts time out; late grants are stopped; cancel/retry releases camera/mic; pending play with frames works; stalled/rejected playback surfaces and releases camera');

import {owner,saveRecording,type Recording,type RecordingDestination} from './storage';

export async function openMobileCamera(video:MediaTrackConstraints,audio:boolean){
  try{
    const stream=await navigator.mediaDevices.getUserMedia({video,audio:audio?{echoCancellation:true,noiseSuppression:true}:false});
    return {stream,microphoneMissing:audio&&!stream.getAudioTracks().some(track=>track.readyState==='live')};
  }catch(error){
    if(!audio||!['NotAllowedError','NotFoundError','NotReadableError','OverconstrainedError'].includes((error as Error).name))throw error;
    // A denied/missing microphone must not prevent recording video. Always disclose it.
    const stream=await navigator.mediaDevices.getUserMedia({video,audio:false});
    return {stream,microphoneMissing:true};
  }
}

export function mobileMime(audio:boolean){
  const types=audio?['video/mp4;codecs=avc1.42E01E,mp4a.40.2','video/mp4','video/webm;codecs=vp8,opus','video/webm']:['video/mp4;codecs=avc1.42E01E','video/mp4','video/webm;codecs=vp8','video/webm'];
  return types.find(type=>MediaRecorder.isTypeSupported(type));
}
export function mobileFilename(code:string,mime:string,returns:boolean){return `${code.replace(/[\\/:*?"<>|\x00-\x1f]/g,'_').slice(0,90)}${returns?'_Return':''}.${mime.includes('mp4')?'mp4':'webm'}`;}
export type CaptureClip={blob:Blob;info:{filename:string;code:string;cameraId:number;employee:string;duration:number};owner:string;destination?:RecordingDestination};
// Only recorder-owned tracks are stopped: the live camera stays open between orders.
export class MobileCapture{
  private active:{recorder:MediaRecorder;started:number;chunks:Blob[];code:string;who:string;returns:boolean;cleanup:()=>void;resolve:(clip:CaptureClip)=>void;reject:(error:Error)=>void;done:Promise<CaptureClip>}|null=null;
  private starting=false;
  get recording(){return !!this.active&&this.active.recorder.state!=='inactive';}
  async start(stream:MediaStream,code:string,returns:boolean,cleanup:()=>void=()=>{},destination?:RecordingDestination){
    if(this.active||this.starting)throw new Error('Camera đang quay hoặc đang bắt đầu.');
    this.starting=true;
    try{
      const who=await owner(),mimeType=mobileMime(stream.getAudioTracks().length>0);
      const options={videoBitsPerSecond:stream.getVideoTracks()[0]?.getSettings().width!>=1920?5000000:2500000,...(mimeType?{mimeType}:{})};
      let recorder:MediaRecorder;try{recorder=new MediaRecorder(stream,options);}catch{recorder=new MediaRecorder(stream);}
      let resolve!:(clip:CaptureClip)=>void,reject!:(error:Error)=>void;
      const done=new Promise<CaptureClip>((yes,no)=>{resolve=yes;reject=no;});
      // Encoder failures can precede a user's stop click. Keep the rejection handled.
      void done.catch(()=>{});
      const active={recorder,who,code,returns,started:Date.now(),chunks:[] as Blob[],cleanup,resolve,reject,done};this.active=active;
      recorder.ondataavailable=({data})=>{if(data.size)active.chunks.push(data);};
      recorder.onstop=()=>{
        const blob=new Blob(active.chunks,{type:recorder.mimeType||mimeType||'video/webm'});active.chunks.length=0;
        cleanup();
        if(!blob.size){reject(new Error('Camera chưa tạo được dữ liệu video. Hãy thử lại.'));return;}
        resolve({blob,owner:who,destination,info:{filename:mobileFilename(code,blob.type,returns),code,cameraId:1,employee:'',duration:Math.max(1,Math.round((Date.now()-active.started)/1000))}});
      };
      recorder.onerror=()=>{if(recorder.state!=='inactive')recorder.stop();};
      try{recorder.start(1000);}catch(error){this.active=null;cleanup();reject(error as Error);throw error;}
    }finally{this.starting=false;}
  }
  async stop():Promise<CaptureClip|null>{
    const active=this.active;if(!active)return null;
    if(active.recorder.state!=='inactive')active.recorder.stop();
    try{return await active.done;}finally{if(this.active===active)this.active=null;}
  }
}
export function persistMobileClip(clip:CaptureClip):Promise<Recording>{return saveRecording(clip.blob,clip.info,clip.owner,{destination:clip.destination});}

export function stampedMobileStream(video:HTMLVideoElement,code:string,returns:boolean){
  const source=video.srcObject as MediaStream;
  const canvas=document.createElement('canvas');canvas.width=video.videoWidth;canvas.height=video.videoHeight;
  if(!canvas.width||!canvas.height)throw new Error('Camera chưa có hình.');
  if(typeof canvas.captureStream!=='function')throw new Error('Trình duyệt chưa hỗ trợ ghi video. Hãy mở bằng Safari/Chrome mới nhất.');
  const ctx=canvas.getContext('2d',{alpha:false})!;let stopped=false,callback=0,animation=0,lastFrame=0;
  const draw=()=>{
    if(stopped)return;
    const now=performance.now();
    if(now-lastFrame>=30){lastFrame=now;ctx.drawImage(video,0,0,canvas.width,canvas.height);
      const size=Math.max(15,Math.round(canvas.width/42)),pad=Math.round(size*.7);
      ctx.font=`600 ${size}px Arial`;ctx.textBaseline='top';ctx.fillStyle='#07101bcc';ctx.fillRect(0,0,canvas.width,pad*2+size*2.8);ctx.fillStyle='#fff';
      ctx.fillText(new Date().toLocaleString('vi-VN'),pad,pad);ctx.fillStyle='#ffb075';ctx.fillText(`${returns?'HÀNG HOÀN · ':''}${code}`,pad,pad+size*1.5,canvas.width-pad*2);
    }
    if('requestVideoFrameCallback' in video)callback=video.requestVideoFrameCallback(draw);else animation=requestAnimationFrame(draw);
  };
  draw();const captured=canvas.captureStream(30),stream=new MediaStream([...captured.getVideoTracks(),...source.getAudioTracks()]);
  return {stream,cleanup(){stopped=true;if(callback)video.cancelVideoFrameCallback(callback);cancelAnimationFrame(animation);captured.getTracks().forEach(track=>track.stop());canvas.width=canvas.height=0;}};
}

export class MobileScanGate{
  current='';started=0;lastSeen=0;rearmed=false;blocked='';blockedUntil=0;
  reset(){this.current='';this.started=0;this.lastSeen=0;this.rearmed=false;}
  begin(code:string,now=Date.now()){this.current=code;this.started=this.lastSeen=now;this.rearmed=false;}
  ended(now=Date.now()){this.blocked=this.current;this.blockedUntil=now+3000;this.reset();this.lastSeen=now;}
  decide(code:string|null,autoSwitch:boolean,now=Date.now()):'start'|'stop'|'switch'|'none'{
    if(!code){if(this.current&&now-this.lastSeen>1200)this.rearmed=true;if(!this.current&&now>=this.blockedUntil&&now-this.lastSeen>1200)this.blocked='';return 'none';}
    if(code==='LEAVEIT')return this.current?'stop':'none';
    if(/^SNV-\d+$/.test(code))return 'none';
    if(!this.current){if(code===this.blocked){this.lastSeen=now;return 'none';}return 'start';}
    if(code===this.current){this.lastSeen=now;return this.rearmed&&now-this.started>=3000?'stop':'none';}
    return autoSwitch&&now-this.started>=3000?'switch':'none';
  }
}

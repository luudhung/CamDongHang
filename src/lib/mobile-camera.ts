type CameraOptions={signal?:AbortSignal;timeoutMs?:number;microphoneTimeoutMs?:number;onVideo?:(stream:MediaStream)=>Promise<void>;onMicrophone?:()=>void};
function stop(stream:MediaStream){stream.getTracks().forEach(track=>track.stop());}
function aborted(){return new DOMException('Đã hủy mở camera.','AbortError');}

// getUserMedia cannot be cancelled by browsers. Dispose streams that arrive after
// a timeout/cancel instead of leaking a live camera into the next attempt.
function requestMedia(constraints:MediaStreamConstraints,signal:AbortSignal|undefined,timeoutMs:number,label:string):Promise<MediaStream>{
  if(signal?.aborted)return Promise.reject(aborted());
  return new Promise((resolve,reject)=>{
    let settled=false;
    const cleanup=()=>{clearTimeout(timer);signal?.removeEventListener('abort',cancel);};
    const fail=(error:unknown)=>{if(settled)return;settled=true;cleanup();reject(error);};
    const cancel=()=>fail(aborted());
    const timer=setTimeout(()=>fail(new DOMException(`Chưa nhận được quyền ${label}. Kiểm tra quyền của trang rồi bấm Thử lại.`,'TimeoutError')),timeoutMs);
    signal?.addEventListener('abort',cancel,{once:true});
    // Invoke synchronously from the user's camera button, before any audio work.
    try{navigator.mediaDevices.getUserMedia(constraints).then(stream=>{
      if(settled){stop(stream);return;}
      settled=true;cleanup();resolve(stream);
    },fail);}catch(error){fail(error);}
  });
}

export async function openMobileCamera(video:MediaTrackConstraints,audio:boolean,options:CameraOptions={}){
  const {signal}=options;
  const stream=await requestMedia({video,audio:false},signal,options.timeoutMs??20000,'camera');
  try{
    if(signal?.aborted)throw aborted();
    if(!stream.getVideoTracks().some(track=>track.readyState==='live'))throw new Error('Camera chưa trả về hình ảnh. Đóng ứng dụng đang dùng camera rồi thử lại.');
    await options.onVideo?.(stream);
    if(signal?.aborted)throw aborted();
    if(!audio)return {stream,microphoneMissing:false};
    options.onMicrophone?.();
    try{
      // Show the preview first. Microphone denial or a stalled permission prompt
      // must never keep the camera hidden behind the welcome screen.
      const microphone=await requestMedia({video:false,audio:{echoCancellation:true,noiseSuppression:true}},signal,options.microphoneTimeoutMs??12000,'microphone');
      if(signal?.aborted){stop(microphone);throw aborted();}
      const tracks=microphone.getAudioTracks().filter(track=>track.readyState==='live');
      for(const track of microphone.getTracks()){if(tracks.includes(track))stream.addTrack(track);else track.stop();}
      return {stream,microphoneMissing:tracks.length===0};
    }catch(error){if(signal?.aborted)throw error;return {stream,microphoneMissing:true};}
  }catch(error){stop(stream);throw error;}
}

export function showMobilePreview(video:HTMLVideoElement,stream:MediaStream,{signal,timeoutMs=8000}:{signal?:AbortSignal;timeoutMs?:number}={}):Promise<void>{
  // Set DOM properties too: Safari does not always honor a JSX muted attribute
  // when a stream with audio is attached after the first render.
  video.muted=true;video.defaultMuted=true;video.autoplay=true;video.playsInline=true;
  video.setAttribute('muted','');video.setAttribute('playsinline','');video.setAttribute('webkit-playsinline','');
  if(signal?.aborted)return Promise.reject(aborted());
  return new Promise((resolve,reject)=>{
    let settled=false;
    const events=['loadeddata','canplay','playing','resize'];
    const cleanup=()=>{clearTimeout(timer);clearInterval(poll);signal?.removeEventListener('abort',cancel);for(const event of events)video.removeEventListener(event,check);};
    const finish=(error?:unknown)=>{if(settled)return;settled=true;cleanup();if(error)reject(error);else resolve();};
    const check=()=>{if(video.readyState>=2&&video.videoWidth>0&&video.videoHeight>0&&!video.paused)finish();};
    const cancel=()=>finish(aborted());
    const timer=setTimeout(()=>finish(new DOMException('Camera đã mở nhưng chưa phát được hình. Bấm Thử lại hoặc mở trang trực tiếp bằng Safari/Chrome.','TimeoutError')),timeoutMs);
    const poll=setInterval(check,100);
    for(const event of events)video.addEventListener(event,check);
    signal?.addEventListener('abort',cancel,{once:true});
    try{video.srcObject=stream;const playing=video.play();void playing?.then(check,error=>{check();if(!settled)finish(error);});check();}catch(error){finish(error);}
  });
}

export function mobileCameraError(error:unknown){
  const name=(error as Error)?.name;
  if(name==='NotAllowedError'||name==='PermissionDeniedError'||name==='SecurityError')return 'Camera đang bị chặn. Trong cài đặt của trang trên Safari/Chrome, cho phép Camera rồi bấm Thử lại. Nếu mở từ Zalo/Facebook, hãy mở liên kết trực tiếp bằng Safari/Chrome.';
  if(name==='NotFoundError'||name==='DevicesNotFoundError')return 'Không tìm thấy camera. Mở trang bằng Safari/Chrome và kiểm tra camera của điện thoại.';
  if(name==='NotReadableError'||name==='TrackStartError')return 'Camera đang bận hoặc không khởi động được. Đóng ứng dụng khác đang dùng camera rồi bấm Thử lại.';
  if(name==='OverconstrainedError')return 'Camera không hỗ trợ cấu hình này. Chọn 720p rồi thử lại.';
  return error instanceof Error?error.message:'Chưa mở được camera. Kiểm tra quyền Camera của trang rồi thử lại.';
}

'use client';
import {useEffect,useRef,useState} from 'react';
import {downloadBlob,getRecording,recordingBlob,type Recording,type RecordingDestination} from '@/lib/storage';
import {MobileCapture,MobileScanGate,persistMobileClip,stampedMobileStream,type CaptureClip} from '@/lib/mobile-capture';
import {MobileAudio} from '@/lib/mobile-audio';
import {openMobileCamera,showMobilePreview,mobileCameraError} from '@/lib/mobile-camera';

type TorchTrack=MediaStreamTrack&{getCapabilities():MediaTrackCapabilities&{torch?:boolean}};
function clock(seconds:number){return `${String(Math.floor(seconds/60)).padStart(2,'0')}:${String(seconds%60).padStart(2,'0')}`;}
export default function MobileStudio({onRecording,onLibrary,onDesktop,suspended=false,storage}:{onRecording:(recording:boolean)=>void;onLibrary:()=>void;onDesktop:()=>void;suspended?:boolean;storage:{target:RecordingDestination;driveReady:boolean;driveLabel:string;busy:boolean;onSelect:(target:RecordingDestination)=>void}}){
  const sounds=useRef<MobileAudio|null>(null),cameraAbort=useRef<AbortController|null>(null);
  const [openingStage,setOpeningStage]=useState('Đang xin quyền camera…');
  function soundPlayer(){return sounds.current??=new MobileAudio();}
  async function testSound(){if(await soundPlayer().unlock())await soundPlayer().play('start');else setError('Chưa bật được âm thanh. Mở trang trực tiếp bằng Safari/Chrome và thử lại.');}
  const video=useRef<HTMLVideoElement>(null),stream=useRef<MediaStream|null>(null),capture=useRef(new MobileCapture()),gate=useRef(new MobileScanGate()),mounted=useRef(true),worker=useRef<Worker|null>(null),scanTimer=useRef<ReturnType<typeof setTimeout>|null>(null),scanReady=useRef(false),scanWaiter=useRef<((data:{code:string|null;requiresConfirmation?:boolean})=>void)|null>(null),operation=useRef(false),generation=useRef(0),started=useRef(0),wake=useRef<WakeLockSentinel|null>(null),pendingClip=useRef<CaptureClip|null>(null);
  const latest=useRef({onRecording,onLibrary,onDesktop});latest.current={onRecording,onLibrary,onDesktop};
  const settings=useRef({returns:false,autoSwitch:true,sound:true,target:storage.target,driveReady:storage.driveReady});
  const [enabled,setEnabled]=useState(false),[opening,setOpening]=useState(false),[recording,setRecording]=useState(false),[saving,setSaving]=useState(false),[error,setError]=useState(''),[status,setStatus]=useState('Bật camera để quét QR / mã vạch'),[code,setCode]=useState(''),[elapsed,setElapsed]=useState(0),[time,setTime]=useState(''),[facing,setFacing]=useState<'environment'|'user'>('environment'),[torch,setTorch]=useState(false),[hasTorch,setHasTorch]=useState(false),[resolution,setResolution]=useState('720'),[audio,setAudio]=useState(true),[audioActive,setAudioActive]=useState(false),[sound,setSound]=useState(true),[returns,setReturns]=useState(false),[autoSwitch,setAutoSwitch]=useState(true),[showSettings,setShowSettings]=useState(false),[manual,setManual]=useState(false),[manualCode,setManualCode]=useState(''),[last,setLast]=useState<Recording|null>(null),[preview,setPreview]=useState(''),[failedSave,setFailedSave]=useState(false),[scanner,setScanner]=useState('Đang tải bộ đọc mã…');
  settings.current={returns,autoSwitch,sound,target:storage.target,driveReady:storage.driveReady};
  const scanBlocked=useRef(false);scanBlocked.current=!!preview||manual||showSettings||(suspended&&!recording)||(storage.target==='drive'&&!storage.driveReady);
  async function keepAwake(){try{if(wake.current&&!wake.current.released)return;if(navigator.wakeLock&&document.visibilityState==='visible')wake.current=await navigator.wakeLock.request('screen');}catch{/* Browser can refuse in battery-saving mode. */}}
  async function save(clip:CaptureClip){
    pendingClip.current=clip;setFailedSave(false);setSaving(true);setStatus('Đang lưu video…');
    try{const row=await persistMobileClip(clip);pendingClip.current=null;if(mounted.current){setLast(row);setStatus(row.cloudOnly?'Đã giữ bản dự phòng · đang tải lên Drive':row.localSaved?'Đã lưu vào thư mục trên máy':'Đã gửi video tới mục Tải xuống');if(row.localSaveError)setError(`${row.localSaveError} Bản dự phòng vẫn còn; bấm Tải video để lưu ngay.`);}}
    catch{if(mounted.current){setFailedSave(true);setError('Chưa lưu được video. Giữ trang này mở và bấm Lưu lại hoặc Tải bản dự phòng.');}}
    finally{if(mounted.current)setSaving(false);}
  }
  async function finish(){
    let clip:CaptureClip|null;
    try{clip=await capture.current.stop();}finally{gate.current.ended();if(mounted.current){setRecording(false);setElapsed(0);latest.current.onRecording(false);}}
    if(clip){if(settings.current.sound)void sounds.current?.play('stop');await save(clip);}
  }
  async function begin(value:string){
    const source=video.current;if(!source||!stream.current)throw new Error('Bật camera trước khi quay.');
    if(typeof MediaRecorder==='undefined')throw new Error('Camera đã mở nhưng trình duyệt chưa hỗ trợ quay. Hãy cập nhật Safari/Chrome.');
    if(pendingClip.current)throw new Error('Hãy lưu video trước đó trước khi quay đơn mới.');
    if(settings.current.target==='drive'&&!settings.current.driveReady)throw new Error('Đăng nhập và kết nối Google Drive hoặc chọn Lưu vào máy trước khi quay.');
    const rendered=stampedMobileStream(source,value,settings.current.returns);
    try{await capture.current.start(rendered.stream,value,settings.current.returns,rendered.cleanup,settings.current.target);}catch(error){rendered.cleanup();throw error;}
    if(!mounted.current||document.visibilityState==='hidden'){
      const clip=await capture.current.stop();if(clip)await save(clip);
      throw new Error('Đã dừng quay vì trang không còn ở phía trước. Mở lại camera để tiếp tục.');
    }
    gate.current.begin(value);started.current=Date.now();setCode(value);setElapsed(0);setRecording(true);latest.current.onRecording(true);setStatus(`Đang quay #${value}`);void keepAwake();
    if(settings.current.sound)void sounds.current?.play('start');
    if('vibrate' in navigator)navigator.vibrate(60);
  }
  async function accept(value:string|null,manual=false){
    if(operation.current||pendingClip.current)return;
    const decision=manual?(value==='LEAVEIT'?'stop':capture.current.recording?(value===gate.current.current?'stop':'switch'):'start'):gate.current.decide(value,settings.current.autoSwitch);
    if(decision==='none'||!value)return;
    operation.current=true;setError('');
    try{if(decision==='stop'||decision==='switch')await finish();if((decision==='start'||decision==='switch')&&!pendingClip.current)await begin(value);}
    catch(error){setError(error instanceof Error?error.message:'Không quay được video.');}
    finally{operation.current=false;}
  }
  useEffect(()=>{
    mounted.current=true;let disposed=false;
    let reader:Worker|null=null;
    try{reader=new Worker('/studio/scanner-worker.js');worker.current=reader;}catch{setScanner('Không bật được bộ đọc mã. Bạn vẫn có thể dùng Nhập mã.');}
    const deadline=setTimeout(()=>{if(!scanReady.current&&mounted.current)setScanner('Chưa tải được bộ đọc mã. Có thể dùng Nhập mã.');},15000);
    if(reader)reader.onmessage=({data})=>{
      if(data.type==='ready'){scanReady.current=true;clearTimeout(deadline);setScanner('QR / mã vạch sẵn sàng');}
      else if(data.type==='result'||data.type==='error'){scanWaiter.current?.(data);scanWaiter.current=null;if(data.type==='error')setScanner('Bộ đọc gặp lỗi. Dùng Nhập mã hoặc tải lại trang.');}
    };
    if(reader)reader.onerror=()=>{scanReady.current=false;scanWaiter.current?.({code:null});scanWaiter.current=null;setScanner('Không bật được đọc mã. Dùng Nhập mã hoặc tải lại trang.');};
    const interval=setInterval(()=>{setTime(new Date().toLocaleString('vi-VN'));if(capture.current.recording)setElapsed(Math.floor((Date.now()-started.current)/1000));else if(gate.current.current&&!operation.current)void accept('LEAVEIT',true);},500);
    const visible=()=>{if(document.visibilityState==='hidden'&&capture.current.recording){void accept('LEAVEIT',true);setError('Đã dừng quay vì ứng dụng chuyển nền. Giữ màn hình sáng và trang này ở phía trước khi quay.');}else if(document.visibilityState==='visible'&&stream.current)void keepAwake();};
    document.addEventListener('visibilitychange',visible);
    const guard=(event:BeforeUnloadEvent)=>{if(capture.current.recording||pendingClip.current){event.preventDefault();event.returnValue='';}};
    window.addEventListener('beforeunload',guard);
    const ended=()=>{if(!disposed){setEnabled(false);setError('Camera đã ngắt. Bấm Bật camera để mở lại.');void accept('LEAVEIT',true);}};
    const timer=setInterval(()=>{const track=stream.current?.getVideoTracks()[0];if(track?.readyState==='ended')ended();},2000);
    return()=>{disposed=true;mounted.current=false;generation.current++;cameraAbort.current?.abort();clearTimeout(deadline);clearInterval(interval);clearInterval(timer);if(scanTimer.current)clearTimeout(scanTimer.current);reader?.terminate();scanReady.current=false;scanWaiter.current?.({code:null});scanWaiter.current=null;document.removeEventListener('visibilitychange',visible);window.removeEventListener('beforeunload',guard);stream.current?.getTracks().forEach(track=>track.stop());void wake.current?.release();sounds.current?.dispose();sounds.current=null;void capture.current.stop().then(clip=>{if(clip)void persistMobileClip(clip).catch(()=>downloadBlob(clip.blob,clip.info.filename));}).catch(()=>{});latest.current.onRecording(false);};
  },[]);
  useEffect(()=>()=>{if(preview)URL.revokeObjectURL(preview);},[preview]);
  useEffect(()=>{if(!last?.cloudOnly)return;let active=true;const update=()=>void getRecording(last.id,last.owner).then(row=>{if(!active)return;setLast(row);if(row.uploadStatus==='uploaded')setStatus('✓ Đã lưu lên Google Drive');else if(row.uploadStatus==='error'){setStatus('Chưa tải được lên Drive · bản dự phòng vẫn còn');setError(row.error||'Kiểm tra kết nối Google Drive trong mục Video.');}}).catch(()=>{});window.addEventListener('cam-recordings-changed',update);update();return()=>{active=false;window.removeEventListener('cam-recordings-changed',update);};},[last?.id,last?.cloudOnly,last?.owner]);
  function cancelOpening(){
    generation.current++;cameraAbort.current?.abort();cameraAbort.current=null;
    stream.current?.getTracks().forEach(track=>track.stop());stream.current=null;
    if(video.current)video.current.srcObject=null;
    operation.current=false;setOpening(false);setEnabled(false);setAudioActive(false);setStatus('Đã hủy mở camera. Có thể bấm bật lại.');
  }
  async function startCamera(nextFacing=facing){
    if(operation.current||capture.current.recording||saving||pendingClip.current)return;
    operation.current=true;setOpening(true);setError('');setOpeningStage('Đang xin quyền camera…');
    const id=++generation.current;cameraAbort.current?.abort();const attempt=new AbortController();cameraAbort.current=attempt;
    if(scanTimer.current)clearTimeout(scanTimer.current);
    stream.current?.getTracks().forEach(track=>track.stop());stream.current=null;setEnabled(false);setAudioActive(false);setTorch(false);setHasTorch(false);gate.current.reset();
    const current=()=>mounted.current&&generation.current===id&&!attempt.signal.aborted;
    try{
      if(!navigator.mediaDevices?.getUserMedia)throw new Error('Mở CamDongHang trực tiếp bằng HTTPS trên Safari hoặc Chrome để dùng camera.');
      const width=resolution==='1080'?1920:1280,height=resolution==='1080'?1080:720;
      const pending=openMobileCamera({facingMode:{ideal:nextFacing},width:{ideal:width},height:{ideal:height},frameRate:{ideal:30,max:30}},audio,{
        signal:attempt.signal,
        onVideo:async source=>{
          if(!current()||!video.current)throw new DOMException('Đã hủy mở camera.','AbortError');
          stream.current=source;setOpeningStage('Đang hiển thị camera…');
          await showMobilePreview(video.current,source,{signal:attempt.signal});
          if(!current())throw new DOMException('Đã hủy mở camera.','AbortError');
          setFacing(nextFacing);setEnabled(true);void keepAwake();
          try{setHasTorch(!!((source.getVideoTracks()[0] as TorchTrack).getCapabilities?.() as (MediaTrackCapabilities&{torch?:boolean})|undefined)?.torch);}catch{setHasTorch(false);}
        },
        onMicrophone:()=>{if(current())setOpeningStage('Đang xin quyền microphone…');}
      });
      // Request camera permission first; audio initialization cannot block that call.
      void soundPlayer().unlock();
      const result=await pending;
      if(!current()){result.stream.getTracks().forEach(track=>track.stop());return;}
      setAudioActive(result.stream.getAudioTracks().some(track=>track.readyState==='live'));
      if(result.microphoneMissing)setError('Camera đã bật nhưng microphone chưa dùng được. Cho phép Microphone trong cài đặt của trang; camera vẫn quay được khi chưa có tiếng.');
      setStatus('Chờ quét QR / mã vạch để tự động quay');
      scanTimer.current=setTimeout(()=>void scanLoop(id),300);
    }catch(error){
      if(current()){
        (stream.current as MediaStream|null)?.getTracks().forEach(track=>track.stop());stream.current=null;if(video.current)video.current.srcObject=null;
        setEnabled(false);setAudioActive(false);setError(mobileCameraError(error));setStatus('Chưa mở được camera. Kiểm tra thông báo rồi thử lại.');
      }
    }finally{if(mounted.current&&generation.current===id){operation.current=false;setOpening(false);}}
  }
  const frameCanvas=useRef<HTMLCanvasElement|null>(null),passes=useRef(0),confirmation=useRef({code:'',at:0});
  async function scanLoop(id:number){
    if(!mounted.current||generation.current!==id)return;
    const source=video.current;
    try{if(scanReady.current&&source&&source.readyState>=2&&!operation.current&&!pendingClip.current&&!scanBlocked.current){
      const canvas=frameCanvas.current??=document.createElement('canvas'),thorough=++passes.current%3===0;
      // Match the edge-to-edge preview: do not trigger on a code cropped off-screen.
      const fit=Math.max(source.clientWidth/source.videoWidth,source.clientHeight/source.videoHeight);
      const cropWidth=fit>0?Math.min(source.videoWidth,source.clientWidth/fit):source.videoWidth;
      const cropHeight=fit>0?Math.min(source.videoHeight,source.clientHeight/fit):source.videoHeight;
      const scale=Math.min(1,(thorough?1440:960)/Math.max(cropWidth,cropHeight));
      canvas.width=Math.max(1,Math.round(cropWidth*scale));canvas.height=Math.max(1,Math.round(cropHeight*scale));
      const ctx=canvas.getContext('2d',{willReadFrequently:true})!;ctx.drawImage(source,(source.videoWidth-cropWidth)/2,(source.videoHeight-cropHeight)/2,cropWidth,cropHeight,0,0,canvas.width,canvas.height);
      const imageData=ctx.getImageData(0,0,canvas.width,canvas.height);
      const result=await new Promise<{code:string|null;requiresConfirmation?:boolean}>(resolve=>{
        const timeout=setTimeout(()=>{scanWaiter.current=null;scanReady.current=false;setScanner('Bộ đọc phản hồi chậm. Dùng Nhập mã hoặc tải lại trang.');resolve({code:null});},8000);
        scanWaiter.current=data=>{clearTimeout(timeout);resolve(data);};
        worker.current!.postMessage({type:'scan',scanId:passes.current,data:{imageData,width:canvas.width,height:canvas.height,thorough}});
      });
      if(generation.current!==id)return;
      let found=result.code;
      if(found&&result.requiresConfirmation){const previous=confirmation.current;confirmation.current={code:found,at:Date.now()};if(previous.code!==found||Date.now()-previous.at>5000)found=null;}
      if(!scanBlocked.current)await accept(found);
    }}catch{if(mounted.current)setScanner('Không đọc được khung hình này. Dùng Nhập mã nếu cần.');}
    finally{if(mounted.current&&generation.current===id)scanTimer.current=setTimeout(()=>void scanLoop(id),capture.current.recording?650:350);}
  }
  async function flip(){if(!recording&&!opening)await startCamera(facing==='environment'?'user':'environment');}
  async function toggleTorch(){try{const track=stream.current?.getVideoTracks()[0];if(track){await track.applyConstraints({advanced:[{torch:!torch} as MediaTrackConstraintSet]});setTorch(!torch);}}catch{setError('Camera này không bật được đèn.');}}
  async function viewLast(){if(!last)return;try{setPreview(URL.createObjectURL(await recordingBlob(last)));}catch(error){setError(error instanceof Error?error.message:'Không mở được video.');}}
  async function shareLast(){if(!last)return;try{const blob=last.blob??await recordingBlob(last),file=new File([blob],last.filename,{type:blob.type});if(navigator.canShare?.({files:[file]}))await navigator.share({files:[file],title:last.code});else downloadBlob(blob,last.filename);}catch(error){if((error as Error).name!=='AbortError')setError('Chưa chia sẻ được video. Dùng Tải video.');}}
  const locked=recording||opening||saving;
  return <section className="mobile-studio" aria-label="Quay đơn bằng điện thoại">
    <div className="mobile-top"><span className="mobile-tag"><i aria-hidden="true">◉</i> CamDongHang</span><button aria-label="Cài đặt quay điện thoại" disabled={locked} onClick={()=>setShowSettings(!showSettings)}>⚙</button><button disabled={locked} onClick={onLibrary}>Video</button></div>
    <div className={`phone-camera ${recording?'is-recording':''}`}>
      <video ref={video} autoPlay muted playsInline aria-label="Camera quay đóng hàng"/>
      {enabled&&<><div className="phone-stamp"><span>{time}</span><b>{recording?code:'CamDongHang'}</b></div><div className="phone-quality">{recording&&<i/>}{resolution}p · 30 FPS · {opening?'Đang bật microphone…':audioActive?'Mic bật':'Không thu âm'}</div><div className="phone-scan-frame" aria-hidden="true"><i/><i/><i/><i/></div><span className="phone-timer">{clock(elapsed)}</span></>}
      {!enabled&&<div className="phone-welcome"><span className="phone-camera-symbol">◉</span><h1>Quay đơn bằng điện thoại</h1><p>Đặt máy cố định. Đưa QR hoặc mã vạch vào khung để tự bắt đầu quay.</p><button className="primary" disabled={opening} onClick={()=>void startCamera()}>{opening?openingStage:error?'Thử lại camera':'Bật camera sau'}</button>{opening&&<button onClick={cancelOpening}>Hủy mở camera</button>}{error&&<p className="phone-camera-help" role="alert">{error}</p>}<small>{opening?'Nếu có hộp hỏi quyền, chọn Cho phép Camera.':'Camera chỉ bật khi bạn cho phép.'}</small></div>}
    </div>
    <div className="phone-status" role="status"><i className={recording?'red':''}/>{recording?`Đang quay #${code}`:saving?'Đang lưu video…':opening?openingStage:status}</div>
    <div className="phone-reader">{scanner}</div>
    {enabled&&opening&&<button className="phone-cancel-opening" onClick={cancelOpening}>Hủy mở camera</button>}
    <div className="phone-storage" aria-label="Nơi lưu video khi quay xong"><button aria-pressed={storage.target==='device'} disabled={locked||storage.busy} onClick={()=>storage.onSelect('device')}>↓ Lưu vào máy</button><button aria-pressed={storage.target==='drive'} disabled={locked||storage.busy} onClick={()=>storage.onSelect('drive')}>{storage.busy?'Đang kết nối…':storage.driveLabel}</button></div>
    {storage.target==='drive'&&!storage.driveReady&&<p className="phone-save-hint">Hoàn tất kết nối Google Drive để quay, hoặc chọn Lưu vào máy.</p>}
    {last&&!recording&&<div className="phone-last-actions"><button className="phone-last" onClick={()=>void viewLast()}>✓ {last.code} · Xem lại</button><button onClick={()=>void recordingBlob(last).then(blob=>downloadBlob(blob,last.filename)).catch(()=>setError('Chưa tải được video.'))}>↓ Tải video</button><button onClick={()=>void shareLast()}>Chia sẻ / Lưu</button></div>}
    {error&&enabled&&<div className="phone-error" role="alert">{error}<button aria-label="Đóng thông báo điện thoại" onClick={()=>setError('')}>×</button></div>}
    {failedSave&&pendingClip.current&&<div className="row"><button disabled={saving} onClick={()=>void save(pendingClip.current!)}>Lưu lại video</button><button onClick={()=>downloadBlob(pendingClip.current!.blob,pendingClip.current!.info.filename)}>Tải bản dự phòng</button></div>}
    <div className="phone-controls"><button className={`phone-round ${torch?'active':''}`} aria-label={torch?'Tắt đèn':'Bật đèn'} disabled={!enabled||!hasTorch} onClick={()=>void toggleTorch()}>ϟ</button><button className={`phone-record ${recording?'recording':''}`} aria-label={recording?'Dừng quay và lưu':'Nhập mã để bắt đầu quay'} disabled={!enabled||opening||saving||(!recording&&storage.target==='drive'&&!storage.driveReady)} onClick={()=>{void soundPlayer().unlock();if(recording)void accept('LEAVEIT',true);else setManual(true);}}><span/></button><button className="phone-round" aria-label="Đổi camera trước sau" disabled={locked||!enabled} onClick={()=>void flip()}>{recording?'♙':'↻'}</button></div>
    <div className="phone-bottom"><button disabled={!enabled||locked||(storage.target==='drive'&&!storage.driveReady)} onClick={()=>{void soundPlayer().unlock();setManual(!manual);}}>⌨ Nhập mã</button><label className="phone-return"><input type="checkbox" checked={returns} disabled={locked} onChange={event=>setReturns(event.target.checked)}/> Hàng hoàn</label></div>
    {manual&&<form className="phone-manual" onSubmit={event=>{event.preventDefault();void soundPlayer().unlock();const value=manualCode.trim();if(value){setManual(false);setManualCode('');void accept(value,true);}}}><div className="phone-sheet-title"><label htmlFor="mobile-order-code">Mã vận đơn</label><button type="button" aria-label="Đóng nhập mã" onClick={()=>setManual(false)}>×</button></div><input id="mobile-order-code" autoFocus value={manualCode} onChange={event=>setManualCode(event.target.value)} placeholder="Nhập mã vận đơn…" autoComplete="off"/><button className="primary" type="submit" disabled={!manualCode.trim()}>Bắt đầu quay</button></form>}
    {showSettings&&<div className="phone-settings"><h2>Cài đặt điện thoại</h2><label>Độ phân giải<select value={resolution} onChange={event=>setResolution(event.target.value)}><option value="720">720p · ưu tiên mượt</option><option value="1080">1080p · nhãn rõ hơn</option></select></label><label><input type="checkbox" checked={audio} onChange={event=>setAudio(event.target.checked)}/> Ghi âm microphone</label><label><input type="checkbox" checked={sound} onChange={event=>{setSound(event.target.checked);if(event.target.checked){void soundPlayer().unlock().then(()=>sounds.current?.play('start'));}}}/> Tiếng báo bắt đầu / dừng quay</label><button onClick={()=>void testSound()}>▶ Thử âm thanh</button><label><input type="checkbox" checked={autoSwitch} onChange={event=>setAutoSwitch(event.target.checked)}/> Mã vận đơn mới tự chuyển sang video mới</label><p>Quét lại cùng mã sau khi đưa nhãn ra khỏi khung để kết thúc, hoặc bấm nút vuông. QR LEAVEIT cũng dừng quay.</p><p>Quay xong sẽ tự tải xuống máy hoặc tải lên Google Drive theo lựa chọn trên màn quay. Trên iPhone, video tải xuống nằm trong Tệp / Downloads; muốn lưu vào Ảnh, bấm Chia sẻ / Lưu rồi chọn Lưu video.</p><p>Giữ trang này ở phía trước và màn hình sáng khi quay. Đèn, giữ sáng và chia sẻ tùy khả năng trình duyệt.</p><button className="primary" onClick={()=>{setShowSettings(false);if(enabled)void startCamera();}}>Áp dụng</button><button disabled={locked} onClick={onDesktop}>Giao diện nhiều camera</button></div>}
    {preview&&last&&<div className="phone-playback" role="dialog" aria-modal="true" aria-label={`Xem video ${last.code}`}><header><button onClick={()=>setPreview('')}>← Quay lại</button><strong>{last.code}</strong></header><video src={preview} controls playsInline autoPlay/><div className="row"><button className="primary" onClick={()=>void recordingBlob(last).then(blob=>downloadBlob(blob,last.filename)).catch(()=>setError('Không tải được video.'))}>↓ Tải video</button><button onClick={()=>void shareLast()}>Chia sẻ</button></div></div>}
  </section>;
}

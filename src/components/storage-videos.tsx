'use client';
import {useEffect,useMemo,useRef,useState} from 'react';
import {exportVideos} from '@/lib/export-videos';
import {downloadBlob,getRecording,recordingBlob,removeCachedVideo,retryUploads,updateRecording,saveRecordingsDirect,type DirectSaveProgress,type DirectoryHandle,type RecordingSummary} from '@/lib/storage';
import type {ArchiveProgress} from '@/lib/video-archive';

export function bytesLabel(bytes:number){return bytes>=1073741824?`${(bytes/1073741824).toFixed(2)} GB`:`${(bytes/1048576).toFixed(1)} MB`;}
export function dayKey(row:Pick<RecordingSummary,'folder'|'createdAt'>){
  const folder=row.folder.match(/^(\d{2})-(\d{2})-(\d{4})$/);
  if(folder)return `${folder[3]}-${folder[2]}-${folder[1]}`;
  const date=new Date(row.createdAt);return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
}
function dayLabel(key:string){return key.split('-').reverse().join('/');}
export default function StorageVideos({records,directory,driveEmail,recording,onRefresh,onBusyChange}:{records:RecordingSummary[];directory:DirectoryHandle|null;driveEmail:string;recording:boolean;onRefresh:()=>Promise<void>;onBusyChange:(busy:boolean)=>void}){
  const [selected,setSelected]=useState<Set<string>>(new Set()),[day,setDay]=useState(''),[limit,setLimit]=useState(100),[level,setLevel]=useState<0|6>(0),[working,setWorking]=useState(false),[message,setMessage]=useState(''),[progress,setProgress]=useState<ArchiveProgress|null>(null);
  const controller=useRef<AbortController|null>(null),mounted=useRef(true);
  const [scope,setScope]=useState('all'),[directProgress,setDirectProgress]=useState<DirectSaveProgress|null>(null);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;controller.current?.abort();};},[]);
  useEffect(()=>{if(recording)controller.current?.abort();},[recording]);
  useEffect(()=>{setLimit(100);},[day]);
  const groups=useMemo(()=>{const map=new Map<string,{count:number;bytes:number}>();for(const row of records){const key=dayKey(row),group=map.get(key)||{count:0,bytes:0};group.count++;group.bytes+=row.size;map.set(key,group);}return [...map].sort(([a],[b])=>b.localeCompare(a));},[records]);
  const visible=useMemo(()=>records.filter(row=>!day||dayKey(row)===day),[records,day]);
  const chosen=records.filter(row=>selected.has(row.id));
  const directRows=scope==='selected'?chosen:scope==='day'?(day?visible:[]):records;
  const directLabel=scope==='selected'?`các video đã chọn (${chosen.length})`:scope==='day'?`video ngày ${day?dayLabel(day):'đã chọn'}`:'tất cả video';
  const allVisible=visible.length>0&&visible.every(row=>selected.has(row.id));
  function toggle(id:string){setScope('selected');setSelected(previous=>{const next=new Set(previous);if(next.has(id))next.delete(id);else next.add(id);return next;});}
  function toggleDay(){setScope('selected');setSelected(previous=>{const next=new Set(previous);for(const row of visible){if(allVisible)next.delete(row.id);else next.add(row.id);}return next;});}
  async function action(fn:()=>Promise<void>){if(working)return;setWorking(true);onBusyChange(true);setMessage('');try{await fn();await onRefresh();}catch(error){if(mounted.current)setMessage(error instanceof Error?error.message:'Thao tác chưa thành công.');}finally{if(mounted.current)setWorking(false);onBusyChange(false);}}
  function startExport(rows:RecordingSummary[],label:string){
    if(recording||working||!rows.length)return;
    const abort=new AbortController();controller.current=abort;
    setProgress({done:0,total:rows.length,bytes:0,totalBytes:rows.reduce((sum,row)=>sum+row.size,0),filename:'Đang chuẩn bị…',skipped:0});
    // Start directly from this click; the save picker must precede any async work.
    const job=exportVideos(rows,`CamDongHang-${label}-${Date.now()}.zip`,{directory,level,signal:abort.signal,onProgress:value=>{if(mounted.current)setProgress(value);}});
    void action(async()=>{try{const result=await job;setMessage(`Đã xuất ${result.saved} video vào ZIP.${result.skipped.length?` Có ${result.skipped.length} video không đọc được, xem CamDongHang-bao-cao.json trong ZIP.`:''}`);}catch(error){if(error instanceof DOMException&&error.name==='AbortError')setMessage('Đã hủy xuất ZIP. Các video gốc vẫn được giữ nguyên.');else throw error;}finally{controller.current=null;setProgress(null);}});
  }
  function startDirect(destination:'folder'|'downloads'){
    if(working||recording||!directRows.length||destination==='folder'&&!directory)return;
    const abort=new AbortController();controller.current=abort;
    const job=saveRecordingsDirect(directRows.map(row=>row.id),destination==='folder'?directory:null,{signal:abort.signal,onProgress:value=>{if(mounted.current)setDirectProgress(value);}});
    void action(async()=>{try{
      const result=await job;
      let text=destination==='folder'?`Đã lưu ${result.saved} video vào thư mục ${directory?.name}.${result.existing?` ${result.existing} video đã có sẵn trong thư mục.`:''}`:`Đã gửi ${result.downloads} video tới danh sách tải xuống. Kiểm tra Downloads; trình duyệt có thể yêu cầu cho phép tải nhiều tệp.`;
      if(result.cancelled)text+=' Đã dừng theo yêu cầu.';
      if(result.failed.length)text+=` Chưa lưu hết: ${result.failed[0].filename} — ${result.failed[0].error}`;
      setMessage(text);
    }finally{controller.current=null;setDirectProgress(null);}});
  }
  return <section className="video-library"><h3>Video trên máy / trình duyệt này <span className="count">{records.length}</span></h3>
    <p>Lưu thẳng các file video ra thư mục hoặc Downloads, không cần nén. Tự lưu video mới vào thư mục đã chọn vẫn hoạt động như cũ.</p>
    <div className="export-controls"><label>Ngày quay<select aria-label="Lọc video theo ngày" value={day} onChange={event=>{setDay(event.target.value);setScope(event.target.value?'day':'all');}} disabled={working}><option value="">Tất cả ngày · {records.length} video</option>{groups.map(([key,group])=><option key={key} value={key}>{dayLabel(key)} · {group.count} video · {bytesLabel(group.bytes)}</option>)}</select></label>
    <label>Video cần lưu<select aria-label="Chọn phạm vi lưu video" value={scope} onChange={event=>setScope(event.target.value)} disabled={working}><option value="all">Tất cả video ({records.length})</option><option value="day">Ngày đang chọn ({day?visible.length:0})</option><option value="selected">Các video đã tích chọn ({chosen.length})</option></select></label></div>
    <div className="row direct-save-buttons"><button className="primary" disabled={working||recording||!directory||!directRows.length} onClick={()=>startDirect('folder')}>Lưu {directLabel} vào thư mục đã chọn</button><button disabled={working||recording||!directRows.length} onClick={()=>startDirect('downloads')}>Tải {directLabel} xuống Downloads</button></div>
    <p className="hint">{directory?`Thư mục nhận: ${directory.name}. `:'Chọn thư mục lưu ở phía trên để lưu trực tiếp. '}File đã có trong thư mục sẽ được bỏ qua. Bản trong trình duyệt được giữ lại; chỉ giải phóng sau khi bạn kiểm tra đủ video. Với Downloads, cho phép tải nhiều tệp nếu trình duyệt hỏi; thư mục nhận theo cài đặt tải xuống của trình duyệt.</p>
    {directProgress&&<div className="export-progress" role="status"><strong>Đang lưu trực tiếp video</strong><p>{directProgress.done}/{directProgress.total} video</p><progress max={Math.max(1,directProgress.total)} value={directProgress.done}/><small>{directProgress.filename}</small><button onClick={()=>controller.current?.abort()}>Dừng lưu</button></div>}
    <details className="zip-options"><summary>Tải ZIP (tùy chọn)</summary><div className="export-controls">
    <label>Cách tạo ZIP<select aria-label="Cách nén ZIP" value={level} onChange={event=>setLevel(Number(event.target.value) as 0|6)} disabled={working}><option value={0}>Nhanh · gom ZIP, không nén lại video</option><option value={6}>Nén ZIP · dùng CPU máy này</option></select></label></div>
    <p className="hint">Video đã được nén sẵn nên nén ZIP thường giảm ít dung lượng. Chrome/Edge ghi ZIP từng phần thẳng ra ổ đĩa, hỗ trợ ZIP lớn hơn 4 GB. Trình duyệt khác tải ZIP tối đa 512 MB mỗi lần.</p>
    <div className="row export-buttons"><button disabled={working||recording||!records.length} onClick={()=>startExport(records,'tat-ca')}>Tải toàn bộ (ZIP)</button><button disabled={working||recording||!day||!visible.length} onClick={()=>startExport(visible,day)}>Tải ngày đã chọn (ZIP)</button><button className="primary" disabled={working||recording||!chosen.length} onClick={()=>startExport(chosen,'da-chon')}>Tải các video đã chọn ({chosen.length})</button></div>
    {recording&&<p className="hint">Dừng quay trước khi xuất ZIP để ưu tiên tài nguyên cho camera.</p>}
    {progress&&<div className="export-progress" role="status"><strong>Đang tạo ZIP trên máy này</strong><p>{progress.done}/{progress.total} video · {bytesLabel(progress.bytes)} / {bytesLabel(progress.totalBytes)}</p><progress max={Math.max(1,progress.totalBytes)} value={progress.bytes}/><small>{progress.filename}</small>{progress.skipped>0&&<p>Có {progress.skipped} video thiếu bản gốc.</p>}<button onClick={()=>controller.current?.abort()}>Hủy xuất ZIP</button></div>}
    </details>
    {recording&&<p className="hint">Dừng quay trước khi lưu hàng loạt để ưu tiên camera.</p>}
    {message&&<p className="export-result" role="status">{message}</p>}
    <div className="selection-bar"><label><input type="checkbox" aria-label="Chọn tất cả video trong bộ lọc" checked={allVisible} disabled={working||!visible.length} onChange={toggleDay}/> Chọn tất cả {day?'trong ngày':'trong danh sách'} ({visible.length})</label><span>{chosen.length} đã chọn · {bytesLabel(chosen.reduce((sum,row)=>sum+row.size,0))}</span><button disabled={working||!selected.size} onClick={()=>setSelected(new Set())}>Bỏ chọn</button></div>
    {!visible.length?<p>Không có video trong ngày này.</p>:visible.slice(0,limit).map(row=><article className="record selectable-record" key={row.id}><label className="record-select"><input type="checkbox" checked={selected.has(row.id)} aria-label={`Chọn video ${row.filename}`} disabled={working} onChange={()=>toggle(row.id)}/></label><div className="record-body"><strong>{row.code}</strong><small>{row.filename}</small><small>{new Date(row.createdAt).toLocaleString('vi-VN')} · {bytesLabel(row.size)} · {row.duration}s</small>
      <span className={row.localSaved?'success':'hint'}>{row.localSaved?'✓ Đã lưu vào thư mục':row.hasBlob?'Còn bản gốc trong trình duyệt':'Không còn bản gốc trong trình duyệt'}</span>{row.driveId&&<small className="success">✓ Đã lưu Drive</small>}{row.localSaveError&&<small className="error">Lưu thư mục: {row.localSaveError}</small>}{row.error&&<small className="error">{row.error}</small>}
      <div className="row"><button disabled={working} onClick={()=>void action(async()=>{const full=await getRecording(row.id);downloadBlob(await recordingBlob(full),full.filename);})}>Tải xuống</button>{row.driveUrl&&<a className="button" href={row.driveUrl} target="_blank" rel="noopener noreferrer">Mở Drive</a>}{driveEmail&&!row.driveId&&<button disabled={working} onClick={()=>void action(async()=>{const full=await getRecording(row.id);full.uploadStatus='queued';await updateRecording(full);await retryUploads();})}>Tải Drive</button>}{row.hasBlob&&(row.localSaved||row.driveId)&&<button disabled={working} onClick={()=>void action(async()=>removeCachedVideo(await getRecording(row.id)))}>Giải phóng bản dự phòng</button>}</div></div></article>)}
    {visible.length>limit&&<button disabled={working} onClick={()=>setLimit(value=>value+100)}>Hiện thêm 100 video ({Math.min(limit,visible.length)}/{visible.length})</button>}
  </section>;
}

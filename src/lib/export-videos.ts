import {downloadBlob,type DirectoryHandle,type RecordingSummary} from './storage';
import type {ArchiveProgress,ArchiveResult} from './video-archive';

type ExportFile={createWritable():Promise<{write(chunk:Uint8Array):Promise<void>;close():Promise<void>;abort():Promise<void>}>};
type SavePicker=(options:{suggestedName:string;types:{description:string;accept:Record<string,string[]>}[]})=>Promise<ExportFile>;
const fallbackLimit=512*1024*1024;
export function exportVideos(rows:RecordingSummary[],name:string,options:{directory:DirectoryHandle|null;level:0|6;signal:AbortSignal;onProgress:(progress:ArchiveProgress)=>void}):Promise<ArchiveResult>{
  if(!rows.length)return Promise.reject(new Error('Chưa chọn video nào.'));
  const picker=(window as unknown as {showSaveFilePicker?:SavePicker}).showSaveFilePicker;
  // Invoke the picker before the first await: browsers require an active click.
  let target:Promise<ExportFile>|null;
  try{target=picker?picker({suggestedName:name,types:[{description:'ZIP video CamDongHang',accept:{'application/zip':['.zip']}}]}):null;}
  catch(error){return Promise.reject(error);}
  const total=rows.reduce((sum,row)=>sum+row.size,0);
  if(!target&&total+rows.length*1024>fallbackLimit)return Promise.reject(new Error('Để xuất ZIP lớn hơn 512 MB trực tiếp ra ổ đĩa, mở bằng Chrome/Edge trên máy tính. Hoặc chọn ít video hơn để chia nhiều ZIP.'));
  return run();
  async function run(){
    const file=await target;options.signal.throwIfAborted();
    const writable=file?await file.createWritable():null;
    let worker:Worker|undefined,finished=false,bytes=0,cancel:(()=>void)|undefined;const chunks:BlobPart[]=[];
    const abortOutput=async()=>{try{await writable?.abort();}catch{}chunks.length=0;};
    try{
      const result=await new Promise<ArchiveResult>((resolve,reject)=>{
        worker=new Worker('/video-export-worker.js');
        const fail=(error:Error)=>{if(finished)return;finished=true;worker?.terminate();reject(error);};
        cancel=()=>fail(new DOMException('Đã hủy xuất ZIP.','AbortError'));
        options.signal.addEventListener('abort',cancel,{once:true});
        if(options.signal.aborted){cancel();return;}
        worker.onerror=event=>fail(new Error(event.message||'Không khởi động được bộ xuất ZIP. Tải lại trang rồi thử lại.'));
        worker.onmessage=async({data})=>{
          if(finished)return;
          try{
            if(data.type==='progress')options.onProgress(data.progress);
            if(data.type==='chunk'){
              if(writable)await writable.write(data.chunk);
              else{bytes+=data.chunk.byteLength;if(bytes>fallbackLimit)throw new Error('ZIP vượt giới hạn bộ nhớ tải xuống. Dùng Chrome/Edge để ghi ZIP trực tiếp ra ổ đĩa.');chunks.push(data.chunk);}
              if(!finished)worker?.postMessage({type:'ack',sequence:data.sequence});
            }
            if(data.type==='error')fail(new Error(data.error));
            if(data.type==='done'){finished=true;resolve(data.result);}
          }catch(error){fail(error instanceof Error?error:new Error('Không ghi được ZIP. Kiểm tra dung lượng ổ đĩa.'));}
        };
        worker.postMessage({type:'start',rows:rows.map(({id,owner,filename,folder,size,createdAt})=>({id,owner,filename,folder,size,createdAt})),owner:rows[0].owner,directory:options.directory,level:options.level});
      });
      options.signal.throwIfAborted();
      if(writable)await writable.close();else downloadBlob(new Blob(chunks,{type:'application/zip'}),name);
      return result;
    }catch(error){await abortOutput();throw error;}
    finally{worker?.terminate();if(cancel)options.signal.removeEventListener('abort',cancel);chunks.length=0;}
  }
}

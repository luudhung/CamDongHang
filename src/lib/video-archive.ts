import {BlobReader,TextReader,ZipWriter} from '@zip.js/zip.js';
import type {RecordingSummary} from './storage';

export type ArchiveProgress={done:number;total:number;bytes:number;totalBytes:number;filename:string;skipped:number};
export type ArchiveResult={saved:number;skipped:{filename:string;error:string}[]};
export type ArchiveRecord=Pick<RecordingSummary,'id'|'owner'|'filename'|'folder'|'size'|'createdAt'>;
function pathPart(value:string){const clean=value.replace(/[\\/:*?"<>|\x00-\x1f]/g,'_').replace(/^\.+|[. ]+$/g,'').slice(0,180);return clean||'video';}
export async function writeVideoArchive(rows:ArchiveRecord[],sink:WritableStream<Uint8Array>,read:(row:ArchiveRecord)=>Promise<Blob>,options:{level:0|6;signal?:AbortSignal;onProgress?:(progress:ArchiveProgress)=>void}):Promise<ArchiveResult>{
  const totalBytes=rows.reduce((sum,row)=>sum+row.size,0),skipped:ArchiveResult['skipped']=[],included:{filename:string;path:string;bytes:number}[]=[],names=new Set<string>();
  const archive=new ZipWriter(sink,{zip64:true,level:options.level,useWebWorkers:false,bufferedWrite:false});
  let processed=0;
  for(const [index,row] of rows.entries()){
    options.signal?.throwIfAborted();
    const notify=(bytes=0)=>options.onProgress?.({done:index,total:rows.length,bytes:processed+bytes,totalBytes,filename:row.filename,skipped:skipped.length});
    notify();let blob:Blob;
    // Missing originals are reported; a ZIP write/compression error aborts the whole output.
    try{blob=await read(row);}catch(error){options.signal?.throwIfAborted();skipped.push({filename:row.filename,error:error instanceof Error?error.message:'Không tìm thấy bản video trên máy này.'});processed+=row.size;notify();continue;}
    let name=`${pathPart(row.folder)}/${pathPart(row.filename)}`;
    if(names.has(name))name=`${pathPart(row.folder)}/${pathPart(row.id)}_${pathPart(row.filename)}`;
    names.add(name);
    await archive.add(name,new BlobReader(blob),{signal:options.signal,lastModDate:new Date(row.createdAt),onprogress:bytes=>notify(Math.min(row.size,bytes))});
    included.push({filename:row.filename,path:name,bytes:blob.size});processed+=row.size;
  }
  options.signal?.throwIfAborted();
  if(!included.length)throw new Error('Không có video gốc nào còn đọc được trên trình duyệt/thư mục của máy này. Nếu đã lưu Drive, hãy tải từ Drive.');
  await archive.add('CamDongHang-bao-cao.json',new TextReader(JSON.stringify({createdAt:new Date().toISOString(),requested:rows.length,saved:included.length,included,skipped},null,2)),{signal:options.signal});
  await archive.close();
  options.onProgress?.({done:rows.length,total:rows.length,bytes:totalBytes,totalBytes,filename:'Hoàn tất',skipped:skipped.length});
  return {saved:included.length,skipped};
}

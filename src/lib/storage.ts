import {openDB,type DBSchema,type IDBPDatabase} from 'idb';
import {getClient,session,driveToken} from './config';
export type Recording={id:string;owner:string;filename:string;code:string;cameraId:number;employee:string;duration:number;size:number;mime:string;createdAt:string;folder:string;blob?:Blob;localSaved:boolean;localSaveError?:string;cloudOnly?:boolean;driveId?:string;driveUrl?:string;uploadStatus:'local'|'queued'|'uploading'|'uploaded'|'error';error?:string};
export type RecordingSummary=Omit<Recording,'blob'>&{hasBlob:boolean};
interface LocalDB extends DBSchema {
  recordings:{key:string;value:Recording;indexes:{owner:string}};
  preferences:{key:string;value:unknown};
}
let databasePromise:Promise<IDBPDatabase<LocalDB>>|undefined;
export function db(){return databasePromise??=openDB<LocalDB>('camdonghang-web',1,{upgrade(database){
  const store=database.createObjectStore('recordings',{keyPath:'id'});store.createIndex('owner','owner');
  database.createObjectStore('preferences');
}});}
export async function owner(){return (await session())?.user.id||'guest';}
export async function preference<T>(key:string,fallback:T):Promise<T>{return ((await db()).get('preferences',`${await owner()}:${key}`)).then(value=>value===undefined?fallback:value as T);}
export async function setPreference(key:string,value:unknown){await(await db()).put('preferences',value,`${await owner()}:${key}`);}
export async function listRecordings(){return(await db()).getAllFromIndex('recordings','owner',await owner());}
// Do not retain all video blobs in React state while listing thousands of clips.
export async function listRecordingSummaries():Promise<RecordingSummary[]>{
  const database=await db(),who=await owner(),rows:RecordingSummary[]=[];
  let cursor=await database.transaction('recordings').store.index('owner').openCursor(who);
  while(cursor){const {blob,...metadata}=cursor.value;rows.push({...metadata,hasBlob:!!blob});cursor=await cursor.continue();}
  return rows;
}
export async function getRecording(id:string,expectedOwner?:string){
  const who=expectedOwner??await owner(),row=await(await db()).get('recordings',id);
  if(!row||row.owner!==who)throw new Error('Không tìm thấy video trong tài khoản trên máy này.');
  return row;
}
export async function syncMetadata(row:Recording){
  if(row.owner==='guest') return;
  const client=await getClient();if(!client)return;
  const current=await session();if(current?.user.id!==row.owner)return;
  const {error}=await client.from('recordings').upsert({id:row.id,user_id:row.owner,filename:row.filename,code:row.code,camera_id:row.cameraId,employee:row.employee,duration:row.duration,size:row.size,mime:row.mime,created_at:row.createdAt,drive_file_id:row.driveId||null,drive_url:row.driveUrl||null,upload_status:row.uploadStatus});
  if(error) throw error;
}
export async function updateRecording(row:Recording){await(await db()).put('recordings',row);window.dispatchEvent(new Event('cam-recordings-changed'));void syncMetadata(row).catch(error=>console.warn('Chưa đồng bộ thông tin video:',error.message));}
export type DirectoryHandle={name:string;queryPermission(options:{mode:string}):Promise<string>;requestPermission(options:{mode:string}):Promise<string>;getDirectoryHandle(name:string,options?:{create:boolean}):Promise<DirectoryHandle>;getFileHandle(name:string,options?:{create:boolean}):Promise<{createWritable():Promise<{write(blob:Blob):Promise<void>;close():Promise<void>;abort?():Promise<void>}>;getFile():Promise<File>}>};
export type DirectoryStatus={handle:DirectoryHandle|null;permission:string;error?:string};
export async function directoryStatus():Promise<DirectoryStatus>{
  const handle=await preference<DirectoryHandle|null>('directory',null);
  if(!handle)return {handle:null,permission:'none'};
  try{return {handle,permission:await handle.queryPermission({mode:'readwrite'})};}
  catch{return {handle,permission:'error',error:'Thư mục không còn truy cập được. Kiểm tra ổ đĩa hoặc chọn lại thư mục.'};}
}
// The request must be made directly inside a click, before any IndexedDB/auth await.
export async function renewDirectoryPermission(handle:DirectoryHandle){
  if(await handle.requestPermission({mode:'readwrite'})!=='granted')throw new Error('Chưa được cấp quyền ghi. Video vẫn được giữ trong trình duyệt.');
}
export async function chooseDirectory(){
  const picker=(window as unknown as {showDirectoryPicker?:(options:{mode:string})=>Promise<DirectoryHandle>}).showDirectoryPicker;
  if(!picker)throw new Error('Trình duyệt này chưa hỗ trợ chọn thư mục. Dùng Chrome/Edge hoặc tải video bằng nút Tải xuống.');
  const handle=await picker({mode:'readwrite'});
  await setPreference('directory',handle);return handle.name;
}
function safeName(name:string){return name.replace(/[\\/:*?"<>|\x00-\x1f]/g,'_').slice(0,150);}
async function writeVideo(directory:DirectoryHandle,row:Recording){
  if(await directory.queryPermission({mode:'readwrite'})!=='granted')throw new Error('Quyền ghi thư mục đã hết. Bấm Cấp lại quyền trong Lưu trữ.');
  const blob=await recordingBlob(row);
  const file=await directory.getFileHandle(row.filename,{create:true}),writable=await file.createWritable();
  try{await writable.write(blob);await writable.close();}catch(error){try{await writable.abort?.();}catch{}throw error;}
}
async function updateLocalResult(id:string,who:string,success:boolean,message?:string){
  const tx=(await db()).transaction('recordings','readwrite'),latest=await tx.store.get(id);
  if(latest?.owner===who){latest.localSaved=success;latest.localSaveError=message;
    // Migrate the old shared error field without clobbering a concurrent Drive error.
    if(latest.uploadStatus==='local')latest.error=undefined;
    await tx.store.put(latest);
  }
  await tx.done;window.dispatchEvent(new Event('cam-recordings-changed'));
}
export type DirectSaveProgress={done:number;total:number;filename:string};
export type DirectSaveResult={saved:number;existing:number;downloads:number;failed:{filename:string;error:string}[];cancelled:boolean};
export function saveRecordingsDirect(ids:string[],directory:DirectoryHandle|null,options:{signal?:AbortSignal;onProgress?:(progress:DirectSaveProgress)=>void}={}):Promise<DirectSaveResult>{
  // Request access to the remembered handle in the click, before reading IndexedDB.
  let permission:Promise<void>;
  try{permission=directory?renewDirectoryPermission(directory):Promise.resolve();}
  catch(error){return Promise.reject(error);}
  return run();
  async function run(){
    await permission;
    const who=await owner(),unique=[...new Set(ids)];
    const result:DirectSaveResult={saved:0,existing:0,downloads:0,failed:[],cancelled:false};
    for(const [index,id] of unique.entries()){
      if(options.signal?.aborted){result.cancelled=true;break;}
      if(await owner()!==who)throw new Error('Tài khoản đã thay đổi. Đã dừng lưu video.');
      let row:Recording;
      try{row=await getRecording(id,who);}catch(error){result.failed.push({filename:id,error:error instanceof Error?error.message:'Không tìm thấy video.'});continue;}
      options.onProgress?.({done:index,total:unique.length,filename:row.filename});
      try{
        let exists=false;
        if(directory&&row.localSaved){try{exists=(await(await directory.getFileHandle(row.filename)).getFile()).size===row.size;}catch{/* Recover from the browser copy if the disk file disappeared. */}}
        if(exists)result.existing++;
        else if(directory){await writeVideo(directory,row);await updateLocalResult(row.id,who,true);result.saved++;}
        else{
          const blob=await recordingBlob(row);
          if(options.signal?.aborted){result.cancelled=true;break;}
          downloadBlob(blob,row.filename);result.downloads++;
          // Respect browser download throttling; request many small downloads sequentially.
          await new Promise(resolve=>setTimeout(resolve,200));
        }
      }catch(error){
        const message=error instanceof Error?error.message:'Không lưu được video. Kiểm tra dung lượng ổ đĩa.';
        result.failed.push({filename:row.filename,error:message});
        if(directory){await updateLocalResult(row.id,who,false,message);break;}
      }
      options.onProgress?.({done:index+1,total:unique.length,filename:row.filename});
    }
    return result;
  }
}
export async function retryLocalSaves(ids:string[],directory:DirectoryHandle,onProgress?:(done:number,total:number)=>void,signal?:AbortSignal){
  const who=await owner();let saved=0;const failures:{id:string;error:string}[]=[];
  for(const [index,id] of [...new Set(ids)].entries()){
    signal?.throwIfAborted();if(await owner()!==who)throw new Error('Tài khoản đã thay đổi. Đã dừng lưu lại video.');
    const row=await getRecording(id,who);if(row.localSaved){onProgress?.(index+1,ids.length);continue;}
    try{await writeVideo(directory,row);await updateLocalResult(id,who,true);saved++;}
    catch(error){const message=error instanceof Error?error.message:'Không ghi được video. Kiểm tra dung lượng trống và thư mục.';await updateLocalResult(id,who,false,message);failures.push({id,error:message});
      // Avoid retrying every clip against a revoked handle or a full/offline disk.
      break;
    }
    onProgress?.(index+1,ids.length);
  }
  return {saved,failures};
}
export type RecordingDestination='device'|'drive';
export async function saveRecording(blob:Blob,info:{filename:string;code:string;cameraId:number;employee:string;duration:number},recordingOwner?:string,options:{destination?:RecordingDestination}={}){
  const who=recordingOwner??await owner(),now=new Date();
  // Phone destination belongs to this clip; do not change desktop storage preferences.
  const localSave=options.destination?options.destination==='device':await(await db()).get('preferences',`${who}:localSave`)!==false;
  const autoDrive=options.destination?options.destination==='drive':!!await(await db()).get('preferences',`${who}:autoDrive`);
  const id=crypto.randomUUID();const parts=info.filename.split('.');const ext=parts.pop()||'webm';
  const filename=safeName(`${parts.join('.')}_${now.getHours().toString().padStart(2,'0')}${now.getMinutes().toString().padStart(2,'0')}${now.getSeconds().toString().padStart(2,'0')}_${id.slice(0,6)}.${ext}`);
  const row:Recording={...info,id,owner:who,filename,size:blob.size,mime:blob.type,createdAt:now.toISOString(),folder:`${String(now.getDate()).padStart(2,'0')}-${String(now.getMonth()+1).padStart(2,'0')}-${now.getFullYear()}`,blob,localSaved:false,cloudOnly:!localSave&&autoDrive&&who!=='guest',uploadStatus:'local'};
  // Persist before any upload/download: network failures cannot discard a completed clip.
  await updateRecording(row);
  const directory=await(await db()).get('preferences',`${who}:directory`) as DirectoryHandle|null;
  if(!row.cloudOnly&&directory){try{
    await writeVideo(directory,row);row.localSaved=true;
  }catch(error){row.localSaveError=error instanceof Error?error.message:'Không ghi được vào thư mục. Kiểm tra dung lượng và ổ đĩa.';if(options.destination==='device')downloadBlob(blob,filename);}}
  else if(!row.cloudOnly){downloadBlob(blob,filename);}
  if(autoDrive&&who!=='guest')row.uploadStatus='queued';
  await updateRecording(row);void runUploadQueue();return row;
}
export function downloadBlob(blob:Blob,filename:string){const url=URL.createObjectURL(blob);const anchor=document.createElement('a');anchor.href=url;anchor.download=filename;document.body?.appendChild(anchor);anchor.click();anchor.remove?.();setTimeout(()=>URL.revokeObjectURL(url),60000);}
export async function recordingBlob(row:Recording):Promise<Blob>{
  if(row.blob)return row.blob;
  const directory=await(await db()).get('preferences',`${row.owner}:directory`) as DirectoryHandle|null;
  if(directory){
    try{
      if(await directory.queryPermission({mode:'readwrite'})!=='granted')throw new Error('Cần cấp lại quyền thư mục lưu trên máy trong Lưu trữ.');
      return(await directory.getFileHandle(row.filename)).getFile();
    }catch(error){if(!row.driveId)throw error;}
  }
  if(row.driveId)return driveRecordingBlob(row.driveId);
  throw new Error('Video nằm trên máy đã quay. Mở liên kết Drive nếu đã tải lên.');
}
export async function driveRecordingBlob(fileId:string){
  const {accessToken}=await driveToken();const response=await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,{headers:{Authorization:`Bearer ${accessToken}`}});
  if(!response.ok)throw new Error('Không tải lại được video từ Drive. Hãy kiểm tra quyền và file trên Drive.');
  return response.blob();
}
export async function downloadAllRecordings(onProgress:(done:number,total:number)=>void){
  const rows=await listRecordings();if(!rows.length)throw new Error('Trình duyệt này chưa có video để tải.');
  const picker=(window as unknown as {showDirectoryPicker?:(options:{mode:string})=>Promise<DirectoryHandle>}).showDirectoryPicker;
  if(!picker)throw new Error('Hãy dùng Chrome hoặc Edge để chọn thư mục tải tất cả video.');
  const target=await picker({mode:'readwrite'});let done=0;const failed:string[]=[];
  for(const row of rows){try{const blob=await recordingBlob(row);const day=await target.getDirectoryHandle(row.folder,{create:true});const file=await day.getFileHandle(row.filename,{create:true});const writable=await file.createWritable();await writable.write(blob);await writable.close();done++;}catch{failed.push(row.filename);}onProgress(done,rows.length);}
  return {done,total:rows.length,failed};
}
export async function removeCachedVideo(row:Recording){
  if(!row.localSaved&&!row.driveId)throw new Error('Hãy lưu ra thư mục hoặc tải lên Drive trước khi giải phóng bản dự phòng.');
  delete row.blob;await updateRecording(row);
}
let queueBusy=false;
export async function runUploadQueue(retry=false){
  if(queueBusy||!navigator.onLine)return;queueBusy=true;
  const process=async()=>{if(retry){for(const row of await listRecordings()){if(row.uploadStatus==='error'||row.uploadStatus==='uploading'){row.uploadStatus='queued';await updateRecording(row);}}}
    // Drain clips that arrive while an earlier phone recording is uploading.
    const who=await owner();let rows=(await listRecordings()).filter(item=>item.uploadStatus==='queued');
    while(rows.length&&await owner()===who){for(const row of rows){
    try{row.uploadStatus='uploading';row.error=undefined;await updateRecording(row);
      const result=await uploadToDrive(row);if(!result.id)throw new Error('Drive chưa xác nhận đã lưu video.');row.driveId=result.id;row.driveUrl=result.webViewLink||`https://drive.google.com/file/d/${result.id}/view`;row.uploadStatus='uploaded';
      if(row.cloudOnly)delete row.blob;
    }catch(error){row.uploadStatus='error';row.error=error instanceof Error?error.message:'Tải Drive chưa thành công.';}
    await updateRecording(row);
  }rows=(await listRecordings()).filter(item=>item.uploadStatus==='queued');}};
  try{if(navigator.locks){await navigator.locks.request(`camdonghang-upload:${await owner()}`,{ifAvailable:true},async lock=>{if(lock)await process();});}else await process();}finally{queueBusy=false;}
}
export async function retryUploads(){await runUploadQueue(true);}
export type DriveFolder={id:string;name:string;path?:string;grant?:'picker'|'app'};
function driveQueryValue(value:string){return value.replace(/\\/g,'\\\\').replace(/'/g,"\\'");}
export async function selectedDriveFolder(email:string){const value=await preference<DriveFolder|string|null>(`driveFolder:${email}`,null);return value&&typeof value==='object'&&typeof value.id==='string'&&typeof value.name==='string'&&(value.grant==='picker'||value.grant==='app')?value:null;}
export async function chooseDriveFolder(email:string,folder:DriveFolder){await setPreference(`driveFolder:${email}`,folder);}
async function dailyDriveFolder(parentId:string,day:string,accessToken:string){
  const q=`'${driveQueryValue(parentId)}' in parents and name = '${driveQueryValue(day)}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;
  const find=async()=>{
    const params=new URLSearchParams({q,fields:'nextPageToken,files(id,name,createdTime)',pageSize:'1000',spaces:'drive'});
    const found:{id:string;createdTime?:string}[]=[];let pageToken='';
    do{if(pageToken)params.set('pageToken',pageToken);const response=await fetch(`https://www.googleapis.com/drive/v3/files?${params}`,{headers:{Authorization:`Bearer ${accessToken}`},cache:'no-store'});
      if(!response.ok)throw new Error(response.status===403?'Hãy kết nối lại Google Drive để cấp quyền thư mục.':'Không kiểm tra được thư mục ngày trên Drive.');
      const data=await response.json();found.push(...(data.files||[]));pageToken=data.nextPageToken||'';
    }while(pageToken);
    return found.sort((a,b)=>(a.createdTime||'').localeCompare(b.createdTime||'')||a.id.localeCompare(b.id))[0]?.id;
  };
  const existing=await find();if(existing)return existing;
  const response=await fetch('https://www.googleapis.com/drive/v3/files?fields=id',{method:'POST',headers:{Authorization:`Bearer ${accessToken}`,'Content-Type':'application/json'},body:JSON.stringify({name:day,mimeType:'application/vnd.google-apps.folder',parents:[parentId]})});
  if(!response.ok)throw new Error('Không tạo được thư mục ngày trên Drive.');
  const created=(await response.json()).id as string;
  return await find()||created;
}
async function uploadToDrive(row:Recording):Promise<{id:string;webViewLink?:string}>{
  const blob=await recordingBlob(row);let credentials=await driveToken();
  const selected=await selectedDriveFolder(credentials.email);
  if(!selected)throw new Error('Hãy chọn thư mục trong My Drive trước khi tải video.');
  const folderId=await dailyDriveFolder(selected.id,row.folder,credentials.accessToken);
  const start=await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,webViewLink',{method:'POST',headers:{Authorization:`Bearer ${credentials.accessToken}`,'Content-Type':'application/json','X-Upload-Content-Type':row.mime,'X-Upload-Content-Length':String(blob.size)},body:JSON.stringify({name:row.filename,parents:[folderId],appProperties:{recordingId:row.id}})});
  if(!start.ok)throw new Error('Không bắt đầu được upload Drive. Hãy kiểm tra kết nối và dung lượng Drive.');
  const uploadUrl=start.headers.get('Location');if(!uploadUrl)throw new Error('Drive không trả về phiên tải video.');
  let offset=0;const chunkSize=8*1024*1024;
  while(offset<blob.size){const end=Math.min(offset+chunkSize,blob.size);let response:Response|undefined;
    for(let attempt=0;attempt<4;attempt++){
      try{response=await fetch(uploadUrl,{method:'PUT',headers:{Authorization:`Bearer ${credentials.accessToken}`,'Content-Range':`bytes ${offset}-${end-1}/${blob.size}`},body:blob.slice(offset,end)});
        if(response.status===401){credentials=await driveToken();continue;}
        if(response.status===429||response.status>=500)throw new Error('Drive đang bận.');
        break;
      }catch(error){if(attempt===3)throw error;await new Promise(resolve=>setTimeout(resolve,1000*2**attempt));
        const status=await fetch(uploadUrl,{method:'PUT',headers:{Authorization:`Bearer ${credentials.accessToken}`,'Content-Range':`bytes */${blob.size}`},body:new Blob()});
        if(status.ok)return status.json();
        if(status.status===308){const last=status.headers.get('Range')?.match(/-(\d+)$/);if(last&&Number(last[1])+1>offset){offset=Number(last[1])+1;response=status;break;}}
      }
    }
    if(response?.ok)return response.json();
    if(response?.status!==308)throw new Error('Upload chưa hoàn tất. Bản dự phòng vẫn còn trên máy; bấm Thử lại.');
    const range=response.headers.get('Range')?.match(/-(\d+)$/);offset=range?Number(range[1])+1:end;
  }
  throw new Error('Chưa nhận được xác nhận lưu video từ Drive.');
}

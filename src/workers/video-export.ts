/// <reference lib="webworker" />
import {openDB} from 'idb';
import {writeVideoArchive,type ArchiveRecord} from '../lib/video-archive';
import type {DirectoryHandle,Recording} from '../lib/storage';

const worker=self as unknown as DedicatedWorkerGlobalScope;
let sequence=0;
const acknowledgements=new Map<number,{resolve:()=>void;reject:(error:Error)=>void}>();
worker.addEventListener('message',event=>{
  const message=event.data;
  if(message.type==='ack'){
    const waiter=acknowledgements.get(message.sequence);acknowledgements.delete(message.sequence);
    if(message.error)waiter?.reject(new Error(message.error));else waiter?.resolve();
  }
  if(message.type==='start')void run(message).catch(error=>worker.postMessage({type:'error',error:error instanceof Error?error.message:String(error)}));
});
async function run({rows,owner,directory,level}:{rows:ArchiveRecord[];owner:string;directory:DirectoryHandle|null;level:0|6}){
  const database=await openDB('camdonghang-web',1);
  try{
    const sink=new WritableStream<Uint8Array>({write(chunk){
      // One acknowledged chunk at a time bounds RAM even for multi-GB exports.
      const part=chunk.slice(),id=++sequence;
      const ready=new Promise<void>((resolve,reject)=>acknowledgements.set(id,{resolve,reject}));
      worker.postMessage({type:'chunk',sequence:id,chunk:part},[part.buffer]);return ready;
    }});
    let lastProgress=0;
    const result=await writeVideoArchive(rows,sink,async descriptor=>{
      const row=await database.get('recordings',descriptor.id) as Recording|undefined;
      if(!row||row.owner!==owner||descriptor.owner!==owner)throw new Error('Video không còn trong tài khoản này.');
      if(row.blob)return row.blob;
      if(directory&&row.localSaved)return(await directory.getFileHandle(row.filename)).getFile();
      throw new Error('Không có video gốc trên trình duyệt/thư mục này; kiểm tra bản Drive hoặc máy đã quay.');
    },{level,onProgress:progress=>{const now=performance.now();if(now-lastProgress>100||progress.done===progress.total){lastProgress=now;worker.postMessage({type:'progress',progress});}}});
    worker.postMessage({type:'done',result});
  }finally{database.close();}
}

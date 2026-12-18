// Unlock on the camera button gesture so scan-triggered cues work on iOS too.
export class MobileAudio{
  private context:AudioContext|null=null;
  private buffers=new Map<string,Promise<AudioBuffer>>();
  private source:AudioBufferSourceNode|null=null;
  private sequence=0;
  private buffer(name:string){
    let pending=this.buffers.get(name);
    if(!pending){pending=fetch(`/studio/sounds/1${name}.wav`).then(response=>{if(!response.ok)throw new Error('sound');return response.arrayBuffer();}).then(bytes=>this.context!.decodeAudioData(bytes));this.buffers.set(name,pending);void pending.catch(()=>this.buffers.delete(name));}
    return pending;
  }
  async unlock(){
    try{
      if(!this.context||this.context.state==='closed'){
        const Audio=window.AudioContext||(window as unknown as {webkitAudioContext?:typeof AudioContext}).webkitAudioContext;
        if(!Audio)return false;
        this.context=new Audio();
      }
      const context=this.context,resumed=context.resume();
      const silent=context.createBufferSource();silent.buffer=context.createBuffer(1,1,context.sampleRate);silent.connect(context.destination);silent.start();
      void this.buffer('start');void this.buffer('stop');
      await resumed;return context.state==='running';
    }catch{return false;}
  }
  async play(name:'start'|'stop'){
    const sequence=++this.sequence;
    try{
      const context=this.context;if(!context)return;
      if(context.state!=='running')await context.resume();
      const buffer=await this.buffer(name);if(sequence!==this.sequence)return;
      this.source?.stop();const source=context.createBufferSource();source.buffer=buffer;source.connect(context.destination);this.source=source;source.start();
    }catch{/* Recording must continue if audio output is unavailable. */}
  }
  dispose(){this.sequence++;this.source?.stop();this.source=null;void this.context?.close().catch(()=>{});this.context=null;this.buffers.clear();}
}

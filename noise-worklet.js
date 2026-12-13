// ABI of @shiguredo/rnnoise-wasm 2025.1.5, see rnnoise-license.txt.
// RNNoise uses 480 mono samples at 48 kHz. Keep all buffers off the render hot path.
class BoardNoise extends AudioWorkletProcessor {
 constructor({processorOptions:{module,strong}}){
  super();
  const imports={env:{emscripten_resize_heap:()=>0,__assert_fail(){throw Error('RNNoise assertion')}},
   wasi_snapshot_preview1:{fd_write:()=>8}};
  const {memory,__wasm_call_ctors:init,rnnoise_create:create,malloc,rnnoise_process_frame:processFrame}=new WebAssembly.Instance(module,imports).exports;
  init();
  this.state=create(0);
  this.ptr=malloc(480*4);
  if(!this.state||!this.ptr)throw Error('RNNoise allocation');
  this.processFrame=processFrame;
  this.pcm=new Float32Array(memory.buffer,this.ptr,480);
  this.size=sampleRate/100;
  this.frame=new Float32Array(this.size);
  this.previous=new Float32Array(this.size);
  this.delayed=new Float32Array(this.size);
  this.output=new Float32Array(this.size);
  this.pos=0;
  this.strong=strong;
  this.mix=0;
  this.floor=.02;this.quiet=0;
  this.frames=0;
  this.port.onmessage=e=>{if(e.data==='stop')this.stopped=true;else this.strong=e.data==='strong'};
 }
 denoise(){
  const {frame,pcm,previous,delayed,size,output}=this;
  // Some devices use 44.1 kHz. Convert each 10 ms block in both directions.
  for(let i=0;i<480;i++){
   const x=i*size/480,k=x|0;
   pcm[i]=(frame[k]+(frame[Math.min(k+1,size-1)]-frame[k])*(x-k))*32768;
  }
  const speech=this.processFrame(this.state,this.ptr,this.ptr);
  // Align dry speech with the two-frame lookahead of this RNNoise build.
  // Preserve soft syllables emerging above the background in automatic mode.
  let power=0;
  for(let i=0;i<size;i++)power+=delayed[i]*delayed[i];
  const level=Math.sqrt(power/size);
  if(level>1e-5)this.floor+=(level-this.floor)*(level<this.floor?.12:.005);
  const rise=Math.min(1,Math.max(0,level/Math.max(.0005,this.floor)-2));
  const quiet=rise*Math.max(0,1-level/.06);
  this.quiet=Math.max(quiet,this.quiet*.93);
  const target=this.strong?0:Math.min(.6,.035+.18*speech+.55*this.quiet);
  const step=(target-this.mix)/size;
  for(let i=0;i<size;i++){
   const x=i*480/size,k=x|0;
   const clean=(pcm[k]+(pcm[Math.min(k+1,479)]-pcm[k])*(x-k))/32768;
   this.mix+=step;
   const sample=clean+(delayed[i]-clean)*this.mix;
   output[i]=Number.isFinite(sample)?Math.max(-1,Math.min(1,sample)):delayed[i];
  }
  delayed.set(previous);previous.set(frame);
  if(++this.frames===4)this.port.postMessage('ready');
 }
 process(inputs,outputs){
  if(this.stopped)return false;
  const src=inputs[0][0],out=outputs[0][0];
  for(let i=0;i<out.length;i++){
   out[i]=this.output[this.pos];
   this.frame[this.pos]=src?src[i]:0;
   if(++this.pos===this.size){this.denoise();this.pos=0}
  }
  return true;
 }
}
registerProcessor('board-noise',BoardNoise);

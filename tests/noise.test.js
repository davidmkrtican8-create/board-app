const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync(require.resolve('../noise-worklet.js'),'utf8');
const model=new WebAssembly.Module(fs.readFileSync(require.resolve('../rnnoise.wasm')));

function render(sampleRate,strong,quiet=false){
 let Processor,seed=17,ready=0;
 vm.runInNewContext(source,{
  sampleRate,registerProcessor:(_,c)=>Processor=c,
  AudioWorkletProcessor:class{port={postMessage:s=>{if(s==='ready')ready++}}}
 });
 const p=new Processor({processorOptions:{module:model,strong}});
 const input=new Float32Array(128),out=new Float32Array(128);
 let raw=0,clean=0,voice=0,loudest=0;
 // Stationary noise, then a synthetic vowel with varying pitch and harmonics.
 let phase=0;
 for(let n=0;n<3*sampleRate;n+=128){
  for(let i=0;i<128;i++){
   const t=(n+i)/sampleRate;
   seed=(Math.imul(seed,1664525)+1013904223)>>>0;
   input[i]=(seed/4294967296-.5)*(quiet?.0015:.045);
   if(t>2){
    phase+=2*Math.PI*(170+25*Math.sin(t*13))/sampleRate;
    input[i]+=(quiet?.1:1)*(.15*Math.sin(phase)+.1*Math.sin(2*phase)+.08*Math.sin(4*phase)+.04*Math.sin(7*phase));
   }
  }
  assert(p.process([[input]],[[out]]));
  for(let i=0;i<128;i++){
   loudest=Math.max(loudest,Math.abs(out[i]));
   if(n>sampleRate&&n<sampleRate*1.95){raw+=input[i]**2;clean+=out[i]**2}
   if(n>sampleRate*2.15)voice+=out[i]**2;
  }
 }
 assert.equal(ready,1);
 assert(loudest<=1);
 assert(voice>(quiet?1:10));
 assert(clean<raw*.3);
 p.port.onmessage({data:'stop'});
 assert.equal(p.process([[input]],[[out]]),false);
 return 10*Math.log10(raw/clean);
}
for(const rate of [44100,48000])for(const strong of [true,false]){
 test('RNNoise '+rate+' Hz '+(strong?'strong':'auto'),t=>t.diagnostic('Noise reduction '+render(rate,strong).toFixed(1)+' dB'));
}
test('automatic mode preserves a quiet synthetic vowel above a low noise floor',()=>{render(48000,false,true)});
test('noise module files are included in the server update',()=>{
 const files=fs.readFileSync(require.resolve('../files.txt'),'utf8').trim().split(/\r?\n/);
 for(const name of ['rnnoise.wasm','noise-worklet.js','rnnoise-license.txt'])assert(files.includes(name));
});
test('the first model request does not block the board, and the same model can be revalidated',async t=>{
 const app=require('./server-fixture').fixture(t);
 const url='/rnnoise.wasm',headers={'accept-encoding':'gzip'};
 const modelRequest=app.request(url,undefined,headers);
 const first=await Promise.race([modelRequest,app.request('/health')]);
 assert.equal(first.body,'ok');
 const response=await modelRequest;
 assert.equal(response.status,200);
 assert.equal(response.headers['Content-Type'],'application/wasm');
 assert.deepEqual(require('node:zlib').gunzipSync(response.body),fs.readFileSync(require.resolve('../rnnoise.wasm')));
 assert.equal((await app.request(url,undefined,{...headers,'if-none-match':response.headers.ETag})).status,304);
});

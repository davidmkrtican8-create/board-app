const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync(require.resolve('../board.html'),'utf8');
const code=source.slice(source.indexOf('function drawDrift('),source.indexOf('function decoTick('));

test('drift curve and outline stay above the picture at every zoom',()=>{
 const {drawDrift}=vm.runInNewContext(code+';({drawDrift})');
 for(const zoom of [.1,1,2.25,8]){
  const points=[],clips=[];
  const g={save(){},restore(){},clip(){},beginPath(){},fill(){},stroke(){},
   createLinearGradient:()=>({addColorStop(){}}),
   moveTo(x,y){points.push([x,y])},
   rect(...r){clips.push(r)},
   quadraticCurveTo(x,y,u,v){points.push([x,y],[u,v])}};
  drawDrift(g,[40,-100,Infinity,NaN,500,18],20,320,100,zoom,40);
  const height=Math.min(32,40*zoom);
  assert.deepEqual(clips,[[20,100-height,300,height]]);
  assert.equal(points.length,13);
  assert(points.every(([x,y])=>x>=20&&x<=320&&y>=100-height&&y<=100));
 }
});

test('adjacent photos mask the drift layer even on a high density display',()=>{
 const photos={a:{x:-10,y:-45,w:80,h:40},b:{x:-10,y:-5,w:80,h:40}};
 const rects=[];
 const g={save(){},restore(){},setTransform(){},clearRect(...r){rects.push(r)}};
 const {drawDrifts}=vm.runInNewContext(code+';({drawDrifts})',{
  images:{p:photos},page:'p',imDr:{},drifts:{p:{0:[1]}}
 });
 drawDrifts(g,1,x=>x+21.25,y=>y+60.25,200,200,2,true);
 assert.deepEqual(rects,[[22,30,161,81],[22,110,161,81]]);
});

test('slow frames reduce snowfall without hiding it, then density recovers',()=>{
 const logic=source.slice(source.indexOf('let wind=0,windT='),source.indexOf('function drawDrift('));
 for(const [innerWidth,n] of [[390,45],[1440,70]]){
  const snowF=Array.from({length:n},()=>({}));
  const adapt=vm.runInNewContext(logic+';adaptSnow',{window:{innerWidth},snowF,snowMk:()=>({})});
  for(let i=0;i<500;i++)adapt(120);
  assert.equal(snowF.length,12);
  for(let i=0;i<1600;i++)adapt(35);
  assert.equal(snowF.length,n);
  assert(snowF.every(Boolean));
 }
});

// Звуки звонка УчиДоски: репетитор выбирает в кабинете («🔔 Звук звонка»), звучит у всех на его досках:
// пока ждём собеседника (kind 'wait') и когда собеседник уже в звонке, а вы ещё нет (kind 'in').
// Все встроенные звуки собираются прямо в браузере (WebAudio), файлов не нужно. 'own' — свой файл репетитора (/ring/<id>.<ext>).
(function(){
const N=x=>440*Math.pow(2,(x-69)/12); // нота по номеру MIDI: 60 — до первой октавы
let own=null;
function tone(ac,f,at,dur,vol,o){o=o||{};const os=ac.createOscillator(),g=ac.createGain(),t=ac.currentTime+at;
 os.type=o.type||'sine';os.frequency.setValueAtTime(f,t);if(o.to)os.frequency.linearRampToValueAtTime(o.to,t+dur);
 if(o.pluck){g.gain.setValueAtTime(0,t);g.gain.linearRampToValueAtTime(vol,t+.008);g.gain.exponentialRampToValueAtTime(.0005,t+dur)}
 else{const a=o.a||.03;g.gain.setValueAtTime(0,t);g.gain.linearRampToValueAtTime(vol,t+a);g.gain.setValueAtTime(vol,t+Math.max(a,dur-.05));g.gain.linearRampToValueAtTime(0,t+dur)}
 os.connect(g);g.connect(ac.destination);os.start(t);os.stop(t+dur+.05)}
const mel=(ac,notes,step,fn)=>notes.forEach((n,i)=>{if(n)fn(N(n),i*step)});
const S={
 classic:{n:'Обычные гудки',wait:ac=>{tone(ac,425,0,1,.07);return 4000},
  in:ac=>{tone(ac,660,0,.18,.09);tone(ac,880,.22,.18,.09);tone(ac,660,.6,.18,.09);tone(ac,880,.82,.18,.09);return 3000}},
 phone:{n:'Старый телефон',all:ac=>{for(const s of [0,1.6])for(let i=0;i<24;i++)tone(ac,i%2?1320:1050,s+i*.05,.05,.045,{type:'triangle',a:.004});return 5000}},
 marimba:{n:'Маримба',all:ac=>{mel(ac,[76,79,84,79,81,84,0,88],.16,(f,t)=>{tone(ac,f,t,.7,.16,{pluck:1});tone(ac,f*4,t,.12,.02,{pluck:1})});return 3600}},
 bells:{n:'Колокольчики',all:ac=>{mel(ac,[91,88,84,88,91,96],.22,(f,t)=>{tone(ac,f,t,1.6,.07,{pluck:1,type:'triangle'});tone(ac,f*2.76,t,.5,.012,{pluck:1})});return 4200}},
 retro:{n:'Ретро-игра',all:ac=>{mel(ac,[72,76,79,84,0,79,84],.1,(f,t)=>tone(ac,f,t,.09,.035,{type:'square',a:.005}));return 3000}},
 domofon:{n:'Домофон',all:ac=>{for(let i=0;i<6;i++)tone(ac,i%2?740:990,i*.28,.24,.05,{type:'square',a:.01});return 3400}},
 cuckoo:{n:'Кукушка',all:ac=>{for(const s of [0,.9]){tone(ac,N(79),s,.28,.12,{a:.02});tone(ac,N(75),s+.32,.4,.12,{a:.02})}return 3400}},
 drops:{n:'Капельки',all:ac=>{[0,.18,.3,.55,.7].forEach((t,i)=>tone(ac,[1400,1100,1700,1250,1900][i],t,.18,.09,{pluck:1,to:[2100,1700,2500,1900,2800][i]}));return 3000}},
 harp:{n:'Арфа',all:ac=>{mel(ac,[60,64,67,72,76,79,84],.09,(f,t)=>tone(ac,f,t,1.4,.07,{pluck:1,type:'triangle'}));return 3800}}};
window.uchiRing={
 list:Object.keys(S).map(id=>({id,n:S[id].n})),
 // играет один «круг» звука, возвращает, через сколько мс начинать следующий
 play(ac,id,kind,url){
  if(url){/* свой файл репетитора или мем */try{if(!own||own._u!==url){if(own)own.pause();own=new Audio(url);own._u=url;own.volume=.7}own.currentTime=0;own.play().catch(()=>{});
   const d=isFinite(own.duration)&&own.duration>0?own.duration:3;return Math.max(3000,Math.min(30000,d*1000+1500))}catch(e){return 4000}}
  const s=S[id]||S.classic;if(!ac||ac.state!=='running')return 1000;
  try{return (s[kind]||s.all||s.wait)(ac)}catch(e){return 4000}},
 stop(){if(own){try{own.pause()}catch(e){}}}};
})();

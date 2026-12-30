'use strict';
// Some WebKit players keep downloading WebM sequentially even after a seek.
// If that happens, fetch the keyframe ranges directly with the same authorization.
function lessonSeekFallback(v){
 const Media=window.MediaSource||window.ManagedMediaSource;
 const mime='video/webm; codecs="vp8,opus"';
 if(!Media?.isTypeSupported?.(mime))return;
 let delay,switched=false;
 v.addEventListener('seeked',()=>clearTimeout(delay));
 v.addEventListener('seeking',()=>{
  clearTimeout(delay);
  if(!switched)delay=setTimeout(async()=>{
   if(!v.seeking||!v.isConnected)return;
   const url=v.src;
   let manifest;
   try{
    const r=await fetch(url,{headers:{'X-Lesson-Index':'1'}});
    if(!r.ok||!r.headers.get('content-type')?.includes('json')){await r.body?.cancel();return}
    manifest=await r.json()
   }catch{return}
   if(!manifest?.points?.length||!v.seeking||switched||!v.isConnected)return;
   switched=true;
   const {points,total,init,duration}=manifest;
   const ms=new Media(),blob=URL.createObjectURL(ms);
   const pos=v.currentTime,rate=v.playbackRate,play=!v.paused;
   let busy=false,closed=false,buffer,next=-1,request;
   const close=()=>{
    if(closed)return;
    closed=true;request?.abort();URL.revokeObjectURL(blob);
    v.removeEventListener('timeupdate',pump);v.removeEventListener('seeking',reposition)
   };
   function reposition(){
    if(closed)return;
    next=-1;request?.abort();
    if(buffer.updating&&ms.readyState==='open')buffer.abort();
    pump()
   }
   
   v.disposeStream=close;
   function restore(){
    if(closed)return;
    const at=v.currentTime||pos;close();v.src=url;v.currentTime=at;v.playbackRate=rate;
    if(play)v.play().catch(()=>{})
   }
   async function load(a,b){
    request=new AbortController();
    const res=await fetch(url,{headers:{Range:'bytes='+a+'-'+b},signal:request.signal});
    if(res.status!==206)throw Error('range');
    const data=await res.arrayBuffer();
    if(data.byteLength!==b-a+1)throw Error('size');
    return data
   }
   async function pump(){
    if(busy||closed||!buffer||buffer.updating||!v.isConnected)return;
    busy=true;
    try{
     const t=v.currentTime||0;
     let end=t;
     for(let i=0;i<buffer.buffered.length;i++){
      if(buffer.buffered.start(i)<=t+.12&&buffer.buffered.end(i)>t)end=buffer.buffered.end(i)
     }
     if(end-t>20)return;
     // Keep a bounded window even when jumping back and forth for a long time.
     const last=buffer.buffered.length-1;
     if(last>=0&&buffer.buffered.end(last)>t+90){
      buffer.remove(t+45,buffer.buffered.end(last));return
     }
     if(buffer.buffered.length&&buffer.buffered.start(0)<t-65){
      buffer.remove(0,t-40);return
     }
     if(next<0){
      next=0;
      while(next+1<points.length&&points[next+1][0]<=t*1000)next++
     }
     if(next>=points.length){
      if(ms.readyState==='open')ms.endOfStream();
      return
     }
     const i=next,chunk=await load(points[i][1],(points[i+1]?.[1]??total)-1);
     if(!closed&&next===i){next++;buffer.appendBuffer(chunk)}
    }catch(e){if(e.name!=='AbortError')restore()}
    finally{busy=false;if(next<0&&!closed)queueMicrotask(pump)}
   }
   ms.addEventListener('sourceopen',async()=>{
    try{
     buffer=ms.addSourceBuffer(mime);
     const data=await load(0,init-1);
     if(closed)return;
     buffer.addEventListener('error',restore);
     buffer.addEventListener('updateend',()=>{
      if(closed)return;
      ms.duration=duration/1000;v.currentTime=pos;v.playbackRate=rate;
      buffer.addEventListener('updateend',pump);
      v.addEventListener('timeupdate',pump);
      v.addEventListener('seeking',reposition);
      pump();if(play)v.play().catch(()=>{})
     },{once:true});
     buffer.appendBuffer(data)
    }catch{restore()}
   },{once:true});
   v.disableRemotePlayback=true;v.src=blob;
  },800)
 })
}
window.lessonSpeed=v=>{
 lessonSeekFallback(v);
 const label=document.createElement('label'),select=document.createElement('select');
 label.className='lessonSpeed';label.textContent='Скорость ';
 label.style.cssText='display:flex;align-items:center;gap:8px;margin:6px 0';
 select.style.cssText='min-height:40px;padding:4px 10px;font:inherit;border-radius:10px';
 for(const rate of [.5,.75,1,1.25,1.5,1.75,2])select.add(new Option(String(rate).replace('.',',')+'×',String(rate),rate===1,rate===1));
 select.onchange=()=>{v.preservesPitch=true;v.webkitPreservesPitch=true;v.playbackRate=Number(select.value)};
 label.append(select);v.after(label)
};
window.lessonUI=({room,me,isTeacher,call,AU,outputRoute,lessonFrame,lessonCursor,boardRatio,routeSound,warn,loadCallIce,motionNodes})=>{
 const el=(tag,text,parent)=>{const a=document.createElement(tag);if(text)a.textContent=text;parent?.append(a);return a};
 const style=el('style',null,document.head);
 style.textContent=`
 .lesson-panel{color:#211b35;background:white;border:1px solid #dcd7ed;border-radius:14px;padding:12px;box-shadow:0 6px 26px #20143b26;font:15px/1.45 system-ui}
 .lesson-panel[hidden],#lessonBar[hidden],#lessonBar button[hidden]{display:none!important}
 .lesson-panel button{border:0;border-radius:9px;padding:8px 10px;background:#efeaff;color:#482492;font:600 14px system-ui;cursor:pointer;height:auto;width:auto}
 .lesson-panel button:hover{background:#e2d9ff}
 .lesson-panel button:disabled{opacity:.55}
 .lesson-panel .stop,#lessonBar button.stop{background:#a51e39!important;color:white!important}
 #lessonBar{display:contents}
 #lessonBar #lessonSound[aria-pressed=true]{background:var(--ac)!important;color:white}
 #lessonBar svg{pointer-events:none}
 #lessonBar button:first-child.stop{background:var(--ac)!important}
 #lessonNotice{position:fixed;z-index:10200;left:50%;bottom:14px;transform:translateX(-50%);max-width:min(420px,90vw);width:max-content}
 #lessonNotice button,.lesson-panel dialog button{margin:5px}
 /* The panel follows #snowc in #wrap, above its canvas but below #callbox (6). */
 #lessonView{position:absolute;z-index:5;background:#fff;isolation:isolate;box-sizing:border-box;padding:5px;max-width:100%;user-select:none;-webkit-user-select:none}
 #lessonView video{display:block;width:100%;object-fit:contain;background:#15121f;border-radius:8px}
 #lessonView.small video,#lessonView.small .lessonResize{display:none}
 #lessonView .actions{display:flex;gap:4px;align-items:center;margin-top:4px}
 #lessonView .actions button{font-size:13px;padding:8px 6px}
 #lessonView .handle,#lessonView .lessonResize{touch-action:none;text-align:center;line-height:36px;font-size:19px}
 #lessonView .handle{cursor:move;height:36px;background:#f3efff;border-radius:8px;margin-bottom:4px}
 #lessonView .lessonResize{cursor:nwse-resize;margin-left:auto;min-width:40px;color:#482492;background:#efeaff;border-radius:8px}
 #lessonLibrary{max-width:min(550px,92vw);max-height:80vh;overflow:auto}
 #lessonLibrary section{padding:10px 0;border-top:1px solid #ddd}#lessonLibrary button{margin:4px}
 #lessonLibrary::backdrop{background:#140e2a66}`;
 const bar=el('span',null);bar.className='keep';document.getElementById('micb').before(bar);bar.id='lessonBar';bar.hidden=true;
 const share=el('button','Экран',bar),record=el('button','Запись',bar);
 const sound=el('button',null,bar);
 sound.id='lessonSound';sound.hidden=true;
 sound.title='Транслировать звук компьютера';sound.setAttribute('aria-label',sound.title);
 share.className=record.className=sound.className='keep tb ib';
 let displayAudio=null;
 function syncSound(){
  sound.hidden=!screen;
  const on=!!displayAudio?.enabled;
  if(sound.getAttribute('aria-pressed')===String(on))return;
  sound.setAttribute('aria-pressed',String(on));
  sound.innerHTML='<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9h4l5-4v14l-5-4H3Z"/><path d="'+(on?'M16 8q4 4 0 8M19 5q7 7 0 14':'M16 9l6 6m0-6-6 6')+'"/></svg>';
 }
 const noSound='Нет звука от выбранного источника. Начните показ заново в Chrome или Edge, выберите отдельную вкладку и отметьте «Передавать звук вкладки».';
 sound.onclick=()=>{
  if(!screen)return;
  if(!displayAudio||displayAudio.readyState!=='live')return warn(noSound);
  if(!displayAudio.enabled&&(screen.muted||displayAudio.muted))return warn('Источник приостановлен. Возобновите показ и включите звук снова.');
  displayAudio.enabled=!displayAudio.enabled;
  syncSound()
 };
 function action(button,title,active,icon){
  button.title=title;button.setAttribute('aria-label',title);button.setAttribute('aria-pressed',String(active));button.classList.toggle('stop',active);
  const glyph=!active?icon:button===share?
   '<rect x="2" y="4" width="20" height="14" rx="3"/><path d="M8 21h8"/><rect x="9" y="8" width="6" height="6" fill="currentColor"/>':
   '<circle cx="12" cy="12" r="9"/><rect x="9" y="9" width="6" height="6" fill="currentColor"/>';
  if(button.dataset.glyph!==glyph){
   button.dataset.glyph=glyph;
   button.innerHTML='<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">'+glyph+'</svg>'
  }
 }
 const notice=el('div',null,document.body);notice.className='lesson-panel';notice.id='lessonNotice';notice.hidden=true;
 const badge=el('button',null,document.body);badge.id='lessonREC';badge.hidden=true;
 badge.style.cssText='position:fixed;z-index:10150;padding:6px 10px;font:700 13px system-ui;font-variant-numeric:tabular-nums;background:#b51229;color:white;border:0;border-radius:12px;cursor:pointer;white-space:nowrap';
 let recTimer;
 function hideRec(){clearInterval(recTimer);badge.hidden=true}
 function live(recorder){
  const start=performance.now();hideRec();badge.hidden=false;notice.hidden=true;notice.replaceChildren();
  const action=recorder?'Стоп':'Отозвать согласие';
  badge.onclick=()=>recorder?session?.finish():abort();
  const tick=()=>{
   const t=Math.floor((performance.now()-start)/1000);
   badge.textContent='● REC '+String(Math.floor(t/60)).padStart(2,'0')+':'+String(t%60).padStart(2,'0')+' · '+action;
   const box=document.querySelector('#callbox'),r=(box.offsetWidth?box:document.querySelector('#callpill')).getBoundingClientRect();
   const x=r.left-badge.offsetWidth-6;
   badge.style.left=Math.max(4,Math.min(innerWidth-badge.offsetWidth-4,x>0?x:r.left))+'px';
   badge.style.top=Math.min(innerHeight-36,Math.max(4,x>0?r.top:r.bottom+4))+'px'
  };
  tick();recTimer=setInterval(tick,1000)
 }
 const wrap=document.getElementById('wrap'),view=el('div',null,wrap);view.id='lessonView';view.className='lesson-panel';view.hidden=true;
 const handle=el('div','⠿  Демонстрация',view);handle.className='handle';
 const video=el('video',null,view);video.autoplay=video.playsInline=video.muted=true;
 const controls=el('div',null,view),expand=el('button','Увеличить',controls),back=el('button','К доске',controls);
 controls.className='actions';
 const grip=el('div','↘',controls);grip.className='lessonResize';grip.title='Изменить размер';
 let pos={x:12,y:12,w:440},drag=null;
 function layout(){
  if(view.hidden)return;
  const big=view.classList.contains('large'),small=view.classList.contains('small');
  const W=Math.max(0,wrap.clientWidth-22),H=wrap.clientHeight-8;
  const ratio=video.videoWidth?video.videoHeight/video.videoWidth:9/16;
  const w=Math.min(W,big?W:small?205:Math.max(258,pos.w));
  view.style.width=w+'px';
  video.style.height=Math.max(0,Math.min((w-12)*ratio,H-96))+'px';
  view.style.left=Math.max(2,Math.min(big?4:pos.x,W-w))+'px';
  view.style.top=Math.max(2,Math.min(big?4:pos.y,H-view.offsetHeight))+'px'
 }
 for(const node of [handle,grip]){
  node.onpointerdown=e=>{
   if(drag||e.button!==0||e.pointerType==='pen'||!e.isPrimary)return;
   e.preventDefault();e.stopPropagation();node.setPointerCapture(e.pointerId);
   drag={id:e.pointerId,x:e.clientX,y:e.clientY,left:view.offsetLeft,top:view.offsetTop,w:view.offsetWidth}
  };
  node.onpointermove=e=>{
   if(drag?.id!==e.pointerId)return;
   const dx=e.clientX-drag.x,dy=e.clientY-drag.y;
   if(view.classList.contains('large')){pos.w=node===handle?Math.min(520,drag.w):drag.w;resize()}
   if(node===handle){
    pos.x=drag.left+dx;pos.y=drag.top+dy
   }else{
    pos.w=Math.min(wrap.clientWidth-22,Math.max(258,drag.w+(Math.abs(dx)>=Math.abs(dy)?dx:dy*(video.videoWidth/video.videoHeight||1))))
   }
   layout();pos.x=view.offsetLeft;pos.y=view.offsetTop
  };
  node.onlostpointercapture=node.onpointercancel=node.onpointerup=e=>{if(drag?.id===e.pointerId)drag=null}
 }
 video.onresize=layout;
 new ResizeObserver(layout).observe(wrap);
 function resize(mode=''){
  view.className='lesson-panel '+mode;expand.textContent=mode==='large'?'Уменьшить':mode==='small'?'Показать экран':'Увеличить';back.hidden=mode==='small';layout()
 }
 expand.onclick=()=>resize(view.classList.contains('large')?'':'large');
 back.onclick=()=>resize('small');
 let pilot=false,health,healthTimer;
 function reportHealth(){
  if(!pilot||!host||(!call.on&&!session)){
   clearInterval(healthTimer);healthTimer=null;health?.remove();health=null;return
  }
  if(!health){
   health=el('div',null,wrap);health.id='lessonHealth';health.setAttribute('role','status');
   health.style.cssText='position:absolute;bottom:6px;left:8px;max-width:85%;z-index:6;border-radius:12px;padding:4px 9px;color:white;font:600 12px system-ui;pointer-events:none';
   healthTimer=setInterval(reportHealth,1000)
  }
  const stat=session?.stats(),peers=[...links.values()];
  const audioRisk=AU.on.size||[...call.peers.values()].some(p=>p.bad>0||['disconnected','failed'].includes(p.pc.connectionState));
  const queue=stat?.pending>0?' · '+(stat.pending/1e6).toFixed(1)+' МБ':'';
  const [color,label]=restoring||stat?.paused?['#a21b32',session?'Связь потеряна · запись на паузе':'Нет связи с доской']:
   stat?.retrying||stat?.pending>3e6||stat?.backlog?['#a21b32','Догружаем запись'+queue]:
   stat?.finishing?['#524183','Сохранение'+queue]:
   audioRisk?['#974300','Нестабильный звук']:
   screen?.muted||peers.some(p=>p.paused)?['#974300','Показ приостановлен']:
   peers.some(p=>p.level>0||p.reduced)?['#974300','Снижена частота показа']:
   stat?.busy?['#805700','Высокая нагрузка']:
   ['#166047',session?'Запись · загрузка в норме':'Связь в норме'];
  if(label!==health.textContent){health.textContent=label;health.style.background=color}
 }
 let restoring=false,restoreTimer,secret='',host=false,screen=null,preview=null,job='',session=null,watching=false,asking=false;
 const resumeButton=el('button',null,document.body);
 resumeButton.id='lessonResume';resumeButton.hidden=true;
 resumeButton.style.cssText='position:fixed;z-index:10100;left:50%;transform:translateX(-50%);top:64px;background:#482492;color:white;border:0;border-radius:12px;padding:10px 14px;font:600 14px system-ui';
 let watchTimer,disconnectTimer,joining=0;
 function promptResume(label,fn){
  resumeButton.textContent=label;resumeButton.onclick=fn;resumeButton.hidden=false
 }
 function interrupted(){
  if(!screen)return;
  stopShare();
  if(call.on&&host)promptResume('Возобновить показ',()=>share.click())
 }
 function checkSource(){
  const track=screen;
  if(!track)return;
  if(track.readyState==='ended')return interrupted();
  if(track.muted){
   if(displayAudio)displayAudio.enabled=false;
   ui();
   promptResume('Показ приостановлен · выбрать экран',()=>{stopShare();share.click()});
   return
  }
  resumeButton.hidden=true;ui();
  preview.play().catch(()=>{if(screen===track&&!document.hidden)promptResume('Возобновить показ',checkSource)})
 }
 function recoverView(){
  clearTimeout(watchTimer);
  if(!watching||document.hidden)return;
  const track=video.srcObject?.getVideoTracks()[0];
  const reconnect=()=>{
   if(!watching||document.hidden)return;
   view.hidden=true;
   promptResume('Возобновить просмотр',reconnect);
   post('watch').catch(()=>{})
  };
  if(!track||track.readyState==='ended')return reconnect();
  video.play().then(()=>{
   if(watching&&video.srcObject?.getVideoTracks()[0]===track&&!track.muted){
    resumeButton.hidden=true;view.hidden=false;layout()
   }
  }).catch(()=>{if(watching)promptResume('Возобновить просмотр',recoverView)});
  watchTimer=setTimeout(()=>{
   if(watching&&(track.muted||track.readyState==='ended'||video.readyState<2||
    [...links.values()].some(p=>['failed','disconnected','closed'].includes(p.pc.connectionState))))reconnect()
  },2500)
 }
 function foreground(){
  if(document.hidden)return;
  if(screen)checkSource();
  else if(watching)recoverView()
 }
 document.addEventListener('visibilitychange',foreground);
 window.addEventListener('pageshow',foreground);
 const links=new Map(),api='/lesson/'+room+'/';
 async function post(op,data={},extra={}){
  const res=await fetch(api+op,{method:'POST',headers:{'X-Lesson':'1','X-Client':secret,
   ...(isTeacher?{'X-Token':localStorage.getItem('tok')||''}:{}),...extra},body:data instanceof Blob?data:JSON.stringify(data),...(pilot&&op==='chunk'?{priority:'low'}:{}),signal:AbortSignal.timeout(14000)});
  if((res.status===503&&op==='chunk')||(pilot&&[500,502,503,504].includes(res.status)&&['chunk','finish'].includes(op)))throw new TypeError('Повтор загрузки');
  if(res.status===403&&!isTeacher&&['watch','signal'].includes(op))
   throw Error('Для просмотра показа откройте личную ссылку ученика в этом браузере и заново войдите на доску.');
  if(res.status===409){
   const {reason}=await res.json().catch(()=>({}));
   throw Error(reason==='unverifiedAudio'?'Не удалось подтвердить участника со звуком. Дождитесь его входа на доску.':'Есть неподтверждённое подключение. Закройте лишние вкладки доски. Ученикам нужно войти по личной ссылке, преподавателю — через кабинет.')
  }
  if(!res.ok)throw Error(res.status===413?'Не хватает места для записи.':'Действие недоступно. Проверьте подключение и доступ.');
  return res.json()
 }
 function ui(){
  if(pilot||health)reportHealth();
  bar.hidden=!host||!call.on;if(isTeacher&&window.frameElement){window.frameElement.dataset.libraryRoom=host?room:'';parent.postMessage({t:'lesson-library'},location.origin)}
  syncSound();
  action(share,screen?.muted?'Завершить приостановленный показ':screen?'Остановить показ':'Показать экран',!!screen&&!screen.muted,'<rect x="2" y="4" width="20" height="14" rx="3"/><path d="M8 21h8M12 15V7m-4 4 4-4 4 4"/>');
  action(record,session?'Остановить запись':job||asking?'Отменить запрос':'Записать урок',!!(session||job||asking),'<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5" stroke="none" fill="#ed4054"/>');
 }
 function closeLink(id){
  const p=links.get(id);if(!p)return;
  if(p.wake!=null)preview?.cancelVideoFrameCallback?.(p.wake);
  p.unlock?.remove();
  if(p.player){p.player.pause();p.player.srcObject=null;p.player.remove()}
  links.delete(id);p.filtered?.stop();if(p.videoTrack!==screen)p.videoTrack?.stop();p.pc.close();clearTimeout(p.timer)
 }
 function clearScreen(){
  clearTimeout(watchTimer);clearTimeout(disconnectTimer);disconnectTimer=null;resumeButton.hidden=true;
  watching=false;for(const id of links.keys())closeLink(id);
  if(displayAudio){displayAudio.enabled=false;displayAudio.stop();displayAudio=null}
  screen?.stop();screen=null;if(preview)preview.srcObject=null;preview=null;
  video.srcObject=null;view.hidden=true;resize();ui()
 }
 function stopShare(){
  if(!screen)return;
  clearScreen();post('off').catch(e=>warn(e.message))
 }
 function safeSource(track){
  if(track.getCaptureHandle?.()?.handle==='uchi-private')return false;
  return track.getSettings().displaySurface==='browser'||confirm('В запись попадёт всё, что видно в выбранном окне или экране. Скройте кабинет и личные данные. Продолжить?')
 }
 const supported=()=>!!navigator.mediaDevices?.getDisplayMedia;
 share.onclick=async()=>{
  if(screen)return stopShare();
  if(!supported())return warn('Этот браузер не поддерживает показ экрана. Просмотр доступен. Для показа откройте доску на компьютере.');
  share.disabled=true;
  let track,ms;
  try{
   // В группе один захват кодируется заново для каждого зрителя.
   const group=call.peers.size>1;
   ms=await navigator.mediaDevices.getDisplayMedia({
    video:{width:{ideal:group?1920:2560},height:{ideal:group?1080:1440},frameRate:{ideal:60,max:60}},
    audio:{restrictOwnAudio:true,suppressLocalAudioPlayback:false},
    systemAudio:navigator.mediaDevices.getSupportedConstraints?.().restrictOwnAudio?'include':'exclude',
    windowAudio:'window',selfBrowserSurface:'exclude',surfaceSwitching:'exclude'
   });
   track=ms.getVideoTracks()[0];
   const input=ms.getAudioTracks()[0];
   // Не возвращаем участникам общий микс динамиков с их собственными голосами.
   if(input&&(track.getSettings().displaySurface==='browser'||input.getSettings().restrictOwnAudio===true)){
    input.enabled=false;displayAudio=input;
    input.onended=()=>{if(displayAudio===input){displayAudio=null;syncSound();warn(noSound)}};
    input.onmute=()=>{if(displayAudio===input&&input.enabled){input.enabled=false;syncSound();warn('Источник перестал передавать звук. Проверьте показ и включите звук снова.')}};
   }else input?.stop();
   if(!call.on||!host||window.frameElement?.id!=='fr'){ms.getTracks().forEach(t=>t.stop());displayAudio=null;return}
   if(track.getCaptureHandle?.()?.handle==='uchi-private')throw Error('Выберите отдельное окно с материалом, без кабинета.');
   if((job||asking)&&!safeSource(track)){ms.getTracks().forEach(t=>t.stop());displayAudio=null;return}
   track.contentHint='detail';screen=track;preview=el('video');preview.muted=preview.playsInline=true;preview.srcObject=new MediaStream([track]);
   track.oncapturehandlechange=()=>{if(screen===track&&track.getCaptureHandle?.()?.handle==='uchi-private')stopShare()};
   track.onended=()=>{if(screen===track)interrupted()};
   track.onmute=track.onunmute=()=>{if(screen===track)checkSource()};
   checkSource();
   if(!call.on||track.readyState==='ended'||screen!==track)throw Error('Показ завершён');
   await post('share');ui();if(screen===track&&!displayAudio)warn(noSound)
  }catch(e){ms?.getTracks().forEach(t=>t.stop());clearScreen();if(e.name!=='NotAllowedError'&&e.name!=='AbortError')warn(e.message)}
  finally{share.disabled=false}
 };
 function peer(id,round,ice){
  closeLink(id);
  const pc=new RTCPeerConnection({iceServers:ice||[],iceTransportPolicy:localStorage.getItem('call-relay')==='1'?'relay':'all'});
  const p={pc,round,queue:[],level:0,good:0,smooth:0};
  links.set(id,p);
  p.signal=(kind,data)=>post('signal',{peer:id,round,kind,data});
  pc.onicecandidate=e=>{if(e.candidate&&links.get(id)===p)p.signal('ice',e.candidate).catch(()=>{})};
  pc.onconnectionstatechange=()=>{
   if(links.get(id)!==p)return;
   clearTimeout(p.timer);
   if(['failed','disconnected'].includes(pc.connectionState))p.timer=setTimeout(()=>{
    if(links.get(id)===p)retry(id)
   },2000)
  };
  return p
 }
 function retry(id){
  const cid=links.get(id)?.cid;closeLink(id);
  if(host&&screen)offer(id,cid).catch(()=>closeLink(id));
  else if(watching)post('watch').catch(()=>{})
 }
 async function offer(id,cid){
  if(!screen)return;
  if(!links.has(id)&&links.size>=8){warn('В пилоте показ ограничен восемью зрителями');return}
  const p=peer(id,crypto.randomUUID(),call.ice);
  p.cid=cid;
  // Один захват, отдельный видеотрек на отправителя. Не ограничиваем оригинал записи.
  p.videoTrack=call.peers.size>1?screen.clone():screen;
  p.videoTrack.contentHint='detail';
  try{
  const tr=p.pc.addTransceiver(p.videoTrack,{direction:'sendonly',sendEncodings:[{maxBitrate:Math.min(8000000,Math.floor(12000000/links.size)),maxFramerate:30,priority:'very-low'}]});
  p.sender=tr.sender;
  // Один общий трек без клонирования. enabled переключает всех зрителей без пересогласования.
  if(displayAudio?.readyState==='live'){
   try{p.pc.addTransceiver(displayAudio,{direction:'sendonly',sendEncodings:[{maxBitrate:64000}]})}
   catch{warn('Не удалось передать звук показа одному из зрителей. Видео и микрофон продолжают работать.')}
  }
  await p.pc.setLocalDescription(await p.pc.createOffer());
  await p.signal('offer',p.pc.localDescription)
  }catch(e){if(links.get(id)===p)closeLink(id);throw e}
 }
 const early=new Map();
 async function signal({peer:id,round,kind,data}){
  if(!screen&&!watching)return;
  let p=links.get(id);
  if(kind==='offer'&&!host){
   p=peer(id,round,call.ice||await loadCallIce());
   p.pc.ontrack=e=>{
    if(!watching||links.get(id)!==p)return;
    if(e.track.kind==='audio'){
     const a=p.player??=el('audio',null,view);
     a.hidden=true;a.srcObject=new MediaStream([e.track]);
     Promise.resolve(routeSound?.(a)).catch(()=>{}).then(()=>{
      if(links.get(id)!==p)return;
      a.play().catch(()=>{
       if(links.get(id)!==p||p.unlock)return;
       const button=p.unlock=el('button','Включить звук показа',view);
       button.onclick=()=>a.play().then(()=>{button.remove();p.unlock=null})
        .catch(()=>warn('Разрешите воспроизведение звука в браузере.'));
      })
     });
     return
    }
    if(e.track.kind!=='video')return;
    if(view.hidden)resize();video.srcObject=new MediaStream([e.track]);view.hidden=false;layout();
    e.track.onended=e.track.onunmute=()=>{if(links.get(id)===p)recoverView()};
    e.track.onmute=()=>{if(links.get(id)===p&&!document.hidden)promptResume('Показ приостановлен · проверить связь',recoverView)};
    recoverView()
   };
   await p.pc.setRemoteDescription(data);await p.pc.setLocalDescription(await p.pc.createAnswer());await p.signal('answer',p.pc.localDescription)
  }else if(kind==='ice'){
   if(!p||p.round!==round||!p.pc.remoteDescription){
    if(early.size>20)early.clear();
    const q=early.get(round)||[];if(q.length<48)q.push(data);early.set(round,q);return
   }
   await p.pc.addIceCandidate(data);return
  }else if(kind==='answer'&&host&&p?.round===round)await p.pc.setRemoteDescription(data);
  else return;
  for(const candidate of early.get(round)||[])await p.pc.addIceCandidate(candidate);
  early.delete(round)
 }
 video.onclick=()=>video.play().catch(()=>{});
 // Ограничение суммарной исходящей скорости, восстановление после трёх хороших интервалов.
 // Cloned display tracks can still share frame-rate feedback in Chromium.
 // Forward existing video frames only to the constrained sender, without
 // drawing a second canvas or requesting another screen capture.
 async function independentFrames(p,enable,fps){
  if(p.filtered)p.filtered.fps=fps;
  if(enable===!!p.filtered||p.noFilter||!p.videoTrack||
     !window.MediaStreamTrackProcessor||!window.MediaStreamTrackGenerator)return;
  if(!enable){
   await p.sender.replaceTrack(p.videoTrack);
   p.filtered?.stop();p.filtered=null;p.config=null;return
  }
  let output,reader,writer,done=false;
  const filter={fps,stop(){
   if(done)return;
   done=true;reader?.cancel().catch(()=>{});writer?.abort().catch(()=>{});output?.stop()
  }};
  try{
   output=new MediaStreamTrackGenerator({kind:'video'});output.contentHint='detail';
   reader=new MediaStreamTrackProcessor({track:p.videoTrack,maxBufferSize:1}).readable.getReader();
   writer=output.writable.getWriter();
   await p.sender.replaceTrack(output);
   if(p.pc.connectionState==='closed'){filter.stop();return}
   p.filtered=filter;p.config=null;
  }catch{filter.stop();p.noFilter=true;return}
  (async()=>{
   let last=-Infinity;
   while(!done){
    const {value,done:end}=await reader.read();
    if(end)break;
    try{
     if(!done&&value.timestamp-last>=950000/filter.fps){
      last=value.timestamp;await writer.write(value)
     }
    }finally{value.close()}
   }
  })().catch(()=>{}).finally(()=>{
   if(!done){
    filter.stop();p.noFilter=true;p.filtered=null;p.config=null;
    p.sender.replaceTrack(p.videoTrack).catch(()=>{p.errors=2})
   }
  })
 }
 async function adapt(p){
  if(!p.sender||p.busy||p.pc.connectionState!=='connected')return;
  p.busy=true;
  try{
   let rtt=0,loss=0,capacity=Infinity,cpu=false,limited=false,pathRtt=null,encoded;
   for(const v of (await p.pc.getStats()).values()){
    if((v.kind||v.mediaType)==='audio')continue;
    if(v.type==='remote-inbound-rtp'&&v.timestamp!==p.lastReport){p.lastReport=v.timestamp;loss=Math.max(loss,v.fractionLost||0);rtt=Math.max(rtt,v.roundTripTime||0)}
    if(v.type==='outbound-rtp'){
     encoded=v.framesPerSecond;
     cpu ||= v.qualityLimitationReason==='cpu';
     limited ||= v.qualityLimitationReason==='bandwidth'
    }
    if(v.type==='candidate-pair'&&v.nominated){pathRtt=v.currentRoundTripTime;rtt=Math.max(rtt,v.currentRoundTripTime||0);capacity=v.availableOutgoingBitrate??Infinity}
   }
   const voice=call.peers.get(p.cid);
   const broken=['failed','disconnected'].includes(voice?.pc.connectionState);
   const backup=AU.on.has(p.cid);
   const audioBad=backup||broken||voice?.bad>0;
   // Без исходящих кадров отчёты видео застывают. После трёх стабильных
   // интервалов ICE и звука пробуем снова с низкой частотой и скоростью.
   const probing=p.paused||performance.now()<p.probeUntil;
   if(probing){
    loss=0;cpu=false;rtt=pathRtt??0;capacity=Infinity;
   }
   // Затруднения у одного зрителя не останавливают показ у остальных.
   const critical=loss>.12||rtt>.6||capacity<160000||
    (voice?.bad>=2&&rtt>.28&&!backup);
   const tight=loss>.04||rtt>.28||capacity<450000||audioBad;
   p.danger=critical?(p.danger||0)+1:0;
   p.reason=broken?'disconnect':backup?'backup':audioBad?'audio':cpu?'cpu':
    loss>.02?'loss':rtt>.18?'rtt':capacity<450000?'capacity':limited?'encoder':'stable';
   if((broken&&!backup)||p.danger>=2||(critical&&audioBad)){p.level=3;p.good=0}
   else if(p.paused&&critical)p.good=0;
   else if(!p.paused&&(tight||critical)){p.level=2;p.good=0}
   else if(!p.paused&&(cpu||loss>.02||rtt>.18)){
    if(p.level<2||++p.good>=3){p.level=1;p.good=0}
   }
   else if(++p.good>=3){p.level=Math.max(0,p.level-1);p.good=0}
   const group=links.size,level=Math.max(p.level,group>3?1:0);
   // Начинаем с 30. Повышаем частоту отдельно для каждого зрителя
   // после трёх спокойных замеров. На понижение реагируем сразу.
   if(cpu){p.cpuUntil=performance.now()+45000;p.cpuCount=(p.cpuCount||0)+1}
   else p.cpuCount=0;
   const stable=!(pilot&&session?.stats().busy)&&!(performance.now()<p.cpuUntil)&&level===0&&!probing&&!limited&&!p.no60&&group<=2&&
    (screen?.getSettings().frameRate??60)>30&&pathRtt!=null&&
    rtt<.12&&loss<.01&&capacity>=(p.smooth===3?2000000:3000000);
   p.smooth=stable?Math.min(3,p.smooth+1):0;
   let fps=p.smooth===3?60:[30,15,6,2][level];
   p.strain=level===2&&(critical||capacity<200000)?(p.strain||0)+1:0;
   if(p.strain>=3)p.reduced=true;
   else if(level<2)p.reduced=false;
   // A transient encoder limit should not halve the resolution.
   if(p.cpuCount>=3)p.cpuScaleUntil=performance.now()+45000;
   // When a moving source is fast but the encoder cannot follow, keep
   // the original capture for the recording and scale only this sender.
   const settings=screen?.getSettings();
   const now=performance.now(),frames=preview?.getVideoPlaybackQuality?.().totalVideoFrames;
   const sourceFPS=(frames-p.frames)*1000/(now-p.sampleTime);
   p.frames=frames;p.sampleTime=now;
   // Only idle the sender if the source itself has gone quiet. Never
   // constrain the capture track or wait for the next stats poll to wake up.
   const quiet=pilot&&level===0&&!document.hidden&&preview?.requestVideoFrameCallback&&
    !preview.paused&&preview.readyState>=2&&sourceFPS>=0&&sourceFPS<=3&&now-p.lastMotion>=3000;
   if(sourceFPS>3||p.lastMotion==null)p.lastMotion=now;
   if(quiet&&p.wake==null){
    const player=preview;
    let previous=-Infinity;
    p.wake=player.requestVideoFrameCallback(function checkMotion(time){
     p.wake=null;
     if(player!==preview||!p.sender||p.pc.connectionState!=='connected')return;
     // A paused tab may supply a single duplicate frame every second.
     if(time-previous>280&&!document.hidden){
      previous=time;p.wake=player.requestVideoFrameCallback(checkMotion);return
     }
     p.lastMotion=performance.now();
     if(p.busy)p.wakePending=true;
     else adapt(p).catch(()=>{p.config=null})
    })
   }
   if(quiet)fps=Math.min(5,fps);
   else if(p.wake!=null){preview?.cancelVideoFrameCallback?.(p.wake);p.wake=null}
   const behind=level===0&&sourceFPS>25&&encoded!=null&&encoded<16&&!probing;
   p.behind=behind?(p.behind||0)+1:0;
   if(p.behind>=2)p.cpuScaleUntil=now+90000;
   const scale=p.reduced?2:performance.now()<p.cpuScaleUntil?
    Math.max(1,(settings?.width||0)/1920,(settings?.height||0)/1080):1;
   if(group>1||p.filtered)await independentFrames(p,group>1&&level>0&&level<3,fps);
   const v=p.sender.getParameters(),enc=v.encodings?.[0];if(!enc)return;
   // WebRTC сам выбирает скорость внутри бюджета. Занижение по оценке
   // текущей скорости статичного кадра мешает восстановлению качества.
   const rate=Math.floor(Math.min([8000000,2400000,650000,100000][level],
    [12000000,8000000,1000000,100000][level]/Math.max(1,group)));
   const config=[level,group,fps,scale].join('/');
   if(config===p.config&&Math.abs(rate-p.rate)<100000)return;
   Object.assign(enc,{maxBitrate:Math.max(50000,rate),active:level!==3,scaleResolutionDownBy:scale,maxFramerate:fps});
   if(group>1&&'degradationPreference' in v&&!p.skipPreference)v.degradationPreference='maintain-resolution';
   try{await p.sender.setParameters(v)}
   catch(e){
    if(v.degradationPreference==='maintain-resolution'&&!p.skipPreference){p.skipPreference=true;p.config=null;return}
    if(fps!==60)throw e;
    // Если браузер не разрешил повышение, оставляем рабочий показ.
    p.no60=true;p.smooth=0;p.config=null;return
   }
   p.config=config;p.rate=rate;p.errors=0;
   if(level===3&&!p.paused)warn(group>1?'У одного из зрителей показ на паузе для сохранения звука':'Показ на паузе для сохранения звука');
   if(p.paused&&level!==3)p.probeUntil=performance.now()+4000;
   p.paused=level===3
  }finally{
   p.busy=false;
   if(p.wakePending){
    p.wakePending=false;adapt(p).catch(()=>{p.config=null})
   }
  }
 }
 setInterval(()=>{if(screen)for(const [id,p] of links)adapt(p).catch(()=>{
  // Старый sender может закрыться во время getStats при смене соединения.
  if(!screen||links.get(id)!==p||p.pc.connectionState!=='connected')return;
  p.errors=(p.errors||0)+1;
  if(p.level===3||p.errors>=2)retry(id)
 })},1600);
 function consent(text,actions){
  document.querySelector('#awayb [data-k=lesson]')?.remove();
  notice.hidden=false;notice.replaceChildren();el('strong',text,notice);
  for(const [label,fn] of actions){const b=el('button',label,notice);b.onclick=fn;if(label.startsWith('Стоп'))b.className='stop'}
 }
 const mime=()=>window.MediaRecorder&&['video/webm;codecs=vp8,opus','video/mp4','video/webm'].find(t=>MediaRecorder.isTypeSupported(t));
 function abort(reason){
  const id=job;clearTimeout(restoreTimer);restoring=false;
  if(session)session.cancel();
  hideRec();delete notice.dataset.live;session=null;job='';asking=false;notice.hidden=true;ui();
  if(id)post('no',{job:id}).catch(()=>{});
  if(reason)warn(reason)
 }
 record.onclick=async()=>{
  if(session)return session.finish();
  if(job||asking)return abort();
  if(!mime()||!HTMLCanvasElement.prototype.captureStream)return warn('Браузер не поддерживает запись урока.');
  if(screen&&!safeSource(screen))return;
  if(!call.ac||call.ac.state!=='running')return warn('Для записи нужен активный звук звонка.');
  document.querySelector('#awayb [data-k=lesson]')?.remove();asking=true;ui();
  try{
   const {remaining}=await post('space');
   if(!asking)return;
   if(remaining<32e6)return abort('Недостаточно места для записи.');
   if(remaining<2100e6&&!confirm('Свободно '+Math.floor(remaining/1e6)+' МБ. При 2,9 Мбит/с это около '+Math.floor(remaining/22e6)+' мин. Начать запись?'))return abort();
   const audible=[...call.peers.keys()].filter(id=>outputRoute(id)!=='none');
   const data=await post('ask',{pilot,mime:mime().split(';')[0],audible});
   if(!asking){if(!session)post('no',data).catch(()=>{});return}
   job=data.job;if(data.solo){await post('yes',{job});return}consent('Ждём согласия всех участников',[['Отменить',()=>abort()]])
  }catch(e){abort(e.message)}
 };
 function begin(allowed){
  const id=job,ac=call.ac;
  const board=el('canvas'),out=el('canvas');
  for(const c of [board,out]){c.width=1920;c.height=1080}
  const ink=board.getContext('2d',{alpha:false}),g=out.getContext('2d',{alpha:false});
  let dirty=true,dead=false,finishing=false,pending=0,seq=0,chain=Promise.resolve(),timer,slow=0;
  const mix=ac.createMediaStreamDestination(),nodes=new Map();
  // Ограничитель пиков только для суммы записываемых голосов, без подключения к динамикам.
  const ceiling=ac.createDynamicsCompressor();
  ceiling.threshold.value=-5;ceiling.knee.value=3;ceiling.ratio.value=16;
  ceiling.attack.value=.002;ceiling.release.value=.14;ceiling.connect(mix);
  const stream=out.captureStream(30);stream.addTrack(mix.stream.getAudioTracks()[0]);
  const recorder=new MediaRecorder(stream,{mimeType:mime(),videoBitsPerSecond:2800000,audioBitsPerSecond:96000});
  const camera={};
  let retrying=false,partial=false,pressureUntil=0,paused=false;
  function paint(){dirty=true}
  function pause(){
   if(!pilot||dead||finishing||recorder.state!=='recording')return;
   recorder.pause();paused=true;reportHealth()
  }
  function resume(){
   if(!paused||dead||finishing)return;
   paused=false;dirty=true;before=performance.now();audio();recorder.resume()
  }
  function stats(){return {pending,retrying,finishing,paused,backlog:queue.length>2,busy:performance.now()<pressureUntil}}
  function unplug(n){
   n.src.disconnect();n.gain.disconnect();if(n.bridge){try{n.origin.disconnect(n.bridge)}catch{}n.bridge.stream.getTracks().forEach(t=>t.stop())}
  }
  function audio(){
   const wanted=new Map();
   const local=call.stream?.getAudioTracks()[0];
   if(local&&call.mic)wanted.set(me,local);
   if(displayAudio?.enabled&&displayAudio.readyState==='live'&&!screen?.muted)wanted.set('display',displayAudio);
   for(const [peer,p] of call.peers){
    if(!allowed.includes(peer))continue; // Never mix an unconsented source, including a late invitation.
    const route=outputRoute(peer);
    if(route==='backup')wanted.set(peer,AU.play[peer].gain);
    else if(route==='main'||route==='both'){
     const tr=p.pc.getReceivers().find(r=>r.track?.kind==='audio')?.track;
     if(tr)wanted.set(peer,tr)
    }
   }
   for(const [k,n] of nodes)if(wanted.get(k)!==n.origin){unplug(n);nodes.delete(k)}
   for(const [k,origin] of wanted)if(!nodes.has(k)){
    let bridge;
    if(origin.context){bridge=origin.context.createMediaStreamDestination();origin.connect(bridge)}
    const src=ac.createMediaStreamSource(bridge?bridge.stream:new MediaStream([origin]));
    const gain=ac.createGain();gain.gain.value=.72;src.connect(gain);gain.connect(ceiling);
    nodes.set(k,{origin,src,bridge,gain})
   }
  }
  function cleanup(){
   clearInterval(timer);ceiling.disconnect();for(const n of nodes.values())unplug(n);nodes.clear();
   stream.getTracks().forEach(t=>t.stop())
  }
  function cancel(){
   dead=true;queue.length=0;pending=0;if(recorder.state!=='inactive')recorder.stop();cleanup()
  }
  function finish(){
   if(finishing||dead)return;
   finishing=true;hideRec();clearInterval(timer);consent('Сохраняем запись…',[]);
   if(recorder.state!=='inactive')recorder.stop()
  }
  // Unacknowledged blobs live only in this tab, never in persistent browser storage.
  // Keep the head until its sequence is acknowledged, including lost HTTP responses.
  const queue=[];
  let error=false;
  function fail(){
   if(dead||job!==id)return;
   if(!pilot)return abort('Запись остановлена без сохранения. Урок можно продолжить.');
   cancel();session=null;job='';asking=false;hideRec();notice.hidden=true;delete notice.dataset.live;ui();
   post('recover',{job:id}).catch(()=>warn('Загрузка прервалась. Через две минуты проверьте, сохранилась ли часть урока.'))
  }
  async function send(op,data,headers){
   const deadline=Date.now()+(pilot?75000:14000);
   while(!dead&&job===id&&Date.now()<deadline){
    if(!restoring)try{
     const ack=await post(op,data,headers);retrying=false;return ack
    }catch(e){
     if(!restoring&&!(e instanceof TypeError)&&e.name!=='TimeoutError')throw e
    }
    retrying=true;
    await new Promise(resolve=>setTimeout(resolve,pilot?900:300))
   }
   throw Error('upload interrupted')
  }
  function enqueue(data){
   queue.push(data);pending+=data.size;
   chain=chain.then(async()=>{
    if(dead||job!==id)return;
    const blob=queue[0];
    // Drain in order without saturating the uplink when the call needs it.
    if(pilot&&call.on&&queue.length>1){
     const fragile=AU.on.size||[...call.peers.values()].some(p=>p.bad>0)||[...links.values()].some(p=>p.level>=2);
     await new Promise(resolve=>setTimeout(resolve,fragile?850:180))
    }
    const ack=await send('chunk',blob,{'X-Job':id,'X-Seq':String(seq)});
    if(dead||job!==id)return;
    queue.shift();pending-=blob.size;seq++;
    if(!finishing&&ack.remaining<120e6&&!frame.warned){
     frame.warned=true;warn('Для записи осталось менее 120 МБ. При исчерпании места запись сохранится автоматически.')
    }
    if(!finishing&&ack.remaining<24e6){warn('Сохраняем запись досрочно, заканчивается место');finish()}
   }).catch(fail)
  }
  recorder.onerror=()=>{if(!pilot)return fail();partial=true;finish()};
  recorder.ondataavailable=({data})=>{
   if(dead||!data.size||error)return;
   if(pending+data.size>(pilot?24e6:6e6)){
    if(!pilot)return fail();
    error=partial=true;finish();return
   }
   // A suspended browser can return a single blob larger than the HTTP limit.
   for(let i=0;i<data.size;i+=3000000)enqueue(data.slice(i,i+3000000));
   if(pilot&&pending>=20e6&&!finishing){
    warn('Связь медленная. Завершаем запись и догружаем очередь. Не закрывайте доску.');finish()
   }
  };
  recorder.onstop=async()=>{
   cleanup();await chain;if(dead||job!==id)return;
   if(!seq)return fail();
   try{await send('finish',{job:id,seq,partial});if(host)await recordings()}catch{fail()}
  };
  const started=performance.now();
  let before=started;
  function frame(){
   if(dead||finishing)return;
   try{
    const now=performance.now(),gap=now-before;before=now;
    if(paused)return;
    slow=gap>450?slow+1:0;
    if(pilot&&gap>90)pressureUntil=now+1200;
    if(now-started>=118*60000){warn('Сохраняем урок до двухчасового ограничения записи. Звонок продолжится.');finish();return}
    if(!frame.timeWarned&&now-started>=113*60000){
     frame.timeWarned=true;warn('Через 5 минут запись автоматически сохранится. Звонок продолжится.')
    }
    if(slow>=3||ac.state!=='running'||(!pilot&&pending>3e6)||!call.on){
     if(pilot&&call.on){partial=true;warn('Запись завершена из-за перегрузки или приостановки звука. Проверьте сохранённую часть.')}
     finish();return
    }
    if(pilot)audio();
    if(AU.on.size||[...call.peers.values()].some(p=>p.bad>0)){
     if(!frame.badAt)frame.badAt=now;
     if(now-frame.badAt>3500&&now-(frame.last||0)<100)return;
    }else frame.badAt=0;
    // Give the live pen and audio priority over the recording compositor.
    if(pilot&&now<pressureUntil&&now-frame.last<65)return;
    if(pilot&&navigator.scheduling?.isInputPending?.({includeContinuous:true})&&now-frame.last<65)return;
    if(!pilot)audio();
    const show=screen?.readyState==='live'&&!screen.muted&&preview?.readyState>=2;
    if(show&&screen.getCaptureHandle?.()?.handle==='uchi-private'){stopShare();return}
    const face=call.cam&&document.querySelector('#tile-me video');
    const vt=face&&face.srcObject?.getVideoTracks()[0];
    const visible=!!(vt?.enabled&&!vt.muted&&vt.readyState==='live'&&face.readyState>=2&&face.videoWidth&&face.videoHeight);
    // Сначала используем свободное поле. Если его нет, оставляем узкую полосу для камеры.
    const margin=visible&&!show?Math.max(0,(1920-1080*(boardRatio?.()||16/9))/2):0;
    const inset=visible&&!show?Math.min(200,2*Math.max(0,200-margin)):0;
    const width=show?840:1920-Math.ceil(inset);
    const changed=frame.face!==visible;
    const faceFrames=visible?face.getVideoPlaybackQuality?.().totalVideoFrames:null;
    const fresh=visible&&(faceFrames==null||faceFrames===0||faceFrames!==frame.faceFrames);
    const pointer=lessonCursor?.(),prev=frame.pointer;
    const moved=pointer?.x!==prev?.x||pointer?.y!==prev?.y||pointer?.laser!==prev?.laser;
    const redraw=dirty||camera.width!==width||motionNodes.size;
    const count=show?preview.getVideoPlaybackQuality?.().totalVideoFrames:0;
    if(!moved&&!changed&&!fresh&&!redraw&&count!=null&&count===frame.count&&now-frame.last<500)return;
    if(!moved&&pilot&&!changed&&!fresh&&!redraw&&show&&count!=null){
     // Use source frame counters, avoiding GPU pixel readback or a second capture.
     if(count!==frame.seen){
      const dt=now-frame.changed;
      frame.moving=dt<140||count-frame.seen>1;
      frame.changed=now;frame.seen=count
     }
     if(!frame.moving&&now-frame.last<95)return
    }
    frame.last=now;frame.count=count;frame.face=visible;frame.faceFrames=faceFrames;
    if(redraw)dirty=lessonFrame(ink,camera,width,1080);
    // Восстанавливаем чистую подложку даже при исчезновении курсора.
    if(!pilot||redraw||!show||moved)g.drawImage(board,0,0,width,1080,0,0,width,1080);
    frame.pointer=pointer;
    if(pointer&&(!pilot||redraw||!show||moved)){
     const {x,y,cw,ch,laser}=pointer,k=Math.min(width/cw,1080/ch);
     g.save();g.beginPath();g.rect(0,0,width,1080);g.clip();
     g.translate((width-cw*k)/2+x*k,(1080-ch*k)/2+y*k);
     const radius=laser?10:8;
     g.beginPath();g.arc(0,0,laser?radius:radius+1,0,Math.PI*2);
     g.strokeStyle=laser?'white':'rgba(255,255,255,.95)';g.lineWidth=laser?5:3;g.stroke();
     g.beginPath();g.arc(0,0,radius,0,Math.PI*2);
     g.strokeStyle=laser?'#ed283b':'rgba(0,0,0,.8)';g.lineWidth=laser?3:2;g.stroke();
     g.restore()
    }
    if(show){
     const w=preview.videoWidth,h=preview.videoHeight;
     const area=visible?936:1080;
     const k=Math.min(1080/w,area/h);
     g.fillStyle='#15121f';g.fillRect(width,0,1080,1080);g.imageSmoothingQuality='high';
     g.drawImage(preview,width+(1080-w*k)/2,Math.min((1080-h*k)/2,area-h*k),w*k,h*k)
    }else if(inset){
     g.fillStyle='#15121f';g.fillRect(width,0,1920-width,1080)
    }
    if(visible){
     const scale=Math.min(176/face.videoWidth,120/face.videoHeight);
     const w=face.videoWidth*scale,h=face.videoHeight*scale,x=1904-w,y=1064-h;
     g.save();g.beginPath();
     if(g.roundRect)g.roundRect(x,y,w,h,12);else g.rect(x,y,w,h);
     g.clip();g.drawImage(face,x,y,w,h);
     g.lineWidth=3;g.strokeStyle='rgba(255,255,255,.75)';g.stroke();g.restore()
    }
   }catch{fail()}
  }
  session={paint,cancel,finish,pause,resume,stats,fail};audio();recorder.start(1000);timer=setInterval(frame,1000/30);frame()
 }
 async function recordings(){
  const {list,teacher}=await post('list');
  if(!teacher||!host||window.frameElement?.id!=='fr')return;
  document.getElementById('lessonLibrary')?.querySelector('video')?.release();document.getElementById('lessonLibrary')?.remove();
  const dlg=el('dialog',null,document.body);dlg.id='lessonLibrary';dlg.className='lesson-panel';
  el('button','Закрыть',dlg).onclick=()=>dlg.close();dlg.onclose=()=>{dlg.querySelector('video')?.release();dlg.remove()};
  el('h3','Записи этой доски',dlg);el('p','Хранение 7 дней. До 118 минут и 2,2 ГБ на урок и 3 ГБ на аккаунт. Доступ ученикам открываете вы.',dlg);
  if(!list.length)el('p','Пока нет записей',dlg);
  for(const item of list){
   const row=el('section',null,dlg);el('div',new Date(item.start).toLocaleString('ru')+' · '+(item.size/1e6).toFixed(1)+' МБ',row);
   el('button','Проверить запись',row).onclick=async()=>{
    try{
     await post('preview?id='+item.id);
     dlg.querySelector('video')?.release();dlg.querySelector('video')?.remove();dlg.querySelector('.lessonSpeed')?.remove();
     const player=el('video',null,row);player.controls=player.playsInline=true;player.style.cssText='display:block;width:100%;max-height:42vh';
     window.lessonSpeed(player);
     // Range requests can arrive long after playback began, including after a pause.
     const renew=()=>post('preview?id='+item.id).catch(()=>{});
     const refresh=setInterval(renew,180000);
     const resume=()=>{if(!document.hidden)renew()};
     document.addEventListener('visibilitychange',resume);
     player.release=()=>{player.disposeStream?.();clearInterval(refresh);document.removeEventListener('visibilitychange',resume);player.pause()};
     player.src=api+'preview?id='+item.id;player.play().catch(()=>{})
    }catch(e){warn(e.message)}
   };
   if(item.partial)el('div','Восстановленная часть · проверьте перед выдачей',row);
   const state=el('div',item.shared?'Доступна ученикам':'Только для вас',row);
   for(const [op,label] of [['publish',item.shared?'Закрыть доступ':'Открыть ученикам'],['delete','Удалить']]){
    const action=el('button',label,row);action.onclick=async()=>{
     if(op==='delete'&&!confirm('Удалить запись без возможности восстановления?'))return;
     action.disabled=true;
     try{
      const data=await post(op+'?id='+item.id);
      if(op==='delete'){row.querySelector('video')?.release();row.remove();if(!dlg.querySelector('section'))el('p','Пока нет записей',dlg)}
      else{
       item.shared=data.shared??!item.shared;
       action.textContent=item.shared?'Закрыть доступ':'Открыть ученикам';
       state.textContent=item.shared?'Доступна ученикам':'Только для вас'
      }
     }catch(e){state.textContent=e.message}finally{action.disabled=false}
    }
   }
  }
  dlg.showModal()
 }
 if(isTeacher)addEventListener('message',e=>{
  if(e.origin===location.origin&&e.source===parent&&e.data?.t==='open-library'&&e.data.room===room&&host&&window.frameElement?.id==='fr')
   recordings().catch(e=>warn(e.message))
 });
 async function event(x){
  try{
   if(x.type==='join'){
    const seq=++joining,resume=secret,previous=job;
    restoring=!!job;session?.pause();
    let state;
    try{state=await post('hello',{}, {'X-Client':x.secret,'X-Resume':resume})}
    catch{
     if(seq!==joining)return;
     if(screen)interrupted();
     if(session&&pilot)session.fail();else if(job)abort('Не удалось подтвердить участие в записи.');
     host=false;ui();return
    }
    if(seq!==joining)return;
    secret=state.resumed?resume:x.secret;
    if(previous&&job===previous&&state.resumed!==previous)abort('Сеанс записи завершён. Проверьте записи уроков.');
    clearTimeout(restoreTimer);clearTimeout(disconnectTimer);disconnectTimer=null;restoring=false;
    host=state.teacher;pilot=!!state.pilot;session?.resume();ui();
    if(host&&screen&&call.on){
     checkSource();
     if(screen)try{await post('share')}catch{if(seq===joining)interrupted()}
    }else if(state.show&&!host)await event({type:'on'});
    else if(watching)clearScreen()
   }else if(x.type==='library'&&!isTeacher){
    document.getElementById('cabf')?.contentWindow?.postMessage({t:'refresh-lessons'},location.origin)
   }else if(x.type==='on'&&!host){watching=true;await post('watch')}
   else if(x.type==='off'&&!host)clearScreen();
   else if(x.type==='gone')closeLink(x.peer);
   else if(x.type==='viewer'&&screen)await offer(x.peer,x.cid);
   else if(x.type==='signal')await signal(x);
   else if(x.type==='waiting'){
    job=x.job;
    consent('Запрошена запись урока. Ответьте на устройстве со звонком.',[['Отказаться',()=>abort()]])
   }else if(x.type==='accepted'){
    if(notice.dataset.live)return;
    job=x.job;
    consent(host?'Запись запрошена на другом устройстве':'Согласие получено. Ждём начала записи.',[[host?'Отменить':'Отозвать',()=>abort()]])
   }else if(x.type==='ask'){
    if(job===x.job&&!notice.hidden)return;
    job=x.job;
    consent('Разрешить запись доски, голосов, камеры преподавателя и демонстрации со звуком? До 7 дней. Просмотр доступен участникам занятия, включая отсутствующих.',[
     ['Согласен',async()=>{try{await post('yes',{job:x.job})}catch{if(job===x.job&&!restoring)warn('Не удалось передать согласие. Повторите попытку.')}}],
     ['Отказаться',()=>abort()]])
   }else if(x.type==='record'){
    if(job===x.job&&notice.dataset.live)return;
    const recorder=host&&x.recorder!==false;
    if(recorder&&(!call.on||window.frameElement?.id!=='fr'||(!asking&&job!==x.job))){post('no',{job:x.job}).catch(()=>{});return}
    job=x.job;asking=false;notice.dataset.live='1';
    live(recorder);
    if(recorder){try{begin(x.allowed)}catch{abort('Браузер не смог начать запись. Звонок продолжается.')}}
    ui()
   }else if(x.type==='ended'){
    clearTimeout(restoreTimer);restoring=false;if(session)session.cancel();job='';session=null;asking=false;notice.hidden=true;hideRec();delete notice.dataset.live;ui();warn(x.why)
   }
  }catch(e){if(x.type!=='join')warn(e.message)}
 }
 function exit(){resumeButton.hidden=true;stopShare();if(session)session.finish();else if(job||asking)abort()}
 if(isTeacher)new MutationObserver(()=>{if(window.frameElement?.id!=='fr')exit()}).observe(window.frameElement,{attributes:true,attributeFilter:['id','style']});
 window.addEventListener('pagehide',e=>{if(!e.persisted)exit()});
 return {event,exit,ui,disconnected(){
  if(screen){
   if(!disconnectTimer)disconnectTimer=setTimeout(interrupted,16000)
  }else clearScreen();
  if(job){
   if(!restoring){
    restoring=true;session?.pause();
    restoreTimer=setTimeout(()=>{restoring=false;if(session&&pilot)session.fail();else if(job)abort('Не удалось восстановить сеанс. Проверьте записи уроков.')},pilot&&session?96000:16000)
   }
  }
 },paint:()=>session?.paint()}
};

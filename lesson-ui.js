'use strict';
window.lessonUI=({room,me,isTeacher,call,AU,outputRoute,lessonFrame,warn,loadCallIce,motionNodes})=>{
 const el=(tag,text,parent)=>{const a=document.createElement(tag);if(text)a.textContent=text;parent?.append(a);return a};
 const style=el('style',null,document.head);
 style.textContent=`
 .lesson-panel{color:#211b35;background:white;border:1px solid #dcd7ed;border-radius:14px;padding:12px;box-shadow:0 6px 26px #20143b26;font:15px/1.45 system-ui}
 .lesson-panel[hidden],#lessonBar[hidden],#lessonBar button[hidden],#callbox.min #lessonBar{display:none!important}
 .lesson-panel button,#lessonBar button{border:0;border-radius:9px;padding:8px 10px;background:#efeaff;color:#482492;font:600 14px system-ui;cursor:pointer;height:auto;width:auto}
 .lesson-panel button:hover,#lessonBar button:hover{background:#e2d9ff}
 .lesson-panel button:disabled{opacity:.55}
 .lesson-panel .stop,#lessonBar button.stop{background:#a51e39!important;color:white!important}
 #lessonBar{display:flex;flex-wrap:wrap;justify-content:center;gap:4px;padding-top:5px;width:0;min-width:100%}
 #lessonNotice{position:fixed;z-index:10200;left:50%;bottom:14px;transform:translateX(-50%);max-width:min(420px,90vw);width:max-content}
 #lessonNotice button,.lesson-panel dialog button{margin:5px}
 #lessonView{position:fixed;z-index:10100;bottom:82px;left:15px;width:min(460px,76vw);padding:6px}
 #lessonView video{display:block;width:100%;max-height:48vh;object-fit:contain;background:#15121f;border-radius:10px;margin-bottom:5px}
 #lessonView.large{inset:1%;width:auto;display:flex;flex-direction:column}
 #lessonView.large video{min-height:0;flex:1;max-height:none}
 #lessonView.small{width:auto;bottom:80px}#lessonView button{margin-right:5px}#lessonView.small video{display:none}
 #lessonLibrary{max-width:min(550px,92vw);max-height:80vh;overflow:auto}
 #lessonLibrary section{padding:10px 0;border-top:1px solid #ddd}#lessonLibrary button{margin:4px}
 #lessonLibrary::backdrop{background:#140e2a66}`;
 const bar=el('div',null,document.getElementById('callbox'));bar.id='lessonBar';bar.hidden=true;
 const share=el('button','Экран',bar),record=el('button','Запись',bar);
 const notice=el('div',null,document.body);notice.className='lesson-panel';notice.id='lessonNotice';notice.hidden=true;
 const view=el('div',null,document.body);view.id='lessonView';view.className='lesson-panel';view.hidden=true;
 const video=el('video',null,view);video.autoplay=video.playsInline=video.muted=true;
 const controls=el('div',null,view),expand=el('button','Увеличить',controls),back=el('button','К доске',controls);
 function resize(mode=''){
  view.className='lesson-panel '+mode;expand.textContent=mode==='large'?'Уменьшить':mode==='small'?'Показать экран':'Увеличить';back.hidden=mode==='small'
 }
 expand.onclick=()=>resize(view.classList.contains('large')?'':'large');
 back.onclick=()=>resize('small');
 let secret='',host=false,screen=null,preview=null,job='',session=null,watching=false,asking=false;
 const links=new Map(),api='/lesson/'+room+'/';
 async function post(op,data={},extra={}){
  const res=await fetch(api+op,{method:'POST',headers:{'X-Lesson':'1','X-Client':secret,
   ...(isTeacher?{'X-Token':localStorage.getItem('tok')||''}:{}),...extra},body:data instanceof Blob?data:JSON.stringify(data),signal:AbortSignal.timeout(14000)});
  if(res.status===403&&!isTeacher&&['watch','signal'].includes(op))
   throw Error('Для просмотра показа откройте личную ссылку ученика в этом браузере и заново войдите на доску.');
  if(!res.ok)throw Error(res.status===409?'Для записи все участники должны открыть доску по своей личной ссылке.':res.status===413?'Не хватает места для записи.':'Действие недоступно. Проверьте подключение и доступ.');
  return res.json()
 }
 function ui(){
  bar.hidden=!host||!call.on;if(isTeacher&&window.frameElement){window.frameElement.dataset.libraryRoom=host?room:'';parent.postMessage({t:'lesson-library'},location.origin)}
  share.textContent=screen?'Остановить показ':'Экран';share.classList.toggle('stop',!!screen);
  record.textContent=session?'Стоп запись':job||asking?'Отменить':'Запись';record.classList.toggle('stop',!!job);
 }
 function closeLink(id){
  const p=links.get(id);if(!p)return;
  links.delete(id);p.pc.close();clearTimeout(p.timer)
 }
 function clearScreen(){
  watching=false;for(const id of links.keys())closeLink(id);
  screen?.stop();screen=null;if(preview)preview.srcObject=null;preview=null;
  video.srcObject=null;view.hidden=true;resize();ui()
 }
 function stopShare(){
  if(!screen)return;
  clearScreen();post('off').catch(e=>warn(e.message))
 }
 const supported=()=>!!navigator.mediaDevices?.getDisplayMedia;
 share.onclick=async()=>{
  if(screen)return stopShare();
  if(!supported())return warn('Этот браузер не поддерживает показ экрана. Просмотр доступен. Для показа откройте доску на компьютере.');
  share.disabled=true;
  let track;
  try{
   // В группе один захват кодируется заново для каждого зрителя.
   const group=call.peers.size>1;
   const ms=await navigator.mediaDevices.getDisplayMedia({video:{width:{ideal:group?1920:2560},height:{ideal:group?1080:1440},frameRate:{ideal:60,max:60}},audio:false,selfBrowserSurface:'exclude',surfaceSwitching:'exclude'});
   track=ms.getVideoTracks()[0];
   if(!call.on||!host||window.frameElement?.id!=='fr'){track.stop();return}
   if(track.getCaptureHandle?.()?.handle==='uchi-private')throw Error('Выберите отдельное окно с материалом, без кабинета.');
   if((job||asking)&&track.getSettings().displaySurface!=='browser')throw Error('Во время записи показывайте отдельную вкладку, чтобы не записать кабинет.');
   track.contentHint='detail';screen=track;preview=el('video');preview.muted=preview.playsInline=true;preview.srcObject=ms;
   preview.play().catch(()=>{if(job)abort('Браузер не смог записать показ')});track.onended=stopShare;
   if(!call.on||track.readyState==='ended'||screen!==track)throw Error('Показ завершён');
   await post('share');ui()
  }catch(e){track?.stop();clearScreen();if(e.name!=='NotAllowedError'&&e.name!=='AbortError')warn(e.message)}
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
  closeLink(id);
  if(host&&screen)offer(id).catch(()=>closeLink(id));
  else if(watching)post('watch').catch(()=>{})
 }
 async function offer(id){
  if(!screen)return;
  if(!links.has(id)&&links.size>=8){warn('В пилоте показ ограничен восемью зрителями');return}
  const p=peer(id,crypto.randomUUID(),call.ice);
  const tr=p.pc.addTransceiver(screen,{direction:'sendonly',sendEncodings:[{maxBitrate:Math.min(8000000,Math.floor(12000000/links.size)),maxFramerate:30,priority:'very-low'}]});
  p.sender=tr.sender;
  await p.pc.setLocalDescription(await p.pc.createOffer());
  await p.signal('offer',p.pc.localDescription)
 }
 const early=new Map();
 async function signal({peer:id,round,kind,data}){
  if(!screen&&!watching)return;
  let p=links.get(id);
  if(kind==='offer'&&!host){
   p=peer(id,round,call.ice||await loadCallIce());
   p.pc.ontrack=e=>{if(e.track.kind==='video'&&watching){
    if(view.hidden)resize("large");video.srcObject=new MediaStream([e.track]);view.hidden=false;video.play().catch(()=>warn('Нажмите на экран для просмотра'))
   }};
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
 async function adapt(p){
  if(!p.sender||p.busy||p.pc.connectionState!=='connected')return;
  p.busy=true;
  try{
   let rtt=0,loss=0,capacity=Infinity,cpu=false,limited=false,pathRtt=null;
   for(const v of (await p.pc.getStats()).values()){
    if(v.type==='remote-inbound-rtp'&&v.timestamp!==p.lastReport){p.lastReport=v.timestamp;loss=Math.max(loss,v.fractionLost||0);rtt=Math.max(rtt,v.roundTripTime||0)}
    if(v.type==='outbound-rtp'){
     cpu ||= v.qualityLimitationReason==='cpu';
     limited ||= v.qualityLimitationReason==='bandwidth'
    }
    if(v.type==='candidate-pair'&&v.nominated){pathRtt=v.currentRoundTripTime;rtt=Math.max(rtt,v.currentRoundTripTime||0);capacity=v.availableOutgoingBitrate??Infinity}
   }
   const audioBad=AU.on.size||[...call.peers.values()].some(v=>v.bad>0||['failed','disconnected'].includes(v.pc.connectionState));
   // Без исходящих кадров отчёты видео застывают. После трёх стабильных
   // интервалов ICE и звука пробуем снова с низкой частотой и скоростью.
   const probing=p.paused||performance.now()<p.probeUntil;
   if(probing){
    loss=0;cpu=false;rtt=pathRtt??0;capacity=Infinity;
   }
   const bad=cpu||loss>.04||rtt>.28||capacity<450000;
   if(audioBad||loss>.12||rtt>.6||capacity<160000){p.level=3;p.good=0}
   else if(bad){p.level=p.paused?3:2;p.good=0}
   else if(!p.paused&&(loss>.02||rtt>.18)){p.level=1;p.good=0}
   else if(++p.good>=3){p.level=Math.max(0,p.level-1);p.good=0}
   const group=links.size,level=Math.max(p.level,group>3?1:0);
   // Начинаем с 30. Повышаем частоту отдельно для каждого зрителя
   // после трёх спокойных замеров. На понижение реагируем сразу.
   const stable=level===0&&!probing&&!limited&&!p.no60&&group<=2&&
    (screen?.getSettings().frameRate??60)>30&&pathRtt!=null&&
    rtt<.12&&loss<.01&&capacity>=(p.smooth===3?2000000:3000000);
   p.smooth=stable?Math.min(3,p.smooth+1):0;
   const fps=p.smooth===3?60:[30,15,5,2][level];
   const v=p.sender.getParameters(),enc=v.encodings?.[0];if(!enc)return;
   // WebRTC сам выбирает скорость внутри бюджета. Занижение по оценке
   // текущей скорости статичного кадра мешает восстановлению качества.
   const rate=Math.floor(Math.min([8000000,3200000,420000,100000][level],
    [12000000,8000000,1000000,100000][level]/Math.max(1,group)));
   const config=[level,group,fps].join('/');
   if(config===p.config&&Math.abs(rate-p.rate)<100000)return;
   Object.assign(enc,{maxBitrate:Math.max(50000,rate),active:level!==3,scaleResolutionDownBy:[1,1,2,3][level],maxFramerate:fps});
   try{await p.sender.setParameters(v)}
   catch(e){
    if(fps!==60)throw e;
    // Если браузер не разрешил повышение, оставляем рабочий показ.
    p.no60=true;p.smooth=0;p.config=null;return
   }
   p.config=config;p.rate=rate;
   if(level===3&&!p.paused)warn('Показ на паузе для сохранения звука');
   if(p.paused&&level!==3)p.probeUntil=performance.now()+4000;
   p.paused=level===3
  }finally{p.busy=false}
 }
 setInterval(()=>{if(screen)for(const p of links.values())adapt(p).catch(()=>{if(screen){warn('Не удалось ограничить трафик. Показ остановлен.');stopShare()}})},1600);
 function consent(text,actions){
  document.querySelector('#awayb [data-k=lesson]')?.remove();
  notice.hidden=false;notice.replaceChildren();el('strong',text,notice);
  for(const [label,fn] of actions){const b=el('button',label,notice);b.onclick=fn;if(label.startsWith('Стоп'))b.className='stop'}
 }
 const mime=()=>window.MediaRecorder&&['video/webm;codecs=vp8,opus','video/mp4','video/webm'].find(t=>MediaRecorder.isTypeSupported(t));
 function abort(reason){
  const id=job;
  if(session)session.cancel();
  delete notice.dataset.live;session=null;job='';asking=false;notice.hidden=true;ui();
  if(id)post('no',{job:id}).catch(()=>{});
  if(reason)warn(reason)
 }
 record.onclick=async()=>{
  if(session)return session.finish();
  if(job||asking)return abort();
  if(!mime()||!HTMLCanvasElement.prototype.captureStream)return warn('Браузер не поддерживает запись урока.');
  if(screen&&screen.getSettings().displaySurface!=='browser')return warn('Остановите показ окна или экрана. Для записи выберите отдельную вкладку.');
  if(!call.ac||call.ac.state!=='running')return warn('Для записи нужен активный звук звонка.');
  document.querySelector('#awayb [data-k=lesson]')?.remove();asking=true;ui();
  try{
   const data=await post('ask',{mime:mime().split(';')[0]});
   if(!asking){if(!session)post('no',data).catch(()=>{});return}
   job=data.job;consent('Ждём согласия всех участников',[['Отменить',()=>abort()]])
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
  function paint(){dirty=true}
  function unplug(n){
   n.src.disconnect();n.gain.disconnect();if(n.bridge){try{n.origin.disconnect(n.bridge)}catch{}n.bridge.stream.getTracks().forEach(t=>t.stop())}
  }
  function audio(){
   const wanted=new Map();
   const local=call.stream?.getAudioTracks()[0];
   if(local&&call.mic)wanted.set(me,local);
   for(const [peer,p] of call.peers){
    if(!allowed.includes(peer))throw Error('Изменился состав звонка');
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
   dead=true;if(recorder.state!=='inactive')recorder.stop();cleanup()
  }
  function finish(){
   if(finishing||dead)return;
   finishing=true;clearInterval(timer);consent('Сохраняем запись…',[]);
   if(recorder.state!=='inactive')recorder.stop()
  }
  function fail(){if(!dead&&job===id)abort('Запись остановлена без сохранения. Урок можно продолжить.')}
  recorder.onerror=fail;
  recorder.ondataavailable=({data})=>{
   if(dead||!data.size)return;
   pending+=data.size;
   if(pending>6e6)return fail();
   chain=chain.then(async()=>{
    if(dead)return;
    const {remaining}=await post('chunk',data,{'X-Job':id,'X-Seq':String(seq++)});pending-=data.size;
    if(!finishing&&remaining<8e6){warn('Сохраняем запись досрочно, заканчивается место');finish()}
   }).catch(fail)
  };
  recorder.onstop=async()=>{
   cleanup();await chain;if(dead||job!==id)return;
   try{await post('finish',{job:id,seq});if(host)await recordings()}catch{fail()}
  };
  let before=performance.now();
  function frame(){
   if(dead||finishing)return;
   try{
    const now=performance.now();slow=now-before>450?slow+1:0;before=now;
    if(AU.on.size||[...call.peers.values()].some(p=>p.bad>0)){
     if(!frame.badAt)frame.badAt=now;
     if(now-frame.badAt>3500){warn('Сохраняем запись досрочно, чтобы не мешать звуку');finish();return}
    }else frame.badAt=0;
    if(slow>=3||ac.state!=='running'||pending>3e6||!call.on){finish();return}
    audio();
    const show=screen&&preview?.readyState>=2&&screen.getSettings().displaySurface==='browser';
    if(show&&screen.getCaptureHandle?.()?.handle==='uchi-private'){stopShare();return}
    const width=show?840:1920;
    if(dirty||camera.width!==width||motionNodes.size)dirty=lessonFrame(ink,camera,width,1080);
    g.drawImage(board,0,0,width,1080,0,0,width,1080);
    if(show){
     const w=preview.videoWidth,h=preview.videoHeight,k=Math.min(1080/w,1080/h);
     g.fillStyle='#15121f';g.fillRect(width,0,1080,1080);g.imageSmoothingQuality='high';
     g.drawImage(preview,width+(1080-w*k)/2,(1080-h*k)/2,w*k,h*k)
    }
   }catch{fail()}
  }
  session={paint,cancel,finish};audio();recorder.start(1000);timer=setInterval(frame,1000/30);frame()
 }
 async function recordings(){
  const {list,teacher}=await post('list');
  if(!teacher||!host||window.frameElement?.id!=='fr')return;
  document.getElementById('lessonLibrary')?.remove();
  const dlg=el('dialog',null,document.body);dlg.id='lessonLibrary';dlg.className='lesson-panel';
  el('button','Закрыть',dlg).onclick=()=>dlg.close();dlg.onclose=()=>{dlg.querySelector('video')?.pause();dlg.remove()};
  el('h3','Записи этой доски',dlg);el('p','Хранение 7 дней. До 1,5 ГБ на урок и 3 ГБ на аккаунт. Доступ ученикам открываете вы.',dlg);
  if(!list.length)el('p','Пока нет записей',dlg);
  for(const item of list){
   const row=el('section',null,dlg);el('div',new Date(item.start).toLocaleString('ru')+' · '+(item.size/1e6).toFixed(1)+' МБ',row);
   el('button','Проверить запись',row).onclick=async()=>{
    try{
     await post('preview?id='+item.id);
     dlg.querySelector('video')?.pause();dlg.querySelector('video')?.remove();
     const player=el('video',null,row);player.controls=player.playsInline=true;player.style.cssText='display:block;width:100%;max-height:42vh';
     player.src=api+'preview?id='+item.id;player.play().catch(()=>{})
    }catch(e){warn(e.message)}
   };
   const state=el('div',item.shared?'Доступна ученикам':'Только для вас',row);
   for(const [op,label] of [['publish',item.shared?'Закрыть доступ':'Открыть ученикам'],['delete','Удалить']]){
    const action=el('button',label,row);action.onclick=async()=>{
     if(op==='delete'&&!confirm('Удалить запись без возможности восстановления?'))return;
     action.disabled=true;
     try{
      const data=await post(op+'?id='+item.id);
      if(op==='delete'){row.querySelector('video')?.pause();row.remove();if(!dlg.querySelector('section'))el('p','Пока нет записей',dlg)}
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
    clearScreen();abort();host=false;ui();secret=x.secret;
    const state=await post('hello');if(secret!==x.secret)return;
    host=state.teacher;ui();if(state.show&&!host)await event({type:'on'})
   }else if(x.type==='library'&&!isTeacher){
    document.getElementById('cabf')?.contentWindow?.postMessage({t:'refresh-lessons'},location.origin)
   }else if(x.type==='on'&&!host){watching=true;await post('watch')}
   else if(x.type==='off')clearScreen();
   else if(x.type==='gone')closeLink(x.peer);
   else if(x.type==='viewer'&&screen)await offer(x.peer);
   else if(x.type==='signal')await signal(x);
   else if(x.type==='ask'){
    job=x.job;
    consent('Разрешить запись доски, голосов и показанной вкладки? До 7 дней. Просмотр доступен участникам занятия, включая отсутствующих.',[
     ['Согласен',async()=>{try{await post('yes',{job:x.job});if(job===x.job&&!notice.dataset.live)consent('Согласие получено. Ждём остальных.',[['Отозвать',()=>abort()]])}catch{abort()}}],
     ['Отказаться',()=>abort()]])
   }else if(x.type==='record'){
    if(host&&(!call.on||window.frameElement?.id!=='fr'||(!asking&&job!==x.job))){post('no',{job:x.job}).catch(()=>{});return}
    job=x.job;asking=false;notice.dataset.live='1';
    consent('● Идёт запись урока',[[host?'Стоп':'Отозвать согласие',()=>host?session?.finish():abort()]]);
    if(host){try{begin(x.allowed)}catch{abort('Браузер не смог начать запись. Звонок продолжается.')}}
    ui()
   }else if(x.type==='ended'){
    if(session)session.cancel();job='';session=null;asking=false;notice.hidden=true;delete notice.dataset.live;ui();warn(x.why)
   }
  }catch(e){if(x.type!=='join')warn(e.message)}
 }
 function exit(){stopShare();if(session)session.finish();else if(job||asking)abort()}
 if(isTeacher)new MutationObserver(()=>{if(window.frameElement?.id!=='fr')exit()}).observe(window.frameElement,{attributes:true,attributeFilter:['id','style']});
 window.addEventListener('pagehide',exit);
 return {event,exit,ui,disconnected(){clearScreen();if(job)abort('Связь с доской прервалась. Запись отменена.')},paint:()=>session?.paint()}
};

'use strict';
const fs=require('node:fs'),io=fs.promises,path=require('node:path'),crypto=require('node:crypto');
const key=()=>crypto.randomBytes(16).toString('hex');
const day=86400000, ttl=7*day, limit=2200e6, quota=3e9;
module.exports=function({dir,auth,sign,student,find,groups,members,rooms,body,json}){
 const accounts=new Set((process.env.LESSON_ACCOUNTS??'owner').split(',').map(s=>s.trim()).filter(Boolean));
 const root=path.join(dir,'_lessons'),files=new Map(),jobs=new Map();
 const enabled=id=>accounts.has(find(id)?.owner);
 const file=(id,ext='')=>path.join(root,id+ext);
 const unlink=f=>io.unlink(f).catch(()=>{});
 if(accounts.size){
  fs.mkdirSync(root,{recursive:true,mode:0o700});
  const names=fs.readdirSync(root);
  for(const name of names)if(/^[a-f0-9]{32}\.json$/.test(name)){
   try{const item=JSON.parse(fs.readFileSync(file(name)));if(item.id+'.json'===name&&fs.statSync(file(item.id)).size===item.size)files.set(item.id,item)}catch{}
  }
  for(const name of names)if(/^[a-f0-9]{32}(\.part|\.tmp|\.json)?$/.test(name)&&!files.has(name.slice(0,32)))unlink(file(name));
 }
 const store=async item=>{
  await io.writeFile(file(item.id,'.tmp'),JSON.stringify(item),{mode:0o600});
  await io.rename(file(item.id,'.tmp'),file(item.id,'.json'));
 };
 function remove(id){files.delete(id);unlink(file(id));unlink(file(id,'.json'))}
 const usage=owner=>[...files.values(),...jobs.values()].reduce((s,x)=>s+(x.owner===owner?x.size:0),0);
 const emit=(c,data)=>c.write('event: lesson\ndata: '+JSON.stringify(data)+'\n\n');
 function notify(r,data){for(const c of r.clients)if(c.lid)emit(c,data)}
 function stop(r,why){
  const job=jobs.get(r.id);if(!job)return;
  jobs.delete(r.id);job.closed=true;for(const v of job.participants)clearTimeout(v.resumeTimer);
  if(!job.finishing)unlink(file(job.id,'.part'));
  notify(r,{type:'ended',why})
 }
 function unshare(r){
  if(!r.presenter)return;
  r.presenter=null;notify(r,{type:'off'})
 }
 function join(r,c){
  if(!enabled(r.id))return;
  c.secret=key();c.lid=key();
  const j=jobs.get(r.id);
  if(j&&!(j.active&&[...j.participants].some(v=>v.cid===c.cid)))
   stop(r,'Состав участников изменился. Запросите согласие заново.');
  emit(c,{type:'join',secret:c.secret})
 }
 function leave(r,c){
  if(r.presenter===c)unshare(r);
  if(c.lid&&r.presenter)emit(r.presenter,{type:'gone',peer:c.lid});
  const j=jobs.get(r.id);
  if(!j?.participants.has(c)||j.finishing)return;
  if(!j.active)return stop(r,'Участник отключился. Запросите согласие заново.');
  // A transport reconnect is not a new person. Only a verified resume can take this slot.
  c.resumeTimer=setTimeout(()=>{
   if(jobs.get(r.id)!==j||!j.participants.has(c)||j.finishing)return;
   if(j.seq&&!j.busy)saveJob(j).catch(()=>{});
   else stop(r,'Связь с участником потеряна.')
  },15000);c.resumeTimer.unref()
 }
 function sweep(){
  const now=Date.now();
  for(const f of files.values())if(f.until<=now)remove(f.id);
  for(const j of jobs.values())if(now-j.last>45000||now-j.start>2*3600000)stop(j.r,'Истекло время записи или ожидания')
 }
 sweep();setInterval(sweep,15000).unref();
 const eligible=(s,id)=>s&&(s.id===id||groups(s.id).some(g=>g.id===id));
 const audience=(owner,id)=>sign('lesson:'+owner+':'+id);
 const canRead=(f,s)=>s&&f.shared&&eligible(s,f.room)&&f.audience.includes(audience(f.owner,s.id));
 const okFile=f=>f&&enabled(f.room)&&find(f.room).owner===f.owner&&Date.now()<f.until;
 const buildIndex=require('./lesson-index');
 const indexes=new Map();
 let queue=Promise.resolve();
 function indexed(f){
  if(f.mime!=='video/webm')return null;
  if(!indexes.has(f.id)){
   const pending=queue.then(()=>buildIndex(file(f.id),f.size)).catch(()=>null);
   queue=pending.then(()=>{if(indexes.size>12)indexes.delete(indexes.keys().next().value)});
   indexes.set(f.id,pending)
  }
  return indexes.get(f.id)
 }
 async function serve(req,res,f,pupil){
  const idx=await indexed(f);
  if(res.destroyed)return;
  if(!okFile(files.get(f.id))||(pupil&&!canRead(files.get(f.id),pupil))){res.writeHead(404);return res.end()}
  const head=idx?.head,delta=head?head.length-idx.offset:0,total=f.size+delta;
  if(req.headers['x-lesson-index']==='1'){
   if(!idx){res.writeHead(204);return res.end()}
   return json(res,{points:idx.points,init:idx.init,total,duration:idx.duration})
  }
  const range=req.headers.range,m=range&&/^bytes=(\d*)-(\d*)$/.exec(range);
  let a=0,b=total-1;
  if(m){
   if(!m[1])a=Math.max(0,total-Number(m[2]));
   else{a=Number(m[1]);if(m[2])b=Math.min(b,Number(m[2]))}
  }
  res.setHeader('Accept-Ranges','bytes');
  if(a>b||range&&!m){res.writeHead(416,{'Content-Range':'bytes */'+total});return res.end()}
  if(m)res.setHeader('Content-Range','bytes '+a+'-'+b+'/'+total);
  res.writeHead(m?206:200,{'Content-Type':f.mime,'Content-Length':b-a+1,'X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; media-src 'self'"});
  if(head&&a<head.length){
   res.write(head.subarray(a,b+1));a=head.length;
   if(a>b)return res.end()
  }
  const stream=fs.createReadStream(file(f.id),{start:a-delta,end:b-delta});
  res.on('close',()=>stream.destroy());stream.on('error',()=>res.destroy());stream.pipe(res)
 }
 function saveJob(j){
  const {r,owner}=j,id=r.id;
     j.finishing=true;
     const item={id:j.id,owner,room:id,start:j.start,until:j.start+ttl,mime:j.mime,size:j.size,shared:false,
      audience:(find(id).type==='group'?members(id):[id]).map(sid=>audience(owner,sid))};
     return io.rename(file(j.id,'.part'),file(j.id)).then(()=>store(item)).then(()=>{
      if(j.closed)throw Error()
      files.set(item.id,item);stop(r,'Запись сохранена')
     }).catch(()=>{remove(item.id);unlink(file(j.id,'.part'));if(!j.closed)stop(r,'Ошибка сохранения');throw Error()})
 }
 function route(req,res,u){
  res.setHeader('Cache-Control','private, no-store');
  const deny=(code=403)=>{res.writeHead(code);res.end()};
  const m=/^\/lesson\/([a-z0-9]{4,32})\/([a-z]+)$/.exec(u.pathname);
  if(!m||!enabled(m[1]))return deny();
  const [,id,op]=m,r=rooms[id],owner=find(id).owner;
  const account=auth(req),teacher=account?.id===owner;
  const s=student(req);
  if(account&&!teacher)return deny();
  const rec=files.get(u.searchParams.get('id'));
  if(op==='preview'&&okFile(rec)&&rec.room===id){
   const secure=req.socket.encrypted||req.headers['x-forwarded-proto']==='https';
   const proof=expires=>sign('preview:'+owner+':'+rec.id+':'+expires);
   if(req.method==='POST'&&teacher&&req.headers['x-lesson']==='1'){
    const expires=Date.now()+300000;
    res.setHeader('Set-Cookie','lesson_preview='+expires+'.'+proof(expires)+'; Path='+u.pathname+'; HttpOnly; SameSite=Strict; Max-Age=300'+(secure?'; Secure':''));
    return json(res,{})
   }
   const cookie=/(?:^|;\s*)lesson_preview=(\d+)\.([\w-]+)/.exec(req.headers.cookie||'');
   if(req.method==='GET'&&cookie&&+cookie[1]>Date.now()&&proof(cookie[1])===cookie[2])return serve(req,res,rec);
   return deny()
  }
  if(op==='play'&&req.method==='GET'){
   if(!okFile(rec)||rec.room!==id||!canRead(rec,s))return deny();
   return serve(req,res,rec,s)
  }
  if(req.method!=='POST'||req.headers['x-lesson']!=='1')return deny();
  if(!teacher&&!eligible(s,id))return deny();
  if(op==='list'){
   const list=[...files.values()].filter(f=>okFile(f)&&f.room===id&&(teacher||canRead(f,s)))
    .map(({id,start,size,shared,until})=>({id,start,size,shared,until})).sort((a,b)=>b.start-a.start);
   return json(res,{teacher,list})
  }
  if(op==='delete'||op==='publish'){
   if(!teacher||!okFile(rec)||rec.room!==id||rec.busy)return deny();
   if(op==='delete'){remove(rec.id);if(r)notify(r,{type:'library'});return json(res,{})}
   rec.busy=true;
   const next={...rec,busy:false,shared:!rec.shared};
   return store(next).then(()=>{files.set(next.id,next);if(r)notify(r,{type:"library"});json(res,{shared:next.shared})}).catch(()=>{rec.busy=false;deny(500)})
  }
  const c=r&&[...r.clients].find(v=>v.secret&&v.secret===req.headers['x-client']);
  if(!c&&op==='no'){
   // A participant can still withdraw while the event stream is reconnecting.
   const active=jobs.get(id);
   const v=active&&[...active.participants].find(v=>v.secret&&v.secret===req.headers['x-client']);
   if(v&&v.identity===(teacher?owner:s.id)&&v.role===(teacher?'teacher':'student')){
    stop(r,'Запись отменена участником');return json(res,{})
   }
  }
  if(!c)return deny();
  if(op==='hello'){
   const role=teacher?'teacher':'student',identity=teacher?owner:s.id;
   const active=jobs.get(id);
   if(active?.active){
    const old=[...active.participants].find(v=>v.cid===c.cid);
    if(!old||old.identity!==identity||old.role!==role)return deny();
    if(old!==c){
     if(old.secret!==req.headers['x-resume'])return deny();
     clearTimeout(old.resumeTimer);
     active.participants.delete(old);active.participants.add(c);
     if(active.host===old)active.host=c;
     // Keep the per-tab credential stable across interrupted hello responses.
     c.secret=old.secret;old.secret=null;old.role=null;
    }
   }
   c.role=role;c.identity=identity;
   return json(res,{teacher,resumed:active?.active?active.id:null,show:!!r.presenter&&r.presenter!==c})
  }
  if(!c.role||c.identity!==(teacher?owner:s.id)||teacher!==(c.role==='teacher'))return deny();
  if(op==='space'&&teacher)return io.statfs(root).then(stat=>json(res,{
   remaining:Math.min(limit,quota-usage(owner),stat.bavail*stat.bsize-1e9)
  })).catch(()=>deny(507));
  const j=jobs.get(id);
  if(op==='chunk'){
   const n=Number(req.headers['content-length']);
   if(!teacher||!j||j.host!==c||!j.active||j.finishing||j.id!==req.headers['x-job'])return deny();
   const seq=Number(req.headers['x-seq']);
   if(j.seq>0&&seq===j.seq-1&&n===j.lastBytes){req.resume();return json(res,{remaining:j.remaining})}
   if(j.busy){req.resume();return deny(503)}
   if(j.seq!==seq)return deny();
   if(!Number.isSafeInteger(n)||n<=0||n>4e6||j.size+n>limit||usage(owner)+n>quota){stop(r,'Достигнут лимит записи');return deny(413)}
   j.busy=true;j.size+=n;
   return (async()=>{
    const stat=await io.statfs(root);
    if(stat.bavail*stat.bsize-n<1e9)throw Error();
    const parts=[];for await(const part of req)parts.push(part);
    if(j.closed)return deny();
    if(!req.complete||parts.reduce((sum,b)=>sum+b.length,0)!==n)throw Error();
    await io.appendFile(file(j.id,'.part'),Buffer.concat(parts),{mode:0o600});
    if(j.closed){await unlink(file(j.id,'.part'));return deny()}
    j.seq++;j.busy=false;j.last=Date.now();j.lastBytes=n;
    j.remaining=Math.min(limit-j.size,quota-usage(owner),stat.bavail*stat.bsize-1e9-n);
    json(res,{remaining:j.remaining})
   })().catch(()=>{
    if(!req.complete&&!j.closed){j.busy=false;j.size-=n;return deny(503)}
    if(!j.closed)stop(r,'Не удалось сохранить запись');deny(507)
   })
  }
  return body(req,res,64000,x=>{
   if(!x||!r.clients.has(c)||jobs.get(id)!==j)return deny();
   if(op==='watch'&&!teacher&&r.presenter)emit(r.presenter,{type:'viewer',peer:c.lid,cid:c.cid});
   else if(op==='signal'){
    const dest=[...r.clients].find(v=>v.lid===x.peer&&v.role);
    if(!dest||!(teacher?r.presenter===c&&dest.role==='student':r.presenter===dest)||!['offer','answer','ice'].includes(x.kind)||x.kind!=='ice'&&teacher!==(x.kind==='offer'))return deny();
    emit(dest,{type:'signal',peer:c.lid,kind:x.kind,data:x.data,round:x.round})
   }else if(op==='share'&&teacher&&!r.presenter){
    r.presenter=c;notify(r,{type:'on'})
   }else if(op==='off'&&teacher&&c===r.presenter)unshare(r);
   else if(op==='ask'&&teacher&&!j){
    const peers=[...r.clients].filter(v=>v!==c);
    const blocked=reason=>{res.writeHead(409,{'Content-Type':'application/json'});res.end(JSON.stringify({reason}))};
    if(peers.some(v=>v.role!=='student'&&!(v.role==='teacher'&&v.identity===owner)))return blocked('identity');
    // An orphaned invitation is not a participant. Never include an unverified audio source.
    const present=new Set([...r.clients].map(v=>v.cid));
    if(Array.isArray(x.audible)&&x.audible.some(cid=>!present.has(cid)))return blocked('unverifiedAudio');
    for(const cid of r.call)if(!present.has(cid))r.call.delete(cid);
    if(!['video/webm','video/mp4'].includes(x.mime)||usage(owner)>=quota)return deny(413);
    const job={id:key(),r,host:c,owner,mime:x.mime,participants:new Set(r.clients),pending:new Set(peers.length?peers:[c]),start:Date.now(),last:Date.now(),size:0,seq:0};
    jobs.set(id,job);
    for(const v of peers)emit(v,{type:'ask',job:job.id});
    return json(res,{job:job.id,solo:!peers.length})
   }else if(j&&j.id===x.job&&j.participants.has(c)){
    if(op==='no')stop(r,'Запись отменена участником');
    else if(op==='yes'&&j.pending.delete(c)){
     if(!j.pending.size){
      j.active=true;j.last=j.start=Date.now();
      const allowed=[...j.participants].map(v=>v.cid);
      for(const participant of j.participants)emit(participant,{type:'record',job:j.id,recorder:participant===j.host,allowed})
     }
    }else if(op==='finish'&&j.host===c&&teacher&&j.active&&!j.busy&&!j.finishing&&j.size&&j.seq===x.seq){
     return saveJob(j).then(()=>json(res,{}),()=>deny(507))
    }else return deny()
   }else return deny();
   json(res,{})
  },true)
 }
 return {route,join,leave,enabled}
}

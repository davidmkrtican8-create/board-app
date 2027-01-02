const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const board = fs.readFileSync(path.join(__dirname, '..', 'board.html'), 'utf8');
const slice = (from, to) => board.slice(board.indexOf(from), board.indexOf(to, board.indexOf(from)));
const logic = [
  slice('function repairOutput', '// ---------- запасной звук'),
  slice('function directionFor', 'function auStart('),
  slice('const callRecovery=new Map()', 'function auStopAll')
].join('\n');

function fixture() {
  let now = 100000;
  const signals = [], actions = [], diagnostics = [];
  const AU = { directions:new Map(),play:{}, on: new Set(), slowReturn: new Set(), rx: {}, ready: {} };
  const track = { enabled:true, readyState: 'live', muted: false };
  let packets = 0, lost = 0, jitter = 0, counters={};
  const p = {
    id: 'peer02', t0: now, connectedAt: now, wasConnected: true,
    stream: { getAudioTracks: () => [track] },
    pc: {
      connectionState: 'connected', signalingState: 'stable',
      restartIce: () => actions.push('restart'),
      getStats: async () => new Map([['opus',{clockRate:48000}],['audio', {codecId:'opus', id: 'audio', kind: 'audio', type: 'inbound-rtp', packetsReceived: packets, packetsLost: lost, jitter, ...counters }]])
    }
  };
  const status = { mic: true, auSync: 1 };
  const call = { on: true, peers: new Map([[p.id, p]]), st: { [p.id]: status } };
  const player={play:async()=>actions.push('play'),srcObject:p.stream};
  const tile={querySelector:()=>player,_vol:100};
  const context = vm.createContext({
    document:{getElementById:()=>tile},volApply:()=>{},outputRoute:()=>p.route||'main',
    call, AU, me: 'peer01', room: 'room123', AbortController, setTimeout, clearTimeout,
    Date: { now: () => now },
    send: op => signals.push({ ...op }),
    callDiag: (_id, _p, reason) => diagnostics.push(reason),
    auStart: id => { AU.on.add(id); actions.push('fallback'); },
    auStop: id => { AU.on.delete(id); actions.push('resume'); },
    rebuildPeer: () => actions.push('rebuild'),
    fetch: async () => ({ ok: false })
  });
  // Keep the real message handler. Replace only the UI/audio side effect for starting fallback.
  vm.runInContext(logic+'\nglobalThis.api={sampleCallAudio,callRecoveryTick,auIn}',context);
  return {
    call, p, AU, track, tile, status, signals, actions, diagnostics,
    advance: ms => { now += ms; },
    tick: () => context.api.callRecoveryTick(p.id, p, now),
    sample: async (received, missing = 0, j = 0, stats={}) => {
      counters=stats;
      packets += received; lost += missing; jitter = j;
      await context.api.sampleCallAudio(p.id, p);
    },
    signal: data => context.api.auIn({ t: 'au', to: 'peer01', from: p.id, ...data })
  };
}

test('only consecutive long concealment bursts request early fallback',async()=>{
  const f=fixture();
  let total=0,concealed=0,count=0;
  async function step(events){
    f.advance(2000);total+=96000;concealed+=38400;count+=events||0;
    await f.sample(60,40,0,{totalSamplesReceived:total,concealedSamples:concealed,
      concealmentEvents:events==null?undefined:count});
  }
  for(const n of [2,2,40,40,null,2,2])await step(n);
  assert.deepEqual(f.actions,[]);
  f.status.mic=false;await step(2);await step(2);
  assert.deepEqual(f.actions,[]);
  f.status.mic=true;await step(2);await step(2);await step(2);
  assert.deepEqual(f.actions,['fallback']);
});

test('packet loss and jitter are recorded without rebuilding a connection that still carries voice', async () => {
  const f = fixture();
  for (let i=0;i<6;i++) {
    f.advance(2000);await f.sample(85,15,.2);f.tick();
  }
  assert.equal(f.diagnostics.length,1);
  assert.match(f.diagnostics[0],/потери/);
  assert.deepEqual(f.actions,[]);
});

test('silence and an explicitly muted mic do not trigger recovery on a connected call', async () => {
  const f = fixture();
  await f.sample(100);
  f.advance(20000);await f.sample(0);f.tick();
  assert.deepEqual(f.actions,[]);
  f.status.mic=false;f.track.muted=true;
  f.advance(20000);f.tick();
  assert.deepEqual(f.actions,[]);
});

test('a disconnect tries an in-place restart first, then fallback, with time before a rebuild', async () => {
  const f = fixture();
  f.p.pc.connectionState='disconnected';f.p.disconnectedAt=100000;
  f.advance(2500);f.tick();
  assert.deepEqual(f.actions,['restart']);
  f.advance(1200);f.tick();
  assert.deepEqual(f.actions,['restart','fallback']);
  f.advance(12000);f.tick();
  await new Promise(setImmediate);
  assert.deepEqual(f.actions,['restart','fallback','rebuild']);
});

test('a confirmed failure during an established call starts fallback immediately', () => {
  const f = fixture();
  f.p.pc.connectionState='failed';f.p.disconnectedAt=100000;
  f.tick();
  assert.deepEqual(f.actions,['fallback','restart']);
  f.tick();
  assert.deepEqual(f.actions,['fallback','restart']);
});

test('an initial connection failure still allows time to establish the call', () => {
  const f = fixture();
  f.p.pc.connectionState='failed';f.p.wasConnected=false;
  f.tick();
  assert.deepEqual(f.actions,[]);
  f.advance(6000);f.tick();
  assert.deepEqual(f.actions,['fallback','restart']);
});

test('both sides must recover before switching back, and a fresh readiness signal is required', async () => {
  const f = fixture();
  f.AU.on.add(f.p.id);
  f.signal({ k:'off' });
  assert.equal(f.AU.on.has(f.p.id),true);
  f.signal({ k:'on',ready:true });
  for(let i=0;i<4;i++){f.advance(2000);await f.sample(100);f.tick()}
  assert.equal(f.AU.on.has(f.p.id),true);
  assert.ok(f.signals.some(op=>op.ready===true));
  f.signal({ k:'on',ready:true });f.tick();
  assert.deepEqual(f.actions,['resume']);
});

test('audio evidence expires while waiting for the peer to recover', async () => {
  const f = fixture();
  f.AU.on.add(f.p.id);
  for(let i=0;i<4;i++){f.advance(2000);await f.sample(100);f.tick()}
  f.advance(6000);await f.sample(0);
  f.signal({ k:'on',ready:true });f.tick();
  assert.equal(f.AU.on.has(f.p.id),true);
  assert.ok(f.signals.some(op=>op.k==='on'&&!op.ready));
});

test('a candidate received before the offer is applied after the remote description', async () => {
  const events=[];
  const pc={
    signalingState:'stable', remoteDescription:null,
    async setRemoteDescription(description){events.push('description');this.remoteDescription=description},
    async addIceCandidate(candidate){assert.ok(this.remoteDescription);events.push(candidate.candidate)},
    async setLocalDescription(){this.localDescription={type:'answer'}}
  };
  const p={pc,iceBeforeDescription:[]};
  const call={on:true,others:new Map([['peer02','Ученик']]),peers:new Map([['peer02',p]])};
  const ctx=vm.createContext({me:'peer01',call,peer:()=>p,console,peerSignal:(_p,kind)=>events.push(kind)});
  vm.runInContext(slice('function incomingRound(', 'function callInit(list)')+'\nglobalThis.recv=onRtc;',ctx);
  await ctx.recv({from:'peer02',to:'peer01',kind:'ice',data:{candidate:'candidate1'}});
  assert.deepEqual(events,[]);
  await ctx.recv({from:'peer02',to:'peer01',kind:'offer',data:{type:'offer'}});
  assert.deepEqual(events,['description','candidate1','answer']);
});

test('unanswered offer gets a new connection without waiting for signalingState stable',async()=>{
  const f=fixture();
  f.p.wasConnected=false;
  f.p.pc.connectionState='new';
  f.p.pc.signalingState='have-local-offer';
  f.advance(6000);f.tick();
  assert.deepEqual(f.actions,['fallback']);
  f.advance(4500);f.tick();await new Promise(setImmediate);
  assert.deepEqual(f.actions,['fallback','rebuild']);
  f.advance(2000);f.tick();await new Promise(setImmediate);
  assert.equal(f.actions.filter(a=>a==='rebuild').length,1);
});

function protocol(){
  const me='c00000001',id='c00000002',sent=[],timers=new Map();
  const call={on:true,others:new Map([[id,'test']]),peers:new Map()};
  let n=0;
  const peer=(id,round='',waitForOffer=false)=>{
    if(call.peers.has(id))return call.peers.get(id);
    const p={id,round,waitForOffer,pending:new Map(),seen:new Set(),acks:new Set(),iceBeforeDescription:[],
      pc:{signalingState:'stable',remoteDescription:null,applied:0,
        async setRemoteDescription(d){this.remoteDescription=d;this.applied++},
        async setLocalDescription(){this.localDescription={type:'answer'}},
        async addIceCandidate(){this.applied++}
      }};
    call.peers.set(id,p);return p;
  };
  const ctx=vm.createContext({me,call,peer,console,AU:{ready:{}},callRecovery:new Map(),auStop(){},dropPeer:k=>call.peers.delete(k),
    outId:()=>String(++n).padStart(32,'0'),send:msg=>sent.push(msg),
    sig:(to,kind,data)=>sent.push({to,kind,data}),callSt(){},callUI(){},
    setTimeout(fn,delay){timers.set(fn,delay);return fn},clearTimeout(fn){timers.delete(fn)}
  });
  vm.runInContext(slice('function peerSignal(', 'function peer(id,')+slice('function incomingRound(', 'function callInit(list)')+
    '\nglobalThis.api={peerSignal,onRtc}',ctx);
  const tick=delay=>{for(const [fn,d] of [...timers])if(d===delay){timers.delete(fn);fn()}};
  return {me,id,sent,tick,call,p:peer(id),send:ctx.api.peerSignal,recv:msg=>ctx.api.onRtc({from:id,to:me,...msg})};
}
test('retry only missing signals and stop after acknowledgement or hangup',async()=>{
  const f=protocol();
  f.send(f.p,'offer',{type:'offer'});
  f.send(f.p,'ice',{candidate:'ice'});
  await f.recv({kind:'here',data:{ack:[f.sent[1].key]}});
  f.tick(1200);
  assert.equal(f.sent.length,3);assert.equal(f.sent[2].data.retry.kind,'offer');
  await f.recv({kind:'here',data:{ack:[f.sent[0].key]}});
  f.tick(2400);assert.equal(f.sent.length,3);
  f.send(f.p,'ice',{});f.call.on=false;f.tick(1200);assert.equal(f.sent.length,4);
});
test('replayed offer is acknowledged again without applying it twice',async()=>{
  const f=protocol();
  const msg={key:'a'.repeat(32),round:'',kind:'offer',data:{type:'offer'}};
  await f.recv(msg);f.tick(100);
  await f.recv({kind:'here',data:{retry:msg}});f.tick(100);
  assert.equal(f.p.pc.applied,1);
  assert.equal(f.sent.filter(m=>m.kind==='answer').length,1);
  assert.equal(f.sent.filter(m=>m.data.ack).length,2);
});
test('simultaneous resets converge even if the new candidate arrives before hello',async()=>{
  const f=protocol(),round='000000001-'+f.id;
  f.p.round='000000001-'+f.me;
  await f.recv({kind:'ice',round,key:'b'.repeat(32),data:{candidate:'new'}});
  const replacement=f.call.peers.get(f.id);
  assert.equal(replacement.waitForOffer,true);
  await f.recv({kind:'hello',data:{only:f.me,round}});
  await f.recv({kind:'ice',round:f.p.round,key:'c'.repeat(32),data:{candidate:'old'}});
  await f.recv({kind:'offer',round,key:'d'.repeat(32),data:{type:'offer'}});
  assert.equal(f.call.peers.get(f.id),replacement);
  assert.equal(replacement.pc.applied,2);
  assert.equal(replacement.waitForOffer,false);
});
test('late repair and retries cannot bring back a participant after bye',async()=>{
  const f=protocol();
  await f.recv({kind:'bye'});
  await f.recv({kind:'hello',data:{only:f.me,round:'000000001-'+f.id}});
  await f.recv({kind:'hello',data:{repeat:true}});
  await f.recv({kind:'offer',data:{type:'offer'}});
  assert.equal(f.call.peers.size,0);
  assert.equal(f.call.others.size,0);
  await f.recv({kind:'hello',data:{label:'test'}});
  assert.equal(f.call.peers.size,1);
});

function relayFixture(){
  const f=fixture(),{p,call,AU,actions}=f;
  call.adaptiveVoice=true;
  Object.assign(p,{audioPath:'direct',hasRelay:true,route:'backup'});
  let policy='all',count=0;
  p.pc.getConfiguration=()=>({iceTransportPolicy:policy});
  p.pc.setConfiguration=c=>actions.push(policy=c.iceTransportPolicy);
  f.badWindow=async()=>{
    count++;f.advance(2000);
    await f.sample(80,0,0,{totalSamplesReceived:count*96000,concealedSamples:count*36000,
      silentConcealedSamples:0,concealmentEvents:count});
    AU.rx[p.id]=p.q.at;f.tick();
  };
  return f;
}

test('three severe incoming windows with audible backup try TURN once, then recover automatically',async()=>{
  const f=relayFixture();
  for(let i=0;i<3;i++)await f.badWindow();
  assert.deepEqual(f.actions,['fallback']);
  await f.badWindow();
  assert.deepEqual(f.actions,['fallback','relay','restart']);
  for(let i=0;i<13;i++)await f.badWindow();
  assert.deepEqual(f.actions,['fallback','relay','restart','all','restart']);
});

test('no automatic route change when disabled, without audible backup, or without an alternative',async()=>{
  for(const setup of [f=>f.call.adaptiveVoice=false,f=>f.p.route='none',f=>f.p.hasRelay=false,
                       f=>f.p.audioPath='turn',f=>f.status.mic=false,f=>f.p.making=true]){
    const f=relayFixture();setup(f);
    for(let i=0;i<6;i++)await f.badWindow();
    assert.ok(!f.actions.includes('restart')&&!f.actions.includes('relay'));
  }
});

test('failed direct restart gets a TURN attempt before rebuild, with a bounded wait',async()=>{
  const f=relayFixture();f.p.pc.connectionState='failed';f.tick();
  f.advance(12000);f.AU.rx[f.p.id]=112000;f.tick();
  assert.deepEqual(f.actions,['fallback','restart','relay','restart']);
  f.advance(12000);f.tick();await new Promise(setImmediate);
  assert.deepEqual(f.actions.slice(-2),['all','rebuild']);
});

test('browser rejection restores automatic policy and leaves backup playing',async()=>{
  const f=relayFixture();
  f.p.pc.restartIce=()=>{throw Error('unsupported')};
  for(let i=0;i<8;i++)await f.badWindow();
  assert.deepEqual(f.actions,['fallback','relay','all']);
  assert.ok(f.AU.on.has(f.p.id));
});

test('a brief recovery does not reset automatic restart cooldown',async()=>{
  const f=relayFixture();f.p.pc.connectionState='failed';f.tick();
  f.p.pc.connectionState='connected';f.AU.on.clear();
  f.advance(6000);f.p.goodSince=100000;f.p.lastAudioAt=106000;f.tick();
  f.p.pc.connectionState='failed';f.tick();await new Promise(setImmediate);
  assert.deepEqual(f.actions,['fallback','restart','fallback']);
  f.advance(6000);f.tick();
  assert.equal(f.actions.at(-1),'restart');
});

test('live packets with stopped output retry playback before fallback, respecting mute',async()=>{
 const f=fixture();
 f.call.voiceRecovery=f.call.adaptiveVoice=true;
 f.p.route='none';
 const step=async()=>{f.advance(2000);await f.sample(90)};
 f.tile._vol=0;
 for(let i=0;i<5;i++)await step();
 assert.deepEqual(f.actions,[]);
 f.tile._vol=100;
 await step();await step();
 assert.deepEqual(f.actions,['play']);
 f.p.route='main';await step();
 assert.equal(f.p.noOutput,0);
 f.p.route='none';await step();await step();await step();
 assert.deepEqual(f.actions,['play','fallback']);
});

test('buffer recovery requires repeated non-silent damage, not high latency alone',async()=>{
 for(const silent of [true,false]){
  const f=fixture();
  f.call.voiceRecovery=f.call.adaptiveVoice=true;
  for(let i=1;i<=5;i++){
   f.advance(2000);
   const hidden=Math.max(0,i-3)*6000;
   await f.sample(100,0,0,{totalSamplesReceived:96000*i,concealedSamples:hidden,
    silentConcealedSamples:silent?hidden:0,concealmentEvents:i,
    jitterBufferEmittedCount:96000*i,jitterBufferDelay:72000*i,packetsDiscarded:20*i});
   if(i<5)assert.deepEqual(f.actions,[]);
  }
  assert.deepEqual(f.actions,silent?[]:['fallback']);
 }
});

test('TURN reconsideration needs active backup and has a per-peer cooldown',()=>{
 const f=relayFixture();
 f.call.voiceRecovery=true;f.AU.on.add(f.p.id);
 Object.assign(f.p,{audioPath:'turn',bufferTrouble:100000,route:'main'});
 f.AU.rx[f.p.id]=100000;f.tick();
 assert.deepEqual(f.actions,[]);
 f.p.route='backup';f.tick();
 f.advance(20000);f.p.bufferTrouble=f.AU.rx[f.p.id]=120000;f.tick();
 assert.deepEqual(f.actions,['restart']);
});

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const board = fs.readFileSync(path.join(__dirname, '..', 'board.html'), 'utf8');
const slice = (from, to) => board.slice(board.indexOf(from), board.indexOf(to, board.indexOf(from)));
const logic = [
  slice('async function sampleCallAudio', '// ---------- запасной звук'),
  slice('function auIn', 'function auStart(id,remote)'),
  slice('const callRecovery=new Map()', 'function auStopAll')
].join('\n');

function fixture() {
  let now = 100000;
  const signals = [], actions = [], diagnostics = [];
  const AU = { on: new Set(), rx: {}, ready: {} };
  const track = { readyState: 'live', muted: false };
  let packets = 0, lost = 0, jitter = 0;
  const p = {
    id: 'peer02', t0: now, connectedAt: now, wasConnected: true,
    stream: { getAudioTracks: () => [track] },
    pc: {
      connectionState: 'connected', signalingState: 'stable',
      restartIce: () => actions.push('restart'),
      getStats: async () => new Map([['audio', { id: 'audio', kind: 'audio', type: 'inbound-rtp', packetsReceived: packets, packetsLost: lost, jitter }]])
    }
  };
  const status = { mic: true, auSync: 1 };
  const call = { on: true, peers: new Map([[p.id, p]]), st: { [p.id]: status } };
  const context = vm.createContext({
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
    p, AU, track, status, signals, actions, diagnostics,
    advance: ms => { now += ms; },
    tick: () => context.api.callRecoveryTick(p.id, p, now),
    sample: async (received, missing = 0, j = 0) => {
      packets += received; lost += missing; jitter = j;
      await context.api.sampleCallAudio(p.id, p);
    },
    signal: data => context.api.auIn({ t: 'au', to: 'peer01', from: p.id, ...data })
  };
}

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
  const ctx=vm.createContext({me:'peer01',call,peer:()=>p,console,sig:(_id,kind)=>events.push(kind)});
  vm.runInContext(slice('async function onRtc(o)', 'function callInit(list)')+'\nglobalThis.recv=onRtc;',ctx);
  await ctx.recv({from:'peer02',to:'peer01',kind:'ice',data:{candidate:'candidate1'}});
  assert.deepEqual(events,[]);
  await ctx.recv({from:'peer02',to:'peer01',kind:'offer',data:{type:'offer'}});
  assert.deepEqual(events,['description','candidate1','answer']);
});

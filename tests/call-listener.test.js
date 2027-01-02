const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const installListenerTrace = require('./call-listener-trace');

const board = fs.readFileSync(require.resolve('../board.html'), 'utf8');
function part(from, to) {
  const start = board.indexOf(from), end = board.indexOf(to, start);
  assert.ok(start >= 0 && end > start);
  return board.slice(start, end);
}

// Два входящих потока. Подменяем часы, DOM и выход звука, оставляем штатные
// обработчики громкости, сообщений, очереди запасного звука и восстановления.
function listener() {
  let now = 100000;
  const tiles = new Map(), pending = new Set(), timers = new Set(), changes = new Set();
  const call = { on: false, peers: new Map(), st: {}, localFallbacks:new Set() };
  const audioContext = {
    state: 'running', currentTime: 0,
    createBuffer: (_, n, rate) => ({ duration: n / rate, getChannelData: () => new Float32Array(n) }),
    addEventListener: (_,fn)=>changes.add(fn), removeEventListener: (_,fn)=>changes.delete(fn),
    createGain: () => ({ gain: {}, connect() {}, disconnect() {} }),
    createBufferSource: () => ({
      connect() {}, disconnect() {}, start() { pending.add(this); }, stop() { pending.delete(this); }
    })
  };
  const env = vm.createContext({
    call, me: 'listener', Date: { now: () => now }, atob, window: {}, navigator: {},
    setTimeout(fn){timers.add(fn);return fn},clearTimeout(fn){timers.delete(fn)},
    document: { getElementById: key => tiles.get(key) },
    callStart() { call.on = true; }, callStop() { call.on = false; },
    tile: id => tiles.get('tile-' + id),
    callMetric() {}, callSpeakerTarget() {}, auWarm() {}, auCap() {}, note() {}, send() {}, callUI() {}
  });
  const api = vm.runInContext([
    part('function volOff(', 'function audioPrio('),
    part('const AU={', 'function auWarm('),
    part('function auSwitch(', 'function auStopAll('),
    'const fallbackSince=new Map();',
    'const trace=('+installListenerTrace.toString()+')();',
    '({callStart,callStop,tile,auIn,auStart,callRecoveryTick,AU,trace})'
  ].join('\n'), env);
  api.AU.ctx = audioContext;
  function join(id) {
    const stream = { getAudioTracks: () => [{ readyState: 'live', muted: false }] };
    const player = { muted: false, srcObject: stream };
    tiles.set('tile-' + id, { id: 'tile-' + id, querySelector: () => player });
    call.peers.set(id, { id, stream, pc: { connectionState: 'connected' }, goodSince: now, lastAudioAt: now });
    call.st[id] = { mic: true, auSync: 1 };
    api.tile(id, 'test-only', stream);
    return player;
  }
  return {
    ...api, call, join, pending, trace: () => structuredClone(api.trace()),
    advanceAudio(t,state='running'){
      audioContext.currentTime=t;
      if(state!==audioContext.state){audioContext.state=state;for(const fn of changes)fn()}
      for(const fn of [...timers])fn();
      for(const s of [...pending])if(s.endAt<=t){pending.delete(s);s.onended()}
    },
    receive: (from, data) => api.auIn({ to: 'listener', from, ...data }),
    fail(id) {
      const peer=call.peers.get(id);
      peer.wasConnected=true;
      api.auStart(id,false,true);
      peer.goodSince=now;
    },
    tick(id, ms) {
      now += ms;
      const peer = call.peers.get(id);
      peer.lastAudioAt = now;
      api.callRecoveryTick(id, peer, now);
    }
  };
}

test('only a repeated incoming failure waits ten stable seconds',()=>{
  const f=listener();
  f.callStart();f.join('a');f.join('b');
  const ready=id=>f.receive(id,{k:'on',ready:true});
  f.fail('a');f.tick('a',4499);ready('a');
  assert.ok(f.AU.on.has('a'));
  f.tick('a',1);ready('a');
  assert.ok(!f.AU.on.has('a'));
  f.fail('a');f.fail('b');
  f.tick('b',4500);ready('b');
  assert.ok(!f.AU.on.has('b'));
  f.tick('a',0);ready('a');
  assert.ok(f.AU.on.has('a'));
  f.tick('a',5499);ready('a');
  assert.ok(f.AU.on.has('a'));
  f.tick('a',1);ready('a');
  assert.ok(!f.AU.on.has('a'));
  f.receive('a',{k:'on'});
  assert.ok(!f.AU.slowReturn.has('a'));
});

test('one incoming route waits for peer readiness, stops queued audio and ignores late packets', () => {
  const f = listener();
  f.callStart();
  const a = f.join('streamA'), b = f.join('streamB');
  f.receive('streamA', { k: 'on' });
  f.receive('streamA', { k: 'on' });
  const sample = { d: Buffer.alloc(1600, 0xff).toString('base64') };
  f.receive('streamA', sample);
  f.receive('streamA', sample);
  f.receive('streamB', sample);
  assert.equal(f.pending.size, 2);
  assert.equal(a.muted, false,'во время буферизации остаётся основной звук');
  f.advanceAudio(.25);
  assert.equal(a.muted, true);
  assert.equal(b.muted, false);
  f.tick('streamA', 8000);
  assert.equal(a.muted, true);
  assert.equal(b.muted, false);
  f.receive('streamA', { k: 'on', ready: true });
  assert.equal(f.pending.size, 0, 'готовность подтверждена с двух сторон, ждать ещё один тик не нужно');
  assert.equal(a.muted, false);
  f.tick('streamA', 2000);
  f.receive('streamA', sample);
  assert.equal(f.pending.size, 0);
  assert.equal(f.AU.on.size, 0);
  assert.equal(a.muted || b.muted, false);
  assert.deepEqual(f.trace(), [
    { timeMs: 0, participant: 1, channel: 'main', reason: 'track-ready' },
    { timeMs: 0, participant: 2, channel: 'main', reason: 'track-ready' },
    { timeMs: 0, participant: 1, channel: 'fallback', reason: 'peer-request' },
    { timeMs: 8000, participant: 1, channel: 'main', reason: 'recovered' }
  ]);
  f.callStop();
  f.callStart();
  f.join('streamB');
  assert.deepEqual(f.trace(), [{ timeMs: 0, participant: 1, channel: 'main', reason: 'track-ready' }]);
});

test('missing, suspended and exhausted backup never leave the listener muted',()=>{
  const f=listener();f.callStart();
  const a=f.join('streamA'),b=f.join('streamB');
  f.receive('streamA',{k:'on'});
  f.tick('streamA',18000);
  assert.equal(a.muted,false);
  f.receive('streamA',{d:Buffer.alloc(1600,0x88).toString('base64')});
  f.advanceAudio(.25);
  assert.equal(a.muted,true);assert.equal(b.muted,false);
  f.advanceAudio(.3,'suspended');assert.equal(a.muted,false);
  f.advanceAudio(.3);assert.equal(a.muted,true);
  f.advanceAudio(.46);assert.equal(a.muted,false);
  assert.equal(f.pending.size,0);
});

test('split backup is directional and an expired sender cannot silence another peer',()=>{
 const f=listener();
 f.callStart();f.call.voiceRecovery=true;
 const a=f.join('a'),b=f.join('b');
 f.call.st.a.splitAudio=true;
 f.receive('a',{k:'on',split:true});
 f.receive('a',{d:btoa('abc')});
 assert.equal(f.pending.size,0);
 assert.equal(f.AU.directions.get('a').receive,false);
 f.tick('a',18001);
 assert.equal(f.AU.on.size,0);
 assert.equal(a.muted,false);
 assert.equal(b.muted,false);
 f.receive('a',{k:'off',split:true});
 assert.equal(f.AU.directions.size,0);
 f.fail('b');
 assert.equal(f.AU.directions.size,0);
 f.tick('b',5000);
 f.receive('b',{k:'on',ready:true});
 assert.equal(f.AU.on.size,0);
});

test('both directions can request backup and release independently',()=>{
 const f=listener();
 f.callStart();f.call.voiceRecovery=true;f.join('a');
 f.call.st.a.splitAudio=true;
 f.fail('a');
 assert.ok(f.AU.receiveOnly.has('a'));
 f.receive('a',{k:'on',split:true});
 assert.ok(!f.AU.receiveOnly.has('a'));
 f.receive('a',{k:'off',split:true});
 assert.ok(f.AU.receiveOnly.has('a'));
 f.tick('a',11000);
 assert.equal(f.AU.on.size,0);
});

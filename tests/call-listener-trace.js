// Только в тестовой копии, внутри замыкания доски у слушателя:
// const readTrace = (${installListenerTrace.toString()})();
// Канал означает выбор выхода. Наличие звука в нём проверяем отдельно.
function installListenerTrace() {
  const peers = new Map(), events = [];
  let start;
  function record(id, channel, reason) {
    if (!peers.has(id)) peers.set(id, { number: peers.size + 1 });
    const peer = peers.get(id);
    if (peer.channel === channel) return;
    peer.channel = channel;
    events.push({ timeMs: Date.now() - start, participant: peer.number, channel, reason });
  }

  const begin = callStart, end = callStop, render = tile, enable = auStart, disable = auStop;
  callStart = function () {
    peers.clear();
    events.length = 0;
    start = Date.now();
    return begin();
  };
  tile = function (id, _, stream, self) {
    const result = render(...arguments);
    if (call.on && !self && !AU.on.has(id) && stream?.getAudioTracks().some(t => t.readyState === 'live' && !t.muted))
      record(id, 'main', 'track-ready');
    return result;
  };
  auStart = function (id, remote) {
    const wasOn = AU.on.has(id), p = call.peers.get(id);
    const reason = remote ? 'peer-request' : p?.pc.connectionState === 'connected' ? 'audio-interrupted'
      : p?.wasConnected ? 'connection-lost' : 'initial-timeout';
    enable(id, remote);
    if (!wasOn && AU.on.has(id)) record(id, 'fallback', reason);
  };
  auStop = function (id, remote, resumed) {
    const wasOn = AU.on.has(id);
    disable(id, remote, resumed);
    if (wasOn && !AU.on.has(id)) record(id, resumed ? 'main' : 'off',
      resumed ? (remote ? 'peer-ready' : 'recovered') : 'ended');
  };
  callStop = function () {
    end();
    for (const id of peers.keys()) record(id, 'off', 'ended');
    peers.clear();
  };
  return () => events.map(event => ({ ...event }));
}

module.exports = installListenerTrace;

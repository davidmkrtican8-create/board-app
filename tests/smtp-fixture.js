const { EventEmitter } = require('node:events');

const config = { host: 'smtp.example.com', user: 'sender@example.com', pass: 'test-password-only', name: 'УчиДоска' };

function smtp(options = {}) {
  const sockets = [], messages = [];
  return {
    sockets, messages,
    connect() {
      const socket = new EventEmitter();
      socket.commands = []; socket.stage = 0;
      socket.destroy = () => { socket.destroyed = true; };
      const reply = text => queueMicrotask(() => {
        if (socket.destroyed) return;
        if (options.fragment) {
          socket.emit('data', Buffer.from(text.slice(0, 3)));
          socket.emit('data', Buffer.from(text.slice(3)));
        } else socket.emit('data', Buffer.from(text));
      });
      socket.write = data => {
        socket.commands.push(data); const stage = ++socket.stage;
        if (stage === 8) messages.push(data);
        if (options.closeAt === stage) { queueMicrotask(() => socket.emit('close')); return; }
        if (options.errorAt === stage) { queueMicrotask(() => socket.emit('error', Error('private credential must not be echoed'))); return; }
        if (options.rejectAt === stage) { reply(options.rejection || '554 5.7.1 Message rejected under suspicion of SPAM\r\n'); return; }
        const responses = ['', '250-smtp.example.com\r\n250 AUTH LOGIN\r\n', '334 username\r\n', '334 password\r\n', '235 authenticated\r\n', '250 sender ok\r\n', '250 recipient ok\r\n', '354 data\r\n', '250 accepted\r\n', '221 goodbye\r\n'];
        reply(responses[stage]);
      };
      sockets.push(socket); reply('220 smtp.example.com\r\n'); return socket;
    }
  };
}

function textOf(message) {
  const encoded = message.split('\r\n\r\n').slice(1).join('\r\n\r\n').replace(/\r\n\.\r\n$/, '');
  return Buffer.from(encoded, 'base64').toString('utf8');
}

module.exports = { config, smtp, textOf };

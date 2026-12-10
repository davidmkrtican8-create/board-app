const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { fixture, png } = require('./server-fixture');

const preview = Buffer.from(png.split(',')[1], 'base64');
const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
const mp4 = Buffer.from('00000018667479706d703432000000006d70343269736f6d', 'hex');
const webm = Buffer.from('1a45dfa39f4286810142f78101', 'hex');
const files = { preview, gif, mp4, webm, invalid: Buffer.from('<script>alert(1)</script>') };
const ownerHeaders = { 'x-admin': 'test-only-password' };

function telegramFixture(t) {
  const downloads = [];
  const app = fixture(t, { https: {
    request(options, handle) {
      const request = new EventEmitter();
      request.destroy = err => request.emit('error', err);
      request.end = body => queueMicrotask(() => {
        assert.equal(options.host, 'api.telegram.org');
        const response = new EventEmitter();
        response.statusCode = 200;
        let bytes;
        if (options.path === '/botfake-token/getFile') {
          const { file_id: id } = JSON.parse(body);
          bytes = Buffer.from(JSON.stringify({ ok: true, result: { file_path: 'media/' + id + '.bin' } }));
        } else {
          const id = /^\/file\/botfake-token\/media\/(\w+)\.bin$/.exec(options.path)[1];
          downloads.push(id);
          bytes = files[id];
        }
        response.headers = { 'content-length': bytes.length };
        handle(response);
        response.emit('data', bytes);
        response.emit('end');
      });
      return request;
    }
  } });
  vm.runInContext(`
    Object.assign(TG, { token: 'fake-token', bot: 'example_bot', tsubs: { owner: [100], tutor: [200] } });
    T.teachers.push({ id: 'tutor', login: 'tutor', name: 'Test tutor' });
    globalThis.bot = { receive: tgOnMessage, tutorToken: makeToken(byId('tutor')) };
  `, app.context);
  return {
    ...app, downloads,
    tutorHeaders: { 'x-token': app.context.bot.tutorToken },
    receive(chat, media, type = 'private') { return app.context.bot.receive({ chat: { id: chat, type }, ...media }); },
    async list(headers = ownerHeaders) { return JSON.parse((await app.request('/api/admin/stickers', undefined, headers)).body); }
  };
}
const file = (id, fields = {}) => ({ file_id: id, file_unique_id: id, width: 240, height: 120, ...fields });

test('Telegram sticker library requires an authenticated tutor and keeps libraries separate', async t => {
  const app = telegramFixture(t);
  assert.equal((await app.request('/api/admin/stickers')).status, 401);
  await app.receive(999, { sticker: file('preview') });
  await app.receive(100, { sticker: file('preview') }, 'group');
  await app.receive(100, { sticker: file('invalid') });
  assert.deepEqual((await app.list()).items, []);
  await app.receive(100, { sticker: file('preview') });
  await app.receive(100, { sticker: file('preview') });
  await app.receive(200, { sticker: file('webm', { is_video: true, thumbnail: file('preview') }) });
  const [ours] = (await app.list()).items, [theirs] = (await app.list(app.tutorHeaders)).items;
  assert.deepEqual(app.downloads, ['invalid', 'preview', 'webm', 'preview']);
  assert.equal((await app.list()).items.length, 1);
  assert.equal(ours.anim, undefined);
  assert.match(theirs.anim, /\.webm$/);
  await app.request('/api/admin/stickers', { id: theirs.id }, ownerHeaders);
  assert.equal((await app.list(app.tutorHeaders)).items.length, 1);
});

test('GIF and video stickers keep their media on the board after removal from the library', async t => {
  const app = telegramFixture(t);
  await app.receive(100, { animation: file('mp4', { thumbnail: file('preview') }) });
  await app.receive(100, { document: file('gif', { mime_type: 'image/gif', thumbnail: file('preview') }) });
  await app.receive(100, { sticker: file('tgs', { is_animated: true, thumbnail: file('preview') }) });
  const [vector, actualGif, video] = (await app.list()).items;
  assert.equal(vector.anim, undefined);
  assert.match(actualGif.anim, /\.gif$/);
  assert.match(video.anim, /\.mp4$/);
  assert.deepEqual(fs.readFileSync(path.join(app.data, video.anim.slice(1))), mp4);
  const img = { id: 'gif001', src: actualGif.src, anim: actualGif.anim, x: 10, y: 30, w: 240, h: 120 };
  assert.equal((await app.post({ t: 'image', page: 'p1', img })).status, 204);
  assert.equal((await app.post({ t: 'imgset', page: 'p1', id: img.id, x: 40, y: 50, w: 120, h: 60 })).status, 204);
  assert.equal((await app.request('/api/admin/stickers', { id: actualGif.id }, ownerHeaders)).status, 200);
  assert.equal(app.state().images.p1[img.id].anim, actualGif.anim);
  assert.equal(app.state().images.p1[img.id].w, 120);
  assert.deepEqual(fs.readFileSync(path.join(app.data, actualGif.anim.slice(1))), gif);
  assert.equal((await app.post({ t: 'image', page: 'p1', img: { ...img, anim: 'https://example.test/a.gif' } })).status, 400);
});

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { fixture, sid, png } = require('./server-fixture');

const auth = { 'x-admin': 'test-only-password' };
const quiet = { log() {}, error() {} };
const add = app => app.request('/api/admin/hw', { t: 'add', s: sid, title: 'Домашка', tasks: [{ text: 'Условие' }] }, auth);
const fileOf = app => path.join(app.data, 'hw', sid + '.json');
const denied = code => Object.assign(new Error('Simulated storage error'), { code });

test('a new homework file is created normally and survives a restart', async t => {
  const app = fixture(t);
  assert.equal((await add(app)).status, 200);
  const restarted = fixture(t, { data: app.data });
  const res = await restarted.request('/api/admin/hw?s=' + sid, undefined, auth);
  assert.equal(res.status, 200);
  assert.equal(JSON.parse(res.body)[0].tasks[0].text, 'Условие');
});

test('corrupt homework content is reported and never overwritten by a request', async t => {
  const app = fixture(t, { console: quiet });
  const file = fileOf(app);
  for (const original of ['{"list": [', '{"list":null}']) {
    fs.writeFileSync(file, original);
    for (const res of [
      await app.request('/api/' + sid + '/hw'),
      await app.request('/api/admin/hw?s=' + sid, undefined, auth),
      await add(app)
    ]) assert.equal(res.status, 503);
    assert.equal(fs.readFileSync(file, 'utf8'), original);
  }
  assert.equal((await app.request('/health')).body, 'ok');
  fs.writeFileSync(file, '{"list":[]}');
  assert.equal((await add(app)).status, 200);
});

test('a read error blocks writes even after the homework was opened successfully', async t => {
  let blocked;
  const io = { ...fs, readFileSync(file, ...args) {
    if (file === blocked) throw denied('EACCES');
    return fs.readFileSync(file, ...args);
  } };
  const app = fixture(t, { fs: io, console: quiet });
  assert.equal((await add(app)).status, 200);
  const original = fs.readFileSync(fileOf(app), 'utf8');
  blocked = fileOf(app);
  assert.equal((await add(app)).status, 503);
  assert.equal(fs.readFileSync(fileOf(app), 'utf8'), original);
  blocked = null;
  assert.equal((await add(app)).status, 200);
  assert.equal(JSON.parse(fs.readFileSync(fileOf(app))).list.length, 2);
});

test('failed atomic save preserves the old homework and photo, and retry removes the old photo only after commit', async t => {
  let blocked;
  let photoRemoved;
  const io = { ...fs, renameSync(from, to) {
    if (to === blocked) throw denied('ENOSPC');
    fs.renameSync(from, to);
  }, unlink(file, callback) {
    fs.unlink(file, error => { if (photoRemoved) photoRemoved(file); callback(error); });
  } };
  const app = fixture(t, { fs: io, console: quiet });
  const created = JSON.parse((await add(app)).body)[0];
  const photo = JSON.parse((await app.request('/api/' + sid + '/hw', { t: 'photo', id: created.id, src: png })).body).list[0].photos[0];
  const file = fileOf(app);
  const oldPhoto = path.join(path.dirname(file), sid, photo);
  const original = fs.readFileSync(file, 'utf8');
  const replace = () => app.request('/api/admin/hw', { t: 'photo-set', s: sid, id: created.id, name: photo, src: png }, auth);
  blocked = file;
  assert.equal((await replace()).status, 503);
  assert.equal(fs.readFileSync(file, 'utf8'), original);
  assert.ok(fs.existsSync(oldPhoto));
  assert.ok(!fs.existsSync(file + '.' + process.pid + '.tmp'));
  const afterFailure = JSON.parse((await app.request('/api/' + sid + '/hw')).body);
  assert.deepEqual(afterFailure.list[0].photos, [photo]);
  blocked = null;
  const removed = new Promise(resolve => { photoRemoved = resolve; });
  assert.equal((await replace()).status, 200);
  assert.equal(await removed, oldPhoto);
  const [newPhoto] = JSON.parse(fs.readFileSync(file)).list[0].photos;
  assert.notEqual(newPhoto, photo);
  assert.ok(fs.existsSync(path.join(path.dirname(oldPhoto), newPhoto)));
  assert.ok(!fs.existsSync(oldPhoto));
});

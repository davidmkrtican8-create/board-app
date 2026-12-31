// Доска репетитора: сервер без зависимостей (только встроенный Node.js)
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto'), zlib = require('zlib');
const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || '0.0.0.0'; // на своём сервере HOST=127.0.0.1: снаружи доступен только защищённый адрес
const DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const ADMIN = process.env.ADMIN_KEY || '';
fs.mkdirSync(DIR, { recursive: true });
const rooms = Object.create(null);
const ID = /^[\w-]{1,40}$/, RID = /^[a-z0-9]{4,32}$/;
// Идентификатор не должен обращаться к прототипу вместо своей записи в словаре.
const RESERVED_IDS = new Set(['prototype', ...Object.getOwnPropertyNames(Object.prototype)]);
const validId = v => typeof v === 'string' && ID.test(v) && !RESERVED_IDS.has(v);
const KINDS = ['pen', 'ers', 'line', 'arrow', 'rect', 'ellipse', 'poly', 'text', 'axes', 'shape', 'plot', 'solid', 'hl', 'note', 'card'];
const SOLIDS = ['cube', 'box', 'prism', 'pyr', 'hexpyr', 'tetra', 'cyl', 'cone', 'sphere']; // вращаемые 3D-тела
// готовые фигуры: плоские и объёмные (школьная программа)
const SHAPES = ['tri', 'rtri', 'square', 'circle', 'para', 'trap', 'rhomb', 'hex', 'cube', 'box', 'prism', 'pyr', 'tetra', 'cyl', 'cone', 'sphere',
  'table', 'motiontable', 'worktable'];
const ICE = (() => { try { return JSON.parse(process.env.ICE_SERVERS || ''); } catch (e) { return null; } })()
  || [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }];
const IMG = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+\/=]+$/;
// Картинки на досках лежат отдельными файлами DATA/img/<хеш>.<тип>, а в доске — только ссылка /img/<хеш>.<тип>.
// Браузер скачивает картинку один раз и дальше берёт из своего кэша; доска открывается быстро, а не тянет 10–15 МБ картинок целиком.
const IREF = /^\/img\/[a-f0-9]{32}\.(png|jpg|webp)$/, IDATA = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+\/=]+)$/;
const AREF = /^\/img\/[a-f0-9]{32}\.(gif|mp4|webm)$/;
const COLORS = ['#4caf50', '#1e4f8f', '#e8702a', '#a3238e', '#c4a67a', '#8a9a9f', '#d93025', '#f5c242', '#2a6bb0', '#b0254f', '#8bc34a', '#5b2d90', '#3a9ad9'];
const IDX = path.join(DIR, '_index.json');
// запись файла целиком или никак: сначала во временный файл, потом подмена (перезапуск посреди записи не оставит обрезанный файл)
function writeAtomic(f, data) { const t = f + '.' + process.pid + '.tmp'; fs.writeFileSync(t, data); fs.renameSync(t, f); }
// файл есть, но не читается — НЕ начинаем с пустого списка (иначе первая же запись сотрёт всех учеников/репетиторов): сервер не стартует, сторож напишет в Telegram
function loadJSON(f, def) {
  if (!fs.existsSync(f)) return def;
  try { return JSON.parse(fs.readFileSync(f, 'utf8')); }
  catch (e) { console.error('ФАЙЛ ИСПОРЧЕН, сервер остановлен, чтобы не затереть данные: ' + f + ' — ' + e.message + '. Восстановите из /var/backups/board'); process.exit(1); }
}
let index = loadJSON(IDX, { students: [] });
const saveIndex = () => writeAtomic(IDX, JSON.stringify(index));
// корзина: удалённые ученики и группы лежат здесь 7 дней (доски, домашки и файлы не трогаются), потом стираются насовсем
if (!Array.isArray(index.trash)) index.trash = [];
const TRASH_MS = 7 * 864e5;
const inTrash = id => index.trash.some(x => x.id === id) && !index.students.some(x => x.id === id);
function trashPurge() {
  const lim = Date.now() - TRASH_MS, old = index.trash.filter(x => !(x.del >= lim));
  if (!old.length) return;
  index.trash = index.trash.filter(x => x.del >= lim); saveIndex();
  old.forEach(x => { if (!index.students.some(y => y.id === x.id)) dropRoom(x.id); }); // вернули из копии кабинета — не стираем
}
setInterval(() => { try { trashPurge(); } catch (e) { console.error('trash: ' + e.message); } }, 3600e3);
setTimeout(() => { try { trashPurge(); } catch (e) {} }, 60e3);
const nameOf = id => (index.students.find(s => s.id === id) || {}).name || null;
// группы: запись в том же списке, что и ученики, с type:'group' и members — у группы свои общие доски, у участников свои кабинеты
const isGroup = id => (index.students.find(s => s.id === id) || {}).type === 'group';
const membersOf = id => { const g = index.students.find(s => s.id === id); return g && g.type === 'group' ? (g.members || []).filter(m => index.students.some(s => s.id === m && s.type !== 'group')) : []; };
const groupsOf = sid => {
  const s = index.students.find(s => s.id === sid && s.type !== 'group');
  return s ? index.students.filter(g => g.type === 'group' && g.owner === s.owner && (g.members || []).includes(sid)) : [];
};

// Комната = папка одного ученика (внутри неё несколько досок-страниц)
function room(id) {
  if (!validId(id) || !RID.test(id)) return null;
  if (rooms[id]) { rooms[id].last = Date.now(); return rooms[id]; }
  if (inTrash(id)) return null; // ученик в корзине — доска закрыта
  let s;const f = path.join(DIR, id + '.json');
  try { s = JSON.parse(fs.readFileSync(f, 'utf8')); }
  catch (e) {
    if (!index.students.some(x => x.id === id)) return null; // неизвестные адреса не создаются
    if (fs.existsSync(f)) { // файл досок испорчен — откладываем его в сторону (не затираем!), ученику пока пустая доска
      const bad = f + '.bad-' + Date.now(); try { fs.renameSync(f, bad); } catch (er) {}
      console.error('client-error ' + JSON.stringify({ m: 'server: файл досок ученика испорчен, отложен в ' + path.basename(bad) + ' — восстановить из /var/backups/board', p: '/b/' + id, u: 'server' }));
    }
    s = { pages: [{ id: 'p1', title: 'Доска 1', c: 1 }], strokes: {} };
  }
  s.images = s.images || {};
  const acceptedChanges = new Set(Array.isArray(s._acceptedChanges) ? s._acceptedChanges.slice(-2048) : []);
  delete s._acceptedChanges;
  for (const pg in s.strokes || {}) delete s.strokes[pg].undefined; // объекты без номера (старая ошибка правки после перезагрузки)
  const moved = imgsOut(s); // старая доска с картинками внутри — выносим их в файлы (один раз)
  const r = rooms[id] = { id, s, acceptedChanges, clients: new Set(), timer: null, call: new Set(), last: Date.now(), pend: false };
  if (moved) save(r);
  return r;
}
const IMD = path.join(DIR, 'img'); fs.mkdirSync(IMD, { recursive: true });
function mediaStore(buf, ext) {
  const name = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 32) + '.' + ext, file = path.join(IMD, name);
  if (!fs.existsSync(file)) writeAtomic(file, buf);
  return '/img/' + name;
}
function imgStore(src) { // data:-картинка → файл → '/img/<хеш>.<тип>'; уже ссылка — оставляем (если файл есть)
  if (IREF.test(src)) return fs.existsSync(path.join(IMD, src.slice(5))) ? src : null;
  const m = IDATA.exec(src); if (!m) return null;
  const buf = Buffer.from(m[2], 'base64'); if (!buf.length) return null;
  return mediaStore(buf, m[1] === 'jpeg' ? 'jpg' : m[1]);
}
function imgsOut(s) { // все data:-картинки доски → файлы; true, если что-то поменялось
  let ch = false;
  for (const pg in s.images || {}) for (const id in s.images[pg]) {
    const g = s.images[pg][id]; if (!g || typeof g.src !== 'string' || !g.src.startsWith('data:')) continue;
    const r = imgStore(g.src); if (r) { g.src = r; ch = true; }
  }
  return ch;
}
function imgsIn(s) { // для автокопии кабинета: ссылки обратно в data: (копия должна быть самодостаточной)
  for (const pg in s.images || {}) for (const id in s.images[pg]) {
    const g = s.images[pg][id]; if (!g || !IREF.test(String(g.src))) continue;
    try { const b = fs.readFileSync(path.join(IMD, g.src.slice(5))), ext = g.src.split('.').pop(); g.src = 'data:image/' + (ext === 'jpg' ? 'jpeg' : ext) + ';base64,' + b.toString('base64'); } catch (e) {}
  }
  return s;
}
function save(r) {
  clearTimeout(r.timer); r.pend = true; r.last = Date.now();
  r.timer = setTimeout(() => { r.timer = null; writeRoom(r); }, 1000);
}
function roomJson(r) {
  return JSON.stringify(r.acceptedChanges.size ? { ...r.s, _acceptedChanges: [...r.acceptedChanges] } : r.s);
}
function writeRoom(r) { // во временный файл, потом подмена; запоздавшая старая запись новую не перетрёт
  const n = r.wn = (r.wn || 0) + 1, f = path.join(DIR, r.id + '.json'), t = f + '.' + n + '.tmp';
  fs.writeFile(t, roomJson(r), e => {
    if (e || n !== r.wn) { fs.unlink(t, () => {}); if (e && n === r.wn) { console.error('save ' + r.id + ': ' + e.message); save(r); } return; }
    fs.rename(t, f, e2 => { if (e2) { console.error('save ' + r.id + ': ' + e2.message); save(r); } else if (n === r.wn && !r.timer) r.pend = false; });
  });
}
// перезапуск (загрузка обновления, systemctl restart): сначала дописываем на диск все несохранённые доски, потом выходим
function flushAll() {
  for (const id in rooms) { const r = rooms[id]; if (!r.pend) continue;
    clearTimeout(r.timer); r.timer = null; r.wn = (r.wn || 0) + 1;
    try { writeAtomic(path.join(DIR, id + '.json'), roomJson(r)); r.pend = false; } catch (e) { console.error('flush ' + id + ': ' + e.message); } }
}
['SIGTERM', 'SIGINT'].forEach(sg => process.on(sg, () => { try { flushAll(); saveQuality(); try { hmSave(); } catch (e) {} } finally { process.exit(0); } }));
// доски, которые 30 минут никто не держит открытыми (и всё уже записано на диск), убираем из памяти; при открытии загрузятся снова
setInterval(() => {
  const now = Date.now();
  for (const id in rooms) { const r = rooms[id]; if (!r.clients.size && !r.teamStreams?.size && !r.call.size && !r.pend && now - r.last > 120 * 60e3) delete rooms[id]; } // памяти теперь много — держим 2 часа
}, 5 * 60e3);
// Снимок передаётся по тому же упорядоченному потоку, что и последующие правки.
function sheetSnapshot(r,id,known) {
  const data = { strokes: r.s.strokes[id] || {}, images: r.s.images[id] || {} };
  const stamp = crypto.createHash('sha256').update(JSON.stringify(data)).digest('hex');
  return { id, stamp, data: known === stamp ? undefined : data };
}
function sheetRequest(r, j, res) {
  const cl = j && typeof j.key === 'string' && [...r.clients].find(c => c.sheetKey === j.key);
  if (!cl || !cl.missing.has(j.id) || !r.s.pages.some(p => p.id === j.id)) {
    res.writeHead(409); return res.end();
  }
  cl.missing.delete(j.id);
  cl.write('event: sheet\ndata: ' + JSON.stringify(sheetSnapshot(r,j.id,j.stamp)) + '\n\n');
  res.writeHead(204); res.end();
}

function bcast(r, msg) {
  const d = 'data: ' + JSON.stringify(msg) + '\n\n';
  r.clients.forEach(c => c.write(d));
  if (r.teamStreams?.size) for (const stream of r.teamStreams) {
    if (stream.page === msg.page && (teamSignals.has(msg.t)||teamEdits.has(msg.t)||msg.t==='clear')) { if (stream.check()) stream.send(msg); }
    else if (['delPage','delFolder','pageFolder','pageData','title','pagePaper','pageCont'].includes(msg.t) && stream.check() && msg.id===stream.page) stream.send({t:'refresh'});
  }
}
const num = (v, a, b, d) => Math.min(b, Math.max(a, Number.isFinite(+v) ? +v : d));

const imageLimit = (s, page) => s.pages.find(p => p.id === page)?.infinite ? 1e14 : 1e6;
// У ручного сечения свой ограниченный список привязок и отрезков внутри параметров тела.
function validBuild({ t, build }) {
  const n = { box: 8, cube: 8, prism: 6, pyr: 5, hexpyr: 7, tetra: 4 }[t];
  if (!n || !build || !Array.isArray(build.points) || !Array.isArray(build.lines)) return false;
  const { points, lines } = build;
  if (points.length > 48 || lines.length > 96 || Object.keys(build).length !== 2) return false;
  const vertex = i => Number.isInteger(i) && i >= 0 && i < n;
  const weight = v => Number.isFinite(v) && v >= 0 && v <= 1;
  return points.every(q => Array.isArray(q) && vertex(q[0]) && vertex(q[1]) &&
    (q.length === 3 ? weight(q[2]) : q.length === 5 && vertex(q[2]) && weight(q[3]) && weight(q[4]) && q[3] + q[4] <= 1.0000001))
    && lines.every(l => Array.isArray(l) && l.length === 2 && l[0] !== l[1] &&
      l.every(i => Number.isInteger(i) && i >= 0 && i < points.length));
}
function validInkStyle(path) {
  if (path.d !== undefined && path.d !== 1) return false;
  if (path.cuts === undefined) return true;
  const end = Math.max(1, path.pts.length / 2 - 1);
  return Array.isArray(path.cuts) && path.cuts.length <= 512 && path.cuts.every((pair, i, all) =>
    Array.isArray(pair) && pair.length === 2 && pair.every(Number.isFinite) &&
    pair[0] >= (i ? all[i-1][1] : 0) && pair[0] < pair[1] && pair[1] <= end);
}
function validSectionInk(groups) {
  if (!Array.isArray(groups) || !groups.length || groups.length > 32) return false;
  let count = 0, coords = 0;
  for (const g of groups) {
    if (g?.ray !== undefined && (!Array.isArray(g.ray) || g.ray.length !== 3 ||
      !g.ray.every(x => Number.isFinite(x) && Math.abs(x) <= 1))) return false;
    if (!g || !Array.isArray(g.basis) || g.basis.length !== 3 ||
      !g.basis.every(q => Array.isArray(q) && q.length === 3 && q.every(x => Number.isFinite(x) && Math.abs(x) <= 256)) ||
      !Array.isArray(g.paths) || !g.paths.length || (count += g.paths.length) > 256) return false;
    for (const p of g.paths) {
      if (!p || !Array.isArray(p.pts) || !p.pts.length || p.pts.length % 2 || (coords += p.pts.length) > 20000 ||
        !p.pts.every(Number.isFinite) || !validInkStyle(p) || !Number.isFinite(p.w) || p.w <= 0 || p.w > 300 ||
        typeof p.c !== 'string' || !/^#[0-9a-f]{6}$/i.test(p.c)) return false;
      if (g.ray ? !Array.isArray(p.depth) || p.depth.length !== p.pts.length / 2 ||
        !p.depth.every(x => Number.isFinite(x) && Math.abs(x) <= 256) : p.depth !== undefined) return false;
      if (p.pr !== undefined && (!Array.isArray(p.pr) || p.pr.length !== p.pts.length / 2 ||
        !p.pr.every(v => Number.isFinite(v) && v >= 0 && v <= 1))) return false;
    }
  }
  return JSON.stringify(groups).length <= 420000;
}
function apply(s, op) {
  const st = s.strokes, im = s.images;
  if (!op || typeof op !== 'object' || Array.isArray(op)) return false;
  for (const key of ['page', 'id', 'from']) if (op[key] !== undefined && !validId(op[key])) return false;
  if (['stroke', 'image', 'strokeset', 'imgset', 'erase', 'clear'].includes(op.t)
    && (!validId(op.page) || !s.pages.some(p => p.id === op.page))) return false;
  switch (op.t) {
    case 'stroke': {
      const k = op.stroke;
      if (!k || !validId(k.id) || !Array.isArray(k.pts) || k.pts.length > 20000 || !/^#[0-9a-f]{3,6}$/i.test(k.c)) return false;
      const kind = KINDS.includes(k.k) ? k.k : 'pen';
      const single = kind === 'text' || kind === 'axes' || kind === 'plot' || kind === 'note';
      if (kind === 'poly' ? (k.pts.length < 6 || k.pts.length > 40 || k.pts.length % 2) : single ? k.pts.length !== 2 : (kind !== 'pen' && kind !== 'ers' && kind !== 'hl' && k.pts.length !== 4)) return false;
      const pts = k.pts.map(Number);
      if (!pts.every(Number.isFinite)) return false;
      const o = { k: kind, pts, c: k.c, w: num(k.w, 0.05, 300, 4) };
      if (kind === 'text') { // напечатанный текст
        if (typeof k.s !== 'string' || !k.s.trim() || k.s.length > 40000) return false;
        if(k.rawText!==undefined){
          if(typeof k.rawText!=='string'||k.rawText.length>16000||
             k.rawText.replace(/\n/g,'')!==k.s.replace(/\n/g,''))return false;
          o.rawText=k.rawText;
        }
        o.s = k.s; o.w = num(k.w, 6, 300, 36);
      }
      if (kind === 'card') {
        if (Number.isSafeInteger(k.z) && k.z > 0) o.z = k.z;
        if (typeof k.s !== 'string' || k.s.length > 600 || !/^#[0-9a-f]{6}$/i.test(k.c)) return false;
        o.s = k.s;
      }
      if (kind === 'note') { // 📌 заметка-стикер на доске (видят и репетитор, и ученик)
        if (typeof k.s !== 'string' || !k.s.trim() || k.s.length > 600) return false;
        o.s = k.s; o.w = num(k.w, 10, 60, 20);
      }
      if (kind === 'axes') { // координатная плоскость: «xmin,xmax,ymin,ymax,сетка»
        if (typeof k.s !== 'string' || !/^-?\d+(\.\d+)?(,-?\d+(\.\d+)?){3}(,[01])?$/.test(k.s)) return false;
        o.s = k.s; o.w = num(k.w, 8, 120, 40);
      }
      if (kind === 'shape') { // готовая фигура в рамке pts
        if (!SHAPES.includes(k.s)) return false;
        o.s = k.s;
      }
      if (kind === 'plot' || kind === 'solid') { // параметры в JSON: график {ax, f, p} или 3D-тело {t, y, p, l}
        if (typeof k.s !== 'string' || k.s.length > (kind === 'solid' ? 4096 : 600)) return false;
        let j; try { j = JSON.parse(k.s); } catch (e) { return false; }
        if (!j || typeof j !== 'object') return false;
        if (kind === 'plot' && (typeof j.f !== 'string' || j.f.length > 200 || !ID.test(String(j.ax || '')) || !j.p || typeof j.p !== 'object'
          || Object.keys(j.p).length > 8 || !Object.entries(j.p).every(([a, v]) => /^[a-zа-яё]$/i.test(a) && Number.isFinite(+v)))) return false;
        if (kind === 'solid' && (!SOLIDS.includes(j.t) || !Number.isFinite(+j.y) || !Number.isFinite(+j.p))) return false;
        if (kind === 'solid' && (j.build !== undefined || k.s.length > 600)) {
          const { build, ...base } = j;
          if (!validBuild(j) || JSON.stringify(base).length > 600) return false;
        }
        if (kind === 'solid' && k.ink3 !== undefined) {
          if (!['cube','box'].includes(j.t) || !validSectionInk(k.ink3)) return false;
          o.ink3 = k.ink3;
        }
        o.s = k.s;
      }
      if (kind === 'ers' && k.s === 'ink') o.s = 'ink';
      if (kind === 'line' && k.d) o.d = 1; // пунктирная линия
      if (kind === 'pen' && (k.d !== undefined || k.cuts !== undefined)) {
        if (!validInkStyle(k)) return false;
        if (k.d) o.d = 1;
        if (k.cuts) o.cuts = k.cuts;
      }
      if (['line', 'arrow', 'rect', 'ellipse', 'poly', 'shape'].includes(kind) && Number.isFinite(+k.a) && +k.a) o.a = num(k.a, -7, 7, 0); // поворот фигуры, радианы
      if (kind === 'pen' && Array.isArray(k.pr) && k.pr.length === pts.length / 2 && k.pr.every(v => typeof v === 'number' && v >= 0 && v <= 1)) o.pr = k.pr.map(v => Math.round(v * 100) / 100); // нажим пера
      if(o.pr&&k.inkV===2)o.inkV=2;
      // Заменяем только исходные штрихи пера вместе с записью привязанного рисунка.
      if (op.sectionIds !== undefined) {
        const ids = op.sectionIds, ps = st[op.page];
        if (!o.ink3 || !Array.isArray(ids) || ids.length !== o.ink3.at(-1).paths.length ||
          ps?.[k.id]?.k !== 'solid' || new Set(ids).size !== ids.length ||
          !ids.every(id => validId(id) && ps[id]?.k === 'pen')) return false;
        for (const id of ids) delete ps[id];
      }
      (st[op.page] = st[op.page] || {})[k.id] = o;
      return true;
    }
    case 'image': {
      const g = op.img;
      if (!g || !validId(g.id) || typeof g.src !== 'string' || g.src.length > 900000 || !(IREF.test(g.src) || IMG.test(g.src))) return false;
      if (g.anim !== undefined && (typeof g.anim !== 'string' || !AREF.test(g.anim) || !fs.existsSync(path.join(IMD, g.anim.slice(5))))) return false;
      const m = (im[op.page] = im[op.page] || {});
      if (!m[g.id] && Object.keys(m).length >= 300) return false; // до 300 картинок на доске
      const ref = imgStore(g.src); if (!ref) return false; g.src = ref; // другим участникам уходит уже ссылка, а не сама картинка
      const limit = imageLimit(s, op.page);
      m[g.id] = { src: g.src, x: num(g.x, -limit, limit, 0), y: num(g.y, -limit, limit, 0), w: num(g.w, 1, 1e5, 200), h: num(g.h, 1, 1e5, 200) };
      if (Number.isSafeInteger(g.z) && g.z > 0) m[g.id].z = g.z;
      if (g.anim) m[g.id].anim = g.anim;
      return true;
    }
    case 'strokeset': { // перенос готового штриха/фигуры (число точек не меняется)
      if (!validId(op.id)) return false;
      const t = (st[op.page] || {})[op.id];
      if (!t || !Array.isArray(op.pts)) return false;
      const pts = op.pts.map(Number);
      if (!pts.every(Number.isFinite) || pts.length !== t.pts.length) return false;
      t.pts = pts;
      if (op.a !== undefined && Number.isFinite(+op.a)) { if (+op.a) t.a = num(op.a, -7, 7, 0); else delete t.a; } // поворот
      return true;
    }
    case 'imgset': {
      if (!validId(op.id)) return false;
      const g = (im[op.page] || {})[op.id];
      const limit = imageLimit(s, op.page);
      if (g) { g.x = num(op.x, -limit, limit, g.x); g.y = num(op.y, -limit, limit, g.y); g.w = num(op.w, 1, 1e5, g.w); g.h = num(op.h, 1, 1e5, g.h); }
      return true;
    }
    case 'erase': { // одно или сразу несколько (ids)
      if (Array.isArray(op.ids) ? !op.ids.every(validId) : !validId(op.id)) return false;
      const ids = Array.isArray(op.ids) ? op.ids.slice(0, 500) : [op.id];
      for (const id of ids) if (typeof id === 'string' && ID.test(id)) { if (st[op.page]) delete st[op.page][id]; if (im[op.page]) delete im[op.page][id]; }
      return true;
    }
    case 'clear': st[op.page] = {}; im[op.page] = {}; return true;
    case 'addPage':
      if (!validId(op.id) || s.pages.length >= 200) return false;
      if (op.infinite === true) op.c = 1; else delete op.infinite;
      if (op.c !== 0) op.c = 1; else delete op.c; // с 03.12 новые доски — «сплошной лист» (c:0 — листами А4); op.c уходит и другим на доске
      if (!s.pages.some(p => p.id === op.id)) s.pages.push(Object.assign({ id: op.id, title: String(op.title || '').slice(0, 80) }, op.infinite ? { c: 1, infinite: true } : op.c ? { c: 1 } : {}));
      return true;
    case 'delPage': { // удалить одну доску ученика (последнюю удалить нельзя)
      const i = s.pages.findIndex(p => p.id === op.id);
      if (i < 0 || s.pages.length <= 1) return false;
      s.pages.splice(i, 1); delete st[op.id]; delete im[op.id];
      return true;
    }
    case 'pageOrder': { // порядок досок ученика (перетаскивание в списке досок)
      if (!Array.isArray(op.ids) || op.ids.length !== s.pages.length) return false;
      const by = new Map(s.pages.map(p => [p.id, p])), np = op.ids.map(id => by.get(id));
      if (np.some(p => !p) || new Set(op.ids).size !== np.length) return false;
      s.pages = np; return true;
    }
    case 'title': { const p = s.pages.find(p => p.id === op.id); if (p) p.title = String(op.title || '').slice(0, 80); return true; }
    case 'folder': { // папка для досок: создать или переименовать
      if (!validId(op.id)) return false;
      const name = String(op.name || '').trim().slice(0, 40); if (!name) return false;
      const fs_ = (s.folders = Array.isArray(s.folders) ? s.folders : []), f = fs_.find(x => x.id === op.id);
      if (f) f.name = name; else { if (fs_.length >= 50) return false; fs_.push({ id: op.id, name }); }
      op.name = name; return true;
    }
    case 'delFolder': { // удалить папку: доски из неё остаются, просто без папки
      if (!Array.isArray(s.folders)) return false;
      s.folders = s.folders.filter(x => x.id !== op.id);
      s.pages.forEach(p => { if (p.f === op.id) delete p.f; });
      return true;
    }
    case 'pageFolder': { // переложить доску в папку (f: '' — без папки)
      const p = s.pages.find(p => p.id === op.id); if (!p) return false;
      if (op.f && !(s.folders || []).some(x => x.id === op.f)) return false;
      if (op.f) p.f = op.f; else delete p.f;
      return true;
    }
    case 'pagePaper': {
      const p = s.pages.find(p => p.id === op.id);
      if (!p || (op.paper === undefined && op.ruling === undefined)) return false;
      if (op.paper !== undefined && !['white', 'cream', 'mint', 'sky', 'lilac', 'rose', 'gray'].includes(op.paper)) return false;
      if (op.ruling !== undefined && !['grid', 'line', 'none'].includes(op.ruling)) return false;
      if (op.paper === 'white') delete p.paper; else if (op.paper) p.paper = op.paper;
      if (op.ruling === 'grid') delete p.ruling; else if (op.ruling) p.ruling = op.ruling;
      return true;
    }
    case 'pageCont': { // «Сплошной лист» у доски: один длинный лист без разрывов
      const p = s.pages.find(p => p.id === op.id); if (!p) return false;
      if (p.infinite) return false;
      if (op.on) p.c = 1; else delete p.c;
      return true;
    }
    case 'rtc': return ['hello', 'here', 'offer', 'answer', 'ice', 'bye', 'st'].includes(op.kind) && RID.test(String(op.from)) && (!op.to || RID.test(String(op.to))) && JSON.stringify(op.data || null).length < 30000;
    case 'au': return RID.test(String(op.from)) && (op.k ? ['on', 'off'].includes(op.k) && RID.test(String(op.to)) : typeof op.d === 'string' && op.d.length <= 6000 && /^[A-Za-z0-9+/=]*$/.test(op.d)); // запасной звук звонка через доску: не сохраняется
    case 'cursor': return Number.isFinite(+op.x) && Number.isFinite(+op.y) && String(op.label || '').length <= 40;
    case 'live': return true;
    case 'laser': return Array.isArray(op.pts) && op.pts.length <= 400 && op.pts.every(v => Number.isFinite(+v)); // указка: не сохраняется
    case 'snow': return typeof op.on === 'boolean'; // снегопад на доске: не сохраняется
    case 'timer': return (op.k === 'off' || (op.k === 'set' && ['down', 'up'].includes(op.m) && Number.isFinite(+op.ms) && +op.ms >= 0 && +op.ms <= 864e5)) && String(op.i || '').length <= 12; // таймер на доске: не сохраняется
    case 'calc': return ['req', 'on', 'off'].includes(op.k) && String(op.name || '').length <= 60; // калькулятор ученику: просьба / разрешил / убрал (не сохраняется)
    case 'away': return typeof op.on === 'boolean' && String(op.name || '').length <= 60 && (op.dur == null || Number.isFinite(+op.dur)); // ученик ушёл с доски / вернулся: не сохраняется
    case 'view': return !!op.stop || ['x', 'y', 'w', 'h'].every(k => Number.isFinite(+op[k])); // «следуй за мной»: не сохраняется
  }
  return false;
}

// ICE-серверы для звонков: публичные STUN, а при заданных CF_TURN_KEY_ID / CF_TURN_API_TOKEN ещё и TURN от Cloudflare
let iceCache = { t: 0, v: null };
// Свой TURN (coturn с use-auth-secret): при заданных TURN_SECRET и TURN_HOST выдаём временные логин/пароль на 12 часов
function ownTurn() {
  const s = process.env.TURN_SECRET, h = process.env.TURN_HOST;
  if (!s || !h) return [];
  const user = (Math.floor(Date.now() / 1000) + 12 * 3600) + ':board';
  const credential = crypto.createHmac('sha1', s).update(user).digest('base64');
  // TURN_IP / TURN_443_IP (необязательно): обычные turn:/stun: — прямо по IP, без DNS (после переезда старый адрес у провайдеров живёт до суток,
  // и звонок уходил на прежний сервер). turns: остаётся по имени — сертификату нужно имя.
  const hi = process.env.TURN_IP || h, t4 = process.env.TURN_443, t4i = process.env.TURN_443_IP || t4;
  return [{ urls: ['stun:' + hi + ':3478'] },
    { urls: ['turn:' + hi + ':3478?transport=udp', 'turn:' + hi + ':3478?transport=tcp', 'turns:' + h + ':5349?transport=tcp'], username: user, credential }]
    // второй TURN на отдельном адресе и порту 443 (как у сайтов): проходит в сетях, где закрыты 3478/5349 (TURN_443 = IP или имя, тот же секрет)
    // turns: — защищённое соединение на 443 под именем сайта: снаружи не отличить от открытия обычной страницы
    .concat(t4 ? [{ urls: ['turn:' + t4i + ':443?transport=udp', 'turn:' + t4i + ':443?transport=tcp', 'turns:' + t4 + ':443?transport=tcp'], username: user, credential }] : []);
}
async function iceServers() {
  const own = ownTurn();
  if (own.length) return own.concat(ICE);
  const id = process.env.CF_TURN_KEY_ID, tok = process.env.CF_TURN_API_TOKEN;
  if (!id || !tok) return ICE;
  if (iceCache.v && Date.now() - iceCache.t < 3.6e6) return iceCache.v;
  try {
    const r = await fetch('https://rtc.live.cloudflare.com/v1/turn/keys/' + encodeURIComponent(id) + '/credentials/generate-ice-servers', {
      method: 'POST', headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: JSON.stringify({ ttl: 86400 }) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    let list = j.iceServers || j; list = Array.isArray(list) ? list : [list];
    list = list.map(x => ({ ...x, urls: [].concat(x.urls).filter(u => !/:53(\?|$)/.test(u)) }));
    iceCache = { t: Date.now(), v: list.concat(ICE) };
    return iceCache.v;
  } catch (e) { console.log('TURN недоступен: ' + e.message); return ICE; }
}
// ---------- аккаунты преподавателей ----------
// Владелец (id 'owner', логин admin): пароль из ADMIN_KEY, пока владелец не сменит его в кабинете.
// Остальные преподаватели регистрируются по одноразовой ссылке-приглашению от владельца.
const TF = path.join(DIR, '_teachers.json');
let T = { teachers: [], invites: [] };
T = Object.assign(T, loadJSON(TF, {}));
const saveT = () => writeAtomic(TF, JSON.stringify(T));
index.students.forEach(s => { if (!s.owner) s.owner = 'owner'; }); // ученики, созданные до аккаунтов, — владельца
const SECRET = (() => {
  const f = path.join(DIR, '_secret');
  try { const s = fs.readFileSync(f); if (s.length >= 32) return s; } catch (e) {}
  const s = crypto.randomBytes(32); fs.writeFileSync(f, s, { mode: 0o600 }); return s;
})();
const LOGIN = /^[a-z0-9._-]{3,32}$/;
const hashPw = (p, salt) => crypto.scryptSync(String(p), salt, 32).toString('hex');
const eq = (a, b) => { const h = x => crypto.createHash('sha256').update(String(x)).digest(); return crypto.timingSafeEqual(h(a), h(b)); };
const teachersOnly = () => T.teachers.filter(t => t.id !== 'owner');
function owner() {
  const o = T.teachers.find(t => t.id === 'owner') || {};
  return { id: 'owner', role: 'owner', login: o.login || 'admin', name: o.name || 'Владелец', salt: o.salt, hash: o.hash, pv: o.pv || 0, email: o.email || '', subj: o.subj, subjPromptDismissed: o.subjPromptDismissed, ring: o.ring, ringf: o.ringf, ringn: o.ringn };
}
const byId = id => id === 'owner' ? owner() : teachersOnly().find(t => t.id === id);
function byLogin(l) { l = String(l || '').trim().toLowerCase(); return owner().login === l ? owner() : teachersOnly().find(t => t.login === l); }
function checkPw(t, p) {
  if (t.hash) return eq(hashPw(p, t.salt), t.hash);
  return t.id === 'owner' && !!ADMIN && eq(p, ADMIN);
}
const pvOf = t => t.hash ? 'h' + (t.pv || 0) : 'e' + crypto.createHash('sha256').update(ADMIN).digest('hex').slice(0, 8); // смена пароля отзывает старые входы
const sign = s => crypto.createHmac('sha256', SECRET).update(s).digest('base64url');
// В адресе группы только метка. Право на переход обратно даёт личная ссылка ученика.
const groupTag = s => sign('group:' + s.owner + ':' + s.id).slice(0, 22);
function rememberStudent(req, res, s) {
  const value = s.id + '.' + (Date.now() + 86400000);
  const secure = req.socket.encrypted || req.headers['x-forwarded-proto'] === 'https';
  res.setHeader('Set-Cookie', 'ud_student=' + value + '.' + sign('student:' + s.owner + ':' + value) +
    '; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400' + (secure ? '; Secure' : ''));
}
function groupStudent(req, gid, tag) {
  const match = /(?:^|;\s*)ud_student=([a-z0-9]{4,32})\.(\d+)\.([\w-]+)(?:;|$)/.exec(req.headers.cookie || '');
  if (!tag || !match || +match[2] <= Date.now()) return null;
  const [, sid, expires, signature] = match;
  const s = index.students.find(x => x.id === sid && x.type !== 'group');
  if (!s || inTrash(sid) || inTrash(gid) || !eq(tag, groupTag(s)) ||
      !eq(signature, sign('student:' + s.owner + ':' + sid + '.' + expires))) return null;
  return groupsOf(sid).some(g => g.id === gid) ? s : null;
}
function makeToken(t) { const b = t.id + '.' + (Date.now() + 90 * 864e5); return b + '.' + sign(b + '.' + pvOf(t)); }
function auth(req) {
  const x = req.headers['x-admin']; // вход по старой схеме (пароль владельца в заголовке)
  if (x && ADMIN && !owner().hash && eq(x, ADMIN)) return owner();
  const [id, exp, sig] = String(req.headers['x-token'] || '').split('.');
  if (!id || !exp || !sig || +exp < Date.now()) return null;
  const t = byId(id);
  return t && eq(sig, sign(id + '.' + exp + '.' + pvOf(t))) ? t : null;
}
function setPw(t, p) { // сохранить новый пароль (у владельца — запись 'owner' в _teachers.json)
  let rec = T.teachers.find(x => x.id === t.id);
  if (!rec) { rec = { id: 'owner', login: 'admin', name: 'Владелец' }; T.teachers.push(rec); }
  rec.salt = crypto.randomBytes(16).toString('hex'); rec.hash = hashPw(p, rec.salt); rec.pv = (rec.pv || 0) + 1;
  saveT(); return byId(t.id);
}
const fails = new Map(); // защита от подбора пароля: не больше 10 ошибок за 10 минут с одного адреса
const ipOf = req => String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
const recent = req => (fails.get(ipOf(req)) || []).filter(t => Date.now() - t < 6e5);
const limited = req => recent(req).length >= 10;
const fail = req => fails.set(ipOf(req), recent(req).concat(Date.now()));
// 3D-модель огней аэродрома (airport.html): видна только владельцу, открывается по секретной ссылке /m/<код>.
// «Сменить ссылку» в кабинете увеличивает v — старая ссылка перестаёт работать.
const MF = path.join(DIR, '_models.json');
let MOD = { v: 0 }; try { MOD = Object.assign(MOD, JSON.parse(fs.readFileSync(MF, 'utf8'))); } catch (e) {}
const modelCode = () => sign('airport.' + MOD.v).replace(/[^a-zA-Z0-9]/g, '').slice(0, 20);
const validInvite = c => T.invites.find(i => i.code === String(c || '') && !i.used && Date.now() - i.created < 14 * 864e5);
const who = t => ({ name: t.name, login: t.login, role: t.role || 'teacher', email: t.email || '', subj: Array.isArray(t.subj) ? t.subj : null, subjPromptDismissed: !!t.subjPromptDismissed, ring: ringK(t) });
// звук звонка репетитора (выбирает в кабинете «🔔 Звук звонка»): встроенный (собирается в браузере, ring.js) или свой файл ring/<id>.<ext>
const RING_ON = t => !!t && t.id === 'owner'; // выбор звука звонка — пока только у владельца, у остальных обычные гудки
const RINGS = ['classic', 'phone', 'marimba', 'bells', 'retro', 'domofon', 'cuckoo', 'drops', 'harp'], RINGT = { mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', oga: 'audio/ogg', wav: 'audio/wav', webm: 'audio/webm' };
const RINGD = path.join(DIR, 'ring');
try { fs.mkdirSync(RINGD, { recursive: true }); } catch (e) {}
// мемы для звонка — общие для всех репетиторов: файлы в /var/lib/board-rings (как сборники: не в данных доски и не в git), имя файла = название в списке
const MEMD = process.env.RINGS_DIR || DIR.replace(/\/+$/, '') + '-rings';
let memeC = { t: 0, L: [] };
function memes() { // список читается с диска не чаще раза в 10 с: новый мем появляется сам, перезапуск не нужен
  if (Date.now() - memeC.t < 1e4) return memeC.L;
  let L = []; try { L = fs.readdirSync(MEMD).filter(n => /\.(mp3|m4a|aac|ogg|oga|wav|webm)$/i.test(n) && !n.startsWith('.')).sort((a, b) => a.localeCompare(b, 'ru'))
    .map(f => { const ext = f.split('.').pop().toLowerCase(), id = crypto.createHash('sha1').update(f).digest('hex').slice(0, 12); return { k: 'm' + id, n: f.replace(/\.[^.]+$/, '').replace(/_/g, ' '), u: '/ringm/' + id + '.' + ext, f, ext }; }); } catch (e) {}
  memeC = { t: Date.now(), L }; return L; }
const ringK = t => { if (!RING_ON(t)) return { k: 'classic' }; const k = t && t.ring; if (k === 'own' && t.ringf) return { k: 'own', u: '/ring/' + t.ringf, n: t.ringn || 'Свой звук' };
  if (typeof k === 'string' && k[0] === 'm') { const m = memes().find(x => x.k === k); if (m) return { k: m.k, u: m.u, n: m.n }; }
  return { k: RINGS.includes(k) ? k : 'classic' }; };
const ringOf = rid => { const s = index.students.find(x => x.id === rid); return ringK(s && byId(s.owner)); };
function ringRec(me) { let rec = T.teachers.find(x => x.id === me.id); if (!rec && me.id === 'owner') { rec = { id: 'owner', login: 'admin' }; T.teachers.push(rec); } return rec; }
function ringBcast(tid) { const t = byId(tid), v = ringK(t); index.students.filter(x => x.owner === tid).forEach(x => { const r = rooms[x.id]; if (r) bcast(r, Object.assign({ t: 'ring' }, v)); }); return v; }
function ringAdmin(req, res, me) { // свой звук: POST {b64, ext, name} — до 1,5 МБ; DELETE — убрать
  if (!RING_ON(me)) { res.writeHead(403); return res.end(); }
  const rec = ringRec(me); if (!rec) return json(res, { error: 'Не получилось' });
  const drop = () => { if (rec.ringf) fs.unlink(path.join(RINGD, rec.ringf), () => {}); delete rec.ringf; delete rec.ringn; };
  if (req.method === 'GET') return json(res, { memes: memes().map(m => ({ k: m.k, n: m.n, u: m.u })), cur: ringK(rec) });
  if (req.method === 'DELETE') { drop(); if (rec.ring === 'own') rec.ring = 'classic'; saveT(); return json(res, ringBcast(me.id)); }
  if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
  return body(req, res, 3e6, j => {
    const ext = String(j.ext || '').toLowerCase(), buf = Buffer.from(String(j.b64 || ''), 'base64');
    if (!RINGT[ext]) return json(res, { error: 'Нужен звуковой файл: MP3, M4A, OGG или WAV' });
    if (!buf.length || buf.length > 1.5e6) return json(res, { error: 'Файл больше 1,5 МБ — возьмите кусочек покороче' });
    drop(); const f = crypto.randomBytes(8).toString('hex') + '.' + ext;
    fs.writeFileSync(path.join(RINGD, f), buf);
    rec.ringf = f; rec.ringn = String(j.name || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 80) || 'Свой звук'; rec.ring = 'own'; saveT();
    json(res, ringBcast(me.id));
  });
}
// предметы репетитора (галочки в кабинете); у физиков и химиков калькулятор есть у всех учеников всегда,
// у остальных ученик просит калькулятор кнопкой 🧮, репетитор разрешает (r.calc — до выгрузки доски из памяти или до «выкл»)
const SUBJ = ['math', 'phys', 'chem', 'bio', 'inf', 'other'];
function calcAll(rid) { const s = index.students.find(x => x.id === rid), t = s && byId(s.owner); return !!(t && Array.isArray(t.subj) && t.subj.some(x => x === 'phys' || x === 'chem')); }
// ---------- почта: письма с сервера (подтверждение адреса, восстановление пароля) через SMTP по TLS (порт 465) ----------
// настройки (сервер, логин, пароль приложения) вводит владелец в кабинете → _mail.json (только для root)
const MAILF = path.join(DIR, '_mail.json');
let MAIL = {}; try { MAIL = JSON.parse(fs.readFileSync(MAILF, 'utf8')) || {}; } catch (e) {}
const mailOn = () => !!(MAIL.host && MAIL.user && MAIL.pass && (MAIL.from || MAIL.user));
const EMAIL = /^[^\s@<>",;]{1,64}@[^\s@<>",;]{1,190}\.[a-zа-яё]{2,}$/i;
function mailError(line) {
  if (/\b535\b/.test(line)) return new Error('Почтовый сервис не принял логин или пароль приложения. Проверьте настройки отправки.');
  if (/\b(?:554|550)\b.*(?:spam|suspicion)/i.test(line)) return new Error('Почтовый сервис ограничил отправку и отклонил письмо как спам. Владельцу нужно проверить ограничения в веб-почте отправителя или обратиться в поддержку почтового сервиса.');
  return new Error('Почтовый сервер ответил: ' + line.slice(0, 200));
}
function sendMail(to, subject, text) {
  return new Promise((ok, bad) => {
    if (!mailOn()) return bad(new Error('Почта для писем не настроена'));
    const tls = require('tls'), b64 = x => Buffer.from(x, 'utf8').toString('base64');
    const from = MAIL.from || MAIL.user;
    if (!EMAIL.test(to) || !EMAIL.test(from) || /[\r\n]/.test(String(subject)) || /[\r\n]/.test(String(MAIL.name || ''))) return bad(new Error('Проверьте адрес отправителя и получателя письма'));
    // RFC 2047: одно закодированное слово — не длиннее 75 символов, UTF-8 не разрываем.
    const enc = x => { const words = []; let part = '';
      for (const ch of String(x)) { if (Buffer.byteLength(part + ch, 'utf8') > 45) { words.push('=?UTF-8?B?' + b64(part) + '?='); part = ''; } part += ch; }
      if (part) words.push('=?UTF-8?B?' + b64(part) + '?='); return words.join('\r\n '); };
    const msg = ['From: ' + enc(MAIL.name || 'УчиДоска') + ' <' + from + '>', 'To: <' + to + '>', 'Subject: ' + enc(subject),
      'Date: ' + new Date().toUTCString().replace('GMT', '+0000'), 'Message-ID: <' + crypto.randomBytes(12).toString('hex') + '@' + from.split('@')[1] + '>',
      'MIME-Version: 1.0', 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '',
      b64(text).replace(/.{76}/g, '$&\r\n')].join('\r\n');
    const steps = [null, 'EHLO uchidoska.ru', 'AUTH LOGIN', b64(MAIL.user), b64(MAIL.pass), 'MAIL FROM:<' + from + '>', 'RCPT TO:<' + to + '>', 'DATA', msg + '\r\n.', 'QUIT'];
    const want = [220, 250, 334, 334, 235, 250, 250, 354, 250, 221];
    let i = 0, buf = '', done = false, accepted = false, quitTimer;
    const sock = tls.connect({ host: MAIL.host, port: +MAIL.port || 465, servername: MAIL.host, timeout: 20000 });
    const end = e => { if (done) return; done = true; clearTimeout(quitTimer); sock.destroy(); e ? bad(e) : ok(); };
    const interrupted = () => end(accepted ? null : new Error('Почтовый сервер прервал соединение до подтверждения отправки. Попробуйте позже.'));
    sock.on('timeout', () => end(accepted ? null : new Error('Почтовый сервер не отвечает')));
    sock.on('error', () => end(accepted ? null : new Error('Нет связи с почтовым сервером. Проверьте настройки отправки.')));
    sock.on('end', interrupted);
    sock.on('close', interrupted);
    sock.on('data', d => {
      if (done) return; buf += d; if (buf.length > 65536) return end(new Error('Некорректный ответ почтового сервера'));
      let n;
      while (!done && (n = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, n); buf = buf.slice(n + 2);
        if (/^\d{3}-/.test(line)) continue; // многострочный ответ: ждём финальную строку «250 …»
        if (!/^\d{3} /.test(line)) return end(new Error('Некорректный ответ почтового сервера'));
        if (+line.slice(0, 3) !== want[i]) return end(accepted ? null : mailError(line));
        if (i === 8) accepted = true; // сервер принял DATA; ошибка при QUIT уже не отменяет отправку
        if (++i >= steps.length) return end();
        sock.write(steps[i] + '\r\n');
        if (i === steps.length - 1) quitTimer = setTimeout(() => end(), 1500);
      }
    });
  });
}
const recOf = t => { let r = T.teachers.find(x => x.id === t.id); if (!r && t.id === 'owner') { r = { id: 'owner', login: 'admin', name: 'Владелец' }; T.teachers.push(r); } return r; };
const byEmail = e => [owner(), ...teachersOnly()].find(t => t.email && t.email === e);
const resets = new Map(); // одноразовые ссылки восстановления: sha256(код) → {tid, exp}
const lastMail = new Map(); // не чаще письма в 2 минуты одному репетитору
const h256 = x => crypto.createHash('sha256').update(String(x)).digest('hex');
const randPw = () => crypto.randomBytes(9).toString('base64').replace(/[^A-Za-z0-9]/g, '').slice(0, 10) || 'board' + Date.now();

// Регистрация по почте: аккаунт появляется только после подтверждения кода.
// На диск попадают только хеш пароля и HMAC кода; срок кода — 15 минут.
const REGF = path.join(DIR, '_signup.json'), REG_MS = 15 * 60e3;
let REG = { pending: [], sends: [] };
try { const r = JSON.parse(fs.readFileSync(REGF, 'utf8')); if (Array.isArray(r.pending) && Array.isArray(r.sends)) REG = r; }
catch (e) { if (fs.existsSync(REGF)) console.error('mail: файл незавершённых регистраций не читается; потребуется запросить новый код'); }
const saveReg = () => writeAtomic(REGF, JSON.stringify(REG));
const regPrune = () => { const now = Date.now(); REG.pending = REG.pending.filter(r => r.exp > now); REG.sends = REG.sends.filter(x => now - x.t < 864e5); };
const regKey = (kind, value) => sign('signup:' + kind + ':' + value);
function regRate(req, email) {
  const now = Date.now(), ip = regKey('ip', ipOf(req)), em = regKey('email', email), hour = REG.sends.filter(x => now - x.t < 3600e3);
  const last = REG.sends.filter(x => x.em === em).reduce((n, x) => Math.max(n, x.t), 0);
  if (now - last < 60e3) return { error: 'Подождите минуту перед повторной отправкой кода', retryAfter: Math.ceil((60e3 - (now - last)) / 1000) };
  if (hour.filter(x => x.ip === ip).length >= 5 || hour.filter(x => x.em === em).length >= 3) return { error: 'Слишком много запросов кода. Попробуйте через час.', retryAfter: 3600 };
  if (hour.length >= num(process.env.SIGNUP_MAIL_HOURLY_LIMIT, 1, 1000, 20) || REG.sends.length >= num(process.env.SIGNUP_MAIL_DAILY_LIMIT, 1, 10000, 100)) return { error: 'Отправка кодов временно ограничена. Попробуйте позже.', retryAfter: 3600 };
  return { ip, em, t: now };
}
function regLimited(res, result) {
  res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': String(result.retryAfter) }); res.end(JSON.stringify(result));
}
function signup(req, res, u) {
  if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
  return body(req, res, 4000, j => {
    if (!j || typeof j !== 'object' || Array.isArray(j)) { res.writeHead(400); return res.end(); }
    if (limited(req)) return regLimited(res, { error: 'Слишком много попыток. Подождите 10 минут.', retryAfter: 600 });
    regPrune();
    if (u.pathname === '/api/signup/confirm') {
      const r = REG.pending.find(x => x.id === j.challenge);
      if (!r) { fail(req); return json(res, { error: 'Код истёк или регистрация уже завершена. Запросите новый код.' }); }
      if (r.sending) return json(res, { error: 'Письмо ещё отправляется. Подождите немного.' });
      if (r.n >= 5) return json(res, { error: 'Слишком много неверных кодов. Запросите новый код.' });
      if (!/^\d{6}$/.test(String(j.code || '').trim()) || !eq(r.codeHash, regKey(r.id, String(j.code).trim()))) {
        r.n++; saveReg(); fail(req); return json(res, { error: r.n >= 5 ? 'Слишком много неверных кодов. Запросите новый код.' : 'Код неверный. Проверьте письмо.' });
      }
      if (byEmail(r.email) || byLogin(r.email)) return json(res, { error: 'Аккаунт с этой почтой уже есть. Войдите или восстановите пароль.' });
      const t = { id: 't' + crypto.randomBytes(6).toString('hex'), login: r.email, email: r.email, name: r.name,
        salt: r.salt, hash: r.hash, pv: 0, created: Date.now(), agreed: r.agreed, emailVerifiedAt: Date.now() };
      T.teachers.push(t);
      try { saveT(); } catch (e) { T.teachers = T.teachers.filter(x => x !== t); throw e; }
      REG.pending = REG.pending.filter(x => x.email !== r.email);
      try { saveReg(); } catch (e) { console.error('mail: не удалось очистить завершённую регистрацию'); }
      return json(res, Object.assign({ token: makeToken(t) }, who(t)));
    }
    if (!['/api/signup/request', '/api/signup/resend'].includes(u.pathname)) { res.writeHead(404); return res.end(); }
    fail(req); // ограничиваем и некорректные запросы до вычисления хеша пароля
    if (!mailOn()) return json(res, { error: 'Регистрация по почте пока недоступна: отправка писем не настроена.' });
    let r, fresh = u.pathname === '/api/signup/request';
    if (fresh) {
      const email = String(j.email || '').trim().toLowerCase(), name = String(j.name || '').replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 60), pw = String(j.password || '');
      if (!EMAIL.test(email) || email.length > 254) return json(res, { error: 'Проверьте адрес почты' });
      if (!name) return json(res, { error: 'Укажите имя' });
      if (pw.length < 8 || pw.length > 200) return json(res, { error: 'Пароль должен содержать от 8 до 200 символов' });
      if (j.agree !== true) return json(res, { error: 'Нужно согласие на обработку персональных данных' });
      if (byEmail(email) || byLogin(email)) return json(res, { error: 'Аккаунт с этой почтой уже есть. Войдите или восстановите пароль.' });
      const limit = regRate(req, email); if (limit.error) return regLimited(res, limit);
      const salt = crypto.randomBytes(16).toString('hex');
      r = { id: crypto.randomBytes(24).toString('base64url'), email, name, salt, hash: hashPw(pw, salt), agreed: Date.now() };
      REG.pending = REG.pending.filter(x => x.email !== email); REG.pending.push(r);
    } else {
      r = REG.pending.find(x => x.id === j.challenge);
      if (!r) return json(res, { error: 'Время регистрации истекло. Вернитесь назад и запросите код заново.' });
      if (byEmail(r.email) || byLogin(r.email)) return json(res, { error: 'Аккаунт с этой почтой уже есть. Войдите или восстановите пароль.' });
      const limit = regRate(req, r.email); if (limit.error) return regLimited(res, limit);
    }
    const previous = { codeHash: r.codeHash, exp: r.exp, n: r.n }; let code;
    do { code = String(crypto.randomInt(100000, 1000000)); } while (regKey(r.id, code) === previous.codeHash);
    r.codeHash = regKey(r.id, code); r.exp = Date.now() + REG_MS; r.n = 0; r.sending = true;
    REG.sends.push({ ip: regKey('ip', ipOf(req)), em: regKey('email', r.email), t: Date.now() }); saveReg();
    return sendMail(r.email, 'Код регистрации — УчиДоска', 'Здравствуйте, ' + r.name + '!\n\nВаш код регистрации в УчиДоске: ' + code + '\n\nВведите его на странице регистрации. Код действует 15 минут.\nЕсли вы не создавали аккаунт — просто проигнорируйте это письмо.')
      .then(() => { r.sending = false; saveReg(); return { ok: true, challenge: r.id, email: r.email, expiresIn: REG_MS / 1000, resendAfter: 60 }; }, e => {
        if (fresh) REG.pending = REG.pending.filter(x => x !== r); else Object.assign(r, previous, { sending: false });
        saveReg(); console.error('mail: регистрация: ' + e.message);
        return { error: 'Не удалось отправить код. ' + e.message };
      }).then(result => json(res, result)).catch(() => {
        console.error('mail: не удалось сохранить состояние регистрации');
        if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Не удалось сохранить регистрацию. Попробуйте позже.' }));
      });
  });
}

function account(req, res, u) { // вход и регистрация (без авторизации)
  if (u.pathname.startsWith('/api/signup/')) return signup(req, res, u);
  if (req.method === 'POST' && u.pathname === '/api/login') return body(req, res, 4000, j => {
    if (limited(req)) { res.writeHead(429); return res.end(); }
    const q = String(j.login || '').trim().toLowerCase(), t = q.includes('@') ? byEmail(q) || byLogin(q) : byLogin(q);
    if (!t || !checkPw(t, String(j.password || ''))) { fail(req); res.writeHead(401); return res.end(); }
    json(res, Object.assign({ token: makeToken(t) }, who(t)));
  });
  if (req.method === 'POST' && u.pathname === '/api/forgot') return body(req, res, 2000, j => { // «Забыли пароль?»: письмо со ссылкой на привязанную почту
    if (limited(req)) { res.writeHead(429); return res.end(); }
    fail(req); // считаем каждую просьбу: не больше 10 за 10 минут с одного адреса
    const q = String(j.login || '').trim().toLowerCase(), t = q.includes('@') ? byEmail(q) : byLogin(q);
    if (!mailOn()) return json(res, { error: 'Восстановление по почте пока не настроено. Напишите владельцу сайта.' });
    if (!t || !t.email) return json(res, { ok: true }); // не говорим, есть ли такой аккаунт
    if (Date.now() - (lastMail.get(t.id) || 0) < 120e3) return json(res, { ok: true });
    lastMail.set(t.id, Date.now());
    for (const [k, v] of resets) if (v.tid === t.id || v.exp < Date.now()) resets.delete(k);
    const code = crypto.randomBytes(24).toString('base64url'); resets.set(h256(code), { tid: t.id, exp: Date.now() + 3600e3 });
    sendMail(t.email, 'Восстановление пароля — УчиДоска', 'Здравствуйте, ' + t.name + '!\n\nКто-то (надеемся, вы) попросил восстановить пароль от кабинета УчиДоски (логин ' + t.login + ').\n\nЧтобы задать новый пароль, откройте ссылку (она действует 1 час):\n' + siteOf(req) + '/t?reset=' + code + '\n\nЕсли вы ничего не просили — просто удалите это письмо, пароль останется прежним.')
      .catch(e => { resets.delete(h256(code)); console.error('mail: ' + e.message); });
    json(res, { ok: true });
  });
  if (req.method === 'POST' && u.pathname === '/api/reset') return body(req, res, 4000, j => {
    if (limited(req)) { res.writeHead(429); return res.end(); }
    const k = h256(String(j.code || '')), r = resets.get(k), t = r && r.exp > Date.now() && byId(r.tid);
    if (!t) { fail(req); return json(res, { error: 'Ссылка устарела или уже использована. Попросите новую: «Забыли пароль?».' }); }
    const p = String(j.password || '');
    if (p.length < 8 || p.length > 200) return json(res, { error: 'Пароль должен быть не короче 8 символов' });
    resets.delete(k); const nt = setPw(t, p);
    json(res, Object.assign({ token: makeToken(nt) }, who(nt)));
  });
  if (req.method === 'GET' && u.pathname === '/api/invite') return json(res, { ok: !!validInvite(u.searchParams.get('code')) });
  if (req.method === 'POST' && u.pathname === '/api/register') return body(req, res, 4000, j => {
    if (limited(req)) { res.writeHead(429); return res.end(); }
    const inv = validInvite(j.code);
    if (!inv) { fail(req); return json(res, { error: 'Приглашение недействительно или уже использовано. Попросите новое.' }); }
    if (j.agree !== true) return json(res, { error: 'Нужно согласие на обработку персональных данных' });
    const login = String(j.login || '').trim().toLowerCase(), name = String(j.name || '').trim().slice(0, 60), pw = String(j.password || '');
    if (!name) return json(res, { error: 'Укажите имя' });
    if (!LOGIN.test(login)) return json(res, { error: 'Логин: от 3 до 32 латинских букв или цифр (можно . _ -)' });
    if (byLogin(login)) return json(res, { error: 'Такой логин уже занят, придумайте другой' });
    if (pw.length < 8 || pw.length > 200) return json(res, { error: 'Пароль должен быть не короче 8 символов' });
    const salt = crypto.randomBytes(16).toString('hex');
    const t = { id: 't' + crypto.randomBytes(6).toString('hex'), login, name, salt, hash: hashPw(pw, salt), pv: 0, created: Date.now(), agreed: Date.now() };
    T.teachers.push(t); inv.used = Date.now(); inv.usedBy = t.id; saveT();
    json(res, Object.assign({ token: makeToken(t) }, who(t)));
  });
  res.writeHead(404); res.end();
}
// автокопия кабинета: доски отдаём по одной (закрытые — прямо из файла, в память не загружаем), иначе несколько кабинетов разом
// забивали память сервера (каждая копия — десятки МБ) и он падал. ?v=<версия> — если с прошлой копии ничего не менялось, отвечаем {same:true}
function backupVer(L) {
  let v = 0;
  for (const s of L) {
    const r = rooms[s.id]; if (r && r.pend) return Date.now();
    try { v = Math.max(v, fs.statSync(path.join(DIR, s.id + '.json')).mtimeMs); } catch (e) {}
  }
  try { v = Math.max(v, fs.statSync(IDX).mtimeMs); } catch (e) {}
  return String(Math.floor(v)) + '.' + L.length;
}
async function backupOut(req, res, u, L) {
  const v = backupVer(L);
  if (u.searchParams.get('v') === v) return json(res, { same: true, v });
  res.writeHead(200, { 'Content-Type': 'application/json' });
  const put = d => new Promise(ok => { if (res.write(d)) ok(); else res.once('drain', ok); }); // медленная сеть — ждём, а не копим в памяти
  let gone = false; res.on('close', () => { gone = true; });
  await put('{"v":' + JSON.stringify(v) + ',"index":' + JSON.stringify({ students: L }) + ',"rooms":{');
  let first = true;
  for (const s of L) {
    if (gone) return;
    let d = null;
    try { const st = rooms[s.id] ? JSON.parse(JSON.stringify(rooms[s.id].s)) : JSON.parse(await fs.promises.readFile(path.join(DIR, s.id + '.json'), 'utf8')); d = JSON.stringify(imgsIn(st)); } catch (e) {}
    if (!d) continue;
    await put((first ? '' : ',') + JSON.stringify(s.id) + ':' + d); first = false;
  }
  res.end('}}');
}
const json = (res, v) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(v)); };
let logMin = 0, logN = 0, hmMin = 0, hmN = 0;
function body(req, res, lim, cb, reportOversize = false) {
  let b = '', oversize = false;
  req.on('data', c => {
    if (oversize) return;
    b += c;
    if (b.length <= lim) return;
    oversize = true; b = '';
    if (reportOversize) { res.writeHead(413, { Connection: 'close' }); res.end(); }
    else req.destroy();
  });
  req.on('end', () => {
    if (oversize) return;
    let j; try { j = JSON.parse(b); } catch (e) { res.writeHead(400); return res.end(); }
    // ошибка в одном запросе (например, файл не удалось записать) не должна ронять всю доску у всех: пишем в журнал (сторож пришлёт владельцу) и отвечаем 500
    try { cb(j); } catch (e) { console.error('client-error ' + JSON.stringify({ m: 'server: ' + String(e && e.message).slice(0, 200), p: String(req.url).split('?')[0] })); try { if (!res.headersSent) res.writeHead(500); res.end(); } catch (e2) {} }
  });
}
// страницы и скрипты отдаём сжатыми (в 4–5 раз меньше) и с меткой версии: браузер берёт их из своего кэша, пока файл не обновился
const GZC = {};
function sendFile(req, res, f, type, cc) {
  let st; try { st = fs.statSync(f); } catch (e) { res.writeHead(404); return res.end(); }
  let c = GZC[f];
  if (!c || c.m !== st.mtimeMs) {
    const raw = fs.readFileSync(f);
    c = GZC[f] = { m: st.mtimeMs, raw, gz: zlib.gzipSync(raw, { level: 9 }), br: zlib.brotliCompressSync(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 10 } }), tag: '"' + crypto.createHash('sha1').update(raw).digest('base64url').slice(0, 16) + '"' };
  }
  const h = { 'Content-Type': type, 'Cache-Control': cc || 'no-cache', 'ETag': c.tag, 'Vary': 'Accept-Encoding' };
  if (req.headers['if-none-match'] === c.tag) { res.writeHead(304, h); return res.end(); }
  const ae = String(req.headers['accept-encoding'] || ''), body = /\bbr\b/.test(ae) ? (h['Content-Encoding'] = 'br', c.br) : /\bgzip\b/.test(ae) ? (h['Content-Encoding'] = 'gzip', c.gz) : c.raw;
  h['Content-Length'] = body.length; res.writeHead(200, h); res.end(req.method === 'HEAD' ? undefined : body);
}
// Модель большая. Сжатие в потоке запросов при первом звонке задержало бы все уроки.
let noiseAsset;
async function sendNoiseModel(req,res) {
  try {
    if (!noiseAsset) noiseAsset = fs.promises.readFile(path.join(__dirname,'rnnoise.wasm')).then(async raw => {
      const gzip = await new Promise((resolve,reject) => zlib.gzip(raw,{level:1},(err,data) => err ? reject(err) : resolve(data)));
      return {raw,gzip,tag:'"'+crypto.createHash('sha256').update(raw).digest('hex')+'"'};
    });
    const {raw,gzip,tag} = await noiseAsset;
    const h = {'Content-Type':'application/wasm',ETag:tag,Vary:'Accept-Encoding','Cache-Control':'no-cache'};
    if (req.headers['if-none-match'] === tag) { res.writeHead(304,h);return res.end(); }
    const compress = /\bgzip\b/.test(req.headers['accept-encoding']||'');
    if (compress) h['Content-Encoding']='gzip';
    const body = compress ? gzip : raw;
    h['Content-Length']=body.length;
    res.writeHead(200,h);res.end(req.method==='HEAD'?undefined:body);
  } catch(e) { noiseAsset=null;res.writeHead(503);res.end(); }
}
const PAGE = f => (req, res) => sendFile(req, res, path.join(__dirname, f), 'text/html; charset=utf-8');

// ---------- справочные материалы: PDF и картинки репетитора (формулы, таблицы); видят все его ученики ----------
// список — _ref.json {id репетитора: [{id, name, ext, size, t}]}, файлы — ref/<id>.<ext> (id случайный, 16 знаков)
const REFD = path.join(DIR, 'ref'), REFF = path.join(DIR, '_ref.json');
try { fs.mkdirSync(REFD, { recursive: true }); } catch (e) {}
let REF = {}; try { REF = JSON.parse(fs.readFileSync(REFF, 'utf8')) || {}; } catch (e) { if (fs.existsSync(REFF)) console.error('client-error ' + JSON.stringify({ m: 'server: _ref.json испорчен — список справочных пуст', p: '/ref', u: 'server' })); }
const saveREF = () => writeAtomic(REFF, JSON.stringify(REF));
const REFT = { pdf: 'application/pdf', jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif' };
// to — кому видно: нет поля — всем ученикам репетитора, иначе список id учеников и групп (ученик группы видит и то, что дано группе)
const refSees = (x, sid) => !Array.isArray(x.to) || x.to.includes(sid) || x.to.some(g => { const e = index.students.find(y => y.id === g); return e && Array.isArray(e.members) && e.members.includes(sid); });
// Bind file reads to the same personal board or teacher that requested the list.
// Separate cookie paths allow concurrent boards and embedded PDF readers.
function refOf(req,res,tid,sid){
 const scope=sid?'s'+sid:'t'+tid, prefix='/ref/'+sign('refs:'+scope).slice(0,20)+'/';
 const value=scope+'.'+(Date.now()+86400000);
 const secure=req.socket.encrypted||req.headers['x-forwarded-proto']==='https';
 res.setHeader('Cache-Control','private, no-store');
 res.setHeader('Set-Cookie','ud_ref='+value+'.'+sign('ref:'+tid+':'+value)+'; Path='+prefix+'; HttpOnly; SameSite=Lax; Max-Age=86400'+(secure?'; Secure':''));
 return (REF[tid] || []).filter(x => sid === undefined || refSees(x, sid)).map(x => Object.assign({ id: x.id, name: x.name, ext: x.ext, size: x.size, t: x.t, url: prefix + x.id + '.' + x.ext }, sid === undefined && Array.isArray(x.to) ? { to: x.to } : {}));
}
function referenceFile(req,match){
 const c=/(?:^|;\s*)ud_ref=([st][a-z0-9_-]+)\.(\d+)\.([\w-]+)(?:;|$)/i.exec(req.headers.cookie||'');
 if(!c||+c[2]<=Date.now()||!eq(match[1],sign('refs:'+c[1]).slice(0,20)))return;
 const id=c[1].slice(1),sid=c[1][0]==='s'?id:undefined;
 const tid=sid?index.students.find(x=>x.id===sid&&!inTrash(sid))?.owner:id;
 if(!tid||!eq(c[3],sign('ref:'+tid+':'+c[1]+'.'+c[2])))return;
 return (REF[tid]||[]).find(x=>x.id===match[2]&&x.ext===match[3]&&(!sid||refSees(x,sid)))
}
const refTo = (v, tid) => Array.isArray(v) ? [...new Set(v.map(String).filter(id => index.students.some(y => y.id === id && y.owner === tid)))] : null; // null — всем
function refAdmin(req, res, me) {
  if (req.method === 'GET') return json(res, refOf(req,res,me.id));
  if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
  return body(req, res, 45e6, j => {
    const L = (REF[me.id] = REF[me.id] || []), nm = String(j.name || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 100);
    if (j.t === 'add') {
      if (L.length >= 100) return json(res, { error: 'Уже 100 материалов — удалите ненужные' });
      const ext = String(j.ext || '').toLowerCase(), buf = Buffer.from(String(j.b64 || ''), 'base64');
      if (!REFT[ext]) return json(res, { error: 'Можно добавить PDF или картинку (JPG, PNG)' });
      if (!buf.length || buf.length > 30e6) return json(res, { error: 'Файл больше 30 МБ' });
      const sig = buf.subarray(0, 12), ok = ext === 'pdf' ? sig.toString('latin1', 0, 4) === '%PDF' : ext === 'jpg' ? sig[0] === 0xff && sig[1] === 0xd8 : ext === 'png' ? sig[0] === 0x89 && sig.toString('latin1', 1, 4) === 'PNG' : ext === 'gif' ? sig.toString('latin1', 0, 3) === 'GIF' : sig.toString('latin1', 8, 12) === 'WEBP';
      if (!ok) return json(res, { error: 'Файл не похож на ' + (ext === 'pdf' ? 'PDF' : 'картинку') });
      const id = crypto.randomBytes(8).toString('hex');
      fs.writeFileSync(path.join(REFD, id + '.' + ext), buf);
      const to = refTo(j.to, me.id);
      L.push(Object.assign({ id, name: nm || 'Материал', ext, size: buf.length, t: Date.now() }, to ? { to } : {})); saveREF();
    } else if (j.t === 'del' || j.t === 'ren' || j.t === 'up' || j.t === 'to') {
      const i = L.findIndex(x => x.id === j.id); if (i < 0) return json(res, { error: 'Материал не найден' });
      if (j.t === 'del') { fs.unlink(path.join(REFD, L[i].id + '.' + L[i].ext), () => {}); L.splice(i, 1); }
      else if (j.t === 'ren') { if (!nm) return json(res, { error: 'Введите название' }); L[i].name = nm; }
      else if (j.t === 'to') { const to = refTo(j.to, me.id); if (to) L[i].to = to; else delete L[i].to; }
      else if (i > 0) L.splice(i - 1, 0, L.splice(i, 1)[0]); // выше в списке
      saveREF();
    } else { res.writeHead(400); return res.end(); }
    json(res, refOf(req,res,me.id));
  });
}

// ---------- домашние задания ----------
// у каждого ученика свой файл hw/<id>.json (только текст), картинки задач и фото тетрадей — отдельными файлами в hw/<id>/
const HWD = path.join(DIR, 'hw');
try { fs.mkdirSync(HWD, { recursive: true }); } catch (e) {}
const hwc = Object.create(null);
let hwChanges = null;
class HomeworkStorageError extends Error {
  constructor(sid, action, cause) {
    super('домашки ' + sid + ': не удалось ' + action + ' (' + (cause.code || cause.name) + ')');
  }
}
function hwReport(e) {
  console.error('client-error ' + JSON.stringify({ m: 'server: ' + e.message, p: '/hw' }));
}
function hwUnavailable(res, e) {
  if (!(e instanceof HomeworkStorageError)) throw e;
  hwReport(e);
  res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify({ error: 'Хранилище домашних заданий временно недоступно. Попробуйте позже.' }));
}
function hwChange(fn) {
  // Все изменения в блоке синхронные. При сбое перечитаем сохранённое с диска.
  const changes = hwChanges = new Map();
  try { return fn(); }
  catch (e) { for (const sid of changes.keys()) delete hwc[sid]; throw e; }
  finally { hwChanges = null; }
}
function hwBody(req, res, limit, fn) {
  return body(req, res, limit, j => {
    try { hwChange(() => fn(j)); }
    catch (e) { hwUnavailable(res, e); }
  });
}
function hwOf(sid) {
  if (hwChanges && !hwChanges.has(sid)) {
    hwChanges.set(sid, new Set());
    delete hwc[sid];
  }
  if (hwc[sid]) return hwc[sid];
  try {
    const data = JSON.parse(fs.readFileSync(path.join(HWD, sid + '.json'), 'utf8'));
    if (!data || !Array.isArray(data.list)) throw new TypeError('Invalid homework file');
    return (hwc[sid] = data);
  } catch (e) {
    if (e.code !== 'ENOENT') throw new HomeworkStorageError(sid, 'прочитать файл', e);
    // Отсутствие каталога — сбой хранилища, а отсутствие файла в нём — новый ученик.
    try {
      if (!fs.statSync(HWD).isDirectory()) throw new TypeError('Invalid homework directory');
    } catch (dirError) {
      throw new HomeworkStorageError(sid, 'открыть каталог', dirError);
    }
    return (hwc[sid] = { list: [] });
  }
}
function hwSave(sid) {
  const file = path.join(HWD, sid + '.json');
  try {
    writeAtomic(file, JSON.stringify(hwc[sid]));
  } catch (e) {
    try { fs.unlinkSync(file + '.' + process.pid + '.tmp'); } catch (cleanupError) {}
    throw new HomeworkStorageError(sid, 'сохранить файл', e);
  }
  const removed = hwChanges.get(sid);
  for (const name of removed) {
    fs.unlink(path.join(HWD, sid, name), () => {});
    const preview=path.join(HWD,sid,name+'.review');
    if(fs.existsSync(preview))fs.unlink(preview,()=>{});
  }
  removed.clear();
}
function hwForStats(sid) {
  try { return hwOf(sid).list; }
  catch (e) {
    if (!(e instanceof HomeworkStorageError)) throw e;
    hwReport(e);
    return [];
  }
}
const HIMG = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+\/=]+)$/, HNAME = /^[a-f0-9]{16}\.(jpg|png|webp)$/;
// Превью хранятся отдельно, расширение .review недоступно через /hwimg/.
function reviewImage(sid,name,src) {
  if(!HNAME.test(name)||typeof src!=='string'||src.length>300000||!src.startsWith('data:image/png;base64,')||!HIMG.test(src))return;
  const bytes=Buffer.from(src.slice(22),'base64');
  if(bytes.length<24||bytes.readUInt32BE(0)!==0x89504e47||bytes.readUInt32BE(16)>2000||bytes.readUInt32BE(20)>600)return;
  try {fs.writeFileSync(path.join(HWD,sid,name+'.review'),bytes,{mode:0o600,flag:'wx'});}
  catch(e){throw new HomeworkStorageError(sid,'сохранить ответ',e);}
}
function copyPreview(from,n,to,m){
  const file=path.join(HWD,from,n+'.review');
  if(fs.existsSync(file))fs.copyFileSync(file,path.join(HWD,to,m+'.review'));
}
function hwImg(sid, src, lim) { // сохранить картинку, вернуть имя файла
  if (typeof src !== 'string' || src.length > lim) return null;
  const m = HIMG.exec(src); if (!m) return null;
  const n = crypto.randomBytes(8).toString('hex') + '.' + (m[1] === 'jpeg' ? 'jpg' : m[1]);
  try {
    fs.mkdirSync(path.join(HWD, sid), { recursive: true });
    fs.writeFileSync(path.join(HWD, sid, n), Buffer.from(m[2], 'base64'));
  } catch (e) { throw new HomeworkStorageError(sid, 'сохранить вложение', e); }
  return n;
}
// Прежний файл ещё ссылается на вложения до успешного сохранения.
const hwRm = (sid, n) => { if (HNAME.test(String(n))) hwChanges.get(sid).add(n); };
const norm = a => String(a == null ? '' : a).toLowerCase().replace(/\s+/g, '').replace(/,/g, '.').replace(/[−–—]/g, '-');
const right = (ans, a) => !!norm(a) && String(ans).split(/[;|]/).some(x => norm(x) && norm(x) === norm(a)); // в ответе можно указать варианты через ;
// «Работа над ошибками»: неверно решённые задачи копятся в H.mis и через неделю сами предлагаются в новую домашку
const REP_DAYS = 7, REP_MAX = 3, REPF = path.join(HWD, '_rep.json');
let REPOFF = {}; try { REPOFF = JSON.parse(fs.readFileSync(REPF, 'utf8')); } catch (e) {}
const repOn = tid => !REPOFF[tid];
function hwCopy(sid, n) { // копия картинки под новым именем (у каждой домашки и у копилки ошибок — свои файлы)
  if (!HNAME.test(String(n))) return null;
  const m = crypto.randomBytes(8).toString('hex') + n.slice(n.lastIndexOf('.'));
  try { fs.copyFileSync(path.join(HWD, sid, n), path.join(HWD, sid, m)); copyPreview(sid,n,sid,m); return m; }
  catch (e) { throw new HomeworkStorageError(sid, 'скопировать вложение', e); }
}
function hwCopyTo(from, n, to) { // картинку задачи группы — в папку участника
  if (!HNAME.test(String(n))) return null;
  const m = crypto.randomBytes(8).toString('hex') + n.slice(n.lastIndexOf('.'));
  try { fs.mkdirSync(path.join(HWD, to), { recursive: true }); fs.copyFileSync(path.join(HWD, from, n), path.join(HWD, to, m)); copyPreview(from,n,to,m); return m; }
  catch (e) { throw new HomeworkStorageError(to, 'скопировать вложение', e); }
}
const repDue = H => (H.mis || []).filter(x => !x.out && Date.now() - x.at >= REP_DAYS * 864e5).sort((a, b) => a.at - b.at).slice(0, REP_MAX);
function repCheck(sid, H, h) { // после проверки: ошибки — в копилку, исправленные — из копилки
  H.mis = H.mis || []; H.fixed = H.fixed || 0;
  for (const t of h.tasks) {
    const m = h.marks[t.id] !== undefined ? h.marks[t.id] : h.auto[t.id];
    if (t.rep) {
      const x = H.mis.find(y => y.id === t.rep);
      if (!x || t.repDone) continue;
      if (m === 1) { hwRm(sid, x.img); H.mis = H.mis.filter(y => y !== x); H.fixed++; t.repDone = 1; }
      else { x.out = null; if (m === 0) { x.at = Date.now(); x.n = (x.n || 1) + 1; t.repDone = 1; } }
    } else {
      const src = h.id + ':' + t.id, x = H.mis.find(y => y.src === src);
      if (m === 0 && !x && H.mis.length < 200) H.mis.push({ id: crypto.randomBytes(4).toString('hex'), src, img: t.img ? hwCopy(sid, t.img) : null, w: t.w, h: t.h, text: t.text, num: t.num, ans: t.ans, at: Date.now(), n: 1, out: null });
      else if (m === 1 && x && !x.out) { hwRm(sid, x.img); H.mis = H.mis.filter(y => y !== x); } // оценку исправили на «верно»
    }
  }
}
const hwPending = sid => hwForStats(sid).filter(h => h.st === 'sent').length;
const plural = (n, a, b, c) => { const m = n % 10, h = n % 100; return m === 1 && h !== 11 ? a : m >= 2 && m <= 4 && (h < 12 || h > 14) ? b : c; };
// баллы за домашку: задачи с баллами (вторая часть) — h.pts/h.max, остальные — 1 балл за «верно»
function hwScore(h) {
  let ok = 0, n = 0, pt = 0, mx = 0, any = false; const P = h.pts || {}, M = h.max || {};
  for (const t of h.tasks) {
    if (M[t.id]) { any = true; n++; mx += M[t.id]; pt += P[t.id] || 0; if ((P[t.id] || 0) >= M[t.id]) ok++; continue; }
    const m = h.marks[t.id] !== undefined ? h.marks[t.id] : h.auto[t.id]; if (m === undefined) continue;
    n++; mx++; if (m) { ok++; pt++; }
  }
  return { ok, n, pt, mx, any, txt: !n ? '' : any ? ': ' + pt + ' ' + plural(pt, 'балл', 'балла', 'баллов') + ' из ' + mx : ': верно ' + ok + ' из ' + n };
}
function hwPublic(h) { // что видит ученик: правильные ответы — только после проверки
  const done = h.st === 'checked';
  return {
    id: h.id, title: h.title, due: h.due, created: h.created, st: h.st, sentAt: h.sentAt, checkedAt: h.checkedAt,
    comment: done ? h.comment : '', photos: h.photos, board: h.board, answers: h.answers,
    auto: h.st === 'new' ? {} : h.auto, marks: done ? h.marks : {}, pts: done ? h.pts || {} : {}, max: done ? h.max || {} : {},
    tasks: h.tasks.map(t => ({ id: t.id, img: t.img, w: t.w, h: t.h, text: t.text, num: t.num, rep: t.rep ? 1 : 0, short: !!t.ans, ans: done ? t.ans : undefined }))
  };
}
// Материал проверки копируем только на доски самого ученика. Вложения из PDF доступны только по явному выбору учителя.
// На свободном листе нет связи штриха с заданием. По выбору учителя берём
// записи между заголовками, созданными hwBoard, без исходных условий.
function hwReviewRegions(state, h) {
  const ink = state.strokes[h.board] || {}, pictures = state.images[h.board] || {};
  const regions = h.tasks.map(t => ({ task: t.id, y: ink['h' + t.id + 't']?.pts[1], items: [] }));
  if (regions.some((r, i) => !Number.isFinite(r.y) || (i && r.y <= regions[i-1].y))) return null;
  const originals = new Set(h.tasks.flatMap(t => ['h' + t.id + 't', 'h' + t.id + 'i']));
  for (const [type, source] of [['image', pictures], ['stroke', ink]]) {
    for (const [key, obj] of Object.entries(source)) {
      if (originals.has(key)) continue;
      const start = type === 'image' ? obj.y : obj.pts[1];
      const region = regions.find((r, i) => start >= r.y && (!regions[i+1] || start < regions[i+1].y));
      if (region) region.items.push({ type, obj });
    }
  }
  return new Map(regions.map(r => [r.task, r.items]));
}
function hwReviewBoard(sid, h, j) {
  const r = room(sid);
  if (!r || h.st !== 'checked' || j.reviewVersion !== (h.reviewVersion || 0))
    return { error: 'Откройте результаты проверки заново.' };
  let material = false;
  const id = () => (material ? 'task_' : 'solution_') + crypto.randomBytes(9).toString('hex');
  const page = j.page === '' ? 'r' + crypto.randomBytes(9).toString('hex') : j.page, target = r.s.pages.find(p => p.id === page);
  if (j.page !== '' && (!target || page === h.board)) return { error: 'Выберите другую доску.' };
  const tasks = h.tasks.filter(t => j.task ? t.id === j.task :
    (h.max?.[t.id] ? (h.pts?.[t.id] || 0) < h.max[t.id] : (h.marks[t.id] ?? h.auto[t.id]) === 0));
  if (!tasks.length) return { error: 'Нет заданий для переноса.' };
  const photos = Array.isArray(j.photos) ? j.photos : [];
  if (photos.length > h.photos.length || photos.some(p => !p || !h.photos.includes(p.name)))
    return { error: 'Фотографии изменились. Откройте проверку заново.' };
  const keys = Array.isArray(j.keys) ? j.keys : [];
  if (keys.length > tasks.length || keys.some(k => !k || !tasks.some(t => !t.ans && t.sol && t.sol === k.name && k.task === t.id)))
    return { error: 'Список ответов изменился. Откройте проверку заново.' };
  // Применяем весь набор к копии листа. При ошибке исходная доска останется без изменений.
  const strokes = { ...r.s.strokes[page] }, images = { ...r.s.images[page] };
  const next = { pages: r.s.pages.slice(), strokes: { [page]: strokes }, images: { [page]: images } };
  const ops = [];
  if (!target) ops.push({ t: 'addPage', id: page, title: ('Разбор ДЗ · ' + h.title).slice(0, 80), c: 1 });
  let bottom = 0;
  for (const im of Object.values(images)) bottom = Math.max(bottom, im.y + im.h);
  for (const k of Object.values(strokes)) {
    const extra = ['text','note'].includes(k.k) ? k.w * 1.3 * k.s.split('\n').length : k.w;
    for (let i = 1; i < k.pts.length; i += 2) bottom = Math.max(bottom, k.pts[i] + extra);
  }
  let y = bottom ? bottom + 260 : 54;
  const fit = height => {
    if (target && !target.c && y % 1442 + height > 1380) y = (Math.floor(y / 1442) + 1) * 1442 + 54;
  };
  function text(value, c = '#211c30') {
    const lines = String(value).split(/\r?\n/).flatMap(line => line.match(/.{1,46}(?:\s|$)|.{1,46}/gu) || ['']);
    while (lines.length) {
      const block = lines.splice(0, 8), s = block.join('\n'), height = block.length * 30 + 10;
      fit(height);
      if (s.trim()) ops.push({ t: 'stroke', page, stroke: { id: id(), k: 'text', pts: [60, y], c, w: 23, s } });
      y += height;
    }
  }
  function picture(name, w, h) {
    if (!HNAME.test(name)) throw Error('image');
    const src = mediaStore(fs.readFileSync(path.join(HWD, sid, name)), name.split('.').pop());
    const scale = Math.min(880 / w, 1100 / h);
    fit(h * scale + 20);
    ops.push({ t: 'image', page, img: { id: id(), src, x: 60, y, w: w * scale, h: h * scale } });
    y += h * scale + 20;
  }
  const regions = j.handwriting && h.board ? hwReviewRegions(r.s, h) : new Map();
  if (!regions) return { error: 'Разметка листа ДЗ изменилась. Снимите отметку переноса записей.' };
  function handwriting(items) {
    if (!items?.length) return;
    let top = Infinity, end = -Infinity;
    for (const { type, obj } of items) {
      if (type === 'image') { top = Math.min(top, obj.y); end = Math.max(end, obj.y + obj.h); continue; }
      const extra = ['text','note'].includes(obj.k) ? obj.w * 1.3 * obj.s.split('\n').length : obj.w;
      for (let i = 1; i < obj.pts.length; i += 2) {
        top = Math.min(top, obj.pts[i] - obj.w); end = Math.max(end, obj.pts[i] + extra);
      }
    }
    fit(end - top + 20);
    const dy = y - top;
    for (const { type, obj } of items) {
      if (type === 'image') ops.push({ t: type, page, img: { ...obj, id: id(), y: obj.y + dy } });
      else ops.push({ t: type, page, stroke: { ...obj, id: id(), pts: obj.pts.map((v, i) => i % 2 ? v + dy : v) } });
    }
    y += end - top + 20;
  }
  try {
    for (const t of tasks) {
      material = true;
      fit(160);
      text('Задача ' + (h.tasks.indexOf(t) + 1) + (t.num ? ' · №' + t.num : ''), '#6542ba');
      if (t.text) text(t.text);
      if (t.img) picture(t.img, t.w || 1000, t.h || 600);
      material = false;
      text('Ответ ученика: ' + (h.answers[t.id] || (t.ans ? 'не указан' : 'развёрнутое решение')));
      handwriting(regions.get(t.id));
      if (t.ans) text('Правильный ответ: ' + t.ans, '#187042');
      const key = keys.find(k => k.task === t.id);
      if (key) {
        text(t.answerOnly ? 'Правильный ответ' : 'Решение из сборника', '#187042');
        picture(t.sol, num(key.w, 1, 1e5, 1), num(key.h, 1, 1e5, 1));
      }
      y += 240;
    }
    for (const p of photos) {
      text('Решение ученика · фото ' + (h.photos.indexOf(p.name) + 1));
      picture(p.name, num(p.w, 1, 1e5, 1), num(p.h, 1, 1e5, 1));
    }
    if (y > imageLimit(next, page) || !ops.every(op => apply(next, op)))
      return { error: 'На доске недостаточно места. Выберите другую доску.' };
  } catch (e) { return { error: 'Не удалось перенести материалы. Доска не изменена.' }; }
  r.s.pages = next.pages;
  r.s.strokes[page] = strokes;
  r.s.images[page] = images;
  save(r);
  for (const op of ops) bcast(r, { ...op, from: 'srv' });
  return { page, count: tasks.length };
}
function hwBoard(sid, h) { // «Решать на доске»: отдельная доска с задачами и местом под решение
  const r = room(sid); if (!r) return null;
  const pid = 'h' + h.id;
  if (r.s.pages.some(p => p.id === pid)) return pid;
  const PH = 1414, PS = 1442, ops = [{ t: 'addPage', id: pid, title: ('ДЗ: ' + h.title).slice(0, 80) }];
  let y = 40;
  const fit = hh => { const k = Math.floor(y / PS); if (y + hh > k * PS + PH - 20) y = (k + 1) * PS + 40; };
  h.tasks.forEach((t, i) => {
    const label = 'Задача ' + (i + 1) + (t.num ? ' (№' + t.num + ')' : '') + (t.rep ? ' — работа над ошибками' : '');
    const words = String(t.text || '').split(/\s+/).filter(Boolean), lines = [label];
    let ln = '';
    for (const w of words) { if ((ln + ' ' + w).trim().length > 58) { lines.push(ln); ln = w; } else ln = (ln + ' ' + w).trim(); }
    if (ln) lines.push(ln);
    const th = lines.length * 26 * 1.25;
    let src = null, dw = 880, dh = 0;
    if (t.img) {
      try { const b = fs.readFileSync(path.join(HWD, sid, t.img)); src = 'data:image/' + (t.img.endsWith('png') ? 'png' : t.img.endsWith('webp') ? 'webp' : 'jpeg') + ';base64,' + b.toString('base64'); } catch (e) {}
      if (src && src.length > 900000) src = null;
      if (src) { dh = dw * (t.h || 1) / (t.w || 1); if (dh > PH * 0.6) { dh = PH * 0.6; dw = dh * (t.w || 1) / (t.h || 1); } }
    }
    fit(th + 12 + dh); // подпись и условие — на одном листе
    ops.push({ t: 'stroke', page: pid, stroke: { id: 'h' + t.id + 't', k: 'text', pts: [60, y], c: '#201c2b', w: 26, s: lines.join('\n').slice(0, 800) } });
    y += th + 12;
    if (src) {
      ops.push({ t: 'image', page: pid, img: { id: 'h' + t.id + 'i', src, x: Math.round((1000 - dw) / 2), y: Math.round(y), w: Math.round(dw), h: Math.round(dh) } });
      y += dh;
    }
    y += 380; // место под решение
  });
  for (const op of ops) if (apply(r.s, op)) bcast(r, Object.assign({ from: 'srv' }, op));
  save(r);
  return pid;
}
// ---------- Telegram-бот: домашка, напоминания и конспекты ученику и родителям ----------
// один бот на весь сайт; токен вводит владелец в кабинете («Telegram»), хранится в _tg.json
const https = require('https');
// скачать картинку по ссылке: только http(s), только внешние адреса (не сам сервер и не локальная сеть), только image/*, до 10 МБ, до 3 переадресаций
const dnsLib = require('dns'), netLib = require('net'), imgRate = new Map();
function ipPrivate(a) {
  if (netLib.isIPv4(a)) { const [x, y] = a.split('.').map(Number); return x === 0 || x === 10 || x === 127 || x >= 224 || (x === 100 && y >= 64 && y < 128) || (x === 169 && y === 254) || (x === 172 && y >= 16 && y < 32) || (x === 192 && y === 168) || (x === 198 && (y === 18 || y === 19)); }
  const v = a.toLowerCase(); if (v.startsWith('::ffff:')) return ipPrivate(v.slice(7));
  return v === '::' || v === '::1' || /^f[cd]/.test(v) || /^fe[89ab]/.test(v);
}
function imgFetch(url, hops, done) {
  let U; try { U = new URL(url); } catch (e) { return done('bad url'); }
  if (!/^https?:$/.test(U.protocol) || U.username || U.password || url.length > 4000) return done('bad url');
  const lib = U.protocol === 'https:' ? https : http;
  const lookup = (host, opts, cb) => { if (typeof opts === 'function') { cb = opts; opts = {}; }
    dnsLib.lookup(host, { family: opts.family || 0, all: true }, (e, L) => {
      if (e) return cb(e); if (!L.length || L.some(x => ipPrivate(x.address))) return cb(new Error('private address')); // адрес внутри нашей сети — не ходим
      if (opts.all) cb(null, L); else cb(null, L[0].address, L[0].family);
    }); };
  if (netLib.isIP(U.hostname.replace(/^\[|\]$/g, '')) && ipPrivate(U.hostname.replace(/^\[|\]$/g, ''))) return done('private address');
  let fin = false; const end = (e, t, b) => { if (!fin) { fin = true; done(e, t, b); } };
  const rq = lib.get(U, { lookup, timeout: 10000, headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36', Accept: 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8', Referer: U.origin + '/' } }, r => {
    if ([301, 302, 303, 307, 308].includes(r.statusCode) && r.headers.location && hops < 3) { r.resume(); let nx; try { nx = new URL(r.headers.location, U).href; } catch (e) { return end('bad redirect'); } return imgFetch(nx, hops + 1, end); }
    const type = String(r.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (r.statusCode !== 200 || !/^image\/(png|jpeg|jpg|gif|webp|avif|bmp|svg\+xml)$/.test(type)) { r.resume(); return end('not an image'); }
    const parts = []; let n = 0;
    r.on('data', c => { n += c.length; if (n > 10e6) { rq.destroy(); return end('too big'); } parts.push(c); });
    r.on('end', () => end(null, type === 'image/jpg' ? 'image/jpeg' : type, Buffer.concat(parts)));
    r.on('error', () => end('download failed'));
  });
  rq.on('timeout', () => { rq.destroy(); end('timeout'); });
  rq.on('error', () => end('download failed'));
}
// ---------- статистика для владельца сайта: кто заходил, где был урок, звонки (по дням, московское время) ----------
const STF = path.join(DIR, '_stats.json');
let STATS = {}; try { STATS = JSON.parse(fs.readFileSync(STF, 'utf8')) || {}; } catch (e) {}
let stT = 0;
function stSave() {
  if (stT) return;
  stT = setTimeout(() => {
    stT = 0; const old = dayKey(Date.now() - 3 * 365 * 864e5); for (const k in STATS) if (k < old) delete STATS[k]; // храним 3 года — статистика «за весь срок» (день — пара килобайт)
    try { fs.writeFileSync(STF, JSON.stringify(STATS)); } catch (e) {}
  }, 60e3);
}
const dayKey = (t = Date.now()) => new Date(t + 3 * 3600e3).toISOString().slice(0, 10);
const stDay = () => { const k = dayKey(); return STATS[k] || (STATS[k] = { seen: {}, brd: {}, call: {}, v2: 1 }); };
// с 04.12.2026 (v2): урок — когда на доске одновременно репетитор и ученик (а не два окна одного человека) и идёт звонок,
// или на доске что-то делают (последнее действие не раньше 10 мин назад); короче 5 минут — не урок
// с 07.12.2026: урок через Телемост и т. п. (ученик смотрит показ экрана, на доску не заходит) — репетитор один пишет на доске ученика
// не меньше 20 минут (минуты с действием за последние 3 мин, d.sm) и сделал на ней не меньше 100 действий за день
const SOLO_MIN = 20, SOLO_OPS = 100;
const soloOk = (d, r) => ((d.sm || {})[r] || 0) >= SOLO_MIN && ((d.brd || {})[r] || 0) >= SOLO_OPS;
const lesMin0 = (d, r) => Math.max((d.cm || {})[r] || 0, (d.om || {})[r] || 0);
const lesMin = (d, r) => { const m = lesMin0(d, r); return m >= 5 || !soloOk(d, r) ? m : d.sm[r]; };
const remote = (d, r) => lesMin0(d, r) < 5 && soloOk(d, r); // урок целиком без ученика на доске
function lesIds(d) {
  if (d.v2) return new Set([...Object.keys(d.cm || {}), ...Object.keys(d.om || {}), ...Object.keys(d.sm || {})].filter(r => lesMin0(d, r) >= 5 || soloOk(d, r)));
  return new Set([...Object.keys(d.brd || {}).filter(r => d.brd[r] >= 20), ...Object.keys(d.call || {})]); // прежние дни: на доске заметно писали или был звонок
}
const hadCall = (d, r) => d.v2 ? ((d.cm || {})[r] || 0) > 0 : !!(d.call || {})[r];
function roomNow(r) { // идёт ли сейчас урок на этой доске: звонок репетитора с учеником / вместе и что-то делают
  const T = r.cidT || {}, cs = [...r.clients], call = [...r.call];
  const c = call.some(id => T[id] === true) && call.some(id => T[id] === false);
  const o = cs.some(x => x.tch) && cs.some(x => !x.tch) && Date.now() - (r.act || 0) < 10 * 60e3;
  const s = !c && !o && cs.some(x => x.tch) && Date.now() - (r.act || 0) < 3 * 60e3; // репетитор на доске один и пишет (урок в другом звонке?)
  return { c, o, s };
}
function statSeen(tid) { const d = stDay(); if (!d.seen[tid]) { d.seen[tid] = 1; stSave(); } }
function statOp(rid, op) {
  if (op.t === 'rtc') { if (op.kind === 'hello') { const d = stDay(); if (!d.call[rid]) { d.call[rid] = 1; stSave(); } } return; }
  if (['live', 'cursor', 'laser', 'view', 'away', 'snow', 'au', 'calc', 'timer'].includes(op.t)) return;
  const d = stDay(); d.brd[rid] = (d.brd[rid] || 0) + 1; stSave();
}
// длительность занятий: раз в минуту отмечаем доски, где сейчас идёт звонок (2+ участника) и где на доске сразу 2+ человека
setInterval(() => {
  let d = stDay(), ch = !d.tm; d.tm = 1; // tm — в этот день минуты уже считаются
  for (const id in rooms) {
    const r = rooms[id], { c, o, s } = roomNow(r);
    if (!c && !o && !s) { delete r.lesSince; continue; }
    if (!r.lesSince && (c || o)) r.lesSince = Date.now() - 60e3; // урок идёт с… (для «Сейчас ведут урок»)
    d.cm = d.cm || {}; d.om = d.om || {}; d.sm = d.sm || {}; ch = true;
    if (c) d.cm[id] = (d.cm[id] || 0) + 1;
    if (o) d.om[id] = (d.om[id] || 0) + 1;
    if (s) d.sm[id] = (d.sm[id] || 0) + 1;
    // отрезки занятий за день: [начало, конец (минуты от полуночи МСК), минут в звонке, минут вместе на доске, минут репетитор один]; перерыв больше 10 мин — новый урок
    const mn = Math.floor(((Date.now() + 3 * 3600e3) % 864e5) / 60e3), sg = (d.sg = d.sg || {})[id] || (d.sg[id] = []), L = sg[sg.length - 1];
    if (L && mn - L[1] <= 10 && mn >= L[1]) { L[1] = mn; if (c) L[2]++; if (o) L[3]++; if (s) L[4] = (L[4] || 0) + 1; } else if (sg.length < 30) sg.push([Math.max(0, mn - 1), mn, c ? 1 : 0, o ? 1 : 0, s ? 1 : 0]);
  }
  if (ch) stSave();
}, 60e3);
const TGF = path.join(DIR, '_tg.json');
let TG = { token: '', bot: '', site: '', offset: 0, subs: {}, tsubs: {} };
try { TG = Object.assign(TG, JSON.parse(fs.readFileSync(TGF, 'utf8'))); } catch (e) {}
const saveTG = () => fs.writeFileSync(TGF, JSON.stringify(TG));
const siteOf = req => (String(req.headers['x-forwarded-proto'] || '').split(',')[0] || 'http') + '://' + req.headers.host;
function tgCall(method, params, timeout, token) {
  return new Promise((ok, bad) => {
    const b = Buffer.from(JSON.stringify(params || {}));
    const rq = https.request({ host: 'api.telegram.org', path: '/bot' + (token || TG.token) + '/' + method, method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': b.length }, timeout: timeout || 20000 }, r => {
      let d = ''; r.on('data', c => d += c); r.on('end', () => { try { ok(JSON.parse(d)); } catch (e) { bad(e); } });
    });
    rq.on('timeout', () => rq.destroy(new Error('timeout'))); rq.on('error', bad); rq.end(b);
  });
}
function tgDoc(chat, buf, fname, caption) { // отправить файл (PDF конспекта)
  if (isVk(chat)) return vkDoc(chat, buf, fname, caption);
  return new Promise((ok, bad) => {
    const bd = '----b' + crypto.randomBytes(8).toString('hex'), parts = [];
    const field = (n, v) => parts.push(Buffer.from('--' + bd + '\r\nContent-Disposition: form-data; name="' + n + '"\r\n\r\n' + v + '\r\n'));
    field('chat_id', String(chat)); if (caption) field('caption', caption.slice(0, 1000));
    parts.push(Buffer.from('--' + bd + '\r\nContent-Disposition: form-data; name="document"; filename="' + encodeURIComponent(fname) + '"\r\nContent-Type: application/pdf\r\n\r\n'), buf, Buffer.from('\r\n--' + bd + '--\r\n'));
    const body = Buffer.concat(parts);
    const rq = https.request({ host: 'api.telegram.org', path: '/bot' + TG.token + '/sendDocument', method: 'POST', headers: { 'Content-Type': 'multipart/form-data; boundary=' + bd, 'Content-Length': body.length }, timeout: 60000 }, r => {
      let d = ''; r.on('data', c => d += c); r.on('end', () => { try { ok(JSON.parse(d)); } catch (e) { bad(e); } });
    });
    rq.on('timeout', () => rq.destroy(new Error('timeout'))); rq.on('error', bad); rq.end(body);
  });
}
// ---------- бот ВКонтакте (сообщения сообщества): те же уведомления, что в Telegram ----------
// чат ВК хранится в тех же списках, что и Telegram, но строкой 'vk:<id>' — так все рассылки (домашки, напоминания, конспекты) идут и туда
const VKF = path.join(DIR, '_vk.json'), VKV = '5.199';
let VK = { token: '', gid: 0, screen: '', name: '' }; try { VK = Object.assign(VK, JSON.parse(fs.readFileSync(VKF, 'utf8'))); } catch (e) {}
const saveVK = () => fs.writeFileSync(VKF, JSON.stringify(VK), { mode: 0o600 });
const isVk = chat => typeof chat === 'string' && chat.startsWith('vk:');
const botOn = () => !!(TG.token || VK.token);
const vkLink = code => VK.token && VK.screen ? 'https://vk.me/' + VK.screen + '?ref=' + encodeURIComponent(code) : '';
function vkCall(method, params, timeout, token) {
  return new Promise((ok, bad) => {
    const b = Buffer.from(new URLSearchParams(Object.assign({}, params, { access_token: token || VK.token, v: VKV })).toString());
    const rq = https.request({ host: 'api.vk.com', path: '/method/' + method, method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': b.length }, timeout: timeout || 20000 }, r => {
      let d = ''; r.on('data', c => d += c); r.on('end', () => { try { ok(JSON.parse(d)); } catch (e) { bad(e); } });
    });
    rq.on('timeout', () => rq.destroy(new Error('timeout'))); rq.on('error', bad); rq.end(b);
  });
}
// ответ ВК → как у Telegram: {ok:true} или {error_code:403} (писать нельзя насовсем — человек запретил сообщения или удалил диалог)
const vkRes = r => r && r.response !== undefined ? { ok: true, result: r.response } : r && r.error && [7, 15, 900, 901, 902, 936].includes(r.error.error_code) ? { error_code: 403 } : r && r.error && r.error.error_code === 100 ? { error_code: 400 } : null;
const vkKb = rows => JSON.stringify({ one_time: false, buttons: rows.map(r => r.map(t => ({ action: { type: 'text', label: t }, color: 'secondary' }))) });
async function vkSay(chat, text, kb) {
  const p = { peer_id: chat.slice(3), message: String(text).slice(0, 4000), random_id: crypto.randomInt(1, 2 ** 31 - 1), dont_parse_links: 1 };
  if (kb) p.keyboard = vkKb(kb);
  try { return vkRes(await vkCall('messages.send', p, 15000)); } catch (e) { return null; }
}
function vkUpload(url, buf, fname) { // загрузка файла на сервер ВК (multipart, поле file)
  return new Promise((ok, bad) => {
    const U = new URL(url), bd = '----b' + crypto.randomBytes(8).toString('hex');
    const body = Buffer.concat([Buffer.from('--' + bd + '\r\nContent-Disposition: form-data; name="file"; filename="' + encodeURIComponent(fname) + '"\r\nContent-Type: application/pdf\r\n\r\n'), buf, Buffer.from('\r\n--' + bd + '--\r\n')]);
    const rq = https.request({ host: U.host, path: U.pathname + U.search, method: 'POST', headers: { 'Content-Type': 'multipart/form-data; boundary=' + bd, 'Content-Length': body.length }, timeout: 60000 }, r => {
      let d = ''; r.on('data', c => d += c); r.on('end', () => { try { ok(JSON.parse(d)); } catch (e) { bad(e); } });
    });
    rq.on('timeout', () => rq.destroy(new Error('timeout'))); rq.on('error', bad); rq.end(body);
  });
}
async function vkDoc(chat, buf, fname, caption) { // PDF конспекта в ВК: загрузить как документ и прислать сообщением
  const peer = chat.slice(3);
  let r = await vkCall('docs.getMessagesUploadServer', { type: 'doc', peer_id: peer }, 15000);
  if (!r.response) return vkRes(r);
  const up = await vkUpload(r.response.upload_url, buf, fname);
  if (!up || !up.file) return null;
  r = await vkCall('docs.save', { file: up.file, title: fname }, 20000);
  const d = r.response && (r.response.doc || (Array.isArray(r.response) && r.response[0]));
  if (!d) return vkRes(r);
  return vkRes(await vkCall('messages.send', { peer_id: peer, message: caption || '', attachment: 'doc' + d.owner_id + '_' + d.id, random_id: crypto.randomInt(1, 2 ** 31 - 1) }, 20000));
}
// Связь сервера (Москва) с Telegram то и дело обрывается. Поэтому сообщения идут через очередь (она хранится в _tg.json):
// бот повторяет отправку, пока сообщение не дойдёт (до двух суток), — уведомление не пропадёт.
let tgBusy = false;
function tgSay(chat, text) {
  if (!(isVk(chat) ? VK.token : TG.token) || !text) return Promise.resolve(null);
  TG.out = TG.out || []; TG.out.push({ chat, text, t0: Date.now(), n: 0, next: 0 }); saveTG();
  setImmediate(tgFlush); return Promise.resolve({ ok: true, queued: true });
}
async function tgFlush() {
  if (tgBusy || !botOn() || !(TG.out || []).length) return; tgBusy = true;
  try {
    let ch = false;
    for (const m of TG.out.slice()) {
      if (m.next > Date.now()) continue;
      if (!(isVk(m.chat) ? VK.token : TG.token)) { if (Date.now() - m.t0 > 48 * 3600e3) { TG.out = TG.out.filter(x => x !== m); ch = true; } continue; } // этот бот сейчас отключён — подождём (до 2 суток)
      let r = null; try { r = isVk(m.chat) ? await vkSay(m.chat, m.text) : await tgCall('sendMessage', { chat_id: m.chat, text: m.text, disable_web_page_preview: true }, 12000); } catch (e) {}
      if (r && (r.ok || r.error_code === 400 || r.error_code === 403)) { // доставлено, или такого чата нет / бот заблокирован — больше не пытаемся
        if (r.error_code === 403) tgDrop(m.chat);
        TG.out = TG.out.filter(x => x !== m); ch = true;
      } else {
        m.n++; m.next = Date.now() + Math.min(15 * 60e3, 20e3 * 2 ** Math.min(m.n, 6)); ch = true;
        if (Date.now() - m.t0 > 48 * 3600e3) { TG.out = TG.out.filter(x => x !== m); console.log('tg: не доставлено за 2 суток', m.chat); }
      }
    }
    if (ch) saveTG();
  } finally { tgBusy = false; }
}
setInterval(() => tgFlush().catch(() => {}), 15000);
// отправить сразу, с повторами (для конспекта по кнопке — преподаватель ждёт ответа)
async function tgRetry(fn, tries) {
  for (let i = 0; i < (tries || 4); i++) { try { const r = await fn(); if (r && (r.ok || r.error_code === 400 || r.error_code === 403)) return r; } catch (e) {} await new Promise(ok => setTimeout(ok, 1500 * (i + 1))); }
  return null;
}
function tgDrop(chat) { // человек заблокировал бота — больше не пишем
  for (const k in TG.subs) TG.subs[k] = TG.subs[k].filter(x => x.chat !== chat);
  for (const k in TG.tsubs) TG.tsubs[k] = TG.tsubs[k].filter(x => x !== chat);
  if (TG.stickerTutor) delete TG.stickerTutor[chat];
  saveTG();
}
const tCode = tid => 't' + tid + '_' + sign('tg' + tid).slice(0, 12).replace(/[^A-Za-z0-9]/g, 'x');
const tgLink = code => TG.bot ? 'https://t.me/' + TG.bot + '?start=' + code : '';
// написать ученику и его родителям; f(кто) возвращает текст: 's' — ученику, 'p' — родителю
function subsOf(id) { // кому писать: ученик и родители; для группы — все участники и их родители
  if (!isGroup(id)) return TG.subs[id] || [];
  const seen = new Set(), out = []; membersOf(id).forEach(m => (TG.subs[m] || []).forEach(x => { if (!seen.has(x.chat)) { seen.add(x.chat); out.push(x); } })); return out;
}
function tgStudent(sid, f) { (TG.subs[sid] || []).forEach(x => { const t = f(x.who); if (t) tgSay(x.chat, t); }); }
function tgTeacher(tid, text) { (TG.tsubs[tid] || []).forEach(c => tgSay(c, text)); }
// ---------- кнопка «📊 Нагрузка» в боте — только владельцу сайта ----------
const LOADB = '📊 Нагрузка', TODAYB = '📈 Сегодня', ownerChats = () => (TG.tsubs && TG.tsubs.owner) || [];
const tidOfChat = chat => Object.keys(TG.tsubs || {}).find(t => (TG.tsubs[t] || []).includes(chat)) || null; // какой репетитор подключил этот чат
const tgKb = (chat, text) => isVk(chat) ? tgRetry(() => vkSay(chat, text, tgRows(chat).map(r => r.map(b => b.text))), 3) : tgRetry(() => tgCall('sendMessage', { chat_id: chat, text, disable_web_page_preview: true, reply_markup: { keyboard: tgRows(chat), resize_keyboard: true, is_persistent: true } }, 12000), 3);
// ---------- кнопка «📚 Сборники»: наши PDF-сборники — всем репетиторам (только им: внутри ответы) ----------
// файлы кладутся на сервер в /var/lib/board-books (не в данные доски — чтобы не раздувать ночные копии; в репозитории их нет). Telegram получает файл один раз, дальше пересылается по file_id; в ВК загружается каждый раз
const BOOKSB = '📚 Сборники', BOOKD = process.env.BOOKS_DIR || DIR.replace(/\/+$/, '') + '-books', BOOKIDS = path.join(BOOKD, '_ids.json');
function bookList() {
  try { return fs.readdirSync(BOOKD).filter(n => /\.pdf$/i.test(n)).sort((a, b) => a.localeCompare(b, 'ru'))
    .map(n => { const st = fs.statSync(path.join(BOOKD, n)); return { n, size: st.size, key: n + '|' + st.size + '|' + Math.round(st.mtimeMs) }; })
    .filter(b => b.size < 50e6); } catch (e) { return []; } // больше 50 МБ бот отправить не может
}
const bookTitle = n => n.replace(/\.pdf$/i, '').replace(/^Банк ФИПИ /, '');
const bookTag = b => crypto.createHash('sha1').update(b.n).digest('hex').slice(0, 16);
const ALLB = '📦 Прислать все', BACKB = '⬅️ Назад', vkBook = b => ('📘 ' + bookTitle(b.n)).slice(0, 40); // в ВК кнопка присылает свою подпись текстом
function vkBooks(chat, text) { // нажатия в ВК; true — это была кнопка сборников
  if (text === BACKB) { tgKb(chat, 'Хорошо.'); return true; }
  const L = bookList(), pick = text === ALLB ? L : L.filter(b => vkBook(b) === text);
  if (!pick.length) return false;
  tgKb(chat, 'Отправляю, это может занять минуту…'); pick.forEach(b => bookSend(chat, b)); return true;
}
// ---------- «датчики» досок и утренняя сводка владельцу ----------
// Каждая открытая доска раз в 5 минут (и при уходе со страницы) присылает /api/hm: за сколько открылась, успевало ли перо
// (задержка между касанием и обработкой), подвисала ли страница, сколько раз рвалась связь. Ошибки и сбои звонков берём из /api/log.
// Копим по дням в _health.json (14 дней), в 9:00 МСК владельцу в Telegram — сводка за вчера; /health — за сегодня.
const HMF = path.join(DIR, '_health.json');
const HM = Object.assign({ days: {}, sent: '' }, loadJSON(HMF, {}));
let hmDirty = false;
function hmSave() { if (!hmDirty) return; hmDirty = false;
  const keep = Object.keys(HM.days).sort().slice(-14); for (const d of Object.keys(HM.days)) if (!keep.includes(d)) delete HM.days[d];
  try { writeAtomic(HMF, JSON.stringify(HM)); } catch (e) { console.error('health save: ' + e.message); } }
setInterval(hmSave, 5 * 60e3);
const hmDay = () => { const d = dayKey(); return HM.days[d] || (HM.days[d] = { b: {}, c: {}, e: 0, em: {} }); };
// Отдельный ограниченный журнал. В общие отчёты и мессенджеры не попадает.
const qualityFile=path.join(DIR,'_quality.json');
let qualityRows=loadJSON(qualityFile,[]),qualityDirty=false;
if(!Array.isArray(qualityRows))qualityRows=[];
const qualityEvents=new Set(['open','sample','poor','connected','failed','disconnected','reconnected','overlap','backup','main','peer-request','initial','lost','audio','resumed','ended','reduce','restore','restart','rebuild','stall','timeout']);
function trimQuality(){
 const cutoff=Date.now()-7*86400000;
 const n=qualityRows.length;
 qualityRows=qualityRows.filter(x=>x?.at>cutoff).slice(-3000);
 if(qualityRows.length!==n)qualityDirty=true;
}
function recordQuality(x){
 if(!x||!qualityEvents.has(x.event)||process.env.BOARD_QUALITY==='0')return;
 const y={at:Date.now(),event:x.event};
 const metric=(k,m)=>y[k]=Number.isFinite(x[k])&&x[k]>=0&&x[k]<=m?Math.round(x[k]*10)/10:null;
 if(x.event==='open'){
  for(const k of ['start','prepare','received','draw','ready','paint'])metric(k,3600000);
  metric('bytes',500e6);
 }else{
  for(const k of ['session','peer']){
   if(typeof x[k]!=='string'||!/^[a-f0-9]{16}$/.test(x[k]))return;
   y[k]=x[k]
  }
  y.channel=['main','backup','both','none'].includes(x.channel)?x.channel:null;
  y.route=['direct','turn'].includes(x.route)?x.route:null;
  y.fec=typeof x.fec==='boolean'?x.fec:null;
  for(const k of ['jitter','rtt','lag'])metric(k,60000);
  for(const k of ['loss','concealed'])metric(k,100)
 }
 qualityRows.push(y);qualityDirty=true;
 if(qualityRows.length>3100)trimQuality()
}
// Короткая сводка живёт независимо от кольцевого журнала. Во время звонка
// сервер связывает случайные сеансы по факту одновременного участия.
const reportSessions=new Map(),reportFile=path.join(DIR,'_callReports.json');
const reportDays=loadJSON(reportFile,{}),reportID=v=>typeof v==='string'&&/^[a-f0-9]{16}$/.test(v);
let reportDirty=false;
// После перезапуска участники повторяют hello с тем же случайным сеансом.
// Восстанавливаем только недавние незавершённые связи, без идентификатора доски.
for(const [day,D] of Object.entries(reportDays))for(const [id,c] of Object.entries(D.calls||{})){
 const group={id,day};
 for(const x of Object.values(c.rows))if(!x.end&&x.at>Date.now()-3600000)
  reportSessions.set(x.session,{group,seen:x.at})
}
function joinReport(r,op){
 const key=op.qs;delete op.qs;
 if(process.env.BOARD_QUALITY==='0')return;
 if(!r.call.size||!r.reportGroup)r.reportGroup={id:crypto.randomBytes(8).toString('hex')};
 if(!reportID(key))return;
 const prev=reportSessions.get(key);
 if(prev){
  if(!r.call.size)r.reportGroup=prev.group;
  if(prev.group!==r.reportGroup)return;
  prev.seen=Date.now();return
 }
 if(reportSessions.size<20000)reportSessions.set(key,{group:r.reportGroup,seen:Date.now()})
}
function acceptReport(x){
 const reg=reportSessions.get(x.session);
 if(!reg||!reportID(x.peer)||!Number.isSafeInteger(x.seq)||x.seq<1||x.seq>100000||process.env.BOARD_QUALITY==='0')return;
 const now=Date.now(),g=reg.group;
 if(!g.day)g.day=dayKey(now);
 const D=reportDays[g.day]||(reportDays[g.day]={calls:{},size:0});
 if(!D.calls)return;
 const key=x.session+x.peer,call=D.calls[g.id],prev=call?.rows[key];
 if(prev&&(prev.seq>=x.seq||prev.end)||!prev&&D.size>=5000)return;
 const item={seq:x.seq,at:now,session:x.session,peer:x.peer};
 const choice=(k,options)=>item[k]=options.includes(x[k])?x[k]:null;
 choice('end',['leave','peer','page']);
 choice('browser',['Chrome','Safari','Edge','Firefox','Yandex','Other']);
 choice('device',['iPad','iPhone','Android','Windows','Mac','Other']);
 const metric=(k,max)=>item[k]=Number.isFinite(x[k])&&x[k]>=0&&x[k]<=max?Math.round(x[k]*10)/10:null;
 for(const k of ['duration','connected','first','gap','wait','backTime'])metric(k,86400000);
 for(const k of ['loss','concealed'])metric(k,100);
 for(const k of ['jitter','rtt'])metric(k,60000);
 for(const k of ['breaks','rejoins','failures','timeouts','restarts','stalls','poor','samples','requests','played','recovered','initial','lost','audio','remote','bursts','overlaps'])
  item[k]=Number.isSafeInteger(x[k])&&x[k]>=0&&x[k]<=100000?x[k]:0;
 if(item.duration==null)return;
 if(!prev)D.size++;
 const group=call||(D.calls[g.id]={at:now-item.duration,rows:{}});
 group.rows[key]=item;reg.seen=now;reportDirty=true
}
function callTotals(calls){
 const s={calls:0,ok:0,partial:0,failed:0,unknown:0,clean:0,streams:0,connected:0,firsts:0,first:0,breaks:0,rejoins:0,requests:0,played:0,recovered:0,gap:0,gaps:0};
 for(const c of Object.values(calls)){
  const a=Object.values(c.rows);
  s.calls++;s.streams+=a.length;
  const connected=a.filter(x=>x.connected!=null).length;
  s.connected+=connected;
  if(connected===a.length)s.ok++;
  else if(connected)s.partial++;
  else if(a.every(x=>x.end&&(x.timeouts||x.failures)))s.failed++;
  else s.unknown++;
  if(a.every(x=>x.end&&x.first!=null&&x.samples&&!x.poor&&!x.breaks&&!x.timeouts&&!x.failures&&!x.requests&&!x.stalls&&!x.gap&&!x.overlaps))s.clean++;
  for(const x of a){
   if(x.first!=null){s.firsts++;s.first+=x.first}
   if(x.gap!=null){s.gaps++;s.gap+=x.gap}
   for(const k of ['breaks','rejoins','requests','played','recovered'])s[k]+=x[k]
  }
 }
 return s
}
function trimReports(){
 const now=Date.now(),detail=dayKey(now-6*864e5),old=dayKey(now-29*864e5);
 for(const [k,r] of reportSessions)if(now-r.seen>864e5)reportSessions.delete(k);
 for(const [day,D] of Object.entries(reportDays)){
  if(day<old){delete reportDays[day];reportDirty=true}
  else if(day<detail&&D.calls){reportDays[day]={totals:callTotals(D.calls)};reportDirty=true}
 }
}
function reportView(day){
 trimReports();
 const days=Object.entries(reportDays).map(([day,D])=>({day,...(D.totals||callTotals(D.calls))}));
 const date=dayKey(),selected=typeof day==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(day)&&day<=date&&day>=dayKey(Date.now()-29*864e5)?day:date;
 const items=Object.values(reportDays[selected]?.calls||{}).sort((a,b)=>b.at-a.at);
 return {date,days,selected,total:items.length,items:items.slice(0,200).map(c=>({at:c.at,rows:Object.values(c.rows)}))}
}
const detailStep=300000,detailLife=7*86400000,detailLimit=512*1024;
const detailPath=t=>path.join(DIR,'_audioWindow-'+t+'.jsonl');
const detailBucket=t=>Math.floor(t/detailStep)*detailStep;
const detailPending=new Map();
let detailSweep=0;
function recordDirection(x){
 if(process.env.BOARD_QUALITY==='0'||!reportID(x.session)||!reportID(x.peer))return;
 const reg=reportSessions.get(x.session);
 if(!reg)return;
 const at=Date.now(),bucket=detailBucket(at);
 reg.details??=new Map();
 if(reg.details.size>=64&&!reg.details.has(x.peer)||at-(reg.details.get(x.peer)||0)<4000)return;
 reg.details.set(x.peer,at);
 const y={at,session:x.session,peer:x.peer,channel:['main','backup','both','none'].includes(x.channel)?x.channel:null};
 for(const k of ['queueMs','micMuted','contextPaused','windowMs','sincePacketMs','packetsReceived','loss','jitter','rtt','kbps','bufferMs','extraMs','samples','concealedSamples','concealmentEvents','concealedMs','discarded','removedSamples','insertedSamples','gap','backTime','played','recovered','requests','breaks','rejoins','overlaps','initial','lost','bursts','remote','audio']){
  const v=x[k];
  y[k]=Number.isFinite(v)&&v>=0&&v<=(k==='loss'?100:1e8)?Math.round(v*100)/100:null
 }
 const line=JSON.stringify(y)+'\n',chunk=detailPending.get(bucket)||'';
 if(chunk.length+line.length<=detailLimit)detailPending.set(bucket,chunk+line)
}
function flushDirections(){
 const cutoff=Date.now()-detailLife;
 for(const [t,chunk] of detailPending){
  detailPending.delete(t);
  if(t+detailStep<=cutoff)continue;
  try{
   const file=detailPath(t),size=fs.existsSync(file)?fs.statSync(file).size:0;
   const remaining=detailLimit-size;
   const lines=remaining>0?chunk.slice(0,remaining):'';
   const end=lines.lastIndexOf('\n')+1;
   if(end)fs.appendFileSync(file,lines.slice(0,end),{mode:0o600})
  }catch{}
 }
 try{
  if(detailSweep!==detailBucket(cutoff)){
   for(const name of fs.readdirSync(DIR)){
    const match=/^_audioWindow-(\d+)\.jsonl$/.exec(name);
    if(match&&Number(match[1])+detailStep<=cutoff)fs.unlinkSync(path.join(DIR,name))
   }
   detailSweep=detailBucket(cutoff)
  }
  const file=detailPath(detailSweep);
  if(fs.existsSync(file)){
   const raw=fs.readFileSync(file,'utf8');
   const kept=raw.split('\n').filter(line=>line&&JSON.parse(line).at>cutoff);
   if(kept.length<raw.split('\n').length-1)writeAtomic(file,kept.length?kept.join('\n')+'\n':'')
  }
 }catch{}
}
function readDirections(at){
 const bucket=detailBucket(at),cutoff=Date.now()-detailLife;
 if(!Number.isSafeInteger(at)||bucket+detailStep<=cutoff||bucket>Date.now())return [];
 const file=detailPath(bucket);
 const raw=(fs.existsSync(file)?fs.readFileSync(file,'utf8'):'')+(detailPending.get(bucket)||'');
 return raw.split('\n').flatMap(line=>{
  if(!line)return [];
  try{const item=JSON.parse(line);return item.at>cutoff?[item]:[]}catch{return []}
 })
}
function saveQuality(){
 flushDirections();
 trimReports();
 if(reportDirty)try{writeAtomic(reportFile,JSON.stringify(reportDays));reportDirty=false}catch{}

 trimQuality();
 if(qualityDirty)try{writeAtomic(qualityFile,JSON.stringify(qualityRows));qualityDirty=false}catch{}
}
saveQuality();
setInterval(saveQuality,30000);

const hnum = (v, mx) => { v = +v; return isFinite(v) && v > 0 ? Math.min(v, mx) : 0; };
function hmCall(event,ms) {
  if (!['attempt','connected','initial','lost','audio','remote','resumed','ended'].includes(event)
      || !Number.isSafeInteger(ms) || ms < 0 || ms > 86400000) return;
  const day = hmDay(), a = day.calls || (day.calls = {});
  a[event] = (a[event] || 0) + 1;
  if (event === 'connected') {
    a.wait = (a.wait || 0) + ms;
    a.longest = Math.max(a.longest || 0, ms);
  }
  if (event === 'resumed' || event === 'ended') {
    a.duration = (a.duration || 0) + ms;
    a.maxDuration = Math.max(a.maxDuration || 0, ms);
  }
  hmDirty = true;
}
function callSummary(a) {
  if (!a) return '';
  const {attempt=0,connected=0,initial=0,lost=0,audio=0,remote=0,resumed=0,ended=0} = a;
  const sec = ms => (ms/1000).toFixed(1) + ' с';
  const lines = ['📞 Звонки со стороны репетитора: попыток ' + attempt + ', со связью ' + connected + '.'];
  if (connected) lines.push('От появления собеседника до связи: в среднем ' + sec(a.wait/connected) + ', максимум ' + sec(a.longest) + '.');
  if (initial+lost+audio+remote) lines.push('Запасной звук на устройствах: при подключении ' + initial + ', после разрыва ' + lost + ', при сбое аудио ' + audio + ', по сигналу собеседника ' + remote + '.');
  if (resumed+ended) lines.push('Завершённые интервалы на устройствах: возврат на основной канал ' + resumed + ', выход ' + ended + '. Среднее время ' + sec(a.duration/(resumed+ended)) + ', максимум ' + sec(a.maxDuration) + '.');
  return lines.join('\n');
}
function hmAdd(j) {
  if(j.quality?.event==='direction')return recordDirection(j.quality);
  if(j.quality?.event==="summary")return acceptReport(j.quality);
  if(j.quality)return recordQuality(j.quality);
  if (j.callMetric !== undefined) return hmCall(j.callMetric,j.ms);
  const r = String(j.r || ''), k = j.k === 't' ? 't' : 's', d = String(j.d || '?').replace(/[^\w .\/-]/g, '').slice(0, 40);
  if (!/^[a-z0-9]{4,32}$/.test(r)) return;
  const D = hmDay(), key = r + '|' + k + '|' + d, x = D.b[key] || (D.b[key] = { ld: [], lc: [], en: 0, es: 0, em: 0, ln: 0, lm: 0, lt: 0, rc: 0, st: 0, n: 0 });
  if (Object.keys(D.b).length > 3000 && x.n === 0) { delete D.b[key]; return; }
  x.n++;
  if (hnum(j.ld, 300)) {
    const {waitMs,paintMs}=j;
    const split=[waitMs,paintMs].every(v=>Number.isSafeInteger(v)&&v>=0&&v<=86400000)
      && Math.round(j.ld*1000)===waitMs+paintMs;
    // Сохраняем пару с тем же открытием, включая старые записи без разбивки.
    if (!x.parts) x.parts=Array(x.ld.length).fill(null);
    x.ld.push(split?j.ld:hnum(j.ld,300));
    x.parts.push(split&&j.ld>8?[waitMs,paintMs]:null);
    if (x.ld.length>30) {x.ld.shift();x.parts.shift()}
  }
  if (hnum(j.lc, 300)) { x.lc.push(Math.round(j.lc * 10) / 10); if (x.lc.length > 30) x.lc.shift(); }
  x.en += hnum(j.en, 1e6); x.es += hnum(j.es, 1e6); x.em = Math.max(x.em, hnum(j.em, 6e4));
  x.ln += hnum(j.ln, 1e5); x.lt += hnum(j.lt, 1e7); x.lm = Math.max(x.lm, hnum(j.lm, 6e4));
  x.rc += hnum(j.rc, 1e4); x.st = Math.max(x.st, hnum(j.st, 1e6)); hmDirty = true;
}
function hmLog(j) { // строка из /api/log: сбои звонка и ошибки скриптов — в счётчики дня
  const m = String(j && j.m || ''), r = (String(j && j.p || '').match(/^\/[bs]\/([a-z0-9]{4,32})/) || [])[1] || '?', D = hmDay();
  if (/^call-heal: /.test(m)) {
    const t = /^call-heal: au on/.test(m) ? 'au' : /^call-heal: mic (start|retry)/.test(m) ? 'mic' : /^call-heal: diag (не соедин|долго)/.test(m) ? 'nc'
      : /^call-heal: diag/.test(m) ? null : /^call-heal: кнопка/.test(m) ? 'fix' : /^call-heal: (потери|заплатки|дрожание|нет звука)/.test(m) ? 'bad' : null;
    if (!t) return; const c = D.c[r] || (D.c[r] = {}); c[t] = (c[t] || 0) + 1; hmDirty = true; return; }
  if (/^(sse-nogz|autoAnalog)/.test(m)) return;
  D.e++; const key = m.slice(0, 90); if (D.em[key] || Object.keys(D.em).length < 30) D.em[key] = (D.em[key] || 0) + 1; hmDirty = true;
}
function hmName(r) { const s = index.students.find(x => x.id === r); if (!s) return 'доска ' + r.slice(0, 6);
  const t = s.owner && s.owner !== 'owner' ? byId(s.owner) : null; return s.name + (t ? ' (' + t.name + ')' : ''); }
const hs = v => (Math.round(v * 10) / 10).toString().replace('.', ',') + ' с';
function healthText(day, title) {
  const D = HM.days[day]; if (!D) return '🩺 ' + title + ': данных пока нет (доски ещё не присылали показания).';
  const B = Object.entries(D.b).map(([key, x]) => { const [r, k, d] = key.split('|'); return { r, k, d, x }; });
  const who = b => hmName(b.r) + ' — ' + (b.k === 't' ? 'репетитор' : 'ученик') + ', ' + b.d;
  const L = ['🩺 Здоровье доски ' + title];
  const all = B.flatMap(b => b.x.ld).sort((a, b) => a - b), q = p => all[Math.min(all.length - 1, p < .6 ? Math.floor((all.length - 1) * p) : Math.ceil((all.length - 1) * p))];
  L.push('Открытий доски: ' + all.length + ', устройств: ' + B.length + '.');
  const bad = [];
  if (all.length) L.push('⏱ Доска открывается: обычно за ' + hs(q(.5)) + ', у 9 из 10 — до ' + hs(q(.9)) + '.');
  const slow = B.filter(b => b.x.ld.some(v => v > 8)).sort((a, b) => Math.max(...b.x.ld) - Math.max(...a.x.ld));
  if (slow.length) bad.push('🐢 Долго открывалась (дольше 8 с):\n' + slow.slice(0, 6).map(b => {
    const max=Math.max(...b.x.ld), parts=b.x.parts?.[b.x.ld.lastIndexOf(max)];
    const detail=parts?' (до данных '+parts[0]+' мс, до показа после получения '+parts[1]+' мс)':'';
    return '• '+who(b)+': до '+hs(max)+detail+(b.x.st?', на листе '+b.x.st+' записей':'');
  }).join('\n'));
  const lag = B.filter(b => b.x.en >= 150 && ((b.x.es / b.x.en > .05 && b.x.em > 300) || b.x.em > 1000)).sort((a, b) => b.x.es / b.x.en - a.x.es / a.x.en);
  if (lag.length) bad.push('✏️ Перо или перенос запаздывали:\n' + lag.slice(0, 6).map(b => '• ' + who(b) + ': ' + Math.round(b.x.es * 100 / b.x.en) + '% движений с задержкой, самая долгая ' + hs(b.x.em / 1000) + (b.x.st ? ', на листе ' + b.x.st + ' записей' : '')).join('\n'));
  const fr = B.filter(b => b.x.ln >= 5 || b.x.lm > 3000).sort((a, b) => b.x.lt - a.x.lt);
  if (fr.length) bad.push('🧊 Страница подвисала:\n' + fr.slice(0, 6).map(b => '• ' + who(b) + ': ' + b.x.ln + ' раз, всего ' + hs(b.x.lt / 1000) + ', самое долгое ' + hs(b.x.lm / 1000)).join('\n'));
  const rc = B.filter(b => b.x.rc >= 5).sort((a, b) => b.x.rc - a.x.rc);
  if (rc.length) bad.push('🔌 Часто рвалась связь с доской:\n' + rc.slice(0, 6).map(b => '• ' + who(b) + ': ' + b.x.rc + ' раз').join('\n'));
  if (D.calls) L.push(callSummary(D.calls));
  const C = Object.entries(D.c).filter(([, c]) => (c.au || 0) + (c.nc || 0) + (c.bad || 0) + (c.mic || 0) + (c.fix || 0) > 0);
  if (C.length) bad.push('📞 События звонков на устройствах:\n' + C.slice(0, 8).map(([r, c]) => '• ' + hmName(r) + ': ' + [c.nc && 'долгое подключение или сбой ' + c.nc, c.bad && 'помехи ' + c.bad, c.au && 'звук через доску ' + c.au, c.fix && 'жали ↻ ' + c.fix, c.mic && 'микрофон не включился ' + c.mic].filter(Boolean).join(', ')).join('\n'));
  if (D.e) bad.push('⚠️ Ошибки на страницах: ' + D.e + '\n' + Object.entries(D.em).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([m, n]) => '• ' + n + '× ' + m).join('\n'));
  L.push(bad.length ? '' : '✅ Всё работало гладко: ни медленных открытий, ни задержек пера, ни обрывов.', ...bad);
  return L.join('\n').slice(0, 3900);
}
setInterval(() => { // каждое утро в 9:00 МСК — сводка за вчера владельцу
  const h = new Date(Date.now() + 3 * 3600e3).getUTCHours(), y = dayKey(Date.now() - 864e5);
  if (h < 9 || HM.sent === y || !ownerChats().length || !HM.days[y]) return;
  HM.sent = y; hmDirty = true; hmSave(); const [Y, M, D] = y.split('-');
  ownerChats().forEach(c => tgKb(c, healthText(y, 'за ' + D + '.' + M)));
}, 10 * 60e3);
function tgRows(chat) {
  const row = ownerChats().includes(chat) ? [{ text: TODAYB }, { text: LOADB }] : [{ text: TODAYB }];
  return bookList().length ? [row, [{ text: BOOKSB }]] : [row];
}
function booksMenu(chat) {
  const L = bookList();
  if (!L.length) return tgSay(chat, 'Сборников пока нет.');
  const how = 'Какой сборник прислать?\n\nПотом откройте кабинет → панель сборников → «+ Сборник» и выберите скачанный файл.';
  if (isVk(chat)) { const rows = L.slice(0, 8).map(b => [vkBook(b)]); if (L.length > 1) rows.push([ALLB]); rows.push([BACKB]); return tgRetry(() => vkSay(chat, how, rows), 3); }
  const kb = L.map(b => [{ text: '📘 ' + bookTitle(b.n), callback_data: 'bk:' + bookTag(b) }]);
  if (L.length > 1) kb.push([{ text: ALLB, callback_data: 'bk:all' }]);
  tgRetry(() => tgCall('sendMessage', { chat_id: chat, text: how, reply_markup: { inline_keyboard: kb } }, 12000), 3);
}
function bookUpload(chat, name, buf) {
  return new Promise((ok, bad) => {
    const bd = '----b' + crypto.randomBytes(8).toString('hex');
    const body = Buffer.concat([Buffer.from('--' + bd + '\r\nContent-Disposition: form-data; name="chat_id"\r\n\r\n' + chat + '\r\n--' + bd +
      '\r\nContent-Disposition: form-data; name="document"; filename="' + name.replace(/["\r\n]/g, '') + '"\r\nContent-Type: application/pdf\r\n\r\n'), buf, Buffer.from('\r\n--' + bd + '--\r\n')]);
    const rq = https.request({ host: 'api.telegram.org', path: '/bot' + TG.token + '/sendDocument', method: 'POST', headers: { 'Content-Type': 'multipart/form-data; boundary=' + bd, 'Content-Length': body.length }, timeout: 300000 }, r => {
      let d = ''; r.on('data', c => d += c); r.on('end', () => { try { ok(JSON.parse(d)); } catch (e) { bad(e); } });
    });
    rq.on('timeout', () => rq.destroy(new Error('timeout'))); rq.on('error', bad); rq.end(body);
  });
}
let bookQueue = Promise.resolve(); const bookWait = new Set(); // по одному файлу за раз — большие файлы не копим в памяти
function bookSend(chat, b) {
  const k = chat + '|' + b.n; if (bookWait.has(k)) return; bookWait.add(k); // повторные нажатия, пока файл в пути, не плодят копии
  bookQueue = bookQueue.then(async () => {
    let r = null;
    if (isVk(chat)) {
      try { r = await vkDoc(chat, await fs.promises.readFile(path.join(BOOKD, b.n)), b.n, ''); } catch (e) { console.log('vk: сборник не отправлен', b.n, e.message); }
      if (!r || !r.ok) tgSay(chat, 'Не получилось прислать «' + bookTitle(b.n) + '». Попробуйте ещё раз чуть позже.');
      return;
    }
    let ids = {}; try { ids = JSON.parse(fs.readFileSync(BOOKIDS, 'utf8')); } catch (e) {}
    if (ids[b.key]) { try { r = await tgCall('sendDocument', { chat_id: chat, document: ids[b.key] }, 30000); } catch (e) {} }
    if (!r || !r.ok) {
      try { r = await bookUpload(chat, b.n, await fs.promises.readFile(path.join(BOOKD, b.n))); } catch (e) { r = null; console.log('tg: сборник не отправлен', b.n, e.message); }
      if (r && r.ok && r.result && r.result.document) { ids[b.key] = r.result.document.file_id; try { fs.writeFileSync(BOOKIDS, JSON.stringify(ids)); } catch (e) {} }
    }
    if (!r || !r.ok) tgSay(chat, 'Не получилось прислать «' + bookTitle(b.n) + '». Попробуйте ещё раз чуть позже.');
  }).catch(() => {}).then(() => { bookWait.delete(k); });
}
function tgOnButton(q) { // нажатие кнопки под сообщением
  if (!q || !q.message || !q.message.chat || q.message.chat.type !== 'private') return;
  const chat = q.message.chat.id, d = String(q.data || ''), done = text => tgCall('answerCallbackQuery', { callback_query_id: q.id, text }, 12000).catch(() => {});
  if (!d.startsWith('bk:')) return done('');
  if (!tidOfChat(chat)) return done('Сборники доступны только репетиторам.');
  const L = bookList(), pick = d === 'bk:all' ? L : L.filter(b => 'bk:' + bookTag(b) === d);
  if (!pick.length) return done('Этого сборника уже нет — нажмите «' + BOOKSB + '» ещё раз.');
  done('Отправляю, это может занять минуту…'); pick.forEach(b => bookSend(chat, b));
}
async function loadReport() {
  const os = require('os'), c0 = os.cpus().map(c => c.times); await new Promise(r => setTimeout(r, 1000));
  const c1 = os.cpus().map(c => c.times); let busy = 0, all = 0;
  c1.forEach((t, i) => { const a = c0[i], d = k => t[k] - a[k]; const tot = d('user') + d('nice') + d('sys') + d('idle') + d('irq'); all += tot; busy += tot - d('idle'); });
  const cpu = all ? Math.round(busy / all * 100) : 0, mi = {}; try { fs.readFileSync('/proc/meminfo', 'utf8').split('\n').forEach(l => { const m = l.match(/^(\w+):\s+(\d+)/); if (m) mi[m[1]] = +m[2] * 1024; }); } catch (e) {}
  const tot = os.totalmem(), avail = mi.MemAvailable || os.freemem(), used = tot - avail, mb = v => Math.round(v / 1048576);
  let disk = ''; try { const d = fs.statfsSync(DIR); const T = d.blocks * d.bsize, F = d.bavail * d.bsize; disk = Math.round((T - F) / 1e9 * 10) / 10 + ' из ' + Math.round(T / 1e9) + ' ГБ (' + Math.round((T - F) / T * 100) + '%)'; } catch (e) { disk = 'нет данных'; }
  let people = 0, boards = 0, calls = 0, inCall = 0;
  for (const id in rooms) { const r = rooms[id]; if (r.clients.size) { boards++; people += r.clients.size; } if (r.call.size >= 2) { calls++; inCall += r.call.size; } }
  let peak = ''; try { // за сегодня по журналу замеров (раз в 5 минут)
    const today = new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 10), L = fs.readFileSync('/var/log/board-stats.csv', 'utf8').trim().split('\n').filter(l => l.startsWith(today)).map(l => l.split(';'));
    if (L.length) { const mx = i => Math.max(...L.map(x => +x[i] || 0)); peak = '\n\n📈 Пик за сегодня: процессор ' + mx(1) + '%, подключений ' + mx(6) + ', доска ' + mx(5) + ' МБ памяти'; }
  } catch (e) {}
  const up = s => { s = Math.floor(s); const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60); return (d ? d + ' д ' : '') + (d || h ? h + ' ч ' : '') + m + ' мин'; };
  const la = os.loadavg().map(x => x.toFixed(2)).join(' / '), n = os.cpus().length, lvl = cpu < 50 && used / tot < .8 ? '🟢 всё спокойно' : cpu < 85 && used / tot < .9 ? '🟡 нагрузка заметная' : '🔴 сервер загружен';
  return '📊 Сервер сейчас — ' + lvl + '\n\n' +
    '🧠 Процессор: ' + cpu + '% (' + n + ' ' + (n === 1 ? 'ядро' : n < 5 ? 'ядра' : 'ядер') + ', средняя загрузка ' + la + ')\n' +
    '💾 Память: ' + mb(used) + ' из ' + mb(tot) + ' МБ (' + Math.round(used / tot * 100) + '%), доска занимает ' + mb(process.memoryUsage().rss) + ' МБ\n' +
    '🗄 Диск: ' + disk + '\n\n' +
    '👥 Сейчас на сайте: ' + people + ' ' + (people % 10 === 1 && people % 100 !== 11 ? 'подключение' : [2, 3, 4].includes(people % 10) && ![12, 13, 14].includes(people % 100) ? 'подключения' : 'подключений') + ' на ' + boards + ' досках\n' +
    '📞 Звонков: ' + calls + (calls ? ' (участников ' + inCall + ')' : '') + peak + '\n\n' +
    '⏱ Доска работает без перезапуска ' + up(process.uptime()) + ', сервер — ' + up(os.uptime()) + '\n\n' + liveText();
}
setTimeout(() => { // после обновления — один раз показать новые кнопки
  if (!TG.token) return;
  if (!TG.loadKb && ownerChats().length) { TG.loadKb = 1; saveTG(); ownerChats().forEach(c => tgKb(c, 'Новая кнопка «' + LOADB + '» внизу: нажмите — пришлю, как сейчас нагружен сервер.')); }
  if (!TG.todayKb && ownerChats().length) { TG.todayKb = 1; saveTG(); // кнопку показываем владельцу; другие репетиторы увидят её при следующем подключении бота
    ownerChats().forEach(c => tgKb(c, 'Новая кнопка «' + TODAYB + '» внизу: нажмите — пришлю, сколько сегодня было уроков (с кем и сколько длились) и что с домашками.')); }
  if (!TG.booksKb && bookList().length) { TG.booksKb = 1; saveTG(); // кнопку «Сборники» — всем репетиторам (Telegram и ВК), один раз
    Object.values(TG.tsubs || {}).flat().filter(c => !isVk(c) || VK.token).forEach(c => tgKb(c, 'Новая кнопка «' + BOOKSB + '» внизу: нажмите — пришлю PDF-сборники задач ФИПИ, их можно добавить в кабинет.')); }
}, 20000);
const STICKER_FILE = path.join(DIR, '_stickers.json'), STICKER_MAX = 100, STICKER_BYTES = 5 * 1024 * 1024;
let stickers = loadJSON(STICKER_FILE, {});
const stickerImports = new Set();
function stickerTutor(chat) {
  const linked = Object.keys(TG.tsubs).filter(tid => (TG.tsubs[tid] || []).includes(chat) && byId(tid));
  const preferred = TG.stickerTutor?.[chat];
  return linked.includes(preferred) ? preferred : linked.length === 1 ? linked[0] : null;
}
function tgDownload(file, token, limit) {
  if (!file || !file.file_id || file.file_size > limit) return Promise.reject(Error('file size'));
  return tgCall('getFile', { file_id: file.file_id }, 12000, token).then(r => {
    const name = r && r.ok && r.result && r.result.file_path;
    if (typeof name !== 'string' || name.length > 200 || !/^(?:[\w-]+\/)*[\w-]+\.[a-z0-9]+$/i.test(name)) throw Error('file path');
    return new Promise((resolve, reject) => {
      const req = https.request({ host: 'api.telegram.org', path: '/file/bot' + token + '/' + name, timeout: 12000 }, res => {
        if (res.statusCode !== 200 || Number(res.headers['content-length']) > limit) return req.destroy(Error('file response'));
        const chunks = [];
        let length = 0;
        res.on('data', chunk => {
          length += chunk.length;
          if (length > limit) req.destroy(Error('file size'));
          else chunks.push(chunk);
        });
        res.on('error', reject);
        res.on('end', () => resolve(Buffer.concat(chunks)));
      });
      req.on('timeout', () => req.destroy(Error('file timeout')));
      req.on('error', reject);
      req.end();
    });
  });
}
function stickerExt(bytes) {
  if (bytes.length < 12) return '';
  if (bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'png';
  if (bytes.subarray(0, 3).toString('hex') === 'ffd8ff') return 'jpg';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  if (['GIF87a', 'GIF89a'].includes(bytes.toString('ascii', 0, 6))) return 'gif';
  if (bytes.toString('ascii', 4, 8) === 'ftyp') return 'mp4';
  if (bytes.subarray(0, 4).toString('hex') === '1a45dfa3') return 'webm';
  return '';
}
async function tgImportSticker(chat, file, kind) {
  const tid = stickerTutor(chat), token = TG.token;
  if (!tid) return tgSay(chat, 'Чтобы добавлять стикеры и GIF, откройте бота по ссылке из кабинета репетитора и нажмите «Запустить».');
  const items = Object.hasOwn(stickers, tid) ? stickers[tid] : [];
  const id = crypto.createHash('sha256').update(String(file.file_unique_id || file.file_id)).digest('hex').slice(0, 32);
  if (items.some(x => x.id === id)) return tgSay(chat, 'Уже есть в меню «Стикеры → Из Telegram».');
  if (items.length >= STICKER_MAX) return tgSay(chat, 'В списке уже 100 стикеров и GIF. Удалите один из меню «Стикеры → Из Telegram» и пришлите новый.');
  if (file.file_size > STICKER_BYTES) return tgSay(chat, 'Файл слишком большой. Пришлите стикер или GIF размером до 5 МБ.');
  const thumb = file.thumbnail || file.thumb;
  if (kind === 'tgs' && !thumb) return tgSay(chat, 'У этого стикера нет картинки для импорта. Пришлите его как GIF.');
  if (stickerImports.has(tid) || stickerImports.size >= 8) return tgSay(chat, 'Сейчас идёт загрузка. Пришлите файл ещё раз чуть позже.');
  stickerImports.add(tid);
  try {
    const bytes = await tgDownload(kind === 'tgs' ? thumb : file, token, STICKER_BYTES), ext = stickerExt(bytes);
    const motion = ['gif', 'mp4', 'webm'].includes(ext);
    if (!ext || (kind === 'tgs' && motion)) throw Error('file type');
    let poster = bytes, posterExt = ext;
    if (motion) {
      try { poster = await tgDownload(thumb, token, 512 * 1024); posterExt = stickerExt(poster); } catch (e) { posterExt = ''; }
      if (!['png', 'jpg', 'webp'].includes(posterExt)) {
        posterExt = 'png';
        poster = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
      }
    }
    if (TG.token !== token || stickerTutor(chat) !== tid) return;
    const w = num(file.width || thumb?.width, 1, 4096, 240), h = num(file.height || thumb?.height, 1, 4096, 240);
    const entry = { id, kind, src: mediaStore(poster, posterExt), w, h };
    if (motion) entry.anim = mediaStore(bytes, ext);
    const next = { ...stickers, [tid]: [entry, ...(stickers[tid] || [])] };
    writeAtomic(STICKER_FILE, JSON.stringify(next)); stickers = next;
    return tgSay(chat, kind === 'tgs'
      ? 'Добавил картинку из стикера. Чтобы показать его в движении, пришлите GIF. На доске откройте «Стикеры → Из Telegram».'
      : 'Готово! На доске откройте «Стикеры → Из Telegram» и нажмите на добавленный файл.');
  } catch (e) {
    return tgSay(chat, 'Не удалось добавить файл. Пришлите стикер или GIF до 5 МБ ещё раз.');
  } finally { stickerImports.delete(tid); }
}
function stickerAdmin(req, res, me) {
  const items = Object.hasOwn(stickers, me.id) ? stickers[me.id] : [];
  if (req.method === 'GET') return json(res, { items, link: TG.token ? tgLink(tCode(me.id)) : '', connected: (TG.tsubs[me.id] || []).some(c => !isVk(c) && stickerTutor(c) === me.id) });
  if (req.method === 'POST') return body(req, res, 1024, j => {
    if (typeof j?.id !== 'string' || !/^[a-f0-9]{32}$/.test(j.id)) { res.writeHead(400); return res.end(); }
    const next = { ...stickers, [me.id]: (stickers[me.id] || []).filter(x => x.id !== j.id) };
    try { writeAtomic(STICKER_FILE, JSON.stringify(next)); stickers = next; } catch (e) { res.writeHead(500); return res.end(); }
    return json(res, { ok: true });
  });
  res.writeHead(405); res.end();
}
function tgOnMessage(m) {
  if (!m || !m.chat || m.chat.type !== 'private') return;
  const chat = m.chat.id, text = String(m.text || '').trim(), who = [m.from && m.from.first_name, m.from && m.from.last_name].filter(Boolean).join(' ').slice(0, 60);
  const gif = m.animation || (m.document?.mime_type === 'image/gif' ? m.document : null);
  if (m.sticker || gif) return tgImportSticker(chat, m.sticker || gif, m.sticker ? (m.sticker.is_animated ? 'tgs' : 'sticker') : 'gif').catch(() => {});
  if (text === '/stickers' && tidOfChat(chat)) return tgSay(chat, 'Пришлите сюда стикер или GIF до 5 МБ. На доске откройте «Стикеры → Из Telegram».');
  botMessage(chat, text, who, (text.match(/^\/start(?:\s+(\S+))?/) || [])[1]);
}
// сообщение боту (Telegram или ВК): code — код из ссылки подключения (start= в Telegram, ref= в ВК)
function botMessage(chat, text, who, code) {
  const vk = isVk(chat), st = code ? [0, code] : null, stopT = vk ? /^(\/?stop|стоп|отписаться)$/i : /^\/stop$/;
  if (stopT.test(text)) { tgDrop(chat); return tgSay(chat, 'Готово, больше не буду писать. Подключиться снова можно по ссылке из кабинета.'); }
  if (text === '/health' && ownerChats().includes(chat)) { const [Y, M, D] = dayKey().split('-'); tgKb(chat, healthText(dayKey(), 'за сегодня (' + D + '.' + M + ', пока)')); return; } // только владельцу
  if ((text === LOADB || text === '/load') && ownerChats().includes(chat)) { loadReport().then(t => tgKb(chat, t)).catch(() => {}); return; } // только владельцу
  if (text === TODAYB || text === '/today') { const tid = tidOfChat(chat); if (tid) { tgKb(chat, todayText(tid)); return; } } // уроки и домашки за сегодня — репетитору (владельцу — по всему сайту)
  if ((text === BOOKSB || text === '/books') && tidOfChat(chat)) { booksMenu(chat); return; } // только репетиторам
  if (vk && tidOfChat(chat) && vkBooks(chat, text)) return;
  if (st && st[1]) {
    const c = st[1], s = index.students.find(x => x.id === c.slice(1));
    if ((c[0] === 's' || c[0] === 'p') && s) {
      const L = (TG.subs[s.id] = (TG.subs[s.id] || []).filter(x => x.chat !== chat));
      if (L.length >= 10) L.shift();
      L.push({ chat, who: c[0], name: who }); saveTG();
      return tgSay(chat, c[0] === 's'
        ? 'Готово, ' + s.name + '! Сюда будут приходить домашки, напоминания о сроках и результаты проверки.\nКабинет: ' + TG.site + '/s/' + s.id + '\nОтключить: ' + (vk ? 'напишите «стоп»' : '/stop') + '\nКак мы храним данные: ' + TG.site + '/privacy'
        : 'Готово! Сюда будут приходить новости об уроках и домашках ученика: ' + s.name + '.\nОтключить: ' + (vk ? 'напишите «стоп»' : '/stop') + '\nКак мы храним данные: ' + TG.site + '/privacy');
    }
    const t = [owner(), ...teachersOnly()].find(x => tCode(x.id) === c);
    if (t) {
      const L = (TG.tsubs[t.id] = (TG.tsubs[t.id] || []).filter(x => x !== chat)); L.push(chat);
      if (!vk) (TG.stickerTutor ||= {})[chat] = t.id;
      saveTG();
      const off = '\nОтключить: ' + (vk ? 'напишите «стоп»' : '/stop');
      if (t.id === 'owner') return tgKb(chat, 'Готово, ' + t.name + '! Буду сообщать, когда ученики сдают домашку.\nКнопки внизу: «' + TODAYB + '» — уроки и домашки за сегодня, «' + LOADB + '» — как сейчас нагружен сервер.' + off);
      return tgKb(chat, 'Готово, ' + t.name + '! Буду сообщать, когда ученики сдают домашку.\nКнопка «' + TODAYB + '» внизу — уроки и домашки за сегодня.' + off);
    }
  }
  if (vk && Object.values(TG.subs).some(L => L.some(x => x.chat === chat)) || vk && tidOfChat(chat)) return; // уже подключён и просто пишет — молчим (ответит репетитор, если читает сообщения сообщества)
  tgSay(chat, 'Это бот УчиДоски. Чтобы подключиться, откройте ссылку из кабинета ученика или ту, что прислал преподаватель.');
}
// приём сообщений ВК: Long Poll сообщества
let vkPolling = false;
async function vkPoll() {
  if (vkPolling) return; vkPolling = true;
  let srv = null, newTs = false;
  for (;;) {
    if (!VK.token) { srv = null; await new Promise(r => setTimeout(r, 10000)); continue; }
    try {
      const tok = VK.token;
      if (!srv) { const r = await vkCall('groups.getLongPollServer', { group_id: VK.gid }, 15000); if (!r.response) { await new Promise(x => setTimeout(x, 30000)); continue; } srv = r.response; if (!VK.ts || newTs) VK.ts = srv.ts; newTs = false; }
      const U = new URL(srv.server), q = '?act=a_check&key=' + encodeURIComponent(srv.key) + '&ts=' + encodeURIComponent(VK.ts) + '&wait=25';
      const r = await new Promise((ok, bad) => { const rq = https.request({ host: U.host, path: U.pathname + q, method: 'GET', timeout: 40000 }, rs => { let d = ''; rs.on('data', c => d += c); rs.on('end', () => { try { ok(JSON.parse(d)); } catch (e) { bad(e); } }); }); rq.on('timeout', () => rq.destroy(new Error('timeout'))); rq.on('error', bad); rq.end(); });
      if (tok !== VK.token) { srv = null; continue; }
      if (r.failed) { if (r.failed === 1 && r.ts) VK.ts = r.ts; else { srv = null; newTs = r.failed === 3; } continue; } // 2 — ключ устарел, 3 — нужно начать заново
      VK.ts = r.ts;
      for (const u of r.updates || []) {
        if (u.type !== 'message_new') continue;
        const m = (u.object && u.object.message) || u.object || {};
        if (!m.from_id || m.from_id < 0 || m.peer_id !== m.from_id) continue; // только личные сообщения людей
        const chat = 'vk:' + m.peer_id, text = String(m.text || '').trim();
        let code = m.ref || ''; if (!code && /^[spt][\w-]{8,}$/.test(text)) code = text; // зашёл по ссылке (ref) или прислал код
        if (!code && m.payload) { try { const p = JSON.parse(m.payload); if (p && p.command === 'start') code = ''; } catch (e) {} }
        let who = '';
        if (code) { try { const ur = await vkCall('users.get', { user_ids: m.from_id }, 10000); const x = ur.response && ur.response[0]; if (x) who = (x.first_name + ' ' + x.last_name).slice(0, 60); } catch (e) {} }
        try { botMessage(chat, text, who, code); } catch (e) {}
      }
      saveVK();
    } catch (e) { srv = null; await new Promise(x => setTimeout(x, 5000)); }
  }
}
vkPoll();
let tgPolling = false;
async function tgPoll() {
  if (tgPolling) return; tgPolling = true;
  for (;;) {
    if (!TG.token) { await new Promise(r => setTimeout(r, 10000)); continue; }
    try {
      const tok = TG.token, r = await tgCall('getUpdates', { offset: TG.offset, timeout: 50, allowed_updates: ['message', 'callback_query'] }, 65000);
      if (tok !== TG.token) continue;
      if (!r.ok) { await new Promise(x => setTimeout(x, 15000)); continue; }
      for (const u of r.result) { TG.offset = u.update_id + 1; try { if (u.callback_query) tgOnButton(u.callback_query); else tgOnMessage(u.message); } catch (e) {} }
      if (r.result.length) saveTG();
    } catch (e) { await new Promise(x => setTimeout(x, 5000)); }
  }
}
tgPoll();
const dmy = t => new Date(t).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', timeZone: 'Europe/Moscow' });
setInterval(() => { // напоминание о сроке: накануне (за ~сутки), с 15 до 21 по Москве — ученику и родителям, если не сдана; родителям ещё — если срок прошёл, а домашку не сдали
  const hr = (new Date().getUTCHours() + 3) % 24;
  if (!botOn() || hr < 15 || hr >= 21) return;
  for (const sid in TG.subs) {
    if (!TG.subs[sid].length || !index.students.some(x => x.id === sid)) continue;
    try { hwChange(() => {
    const H = hwOf(sid); let ch = false;
    for (const h of H.list) {
      if (h.st !== 'new' || !h.due || h.rem || h.due - Date.now() > 30 * 3600e3 || h.due < Date.now()) continue;
      h.rem = 1; ch = true; const sn = (index.students.find(x => x.id === sid) || {}).name || 'Ученик';
      tgStudent(sid, w => w === 's' ? '⏰ Напоминание: домашку «' + h.title + '» нужно сдать до ' + dmy(h.due) + '. Если уже решил — не забудь нажать «Сдать на проверку».\n' + TG.site + '/s/' + sid + '?hw=' + h.id
        : '⏰ ' + sn + ': домашку «' + h.title + '» нужно сдать до ' + dmy(h.due) + ' — она ещё не сдана.'); // родителям тоже — накануне срока
    }
    for (const h of H.list) { // срок прошёл, а домашку не сдали — родителям, один раз (только по свежим срокам: за последние 3 дня)
      if (h.st !== 'new' || !h.due || h.late || h.due > Date.now() || Date.now() - h.due > 3 * 864e5) continue;
      h.late = 1; ch = true; const sn = (index.students.find(x => x.id === sid) || {}).name || 'Ученик';
      tgStudent(sid, w => w === 'p' ? '⚠️ ' + sn + ' не сдал(а) вовремя домашку «' + h.title + '» (срок был до ' + dmy(h.due) + ').' : null);
    }
    if (ch) hwSave(sid);
    }); } catch (e) {
      if (!(e instanceof HomeworkStorageError)) throw e;
      hwReport(e);
    }
  }
}, 30 * 60e3);
// ---------- вечерний конспект: PDF досок, которые меняли на уроке ----------
// снимок присылает браузер преподавателя (POST /api/<id>/snap), вечером бот рассылает их ученику и родителям
const SND = path.join(DIR, 'snap'), SNM = path.join(SND, '_meta.json');
try { fs.mkdirSync(SND, { recursive: true }); } catch (e) {}
let SN = {}; try { SN = JSON.parse(fs.readFileSync(SNM, 'utf8')); } catch (e) {}
const saveSN = () => fs.writeFileSync(SNM, JSON.stringify(SN));
const mskDay = t => new Date((t || Date.now()) + 3 * 3600e3).toISOString().slice(0, 10);
function snapPost(req, res, sid) {
  const me = auth(req), s = index.students.find(x => x.id === sid);
  if (!me || !s || s.owner !== me.id) { res.writeHead(403); return res.end(); }
  body(req, res, 25e6, j => {
    const pg = String(j.page || '');
    if (!ID.test(pg) || typeof j.pdf !== 'string' || j.pdf.length > 24e6) { res.writeHead(400); return res.end(); }
    const buf = Buffer.from(j.pdf, 'base64');
    if (buf.slice(0, 5).toString() !== '%PDF-') { res.writeHead(400); return res.end(); }
    fs.mkdirSync(path.join(SND, sid), { recursive: true });
    fs.writeFileSync(path.join(SND, sid, pg + '.pdf'), buf);
    const m = (SN[sid] = SN[sid] || {}), old = m[pg] || {};
    m[pg] = { t: Date.now(), day: mskDay(), title: String(j.title || 'Доска').slice(0, 80), sent: old.day === mskDay() ? old.sent || 0 : 0, manual: old.day === mskDay() ? old.manual : undefined };
    saveSN(); res.writeHead(204); res.end();
  });
}
let snapRunning = false;
async function snapSend() {
  // с 21:00 по Москве; все доски ученика уходят вместе — когда ни одну из них не меняли уже 30 минут
  // (урок 21:00–22:00 на двух досках: обе придут около 22:30). Урок, закончившийся после полуночи, уходит ночью же.
  const hr = (new Date().getUTCHours() + 3) % 24;
  if (snapRunning) return; snapRunning = true;
  try {
    const today = mskDay();
    for (const sid of Object.keys(SN)) {
      const s = index.students.find(x => x.id === sid), m = SN[sid];
      if (!s) { delete SN[sid]; fs.rm(path.join(SND, sid), { recursive: true, force: true }, () => {}); continue; }
      const done = e => e.sent >= e.t || e.manual === e.day; // уже отправлено (в том числе вручную кнопкой «📨 Конспект»)
      const due = Object.keys(m).filter(pg => !done(m[pg]));
      for (const pg of Object.keys(m)) if (m[pg].day !== today && done(m[pg])) { delete m[pg]; fs.unlink(path.join(SND, sid, pg + '.pdf'), () => {}); } // вчерашнее отправленное — убираем
      if (!due.length) { if (!Object.keys(m).length) delete SN[sid]; continue; }
      const last = Math.max(...due.map(pg => m[pg].t)), old = due.some(pg => m[pg].day !== today);
      if (Date.now() - last < 30 * 60e3 || (hr < 21 && !old)) continue;
      const L = botOn() && !(TG.noAuto || {})[s.owner] ? subsOf(sid) : [];
      const rr = room(sid);
      for (const pg of due.sort((a, b) => m[a].t - m[b].t)) {
        const e = m[pg]; let buf = null; try { buf = fs.readFileSync(path.join(SND, sid, pg + '.pdf')); } catch (er) {}
        // доска, подготовленная заранее (только вставленные задачи, ничего не написано) — конспект не шлём
        if (rr && !Object.keys(rr.s.strokes[pg] || {}).some(id => !/^h[0-9a-f]+t$/.test(id))) { e.sent = Date.now(); continue; }
        let miss = 0; e.got = e.got || []; e.tries = (e.tries || 0) + 1;
        if (buf) for (const x of L) {
          if (e.got.includes(x.chat)) continue;
          const cap = (x.who === 'p' ? '📝 ' + s.name + ' — конспект урока ' : '📝 Конспект урока ') + dmy(e.t) + ': «' + e.title + '»';
          const r = await tgRetry(() => tgDoc(x.chat, buf, (s.name + ' — ' + e.title + '.pdf').replace(/[\\/:*?"<>|]/g, '_'), cap), 3);
          if (r) e.got.push(x.chat); else miss++;
        }
        if (!miss || e.tries >= 12) e.sent = Date.now(); // не дошло — попробуем снова через 10 минут (но не больше 2 часов)
      }
    }
    saveSN();
  } finally { snapRunning = false; }
}
setInterval(() => { snapSend().catch(() => {}); }, 10 * 60e3);
function tgAdmin(req, res, u, me) { // /api/admin/tg…
  const isOwner = me.id === 'owner', own = id => index.students.find(x => x.id === id && x.owner === me.id);
  if (req.headers.host) { const s = siteOf(req); if (TG.site !== s && botOn()) { TG.site = s; saveTG(); } }
  if (req.method === 'GET' && u.pathname === '/api/admin/tg') return json(res, { on: !!TG.token, bot: TG.bot, owner: isOwner, me: (TG.tsubs[me.id] || []).length, link: tgLink(tCode(me.id)), auto: !(TG.noAuto || {})[me.id],
    vk: { on: !!VK.token, name: VK.name, screen: VK.screen, link: vkLink(tCode(me.id)), me: (TG.tsubs[me.id] || []).filter(isVk).length } });
  if (req.method === 'GET' && u.pathname === '/api/admin/tg-student') {
    const sid = String(u.searchParams.get('s') || ''); if (!own(sid)) { res.writeHead(404); return res.end(); }
    return json(res, { on: botOn(), tg: !!TG.token, group: isGroup(sid), s: tgLink('s' + sid), p: tgLink('p' + sid), vs: vkLink('s' + sid), vp: vkLink('p' + sid), subs: subsOf(sid).map(x => ({ who: x.who, name: x.name, vk: isVk(x.chat) })) });
  }
  if (req.method === 'POST' && u.pathname === '/api/admin/tg') return body(req, res, 30e6, j => tgPost(req, res, j, me, isOwner, own).catch(() => { try { res.writeHead(500); res.end(); } catch (e) {} }));
  res.writeHead(404); res.end();
}
async function tgPost(req, res, j, me, isOwner, own) {
    if (j.t === 'token') {
      if (!isOwner) { res.writeHead(403); return res.end(); }
      const tok = String(j.token || '').trim();
      if (!tok) { TG.token = ''; TG.bot = ''; saveTG(); return json(res, { ok: true }); }
      if (!/^\d+:[\w-]{30,}$/.test(tok)) return json(res, { error: 'Это не похоже на токен бота. Скопируйте его из сообщения @BotFather целиком.' });
      let r = null; try { r = await tgCall('getMe', {}, 15000, tok); } catch (e) {}
      if (!r || !r.ok) return json(res, { error: 'Telegram не принял этот токен. Проверьте, что скопировали его полностью.' });
      TG.token = tok; TG.bot = r.result.username; TG.offset = 0; TG.site = siteOf(req); saveTG();
      return json(res, { ok: true, bot: TG.bot });
    }
    if (j.t === 'vk-token') { // ключ доступа сообщества ВК — только владелец
      if (!isOwner) { res.writeHead(403); return res.end(); }
      const tok = String(j.token || '').trim();
      if (!tok) { VK.token = ''; saveVK(); return json(res, { ok: true }); }
      if (!/^vk1\.a\.[\w-]{20,}$|^[0-9a-f]{60,100}$/i.test(tok)) return json(res, { error: 'Это не похоже на ключ доступа сообщества. Скопируйте его целиком (обычно начинается с vk1.a.).' });
      let r = null; try { r = await vkCall('groups.getById', {}, 15000, tok); } catch (e) {}
      const g = r && r.response && (r.response.groups || r.response)[0];
      if (!g || !g.id) return json(res, { error: 'ВКонтакте не принял этот ключ' + (r && r.error ? ': ' + String(r.error.error_msg).replace(/\.$/, '') : '') + '. Проверьте, что это ключ сообщества, а не ваш личный.' });
      // включаем Long Poll с событием «новое сообщение» (если ключ без права «управление» — попросим включить вручную)
      let lp = null; try { lp = await vkCall('groups.setLongPollSettings', { group_id: g.id, enabled: 1, api_version: VKV, message_new: 1 }, 15000, tok); } catch (e) {}
      let ms = null; try { ms = await vkCall('groups.getLongPollServer', { group_id: g.id }, 15000, tok); } catch (e) {}
      if (!ms || !ms.response) return json(res, { error: 'Ключ принят, но ВК не даёт получать сообщения. В сообществе: Управление → Работа с API → Long Poll API: включите «Long Poll API» (версия ' + VKV + '), на вкладке «Типы событий» отметьте «Входящее сообщение». И проверьте, что у ключа есть право «сообщения сообщества».' });
      VK = { token: tok, gid: g.id, screen: g.screen_name || 'club' + g.id, name: g.name || '', ts: '' }; TG.site = siteOf(req); saveVK(); saveTG();
      return json(res, { ok: true, name: VK.name, screen: VK.screen, lpWarn: !(lp && lp.response) });
    }
    if (j.t === 'auto') { TG.noAuto = TG.noAuto || {}; if (j.on) delete TG.noAuto[me.id]; else TG.noAuto[me.id] = true; saveTG(); return json(res, { ok: true }); }
    if (j.t === 'send') { // конспект урока
      const s = own(String(j.s || '')); if (!s) { res.writeHead(404); return res.end(); }
      if (!botOn()) return json(res, { error: 'Бот (Telegram или ВК) не подключён' });
      const L = subsOf(s.id); if (!L.length) return json(res, { error: isGroup(s.id) ? 'Никто из группы ещё не подключил Telegram' : 'Ни ученик, ни родители ещё не подключили Telegram' });
      const text = String(j.text || '').trim().slice(0, 3500);
      let pdf = null; if (typeof j.pdf === 'string' && j.pdf.length < 28e6) pdf = Buffer.from(j.pdf, 'base64');
      const fname = String(j.fname || 'Конспект.pdf').replace(/[\\/:*?"<>|\r\n]/g, '_').slice(0, 100);
      let n = 0;
      for (const x of L) {
        try {
          if (text) { const r = await tgRetry(() => isVk(x.chat) ? vkSay(x.chat, text) : tgCall('sendMessage', { chat_id: x.chat, text, disable_web_page_preview: true }, 12000)); if (!r) { tgSay(x.chat, text); } }
          if (pdf) { const r = await tgRetry(() => tgDoc(x.chat, pdf, fname, '')); if (r && r.ok) n++; } else n++;
        } catch (e) {}
      }
      if (n && pdf && ID.test(String(j.page || ''))) { // эту доску уже отправили вручную — вечером повторно не шлём
        const m = (SN[s.id] = SN[s.id] || {}), pg = String(j.page), today = mskDay();
        m[pg] = Object.assign(m[pg] && m[pg].day === today ? m[pg] : { t: 0, day: today, title: 'Доска', sent: 0 }, { manual: today }); saveSN();
      }
      return json(res, n ? { sent: n } : { error: 'Не получилось отправить. Попробуйте ещё раз.' });
    }
    res.writeHead(400); res.end();
}
function hwTeacher(req, res, u, me) { // /api/admin/hw…
  const own = id => index.students.find(x => x.id === id && x.owner === me.id);
  if (req.method === 'GET' && u.pathname === '/api/admin/hw-pending') {
    const o = {}; index.students.filter(s => s.owner === me.id).forEach(s => { const n = s.type === 'group' ? membersOf(s.id).reduce((a, m) => a + hwPending(m), 0) : hwPending(s.id); if (n) o[s.id] = n; });
    return json(res, o);
  }
  if (req.method === 'GET' && u.pathname === '/api/admin/hw-rep') {
    const sid = String(u.searchParams.get('s') || '');
    if (!own(sid)) { res.writeHead(404); return res.end(); }
    const H = hwOf(sid);
    return json(res, { on: repOn(me.id), due: repDue(H).map(x => ({ id: x.id, img: x.img, text: x.text, num: x.num, ans: x.ans, n: x.n || 1, at: x.at })), left: (H.mis || []).length, fixed: H.fixed || 0 });
  }
  if (req.method === 'POST' && u.pathname === '/api/admin/hw-rep') return body(req, res, 1e4, j => {
    if (j.on) delete REPOFF[me.id]; else REPOFF[me.id] = 1;
    fs.writeFileSync(REPF, JSON.stringify(REPOFF)); json(res, { on: repOn(me.id) });
  });
  // какие задачи сборников уже отправлены ученику (B — на доску, H — в домашку): плюсики в сборнике помнят это на любом устройстве
  if (u.pathname === '/api/admin/tk') {
    if (req.method === 'GET') { const sid = String(u.searchParams.get('s') || ''); if (!own(sid)) { res.writeHead(404); return res.end(); } const T = hwOf(sid).tk || {}; return json(res, { B: T.B || [], H: T.H || [] }); }
    if (req.method === 'POST') return hwBody(req, res, 2e5, j => {
      const sid = String(j.s || ''); if (!own(sid)) return json(res, { error: 'Нет ученика' });
      const H = hwOf(sid), T = H.tk = H.tk || {}; let ch = false;
      for (const k of ['B', 'H']) { const L = T[k] = T[k] || []; for (const x of (Array.isArray(j[k]) ? j[k] : []).slice(0, 2000)) { const v = String(x).slice(0, 200); if (v && !L.includes(v)) { L.push(v); ch = true; } } if (L.length > 3000) T[k] = L.slice(-3000); }
      if (ch) hwSave(sid); json(res, { ok: 1 });
    });
  }
  if (req.method === 'GET' && u.pathname === '/api/admin/hw-draft') { // черновик домашки (собирается во время урока, отправляется позже)
    const sid = String(u.searchParams.get('s') || '');
    if (!own(sid)) { res.writeHead(404); return res.end(); }
    return json(res, hwOf(sid).draft || null);
  }
  if (req.method === 'GET' && u.pathname === '/api/admin/hw') {
    const sid = String(u.searchParams.get('s') || '');
    if (!own(sid)) { res.writeHead(404); return res.end(); }
    if (u.searchParams.has('review')) {
      res.setHeader('Cache-Control','private, no-store');
      const h=hwOf(sid).list.find(x=>x.id===u.searchParams.get('review'));
      if(!h)return json(res,[]);
      const result=[];
      for(const t of h.tasks){
        if(!HNAME.test(t.img))continue;
        const file=path.join(HWD,sid,t.img+'.review');
        try {
          const src='data:image/png;base64,'+fs.readFileSync(file).toString('base64');
          result.push({task:t.id,src});
        } catch(e){if(e.code!=='ENOENT')throw new HomeworkStorageError(sid,'прочитать ответ',e);}
      }
      return json(res,result);
    }
    if (u.searchParams.get('boards') === '1') return json(res, room(sid)?.s.pages.map(({ id, title }) => ({ id, title })) || []);
    return json(res, hwOf(sid).list);
  }
  if (req.method === 'POST' && u.pathname === '/api/admin/hw') return hwBody(req, res, 60e6, j => {
    const sid = String(j.s || ''); if (!own(sid)) { res.writeHead(404); return res.end(); }
    const H = hwOf(sid), h = H.list.find(x => x.id === j.id);
    if (j.t === 'draft' || j.t === 'draft-del') { // сохранить / удалить черновик; картинки уже сохранённых задач не пересылаются заново
      const old = H.draft || { tasks: [] }, keep = new Set();
      if (j.t === 'draft-del') { old.tasks.forEach(t => { hwRm(sid, t.img); hwRm(sid, t.sol); }); H.draft = null; hwSave(sid); return json(res, null); }
      if (!Array.isArray(j.tasks) || j.tasks.length > 40) return json(res, { error: 'Не больше 40 задач' });
      const mine = new Set(old.tasks.map(t => t.img).concat(old.tasks.map(t => t.sol)).filter(Boolean)), tasks = [];
      for (const t of j.tasks) {
        let img = null, sol = null;
        if (t.imgName && mine.has(t.imgName)) img = t.imgName; else if (t.img) { img = hwImg(sid, t.img, 880000); reviewImage(sid,img,t.preview); }
        if (t.solName && mine.has(t.solName)) sol = t.solName; else if (t.sol) sol = hwImg(sid, t.sol, 1500000); // решение из PDF — видит только репетитор
        if (img) keep.add(img); if (sol) keep.add(sol);
        tasks.push({ img, sol, ...(sol && t.answerOnly ? { answerOnly: true } : {}), w: num(t.w, 1, 1e5, 1000), h: num(t.h, 1, 1e5, 600), text: String(t.text || '').slice(0, 2000), num: Math.round(num(t.num, 0, 28, 0)), ans: String(t.ans || '').trim().slice(0, 80), auto: !!t.auto, key: String(t.key || '').slice(0, 200) });
      }
      old.tasks.forEach(t => { if (t.img && !keep.has(t.img)) hwRm(sid, t.img); if (t.sol && !keep.has(t.sol)) hwRm(sid, t.sol); });
      H.draft = { title: String(j.title || '').slice(0, 80), due: String(j.due || '').slice(0, 10), tasks, at: Date.now() };
      hwSave(sid); return json(res, H.draft);
    }
    if (j.t === 'add') {
      if (!Array.isArray(j.tasks) || !j.tasks.length || j.tasks.length > 40) return json(res, { error: 'Добавьте от 1 до 40 задач' });
      if (H.list.length >= 300) return json(res, { error: 'Слишком много домашек у ученика: удалите старые' });
      const members = isGroup(sid) ? membersOf(sid) : null;
      if (members && !members.length) return json(res, { error: 'В группе пока нет учеников — добавьте их кнопкой «Участники»' });
      if (members) members.forEach(hwOf); // проверяем читаемость до изменения любого ученика и черновика
      const tasks = [];
      for (const t of j.tasks) {
        const dimg = t.imgName && H.draft && H.draft.tasks.some(x => x.img === t.imgName) ? t.imgName : null;
        const text = String(t.text || '').trim().slice(0, 2000), img = dimg || (t.img ? hwImg(sid, t.img, 880000) : null);
        if (!img && !text) continue;
        if(!dimg)reviewImage(sid,img,t.preview);
        const sol = t.solName && H.draft && H.draft.tasks.some(x => x.sol === t.solName) ? t.solName : (t.sol ? hwImg(sid, t.sol, 1500000) : null);
        const nt = { id: crypto.randomBytes(4).toString('hex'), img, w: num(t.w, 1, 1e5, 1000), h: num(t.h, 1, 1e5, 600), text, num: Math.round(num(t.num, 0, 28, 0)), ans: String(t.ans || '').trim().slice(0, 80) };
        if (sol) { nt.sol = sol; if (t.answerOnly) nt.answerOnly = true; } // решение для проверки — ученику не отдаётся (hwPublic)
        tasks.push(nt);
      }
      if (!tasks.length) return json(res, { error: 'В задачах нет ни картинки, ни текста' });
      if (H.draft) { const used = new Set(tasks.map(t => t.img).concat(tasks.map(t => t.sol))); H.draft.tasks.forEach(t => { if (t.img && !used.has(t.img)) hwRm(sid, t.img); if (t.sol && !used.has(t.sol)) hwRm(sid, t.sol); }); H.draft = null; } // черновик отправлен
      const due0 = Number.isFinite(+j.due) && +j.due > 0 ? +j.due : null, title0 = String(j.title || '').trim().slice(0, 80) || 'Домашка';
      if (members) { // домашка группе: каждому участнику своя копия (свои ответы, проверка, прогресс, уведомления)
        const dd = due0 ? ', сдать до ' + dmy(due0) : '';
        for (const m of members) {
          const M = hwOf(m); if (M.list.length >= 300) continue;
          const mt = tasks.map(t => Object.assign({}, t, { id: crypto.randomBytes(4).toString('hex'), img: t.img ? hwCopyTo(sid, t.img, m) : null }, t.sol ? { sol: hwCopyTo(sid, t.sol, m) } : {}));
          const mh = { id: crypto.randomBytes(5).toString('hex'), title: title0, due: due0, created: Date.now(), tasks: mt, st: 'new', answers: {}, auto: {}, marks: {}, photos: [], board: null, comment: '', group: sid };
          M.list.unshift(mh); hwSave(m);
          const mn = nameOf(m);
          tgStudent(m, w => w === 's' ? '📚 Новая домашка от ' + me.name + ': «' + mh.title + '» (' + mt.length + ' зад.' + dd + ').\nОткрыть: ' + TG.site + '/s/' + m + '?hw=' + mh.id
            : '📚 ' + mn + ': задана домашка «' + mh.title + '»' + dd + '.');
        }
        tasks.forEach(t => { hwRm(sid, t.img); hwRm(sid, t.sol); }); hwSave(sid);
        return json(res, { group: true, sent: members.length });
      }
      const nid = crypto.randomBytes(5).toString('hex'), want = Array.isArray(j.rep) && repOn(me.id) ? j.rep.map(String) : [];
      for (const x of repDue(H)) if (want.includes(x.id)) { // задачи на повторение — в конец домашки
        tasks.push({ id: crypto.randomBytes(4).toString('hex'), img: x.img ? hwCopy(sid, x.img) : null, w: x.w, h: x.h, text: x.text, num: x.num, ans: x.ans, rep: x.id });
        x.out = nid;
      }
      const due = Number.isFinite(+j.due) && +j.due > 0 ? +j.due : null;
      const nh = { id: nid, title: String(j.title || '').trim().slice(0, 80) || 'Домашка', due, created: Date.now(), tasks, st: 'new', answers: {}, auto: {}, marks: {}, photos: [], board: null, comment: '' };
      H.list.unshift(nh);
      const sn = own(sid).name, dd = due ? ', сдать до ' + dmy(due) : '';
      tgStudent(sid, w => w === 's' ? '📚 Новая домашка от ' + me.name + ': «' + nh.title + '» (' + tasks.length + ' зад.' + dd + ').\nОткрыть: ' + TG.site + '/s/' + sid + '?hw=' + nh.id
        : '📚 ' + sn + ': задана домашка «' + nh.title + '»' + dd + '.');
    } else if (!h) return json(res, { error: 'Домашка не найдена' });
    else if (j.t === 'review-board') return json(res, hwReviewBoard(sid, h, j));
    else if (['review-draft','check','return'].includes(j.t) &&
      (j.t === 'review-draft' || j.reviewVersion !== undefined) && j.reviewVersion !== (h.reviewVersion || 0))
      return json(res, { error: 'Проверка уже изменилась. Откройте домашку заново.' });
    else if (j.t === 'review-draft') {
      // Черновик учителя не влияет на hwPublic, статистику, повторы и уведомления.
      const marks = {}, scores = {};
      for (const t of h.tasks) {
        const v = (j.marks || {})[t.id], pair = (j.scores || {})[t.id];
        if (v === 0 || v === 1) marks[t.id] = v;
        if (!t.ans && Array.isArray(pair) && pair.length === 2)
          scores[t.id] = pair.map(x => String(x).slice(0, 24));
      }
      h.reviewDraft = { marks, scores, comment: String(j.comment || '').slice(0, 2000) };
      if (typeof j.requestId === 'string') h.reviewDraft.requestId = j.requestId.slice(0, 64);
      h.reviewVersion = (h.reviewVersion || 0) + 1;
      hwSave(sid);
      return json(res, { reviewVersion: h.reviewVersion });
    }
    else if (j.t === 'check') {
      h.marks = {}; h.pts = {}; h.max = {};
      for (const t of h.tasks) {
        const mx = Math.round(+(j.max || {})[t.id]), p = Math.round(+(j.pts || {})[t.id]);
        if (mx >= 1 && mx <= 20 && p >= 0 && p <= mx) { h.max[t.id] = mx; h.pts[t.id] = p; h.marks[t.id] = p >= mx ? 1 : 0; continue; } // баллы: полный балл = «верно», неполный — в работу над ошибками
        const v = (j.marks || {})[t.id]; if (v === 0 || v === 1) h.marks[t.id] = v;
      }
      h.comment = String(j.comment || '').slice(0, 2000); h.st = 'checked'; h.checkedAt = Date.now();
      repCheck(sid, H, h);
      const sc = hwScore(h).txt, sn = own(sid).name;
      tgStudent(sid, w => w === 's' ? '✔️ Домашка «' + h.title + '» проверена' + sc + '.' + (h.comment ? '\n💬 ' + h.comment : '') + '\n' + TG.site + '/s/' + sid + '?hw=' + h.id
        : '✔️ ' + sn + ': домашка «' + h.title + '» проверена' + sc + '.' + (h.comment ? '\n💬 ' + h.comment : ''));
    } else if (j.t === 'return') {
      h.st = 'new'; h.comment = String(j.comment || h.comment || '').slice(0, 2000);
      if (j.due !== undefined) { const d = +j.due; h.due = Number.isFinite(d) && d > 0 ? d : null; h.rem = 0; h.late = 0; }
      const sn = own(sid).name, dd = h.due ? ' Сдать до ' + dmy(h.due) + '.' : '';
      tgStudent(sid, w => w === 's' ? '↩️ Домашку «' + h.title + '» вернули на доработку.' + dd + (h.comment ? '\n💬 ' + h.comment : '') + '\nИсправь и сдай снова: ' + TG.site + '/s/' + sid + '?hw=' + h.id
        : '↩️ ' + sn + ': домашку «' + h.title + '» вернули на доработку.' + dd + (h.comment ? '\n💬 ' + h.comment : ''));
    } else if (j.t === 'due') { // перенести срок сдачи
      const d = +j.due; h.due = Number.isFinite(d) && d > 0 ? d : null; h.rem = 0; h.late = 0;
      if (h.st === 'new') tgStudent(sid, w => w === 's' ? '📅 Срок домашки «' + h.title + '» ' + (h.due ? 'перенесён: сдать до ' + dmy(h.due) + '.' : 'снят: сдай, когда будет готово.') + '\n' + TG.site + '/s/' + sid + '?hw=' + h.id : null);
    }
    else if (j.t === 'photo-set') { // репетитор повернул фото ученика / сделал на нём пометки — сохраняем вместо прежнего
      const i = h.photos.indexOf(String(j.name)); if (i < 0) return json(res, { error: 'Фото не найдено' });
      const n = hwImg(sid, j.src, 3e6); if (!n) return json(res, { error: 'Фото не сохранилось' });
      hwRm(sid, h.photos[i]); h.photos[i] = n;
    }
    else if (j.t === 'del') {
      h.tasks.forEach(t => { hwRm(sid, t.img); hwRm(sid, t.sol); }); h.photos.forEach(p => hwRm(sid, p));
      (H.mis || []).forEach(x => { if (x.out === h.id) x.out = null; }); // задача на повторение вернётся в следующую домашку
      H.list = H.list.filter(x => x !== h);
    } else { res.writeHead(400); return res.end(); }
    if (j.t === 'check' || j.t === 'return') {
      delete h.reviewDraft;
      h.reviewVersion = (h.reviewVersion || 0) + 1;
    }
    hwSave(sid); json(res, H.list);
  });
  res.writeHead(404); res.end();
}
function hwStudent(req, res, sid) { // /api/<id>/hw — открывается по ссылке ученика
  const s = index.students.find(x => x.id === sid);
  if (!s || s.type === 'group') { res.writeHead(404); return res.end(); }
  const out = H => {
    const r = room(sid), t = byId(s.owner);
    json(res, { student: s.id, groupTag: groupTag(s), name: s.name, teacher: t ? t.name : '', next: schOcc(s.owner, dayKey(), 14, [sid, ...groupsOf(sid).map(g => g.id)]).slice(0, 6).map(x => ({ date: x.date, tm: x.tm, dur: x.dur, g: x.sid !== sid ? (index.students.find(g => g.id === x.sid) || {}).name : '' })), groups: groupsOf(sid).map(g => ({ id: g.id, name: g.name })), trn: s.trn && s.trn.on ? trExam(s) : null, rep: { fixed: H.fixed || 0, left: (H.mis || []).length }, list: H.list.map(hwPublic), pages: r ? r.s.pages.map(p => ({ id: p.id, title: p.title })) : [], tg: botOn() ? { s: tgLink('s' + sid), p: tgLink('p' + sid), vs: vkLink('s' + sid), vp: vkLink('p' + sid), on: (TG.subs[sid] || []).some(x => x.who === 's' && !isVk(x.chat)), von: (TG.subs[sid] || []).some(x => x.who === 's' && isVk(x.chat)) } : null });
  };
  if (req.method === 'GET') return out(hwOf(sid));
  if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
  hwBody(req, res, 3e6, j => {
    const H = hwOf(sid);
    const h = H.list.find(x => x.id === j.id);
    if (!h) return json(res, { error: 'Домашка не найдена' });
    if (j.t === 'board' && boardLocked(req, s)) return json(res, { error: 'Доска доступна только для просмотра' });
    if (j.t === 'board') { h.board = hwBoard(sid, h); hwSave(sid); return out(H); }
    if (h.st !== 'new') return json(res, { error: 'Домашка уже сдана' });
    if (j.t === 'answers') {
      h.answers = {}; for (const t of h.tasks) { const a = String((j.answers || {})[t.id] || '').slice(0, 80); if (a) h.answers[t.id] = a; }
    } else if (j.t === 'photo') {
      if (h.photos.length >= 12) return json(res, { error: 'Не больше 12 фото к одной домашке' });
      const n = hwImg(sid, j.src, 2.5e6); if (!n) return json(res, { error: 'Фото не подошло' });
      h.photos.push(n);
    } else if (j.t === 'photo-del') {
      if (h.photos.includes(j.name)) { hwRm(sid, j.name); h.photos = h.photos.filter(p => p !== j.name); }
    } else if (j.t === 'submit') {
      // без решения сдать нельзя: нужно фото тетради или своё решение на доске домашки
      let work = h.photos.length > 0;
      const rr = h.board && room(sid);
      if (!work && rr) work = Object.keys(rr.s.strokes[h.board] || {}).some(id => !/^h[0-9a-f]+t$/.test(id)) || Object.keys(rr.s.images[h.board] || {}).some(id => !/^h[0-9a-f]+i$/.test(id));
      if (!work) return json(res, { error: h.board ? 'На доске с домашкой пока нет решения. Решите задачи на доске или прикрепите фото тетради.' : 'Прикрепите фото решения из тетради или решите задачи на доске — без решения домашку сдать нельзя.' });
      h.auto = {}; for (const t of h.tasks) if (t.ans) h.auto[t.id] = right(t.ans, h.answers[t.id]) ? 1 : 0;
      delete h.reviewDraft;
      h.reviewVersion = (h.reviewVersion || 0) + 1;
      h.st = 'sent'; h.sentAt = Date.now();
      const okA = Object.values(h.auto).filter(Boolean).length, nA = Object.keys(h.auto).length;
      tgTeacher(s.owner, '📥 ' + s.name + ' сдал(а) домашку «' + h.title + '»' + (nA ? ' (автопроверка: ' + okA + ' из ' + nA + ')' : '') + '.\nПроверить: ' + TG.site + '/t');
      tgStudent(sid, w => w === 'p' ? '📥 ' + s.name + ' сдал(а) домашку «' + h.title + '».' : null);
    } else { res.writeHead(400); return res.end(); }
    hwSave(sid); out(H);
  });
}

// ---------- тренажёр: ученик сам решает случайные задачи тестовой части (ЕГЭ/ОГЭ) ----------
// Задачи и ответы преподаватель выгружает из своих сборников в кабинете («🎯 В тренажёр»): trainer/<сборник>/tasks.json + картинки.
// Ответы ученику не отдаём никогда — проверка только здесь. Цель по номеру — 10 верных подряд.
// Ошибка: вторая попытка; вторая неверная — задача в «Работу над ошибками», закрыть её можно, решив аналог (та же группа g).
const TRD = path.join(DIR, 'trainer'), TRST = path.join(TRD, 'st'), TRSF = path.join(TRD, '_src.json'), TR_GOAL = 10;
const TR_BOARD = 'trainer', TR_IMAGE = /^\/trnimg\/([a-f0-9]{10})\/(t[a-z0-9]{1,8}\.(jpg|png|webp))$/;
try { fs.mkdirSync(TRST, { recursive: true }); } catch (e) {}
let TRS = { list: [] }; try { TRS = JSON.parse(fs.readFileSync(TRSF, 'utf8')); } catch (e) {}
const trSrcSave = () => fs.writeFileSync(TRSF, JSON.stringify(TRS));
const TRT = {}; // задачи сборников в памяти: id → [{k, n, g, a, f}]
function trTasks(id) {
  if (!TRT[id]) { try { TRT[id] = JSON.parse(fs.readFileSync(path.join(TRD, id, 'tasks.json'), 'utf8')); } catch (e) { TRT[id] = []; } }
  return TRT[id];
}
const TRC = {};
function trOf(sid) {
  if (!TRC[sid]) { try { TRC[sid] = JSON.parse(fs.readFileSync(path.join(TRST, sid + '.json'), 'utf8')); } catch (e) { TRC[sid] = {}; } }
  const P = TRC[sid]; P.nums = P.nums || {}; P.errs = P.errs || []; P.cur = P.cur || {}; P.fixed = P.fixed || 0;
  return P;
}
function trSave(sid) {
  TRC[sid].revision = crypto.randomBytes(8).toString('hex');
  fs.writeFileSync(path.join(TRST, sid + '.json'), JSON.stringify(TRC[sid]));
}
// темы номеров (как в сборниках) — ученику подписываем, про что номер
const TR_TOP = {
  ege: { 1: 'Планиметрия', 2: 'Векторы', 3: 'Стереометрия', 4: 'Начала теории вероятностей', 5: 'Вероятности сложных событий', 6: 'Простейшие уравнения', 7: 'Вычисления и преобразования', 8: 'Производная', 9: 'Задачи с прикладным содержанием', 10: 'Текстовые задачи', 11: 'Графики функций', 12: 'Наибольшее и наименьшее значение функции' },
  oge: { 6: 'Действия с дробями', 7: 'Числа на координатной прямой', 8: 'Степени и корни', 9: 'Уравнения', 10: 'Теория вероятностей', 11: 'Графики функций', 12: 'Расчёты по формулам', 13: 'Неравенства', 14: 'Прогрессии', 15: 'Треугольники', 16: 'Окружность', 17: 'Четырёхугольники', 18: 'Фигуры на клетчатой бумаге', 19: 'Верные и неверные утверждения' }
};
const trTop = (exam, n) => (TR_TOP[exam] || {})[n] || '';
const trExam = s => s && s.trn && s.trn.exam === 'oge' ? 'oge' : 'ege';
// Сборники, созданные до разделения кабинетов, принадлежат владельцу.
const trOwner = source => source.owner || 'owner';
const trAvailable = (source, student) => trOwner(source) === student.owner && source.done && source.exam === trExam(student);
const trPicture = file => file + '?key=' + sign('trainer-image:' + file);
function trPool(student) { // все задачи сборников этого экзамена: [{t:'src:k', n, g, src, f}]
  const out = [];
  for (const S of TRS.list) if (trAvailable(S, student)) for (const x of trTasks(S.id)) out.push({ t: S.id + ':' + x.k, n: x.n, g: S.id + ':' + x.g, f: '/trnimg/' + S.id + '/' + x.f, a: x.a });
  return out;
}
const trNumber = value => /^\d{1,2}(?:\.\d{1,8}){1,4}$/.test(String(value || '')) ? String(value) : '';
const trFind = (t, student) => {
  const [s, k] = String(t).split(':');
  if (!TRS.list.some(source => source.id === s && trAvailable(source, student))) return null;
  const x = trTasks(s).find(y => y.k === k); return x ? { t, n: x.n, number: trNumber(x.number) || String(x.n), g: s + ':' + x.g, f: '/trnimg/' + s + '/' + x.f, a: x.a } : null; };
const trRight = (ans, a) => { if (right(ans, a)) return true; const x = parseFloat(norm(ans)), y = parseFloat(norm(a)); return /^-?\d+(\.\d+)?$/.test(norm(a)) && isFinite(x) && Math.abs(x - y) < 1e-9; };
const trRand = L => L[Math.floor(Math.random() * L.length)];
function trSummary(s, P, full) { // что видит ученик (и преподаватель — с ошибками и картинками)
  const pool = trPool(s), by = {};
  pool.forEach(x => { by[x.n] = (by[x.n] || 0) + 1; });
  const nums = Object.keys(by).map(Number).sort((a, b) => a - b).map(n => { const q = P.nums[n] || {}; return { n, top: trTop(trExam(s), n), total: by[n], streak: q.streak || 0, best: q.best || 0, ok: q.ok || 0, all: q.all || 0, done: (q.best || 0) >= TR_GOAL }; });
  const o = { exam: trExam(s), goal: TR_GOAL, nums, errs: P.errs.length, fixed: P.fixed };
  o.revision = P.revision || '';
  if (P.cur.lesson) o.lesson = trView(P.cur.lesson, s);
  if (full && o.lesson) o.lesson.correctAnswer = trFind(P.cur.lesson.t, s).a;
  if (!full && room(s.id)?.s.pages.some(p => p.id === TR_BOARD)) o.board = TR_BOARD;
  if (full) o.errList = P.errs.map(e => { const x = trFind(e.t, s); return x && { n: x.n, top: trTop(trExam(s), x.n), img: trPicture(x.f), at: e.at }; }).filter(Boolean);
  return o;
}
const trBoardProof = (sid, task) => sign('trainer-board:' + sid + ':' + task);
function trView(c, s) {
  const x = trFind(c.t, s);
  return x ? { lesson: c.lesson, n: x.n, number: x.number, img: trPicture(x.f), err: !!c.err, tries: c.tries || 0, boardToken: x.t + '.' + trBoardProof(s.id, x.t) } : null;
}
function trPutOnBoard(s, request) {
  const token = /^([a-f0-9]{10}:t[a-z0-9]{1,8})\.([\w-]{43})$/.exec(String(request.token || ''));
  if (!token || !eq(trBoardProof(s.id, token[1]), token[2])) return { error: 'Откройте задачу заново' };
  const task = trFind(token[1], s), asset = task && TR_IMAGE.exec(task.f);
  if (!asset) {
    return { error: 'Условие больше недоступно в тренажёре' };
  }
  const board = room(s.id);
  if (!board) return { error: 'Доска пока недоступна' };
  const { pages, images, strokes } = board.s;
  const page = pages.find(p => p.id === TR_BOARD), existing = images[TR_BOARD] || {};
  const id = 'tr' + h256(task.t).slice(0, 20);
  const label = y => ({ t: 'stroke', page: TR_BOARD, stroke: { id: id + 'label', k: 'text', pts: [64, Math.max(12, y - 40)], c: '#211c30', w: 25, s: '№ ' + task.number } });
  if (page && existing[id]) {
    if (!strokes[TR_BOARD]?.[id + 'label']) {
      const op = label(existing[id].y);
      if (apply(board.s, op)) { save(board); bcast(board, { ...op, from: 'srv' }); }
    }
    return { page: TR_BOARD, image: id };
  }
  if (!page && pages.length >= 200) return { error: 'Достигнут лимит досок в кабинете' };
  if (Object.keys(existing).length >= 300) return { error: 'Доска тренажёра заполнена. Освободите место и попробуйте снова' };
  if (!(Number.isFinite(request.w) && request.w > 0 && Number.isFinite(request.h) && request.h > 0)) {
    return { error: 'Дождитесь загрузки условия и попробуйте ещё раз' };
  }
  let src;
  try {
    const bytes = fs.readFileSync(path.join(TRD, asset[1], asset[2]));
    src = imgStore('data:image/' + (asset[3] === 'jpg' ? 'jpeg' : asset[3]) + ';base64,' + bytes.toString('base64'));
  } catch (e) {
    console.error('trainer board image: ' + e.message);
  }
  if (!src) return { error: 'Не удалось сохранить условие на доске' };
  let bottom = 0;
  for (const img of Object.values(existing)) bottom = Math.max(bottom, img.y + img.h);
  for (const stroke of Object.values(strokes[TR_BOARD] || {})) {
    let end = 0;
    for (let i = 1; i < stroke.pts.length; i += 2) end = Math.max(end, stroke.pts[i]);
    if (stroke.k === 'text' || stroke.k === 'note') end += stroke.w * 1.25 * stroke.s.split('\n').length;
    bottom = Math.max(bottom, end);
  }
  if (bottom > 997000) return { error: 'На доске тренажёра закончилось место' };
  const ratio = num(request.h / request.w, 1 / 200, 200, 1);
  const w = Math.min(780, 1100 / ratio), h = w * ratio;
  const y = bottom ? bottom + 340 : 104;
  const op = { t: 'image', page: TR_BOARD, img: { id, src, x: 64, y, w, h } };
  const create = { t: 'addPage', id: TR_BOARD, title: 'Тренажёр', c: 1 };
  if (!page && !apply(board.s, create)) return { error: 'Не удалось создать доску тренажёра' };
  if (!apply(board.s, op)) {
    if (!page) apply(board.s, { t: 'delPage', id: TR_BOARD });
    return { error: 'Не удалось добавить условие на доску' };
  }
  const heading = label(y);
  apply(board.s, heading);
  save(board);
  if (!page) bcast(board, { ...create, from: 'srv' });
  bcast(board, { ...heading, from: 'srv' });
  bcast(board, { ...op, from: 'srv' });
  return { page: TR_BOARD, image: id };
}
// One shared attempt for the lesson. Standalone unfinished exercises stay intact.
function trAnswer(res, s, P, j) {
  const sid = s.id, key = j.lesson ? 'lesson' : j.err ? 'err' : 'n' + (+j.n), c = P.cur[key];
  if (j.lesson && (!c || c.lesson !== j.lesson || c.tries !== j.tries))
    return json(res, { error: 'Попытка уже учтена или задача сменилась. Обновите тренажёр.' });
  if (!c) return json(res, { error: 'Задача уже закрыта — откройте следующую' });
  const x = trFind(c.t, s); if (!x) { delete P.cur[key]; trSave(sid); return json(res, { error: 'Задача больше недоступна' }); }
  const a = String(j.a || '').trim().slice(0, 40); if (!a) return json(res, { error: 'Впишите ответ' });
  const ok = trRight(x.a, a), q = P.nums[x.n] = P.nums[x.n] || {}, r = { ok };
  if (!c.err) { q.all = (q.all || 0) + (c.tries ? 0 : 1); }
  if (ok) {
    delete P.cur[key];
    if (c.err) { P.errs = P.errs.filter(e => e.t !== c.err); P.fixed++; r.fixed = true; }
    else {
      if (!c.tries) q.ok = (q.ok || 0) + 1;
      const was = q.best || 0; q.streak = c.tries ? 0 : (q.streak || 0) + 1; q.best = Math.max(was, q.streak);
      if (q.best >= TR_GOAL && was < TR_GOAL) { r.mastered = true; tgTeacher(s.owner, '🎯 ' + s.name + ' — ' + TR_GOAL + ' верных подряд в тренажёре, №' + x.n + ' освоен.'); }
    }
  } else if (!c.tries) { c.tries = 1; r.again = true; if (!c.err) q.streak = 0; }
  else {
    delete P.cur[key]; r.again = false;
    if (!c.err) { q.streak = 0; if (!P.errs.some(e => e.t === c.t) && P.errs.length < 300) { P.errs.push({ t: c.t, at: Date.now() }); r.toErr = true; } }
    else { const e = P.errs.find(y => y.t === c.err); if (e) { P.errs = P.errs.filter(y => y !== e); P.errs.push(e); } } // ошибка остаётся — в конец очереди
  }
  if (!c.err) r.streak = q.streak || 0;
  trSave(sid); r.sum = trSummary(s, P);
  return json(res, r);
}
function trStudent(req, res, sid) { // /api/<id>/trn
  const s = index.students.find(x => x.id === sid);
  if (!s || s.type === 'group' || !(s.trn && s.trn.on)) { res.writeHead(404); return res.end(); }
  const P = trOf(sid);
  if (req.method === 'GET') {
    const rev = new URL(req.url, 'http://localhost').searchParams.get('revision');
    if (rev === (P.revision || '')) return json(res, { unchanged: true });
    return json(res, trSummary(s, P));
  }
  if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
  body(req, res, 2000, j => {
    if (j.t === 'board' && boardLocked(req, s)) return json(res, { error: 'Доска доступна только для просмотра' });
    if (j.t === 'board') return json(res, trPutOnBoard(s, j));
    const pool = trPool(s);
    if (j.t === 'next') { // задача по номеру (незаконченная возвращается та же — пропустить нельзя)
      const n = +j.n; const key = 'n' + n;
      if (P.cur[key] && trFind(P.cur[key].t, s)) return json(res, { task: trView(P.cur[key], s) });
      const q = P.nums[n] = P.nums[n] || {}; q.seen = q.seen || [];
      const busy = new Set(P.errs.map(e => e.t));
      if (P.cur.lesson) busy.add(P.cur.lesson.t);
      let L = pool.filter(x => x.n === n && !busy.has(x.t));
      if (!L.length) return json(res, { error: 'Задач этого номера пока нет' });
      let F = L.filter(x => !q.seen.includes(x.t)); if (!F.length) { q.seen = []; F = L; }
      const x = trRand(F); q.seen.push(x.t); if (q.seen.length > 3000) q.seen = q.seen.slice(-3000);
      P.cur[key] = { t: x.t, n, tries: 0 }; trSave(sid);
      return json(res, { task: trView(P.cur[key], s) });
    }
    if (j.t === 'err') { // работа над ошибками: аналог самой старой ошибки
      if (P.cur.err && trFind(P.cur.err.t, s)) return json(res, { task: trView(P.cur.err, s) });
      const e = P.errs[0]; if (!e) return json(res, { error: 'Ошибок нет 🎉' });
      const o = trFind(e.t, s); if (!o) { P.errs.shift(); trSave(sid); return json(res, { error: 'Задача больше недоступна — ошибка снята' }); }
      const A = pool.filter(x => x.g === o.g && x.t !== o.t);
      const x = A.length ? trRand(A) : o;
      P.cur.err = { t: x.t, n: o.n, tries: 0, err: e.t }; trSave(sid);
      return json(res, { task: trView(P.cur.err, s) });
    }
    if (j.t === 'ans') return trAnswer(res, s, P, j);
    res.writeHead(400); res.end();
  });
}
function trAdmin(req, res, u, me) { // /api/admin/trn
  const mine = source => trOwner(source) === me.id;
  const own = id => index.students.find(x => x.id === id && x.owner === me.id && x.type !== 'group');
  if (req.method === 'GET') {
    const sid = u.searchParams.get('sid'), s = sid && own(sid);
    if (sid && !s) { res.writeHead(404); return res.end(); }
    return json(res, { src: TRS.list.filter(mine).map(S => ({ id: S.id, name: S.name, exam: S.exam, at: S.at, done: !!S.done, nums: S.nums || {} })), st: s ? Object.assign({ on: !!(s.trn && s.trn.on) }, trSummary(s, trOf(s.id), true)) : null });
  }
  body(req, res, 15e6, j => {
    if (['random','catalog','together','lesson-answer','preview-answer'].includes(j.t)) {
      const s = own(j.sid);
      if (!s?.trn?.on) { res.writeHead(404); return res.end(); }
      const P = trOf(s.id);
      if (j.t === 'lesson-answer') {
        if (!j.lesson) return json(res, { error: 'Откройте задачу заново' });
        return trAnswer(res, s, P, j);
      }
      if (j.t === 'random') {
        // Preview only. No attempt, progress update or board edit until the teacher acts.
        const pool = trPool(s).filter(x => x.n === Number(j.n));
        if (!pool.length) return json(res, { error: 'Нет задач этого номера' });
        const other = pool.filter(x => x.t !== j.previous && x.t !== P.cur.lesson?.t);
        const choices = other.length ? other : pool.filter(x => x.t !== j.previous);
        const x = trFind(trRand(choices.length ? choices : pool).t, s);
        return json(res, { id: x.t, number: x.number, img: trPicture(x.f), total: pool.length, correctAnswer: x.a, revision: P.revision || '' });
      }
      if (j.t === 'catalog') {
        const source = TRS.list.find(v => v.id === j.source && trAvailable(v, s));
        if (!source) return json(res, { error: 'Сборник недоступен' });
        const items = trTasks(source.id).filter(v => v.n === +j.n);
        const offset = Math.max(0, Math.floor(+j.offset || 0));
        return json(res, { total: items.length, items: items.slice(offset, offset+8).map(v => ({
          id: source.id + ':' + v.k, number: trNumber(v.number) || String(v.n),
          img: trPicture('/trnimg/' + source.id + '/' + v.f)
        })) });
      }
      const x = trFind(j.task, s);
      if (!x) return json(res, { error: 'Задача недоступна' });
      const current = P.cur.lesson;
      if (current && current.t !== x.t && current.lesson !== j.replace)
        return json(res, { error: 'Задача сменилась. Откройте тренажёр заново.' });
      const preview = j.t === 'preview-answer';
      let result;
      if (preview) {
        if (j.revision !== (P.revision || '')) return json(res, { error: 'Прогресс изменился. Откройте тренажёр заново.' });
        if (!String(j.a || '').trim()) return json(res, { error: 'Впишите ответ' });
      } else {
        result = trPutOnBoard(s, { token: x.t + '.' + trBoardProof(s.id, x.t), w: j.w, h: j.h });
        if (result.error) return json(res, result);
      }
      if (!current || current.t !== x.t) {
        const key = 'n' + x.n, same = P.cur[key]?.t === x.t;
        P.cur.lesson = { t: x.t, n: x.n, tries: same ? P.cur[key].tries : 0, lesson: crypto.randomBytes(12).toString('hex') };
        if (same) delete P.cur[key];
        if (!preview) trSave(s.id);
      }
      if (preview) {
        const { lesson, tries } = P.cur.lesson;
        return trAnswer(res, s, P, { lesson, tries, a: j.a });
      }
      return json(res, { ...result, task: trView(P.cur.lesson, s) });
    }
    if (j.t === 'src-new') {
      const name = String(j.name || '').trim().slice(0, 80) || 'Сборник', exam = j.exam === 'oge' ? 'oge' : 'ege';
      const id = crypto.randomBytes(5).toString('hex');
      fs.mkdirSync(path.join(TRD, id), { recursive: true }); TRT[id] = [];
      TRS.list.push({ id, owner: me.id, name, exam, at: Date.now(), done: false }); trSrcSave();
      return json(res, { id });
    }
    const S = TRS.list.find(x => x.id === j.id && mine(x));
    if (j.t === 'src-add' && S && !S.done) {
      const L = trTasks(S.id);
      for (const t of (Array.isArray(j.tasks) ? j.tasks : []).slice(0, 40)) {
        const n = +t.n, a = String(t.a || '').trim().slice(0, 40), m = HIMG.exec(String(t.img || ''));
        if (!(n >= 1 && n <= 30) || !a || !m) continue;
        const k = 't' + L.length.toString(36), f = k + '.' + (m[1] === 'jpeg' ? 'jpg' : m[1]);
        fs.writeFileSync(path.join(TRD, S.id, f), Buffer.from(m[2], 'base64'));
        const number = trNumber(t.number);
        L.push({ k, n, g: String(t.g || k).slice(0, 40), a, f, ...(number ? { number } : {}) });
      }
      fs.writeFileSync(path.join(TRD, S.id, 'tasks.json'), JSON.stringify(L));
      return json(res, { n: L.length });
    }
    if (j.t === 'src-done' && S) {
      S.done = true; S.nums = {}; trTasks(S.id).forEach(x => { S.nums[x.n] = (S.nums[x.n] || 0) + 1; });
      if (!trTasks(S.id).length) { TRS.list = TRS.list.filter(x => x !== S); fs.rm(path.join(TRD, S.id), { recursive: true, force: true }, () => {}); }
      trSrcSave(); return json(res, { ok: true });
    }
    if (j.t === 'src-del' && S) {
      TRS.list = TRS.list.filter(x => x !== S); delete TRT[S.id]; trSrcSave();
      fs.rm(path.join(TRD, S.id), { recursive: true, force: true }, () => {});
      return json(res, { ok: true });
    }
    if (j.t === 'student') {
      const s = own(j.sid); if (!s) { res.writeHead(404); return res.end(); }
      s.trn = { on: !!j.on, exam: j.exam === 'oge' ? 'oge' : 'ege' }; saveIndex();
      return json(res, { ok: true });
    }
    if (j.t === 'reset') {
      const s = own(j.sid); if (!s) { res.writeHead(404); return res.end(); }
      TRC[s.id] = {}; trSave(s.id); return json(res, { ok: true });
    }
    res.writeHead(400); res.end();
  });
}

function dropRoom(id) { // удалить доску ученика целиком
  const r = rooms[id]; if (r) { r.clients.forEach(c => c.end()); delete rooms[id]; }
  if (RID.test(String(id))) {
    fs.unlink(path.join(DIR, id + '.json'), () => {});
    delete hwc[id]; fs.unlink(path.join(HWD, id + '.json'), () => {});
    delete TRC[id]; fs.unlink(path.join(TRST, id + '.json'), () => {});
    if (SN[id]) { delete SN[id]; saveSN(); } fs.rm(path.join(SND, id), { recursive: true, force: true }, () => {}); fs.rm(path.join(HWD, id), { recursive: true, force: true }, () => {});
  }
}
// кто из репетиторов сейчас онлайн и ведёт урок (для владельца: статистика и бот)
const tSeen = {};
function liveNow() {
  const now = Date.now(), tn = id => { const t = id === 'owner' ? owner() : teachersOnly().find(x => x.id === id); return t ? (id === 'owner' ? (t.name || 'Владелец') : t.name) : ''; }, by = {};
  const T = id => by[id] || (by[id] = { id, name: tn(id), online: false, ago: null, lessons: [] });
  for (const id in tSeen) if (now - tSeen[id] < 150e3 && tn(id)) { const t = T(id); t.online = true; t.ago = Math.round((now - tSeen[id]) / 1000); }
  for (const id in rooms) {
    const r = rooms[id], s = index.students.find(x => x.id === id); if (!s || !tn(s.owner)) continue;
    const tch = [...r.clients].some(c => c.tch), { c: call, o: two } = roomNow(r);
    if (tch) T(s.owner).online = true;
    if (call || two) T(s.owner).lessons.push({ student: s.name + (s.type === 'group' ? ' (группа)' : ''), min: r.lesSince ? Math.max(1, Math.round((now - r.lesSince) / 60e3)) : 0, call, people: r.clients.size });
  }
  return Object.values(by).filter(t => t.online || t.lessons.length).sort((a, b) => b.lessons.length - a.lessons.length || a.name.localeCompare(b.name));
}
function liveText() { // для Telegram
  const L = liveNow(); if (!L.length) return '🟢 Сейчас никого из репетиторов нет онлайн';
  const hm = m => m < 60 ? m + ' мин' : Math.floor(m / 60) + ' ч' + (m % 60 ? ' ' + (m % 60) + ' мин' : '');
  return '🟢 Сейчас онлайн: ' + L.length + '\n' + L.map(t => '• ' + t.name + (t.lessons.length ? ' — урок: ' + t.lessons.map(x => x.student + (x.min ? ', ' + hm(x.min) : '') + (x.call ? ' 📞' : '')).join('; ') : ' — без урока')).join('\n');
}
// уроки и домашки за сегодня (московский день): tid — только у этого репетитора, null — весь сайт
function todayData(tid) {
  const k = dayKey(), d = STATS[k] || { brd: {}, call: {} }, cm = d.cm || {}, om = d.om || {};
  const les = lesIds(d), L = [];
  for (const r of les) {
    const s = index.students.find(x => x.id === r); if (!s || (tid && s.owner !== tid)) continue;
    const t = s.owner === 'owner' ? owner() : teachersOnly().find(x => x.id === s.owner);
    L.push({ name: s.name + (s.type === 'group' ? ' (группа)' : ''), teacher: t ? t.name : '', owner: s.owner, min: lesMin(d, r), call: hadCall(d, r), remote: remote(d, r) });
  }
  L.sort((a, b) => b.min - a.min || a.name.localeCompare(b.name));
  const hw = { given: 0, sent: 0, checked: 0, pending: 0 };
  for (const s of index.students) {
    if (s.type === 'group' || (tid && s.owner !== tid)) continue;
    for (const h of hwForStats(s.id)) {
      if (h.created && dayKey(h.created) === k) hw.given++; if (h.sentAt && dayKey(h.sentAt) === k) hw.sent++;
      if (h.checkedAt && dayKey(h.checkedAt) === k) hw.checked++; if (h.st === 'sent') hw.pending++;
    }
  }
  return { day: k, timed: !!d.tm, lessons: L, min: L.reduce((a, x) => a + x.min, 0), hw };
}
function todayText(tid) { // отчёт «📈 Сегодня» для Telegram: свои уроки; владельцу ещё сводка по всему сайту
  const D = todayData(tid), hm = m => m < 60 ? m + ' мин' : Math.floor(m / 60) + ' ч' + (m % 60 ? ' ' + (m % 60) + ' мин' : '');
  const nw = n => n % 10 === 1 && n % 100 !== 11 ? 'урок' : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100) ? 'урока' : 'уроков';
  const n = D.lessons.length;
  let t = '📈 Сегодня, ' + dmy(Date.now()) + '\n\n🎓 ' + (n ? n + ' ' + nw(n) + (D.min ? ' · ⏱ ' + hm(D.min) : '') : 'Уроков пока не было') + '\n';
  D.lessons.slice(0, 40).forEach(x => { t += '• ' + x.name + ' — ' + (x.min ? hm(x.min) : 'меньше минуты') + (x.call ? ' 📞' : x.remote ? ' 🖥' : '') + '\n'; });
  if (n > 40) t += '… и ещё ' + (n - 40) + '\n';
  const h = D.hw;
  t += '\n📚 Домашки сегодня: задано ' + h.given + ' · сдано ' + h.sent + ' · проверено ' + h.checked + (h.pending ? '\n⏳ Ждут проверки: ' + h.pending : '');
  if (tid === 'owner') {
    t += '\n\n' + liveText();
    const A = todayData(null), by = {};
    if (A.lessons.length > n) {
      A.lessons.forEach(x => { by[x.teacher] = (by[x.teacher] || 0) + 1; });
      t += '\n\n🌐 Весь сайт: ' + A.lessons.length + ' ' + nw(A.lessons.length) + (A.min ? ' · ⏱ ' + hm(A.min) : '') + '\n' + Object.keys(by).sort((a, b) => by[b] - by[a]).map(k => '• ' + k + ' — ' + by[k]).join('\n');
    }
  }
  return t;
}
// Scan saved files only on demand. A second owner tab shares the in-flight scan.
let storageCache,storageFlight;
const roomMediaIndex=new Map();
async function roomMedia(sid,file,stat){
 const key=[stat.ino,stat.mtimeMs,stat.size].join('/');
 const old=roomMediaIndex.get(sid);
 if(old?.key===key)return old.refs;
 const refs=new Set();
 let tail='',bytes=0;
 // Stream compact board JSON. The overlap covers a reference across chunks.
 for await(const chunk of fs.createReadStream(file,{encoding:'latin1',highWaterMark:65536})){
  const text=tail+chunk;
  for(const match of text.matchAll(/"(?:src|anim)"\s*:\s*"(\/img\/[a-f0-9]{32}\.(?:jpg|png|webp|gif|mp4|webm))"/g))refs.add(match[1]);
  tail=text.slice(-96);
  if((bytes+=chunk.length)>=1048576){bytes=0;await new Promise(r=>setTimeout(r,12))}
 }
 roomMediaIndex.set(sid,{key,refs});
 return refs;
}
async function scanStorage(){
 const io=fs.promises,teachers=[owner(),...teachersOnly()];
 const rows=new Map(teachers.map(t=>[t.id,{name:t.name||t.login,login:t.login,boards:0,photos:0,homework:0,files:0,recordings:0,total:0}]));
 const shared=new Map(),media=new Map(),visited=new Set();
 let errors=0,steps=0;
 async function stat(file){
  if(++steps%100===0)await new Promise(r=>setTimeout(r,10));
  try{return await io.lstat(file)}catch(e){if(e.code!=='ENOENT')errors++}
 }
 function account(id,category,bytes){
  const row=rows.get(id);
  row[category]+=bytes;row.total+=bytes;
 }
 async function count(file,id,category){
  const info=await stat(file);
  if(!info?.isFile())return;
  if(info.nlink>1||category==='photos'){
   const key=info.dev+':'+info.ino;
   if(!shared.has(key))shared.set(key,{size:info.size,category,owners:new Set()});
   shared.get(key).owners.add(id);
  }else account(id,category,info.size);
  return info
 }
 async function folder(dir,id,category){
  if(!(await stat(dir))?.isDirectory())return;
  try{
   for await(const entry of await io.opendir(dir)){
    if(entry.isFile())await count(path.join(dir,entry.name),id,category)
   }
  }catch{errors++}
 }
 function photo(id,ref){
  if(!IREF.test(ref)&&!AREF.test(ref))return;
  if(!media.has(ref))media.set(ref,new Set());
  media.get(ref).add(id)
 }
 for(const t of teachers){
  for(const ref of REF[t.id]||[])if(validId(ref.id)&&Object.hasOwn(REFT,ref.ext))
   await count(path.join(REFD,ref.id+'.'+ref.ext),t.id,'files');
  if(/^[a-f0-9]{16}\.[a-z0-9]+$/.test(t.ringf))await count(path.join(RINGD,t.ringf),t.id,'files');
  for(const item of stickers[t.id]||[]){photo(t.id,item.src);photo(t.id,item.anim)}
 }
 for(const s of [...index.students,...index.trash]){
  const id=s.owner||'owner',sid=s.id;
  if(!rows.has(id)||!RID.test(sid)||visited.has(sid))continue;
  visited.add(sid);
  const file=path.join(DIR,sid+'.json'),info=await count(file,id,'boards');
  if(info)try{for(const ref of await roomMedia(sid,file,info))photo(id,ref)}catch{errors++}
  await count(path.join(HWD,sid+'.json'),id,'homework');
  await folder(path.join(HWD,sid),id,'homework');
  await folder(path.join(SND,sid),id,'files');
  await count(path.join(TRST,sid+'.json'),id,'files')
 }
 for(const sid of roomMediaIndex.keys())if(!visited.has(sid))roomMediaIndex.delete(sid);
 for(const [ref,ids] of media){
  const info=await count(path.join(IMD,ref.slice(5)),ids.values().next().value,'photos');
  if(info)for(const id of ids)shared.get(info.dev+':'+info.ino).owners.add(id)
 }
 for(const {size,category,owners} of shared.values()){
  let remainder=size%owners.size;
  for(const id of owners)account(id,category,Math.floor(size/owners.size)+(remainder-- > 0?1:0))
 }
 for(const item of lessons.storage())if(rows.has(item.owner))account(item.owner,'recordings',item.size);
 const data=[...rows.values()].sort((a,b)=>b.total-a.total);
 return {rows:data,total:data.reduce((sum,t)=>sum+t.total,0),at:Date.now(),errors}
}
async function storageStats(res){
 res.setHeader('Cache-Control','private, no-store');
 try{
  if(!storageCache||Date.now()-storageCache.at>=900000){
   storageFlight??=scanStorage().finally(()=>{storageFlight=null});
   storageCache=await storageFlight
  }
  const disk=await fs.promises.statfs(DIR);
  json(res,{...storageCache,free:disk.bavail*disk.bsize,capacity:disk.blocks*disk.bsize})
 }catch{res.writeHead(503);res.end()}
}

function siteStats() { // статистика сайта для владельца: по дням (с начала подсчёта) и по репетиторам за 7 дней, 30 дней и весь срок
  const now = Date.now(), today = dayKey(now), sts = index.students.filter(s => s.type !== 'group'), ownerOf = {};
  index.students.forEach(s => { ownerOf[s.id] = s.owner; });
  let first = Object.keys(STATS).sort()[0] || today; // первый день: начало подсчёта или самая ранняя домашка
  for (const s of sts) for (const h of hwForStats(s.id)) if (h.created && dayKey(h.created) < first) first = dayKey(h.created);
  const days = [], at = {};
  for (let t = Date.parse(first + 'T12:00:00Z') - 3 * 3600e3; dayKey(t) <= today && days.length < 1200; t += 864e5) {
    const k = dayKey(t); at[k] = days.length;
    days.push({ day: k, has: !!STATS[k], teachers: 0, lessons: 0, calls: 0, hw: 0, sent: 0, checked: 0, callMin: 0, togMin: 0, lesMin: 0, timedLessons: 0, timed: !!(STATS[k] && STATS[k].tm) });
  }
  const P0 = () => ({ lessons: 0, lesMin: 0, callMin: 0, timed: 0, hw: 0, sent: 0, checked: 0 });
  // (d1 — «Сегодня»)
  const list = [owner(), ...teachersOnly()].map(t => ({ id: t.id, name: t.id === 'owner' ? (t.name || 'Владелец') + ' (вы)' : t.name, login: t.login, created: t.created || 0,
    students: sts.filter(s => s.owner === t.id).length, groups: index.students.filter(s => s.type === 'group' && s.owner === t.id).length,
    last: '', pending: 0, p: { d1: P0(), d7: P0(), d30: P0(), all: P0() }, tg: !!((TG.tsubs || {})[t.id] || []).length, tgStudents: sts.filter(s => s.owner === t.id && (TG.subs[s.id] || []).length).length }));
  const byId = Object.fromEntries(list.map(t => [t.id, t])), d7 = dayKey(now - 6 * 864e5), d30 = dayKey(now - 29 * 864e5);
  const per = k => ['all'].concat(k >= d30 ? ['d30'] : [], k >= d7 ? ['d7'] : [], k === today ? ['d1'] : []); // в какие периоды попадает день
  for (const k of Object.keys(STATS).sort()) {
    const d = STATS[k], i = at[k], les = lesIds(d);
    for (const tid in d.seen) if (byId[tid]) byId[tid].last = k;
    const cm = d.cm || {}, om = d.om || {}, ps = per(k);
    les.forEach(r => { const t = byId[ownerOf[r]]; if (!t) return; const m = lesMin(d, r); ps.forEach(q => { const x = t.p[q]; x.lessons++; x.lesMin += m; if (m) x.timed++; }); });
    for (const r in cm) { const t = byId[ownerOf[r]]; if (t) ps.forEach(q => { t.p[q].callMin += cm[r]; }); }
    if (i !== undefined) {
      const x = days[i]; x.teachers = Object.keys(d.seen).length; x.lessons = les.size; x.calls = d.v2 ? Object.keys(d.cm || {}).filter(r => les.has(r)).length : Object.keys(d.call).length;
      for (const r in cm) x.callMin += cm[r]; for (const r in om) x.togMin += om[r];
      les.forEach(r => { const m = lesMin(d, r); if (m) { x.lesMin += m; x.timedLessons++; } }); // длина урока: дольше из звонка и «вместе на доске»
    }
  }
  for (const s of sts) {
    const t = byId[s.owner];
    for (const h of hwForStats(s.id)) {
      const ix = v => v ? at[dayKey(v)] : undefined, c = ix(h.created), se = ix(h.sentAt), ch = ix(h.checkedAt);
      if (c !== undefined) days[c].hw++;
      if (se !== undefined) days[se].sent++;
      if (ch !== undefined) days[ch].checked++;
      if (t) {
        if (h.created) per(dayKey(h.created)).forEach(q => { t.p[q].hw++; });
        if (h.sentAt) per(dayKey(h.sentAt)).forEach(q => { t.p[q].sent++; });
        if (h.checkedAt) per(dayKey(h.checkedAt)).forEach(q => { t.p[q].checked++; });
        if (h.st === 'sent') t.pending++;
      }
    }
  }
  const since = Object.keys(STATS).sort()[0] || today, tmSince = Object.keys(STATS).sort().find(k => STATS[k].tm) || '';
  return { since, first, tmSince, days, teachers: list, students: sts.length, groups: index.students.length - sts.length, today: todayData(null), live: liveNow(),
    newTeachers: { d1: teachersOnly().filter(t => t.created && dayKey(t.created) === today).length, d7: teachersOnly().filter(t => t.created && now - t.created < 7 * 864e5).length, d30: teachersOnly().filter(t => t.created && now - t.created < 30 * 864e5).length, all: teachersOnly().length } };
}
// ---------- расписание репетитора: уроки каждую неделю или разовые (время московское) ----------
const MSCF = path.join(DIR, '_ms.json'); let MSC = {}; try { MSC = JSON.parse(fs.readFileSync(MSCF, 'utf8')) || {}; } catch (e) {}
const SCF = path.join(DIR, '_sched.json');
let SCH = {}; try { SCH = JSON.parse(fs.readFileSync(SCF, 'utf8')) || {}; } catch (e) {}
const schSave = () => writeAtomic(SCF, JSON.stringify(SCH));
const schOf = tid => SCH[tid] || (SCH[tid] = { items: [], skip: {} });
const DAY = /^\d{4}-\d{2}-\d{2}$/, TM = /^([01]\d|2[0-3]):[0-5]\d$/;
const dowOf = k => (new Date(k + 'T12:00:00Z').getUTCDay() + 6) % 7; // 0 — понедельник
const addDay = (k, n) => new Date(Date.parse(k + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);
function schOcc(tid, from, n, sids) { // занятия на n дней с from: [{date, tm, dur, sid, id}]
  const S = SCH[tid]; if (!S) return [];
  const out = [];
  for (let i = 0; i < n; i++) {
    const k = addDay(from, i), w = dowOf(k);
    for (const x of S.items) {
      if (sids && !sids.includes(x.sid)) continue;
      if (x.once ? x.start !== k : (x.dow !== w || k < x.start || (x.end && k > x.end))) continue;
      if (S.skip[x.id + '|' + k]) continue;
      out.push({ date: k, tm: x.tm, dur: x.dur, sid: x.sid, id: x.id });
    }
  }
  return out.sort((a, b) => (a.date + a.tm).localeCompare(b.date + b.tm));
}
function schedAdmin(req, res, me, own) {
  const S = schOf(me.id);
  if (req.method === 'GET') return json(res, S);
  body(req, res, 20000, j => {
    const ok = () => { schSave(); json(res, S); };
    const item = S.items.find(x => x.id === j.id);
    if (j.t === 'add' || j.t === 'edit') {
      const st = own(String(j.sid || '')), dur = Math.round(+j.dur);
      if (!st) return json(res, { error: 'Ученик не найден' });
      if (!TM.test(String(j.tm)) || !DAY.test(String(j.start)) || !(dur >= 10 && dur <= 300)) return json(res, { error: 'Проверьте день, время и длительность' });
      const x = j.t === 'edit' ? item : { id: crypto.randomBytes(5).toString('hex') };
      if (!x) return json(res, { error: 'Урок не найден' });
      if (j.t === 'add') { if (S.items.length >= 300) return json(res, { error: 'Слишком много уроков в расписании' }); S.items.push(x); }
      Object.assign(x, { sid: st.id, tm: j.tm, dur, start: j.start, once: !!j.once, dow: dowOf(j.start), end: DAY.test(String(j.end || '')) ? j.end : '' });
      return ok();
    }
    if (!item) return json(res, { error: 'Урок не найден' });
    if (j.t === 'del') { S.items = S.items.filter(x => x !== item); for (const k in S.skip) if (k.startsWith(item.id + '|')) delete S.skip[k]; return ok(); }
    if (j.t === 'stop' && DAY.test(String(j.date))) { // «больше не повторять»: последний урок — накануне этой даты
      if (j.date <= item.start) S.items = S.items.filter(x => x !== item); else item.end = addDay(j.date, -1);
      return ok();
    }
    if (j.t === 'skip' && DAY.test(String(j.date))) { const k = item.id + '|' + j.date; if (j.on) S.skip[k] = 1; else delete S.skip[k]; return ok(); }
    json(res, { error: 'Не понял' });
  });
}
// подробно: уроки по дням за период (from..to — 'ГГГГ-ММ-ДД'); tid — репетитор или null (все)
function lessonsReport(from, to, tid) {
  const ownerOf = {}, nameOf = {}, tn = {};
  index.students.forEach(s => { ownerOf[s.id] = s.owner; nameOf[s.id] = s.name + (s.type === 'group' ? ' (группа)' : ''); });
  [owner(), ...teachersOnly()].forEach(t => { tn[t.id] = t.name || (t.id === 'owner' ? 'Владелец' : t.login); });
  const days = [];
  for (const k of Object.keys(STATS).sort()) {
    if (k < from || k > to) continue;
    const d = STATS[k], cm = d.cm || {}, om = d.om || {}, sg = d.sg || {}, call = d.call || {}, brd = d.brd || {}, L = [];
    const ids = d.v2 ? lesIds(d) : new Set([...Object.keys(brd).filter(r => brd[r] >= 20), ...Object.keys(call), ...Object.keys(cm), ...Object.keys(om)]);
    for (const r of ids) {
      if (!ownerOf[r] || (tid && ownerOf[r] !== tid)) continue;
      const base = { sid: r, name: nameOf[r], tid: ownerOf[r], teacher: tn[ownerOf[r]] || '', writes: brd[r] || 0 };
      if (sg[r] && sg[r].length) { // есть точное время по отрезкам
        const rm = remote(d, r);
        sg[r].forEach(x => {
          if (!x[2] && !x[3]) { if (x[4]) L.push(Object.assign({}, base, { from: x[0], to: x[1], min: x[4], callMin: 0, togMin: 0, soloMin: x[4], kind: rm ? 'remote' : 'alone', short: rm && x[4] < 10 })); return; } // репетитор писал один
          const min = Math.max(x[2], x[3]); L.push(Object.assign({}, base, { from: x[0], to: x[1], min, callMin: x[2], togMin: x[3], kind: x[2] ? 'call' : 'board', short: min < 3 }));
        });
        const rest = rm ? 0 : Math.max(cm[r] || 0, om[r] || 0) - sg[r].reduce((a, x) => a + Math.max(x[2], x[3]), 0);
        if (rest > 2) L.push(Object.assign({}, base, { from: null, to: null, min: rest, callMin: Math.max(0, (cm[r] || 0) - sg[r].reduce((a, x) => a + x[2], 0)), togMin: 0, kind: (cm[r] || 0) > sg[r].reduce((a, x) => a + x[2], 0) ? 'call' : 'board', short: false }));
      } else if (cm[r] || om[r]) L.push(Object.assign({}, base, { from: null, to: null, min: Math.max(cm[r] || 0, om[r] || 0), callMin: cm[r] || 0, togMin: om[r] || 0, kind: cm[r] ? 'call' : 'board', short: Math.max(cm[r] || 0, om[r] || 0) < 3 }));
      else L.push(Object.assign({}, base, { from: null, to: null, min: 0, callMin: 0, togMin: 0, kind: d.tm ? 'alone' : (call[r] ? 'call' : 'old'), short: false }));
    }
    L.sort((a, b) => (a.from == null ? 1e4 : a.from) - (b.from == null ? 1e4 : b.from) || a.name.localeCompare(b.name));
    if (L.length) days.push({ day: k, timed: !!d.tm, exact: !!d.sg, lessons: L });
  }
  return { from, to, days, teachers: [owner(), ...teachersOnly()].map(t => ({ id: t.id, name: tn[t.id] })) };
}
// Pin the pilot to a server-side account ID and login. Missing or invalid
// settings disable just this feature, including after a login is reassigned.
const teamPilot = (() => {
  const file = path.join(DIR, '_team-pilot.json');
  try {
    const {id,login} = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (validId(id) && id !== 'owner' && typeof login === 'string' && LOGIN.test(login)
        && byId(id)?.login === login && byLogin(login)?.id === id) return {id,login};
  } catch (e) {
    if (e.code !== 'ENOENT') console.error('Team pilot disabled: invalid settings');
  }
  return null;
})();
const colleagueId = teamPilot?.id;
const pilot = t => !!(colleagueId && t && (t.id === 'owner' || t.id === colleagueId)
  && byId(colleagueId)?.login === teamPilot.login);
const teamFile = path.join(DIR, '_teams.json');
let spaces = colleagueId ? loadJSON(teamFile, []) : [];
const teamKey = () => crypto.randomBytes(16).toString('hex');
const teamStreams = new Set();
const teamEdits = new Set(['stroke','erase','image','imgset','strokeset']);
const teamSignals = new Set(['cursor','laser','live']);
function teamMember(w,id) {
  return w.owner === id || (w.guest === id && w.accepted);
}
function teamResource(g) {
  const pupil = index.students.find(s => s.id === g.sid && s.owner === g.by);
  if (!pupil) return;
  const r = room(g.sid);
  if (!r) return;
  const folder = g.folder && r.s.folders?.find(f => f.id === g.folder);
  if (g.folder && !folder) return;
  const pages = g.all ? r.s.pages : r.s.pages.filter(p => folder ? p.f === g.folder && !g.except?.includes(p.id) : p.id === g.page);
  return {r,pages,folder,pupil};
}
// Cache only the opaque identifier, never membership or page access.
const teamRoomIds=new WeakMap();
function teamRoomGrant(w,sid){
  let keys=teamRoomIds.get(w);
  if(!keys){keys=new Map();teamRoomIds.set(w,keys);}
  if(!keys.has(sid))keys.set(sid,h256(sign('team-room:'+w.id+':'+sid)).slice(0,32));
  return {by:w.owner,sid,all:true,key:keys.get(sid)};
}
function teamPage(req,key,page) {
  const t = auth(req);
  if (!pilot(t)) return;
  for (const w of spaces) {
    if (!teamMember(w,t.id)) continue;
    const g = w.grants.find(g => g.key === key) || teamGrants(w).find(g=>g.key===key);
    if (!g || !teamMember(w,g.by)) continue;
    const resource = teamResource(g);
    const pg = resource?.pages.find(p => p.id === page);
    if (pg) return {r:resource.r,pg,t,pupilName:resource.pupil.name};
  }
}
// Only explicitly added sources and current members of added groups expand to all pages.
// Historical individual page/folder shares never expand to unrelated pages.
function teamGrants(w){
  if(!w.pins?.length)return w.grants;
  const ids=new Set(teamSidebar(w,true).map(s=>s.id));
  const result=w.grants.filter(g=>g.by!==w.owner||!ids.has(g.sid));
  for(const sid of ids)result.push(teamRoomGrant(w,sid));
  return result;
}
function teamSidebar(w,autoOnly=false) {
  const own=new Map(index.students.filter(s=>s.owner===w.owner).map(s=>[s.id,s]));
  const pins=new Set(w.pins||[]);
  const ids=new Set(pins);
  for(const id of ids){
    const group=own.get(id);
    if(group?.type==='group')for(const child of group.members||[]){
      const pupil=own.get(child);
      if(pupil && pupil.type!=='group')ids.add(child);
    }
  }
  if(!autoOnly)for(const g of w.grants)if(g.by===w.owner)ids.add(g.sid);
  return [...ids].filter(id=>own.has(id)).map(id=>{
    const s=own.get(id);
    return {id,name:s.name,group:s.type==='group',pinned:pins.has(id)};
  });
}
function teamState(me) {
  const peer = byId(me.id === 'owner' ? colleagueId : 'owner');
  return {peer:peer.name || peer.login, spaces:spaces.filter(w => w.owner === me.id || w.guest === me.id).map(w => {
    const mine = w.owner === me.id;
    const grants = [], shared = new Map();
    if (teamMember(w,me.id)) for (const g of teamGrants(w)) {
      const resource = teamResource(g);
      if (!resource) continue;
      const {pages,folder,pupil}=resource;
      // Only relate resources already shared in this space. Room IDs stay private.
      if (!shared.has(pupil.id)) shared.set(pupil.id,{pupil,keys:[]});
      shared.get(pupil.id).keys.push(g.key);
      grants.push({key:g.key, bucket:shared.get(pupil.id).keys[0], source:g.by===me.id?pupil.id:undefined, removable:!g.all && (mine || g.by === me.id),
        label:(pupil.type === 'group' ? 'Группа · ' : '') + pupil.name,
        folder:folder?.name, partial:!!folder && pages.length<resource.r.s.pages.filter(p=>p.f===g.folder).length, pages:pages.map(p => ({id:p.id,title:p.title}))});
    }
    const groups=[];
    for (const {pupil,keys} of shared.values()) {
      if (pupil.type!=='group') continue;
      const children=[];
      for (const id of new Set(pupil.members || [])) {
        const child=shared.get(id);
        if (child && child.pupil.owner===pupil.owner && child.pupil.type!=='group') children.push(child.keys);
      }
      groups.push({keys,children});
    }
    const link=mine && w.link?.expires>Date.now() ? {code:w.link.code,expires:w.link.expires} : undefined;
    return {id:w.id,name:w.name,mine,invited:!!w.guest,accepted:w.accepted,grants,groups,link,sidebar:mine?teamSidebar(w):undefined};
  })};
}
function teamSelection(w,sid) {
  const {pages,folders=[]}=room(sid).s;
  const grants=w.grants.filter(g=>g.by===w.owner && g.sid===sid);
  const items=pages.map(({id,title,f})=>({id,title,f,
    checked:grants.some(g=>g.page===id || (g.folder && g.folder===f && !g.except?.includes(id)))}));
  const groups=folders.map(({id,name})=>({id,name,checked:grants.some(g=>g.folder===id)}));
  return {pages:items,folders:groups,revision:h256(JSON.stringify([items,groups,grants]))};
}
function teamAdmin(req,res,u,me) {
  const deny = () => {res.writeHead(403);res.end()};
  if (!pilot(me)) return deny();
  res.setHeader('Cache-Control','no-store');
  const own = sid => index.students.find(s => s.id === sid && s.owner === me.id);
  if (req.method === 'GET') {
    const sid=u.searchParams.get('source');
    if (!sid) return json(res,teamState(me));
    if (!own(sid)) return deny();
    if (u.searchParams.has('space')) {
      const w=spaces.find(x=>x.owner===me.id && x.id===u.searchParams.get('space'));
      if (!w) return deny();
      const selection=teamSelection(w,sid);
      if(own(sid).type==='group')selection.roster=[...new Set(membersOf(sid))].map(own)
        .filter(Boolean).map(({id,name})=>({id,name}));
      return json(res,selection);
    }
    const {pages,folders} = room(sid).s;
    return json(res,{pages:pages.map(({id,title})=>({id,title})),folders:folders||[]});
  }
  if (req.method !== 'POST') return deny();
  body(req,res,256000,j=>{
    if (!j || auth(req)?.id !== me.id || !pilot(me)) return deny();
    const next = JSON.parse(JSON.stringify(spaces));
    const viaLink=j.t==='previewLink'||j.t==='joinLink';
    const target=me.id==='owner'?colleagueId:'owner';
    const w=viaLink ? next.find(x=>x.owner===target && !x.guest && x.link?.guest===me.id &&
      x.link.expires>Date.now() && x.link.code===j.code) : next.find(x=>x.id===j.space);
    const name=String(j.name||'').trim().slice(0,80);
    const mine=w?.owner===me.id;
    const error=error=>json(res,{error});
    if (j.t==='create') {
      if (!name || next.length>=50) return error('Укажите название. Максимум 50 команд.');
      next.push({id:teamKey(),owner:me.id,name,grants:[],accepted:false});
    } else if (viaLink) {
      if (!w) return error('Ссылка недействительна, уже использована или предназначена для другого аккаунта.');
      if (j.t==='previewLink') return json(res,{space:w.id,name:w.name,from:byId(target).login});
      w.guest=me.id;w.accepted=true;delete w.link;
    } else if (!w) return deny();
    else if (j.t==='deleteTeam' && mine) {
      next.splice(next.indexOf(w),1);
    } else if (j.t==='createLink' && mine && !w.guest) {
      w.link={code:teamKey(),guest:target,expires:Date.now()+7*86400000};
    } else if (j.t==='cancelLink' && mine) {
      delete w.link;
    } else if (j.t==='invite' && mine && !w.guest) {
      const login=String(j.login||'').trim().toLowerCase();
      if (!login || byLogin(login)?.id!==target) return error('Проверьте логин. Пока доступны только два тестовых кабинета.');
      w.guest=target;delete w.link;
    } else if (j.t==='accept' && w.guest===me.id) w.accepted=true;
    else if (j.t==='revoke' && (mine || w.guest===me.id)) {
      delete w.guest; w.accepted=false;
      w.grants=w.grants.filter(g=>g.by===w.owner);
    } else if (!teamMember(w,me.id)) return deny();
    else if (j.t==='sidebar' && mine) {
      if(!own(j.sid)||typeof j.pin!=='boolean')return deny();
      const pins=new Set(w.pins||[]);
      if(j.pin)pins.add(j.sid);else pins.delete(j.sid);
      if(pins.size>200)return error('На панели уже 200 групп и учеников.');
      w.pins=[...pins];
    }
    else if (j.t==='selection' && mine) {
      if (!Array.isArray(j.changes) || !j.changes.length || j.changes.length>200) return deny();
      const seen=new Set();
      for (const change of j.changes) {
        const sid=change?.sid;
        if (!own(sid) || seen.has(sid)) return deny();
        seen.add(sid);
        if(change.group && (own(change.group)?.type!=='group'||!membersOf(change.group).includes(sid)))
          return error('Состав группы изменился. Обновите список.');
        if(change.group && change.pages?.length && !w.pins?.includes(change.group)){
          w.pins=[...(w.pins||[]),change.group];
        }
        const current=teamSelection(w,sid);
        if (change.revision!==current.revision) return error('Список досок или доступ изменился. Обновите команду и повторите выбор.');
        for (const type of ['folders','pages']) {
          if (!Array.isArray(change[type]) || change[type].length>current[type].length ||
              !change[type].every(id=>current[type].some(x=>x.id===id))) return deny();
        }
        const folders=new Set(change.folders), pages=new Set(change.pages);
        const old=w.grants.filter(g=>g.sid===sid && g.by===me.id);
        w.grants=w.grants.filter(g=>!old.includes(g));
        const add=(type,id,extra={})=>w.grants.push({key:old.find(g=>g[type]===id)?.key||teamKey(),
          by:me.id,sid,[type]:id,...extra});
        for (const folder of folders) {
          const except=current.pages.filter(p=>p.f===folder && !pages.has(p.id)).map(p=>p.id);
          add('folder',folder,{except});
        }
        for (const p of current.pages) if (pages.has(p.id) && !folders.has(p.f)) add('page',p.id);
      }
      if(w.grants.length>200)return error('В команде помещается до 200 папок и отдельных досок. Объедините доски в папки.');
    }
    else if (j.t==='remove') {
      const g=w.grants.find(g=>g.key===j.key);
      if (!g || (!mine && g.by!==me.id)) return deny();
      w.grants=w.grants.filter(x=>x!==g);
    } else if (['share','new'].includes(j.t)) {
      if (!own(j.sid) || (!mine && j.t!=='new')) return deny();
      const covered=mine&&teamGrants(w).some(g=>g.all&&g.sid===j.sid);
      if (!covered&&w.grants.length>=200) return error('В команде уже 200 ресурсов.');
      const r=room(j.sid), g={key:teamKey(),by:me.id,sid:j.sid};
      if (j.t==='new') {
        if (!name) return error('Укажите название доски.');
        const op={t:'addPage',id:'p'+teamKey(),title:name,c:1};
        if (!apply(r.s,op)) return error('Не удалось создать доску. Проверьте лимит листов.');
        save(r); bcast(r,op); g.page=op.id;
      } else if (j.folder && r.s.folders?.some(f=>f.id===j.folder)) g.folder=j.folder;
      else if (r.s.pages.some(p=>p.id===j.page)) g.page=j.page;
      else return deny();
      if (w.grants.some(x=>x.sid===g.sid && x.page===g.page && x.folder===g.folder))
        return error('Уже добавлено.');
      if(!covered)w.grants.push(g);
    } else return deny();
    writeAtomic(teamFile,JSON.stringify(next)); spaces=next;
    for (const stream of teamStreams) stream.check();
    json(res,teamState(me));
  },true);
}
function teamBoard(req,res,key,page,action) {
  const deny=()=>{res.writeHead(403);res.end()};
  const access=()=>teamPage(req,key,page);
  const a=access();
  if (!a) return deny();
  const {r,pg,t}=a;
  if (action==='events' && req.method==='GET') {
    res.writeHead(200,{'Content-Type':'application/x-ndjson','Cache-Control':'no-store','X-Accel-Buffering':'no'});
    const send=o=>res.write(JSON.stringify(o)+'\n');
    const close=()=>{clearInterval(timer);teamStreams.delete(stream);r.teamStreams.delete(stream)};
    const stream={page,send,check(){
      if (access()?.r===r) return true;
      close();send({t:'revoked'});res.end();return false;
    }};
    const timer=setInterval(()=>{if(stream.check())res.write('\n')},15000);
    (r.teamStreams ||= new Set()).add(stream);teamStreams.add(stream);
    res.on('close',close);
    send({t:'init',call:[],nt:1,name:a.pupilName+' · '+(pg.title||'Доска'),s:{pages:[{...pg,f:undefined}],folders:[],
      strokes:{[page]:r.s.strokes[page]||{}},images:{[page]:r.s.images[page]||{}}}});
    return;
  }
  if (action!=='op' || req.method!=='POST') return deny();
  body(req,res,1.2e6,op=>{
    if (access()?.r!==r || op?.page!==page || !(teamSignals.has(op.t)||teamEdits.has(op.t))) return deny();
    if (op.t==='cursor') op.label=t.name||t.login;
    const id=req.headers['x-board-change'];
    const track=teamEdits.has(op.t)&&/^[a-f0-9]{32}$/.test(id||'');
    if (track && r.acceptedChanges.has(id)) {res.writeHead(204,{'X-Board-Change-Replayed':'1'});return res.end()}
    if (!apply(r.s,op)) {res.writeHead(400);return res.end()}
    if (track) {
      r.acceptedChanges.add(id);
      if (r.acceptedChanges.size>2048) r.acceptedChanges.delete(r.acceptedChanges.values().next().value);
    }
    if (teamEdits.has(op.t)) save(r);
    bcast(r,op);res.writeHead(204);res.end();
  },true);
}

function admin(req, res, u) {
  const me = auth(req);
  if (!me) { res.writeHead(ADMIN || teachersOnly().length ? 401 : 503); return res.end(); }
  if (u.pathname === '/api/admin/team') return teamAdmin(req,res,u,me);
  const mine = () => index.students.filter(s => s.owner === me.id);
  const isOwner = me.id === 'owner';
  statSeen(me.id); tSeen[me.id] = Date.now(); // кабинет открыт — раз в минуту он сам обращается к серверу
  if (req.method === 'GET' && u.pathname === '/api/admin/me') return json(res, pilot(me) ? {...who(me),teams:true} : who(me));
  if(req.method==='GET'&&u.pathname==='/api/admin/call-reports'){
    if(!isOwner){res.writeHead(403);return res.end()}
    res.setHeader('Cache-Control','private, no-store');return json(res,reportView(u.searchParams.get('day')))
  }
  if(req.method==='GET'&&u.pathname==='/api/admin/quality'){
    if(!isOwner){res.writeHead(403);return res.end()}
    if(u.searchParams.has('audioAt')){
      res.setHeader('Cache-Control','private, no-store');
      return json(res,readDirections(Number(u.searchParams.get('audioAt'))))
    }
    trimQuality();res.setHeader('Cache-Control','private, no-store');return json(res,qualityRows.slice(-400).reverse())
  }
  if(req.method==='GET'&&u.pathname==='/api/admin/storage'){
    if(!isOwner){res.writeHead(403);return res.end()}
    return storageStats(res)
  }
  if (req.method === 'GET' && u.pathname === '/api/admin/stats') { // статистика сайта — только владельцу
    if (!isOwner) { res.writeHead(403); return res.end(); }
    return json(res, siteStats());
  }
  if (req.method === 'GET' && u.pathname === '/api/admin/lessons') { // уроки по дням: владелец — любого репетитора или всех, остальные — свои
    const D = /^\d{4}-\d{2}-\d{2}$/, f = String(u.searchParams.get('from') || ''), t = String(u.searchParams.get('to') || '');
    if (!D.test(f) || !D.test(t)) { res.writeHead(400); return res.end(); }
    const q = String(u.searchParams.get('tid') || '');
    return json(res, lessonsReport(f, t, isOwner ? (q && q !== 'all' ? q : null) : me.id));
  }
  if (req.method === 'GET' && u.pathname === '/api/admin/students') return json(res, mine());
  if (u.pathname === '/api/admin/ref') return refAdmin(req, res, me);
  if (u.pathname === '/api/admin/stickers') return stickerAdmin(req, res, me);
  if (u.pathname === '/api/admin/ring') return ringAdmin(req, res, me);
  if (req.method === 'GET' && u.pathname === '/api/admin/trash') return json(res, index.trash.filter(x => x.owner === me.id && !index.students.some(y => y.id === x.id)).map(x => ({ id: x.id, name: x.name, type: x.type || '', del: x.del, left: Math.max(0, x.del + TRASH_MS - Date.now()) })));
  if (u.pathname === '/api/admin/hw' || u.pathname === '/api/admin/hw-pending' || u.pathname === '/api/admin/hw-rep' || u.pathname === '/api/admin/hw-draft' || u.pathname === '/api/admin/tk') {
    try { return hwTeacher(req, res, u, me); } catch (e) { return hwUnavailable(res, e); }
  }
  if (u.pathname === '/api/admin/tg' || u.pathname === '/api/admin/tg-student') return tgAdmin(req, res, u, me);
  if (u.pathname === '/api/admin/trn') return trAdmin(req, res, u, me);
  if (u.pathname === '/api/admin/ms') { // перенос из OneNote: «ID приложения» Microsoft (не секрет; вход и чтение записей идут из браузера репетитора)
    if (req.method === 'GET') return json(res, { client: MSC.client || '' });
    if (!isOwner) { res.writeHead(403); return res.end(); }
    return body(req, res, 2000, j => { const c = String(j.client || '').trim().toLowerCase();
      if (c && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(c)) return json(res, { error: 'Это не похоже на «Идентификатор приложения (клиента)» — он вида 1234abcd-…-…' });
      MSC.client = c; fs.writeFileSync(MSCF, JSON.stringify(MSC)); json(res, { client: c }); });
  }
  if (req.method === 'POST' && u.pathname === '/api/admin/import') return body(req, res, 40e6, j => { // доски пачкой (перенос из OneNote): addPage, stroke, image, pageCont
    const st = index.students.find(x => x.id === String(j.sid || '') && x.owner === me.id);
    if (!st || !Array.isArray(j.ops) || j.ops.length > 20000) { res.writeHead(400); return res.end(); }
    const r = room(st.id); let ok = 0, bad = 0;
    for (const op of j.ops) {
      if (!op || !['addPage', 'stroke', 'image', 'pageCont', 'title'].includes(op.t)) { bad++; continue; }
      if (apply(r.s, op)) { ok++; bcast(r, op); } else bad++;
    }
    save(r); json(res, { ok, bad });
  });
  if (u.pathname === '/api/admin/sched') return schedAdmin(req, res, me, id => index.students.find(x => x.id === id && x.owner === me.id));
  if (req.method === 'GET' && u.pathname === '/api/admin/backup') return backupOut(req, res, u, mine());
  if (u.pathname === '/api/admin/model') {
    if (!isOwner) { res.writeHead(403); return res.end(); }
    if (req.method === 'POST') { MOD.v++; fs.writeFileSync(MF, JSON.stringify(MOD)); }
    return json(res, { path: '/m/' + modelCode() });
  }
  if (req.method === 'GET' && u.pathname === '/api/admin/teachers') {
    if (!isOwner) { res.writeHead(403); return res.end(); }
    return json(res, {
      teachers: teachersOnly().map(t => ({ id: t.id, name: t.name, login: t.login, created: t.created, students: index.students.filter(s => s.owner === t.id).length })),
      invites: T.invites.filter(i => !i.used && Date.now() - i.created < 14 * 864e5).map(i => ({ code: i.code, created: i.created }))
    });
  }
  if (req.method === 'POST' && u.pathname === '/api/admin/op') return body(req, res, 60e6, j => {
    const nm = String(j.name || '').trim().slice(0, 60);
    const own = id => index.students.find(x => x.id === id && x.owner === me.id);
    // --- аккаунт ---
    if (j.t === 'passwd') {
      if (!checkPw(me, String(j.old || ''))) return json(res, { error: 'Текущий пароль указан неверно' });
      const p = String(j.password || '');
      if (p.length < 8 || p.length > 200) return json(res, { error: 'Новый пароль должен быть не короче 8 символов' });
      return json(res, { token: makeToken(setPw(me, p)) });
    }
    if (j.t === 'email-set') { // привязать почту: проверяем пароль, шлём код
      if (!checkPw(me, String(j.password || ''))) return json(res, { error: 'Пароль указан неверно' });
      const e = String(j.email || '').trim().toLowerCase();
      if (!EMAIL.test(e)) return json(res, { error: 'Проверьте адрес почты' });
      const o = byEmail(e); if (o && o.id !== me.id) return json(res, { error: 'Эта почта уже привязана к другому аккаунту' });
      if (!mailOn()) return json(res, { error: 'Отправка писем пока не настроена владельцем сайта' });
      if (Date.now() - (lastMail.get(me.id) || 0) < 60e3) return json(res, { error: 'Подождите минуту перед повторной отправкой письма' });
      const rec = recOf(me), code = String(crypto.randomInt(100000, 1000000));
      rec.emailPend = { email: e, h: h256(code), exp: Date.now() + 30 * 60e3, n: 0 }; saveT(); lastMail.set(me.id, Date.now());
      return sendMail(e, 'Код подтверждения: ' + code + ' — УчиДоска', 'Здравствуйте, ' + me.name + '!\n\nВаш код подтверждения почты: ' + code + '\n\nВведите его в кабинете УчиДоски. Код действует 30 минут.\nЕсли вы ничего не делали — просто удалите письмо.')
        .then(() => json(res, { ok: true }), e2 => {
          if (rec.emailPend && rec.emailPend.h === h256(code)) { delete rec.emailPend; saveT(); }
          json(res, { error: 'Письмо не отправилось: ' + e2.message }); });
    }
    if (j.t === 'email-confirm') {
      const rec = recOf(me), P = rec && rec.emailPend;
      if (!P || P.exp < Date.now() || P.n >= 5) return json(res, { error: 'Код устарел. Отправьте новый.' });
      if (h256(String(j.code || '').trim()) !== P.h) { P.n++; saveT(); return json(res, { error: 'Код неверный' + (P.n >= 5 ? '. Отправьте новый.' : '') }); }
      const o = byEmail(P.email); if (o && o.id !== me.id) return json(res, { error: 'Эта почта уже привязана к другому аккаунту' });
      rec.email = P.email; delete rec.emailPend; saveT(); return json(res, { email: rec.email });
    }
    if (j.t === 'email-del') {
      if (!checkPw(me, String(j.password || ''))) return json(res, { error: 'Пароль указан неверно' });
      const rec = recOf(me); if (rec) { delete rec.email; delete rec.emailPend; saveT(); } return json(res, { email: '' });
    }
    if (j.t === 'mail-get' || j.t === 'mail-set' || j.t === 'mail-test') { // настройка отправки писем — только владелец
      if (!isOwner) { res.writeHead(403); return res.end(); }
      if (j.t === 'mail-set') {
        const host = String(j.host || '').trim().toLowerCase(), user = String(j.user || '').trim(), from = String(j.from || user).trim();
        if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host) || !user || user.length > 200 || /[\s\x00-\x1f\x7f]/.test(user) || !EMAIL.test(from)) return json(res, { error: 'Проверьте почтовый сервер, SMTP-логин и адрес отправителя' });
        const pass = j.pass ? String(j.pass).slice(0, 200) : (host === MAIL.host && user === MAIL.user ? MAIL.pass : '');
        if (!pass) return json(res, { error: 'Введите пароль приложения или SMTP-ключ для этого сервиса' });
        MAIL = { host, port: 465, user, from, pass, name: 'УчиДоска' };
        fs.writeFileSync(MAILF, JSON.stringify(MAIL), { mode: 0o600 });
      }
      if (j.t === 'mail-test') {
        const to = String(j.to || me.email || MAIL.from || MAIL.user).trim();
        if (!EMAIL.test(to)) return json(res, { error: 'Укажите адрес получателя проверочного письма' });
        return sendMail(to, 'Проверка почты — УчиДоска', 'Это проверочное письмо. Если вы его читаете — отправка писем с сайта работает.')
          .then(() => json(res, { ok: true, to }), e2 => json(res, { error: e2.message }));
      }
      return json(res, { host: MAIL.host || '', user: MAIL.user || '', from: MAIL.from || MAIL.user || '', set: mailOn() });
    }
    if (j.t === 'myname') { // своё имя (видно в кабинете, статистике и сообщениях)
      if (!nm) return json(res, { error: 'Введите имя' });
      let rec = T.teachers.find(x => x.id === me.id);
      if (!rec && me.id === 'owner') { rec = { id: 'owner', login: 'admin' }; T.teachers.push(rec); }
      if (!rec) return json(res, { error: 'Не получилось' });
      rec.name = nm; saveT(); return json(res, { name: nm });
    }
    if (j.t === 'myring') { // звук звонка репетитора — сразу у всех открытых досок его учеников
      if (!RING_ON(me)) { res.writeHead(403); return res.end(); }
      const k = String(j.k || ''), rec = ringRec(me);
      if (!rec) return json(res, { error: 'Не получилось' });
      if (k === 'own' ? !rec.ringf : !RINGS.includes(k) && !memes().some(m => m.k === k)) return json(res, { error: 'Такого звука нет' });
      rec.ring = k; saveT(); return json(res, ringBcast(me.id));
    }
    if (j.t === 'mysubj') { // какие предметы ведёт репетитор (можно несколько)
      const skip = j.skip === true;
      const sj = (Array.isArray(j.subj) ? j.subj : []).map(String).filter((x, i, a) => SUBJ.includes(x) && a.indexOf(x) === i);
      if (!skip && !sj.length) return json(res, { error: 'Отметьте хотя бы один предмет' });
      const rec = T.teachers.find(x => x.id === me.id);
      if (!rec && !isOwner) return json(res, { error: 'Не получилось' });
      const updated = { ...(rec || { id: me.id, login: me.login }), subjPromptDismissed: true };
      if (!skip) updated.subj = sj;
      const next = { ...T, teachers: rec ? T.teachers.map(x => x === rec ? updated : x) : [...T.teachers, updated] };
      try { writeAtomic(TF, JSON.stringify(next)); } catch (e) { res.writeHead(503); return res.end(); }
      T = next;
      if (!skip) index.students.filter(x => x.owner === me.id).forEach(x => { const r = rooms[x.id]; if (r) bcast(r, { t: 'calc', k: 'all', on: calcAll(x.id) }); });
      return json(res, { subj: updated.subj || null, subjPromptDismissed: true });
    }
    if (['invite', 'invite-del', 'teacher-del', 'teacher-reset'].includes(j.t)) {
      if (!isOwner) { res.writeHead(403); return res.end(); }
      if (j.t === 'invite') {
        if (T.invites.filter(i => !i.used).length >= 50) T.invites = T.invites.filter(i => i.used || Date.now() - i.created < 14 * 864e5);
        const code = crypto.randomBytes(12).toString('base64url');
        T.invites.push({ code, created: Date.now() }); saveT(); return json(res, { code });
      }
      if (j.t === 'invite-del') { T.invites = T.invites.filter(i => i.code !== j.code); saveT(); return json(res, { ok: true }); }
      const t = teachersOnly().find(x => x.id === j.id);
      if (!t) return json(res, { error: 'Преподаватель не найден' });
      if (j.t === 'teacher-reset') { const p = randPw(); setPw(t, p); return json(res, { password: p }); }
      index.students.filter(s => s.owner === t.id).forEach(s => dropRoom(s.id)); // teacher-del: вместе с его учениками
      index.students = index.students.filter(s => s.owner !== t.id); saveIndex();
      T.teachers = T.teachers.filter(x => x.id !== t.id); saveT(); return json(res, { ok: true });
    }
    // --- ученики ---
    if (j.t === 'add' && nm) {
      if (mine().length >= 300) return json(res, { error: 'Слишком много учеников' });
      const id = crypto.randomBytes(6).toString('hex');
      index.students.push({ id, name: nm, color: COLORS[mine().length % COLORS.length], owner: me.id });
      saveIndex(); save(room(id));
    } else if (j.t === 'group-add' && nm) {
      if (mine().length >= 300) return json(res, { error: 'Слишком много учеников и групп' });
      const id = crypto.randomBytes(6).toString('hex'), mem = (Array.isArray(j.members) ? j.members : []).map(String).filter(m => own(m) && !isGroup(m));
      index.students.push({ id, name: nm, color: '#6a3fc4', owner: me.id, type: 'group', members: [...new Set(mem)] });
      saveIndex(); save(room(id));
    } else if (j.t === 'group-set') {
      const g = own(j.id); if (!g || g.type !== 'group') return json(res, { error: 'Группа не найдена' });
      if (nm) g.name = nm;
      if (Array.isArray(j.members)) g.members = [...new Set(j.members.map(String).filter(m => own(m) && !isGroup(m)))];
      if (g.lockedPupils) g.lockedPupils = g.lockedPupils.filter(id => g.members.includes(id));
      saveIndex();
      if (rooms[g.id]) bcast(rooms[g.id], { t: 'accessChanged' });
    } else if (j.t === 'order' && Array.isArray(j.ids)) { // порядок учеников и групп в списке (перетаскивание)
      const pos = new Map(j.ids.slice(0, 400).map((id, i) => [String(id), i]));
      const my = index.students.filter(s => s.owner === me.id).map((s, i) => [s, pos.has(s.id) ? pos.get(s.id) : 1e6 + i]).sort((a, b) => a[1] - b[1]).map(x => x[0]);
      let k = 0; index.students = index.students.map(s => s.owner === me.id ? my[k++] : s); saveIndex();
    } else if (j.t === 'boardAccess') {
      const s = own(j.id);
      if (req.headers['x-group-tag'] || !s || typeof j.locked !== 'boolean' || !(s.type === 'group' ? membersOf(s.id) : [s.id]).includes(j.student))
        return json(res, { error: 'Ученик не найден' });
      const ids = new Set(s.lockedPupils || []);
      if (j.locked) ids.add(j.student); else ids.delete(j.student);
      s.lockedPupils = [...ids];
      saveIndex();
      if (rooms[s.id]) bcast(rooms[s.id], { t: 'accessChanged' });
      return json(res, { ok: true });
    } else if (j.t === 'copyBoard') { // копия доски другому своему ученику (или группе): новая доска в его списке
      const a = own(String(j.from || '')), b = own(String(j.to || ''));
      if (!a || !b) return json(res, { error: 'Ученик не найден' });
      const ra = room(a.id), rb = room(b.id), pg = ra && ra.s.pages.find(p => p.id === j.page);
      if (!pg || !rb) return json(res, { error: 'Доска не найдена' });
      if (rb.s.pages.length >= 200) return json(res, { error: 'У ученика уже 200 досок' });
      const nid = 'p' + crypto.randomBytes(5).toString('hex'), title = String(pg.title || 'Доска').slice(0, 80);
      const st = JSON.parse(JSON.stringify(ra.s.strokes[pg.id] || {})), im = JSON.parse(JSON.stringify(ra.s.images[pg.id] || {}));
      if (j.imagesOnly === true) {
        // Old homework reviews used the same r... IDs for prompts and solutions.
        // Follow their generated headings and answer markers in vertical order.
        const legacy = id => /^r[a-f0-9]{18}$/.test(id);
        const prompts = new Set();
        const blocks = [...Object.keys(st).filter(id => legacy(id) && st[id].k === 'text'),
          ...Object.keys(im).filter(legacy)];
        const top = id => st[id]?.pts[1] ?? im[id].y;
        let question = false;
        for (const id of blocks.sort((a,b) => top(a)-top(b))) {
          const label = st[id]?.s || '';
          if (/^Задача [0-9]+/.test(label) && st[id]?.c === '#6542ba') question = true;
          if (/^(Ответ ученика:|Правильный ответ|Решение ученика|Решение из сборника)/.test(label)) question = false;
          if (question) prompts.add(id);
        }
        for (const id of Object.keys(st)) {
          if (st[id].k !== 'text' || !(prompts.has(id) || /^(h[a-f0-9]{8}t|tr[a-f0-9]{20}label|task_[a-f0-9]{18})$/.test(id))) delete st[id];
        }
        for (const id of Object.keys(im)) if (/^(tc|tg|solution_|sticker_)/.test(id) || (legacy(id) && !prompts.has(id))) delete im[id];
      }
      rb.s.pages.push(Object.assign({ id: nid, title }, pg.paper ? { paper: pg.paper } : {}, pg.ruling ? { ruling: pg.ruling } : {}, pg.infinite ? { c: 1, infinite: true } : pg.c ? { c: 1 } : {})); rb.s.strokes[nid] = st; rb.s.images[nid] = im; save(rb);
      bcast(rb, { t: 'addPage', id: nid, title, c: pg.c ? 1 : 0, infinite: pg.infinite, paper: pg.paper, ruling: pg.ruling }); bcast(rb, { t: 'pageData', id: nid, strokes: st, images: im }); // открытая у ученика доска получит копию сразу
      return json(res, { ok: true, page: nid, name: b.name });
    } else if (j.t === 'rename' && nm) {
      const s = own(j.id); if (s) { s.name = nm; saveIndex(); }
    } else if (j.t === 'delete') { // в корзину: 7 дней можно вернуть
      const s = own(j.id);
      if (s) {
        const groups = index.students.filter(g => Array.isArray(g.members) && g.members.includes(j.id)).map(g => g.id);
        index.students = index.students.filter(x => x.id !== j.id); index.students.forEach(g => { if (g.members) g.members = g.members.filter(m => m !== j.id); });
        index.trash = index.trash.filter(x => x.id !== j.id); index.trash.push(Object.assign({}, s, { del: Date.now(), groups })); saveIndex();
        const r = rooms[j.id];
        if (r) { // несохранённое — сразу на диск, открытые доски закрываем
          if (r.pend) { clearTimeout(r.timer); r.timer = null; r.wn = (r.wn || 0) + 1; try { writeAtomic(path.join(DIR, j.id + '.json'), JSON.stringify(r.s)); r.pend = false; } catch (e) { console.error('trash save ' + j.id + ': ' + e.message); } }
          r.clients.forEach(c => c.end()); delete rooms[j.id];
        }
      }
    } else if (j.t === 'trash-restore' || j.t === 'trash-purge') {
      const x = index.trash.find(y => y.id === j.id && y.owner === me.id);
      if (!x) return json(res, { error: 'В корзине такого нет' });
      index.trash = index.trash.filter(y => y !== x);
      if (j.t === 'trash-purge') { saveIndex(); if (!index.students.some(y => y.id === x.id)) dropRoom(x.id); }
      else if (!index.students.some(y => y.id === x.id)) {
        const s = Object.assign({}, x); delete s.del; delete s.groups;
        if (s.type === 'group') s.members = (s.members || []).filter(m => own(m) && !isGroup(m));
        else (x.groups || []).forEach(gid => { const g = own(gid); if (g && Array.isArray(g.members) && !g.members.includes(s.id)) g.members.push(s.id); }); // обратно в свои группы
        index.students.push(s); saveIndex();
      } else saveIndex();
    } else if (j.t === 'restore' && j.data && j.data.index && Array.isArray(j.data.index.students)) {
      const taken = new Set(index.students.filter(s => s.owner !== me.id).map(s => s.id)); // чужих учеников копия не трогает
      const inc = j.data.index.students.filter(s => RID.test(String(s.id)) && !taken.has(s.id))
        .map(s => Object.assign({ id: s.id, name: String(s.name || '').slice(0, 60), color: String(s.color || '#888').slice(0, 9), owner: me.id }, s.type === 'group' ? { type: 'group', members: (Array.isArray(s.members) ? s.members : []).map(String).filter(m => RID.test(m)) } : {}));
      let todo = inc;
      if (j.merge) { // вернуть только недостающих, существующих не трогать
        const have = new Set(mine().map(x => x.id));
        todo = inc.filter(s => !have.has(s.id));
        index.students = index.students.concat(todo);
      } else index.students = index.students.filter(s => s.owner !== me.id).concat(inc);
      saveIndex();
      todo.forEach(s => {
        const st = (j.data.rooms || {})[s.id];
        if (!st || !Array.isArray(st.pages)) return;
        st.strokes = st.strokes || {}; st.images = st.images || {}; imgsOut(st);
        if (rooms[s.id]) { clearTimeout(rooms[s.id].timer); rooms[s.id].timer = null; rooms[s.id].wn = (rooms[s.id].wn || 0) + 1; rooms[s.id].pend = false; } // старая несохранённая версия не должна перетереть восстановленную
        writeAtomic(path.join(DIR, s.id + '.json'), JSON.stringify(st));
        if (rooms[s.id]) { rooms[s.id].s = st; bcast(rooms[s.id], { t: 'init', s: st, name: s.name }); }
      });
    } else { res.writeHead(400); return res.end(); }
    json(res, mine());
  });
  res.writeHead(404); res.end();
}

// The room URL and the client-provided teacher flag are not credentials.
function boardLocked(req, s, tag = req.headers['x-group-tag']) {
  if (!s) return true;
  if (!s.lockedPupils?.length || (!tag && auth(req)?.id === s.owner)) return false;
  if (s.type !== 'group') return s.lockedPupils.includes(s.id);
  const members = membersOf(s.id);
  if (!s.lockedPupils.some(id => members.includes(id))) return false;
  const pupil = groupStudent(req, s.id, tag);
  return !pupil || s.lockedPupils.includes(pupil.id);
}
function lessonStudent(req){
 const m=/(?:^|;\s*)ud_student=([a-z0-9]{4,32})\.(\d+)\.([\w-]+)(?:;|$)/.exec(req.headers.cookie||'');
 if(!m||+m[2]<=Date.now())return null;
 const s=index.students.find(v=>v.id===m[1]&&v.type!=='group');
 return s&&eq(m[3],sign('student:'+s.owner+':'+m[1]+'.'+m[2]))?s:null
}
const lessons=require('./lessons')({dir:DIR,auth,sign,student:lessonStudent,find:id=>index.students.find(v=>v.id===id),
 groups:groupsOf,members:membersOf,rooms,body,json});
http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (colleagueId) {
    if (u.pathname==='/team/closed') {
      res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
      return res.end('<!doctype html><meta name="viewport" content="width=device-width"><title>Доступ закрыт</title><main style="font:18px system-ui;margin:10vh auto;max-width:34em;padding:1em"><h2>Доступ к доске закрыт.</h2><a href="/t">Вернуться в кабинет</a></main>');
    }
    const shared = /^\/api\/team\/([0-9a-f]{32})\/([\w-]{1,40})\/(events|op)$/.exec(u.pathname);
    if (shared) return teamBoard(req,res,...shared.slice(1));
    if (/^\/team\/[0-9a-f]{32}\/[\w-]{1,40}$/.test(u.pathname)) return PAGE('board.html')(req,res);
  }
  if(u.pathname.startsWith('/lesson/'))return lessons.route(req,res,u);
  if(u.pathname==='/lesson-ui.js')return sendFile(req,res,path.join(__dirname,'lesson-ui.js'),'application/javascript');
  if (u.pathname.startsWith('/api/admin/')) return admin(req, res, u);
  if (['/api/login', '/api/register', '/api/invite', '/api/forgot', '/api/reset', '/api/signup/request', '/api/signup/resend', '/api/signup/confirm'].includes(u.pathname)) return account(req, res, u);
  if (u.pathname === '/noise-worklet.js') return sendFile(req,res,path.join(__dirname,'noise-worklet.js'),'text/javascript; charset=utf-8');
  if (u.pathname === '/rnnoise.wasm') return sendNoiseModel(req,res);
  if (u.pathname === '/rnnoise-license.txt') return sendFile(req,res,path.join(__dirname,'rnnoise-license.txt'),'text/plain; charset=utf-8');
  if (u.pathname === '/ring.js') return sendFile(req, res, path.join(__dirname, 'ring.js'), 'text/javascript; charset=utf-8'); // звуки звонка (доска и кабинет)
  if (u.pathname === '/references.js') return sendFile(req, res, path.join(__dirname, 'references.js'), 'text/javascript; charset=utf-8');
  if (u.pathname === '/calc.js') return sendFile(req, res, path.join(__dirname, 'calc.js'), 'text/javascript; charset=utf-8'); // калькулятор репетитора на доске
  if (u.pathname === '/pd.js') return sendFile(req, res, path.join(__dirname, 'pd.js'), 'text/javascript; charset=utf-8'); // окно согласия на обработку персональных данных (доска и кабинет ученика)
  if (u.pathname === '/pdf-pages.js') return sendFile(req, res, path.join(__dirname, 'pdf-pages.js'), 'text/javascript; charset=utf-8');
  if (u.pathname === '/three.module.js') return sendFile(req, res, path.join(__dirname, 'three.module.js'), 'text/javascript; charset=utf-8', 'public, max-age=86400'); // 3D-библиотека для airport.html — со своего сервера, без внешних CDN
  const pj = u.pathname.match(/^\/pdfjs\/(pdf(?:\.worker)?\.min\.mjs)$/);
  if (pj) { // pdf.js для просмотра сборников задач в кабинете преподавателя
    return sendFile(req, res, path.join(__dirname, pj[1]), 'text/javascript; charset=utf-8', 'public, max-age=86400');
  }
  const im = u.pathname.match(/^\/img\/([a-f0-9]{32}\.(png|jpg|webp|gif|mp4|webm))$/);
  if (im) { // картинка с доски: имя = хеш содержимого, поэтому браузер может хранить её у себя «вечно»
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
    const f = path.join(IMD, im[1]);
    return fs.stat(f, (e, st) => {
      if (e || !st.isFile()) { res.writeHead(404); return res.end(); }
      const ext = im[2], video = ext === 'mp4' || ext === 'webm';
      const h = { 'Content-Type': video ? 'video/' + ext : 'image/' + (ext === 'jpg' ? 'jpeg' : ext), 'Content-Length': st.size, 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' };
      let start = 0, end = st.size - 1, status = 200;
      if (video) {
        h['Accept-Ranges'] = 'bytes';
        const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
        if (range && (range[1] || range[2])) {
          start = range[1] ? Number(range[1]) : Math.max(0, st.size - Number(range[2]));
          if (range[1] && range[2]) end = Math.min(end, Number(range[2]));
          if (start > end) { res.writeHead(416, { 'Content-Range': 'bytes */' + st.size }); return res.end(); }
          status = 206; h['Content-Length'] = end - start + 1; h['Content-Range'] = 'bytes ' + start + '-' + end + '/' + st.size;
        }
      }
      res.writeHead(status, h);
      if (req.method === 'HEAD') return res.end();
      const stream = fs.createReadStream(f, status === 206 ? { start, end } : undefined);
      res.on('close', () => stream.destroy());
      stream.on('error', () => res.destroy()).pipe(res);
    });
  }
  if (u.pathname === '/api/img') { // картинку, скопированную со страницы чужого сайта, браузер сам скачать не может — скачиваем мы (только для открытых досок)
    const rr = String(u.searchParams.get('r') || '');
    if (!RID.test(rr) || !index.students.some(x => x.id === rr)) { res.writeHead(404); return res.end(); }
    const ip = ipOf(req), mn = Math.floor(Date.now() / 60000), q = imgRate.get(ip);
    if (q && q.m === mn && q.n >= 30) { res.writeHead(429); return res.end(); }
    imgRate.set(ip, q && q.m === mn ? { m: mn, n: q.n + 1 } : { m: mn, n: 1 }); if (imgRate.size > 2000) imgRate.clear();
    return imgFetch(String(u.searchParams.get('u') || ''), 0, (err, type, buf) => {
      if (err) { res.writeHead(422, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end(err); }
      // SVG остаётся картинкой; при открытии ссылки как страницы скрипты и доступ к origin доски запрещены.
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'" }); res.end(buf);
    });
  }
  if (u.pathname === '/api/ice') { // ключи TURN выдаём только тем, кто открыл существующую доску
    const rr = String(u.searchParams.get('r') || '');
    if (!RID.test(rr) || !room(rr)) { res.writeHead(404); return res.end(); }
    return iceServers().then(v => json(res, v));
  }
  if (req.method === 'POST' && u.pathname === '/api/log') { // ошибки скрипта у пользователей — в журнал сервера (journalctl -u board)
    const mn = Math.floor(Date.now() / 60000); if (logMin !== mn) { logMin = mn; logN = 0; }
    if (++logN > 60) { res.writeHead(204); return res.end(); }
    return body(req, res, 4000, j => { console.log('client-error', JSON.stringify(j).slice(0, 1500)); try { hmLog(j); } catch (e) {} res.writeHead(204); res.end(); });
  }
  if (req.method === 'POST' && u.pathname === '/api/hm') { // «датчики» доски (см. hmAdd)
    const mn = Math.floor(Date.now() / 60000); if (hmMin !== mn) { hmMin = mn; hmN = 0; }
    if (++hmN > 600) { res.writeHead(204); return res.end(); }
    return body(req, res, 2000, j => { try { hmAdd(j); } catch (e) {} res.writeHead(204); res.end(); });
  }
  const snp = u.pathname.match(/^\/api\/([a-z0-9]{4,32})\/snap$/);
  if (snp && req.method === 'POST') return snapPost(req, res, snp[1]);
  const cm = u.pathname.match(/^\/api\/([a-z0-9]{4,32})\/consent$/);
  if (cm) { // согласие на обработку персональных данных: даёт ученик 18+ или родитель, один раз — для доски и кабинета
    const s = index.students.find(x => x.id === cm[1]);
    if (!s) { res.writeHead(404); return res.end(); }
    if (req.method === 'GET') return json(res, { ok: s.type === 'group' || !!s.consent });
    if (req.method !== 'POST' || s.type === 'group') { res.writeHead(405); return res.end(); }
    return body(req, res, 500, j => {
      const w = j.who === 'parent' ? 'parent' : j.who === 'adult' ? 'adult' : null;
      if (!w) { res.writeHead(400); return res.end(); }
      if (!s.consent) { s.consent = { at: Date.now(), who: w, v: '2026-11-16' }; saveIndex(); }
      json(res, { ok: true });
    });
  }
  const hm = u.pathname.match(/^\/api\/([a-z0-9]{4,32})\/hw$/);
  if (hm) {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method === 'GET' && isGroup(hm[1])) {
      const s = groupStudent(req, hm[1], u.searchParams.get('u'));
      if (!s) { res.writeHead(403); return res.end(); }
      return json(res, { student: s.id, groupTag: groupTag(s), groups: groupsOf(s.id).map(g => ({ id: g.id, name: g.name })),
        pending: hwOf(s.id).list.filter(h => h.st === 'new').length });
    }
    try { return hwStudent(req, res, hm[1]); } catch (e) { return hwUnavailable(res, e); }
  }
  const trm = u.pathname.match(/^\/api\/([a-z0-9]{4,32})\/trn$/);
  if (trm) return trStudent(req, res, trm[1]);
  const tri = u.pathname.match(TR_IMAGE);
  if (tri) { // картинки задач тренажёра (условия без ответов)
    if (!eq(u.searchParams.get('key') || '', sign('trainer-image:' + u.pathname))) { res.writeHead(404); return res.end(); }
    const f = path.join(TRD, tri[1], tri[2]);
    if (!fs.existsSync(f)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'image/' + (tri[3] === 'jpg' ? 'jpeg' : tri[3]), 'Cache-Control': 'private, max-age=604800' });
    return fs.createReadStream(f).pipe(res);
  }
  const rfm = u.pathname.match(/^\/api\/([a-z0-9]{4,32})\/ref$/);
  if (rfm && req.method === 'GET') { const s = index.students.find(x => x.id === rfm[1]); if (!s) { res.writeHead(404); return res.end(); } return json(res, refOf(req,res,s.owner, s.id)); } // справочные материалы репетитора, которые даны этому ученику (или группе)
  const rgm = u.pathname.match(/^\/ringm\/([a-f0-9]{12})\.(mp3|m4a|aac|ogg|oga|wav|webm)$/);
  if (rgm) { const m = memes().find(x => x.k === 'm' + rgm[1]); const f = m && path.join(MEMD, m.f); if (!f || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': RINGT[m.ext], 'Cache-Control': 'public, max-age=86400', 'Content-Length': fs.statSync(f).size });
    return fs.createReadStream(f).pipe(res); }
  const rgf = u.pathname.match(/^\/ring\/([a-f0-9]{16}\.(mp3|m4a|aac|ogg|oga|wav|webm))$/);
  if (rgf) { const f = path.join(RINGD, rgf[1]); if (!fs.existsSync(f)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': RINGT[rgf[2]], 'Cache-Control': 'public, max-age=31536000, immutable', 'Content-Length': fs.statSync(f).size });
    return fs.createReadStream(f).pipe(res); }
  const rff = u.pathname.match(/^\/ref\/([\w-]{20})\/([a-f0-9]{16})\.(pdf|jpg|png|webp|gif)$/);
  if (u.pathname.startsWith('/ref/')) {
    const it=rff&&referenceFile(req,rff), f=it&&path.join(REFD,it.id+'.'+it.ext);
    if (!f||!fs.existsSync(f)) { res.writeHead(404); return res.end(); }
    const fn=it.name.replace(/\.(pdf|jpe?g|png|webp|gif)$/i,'')+'.'+it.ext;
    res.writeHead(200, { 'Content-Type': REFT[it.ext], 'Cache-Control': 'private, no-store', 'Content-Disposition': "inline; filename*=UTF-8''" + encodeURIComponent(fn), 'Content-Length': fs.statSync(f).size });
    return fs.createReadStream(f).pipe(res); }
  const hi = u.pathname.match(/^\/hwimg\/([a-z0-9]{4,32})\/([a-f0-9]{16}\.(jpg|png|webp))$/);
  if (hi) { // картинки задач и фото тетрадей
    const f = path.join(HWD, hi[1], hi[2]);
    if (!index.students.some(x => x.id === hi[1]) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'image/' + (hi[3] === 'jpg' ? 'jpeg' : hi[3]), 'Cache-Control': 'private, max-age=604800' });
    return fs.createReadStream(f).pipe(res);
  }
  const sp = u.pathname.match(/^\/s\/([a-z0-9]{4,32})$/);
  if (sp) { // кабинет ученика
    if (!index.students.some(x => x.id === sp[1] && x.type !== 'group')) { res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end('<!doctype html><meta charset="utf-8"><body style="font:16px system-ui;max-width:420px;margin:12vh auto;padding:0 18px"><h2>Кабинет не найден</h2><p>Попросите у преподавателя новую ссылку.</p>'); }
    rememberStudent(req, res, index.students.find(x => x.id === sp[1]));
    return PAGE('student.html')(req, res);
  }
  const m = u.pathname.match(/^\/api\/([a-z0-9]{4,32})\/(events|op|sheet|access)$/);
  if (m) {
    const begin=Date.now();
    const r = room(m[1]);
    if (!r) { res.writeHead(404); return res.end(); }
    if (m[2] === 'access' && req.method === 'GET') {
      const s = index.students.find(x => x.id === r.id);
      if (!s || req.headers['x-group-tag'] || auth(req)?.id !== s.owner) return json(res, { locked: boardLocked(req, s) });
      const group = s.type === 'group';
      const pupils = (group ? membersOf(s.id) : [s.id]).map(id => ({
        id, name: nameOf(id), locked: !!s.lockedPupils?.includes(id)
      }));
      return json(res, { group, pupils, ...(s.owner === 'owner' ? { gelPen: true } : {}) });
    }
    if (m[2] === 'sheet' && req.method === 'POST') return body(req,res,512,j=>sheetRequest(r,j,res),true);
    if (m[2] === 'events' && req.method === 'GET') {
      // поток событий сжимаем: доска с картинками при открытии приходит в 3–5 раз быстрее, каждое сообщение уходит сразу (flush)
      const gz = /\bgzip\b/.test(String(req.headers['accept-encoding'] || '')) && !u.searchParams.has('nogz'); // nogz — сеть ученика задерживает сжатый поток
      res.writeHead(200, Object.assign({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' }, gz ? { 'Content-Encoding': 'gzip' } : {}));
      let cl = res;
      if (gz) {
        const z = zlib.createGzip({ level: 6, memLevel: 7 }); z.pipe(res); z.on('error', () => {});
        cl = { write: d => { z.write(d); z.flush(); }, end: () => z.end() };
      }
      const cid = String(u.searchParams.get('c') || ''), uid = String(u.searchParams.get('u') || '');
      const who = isGroup(r.id) ? groupStudent(req, r.id, uid)?.name || null : null; cl.who = who; cl.tch = u.searchParams.get('t') === '1' || (!!u.searchParams.get('ti') && !!byId(String(u.searchParams.get('ti')))); // в кабинете репетитора или на его устройстве (iPad) // доска открыта в кабинете репетитора
      const peers = () => ({ t: 'peers', n: r.clients.size, who: [...r.clients].map(c => c.who).filter(Boolean) });
      let state = r.s, firstSheet, sheetKey;
      if (u.searchParams.get('quick') === '1' && state.pages.length) {
        const first = state.pages.find(p => p.id === u.searchParams.get('sheet')) || state.pages[0];
        firstSheet = sheetSnapshot(r, first.id, u.searchParams.get('known'));
        sheetKey = cl.sheetKey = crypto.randomBytes(16).toString('hex');
        cl.missing = new Set(state.pages.map(p => p.id).filter(id => id !== first.id));
        state = { pages: state.pages, folders: state.folders, strokes: {}, images: {} };
      }

      cl.write('event: hi\ndata: 1\n\n'); // сразу маленькое событие: браузер видит, что поток (и сжатие) работает, пока большая доска ещё качается
      const locked = boardLocked(req, index.students.find(s => s.id === r.id), uid);
      cl.write('data: ' + JSON.stringify({ t: 'init', locked, s: state, firstSheet, sheetKey, prepare:Date.now()-begin, name: who || nameOf(r.id), group: isGroup(r.id) ? nameOf(r.id) : undefined, call: [...r.call], adaptiveVoice: true, nt: 1, calc: calcAll(r.id) ? 2 : r.calc ? 1 : 0, ring: ringOf(r.id) }) + '\n\n'); // nt — заметки 📌 (у всех репетиторов); calc — калькулятор ученику: 2 всегда (физика/химия), 1 разрешил репетитор
      cl.cid = cid; r.clients.add(cl); lessons.join(r,cl); if (RID.test(cid)) { r.cidT = r.cidT || {}; r.cidT[cid] = cl.tch; } // чей это звонок: репетитора или ученика
      bcast(r, peers());
      const heartbeat=u.searchParams.get('phone')==='1'?'event: pulse\ndata: 1\n\n':': ping\n\n';
      const ping = setInterval(() => cl.write(heartbeat), 20000);
      req.on('close', () => {
        clearInterval(ping); r.clients.delete(cl); lessons.leave(r,cl); r.last = Date.now(); if (gz) cl.end(); bcast(r, peers());
        // доска переподключилась: новое подключение уже открыто, а старое сервер замечает закрытым позже (до 20–40 с).
        // Раньше это закрытие вычёркивало человека из звонка и рассылало «bye» — у собеседника рвался звук, статистика не видела звонка
        if (RID.test(cid) && [...r.clients].some(c => c.cid === cid)) return;
        if (RID.test(cid) && r.call.delete(cid)) bcast(r, { t: 'rtc', kind: 'bye', from: cid });
        if (r.cidT) delete r.cidT[cid];
      });
      return;
    }
    if (m[2] === 'op' && req.method === 'POST') return body(req, res, 1.2e6, op => {
      if (!['rtc','au','away'].includes(op?.t) && boardLocked(req, index.students.find(x => x.id === r.id))) {
        res.writeHead(403, { 'X-Board-Locked': '1' }); return res.end();
      }
      if (op && ['delPage', 'clear', 'folder', 'delFolder', 'pageFolder', 'pageCont', 'pagePaper'].includes(op.t)) { // удалить или очистить доску, разложить по папкам может только её репетитор, не ученик
        const me = auth(req), st = index.students.find(x => x.id === m[1]);
        if (!me || !st || (st.owner !== me.id && me.id !== 'owner')) { res.writeHead(403); return res.end(); }
      }
      if (op && op.t === 'calc' && op.k !== 'req') { // разрешить / убрать калькулятор может только репетитор этого ученика
        const me = auth(req), st = index.students.find(x => x.id === m[1]);
        if (!me || !st || (st.owner !== me.id && me.id !== 'owner')) { res.writeHead(403); return res.end(); }
      }
      const changeId = String(req.headers['x-board-change'] || '');
      const tracked = /^[a-f0-9]{32}$/.test(changeId);
      if (tracked && r.acceptedChanges.has(changeId)) { res.writeHead(204, { 'X-Board-Change-Replayed': '1' }); return res.end(); }
      if (!apply(r.s, op)) { res.writeHead(400); return res.end(); }
      if (tracked) { // повтор после обрыва или перезагрузки не применяет уже принятую правку снова
        const changes = r.acceptedChanges;
        changes.add(changeId);
        if (changes.size > 2048) changes.delete(changes.values().next().value);
      }
      if (op.t === 'rtc') {
        if (op.kind === 'hello') {
          // A delayed POST can outlive the SSE stream whose close already removed this caller.
          // An active client sends another hello on rejoining (callInit).
          if (lessons.enabled(r.id) && ![...r.clients].some(c => c.cid === op.from)) {
            res.writeHead(204); return res.end();
          }
          joinReport(r,op); r.call.add(op.from);
        }
        if (op.kind === 'bye') r.call.delete(op.from);
      }
      if (op.t === 'calc' && op.k !== 'req') r.calc = op.k === 'on';
      bcast(r, op); statOp(m[1], op);
      if (!['cursor', 'view', 'away', 'snow', 'rtc', 'au', 'calc', 'timer'].includes(op.t)) r.act = Date.now(); // на доске что-то делают (пишут, указывают, двигают)
      if (!['live', 'rtc', 'cursor', 'laser', 'view', 'away', 'snow', 'au', 'calc', 'timer'].includes(op.t)) save(r);
      res.writeHead(204); res.end();
    }, true);
  }
  if (u.pathname === '/health') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('ok'); } // для сервиса, который не даёт сайту «засыпать»
  const lm = u.pathname.match(/^\/(land-[a-z]+\.jpg)$/); // скриншоты для главной страницы
  if (lm) return sendFile(req, res, path.join(__dirname, lm[1]), 'image/jpeg', 'public, max-age=86400');
  if (u.pathname === '/icon.png' || u.pathname === '/favicon.ico') { // логотип на вкладке браузера
    const f = path.join(__dirname, 'icon.png');
    if (!fs.existsSync(f)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400' });
    return fs.createReadStream(f).pipe(res);
  }
  const mf = u.pathname.match(/^\/b\/([a-z0-9]{4,32})\/manifest\.webmanifest$/);
  if (mf) { // «установить как приложение»: на телефоне открывается без панелей браузера
    res.writeHead(200, { 'Content-Type': 'application/manifest+json; charset=utf-8' });
    return res.end(JSON.stringify({ name: 'Доска', short_name: 'Доска', start_url: '/b/' + mf[1], scope: '/', display: 'fullscreen', display_override: ['fullscreen', 'standalone'], background_color: '#f4f1fa', theme_color: '#6a3fc4', icons: [{ src: '/icon.png', sizes: '512x512', type: 'image/png', purpose: 'any' }] }));
  }
  const md = u.pathname.match(/^\/m\/([A-Za-z0-9]{20})$/);
  if (md && eq(md[1], modelCode())) return PAGE('airport.html')(req, res); // 3D-модель огней — только по секретной ссылке
  if (u.pathname === '/t') return PAGE('admin.html')(req, res);
  if (u.pathname === '/help') return sendFile(req, res, path.join(__dirname, 'help.pdf'), 'application/pdf'); // инструкция для репетитора (кнопка «Помощь» в кабинете)
  if (u.pathname === '/privacy') return PAGE('privacy.html')(req, res); // политика конфиденциальности (152-ФЗ)
  if (u.pathname === '/contacts') return PAGE('contacts.html')(req, res);
  if (u.pathname === '/consent') return PAGE('consent.html')(req, res); // текст согласия на обработку персональных данных
  if (u.pathname === '/' || u.pathname === '/index.html') return PAGE('index.html')(req, res); // главная страница
  const b = u.pathname.match(/^\/b\/([a-z0-9]{4,32})$/);
  if (b) {
    if (!room(b[1])) {
      res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="15"><body style="font:16px system-ui;max-width:420px;margin:12vh auto;padding:0 18px"><h2>Доска пока недоступна</h2><p>Сайт только что проснулся или обновился. Попросите преподавателя открыть свой кабинет: он вернёт доски. Эта страница обновится сама через несколько секунд.</p>');
    }
    // Ученик из группы по своей ссылке попадает на общую доску с возможностью вернуться.
    // Не перенаправляем: кабинет преподавателя (доска во фрейме) и ссылки «?own» (доска с решением домашки)
    const gs = groupsOf(b[1]);
    // Прямой вход на личную доску подтверждает ученика так же, как вход через /s/.
    // Доска группы не идентифицирует конкретного участника.
    const pupil = (gs.length || lessons.enabled(b[1])) &&
      index.students.find(s => s.id === b[1] && s.type !== 'group');
    if (pupil && req.headers['sec-fetch-dest'] !== 'iframe') rememberStudent(req, res, pupil);
    if (gs.length && !u.searchParams.has('own') && !u.searchParams.has('u') && req.headers['sec-fetch-dest'] !== 'iframe') {
      res.writeHead(302, { Location: '/b/' + gs[0].id + '?u=' + groupTag(pupil), 'Cache-Control': 'no-store' }); return res.end();
    }
    return PAGE('board.html')(req, res);
  }
  res.writeHead(404); res.end('Not found');
}).listen(PORT, HOST, () => console.log('Доска запущена: http://localhost:' + PORT + (ADMIN ? '' : ' (ADMIN_KEY не задан: кабинет преподавателя выключен)')));

// Node duman testi (bağımlılıksız): sürüm, gömülü çekirdek, güncelleme planı (win-app / win-setup / android), FCD1,
// eski kanal köprüsü, eşitleme kuralı (hiçbir kayıt silinmez / üstüne yazılmaz), imza şifresi depoda yok, dosya bütünlüğü.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const R = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const desk = JSON.parse(R('desktop/package.json'));

test('Wi-Fi delivery requires acknowledgment of the current revision and distinguishes same-name phones', async () => {
  const replies = new Map();
  const document = { getElementById: () => ({}), createElement: () => ({}), body: { appendChild() {} } };
  const ctx = { window: {}, document, setTimeout() {}, clearTimeout() {} };
  vm.runInNewContext(R('www/lan.js'), ctx);
  const lan = ctx.window.LanCore;
  let metadata = {};
  lan.init({
    app: 'ajandam', native: { lanReply: (id, reply) => replies.set(id, JSON.parse(reply)), toast() {} },
    isDesktop: () => true, lang: () => 'tr', account: () => 'test-family',
    device: () => ({ id: 'test-desktop', pf: 'desktop' }),
    exportState: () => ({ docs: {}, dels: {} }), applyState() {},
    loadMeta: () => metadata, saveMeta: value => { metadata = value; }
  });
  const send = async (id, fields) => {
    const dev = { id, name: 'Telefon', pf: 'phone' };
    await ctx.window.__lanReq(id, JSON.stringify({ app: 'ajandam', account: 'test-family', dev, state: { docs: {}, dels: {} }, ...fields }));
    return replies.get(id);
  };
  const reply = await send('00000001');
  await send('00000002');
  assert.ok(reply.ok && reply.revision);
  assert.strictEqual(lan.devices().length, 2);
  assert.ok(lan.devices().every(device => !device.delivered));
  await send('00000001', { op: 'ack', account: 'other-family', revision: reply.revision });
  assert.ok(lan.devices().every(device => !device.delivered));
  await send('00000001', { op: 'ack', revision: reply.revision });
  assert.strictEqual(lan.devices().filter(device => device.delivered).map(device => device.id).join(), '00000001');
  lan.changed();
  await send('00000002', { op: 'ack', revision: reply.revision });
  assert.ok(lan.devices().every(device => !device.delivered));
  const next = await send('00000002');
  await send('00000002', { op: 'ack', revision: next.revision });
  assert.strictEqual(lan.devices().filter(device => device.delivered).map(device => device.id).join(), '00000002');
});

test('Cloud status waits for the recipient to report the exact sent batch', () => {
  const source = R('www/app.js');
  const ctx = { S: { sync: { uid: 'laptop', sentBatch: 'current' }, dirty: {}, delQ: [], photoUp: [], photoDel: [] } };
  vm.runInNewContext(['cloudPending', 'cloudDelivered'].map(name =>
    source.match(new RegExp('function ' + name + '\\([^]*?\\n}'))[0]).join('\n'), ctx);
  assert.strictEqual(ctx.cloudDelivered({}), false);
  const phone = { received: { laptop: 'older' } };
  assert.strictEqual(ctx.cloudDelivered(phone), false);
  phone.received.laptop = 'current';
  assert.strictEqual(ctx.cloudDelivered(phone), true);
  ctx.S.dirty.next = 1;
  assert.strictEqual(ctx.cloudDelivered(phone), false);
  delete ctx.S.dirty.next;
  ctx.S.sync.pendingBatch = 'next';
  assert.strictEqual(ctx.cloudDelivered(phone), false);
});

test('tek semver sürüm: desktop/package.json = www/surum.js = build.gradle = package.json', () => {
  assert.match(desk.version, /^\d+\.\d+\.\d+$/);
  assert.strictEqual(desk.name, 'aile-ajandasi', 'name DEĞİŞMEZ (veri yeri)');
  assert.strictEqual(desk.productName, 'Ajandam', 'productName DEĞİŞMEZ');
  const s = require('../tools/surum.js');
  for (const [f, c] of s.targets(desk.version)) assert.strictEqual(fs.readFileSync(f, 'utf8'), c, path.relative(ROOT, f) + ' eski: node tools/surum.js');
  const ctx = { window: {} }; vm.runInNewContext(R('www/surum.js'), ctx);
  assert.strictEqual(ctx.window.APP_RELEASE.version, desk.version);
  for (const l of ['tr', 'en', 'ar']) assert.ok(ctx.window.APP_RELEASE.notes[l].length > 40, 'not: ' + l);
  assert.ok(s.versionCode(desk.version) > 22, 'Android versionCode eski APK\'lardan (≤22) büyük');
  assert.strictEqual(s.versionCode('5.7.0'), 50700);
  assert.ok(desk.buildCode > 39, 'eski kanal köprüsü için buildCode > 39 (5.6)');
});

test('imza şifreleri depoda yok', () => {
  const g = R('android/app/build.gradle');
  assert.ok(!/storePassword\s+"/.test(g) && !/keyPassword\s+"/.test(g), 'build.gradle düz şifre içermemeli');
  assert.match(g, /System\.getenv\("AJANDAM_KS_PASS"\)|AJANDAM_KS_PASS/);
  assert.match(R('.gitignore'), /keystore\.properties/);
  assert.ok(!/ajandam-2026/.test(g + R('tools/apk.py') + R('.github/workflows/release.yml')));
});

test('gömülü ortak çekirdek: sürüm kaydı ve modüller', () => {
  for (const f of ['desktop/cekirdek/VERSION', 'www/cekirdek/VERSION']) assert.match(R(f), /^ortak-cekirdek [0-9a-f]{40}\n/);
  assert.ok(R('desktop/cekirdek/VERSION').startsWith(R('www/cekirdek/VERSION')), 'aynı çekirdek'); assert.ok(!/tasklist \/FI/.test(R('desktop/cekirdek/electron/fc-electron-main.js')), 'güncelleme penceresiz'); assert.match(R('desktop/cekirdek/electron/fc-electron-main.js'), /isSetup\(meta\)/);
  delete globalThis.FC;
  require('../www/cekirdek/fc-core.js');
  const FC = globalThis.FC;
  for (const m of ['updater', 'topbar', 'settings', 'contact', 'crash', 'look', 'onboarding', 'whatsnew', 'announcements', 'progress', 'host', 'usage', 'lanMerge']) assert.ok(FC[m], 'FC.' + m);
  const H = (b) => crypto.createHash('sha256').update(b).digest('hex');
  const man = { schema: 1, app: 'aile-ajandasi', version: '5.8.0', minVersion: '1.0.0', assets: {
    'win-app': { file: 'Ajandam-5.8.0-win-app.asar', size: 100, sha256: H('a'), patches: { '5.7.0': { file: 'Ajandam-win-app.patch-from-5.7.0.bin', size: 10, sha256: H('b') } } },
    'win-setup': { file: 'Ajandam-5.8.0-win-setup.exe', size: 200, sha256: H('c') },
    android: { file: 'Ajandam-5.8.0-android.apk', size: 300, sha256: H('d'), patches: { '5.7.0': { file: 'Ajandam-android.patch-from-5.7.0.bin', size: 30, sha256: H('e') } } } } };
  const o = { repo: 'aile-ajandasi', app: 'aile-ajandasi', version: '5.7.0', setupChannel: 'win-setup' };
  assert.strictEqual(FC.updater.plan(man, Object.assign({ channel: 'win-app' }, o)).mode, 'patch');
  assert.strictEqual(FC.updater.plan(man, Object.assign({ channel: 'android' }, o)).url, 'https://github.com/departures-mil/aile-ajandasi/releases/download/v5.8.0/Ajandam-android.patch-from-5.7.0.bin');
  // taşınabilir kip: sürüm "0.0.0" sayılır → kurulum programı (tam dosya)
  const pp = FC.updater.plan(man, { repo: 'aile-ajandasi', app: 'aile-ajandasi', version: '0.0.0', channel: 'win-setup' });
  assert.strictEqual(pp.mode, 'full'); assert.strictEqual(pp.channel, 'win-setup');
  assert.strictEqual(FC.updater.plan(man, Object.assign({ channel: 'win-app' }, o, { version: '5.8.0' })), null);
});

test('Güncelle: devam eden denetimi bekler ve tek indirme başlatır', async () => {
  const ctx = { URL, TextDecoder, crypto: crypto.webcrypto, setTimeout, clearInterval };
  vm.runInNewContext(R('www/cekirdek/fc-core.js'), ctx);
  const updater = ctx.FC.updater;
  const apk = { file: 'Ajandam-5.9.4-android.apk', size: 20, sha256: 'a'.repeat(64) };
  let releaseManifest, manifestRequests = 0, downloads = 0;
  ctx.FC.host = { can: { update: true }, update: { channel: 'android', async run(plan) {
    downloads++;
    assert.match(plan.url, /\/v5\.9\.4\/Ajandam-5\.9\.4-android\.apk$/);
    return 'full';
  } } };
  updater.start({ repo: 'aile-ajandasi', version: '5.9.3', autoCheck: false, fetch: () => {
    manifestRequests++;
    return new Promise(resolve => { releaseManifest = resolve; });
  } });
  const background = updater.check({ silent: true });
  const firstClick = updater.run();
  const secondClick = updater.run();
  assert.strictEqual(updater.state().status, 'checking');
  assert.strictEqual(manifestRequests, 1);
  assert.strictEqual(downloads, 0);
  releaseManifest({ ok: true, json: async () => ({ schema: 1, version: '5.9.4', assets: { android: apk } }) });
  await Promise.all([background, firstClick, secondClick]);
  assert.strictEqual(downloads, 1);
  assert.strictEqual(updater.state().status, 'done');
});

test('FCD1 yama uygulayıcı (Electron) — FORMAT.md test vektörü', () => {
  const { applyFcd1 } = require('../desktop/cekirdek/electron/fcd1.js');
  const zlib = require('zlib');
  const sha = (b) => crypto.createHash('sha256').update(b).digest();
  const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
  const src = Buffer.alloc(0), dst = Buffer.from('abc');
  const patch = Buffer.concat([Buffer.from('FCD1'), Buffer.from([1]), u64(0), sha(src), u64(3), sha(dst), zlib.deflateSync(Buffer.from([2, 3, 0x61, 0x62, 0x63, 0]))]);
  assert.strictEqual(applyFcd1(src, patch).toString(), 'abc');
  assert.throws(() => applyFcd1(Buffer.from('x'), patch));
});

test('Wi-Fi birleştirme: çakışmada eski hal yedeğe, uzak silme arşive (kalıcı silme yok)', () => {
  const ctx = { window: {}, document: { addEventListener() {}, createElement: () => ({ style: {} }), head: { appendChild() {} } }, console };
  ctx.window = ctx; vm.createContext(ctx);
  vm.runInContext(R('www/lan.js'), ctx);
  const L = ctx.LanCore;
  const a = { docs: { x: { id: 'x', t: 'eski', ua: 1 }, y: { id: 'y', t: 'kalır', ua: 1 } }, dels: {} };
  const b = { docs: { x: { id: 'x', t: 'yeni', ua: 2 } }, dels: { y: 5 } };
  const m = L.merge(a, b);
  assert.strictEqual(m.docs.x.t, 'yeni');
  assert.strictEqual(m.conflicts.length, 1); assert.strictEqual(m.conflicts[0].t, 'eski');
  assert.ok(!m.docs.y, 'karşıda silinen');
  const app = R('www/app.js');
  // uygulama: birleştirmede düşen kayıt arşivlenir, çakışma yedeklenir (sınırsız), bulut çekişinde fotoğraf dosyası silinmez
  const lanApply = app.slice(app.indexOf('function lanApply'), app.indexOf('LanCore.init('));
  assert.match(lanApply, /archiveDoc\(before\[id\], 'lan'\)/);
  assert.match(lanApply, /S\.lanBackup = merged\.conflicts\.map/);
  assert.ok(!/slice\(0, 300\)/.test(lanApply), 'yedekler kesilmez');
  const sync = app.slice(app.indexOf('async function syncNow'), app.indexOf('async function ensureSignedIn'));
  assert.match(sync, /archiveDoc\(S\.docs\[id\], 'cloud'\)/);
  assert.match(sync, /backupDoc\((mine|theirs), 'cloud'\)/);
  assert.ok(!/deletePhotoLocal/.test(sync), 'eşitleme fotoğraf dosyası silmez');
  assert.match(app, /function restoreFrom/);
});

test('eski kanal köprüsü: paket yeni arayüz + yeni main.js içerir, eski güncelleyicilerle uyumlu', () => {
  const out = fs.mkdtempSync(path.join(require('os').tmpdir(), 'aj-kopru-'));
  const r = spawnSync('python3', [path.join(ROOT, 'tools/kopru.py'), '--dry-run', '--out', out], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  const man = JSON.parse(fs.readFileSync(path.join(out, 'upd_latest.json'), 'utf8'));
  assert.ok(man.code > 39, 'eski karşılaştırma (code > 39) yeni sürümü görür');
  const b = JSON.parse(require('zlib').gunzipSync(fs.readFileSync(path.join(out, man.file))).toString('utf8'));
  assert.strictEqual(crypto.createHash('sha256').update(fs.readFileSync(path.join(out, man.file))).digest('hex'), man.sha);
  const files = Object.keys(b.files);
  assert.ok(files.every((f) => /^(www|desktop)\//.test(f) && !f.includes('..')), 'eski güncelleyiciler yalnız www/ ve desktop/ yazar');
  for (const need of ['www/index.html', 'www/kabuk.js', 'www/app.js', 'www/surum.js', 'www/cekirdek/fc-core.js', 'www/cekirdek/css/core.css', 'desktop/main.js', 'desktop/preload.js', 'desktop/lan-server.js', 'desktop/package.json', 'desktop/cekirdek/electron/fc-electron-main.js', 'desktop/cekirdek/electron/fc-preload.js', 'desktop/cekirdek/electron/fcd1.js']) assert.ok(files.includes(need), need);
  assert.ok(!files.some((f) => /\.(woff2|png|jpg|svg|exe)$/.test(f)), 'ikili dosya yok (eski güncelleyici metin yazar)');
  assert.ok(!files.some((f) => f.startsWith('desktop/www/')), 'desktop/www kopyası pakette yok');
});

test('tüm arayüz, ana süreç ve araç dosyaları sözdizimi olarak geçerli; eski kopya modüller kaldırıldı', () => {
  const files = ['desktop/main.js', 'desktop/preload.js', 'desktop/lan-server.js', 'tools/surum.js', 'tools/hazirla.js', 'tools/ekran.js']
    .concat(fs.readdirSync(path.join(ROOT, 'www')).filter((f) => f.endsWith('.js')).map((f) => 'www/' + f));
  for (const f of files) assert.doesNotThrow(() => new vm.Script(R(f), { filename: f }), f);
  for (const old of ['www/kullanim.js', 'www/kullanim-baslat.js', 'www/duyuru.js', 'www/duyuru-baslat.js']) assert.ok(!fs.existsSync(path.join(ROOT, old)), old + ' çekirdekle değişti');
  const main = R('desktop/main.js');
  assert.ok(!/async function doApply|updateApply: \(\) =>/.test(main), 'eski raw güncelleyici (masaüstü) kaldırıldı');
  assert.match(main, /fc\.install\(win, \{ channel: PORTABLE \? 'win-setup' : 'win-app' \}\)/);
  const app = R('www/app.js');
  assert.ok(!/function checkUpdate|function doUpdate|function sendContact/.test(app), 'eski güncelleme / iletişim kodu kaldırıldı');
  assert.match(R('android/app/src/main/java/com/ajandam/app/MainActivity.java'), /new FcBridge\(this\), "AndroidBridge"/);
  assert.match(R('android/app/src/main/java/com/ajandam/app/Updater.java'), /BUILTIN_WWW_CODE = 1000/);
});

test('index.html: başvurulan her dosya var, sıra doğru; Ayarlar\'da iletişim en sonda', () => {
  const html = R('www/index.html');
  const refs = [...html.matchAll(/(?:src|href)="([^"#:]+)"/g)].map((m) => m[1]);
  for (const r of refs) assert.ok(fs.existsSync(path.join(ROOT, 'www', r)), 'eksik: ' + r);
  const pos = (s) => html.indexOf(s);
  assert.ok(pos('cekirdek/css/tokens.css') < pos('cekirdek/css/core.css') && pos('cekirdek/css/core.css') < pos('style.css'));
  assert.ok(pos('cekirdek/fc-core.js') < pos('kabuk.js') && pos('kabuk.js') < pos('app.js'));
  const app = R('www/app.js');
  const st = app.slice(app.indexOf('function renderSettings'), app.indexOf('/* 5.7: "Admin ile iletişim"'));
  assert.ok(st.trim().endsWith('}') && /<div id="fcAyarlar"><\/div>`;\s*}\s*$/.test(st), 'çekirdek kartları (iletişim en sonda) Ayarlar\'ın sonunda');
  const k = R('www/kabuk.js');
  assert.match(k, /registerScheme\('klasik'/);
  assert.match(k, /firebase: true, ai: false/);
  assert.match(k, /HER AİLE KENDİ/);
});

test('Görev sıralama: konu içi, kalıcı, tamamlanmışlar ayrı, eski tarih sırası korunur', () => {
  const app = R('www/app.js');
  const source = app.slice(app.indexOf('function renderShop'), app.indexOf('/* ---------- Güncelleme ----------'));
  const ctx = vm.createContext({ console });
  vm.runInContext(`
    const S = { docs: {}, dirty: {} }, ui = { tab: 'tasks', taskCat: '', shopCat: '', taskSort: null };
    const docs = kind => Object.values(S.docs).filter(d => d.kind === kind);
    const lst = id => S.docs[id];
    const putDoc = d => { S.docs[d.id] = d; S.dirty[d.id] = 1; };
    const listItems = () => docs('lst'); const isAdmin = () => false;
    const t = k => k, esc = s => String(s), docTitle = d => d.title;
    const lstName = d => d.name, catIcon = () => '', card = g => g.map(d => d.id).join(',');
    ${app.match(/function openFirst\(a, b\) \{[^\n]+\}/)[0]}
    ${source}
    function order(cat, done) { return docs('task').filter(d => taskGroup(d) === cat && !!d.done === done).sort(taskCompare).map(d => d.id).join(','); }
    function setup() {
      S.docs = {
        x: { id: 'x', kind: 'lst', name: 'Ev' }, y: { id: 'y', kind: 'lst', name: 'Ofis' },
        a: { id: 'a', kind: 'task', tcat: 'x', title: 'A', done: false, when: 20, notes: 'note', photos: ['p'] },
        b: { id: 'b', kind: 'task', tcat: 'x', title: 'B', done: false, when: 10 },
        c: { id: 'c', kind: 'task', tcat: 'x', title: 'C', done: false },
        d: { id: 'd', kind: 'task', tcat: 'x', title: 'D', done: true },
        e: { id: 'e', kind: 'task', tcat: 'y', title: 'E', done: false },
        u: { id: 'u', kind: 'task', title: 'U', done: false },
        v: { id: 'v', kind: 'task', title: 'V', done: false }
      };
    }
    setup();
  `, ctx);
  const run = script => vm.runInContext(script, ctx);
  assert.strictEqual(run("order('x', false)"), 'b,a,c');
  assert.strictEqual(run("moveTask('c', -1)"), true);
  assert.strictEqual(run("moveTask('c', -1)"), true);
  assert.strictEqual(run("order('x', false)"), 'c,b,a');
  assert.strictEqual(run("moveTask('c', -1)"), false);
  assert.strictEqual(run("moveTask('a', 1)"), false);
  assert.strictEqual(run("moveTask('e', -1)"), false);
  assert.strictEqual(run("order('x', true)"), 'd');
  assert.strictEqual(run("S.docs.a.notes + S.docs.a.photos[0]"), 'notep');
  assert.strictEqual(run("Object.keys(S.dirty).sort().join(',')"), 'a,b,c');
  // Simulate persistence or another device receiving the same saved JSON.
  run("S.docs = JSON.parse(JSON.stringify(S.docs));");
  assert.strictEqual(run("order('x', false)"), 'c,b,a');
  run("S.docs.n = { id: 'n', kind: 'task', tcat: 'x', title: 'N', done: false, when: 1 }");
  assert.strictEqual(run("order('x', false)"), 'c,b,a,n');
  assert.strictEqual(run("moveTask('v', -1)"), true);
  assert.strictEqual(run("order('', false)"), 'v,u');
  assert.match(run("ui.taskSort = 'x'; renderTasks()"), /data-act="taskmove"/);
  assert.match(run("ui.taskSort = null; renderTasks()"), /data-act="tasksort"/);
  assert.doesNotMatch(run("renderTasks()"), /data-act="taskmove"/);
  // Absolute insertion shifts the intervening tasks rather than swapping the ends.
  assert.strictEqual(run("moveTaskTo('n', 2)"), true);
  assert.strictEqual(run("order('x', false)"), 'c,n,b,a');
  assert.strictEqual(run("moveTaskTo('n', 5)"), false, 'completed entries remain separate');
  assert.strictEqual(run("moveTaskTo('n', 1.5)"), false);
  assert.strictEqual(run("moveTaskTo('n', 2)"), false, 'same position is a no-op');
  assert.strictEqual(run("moveTaskTo('c', 4)"), true);
  assert.strictEqual(run("order('x', false)"), 'n,b,a,c');
  // Shopping ranks must stay independent from task ranks even for identical category IDs.
  run(`
    for (let i=1;i<=4;i++) S.docs['s'+i] = {id:'s'+i,kind:'shop',cat:'x',title:'Shop '+i,ua:10-i,done:false};
    S.docs.s5 = {id:'s5',kind:'shop',cat:'x',title:'Bought',ua:0,done:true};
    S.docs.s6 = {id:'s6',kind:'shop',cat:'y',title:'Other',ua:1,done:false};
    S.docs.s7 = {id:'s7',kind:'shop',title:'No category',ua:1,done:false};
  `);
  assert.strictEqual(run("categoryOrder(S.docs.s1).map(d=>d.id).join(',')"), 's1,s2,s3,s4,s5');
  assert.strictEqual(run("moveTaskTo('s4', 2)"), true);
  assert.strictEqual(run("categoryOrder(S.docs.s1).map(d=>d.id).join(',')"), 's1,s4,s2,s3,s5');
  assert.strictEqual(run("moveTaskTo('s4', 5)"), false);
  assert.strictEqual(run("moveTask('s4', 1)"), true);
  assert.strictEqual(run("categoryOrder(S.docs.s1).map(d=>d.id).join(',')"), 's1,s2,s4,s3,s5');
  assert.strictEqual(run("order('x', false)"), 'n,b,a,c');
  assert.strictEqual(run("categoryOrder(S.docs.s6).map(d=>d.id).join(',')"), 's6');
  assert.strictEqual(run("S.docs.s6.taskOrder"), undefined);
  assert.strictEqual(run("S.docs.s7.taskOrder"), undefined);
  assert.match(run("ui.tab = 'shop'; ui.shopCat = 'x'; ui.taskSort = 'x'; renderShop()"), /data-act="taskposition"/);
  assert.doesNotMatch(run("ui.taskSort = null; renderShop()"), /data-act="taskposition"/);

});

test('Uzun basış: kısa dokunma ve kaydırma korunur, uzun basış tek sıra penceresi açar', () => {
  const app = R('www/app.js');
  const start = app.indexOf('(function orderLongPress()');
  const source = app.slice(start, app.indexOf('/* ================= Events ================= */', start));
  const events = {}, pending = new Map(), shown = [];
  let seq = 0;
  const row = { dataset: {orderId: 'a'}, isConnected: true };
  const target = { closest: s => s === '[data-order-id]' ? row : null };
  const button = { closest: s => s.startsWith('button,') ? button : row };
  const ctx = { Math, document: { addEventListener: (name, f) => {events[name] = f;} },
    $: () => null, S: {docs:{a:{id:'a',kind:'task'}}}, orderable: d => !!d,
    orderPosition: () => ({min:1,max:4}), orderPositionDialog: id => shown.push(id),
    setTimeout: f => { pending.set(++seq, f); return seq; }, clearTimeout: id => pending.delete(id) };
  vm.runInNewContext(source,ctx);
  const event = (extra={}) => Object.assign({target, button:0, pointerId:1, clientX:5, clientY:5, isPrimary:true, preventDefault(){this.prevented=true;}, stopImmediatePropagation(){this.stopped=true;}},extra);
  const fire = () => { const callbacks = [...pending.values()]; pending.clear(); callbacks.forEach(f=>f()); };
  events.pointerdown(event()); events.pointerup(event()); fire(); assert.deepStrictEqual(shown, []);
  events.pointerdown(event()); events.pointermove(event({clientY:100})); fire(); assert.deepStrictEqual(shown, []);
  events.pointerdown(event({target:button})); fire(); assert.deepStrictEqual(shown, []);
  events.pointerdown(event()); fire(); assert.deepStrictEqual(shown,['a']);
  events.pointerup(event()); const click = event(); events.click(click); assert.ok(click.prevented && click.stopped);
  const nextClick = event(); events.click(nextClick); assert.ok(!nextClick.prevented);
  events.pointerdown(event()); events.pointercancel(event()); fire(); assert.deepStrictEqual(shown,['a']);
  events.pointerdown(event()); events.contextmenu(event({pointerType:'touch'})); fire(); assert.deepStrictEqual(shown,['a','a']);
});

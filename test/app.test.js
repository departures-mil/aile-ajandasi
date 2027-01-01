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

function agendaFixture() {
  const bridge = {
    uid: () => 'owner', photoUrl: id => id === 'photo' ? 'file:///photo.jpg' : '',
    deletePhotoLocal: () => assert.fail('an archived photo was deleted'),
    save: data => { bridge.saved = JSON.parse(data); }, toast() {}
  };
  const ctx = vm.createContext({
    console, Android: bridge, document: { addEventListener() {}, querySelector: () => null }, navigator: { onLine: true },
    addEventListener() {}, setTimeout() {}, clearTimeout() {}, tx: value => value, txPrefetchAll() {}
  });
  ctx.window = ctx;
  const run = script => vm.runInContext(script, ctx);
  run(R('www/config.js'));
  run(R('www/i18n.js'));
  run(R('www/lan.js'));
  run(R('www/app.js').split('\nLanCore.init(')[0]);
  run(`
    render = () => {};
    renderSyncDot = () => {};
    checkNotify = () => {};
    seedTaskClasses = () => {};
    S.settings.lang = 'en';
    S.me = { id: 'my-device', name: 'Owner' };
  `);
  return { run, bridge, ctx };
}

test('Completing and undoing a task keeps edits made after completion', () => {
  const { run } = agendaFixture();
  run(`
    const task = putDoc({ ...newDoc('task'), title: 'Call' });
    const completed = { ...task };
    setDone(completed, true);
    putDoc(completed);
    offerCompletionUndo(completed);
    putDoc({ ...completed, notes: 'New note' });
  `);
  assert.match(run('undoBar()'), /Completed · Call.*<\/span>/);
  run('undoChange()');
  assert.equal(run('S.docs[task.id].done'), false);
  assert.equal(run('S.docs[task.id].notes'), 'New note');
  assert.equal(run('S.docs[task.id].doneAt'), undefined);
});

test('Delete undo survives a cloud commit in flight and Wi-Fi deletion of the original ID', async () => {
  const { run, ctx, bridge } = agendaFixture();
  let releaseCommit;
  ctx.heldCommit = new Promise(resolve => { releaseCommit = resolve; });
  run(`
    S.sync = { ...S.sync, enabled: true, uid: 'owner', adminUid: 'owner', fid: 'test' };
    const task = putDoc({ ...newDoc('task'), title: 'Keep', photos: ['photo'] });
    const peer = { docs: { [task.id]: task }, dels: {} };
    deleteWithUndo([task.id]);
    fsCommit = writes => { firstWrites = writes; return heldCommit; };
    let firstWrites;
    fsListAll = async () => [];
    nat = async () => ({ status: 200, body: JSON.stringify({fields:{adminUid:{stringValue:'owner'}}}) });
  `);
  assert.match(run('undoBar()'), /Archived · Keep/);
  const inflight = run('syncNow()');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(run('firstWrites.length'), 1);
  assert.equal(run("firstWrites[0].delete.endsWith('/' + task.id)"), true);
  run('undoChange(); const restored = Object.values(S.docs)[0];');
  assert.notEqual(run('restored.id'), run('task.id'));
  assert.equal(Object.values(bridge.saved.docs)[0].title, 'Keep');
  assert.equal(run('S.delQ.includes(task.id)'), true);
  assert.equal(run('S.photoUp.includes("photo")'), true);
  releaseCommit({ status: 200 });
  await inflight;
  assert.equal(run('S.delQ.length'), 0);
  assert.equal(run('S.dirty[restored.id]'), 1);
  assert.equal(run('S.docs[restored.id].photos[0]'), 'photo');
  assert.equal(run(`
    const merged = LanCore.merge({ docs: S.docs, dels: S.lanDel }, peer);
    !merged.docs[task.id] && merged.docs[restored.id].title === 'Keep'
  `), true);
  assert.equal(run('LanCore.merge({ docs: peer.docs, dels: S.lanDel }, peer).docs[task.id]'), undefined);
});

test('A failed restore keeps the archive and pending full-access deletion available for retry', () => {
  const { run, bridge } = agendaFixture();
  run(`
    Object.assign(S.sync, { enabled: true, uid: 'delegate', adminUid: 'owner', admins: ['delegate'] });
    const task = putDoc({ ...newDoc('task'), title: 'Retry' });
    deleteWithUndo([task.id]);
  `);
  const save = bridge.save;
  bridge.save = () => false;
  run('undoChange()');
  assert.equal(run('Object.keys(S.docs).length'), 0);
  assert.equal(run('S.arsiv.length'), 1);
  assert.equal(run('S.tomb[task.id].del'), true);
  assert.match(run('undoBar()'), /Archived · Retry/);
  bridge.save = save;
  run('undoChange()');
  assert.equal(run('Object.values(S.docs)[0].title'), 'Retry');
  assert.equal(run('S.arsiv.length'), 0);
  assert.equal(run('S.tomb[task.id].del'), true);
});

test('Archive preview and restore keep the chosen snapshot and current version distinct', () => {
  const { run } = agendaFixture();
  run(`
    const live = putDoc({ ...newDoc('task'), title: 'Current', notes: 'new', photos: ['photo'] });
    backupDoc({ ...live, title: '<Old>', notes: 'old note', del: true, delBy: 'other' }, 'cloud');
    const chosen = S.lanBackup[0];
    const key = archiveKey(chosen);
    backupDoc({ ...live, title: 'Different' }, 'lan');
    let preview;
    openModal = html => { preview = html; };
    previewArchive('lanBackup', S.lanBackup.find(entry => archiveKeys.get(entry) === key));
  `);
  assert.match(run('preview'), /&lt;Old&gt;.*old note/s);
  assert.equal(run('S.lanBackup.length'), 2);
  assert.equal(run("restoreFrom('lanBackup', chosen)"), true);
  assert.equal(run("restoreFrom('lanBackup', chosen)"), false);
  assert.equal(run('S.docs[live.id].title'), 'Current');
  assert.equal(run('S.lanBackup[0].d.title'), 'Different');
  assert.equal(run("Object.values(S.docs).find(d => d.id !== live.id).del"), undefined);
  run("removeUnusedPhoto('photo', live.id)");
  assert.equal(run('S.photoDel.length'), 0);
});

test('Today orders its priorities with a weekly plan and adds a trimmed task for the current day', () => {
  const { run } = agendaFixture();
  run(`
    const today = dayKey(Date.now());
    putDoc({ ...newDoc('task'), title: 'Late task', when: today - 1 });
    putDoc({ ...newDoc('task'), title: 'Done task', when: today, done: true });
    putDoc({ kind: 'net', name: 'Payment plan', until: today + 5 * 86400000 });
  `);
  assert.equal(run("addQuickTask('   ')"), false);
  assert.equal(run("addQuickTask('  New task  ')"), true);
  assert.equal(run("dayKey(docs('task').find(d => d.title === 'New task').when)"), run('today'));
  const html = run('agendaBody()');
  assert.match(html, /Overdue tasks.*Late task.*Tasks today.*New task.*Upcoming payments.*Payment plan.*Next 7 days.*More agenda items.*Done task/s);
  for (const lang of ['tr', 'en', 'ar']) {
    run(`S.settings.lang = '${lang}'`);
    assert.match(run('quickTaskForm()'), /enterkeyhint="done"/);
    assert.doesNotMatch(run('agendaBody()'), /today_overdue|today_payments|today_no_tasks/);
  }
});

test('Localized sync guidance distinguishes pending work, permission, connectivity and device receipts', () => {
  const { run } = agendaFixture();
  run(`
    const peer = { uid: 'phone', id: 'phone-test', name: 'Phone', received: {} };
    Object.assign(S.sync, { enabled: true, uid: 'owner', sentBatch: 'sent', members: [peer] });
  `);
  for (const lang of ['tr', 'en', 'ar']) {
    run(`S.settings.lang = '${lang}'; S.dirty = { new: 1 };`);
    assert.equal(run('syncHeadline()'), run("t('sync_pending', {n: 1})"));
    run("S.sync.lastError = 'HTTP 403'; S.sync.lastErrorStatus = 403");
    assert.equal(run('syncStatus().hint'), run("t('sync_role_hint')"));
    run('navigator.onLine = false');
    assert.equal(run('syncStatus().hint'), run("t('sync_cloud_hint')"));
    run("navigator.onLine = true; S.sync.lastError = ''; S.dirty = {}; peer.received.owner = 'old'");
    assert.equal(run('syncStatus().hint'), run("t('sync_receipt_hint')"));
    run("peer.received.owner = 'sent'");
    assert.equal(run('syncHeadline()'), run("t('sync_arrived', {name: deviceLabel(peer)})"));
  }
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
  const python = process.env.AJANDAM_TEST_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const r = spawnSync(python, [path.join(ROOT, 'tools/kopru.py'), '--dry-run', '--out', out], { encoding: 'utf8', windowsHide: true });
  assert.strictEqual(r.status, 0, r.error?.message || r.stderr);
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
  assert.match(main, /fc\.install\(win, \{ channel: PORTABLE \? 'win-setup' : 'win-app'/);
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

test('Paired live Wi-Fi delivers one-character edits in both directions before cloud sync', async t => {
  const desk = agendaFixture(), phone = agendaFixture();
  const timers = new Map();
  const server = require('../desktop/lan-server');
  let prefs = {};
  server.setup({ appId: 'ajandam', prefsGet: () => prefs, prefsSet: p => { prefs = p; },
    getWindow: () => ({ isDestroyed: () => false, webContents: { send: (_, rid, msg) => desk.ctx.__lanReq(rid, msg) } }) });
  const info = await server.start();
  t.after(() => server.stop());
  assert.ok(info.on);
  for (const [fixture, desktop] of [[desk, true], [phone, false]]) {
    const { ctx, run, bridge } = fixture;
    bridge.lanHttp = () => {};
    bridge.lanReply = server.syncCalls.lanReply;
    ctx.desktop = desktop;
    Object.assign(ctx.document, { getElementById: () => ({}), createElement: () => ({}), body: { appendChild() {} } });
    ctx.setTimeout = (fn, ms) => { if (!desktop) timers.set(ms, fn); };
    ctx.pair = {key:info.key, hosts:['127.0.0.1'], port:info.port};
    ctx.transport = (_, ...args) => server.asyncCalls.lanHttp(...args);
    run(`Object.assign(S.sync,{enabled:true, projectId:'project-a', fid:'family'});
      S.lan = { pairs: [pair] };
      S.sync.adminUid = 'owner';
      S.sync.members = [{uid:'owner',id:'desktop1'}, {uid:'regular',id:'phone001'}];
      LanCore.init({app:'ajandam', isDesktop:()=>desktop, account:lanAccount, native:N,
        call:transport, device:()=>({id:desktop?'desktop1':'phone001'}), loadMeta:()=>S.lan, saveMeta:m=>S.lan=m,
        applyState:lanApply, peerRights:lanPeerRights, exportState:()=>({docs:{...S.docs}, dels:{...S.lanDel}}) });`);
  }
  desk.run("putDoc({id:'task', kind:'task', title:'A'}); saveNow()");
  await timers.get(1200)();
  assert.equal(phone.run('S.docs.task.title'), 'A');
  phone.run("putDoc({...S.docs.task,title:'B'}); saveNow()");
  await timers.get(200)();
  assert.equal(desk.run('S.docs.task.title'), 'B');
  desk.run("putDoc({...S.docs.task,title:'C'}); saveNow()");
  await timers.get(300)();
  assert.equal(phone.run('S.docs.task.title'), 'C');
  server.stop();
  phone.run("putDoc({...S.docs.task,title:'D'}); saveNow()");
  await timers.get(200)();
  assert.ok(phone.run('LanCore.linkError()'));
  assert.equal(desk.run('S.docs.task.title'), 'C');
  await server.start();
  await timers.get(300)();
  assert.equal(desk.run('S.docs.task.title'), 'D');
  assert.equal(phone.run('LanCore.linkError()'), '');
  const scope = {app:'ajandam',account:desk.run('lanAccount()'), dev:{id:'phone001'}};
  const post = async msg => JSON.parse((await server.asyncCalls.lanHttp('POST',
    'http://127.0.0.1:' + info.port + '/lan/sync', JSON.stringify(msg), 3000, info.key)).body);
  await post({...scope,state:{docs:{},dels:{task:Date.now()+100}}});
  assert.equal(desk.run('S.docs.task.title'), 'D');
  for (const denied of [{account:''},{account:'family'},{account:JSON.stringify(['project-b','family'])},{dev:{id:'removed'}}]) {
    const response = await post({...scope,...denied,state:{docs:{},dels:{}}});
    assert.equal(response.error, 'account');
    assert.equal(response.state, undefined);
  }
});

test('Offline one-letter edit survives restart and reaches the third member on authenticated family requests', async () => {
  const store = new Map();
  let online = false;
  function member(id) {
    const f = agendaFixture();
    f.bridge.uid = () => id;
    f.ctx.http = async (fn, method, url, body, auth) => {
      assert.equal(fn, 'http');
      assert.equal(auth, true);
      if (!online) return {status:0};
      if (url.endsWith('/members/removed')) return {status:404};
      if (method === 'POST') {
        for (const {update} of JSON.parse(body).writes) {
          assert.ok(update.name.includes('/families/fam/docs/'));
          store.set(update.name, update);
        }
      }
      return {status:200, body:JSON.stringify({documents:url.includes('/docs?') ? [...store.values()] : []})};
    };
    f.run("nat=http; Object.assign(S.sync,{enabled:true, fid:'fam', uid:N.uid(), admins:[], members:[]})");
    return f;
  }
  const first = member('paired');
  first.run("putDoc({id:'abc',kind:'task',title:'X'}); putDoc({...S.docs.abc,title:'Y'}); saveNow()");
  await first.run('syncNow()');
  assert.equal(first.bridge.saved.dirty.abc, 1);
  const again = member('paired');
  again.bridge.load = () => JSON.stringify(first.bridge.saved);
  again.run('load(); LanCore.preferLocal=()=>true');
  online = true;
  let deliver;
  again.ctx.setTimeout = fn => { deliver = fn; };
  again.run('scheduleSync()');
  await deliver();
  assert.equal(again.run('S.dirty.abc'), undefined);
  const removed = member('removed');
  removed.run("putDoc({id:'private',kind:'task',title:'Z'})");
  await removed.run('syncNow()');
  assert.equal(removed.run('S.sync.lastErrorStatus'), 403);
  assert.equal(removed.run('S.dirty.private'), 1);
  const third = member('third');
  await third.run('syncNow()');
  assert.equal(third.run('S.docs.abc.title'), 'Y');
  third.run("deleteDoc('abc')");
  assert.equal(third.run('S.docs.abc.title'), 'Y');
  third.run("S.sync.admins=['third']; deleteDoc('abc')");
  assert.equal(third.run('S.tomb.abc.delBy'), 'third');
});

test('Firebase emulators deliver the paired edit to a third authenticated family member', {
  skip: process.env.AJANDAM_EMULATOR_TEST !== '1'
}, async () => {
  const project = 'demo-ajandam';
  async function client(device) {
    const response = await fetch('http://127.0.0.1:19099/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo', {
      method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({returnSecureToken:true})
    });
    assert.equal(response.status, 200);
    const auth = await response.json();
    const f = agendaFixture();
    f.bridge.uid = () => auth.localId;
    f.bridge.setSync = () => {};
    f.ctx.emulatorHttp = async (fn, method, url, data, authorized) => {
      if (fn === 'signIn') return {status:200,body:auth.localId};
      assert.equal(fn, 'http');
      assert.equal(authorized, true);
      const endpoint = new URL(url);
      assert.equal(endpoint.host, 'firestore.googleapis.com');
      const r = await fetch('http://127.0.0.1:18085' + endpoint.pathname + endpoint.search, {
        method, headers:{Authorization:'Bearer ' + auth.idToken,'Content-Type':'application/json'}, body:data || undefined
      });
      return {status:r.status,body:await r.text()};
    };
    f.ctx.crypto = crypto.webcrypto;
    f.ctx.deviceId = device;
    f.run('nat=emulatorHttp; S.me.id=deviceId');
    return f;
  }
  const [owner, phone, third] = await Promise.all(['desktop1','phone001','phone003'].map(client));
  await owner.run("createFamily('demo','demo-ajandam','Test')");
  for (const peer of [phone,third]) {
    peer.ctx.invitation = {p:project,k:'demo',f:owner.run('S.sync.fid')};
    await peer.run('joinFamily(invitation)');
  }
  await owner.run('syncNow()');
  assert.equal(owner.run('S.sync.members.length'), 3);
  phone.run("putDoc({id:'shared',kind:'task',title:'A'}); putDoc({...S.docs.shared,title:'B'})");
  owner.ctx.peerState = JSON.parse(phone.run('JSON.stringify({docs:S.docs,dels:{}})'));
  owner.run('lanApply(LanCore.merge({docs:S.docs,dels:{}},peerState))');
  await owner.run('syncNow()');
  assert.equal(owner.run('S.sync.lastError'), '');
  await third.run('syncNow()');
  assert.equal(third.run('S.docs.shared.title'), 'B');
  assert.equal(await third.run("fsCommit([{delete:fsName(famPath('docs/shared'))}]).then(r=>r.status)"), 403);
  await assert.rejects(third.run('setFullRights(S.sync.uid,true)'), /./);
  owner.ctx.thirdUid = third.bridge.uid();
  await owner.run('removeMember(thirdUid)');
  third.run("putDoc({...S.docs.shared,title:'C'})");
  await third.run('syncNow()');
  assert.equal(third.run('S.sync.lastErrorStatus'), 403);
  await owner.run('syncNow()');
  assert.equal(owner.run('S.docs.shared.title'), 'B');
});

test('Switching projects with the same family code isolates records, queues and LAN metadata', () => {
  const {run} = agendaFixture();
  run(`Object.assign(S.sync,{enabled:true, projectId:'p1',fid:'same'});
    S.docs.private={id:'private'}; S.dirty.private=1; S.lan={pairs:[{key:'legacy'}]};
    S.tomb={removed:{id:'removed'}};`);
  run("switchFamilyData('p2','same')");
  assert.equal(run('S.docs.private || S.dirty.private || S.lan.pairs || S.tomb.removed'), undefined);
  run("switchFamilyData('p1','same')");
  assert.equal(run('S.docs.private'), undefined);
  run('restoreFamilyData(lanAccount())');
  assert.equal(run('S.docs.private.id'), 'private');
  assert.equal(run('S.lan.pairs[0].key'), 'legacy');
});

test('office sections report the answering provider through loss, recovery and offline selection', async () => {
  let fail = false, allowed = true, calls = 0;
  const env = {window:{}, MobileModel:{
    available:()=>allowed, request:async (_, __, trace) => {
      calls++;
      if (fail) throw Error();
      trace('office-test', true);
      return '["Meeting"]';
    }
  }, FCYZ:{ready:async()=>true, translate:async()=>({text:'Meeting', engine:'bellek'})}};
  Object.assign(env.window, {MobileModel:env.MobileModel, FCYZ:env.FCYZ});
  vm.runInNewContext(R('www/translate.js'), env);
  const section = () => env.translateSection('Toplantı', 'en', 0);
  assert.equal((await section()).source, 'VS Code · office-test · online');
  fail = true;
  assert.equal((await section()).source, 'Çeviri belleği · offline');
  fail = false;
  assert.equal((await section()).text, 'Meeting');
  allowed = false;
  assert.equal((await section()).source, 'Çeviri belleği · offline');
  assert.equal(calls, 3);
  assert.equal(await env.translateSection('Toplantı', 'en', -1), null);
});



test('fresh model settings route synthetic text and photos without persisting a choice', async () => {
  for (const windows of [true, false]) {
    const prefs = new Map();
    const sent = [];
    const result = JSON.stringify({choices:[{message:{content:'synthetic'}}]});
    const bridge = {modelKeyHas:()=>true,
      request:async (_, body)=>{ sent.push(JSON.parse(body).model); return result; },
      modelRequest:(id, _, body)=>{ sent.push(JSON.parse(body).model); env.window.mobileModelResult(id, result); }};
    const env = {window:{[windows ? 'windowsModel' : 'Android']:bridge}, localStorage:{getItem:k=>prefs.get(k) ?? null},
      navigator:{onLine:true}, FC:{storage:{get:()=>false}}, setTimeout, clearTimeout};
    require('vm').runInNewContext(require('fs').readFileSync(require('path').join(__dirname, '../www/mobile-model.js'),'utf8'), env);
    const model = env.window.MobileModel;
    prefs.set('mobileModel.allowOnline.mobileModel.selection','yes');
    prefs.set('mobileModel.allowOnline.windowsModel.vision','yes');
    prefs.set('mobileModel.allowOnline.mobileModel.vision','yes');
    for (const visual of [false,true,false]) await model.request([{role:'user',content:'Synthetic book'}], visual);
    assert.deepEqual(sent,['DeepSeek-V4.1-Flash-1214-UNCENSORED','Qwen-4-35B-A3B-Abliterated','DeepSeek-V4.1-Flash-1214-UNCENSORED']);
    assert.equal(prefs.has('mobileModel.selection'),false);
  }
});

test('Reopen restores the device queue, accepted result and pause in the same family only', () => {
  const disk = new Map();
  const open = (family, tx = {}) => {
    const env = {window:{},S:{me:{id:'d'},tx}, lanAccount:()=>family, queueMicrotask, setTimeout:()=>1, clearTimeout(){},
      localStorage:{getItem:k=>disk.get(k) ?? null, setItem:(k,v)=>disk.set(k,v)}};
    vm.createContext(env);
    vm.runInContext(R('www/translate.js'), env);
    env.openTranslationJournal();
    return code => vm.runInContext(code,env);
  };
  const before = open('family1');
  before("txWant('ar','second'); txWant('tr','third'); accepted['en|first']='done'; txPaused=true; writeTranslationJournal()");
  const after = open('family1');
  assert.equal(after('txPaused'),true);
  assert.equal(after("Array.from(txPending.keys()).join(',')"),'ar|second,tr|third');
  assert.equal(after("S.tx['en|first']"),'done');
  assert.equal(open('family1',{'en|first':'my edit'})("S.tx['en|first']"),'my edit');
  assert.equal(open('family2')('txPending.size'),0);
});

test('Settings restores translation progress after navigation and language changes', () => {
  let mounted = false;
  let lang = 'en';
  const label = {}, button = {};
  const card = {querySelector: selector => selector === 'span' ? label : button};
  const ctx = vm.createContext({document:{getElementById: () => mounted ? card : null}});
  vm.runInContext(R('www/i18n.js') + '; globalThis.labels = I18N', ctx);
  ctx.t = (key, vars) => ctx.labels[lang][key].replace('{n}', vars?.n ?? '');
  vm.runInContext(R('www/translate.js'), ctx);
  vm.runInContext("txPending.set('item', {}); txStatus('tx_active', 'ar', 'Office Model', 'online')", ctx);
  mounted = true;
  ctx.renderTranslationStatus();
  assert.match(label.textContent, /Office Model · online · Pending sections: 1/);
  assert.equal(button.hidden, false);
  lang = 'ar';
  ctx.renderTranslationStatus();
  assert.match(label.textContent, /Office Model · متصل/);
  assert.doesNotMatch(R('www/index.html'), /tx-progress/);
  assert.match(R('www/app.js'), /id="tx-progress">[\s\S]*?aria-live="polite"/);
});

test('Android translation tries online Qwen after failure and skips both online models in offline mode', async () => {
  let offline = false;
  const sent = [];
  const env = {window:{}, navigator:{onLine:true}, setTimeout, clearTimeout,
    localStorage:{getItem:key => key.includes('allowOnline') ? 'yes' : null},
    FC:{storage:{get:() => offline}}};
  env.window.Android = {modelKeyHas:() => true, modelRequest(id, account, body) {
    const {model} = JSON.parse(body);
    sent.push(model);
    const reply = sent.length === 1 ? '' : JSON.stringify({model, choices:[{message:{content:'["Meeting"]'}}]});
    env.window.mobileModelResult(id, reply);
  }};
  vm.runInNewContext(R('www/mobile-model.js'), env);
  let used;
  const run = () => env.window.MobileModel.request([{role:'user',content:'Synthetic'}], false, name => { used = name; });
  assert.equal(await run(), '["Meeting"]');
  assert.deepEqual(sent, ['DeepSeek-V4.1-Flash-1214-UNCENSORED','Qwen-4-35B-A3B-Abliterated']);
  assert.equal(used, sent[1]);
  offline = true;
  await assert.rejects(run(), /OFFLINE/);
  assert.equal(sent.length, 2);
});

test('paired translation requires both device permissions, matching family and remembered peers', async () => {
  let reply, modelCalls = 0, family = 'family', paired = true;
  const pair = {app:'aj', key:'synthetic', hosts:['192.168.1.8'], port:42000};
  function endpoint(desktop) {
    const prefs = new Map();
    const env = {window:{}, setTimeout:()=>0, localStorage:{getItem:k=>prefs.get(k), setItem:(k,v)=>prefs.set(k,v)}};
    vm.runInNewContext(R('www/lan.js'),env);
    const dev = desktop ? 'pc' : 'phone';
    env.window.LanCore.init({app:'aj', isDesktop:()=>desktop, account:()=>desktop ? family : 'family',
      device:()=>({id:dev}), peerRights:()=>true,
      loadMeta:()=>({pairs:[pair], devices:paired ? [{id:desktop ? 'phone' : 'pc'}] : []}),
      native:{lanReply:(_,body)=>{reply=JSON.parse(body);}},
      call:async (_,method,url,body,timeout,key)=>{
        assert.equal(key,pair.key);
        await pc.__lanReq('test',body);
        return {status:reply.ok ? 200 : 403,body:JSON.stringify(reply)};
      }});
    return env.window;
  }
  const pc = endpoint(true), phone = endpoint(false);
  pc.windowsModel = {request:async (_,body)=>{
    assert.equal(JSON.parse(body).model,'qwen3.5-9b');
    modelCalls++;
    return JSON.stringify({choices:[{message:{content:'["Meeting"]'}}]});
  }};
  const run = () => phone.LanCore.translateRow('Toplantı','en',()=>true,()=>{});
  assert.equal(await run(),null);
  phone.LanCore.setTranslationAllowed(true);
  assert.equal(await run(),null);
  pc.LanCore.setTranslationAllowed(true);
  assert.equal((await run()).text,'Meeting');
  family = 'other';
  assert.equal(await run(),null);
  family = 'family'; paired = false;
  assert.equal(await run(),null);
  assert.equal(modelCalls,1);
});

test('normal Android translation falls back to paired Qwen, then the device engine', async () => {
  let online = true, reachable = true;
  const calls = [];
  const env = {window:{Android:{}}, document:{}, MobileModel:{available:()=>online, request:async()=>{calls.push('online'); throw Error();}},
    FCYZ:{ready:async()=>true,translate:async()=>{calls.push('device');return {engine:'test-device',text:'Meeting'};}}};
  Object.assign(env.window,{MobileModel:env.MobileModel,FCYZ:env.FCYZ,LanCore:{translateRow:async()=>{
    calls.push('paired'); return reachable ? {source:'VS Code · qwen3.5-9b · offline',text:'Meeting'} : null;
  }}});
  vm.runInNewContext(R('www/translate.js'), env);
  const run = () => env.translateSection('Toplantı','en',0);
  assert.match((await run()).source,/qwen3.5-9b/);
  online=false; reachable=false;
  assert.equal((await run()).source,'test-device · offline');
  assert.deepEqual(calls,['online','paired','paired','device']);
});

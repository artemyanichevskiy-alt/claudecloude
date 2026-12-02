const { shell, app, BrowserWindow, ipcMain, screen, desktopCapturer, session, Tray, Menu, nativeImage, clipboard, globalShortcut, net } = require('electron');
const path = require('path'), fs = require('fs');
if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }
const sleep = ms => new Promise(r => setTimeout(r, ms));
const preload = path.join(__dirname, 'preload.js');
const SF = path.join(app.getPath('userData'), 'settings.json');
const defaults = {
  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  weatherMode: 'auto', weather: 'clear',
  windMode: 'auto', windStrength: 30, windDir: 90,
  iconsFall: true, autostart: false, musicVol: 0.8, notes: [], cloudScale: 100, precip: 100, leftIcon: 'sky', music: { liked: [], playlists: [] },
  notif: { on: true, dnd: false, sound: true, pos: 'top-right', duration: 6, sources: { browser: true, game: true, other: true, app: true } },
  alarms: [], timers: [], melodies: [], prevWallpaper: '',
  stopwatch: { running: false, startedAt: 0, elapsed: 0, laps: [] },
  forceWeather: 'off', forceWind: false, forceWindStrength: 60,
  border: { on: false, style: 'rainbow', color: '#00e5ff', width: 6 },
  reminders: [], remindCfg: { from: '09:00', to: '22:00', sound: true },
  fx: { on: false, base: 'RUB', list: ['USD', 'EUR'] },
  voice: { lang: 'ru', model: 'base', autoPin: true }
};
function load() {
  try { const j = JSON.parse(fs.readFileSync(SF, 'utf8')); return { ...defaults, ...j, border: { ...defaults.border, ...(j.border || {}) }, notif: { ...defaults.notif, ...(j.notif || {}), sources: { ...defaults.notif.sources, ...((j.notif || {}).sources || {}) } } }; }
  catch { return { ...defaults, border: { ...defaults.border } }; }
}
let S = load();
const save = () => { try { fs.mkdirSync(path.dirname(SF), { recursive: true }); fs.writeFileSync(SF, JSON.stringify(S, null, 2)); } catch {} };
let overlay, settingsWin, capWin, tray;
const all = () => BrowserWindow.getAllWindows().filter(w => !w.isDestroyed());

/* ---------- окна ---------- */
function createOverlay() {
  const d = screen.getPrimaryDisplay();
  overlay = new BrowserWindow({
    x: d.bounds.x, y: d.bounds.y, width: d.bounds.width, height: d.bounds.height,
    transparent: true, frame: false, resizable: false, movable: false, skipTaskbar: true,
    alwaysOnTop: true, focusable: false, hasShadow: false, show: false,
    webPreferences: { preload, contextIsolation: true, autoplayPolicy: 'no-user-gesture-required' }
  });
  overlay.setAlwaysOnTop(true, 'screen-saver');
  overlay.setIgnoreMouseEvents(true, { forward: true });
  overlay.loadFile('overlay.html');
  overlay.once('ready-to-show', () => overlay.showInactive());
}
const CLOUD_H = 72; // высота облака в overlay.html
function openSettings() {
  if (settingsWin && !settingsWin.isDestroyed()) { settingsWin.show(); settingsWin.focus(); return; }
  const d = screen.getPrimaryDisplay(), wa = d.workArea;
  const bottom = Math.round(6 + CLOUD_H * ((S.cloudScale || 100) / 100));
  const width = Math.min(580, wa.width - 20);
  const height = Math.max(380, Math.min(780, wa.y + wa.height - (d.bounds.y + bottom) - 6));
  settingsWin = new BrowserWindow({
    x: d.bounds.x + Math.round(d.bounds.width / 2 - width / 2), y: d.bounds.y + bottom - 3, width, height,
    title: 'Cloud You PC', frame: false, transparent: true, resizable: false, maximizable: false, hasShadow: false,
    backgroundColor: '#00000000', skipTaskbar: true, show: false, autoHideMenuBar: true,
    webPreferences: { preload, contextIsolation: true }
  });
  settingsWin.setMenu(null);
  settingsWin.setAlwaysOnTop(true, 'screen-saver');
  settingsWin.on('closed', () => stopCompass());
  settingsWin.once('ready-to-show', () => { settingsWin.show(); settingsWin.focus(); });
  settingsWin.loadFile('settings.html');
}
// клик по облаку: если настройки открыты - они «залезают» обратно в облако
function toggleSettings() {
  if (settingsWin && !settingsWin.isDestroyed() && settingsWin.isVisible() && !settingsWin.isMinimized()) settingsWin.webContents.send('settings:close-req');
  else openSettings();
}
const toast = m => { try { notify({ source: 'app', app: 'Cloud You', title: m }, { silent: true }); } catch {}  if (overlay && !overlay.isDestroyed()) overlay.webContents.send('toast', m); };

/* ---------- иконки рабочего стола ---------- */
const desk = () => app.getPath('desktop');
const stash = () => path.join(app.getPath('userData'), 'stash');
const stashFiles = () => { try { return fs.readdirSync(stash()); } catch { return []; } };
function mv(a, b) { try { fs.renameSync(a, b); } catch { fs.cpSync(a, b, { recursive: true }); fs.rmSync(a, { recursive: true, force: true }); } }
let busy = false;
const pushIcons = () => all().forEach(w => w.webContents.send('icons:state', stashFiles().length));
async function dropIcons() {
  if (busy) return; busy = true;
  fs.mkdirSync(stash(), { recursive: true });
  let names = []; try { names = fs.readdirSync(desk()).filter(n => !/^(desktop\.ini|thumbs\.db)$/i.test(n)); } catch {}
  for (const n of names) { try { mv(path.join(desk(), n), path.join(stash(), n)); } catch {} pushIcons(); await sleep(350); }
  busy = false; pushIcons();
}
function moveBack(n) {
  const from = path.join(stash(), n); let to = path.join(desk(), n);
  if (fs.existsSync(to)) { const e = path.extname(n); to = path.join(desk(), path.basename(n, e) + ' (восстановлено)' + e); }
  mv(from, to);
}
async function restoreIcons() {
  if (busy) return; busy = true;
  for (const n of stashFiles()) { try { moveBack(n); } catch {} pushIcons(); await sleep(250); }
  busy = false; pushIcons();
}

/* ---------- скриншот ---------- */
async function startShot() {
  if (capWin && !capWin.isDestroyed()) return;
  if (settingsWin && !settingsWin.isDestroyed()) settingsWin.hide();
  overlay.hide(); await sleep(300);
  const d = screen.getPrimaryDisplay();
  const srcs = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: Math.round(d.bounds.width * d.scaleFactor), height: Math.round(d.bounds.height * d.scaleFactor) } });
  const s = srcs.find(x => x.display_id === String(d.id)) || srcs[0];
  capWin = new BrowserWindow({ x: d.bounds.x, y: d.bounds.y, width: d.bounds.width, height: d.bounds.height, frame: false, alwaysOnTop: true, skipTaskbar: true, resizable: false, movable: false, webPreferences: { preload, contextIsolation: true } });
  capWin.setAlwaysOnTop(true, 'screen-saver');
  capWin.loadFile('capture.html');
  capWin.webContents.once('did-finish-load', () => capWin.webContents.send('shot:image', s.thumbnail.toDataURL()));
  capWin.on('closed', () => { capWin = null; if (overlay && !overlay.isDestroyed()) overlay.showInactive(); });
}

/* ---------- галерея / Cloud Motion ---------- */
let galWin;
const galDirs = () => [path.join(app.getPath('pictures'), 'CloudYou'), path.join(app.getPath('videos'), 'CloudYou')];
const galOk = p => galDirs().includes(path.dirname(path.resolve(p)));
function openGallery() {
  if (galWin && !galWin.isDestroyed()) { galWin.show(); galWin.focus(); return; }
  galWin = new BrowserWindow({ width: 1300, height: 820, title: 'Cloud Motion', backgroundColor: '#12151c', autoHideMenuBar: true, webPreferences: { preload, contextIsolation: true } });
  galWin.setMenu(null); galWin.loadFile('gallery.html');
}
ipcMain.on('gal:open', openGallery);
ipcMain.handle('gal:list', () => galDirs().flatMap(d => { try { return fs.readdirSync(d).map(n => { const p = path.join(d, n); return { name: n, path: p, mtime: fs.statSync(p).mtimeMs, type: /\.(webm|mp4|mov|mkv)$/i.test(n) ? 'video' : 'image' }; }); } catch { return []; } }).filter(f => /\.(png|jpe?g|webp|gif|webm|mp4|mov|mkv)$/i.test(f.name)).sort((a, b) => b.mtime - a.mtime));
ipcMain.handle('gal:read', (_, p) => galOk(p) ? fs.readFileSync(p) : null);
ipcMain.handle('gal:save', (_, buf, ext, kind) => {
  const dir = path.join(kind == 'img' ? app.getPath('pictures') : app.getPath('videos'), 'CloudYou'); fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, 'Export_' + new Date().toISOString().replace(/[:.]/g, '-') + '.' + ext);
  fs.writeFileSync(f, Buffer.from(buf)); toast('✅ Экспорт сохранён в галерею'); return f;
});
ipcMain.on('gal:del', (_, p) => { if (galOk(p)) try { fs.unlinkSync(p); } catch {} });
ipcMain.on('gal:show', (_, p) => { if (galOk(p)) shell.showItemInFolder(p); });

/* ---------- Земля: IP, адрес, текстура ---------- */
const jget = async u => { const r = await net.fetch(u); if (!r.ok) throw 0; return r.json(); };
ipcMain.handle('geo:get', async () => {
  try { const j = await jget('https://ipwho.is/'); if (j.success === false) throw 0;
    return { ip: j.ip, city: j.city, region: j.region, country: j.country, lat: j.latitude, lon: j.longitude, isp: j.connection && j.connection.isp, tz: j.timezone && j.timezone.id }; } catch {}
  try { const j = await jget('https://ipapi.co/json/'); if (j.error) throw 0;
    return { ip: j.ip, city: j.city, region: j.region, country: j.country_name, lat: j.latitude, lon: j.longitude, isp: j.org, tz: j.timezone }; } catch {}
  return null;
});
ipcMain.handle('geo:tex', async () => {
  try { const r = await net.fetch('https://cdn.jsdelivr.net/gh/mrdoob/three.js@r128/examples/textures/planets/earth_atmos_2048.jpg'); if (!r.ok) throw 0;
    return 'data:image/jpeg;base64,' + Buffer.from(await r.arrayBuffer()).toString('base64'); } catch { return null; }
});

/* ---------- IPC ---------- */
ipcMain.handle('settings:get', () => S);
ipcMain.handle('settings:set', (_, p) => {
  S = { ...S, ...p, border: { ...S.border, ...(p.border || {}) } };
  save(); app.setLoginItemSettings({ openAtLogin: !!S.autostart });
  all().forEach(w => w.webContents.send('settings:changed', S)); return S;
});
ipcMain.on('overlay:interactive', (_, v) => overlay && overlay.setIgnoreMouseEvents(!v, { forward: true }));
ipcMain.on('settings:open', openSettings);
ipcMain.on('settings:toggle', toggleSettings);
ipcMain.on('settings:close', () => { if (settingsWin && !settingsWin.isDestroyed()) settingsWin.close(); });
ipcMain.on('icons:drop', dropIcons);
ipcMain.on('icons:restore', restoreIcons);
ipcMain.handle('icons:count', () => stashFiles().length);
ipcMain.on('shot:start', startShot);
ipcMain.on('shot:cancel', () => capWin && capWin.close());
ipcMain.on('shot:done', (_, dataUrl) => {
  const img = nativeImage.createFromDataURL(dataUrl);
  clipboard.writeImage(img);
  const dir = path.join(app.getPath('pictures'), 'CloudYou'); fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, 'Screenshot_' + new Date().toISOString().replace(/[:.]/g, '-') + '.png');
  fs.writeFileSync(f, img.toPNG());
  if (capWin) capWin.close();
  setTimeout(() => toast('✅ Скриншот сделан · сохранён в «Изображения\\CloudYou» и скопирован'), 400);
});
ipcMain.on('rec:start', (_, o) => { if (settingsWin && !settingsWin.isDestroyed()) settingsWin.minimize(); overlay.webContents.send('rec:start', o); });
ipcMain.on('rec:stop', () => overlay.webContents.send('rec:stop'));
ipcMain.on('rec:state', (_, v) => all().forEach(w => w.webContents.send('rec:state', v)));
ipcMain.handle('rec:save', (_, buf) => {
  const dir = path.join(app.getPath('videos'), 'CloudYou'); fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, 'Record_' + new Date().toISOString().replace(/[:.]/g, '-') + '.webm');
  fs.writeFileSync(f, Buffer.from(buf));
  toast('🎬 Видео сохранено · «Видео\\CloudYou»'); return f;
});


/* ---------- обои, таймеры, мелодии ---------- */
const { execFile } = require('child_process');
const bc = () => all().forEach(w => w.webContents.send('settings:changed', S));
function ps(script) {
  return new Promise(res => {
    const f = path.join(app.getPath('temp'), 'cloudyou_' + Date.now() + '.ps1');
    fs.writeFileSync(f, '\ufeff' + script);
    execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', f], { windowsHide: true }, (err, out, se) => {
      try { fs.unlinkSync(f); } catch {}
      res({ err: err ? String(se || err.message) : null, out: String(out || '') });
    });
  });
}
const q = s => "'" + s.replace(/'/g, "''") + "'";
const setWall = p => ps(`$k='HKCU:\\Control Panel\\Desktop'
Set-ItemProperty $k WallpaperStyle 10
Set-ItemProperty $k TileWallpaper 0
Add-Type -TypeDefinition 'using System.Runtime.InteropServices; public class WP{[DllImport("user32.dll",CharSet=CharSet.Auto)] public static extern int SystemParametersInfo(int a,int b,string c,int d);}'
[void][WP]::SystemParametersInfo(20,0,${q(p)},3)`);
ipcMain.handle('screen:size', () => { const d = screen.getPrimaryDisplay(); return { w: d.bounds.width, h: d.bounds.height, sf: d.scaleFactor }; });
ipcMain.handle('wall:set', async (_, dataUrl) => {
  try {
    if (!S.prevWallpaper) {
      const r = await ps("(Get-ItemProperty 'HKCU:\\Control Panel\\Desktop').WallPaper");
      const p = r.out.trim(); if (p) { S.prevWallpaper = p; save(); }
    }
    const dir = path.join(app.getPath('userData'), 'wallpapers'); fs.mkdirSync(dir, { recursive: true });
    fs.readdirSync(dir).forEach(n => { try { fs.unlinkSync(path.join(dir, n)); } catch {} });
    const f = path.join(dir, 'wall_' + Date.now() + '.jpg');
    fs.writeFileSync(f, Buffer.from(dataUrl.split(',')[1], 'base64'));
    const r = await setWall(f); return r.err ? { ok: false, err: r.err } : { ok: true };
  } catch (e) { return { ok: false, err: String(e.message || e) }; }
});
ipcMain.handle('wall:restore', async () => {
  if (!S.prevWallpaper) return { ok: false, err: 'прежние обои не запомнены' };
  const r = await setWall(S.prevWallpaper); return r.err ? { ok: false, err: r.err } : { ok: true };
});
ipcMain.on('list:op', (_, { key, op, item, id }) => {
  if (!['alarms', 'timers'].includes(key)) return;
  let a = (S[key] || []).slice();
  if (op === 'add') a.push({ ...item, id: (item && item.id) || Date.now().toString(36) + Math.random().toString(36).slice(2, 5) });
  if (op === 'remove') a = a.filter(x => x.id !== id);
  if (op === 'update') a = a.map(x => x.id === id ? { ...x, ...item } : x);
  S[key] = a; save(); bc();
});
ipcMain.handle('mel:add', (_, { name, ext, buf }) => {
  const dir = path.join(app.getPath('userData'), 'melodies'); fs.mkdirSync(dir, { recursive: true });
  const id = 'm' + Date.now().toString(36);
  const e = String(ext || 'mp3').replace(/[^a-z0-9]/gi, '').slice(0, 5) || 'mp3';
  const f = path.join(dir, id + '.' + e); fs.writeFileSync(f, Buffer.from(buf));
  S.melodies = [...S.melodies, { id, name, file: f, url: require('url').pathToFileURL(f).href }]; save(); bc(); return id;
});
ipcMain.on('mel:remove', (_, id) => {
  const m = S.melodies.find(x => x.id === id); if (m) { try { fs.unlinkSync(m.file); } catch {} }
  S.melodies = S.melodies.filter(x => x.id !== id); save(); bc();
});
ipcMain.on('overlay:front', () => { if (!overlay) return; overlay.showInactive(); overlay.setAlwaysOnTop(true, 'screen-saver'); overlay.moveTop(); });
ipcMain.on('alarm:test', (_, o) => overlay && overlay.webContents.send('alarm:test', o));


/* ---------- уведомления ---------- */
const http = require('http');
const NPORT = 17345;
const HF = path.join(app.getPath('userData'), 'notifications.json');
let hist = []; try { hist = JSON.parse(fs.readFileSync(HF, 'utf8')); } catch {}
const saveH = () => { try { fs.writeFileSync(HF, JSON.stringify(hist.slice(0, 200))); } catch {} };
let rl = [];
function notify(n, opt = {}) {
  const src = ['browser', 'game', 'app'].includes(n.source) ? n.source : 'other';
  const item = {
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 5), ts: Date.now(), source: src,
    app: String(n.app || '').slice(0, 60), title: String(n.title || '').slice(0, 200), text: String(n.text || n.body || '').slice(0, 500)
  };
  if (!item.title && !item.text) return;
  const c = S.notif;
  if (c.sources[src] === false) return;
  hist.unshift(item); hist = hist.slice(0, 200); saveH();
  all().forEach(w => w.webContents.send('notif:history', hist));
  if (c.on && !c.dnd && !opt.silent && overlay && !overlay.isDestroyed()) overlay.webContents.send('notif:show', item);
}
function startServer() {
  const srv = http.createServer((req, res) => {
    const h = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'POST,GET,OPTIONS', 'Access-Control-Allow-Private-Network': 'true' };
    if (req.method === 'OPTIONS') { res.writeHead(204, h); return res.end(); }
    if (req.method === 'GET') { res.writeHead(200, h); return res.end('Cloud You PC notifications OK'); }
    if (req.method === 'POST' && req.url.startsWith('/notify')) {
      let b = '';
      req.on('data', d => { b += d; if (b.length > 100000) req.destroy(); });
      req.on('end', () => {
        try {
          const now = Date.now(); rl = rl.filter(t => now - t < 10000);
          if (rl.length < 20) { rl.push(now); notify(JSON.parse(b)); }
          res.writeHead(200, h); res.end('ok');
        } catch { res.writeHead(400, h); res.end('bad'); }
      });
      return;
    }
    res.writeHead(404, h); res.end();
  });
  srv.on('error', () => {});
  srv.listen(NPORT, '127.0.0.1');
}
const EXT = {
  'manifest.json': JSON.stringify({
    manifest_version: 3, name: 'Cloud You — уведомления', version: '1.0',
    description: 'Отправляет уведомления сайтов в Cloud You PC',
    host_permissions: ['http://127.0.0.1:17345/*'],
    background: { service_worker: 'background.js' },
    content_scripts: [
      { matches: ['<all_urls>'], js: ['inject.js'], run_at: 'document_start', world: 'MAIN', all_frames: true },
      { matches: ['<all_urls>'], js: ['relay.js'], run_at: 'document_start', all_frames: true }
    ]
  }, null, 2),
  'background.js': `chrome.runtime.onMessage.addListener(m=>{if(m&&m.cy){fetch('http://127.0.0.1:${NPORT}/notify',{method:'POST',headers:{'Content-Type':'text/plain'},body:JSON.stringify({source:'browser',app:m.host,title:m.title,text:m.body})}).catch(()=>{})}});`,
  'relay.js': `window.addEventListener('message',e=>{if(e.source!==window||!e.data||!e.data.__cy)return;chrome.runtime.sendMessage({cy:1,host:location.hostname,title:String(e.data.title).slice(0,200),body:String(e.data.body||'').slice(0,500)})});`,
  'inject.js': `(function(){try{
const O=window.Notification;if(!O)return;
const send=(t,o)=>window.postMessage({__cy:1,title:String(t),body:o&&o.body?String(o.body):''},'*');
function N(t,o){send(t,o);return new O(t,o)}
N.prototype=O.prototype;
Object.defineProperty(N,'permission',{get:()=>O.permission});
N.requestPermission=function(){return O.requestPermission.apply(O,arguments)};
window.Notification=N;
const R=window.ServiceWorkerRegistration&&ServiceWorkerRegistration.prototype;
if(R&&R.showNotification){const s=R.showNotification;R.showNotification=function(t,o){send(t,o);return s.apply(this,arguments)}}
}catch(e){}})();`
};
const extDir = () => path.join(app.getPath('userData'), 'browser-extension');
function writeExt() { fs.mkdirSync(extDir(), { recursive: true }); for (const [n, c] of Object.entries(EXT)) fs.writeFileSync(path.join(extDir(), n), c); }
ipcMain.handle('notif:history', () => hist);
ipcMain.on('notif:clear', () => { hist = []; saveH(); all().forEach(w => w.webContents.send('notif:history', hist)); });
ipcMain.on('notif:test', (_, src) => {
  const t = { browser: ['example.com', 'Новое сообщение', 'Привет! Это тест уведомления из браузера'], game: ['Моя игра', 'Достижение получено', 'Ты нашёл алмазы!'] }[src] || ['Приложение', 'Тестовое уведомление', 'Всё работает'];
  notify({ source: src, app: t[0], title: t[1], text: t[2] });
});
ipcMain.on('notif:push', (_, n) => notify({ ...n, source: 'app', app: 'Cloud You' }, { silent: true }));
ipcMain.on('notif:ext', () => { writeExt(); shell.openPath(extDir()); });


/* ---------- музыка: поиск в интернете, тексты, связь окон ---------- */
const enc = encodeURIComponent;
const jh = async u => { const r = await net.fetch(u, { headers: { 'User-Agent': 'CloudYouPC/1.0 (desktop widget)' } }); if (!r.ok) throw 0; return r.json(); };
const cleanT = s => String(s || '').replace(/\s*[\(\[][^\)\]]*[\)\]]/g, '').replace(/\s+-\s+(remaster|single|live|radio|deluxe|bonus).*$/i, '').trim();
const firstArt = s => String(s || '').split(/,|&|;|\bfeat\.?|\bft\.?/i)[0].trim();
ipcMain.handle('music:search', async (_, q) => {
  q = String(q || '').trim().slice(0, 100); if (!q) return [];
  const itunes = jh(`https://itunes.apple.com/search?term=${enc(q)}&media=music&entity=song&limit=25&lang=ru_ru`)
    .then(j => (j.results || []).map(r => ({ id: 'i' + r.trackId, title: r.trackName, artist: r.artistName, album: r.collectionName || '',
      cover: String(r.artworkUrl100 || '').replace('100x100', '600x600'), url: r.previewUrl, dur: Math.round((r.trackTimeMillis || 0) / 1000), src: 'iTunes' }))).catch(() => []);
  const deezer = jh(`https://api.deezer.com/search?q=${enc(q)}&limit=25`)
    .then(j => (j.data || []).map(r => ({ id: 'd' + r.id, title: r.title, artist: r.artist && r.artist.name, album: r.album && r.album.title || '',
      cover: r.album && (r.album.cover_xl || r.album.cover_big), url: r.preview, dur: r.duration || 0, src: 'Deezer' }))).catch(() => []);
  const [a, b] = await Promise.all([itunes, deezer]);
  const seen = new Set(), out = [];
  for (const t of [...a, ...b]) { if (!t.url || !t.title) continue; const k = (cleanT(t.title) + '|' + firstArt(t.artist)).toLowerCase(); if (seen.has(k)) continue; seen.add(k); out.push(t); }
  return out.slice(0, 40);
});
ipcMain.handle('music:lyrics', async (_, { title, artist, dur }) => {
  const t = cleanT(title), a = firstArt(artist), pick = j => (j && (j.syncedLyrics || j.plainLyrics)) ? { synced: j.syncedLyrics || '', plain: j.plainLyrics || '' } : null;
  try { const r = pick(await jh(`https://lrclib.net/api/get?track_name=${enc(t)}&artist_name=${enc(a)}${dur ? '&duration=' + Math.round(dur) : ''}`)); if (r) return r; } catch {}
  for (const u of [`https://lrclib.net/api/search?track_name=${enc(t)}&artist_name=${enc(a)}`, `https://lrclib.net/api/search?q=${enc(a + ' ' + t)}`]) {
    try { const arr = await jh(u); const p = arr.find(x => x.syncedLyrics) || arr.find(x => x.plainLyrics); const r = pick(p); if (r) return r; } catch {}
  }
  try { const j = await jh(`https://api.lyrics.ovh/v1/${enc(a)}/${enc(t)}`); if (j.lyrics) return { synced: '', plain: String(j.lyrics) }; } catch {}
  return null;
});
ipcMain.handle('music:resolve', async (_, id) => { try { const j = await jh(`https://api.deezer.com/track/${enc(String(id).replace(/^d/, ''))}`); return j.preview || null; } catch { return null; } });
let lastMusic = null;
ipcMain.on('music:cmd', (_, c) => { if (overlay && !overlay.isDestroyed()) overlay.webContents.send('music:cmd', c); });
ipcMain.on('music:state', (_, s) => { lastMusic = s; all().forEach(w => { if (w !== overlay) w.webContents.send('music:state', s); }); });
ipcMain.handle('music:get', () => lastMusic);

/* ---------- карта в облаке (Яндекс.Карты) ---------- */
let mapWin;
function openMap() {
  if (mapWin && !mapWin.isDestroyed()) { mapWin.show(); mapWin.focus(); return; }
  mapWin = new BrowserWindow({ width: 780, height: 560, transparent: true, frame: false, resizable: false, hasShadow: false, title: 'Cloud Map', backgroundColor: '#00000000', webPreferences: { preload, contextIsolation: true } });
  mapWin.setMenu(null); mapWin.loadFile('map.html');
}
ipcMain.on('map:open', openMap);
ipcMain.on('map:close', () => { if (mapWin && !mapWin.isDestroyed()) mapWin.close(); });

/* ---------- компас: датчик Windows (запасной путь, если Chromium не видит датчик) ---------- */
let cpProc = null;
const CP_PS = `[void][Windows.Devices.Sensors.Compass,Windows.Devices.Sensors,ContentType=WindowsRuntime]
$c=[Windows.Devices.Sensors.Compass]::GetDefault()
if(-not $c){[Console]::Out.WriteLine('NONE');exit}
while($true){$r=$c.GetCurrentReading()
if($r){$h=$r.HeadingTrueNorth;if($h -eq $null){$h=$r.HeadingMagneticNorth}
if($h -ne $null){[Console]::Out.WriteLine('H '+([double]$h).ToString([Globalization.CultureInfo]::InvariantCulture))}}
Start-Sleep -Milliseconds 100}`;
function stopCompass() { if (cpProc) { try { cpProc.kill(); } catch {} cpProc = null; } }
ipcMain.on('compass:start', () => {
  if (cpProc) return;
  const f = path.join(app.getPath('temp'), 'cloudyou_compass.ps1');
  try { fs.writeFileSync(f, '\ufeff' + CP_PS); } catch { return; }
  const send = v => { if (settingsWin && !settingsWin.isDestroyed()) settingsWin.webContents.send('compass:data', v); };
  let buf = '';
  cpProc = require('child_process').spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', f], { windowsHide: true });
  cpProc.stdout.on('data', d => {
    buf += d; let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (l === 'NONE') send(null); else if (l.startsWith('H ')) { const h = parseFloat(l.slice(2)); if (isFinite(h)) send(h); }
    }
  });
  cpProc.on('exit', () => { cpProc = null; });
  cpProc.on('error', () => { cpProc = null; });
});
ipcMain.on('compass:stop', stopCompass);

/* ---------- напоминания, курсы валют, голосовые заметки ---------- */
ipcMain.on('remind:test', (_, r) => overlay && !overlay.isDestroyed() && overlay.webContents.send('remind:test', r));

const fxCache = {};
ipcMain.handle('fx:get', async (_, base, force) => {
  base = String(base || 'USD').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 5);
  const c = fxCache[base]; if (c && !force && Date.now() - c.t < 20 * 60000) return c.v;
  let v = null;
  try { const j = await jget('https://open.er-api.com/v6/latest/' + base); if (j.result === 'success' && j.rates) v = { rates: j.rates }; } catch {}
  if (!v) try {
    const j = await jget(`https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/${base.toLowerCase()}.json`);
    const r = j[base.toLowerCase()]; if (r) { const o = {}; for (const k in r) o[k.toUpperCase()] = r[k]; v = { rates: o }; }
  } catch {}
  if (v) fxCache[base] = { t: Date.now(), v };
  return v || (c && c.v) || null;
});

let voiceWin, lastVoice = null;
function ensureVoice() {
  if (voiceWin && !voiceWin.isDestroyed()) return voiceWin;
  voiceWin = new BrowserWindow({ show: false, width: 400, height: 300, skipTaskbar: true, webPreferences: { preload, contextIsolation: true, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required' } });
  voiceWin.loadFile('voice.html');
  voiceWin.on('closed', () => { voiceWin = null; });
  return voiceWin;
}
function voiceCmd(c) {
  const w = ensureVoice(), go = () => { if (!w.isDestroyed()) w.webContents.send('voice:cmd', c); };
  if (w.webContents.isLoading()) w.webContents.once('did-finish-load', go); else go();
}
ipcMain.on('voice:toggle', () => voiceCmd('toggle'));
ipcMain.on('voice:cancel', () => voiceCmd('cancel'));
ipcMain.on('voice:state', (_, st) => { lastVoice = st; all().forEach(w => { if (w !== voiceWin) w.webContents.send('voice:state', st); }); });
ipcMain.handle('voice:get', () => lastVoice);
ipcMain.on('voice:text', (_, text) => {
  const t = String(text || '').trim().slice(0, 300); if (!t) return;
  S.notes = [...(S.notes || []), { id: Date.now(), text: t, pin: !(S.voice && S.voice.autoPin === false), done: false }];
  save(); bc(); toast('📝 Заметка добавлена: ' + t.slice(0, 60));
});

/* ---------- запуск ---------- */
app.whenReady().then(() => {
  session.defaultSession.setPermissionRequestHandler((_, __, cb) => cb(true));
  session.defaultSession.setPermissionCheckHandler(() => true);
  session.defaultSession.setDisplayMediaRequestHandler((req, cb) => {
    const d = screen.getPrimaryDisplay();
    desktopCapturer.getSources({ types: ['screen'] }).then(src => cb({ video: src.find(x => x.display_id === String(d.id)) || src[0], audio: 'loopback' }));
  });
  createOverlay(); startServer(); writeExt();
  const icon = nativeImage.createFromPath(path.join(__dirname, 'build', 'icon.png')).resize({ width: 16, height: 16 });
  tray = new Tray(icon); tray.setToolTip('Cloud You PC');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Показать / скрыть облако (Ctrl+Shift+C)', click: toggleCloud },
    { label: 'Настройки', click: openSettings },
    { label: 'Голосовая заметка (Ctrl+Shift+N)', click: () => voiceCmd('toggle') },
    { label: 'Галерея / Cloud Motion', click: openGallery },
    { label: 'Скриншот (Ctrl+Shift+S)', click: startShot },
    { label: 'Достать иконки', click: restoreIcons },
    { type: 'separator' },
    { label: 'Выход', click: () => app.quit() }
  ]));
  tray.on('click', openSettings);
  globalShortcut.register('Control+Shift+S', startShot);
  globalShortcut.register('Control+Shift+C', toggleCloud);
  globalShortcut.register('Control+Shift+N', () => voiceCmd('toggle'));
  app.setLoginItemSettings({ openAtLogin: !!S.autostart });
});
function toggleCloud() { if (!overlay || overlay.isDestroyed()) return; if (overlay.isVisible()) overlay.hide(); else overlay.showInactive(); }
app.on('window-all-closed', () => {});
app.on('before-quit', () => { // чтобы иконки никогда не пропали
  stopCompass();
  for (const n of stashFiles()) { try { moveBack(n); } catch {} }
});

// Proceso principal de Electron: ventana, red (CORS / User-Agent), almacenamiento y EPG.
const { app, BrowserWindow, ipcMain, dialog, session, safeStorage, net, shell, Menu } = require('electron');
const IS_MAC = process.platform === 'darwin';
const path = require('path');
const fs = require('fs');
const zlib = require('zlib');
const { spawn } = require('child_process');
const http = require('http');
const crypto = require('crypto');
const updater = require('./updater');

// La app se llama SimpleIPTV, pero por dentro conserva el nombre «IPTV»: de él dependen la carpeta de
// datos (listas, favoritos, progreso) y, en Mac, la clave del llavero con la que se cifran las contraseñas.
// Así, al pasar de «IPTV» a «SimpleIPTV» no se pierde nada.
app.setName('IPTV');
const APP_TITLE = 'SimpleIPTV';

const DEFAULT_DATA = {
  sources: [],
  favorites: [],
  history: [],
  progress: {}, // clave del elemento -> { pos, dur, t, done } para películas y episodios
  lastSourceId: null,
  settings: { userAgent: '', xtreamFormat: 'ts', vlcPath: '', compatAlways: false },
};

const dataFile = () => path.join(app.getPath('userData'), 'data.json');
let settings = { ...DEFAULT_DATA.settings };

// ---------- Almacenamiento (contraseñas cifradas con DPAPI vía safeStorage) ----------
function encrypt(text) {
  if (!text) return '';
  if (safeStorage.isEncryptionAvailable()) return 'enc:' + safeStorage.encryptString(text).toString('base64');
  return 'raw:' + Buffer.from(text, 'utf8').toString('base64');
}
function decrypt(value) {
  if (!value) return '';
  try {
    if (value.startsWith('enc:')) return safeStorage.decryptString(Buffer.from(value.slice(4), 'base64'));
    if (value.startsWith('raw:')) return Buffer.from(value.slice(4), 'base64').toString('utf8');
  } catch { /* clave no recuperable */ }
  return '';
}

function loadData() {
  let d;
  try { d = JSON.parse(fs.readFileSync(dataFile(), 'utf8')); } catch { d = {}; }
  const data = { ...structuredClone(DEFAULT_DATA), ...d };
  data.settings = { ...DEFAULT_DATA.settings, ...(d.settings || {}) };
  data.sources = (data.sources || []).map(s => {
    const { passEnc, ...rest } = s;
    return { ...rest, pass: decrypt(passEnc) };
  });
  settings = data.settings;
  return data;
}

function saveData(data) {
  const copy = { ...data };
  copy.sources = (data.sources || []).map(s => {
    const { pass, ...rest } = s;
    return { ...rest, passEnc: encrypt(pass || '') };
  });
  settings = { ...DEFAULT_DATA.settings, ...(data.settings || {}) };
  const tmp = dataFile() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(copy, null, 1), 'utf8');
  fs.renameSync(tmp, dataFile());
  return true;
}

// ---------- Red ----------
async function fetchBuffer(url) {
  const headers = {};
  if (settings.userAgent) headers['User-Agent'] = settings.userAgent;
  const res = await net.fetch(url, { headers, redirect: 'follow' });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
  let buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > 2 && buf[0] === 0x1f && buf[1] === 0x8b) buf = zlib.gunzipSync(buf);
  return buf;
}

async function readSource(target) {
  if (/^https?:\/\//i.test(target)) return (await fetchBuffer(target)).toString('utf8');
  let buf = fs.readFileSync(target);
  if (buf.length > 2 && buf[0] === 0x1f && buf[1] === 0x8b) buf = zlib.gunzipSync(buf);
  return buf.toString('utf8');
}

// ---------- EPG (XMLTV) ----------
function xmltvDate(s) {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?\s*([+-]\d{4})?/.exec(s || '');
  if (!m) return 0;
  const [, Y, Mo, D, h, mi, se = '00', tz] = m;
  let t = Date.UTC(+Y, +Mo - 1, +D, +h, +mi, +se);
  if (tz) {
    const sign = tz[0] === '-' ? -1 : 1;
    t -= sign * (+tz.slice(1, 3) * 60 + +tz.slice(3, 5)) * 60000;
  }
  return t;
}
function xmlText(s) {
  if (!s) return '';
  s = s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e) => {
    const l = e.toLowerCase();
    if (l === 'amp') return '&'; if (l === 'lt') return '<'; if (l === 'gt') return '>';
    if (l === 'quot') return '"'; if (l === 'apos') return "'";
    if (l.startsWith('#x')) return String.fromCodePoint(parseInt(l.slice(2), 16));
    return String.fromCodePoint(parseInt(l.slice(1), 10));
  }).trim();
}
function attr(attrs, name) {
  const m = new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, 'i').exec(attrs) || new RegExp(`\\b${name}\\s*=\\s*'([^']*)'`, 'i').exec(attrs);
  return m ? xmlText(m[1]) : '';
}

function parseXmltv(xml) {
  const now = Date.now();
  const from = now - 3 * 3600e3, to = now + 36 * 3600e3;
  const channels = {};
  const programmes = {};
  const chRe = /<channel\b([^>]*)>([\s\S]*?)<\/channel>/g;
  let m;
  while ((m = chRe.exec(xml))) {
    const id = attr(m[1], 'id');
    if (!id) continue;
    const names = [];
    const dn = /<display-name[^>]*>([\s\S]*?)<\/display-name>/g;
    let n;
    while ((n = dn.exec(m[2]))) names.push(xmlText(n[1]));
    channels[id] = names;
  }
  const prRe = /<programme\b([^>]*)>([\s\S]*?)<\/programme>/g;
  while ((m = prRe.exec(xml))) {
    const start = xmltvDate(attr(m[1], 'start'));
    const stop = xmltvDate(attr(m[1], 'stop')) || start + 3600e3;
    if (stop < from || start > to) continue;
    const ch = attr(m[1], 'channel');
    const t = /<title[^>]*>([\s\S]*?)<\/title>/.exec(m[2]);
    const d = /<desc[^>]*>([\s\S]*?)<\/desc>/.exec(m[2]);
    (programmes[ch] ||= []).push([start, stop, xmlText(t && t[1]), xmlText(d && d[1])]);
  }
  for (const k in programmes) programmes[k].sort((a, b) => a[0] - b[0]);
  return { channels, programmes };
}

// ---------- Modo compatible (FFmpeg integrado) ----------
// FFmpeg abre el stream, convierte lo que Chromium no sabe decodificar (AC3, MPEG-2…) y lo sirve
// como MPEG-TS por un servidor local (127.0.0.1) que reproduce mpegts.js en la ventana.
const ffmpegPath = (() => {
  try { return require('ffmpeg-static').replace('app.asar', 'app.asar.unpacked'); } catch { return null; }
})();
const compat = { server: null, port: 0, plans: new Map(), proc: null };
const BROWSER_VIDEO = ['h264', 'hevc'];

// El FFmpeg integrado no es la misma versión en cada sistema (Mac 6.0, Windows 6.1): solo se pasan
// las opciones que esta copia conoce, para evitar «Error splitting the argument list: Option not found».
let ffHelp = null;
function ffHas(opt) {
  if (ffHelp === null) {
    try {
      const r = require('child_process').spawnSync(ffmpegPath, ['-hide_banner', '-h', 'full'], { windowsHide: true, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 15000 });
      ffHelp = (r.stdout || '') + (r.stderr || '');
    } catch { ffHelp = ''; }
  }
  if (!ffHelp) return ['-readrate', '-user_agent', '-reconnect', '-reconnect_streamed', '-rw_timeout'].includes(opt);
  return new RegExp(`^\\s*${opt.replace(/[-]/g, '\\-')}\\b`, 'm').test(ffHelp);
}
function pushIf(a, opt, value) { if (ffHas(opt)) a.push(opt, value); }

function ffInputArgs(url, live = true, start = 0) {
  const a = [];
  // Saltar a un punto de la película: -ss antes de -i busca en la entrada (rápido, usa peticiones Range).
  if (!live && start > 0) a.push('-ss', String(start));
  // Películas y episodios: leer a ritmo casi real. Si no, FFmpeg vuelca el archivo entero de golpe,
  // el reproductor se satura y va dando saltos (pausa / reproduce en bucle).
  if (!live) { pushIf(a, '-readrate', '1.25'); pushIf(a, '-readrate_initial_burst', '8'); }
  if (/^https?:/i.test(url)) {
    a.push('-user_agent', settings.userAgent || app.userAgentFallback);
    pushIf(a, '-reconnect', '1'); pushIf(a, '-reconnect_streamed', '1');
    pushIf(a, '-reconnect_on_network_error', '1'); pushIf(a, '-reconnect_delay_max', '4');
    pushIf(a, '-rw_timeout', '15000000');
  }
  a.push('-fflags', '+genpts+discardcorrupt', '-analyzeduration', '2000000', '-probesize', '2000000', '-i', url);
  return a;
}

function lastFfError(text) {
  const lines = String(text).split(/\r?\n/).map(l => l.trim()).filter(Boolean)
    .filter(l => !/At least one output file must be specified/.test(l));
  return (lines.reverse().find(l => /error|failed|forbidden|not found|refused|timed out|invalid|denied|\b[45]\d\d\b/i.test(l)) || lines[0] || '').slice(0, 300);
}

function ffProbe(url) {
  return new Promise((resolve, reject) => {
    if (!ffmpegPath || !fs.existsSync(ffmpegPath)) return reject(new Error('FFmpeg no está disponible en esta instalación.'));
    const p = spawn(ffmpegPath, ['-hide_banner', '-nostdin', ...ffInputArgs(url)], { windowsHide: true });
    let err = '';
    const timer = setTimeout(() => p.kill('SIGKILL'), 25000);
    p.stderr.on('data', d => { err += d; });
    p.on('error', e => { clearTimeout(timer); reject(e); });
    p.on('close', () => {
      clearTimeout(timer);
      const v = /Stream #\d+:\d+[^\n]*?: Video: (\w+)([^\n]*)/.exec(err);
      const a = /Stream #\d+:\d+[^\n]*?: Audio: (\w+)/.exec(err);
      if (!v && !a) return reject(new Error(lastFfError(err) || 'No se pudo abrir el stream.'));
      const d = /Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/.exec(err);
      resolve({
        duration: d ? +d[1] * 3600 + +d[2] * 60 + +d[3] : null,
        video: v ? v[1] : null,
        audio: a ? a[1] : null,
        interlaced: !!(v && /top first|bottom first|top coded first|bottom coded first/i.test(v[2])),
      });
    });
  });
}

function stopCompat() {
  if (compat.proc) { try { compat.proc.kill('SIGKILL'); } catch { } compat.proc = null; }
}

function ffOutputArgs(plan) {
  const a = ['-map', '0:v:0?', '-map', '0:a:0?', '-sn', '-dn'];
  if (!plan.video) { /* solo audio */ }
  else if (plan.transcodeVideo) {
    if (plan.interlaced) a.push('-vf', 'yadif=0:-1:0');
    a.push('-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency', '-crf', '22', '-pix_fmt', 'yuv420p', '-g', '50', '-bf', '0');
  } else a.push('-c:v', 'copy');
  if (plan.audio) a.push('-c:a', 'aac', '-b:a', '192k', '-ac', '2', '-ar', '48000');
  a.push('-f', 'mpegts', '-mpegts_flags', '+resend_headers', '-muxdelay', '0', '-flush_packets', '1', 'pipe:1');
  return a;
}

function startCompatServer() {
  return new Promise(resolve => {
    if (compat.server) return resolve();
    compat.server = http.createServer((req, res) => {
      const m = /^\/s\/([a-z0-9]+)(?:\?start=(\d+(?:\.\d+)?))?/.exec(req.url || '');
      const plan = m && compat.plans.get(m[1]);
      if (!plan) { res.writeHead(404); return res.end(); }
      const start = m[2] ? Math.max(0, +m[2]) : 0;
      stopCompat(); // una sola conexión: muchos proveedores no permiten dos a la vez
      const args = ['-hide_banner', '-nostdin', '-loglevel', 'error', ...ffInputArgs(plan.url, plan.live, start), ...ffOutputArgs(plan)];
      const p = spawn(ffmpegPath, args, { windowsHide: true });
      compat.proc = p;
      let err = '';
      res.writeHead(200, { 'Content-Type': 'video/mp2t', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' });
      p.stdout.pipe(res);
      p.stderr.on('data', d => { err = (err + d).slice(-4000); });
      p.on('error', () => res.end());
      p.on('close', () => { plan.lastError = lastFfError(err); res.end(); if (compat.proc === p) compat.proc = null; });
      req.on('close', () => { try { p.kill('SIGKILL'); } catch { } });
    });
    compat.server.listen(0, '127.0.0.1', () => { compat.port = compat.server.address().port; resolve(); });
  });
}

async function prepareCompat(url, opts = {}) {
  stopCompat();
  const info = await ffProbe(url);
  await startCompatServer();
  const token = crypto.randomBytes(12).toString('hex');
  const plan = { url, ...info, live: opts.live !== false, transcodeVideo: !!info.video && (opts.forceTranscode || !BROWSER_VIDEO.includes(info.video)) };
  compat.plans.clear();
  compat.plans.set(token, plan);
  return {
    url: `http://127.0.0.1:${compat.port}/s/${token}`,
    token,
    video: plan.video,
    audio: plan.audio,
    transcodeVideo: plan.transcodeVideo,
    duration: plan.live ? null : plan.duration,
  };
}

// ---------- VLC ----------
function findVlc() {
  const candidates = [
    settings.vlcPath,
    ...(IS_MAC
      ? ['/Applications/VLC.app/Contents/MacOS/VLC', path.join(app.getPath('home'), 'Applications', 'VLC.app', 'Contents', 'MacOS', 'VLC')]
      : [
        path.join(process.env.ProgramFiles || 'C:\\Program Files', 'VideoLAN', 'VLC', 'vlc.exe'),
        path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'VideoLAN', 'VLC', 'vlc.exe'),
      ]),
  ].filter(Boolean);
  return candidates.find(p => { try { return fs.existsSync(p); } catch { return false; } });
}

// ---------- Ventana ----------
function setupNetwork() {
  const ses = session.defaultSession;
  // Las listas y streams IPTV no envían cabeceras CORS: las añadimos para que hls.js / mpegts.js puedan leerlos.
  ses.webRequest.onHeadersReceived((details, cb) => {
    if (details.url.startsWith('file:') || details.url.startsWith('devtools:')) return cb({});
    const h = details.responseHeaders || {};
    for (const k of Object.keys(h)) if (/^access-control-/i.test(k)) delete h[k];
    h['Access-Control-Allow-Origin'] = ['*'];
    h['Access-Control-Allow-Headers'] = ['*'];
    h['Access-Control-Expose-Headers'] = ['*'];
    cb({ responseHeaders: h });
  });
  ses.webRequest.onBeforeSendHeaders((details, cb) => {
    const h = details.requestHeaders;
    if (settings.userAgent) h['User-Agent'] = settings.userAgent;
    if (/^https?:/i.test(details.url)) { delete h['Origin']; delete h['Referer']; }
    cb({ requestHeaders: h });
  });
}

// ---------- Pantalla de arranque (también «Acerca de») ----------
let splash = null;
function openSplash(about = false) {
  if (splash && !splash.isDestroyed()) { splash.focus(); return splash; }
  splash = new BrowserWindow({
    width: 640, height: 404, frame: false, transparent: true, resizable: false, movable: true,
    alwaysOnTop: !about, skipTaskbar: !about, show: false, hasShadow: true, center: true,
    backgroundColor: '#00000000', title: APP_TITLE, fullscreenable: false, minimizable: false, maximizable: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  if (!IS_MAC) splash.removeMenu();
  splash.loadFile(path.join(__dirname, 'renderer', 'splash.html'), { query: { v: app.getVersion(), about: about ? '1' : '' } });
  splash.once('ready-to-show', () => splash && !splash.isDestroyed() && splash.show());
  splash.on('closed', () => { splash = null; });
  return splash;
}
function splashStatus(text) {
  if (splash && !splash.isDestroyed()) splash.webContents.send('splash:status', text);
}

let mainWin = null;
function createWindow() {
  const hidden = !!process.env.IPTV_HIDDEN;
  const showSplash = !hidden && !process.env.IPTV_NO_SPLASH;
  if (showSplash) openSplash(false);
  const shownAt = Date.now();
  const win = new BrowserWindow({
    width: 1400,
    height: 860,
    minWidth: 960,
    minHeight: 600,
    backgroundColor: '#0f1115',
    title: APP_TITLE,
    ...(IS_MAC ? {} : { icon: path.join(__dirname, 'assets', 'icon.ico') }), // en Mac el icono va en el .app
    autoHideMenuBar: true,
    show: false, // se muestra cuando ha cargado (tras la pantalla de arranque)
    webPreferences: {
      backgroundThrottling: !process.env.IPTV_HIDDEN,
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  // En Windows no hace falta menú. En Mac sí: sin él no funcionan Cmd+Q, Cmd+C/V ni Cmd+W.
  if (!IS_MAC) win.removeMenu();
  mainWin = win;
  win.on('closed', () => {
    if (mainWin === win) mainWin = null;
    if (!IS_MAC) app.quit(); // cerrar la ventana principal cierra la app aunque esté abierto «Acerca de»
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.once('ready-to-show', () => {
    if (hidden) return; // pruebas automáticas: la ventana se queda oculta
    if (!showSplash || !splash) return win.show();
    splashStatus('Listo');
    // La animación de arranque dura al menos 2,6 s; luego se desvanece sobre la ventana principal.
    setTimeout(() => {
      win.show();
      if (splash && !splash.isDestroyed()) splash.webContents.send('splash:fade');
      setTimeout(() => { if (splash && !splash.isDestroyed()) splash.close(); }, 450);
    }, Math.max(0, 2600 - (Date.now() - shownAt)));
  });
  win.webContents.on('before-input-event', (_e, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'F12' || (IS_MAC && input.meta && input.alt && input.key.toLowerCase() === 'i')) win.webContents.toggleDevTools();
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
}

// Perfil aparte para pruebas: IPTV_PROFILE=C:\ruta npm start
if (process.env.IPTV_PROFILE) app.setPath('userData', process.env.IPTV_PROFILE);

// Quita "Electron/x.y" del User-Agent por defecto: algunos proveedores lo bloquean.
app.userAgentFallback = app.userAgentFallback.replace(/\s*Electron\/\S+/, '').replace(/\s*(simple)?iptv\/\S+/i, '');

app.whenReady().then(() => {
  loadData();
  setupNetwork();
  if (IS_MAC) {
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      {
        label: APP_TITLE,
        submenu: [
          { label: `Acerca de ${APP_TITLE}`, click: () => openSplash(true) },
          { label: 'Buscar actualizaciones…', click: () => updater.check({ manual: true }) },
          { type: 'separator' },
          { role: 'services', label: 'Servicios' },
          { type: 'separator' },
          { role: 'hide', label: `Ocultar ${APP_TITLE}` },
          { role: 'hideOthers', label: 'Ocultar otros' },
          { role: 'unhide', label: 'Mostrar todo' },
          { type: 'separator' },
          { role: 'quit', label: `Salir de ${APP_TITLE}` },
        ],
      },
      { role: 'editMenu', label: 'Edición' },
      {
        label: 'Ver',
        submenu: [
          { role: 'togglefullscreen', label: 'Pantalla completa' },
          { type: 'separator' },
          { role: 'resetZoom', label: 'Tamaño real' },
          { role: 'zoomIn', label: 'Ampliar' },
          { role: 'zoomOut', label: 'Reducir' },
        ],
      },
      { role: 'windowMenu', label: 'Ventana' },
    ]));
  }

  ipcMain.handle('app:version', () => app.getVersion());
  ipcMain.handle('app:about', () => { openSplash(true); });
  ipcMain.handle('splash:close', e => { const w = BrowserWindow.fromWebContents(e.sender); if (w) w.close(); });
  ipcMain.handle('update:state', () => updater.getState());
  ipcMain.handle('update:check', () => updater.check({ manual: true }));
  ipcMain.handle('update:restart', () => { if (updater.install({ relaunch: true })) app.quit(); });
  updater.onChange(st => { if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('update:state', st); });
  ipcMain.handle('data:load', () => loadData());
  ipcMain.handle('data:save', (_e, data) => saveData(data));
  ipcMain.handle('net:text', (_e, target) => readSource(target));
  ipcMain.handle('epg:load', async (_e, target) => parseXmltv(await readSource(target)));
  ipcMain.handle('dialog:openPlaylist', async () => {
    const r = await dialog.showOpenDialog({
      title: 'Elegir lista M3U',
      properties: ['openFile'],
      filters: [{ name: 'Listas M3U', extensions: ['m3u', 'm3u8', 'txt'] }, { name: 'Todos', extensions: ['*'] }],
    });
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle('compat:prepare', (_e, url, opts) => prepareCompat(url, opts));
  ipcMain.handle('compat:stop', () => stopCompat());
  ipcMain.handle('compat:lastError', (_e, token) => (compat.plans.get(token) || {}).lastError || '');
  ipcMain.handle('vlc:available', () => !!findVlc());
  ipcMain.handle('vlc:open', (_e, url, title) => {
    const vlc = findVlc();
    if (!vlc) throw new Error('No se encontró VLC');
    const args = [url];
    if (title) args.push(`--meta-title=${title}`);
    if (settings.userAgent) args.push(`--http-user-agent=${settings.userAgent}`);
    spawn(vlc, args, { detached: true, stdio: 'ignore' }).unref();
    return true;
  });

  createWindow();
  app.on('activate', () => { if (!mainWin) createWindow(); });
  // Buscar actualizaciones al abrir (y cada 6 horas si la app se queda abierta)
  setTimeout(() => updater.check(), 4000);
  setInterval(() => updater.check(), 6 * 3600e3);
});

// Si hay una versión descargada, se instala al cerrar la app (sin volver a abrirla).
app.on('will-quit', () => { if (updater.hasPending()) updater.install({ relaunch: false }); });

app.on('window-all-closed', () => { stopCompat(); if (process.platform !== 'darwin') app.quit(); });
app.on('before-quit', stopCompat);

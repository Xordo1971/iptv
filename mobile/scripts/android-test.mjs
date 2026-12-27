// Prueba automática de la app de Android en el emulador (GitHub Actions).
// Uso: node mobile/scripts/android-test.mjs <apk de depuración> <apk final> <carpeta con prueba.ts y pelicula.mkv> <carpeta de capturas>
//  1. Instala la app (depuración), arranca y espera a la interfaz.
//  2. Le añade una lista M3U servida desde el ordenador (10.0.2.2) y comprueba que salen los canales.
//  3. Abre un canal (MPEG-2 + AC3) en el reproductor VLC y comprueba que avanza.
//  4. Abre una película, avanza unos segundos, sale y comprueba que se guardaron el historial y el progreso.
//  5. Instala el APK final (firmado) y comprueba que arranca.
import { execFileSync, spawn } from 'child_process';
import fs from 'fs';
import http from 'http';
import path from 'path';

const [debugApk, releaseApk, mediaDir, shots] = process.argv.slice(2);
const PKG = 'es.pacofrade.simpleiptv';
// Escritura directa: con process.exit() se perdería lo que quede en el búfer de la salida
// (si la salida está ocupada —EAGAIN— se reintenta hasta que acepte todo)
function writeAll(fd, text) {
  let buf = Buffer.from(text);
  while (buf.length) {
    try { buf = buf.subarray(fs.writeSync(fd, buf)); }
    catch (e) { if (e.code !== 'EAGAIN') throw e; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20); }
  }
}
const log = (...a) => writeAll(1, a.join(' ') + '\n');
const logErr = (...a) => writeAll(2, a.join(' ') + '\n');
fs.mkdirSync(shots, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const adb = (...a) => execFileSync('adb', a, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const fail = msg => { logErr('PRUEBA ANDROID FALLIDA:', msg); try { fs.writeFileSync(path.join(shots, 'logcat.txt'), adb('logcat', '-d')); } catch { } process.exit(1); };
const shot = name => { fs.writeFileSync(path.join(shots, name + '.png'), execFileSync('adb', ['exec-out', 'screencap', '-p'], { maxBuffer: 64 * 1024 * 1024 })); log('captura', name); };
async function waitLog(re, secs, what) {
  for (let i = 0; i < secs; i++) {
    const m = adb('logcat', '-d').match(re);
    if (m) return m;
    await sleep(1000);
  }
  fail('no llegó: ' + what);
}

// Servidor con la lista y los vídeos de prueba (el emulador ve el ordenador en 10.0.2.2)
const m3u = ['#EXTM3U',
  '#EXTINF:-1 tvg-id="p1" group-title="Prueba",Canal de prueba MPEG-2 AC3', 'http://10.0.2.2:8765/prueba.ts',
  '#EXTINF:-1 tvg-id="p2" group-title="Prueba",Canal de prueba 2', 'http://10.0.2.2:8765/prueba.ts',
  '#EXTINF:-1 tvg-id="p3" group-title="Otros",Canal de prueba 3', 'http://10.0.2.2:8765/prueba.ts',
  '#EXTINF:-1 group-title="Películas",Película de prueba', 'http://10.0.2.2:8765/pelicula.mkv', ''].join('\n');
const server = http.createServer((req, res) => {
  if (req.url === '/test.m3u') { res.writeHead(200); return res.end(m3u); }
  const f = path.join(mediaDir, path.basename(req.url));
  if (!fs.existsSync(f)) { res.writeHead(404); return res.end(); }
  const size = fs.statSync(f).size;
  const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
  if (range) {
    const start = +range[1], end = range[2] ? +range[2] : size - 1;
    res.writeHead(206, { 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes' });
    return fs.createReadStream(f, { start, end }).pipe(res);
  }
  res.writeHead(200, { 'Content-Length': size, 'Accept-Ranges': 'bytes' });
  fs.createReadStream(f).pipe(res);
}).listen(8765, '0.0.0.0');

// Consola de la interfaz (WebView) por DevTools: solo en el APK de depuración
async function devtools() {
  const pid = adb('shell', 'pidof', PKG).trim();
  adb('forward', 'tcp:9333', `localabstract:webview_devtools_remote_${pid}`);
  let page;
  for (let i = 0; i < 20 && !page; i++) {
    try { page = (await (await fetch('http://127.0.0.1:9333/json')).json()).find(t => t.type === 'page'); } catch { }
    if (!page) await sleep(1000);
  }
  if (!page) fail('no se pudo conectar con la interfaz');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0;
  const pending = new Map();
  ws.onmessage = m => { const d = JSON.parse(m.data); if (pending.has(d.id)) { pending.get(d.id)(d.result); pending.delete(d.id); } };
  const evaluate = expression => new Promise(r => {
    const my = ++id;
    pending.set(my, res => r(res && res.result ? res.result.value : undefined));
    ws.send(JSON.stringify({ id: my, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
  });
  return { evaluate, close: () => ws.close() };
}

async function start() {
  adb('logcat', '-c');
  adb('shell', 'am', 'start', '-n', `${PKG}/.MainActivity`);
  await waitLog(/SIMPLEIPTV_READY/, 90, 'arranque de la interfaz');
  await sleep(1500);
}

// 1. Arranque
adb('install', '-r', '-g', debugApk);
await start();
shot('1-inicio');

// 2. Lista de prueba
let dt = await devtools();
await dt.evaluate(`(async () => {
  const d = await api.loadData();
  d.sources = [{ id: 'prueba', name: 'Lista de prueba', type: 'm3u', url: 'http://10.0.2.2:8765/test.m3u', epgUrl: '' }];
  d.lastSourceId = 'prueba';
  await api.saveData(d);
  return true;
})()`);
dt.close();
adb('shell', 'am', 'force-stop', PKG);
await start();
dt = await devtools();
let rows = 0;
for (let i = 0; i < 20 && rows < 3; i++) { rows = await dt.evaluate(`document.querySelectorAll('.row').length`); if (rows < 3) await sleep(1000); }
log('canales en la lista:', rows);
shot('2-lista');
if (rows < 3) fail('no salen los canales de la lista');

// 3. Canal en directo
adb('logcat', '-c');
await dt.evaluate(`document.querySelector('.row').click(), true`);
await waitLog(/SimpleIPTVPlayer: playing/, 40, 'reproducción del canal');
await waitLog(/SimpleIPTVPlayer: position ([3-9]|\d\d)/, 40, 'que el canal avance');
await sleep(1500);
shot('3-directo');
adb('shell', 'input', 'keyevent', 'KEYCODE_DPAD_CENTER'); // muestra los controles
await sleep(800);
shot('4-directo-controles');
adb('shell', 'input', 'keyevent', 'KEYCODE_BACK');
adb('shell', 'input', 'keyevent', 'KEYCODE_BACK');
await sleep(2000);

// 4. Película: avanzar y salir; debe quedar en el historial y con progreso guardado
adb('logcat', '-c');
await dt.evaluate(`(async () => { document.querySelector('.tab[data-tab=movie]').click(); await new Promise(r => setTimeout(r, 800)); document.querySelector('.row').click(); return true; })()`);
await waitLog(/SimpleIPTVPlayer: playing/, 40, 'reproducción de la película');
await waitLog(/SimpleIPTVPlayer: position ([7-9]|\d\d)/, 40, 'que la película avance');
adb('shell', 'input', 'keyevent', 'KEYCODE_DPAD_RIGHT'); // +10 s y muestra los controles
await sleep(1500);
shot('5-pelicula-controles');
adb('shell', 'input', 'keyevent', 'KEYCODE_BACK');
adb('shell', 'input', 'keyevent', 'KEYCODE_BACK');
await sleep(2500);
const saved = await dt.evaluate(`api.loadData().then(d => ({ history: d.history.map(h => h.name), progress: Object.values(d.progress).map(p => [p.item && p.item.name, p.pos, p.dur]) }))`);
log('guardado:', JSON.stringify(saved));
shot('6-vuelta');
dt.close();
if (!saved || saved.history.length < 2) fail('no se guardó el historial');
if (!saved.progress.length || !(saved.progress[0][1] >= 5)) fail('no se guardó por dónde iba la película');

// 5. APK final (firmado): se instala de cero y tiene que arrancar
adb('uninstall', PKG);
adb('install', '-g', releaseApk);
await start();
shot('7-apk-final');

server.close();
// Las capturas también van al registro (en base64), para poder verlas sin descargar nada
for (const f of fs.readdirSync(shots).filter(f => f.endsWith('.png')).sort()) {
  log(`CAPTURA-INICIO ${f}`);
  const b64 = fs.readFileSync(path.join(shots, f)).toString('base64');
  for (let i = 0; i < b64.length; i += 4000) log('CAPTURA ' + b64.slice(i, i + 4000));
  log(`CAPTURA-FIN ${f}`);
}
log('PRUEBA ANDROID SUPERADA');
process.exit(0);

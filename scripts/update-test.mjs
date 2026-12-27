// Prueba automática de la actualización: sirve en 127.0.0.1 una «versión 9.9.9» falsa (con el
// instalador recién compilado), abre la app empaquetada apuntando a ella y comprueba que la app la
// descarga, se cierra y se instala sola.
// Uso: node scripts/update-test.mjs --exe <app> --asset <archivo> --name <nombre en la Release>
//        --expect <ruta que debe existir al acabar> [--gone <ruta que debe desaparecer>] [--remove <ruta a borrar antes>]
import { spawn } from 'child_process';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';

const opt = {};
for (let i = 2; i < process.argv.length; i += 2) opt[process.argv[i].replace(/^--/, '')] = process.argv[i + 1];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const fail = msg => { console.error('PRUEBA DE ACTUALIZACIÓN FALLIDA:', msg); process.exit(1); };

if (opt.remove) fs.rmSync(opt.remove, { recursive: true, force: true });

const size = fs.statSync(opt.asset).size;
const server = http.createServer((req, res) => {
  const port = server.address().port;
  if (req.url === '/release.json') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({
      tag_name: 'v9.9.9', body: 'Versión de prueba',
      assets: [{ name: opt.name, size, browser_download_url: `http://127.0.0.1:${port}/${encodeURIComponent(opt.name)}` }],
    }));
  }
  if (req.url === '/' + encodeURIComponent(opt.name)) {
    res.writeHead(200, { 'Content-Length': size, 'Content-Type': 'application/octet-stream' });
    return fs.createReadStream(opt.asset).pipe(res);
  }
  res.writeHead(404); res.end();
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const feed = `http://127.0.0.1:${server.address().port}/release.json`;
console.log('Release falsa en', feed);

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'iptv-upd-'));
const child = spawn(opt.exe, [], {
  env: { ...process.env, IPTV_UPDATE_FEED: feed, IPTV_UPDATE_TEST: '1', IPTV_NO_SPLASH: '1', IPTV_PROFILE: profile },
  stdio: 'inherit',
});
const code = await Promise.race([
  new Promise(r => child.on('exit', r)),
  sleep(180000).then(() => { child.kill(); return 'timeout'; }),
]);
console.log('La app se cerró con código', code);
if (code === 'timeout') fail('la app no se cerró sola tras descargar la actualización');
if (code !== 0) fail('la app terminó con error ' + code);

// El instalador o el script de sustitución siguen trabajando un rato tras cerrarse la app.
for (let i = 0; i < 120; i++) {
  const ok = fs.existsSync(opt.expect) && (!opt.gone || !fs.existsSync(opt.gone));
  if (ok) { await sleep(3000); break; }
  await sleep(1000);
}
server.close();
if (!fs.existsSync(opt.expect)) fail('no apareció ' + opt.expect);
if (opt.gone && fs.existsSync(opt.gone)) fail('no se quitó ' + opt.gone);
console.log('PRUEBA DE ACTUALIZACIÓN SUPERADA');
process.exit(0);

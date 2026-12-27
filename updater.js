// Actualizaciones automáticas desde las Releases de GitHub (repositorio público).
// Al abrir la app se mira la última versión publicada; si es más nueva se descarga en segundo plano
// y se instala sola al cerrar la app (o al pulsar «Reiniciar ahora»).
//   · Windows instalado: se ejecuta el instalador nuevo en silencio y vuelve a abrir la app.
//   · Windows portable: se sustituye el .exe portable por el nuevo.
//   · Mac: se descarga el .zip de la arquitectura del Mac y se sustituye el .app.
const { app, net } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');

const REPO = 'Xordo1971/iptv';
// IPTV_UPDATE_FEED sustituye la dirección de GitHub (solo para la prueba automática de actualización).
const API = process.env.IPTV_UPDATE_FEED || `https://api.github.com/repos/${REPO}/releases/latest`;

const state = { status: 'idle', version: null, progress: 0, error: '', notes: '' };
let listeners = [];
let pending = null; // { kind, file, version }
let installing = false;

function emit(patch) {
  Object.assign(state, patch);
  for (const l of listeners) { try { l({ ...state }); } catch { } }
}

function newer(a, b) { // ¿a > b?
  const pa = String(a).replace(/^v/, '').split(/[.-]/).map(n => parseInt(n, 10) || 0);
  const pb = String(b).replace(/^v/, '').split(/[.-]/).map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  }
  return false;
}

function installKind() {
  if (process.platform === 'darwin') return 'mac';
  if (process.platform === 'win32') return process.env.PORTABLE_EXECUTABLE_FILE ? 'portable' : 'nsis';
  return null;
}

function pickAsset(assets, kind, arch = process.arch) {
  const tests = {
    nsis: n => /setup.*\.exe$/i.test(n),
    portable: n => /-portable\.exe$/i.test(n),
    mac: n => new RegExp(`-mac-${arch}\\.zip$`, 'i').test(n),
  };
  return (assets || []).find(a => tests[kind] && tests[kind](a.name)) || null;
}

async function download(asset, dest) {
  const res = await net.fetch(asset.browser_download_url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`HTTP ${res.status} al descargar ${asset.name}`);
  const total = asset.size || +res.headers.get('content-length') || 0;
  const tmp = dest + '.part';
  const out = fs.createWriteStream(tmp);
  const hash = crypto.createHash('sha256');
  const reader = res.body.getReader();
  let got = 0, lastEmit = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const buf = Buffer.from(value);
      hash.update(buf);
      got += buf.length;
      if (!out.write(buf)) await new Promise(r => out.once('drain', r));
      if (total && Date.now() - lastEmit > 300) { lastEmit = Date.now(); emit({ progress: got / total }); }
    }
  } finally {
    await new Promise(r => out.end(r));
  }
  if (total && got !== total) throw new Error('La descarga llegó incompleta');
  const digest = /^sha256:([0-9a-f]{64})$/i.exec(asset.digest || '');
  if (digest && digest[1].toLowerCase() !== hash.digest('hex')) throw new Error('La descarga está dañada (no coincide la suma de comprobación)');
  fs.renameSync(tmp, dest);
}

function sh(cmd, args) {
  return new Promise((resolve, reject) => execFile(cmd, args, (e, so, se) => e ? reject(new Error(se || e.message)) : resolve(so)));
}

// Carpeta .app en la que corre esta app (…/SimpleIPTV.app/Contents/MacOS/SimpleIPTV)
function currentMacBundle() {
  const m = /^(.*?\.app)\//.exec(process.execPath);
  return m ? m[1] : null;
}

async function check({ manual = false } = {}) {
  const kind = installKind();
  if (!app.isPackaged || !kind || process.env.IPTV_HIDDEN || process.env.IPTV_NO_UPDATE) {
    if (manual) emit({ status: 'error', error: 'solo funciona en la app instalada' });
    return;
  }
  if (state.status === 'checking' || state.status === 'downloading' || state.status === 'ready') return;
  try {
    emit({ status: 'checking', error: '' });
    const res = await net.fetch(API, { headers: { Accept: 'application/vnd.github+json' } });
    if (!res.ok) throw new Error(`GitHub respondió ${res.status}`);
    const rel = await res.json();
    const version = String(rel.tag_name || '').replace(/^v/, '');
    if (!version || !newer(version, app.getVersion())) return emit({ status: 'latest', version });
    const asset = pickAsset(rel.assets, kind);
    if (!asset) throw new Error('La versión nueva no trae instalador para este sistema');
    if (kind === 'mac' && !currentMacBundle()) throw new Error('No se encontró la carpeta de la app');

    emit({ status: 'downloading', version, progress: 0, notes: rel.body || '' });
    const dir = path.join(app.getPath('temp'), 'SimpleIPTV-update');
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, asset.name);
    await download(asset, file);

    if (kind === 'mac') {
      const unpacked = path.join(dir, 'app');
      await sh('/usr/bin/ditto', ['-x', '-k', file, unpacked]);
      const bundle = fs.readdirSync(unpacked).find(n => n.endsWith('.app'));
      if (!bundle) throw new Error('El .zip no contiene la app');
      pending = { kind, file: path.join(unpacked, bundle), version };
    } else {
      pending = { kind, file, version };
    }
    emit({ status: 'ready', progress: 1 });
    if (process.env.IPTV_UPDATE_TEST) { install({ relaunch: false }); app.quit(); } // prueba automática
  } catch (e) {
    if (process.env.IPTV_UPDATE_TEST) { console.error('Actualización fallida:', e.message); app.exit(3); }
    emit({ status: 'error', error: e.message || String(e) });
  }
}

// Lanza el proceso que instala la versión descargada en cuanto esta app se cierre.
function install({ relaunch = true } = {}) {
  if (!pending || installing) return false;
  installing = true;
  const { kind, file } = pending;
  const pid = String(process.pid);
  if (kind === 'nsis') {
    // Instalador NSIS de electron-builder: /S silencioso, --updated (sin preguntas), --force-run (abrir al acabar)
    const args = ['/S', '--updated'];
    if (relaunch) args.push('--force-run');
    spawn(file, args, { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  } else if (kind === 'portable') {
    const target = process.env.PORTABLE_EXECUTABLE_FILE;
    const script = path.join(path.dirname(file), 'actualizar.cmd');
    fs.writeFileSync(script, [
      '@echo off',
      `:wait`,
      `tasklist /FI "PID eq ${pid}" | find "${pid}" >nul && (timeout /t 1 /nobreak >nul & goto wait)`,
      'set n=0',
      ':copy',
      `copy /y "${file}" "${target}" >nul && goto done`,
      'set /a n+=1',
      'if %n% geq 30 goto end',
      'timeout /t 1 /nobreak >nul',
      'goto copy',
      ':done',
      relaunch ? `start "" "${target}"` : 'rem',
      ':end',
      '',
    ].join('\r\n'));
    spawn('cmd.exe', ['/c', script], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  } else if (kind === 'mac') {
    const old = currentMacBundle();
    const target = path.join(path.dirname(old), path.basename(file)); // p. ej. /Applications/SimpleIPTV.app
    const script = path.join(path.dirname(path.dirname(file)), 'actualizar.sh');
    fs.writeFileSync(script, `#!/bin/sh
# Espera a que se cierre la app, sustituye el .app y la vuelve a abrir.
while kill -0 ${pid} 2>/dev/null; do sleep 0.5; done
NEW=${JSON.stringify(file)}
OLD=${JSON.stringify(old)}
TARGET=${JSON.stringify(target)}
xattr -dr com.apple.quarantine "$NEW" 2>/dev/null
rm -rf "$TARGET.old"
if [ -e "$TARGET" ]; then mv "$TARGET" "$TARGET.old" || exit 1; fi
if mv "$NEW" "$TARGET"; then
  rm -rf "$TARGET.old"
  if [ "$OLD" != "$TARGET" ]; then rm -rf "$OLD"; fi
else
  [ -e "$TARGET.old" ] && mv "$TARGET.old" "$TARGET"
  TARGET="$OLD"
fi
${relaunch ? 'open "$TARGET"' : ':'}
`);
    fs.chmodSync(script, 0o755);
    spawn('/bin/sh', [script], { detached: true, stdio: 'ignore' }).unref();
  }
  return true;
}

module.exports = {
  check,
  install,
  getState: () => ({ ...state }),
  onChange: fn => { listeners.push(fn); },
  hasPending: () => !!pending && !installing,
  _test: { newer, pickAsset },
};

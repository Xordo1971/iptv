// Prueba rápida de la app ya empaquetada: la abre (oculta), espera a que cargue la interfaz y
// comprueba que los reproductores están y que el FFmpeg integrado analiza un vídeo de prueba.
// Uso: node scripts/smoke.mjs <ruta al ejecutable> <vídeo de prueba>
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const [exe, sample] = process.argv.slice(2);
const port = 9400 + Math.floor(Math.random() * 400);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'iptv-smoke-'));
const child = spawn(exe, [`--remote-debugging-port=${port}`], {
  env: { ...process.env, IPTV_HIDDEN: '1', IPTV_PROFILE: profile },
  stdio: 'inherit',
});
const sleep = ms => new Promise(r => setTimeout(r, ms));
let ok = false;
try {
  let page;
  for (let i = 0; i < 60 && !page; i++) {
    await sleep(1000);
    try { page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === 'page'); } catch { }
  }
  if (!page) throw new Error('La ventana no llegó a abrirse');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  const evaluate = expression => new Promise(res => {
    ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id === 1) res(d.result); };
    ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
  });
  // Esperar a que la interfaz haya cargado del todo (scripts incluidos); en Windows puede tardar.
  for (let i = 0; i < 60; i++) {
    const r0 = await evaluate(`document.readyState === 'complete' && typeof mpegts !== 'undefined' && !!document.getElementById('listMessage').textContent`);
    if (r0.result && r0.result.value) break;
    await sleep(500);
  }
  const r = await evaluate(`(async () => ({
    title: document.title,
    hls: typeof Hls !== 'undefined' && Hls.isSupported(),
    mpegts: typeof mpegts !== 'undefined' && mpegts.getFeatureList().mseLivePlayback,
    version: await api.version(),
    welcome: document.getElementById('listMessage').textContent,
    // Guardar una contraseña y volver a leerla (cifrado con el llavero de Mac / DPAPI de Windows)
    crypt: await (async () => {
      const d = await api.loadData();
      await api.saveData({ ...d, sources: [{ id: 'prueba', name: 'Prueba', type: 'xtream', server: 'http://x', user: 'u', pass: 'secreto' }] });
      const back = await api.loadData();
      await api.saveData(d);
      return back.sources[0] && back.sources[0].pass === 'secreto';
    })(),
    compat: await api.compatPrepare(${JSON.stringify(sample)}, { live: false }).then(i => ({ video: i.video, audio: i.audio, duration: i.duration, transcodeVideo: i.transcodeVideo })).catch(e => 'ERROR: ' + e.message),
    // Reproducir de verdad (película y directo): FFmpeg tiene que aceptar todas las opciones y entregar datos.
    stream: await (async () => {
      const out = {};
      for (const live of [false, true]) {
        try {
          const i = await api.compatPrepare(${JSON.stringify(sample)}, { live });
          const ctl = new AbortController();
          const res = await fetch(i.url, { signal: ctl.signal });
          const reader = res.body.getReader();
          let bytes = 0;
          const t0 = Date.now();
          while (bytes < 200000 && Date.now() - t0 < 20000) { const c = await reader.read(); if (c.done) break; bytes += c.value.length; }
          ctl.abort();
          out[live ? 'live' : 'vod'] = bytes >= 200000 ? 'OK ' + bytes : 'FALLO ' + bytes + ' bytes · ' + await api.compatLastError(i.token);
        } catch (e) { out[live ? 'live' : 'vod'] = 'ERROR: ' + e.message; }
      }
      return out;
    })(),
  }))()`);
  const v = r.result && r.result.value;
  console.log(JSON.stringify(v || r, null, 2));
  ok = !!(v && v.hls && v.mpegts && v.crypt && v.compat && v.compat.video === 'mpeg2video' && v.compat.audio === 'ac3' && v.compat.transcodeVideo
    && /^OK/.test(v.stream.vod) && /^OK/.test(v.stream.live));
  ws.close();
} catch (e) {
  console.error('Fallo en la prueba:', e.message);
} finally {
  child.kill();
}
console.log(ok ? 'PRUEBA SUPERADA' : 'PRUEBA FALLIDA');
process.exit(ok ? 0 : 1);

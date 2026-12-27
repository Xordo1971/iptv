// Capa nativa de la app de Android (Capacitor). Ofrece a la interfaz el mismo «api» que la app de
// escritorio (fetchText, loadEpg, loadData, saveData…) más el reproductor VLC y el actualizador.
// Fuera de Android (pruebas en el navegador) usa sustitutos sencillos.
(() => {
  const cap = window.capacitorExports;
  const isNative = !!(window.Capacitor && Capacitor.isNativePlatform && Capacitor.isNativePlatform());
  const plugin = name => (isNative ? cap.registerPlugin(name) : null);
  const Filesystem = plugin('Filesystem');
  const AppPlugin = plugin('App');
  const Vlc = plugin('VlcPlayer');
  const Apk = plugin('ApkUpdater');
  const NetFile = plugin('NetFile');
  const Http = isNative ? cap.CapacitorHttp : null;

  const REPO = 'Xordo1971/iptv';
  const DEFAULT_DATA = {
    sources: [], favorites: [], history: [], progress: {}, lastSourceId: null,
    settings: { userAgent: '', xtreamFormat: 'ts' },
  };
  let settings = { ...DEFAULT_DATA.settings };
  const ua = () => settings.userAgent || '';

  const errMsgOf = e => String((e && (e.errorMessage || e.message)) || e);

  // ---------- Red (nativa: sin CORS y con el User-Agent elegido) ----------
  async function httpGet(url, responseType = 'text') {
    if (!Http) {
      const r = await fetch(url);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return responseType === 'text' ? r.text() : r.arrayBuffer();
    }
    // Se descarga a un archivo y se lee desde ahí: las listas de películas y series pueden ocupar
    // decenas de MB y no caben por el puente nativo. El User-Agent por defecto es el del navegador,
    // como en el escritorio (algunos proveedores rechazan los de librerías).
    try {
      const f = await NetFile.get({ url, userAgent: ua() || navigator.userAgent.replace(/; wv\)/, ')') });
      try {
        const r = await fetch(Capacitor.convertFileSrc('file://' + f.path));
        if (!r.ok) throw new Error('no se pudo leer la descarga');
        return responseType === 'text' ? await r.text() : await r.arrayBuffer();
      } finally { NetFile.remove({ path: f.path }).catch(() => { }); }
    } catch (e) {
      if (!/not implemented|UNIMPLEMENTED/i.test(errMsgOf(e))) throw new Error(errMsgOf(e));
    }
    const headers = ua() ? { 'User-Agent': ua() } : {};
    const r = await Http.get({ url, headers, responseType, connectTimeout: 20000, readTimeout: 90000 });
    if (r.status < 200 || r.status >= 300) throw new Error(`HTTP ${r.status}`);
    if (responseType === 'text') return typeof r.data === 'string' ? r.data : JSON.stringify(r.data);
    // arraybuffer llega como base64
    const bin = atob(r.data);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes.buffer;
  }

  async function readLocal(path) {
    if (!Filesystem) return localStorage.getItem('file:' + path) || '';
    const r = await Filesystem.readFile({ path, directory: 'DATA', encoding: 'utf8' });
    return r.data;
  }
  async function writeLocal(path, text) {
    if (!Filesystem) return localStorage.setItem('file:' + path, text);
    await Filesystem.writeFile({ path, data: text, directory: 'DATA', encoding: 'utf8', recursive: true });
  }
  async function deleteLocal(path) {
    try {
      if (!Filesystem) return localStorage.removeItem('file:' + path);
      await Filesystem.deleteFile({ path, directory: 'DATA' });
    } catch { /* ya no estaba */ }
  }

  async function fetchText(target) {
    if (target.startsWith('local:')) return readLocal(target.slice(6));
    return httpGet(target, 'text');
  }

  async function gunzipIfNeeded(buf) {
    const b = new Uint8Array(buf);
    if (b[0] === 0x1f && b[1] === 0x8b) {
      const stream = new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'));
      return new Response(stream).text();
    }
    return new TextDecoder('utf-8').decode(b);
  }

  // La guía puede ocupar decenas de MB: se analiza en un hilo aparte para que la app no se congele.
  function parseInWorker(xml) {
    return new Promise((resolve, reject) => {
      const w = new Worker('epg-worker.js');
      w.onmessage = e => { w.terminate(); e.data.error ? reject(new Error(e.data.error)) : resolve(e.data); };
      w.onerror = e => { w.terminate(); reject(new Error(e.message || 'Error al leer la guía')); };
      w.postMessage(xml);
    });
  }
  async function loadEpg(url) {
    const xml = /\.gz(\?|$)/i.test(url) ? await gunzipIfNeeded(await httpGet(url, 'arraybuffer')) : await httpGet(url, 'text');
    return parseInWorker(xml);
  }

  // ---------- Datos (listas, favoritos, historial, progreso) ----------
  async function loadData() {
    let d = {};
    try { d = JSON.parse(await readLocal('data.json')) || {}; } catch { d = {}; }
    const data = { ...structuredClone(DEFAULT_DATA), ...d };
    data.settings = { ...DEFAULT_DATA.settings, ...(d.settings || {}) };
    settings = data.settings;
    return data;
  }
  let writing = Promise.resolve();
  function saveData(data) {
    settings = { ...DEFAULT_DATA.settings, ...(data.settings || {}) };
    const text = JSON.stringify(data);
    writing = writing.then(() => writeLocal('data.json', text)).catch(e => console.warn('guardar', e));
    return writing;
  }

  // ---------- Reproductor (VLC nativo a pantalla completa) ----------
  // items: [{ key, name, url, kind }], index: el que se abre, start: segundos desde los que empezar.
  // Devuelve { index, position, duration } al cerrar el reproductor.
  async function play(items, index, start = 0) {
    if (!Vlc) {
      console.log('[prueba] reproducir', items[index] && items[index].url, 'desde', start);
      return { index, position: start, duration: 0 };
    }
    return Vlc.play({
      items: items.map(i => ({ key: i.key, name: i.name, url: i.url, live: i.kind === 'live', group: i.group || '' })),
      index, start: Math.floor(start || 0), userAgent: ua(),
    });
  }
  function onPlayerProgress(fn) { if (Vlc) Vlc.addListener('progress', fn); }

  // ---------- Versión y actualizaciones (APK de la última Release de GitHub) ----------
  async function version() {
    if (!AppPlugin) return '0.0.0-dev';
    return (await AppPlugin.getInfo()).version;
  }
  function newer(a, b) {
    const pa = String(a).replace(/^v/, '').split(/[.-]/).map(n => parseInt(n, 10) || 0);
    const pb = String(b).replace(/^v/, '').split(/[.-]/).map(n => parseInt(n, 10) || 0);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
    return false;
  }
  async function checkUpdate() {
    const text = await httpGet(`https://api.github.com/repos/${REPO}/releases/latest`, 'text');
    const rel = JSON.parse(text);
    const latest = String(rel.tag_name || '').replace(/^v/, '');
    const current = await version();
    const asset = (rel.assets || []).find(a => /\.apk$/i.test(a.name));
    return { latest, current, available: !!asset && newer(latest, current), asset };
  }
  async function installUpdate(asset, onProgress) {
    if (!Apk) throw new Error('Solo en Android');
    const h = onProgress ? await Apk.addListener('progress', onProgress) : null;
    try { return await Apk.install({ url: asset.browser_download_url, size: asset.size || 0 }); }
    finally { if (h) h.remove(); }
  }

  function onBack(fn) { if (AppPlugin) AppPlugin.addListener('backButton', fn); }
  function exitApp() { if (AppPlugin) AppPlugin.minimizeApp(); }

  window.api = {
    isNative, isTouch: matchMedia('(pointer: coarse)').matches, fetchText, loadEpg, loadData, saveData, writeLocal, deleteLocal,
    play, onPlayerProgress, version, checkUpdate, installUpdate, onBack, exitApp,
    // La pantalla de arranque compartida con el escritorio pregunta por estas dos:
    onSplash() { }, splashClose() { },
  };
})();

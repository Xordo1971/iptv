// Reproductor: prueba HLS (hls.js), MPEG-TS (mpegts.js) o reproducción nativa según la URL.
// Si todo falla, o el canal suena/se ve a medias por un códec no soportado (AC3, MPEG-2…),
// pasa al modo compatible: FFmpeg integrado convierte el stream y se reproduce aquí mismo.
const Player = (() => {
  const video = document.getElementById('video');
  let hls = null, ts = null;
  let current = null, strategies = [], attempt = 0, token = 0, timer = null;
  let compatInfo = null, health = null, reasons = [];
  // Películas/episodios en modo compatible: FFmpeg arranca en "offset" segundos y el vídeo cuenta desde 0.
  let offset = 0, pausedAt = 0, seekTimer = null, pendingSeek = null;
  // Al copiar el vídeo, FFmpeg empieza en el fotograma clave anterior al punto pedido y el audio exacto
  // queda unos segundos "más tarde" en la línea de tiempo. "base" es el instante del vídeo que
  // corresponde a "offset": donde empieza el tramo con audio y vídeo, es decir, donde arranca la reproducción.
  let base = 0, awaitingBase = false;
  // Reanudar: segundo desde el que empezar (películas/episodios). Se conserva si hay que cambiar de vía.
  let resumeAt = 0;
  const vodPosition = () => offset + Math.max(0, video.currentTime - base);
  let options = { compatAlways: false };
  let listener = () => { };

  function strategiesFor(item) {
    const compat = ['compat', 'compat-x264'];
    if (options.compatAlways) return compat;
    const u = item.url.split('?')[0].toLowerCase();
    if (/\.m3u8$/.test(u)) return ['hls', ...compat];
    if (/\.ts$/.test(u)) return ['ts', 'hls', ...compat];
    if (/\.(mp4|mkv|webm|mov|m4v|avi|mp3|aac)$/.test(u)) return ['native', ...compat];
    if (item.kind === 'live') return ['ts', 'hls', ...compat];
    return ['native', 'hls', 'ts', ...compat];
  }

  // "ready": se está reproduciendo el vídeo actual en su posición real (no arrancando, cambiando ni saltando).
  let ready = false;
  function cleanup() {
    ready = false;
    clearTimeout(timer);
    health = null;
    if (hls) { try { hls.destroy(); } catch { } hls = null; }
    if (ts) {
      try { ts.pause(); ts.unload(); ts.detachMediaElement(); ts.destroy(); } catch { }
      ts = null;
    }
    video.removeAttribute('src');
    try { video.load(); } catch { }
  }

  function emit(state, detail) { listener(state, detail, current); }

  function goTo(myToken, reason, index) {
    if (myToken !== token) return;
    if (reason) reasons.push(reason);
    // Si la vía anterior llegó a avanzar, la siguiente sigue desde ahí.
    if (current && current.kind !== 'live' && !isVodCompat() && video.currentTime > resumeAt) resumeAt = video.currentTime;
    attempt = index;
    if (attempt < strategies.length) tryCurrent();
    else {
      cleanup();
      api.compatStop();
      emit('error', { reasons, compat: compatInfo });
    }
  }
  const fail = (my, reason) => goTo(my, reason, attempt + 1);
  // Un fallo de códec no se arregla con otra vía del navegador: saltamos directamente a FFmpeg.
  const failToCompat = (my, reason) => {
    const i = strategies.indexOf('compat');
    goTo(my, reason, i > attempt ? i : attempt + 1);
  };

  function startTs(my, url, isLive, chase = isLive) {
    if (!window.mpegts || !mpegts.getFeatureList().mseLivePlayback) return fail(my, 'MPEG-TS no soportado');
    ts = mpegts.createPlayer(
      { type: 'mpegts', isLive, url },
      {
        enableWorker: false,
        // Un pequeño colchón evita los cortes cuando la red o FFmpeg entregan a trompicones.
        enableStashBuffer: !chase, stashInitialSize: chase ? 128 : 1024 * 1024,
        liveBufferLatencyChasing: chase, liveBufferLatencyMaxLatency: 8, liveBufferLatencyMinRemain: 2,
        autoCleanupSourceBuffer: true, autoCleanupMaxBackwardDuration: 60, autoCleanupMinBackwardDuration: 30,
        lazyLoad: false,
      }
    );
    ts.on(mpegts.Events.ERROR, (type, det) => {
      const msg = `MPEG-TS: ${type} ${det || ''}`.trim();
      // Error de red: puede que la URL sea en realidad HLS → probamos la siguiente vía.
      // Error de medio (formato/códec): ninguna vía del navegador lo arreglará → FFmpeg.
      if (type === mpegts.ErrorTypes.MEDIA_ERROR) failToCompat(my, msg); else fail(my, msg);
    });
    // En cuanto se conocen los códecs, si Chromium no sabe decodificar alguno, pasamos a FFmpeg sin esperar.
    ts.on(mpegts.Events.MEDIA_INFO, mi => {
      if (my !== token || !mi) return;
      const codecs = (/codecs="([^"]*)"/.exec(mi.mimeType || '') || [])[1];
      const list = codecs ? codecs.split(',').map(c => c.trim()).filter(Boolean) : [];
      const bad = list.filter(c => !MediaSource.isTypeSupported(`video/mp4; codecs="${c}"`));
      const missing = (mi.hasAudio && !mi.audioCodec) || (mi.hasVideo && !mi.videoCodec);
      if (bad.length || missing) failToCompat(my, `MPEG-TS: códec no soportado (${bad.join(', ') || 'desconocido'})`);
    });
    ts.attachMediaElement(video);
    ts.load();
    video.play().catch(() => { });
  }

  async function tryCurrent() {
    cleanup();
    const my = ++token;
    const how = strategies[attempt];
    const url = current.url;
    const isCompat = how.startsWith('compat');
    emit('loading', how);
    // Si no llega ningún dato a tiempo, probamos la siguiente vía.
    timer = setTimeout(() => { if (video.readyState === 0) fail(my, `${how}: tiempo de espera agotado`); }, isCompat ? 40000 : 20000);
    health = { my, how, checked: false, start: null, expectVideo: true, expectAudio: true };

    if (how === 'hls') {
      if (!window.Hls || !Hls.isSupported()) return fail(my, 'HLS no soportado');
      let recovered = false;
      hls = new Hls({
        enableWorker: true, backBufferLength: 30, maxBufferLength: 30,
        manifestLoadPolicy: { default: { maxTimeToFirstByteMs: 8000, maxLoadTimeMs: 10000, timeoutRetry: { maxNumRetry: 1, retryDelayMs: 0, maxRetryDelayMs: 0 }, errorRetry: { maxNumRetry: 1, retryDelayMs: 500, maxRetryDelayMs: 1000 } } },
      });
      hls.on(Hls.Events.ERROR, (_e, d) => {
        if (!d.fatal) return;
        if (d.type === Hls.ErrorTypes.MEDIA_ERROR && !recovered) { recovered = true; hls.recoverMediaError(); return; }
        if (d.details === 'manifestIncompatibleCodecsError' || d.details === 'bufferAddCodecError') return failToCompat(my, `HLS: ${d.details}`);
        fail(my, `HLS: ${d.details}`);
      });
      hls.on(Hls.Events.MANIFEST_PARSED, () => video.play().catch(() => { }));
      hls.loadSource(url);
      hls.attachMedia(video);
    } else if (how === 'ts') {
      startTs(my, url, current.kind === 'live');
    } else if (how === 'native') {
      video.src = url;
      video.play().catch(() => { });
    } else {
      // Modo compatible. La segunda pasada (compat-x264) solo tiene sentido si en la primera se copió el vídeo.
      if (how === 'compat-x264' && (!compatInfo || compatInfo.transcodeVideo || !compatInfo.video)) return fail(my, null);
      try {
        const info = await api.compatPrepare(url, { forceTranscode: how === 'compat-x264', live: current.kind === 'live' });
        if (my !== token) return;
        compatInfo = info;
        health.expectVideo = !!info.video;
        health.expectAudio = !!info.audio;
        offset = 0; base = 0; awaitingBase = true;
        let src = info.url;
        if (resumeAt > 0 && info.duration && current.kind !== 'live') {
          offset = Math.min(resumeAt, info.duration - 1);
          src += `?start=${offset.toFixed(1)}`;
        }
        resumeAt = 0;
        emit('compat', info);
        startTs(my, src, true, false); // sin "persecución" de latencia: provocaba saltos
      } catch (e) {
        if (my !== token) return;
        const msg = String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
        goTo(my, `FFmpeg: ${msg}`, strategies.length); // si FFmpeg no puede abrirlo, no hay más que probar
      }
    }
  }

  // Comprueba unos segundos después de empezar que de verdad llega imagen y sonido.
  video.addEventListener('timeupdate', () => {
    const h = health;
    if (!h || h.checked || h.my !== token) return;
    if (h.start == null) { h.start = video.currentTime; return; }
    if (video.currentTime - h.start < 2.5) return;
    h.checked = true;
    const noVideo = h.expectVideo && video.videoWidth === 0;
    const noAudio = h.expectAudio && typeof video.webkitAudioDecodedByteCount === 'number' && video.webkitAudioDecodedByteCount === 0;
    if (!noVideo && !noAudio) return;
    const what = noVideo && noAudio ? 'sin imagen ni sonido' : noVideo ? 'sin imagen' : 'sin sonido';
    if (h.how.startsWith('compat')) {
      if (noVideo && h.how === 'compat') fail(h.my, `Modo compatible: ${what}`);
      return; // con FFmpeg ya no hay más que probar para el audio
    }
    failToCompat(h.my, `${h.how}: ${what} (códec no soportado)`);
  });
  // Vías del navegador (MP4/MKV nativo, HLS): saltar al punto guardado en cuanto se conoce la duración.
  video.addEventListener('loadedmetadata', () => {
    if (!current || current.kind === 'live' || isVodCompat() || !(resumeAt > 0)) return;
    if (isFinite(video.duration) && resumeAt < video.duration - 1) video.currentTime = resumeAt;
  });
  video.addEventListener('playing', () => {
    if (awaitingBase) {
      awaitingBase = false;
      const b = video.buffered;
      base = Math.max(video.currentTime, b.length ? b.start(0) : 0);
    }
    clearTimeout(timer);
    ready = true;
    emit('playing');
  });
  video.addEventListener('waiting', () => { if (current) emit('buffering'); });
  video.addEventListener('error', () => {
    if (!current || !video.getAttribute('src')) return;
    const e = video.error;
    if (!e) return;
    const how = strategies[attempt];
    const msg = `${how}: error de vídeo ${e.code}${e.message ? ' (' + e.message + ')' : ''}`;
    if (e.code === 3 || e.code === 4) failToCompat(token, msg); // 3 = decodificación, 4 = formato no soportado
    else fail(token, msg);
  });

  const isVodCompat = () => !!(current && current.kind !== 'live' && compatInfo && compatInfo.duration &&
    (strategies[attempt] || '').startsWith('compat'));

  // Reinicia FFmpeg desde otro punto sin volver a analizar el stream.
  function compatSeek(sec) {
    sec = Math.max(0, Math.min(sec, compatInfo.duration - 1));
    offset = sec;
    base = 0;
    awaitingBase = true;
    const my = ++token;
    cleanup();
    health = null; // ya se comprobó imagen y sonido al empezar
    emit('loading', 'seek');
    timer = setTimeout(() => { if (video.readyState === 0) fail(my, 'Tiempo de espera agotado al saltar'); }, 40000);
    startTs(my, `${compatInfo.url}?start=${sec.toFixed(1)}`, true, false);
    emit('seek', sec);
  }

  // Tras una pausa larga, el colchón se habrá llenado: se reanuda reabriendo desde la posición actual.
  video.addEventListener('pause', () => { pausedAt = Date.now(); });
  video.addEventListener('play', () => {
    if (isVodCompat() && pausedAt && Date.now() - pausedAt > 20000) compatSeek(vodPosition());
    pausedAt = 0;
  });

  function start(item, list, startAt = 0) {
    current = item;
    strategies = list;
    attempt = 0;
    offset = 0;
    resumeAt = item.kind === 'live' ? 0 : startAt;
    clearTimeout(seekTimer);
    compatInfo = null;
    reasons = [];
    api.compatStop();
    tryCurrent();
  }

  return {
    video,
    onState(fn) { listener = fn; },
    setOptions(o) { options = { ...options, ...o }; },
    play(item, startAt = 0) { start(item, strategiesFor(item), startAt); },
    playCompat(item) { const it = item || current; start(it, ['compat', 'compat-x264'], it === current ? this.position : 0); },
    retry() { if (current) start(current, strategiesFor(current), current.kind === 'live' ? 0 : this.position); },
    stop() { token++; cleanup(); api.compatStop(); current = null; compatInfo = null; emit('stopped'); },
    get current() { return current; },
    get ready() { return ready && !!current; },
    get compatInfo() { return compatInfo; },
    get mode() { return current ? strategies[attempt] : null; },
    // Controles propios (los nativos no saben la duración real en modo compatible).
    get customControls() { return isVodCompat(); },
    get position() { return isVodCompat() ? vodPosition() : video.currentTime; },
    get duration() { return isVodCompat() ? compatInfo.duration : video.duration; },
    get seekable() { return !!current && current.kind !== 'live' && (isVodCompat() || isFinite(video.duration)); },
    // Salto con pequeño retardo: varias pulsaciones seguidas de ← / → se agrupan en un solo reinicio de FFmpeg.
    seek(sec, immediate) {
      if (!this.seekable) return;
      if (!isVodCompat()) { video.currentTime = Math.max(0, Math.min(sec, video.duration - 0.5)); return; }
      pendingSeek = sec;
      clearTimeout(seekTimer);
      emit('seek', sec);
      seekTimer = setTimeout(() => { pendingSeek = null; compatSeek(sec); }, immediate ? 0 : 450);
    },
    get pendingSeek() { return pendingSeek; },
  };
})();

// Interfaz principal: listas guardadas, pestañas, grupos, búsqueda, favoritos, historial y guía.
(() => {
  const $ = s => document.querySelector(s);
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };
  const ROW = 52;
  const HISTORY_MAX = 100;
  const KIND_LABEL = { live: 'TV en directo', movie: 'Películas', series: 'Series', episode: 'Episodios' };
  const ALL = '\u0000all';

  const state = {
    data: null,
    view: { type: 'source', sourceId: null },
    tab: 'live',
    group: ALL,
    query: '',
    items: [],
    filtered: [],
    selected: -1,
    series: null, // { item, episodes } cuando se navega dentro de una serie
    cache: new Map(), // sourceId -> { live, movie, series, epgUrl, epg, epgLoading }
    favKeys: new Set(),
    loadToken: 0,
  };

  // ---------- Utilidades ----------
  let toastTimer;
  function toast(msg, ms = 2600) {
    const t = $('#toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (t.hidden = true), ms);
  }
  let saveTimer;
  function save() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => api.saveData(state.data).catch(e => toast('No se pudo guardar: ' + e.message)), 300);
  }
  const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  const hhmm = t => new Date(t).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
  const errMsg = e => String((e && e.message) || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  const sourceById = id => state.data.sources.find(s => s.id === id);
  const cacheFor = id => {
    if (!state.cache.has(id)) state.cache.set(id, {});
    return state.cache.get(id);
  };
  const slim = item => {
    const { key, sourceId, kind, name, logo, group, url, tvgId, tvgName, seriesId, seriesName } = item;
    return { key, sourceId, kind, name, logo, group, url, tvgId, tvgName, seriesId, seriesName };
  };

  // ---------- Barra lateral ----------
  function renderSidebar() {
    document.querySelectorAll('.nav-item[data-view]').forEach(b =>
      b.classList.toggle('active', state.view.type === b.dataset.view));
    updateContinueCount();
    const ul = $('#sourceList');
    ul.replaceChildren();
    if (!state.data.sources.length) {
      ul.append(el('li', 'empty-sources', 'Aún no hay listas.'));
      return;
    }
    for (const s of state.data.sources) {
      const li = el('li', 'source-item' + (state.view.type === 'source' && state.view.sourceId === s.id ? ' active' : ''));
      li.append(el('span', 's-name', s.name), el('span', 's-type', s.type === 'xtream' ? 'XC' : 'M3U'));
      const edit = el('button', 's-act', '✎'); edit.title = 'Editar';
      const ref = el('button', 's-act', '⟳'); ref.title = 'Recargar';
      const del = el('button', 's-act', '✕'); del.title = 'Eliminar';
      edit.onclick = e => { e.stopPropagation(); openSourceDialog(s); };
      ref.onclick = e => { e.stopPropagation(); state.cache.delete(s.id); selectSource(s.id); };
      del.onclick = e => { e.stopPropagation(); deleteSource(s); };
      li.append(ref, edit, del);
      li.onclick = () => selectSource(s.id);
      ul.append(li);
    }
  }

  function deleteSource(s) {
    if (!confirm(`¿Eliminar la lista "${s.name}"? Se quitarán también sus favoritos e historial.`)) return;
    state.data.sources = state.data.sources.filter(x => x.id !== s.id);
    state.data.favorites = state.data.favorites.filter(x => x.sourceId !== s.id);
    state.data.history = state.data.history.filter(x => x.sourceId !== s.id);
    for (const k of Object.keys(state.data.progress)) if (k.startsWith(s.id + '|')) delete state.data.progress[k];
    state.cache.delete(s.id);
    rebuildFavKeys();
    save();
    if (state.view.sourceId === s.id) {
      const next = state.data.sources[0];
      if (next) selectSource(next.id); else showView({ type: 'source', sourceId: null });
    } else renderSidebar();
  }

  // ---------- Vistas ----------
  function tabsFor() {
    if (state.view.type !== 'source') return [];
    const s = sourceById(state.view.sourceId);
    if (!s) return [];
    if (s.type === 'xtream') return [['live', 'TV'], ['movie', 'Películas'], ['series', 'Series']];
    const c = cacheFor(s.id);
    const hasVod = c.live && c.live.some(i => i.kind !== 'live');
    return hasVod ? [['live', 'TV'], ['movie', 'VOD']] : [];
  }

  function renderTabs() {
    const box = $('#tabs');
    box.replaceChildren();
    for (const [id, label] of tabsFor()) {
      const b = el('button', 'tab' + (state.tab === id ? ' active' : ''), label);
      b.onclick = () => { if (state.tab !== id) { state.tab = id; state.group = ALL; state.series = null; loadCurrent(); } };
      box.append(b);
    }
  }

  function showView(view) {
    state.view = view;
    state.group = ALL;
    state.series = null;
    state.query = '';
    $('#search').value = '';
    if (view.type === 'source') {
      state.tab = 'live';
      state.data.lastSourceId = view.sourceId;
      save();
    }
    renderSidebar();
    loadCurrent();
  }

  function selectSource(id) { showView({ type: 'source', sourceId: id }); }

  function listMessage(text, action) {
    const m = $('#listMessage');
    m.replaceChildren(el('div', null, text));
    if (action) {
      const b = el('button', 'btn primary', action.label);
      b.onclick = action.fn;
      m.append(b);
    }
    m.hidden = false;
    $('#vlist').hidden = true;
  }
  function hideMessage() { $('#listMessage').hidden = true; $('#vlist').hidden = false; }

  async function loadCurrent() {
    const token = ++state.loadToken;
    renderTabs();
    const v = state.view;
    if (v.type === 'favorites') {
      setItems(state.data.favorites.slice());
      if (!state.items.length) listMessage('Todavía no tienes favoritos. Marca ☆ en cualquier canal.');
      return;
    }
    if (v.type === 'history') {
      setItems(state.data.history.slice());
      if (!state.items.length) listMessage('Aún no has visto nada.');
      return;
    }
    if (v.type === 'continue') {
      setItems(continueItems());
      if (!state.items.length) listMessage('No tienes nada a medias. Las películas y episodios que dejes sin terminar aparecerán aquí.');
      return;
    }
    const s = sourceById(v.sourceId);
    if (!s) {
      setItems([]);
      listMessage('Añade una lista M3U o una cuenta Xtream Codes para empezar.', { label: 'Añadir lista', fn: () => openSourceDialog() });
      return;
    }
    const c = cacheFor(s.id);
    if (state.series) {
      setItems(state.series.episodes);
      return;
    }
    const key = s.type === 'xtream' ? state.tab : 'live';
    if (!c[key]) {
      setItems([]);
      listMessage('Cargando…');
      try {
        if (s.type === 'xtream') {
          if (key === 'live') {
            const r = await Sources.loadXtreamLive(s, state.data.settings.xtreamFormat);
            c.live = r.items;
            c.epgUrl = s.epgUrl || r.epgUrl;
          } else if (key === 'movie') c.movie = await Sources.loadXtreamMovies(s);
          else c.series = await Sources.loadXtreamSeries(s);
        } else {
          const r = await Sources.loadM3U(s);
          c.live = r.items;
          c.epgUrl = s.epgUrl || r.epgUrl;
        }
      } catch (e) {
        if (token !== state.loadToken) return;
        listMessage('No se pudo cargar la lista: ' + errMsg(e), { label: 'Reintentar', fn: loadCurrent });
        return;
      }
      if (token !== state.loadToken) return;
      renderTabs();
    }
    let items = c[key];
    if (s.type !== 'xtream') items = items.filter(i => (state.tab === 'live') === (i.kind === 'live'));
    setItems(items);
    if (!items.length) listMessage('Esta sección está vacía.');
    if (key === 'live') ensureEpg(s);
  }

  // ---------- EPG ----------
  async function ensureEpg(s) {
    const c = cacheFor(s.id);
    if (!c.epgUrl && s.type === 'xtream') {
      const srv = Sources.normServer(s.server);
      c.epgUrl = s.epgUrl || `${srv}/xmltv.php?username=${encodeURIComponent(s.user)}&password=${encodeURIComponent(s.pass)}`;
    }
    if (!c.epgUrl || c.epg || c.epgLoading) return;
    c.epgLoading = true;
    try {
      const data = await api.loadEpg(c.epgUrl);
      c.epg = Epg.build(data);
      if (c.epg.count) toast(`Guía cargada: ${c.epg.count} canales`);
      renderRows();
      renderNowInfo();
    } catch (e) {
      console.warn('EPG', e);
      c.epg = Epg.build({});
    } finally {
      c.epgLoading = false;
    }
  }
  const epgFor = item => Epg.forItem(cacheFor(item.sourceId).epg, item);

  // ---------- Grupos y filtrado ----------
  function groupKeyOf(item) {
    return state.view.type === 'source' ? item.group : KIND_LABEL[item.kind] || 'Otros';
  }

  function setItems(items) {
    state.items = items;
    hideMessage();
    $('#backBtn').hidden = !state.series;
    renderGroups();
    applyFilter();
  }

  function renderGroups() {
    const counts = new Map();
    for (const it of state.items) {
      const g = groupKeyOf(it);
      counts.set(g, (counts.get(g) || 0) + 1);
    }
    const ul = $('#groupList');
    ul.replaceChildren();
    const add = (key, label, n) => {
      const li = el('li', 'group-item' + (state.group === key ? ' active' : ''));
      li.append(el('span', 'g-name', label), el('span', 'g-count', String(n)));
      li.title = label;
      li.onclick = () => { state.group = key; renderGroups(); applyFilter(); };
      ul.append(li);
    };
    if (state.series) add(ALL, state.series.item.name, state.items.length);
    else add(ALL, 'Todos', state.items.length);
    for (const [g, n] of counts) add(g, g, n);
  }

  function applyFilter() {
    const q = state.query.trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
    const words = q ? q.split(/\s+/) : [];
    state.filtered = state.items.filter(it => {
      if (state.group !== ALL && groupKeyOf(it) !== state.group) return false;
      if (!words.length) return true;
      const n = (it._n ||= it.name.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, ''));
      return words.every(w => n.includes(w));
    });
    const cur = Player.current;
    state.selected = cur ? state.filtered.findIndex(i => i.key === cur.key) : -1;
    $('#count').textContent = state.filtered.length.toLocaleString('es-ES');
    $('#vlist').scrollTop = 0;
    renderRows();
    if (state.items.length && !state.filtered.length) {
      $('#vrows').replaceChildren(el('div', 'list-message', 'Sin resultados.'));
    }
  }

  // ---------- Lista virtual ----------
  const vlist = $('#vlist');
  function renderRows() {
    const n = state.filtered.length;
    $('#vspacer').style.height = n * ROW + 'px';
    const top = vlist.scrollTop;
    const start = Math.max(0, Math.floor(top / ROW) - 6);
    const end = Math.min(n, Math.ceil((top + vlist.clientHeight) / ROW) + 6);
    const rows = $('#vrows');
    rows.style.transform = `translateY(${start * ROW}px)`;
    const frag = document.createDocumentFragment();
    const playingKey = Player.current && Player.current.key;
    const now = Date.now();
    for (let i = start; i < end; i++) {
      const it = state.filtered[i];
      const row = el('div', 'row-item' + (i === state.selected ? ' selected' : '') + (it.key === playingKey ? ' playing' : ''));
      row.dataset.i = i;
      const logo = el('div', 'r-logo');
      if (it.logo) {
        const img = new Image();
        img.loading = 'lazy';
        img.referrerPolicy = 'no-referrer';
        img.src = it.logo;
        img.onerror = () => { img.remove(); logo.textContent = initials(it.name); };
        logo.append(img);
      } else logo.textContent = initials(it.name);
      const text = el('div', 'r-text');
      text.append(el('div', 'r-name', it.name), el('div', 'r-sub', subtitle(it, now)));
      row.append(logo, text);
      if (state.favKeys.has(it.key)) row.append(el('span', 'r-star', '★'));
      if (state.view.type === 'continue') {
        const rm = el('button', 'r-remove', '✕');
        rm.title = 'Quitar de «Seguir viendo»';
        row.append(rm);
      }
      const pr = progressOf(it);
      if (pr && !pr.done && pr.dur) {
        const bar = el('div', 'r-prog');
        bar.style.width = Math.min(100, (pr.pos / pr.dur) * 100) + '%';
        row.append(bar);
      }
      frag.append(row);
    }
    rows.replaceChildren(frag);
  }
  const initials = name => (name || '?').replace(/[^\p{L}\p{N} ]/gu, '').trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase() || '?';

  function subtitle(it, now) {
    if (it.kind === 'live') {
      const { now: p } = Epg.nowNext(epgFor(it), now);
      if (p) return p[2];
      return state.view.type === 'source' ? '' : sourceName(it);
    }
    const pr = progressOf(it);
    if (pr) {
      const left = pr.done ? '✓ Vista' : `Vas por ${fmtTime(pr.pos)} de ${fmtTime(pr.dur)}`;
      if (state.view.type !== 'source') return `${left} · ${it.kind === 'episode' && it.seriesName ? it.seriesName : sourceName(it)}`;
      return left;
    }
    if (it.kind === 'episode') return it.seriesName ? `${it.seriesName} · ${it.group}` : it.group;
    if (state.view.type !== 'source') return `${KIND_LABEL[it.kind]} · ${sourceName(it)}`;
    return it.kind === 'series' ? 'Serie' : '';
  }
  const sourceName = it => (sourceById(it.sourceId) || {}).name || '';

  vlist.addEventListener('scroll', () => requestAnimationFrame(renderRows));
  window.addEventListener('resize', () => renderRows());
  vlist.addEventListener('click', e => {
    const row = e.target.closest('.row-item');
    if (!row) return;
    if (e.target.closest('.r-remove')) {
      const it = state.filtered[+row.dataset.i];
      if (it) removeFromContinue(it);
      return;
    }
    state.selected = +row.dataset.i;
    activate(state.filtered[state.selected]);
  });

  function moveSelection(delta, playIt) {
    if (!state.filtered.length) return;
    state.selected = Math.max(0, Math.min(state.filtered.length - 1, (state.selected < 0 ? 0 : state.selected + delta)));
    const y = state.selected * ROW;
    if (y < vlist.scrollTop) vlist.scrollTop = y;
    else if (y + ROW > vlist.scrollTop + vlist.clientHeight) vlist.scrollTop = y + ROW - vlist.clientHeight;
    renderRows();
    if (playIt) activate(state.filtered[state.selected]);
  }

  // ---------- Reproducción ----------
  async function activate(item) {
    if (!item) return;
    if (item.kind === 'series') return openSeries(item);
    play(item);
  }

  async function openSeries(item) {
    const s = sourceById(item.sourceId);
    if (!s) return toast('La lista de esta serie ya no existe.');
    if (state.view.type !== 'source' || state.view.sourceId !== s.id) {
      state.view = { type: 'source', sourceId: s.id };
      state.tab = 'series';
      renderSidebar();
      renderTabs();
    }
    listMessage('Cargando episodios…');
    const token = ++state.loadToken;
    try {
      const episodes = await Sources.loadXtreamEpisodes(s, item);
      if (token !== state.loadToken) return;
      state.series = { item, episodes };
      state.group = ALL;
      state.query = '';
      $('#search').value = '';
      setItems(episodes);
      if (!episodes.length) listMessage('Esta serie no tiene episodios disponibles.');
    } catch (e) {
      listMessage('No se pudieron cargar los episodios: ' + errMsg(e), { label: 'Reintentar', fn: () => openSeries(item) });
    }
  }

  // ---------- Progreso de películas y episodios ----------
  const PROGRESS_MAX = 1000;
  const isVod = it => it && (it.kind === 'movie' || it.kind === 'episode');
  const progressOf = it => (isVod(it) && state.data.progress[it.key]) || null;
  let lastProgressSave = 0, restartTimer = null;

  function recordProgress(force) {
    const it = Player.current;
    if (!isVod(it) || !Player.ready) return;
    if (!force && Date.now() - lastProgressSave < 10000) return;
    const dur = Player.duration;
    const pos = Player.pendingSeek != null ? Player.pendingSeek : Player.position;
    if (!isFinite(dur) || dur <= 0 || !(pos >= 5)) return; // arrancando: no pisar lo guardado con un 0
    lastProgressSave = Date.now();
    const done = pos >= dur * 0.95; // último 5 % (créditos) = vista
    const prev = state.data.progress[it.key];
    // Se guardan también los datos del vídeo para poder listarlo en «Seguir viendo» sin cargar la lista.
    state.data.progress[it.key] = { pos: done ? 0 : Math.floor(pos), dur: Math.round(dur), t: Date.now(), done, item: slim(it) };
    if (!prev || !!prev.done !== done) updateContinueCount();
    const keys = Object.keys(state.data.progress);
    if (keys.length > PROGRESS_MAX) {
      keys.sort((a, b) => state.data.progress[a].t - state.data.progress[b].t)
        .slice(0, keys.length - PROGRESS_MAX).forEach(k => delete state.data.progress[k]);
    }
    save();
    renderRows();
  }
  Player.video.addEventListener('timeupdate', () => recordProgress(false));
  Player.video.addEventListener('pause', () => recordProgress(true));
  Player.video.addEventListener('ended', () => recordProgress(true));
  window.addEventListener('beforeunload', () => { recordProgress(true); clearTimeout(saveTimer); api.saveData(state.data); });

  // ---------- Seguir viendo ----------
  // Lo que se dejó a medias, lo más reciente primero. Las entradas antiguas sin datos del vídeo
  // se completan con el historial.
  function continueItems() {
    return Object.entries(state.data.progress)
      .filter(([, p]) => !p.done && p.pos >= 30)
      .sort((a, b) => b[1].t - a[1].t)
      .map(([key, p]) => p.item || state.data.history.find(h => h.key === key))
      .filter(it => it && sourceById(it.sourceId));
  }
  function updateContinueCount() {
    const n = continueItems().length;
    const c = $('#continueCount');
    c.textContent = String(n);
    c.hidden = n === 0;
  }
  function removeFromContinue(it) {
    delete state.data.progress[it.key];
    save();
    updateContinueCount();
    if (state.view.type === 'continue') {
      const top = vlist.scrollTop;
      setItems(continueItems());
      vlist.scrollTop = top;
      renderRows();
      if (!state.items.length) listMessage('No tienes nada a medias. Las películas y episodios que dejes sin terminar aparecerán aquí.');
    } else renderRows();
    toast(`«${it.name}» quitado de Seguir viendo`);
  }

  function showRestart(show) {
    const b = $('#restartBtn');
    b.hidden = !show;
    clearTimeout(restartTimer);
    if (show) restartTimer = setTimeout(() => (b.hidden = true), 30000);
  }
  $('#restartBtn').onclick = () => {
    const it = Player.current;
    if (!it) return;
    delete state.data.progress[it.key];
    save();
    updateContinueCount();
    showRestart(false);
    if (Player.seekable) Player.seek(0, true); else Player.play(it, 0);
    renderRows();
  };

  function play(item) {
    recordProgress(true); // guarda dónde se quedó lo anterior antes de cambiar
    const pr = progressOf(item);
    const startAt = pr && !pr.done && pr.pos >= 30 ? pr.pos : 0;
    Player.play(item, startAt);
    showRestart(startAt > 0);
    if (startAt > 0) toast(`Continuando desde ${fmtTime(startAt)}`);
    $('#placeholder').hidden = true;
    const h = state.data.history.filter(x => x.key !== item.key);
    h.unshift({ ...slim(item), watchedAt: Date.now() });
    state.data.history = h.slice(0, HISTORY_MAX);
    save();
    const s = sourceById(item.sourceId);
    if (s && item.kind === 'live') ensureEpg(s);
    renderRows();
    renderNowInfo();
  }

  const CODEC = { h264: 'H.264', hevc: 'HEVC', mpeg2video: 'MPEG-2', mpeg4: 'MPEG-4', aac: 'AAC', ac3: 'AC3', eac3: 'E-AC3', mp2: 'MP2', mp3: 'MP3', aac_latm: 'AAC-LATM', dts: 'DTS', opus: 'Opus' };
  const codecName = c => CODEC[c] || (c ? c.toUpperCase() : '');
  function compatLabel(info) {
    if (!info) return '';
    const parts = [];
    if (info.video) parts.push(info.transcodeVideo ? `vídeo ${codecName(info.video)} → H.264` : `vídeo ${codecName(info.video)}`);
    if (info.audio) parts.push(info.audio === 'aac' ? 'audio AAC' : `audio ${codecName(info.audio)} → AAC`);
    return 'Modo compatible · ' + parts.join(' · ');
  }

  Player.onState(async (st, detail, item) => {
    const o = $('#overlay');
    o.className = 'overlay';
    if (st === 'loading' || st === 'buffering') {
      o.classList.add('passive');
      const kids = [el('div', 'spinner')];
      if (st === 'loading' && detail === 'compat') kids.push(el('div', 'detail', 'Preparando modo compatible…'));
      o.replaceChildren(...kids);
      o.hidden = false;
    } else if (st === 'compat') {
      renderNowInfo();
      updateControls();
    } else if (st === 'seek') {
      updateControls();
    } else if (st === 'error') {
      const reasons = (detail && detail.reasons) || [];
      let ffErr = '';
      if (detail && detail.compat) ffErr = await api.compatLastError(detail.compat.token).catch(() => '');
      if (Player.current !== item) return;
      const box = el('div', 'msg', `No se pudo reproducir “${item ? item.name : ''}”.`);
      const last = ffErr ? `FFmpeg: ${ffErr}` : reasons[reasons.length - 1] || '';
      const det = el('div', 'detail', last);
      const http = /\b(401|403|404|451|5\d\d)\b|forbidden|not found|refused|timed out|tiempo de espera/i.test(last);
      const hint = el('div', 'detail', http
        ? 'El servidor no entrega el canal: puede estar caído, haber alcanzado el límite de conexiones de tu cuenta o pedir otro User-Agent (Ajustes).'
        : 'Se probaron el reproductor normal y el modo compatible (FFmpeg). Puede que el canal esté caído.');
      det.title = reasons.join('\n');
      const row = el('div', 'row');
      const retry = el('button', 'btn primary', 'Reintentar'); retry.onclick = () => Player.retry();
      row.append(retry);
      if (await api.vlcAvailable().catch(() => false)) {
        const vlc = el('button', 'btn', 'Abrir en VLC'); vlc.onclick = () => openVlc();
        row.append(vlc);
      }
      o.replaceChildren(box, det, hint, row);
      o.hidden = false;
    } else {
      o.hidden = true;
      if (st === 'playing') renderNowInfo();
      if (st === 'stopped') { showRestart(false); renderNowInfo(); $('#placeholder').hidden = false; renderRows(); }
    }
    updateControls();
  });

  async function openVlc() {
    const it = Player.current;
    if (!it) return;
    try {
      await api.openInVlc(it.url, it.name);
      Player.stop();
      toast('Abierto en VLC');
    } catch (e) {
      toast('No se pudo abrir VLC: ' + errMsg(e) + '. Indica la ruta en Ajustes.', 4000);
    }
  }

  // ---------- Panel de información ----------
  function renderNowInfo() {
    const it = Player.current;
    const box = $('#nowInfo');
    if (!it) { box.hidden = true; return; }
    box.hidden = false;
    const logo = $('#nowLogo');
    logo.onerror = () => logo.setAttribute('src', '');
    logo.setAttribute('src', it.logo || '');
    $('#nowName').textContent = it.name;
    $('#nowSub').textContent = [it.kind === 'episode' ? it.seriesName : null, it.group, sourceName(it)].filter(Boolean).join(' · ');
    const mode = Player.mode || '';
    const badge = $('#modeBadge');
    badge.textContent = mode.startsWith('compat') ? compatLabel(Player.compatInfo) : '';
    badge.hidden = !badge.textContent;
    $('#compatBtn').classList.toggle('on', mode.startsWith('compat'));
    const fav = state.favKeys.has(it.key);
    $('#favBtn').textContent = fav ? '★ Favorito' : '☆ Favorito';
    $('#favBtn').classList.toggle('on', fav);

    const nowBox = $('#epgNow');
    const list = $('#epgList');
    nowBox.replaceChildren();
    list.replaceChildren();
    if (it.kind !== 'live') return;
    const c = cacheFor(it.sourceId);
    const progs = epgFor(it);
    if (!progs) {
      nowBox.append(el('div', 'epg-none', c.epgLoading ? 'Cargando guía…' : 'Sin información de guía para este canal.'));
      return;
    }
    const t = Date.now();
    const { now, upcoming } = Epg.nowNext(progs, t);
    if (now) {
      const title = el('div', 't', now[2] || 'Sin título');
      title.append(el('span', 'time', `${hhmm(now[0])} – ${hhmm(now[1])}`));
      const bar = el('div', 'progress');
      const fill = el('div');
      fill.style.width = Math.min(100, ((t - now[0]) / (now[1] - now[0])) * 100) + '%';
      bar.append(fill);
      nowBox.append(title, bar);
      if (now[3]) nowBox.append(el('div', 'desc', now[3]));
    } else nowBox.append(el('div', 'epg-none', 'Sin programa en emisión ahora.'));
    for (const p of upcoming) {
      const li = el('li');
      li.append(el('span', 'time', hhmm(p[0])), el('span', null, p[2] || 'Sin título'));
      if (p[3]) li.title = p[3];
      list.append(li);
    }
  }
  setInterval(() => { renderNowInfo(); renderRows(); }, 60000);

  // ---------- Favoritos ----------
  function rebuildFavKeys() { state.favKeys = new Set(state.data.favorites.map(f => f.key)); }
  function toggleFav(item) {
    if (!item) return;
    if (state.favKeys.has(item.key)) state.data.favorites = state.data.favorites.filter(f => f.key !== item.key);
    else state.data.favorites.push(slim(item));
    rebuildFavKeys();
    save();
    if (state.view.type === 'favorites') { state.items = state.data.favorites.slice(); renderGroups(); applyFilter(); }
    else renderRows();
    renderNowInfo();
  }
  $('#favBtn').onclick = () => toggleFav(Player.current);
  $('#compatBtn').onclick = () => {
    if (!Player.current) return;
    if ((Player.mode || '').startsWith('compat')) Player.retry();
    else Player.playCompat();
  };
  const toggleFs = () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else $('#playerBox').requestFullscreen().catch(() => { });
  };
  $('#fsBtn').onclick = toggleFs;

  // ---------- Controles propios (películas/episodios en modo compatible) ----------
  const box = $('#playerBox');
  const bar = $('#vodBar');
  const seekEl = $('#vbSeek');
  const vid = Player.video;
  let dragging = false, uiTimer = null, clickTimer = null;
  const fmtTime = s => {
    if (!isFinite(s) || s < 0) s = 0;
    s = Math.floor(s);
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = String(s % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
  };
  const togglePlay = () => (vid.paused ? vid.play().catch(() => { }) : vid.pause());

  function updateControls() {
    const custom = Player.customControls;
    vid.controls = !custom;
    bar.hidden = !custom;
    box.classList.toggle('custom', custom);
    box.classList.toggle('paused', custom && vid.paused);
    if (!custom) return;
    const dur = Player.duration;
    const pos = Player.pendingSeek != null ? Player.pendingSeek : Player.position;
    $('#vbDur').textContent = fmtTime(dur);
    if (!dragging) {
      $('#vbTime').textContent = fmtTime(pos);
      seekEl.value = dur ? Math.round((pos / dur) * 1000) : 0;
    }
    $('#vbPlay').textContent = vid.paused ? '▶' : '❚❚';
    $('#vbMute').textContent = vid.muted || vid.volume === 0 ? '🔇' : '🔊';
    $('#vbVol').value = vid.muted ? 0 : vid.volume;
  }
  ['timeupdate', 'play', 'pause', 'volumechange', 'loadedmetadata'].forEach(n => vid.addEventListener(n, updateControls));

  function seekBy(delta) {
    if (!Player.seekable) return;
    const base = Player.pendingSeek != null ? Player.pendingSeek : Player.position;
    Player.seek(Math.max(0, Math.min(base + delta, (Player.duration || 0) - 1)));
    pokeUi();
  }
  seekEl.addEventListener('input', () => {
    dragging = true;
    $('#vbTime').textContent = fmtTime((seekEl.value / 1000) * Player.duration);
  });
  seekEl.addEventListener('change', () => {
    dragging = false;
    Player.seek((seekEl.value / 1000) * Player.duration, true);
  });
  $('#vbPlay').onclick = togglePlay;
  $('#vbBack').onclick = () => seekBy(-10);
  $('#vbFwd').onclick = () => seekBy(10);
  $('#vbMute').onclick = () => { vid.muted = !vid.muted; };
  $('#vbVol').addEventListener('input', e => { vid.volume = +e.target.value; vid.muted = vid.volume === 0; });
  $('#vbFs').onclick = toggleFs;
  // Quitar el foco de los botones para que espacio / flechas sigan controlando el vídeo.
  bar.addEventListener('click', e => { if (e.target.matches('button')) e.target.blur(); });

  // La barra se oculta sola tras 3 s sin mover el ratón mientras se reproduce.
  function pokeUi() {
    box.classList.add('show-ui');
    clearTimeout(uiTimer);
    uiTimer = setTimeout(() => { if (!dragging) box.classList.remove('show-ui'); }, 3000);
  }
  box.addEventListener('mousemove', pokeUi);
  box.addEventListener('mouseleave', () => box.classList.remove('show-ui'));

  // Clic = pausa (solo con controles propios), doble clic = pantalla completa.
  vid.addEventListener('click', () => {
    if (!Player.customControls) return;
    clearTimeout(clickTimer);
    clickTimer = setTimeout(togglePlay, 220);
  });
  vid.addEventListener('dblclick', e => { e.preventDefault(); clearTimeout(clickTimer); toggleFs(); });

  // ---------- Diálogo de listas ----------
  const sDlg = $('#sourceDlg');
  const sForm = $('#sourceForm');
  let editing = null;

  function sourceType() { return sForm.elements.type.value; }
  function syncTypeFields() {
    const t = sourceType();
    sForm.querySelectorAll('[data-for]').forEach(d => (d.hidden = d.dataset.for !== t));
  }
  sForm.querySelectorAll('input[name=type]').forEach(r => (r.onchange = syncTypeFields));

  // Si se pega un enlace completo (get.php / player_api.php?username=…&password=…), se reparte en los tres campos.
  function splitXtreamLink() {
    const f = sForm.elements;
    const raw = f.server.value.trim();
    if (!/username=/i.test(raw)) return;
    try {
      const u = new URL(/^https?:\/\//i.test(raw) ? raw : 'http://' + raw);
      const user = u.searchParams.get('username');
      const pass = u.searchParams.get('password');
      if (user) f.user.value = user;
      if (pass) f.pass.value = pass;
      f.server.value = u.origin;
    } catch { /* se deja como está */ }
  }
  sForm.elements.server.addEventListener('change', splitXtreamLink);
  sForm.elements.server.addEventListener('paste', () => setTimeout(splitXtreamLink, 0));
  // Lo mismo si el enlace get.php se pega como URL de lista M3U: se guarda como Xtream para tener VOD y series.
  sForm.elements.url.addEventListener('change', () => {
    const f = sForm.elements;
    if (/\/get\.php\?.*username=.*password=/i.test(f.url.value)) {
      f.server.value = f.url.value;
      splitXtreamLink();
      f.url.value = '';
      sForm.elements.type.value = 'xtream';
      syncTypeFields();
      toast('Enlace Xtream detectado: se usará como cuenta Xtream Codes');
    }
  });

  function openSourceDialog(src) {
    editing = src || null;
    sForm.reset();
    $('#sourceError').hidden = true;
    $('#sourceDlgTitle').textContent = src ? 'Editar lista' : 'Añadir lista';
    if (src) {
      const t = src.type === 'xtream' ? 'xtream' : src.file ? 'm3u-file' : 'm3u-url';
      sForm.elements.type.value = t;
      for (const k of ['name', 'url', 'file', 'server', 'user', 'pass', 'epgUrl']) sForm.elements[k].value = src[k] || '';
    }
    syncTypeFields();
    sDlg.showModal();
  }
  $('#addSourceBtn').onclick = () => openSourceDialog();
  $('#browseBtn').onclick = async () => {
    const f = await api.openPlaylistDialog();
    if (f) {
      sForm.elements.file.value = f;
      if (!sForm.elements.name.value) sForm.elements.name.value = f.split(/[\\/]/).pop().replace(/\.[^.]+$/, '');
    }
  };

  sForm.addEventListener('submit', async e => {
    if (e.submitter && e.submitter.value === 'cancel') return;
    e.preventDefault();
    const f = sForm.elements;
    const t = sourceType();
    const err = $('#sourceError');
    const showErr = m => { err.textContent = m; err.hidden = false; };
    const src = {
      id: editing ? editing.id : uid(),
      name: f.name.value.trim(),
      type: t === 'xtream' ? 'xtream' : 'm3u',
      epgUrl: f.epgUrl.value.trim(),
    };
    if (!src.name) return showErr('Ponle un nombre.');
    if (t === 'm3u-url') {
      src.url = f.url.value.trim();
      if (!/^https?:\/\//i.test(src.url)) return showErr('La URL debe empezar por http:// o https://');
    } else if (t === 'm3u-file') {
      src.file = f.file.value.trim();
      if (!src.file) return showErr('Elige un archivo.');
    } else {
      splitXtreamLink();
      src.server = f.server.value.trim();
      src.user = f.user.value.trim();
      src.pass = f.pass.value;
      if (!src.server || !src.user || !src.pass) return showErr('Rellena servidor, usuario y contraseña.');
      const btn = $('#sourceSave');
      btn.disabled = true;
      btn.textContent = 'Comprobando…';
      try {
        const info = await Sources.xtreamLogin(src);
        const exp = info.user_info.exp_date;
        if (exp) toast(`Cuenta válida hasta ${new Date(+exp * 1000).toLocaleDateString('es-ES')}`, 3500);
      } catch (ex) {
        showErr(errMsg(ex));
        return;
      } finally {
        btn.disabled = false;
        btn.textContent = 'Guardar';
      }
    }
    if (editing) {
      const i = state.data.sources.findIndex(s => s.id === editing.id);
      state.data.sources[i] = src;
    } else state.data.sources.push(src);
    state.cache.delete(src.id);
    save();
    sDlg.close();
    selectSource(src.id);
  });

  // ---------- Ajustes ----------
  const setDlg = $('#settingsDlg');
  const setForm = $('#settingsForm');
  $('#settingsBtn').onclick = () => {
    const st = state.data.settings;
    setForm.elements.userAgent.value = st.userAgent || '';
    setForm.elements.xtreamFormat.value = st.xtreamFormat || 'ts';
    setForm.elements.vlcPath.value = st.vlcPath || '';
    setForm.elements.compatAlways.checked = !!st.compatAlways;
    setDlg.showModal();
  };
  setForm.addEventListener('submit', e => {
    if (e.submitter && e.submitter.value === 'cancel') return;
    const f = setForm.elements;
    const prevFormat = state.data.settings.xtreamFormat;
    state.data.settings = { userAgent: f.userAgent.value.trim(), xtreamFormat: f.xtreamFormat.value, vlcPath: f.vlcPath.value.trim(), compatAlways: f.compatAlways.checked };
    api.saveData(state.data);
    Player.setOptions({ compatAlways: state.data.settings.compatAlways });
    if (prevFormat !== state.data.settings.xtreamFormat) {
      for (const s of state.data.sources) if (s.type === 'xtream') { const c = state.cache.get(s.id); if (c) delete c.live; }
      if (state.view.type === 'source') loadCurrent();
    }
    toast('Ajustes guardados');
  });

  // ---------- Navegación ----------
  document.querySelectorAll('.nav-item[data-view]').forEach(b => (b.onclick = () => showView({ type: b.dataset.view })));
  $('#backBtn').onclick = () => { state.series = null; state.group = ALL; loadCurrent(); };
  let searchTimer;
  $('#search').addEventListener('input', e => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { state.query = e.target.value; applyFilter(); }, 120);
  });

  document.addEventListener('keydown', e => {
    if (document.querySelector('dialog[open]')) return;
    const inInput = e.target.matches('input, select, textarea');
    if (e.key === 'Escape' && inInput) { e.target.blur(); return; }
    if (((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') || (!inInput && e.key === '/')) { e.preventDefault(); $('#search').focus(); $('#search').select(); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (inInput && e.target.id !== 'search') return;
      e.preventDefault();
      if (inInput) e.target.blur();
      moveSelection(e.key === 'ArrowDown' ? 1 : -1, false);
      return;
    }
    if (!inInput && (e.key === 'ArrowLeft' || e.key === 'ArrowRight') && Player.seekable) {
      e.preventDefault();
      const step = e.shiftKey ? 60 : 10;
      seekBy(e.key === 'ArrowRight' ? step : -step);
      return;
    }
    if (e.key === 'PageDown' || e.key === 'PageUp') { e.preventDefault(); moveSelection(e.key === 'PageDown' ? 1 : -1, true); return; }
    if (inInput) {
      if (e.key === 'Enter' && e.target.id === 'search' && state.filtered.length) {
        if (state.selected < 0) state.selected = 0;
        activate(state.filtered[state.selected]);
      }
      return;
    }
    if (e.key === 'Enter') { if (state.selected >= 0) activate(state.filtered[state.selected]); }
    else if (e.key.toLowerCase() === 'f') toggleFs();
    else if (e.key === ' ') { e.preventDefault(); const v = Player.video; v.paused ? v.play().catch(() => { }) : v.pause(); }
    else if (e.key.toLowerCase() === 'm') Player.video.muted = !Player.video.muted;
    else if (e.key === '*') toggleFav(Player.current);
  });

  // ---------- Inicio ----------
  (async () => {
    state.data = await api.loadData();
    api.version().then(v => ($('#appVersion').textContent = 'v' + v)).catch(() => { });
    rebuildFavKeys();
    Player.setOptions({ compatAlways: !!state.data.settings.compatAlways });
    const saved = parseFloat(localStorage.getItem('volume'));
    if (!isNaN(saved)) Player.video.volume = saved;
    Player.video.addEventListener('volumechange', () => localStorage.setItem('volume', Player.video.volume));
    const first = sourceById(state.data.lastSourceId) || state.data.sources[0];
    showView({ type: 'source', sourceId: first ? first.id : null });
  })();
})();

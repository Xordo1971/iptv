// Interfaz de SimpleIPTV para Android: listas, pestañas (TV, Películas, Series, Mi lista), grupos,
// búsqueda, favoritos, historial, «Seguir viendo», guía EPG y actualizaciones.
// Mismo formato de datos que la app de escritorio.
(() => {
  const $ = s => document.querySelector(s);
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };
  const HISTORY_MAX = 100, PROGRESS_MAX = 1000;
  const ALL = '\u0000all';
  const MINE = [
    { id: 'continue', label: 'Seguir viendo' },
    { id: 'favorites', label: 'Favoritos' },
    { id: 'history', label: 'Historial' },
  ];

  const state = {
    data: null,
    tab: 'live',
    mine: 'continue',
    group: ALL,
    picking: true, // móvil en vertical: se está eligiendo grupo
    query: '',
    items: [],
    filtered: [],
    series: null, // { item, episodes } dentro de una serie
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
    saveTimer = setTimeout(() => api.saveData(state.data), 300);
  }
  const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  const hhmm = t => new Date(t).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
  const errMsg = e => String((e && e.message) || e);
  const norm = s => (s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const sourceById = id => state.data.sources.find(s => s.id === id);
  const currentSource = () => sourceById(state.data.lastSourceId) || state.data.sources[0] || null;
  const cacheFor = id => {
    if (!state.cache.has(id)) state.cache.set(id, {});
    return state.cache.get(id);
  };
  const slim = item => {
    const { key, sourceId, kind, name, logo, group, url, tvgId, tvgName, seriesId, seriesName } = item;
    return { key, sourceId, kind, name, logo, group, url, tvgId, tvgName, seriesId, seriesName };
  };
  const isVod = it => it && (it.kind === 'movie' || it.kind === 'episode');
  function fmtTime(s) {
    s = Math.max(0, Math.floor(s || 0));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(sec).padStart(2, '0');
  }

  // ---------- Hojas ----------
  const sheets = ['#sourcesSheet', '#sourceSheet', '#settingsSheet', '#actionSheet'];
  function openSheet(sel) {
    sheets.forEach(s => ($(s).hidden = s !== sel));
    $('#sheetBack').hidden = false;
    setTimeout(() => {
      const f = $(sel).querySelector('input:not([type=radio]):not([type=file]), .sheet-list li, button');
      if (f && !api.isTouch) f.focus();
    }, 50);
  }
  function closeSheets() {
    sheets.forEach(s => ($(s).hidden = true));
    $('#sheetBack').hidden = true;
  }
  const sheetOpen = () => sheets.some(s => !$(s).hidden);
  $('#sheetBack').onclick = closeSheets;
  document.querySelectorAll('[data-close]').forEach(b => (b.onclick = closeSheets));

  function actions(title, list) {
    $('#actionTitle').textContent = title;
    const box = $('#actionList');
    box.replaceChildren();
    for (const a of list) {
      const b = el('button', null, a.label);
      b.onclick = () => { closeSheets(); a.fn(); };
      box.append(b);
    }
    openSheet('#actionSheet');
  }

  // ---------- Barra superior y pestañas ----------
  function renderTop() {
    const s = currentSource();
    const inSeries = !!state.series;
    const inGroup = !wide() && hasGroups() && !state.picking;
    $('#backBtn').hidden = !inSeries && !inGroup;
    document.querySelector('#sourceBtn .caret').hidden = inSeries || inGroup;
    $('#sourceName').textContent = inSeries ? state.series.item.name : inGroup ? groupLabel(state.group) : (state.tab === 'mine' ? 'Mi lista' : (s ? s.name : 'SimpleIPTV'));
    const xt = s && s.type === 'xtream';
    document.querySelector('.tab[data-tab="series"]').hidden = !!s && !xt;
    document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.tab === state.tab));
    updateContinueCount();
  }

  document.querySelectorAll('.tab').forEach(t => (t.onclick = () => {
    if (state.tab === t.dataset.tab && !state.series) {
      if (!wide() && hasGroups() && !state.picking) return backToGroups();
      vlist.scrollTop = 0; return;
    }
    state.tab = t.dataset.tab;
    state.series = null;
    state.group = ALL;
    state.picking = true;
    load();
  }));

  $('#sourceBtn').onclick = () => { if (!state.series && $('#backBtn').hidden) openSourcesSheet(); };
  $('#backBtn').onclick = () => goBack();

  // Búsqueda
  $('#searchBtn').onclick = () => {
    const box = $('#searchBox');
    if (box.hidden) {
      box.hidden = false;
      $('#sourceBtn').hidden = true;
      $('#search').focus();
    } else closeSearch();
  };
  function closeSearch() {
    $('#searchBox').hidden = true;
    $('#sourceBtn').hidden = false;
    if (state.query) { state.query = ''; $('#search').value = ''; applyFilter(); }
  }
  let searchTimer;
  $('#search').addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { state.query = $('#search').value.trim(); applyFilter(); }, 150);
  });
  $('#search').addEventListener('keydown', e => { if (e.key === 'Enter') e.target.blur(); });

  function goBack() {
    if (sheetOpen()) return closeSheets();
    if (!$('#searchBox').hidden) return closeSearch();
    if (!wide() && hasGroups() && !state.picking) return backToGroups();
    if (state.series) {
      state.series = null; state.group = state.prevGroup || ALL; state.picking = state.prevPicking ?? true; return load();
    }
    api.exitApp();
  }
  api.onBack(goBack);

  // ---------- Carga de cada pestaña ----------
  function message(text, action) {
    const m = $('#message');
    m.replaceChildren(el('div', null, text));
    if (action) {
      const b = el('button', 'btn primary', action.label);
      b.onclick = action.fn;
      m.append(b);
    }
    m.hidden = false;
  }
  const hideMessage = () => ($('#message').hidden = true);

  async function load() {
    const token = ++state.loadToken;
    renderTop();
    hideMessage();
    if (state.tab === 'mine') {
      setItems(mineItems());
      if (!state.items.length) message({
        continue: 'No tienes nada a medias. Las películas y episodios que dejes sin terminar aparecerán aquí.',
        favorites: 'Todavía no tienes favoritos. Mantén pulsado cualquier canal o película para añadirlo.',
        history: 'Aún no has visto nada.',
      }[state.mine]);
      return;
    }
    const s = currentSource();
    if (!s) {
      setItems([]);
      message('Añade una lista M3U o una cuenta Xtream Codes para empezar.', { label: 'Añadir lista', fn: () => openSourceForm() });
      return;
    }
    if (state.series) { setItems(state.series.episodes); return; }
    if (state.tab === 'series' && s.type !== 'xtream') { state.tab = 'live'; renderTop(); }
    const c = cacheFor(s.id);
    const key = s.type === 'xtream' ? state.tab : 'all';
    if (!c[key]) {
      setItems([]);
      message('Cargando…');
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
          c.all = r.items;
          c.epgUrl = s.epgUrl || r.epgUrl;
        }
      } catch (e) {
        if (token !== state.loadToken) return;
        message('No se pudo cargar la lista: ' + errMsg(e), { label: 'Reintentar', fn: load });
        return;
      }
      if (token !== state.loadToken) return;
    }
    hideMessage();
    let items = c[key];
    if (s.type !== 'xtream') items = items.filter(i => (state.tab === 'live') === (i.kind === 'live'));
    setItems(items);
    if (!items.length) message(state.tab === 'live' ? 'Esta lista no tiene canales en directo.' : 'Esta lista no tiene películas.');
    if (state.tab === 'live') ensureEpg(s);
  }

  function mineItems() {
    if (state.mine === 'favorites') return state.data.favorites.slice();
    if (state.mine === 'history') return state.data.history.slice();
    return continueItems();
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
      c.epg = Epg.build(await api.loadEpg(c.epgUrl));
      if (c.epg.count) toast(`Guía cargada: ${c.epg.count} canales`);
      renderRows();
    } catch (e) {
      console.warn('EPG', e);
      c.epg = Epg.build({});
    } finally {
      c.epgLoading = false;
    }
  }
  const epgFor = item => Epg.forItem(cacheFor(item.sourceId).epg, item);

  // ---------- Grupos ----------
  const KIND_LABEL = { live: 'TV', movie: 'Películas', series: 'Series', episode: 'Episodios' };
  function setItems(items) {
    state.items = items;
    renderGroups();
    applyFilter();
    const act = $('#groupList .grp.active');
    if (act) act.scrollIntoView({ block: 'nearest' });
  }
  // ---------- Columna de grupos ----------
  const wideMq = matchMedia('(min-width: 720px)');
  const wide = () => wideMq.matches;
  // Grupos de la vista actual: [id, nombre, número]
  function groupEntries() {
    if (state.tab === 'mine' && !state.series) {
      return MINE.map(m => [m.id, m.label,
        m.id === 'continue' ? continueItems().length : m.id === 'favorites' ? state.data.favorites.length : state.data.history.length]);
    }
    const groups = new Map();
    for (const it of state.items) groups.set(it.group, (groups.get(it.group) || 0) + 1);
    if (groups.size < 2) return [];
    return [[ALL, state.series ? 'Todas las temporadas' : 'Todos', state.items.length], ...[...groups].map(([g, n]) => [g, g, n])];
  }
  const inMineRoot = () => state.tab === 'mine' && !state.series;
  const hasGroups = () => groupEntries().length > 0;
  const groupLabel = g => (groupEntries().find(e => e[0] === (inMineRoot() ? state.mine : g)) || [, ''])[1];
  const activeGroup = () => (inMineRoot() ? state.mine : state.group);

  function renderGroups() {
    const entries = groupEntries();
    const box = $('#groupList');
    const frag = document.createDocumentFragment();
    for (const [id, label, n] of entries) {
      const b = el('button', 'grp' + (id === activeGroup() ? ' active' : ''));
      b.dataset.g = id === ALL ? '' : id;
      b.append(el('span', 'g-name', label), el('span', 'g-count', String(n)), el('span', 'g-chev', '›'));
      b.onclick = () => selectGroup(id);
      frag.append(b);
    }
    box.replaceChildren(frag);
    document.body.classList.toggle('has-groups', entries.length > 0);
    document.body.classList.toggle('wide', wide());
    document.body.classList.toggle('picking', entries.length > 0 && state.picking && !state.query);
    renderTop();
  }
  function selectGroup(g) {
    state.picking = false;
    if (inMineRoot()) {
      if (state.mine !== g) { state.mine = g; state.group = ALL; return load(); }
    } else state.group = g;
    renderGroups();
    applyFilter();
    vlist.scrollTop = 0;
    if (!api.isTouch) setTimeout(() => { const r = vrows.querySelector('.row'); if (r && !wide()) r.focus(); }, 30);
  }
  function backToGroups() {
    state.picking = true;
    if (!state.query) { renderGroups(); applyFilter(); }
    const act = $('#groupList .grp.active') || $('#groupList .grp');
    if (act) { act.scrollIntoView({ block: 'center' }); if (!api.isTouch) act.focus(); }
  }
  wideMq.addEventListener('change', () => { renderGroups(); applyFilter(); });

  function applyFilter() {
    const q = norm(state.query);
    const inMine = state.tab === 'mine' && !state.series;
    // Buscando mientras se eligen grupos (móvil en vertical): se busca en todos
    const picking = state.picking && !wide() && hasGroups();
    document.body.classList.toggle('picking', picking && !q);
    const g = picking ? ALL : state.group;
    state.filtered = state.items.filter(it =>
      (inMine || g === ALL || it.group === g) && (!q || norm(it.name).includes(q)));
    if (state.items.length && !state.filtered.length) message('Nada coincide con «' + state.query + '».');
    else if (state.items.length) hideMessage();
    vspacer.style.height = state.filtered.length * rowH() + 'px';
    renderRows();
  }

  // ---------- Lista virtual ----------
  const vlist = $('#vlist'), vspacer = $('#vspacer'), vrows = $('#vrows');
  const rowH = () => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--row')) || 64;
  function renderRows() {
    const H = rowH();
    const n = state.filtered.length;
    const start = Math.max(0, Math.floor(vlist.scrollTop / H) - 6);
    const end = Math.min(n, Math.ceil((vlist.scrollTop + vlist.clientHeight) / H) + 6);
    const focusedKey = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.key : null;
    const frag = document.createDocumentFragment();
    const now = Date.now();
    for (let i = start; i < end; i++) {
      const it = state.filtered[i];
      const r = el('div', 'row');
      r.tabIndex = 0;
      r.dataset.i = i;
      r.dataset.key = it.key;
      r.style.top = i * H + 'px';
      if (it.logo) {
        const img = el('img', 'r-logo' + (it.kind === 'live' ? '' : ' poster'));
        img.loading = 'lazy';
        img.src = it.logo;
        img.onerror = () => img.replaceWith(placeholder(it));
        r.append(img);
      } else r.append(placeholder(it));
      const main = el('div', 'r-main');
      main.append(el('div', 'r-name', it.name));
      const p = progressOf(it);
      if (p && !p.done && p.pos >= 30) {
        main.append(el('div', 'r-sub', `Vas por ${fmtTime(p.pos)} de ${fmtTime(p.dur)}` + (it.seriesName ? ' · ' + it.seriesName : '')));
        const bar = el('div', 'r-bar'), fill = el('i');
        fill.style.width = Math.min(100, (p.pos / p.dur) * 100) + '%';
        bar.append(fill);
        main.append(bar);
      } else main.append(el('div', 'r-sub', subtitle(it, now)));
      r.append(main);
      if (state.favKeys.has(it.key)) r.append(el('span', 'r-star', '★'));
      if (it.kind === 'series') r.append(el('span', 'r-chev', '›'));
      frag.append(r);
    }
    vrows.replaceChildren(frag);
    if (focusedKey) {
      const again = vrows.querySelector(`.row[data-key="${CSS.escape(focusedKey)}"]`);
      if (again) again.focus({ preventScroll: true });
    }
  }
  function placeholder(it) {
    const d = el('div', 'r-logo ph', (it.name || '?').replace(/^[^\p{L}\p{N}]+/u, '').slice(0, 1).toUpperCase() || '·');
    return d;
  }
  function subtitle(it, now) {
    if (it.kind === 'live') {
      const { now: cur } = Epg.nowNext(epgFor(it), now);
      if (cur) return `${hhmm(cur[0])}–${hhmm(cur[1])} · ${cur[2]}`;
    }
    if (state.tab === 'mine') {
      const s = sourceById(it.sourceId);
      return [KIND_LABEL[it.kind], it.seriesName, s && s.name].filter(Boolean).join(' · ');
    }
    return it.seriesName && !state.series ? it.seriesName : it.group;
  }
  vlist.addEventListener('scroll', () => requestAnimationFrame(renderRows), { passive: true });
  window.addEventListener('resize', () => { vspacer.style.height = state.filtered.length * rowH() + 'px'; renderRows(); fitSplash(); });

  // Toque: abre; pulsación larga: opciones
  const rowAt = target => target && target.closest && target.closest('.row');
  let pressTimer = null, pressed = null, longFired = false, startY = 0;
  vlist.addEventListener('pointerdown', e => {
    const r = rowAt(e.target);
    if (!r) return;
    pressed = r; longFired = false; startY = e.clientY;
    pressTimer = setTimeout(() => { longFired = true; openActions(state.filtered[+r.dataset.i]); }, 550);
  });
  const cancelPress = () => { clearTimeout(pressTimer); pressTimer = null; };
  vlist.addEventListener('pointermove', e => { if (Math.abs(e.clientY - startY) > 10) cancelPress(); });
  vlist.addEventListener('pointerup', cancelPress);
  vlist.addEventListener('pointercancel', cancelPress);
  vlist.addEventListener('contextmenu', e => e.preventDefault());
  vlist.addEventListener('click', e => {
    const r = rowAt(e.target);
    if (!r || longFired) { longFired = false; return; }
    activate(state.filtered[+r.dataset.i], +r.dataset.i);
  });
  vlist.addEventListener('longpress', e => {
    const r = rowAt(e.target);
    if (r) openActions(state.filtered[+r.dataset.i]);
  });

  function openActions(it) {
    if (!it) return;
    const list = [];
    const fav = state.favKeys.has(it.key);
    list.push({ label: fav ? '☆ Quitar de favoritos' : '★ Añadir a favoritos', fn: () => toggleFav(it) });
    const p = progressOf(it);
    if (p && !p.done && p.pos >= 30) {
      list.push({ label: '⏮ Ver desde el principio', fn: () => { delete state.data.progress[it.key]; save(); play(it, 0, [it]); } });
      list.push({ label: '✕ Quitar de Seguir viendo', fn: () => removeFromContinue(it) });
    }
    if (state.tab === 'mine' && state.mine === 'history') {
      list.push({ label: '✕ Quitar del historial', fn: () => { state.data.history = state.data.history.filter(h => h.key !== it.key); save(); load(); } });
    }
    actions(it.name, list);
  }

  // ---------- Favoritos ----------
  function rebuildFavKeys() { state.favKeys = new Set(state.data.favorites.map(f => f.key)); }
  function toggleFav(it) {
    if (state.favKeys.has(it.key)) { state.data.favorites = state.data.favorites.filter(f => f.key !== it.key); toast('Quitado de favoritos'); }
    else { state.data.favorites.push(slim(it)); toast('Añadido a favoritos'); }
    rebuildFavKeys();
    save();
    if (state.tab === 'mine') load(); else renderRows();
  }

  // ---------- Series ----------
  async function openSeries(it) {
    const s = sourceById(it.sourceId);
    if (!s) return;
    message('Cargando episodios…');
    try {
      const episodes = await Sources.loadXtreamEpisodes(s, it);
      state.prevGroup = state.group;
      state.prevPicking = state.picking;
      state.series = { item: it, episodes };
      state.group = ALL;
      state.picking = true;
      closeSearch();
      await load();
      vlist.scrollTop = 0;
      if (!episodes.length) message('Esta serie no tiene episodios.');
    } catch (e) {
      message('No se pudieron cargar los episodios: ' + errMsg(e), { label: 'Volver', fn: () => { hideMessage(); } });
    }
  }

  // ---------- Progreso y «Seguir viendo» ----------
  const progressOf = it => (isVod(it) && state.data.progress[it.key]) || null;
  function recordProgress(it, pos, dur) {
    if (!isVod(it) || !isFinite(dur) || dur <= 0 || !(pos >= 5)) return;
    const done = pos >= dur * 0.95;
    state.data.progress[it.key] = { pos: done ? 0 : Math.floor(pos), dur: Math.round(dur), t: Date.now(), done, item: slim(it) };
    const keys = Object.keys(state.data.progress);
    if (keys.length > PROGRESS_MAX) {
      keys.sort((a, b) => state.data.progress[a].t - state.data.progress[b].t)
        .slice(0, keys.length - PROGRESS_MAX).forEach(k => delete state.data.progress[k]);
    }
    save();
  }
  function continueItems() {
    return Object.entries(state.data.progress)
      .filter(([, p]) => !p.done && p.pos >= 30)
      .sort((a, b) => b[1].t - a[1].t)
      .map(([key, p]) => p.item || state.data.history.find(h => h.key === key))
      .filter(it => it && sourceById(it.sourceId));
  }
  function updateContinueCount() {
    const n = state.data ? continueItems().length : 0;
    const c = $('#continueCount');
    c.textContent = String(n);
    c.hidden = n === 0;
  }
  function removeFromContinue(it) {
    delete state.data.progress[it.key];
    save();
    toast(`«${it.name}» quitado de Seguir viendo`);
    if (state.tab === 'mine') load(); else { renderRows(); updateContinueCount(); }
  }

  // ---------- Reproducir ----------
  function activate(it, index) {
    if (!it) return;
    if (it.kind === 'series') return openSeries(it);
    if (it.kind === 'live') {
      // En directo se pasa la lista que se está viendo para cambiar de canal con ↑↓ o deslizando
      const lives = state.filtered.filter(x => x.kind === 'live');
      let i = lives.indexOf(it);
      const from = Math.max(0, i - 300);
      const slice = lives.slice(from, i + 300);
      return play(it, 0, slice, i - from);
    }
    const p = progressOf(it);
    play(it, p && !p.done && p.pos >= 30 ? p.pos : 0, [it], 0);
  }

  function addHistory(it) {
    const h = state.data.history.filter(x => x.key !== it.key);
    h.unshift({ ...slim(it), watchedAt: Date.now() });
    state.data.history = h.slice(0, HISTORY_MAX);
  }

  let playing = null;
  async function play(it, start, list, index = 0) {
    list = list || [it];
    addHistory(it);
    save();
    if (start > 0) toast(`Continuando desde ${fmtTime(start)}`);
    playing = { list, index };
    try {
      const r = await api.play(list, index, start);
      const last = list[r.index != null ? r.index : index] || it;
      if (last !== it) addHistory(last);
      if (isVod(last)) recordProgress(last, r.position, r.duration);
      save();
    } catch (e) {
      toast('No se pudo reproducir: ' + errMsg(e), 4000);
    } finally {
      playing = null;
      if (state.tab === 'mine') load(); else renderRows();
      updateContinueCount();
      const r = vrows.querySelector(`.row[data-key="${CSS.escape(it.key)}"]`);
      if (r) r.focus({ preventScroll: true });
    }
  }
  // El reproductor avisa cada pocos segundos de por dónde va (por si Android cierra la app)
  api.onPlayerProgress(ev => {
    if (!playing) return;
    const it = playing.list.find(x => x.key === ev.key);
    if (it) recordProgress(it, ev.position, ev.duration);
  });

  // ---------- Listas ----------
  function openSourcesSheet() {
    const ul = $('#sourceList');
    ul.replaceChildren();
    const cur = currentSource();
    if (!state.data.sources.length) ul.append(el('li', 'empty', 'Aún no hay listas.'));
    for (const s of state.data.sources) {
      const li = el('li', s === cur ? 'active' : '');
      li.tabIndex = 0;
      li.append(el('span', 's-type', s.type === 'xtream' ? 'XC' : 'M3U'), el('span', 's-name', s.name));
      const edit = el('button', 's-edit', '✎');
      edit.setAttribute('aria-label', 'Editar');
      edit.onclick = e => { e.stopPropagation(); openSourceForm(s); };
      li.append(edit);
      li.onclick = () => {
        closeSheets();
        state.data.lastSourceId = s.id;
        state.series = null; state.group = ALL; state.picking = true;
        if (state.tab === 'mine') state.tab = 'live';
        save();
        load();
      };
      li.onkeydown = e => { if (e.key === 'Enter') li.click(); };
      ul.append(li);
    }
    openSheet('#sourcesSheet');
  }
  $('#addSourceBtn').onclick = () => openSourceForm();

  const sForm = $('#sourceForm');
  let editing = null, pickedFile = null;
  const formType = () => sForm.elements.type.value;
  function syncType() { sForm.querySelectorAll('[data-for]').forEach(d => (d.hidden = d.dataset.for !== formType())); }
  sForm.querySelectorAll('input[name=type]').forEach(r => (r.onchange = syncType));

  // Si se pega un enlace completo (get.php / player_api.php?username=…&password=…) se reparte en los campos.
  function splitXtreamLink() {
    const f = sForm.elements;
    const raw = f.server.value.trim();
    if (!/username=/i.test(raw)) return;
    try {
      const u = new URL(/^https?:\/\//i.test(raw) ? raw : 'http://' + raw);
      if (u.searchParams.get('username')) f.user.value = u.searchParams.get('username');
      if (u.searchParams.get('password')) f.pass.value = u.searchParams.get('password');
      f.server.value = u.origin;
    } catch { }
  }
  sForm.elements.server.addEventListener('change', splitXtreamLink);
  sForm.elements.server.addEventListener('paste', () => setTimeout(splitXtreamLink, 0));
  sForm.elements.url.addEventListener('change', () => {
    const f = sForm.elements;
    if (/\/get\.php\?.*username=.*password=/i.test(f.url.value)) {
      f.server.value = f.url.value;
      splitXtreamLink();
      f.url.value = '';
      sForm.querySelector('input[value=xtream]').checked = true;
      syncType();
      toast('Enlace Xtream detectado: se usará como cuenta Xtream Codes');
    }
  });
  sForm.elements.file.addEventListener('change', () => {
    pickedFile = sForm.elements.file.files[0] || null;
    if (pickedFile && !sForm.elements.name.value) sForm.elements.name.value = pickedFile.name.replace(/\.[^.]+$/, '');
  });

  function openSourceForm(src) {
    editing = src || null;
    pickedFile = null;
    sForm.reset();
    $('#sourceError').hidden = true;
    $('#sourceTitle').textContent = src ? 'Editar lista' : 'Añadir lista';
    $('#deleteSourceBtn').hidden = !src;
    const t = src ? (src.type === 'xtream' ? 'xtream' : src.file ? 'm3u-file' : 'm3u-url') : 'xtream';
    sForm.querySelector(`input[value="${t}"]`).checked = true;
    if (src) for (const k of ['name', 'url', 'server', 'user', 'pass', 'epgUrl']) sForm.elements[k].value = src[k] || '';
    $('#fileNote').hidden = !(src && src.file);
    if (src && src.file) $('#fileNote').textContent = 'Archivo actual: ' + (src.fileName || 'lista.m3u') + '. Elige otro solo si quieres cambiarlo.';
    syncType();
    openSheet('#sourceSheet');
  }

  sForm.addEventListener('submit', async e => {
    e.preventDefault();
    const f = sForm.elements;
    const t = formType();
    const err = $('#sourceError');
    const showErr = m => { err.textContent = m; err.hidden = false; };
    const src = { id: editing ? editing.id : uid(), name: f.name.value.trim(), type: t === 'xtream' ? 'xtream' : 'm3u', epgUrl: f.epgUrl.value.trim() };
    if (t === 'm3u-url') {
      src.url = f.url.value.trim();
      if (!/^https?:\/\//i.test(src.url)) return showErr('La URL debe empezar por http:// o https://');
      if (!src.name) src.name = new URL(src.url).hostname;
    } else if (t === 'm3u-file') {
      if (!pickedFile && !(editing && editing.file)) return showErr('Elige el archivo de la lista.');
      if (pickedFile) {
        const text = await pickedFile.text();
        if (!/#EXTINF/i.test(text)) return showErr('El archivo no parece una lista M3U válida.');
        await api.writeLocal(`listas/${src.id}.m3u`, text);
        src.file = `local:listas/${src.id}.m3u`;
        src.fileName = pickedFile.name;
      } else { src.file = editing.file; src.fileName = editing.fileName; }
      if (!src.name) src.name = (src.fileName || 'Lista').replace(/\.[^.]+$/, '');
    } else {
      splitXtreamLink();
      src.server = f.server.value.trim();
      src.user = f.user.value.trim();
      src.pass = f.pass.value;
      if (!src.server || !src.user) return showErr('Rellena servidor, usuario y contraseña.');
      $('#sourceSave').disabled = true;
      $('#sourceSave').textContent = 'Comprobando…';
      try { await Sources.xtreamLogin(src); }
      catch (ex) { return showErr(errMsg(ex)); }
      finally { $('#sourceSave').disabled = false; $('#sourceSave').textContent = 'Guardar'; }
      if (!src.name) src.name = new URL(Sources.normServer(src.server)).hostname;
    }
    const i = state.data.sources.findIndex(s => s.id === src.id);
    if (i >= 0) state.data.sources[i] = src; else state.data.sources.push(src);
    state.cache.delete(src.id);
    state.data.lastSourceId = src.id;
    state.series = null; state.group = ALL; state.picking = true;
    if (state.tab === 'mine') state.tab = 'live';
    save();
    closeSheets();
    toast(editing ? 'Lista guardada' : 'Lista añadida');
    load();
  });

  $('#deleteSourceBtn').onclick = () => {
    const s = editing;
    if (!s) return;
    actions(`¿Borrar «${s.name}»?`, [
      { label: '🗑 Sí, borrar la lista', fn: () => {
        state.data.sources = state.data.sources.filter(x => x.id !== s.id);
        state.data.favorites = state.data.favorites.filter(x => x.sourceId !== s.id);
        state.data.history = state.data.history.filter(x => x.sourceId !== s.id);
        for (const k of Object.keys(state.data.progress)) if (k.startsWith(s.id + '|')) delete state.data.progress[k];
        if (s.file) api.deleteLocal(s.file.replace(/^local:/, ''));
        state.cache.delete(s.id);
        if (state.data.lastSourceId === s.id) state.data.lastSourceId = null;
        rebuildFavKeys();
        save();
        state.series = null; state.group = ALL; state.picking = true;
        load();
        toast('Lista borrada');
      } },
      { label: 'Cancelar', fn: () => { } },
    ]);
  };

  // ---------- Ajustes ----------
  const setForm = $('#settingsForm');
  $('#settingsBtn').onclick = () => {
    const st = state.data.settings;
    setForm.elements.userAgent.value = st.userAgent || '';
    setForm.elements.xtreamFormat.value = st.xtreamFormat || 'ts';
    openSheet('#settingsSheet');
  };
  setForm.addEventListener('submit', e => {
    e.preventDefault();
    const f = setForm.elements;
    const fmtChanged = f.xtreamFormat.value !== state.data.settings.xtreamFormat;
    state.data.settings = { ...state.data.settings, userAgent: f.userAgent.value.trim(), xtreamFormat: f.xtreamFormat.value };
    if (fmtChanged) for (const c of state.cache.values()) delete c.live;
    save();
    closeSheets();
    toast('Ajustes guardados');
    if (fmtChanged) load();
  });
  $('#aboutBtn').onclick = () => { closeSheets(); showSplash(true); };

  // ---------- Actualizaciones ----------
  let update = null;
  async function checkUpdate(manual) {
    const info = $('#updateInfo');
    if (!api.isNative) { if (manual) info.textContent = 'Solo funciona en la app instalada.'; return; }
    info.textContent = 'Buscando…';
    try {
      const r = await api.checkUpdate();
      if (r.available) {
        update = r;
        info.textContent = `Hay una versión nueva: ${r.latest}.`;
        $('#updateText').textContent = `Versión ${r.latest} disponible`;
        $('#updateBtn').disabled = false;
        $('#updateBar').hidden = false;
      } else info.textContent = `Tienes la última versión (${r.current}).`;
    } catch (e) {
      info.textContent = 'No se pudo comprobar: ' + errMsg(e);
      if (manual) toast(info.textContent);
    }
  }
  $('#updateCheckBtn').onclick = () => checkUpdate(true);
  $('#updateBtn').onclick = async () => {
    if (!update) return;
    const btn = $('#updateBtn'), txt = $('#updateText');
    btn.disabled = true;
    txt.textContent = 'Descargando… 0 %';
    try {
      await api.installUpdate(update.asset, ev => { txt.textContent = `Descargando… ${Math.round((ev.progress || 0) * 100)} %`; });
      txt.textContent = 'Confirma la instalación en la ventana de Android.';
      btn.disabled = false;
      btn.textContent = 'Instalar';
    } catch (e) {
      txt.textContent = 'No se pudo actualizar: ' + errMsg(e);
      btn.disabled = false;
      btn.textContent = 'Reintentar';
    }
  };

  // ---------- Pantalla de arranque / Acerca de ----------
  function fitSplash() {
    const s = Math.min(1.4, (innerWidth * 0.92) / 640, (innerHeight * 0.8) / 404);
    $('#splashBox').style.setProperty('--s', s);
  }
  fitSplash();
  function hideSplash() {
    const sp = $('#splash');
    sp.classList.add('fade');
    setTimeout(() => { sp.classList.add('gone'); if (window.SplashAnim) SplashAnim.stop(); }, 420);
  }
  function showSplash(about) {
    const sp = $('#splash');
    $('#status').textContent = about ? 'Toca para cerrar' : 'Iniciando…';
    sp.classList.remove('gone', 'fade');
    if (window.SplashAnim) SplashAnim.restart();
    if (about) {
      const close = () => { sp.removeEventListener('click', close); document.removeEventListener('keydown', key, true); hideSplash(); };
      const key = e => { e.preventDefault(); e.stopPropagation(); close(); };
      setTimeout(() => { sp.addEventListener('click', close); document.addEventListener('keydown', key, true); }, 300);
    }
  }

  // ---------- Inicio ----------
  (async () => {
    const shownAt = Date.now();
    const v = await api.version().catch(() => '');
    $('#version').textContent = 'v' + v;
    $('#appVersion').textContent = 'v' + v;
    state.data = await api.loadData();
    rebuildFavKeys();
    $('#status').textContent = 'Cargando listas…';
    load();
    setTimeout(() => {
      $('#status').textContent = 'Listo';
      hideSplash();
      if (window.TvNav && !api.isTouch) setTimeout(() => TvNav.focusFirst(), 450);
      console.log('SIMPLEIPTV_READY ' + v);
    }, Math.max(0, 2600 - (Date.now() - shownAt)));
    setTimeout(() => checkUpdate(false), 4000);
  })();
})();

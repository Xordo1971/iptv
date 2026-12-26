// Carga de fuentes: listas M3U y cuentas Xtream Codes. Devuelve elementos con un formato común:
// { key, sourceId, kind: 'live'|'movie'|'series'|'episode', name, logo, group, url, tvgId, tvgName, seriesId? }

const Sources = (() => {
  // ---------- M3U ----------
  function parseAttrs(s) {
    const attrs = {};
    const re = /([\w-]+)\s*=\s*"([^"]*)"/g;
    let m;
    while ((m = re.exec(s))) attrs[m[1].toLowerCase()] = m[2].trim();
    return attrs;
  }

  // La coma que separa atributos y nombre es la primera que no está entre comillas.
  function splitExtinf(line) {
    let inQ = false;
    for (let i = 8; i < line.length; i++) {
      const c = line[i];
      if (c === '"') inQ = !inQ;
      else if (c === ',' && !inQ) return [line.slice(8, i), line.slice(i + 1)];
    }
    return [line.slice(8), ''];
  }

  function guessKind(url) {
    if (/\/movie\//i.test(url) || /\.(mp4|mkv|avi|mov|webm)(\?|$)/i.test(url)) return 'movie';
    if (/\/series\//i.test(url)) return 'episode';
    return 'live';
  }

  function parseM3U(text, sourceId) {
    const lines = text.replace(/^﻿/, '').split(/\r?\n/);
    const items = [];
    let epgUrl = '';
    let cur = null;
    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      if (line.startsWith('#EXTM3U')) {
        const a = parseAttrs(line);
        epgUrl = (a['x-tvg-url'] || a['url-tvg'] || '').split(',')[0].trim();
        continue;
      }
      if (line.startsWith('#EXTINF')) {
        const [attrPart, name] = splitExtinf(line);
        cur = { attrs: parseAttrs(attrPart), name: name.trim(), grp: '' };
        continue;
      }
      if (line.startsWith('#EXTGRP:')) { if (cur) cur.grp = line.slice(8).trim(); continue; }
      if (line.startsWith('#')) continue;
      const a = cur ? cur.attrs : {};
      const kind = guessKind(line);
      items.push({
        key: `${sourceId}|${line}`,
        sourceId,
        kind,
        name: (cur && cur.name) || a['tvg-name'] || line,
        logo: a['tvg-logo'] || '',
        group: a['group-title'] || (cur && cur.grp) || 'Sin grupo',
        url: line,
        tvgId: a['tvg-id'] || '',
        tvgName: a['tvg-name'] || '',
      });
      cur = null;
    }
    return { items, epgUrl };
  }

  async function loadM3U(source) {
    const text = await api.fetchText(source.url || source.file);
    if (!/#EXTINF/i.test(text)) throw new Error('El archivo no parece una lista M3U válida.');
    return parseM3U(text, source.id);
  }

  // ---------- Xtream Codes ----------
  function normServer(s) {
    s = (s || '').trim().replace(/\/+$/, '');
    if (!/^https?:\/\//i.test(s)) s = 'http://' + s;
    return s.replace(/\/(player_api|get)\.php.*$/i, '');
  }

  function xtream(source) {
    const server = normServer(source.server);
    const u = encodeURIComponent(source.user || '');
    const p = encodeURIComponent(source.pass || '');
    const apiUrl = action => `${server}/player_api.php?username=${u}&password=${p}${action ? '&action=' + action : ''}`;
    const get = async action => {
      const text = await api.fetchText(apiUrl(action));
      try { return JSON.parse(text); } catch { throw new Error('Respuesta no válida del servidor Xtream.'); }
    };
    return { server, u, p, get };
  }

  async function categoryMap(x, action) {
    const cats = await x.get(action);
    const map = {};
    for (const c of Array.isArray(cats) ? cats : []) map[c.category_id] = c.category_name;
    return map;
  }

  async function xtreamLogin(source) {
    const x = xtream(source);
    const info = await x.get('');
    if (!info || !info.user_info) throw new Error('No se pudo iniciar sesión: revisa servidor, usuario y contraseña.');
    if (String(info.user_info.auth) === '0') throw new Error('Usuario o contraseña incorrectos.');
    return info;
  }

  async function loadXtreamLive(source, format) {
    const x = xtream(source);
    const [cats, streams] = await Promise.all([categoryMap(x, 'get_live_categories'), x.get('get_live_streams')]);
    const ext = format === 'm3u8' ? 'm3u8' : 'ts';
    const items = (Array.isArray(streams) ? streams : []).map(s => ({
      key: `${source.id}|live|${s.stream_id}`,
      sourceId: source.id,
      kind: 'live',
      name: s.name || '',
      logo: s.stream_icon || '',
      group: cats[s.category_id] || 'Sin grupo',
      url: `${x.server}/live/${x.u}/${x.p}/${s.stream_id}.${ext}`,
      tvgId: s.epg_channel_id || '',
      tvgName: s.name || '',
    }));
    return { items, epgUrl: `${x.server}/xmltv.php?username=${x.u}&password=${x.p}` };
  }

  async function loadXtreamMovies(source) {
    const x = xtream(source);
    const [cats, streams] = await Promise.all([categoryMap(x, 'get_vod_categories'), x.get('get_vod_streams')]);
    return (Array.isArray(streams) ? streams : []).map(s => ({
      key: `${source.id}|movie|${s.stream_id}`,
      sourceId: source.id,
      kind: 'movie',
      name: s.name || '',
      logo: s.stream_icon || '',
      group: cats[s.category_id] || 'Sin grupo',
      url: `${x.server}/movie/${x.u}/${x.p}/${s.stream_id}.${s.container_extension || 'mp4'}`,
      rating: s.rating || '',
    }));
  }

  async function loadXtreamSeries(source) {
    const x = xtream(source);
    const [cats, list] = await Promise.all([categoryMap(x, 'get_series_categories'), x.get('get_series')]);
    return (Array.isArray(list) ? list : []).map(s => ({
      key: `${source.id}|series|${s.series_id}`,
      sourceId: source.id,
      kind: 'series',
      name: s.name || '',
      logo: s.cover || '',
      group: cats[s.category_id] || 'Sin grupo',
      seriesId: s.series_id,
      url: '',
    }));
  }

  async function loadXtreamEpisodes(source, series) {
    const x = xtream(source);
    const info = await x.get(`get_series_info&series_id=${encodeURIComponent(series.seriesId)}`);
    const eps = info && info.episodes ? info.episodes : {};
    const items = [];
    const seasons = Object.keys(eps).sort((a, b) => +a - +b);
    for (const season of seasons) {
      for (const e of eps[season] || []) {
        const num = e.episode_num != null ? e.episode_num : '';
        items.push({
          key: `${source.id}|episode|${e.id}`,
          sourceId: source.id,
          kind: 'episode',
          name: e.title || `Episodio ${num}`,
          logo: (e.info && e.info.movie_image) || series.logo || '',
          group: `Temporada ${season}`,
          url: `${x.server}/series/${x.u}/${x.p}/${e.id}.${e.container_extension || 'mp4'}`,
          seriesName: series.name,
        });
      }
    }
    return items;
  }

  return { parseM3U, loadM3U, xtreamLogin, loadXtreamLive, loadXtreamMovies, loadXtreamSeries, loadXtreamEpisodes, normServer };
})();

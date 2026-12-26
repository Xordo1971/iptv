// Índice de la guía (EPG): relaciona canales con su programación por tvg-id o por nombre.
const Epg = (() => {
  const norm = s => (s || '')
    .toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/\b(hd|fhd|uhd|4k|sd|hevc|h265|1080p?|720p?)\b/g, '')
    .replace(/\[[^\]]*\]|\([^)]*\)/g, '')
    .replace(/^[a-z]{2,3}\s*[:|-]\s*/, '')
    .replace(/[^a-z0-9]+/g, '');

  function build(data) {
    const byId = new Map();
    const byName = new Map();
    for (const [id, progs] of Object.entries(data.programmes || {})) byId.set(id.toLowerCase(), progs);
    for (const [id, names] of Object.entries(data.channels || {})) {
      const progs = byId.get(id.toLowerCase());
      if (!progs) continue;
      for (const n of [id, ...names]) {
        const k = norm(n);
        if (k && !byName.has(k)) byName.set(k, progs);
      }
    }
    return { byId, byName, count: byId.size };
  }

  function forItem(index, item) {
    if (!index || !item || item.kind !== 'live') return null;
    if (item.tvgId) {
      const p = index.byId.get(item.tvgId.toLowerCase());
      if (p) return p;
    }
    return index.byName.get(norm(item.tvgName)) || index.byName.get(norm(item.name)) || null;
  }

  function nowNext(progs, t = Date.now()) {
    if (!progs) return { now: null, next: null, upcoming: [] };
    let i = progs.findIndex(p => p[1] > t);
    if (i < 0) return { now: null, next: null, upcoming: [] };
    const cur = progs[i][0] <= t ? progs[i] : null;
    const rest = progs.slice(cur ? i + 1 : i);
    return { now: cur, next: rest[0] || null, upcoming: rest.slice(0, 12) };
  }

  return { build, forItem, nowNext };
})();

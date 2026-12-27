// Lector de guías XMLTV: devuelve { channels: {id: [nombres]}, programmes: {id: [[inicio, fin, título, descripción]]} }
// con la programación de las últimas 3 horas y las próximas 36. Lo usan la app de escritorio (main.js) y la de Android.
(function (root) {
function xmltvDate(s) {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?\s*([+-]\d{4})?/.exec(s || '');
  if (!m) return 0;
  const [, Y, Mo, D, h, mi, se = '00', tz] = m;
  let t = Date.UTC(+Y, +Mo - 1, +D, +h, +mi, +se);
  if (tz) {
    const sign = tz[0] === '-' ? -1 : 1;
    t -= sign * (+tz.slice(1, 3) * 60 + +tz.slice(3, 5)) * 60000;
  }
  return t;
}
function xmlText(s) {
  if (!s) return '';
  s = s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e) => {
    const l = e.toLowerCase();
    if (l === 'amp') return '&'; if (l === 'lt') return '<'; if (l === 'gt') return '>';
    if (l === 'quot') return '"'; if (l === 'apos') return "'";
    if (l.startsWith('#x')) return String.fromCodePoint(parseInt(l.slice(2), 16));
    return String.fromCodePoint(parseInt(l.slice(1), 10));
  }).trim();
}
function attr(attrs, name) {
  const m = new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, 'i').exec(attrs) || new RegExp(`\\b${name}\\s*=\\s*'([^']*)'`, 'i').exec(attrs);
  return m ? xmlText(m[1]) : '';
}

function parseXmltv(xml) {
  const now = Date.now();
  const from = now - 3 * 3600e3, to = now + 36 * 3600e3;
  const channels = {};
  const programmes = {};
  const chRe = /<channel\b([^>]*)>([\s\S]*?)<\/channel>/g;
  let m;
  while ((m = chRe.exec(xml))) {
    const id = attr(m[1], 'id');
    if (!id) continue;
    const names = [];
    const dn = /<display-name[^>]*>([\s\S]*?)<\/display-name>/g;
    let n;
    while ((n = dn.exec(m[2]))) names.push(xmlText(n[1]));
    channels[id] = names;
  }
  const prRe = /<programme\b([^>]*)>([\s\S]*?)<\/programme>/g;
  while ((m = prRe.exec(xml))) {
    const start = xmltvDate(attr(m[1], 'start'));
    const stop = xmltvDate(attr(m[1], 'stop')) || start + 3600e3;
    if (stop < from || start > to) continue;
    const ch = attr(m[1], 'channel');
    const t = /<title[^>]*>([\s\S]*?)<\/title>/.exec(m[2]);
    const d = /<desc[^>]*>([\s\S]*?)<\/desc>/.exec(m[2]);
    (programmes[ch] ||= []).push([start, stop, xmlText(t && t[1]), xmlText(d && d[1])]);
  }
  for (const k in programmes) programmes[k].sort((a, b) => a[0] - b[0]);
  return { channels, programmes };
}

  const api = { parseXmltv, xmltvDate };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Xmltv = api;
})(typeof self !== 'undefined' ? self : this);

// Navegación con mando (Android TV, teclado): las flechas llevan el foco al elemento más cercano en esa
// dirección; OK/Intro lo activa y mantener OK pulsado abre sus opciones (como la pulsación larga).
(() => {
  const SELECTOR = 'button, input, select, .row, .chip, [tabindex="0"]';
  const DIRS = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };

  function scope() {
    const open = [...document.querySelectorAll('.sheet')].find(s => !s.hidden);
    return open || document.body;
  }
  function visible(el) {
    if (el.disabled || el.closest('[hidden]')) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;
  }
  function candidates() { return [...scope().querySelectorAll(SELECTOR)].filter(visible); }

  function move(dir) {
    const cur = document.activeElement;
    const list = candidates();
    if (!cur || cur === document.body || !list.includes(cur)) {
      const first = list.find(e => e.classList.contains('row')) || list[0];
      if (first) focus(first);
      return;
    }
    const a = cur.getBoundingClientRect();
    const ax = a.left + a.width / 2, ay = a.top + a.height / 2;
    let best = null, bestScore = Infinity;
    for (const el of list) {
      if (el === cur) continue;
      const b = el.getBoundingClientRect();
      const bx = b.left + b.width / 2, by = b.top + b.height / 2;
      const dx = bx - ax, dy = by - ay;
      const along = dx * dir[0] + dy * dir[1];
      if (along <= 4) continue; // no está en esa dirección
      const across = Math.abs(dir[0] ? dy : dx);
      // Penaliza mucho salirse de la fila/columna, para que ↑↓ recorra listas y ←→ los grupos
      const overlap = dir[0] ? (b.bottom > a.top && b.top < a.bottom) : (b.right > a.left && b.left < a.right);
      const score = along + across * (overlap ? 0.5 : 3);
      if (score < bestScore) { bestScore = score; best = el; }
    }
    if (best) focus(best);
  }

  function focus(el) {
    el.focus({ preventScroll: true });
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  let okTimer = null, okLong = false;
  document.addEventListener('keydown', e => {
    const t = e.target;
    const typing = t && (t.tagName === 'INPUT' && !['radio', 'checkbox', 'file', 'button'].includes(t.type)) || (t && t.tagName === 'SELECT');
    if (DIRS[e.key]) {
      if (typing && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) return; // mover el cursor del texto
      if (t && t.tagName === 'SELECT' && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) return;
      e.preventDefault();
      move(DIRS[e.key]);
    } else if ((e.key === 'Enter' || e.key === ' ') && t && t.classList && (t.classList.contains('row') || t.classList.contains('chip'))) {
      e.preventDefault();
      if (e.repeat) return;
      okLong = false;
      okTimer = setTimeout(() => {
        okLong = true;
        t.dispatchEvent(new CustomEvent('longpress', { bubbles: true }));
      }, 650);
    } else if (e.key === 'ContextMenu' && t) {
      t.dispatchEvent(new CustomEvent('longpress', { bubbles: true }));
    }
  }, true);
  document.addEventListener('keyup', e => {
    const t = e.target;
    if ((e.key === 'Enter' || e.key === ' ') && okTimer) {
      clearTimeout(okTimer);
      okTimer = null;
      if (!okLong && t && t.click) t.click();
    }
  }, true);

  window.TvNav = { focusFirst: () => move([0, 1]) };
})();

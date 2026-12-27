// Columnas redimensionables, aviso de actualización y «Acerca de».
(() => {
  const app = document.getElementById('app');

  // ---------- Columnas redimensionables ----------
  // Arrastra el borde derecho de la barra lateral, de los grupos o de la lista. Doble clic: ancho inicial.
  const DEFAULTS = { 1: 210, 2: 220, 3: 360 };
  const LIMITS = { 1: [150, 380], 2: [130, 460], 3: [240, 900] };
  const PLAYER_MIN = 360;
  const cols = { 1: document.getElementById('sidebar'), 2: document.getElementById('groupsCol'), 3: document.getElementById('listCol') };
  let widths = { ...DEFAULTS };
  try { Object.assign(widths, JSON.parse(localStorage.getItem('colWidths') || '{}')); } catch { }

  function fit() {
    // Que siempre quede sitio para el reproductor: si la ventana es estrecha se encogen las columnas.
    const w = { ...widths };
    for (const k of [1, 2, 3]) w[k] = Math.min(LIMITS[k][1], Math.max(LIMITS[k][0], +w[k] || DEFAULTS[k]));
    let excess = w[1] + w[2] + w[3] + PLAYER_MIN - window.innerWidth;
    for (const k of [3, 2, 1]) {
      if (excess <= 0) break;
      const take = Math.min(excess, w[k] - LIMITS[k][0]);
      w[k] -= take; excess -= take;
    }
    for (const k of [1, 2, 3]) app.style.setProperty('--w' + k, w[k] + 'px');
  }
  fit();
  window.addEventListener('resize', fit);

  document.querySelectorAll('.col-resizer').forEach(handle => {
    const k = +handle.dataset.col;
    handle.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      e.preventDefault();
      handle.setPointerCapture(e.pointerId);
      handle.classList.add('dragging');
      document.body.classList.add('resizing');
      const startX = e.clientX, startW = cols[k].getBoundingClientRect().width;
      const others = [1, 2, 3].filter(i => i !== k).reduce((sum, i) => sum + cols[i].getBoundingClientRect().width, 0);
      const move = ev => {
        const max = Math.min(LIMITS[k][1], window.innerWidth - others - PLAYER_MIN);
        widths[k] = Math.round(Math.max(LIMITS[k][0], Math.min(max, startW + ev.clientX - startX)));
        fit();
      };
      const up = () => {
        handle.removeEventListener('pointermove', move);
        handle.classList.remove('dragging');
        document.body.classList.remove('resizing');
        localStorage.setItem('colWidths', JSON.stringify(widths));
        window.dispatchEvent(new Event('resize')); // la lista virtual se vuelve a dibujar
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', up, { once: true });
      handle.addEventListener('pointercancel', up, { once: true });
    });
    handle.addEventListener('dblclick', () => {
      widths[k] = DEFAULTS[k];
      localStorage.setItem('colWidths', JSON.stringify(widths));
      fit();
      window.dispatchEvent(new Event('resize'));
    });
  });

  // ---------- Acerca de ----------
  document.getElementById('brandBtn').addEventListener('click', () => api.about());

  // ---------- Actualizaciones ----------
  const bar = document.getElementById('updateBar'), text = document.getElementById('updateText');
  const fill = document.getElementById('updateFill'), btn = document.getElementById('updateBtn');
  const info = document.getElementById('updateInfo'), checkBtn = document.getElementById('updateCheckBtn');
  function render(st) {
    const v = st.version ? ' ' + st.version : '';
    bar.hidden = !['downloading', 'ready'].includes(st.status);
    btn.hidden = st.status !== 'ready';
    if (st.status === 'downloading') {
      text.textContent = `Descargando la versión${v}… ${Math.round((st.progress || 0) * 100)} %`;
      fill.style.width = Math.round((st.progress || 0) * 100) + '%';
    } else if (st.status === 'ready') {
      text.textContent = `Versión${v} lista. Se instalará al cerrar la app.`;
      fill.style.width = '100%';
    }
    info.textContent = {
      idle: 'Se buscan solas al abrir la app.',
      checking: 'Buscando…',
      latest: 'Tienes la última versión.',
      downloading: `Descargando la versión${v}…`,
      ready: `Versión${v} descargada: se instalará al cerrar la app.`,
      error: 'No se pudo comprobar: ' + (st.error || 'error desconocido'),
    }[st.status] || '';
    checkBtn.disabled = ['checking', 'downloading', 'ready'].includes(st.status);
  }
  btn.addEventListener('click', () => { btn.disabled = true; text.textContent = 'Instalando…'; api.updateRestart(); });
  checkBtn.addEventListener('click', () => api.updateCheck());
  api.onUpdate(render);
  api.updateState().then(render).catch(() => { });
})();

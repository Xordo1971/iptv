// Animación de la pantalla de arranque (misma coreografía que la de SimpleDAW).
(() => {
  const q = new URLSearchParams(location.search);
  const about = q.get('about') === '1';
  const $ = id => document.getElementById(id);
  $('version').textContent = 'v' + (q.get('v') || '');
  if (about) {
    document.body.classList.add('about');
    $('status').textContent = 'Haz clic para cerrar';
  }

  const MIN_DURATION = 2.6;
  const easeOutCubic = x => 1 - Math.pow(1 - x, 3);
  const easeInOut = x => (x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2);
  const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));

  const left = $('left'), right = $('right'), play = $('play');
  const waves = [$('w1'), $('w2'), $('w3')];
  const canvas = $('wave'), ctx = canvas.getContext('2d');
  const progress = $('progress'), status = $('status'), credit = $('credit');
  let t0 = performance.now(), running = true;

  function drawWave(t, appear) {
    const W = canvas.width, H = canvas.height, n = 60, step = W / n;
    ctx.clearRect(0, 0, W, H);
    for (let i = 0; i < n; i++) {
      const x = i / (n - 1);
      const envelope = 1 - Math.abs(x - 0.5) * 1.6; // rombo, como la onda del logotipo
      const motion = 0.55 + 0.45 * Math.sin(t * 5 - x * 14) * Math.sin(t * 2.3 + x * 6);
      const reveal = clamp(appear * 1.6 - Math.abs(x - 0.5) * 1.2); // aparecen del centro a los lados
      const h = Math.max(4, H * Math.max(0.08, envelope) * motion * reveal);
      ctx.fillStyle = `rgba(30, 139, 255, ${0.25 + 0.75 * reveal * Math.max(0.3, envelope)})`;
      const bw = step * 0.4, bx = i * step + step * 0.3, by = H / 2 - h / 2;
      ctx.beginPath();
      ctx.roundRect(bx, by, bw, h, bw / 2);
      ctx.fill();
    }
  }

  function frame(now) {
    const t = (now - t0) / 1000;

    // 1. Las dos mitades del logotipo entran desde los lados
    const intro = easeOutCubic(clamp(t / 0.65));
    const shift = (1 - intro) * 300;
    left.style.transform = `translateX(${-shift}px)`;
    right.style.transform = `translateX(${shift}px)`;
    left.style.opacity = right.style.opacity = intro;

    // 2. Las ondas de la señal aparecen una tras otra y luego «emiten»
    const grow = clamp((t - 0.5) / 0.45);
    waves.forEach((w, i) => {
      const appear = easeOutCubic(clamp(grow * 3 - i));
      const pulse = t < 0.95 ? 1 : 0.35 + 0.65 * Math.max(0, Math.sin(t * 4.2 - i * 0.9));
      w.style.opacity = appear * pulse;
    });
    const beat = t < 0.95 ? easeOutCubic(grow) : 1 + 0.06 * Math.sin(t * 4.2);
    play.style.transform = `scale(${beat})`;

    // 3. Onda inferior, estado y créditos
    const waveIn = clamp((t - 0.45) / 0.5);
    drawWave(t, waveIn);
    status.style.opacity = credit.style.opacity = waveIn;
    progress.style.width = 600 * easeInOut(clamp(t / MIN_DURATION)) + 'px';

    if (running) requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
  // La app de Android para la animación cuando oculta la pantalla y la vuelve a lanzar en «Acerca de».
  window.SplashAnim = {
    stop() { running = false; },
    restart() { t0 = performance.now(); if (!running) { running = true; requestAnimationFrame(frame); } },
  };

  // 4. Mensajes del proceso principal
  if (window.api) {
    api.onSplash('status', text => { if (!about) status.textContent = text; });
    api.onSplash('fade', () => document.body.classList.add('fade'));
  }
  if (about) {
    const close = () => {
      document.body.classList.add('fade');
      setTimeout(() => (window.api ? api.splashClose() : window.close()), 420);
    };
    addEventListener('click', close);
    addEventListener('keydown', e => { if (['Escape', 'Enter', ' '].includes(e.key)) close(); });
  }
})();

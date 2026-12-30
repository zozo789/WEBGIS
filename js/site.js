// Interaksi situs.
(() => {
  'use strict';

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduceMotion) document.documentElement.classList.add('no-motion');

  /* ---------- Header: berubah saat discroll, menu mobile ---------- */
  function initHeader() {
    const header = $('.site-header');
    if (!header) return;

    const onScroll = () => header.classList.toggle('is-scrolled', window.scrollY > 24);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });

    const toggle = $('.nav-toggle', header);
    const setOpen = (open) => {
      header.classList.toggle('is-open', open);
      toggle?.setAttribute('aria-expanded', String(open));
      toggle?.setAttribute('aria-label', open ? 'Tutup menu' : 'Buka menu');
    };
    toggle?.addEventListener('click', () => setOpen(!header.classList.contains('is-open')));
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setOpen(false); });

    $$('.sub-toggle', header).forEach((btn) => {
      btn.addEventListener('click', () => {
        const item = btn.closest('.has-dropdown');
        const open = !item.classList.contains('is-open');
        item.classList.toggle('is-open', open);
        btn.setAttribute('aria-expanded', String(open));
      });

        // Layar sentuh / HP: ketukan pertama pada "Peta Kelurahan" membuka daftar, ketukan kedua membuka halamannya
        const item = btn.closest('.has-dropdown');
        const link = item.querySelector('.nav-split .nav-link');
        link.addEventListener('click', (e) => {
          const touch = e.pointerType === 'touch' || matchMedia('(max-width: 860px), (hover: none)').matches;
          if (!touch || item.classList.contains('is-open')) return;
          e.preventDefault();
          item.classList.add('is-open');
          btn.setAttribute('aria-expanded', 'true');
        });
        document.addEventListener('click', (e) => {
          if (item.contains(e.target)) return;
          item.classList.remove('is-open');
          btn.setAttribute('aria-expanded', 'false');
        });
    });
  }

  /* ---------- Elemen muncul saat terlihat (dengan jeda berurutan per grup) ---------- */
  function initReveal() {
    const items = $$('[data-reveal]');
    if (!items.length) return;

    if (reduceMotion || !('IntersectionObserver' in window)) {
      items.forEach((el) => el.classList.add('is-visible'));
      return;
    }

    const groupIndex = new Map();
    items.forEach((el) => {
      const parent = el.parentElement;
      const i = groupIndex.get(parent) ?? 0;
      groupIndex.set(parent, i + 1);
      el.style.setProperty('--d', `${Math.min(i, 6) * 80}ms`);
    });

    const io = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        entry.target.classList.add('is-visible');
        io.unobserve(entry.target);
      });
    }, { threshold: 0.15, rootMargin: '0px 0px -40px 0px' });

    items.forEach((el) => io.observe(el));
  }

  /* ---------- Angka statistik berhitung naik ---------- */
  function initCountUp() {
    const nodes = $$('[data-count]');
    if (!nodes.length) return;

    const animate = (el) => {
      const target = Number(el.dataset.count);
      const decimals = Number(el.dataset.decimals ?? 0);
      if (!Number.isFinite(target)) return;

      const fmt = new Intl.NumberFormat('id-ID', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
      const duration = 1400;
      const start = performance.now();

      const tick = (now) => {
        const t = Math.min((now - start) / duration, 1);
        const eased = 1 - Math.pow(1 - t, 3);
        el.textContent = fmt.format(target * eased);
        if (t < 1) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    };

    if (reduceMotion || !('IntersectionObserver' in window)) return; // teks dari server sudah benar

    const io = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        animate(entry.target);
        io.unobserve(entry.target);
      });
    }, { threshold: 0.6 });
    nodes.forEach((el) => io.observe(el));
  }

  /* ---------- Batang penduduk per kelurahan ---------- */
  function initBars() {
    const bars = $$('.bar-fill[data-pct]');
    if (!bars.length) return;

    const fill = (el) => { el.style.width = `${Math.max(0, Math.min(100, Number(el.dataset.pct) || 0))}%`; };
    if (reduceMotion || !('IntersectionObserver' in window)) { bars.forEach(fill); return; }

    const io = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        fill(entry.target);
        io.unobserve(entry.target);
      });
    }, { threshold: 0.3 });
    bars.forEach((el) => io.observe(el));
  }

  /* ---------- Peta qgis2web: gabungkan panggilan resetLabels berantai ---------- */
  // Saat zoom melewati batas skala, qgis2web menambah/menghapus puluhan layer dan tiap kejadian
  // memanggil resetLabels() untuk semua layer label, sehingga peta macet. Di sini panggilan
  // beruntun digabung menjadi satu. Ditempel saat runtime, jadi tetap berlaku setelah ekspor ulang.
  function initMapPerformance() {
    $$('.map-frame').forEach((frame) => {
      const patch = () => {
        try {
          const win = frame.contentWindow;
          if (!win || typeof win.resetLabels !== 'function' || win.resetLabels.isDebounced) return;

          const original = win.resetLabels;
          let timer = 0;
          let lastArgs = [];
          const debounced = (...args) => {
            lastArgs = args;
            win.clearTimeout(timer);
            timer = win.setTimeout(() => original.apply(win, lastArgs), 150);
          };
          debounced.isDebounced = true;
          win.resetLabels = debounced;
        } catch {
          /* iframe beda origin / belum siap: abaikan */
        }
      };

      frame.addEventListener('load', patch);
      if (frame.contentDocument?.readyState === 'complete') patch();
    });
  }

  /* ---------- Unduh berkas peta lebih dulu ---------- */
  // Di halaman tanpa peta, berkas peta masuk cache saat browser senggang sehingga cepat dibuka.
  function initMapPrefetch() {
    if ($$('.map-frame').length || navigator.connection?.saveData) return;
    const run = async () => {
      try {
        const page = new URL('maps/kecamatan/index.html', location.href);
        const response = await fetch(page);
        if (!response.ok) return;
        const html = await response.text();
        for (const [, src] of html.matchAll(/<script src="([^"]+)"/g)) {
          const link = document.createElement('link');
          link.rel = 'prefetch';
          link.href = new URL(src, page).href;
          document.head.append(link);
        }
      } catch {
        /* hanya optimasi: peta tetap dimuat normal saat dibuka */
      }
    };
    (window.requestIdleCallback || ((task) => setTimeout(task, 1500)))(run);
  }

  /* ---------- Slideshow foto beranda ---------- */
  function initSlideshow() {
    const photos = $$('.hero-photo');
    if (photos.length < 2) return;

    const jeda = 3000; // lama tiap foto (milidetik)
    let current = 0;
    let timer = 0;

    const show = (n) => {
      current = (n + photos.length) % photos.length;
      photos.forEach((el, i) => el.classList.toggle('is-active', i === current));
    };
    const play = () => {
      clearInterval(timer);
      if (!reduceMotion) timer = setInterval(() => show(current + 1), jeda);
    };

    play();
  }

  /* ---------- Tahun di footer ---------- */
  const tahun = $('#tahun');
  if (tahun) tahun.textContent = String(new Date().getFullYear());

  initHeader();
  initSlideshow();
  initReveal();
  initCountUp();
  initBars();
  initMapPerformance();
  initMapPrefetch();
})();
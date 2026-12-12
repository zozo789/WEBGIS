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

  /* ---------- Peta kelurahan: zoom ke polygon di iframe qgis2web (satu origin) ---------- */
  function initMapPicker() {
    const select = $('#kelurahan-select');
    const frame = $('#map-frame');
    const status = $('#map-status');
    if (!select || !frame) return;

    const chips = $$('.chip-row .chip[data-slug]');
    const field = frame.dataset.field ?? '';
    let initialBounds = null;
    const MIN_ZOOM_KELURAHAN = 15;

    const norm = (v) => String(v ?? '').trim().toLowerCase();

    const showStatus = (msg) => {
      if (!status) return;
      status.textContent = msg;
      status.hidden = !msg;
    };

    const syncChips = () => {
      chips.forEach((chip) => chip.setAttribute('aria-pressed', String(chip.dataset.slug === select.value)));
    };

    // Kelurahan terpilih dibaca dari alamat: peta-kelurahan.html?kelurahan=teluk
    const awal = new URLSearchParams(location.search).get('kelurahan') ?? '';
    if ([...select.options].some((o) => o.value === awal)) select.value = awal;
    syncChips();
    if (select.value) {
      document.title = `Peta ${select.selectedOptions[0].textContent} - ${document.title.split(' - ').slice(1).join(' - ')}`;
    }

    /** Mengambil objek peta Leaflet dari iframe; null jika belum tersedia. */
    const getLeaflet = () => {
      try {
        const win = frame.contentWindow;
        return win?.L && win.map ? { L: win.L, map: win.map, win } : null;
      } catch {
        return null; // beda origin / belum siap
      }
    };

    /** Bounds layer poligon kelurahan (variabel global layer_<nama> di peta qgis2web); null jika tidak ada. */
    const layerBounds = (layerName) => {
      if (!layerName) return null;
      try {
        const layer = frame.contentWindow?.[`layer_${layerName}`];
        if (!layer || typeof layer.getBounds !== 'function') return null;
        const b = layer.getBounds();
        return b.isValid() ? b : null;
      } catch {
        return null;
      }
    };

    /** Gabungan bounds semua fitur yang atributnya cocok dengan nama; null jika tidak ada. */
    const findBounds = ({ L, map }, name) => {
      const target = norm(name);
      let bounds = null;

      map.eachLayer((layer) => {
        const props = layer.feature?.properties;
        if (!props || typeof layer.getBounds !== 'function') return;

        const match = field
          ? norm(props[field]) === target
          : Object.values(props).some((v) => norm(v) === target);
        if (!match) return;

        const b = layer.getBounds();
        if (!b.isValid()) return;
        bounds = bounds ? bounds.extend(b) : L.latLngBounds(b.getSouthWest(), b.getNorthEast());
      });

      return bounds;
    };

    /**
     * Memindahkan peta tanpa memicu plugin L.Hash milik qgis2web. Jika L.Hash aktif saat kita menggerakkan peta
     * dari halaman induk, ia menulis hash relatif terhadap URL halaman induk sehingga iframe termuat ulang.
     */
    const withoutHash = (leaflet, action) => {
      const hash = leaflet.win.hash; // variabel global "hash" dari index.html qgis2web
      const previous = hash?.movingMap;
      if (hash) hash.movingMap = true;
      try {
        action();
      } finally {
        if (hash) hash.movingMap = previous ?? false;
      }
    };

    const applySelection = () => {
      const leaflet = getLeaflet();
      if (!leaflet) {
        showStatus('Peta belum siap atau tidak dapat diakses.');
        return;
      }

      initialBounds ??= leaflet.map.getBounds();
      const option = select.selectedOptions[0];

      if (!option?.value) {
        withoutHash(leaflet, () => leaflet.map.fitBounds(initialBounds, { animate: false }));
        showStatus('');
        return;
      }

      const bounds = layerBounds(option.dataset.layerPeta)
        ?? findBounds(leaflet, option.dataset.namaPeta ?? option.textContent);
      if (bounds) {
        // Zoom ke kelurahan. Leaflet membulatkan zoom ke bilangan bulat, jadi selama menghitung kita
        // izinkan zoom pecahan. Kelurahan yang memanjang (Teluk, Karangklesem) tidak muat utuh pada
        // peta yang pendek; agar tetap terasa memperbesar seperti kelurahan lain, zoom dijaga minimal
        // MIN_ZOOM_KELURAHAN dan peta dipusatkan di tengah wilayah (sisanya bisa digeser manual).
        withoutHash(leaflet, () => {
          const opts = leaflet.map.options;
          const prevSnap = opts.zoomSnap;
          opts.zoomSnap = 0.1;
          try {
            const fit = leaflet.map.getBoundsZoom(bounds, false, leaflet.L.point(16, 16));
            const zoom = Math.min(Math.max(fit, MIN_ZOOM_KELURAHAN), leaflet.map.getMaxZoom());
            leaflet.map.setView(bounds.getCenter(), zoom, { animate: false });
          } finally {
            opts.zoomSnap = prevSnap;
          }
        });
        showStatus('');
      } else {
        showStatus(`Kelurahan "${option.textContent}" tidak ditemukan di atribut peta. Periksa atribut data-layer-peta pada <option> dan data-field pada iframe di peta-kelurahan.html.`);
      }
    };

    frame.addEventListener('load', () => applySelection());

    // Jika iframe sudah selesai dimuat sebelum listener terpasang (mis. dari cache).
    if (frame.contentDocument?.readyState === 'complete' && getLeaflet()) {
      applySelection();
    }

    select.addEventListener('change', () => {
      const slug = encodeURIComponent(select.value);
      history.replaceState(null, '', slug ? `?kelurahan=${slug}` : location.pathname);
      syncChips();
      applySelection();
    });

    chips.forEach((chip) => {
      chip.addEventListener('click', () => {
        select.value = chip.dataset.slug ?? '';
        select.dispatchEvent(new Event('change'));
      });
    });
  }

  /* ---------- Tahun di footer ---------- */
  const tahun = $('#tahun');
  if (tahun) tahun.textContent = String(new Date().getFullYear());

  initHeader();
  initReveal();
  initCountUp();
  initBars();
  initMapPerformance();
  initMapPicker();
})();

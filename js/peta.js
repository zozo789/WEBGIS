// Pencarian dan fokus wilayah pada peta qgis2web (iframe satu origin).
(() => {
  'use strict';

  const MAX_RESULTS = 8;
  const PLACE_ZOOM = 18;
  const AREA_ZOOM_OUT = 1.2; // kelurahan terpilih dijauhkan sedikit agar tidak memenuhi bingkai
  const AREA_FILL_OPACITY = 0.2;
  const DISTRICT_NAME = 'Purwokerto Selatan';
  const BOUNDARY_WEIGHT = { normal: 2, selected: 3 };
  const norm = (value) => String(value ?? '').trim().toLowerCase();

  /** "Jl. Gerilya", "jln gerilya", dan "Jalan Gerilya" dianggap sama. */
  const searchable = (value) => norm(value)
    .replace(/\bjln?\b\.?/g, 'jalan')
    .replace(/\bgg\b\.?/g, 'gang')
    .replace(/[.,]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  /* ---------- Kotak pencarian (combobox ARIA) ---------- */
  function createSearch(root, { getItems, onSelect, onClear }) {
    const input = root.querySelector('input');
    const list = root.querySelector('[role="listbox"]');
    const empty = root.querySelector('.search-empty');
    let results = [];
    let active = -1;

    const close = () => {
      list.hidden = true;
      empty.hidden = true;
      active = -1;
      input.setAttribute('aria-expanded', 'false');
      input.removeAttribute('aria-activedescendant');
    };

    const highlight = (index) => {
      active = index;
      [...list.children].forEach((el, i) => el.setAttribute('aria-selected', String(i === index)));
      const el = list.children[index];
      if (!el) return;
      input.setAttribute('aria-activedescendant', el.id);
      el.scrollIntoView({ block: 'nearest' });
    };

    const choose = (item) => {
      if (!item) return;
      input.value = item.name;
      close();
      onSelect(item);
    };

    const render = (query) => {
      const q = searchable(query);
      const words = q.split(' ');
      const items = getItems();
      // Nama yang diawali kata kunci diprioritaskan.
      const rank = (item) => (searchable(item.name).startsWith(q) ? 0 : 1);
      // Semua kata harus ada, urutan bebas, pada nama, jenis, atau alamat.
      results = items.filter((item) => {
        const text = searchable(`${item.name} ${item.kind} ${item.address ?? ''}`);
        return words.every((word) => text.includes(word));
      });
      if (q) results = results.sort((a, b) => rank(a) - rank(b)).slice(0, MAX_RESULTS);

      list.replaceChildren(...results.map((item, i) => {
        const option = document.createElement('li');
        option.id = `${list.id}-${i}`;
        option.setAttribute('role', 'option');
        const name = document.createElement('span');
        const kind = document.createElement('small');
        name.textContent = item.name; // textContent: data peta tidak pernah diperlakukan sebagai HTML
        kind.textContent = item.address || item.kind;
        option.append(name, kind);
        option.addEventListener('pointerdown', (e) => e.preventDefault()); // fokus tetap di input
        option.addEventListener('click', () => choose(item));
        return option;
      }));

      active = -1;
      input.removeAttribute('aria-activedescendant');
      list.hidden = !results.length;
      empty.hidden = results.length > 0;
      empty.textContent = items.length ? `Tidak ada hasil untuk "${query.trim()}".` : 'Peta masih dimuat.';
      input.setAttribute('aria-expanded', String(results.length > 0));
    };

    input.addEventListener('input', () => {
      render(input.value);
      if (!input.value) onClear?.();
    });
    input.addEventListener('focus', () => { input.select(); render(''); });
    input.addEventListener('blur', close);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { close(); return; }
      if (e.key === 'Enter') { e.preventDefault(); choose(results[Math.max(active, 0)]); return; }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault();
      if (list.hidden) render('');
      const step = e.key === 'ArrowDown' ? 1 : -1;
      const next = active < 0 && step < 0 ? results.length - 1 : active + step;
      if (results.length) highlight((next + results.length) % results.length);
    });

    return { setValue: (value) => { input.value = value; close(); } };
  }

  /* ---------- Akses peta di dalam iframe ---------- */
  function getMap(frame) {
    try {
      const win = frame.contentWindow;
      return win?.L && win.map && win.levelZoom
        ? { L: win.L, map: win.map, win }
        : null;
    } catch {
      return null; // beda origin (mis. dibuka lewat file://)
    }
  }

  /** Ekspor qgis2web mengunci #map pada ukuran piksel tetap; buat mengisi iframe (juga di ponsel). */
  function fillFrame({ map, win }) {
    const style = win.document.createElement('style');
    style.textContent = 'html,body,#map{width:100%!important;height:100%!important;margin:0;padding:0}';
    win.document.head.append(style);
    withoutHash(win, () => map.invalidateSize({ animate: false }));
  }

  /** Bawaan qgis2web: hover membuka popup yang menggeser peta. Popup kini hanya lewat klik, tanpa geser. */
  function keepMapStill({ win }) {
    for (const layer of features(win)) {
      layer.off('mouseover mouseout');
      const popup = layer.getPopup?.();
      if (popup) popup.options.autoPan = false;
    }
  }

  /** Label titik di kanan-tengah ikon, seperti di QGIS (bawaan qgis2web: naik 16 px). */
  function alignPointLabels({ L, win }) {
    for (const layer of features(win)) {
      const tooltip = layer.feature.geometry?.type === 'Point' && layer.getTooltip();
      if (!tooltip) continue;
      Object.assign(tooltip.options, { direction: 'right', offset: L.point(1, 0) });
      if (tooltip.isOpen()) tooltip.update();
    }
  }

  function whenMapReady(frame, callback) {
    let handled = null; // dokumen iframe yang sudah disiapkan
    const run = () => {
      const context = getMap(frame);
      if (!context || context.win.document === handled) return;
      handled = context.win.document;
      try {
        fillFrame(context);
        keepMapStill(context);
        alignPointLabels(context);
        callback(context);
      } finally {
        // Peta baru diperlihatkan setelah posisinya final (tidak terlihat meloncat).
        context.win.document.documentElement.classList.remove('is-booting');
      }
    };
    frame.addEventListener('load', () => {
      run();
      const status = document.querySelector('#map-status');
      if (getMap(frame) || !status) return;
      status.textContent = 'Peta tidak bisa diakses, sehingga pencarian tempat dan jalan nonaktif. Buka lewat Live Server.';
      status.hidden = false;
    });
    // Jangan menunggu event load (ikut menunggu semua tile Google): cek tiap frame.
    const poll = () => {
      run();
      if (!handled && frame.contentDocument?.readyState !== 'complete') requestAnimationFrame(poll);
    };
    poll();
  }

  /**
   * Semua fitur dari variabel global layer_* buatan qgis2web. Nomor di akhir nama layer tidak dipakai,
   * jadi ekspor ulang tidak merusak pencarian. Layer yang tersembunyi karena skala ikut terbaca.
   */
  function* features(win) {
    for (const key of Object.keys(win)) {
      if (!key.startsWith('layer_') || typeof win[key]?.eachLayer !== 'function') continue;
      const found = [];
      win[key].eachLayer((layer) => { if (layer.feature?.properties) found.push(layer); });
      yield* found;
    }
  }

  /** L.Hash milik qgis2web dinonaktifkan sesaat agar gerakan dari halaman induk tidak memuat ulang iframe. */
  function withoutHash(win, action) {
    const { hash } = win;
    const previous = hash?.movingMap;
    if (hash) hash.movingMap = true;
    try {
      action();
    } finally {
      if (hash) hash.movingMap = previous ?? false;
    }
  }

  /** Zoom pecahan hanya saat menghitung, agar wilayah mengisi bingkai seoptimal mungkin. */
  function fitArea({ L, map, win }, bounds, zoomOut = 0) {
    withoutHash(win, () => {
      const previousSnap = map.options.zoomSnap;
      map.options.zoomSnap = 0.1;
      try {
        map.fitBounds(bounds, { padding: L.point(16, 16), animate: false });
        if (zoomOut) map.setZoom(map.getZoom() - zoomOut, { animate: false });
      } finally {
        map.options.zoomSnap = previousSnap;
      }
    });
  }

  /** Map<nama kelurahan ternormalisasi, layer poligon>. */
  function indexKelurahan(win) {
    const index = new Map();
    for (const layer of features(win)) {
      const { properties, geometry } = layer.feature;
      if (geometry?.type.endsWith('Polygon') && properties.ori_name) {
        index.set(norm(properties.ori_name), layer);
      }
    }
    return index;
  }

  /** Pojok peta hanya "qgis2web · Leaflet · QGIS". */
  function trimAttribution({ map }) {
    // Pojok peta hanya "qgis2web · Leaflet · QGIS".
    const control = map.attributionControl;
    control._attributions = {};
    control.addAttribution = () => control;
    control._update();
  }

  /* ---------- Peta kelurahan: tampilkan satu wilayah saja ---------- */
  /** Tampilan awal: seluruh kecamatan memenuhi bingkai. Mengembalikan batas tampilannya. */
  function fitDistrict(context, boundaries) {
    const bounds = context.L.latLngBounds([]);
    boundaries.forEach((layer) => bounds.extend(layer.getBounds()));
    if (bounds.isValid()) fitArea(context, bounds);
    return context.map.getBounds();
  }

  const isBoundary = (layer) => Boolean(layer.options.dashArray); // garis putus-putus merah

  /** Poligon kelurahan, dipisah antara isian warna dan garis batas. */
  function areaLayers(win) {
    const fills = [];
    const boundaries = new Map();
    for (const layer of features(win)) {
      const { properties, geometry } = layer.feature;
      if (!geometry?.type.endsWith('Polygon') || !properties.ori_name) continue;
      if (isBoundary(layer)) boundaries.set(norm(properties.ori_name), layer);
      else fills.push(layer);
    }
    return { fills, boundaries };
  }

  /** Isian dibuat transparan dan diletakkan tepat di atas peta dasar, di bawah jalan dan titik. */
  function softenFills({ map }, fills) {
    fills.forEach((layer) => {
      layer.setStyle({ fillOpacity: AREA_FILL_OPACITY, weight: 1 });
      map.getPane(layer.options.pane).style.zIndex = 410;
    });
  }

  /**
   * Menyiapkan peta kelurahan. Tanpa pilihan: sama dengan peta kecamatan.
   * Satu kelurahan: hanya warna, jalan, titik, dan batas miliknya.
   */
  function createAreaView({ map, win }) {
    // Layer bangunan digambar per tile kanvas; penyaringannya dilakukan layer itu sendiri (setArea).
    const buildings = Object.keys(win)
      .filter((key) => key.startsWith('layer_Bangunan') && win[key]?.setArea)
      .map((key) => win[key]);
    const showBuildingsOf = (area) => buildings.forEach((layer) => layer.setArea(area?.feature.geometry ?? null));

    // Redupkan peta di luar kelurahan terpilih (lubang = wilayah terpilih).
    const maskPane = map.createPane('pane_mask');
    Object.assign(maskPane.style, { zIndex: 400, pointerEvents: 'none' });
    const maskRenderer = win.L.svg({ pane: 'pane_mask', padding: 1 });
    const world = [[-89, -360], [-89, 360], [89, 360], [89, -360]];
    let mask = null;
    // Bangunan diturunkan ke bawah lapisan gelap, sehingga yang di luar wilayah ikut redup.
    const buildingPanes = [...win.document.querySelectorAll('[class*="pane_Bangunan"]')]
      .map((el) => ({ el, z: el.style.zIndex }));

    const dim = (area) => {
      mask?.remove();
      mask = null;
      buildingPanes.forEach(({ el, z }) => { el.style.zIndex = area ? 400 : z; });
      if (!area) return;
      map.getPane('pane_mask').parentNode.append(maskPane); // urutan DOM: di atas peta dasar & bangunan
      const { type, coordinates } = area.feature.geometry;
      const holes = (type === 'MultiPolygon' ? coordinates : [coordinates])
        .map(([outer]) => outer.map(([lng, lat]) => [lat, lng]));
      mask = win.L.polygon([world, ...holes], {
        renderer: maskRenderer, stroke: false, fillColor: '#0b0e24', fillOpacity: 0.6, interactive: false,
      }).addTo(map);
    };

    // Saat diperkecil, kelurahan lain harus terlihat jelas: lapisan gelap disembunyikan.
    map.on('levelstage', () => { maskPane.style.display = win.levelZoom.state.stage ? 'none' : ''; });

    let dimmed = null;
    return (area) => withoutHash(win, () => {
      if (area !== dimmed) { dim(area); showBuildingsOf(area); dimmed = area; }
      // Zoom saat ini menjadi level 0 (lihat level-zoom.js).
      win.levelZoom?.reset(area ? (layer) => belongsTo(area, layer) : null);
    });
  }

  /** Fitur milik kelurahan bila namanya sama (poligon) atau sebagian besar titiknya di dalam batas. */
  function belongsTo(area, layer) {
    const { properties, geometry } = layer.feature;
    const owner = area.feature.properties.ori_name;
    if (properties.ori_name) return norm(properties.ori_name) === norm(owner);
    const points = geometry.type === 'Point'
      ? [geometry.coordinates]
      : geometry.coordinates.flat(geometry.type === 'LineString' ? 0 : geometry.type === 'MultiPolygon' ? 2 : 1);
    const bounds = area.getBounds(); // saringan murah sebelum ray casting
    const inside = points.filter(([lng, lat]) => bounds.contains([lat, lng]) && contains(area, { lat, lng })).length;
    return inside * 2 > points.length;
  }

  /** Uji titik-di-dalam-poligon (ray casting) terhadap cincin luar GeoJSON. */
  function contains(layer, { lat, lng }) {
    const { type, coordinates } = layer.feature.geometry;
    const parts = type === 'MultiPolygon' ? coordinates : [coordinates];
    return parts.some(([ring]) => ring.reduce((inside, [x1, y1], i) => {
      const [x2, y2] = ring[(i || ring.length) - 1];
      const crosses = (y1 > lat) !== (y2 > lat) && lng < ((x2 - x1) * (lat - y1)) / (y2 - y1) + x1;
      return crosses ? !inside : inside;
    }, false));
  }

  /**
   * Titik di dalam poligon yang paling jauh dari tepi (dicari lewat grid), agar label tidak
   * keluar ke kelurahan tetangga. Jarak horizontal diberi bobot lebih kecil karena teks melebar.
   */
  function labelPoint(layer) {
    const STEPS = 20;
    const WIDTH_WEIGHT = 0.6;
    const { type, coordinates } = layer.feature.geometry;
    const rings = (type === 'MultiPolygon' ? coordinates : [coordinates]).map(([outer]) => outer);
    const bounds = layer.getBounds();

    const distance = (px, py, [ax, ay], [bx, by]) => {
      const dx = (bx - ax) * WIDTH_WEIGHT;
      const dy = by - ay;
      const ox = (px - ax) * WIDTH_WEIGHT;
      const oy = py - ay;
      const t = Math.max(0, Math.min(1, (ox * dx + oy * dy) / (dx * dx + dy * dy || 1)));
      return Math.hypot(ox - t * dx, oy - t * dy);
    };

    let best = { score: -1, position: bounds.getCenter() };
    for (let i = 1; i < STEPS; i += 1) {
      for (let j = 1; j < STEPS; j += 1) {
        const lng = bounds.getWest() + ((bounds.getEast() - bounds.getWest()) * i) / STEPS;
        const lat = bounds.getSouth() + ((bounds.getNorth() - bounds.getSouth()) * j) / STEPS;
        if (!contains(layer, { lat, lng })) continue;
        let score = Infinity;
        for (const ring of rings) {
          for (let k = 1; k < ring.length; k += 1) {
            score = Math.min(score, distance(lng, lat, ring[k - 1], ring[k]));
          }
        }
        if (score > best.score) best = { score, position: { lat, lng } };
      }
    }
    return best.position;
  }

  /**
   * Label mengikuti zoom. Nama kecamatan hanya ada di tampilan awal tanpa pilihan.
   * Harus dipanggil setelah fitDistrict. Mengembalikan fungsi pemilih kelurahan.
   */
  function addAreaLabels({ L, map, win }, boundaries) {
    if (!boundaries.size) return () => {};
    const style = win.document.createElement('style');
    style.textContent = `
      .area-label span{position:absolute;transform:translate(-50%,-50%);white-space:pre;text-align:center;
        font:700 9px/1.15 Arial,sans-serif;color:#111;text-shadow:0 0 3px #fff,0 0 3px #fff,0 0 3px #fff}
      .area-label.district span{font-size:16px;color:#0b3d91;white-space:nowrap}`;
    win.document.head.append(style);

    const pane = map.createPane('pane_area_labels');
    pane.style.zIndex = 650;
    pane.style.pointerEvents = 'none'; // label tidak menghalangi klik titik

    const createLabel = (position, text, className) => {
      const span = win.document.createElement('span');
      span.textContent = text;
      const icon = L.divIcon({ className: `area-label ${className}`, html: span, iconSize: [0, 0] });
      return L.marker(position, { icon, pane: 'pane_area_labels', interactive: false, keyboard: false });
    };

    const all = L.latLngBounds([]);
    const villages = [...boundaries].map(([key, layer]) => {
      all.extend(layer.getBounds());
      const text = layer.feature.properties.ori_name.replace(' ', '\n'); // dua baris agar ramping
      return { key, marker: createLabel(labelPoint(layer), text, 'village') };
    });
    const district = createLabel(all.getCenter(), DISTRICT_NAME, 'district');
    let selected = null;

    const toggle = (marker, visible) => (visible ? marker.addTo(map) : marker.remove());
    const update = () => {
      const { stage, step } = win.levelZoom?.state ?? { stage: 0, step: 0 };
      villages.forEach(({ key, marker }) => {
        toggle(marker, stage === 1 || (stage === 0 && (!selected || selected === key)));
      });
      // Tahap 0: hanya tampilan awal tanpa pilihan. Tahap 1-2: selalu tampil.
      toggle(district, stage === 0 ? !selected && step <= 0 : stage <= 2);
    };
    map.on('levelstage', update);
    update();

    return (name) => {
      selected = name ? norm(name) : null;
      update();
    };
  }

  function initKelurahanPage() {
    const root = document.querySelector('#kelurahan-search');
    const frame = document.querySelector('#map-frame');
    if (!root || !frame) return;

    const status = document.querySelector('#map-status');
    const chips = [...document.querySelectorAll('.chip-row .chip[data-slug]')];
    // Chip adalah satu-satunya sumber daftar kelurahan.
    const areas = chips.filter((chip) => chip.dataset.slug).map((chip) => ({
      slug: chip.dataset.slug,
      name: chip.textContent.trim(),
      kind: 'Kelurahan',
    }));
    const baseTitle = document.title.split(' - ').slice(1).join(' - ');
    const defaultTitle = document.title;
    let selected = areas.find((a) => a.slug === new URLSearchParams(location.search).get('kelurahan')) ?? null;
    let context = null;
    let initialBounds = null;
    let index = new Map();
    let places = [];
    let popup = null;
    let showArea = () => {};
    let showLabels = () => {};

    const showStatus = (message) => {
      if (!status) return;
      status.textContent = message;
      status.hidden = !message;
    };

    const applyToMap = () => {
      if (!context) return;
      popup?.remove();
      showStatus('');
      const layer = selected ? index.get(norm(selected.name)) : null;
      if (selected && !layer) showStatus(`Batas kelurahan "${selected.name}" tidak ditemukan di data peta.`);

      index.forEach((other) => other.setStyle({ weight: BOUNDARY_WEIGHT.normal }));
      layer?.setStyle({ weight: BOUNDARY_WEIGHT.selected });
      showLabels(layer ? selected.name : null);
      context.win.levelZoom?.hold();
      // Kelurahan terpilih tampil utuh dengan ruang di sekelilingnya; tanpa pilihan kembali ke seluruh kecamatan.
      fitArea(context, layer ? layer.getBounds() : initialBounds, layer ? AREA_ZOOM_OUT : 0);
      showArea(layer ?? null);
    };

    let search = null;
    const select = (area) => {
      selected = area;
      search.setValue(area?.name ?? '');
      chips.forEach((chip) => chip.setAttribute('aria-pressed', String(chip.dataset.slug === (area?.slug ?? ''))));
      document.title = area ? `Peta ${area.name} - ${baseTitle}` : defaultTitle;
      applyToMap();
    };
    const choose = (area) => {
      history.replaceState(null, '', area ? `?kelurahan=${encodeURIComponent(area.slug)}` : location.pathname);
      select(area);
    };

    const pick = (item) => {
      if (item.slug) { choose(item); return; }
      if (!context) return;
      const center = item.bounds.getCenter();
      const current = selected && index.get(norm(selected.name));
      if (current && !contains(current, center)) {
        // Hasil di luar kelurahan terpilih: pindah ke kelurahan pemiliknya.
        choose(areas.find((a) => index.has(norm(a.name)) && contains(index.get(norm(a.name)), center)) ?? null);
        search.setValue(item.name);
      }
      popup?.remove();
      popup = showResult(context, item);
    };

    search = createSearch(root, {
      getItems: () => [...areas, ...places],
      onSelect: pick,
      onClear: () => choose(null),
    });
    chips.forEach((chip) => {
      chip.addEventListener('click', () => choose(areas.find((a) => a.slug === chip.dataset.slug) ?? null));
    });
    select(selected);

    whenMapReady(frame, (ready) => {
      context = ready;
      const { fills, boundaries } = areaLayers(ready.win);
      index = boundaries;
      initialBounds = fitDistrict(ready, boundaries);
      places = buildSearchItems(ready).filter((item) => item.kind !== 'Kelurahan');
      softenFills(ready, fills);
      trimAttribution(ready);
      showLabels = addAreaLabels(ready, boundaries);
      showArea = createAreaView(ready);
      // Klik wilayah di peta = pilih kelurahan itu (popup poligon bawaan dimatikan).
      [...fills, ...boundaries.values()].forEach((layer) => layer.unbindPopup());
      ready.map.on('click', (e) => {
        if (e.originalEvent?.target.closest?.('.leaflet-marker-icon, .leaflet-popup')) return;
        const area = areas.find((a) => index.has(norm(a.name)) && contains(index.get(norm(a.name)), e.latlng));
        if (area && area !== selected) choose(area);
      });
      applyToMap();
    });
  }

  /** Memusatkan peta pada hasil dan menampilkan popup berisi nama serta alamat. Mengembalikan popup-nya. */
  function showResult(context, item) {
    const { L, map, win } = context;
    const center = item.bounds.getCenter();
    if (item.isPoint) withoutHash(win, () => map.setView(center, PLACE_ZOOM, { animate: false }));
    else fitArea(context, item.bounds);

    const content = win.document.createElement('div');
    const name = win.document.createElement('strong');
    const detail = win.document.createElement('div');
    name.textContent = item.name;
    detail.textContent = item.isPoint ? item.address || 'Alamat belum tersedia' : item.kind;
    content.append(name, detail);

    // Popup tetap terbuka sampai ditutup lewat tombol ×.
    return L.popup({ autoPan: false, autoClose: false, closeOnClick: false })
      .setLatLng(center)
      .setContent(content)
      .openOn(map);
  }

  /* ---------- Peta kecamatan: cari kelurahan, jalan, dan tempat ---------- */
  function buildSearchItems({ L, win }) {
    const items = new Map(); // kunci jenis+nama: ruas jalan bernama sama digabung

    for (const layer of features(win)) {
      const { properties: p, geometry } = layer.feature;
      const isPoint = geometry?.type === 'Point';
      const isArea = geometry?.type.endsWith('Polygon') && p.ori_name;
      const isLine = geometry?.type.endsWith('LineString') && !p.waterway;
      const name = String((isArea && p.ori_name) || (isPoint && p.Nama) || (isLine && (p.NJ || p.name)) || '').trim();
      if (!name) continue;

      const kind = (isArea && 'Kelurahan') || (isPoint && 'Tempat') || 'Jalan';
      const bounds = isPoint ? L.latLngBounds([layer.getLatLng()]) : L.latLngBounds([]).extend(layer.getBounds());
      // Tempat bernama sama (mis. beberapa "Makam") dibedakan lewat posisinya.
      const key = isPoint ? `${norm(name)}|${bounds.toBBoxString()}` : `${kind}|${norm(name)}`;

      if (items.has(key)) items.get(key).bounds.extend(bounds);
      else items.set(key, { name, kind, address: isPoint ? String(p.Alamat ?? '').trim() : '', bounds, isPoint });
    }

    return [...items.values()].sort((a, b) => a.name.localeCompare(b.name, 'id'));
  }

  function initKecamatanPage() {
    const root = document.querySelector('#kecamatan-search');
    const frame = document.querySelector('#map-frame');
    if (!root || !frame) return;

    let context = null;
    let items = [];
    let popup = null;
    let initialBounds = null;

    const reset = () => {
      popup?.remove();
      context?.win.levelZoom?.hold();
      if (context) fitArea(context, initialBounds);
      context?.win.levelZoom?.reset();
    };

    const show = (item) => {
      if (!context) return;
      popup?.remove();
      popup = showResult(context, item);
    };

    createSearch(root, { getItems: () => items, onSelect: show, onClear: reset });

    whenMapReady(frame, (ready) => {
      context = ready;
      items = buildSearchItems(ready);
      const { fills, boundaries } = areaLayers(ready.win);
      softenFills(ready, fills);
      trimAttribution(ready);
      initialBounds = fitDistrict(ready, boundaries);
      ready.win.levelZoom?.reset();
      addAreaLabels(ready, boundaries);
    });
  }

  initKelurahanPage();
  initKecamatanPage();
})();

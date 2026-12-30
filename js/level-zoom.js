// Menampilkan isi peta bertahap dalam 3 level zoom. Dimuat di dalam peta qgis2web.
// Semua fitur tetap ada di layer_* (pencarian tetap menemukan semuanya); hanya tampilannya yang diatur.
(() => {
  'use strict';

  // Jumlah tekan "+" dari tampilan awal sampai bangunan muncul.
  const BUILDING_LEVEL = 4;
  // Tahap saat diperkecil: 0 normal, 1 semua kelurahan, 2 batas + nama kecamatan, 3 batas saja, 4 kosong.
  const STAGE_ALL_AREAS = 1;
  const STAGE_DISTRICT = 2;
  const STAGE_BOUNDARY = 3;

  // Nama layer qgis2web tanpa nomor di belakangnya. Layer yang tidak disebut masuk level 3.
  // Level 1: sekolah, tempat ibadah, kesehatan, toko, jalan besar (sungai diatur di levelOf).
  const LAYERS_1 = ['Sekolah', 'Masjid', 'Gereja', 'TempatIbadah', 'Toko', 'Kesehatan', 'Apotek', 'DokterPraktik',
    'RumahSakit', 'Laboratorium', 'KesehatanGigi', 'TempatBersalin', 'Khitan', 'Puskesmas',
    'JlJendSudirman', 'JlNasional9'];
  // Level 2: tempat makan, instansi, perbankan, jalan yang lebih kecil.
  const LAYERS_2 = ['TempatMakan', 'Cafe', 'Instansi', 'Perbankan', 'TitikPentingKelurahan', 'JlSParman',
    'JlDIPanjaitan', 'JlPerintisKemerdekaan', 'JlPramuka', 'JlSitumpur', 'JlKalibener', 'JlKolonelSugiono'];
  // Jenis jalan OpenStreetMap pada layer Jalan<Kelurahan>.
  const ROADS_1 = ['trunk', 'trunk_link', 'primary', 'primary_link', 'secondary', 'secondary_link'];
  const ROADS_2 = ['tertiary', 'tertiary_link', 'unclassified'];

  function levelOf(name, properties) {
    if (properties.ori_name) return 0; // batas dan warna kelurahan: selalu tampil
    if (name.startsWith('Sungai')) return 1;
    if (name.startsWith('Jalan')) {
      return ROADS_1.includes(properties.highway) ? 1 : ROADS_2.includes(properties.highway) ? 2 : 3;
    }
    return LAYERS_1.includes(name) ? 1 : LAYERS_2.includes(name) ? 2 : 3;
  }

  // qgis2web memanggil resetLabels() tiap layer ditambah/dihapus. Digabung SEBELUM penyaringan
  // awal di bawah, karena di situlah ribuan kejadian terjadi dan membuat peta lama dimuat.
  if (typeof window.resetLabels === 'function') {
    const original = window.resetLabels;
    let timer = 0;
    window.resetLabels = (...args) => {
      clearTimeout(timer);
      timer = setTimeout(() => original(...args), 150);
    };
    window.resetLabels.isDebounced = true;
  }

  const entries = [];
  const buildings = [];
  Object.keys(window).filter((key) => key.startsWith('layer_')).forEach((key) => {
    const group = window[key];
    const name = key.slice(6).replace(/(_\d+)+$/, '');
    if (name.startsWith('Bangunan')) { buildings.push(group); return; }
    if (typeof group?.eachLayer !== 'function') return; // peta dasar
    map.removeLayer(group);
    group.eachLayer((layer) => {
      if (layer.feature) entries.push({ layer, level: levelOf(name, layer.feature.properties) });
    });
  });

  let base = map.getZoom();
  let filter = null;

  const toggle = (layer, visible) => {
    if (visible !== map.hasLayer(layer)) visible ? map.addLayer(layer) : map.removeLayer(layer);
  };

  let held = false;
  const state = { stage: 0, step: 0 };

  function isVisible({ layer, level: min }, level) {
    const isArea = Boolean(layer.feature.properties.ori_name);
    if (state.stage === 0) return level >= min && (!filter || filter(layer));
    if (state.stage === STAGE_ALL_AREAS) return isArea;
    return state.stage <= STAGE_BOUNDARY && isArea && Boolean(layer.options.dashArray);
  }

  function update() {
    if (held) return;
    // Zoom awal bisa pecahan, sedangkan tombol +/- membulatkan: hitung dari nilai bulatnya.
    state.step = Math.round(map.getZoom()) - Math.round(base);
    const out = Math.max(0, -state.step);
    // Tanpa kelurahan terpilih, semua wilayah sudah tampil, jadi tahap 1 dilewati.
    state.stage = out && Math.min(out + (filter ? 0 : STAGE_DISTRICT - 1), STAGE_BOUNDARY + 1);
    const level = Math.max(0, Math.min(state.step, BUILDING_LEVEL));
    entries.forEach((entry) => toggle(entry.layer, isVisible(entry, level)));
    buildings.forEach((layer) => toggle(layer, level === BUILDING_LEVEL));
    map.fire('levelstage');
  }

  map.on('zoomend', update);
  update();

  window.levelZoom = {
    state,
    /** Tahan pembaruan selama induk memindahkan peta, agar layer tidak berkedip. Dilepas oleh reset(). */
    hold() {
      held = true;
    },
    /** Zoom saat ini menjadi level 0. filter (opsional) membatasi fitur, mis. satu kelurahan. */
    reset(newFilter = null) {
      held = false;
      base = map.getZoom();
      filter = newFilter;
      update();
    },
  };
})();

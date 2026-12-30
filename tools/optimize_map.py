#!/usr/bin/env python3
"""
Mempercepat peta hasil ekspor qgis2web (maps/kecamatan).

Jalankan SETIAP KALI peta diekspor ulang dari QGIS (ekspor ulang menimpa index.html, data/ dan js/labels.js):

    python tools/optimize_map.py

Aman dijalankan berulang: bagian yang sudah dioptimasi dilewati.

Yang dilakukan
--------------
1. Layer bangunan (puluhan ribu poligon, ~18 MB) tidak lagi dimuat saat halaman dibuka.
   Datanya diunduh di latar belakang setelah peta tampil, atau saat layer pertama kali dibutuhkan.
2. Data bangunan dirampingkan (~18 MB -> ~2 MB): atribut yang tak dipakai dibuang, koordinat
   dibulatkan ke 6 desimal (~10 cm) lalu disimpan sebagai selisih bilangan bulat.
3. Bangunan digambar per-TILE kanvas dengan indeks spasial (rbush), bertahap per frame. Hanya bangunan
   yang terlihat yang digambar, tile lama dipakai ulang saat peta digeser, dan bangunan yang sangat kecil
   di zoom jauh digambar sebagai kotak mungil.
   (Cara lama: satu kanvas raksasa digambar ulang seluruhnya setiap geser/zoom.)
4. Popup layer bangunan dibuang (layer itu memang tidak bisa diklik).
5. ~100 file data kecil digabung menjadi satu file (_bundle.js): ~100 request jadi 1.
6. js/labels.js dioptimasi: penghitungan label digabung (debounce), pembacaan/penulisan DOM dipisah,
   dan ukuran tooltip di-cache, sehingga browser tidak dipaksa menghitung ulang layout ratusan kali per zoom.

Hanya memakai library standar Python 3.
"""
import hashlib
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MAP_DIR = ROOT / "maps" / "kecamatan"
MARK = "/* optimized-buildings-v2 */"
OLD_MARK = "/* optimized-buildings */"
LABEL_MARK = "/* optimized-labels */"
BUNDLE = "_bundle.js"
SCALE = 1_000_000  # 1e-6 derajat ~ 11 cm


def die(msg):
    sys.exit(f"[GAGAL] {msg}")


# --------------------------------------------------------------------------- data bangunan
def ring_area(r):
    return sum(r[i][0] * r[i + 1][1] - r[i + 1][0] * r[i][1] for i in range(len(r) - 1)) / 2


def encode_ring(ring):
    """Kuantisasi -> buang titik kembar & titik penutup -> selisih bilangan bulat. None bila degenerat."""
    pts = []
    for x, y in ring:
        p = (round(x * SCALE), round(y * SCALE))
        if not pts or p != pts[-1]:
            pts.append(p)
    if len(pts) > 1 and pts[0] == pts[-1]:
        pts.pop()
    if len(pts) < 3:
        return None
    return pts


def slim_buildings(data_file: Path, var_name: str):
    """Ringkas semua poligon bangunan menjadi {"s": skala, "p": [[cincin, ...], ...]}."""
    raw = data_file.read_text(encoding="utf-8")
    data = json.loads(raw[raw.index("=") + 1:].strip().rstrip(";"))

    polys = []
    for feat in data["features"]:
        geom = feat["geometry"]
        parts = [geom["coordinates"]] if geom["type"] == "Polygon" else geom["coordinates"]
        for poly in parts:
            rings = []
            for i, ring in enumerate(poly):
                pts = encode_ring(ring)
                if pts is None:
                    if i == 0:
                        rings = []
                        break
                    continue
                # Gambar nonzero: cincin luar harus berlawanan arah jarum jam, lubang searah.
                is_ccw = ring_area(pts + [pts[0]]) > 0
                if (i == 0) != is_ccw:
                    pts.reverse()
                flat, px, py = [], 0, 0
                for x, y in pts:
                    flat += [x - px, y - py]
                    px, py = x, y
                rings.append(flat)
            if rings:
                polys.append(rings)

    out = {"s": SCALE, "p": polys}
    text = f"var json_{var_name} = " + json.dumps(out, separators=(",", ":")) + ";\n"
    return text, len(data["features"]), len(raw), len(text)


# --------------------------------------------------------------------------- layer bangunan (tile kanvas)
TILE_LAYER_JS = r"""        __MARK__
        // Bangunan digambar per tile kanvas + indeks spasial (rbush). Data diunduh sesudah peta tampil.
        var layer___NAME__ = (function () {
            var STYLE = { fill: '__FILL__', stroke: '__STROKE__', width: __WEIGHT__, fillAlpha: __FILLALPHA__, strokeAlpha: __STROKEALPHA__ };
            var TINY_PX = 3;
            var tree = null, cx = null, cy = null, ringStart = null;

            // Ubah selisih bilangan bulat -> koordinat "dunia" Web Mercator [0..1], simpan di Float64Array.
            function build(data) {
                var polys = data.p, S = data.s, PI = Math.PI, i, j, k;
                var nRings = 0, nVerts = 0;
                for (i = 0; i < polys.length; i++) {
                    for (j = 0; j < polys[i].length; j++) { nRings++; nVerts += polys[i][j].length >> 1; }
                }
                cx = new Float64Array(nVerts);
                cy = new Float64Array(nVerts);
                ringStart = new Uint32Array(nRings + 1);
                var items = [], v = 0, r = 0;
                for (i = 0; i < polys.length; i++) {
                    var minX = 1, minY = 1, maxX = 0, maxY = 0, r0 = r;
                    for (j = 0; j < polys[i].length; j++) {
                        var ring = polys[i][j], x = 0, y = 0;
                        ringStart[r++] = v;
                        for (k = 0; k < ring.length; k += 2) {
                            x += ring[k]; y += ring[k + 1];
                            var mx = (x / S + 180) / 360;
                            var my = 0.5 - Math.log(Math.tan(PI / 4 + (y / S) * PI / 360)) / (2 * PI);
                            cx[v] = mx; cy[v] = my; v++;
                            if (mx < minX) minX = mx;
                            if (mx > maxX) maxX = mx;
                            if (my < minY) minY = my;
                            if (my > maxY) maxY = my;
                        }
                    }
                    items.push({ minX: minX, minY: minY, maxX: maxX, maxY: maxY, r0: r0, r1: r });
                }
                ringStart[r] = v;
                tree = new rbush();
                tree.load(items);
            }

            // Filter wilayah: hanya bangunan yang titik tengahnya di dalam kelurahan terpilih.
            var area = null;
            function toWorld(p) {
                return [(p[0] + 180) / 360, 0.5 - Math.log(Math.tan(Math.PI / 4 + p[1] * Math.PI / 360)) / (2 * Math.PI)];
            }
            function inArea(item) {
                var x = (item.minX + item.maxX) / 2, y = (item.minY + item.maxY) / 2;
                return area.some(function (ring) {
                    var inside = false;
                    for (var i = 0, j = ring.length - 1; i < ring.length; j = i++) {
                        var a = ring[i], b = ring[j];
                        if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside;
                    }
                    return inside;
                });
            }

            // Tile digambar bertahap (maks ~10 ms per frame) supaya halaman tidak membeku saat zoom/geser.
            var jobs = [], pumping = false;
            function pump() {
                var t0 = performance.now();
                while (jobs.length && performance.now() - t0 < 10) {
                    var job = jobs.pop(); // tile terbaru (yang sedang dilihat) lebih dulu
                    if (!job.tile._dead) draw(job.tile, job.coords);
                    job.done(null, job.tile);
                }
                if (jobs.length) requestAnimationFrame(pump); else pumping = false;
            }

            function draw(tile, coords) {
                if (!tree) return;
                var size = layer.getTileSize(), dpr = window.devicePixelRatio || 1;
                var n = Math.pow(2, coords.z), scale = size.x * n;
                var x0 = coords.x / n, y0 = coords.y / n, span = 1 / n, pad = 2 / scale;
                var hits = tree.search({ minX: x0 - pad, minY: y0 - pad, maxX: x0 + span + pad, maxY: y0 + span + pad });
                if (area) hits = hits.filter(inArea);
                if (!hits.length) return;

                var ctx = tile.getContext('2d');
                ctx.scale(dpr, dpr);
                var tiny = TINY_PX / scale, rects = [], h, r, k;

                ctx.beginPath();
                for (h = 0; h < hits.length; h++) {
                    var it = hits[h];
                    // Bangunan yang lebih kecil dari TINY_PX piksel hampir sepenuhnya garis tepi: cukup kotak kecil.
                    if (it.maxX - it.minX < tiny && it.maxY - it.minY < tiny) { rects.push(it); continue; }
                    for (r = it.r0; r < it.r1; r++) {
                        var a = ringStart[r], b = ringStart[r + 1];
                        ctx.moveTo((cx[a] - x0) * scale, (cy[a] - y0) * scale);
                        for (k = a + 1; k < b; k++) ctx.lineTo((cx[k] - x0) * scale, (cy[k] - y0) * scale);
                        ctx.closePath();
                    }
                }
                ctx.fillStyle = STYLE.fill;
                ctx.globalAlpha = STYLE.fillAlpha;
                ctx.fill('nonzero');
                if (STYLE.width > 0) {
                    ctx.strokeStyle = STYLE.stroke;
                    ctx.globalAlpha = STYLE.strokeAlpha;
                    ctx.lineWidth = STYLE.width;
                    ctx.lineJoin = 'miter';
                    ctx.stroke();
                }
                if (rects.length) {
                    ctx.fillStyle = STYLE.stroke;
                    ctx.globalAlpha = STYLE.strokeAlpha;
                    var half = STYLE.width / 2;
                    for (h = 0; h < rects.length; h++) {
                        var q = rects[h];
                        var rx = (q.minX - x0) * scale - half, ry = (q.minY - y0) * scale - half;
                        ctx.fillRect(rx, ry, (q.maxX - q.minX) * scale + STYLE.width, (q.maxY - q.minY) * scale + STYLE.width);
                    }
                }
            }

            var Tiles = L.GridLayer.extend({
                createTile: function (coords, done) {
                    var size = this.getTileSize(), dpr = window.devicePixelRatio || 1;
                    var tile = L.DomUtil.create('canvas', 'leaflet-tile');
                    tile.width = size.x * dpr;
                    tile.height = size.y * dpr;
                    jobs.push({ tile: tile, coords: coords, done: done });
                    if (!pumping) { pumping = true; requestAnimationFrame(pump); }
                    return tile;
                }
            });

            var layer = new Tiles({
                pane: 'pane___NAME__',
                attribution: '',
                updateWhenZooming: false,
                keepBuffer: 2
            });
            // Dipanggil js/peta.js. geometry = Polygon/MultiPolygon GeoJSON, atau null untuk semua bangunan.
            layer.setArea = function (geometry) {
                area = geometry && (geometry.type === 'MultiPolygon' ? geometry.coordinates : [geometry.coordinates])
                    .map(function (part) { return part[0].map(toWorld); });
                jobs = jobs.filter(function (job) { return !job.tile._dead; });
                layer.redraw();
            };
            layer.on('tileunload', function (e) { e.tile._dead = true; });

            var state = 0; // 0 = belum, 1 = memuat, 2 = selesai
            function load() {
                if (state) return;
                state = 1;
                var s = document.createElement('script');
                s.src = 'data/__NAME__.js';
                s.onload = function () {
                    build(window.json___NAME__);
                    window.json___NAME__ = null;
                    state = 2;
                    if (map.hasLayer(layer)) layer.redraw();
                };
                s.onerror = function () { state = 0; };
                document.head.appendChild(s);
            }
            // Dimuat saat layer pertama kali ditampilkan (zoom ke level bangunan) ...
            layer.on('add', load);
            // ... dan diunduh lebih dulu di latar belakang setelah peta tampil.
            window.addEventListener('load', function () {
                (window.requestIdleCallback || function (f) { setTimeout(f, 1500); })(load, { timeout: 3000 });
            });
            return layer;
        })();
"""


def parse_building_style(html: str, name: str):
    a = html.index(f"function style_{name}_0()")
    b = html.index("}", a)
    body = html[a:b]

    def grab(pattern, default):
        m = re.search(pattern, body)
        return m.group(1) if m else default

    return {
        "stroke": grab(r"(?<![A-Za-z])color:\s*'([^']+)'", "rgba(130,83,51,1.0)"),
        "fill": grab(r"fillColor:\s*'([^']+)'", "rgba(177,112,69,0.7)"),
        "weight": grab(r"weight:\s*([\d.]+)", "1"),
        "opacity": grab(r"(?<![A-Za-z])opacity:\s*([\d.]+)", "1"),
        "fillOpacity": grab(r"fillOpacity:\s*([\d.]+)", "1"),
    }


def unlimit_zoom():
    """Elemen peta tidak boleh hilang saat diperbesar: buang batas atas zoom dari qgis2web."""
    index = MAP_DIR / "index.html"
    s = index.read_text(encoding="utf-8")
    s = re.sub(r"map\.getZoom\(\) <= \d+ && (map\.getZoom\(\) >= \d+)", r"\1", s)
    s = re.sub(r"map\.getZoom\(\) > \d+ \|\| (map\.getZoom\(\) < \d+)", r"\1", s)
    if "maxNativeZoom" not in s:
        s = re.sub(r"( +)(maxZoom: 28,)(\s+\}\);\s+layer_GoogleMaps)", r"\1\2\n\1maxNativeZoom: 20,\3", s)
    index.write_text(s, encoding="utf-8")


def optimize_index():
    index = MAP_DIR / "index.html"
    if not index.exists():
        die(f"{index} tidak ditemukan")
    html = index.read_text(encoding="utf-8")

    if MARK in html:
        print("index.html: sudah teroptimasi, dilewati.")
        return
    if OLD_MARK in html:
        die("index.html sudah dioptimasi dengan skrip versi lama. Ekspor ulang peta dari QGIS, lalu jalankan skrip ini lagi.")

    m = re.search(r"var layer_(Bangunan\w*?_\d+) = new L\.geoJson\(json_\1, \{", html)
    if not m:
        die("Layer bangunan tidak ditemukan di index.html (pola qgis2web berubah?).")
    name = m.group(1)
    style = parse_building_style(html, name)

    # 1) Data bangunan -> ringkas
    data_file = MAP_DIR / "data" / f"{name}.js"
    text, n_feat, before, after = slim_buildings(data_file, name)
    data_file.write_text(text, encoding="utf-8")
    print(f"data/{name}.js: {n_feat} bangunan, {before/1048576:.1f} MB -> {after/1048576:.1f} MB")

    # 2) Hapus <script> data bangunan (akan dimuat saat dibutuhkan)
    tag = f'        <script src="data/{name}.js"></script>\n'
    if tag not in html:
        die("Tag <script> bangunan tidak ditemukan.")
    html = html.replace(tag, "")

    # 3) Buang fungsi popup (layer tidak interaktif)
    a = html.index(f"function pop_{name}(feature, layer) {{")
    b = html.index(f"function style_{name}_0()")
    html = html[:a] + html[b:]

    # 4) Ganti pembuatan layer dengan layer tile kanvas
    pat = re.compile(
        r"        var layer_%s = new L\.geoJson\(json_%s, \{\n.*?\n        \}\);\n"
        r"        bounds_group\.addLayer\(layer_%s\);\n        map\.addLayer\(layer_%s\);\n"
        % ((re.escape(name),) * 4),
        re.S,
    )
    mm = pat.search(html)
    if not mm:
        die("Blok pembuatan layer bangunan tidak cocok dengan pola yang diharapkan.")
    block = (TILE_LAYER_JS
             .replace("__MARK__", MARK)
             .replace("__NAME__", name)
             .replace("__FILL__", style["fill"])
             .replace("__STROKE__", style["stroke"])
             .replace("__WEIGHT__", style["weight"])
             .replace("__FILLALPHA__", style["fillOpacity"])
             .replace("__STROKEALPHA__", style["opacity"]))
    html = html[:mm.start()] + block + html[mm.end():]

    # 5) Gabungkan semua file data kecil jadi satu
    tags = re.findall(r'        <script src="(data/[^"]+\.js)"></script>\n', html)
    if not tags:
        die("Tidak ada <script> data yang ditemukan.")
    parts = [(MAP_DIR / t).read_text(encoding="utf-8").rstrip() for t in tags]
    bundle_text = ";\n".join(parts) + ";\n"
    (MAP_DIR / "data" / BUNDLE).write_text(bundle_text, encoding="utf-8")
    ver = hashlib.md5(bundle_text.encode("utf-8")).hexdigest()[:8]
    first = f'        <script src="{tags[0]}"></script>\n'
    html = html.replace(first, f'        <script src="data/{BUNDLE}?v={ver}"></script>\n', 1)
    for t in tags[1:]:
        html = html.replace(f'        <script src="{t}"></script>\n', "", 1)
    print(f"{len(tags)} file data digabung menjadi data/{BUNDLE} ({len(bundle_text)/1024:.0f} KB)")

    # 6) Popup tanpa baris opsional tidak perlu diparse
    head = "function removeEmptyRowsFromPopupContent(content, feature) {"
    guard = "\n         if (content.indexOf('visible-with-data') === -1) return content;"
    html = html.replace(head, head + guard, 1)

    index.write_text(html, encoding="utf-8")
    print("index.html: selesai dioptimasi.")


# --------------------------------------------------------------------------- level zoom
def apply_level_zoom():
    """Ganti aturan skala bawaan QGIS dengan js/level-zoom.js (3 level)."""
    index = MAP_DIR / "index.html"
    html = index.read_text(encoding="utf-8")
    # Buang blok if (map.getZoom() ...) addLayer/removeLayer, baik di dalam handler maupun yang berdiri sendiri.
    rule = (r"[ \t]*if \(map\.getZoom\(\)[^\n]*\{\s*map\.addLayer\(layer_\w+\);\s*"
            r"\} else if \(map\.getZoom\(\)[^\n]*\{\s*map\.removeLayer\(layer_\w+\);\s*\}\n")
    html = re.sub(rule, "", html)
    html = re.sub(r'[ \t]*map\.on\("zoomend", function\(e\) \{\s*\}\);\n', "", html)
    # File yang dirujuk qgis2web tetapi tidak ikut diekspor (hanya menghasilkan galat 404).
    for missing in ("css/L.Control.Layers.Tree.css", "js/L.Control.Layers.Tree.min.js"):
        if not (MAP_DIR / missing).exists():
            html = re.sub(r'[ \t]*<(?:link|script)[^\n]*"%s"[^\n]*\n' % re.escape(missing), "", html)
    ver = hashlib.md5((ROOT / "js" / "level-zoom.js").read_bytes()).hexdigest()[:8]
    tag = f'        <script src="../../js/level-zoom.js?v={ver}"></script>\n'
    html = re.sub(r'[ \t]*<script src="\.\./\.\./js/level-zoom\.js[^\n]*\n', "", html)
    html = html.replace("    </body>", tag + "    </body>", 1)
    if "level-zoom.js" not in html:
        die("Tag </body> tidak ditemukan.")
    index.write_text(html, encoding="utf-8")
    print("index.html: level zoom dipasang.")


# --------------------------------------------------------------------------- label
LABELS_JS = r"""

__MARK__
// Pengganti resetLabels() bawaan qgis2web. Penyebab lag sebelumnya:
//  - dipanggil puluhan kali berturut-turut (tiap layer yang muncul/hilang saat zoom),
//  - tiap label membaca getBoundingClientRect() lalu menulis DOM bergantian -> browser
//    dipaksa menghitung ulang layout ratusan kali (layout thrashing),
//  - layer yang sedang disembunyikan karena skala ikut diproses.
// Di sini: panggilan beruntun digabung jadi satu, hanya layer yang tampil diproses,
// dan semua pembacaan DOM dilakukan sekaligus sebelum penulisan.
(function () {
    var pending = null, timer = 0;

    function labelOf(layer) {
        if (layer.getTooltip && layer.getTooltip()) {
            var src = layer.getTooltip()._source;
            return src && src._tooltip ? src._tooltip._container : null;
        }
        return layer._icon || null;
    }

    function run() {
        timer = 0;
        var markers = pending;
        pending = null;
        if (!markers) return;

        if (window.__flushTooltips) window.__flushTooltips(); // pastikan posisi tooltip sudah final

        labelEngine.reset();

        var items = [], j;
        for (j = 0; j < markers.length; j++) {
            markers[j].eachLayer(function (layer) {
                if (!map.hasLayer(layer)) return; // level-zoom.js menampilkan fitur satu per satu
                var label = labelOf(layer);
                if (label) items.push({ layer: layer, label: label });
            });
        }

        // Fase baca: semua getBoundingClientRect() sekaligus (satu kali layout).
        var rects = new Array(items.length);
        for (j = 0; j < items.length; j++) rects[j] = items[j].label.getBoundingClientRect();

        // Fase hitung + tulis.
        for (j = 0; j < items.length; j++) {
            var rect = rects[j], it = items[j];
            var bottomLeft = map.containerPointToLatLng([rect.left, rect.bottom]);
            var topRight = map.containerPointToLatLng([rect.right, rect.top]);
            labelEngine.ingestLabel(
                { bottomLeft: [bottomLeft.lng, bottomLeft.lat], topRight: [topRight.lng, topRight.lat] },
                j + 1,
                parseInt(Math.random() * (5 - 1) + 1), // bobot
                it.label,
                "Test " + (j + 1),
                false
            );
            if (!it.layer.added) {
                it.layer.addTo(map);
                it.layer.added = true;
            }
        }
        labelEngine.update();
    }

    // Panggilan addLabel() per fitur memicu layout thrashing dan hasilnya selalu direset run().
    window.addLabel = function () {};

    window.resetLabels = function (markers) {
        pending = markers;
        if (timer) clearTimeout(timer);
        timer = setTimeout(run, 120);
    };
    window.resetLabels.isDebounced = true; // dikenali js/site.js agar tidak dibungkus dua kali
})();

// Leaflet memposisikan ulang SETIAP tooltip permanen pada tiap zoom dengan membaca offsetWidth/offsetHeight,
// sehingga ratusan label = ratusan kali hitung ulang layout. Di sini ukuran label diukur sekali
// (dikelompokkan, satu kali layout) lalu disimpan; zoom berikutnya hanya menulis posisi.
(function () {
    if (!window.L || !L.Tooltip || !/^1\./.test(L.version)) return;
    var proto = L.Tooltip.prototype, queue = [], raf = 0;

    function place(tip, pos) {
        var map = tip._map, c = tip._container;
        if (!map || !c) return;
        var w = c._w, h = c._h;
        var centerPoint = map.latLngToContainerPoint(map.getCenter());
        var tooltipPoint = map.layerPointToContainerPoint(pos);
        var direction = tip.options.direction;
        var offset = L.point(tip.options.offset), anchor = tip._getAnchor();
        var subX, subY;

        if (direction === 'top') { subX = w / 2; subY = h; }
        else if (direction === 'bottom') { subX = w / 2; subY = 0; }
        else if (direction === 'center') { subX = w / 2; subY = h / 2; }
        else if (direction === 'right') { subX = 0; subY = h / 2; }
        else if (direction === 'left') { subX = w; subY = h / 2; }
        else if (tooltipPoint.x < centerPoint.x) { direction = 'right'; subX = 0; subY = h / 2; }
        else { direction = 'left'; subX = w + (offset.x + anchor.x) * 2; subY = h / 2; }

        pos = pos.subtract(L.point(subX, subY, true)).add(offset).add(anchor);

        if (c._dir !== direction) {
            L.DomUtil.removeClass(c, 'leaflet-tooltip-right');
            L.DomUtil.removeClass(c, 'leaflet-tooltip-left');
            L.DomUtil.removeClass(c, 'leaflet-tooltip-top');
            L.DomUtil.removeClass(c, 'leaflet-tooltip-bottom');
            L.DomUtil.addClass(c, 'leaflet-tooltip-' + direction);
            c._dir = direction;
        }
        L.DomUtil.setPosition(c, pos);
    }

    function flush() {
        raf = 0;
        var q = queue, live = [], i, tip, c;
        queue = [];
        for (i = 0; i < q.length; i++) {
            tip = q[i];
            tip._queued = false;
            c = tip._container;
            if (c && c.isConnected && tip._map) live.push(tip);
        }
        for (i = 0; i < live.length; i++) { c = live[i]._container; c._w = c.offsetWidth; c._h = c.offsetHeight; } // hanya baca
        for (i = 0; i < live.length; i++) { place(live[i], live[i]._pos); live[i]._container.style.visibility = ''; } // hanya tulis
    }

    proto._setPosition = function (pos) {
        var c = this._container;
        if (!c) return;
        if (c._w === undefined) { // belum pernah diukur: antre, ukur bersama-sama
            this._pos = pos;
            if (!this._queued) {
                this._queued = true;
                c.style.visibility = 'hidden';
                queue.push(this);
                if (!raf) raf = requestAnimationFrame(flush);
            }
            return;
        }
        place(this, pos);
    };

    window.__flushTooltips = function () {
        if (raf) { cancelAnimationFrame(raf); raf = 0; }
        if (queue.length) flush();
    };
})();
"""


def optimize_labels():
    f = MAP_DIR / "js" / "labels.js"
    if not f.exists():
        print("js/labels.js tidak ada, dilewati.")
        return
    text = f.read_text(encoding="utf-8")
    if LABEL_MARK in text:
        print("js/labels.js: sudah teroptimasi, dilewati.")
        return
    if "function resetLabels" not in text:
        die("js/labels.js tidak berisi resetLabels() (pola qgis2web berubah?).")
    f.write_text(text.rstrip() + LABELS_JS.replace("__MARK__", LABEL_MARK), encoding="utf-8")
    print("js/labels.js: dioptimasi.")


if __name__ == "__main__":
    unlimit_zoom()
    optimize_index()
    optimize_labels()
    apply_level_zoom()

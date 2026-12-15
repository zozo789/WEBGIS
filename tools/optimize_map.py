#!/usr/bin/env python3
"""
Mempercepat peta hasil ekspor qgis2web (maps/kecamatan).

Jalankan SETIAP KALI peta diekspor ulang dari QGIS (ekspor ulang menimpa index.html dan data/):

    python tools/optimize_map.py

Yang dilakukan (aman dijalankan berulang; kalau sudah teroptimasi, dilewati):

 1. Layer bangunan (puluhan ribu poligon) tidak lagi dimuat saat halaman dibuka.
    Data baru diunduh di latar belakang setelah peta tampil, atau saat peta di-zoom
    ke level tempat bangunan terlihat.
 2. Data bangunan dirampingkan: atribut yang tidak dipakai dibuang, koordinat dibulatkan
    ke 6 desimal (~10 cm), dan semua bangunan digabung menjadi satu bentuk MultiPolygon.
    Hasilnya satu objek Leaflet, bukan puluhan ribu.
 3. Popup untuk layer bangunan dibuang (layer itu memang tidak bisa diklik).
 4. Bangunan digambar dengan Canvas, bukan SVG.
 5. ~100 file data kecil digabung menjadi satu file (_bundle.js) -> ~100 request jadi 1.
 6. Nomor layer pada peta-kelurahan.html (data-layer-peta) disamakan dengan peta.

Hanya memakai library standar Python 3.
"""
import hashlib
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MAP_DIR = ROOT / "maps" / "kecamatan"
KEL_PAGE = ROOT / "peta-kelurahan.html"
MARK = "/* optimized-buildings */"
BUNDLE = "_bundle.js"


def die(msg):
    sys.exit(f"[GAGAL] {msg}")


def ring_area(r):
    return sum(r[i][0] * r[i + 1][1] - r[i + 1][0] * r[i][1] for i in range(len(r) - 1)) / 2


def slim_buildings(data_file: Path, var_name: str):
    """Gabungkan semua poligon bangunan menjadi satu MultiPolygon yang ringkas."""
    raw = data_file.read_text(encoding="utf-8")
    start = raw.index("=") + 1
    data = json.loads(raw[start:].strip().rstrip(";"))

    polys = []
    for feat in data["features"]:
        geom = feat["geometry"]
        parts = [geom["coordinates"]] if geom["type"] == "Polygon" else geom["coordinates"]
        for poly in parts:
            rings = []
            for i, ring in enumerate(poly):
                ring = [[round(x, 6), round(y, 6)] for x, y in ring]
                # Gambar nonzero: cincin luar harus berlawanan arah jarum jam (CCW), lubang searah (CW).
                # Dengan begitu bangunan yang saling tumpang tindih tidak "bolong".
                is_ccw = ring_area(ring) > 0
                if (i == 0) != is_ccw:
                    ring.reverse()
                rings.append(ring)
            polys.append(rings)

    out = {
        "type": "FeatureCollection",
        "name": var_name,
        "features": [{"type": "Feature", "properties": {"jumlah_bangunan": len(polys)},
                      "geometry": {"type": "MultiPolygon", "coordinates": polys}}],
    }
    text = f"var json_{var_name} = " + json.dumps(out, separators=(",", ":")) + ";\n"
    return text, len(data["features"]), len(raw), len(text)


def optimize_index():
    index = MAP_DIR / "index.html"
    if not index.exists():
        die(f"{index} tidak ditemukan")
    html = index.read_text(encoding="utf-8")

    if MARK in html:
        print("index.html: sudah teroptimasi, dilewati.")
        return

    m = re.search(r"var layer_(Bangunan\w*?_\d+) = new L\.geoJson\(json_\1, \{", html)
    if not m:
        die("Layer bangunan tidak ditemukan di index.html (pola qgis2web berubah?).")
    name = m.group(1)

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

    # 3) Buang fungsi popup (layer tidak interaktif, popup tidak pernah muncul)
    a = html.index(f"function pop_{name}(feature, layer) {{")
    b = html.index(f"function style_{name}_0()")
    html = html[:a] + html[b:]

    # 4) fillRule nonzero pada style
    sa = html.index(f"function style_{name}_0()")
    sb = html.index("interactive: false,", sa)
    html = html[:sb] + "fillRule: 'nonzero',\n                " + html[sb:]

    # 5) Buat layer kosong + pemuat data
    pat = re.compile(
        r"        var layer_%s = new L\.geoJson\(json_%s, \{\n(?P<body>.*?)\n        \}\);\n"
        r"        bounds_group\.addLayer\(layer_%s\);\n        map\.addLayer\(layer_%s\);\n"
        % ((re.escape(name),) * 4),
        re.S,
    )
    mm = pat.search(html)
    if not mm:
        die("Blok pembuatan layer bangunan tidak cocok dengan pola yang diharapkan.")
    body = re.sub(r"\n\s*onEachFeature: pop_%s,[^\n]*" % re.escape(name), "", mm.group("body"))
    body = re.sub(r"(\n\s*pane: 'pane_%s',)" % re.escape(name),
                  r"\1\n            renderer: L.canvas({pane: 'pane_%s'})," % name, body)
    new_block = f"""        {MARK}
        var layer_{name} = new L.geoJson(null, {{
{body}
        }});
        var buildingsState = 0; // 0 = belum, 1 = memuat, 2 = selesai
        function loadBuildings() {{
            if (buildingsState) return;
            buildingsState = 1;
            var s = document.createElement('script');
            s.src = 'data/{name}.js';
            s.onload = function() {{
                layer_{name}.addData(window.json_{name});
                window.json_{name} = null;
                buildingsState = 2;
            }};
            s.onerror = function() {{ buildingsState = 0; }};
            document.head.appendChild(s);
        }}
        // Dimuat saat layer pertama kali ditampilkan (zoom ke level bangunan) ...
        layer_{name}.on('add', loadBuildings);
        // ... dan diunduh lebih dulu di latar belakang setelah peta tampil.
        window.addEventListener('load', function() {{
            (window.requestIdleCallback || function(f) {{ setTimeout(f, 1500); }})(loadBuildings, {{timeout: 3000}});
        }});
"""
    html = html[:mm.start()] + new_block + html[mm.end():]

    # 6) Gabungkan semua file data kecil jadi satu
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

    index.write_text(html, encoding="utf-8")
    print("index.html: selesai dioptimasi.")


def fix_kelurahan_page():
    """Samakan data-layer-peta pada peta-kelurahan.html dengan nama layer sebenarnya di peta."""
    if not KEL_PAGE.exists():
        return
    html = (MAP_DIR / "index.html").read_text(encoding="utf-8")
    layers = {}  # nama tanpa spasi huruf kecil -> nama layer lengkap
    for n in re.findall(r"var layer_(\w+?_\d+) = new L\.geoJson\(", html):
        layers[re.sub(r"_\d+$", "", n).lower()] = n

    page = KEL_PAGE.read_text(encoding="utf-8")
    changed = 0

    def repl(m):
        nonlocal changed
        key = re.sub(r"\s+", "", m.group("nama")).lower()
        real = layers.get(key)
        if real and real != m.group("layer"):
            changed += 1
            return m.group(0).replace(f'data-layer-peta="{m.group("layer")}"', f'data-layer-peta="{real}"')
        return m.group(0)

    page = re.sub(r'<option [^>]*data-nama-peta="(?P<nama>[^"]+)"[^>]*data-layer-peta="(?P<layer>[^"]+)"[^>]*>',
                  repl, page)
    if changed:
        KEL_PAGE.write_text(page, encoding="utf-8")
    print(f"peta-kelurahan.html: {changed} nomor layer diperbaiki.")


if __name__ == "__main__":
    optimize_index()
    fix_kelurahan_page()

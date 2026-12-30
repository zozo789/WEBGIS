# Peta Kecamatan Purwokerto Selatan (HTML + CSS + JS)

Versi statis dari proyek ASP.NET (Visual Studio). Tidak perlu .NET.

## Cara menjalankan di Visual Studio Code
1. Buka folder ini di VS Code (File → Open Folder).
2. Pasang ekstensi **Live Server** (VS Code akan menawarkannya otomatis).
3. Klik kanan `index.html` → **Open with Live Server**.

> Wajib lewat Live Server (atau server lokal lain), jangan klik ganda file HTML.
> Halaman "Peta Kelurahan" mengontrol peta di dalam iframe, dan itu diblokir browser
> jika dibuka langsung dari `file://`.

## Struktur
- `index.html`, `peta-kelurahan.html`, `peta-kecamatan.html`, `tentang.html`, `404.html`
- `css/site.css` — semua gaya
- `js/site.js` — interaksi (menu, animasi, dll.)
- `js/peta.js` — pencarian dan fokus kelurahan pada peta
- `img/` — foto dan kontur
- `maps/kecamatan/` — hasil ekspor QGIS (qgis2web), dipakai sebagai iframe

## Mengubah isi
Data (penduduk, luas, visi, misi, fasilitas, dll.) yang dulu ada di `appsettings.json`
sekarang langsung tertulis di file HTML. Cari teksnya lalu ubah.
Foto kelurahan: `img/kelurahan/{nama-kelurahan}.jpg`.

## Optimasi peta (wajib setelah ekspor ulang dari QGIS)
Ekspor ulang qgis2web menimpa `maps/kecamatan/index.html`, `data/` dan `js/labels.js` sehingga peta kembali berat.
Setelah setiap ekspor jalankan:

    python tools/optimize_map.py

Skrip aman dijalankan berulang. Yang dilakukan: data bangunan dirampingkan (~18 MB menjadi ~1,4 MB) dan dimuat
di latar belakang; bangunan digambar per-tile kanvas dengan indeks spasial; 100+ file data digabung menjadi
`data/_bundle.js`; `js/labels.js` dioptimasi (label digabung, ukuran tooltip di-cache). Jika skrip menolak karena pola qgis2web berubah, pesan galatnya
menjelaskan bagian mana yang tidak cocok.

## Level zoom peta
Isi peta muncul bertahap dalam 3 level (tampilan awal hanya nama dan batas wilayah). Atur daftar layer per level di `js/level-zoom.js`. Pemasangannya dilakukan oleh `tools/optimize_map.py`.

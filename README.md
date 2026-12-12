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
- `js/site.js` — interaksi (menu, animasi, zoom peta ke kelurahan)
- `img/` — foto dan kontur
- `maps/kecamatan/` — hasil ekspor QGIS (qgis2web), dipakai sebagai iframe

## Mengubah isi
Data (penduduk, luas, visi, misi, fasilitas, dll.) yang dulu ada di `appsettings.json`
sekarang langsung tertulis di file HTML. Cari teksnya lalu ubah.
Foto kelurahan: `img/kelurahan/{nama-kelurahan}.jpg`.

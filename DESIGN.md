# DESIGN.md: Dock3_Report Visual Direction

Dokumen ini menjadi sumber arah visual resmi untuk **Dock3_Report** (digunakan bersama filter `antislop` mode `during`).

## Identitas & Karakter Produk

- **Produk**: Dock3_Report (DJI Dock 3 Analyst Hub, KPN Plantation, Plantation Technology Division)
- **Audiens**: Analis utama (GIS HO / Survey Officer), Tim Analis, dan manajemen penerima laporan resmi (EM, GEM, Division Head).
- **Nuansa**: Bersih, terang, tegas, teknis-operasional, mudah dipindai pada layar lebar maupun seluler, dan siap dicetak menjadi dokumen resmi A4/Landscape.

## Palet Warna

### A. Tampilan Web (Serba Putih Bersih)
- **Background utama**: `#FFFFFF` (putih bersih, tanpa grid atau pola latar).
- **Surface sekunder (sidebar, table header halus, input fokus)**: `#F8FAFC`.
- **Border / Divider**: `#E5E7EB` (1px hairline untuk pemisah antar bagian, menghindari tumpukan kartu berlapis).
- **Teks utama**: `#111827` (charcoal gelap, kontras tinggi terhadap `#FFFFFF`).
- **Teks sekunder**: `#4B5563` (slate terbaca jelas, lolos kontras WCAG AA).
- **Aksen primer tunggal**: `#111827` (tombol aksi utama, navigasi aktif) dengan **`#0F766E`** (emerald-teal terukur untuk indikator fokus/konfirmasi dan status selesai).
- **Warna semantik status (dipakai hanya pada teks/indikator status nyata)**:
  - Sukses / Patuh / Online: `#047857` (latar lembut `#ECFDF5`)
  - Peringatan / Hold / Kurang Alasan Sah / Mendekati Batas: `#B45309` (latar lembut `#FFFBEB`)
  - Kritis / Pelanggaran / Offline / Cancel: `#B91C1C` (latar lembut `#FEF2F2`)

### B. Tampilan Cetak PDF Resmi (`@media print` & Pratinjau Laporan)
- **Header Tabel Laporan Harian / Mingguan / Bulanan**: Merah tua korporat **`#B91C1C`** dengan teks putih `#FFFFFF` (selaras contoh PDF Laporan Harian & tabel Laporan Mingguan KPN).
- **Header Lampiran Per Detection ID (`Fire Patrol Report` / `Security Patrol Report`)**: Navy **`#1E3A5F`** dengan teks putih `#FFFFFF`, serta pita status hijau `#10B981` atau merah `#B91C1C` sesuai status temuan.
- **Kertas cetak**: `#FFFFFF` murni, garis tabel tegas `#D1D5DB`.

## Tipografi

- **Font UI & Laporan**: `Inter` (alasan: angka dan tabel padat di layar maupun cetak tetap tajam, netral, dan selaras standar dashboard v1.6) dengan fallback `system-ui, -apple-system, sans-serif`.
- **Angka & Kode Teknis**: `font-variant-numeric: tabular-nums` pada seluruh tabel KPI, jam terbang, baterai, koordinat, `Mission ID`, dan `Detection ID`.
- **Skala Minimum**: `12px` pada seluruh label UI, header tabel, dan teks SVG.

## Dials (`antislop`)

- **RHYTHM**: 2 (komposisi terstruktur mengikuti keputusan analis per halaman, bukan grid kartu identik berulang).
- **MOTION**: 1 (tenang dan fungsional: transisi warna hover/fokus singkat <= 160ms, tanpa animasi looping atau pulse dekoratif).
- **ELEVATION**: 1 (flat dengan border hairline `#E5E7EB`, bayangan hanya pada modal/drawer mengambang).
- **RADIUS**: kecil dan konsisten (`6px` untuk input/tombol/nav, `8px` untuk panel).

## Aturan Penataan Komponen

1. Tanpa emoji dekoratif dan tanpa karakter em dash pada teks UI.
2. Tanpa eyebrow pill di atas judul `<h1>`.
3. Tanpa *nested boxes* berlebihan: satu lapis kontainer per grup, pemisah internal memakai whitespace dan divider `1px`.
4. Setiap indikator titik status harus menandai status nyata (Online/Offline/Maintenance/Ilustratif), tanpa glow atau pulse.
5. Setiap kontrol (filter, sort, form input, copy WA, export CSV, cetak PDF) wajib berfungsi nyata.
6. Seluruh antarmuka wajib responsif hingga lebar `360px` dengan area sentuh minimal `44px` pada kontrol mobile.

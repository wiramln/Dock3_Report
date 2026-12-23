# DESIGN.md: Dock3_Report Visual Direction

Dokumen ini menjadi sumber arah visual resmi untuk **Dock3_Report** (selaras dengan `design-system/dock3-report/MASTER.md` dari skill `ui-ux-pro-max`).

## Identitas & Karakter Produk

- **Produk**: Dock3_Report (DJI Dock 3 Analyst Hub, KPN Plantation, Plantation Technology Division)
- **Audiens**: Analis utama (GIS HO / Survey Officer), Tim Analis, dan manajemen penerima laporan resmi (EM, GEM, Region Head, Division Head).
- **Nuansa**: **Modern Executive Light**. Kanvas terang berlapis lembut (`#F8FAFC`), kartu putih tegas dengan bayangan mikro, sidebar navigasi kontras tinggi Deep Slate (`#0F172A`), aksen fungsional Emerald-Teal (`#0F766E`) dan Crimson KPN (`#B91C1C`), serta dokumen cetak PDF resmi A4/Landscape yang tetap formal.

## Palet Warna

### A. Tampilan Web (Modern Executive Light)
- **Background kanvas utama**: `#F8FAFC`
- **Surface kartu / panel / modal**: `#FFFFFF` (dengan shadow mikro `--shadow-xs` / `--shadow-sm`)
- **Surface sekunder (segmented control, subcard, table header)**: `#F1F5F9`
- **Sidebar & Mobile Topbar**: Deep Slate `#0F172A` (teks `#E2E8F0`, label muted `#94A3B8`, indikator aktif Emerald-Teal `#14B8A6` dengan latar lembut `rgba(20, 184, 166, 0.16)`)
- **Border / Divider**: `#E2E8F0` (`--border`) dan `#CBD5E1` (`--border-strong`)
- **Teks utama**: `#0F172A` (kontras tinggi terhadap `#FFFFFF`)
- **Teks sekunder**: `#475569` (lolos kontras WCAG AA)
- **Aksen primer & interaktif**: `#0F172A` (CTA primer) dan `#0F766E` / `#115E59` (Emerald-Teal untuk fokus, Executive Insight Card, badge AI, dan progres normal)
- **Warna semantik status**:
  - Sukses / Patuh / Online: `#047857` (latar `#ECFDF5`)
  - Peringatan / Hold / Mendekati Batas: `#B45309` (latar `#FFFBEB`)
  - Kritis / Pelanggaran / Offline / Cancel: `#B91C1C` (latar `#FEF2F2`)

### B. Tampilan Cetak PDF Resmi (`@media print` Locked)
- **Header Tabel Laporan Harian / Mingguan / Bulanan**: Merah tua korporat **`#B91C1C`** dengan teks putih `#FFFFFF`.
- **Header Lampiran Per Detection ID (`Fire Patrol Report` / `Security Patrol Report`)**: Navy **`#1E3A5F`** dengan teks putih `#FFFFFF`, serta pita status hijau `#10B981` atau merah `#B91C1C`.
- **Kertas cetak**: `#FFFFFF` murni tanpa bayangan, garis tabel `#D1D5DB`, sticky header dan tooltip disembunyikan saat cetak.

## Tipografi

- **Font UI & Judul**: `Plus Jakarta Sans` (`400, 500, 600, 700`) dengan fallback `Inter, system-ui, -apple-system, sans-serif`.
- **Angka KPI, Telemetri & Kode Teknis**: `JetBrains Mono` (`400, 500, 600`) dengan `font-variant-numeric: tabular-nums` pada angka KPI, tabel angka, waktu WIB, baterai, ALT, jarak, koordinat, `Station ID`, dan kode error DJI.
- **Skala Minimum**: `12px` untuk seluruh label UI, header tabel, dan label SVG (`11px` terbatas pada status pill/metadata mikro).

## Dials (`ui-ux-pro-max`)

- **DENSITY**: 8 (padat-terukur untuk dashboard operasional dan tabel data).
- **MOTION**: 3 (tenang dan fungsional: transisi hover/fokus 120ms-160ms, menghormati `prefers-reduced-motion`).
- **VARIANCE**: 5 (hierarki jelas: 6 KPI card berikon, asymmetric 2:1 grafik/radar, Executive Insight Card).
- **RADIUS**: `10px` untuk panel/kartu, `7px` untuk input/tombol/subcard, `999px` untuk status pill.

## Aturan Penataan Komponen

1. Tanpa emoji dekoratif sebagai ikon (gunakan SVG vektor stroke seragam) dan tanpa karakter em dash pada teks UI.
2. Tanpa eyebrow pill di atas judul `<h1>`.
3. Kartu KPI berdiri sendiri (`.kpi-grid`), tidak dibungkus lagi dalam panel besar luar.
4. Sticky header filter bar tetap terbaca saat menggulir tabel panjang dan memiliki offset aman di mobile.
5. Grafik SVG mendukung tooltip hover interaktif dan fokus keyboard (`tabindex="0"`).
6. Seluruh kontrol wajib berfungsi nyata dan responsif hingga lebar `360px` dengan area sentuh memadai.

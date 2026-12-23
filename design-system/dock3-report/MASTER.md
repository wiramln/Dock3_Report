# Design System Master: Dock3_Report

Sumber tunggal arah visual untuk **Dock3_Report** (diselaraskan dari generator `ui-ux-pro-max` dengan keputusan **Modern Executive Light** untuk KPN Plantation, Plantation Technology Division).

## 1. Visual Direction & Layout Architecture

- **Mode**: Modern Executive Light (kanvas abu lembut `#F8FAFC`, kartu putih `#FFFFFF`, sidebar kontras tinggi Deep Slate `#0F172A`).
- **Density Dial**: `8` (padat-terukur untuk operasional analitik dan tabel telemetri).
- **Motion Dial**: `3` (tenang dan fungsional, transisi hover/fokus 120ms-160ms, patuh `prefers-reduced-motion`).
- **Variance Dial**: `5` (seimbang: 6 kartu KPI individual + asymmetric 2:1 chart/radar + executive insight cards).
- **App Shell**:
  - Sidebar kiri tetap (`248px`, ciut `68px`) berwarna Deep Slate `#0F172A` dengan aksen aktif Emerald-Teal `#14B8A6`.
  - Mobile topbar (`<=900px`) Deep Slate `#0F172A` untuk kontinuitas visual.
  - Sticky header filter bar putih bersih (`rgba(255,255,255,0.94)` + `backdrop-filter: blur(8px)`) agar kontrol horizon dan `Tanggal / Region / Dock` tetap mudah dijangkau saat menggulir tabel panjang.

## 2. Color Tokens

### Web Application (Modern Executive Light)
| Token | Value | Usage |
| :--- | :--- | :--- |
| `--bg` | `#F8FAFC` | Kanvas utama berlapis lembut |
| `--surface` | `#FFFFFF` | Panel, KPI cards, modal, executive insight card |
| `--surface-subtle` | `#F1F5F9` | Segmented control track, sub-surface, header tabel halus |
| `--sidebar-bg` | `#0F172A` | Sidebar dan mobile topbar kontras tinggi |
| `--sidebar-surface` | `#1E293B` | Hover/surface sekunder pada sidebar |
| `--sidebar-active-accent` | `#14B8A6` | Garis indikator aktif navigasi |
| `--border` | `#E2E8F0` | Hairline border antar permukaan |
| `--border-strong` | `#CBD5E1` | Border input dan hover kontrol |
| `--text` | `#0F172A` | Judul dan teks utama (kontras WCAG AAA) |
| `--text-muted` | `#475569` | Label dan metadata sekunder (kontras WCAG AA) |
| `--primary` | `#0F172A` | Tombol aksi primer |
| `--accent` | `#0F766E` | Aksen Emerald-Teal (fokus, AI insight, progres normal) |
| `--accent-soft` | `#F0FDFA` | Latar lembut badge AI/fokus |
| `--ok-text` / `--ok-bg` | `#047857` / `#ECFDF5` | Status Patuh / Online / Selesai |
| `--warn-text` / `--warn-bg` | `#B45309` / `#FFFBEB` | Status Hold / Peringatan / Mendekati batas |
| `--err-text` / `--err-bg` | `#B91C1C` / `#FEF2F2` | Status Pelanggaran / Kritis / Offline / Cancel |

### Print PDF Resmi KPN Plantation (`@media print` Locked)
- **Header Tabel Laporan Harian / Mingguan / Bulanan**: Corporate Crimson **`#B91C1C`**, teks `#FFFFFF`.
- **Header Lampiran `Fire Patrol Report` / `Security Patrol Report`**: Navy **`#1E3A5F`**, teks `#FFFFFF`.
- **Pita Status Temuan**: Hijau `#10B981` (security/normal) atau Merah `#B91C1C` (fire/hotspot).
- **Kertas Cetak**: `#FFFFFF` murni tanpa bayangan, tanpa header sticky, dan tanpa tooltip interaktif.

## 3. Typography

- **UI & Headings**: `Plus Jakarta Sans`, fallback `Inter, system-ui, -apple-system, sans-serif`.
- **Telemetry, KPI & Codes**: `JetBrains Mono`, fallback `ui-monospace, SFMono-Regular, Menlo, monospace` dengan `font-variant-numeric: tabular-nums`.
- **Hierarchy**:
  - `h1` Page Title: `22px`, weight `700`, tracking `-0.025em`.
  - KPI Value: `24px`, `JetBrains Mono`, weight `600`, tracking `-0.02em`.
  - Section Heading (`h2`): `15px-16px`, weight `600`.
  - Body / Table: `13px-14px`, minimum label `12px` (metadata badge `11px` khusus status pill/caption).

## 4. Elevation, Spacing & Radius

- **Spacing Scale (Density 8)**: `4px / 8px / 12px / 16px / 20px / 24px / 28px`.
- **Radius**: `10px` (`--radius`) untuk panel/KPI/AI card, `7px` (`--radius-sm`) untuk tombol/input/subcard, `999px` untuk status pill.
- **Shadows**:
  - `--shadow-xs`: `0 1px 2px rgba(15, 23, 42, 0.04)`
  - `--shadow-sm`: `0 1px 3px rgba(15, 23, 42, 0.06), 0 1px 2px rgba(15, 23, 42, 0.04)`
  - `--shadow-md`: `0 8px 24px rgba(15, 23, 42, 0.08)`

## 5. Key Component Rules

1. **6 KPI Cards (`.kpi-grid`)**: Kartu individual (bukan nested box) dengan ikon SVG vektor 34x34, status pill, angka `JetBrains Mono`, sub-caption, dan mini progress bar `.kpi-meter`.
2. **Executive Insight Card (`.ai-box`)**: Kartu putih dengan border kiri Emerald-Teal `4px`, `.ai-engine-badge` berikon SVG, serta dua `.ai-subcard` (Temuan Utama vs Rencana Tindak Lanjut Kami).
3. **Interactive SVG Charts**: Corner halus (`rx="2"`), hover highlight, keyboard focusable (`tabindex="0"`), dan floating `.chart-tooltip` Deep Slate `#0F172A`.
4. **Checklist Kualitas (Pre-Delivery)**:
   - Tanpa emoji sebagai ikon (gunakan SVG vektor stroke seragam).
   - Tanpa karakter em dash.
   - `cursor: pointer` pada seluruh tombol dan elemen interaktif.
   - Fokus keyboard jelas (`outline: 2px solid #0f766e`).
   - Patuh `prefers-reduced-motion: reduce`.
   - Responsif hingga lebar `360px` tanpa horizontal overflow pada body.

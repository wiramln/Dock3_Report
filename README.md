# Dock3_Report

Sistem analitik, kepatuhan, pemantauan kesehatan armada, dan pelaporan resmi **DJI Dock 3 & Matrice 4TD** untuk **KPN Plantation (Plantation Technology Division)**.

- **Supabase Project**: `jwrsdcsfvdrwklsbtzeq` (`https://jwrsdcsfvdrwklsbtzeq.supabase.co`)
- **FlightHub 2 Scope**: Public Cloud, skenario **Inspection / Patrol** (tanpa DFR / dispatch / takeover)
- **Arah Visual**: [DESIGN.md](./DESIGN.md) (UI web putih bersih; cetak PDF header merah tua `#B91C1C` & navy `#1E3A5F`)

## Aturan Bisnis Utama

- **Kode Terbang Otomatis**: `SC` = Security Patrol, `FP` = Fire Patrol, selain itu = Ad-Hoc.
- **Target FDR & Batas Minimum**: Garis batas **min. 3 penerbangan/hari** pada grafik. Pada FDR `Normal`, target 3/hari boleh dipenuhi oleh `SC` dan/atau `Ad-Hoc` (`Selesai`/`RTH`). Pada `Siaga 3/2/1`, kuota `FP` (3/5/12) wajib dipenuhi misi `FP`.
- **Evaluasi Kepatuhan Ganda**: (1) Status baku IK Rev 03 (`Patuh`, `Kurang - alasan sah`, `Kurang - proses alasan`, `Pelanggaran`) dan (2) Skor Evaluasi `0-100%`.
- **Analisis AI Hybrid**: Edge Function `ai-analyze` mendukung `GEMINI_API_KEY` atau `OPENAI_API_KEY` di server secrets, dengan *fallback* rule-based deterministik.

## Menjalankan Aplikasi Web Lokal

```bash
python3 -m http.server 8080
```

Buka `http://localhost:8080`. Sebelum migrasi SQL dijalankan dan user login dibuat, aplikasi otomatis menampilkan **Mode Preview (Data Ilustratif)** agar seluruh halaman, grafik, peta 11 km, dan cetak PDF dapat langsung diuji.

## Menyiapkan Backend Supabase & FlightHub 2

1. **Jalankan SQL Migrations**: ikuti urutan di [supabase/migrations/README.md](./supabase/migrations/README.md).
2. **Deploy Edge Functions** (via Supabase CLI di komputer lokal):
   ```bash
   supabase link --project-ref jwrsdcsfvdrwklsbtzeq
   supabase secrets set FH2_USER_TOKEN=<token> FH2_ORG_TOKEN=<org_token> MQTT_INGEST_SECRET=<secret> GEMINI_API_KEY=<opsional>
   supabase functions deploy fh2-sync fh2-webhook mqtt-ingest ai-analyze
   ```
3. **Uji Koneksi OpenAPI V2.0 Lokal (Dry Run)**:
   ```bash
   FH2_USER_TOKEN=<token> node scripts/sync-fh2.mjs --dry-run
   ```
4. **Jalankan MQTT Relay Bridge** (opsional, untuk telemetri real-time): salin `mqtt-bridge/.env.example` ke `.env`, lalu `docker build -t dock3-mqtt-bridge ./mqtt-bridge` atau `npm start`.
5. **Verifikasi Endpoint**: seluruh path FlightHub 2 Public Cloud OpenAPI V2.0 perlu diverifikasi akhir di `https://s.apifox.cn/5113ab93-b1c2-4f3c-bc06-c3656c5352fb`.

## Pengujian Otomatis

```bash
node --test tests/rules.test.mjs
```

# Migrasi SQL Supabase (Dock3_Report)

Jalankan file berikut secara berurutan di **Supabase Dashboard -> SQL Editor**:

1. `202612210001_dock3_schema.sql` (tabel utama, trigger audit log, fungsi klasifikasi `SC`/`FP`/`Ad-Hoc`, trigger `handle_new_user`)
2. `202612210002_views_and_rls.sql` (view kepatuhan harian & skor 0-100%, proyeksi maintenance, dan policy RLS untuk peran `ADMIN_ANALIS` dan `TIM_ANALIS`)

## Menjadikan Akun Pertama Sebagai `ADMIN_ANALIS`

Setelah mendaftar/membuat user pertama di **Authentication -> Users**, jalankan:

```sql
update public.user_profiles
set role = 'ADMIN_ANALIS'
where email = 'email-admin-anda@domain.com';
```

## Storage Bucket (FlightHub Sync S3)

Buat bucket privat bernama `dock3-sync` di **Supabase Dashboard -> Storage**, lalu aktifkan **S3 Connection** di **Project Settings -> Storage** untuk dihubungkan ke *FlightHub 2 -> Organization Settings -> FlightHub Sync -> File Synchronization*.
Biarkan opsi *Auto Delete DJI FlightHub Source File* dalam posisi **OFF**.

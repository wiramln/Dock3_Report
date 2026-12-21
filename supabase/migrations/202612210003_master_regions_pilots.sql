-- Migration 0003: Official Region mapping, PT, Kebun, FH2 Station IDs, and Pilot Roster for 10 DJI Dock 3 units.
-- Also marks non-Dock 3 project (M400_THIP) as INACTIVE so it is hidden from Dock 3 reports.

alter table public.docks
  add column if not exists pilot_nik text,
  add column if not exists pilot_employment_type text check (pilot_employment_type in ('Karyawan', 'Staff')),
  add column if not exists pilot_status_label text,
  add column if not exists pilot_remark text;

-- Hide non-Dock 3 project
update public.docks
set operational_status = 'INACTIVE',
    updated_at = now()
where fh2_project_name = 'M400_THIP';

-- Update official metadata for all 10 DJI Dock 3 units (matched by fh2_project_name / fh2_project_uuid).
with roster (
  fh2_project_name, site_code, pt_name, estate_name, region,
  active_pilot_name, pilot_nik, pilot_employment_type, pilot_status_label, pilot_remark, pilot_doubles_as_assistant
) as (
  values
    ('D3-JJP2-1-Mess',   'JJP2', 'PT. JJP',      'JJP2',  'Region 1 Non-THIP Sumatera', 'Juannito Nugraha',      '03225060289', 'Karyawan', 'Fokus sebagai Pilot DJI Dock 3', 'Sudah ditunjuk oleh GEM', false),
    ('D3-THP20-1-Kantor','AGT',  'PT. THIP',     'MAH',   'Region 2 THIP Sumatera',     'Muhamad Khairul Nizam', '03222090670', 'Karyawan', 'Fokus sebagai Pilot DJI Dock 3', 'Sudah ditunjuk oleh GEM', false),
    ('D3-THP6-1-Kantor', 'SUN',  'PT. THIP',     'SUN',   'Region 1 THIP Sumatera',     'Fitrinsyah',            '03218030121', 'Karyawan', 'Fokus sebagai Pilot DJI Dock 3', 'Sudah ditunjuk oleh GEM', false),
    ('D3-THP2-1-Kantor', 'RAM',  'PT. THIP',     'RAM',   'Region 1 THIP Sumatera',     'Rahmat Dhani Saputra',  '03226120082', 'Karyawan', 'Fokus sebagai Pilot DJI Dock 3', 'Sudah ditunjuk oleh GEM', false),
    ('D3-PTW1-1-Mess',   'PTW1', 'PT. Patiware', 'PTW1',  'Region Kalbar A',            'Ghali Setiyawan',       '03213041030', 'Karyawan', 'Merangkap surveyor GIS',         'Sudah ditunjuk oleh GEM', false),
    ('D3-PNP2-1-PKS',    'PNP2', 'PT. PANPL',    'PNP2',  'Region Kalbar A',            'Tino Kristino',         '03214011256', 'Karyawan', 'Merangkap Admin GIS',            'Sudah ditunjuk oleh GEM', false),
    ('D3-GAN1-1-Kantor', 'GAN1', 'PT. GAN',      'GAN1',  'Region Kalbar B',            'RIEFELDO ADIDARMA',     '03226050524', 'Karyawan', 'Fokus sebagai Pilot DJI Dock 3', 'Sudah ditunjuk oleh GEM', false),
    ('D3-TSB1-1-Kantor', 'TSB1', 'PT. TSB',      'TSB1',  'Region Kalbar B',            'Alias',                 '03106100002', 'Staff',    'Asisten GIS',                    'Sudah ditunjuk oleh HP',  true),
    ('D3-WKN1-1-Kantor', 'WKN1', 'PT. WKN',      'WKN1',  'Region Kalbar A',            'Marlon Sitorus',        '03111070001', 'Staff',    'Asisten GIS',                    'Sementara ditunjuk oleh GEM, sampai proses rekrut pilot DJI Dock 3 selesai', true),
    ('D3-GAN3-1-Mess',   'GAN3', 'PT. GAN',      'GAN 3', 'Region Kalbar B',            'Reno Triono',           '03126010032', 'Staff',    'Asisten GIS',                    'Sementara ditunjuk oleh GEM, sampai proses rekrut pilot DJI Dock 3 selesai', true)
)
update public.docks d
set
  site_code = r.site_code,
  station_id = d.fh2_project_name,
  pt_name = r.pt_name,
  estate_name = r.estate_name,
  region = r.region,
  active_pilot_name = r.active_pilot_name,
  pilot_nik = r.pilot_nik,
  pilot_employment_type = r.pilot_employment_type,
  pilot_status_label = r.pilot_status_label,
  pilot_remark = r.pilot_remark,
  pilot_doubles_as_assistant = r.pilot_doubles_as_assistant,
  updated_at = now()
from roster r
where d.fh2_project_name = r.fh2_project_name;

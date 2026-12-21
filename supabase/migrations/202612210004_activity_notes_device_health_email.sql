-- Dock3_Report Migration 0004:
-- 1) Activity notes & inline reason columns (replacing "Status IK" label with "Catatan Kegiatan" + "Alasan / Keterangan")
-- 2) Device Maintenance fields (projected date, battery cycle note, dock/drone active days)
-- 3) Device active/inactive warning status & notes for Dock, Drone, and Relay (O4)
-- 4) AirData MQTT reference fields (no tokens or passwords stored here)
-- 5) Region Heads email directory for filtered weekly Region Head email reports

alter table public.docks
  add column if not exists dock_activated_at date,
  add column if not exists drone_activated_at date,
  add column if not exists dock_active_days integer,
  add column if not exists drone_active_days integer,
  add column if not exists battery_sn text,
  add column if not exists battery_cycle_note text,
  add column if not exists device_maintenance_next_date date,
  add column if not exists device_maintenance_note text,
  add column if not exists dock_active_status text not null default 'AKTIF',
  add column if not exists dock_active_note text,
  add column if not exists drone_active_status text not null default 'AKTIF',
  add column if not exists drone_active_note text,
  add column if not exists relay_present boolean not null default true,
  add column if not exists relay_active_status text not null default 'AKTIF',
  add column if not exists relay_active_note text,
  add column if not exists airdata_pilot_label text,
  add column if not exists airdata_sync_enabled boolean not null default false;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'docks_dock_active_status_check'
  ) then
    alter table public.docks
      add constraint docks_dock_active_status_check
      check (dock_active_status in ('AKTIF', 'TIDAK_AKTIF', 'MAINTENANCE'));
  end if;

  if not exists (
    select 1 from pg_constraint where conname = 'docks_drone_active_status_check'
  ) then
    alter table public.docks
      add constraint docks_drone_active_status_check
      check (drone_active_status in ('AKTIF', 'TIDAK_AKTIF', 'MAINTENANCE'));
  end if;

  if not exists (
    select 1 from pg_constraint where conname = 'docks_relay_active_status_check'
  ) then
    alter table public.docks
      add constraint docks_relay_active_status_check
      check (relay_active_status in ('AKTIF', 'TIDAK_AKTIF', 'TIDAK_TERPASANG'));
  end if;
end $$;

alter table public.daily_analyst_inputs
  add column if not exists activity_note text,
  add column if not exists activity_reason text;

-- Region Heads directory for filtered weekly email reports.
create table if not exists public.region_heads (
  id uuid primary key default gen_random_uuid(),
  region text not null unique,
  head_name text not null default '',
  head_email text not null default '',
  cc_emails text not null default '',
  updated_at timestamptz not null default now()
);

insert into public.region_heads (region, head_name, head_email, cc_emails) values
  ('Region 1 THIP Sumatera', '', '', ''),
  ('Region 2 THIP Sumatera', '', '', ''),
  ('Region 1 Non-THIP Sumatera', '', '', ''),
  ('Region Kalbar A', '', '', ''),
  ('Region Kalbar B', '', '', '')
on conflict (region) do nothing;

alter table public.region_heads enable row level security;

drop policy if exists "region_heads_read_team" on public.region_heads;
create policy "region_heads_read_team" on public.region_heads
  for select using (public.current_user_role() in ('ADMIN_ANALIS', 'TIM_ANALIS'));

drop policy if exists "region_heads_admin_write" on public.region_heads;
create policy "region_heads_admin_write" on public.region_heads
  for all using (public.current_user_role() = 'ADMIN_ANALIS')
  with check (public.current_user_role() = 'ADMIN_ANALIS');

-- Allow team analysts to update ai_analysis_reports cache on regenerate when needed.
drop policy if exists "ai_reports_update_team" on public.ai_analysis_reports;
create policy "ai_reports_update_team" on public.ai_analysis_reports
  for update using (public.current_user_role() in ('ADMIN_ANALIS', 'TIM_ANALIS'))
  with check (public.current_user_role() in ('ADMIN_ANALIS', 'TIM_ANALIS'));

drop trigger if exists trg_audit_region_heads on public.region_heads;
create trigger trg_audit_region_heads after insert or update or delete on public.region_heads
  for each row execute function public.write_audit_log();

-- Update v_daily_unit_compliance to expose activity_note and activity_reason.
drop view if exists public.v_daily_unit_compliance;
create or replace view public.v_daily_unit_compliance as
with day_keys as (
  select dock_id, mission_date as report_date from public.flight_missions
  union
  select dock_id, report_date from public.daily_analyst_inputs
),
mission_agg as (
  select
    dock_id,
    mission_date as report_date,
    count(*) filter (where status <> 'Suspend') as total_active_missions,
    count(*) filter (where status <> 'Suspend' and fungsi = 'SECURITY_PATROL') as sc_total,
    count(*) filter (where status <> 'Suspend' and fungsi = 'FIRE_PATROL') as fp_total,
    count(*) filter (where status <> 'Suspend' and fungsi = 'AD_HOC') as adhoc_total,
    count(*) filter (where status = 'Selesai') as done_count,
    count(*) filter (where status = 'RTH') as rth_count,
    count(*) filter (where status = 'Hold') as hold_count,
    count(*) filter (where status = 'Cancel') as cancel_count,
    count(*) filter (where status in ('Selesai', 'RTH') and fungsi = 'FIRE_PATROL') as fp_flown,
    count(*) filter (where status in ('Selesai', 'RTH') and fungsi = 'SECURITY_PATROL') as sc_flown,
    count(*) filter (where status in ('Selesai', 'RTH') and fungsi = 'AD_HOC') as adhoc_flown,
    count(*) filter (where battery_violation = true) as battery_violations,
    coalesce(sum(duration_min) filter (where status in ('Selesai', 'RTH')), 0) as total_duration_min,
    coalesce(sum(distance_km) filter (where status in ('Selesai', 'RTH')), 0) as total_distance_km
  from public.flight_missions
  group by dock_id, mission_date
),
ai_agg as (
  select
    dock_id,
    (detected_at at time zone 'Asia/Jakarta')::date as report_date,
    count(*) filter (where object_type = 'HOTSPOT') as ai_hotspot,
    count(*) filter (where object_type = 'VEHICLE') as ai_vehicle,
    count(*) filter (where object_type = 'BOAT') as ai_boat,
    count(*) filter (where object_type = 'HUMAN') as ai_human,
    count(*) as ai_total
  from public.ai_detections
  group by dock_id, (detected_at at time zone 'Asia/Jakarta')::date
),
combined as (
  select
    dk.dock_id,
    d.site_code,
    d.fh2_project_name,
    d.station_id,
    d.pt_name,
    d.region,
    d.operational_status,
    dk.report_date,
    coalesce(inp.fdr_level, 'NORMAL') as fdr_level,
    coalesce(inp.fdr_source, 'MANUAL_TIM') as fdr_source,
    case coalesce(inp.fdr_level, 'NORMAL')
      when 'SIAGA_1' then 12
      when 'SIAGA_2' then 5
      when 'SIAGA_3' then 3
      else 0
    end as target_fp,
    case coalesce(inp.fdr_level, 'NORMAL')
      when 'SIAGA_1' then 12
      when 'SIAGA_2' then 5
      when 'SIAGA_3' then 3
      else 3
    end as target_total,
    coalesce(ma.total_active_missions, 0) as total_active_missions,
    coalesce(ma.sc_total, 0) as sc_total,
    coalesce(ma.fp_total, 0) as fp_total,
    coalesce(ma.adhoc_total, 0) as adhoc_total,
    coalesce(ma.done_count, 0) as done_count,
    coalesce(ma.rth_count, 0) as rth_count,
    coalesce(ma.hold_count, 0) as hold_count,
    coalesce(ma.cancel_count, 0) as cancel_count,
    coalesce(ma.fp_flown, 0) as fp_flown,
    coalesce(ma.sc_flown, 0) as sc_flown,
    coalesce(ma.adhoc_flown, 0) as adhoc_flown,
    case
      when coalesce(inp.fdr_level, 'NORMAL') = 'NORMAL'
        then coalesce(ma.fp_flown, 0) + coalesce(ma.sc_flown, 0) + coalesce(ma.adhoc_flown, 0)
      else coalesce(ma.fp_flown, 0)
    end as effective_flown,
    coalesce(ma.battery_violations, 0) as battery_violations,
    coalesce(ma.total_duration_min, 0) as total_duration_min,
    coalesce(ma.total_distance_km, 0) as total_distance_km,
    coalesce(aa.ai_hotspot, 0) as ai_hotspot,
    coalesce(aa.ai_vehicle, 0) as ai_vehicle,
    coalesce(aa.ai_boat, 0) as ai_boat,
    coalesce(aa.ai_human, 0) as ai_human,
    coalesce(aa.ai_total, 0) as ai_total,
    coalesce(inp.confirmed_fire_count, 0) as confirmed_fire,
    coalesce(inp.confirmed_vehicle_count, 0) as confirmed_vehicle,
    coalesce(inp.confirmed_boat_count, 0) as confirmed_boat,
    coalesce(inp.confirmed_human_count, 0) as confirmed_human,
    coalesce(inp.reason_status, 'NONE') as reason_status,
    inp.non_compliance_reason_category,
    inp.non_compliance_reason_detail,
    inp.activity_note,
    inp.activity_reason,
    coalesce(inp.checklist_daily_done, false) as checklist_daily_done,
    coalesce(inp.checklist_daily_late, false) as checklist_daily_late,
    inp.checklist_weekly_done,
    coalesce(inp.checklist_weekly_late, false) as checklist_weekly_late,
    coalesce(inp.dock_status_override, d.operational_status) as effective_dock_status,
    inp.remarks
  from day_keys dk
  join public.docks d on d.id = dk.dock_id
  left join mission_agg ma on ma.dock_id = dk.dock_id and ma.report_date = dk.report_date
  left join ai_agg aa on aa.dock_id = dk.dock_id and aa.report_date = dk.report_date
  left join public.daily_analyst_inputs inp on inp.dock_id = dk.dock_id and inp.report_date = dk.report_date
)
select
  c.*,
  greatest(0, c.target_total - c.effective_flown) as deficit_count,
  case
    when c.battery_violations > 0 then 'Pelanggaran'
    when c.reason_status in ('DITOLAK', 'TERLAMBAT') then 'Pelanggaran'
    when c.effective_flown >= c.target_total then 'Patuh'
    when c.reason_status = 'DITERIMA' then 'Kurang - alasan sah'
    else 'Kurang - proses alasan'
  end as ik_compliance_status,
  round((
    least(1.0, c.effective_flown::numeric / greatest(1, c.target_total)) * 35.0
    + case when c.total_active_missions > 0
        then (c.done_count::numeric / c.total_active_missions) * 25.0
        else 0
      end
    + case when c.battery_violations = 0 then 20.0
        else greatest(0, 20.0 - (c.battery_violations * 10.0))
      end
    + case
        when c.effective_dock_status = 'MAINTENANCE' then 20.0
        else (
          case when c.checklist_daily_done and not c.checklist_daily_late then 12.0
               when c.checklist_daily_done then 6.0
               else 0.0 end
          + case when coalesce(c.checklist_weekly_done, true) and not c.checklist_weekly_late then 8.0
                 when coalesce(c.checklist_weekly_done, false) then 4.0
                 else 0.0 end
        )
      end
  )::numeric, 1) as evaluation_score_pct
from combined c;

-- Update v_maintenance_forecast with Device Maintenance notes, active days, and Dock/Drone/Relay status.
drop view if exists public.v_maintenance_forecast;
create or replace view public.v_maintenance_forecast as
select
  d.id as dock_id,
  d.site_code,
  d.fh2_project_name,
  d.pt_name,
  d.region,
  d.operational_status,
  d.total_flight_hours,
  d.total_flight_cycles,
  d.current_battery_cycles,
  d.battery_sn,
  d.battery_cycle_note,
  d.dock_activated_at,
  d.drone_activated_at,
  coalesce(d.dock_active_days, case when d.dock_activated_at is not null then (current_date - d.dock_activated_at) else null end) as dock_active_days,
  coalesce(d.drone_active_days, case when d.drone_activated_at is not null then (current_date - d.drone_activated_at) else null end) as drone_active_days,
  d.device_maintenance_next_date,
  d.device_maintenance_note,
  d.dock_active_status,
  d.dock_active_note,
  d.drone_active_status,
  d.drone_active_note,
  d.relay_present,
  d.relay_active_status,
  d.relay_active_note,
  d.airdata_pilot_label,
  d.airdata_sync_enabled,
  greatest(0, 500 - d.total_flight_hours) as hours_to_basic_500,
  greatest(0, 1000 - d.total_flight_cycles) as cycles_to_advanced_1000,
  greatest(0, 400 - d.current_battery_cycles) as cycles_to_battery_400,
  d.last_basic_maintenance_at,
  d.last_advanced_maintenance_at,
  d.last_battery_replaced_at,
  case
    when d.dock_active_status = 'TIDAK_AKTIF'
      or d.drone_active_status = 'TIDAK_AKTIF'
      or d.relay_active_status = 'TIDAK_AKTIF'
      or d.current_battery_cycles >= 380
      or d.total_flight_hours >= 480
      or d.total_flight_cycles >= 950 then 'CRITICAL'
    when d.current_battery_cycles >= 340
      or d.total_flight_hours >= 420
      or d.total_flight_cycles >= 850
      or (d.device_maintenance_next_date is not null and d.device_maintenance_next_date <= current_date + 14) then 'WARNING'
    else 'OK'
  end as maintenance_alert_level
from public.docks d
where d.operational_status <> 'INACTIVE';

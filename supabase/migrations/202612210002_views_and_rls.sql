-- Dock3_Report Analytical Views & Row Level Security (RLS)

-- Daily per-unit compliance evaluation (IK Rev 03 status + 0-100% score).
-- Updated KPN policy: on FDR NORMAL, min. 3 flights/day may be satisfied by SC and/or Ad-Hoc (Selesai or RTH).
-- On SIAGA_3 (3), SIAGA_2 (5), SIAGA_1 (12), required FP quota must be satisfied by FP missions only.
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

-- Maintenance forecast view against IK Rev 03 thresholds (Battery 400 cycle, Basic 500h, Advanced 1000 cycles).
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
  greatest(0, 500 - d.total_flight_hours) as hours_to_basic_500,
  greatest(0, 1000 - d.total_flight_cycles) as cycles_to_advanced_1000,
  greatest(0, 400 - d.current_battery_cycles) as cycles_to_battery_400,
  d.last_basic_maintenance_at,
  d.last_advanced_maintenance_at,
  d.last_battery_replaced_at,
  case
    when d.current_battery_cycles >= 380 or d.total_flight_hours >= 480 or d.total_flight_cycles >= 950 then 'CRITICAL'
    when d.current_battery_cycles >= 340 or d.total_flight_hours >= 420 or d.total_flight_cycles >= 850 then 'WARNING'
    else 'OK'
  end as maintenance_alert_level
from public.docks d;

-- Enable Row Level Security on every table.
alter table public.user_profiles enable row level security;
alter table public.docks enable row level security;
alter table public.flight_routes enable row level security;
alter table public.flight_missions enable row level security;
alter table public.daily_analyst_inputs enable row level security;
alter table public.ai_detections enable row level security;
alter table public.telemetry_samples enable row level security;
alter table public.maintenance_status_logs enable row level security;
alter table public.incidents_error_events enable row level security;
alter table public.s3_synced_files enable row level security;
alter table public.fh2_sync_runs enable row level security;
alter table public.ai_analysis_reports enable row level security;
alter table public.audit_logs enable row level security;

-- Read access for active authenticated analysts (both ADMIN_ANALIS and TIM_ANALIS).
create policy "profiles_select_self_or_admin" on public.user_profiles
  for select using (id = auth.uid() or public.current_user_role() = 'ADMIN_ANALIS');

create policy "profiles_admin_manage" on public.user_profiles
  for all using (public.current_user_role() = 'ADMIN_ANALIS')
  with check (public.current_user_role() = 'ADMIN_ANALIS');

create policy "docks_read_team" on public.docks
  for select using (public.current_user_role() in ('ADMIN_ANALIS', 'TIM_ANALIS'));
create policy "docks_admin_write" on public.docks
  for all using (public.current_user_role() = 'ADMIN_ANALIS')
  with check (public.current_user_role() = 'ADMIN_ANALIS');

create policy "routes_read_team" on public.flight_routes
  for select using (public.current_user_role() in ('ADMIN_ANALIS', 'TIM_ANALIS'));
create policy "routes_admin_write" on public.flight_routes
  for all using (public.current_user_role() = 'ADMIN_ANALIS')
  with check (public.current_user_role() = 'ADMIN_ANALIS');

create policy "missions_read_team" on public.flight_missions
  for select using (public.current_user_role() in ('ADMIN_ANALIS', 'TIM_ANALIS'));
create policy "missions_write_team" on public.flight_missions
  for insert with check (public.current_user_role() in ('ADMIN_ANALIS', 'TIM_ANALIS'));
create policy "missions_update_team" on public.flight_missions
  for update using (public.current_user_role() in ('ADMIN_ANALIS', 'TIM_ANALIS'))
  with check (public.current_user_role() in ('ADMIN_ANALIS', 'TIM_ANALIS'));

create policy "daily_inputs_read_team" on public.daily_analyst_inputs
  for select using (public.current_user_role() in ('ADMIN_ANALIS', 'TIM_ANALIS'));
create policy "daily_inputs_write_team" on public.daily_analyst_inputs
  for all using (public.current_user_role() in ('ADMIN_ANALIS', 'TIM_ANALIS'))
  with check (public.current_user_role() in ('ADMIN_ANALIS', 'TIM_ANALIS'));

create policy "detections_read_team" on public.ai_detections
  for select using (public.current_user_role() in ('ADMIN_ANALIS', 'TIM_ANALIS'));
create policy "detections_update_team" on public.ai_detections
  for update using (public.current_user_role() in ('ADMIN_ANALIS', 'TIM_ANALIS'))
  with check (public.current_user_role() in ('ADMIN_ANALIS', 'TIM_ANALIS'));

create policy "telemetry_read_team" on public.telemetry_samples
  for select using (public.current_user_role() in ('ADMIN_ANALIS', 'TIM_ANALIS'));

create policy "maintenance_read_team" on public.maintenance_status_logs
  for select using (public.current_user_role() in ('ADMIN_ANALIS', 'TIM_ANALIS'));
create policy "maintenance_write_team" on public.maintenance_status_logs
  for all using (public.current_user_role() in ('ADMIN_ANALIS', 'TIM_ANALIS'))
  with check (public.current_user_role() in ('ADMIN_ANALIS', 'TIM_ANALIS'));

create policy "incidents_read_team" on public.incidents_error_events
  for select using (public.current_user_role() in ('ADMIN_ANALIS', 'TIM_ANALIS'));
create policy "incidents_write_team" on public.incidents_error_events
  for all using (public.current_user_role() in ('ADMIN_ANALIS', 'TIM_ANALIS'))
  with check (public.current_user_role() in ('ADMIN_ANALIS', 'TIM_ANALIS'));

create policy "s3_files_read_team" on public.s3_synced_files
  for select using (public.current_user_role() in ('ADMIN_ANALIS', 'TIM_ANALIS'));

create policy "sync_runs_read_admin" on public.fh2_sync_runs
  for select using (public.current_user_role() in ('ADMIN_ANALIS', 'TIM_ANALIS'));

create policy "ai_reports_read_team" on public.ai_analysis_reports
  for select using (public.current_user_role() in ('ADMIN_ANALIS', 'TIM_ANALIS'));
create policy "ai_reports_write_team" on public.ai_analysis_reports
  for insert with check (public.current_user_role() in ('ADMIN_ANALIS', 'TIM_ANALIS'));

-- Audit log is append-only (no update/delete policies).
create policy "audit_logs_read_admin" on public.audit_logs
  for select using (public.current_user_role() = 'ADMIN_ANALIS');

-- Dock3_Report Core Schema (DJI FlightHub 2 Public Cloud + IK Rev 03)
-- Scenario: Inspection / Patrol only (no DFR dispatch/control tables).

create extension if not exists pgcrypto;

-- User profiles linked to Supabase Auth (2 roles: ADMIN_ANALIS, TIM_ANALIS).
create table if not exists public.user_profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  full_name text not null,
  role text not null default 'TIM_ANALIS' check (role in ('ADMIN_ANALIS', 'TIM_ANALIS')),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Master DJI Dock 3 units synced automatically from FlightHub 2 OpenAPI V2.0 projects.
-- Metadata columns (site_code, station_id, pt_name, region, roll_call_time, etc.) are maintained by ADMIN_ANALIS.
create table if not exists public.docks (
  id uuid primary key default gen_random_uuid(),
  fh2_project_uuid text not null unique,
  fh2_project_name text not null,
  fh2_org_uuid text,
  dock_sn text unique,
  aircraft_sn text,
  site_code text,
  station_id text,
  pt_name text,
  region text,
  estate_name text,
  timezone text not null default 'Asia/Jakarta',
  roll_call_time time,
  pilot_doubles_as_assistant boolean not null default false,
  active_pilot_name text,
  operational_status text not null default 'ONLINE' check (operational_status in ('ONLINE', 'OFFLINE', 'MAINTENANCE', 'LOCKOUT', 'INACTIVE')),
  firmware_dock text,
  firmware_aircraft text,
  firmware_relay text,
  latitude double precision,
  longitude double precision,
  total_flight_hours numeric(10, 2) not null default 0,
  total_flight_cycles integer not null default 0,
  current_battery_cycles integer not null default 0,
  last_battery_pct numeric(5, 2),
  last_wind_ms numeric(6, 2),
  last_basic_maintenance_at date,
  last_advanced_maintenance_at date,
  last_battery_replaced_at date,
  last_synced_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Locked flight routes (GeoJSON geometry for Leaflet page 2 map rendering).
create table if not exists public.flight_routes (
  id uuid primary key default gen_random_uuid(),
  dock_id uuid not null references public.docks(id) on delete cascade,
  fh2_wayline_id text unique,
  route_code text not null,
  route_name text,
  fungsi text not null check (fungsi in ('FIRE_PATROL', 'SECURITY_PATROL', 'AD_HOC')),
  geometry_geojson jsonb,
  is_locked boolean not null default true,
  updated_at timestamptz not null default now()
);

-- Flight missions pulled from FH2 OpenAPI V2.0 / S3 logs and enriched by analysts when needed.
create table if not exists public.flight_missions (
  id uuid primary key default gen_random_uuid(),
  mission_id text not null unique,
  fh2_task_uuid text,
  dock_id uuid not null references public.docks(id) on delete cascade,
  mission_date date not null,
  start_time time,
  end_time time,
  started_at timestamptz,
  ended_at timestamptz,
  duration_min numeric(8, 2),
  distance_km numeric(8, 2),
  altitude_m numeric(8, 2),
  route_code text,
  fungsi text not null check (fungsi in ('FIRE_PATROL', 'SECURITY_PATROL', 'AD_HOC')),
  fungsi_manual_override boolean not null default false,
  status text not null check (status in ('Selesai', 'RTH', 'Hold', 'Suspend', 'Cancel')),
  takeoff_battery_pct numeric(5, 2),
  landing_battery_pct numeric(5, 2),
  max_wind_ms numeric(6, 2),
  battery_violation boolean generated always as (takeoff_battery_pct is not null and takeoff_battery_pct < 94) stored,
  email_sent_at timestamptz,
  pilot_name text,
  remarks text,
  source text not null default 'FH2_API' check (source in ('FH2_API', 'FH2_S3', 'MANUAL_ANALIS')),
  raw_payload jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_flight_missions_dock_date on public.flight_missions(dock_id, mission_date);
create index if not exists idx_flight_missions_date on public.flight_missions(mission_date);

-- Daily non-FlightHub data entered by the analyst team.
create table if not exists public.daily_analyst_inputs (
  id uuid primary key default gen_random_uuid(),
  dock_id uuid not null references public.docks(id) on delete cascade,
  report_date date not null,
  fdr_level text not null default 'NORMAL' check (fdr_level in ('NORMAL', 'SIAGA_3', 'SIAGA_2', 'SIAGA_1')),
  fdr_source text not null default 'MANUAL_TIM' check (fdr_source in ('SAP', 'MANUAL_TIM')),
  fdr_reported_by text,
  schedule_submitted_at timestamptz,
  confirmed_fire_count integer not null default 0 check (confirmed_fire_count >= 0),
  confirmed_vehicle_count integer not null default 0 check (confirmed_vehicle_count >= 0),
  confirmed_boat_count integer not null default 0 check (confirmed_boat_count >= 0),
  confirmed_human_count integer not null default 0 check (confirmed_human_count >= 0),
  non_compliance_reason_category text check (non_compliance_reason_category in (
    'Cuaca',
    'Dock/drone rusak atau offline',
    'Starlink putus',
    'Maintenance',
    'Ruang udara tidak aman',
    'Instruksi EM/GEM',
    'Lainnya'
  )),
  non_compliance_reason_detail text,
  reason_submitted_at timestamptz,
  reason_status text not null default 'NONE' check (reason_status in ('NONE', 'PENDING', 'DITERIMA', 'DITOLAK', 'TERLAMBAT')),
  checklist_daily_done boolean not null default false,
  checklist_daily_late boolean not null default false,
  checklist_weekly_done boolean,
  checklist_weekly_late boolean not null default false,
  dock_status_override text check (dock_status_override in ('ONLINE', 'OFFLINE', 'MAINTENANCE', 'LOCKOUT', 'INACTIVE')),
  remarks text,
  updated_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (dock_id, report_date)
);

-- AI detections from FH2 EventAPI (ai_alert_record) or OpenAPI V2.0.
create table if not exists public.ai_detections (
  id uuid primary key default gen_random_uuid(),
  detection_id text not null unique,
  fh2_event_id text unique,
  dock_id uuid not null references public.docks(id) on delete cascade,
  mission_id text references public.flight_missions(mission_id) on delete set null,
  detected_at timestamptz not null,
  patrol_type text not null check (patrol_type in ('FIRE_PATROL', 'SECURITY_PATROL')),
  warning_type text,
  trigger_condition text,
  object_type text not null check (object_type in ('HOTSPOT', 'VEHICLE', 'BOAT', 'HUMAN', 'OTHER')),
  max_temp_c numeric(6, 2),
  confidence numeric(5, 2),
  lat double precision,
  lon double precision,
  altitude_m numeric(8, 2),
  tilt_deg numeric(5, 2) default -35,
  speed_ms numeric(6, 2),
  block_code text,
  email_sent_at timestamptz,
  photo_ir_url text,
  photo_vis_url text,
  photo_zoom_ir_url text,
  photo_zoom_vis_url text,
  is_confirmed_case boolean not null default false,
  field_verified_status text check (field_verified_status in ('PENDING', 'TRUE_POSITIVE', 'FALSE_ALARM', 'INTERNAL_STAFF')),
  field_notes text,
  verified_by_name text,
  verified_at timestamptz,
  raw_payload jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_ai_detections_dock_time on public.ai_detections(dock_id, detected_at desc);

-- High-frequency telemetry ingested via MQTT relay bridge or S3 flight logs.
create table if not exists public.telemetry_samples (
  id bigserial primary key,
  dock_id uuid not null references public.docks(id) on delete cascade,
  mission_id text,
  recorded_at timestamptz not null,
  battery_pct numeric(5, 2),
  battery_temp_c numeric(5, 2),
  battery_cycles integer,
  wind_speed_ms numeric(6, 2),
  rainfall_status text,
  rtk_fixed boolean,
  alt_agl_m numeric(8, 2),
  lat double precision,
  lon double precision,
  source text not null default 'MQTT' check (source in ('MQTT', 'S3_LOG', 'OPENAPI_STATE')),
  raw_payload jsonb
);

create index if not exists idx_telemetry_dock_time on public.telemetry_samples(dock_id, recorded_at desc);

-- Tiered maintenance and Dock health status logs (IK Rev 03).
create table if not exists public.maintenance_status_logs (
  id uuid primary key default gen_random_uuid(),
  dock_id uuid not null references public.docks(id) on delete cascade,
  tier text not null check (tier in ('DAILY', 'WEEKLY', 'BASIC_6M', 'ADVANCED_12M', 'BATTERY_400', 'REPAIR', 'POWER_NETWORK')),
  performed_at date not null,
  status text not null default 'SELESAI' check (status in ('DIJADWALKAN', 'BERJALAN', 'SELESAI', 'TUNDA')),
  flight_hours numeric(10, 2),
  battery_cycles integer,
  technician_name text,
  summary text not null,
  spare_parts text,
  downtime_hours numeric(8, 2) not null default 0,
  next_due_date date,
  recorded_by uuid references auth.users(id),
  created_at timestamptz not null default now()
);

-- Incidents, DJI error codes (219xxx, device_exit_return_home), near-miss, and CAPA tracking.
create table if not exists public.incidents_error_events (
  id uuid primary key default gen_random_uuid(),
  fh2_event_id text unique,
  dock_id uuid not null references public.docks(id) on delete cascade,
  mission_id text,
  occurred_at timestamptz not null,
  category text not null check (category in (
    'ERROR_CODE',
    'EXIT_RTH',
    'LOW_BATT_RTH',
    'WEATHER_ABORT',
    'DOCK_OFFLINE',
    'STARLINK_DOWN',
    'POWER_OUTAGE',
    'AIRSPACE_CONFLICT',
    'NEAR_MISS',
    'INCIDENT'
  )),
  dji_error_code text,
  severity text not null default 'MEDIUM' check (severity in ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL')),
  summary text not null,
  root_cause text,
  corrective_action text,
  owner_name text,
  due_date date,
  closed_at timestamptz,
  raw_payload jsonb,
  created_at timestamptz not null default now()
);

-- Files synchronized by FlightHub Sync S3 into Supabase Storage (source auto-delete OFF).
create table if not exists public.s3_synced_files (
  id uuid primary key default gen_random_uuid(),
  fh2_event_id text unique,
  dock_id uuid references public.docks(id) on delete set null,
  file_id text,
  file_type text not null,
  storage_key text not null unique,
  fh2_logical_path text,
  size_bytes bigint,
  synced_at timestamptz not null default now()
);

-- Sync execution logs for OpenAPI pulls and EventAPI webhooks.
create table if not exists public.fh2_sync_runs (
  id uuid primary key default gen_random_uuid(),
  source text not null check (source in ('OPENAPI_SYNC', 'EVENTAPI_WEBHOOK', 'MQTT_INGEST', 'CLI_SYNC')),
  status text not null check (status in ('OK', 'PARTIAL', 'ERROR')),
  records_processed integer not null default 0,
  message text,
  details jsonb,
  started_at timestamptz not null default now(),
  finished_at timestamptz
);

-- Hybrid AI narrative analysis cache (LLM Gemini/OpenAI or deterministic rule-based fallback).
create table if not exists public.ai_analysis_reports (
  id uuid primary key default gen_random_uuid(),
  horizon text not null check (horizon in ('daily', 'weekly', 'monthly', 'bimonthly', 'yearly')),
  dock_id uuid references public.docks(id) on delete cascade,
  period_start date not null,
  period_end date not null,
  engine text not null check (engine in ('LLM_GEMINI', 'LLM_OPENAI', 'RULE_BASED_FALLBACK')),
  what_happened text not null,
  key_findings_json jsonb not null default '[]'::jsonb,
  action_items_json jsonb not null default '[]'::jsonb,
  compliance_note text not null,
  generated_by uuid references auth.users(id),
  generated_at timestamptz not null default now()
);

create index if not exists idx_ai_reports_lookup on public.ai_analysis_reports(horizon, period_start, period_end, dock_id);

-- Append-only audit log (IK Rev 03 anti-tampering).
create table if not exists public.audit_logs (
  id bigserial primary key,
  table_name text not null,
  record_id text not null,
  action text not null check (action in ('INSERT', 'UPDATE', 'DELETE')),
  old_data jsonb,
  new_data jsonb,
  actor_id uuid,
  reason text,
  created_at timestamptz not null default now()
);

-- Helper: classify route/mission code (SC = Security Patrol, FP = Fire Patrol, else Ad-Hoc).
create or replace function public.classify_mission_code(route_code text, mission_id text default null)
returns text
language sql
immutable
as $$
  select case
    when upper(coalesce(route_code, '')) ~ '(^|[^A-Z0-9])SC([0-9_-]|$)'
      or upper(coalesce(mission_id, '')) ~ '(^|[^A-Z0-9])SC([0-9_-]|$)' then 'SECURITY_PATROL'
    when upper(coalesce(route_code, '')) ~ '(^|[^A-Z0-9])FP([0-9_-]|$)'
      or upper(coalesce(mission_id, '')) ~ '(^|[^A-Z0-9])FP([0-9_-]|$)' then 'FIRE_PATROL'
    else 'AD_HOC'
  end;
$$;

-- Helper: read current authenticated user's role.
create or replace function public.current_user_role()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select role from public.user_profiles where id = auth.uid() and is_active = true limit 1;
$$;

-- Generic audit trigger function.
create or replace function public.write_audit_log()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if (tg_op = 'INSERT') then
    insert into public.audit_logs (table_name, record_id, action, old_data, new_data, actor_id)
    values (tg_table_name, coalesce(new.id::text, ''), 'INSERT', null, to_jsonb(new), auth.uid());
    return new;
  elsif (tg_op = 'UPDATE') then
    insert into public.audit_logs (table_name, record_id, action, old_data, new_data, actor_id)
    values (tg_table_name, coalesce(new.id::text, ''), 'UPDATE', to_jsonb(old), to_jsonb(new), auth.uid());
    return new;
  elsif (tg_op = 'DELETE') then
    insert into public.audit_logs (table_name, record_id, action, old_data, new_data, actor_id)
    values (tg_table_name, coalesce(old.id::text, ''), 'DELETE', to_jsonb(old), null, auth.uid());
    return old;
  end if;
  return null;
end;
$$;

-- Attach audit triggers to analyst-managed tables.
drop trigger if exists trg_audit_docks on public.docks;
create trigger trg_audit_docks after insert or update or delete on public.docks
  for each row execute function public.write_audit_log();

drop trigger if exists trg_audit_daily_inputs on public.daily_analyst_inputs;
create trigger trg_audit_daily_inputs after insert or update or delete on public.daily_analyst_inputs
  for each row execute function public.write_audit_log();

drop trigger if exists trg_audit_missions on public.flight_missions;
create trigger trg_audit_missions after insert or update or delete on public.flight_missions
  for each row execute function public.write_audit_log();

drop trigger if exists trg_audit_maintenance on public.maintenance_status_logs;
create trigger trg_audit_maintenance after insert or update or delete on public.maintenance_status_logs
  for each row execute function public.write_audit_log();

drop trigger if exists trg_audit_incidents on public.incidents_error_events;
create trigger trg_audit_incidents after insert or update or delete on public.incidents_error_events
  for each row execute function public.write_audit_log();

-- Auto-create user_profiles row on signup (default TIM_ANALIS; promote first admin manually).
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.user_profiles (id, email, full_name, role)
  values (
    new.id,
    coalesce(new.email, ''),
    coalesce(new.raw_user_meta_data->>'full_name', split_part(coalesce(new.email, 'user'), '@', 1)),
    'TIM_ANALIS'
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

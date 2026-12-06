-- CONTINUUM Student Application Portal - Supabase Schema & RLS Policies
-- Safely re-runnable in the Supabase SQL Editor when enabling cloud synchronization.

-- 1. Student Application Records (one active application per authenticated student)
create table if not exists public.student_applications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  schema_version integer not null default 1 check (schema_version >= 1),
  version integer not null default 1 check (version >= 1),
  last_operation_id text,
  device_id text not null,
  workflow_status text not null default 'in_progress' check (workflow_status in ('in_progress', 'submitted')),
  submitted_at timestamptz,
  state_payload jsonb not null,
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (user_id)
);

create index if not exists idx_student_applications_user_op
  on public.student_applications (user_id, last_operation_id);

-- 2. Cloud State Snapshots (internal version history for 3-way conflict resolution)
create table if not exists public.application_snapshots (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  application_id uuid not null references public.student_applications(id) on delete cascade,
  version integer not null check (version >= 1),
  device_id text not null,
  state_payload jsonb not null,
  created_at timestamptz not null default now(),
  unique (application_id, version)
);

create index if not exists idx_application_snapshots_app_ver
  on public.application_snapshots (user_id, application_id, version desc);

-- 3. Registered User Devices
create table if not exists public.user_devices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  device_id text not null,
  device_name text not null,
  browser text not null,
  os text not null,
  device_type text not null default 'desktop' check (device_type in ('desktop', 'tablet', 'mobile')),
  last_active_at timestamptz not null default now(),
  last_synced_at timestamptz,
  revoked boolean not null default false,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  unique (user_id, device_id)
);

create index if not exists idx_user_devices_user_active
  on public.user_devices (user_id, last_active_at desc);

-- Enable Row Level Security on all user data tables
alter table public.student_applications enable row level security;
alter table public.application_snapshots enable row level security;
alter table public.user_devices enable row level security;

-- Policies: Strictly scoped to authenticated users accessing only their own rows
drop policy if exists "Users select own application" on public.student_applications;
create policy "Users select own application"
  on public.student_applications for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists "Users insert own application" on public.student_applications;
create policy "Users insert own application"
  on public.student_applications for insert
  to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "Users update own application" on public.student_applications;
create policy "Users update own application"
  on public.student_applications for update
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Users delete own application" on public.student_applications;
create policy "Users delete own application"
  on public.student_applications for delete
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists "Users select own snapshots" on public.application_snapshots;
create policy "Users select own snapshots"
  on public.application_snapshots for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists "Users insert own snapshots" on public.application_snapshots;
create policy "Users insert own snapshots"
  on public.application_snapshots for insert
  to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "Users select own devices" on public.user_devices;
create policy "Users select own devices"
  on public.user_devices for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists "Users insert own devices" on public.user_devices;
create policy "Users insert own devices"
  on public.user_devices for insert
  to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "Users update own devices" on public.user_devices;
create policy "Users update own devices"
  on public.user_devices for update
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Users delete own devices" on public.user_devices;
create policy "Users delete own devices"
  on public.user_devices for delete
  to authenticated
  using (auth.uid() = user_id);

-- Private Storage bucket for uploaded student documents (10 MB per-file limit)
insert into storage.buckets (id, name, public, file_size_limit)
values ('application-documents', 'application-documents', false, 10485760)
on conflict (id) do update
set public = false,
    file_size_limit = 10485760;

drop policy if exists "Users manage own documents" on storage.objects;
create policy "Users manage own documents"
  on storage.objects for all
  to authenticated
  using (
    bucket_id = 'application-documents'
    and auth.uid()::text = (storage.foldername(name))[1]
  )
  with check (
    bucket_id = 'application-documents'
    and auth.uid()::text = (storage.foldername(name))[1]
  );

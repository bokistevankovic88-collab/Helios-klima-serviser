-- HELIOS: vreme zakazanog servisa za zajednicki nedeljni kalendar
alter table public.service_jobs
  add column if not exists scheduled_time time;

create index if not exists service_jobs_team_schedule_idx
  on public.service_jobs(team_code, scheduled_date, scheduled_time);

notify pgrst, 'reload schema';

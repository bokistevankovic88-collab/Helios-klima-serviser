-- HELIOS FINANSIJE: zasebna tabela, bez izmene postojećih servisnih naloga
create table if not exists public.service_finances (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null unique references public.service_jobs(id) on delete cascade,
  team_code text not null,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  work_date date not null default current_date,
  amount_charged numeric(12,2) not null default 0 check (amount_charged >= 0),
  copper_meters numeric(10,2) not null default 0 check (copper_meters >= 0),
  copper_price numeric(12,2) not null default 0 check (copper_price >= 0),
  cable_meters numeric(10,2) not null default 0 check (cable_meters >= 0),
  cable_price numeric(12,2) not null default 0 check (cable_price >= 0),
  hose_meters numeric(10,2) not null default 0 check (hose_meters >= 0),
  hose_price numeric(12,2) not null default 0 check (hose_price >= 0),
  other_items jsonb not null default '[]'::jsonb,
  note text
);

alter table public.service_finances enable row level security;
drop policy if exists "team finance read" on public.service_finances;
drop policy if exists "team finance insert" on public.service_finances;
drop policy if exists "team finance update" on public.service_finances;
drop policy if exists "team finance delete" on public.service_finances;
create policy "team finance read" on public.service_finances for select to authenticated using ((auth.jwt()->'user_metadata'->>'team_code') = team_code);
create policy "team finance insert" on public.service_finances for insert to authenticated with check ((auth.jwt()->'user_metadata'->>'team_code') = team_code);
create policy "team finance update" on public.service_finances for update to authenticated using ((auth.jwt()->'user_metadata'->>'team_code') = team_code) with check ((auth.jwt()->'user_metadata'->>'team_code') = team_code);
create policy "team finance delete" on public.service_finances for delete to authenticated using ((auth.jwt()->'user_metadata'->>'team_code') = team_code);
grant select, insert, update, delete on public.service_finances to authenticated;
create index if not exists service_finances_team_date_idx on public.service_finances(team_code, work_date desc);

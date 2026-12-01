-- MoneyBhai Package B foundation: invited-user profiles, independent profile authorisation, revocable
-- AI consent, a durable annual AI budget (atomic reservation and settlement), a privacy-safe request log,
-- and encrypted snapshots for cross-device sync. NOT APPLIED to any project yet (owner setup required).
--
-- Principles:
--   * Row-level security on every table; the browser (anon/authenticated) never bypasses it.
--   * Money in integer micro-USD (1 USD = 1,000,000). No floats.
--   * Budget functions are SECURITY DEFINER, callable by the server (service_role) only; they lock the
--     profile row, so concurrent reservations cannot overspend.
--   * The server never stores plaintext financial records or decryption keys: snapshots are ciphertext.
--   * No prompts, descriptions or amounts are logged.

-- ---------------------------------------------------------------------------
-- Profiles and membership
-- ---------------------------------------------------------------------------
create table if not exists public.profiles (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  -- A non-identifying label chosen by the owner (e.g. "Household"); real names are not required.
  alias text not null check (char_length(alias) between 1 and 80),
  created_at timestamptz not null default now()
);

create table if not exists public.profile_members (
  profile_id uuid not null references public.profiles (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role text not null check (role in ('owner', 'member', 'viewer')),
  created_at timestamptz not null default now(),
  primary key (profile_id, user_id)
);

-- Membership check used by policies (SECURITY DEFINER avoids recursive RLS on profile_members).
create or replace function public.has_profile_role(p_profile uuid, p_user uuid, p_min_role text)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.profile_members m
    where m.profile_id = p_profile and m.user_id = p_user
      and case p_min_role when 'viewer' then true when 'member' then m.role in ('owner', 'member') else m.role = 'owner' end
  );
$$;

-- The creator of a profile becomes its owner member.
create or replace function public.add_owner_membership() returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profile_members (profile_id, user_id, role) values (new.id, new.owner_id, 'owner') on conflict do nothing;
  insert into public.ai_budget_limits (profile_id) values (new.id) on conflict do nothing;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Consent (revocable, per profile, versioned scope)
-- ---------------------------------------------------------------------------
create table if not exists public.ai_consents (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles (id) on delete cascade,
  granted_by uuid not null references auth.users (id),
  provider text not null check (provider ~ '^[a-z0-9-]{2,40}$'),
  operations text[] not null check (cardinality(operations) between 1 and 20),
  data_categories text[] not null check (cardinality(data_categories) between 1 and 20),
  policy_version integer not null check (policy_version >= 1),
  granted_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_by uuid references auth.users (id)
);
create index if not exists ai_consents_profile on public.ai_consents (profile_id) where revoked_at is null;

create or replace function public.revoke_ai_consent(p_consent uuid) returns void language plpgsql security definer set search_path = public as $$
declare v_profile uuid;
begin
  select profile_id into v_profile from public.ai_consents where id = p_consent and revoked_at is null;
  if v_profile is null then return; end if;
  if not public.has_profile_role(v_profile, auth.uid(), 'member') then raise exception 'not allowed' using errcode = '42501'; end if;
  update public.ai_consents set revoked_at = now(), revoked_by = auth.uid() where id = p_consent and revoked_at is null;
end;
$$;

-- ---------------------------------------------------------------------------
-- Durable annual AI budget
-- ---------------------------------------------------------------------------
create table if not exists public.ai_budget_limits (
  profile_id uuid primary key references public.profiles (id) on delete cascade,
  limit_micro_usd bigint not null default 5000000 check (limit_micro_usd between 0 and 5000000)
);

create table if not exists public.ai_budget_reservations (
  request_id uuid primary key,
  profile_id uuid not null references public.profiles (id) on delete cascade,
  user_id uuid not null references auth.users (id),
  budget_year integer not null check (budget_year between 2024 and 2200),
  operation text not null check (operation ~ '^[a-z_]{2,40}$'),
  reserved_micro_usd bigint not null check (reserved_micro_usd > 0),
  actual_micro_usd bigint check (actual_micro_usd >= 0),
  status text not null default 'reserved' check (status in ('reserved', 'settled', 'released')),
  created_at timestamptz not null default now(),
  closed_at timestamptz
);
create index if not exists ai_budget_profile_year on public.ai_budget_reservations (profile_id, budget_year);

-- Spending counted against the limit: open reservations at their reserved amount, settled ones at actual cost.
create or replace function public.ai_budget_used(p_profile uuid, p_year integer) returns bigint language sql stable security definer set search_path = public as $$
  select coalesce(sum(case status when 'reserved' then reserved_micro_usd when 'settled' then actual_micro_usd else 0 end), 0)::bigint
  from public.ai_budget_reservations where profile_id = p_profile and budget_year = p_year;
$$;

-- Atomic reservation: lock the profile, check membership and remaining budget, insert. Idempotent per request id.
create or replace function public.reserve_ai_budget(p_profile uuid, p_user uuid, p_request uuid, p_operation text, p_amount_micro_usd bigint, p_year integer)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_limit bigint; v_used bigint; v_existing public.ai_budget_reservations;
begin
  if p_amount_micro_usd is null or p_amount_micro_usd <= 0 then raise exception 'invalid amount' using errcode = '22023'; end if;
  perform 1 from public.profiles where id = p_profile for update;
  if not found then return jsonb_build_object('ok', false, 'reason', 'unknown_profile'); end if;
  if not public.has_profile_role(p_profile, p_user, 'member') then return jsonb_build_object('ok', false, 'reason', 'not_a_member'); end if;
  select * into v_existing from public.ai_budget_reservations where request_id = p_request;
  if found then
    return jsonb_build_object('ok', v_existing.profile_id = p_profile and v_existing.status = 'reserved', 'reason', 'duplicate_request', 'status', v_existing.status);
  end if;
  select limit_micro_usd into v_limit from public.ai_budget_limits where profile_id = p_profile;
  v_limit := coalesce(v_limit, 5000000);
  v_used := public.ai_budget_used(p_profile, p_year);
  if v_used + p_amount_micro_usd > v_limit then
    return jsonb_build_object('ok', false, 'reason', 'budget_exhausted', 'used_micro_usd', v_used, 'limit_micro_usd', v_limit);
  end if;
  insert into public.ai_budget_reservations (request_id, profile_id, user_id, budget_year, operation, reserved_micro_usd)
  values (p_request, p_profile, p_user, p_year, p_operation, p_amount_micro_usd);
  return jsonb_build_object('ok', true, 'used_micro_usd', v_used + p_amount_micro_usd, 'limit_micro_usd', v_limit);
end;
$$;

-- Settlement with the provider's actual usage (once). An actual cost above the reservation is recorded as is.
create or replace function public.settle_ai_budget(p_request uuid, p_actual_micro_usd bigint) returns jsonb language plpgsql security definer set search_path = public as $$
declare v public.ai_budget_reservations;
begin
  if p_actual_micro_usd is null or p_actual_micro_usd < 0 then raise exception 'invalid amount' using errcode = '22023'; end if;
  select * into v from public.ai_budget_reservations where request_id = p_request for update;
  if not found then return jsonb_build_object('ok', false, 'reason', 'unknown_request'); end if;
  if v.status <> 'reserved' then return jsonb_build_object('ok', v.status = 'settled' and v.actual_micro_usd = p_actual_micro_usd, 'reason', 'already_closed', 'status', v.status); end if;
  update public.ai_budget_reservations set status = 'settled', actual_micro_usd = p_actual_micro_usd, closed_at = now() where request_id = p_request;
  return jsonb_build_object('ok', true, 'overrun', p_actual_micro_usd > v.reserved_micro_usd);
end;
$$;

-- Release when nothing billable happened (refused before the provider, or a failure with no usage).
create or replace function public.release_ai_budget(p_request uuid) returns jsonb language plpgsql security definer set search_path = public as $$
begin
  update public.ai_budget_reservations set status = 'released', actual_micro_usd = 0, closed_at = now() where request_id = p_request and status = 'reserved';
  return jsonb_build_object('ok', found);
end;
$$;

-- Interrupted settlement (the server stopped after the provider call): an open reservation older than the
-- threshold is settled at its RESERVED amount — never released, because the provider may have charged it.
create or replace function public.settle_stale_ai_reservations(p_older_than interval default interval '1 hour') returns integer language plpgsql security definer set search_path = public as $$
declare v_count integer;
begin
  update public.ai_budget_reservations set status = 'settled', actual_micro_usd = reserved_micro_usd, closed_at = now()
  where status = 'reserved' and created_at < now() - p_older_than;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- ---------------------------------------------------------------------------
-- Privacy-safe request log (no content)
-- ---------------------------------------------------------------------------
create table if not exists public.ai_request_log (
  id bigint generated always as identity primary key,
  request_id uuid not null,
  profile_id uuid not null references public.profiles (id) on delete cascade,
  operation text not null,
  provider text not null,
  model text,
  outcome text not null check (outcome ~ '^[a-z_]{2,40}$'),
  input_tokens integer check (input_tokens >= 0),
  output_tokens integer check (output_tokens >= 0),
  cost_micro_usd bigint check (cost_micro_usd >= 0),
  items integer check (items >= 0),
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Encrypted snapshots (ciphertext only) with compare-and-swap versions
-- ---------------------------------------------------------------------------
create table if not exists public.encrypted_snapshots (
  profile_id uuid not null references public.profiles (id) on delete cascade,
  version bigint not null check (version >= 1),
  format text not null check (format ~ '^moneybhai-snapshot/[0-9]+$'),
  ciphertext text not null check (char_length(ciphertext) <= 20000000),
  iv text not null check (char_length(iv) between 12 and 64),
  key_envelope jsonb not null,
  device_id text not null check (char_length(device_id) between 1 and 64),
  created_by uuid not null references auth.users (id),
  created_at timestamptz not null default now(),
  primary key (profile_id, version)
);

create or replace function public.put_encrypted_snapshot(p_profile uuid, p_expected_version bigint, p_format text, p_ciphertext text, p_iv text, p_key_envelope jsonb, p_device text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_latest bigint;
begin
  if not public.has_profile_role(p_profile, auth.uid(), 'member') then raise exception 'not allowed' using errcode = '42501'; end if;
  perform 1 from public.profiles where id = p_profile for update;
  select coalesce(max(version), 0) into v_latest from public.encrypted_snapshots where profile_id = p_profile;
  if v_latest <> p_expected_version then
    return jsonb_build_object('ok', false, 'reason', 'version_conflict', 'latest', v_latest);
  end if;
  insert into public.encrypted_snapshots (profile_id, version, format, ciphertext, iv, key_envelope, device_id, created_by)
  values (p_profile, v_latest + 1, p_format, p_ciphertext, p_iv, p_key_envelope, p_device, auth.uid());
  return jsonb_build_object('ok', true, 'version', v_latest + 1);
end;
$$;

-- ---------------------------------------------------------------------------
-- Triggers, row-level security and grants
-- ---------------------------------------------------------------------------
drop trigger if exists profiles_owner_membership on public.profiles;
create trigger profiles_owner_membership after insert on public.profiles for each row execute function public.add_owner_membership();

alter table public.profiles enable row level security;
alter table public.profile_members enable row level security;
alter table public.ai_consents enable row level security;
alter table public.ai_budget_limits enable row level security;
alter table public.ai_budget_reservations enable row level security;
alter table public.ai_request_log enable row level security;
alter table public.encrypted_snapshots enable row level security;

create policy profiles_select on public.profiles for select to authenticated using (owner_id = auth.uid() or public.has_profile_role(id, auth.uid(), 'viewer'));
create policy profiles_insert on public.profiles for insert to authenticated with check (owner_id = auth.uid());
create policy profiles_update on public.profiles for update to authenticated using (public.has_profile_role(id, auth.uid(), 'owner')) with check (owner_id = auth.uid());
create policy profiles_delete on public.profiles for delete to authenticated using (public.has_profile_role(id, auth.uid(), 'owner'));

create policy members_select on public.profile_members for select to authenticated using (public.has_profile_role(profile_id, auth.uid(), 'viewer'));
create policy members_insert on public.profile_members for insert to authenticated with check (public.has_profile_role(profile_id, auth.uid(), 'owner') and role <> 'owner');
create policy members_delete on public.profile_members for delete to authenticated using (public.has_profile_role(profile_id, auth.uid(), 'owner') and role <> 'owner');

create policy consents_select on public.ai_consents for select to authenticated using (public.has_profile_role(profile_id, auth.uid(), 'viewer'));
create policy consents_insert on public.ai_consents for insert to authenticated with check (granted_by = auth.uid() and revoked_at is null and public.has_profile_role(profile_id, auth.uid(), 'member'));

create policy limits_select on public.ai_budget_limits for select to authenticated using (public.has_profile_role(profile_id, auth.uid(), 'viewer'));
create policy reservations_select on public.ai_budget_reservations for select to authenticated using (public.has_profile_role(profile_id, auth.uid(), 'viewer'));
create policy log_select on public.ai_request_log for select to authenticated using (public.has_profile_role(profile_id, auth.uid(), 'viewer'));
create policy snapshots_select on public.encrypted_snapshots for select to authenticated using (public.has_profile_role(profile_id, auth.uid(), 'viewer'));

grant usage on schema public to authenticated, service_role;
grant select, insert, update, delete on public.profiles to authenticated;
grant select, insert, delete on public.profile_members to authenticated;
grant select, insert on public.ai_consents to authenticated;
grant select on public.ai_budget_limits, public.ai_budget_reservations, public.ai_request_log, public.encrypted_snapshots to authenticated;
grant all on all tables in schema public to service_role;

revoke all on function public.reserve_ai_budget(uuid, uuid, uuid, text, bigint, integer) from public;
revoke all on function public.settle_ai_budget(uuid, bigint) from public;
revoke all on function public.release_ai_budget(uuid) from public;
revoke all on function public.ai_budget_used(uuid, integer) from public;
revoke all on function public.settle_stale_ai_reservations(interval) from public;
grant execute on function public.settle_stale_ai_reservations(interval) to service_role;
grant execute on function public.reserve_ai_budget(uuid, uuid, uuid, text, bigint, integer) to service_role;
grant execute on function public.settle_ai_budget(uuid, bigint) to service_role;
grant execute on function public.release_ai_budget(uuid) to service_role;
grant execute on function public.ai_budget_used(uuid, integer) to service_role;
grant execute on function public.revoke_ai_consent(uuid) to authenticated;
grant execute on function public.put_encrypted_snapshot(uuid, bigint, text, text, text, jsonb, text) to authenticated;
grant execute on function public.has_profile_role(uuid, uuid, text) to authenticated, service_role;
revoke all on function public.revoke_ai_consent(uuid) from public;
revoke all on function public.put_encrypted_snapshot(uuid, bigint, text, text, text, jsonb, text) from public;
revoke all on function public.has_profile_role(uuid, uuid, text) from public;
revoke all on function public.add_owner_membership() from public;
grant execute on function public.revoke_ai_consent(uuid) to authenticated;
grant execute on function public.put_encrypted_snapshot(uuid, bigint, text, text, text, jsonb, text) to authenticated;
grant execute on function public.has_profile_role(uuid, uuid, text) to authenticated, service_role;

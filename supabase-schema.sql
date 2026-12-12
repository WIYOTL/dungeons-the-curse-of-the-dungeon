-- Schéma Supabase V1.2.0 pour Dungeons: The Curse of The Dungeon
-- Exécuter une fois dans l'éditeur SQL du projet Supabase

-- Extension pour UUID
create extension if not exists "uuid-ossp";

-- Table principale : sauvegardes utilisateur
create table if not exists public.player_saves (
    user_id uuid primary key references auth.users (id) on delete cascade,
    save_data jsonb not null,
    save_version int not null default 13,
    checksum text,
    device_id text,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

-- Upgrade the table created by the V1.1.6 schema without dropping player saves.
alter table public.player_saves
    add column if not exists save_version int,
    add column if not exists checksum text,
    add column if not exists device_id text,
    add column if not exists created_at timestamptz not null default now();

update public.player_saves
set save_version = case
    when (save_data ->> 'saveVersion') ~ '^[0-9]+$'
        then (save_data ->> 'saveVersion')::int
    else 13
end
where save_version is null;

alter table public.player_saves
    alter column save_version set default 13,
    alter column save_version set not null;

-- Table historique pour audit & rollback
create table if not exists public.player_save_history (
    id bigserial primary key,
    user_id uuid not null references auth.users (id) on delete cascade,
    save_data jsonb not null,
    save_version int not null,
    checksum text not null,
    action text not null check (action in ('upload', 'download', 'conflict_resolution', 'migration')),
    device_id text,
    created_at timestamptz not null default now()
);

-- Table appareils enregistrés (pour indicateur sync)
create table if not exists public.player_devices (
    id uuid primary key default uuid_generate_v4(),
    user_id uuid not null references auth.users (id) on delete cascade,
    device_id text not null,
    device_name text,
    platform text,
    last_sync_at timestamptz,
    created_at timestamptz not null default now(),
    unique (user_id, device_id)
);

revoke all on public.player_saves from anon, public;
grant select, insert, update on public.player_saves to authenticated;
revoke all on public.player_save_history from anon, public;
grant select, insert on public.player_save_history to authenticated;
grant usage, select on sequence public.player_save_history_id_seq to authenticated;
revoke all on public.player_devices from anon, public;
grant select, insert, update on public.player_devices to authenticated;

-- Index pour performance
create index if not exists idx_player_saves_updated_at on public.player_saves (updated_at desc);
create index if not exists idx_player_save_history_user_created on public.player_save_history (user_id, created_at desc);
create index if not exists idx_player_devices_user on public.player_devices (user_id);

-- RLS
alter table public.player_saves enable row level security;
alter table public.player_save_history enable row level security;
alter table public.player_devices enable row level security;

-- Politiques player_saves
drop policy if exists "Players can read their own save" on public.player_saves;
drop policy if exists "Players can create their own save" on public.player_saves;
drop policy if exists "Players can update their own save" on public.player_saves;

create policy "Players can read their own save"
    on public.player_saves for select
    using ((select auth.uid()) = user_id);

create policy "Players can create their own save"
    on public.player_saves for insert
    with check ((select auth.uid()) = user_id);

create policy "Players can update their own save"
    on public.player_saves for update
    using ((select auth.uid()) = user_id)
    with check ((select auth.uid()) = user_id);

-- Politiques player_save_history (lecture et ajout pour le joueur ; aucune modification/suppression)
drop policy if exists "Players can read their own history" on public.player_save_history;
drop policy if exists "Players can insert their own history" on public.player_save_history;
create policy "Players can read their own history"
    on public.player_save_history for select
    using ((select auth.uid()) = user_id);
create policy "Players can insert their own history"
    on public.player_save_history for insert
    with check ((select auth.uid()) = user_id);

-- Politiques player_devices
drop policy if exists "Players can manage their devices" on public.player_devices;
create policy "Players can read their devices"
    on public.player_devices for select
    using ((select auth.uid()) = user_id);
create policy "Players can insert their devices"
    on public.player_devices for insert
    with check ((select auth.uid()) = user_id);
create policy "Players can update their devices"
    on public.player_devices for update
    using ((select auth.uid()) = user_id)
    with check ((select auth.uid()) = user_id);

-- Fonction updated_at automatique
create or replace function public.handle_updated_at()
returns trigger language plpgsql as $$
begin
    new.updated_at = now();
    return new;
end $$;

drop trigger if exists set_player_saves_updated_at on public.player_saves;
create trigger set_player_saves_updated_at
before update on public.player_saves
for each row execute function public.handle_updated_at();

-- Suppression du compte par l'utilisateur connecté (les clés publiques ne peuvent pas
-- utiliser l'API admin ; les FK en cascade suppriment saves, historique et appareils)
create or replace function public.delete_own_account()
returns void language plpgsql security definer set search_path = '' as $$
begin
    delete from auth.users where id = (select auth.uid());
end $$;

revoke all on function public.delete_own_account() from public;
grant execute on function public.delete_own_account() to authenticated;
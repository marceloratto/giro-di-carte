-- Giro di Carte — estrutura do banco (colar no SQL Editor do Supabase e tocar em Run)
-- Pode rodar mais de uma vez sem problema.

-- 1) Rodas de jogo: o celular do anfitrião guarda aqui o estado da partida,
--    para quem entrar depois (ou reconectar) receber o placar e a carta atual.
create table if not exists public.rooms (
  code        text primary key check (code ~ '^[A-Z]{4}$'),
  host_id     uuid not null,
  state       jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists rooms_created_idx on public.rooms (created_at);

alter table public.rooms enable row level security;

drop policy if exists "rooms_read"   on public.rooms;
drop policy if exists "rooms_create" on public.rooms;
drop policy if exists "rooms_update" on public.rooms;
-- Qualquer jogador lê uma roda (precisa saber o código de 4 letras).
create policy "rooms_read"   on public.rooms for select to anon, authenticated using (true);
-- Qualquer um cria uma roda nova.
create policy "rooms_create" on public.rooms for insert to anon, authenticated with check (true);
-- Só rodas das últimas 12 horas podem ser alteradas.
create policy "rooms_update" on public.rooms for update to anon, authenticated
  using (created_at > now() - interval '12 hours')
  with check (created_at > now() - interval '12 hours');

-- 2) Baralho público: cartas propostas pelos jogadores, aprovadas por você.
create table if not exists public.cards (
  id          bigint generated always as identity primary key,
  level       text not null check (level in ('A1','A2','B1','B2')),
  topic       text not null check (char_length(topic) between 2 and 40),
  type        text not null check (type in ('scelta','aperta')),
  q           text not null check (char_length(q) between 5 and 300),
  options     jsonb,                 -- 4 opções (só cartas "scelta")
  answer      int check (answer between 0 and 3),
  why         text check (char_length(why) <= 400),
  spunti      text check (char_length(spunti) <= 400),
  author      text check (char_length(author) <= 40),
  status      text not null default 'pending' check (status in ('pending','approved','rejected')),
  created_at  timestamptz not null default now(),
  check (
    (type = 'scelta' and jsonb_typeof(options) = 'array' and jsonb_array_length(options) = 4 and answer is not null)
    or (type = 'aperta')
  )
);

alter table public.cards enable row level security;

drop policy if exists "cards_read_approved" on public.cards;
drop policy if exists "cards_propose"       on public.cards;
drop policy if exists "cards_admin_all"     on public.cards;
-- Jogadores só veem cartas aprovadas.
create policy "cards_read_approved" on public.cards for select to anon
  using (status = 'approved');
-- Jogadores só podem enviar cartas como "pendente".
create policy "cards_propose" on public.cards for insert to anon
  with check (status = 'pending');
-- Você (logado como administrador) vê, aprova, recusa e edita tudo.
create policy "cards_admin_all" on public.cards for all to authenticated
  using (true) with check (true);

-- 3) Permissões da API
grant select, insert, update on public.rooms to anon, authenticated;
grant select, insert on public.cards to anon;
grant select, insert, update, delete on public.cards to authenticated;

-- 4) Limpeza: apaga rodas com mais de 2 dias (rodar quando quiser)
-- delete from public.rooms where created_at < now() - interval '2 days';

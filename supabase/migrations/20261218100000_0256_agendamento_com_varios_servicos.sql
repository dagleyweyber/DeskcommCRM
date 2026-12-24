-- 0256 — Agendamento com vários serviços (itens do agendamento)
--
-- Pedido do Dagley (2026-12-18): na clínica de estética o cliente costuma ter mais de um
-- pacote e faz mais de um serviço na mesma visita. Até aqui um agendamento tinha UM serviço
-- (`calendar_appointments.event_type_id`) e a duração vinha do cadastro desse serviço.
--
-- Modelo (igual ao do Zandu, que manda `items[]` por agendamento):
--
--   * UM agendamento continua sendo UM card, UMA sala, UM horário. A duração total é a soma
--     dos itens (`ends_at` já a reflete — a trava de sala `..._sala_sem_sobreposicao` segue
--     valendo sem mudança).
--   * `calendar_appointment_items` guarda os serviços, em ordem. O item de `position = 0` é o
--     serviço PRINCIPAL e continua espelhado em `calendar_appointments.event_type_id`, então
--     tudo que já lê essa coluna (IA, relatórios, funil, Meta) segue funcionando.
--   * `duration_minutes` é do ITEM (pode ser ajustada na hora de marcar); `service_name` é um
--     retrato do nome — o histórico não muda se o serviço for renomeado ou apagado.
--   * `saldo_id` liga o item ao saldo de um pacote do cliente (módulo Clínica). Só liga:
--     o saldo continua sendo consumido no atendimento, como hoje.
--
-- Aditiva: tabela nova + backfill. Nada é apagado nem alterado nas tabelas existentes.
--
-- Backfill: cada agendamento MANUAL/da IA que já tem serviço ganha 1 item. Os importados
-- (Belle/Uno/Zandu) ficam de fora de propósito: o sistema de origem é a fonte da verdade e
-- a ligação serviço→tipo muda por `servicos-handler`; um item gravado aqui ficaria velho.
-- Quem lê trata "sem itens" como "um item, o `event_type_id` do agendamento".

create table if not exists public.calendar_appointment_items (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  appointment_id uuid not null references public.calendar_appointments(id) on delete cascade,
  -- `set null` como em calendar_appointments.event_type_id: apagar o serviço não apaga o histórico.
  event_type_id uuid references public.calendar_event_types(id) on delete set null,
  position integer not null check (position >= 0),
  duration_minutes integer not null check (duration_minutes between 1 and 1440),
  service_name text not null check (length(service_name) between 1 and 200),
  -- Saldo de pacote do cliente a que este serviço pertence (opcional).
  saldo_id uuid references public.clinica_pacote_saldos(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint calendar_appointment_items_posicao_unica unique (appointment_id, position)
);

-- "Quais serviços tem este agendamento" — a grade lê por lote de agendamentos.
create index if not exists calendar_appointment_items_agendamento_idx
  on public.calendar_appointment_items (appointment_id, position);

-- A FK do saldo precisa de índice (apagar um saldo não pode varrer a tabela inteira).
create index if not exists calendar_appointment_items_saldo_idx
  on public.calendar_appointment_items (saldo_id)
  where saldo_id is not null;

-- Confirmação por serviço pergunta "este agendamento tem o serviço X?".
create index if not exists calendar_appointment_items_servico_idx
  on public.calendar_appointment_items (event_type_id)
  where event_type_id is not null;

alter table public.calendar_appointment_items enable row level security;

drop policy if exists calendar_appointment_items_select on public.calendar_appointment_items;
create policy calendar_appointment_items_select on public.calendar_appointment_items
  for select using (
    public.fn_is_platform_admin()
    or organization_id in (select public.fn_user_org_ids())
  );

-- Mesma regra de escrita do agendamento desde a 0200: qualquer agent+ da organização.
drop policy if exists calendar_appointment_items_write on public.calendar_appointment_items;
create policy calendar_appointment_items_write on public.calendar_appointment_items
  using (
    public.fn_is_platform_admin()
    or auth.uid() is null
    or (organization_id in (select public.fn_user_org_ids())
        and public.fn_role_at_least(organization_id, 'agent'))
  )
  with check (
    public.fn_is_platform_admin()
    or auth.uid() is null
    or (organization_id in (select public.fn_user_org_ids())
        and public.fn_role_at_least(organization_id, 'agent'))
  );

revoke all on public.calendar_appointment_items from anon;
grant select, insert, update, delete on public.calendar_appointment_items to authenticated;
grant all on public.calendar_appointment_items to service_role;

-- Backfill (idempotente: a unique (appointment_id, position) + on conflict).
insert into public.calendar_appointment_items
  (organization_id, appointment_id, event_type_id, position, duration_minutes, service_name)
select a.organization_id,
       a.id,
       a.event_type_id,
       0,
       greatest(1, least(1440, round(extract(epoch from (a.ends_at - a.starts_at)) / 60)::integer)),
       left(coalesce(nullif(btrim(t.name), ''), 'Serviço'), 200)
  from public.calendar_appointments a
  join public.calendar_event_types t on t.id = a.event_type_id
 where a.event_type_id is not null
   and a.external_provider is null
on conflict (appointment_id, position) do nothing;

notify pgrst, 'reload schema';

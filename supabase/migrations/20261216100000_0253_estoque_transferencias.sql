-- 0253 — Módulos Clínica, Fase 4f: pedidos de transferência entre a central da
-- rede (franqueadora) e os franqueados.
--
-- Spec: R-EST-06 (transferência: saída no DESPACHO, fica "em trânsito"; entrada
-- só no RECEBIMENTO; diferença gera divergência registrada), R-EST-11 (unidade só
-- movimenta o próprio depósito; central só pela franqueadora). ADR-0004 (rede,
-- migration 0252) e ADR-0005 (estoque em public com prefixo; FKs só para
-- organizations, auth.users, catálogo e o próprio estoque — por isso `network_id`
-- aqui é um carimbo SEM FK, como `inbox_item_id` na 0245).
--
-- Fluxo (guia de pedido, parecido com app de delivery):
--
--   solicitado ──aceitar──▶ aceito ──separar──▶ em_separacao ──despachar──▶ despachado ──receber──▶ recebido
--        │                    │                     │
--        ├─cancelar (loja)    └──────recusar (central, com motivo)───┘
--        └─recusar (central)
--
--   * Franqueado (atendente+) faz o pedido a partir do catálogo da CENTRAL, cancela
--     enquanto ninguém aceitou e dá o recebimento conferindo cada linha.
--   * Central (atendente+; recusar = gerente+) aceita, separa e despacha. No
--     despacho escolhe quanto manda de cada item (pode ser menos, ou zero) e o
--     frete; o lote sai por FEFO (vence primeiro, sai primeiro; vencido não sai) e
--     cada pedaço vira um movimento `transferencia_saida` na central, com o custo
--     médio do momento carimbado pelo trigger.
--   * Recebimento: cada linha despachada recebe a quantidade CONFERIDA (≤ enviada).
--     Entra como `transferencia_entrada` no depósito da loja, com custo = custo da
--     central + frete rateado (custo de aquisição; a transferência não é cobrada,
--     só o frete). Diferença fica registrada na linha e o pedido marcado
--     `divergente` — a central vê.
--   * Produto: o pedido é feito no catálogo da central; na loja, o produto é
--     ligado pelo vínculo (estoque_produto_vinculos) ou, na primeira vez, achado
--     pelo SKU/nome ou criado com os dados da central.
--   * Linha do tempo: estoque_transferencia_eventos, um por passo, com quem e quando.
--   * Avisos: Central de avisos (kind `estoque_transferencia`, lista inteira
--     reconstruída — doutrina #159) e evento `estoque_transferencia.status` no
--     event_log (outbox): o consumidor manda o e-mail. Mesma transação do passo.

-- ---------------------------------------------------------------------------
-- Central de avisos: kind novo (lista INTEIRA, nunca só o novo)
-- ---------------------------------------------------------------------------
alter table public.agent_inbox_items
  drop constraint if exists agent_inbox_items_kind_check;

alter table public.agent_inbox_items
  add constraint agent_inbox_items_kind_check check (kind in (
    'qr_rescan',
    'job_dead',
    'event_dead',
    'budget_exceeded',
    'handoff',
    'promotion_review',
    'judge_unaligned',
    'followup_dead',
    'snooze_expired',
    'next_action_ambiguous',
    'risk_backlog_seeded',
    'reactivation_expired',
    'capabilities_missing',
    'message_send_stuck',
    'midia_nao_lida',
    'channel_template_review',
    'channel_number_alert',
    'promise_unfulfilled',
    'contact_proposal_expired',
    'ia_sem_resposta',
    'meta_capi_send_exhausted',
    'automation_rule_failed',
    'appointment_declined',
    'estoque_abaixo_minimo',
    'estoque_lote_validade',
    'estoque_transferencia',
    'other'
  ));

-- ---------------------------------------------------------------------------
-- Tabelas
-- ---------------------------------------------------------------------------
create table if not exists public.estoque_transferencias (
  id uuid primary key default gen_random_uuid(),
  -- Carimbo da rede no momento do pedido (sem FK: ADR-0005).
  network_id uuid not null,
  numero integer not null check (numero > 0),
  origem_org_id uuid not null references public.organizations(id) on delete cascade,   -- a central
  destino_org_id uuid not null references public.organizations(id) on delete cascade,  -- a loja que pediu
  origem_nome text not null,
  destino_nome text not null,
  status text not null default 'solicitado'
    check (status in ('solicitado', 'aceito', 'em_separacao', 'despachado', 'recebido', 'recusado', 'cancelado')),
  observacao text check (observacao is null or char_length(observacao) <= 500),
  frete_cents bigint not null default 0 check (frete_cents >= 0 and frete_cents <= 100000000),
  previsao_entrega date,
  divergente boolean not null default false,
  idempotency_key uuid not null,
  solicitado_por uuid references auth.users(id) on delete set null,
  solicitado_por_nome text,
  solicitado_em timestamptz not null default now(),
  aceito_em timestamptz,
  separacao_em timestamptz,
  despachado_em timestamptz,
  recebido_em timestamptz,
  encerrado_motivo text check (encerrado_motivo is null or char_length(encerrado_motivo) <= 500),
  encerrado_em timestamptz,
  atualizado_em timestamptz not null default now(),
  constraint estoque_transferencias_origem_destino check (origem_org_id <> destino_org_id),
  constraint uq_estoque_transferencias_numero unique (network_id, numero),
  constraint uq_estoque_transferencias_idem unique (destino_org_id, idempotency_key),
  constraint estoque_transferencias_encerrado_completo
    check (status not in ('recusado', 'cancelado')
           or (encerrado_em is not null and char_length(btrim(coalesce(encerrado_motivo, ''))) >= 5)),
  constraint estoque_transferencias_despachado_tem_data
    check (status not in ('despachado', 'recebido') or despachado_em is not null),
  constraint estoque_transferencias_recebido_tem_data check (status <> 'recebido' or recebido_em is not null)
);

comment on table public.estoque_transferencias is
  'Pedido de transferência (guia) da loja para a central da rede: solicitado → aceito → em_separacao → despachado → recebido | recusado | cancelado. R-EST-06. Migration 0253.';

create index if not exists idx_estoque_transferencias_origem on public.estoque_transferencias (origem_org_id, solicitado_em desc);
create index if not exists idx_estoque_transferencias_destino on public.estoque_transferencias (destino_org_id, solicitado_em desc);
create index if not exists idx_estoque_transferencias_abertas
  on public.estoque_transferencias (destino_org_id)
  where status in ('solicitado', 'aceito', 'em_separacao', 'despachado');

create table if not exists public.estoque_transferencia_itens (
  id uuid primary key default gen_random_uuid(),
  transferencia_id uuid not null references public.estoque_transferencias(id) on delete cascade,
  -- Produto do catálogo da CENTRAL (o que foi pedido).
  produto_central_id uuid not null references public.clinica_produtos(id),
  nome text not null,
  unidade text not null,
  quantidade_solicitada numeric(14,3) not null check (quantidade_solicitada > 0 and quantidade_solicitada <= 1000000),
  quantidade_enviada numeric(14,3) check (quantidade_enviada is null or (quantidade_enviada >= 0 and quantidade_enviada <= 1000000)),
  -- Produto da LOJA em que entrou (resolvido no recebimento).
  produto_destino_id uuid references public.clinica_produtos(id),
  posicao integer not null default 0,
  constraint uq_estoque_transferencia_itens_produto unique (transferencia_id, produto_central_id)
);

comment on table public.estoque_transferencia_itens is
  'Item do pedido: produto da central, quanto a loja pediu e quanto a central mandou. Migration 0253.';

create index if not exists idx_estoque_transferencia_itens_transf on public.estoque_transferencia_itens (transferencia_id, posicao);

-- Linha despachada: um pedaço por lote (FEFO). É a linha que a loja confere.
create table if not exists public.estoque_transferencia_envios (
  id uuid primary key default gen_random_uuid(),
  transferencia_id uuid not null references public.estoque_transferencias(id) on delete cascade,
  item_id uuid not null references public.estoque_transferencia_itens(id) on delete cascade,
  lote_codigo text,
  validade date,
  quantidade_enviada numeric(14,3) not null check (quantidade_enviada > 0 and quantidade_enviada <= 1000000),
  custo_unitario_cents numeric(18,4) not null check (custo_unitario_cents >= 0),
  frete_unitario_cents numeric(18,4) not null default 0 check (frete_unitario_cents >= 0),
  movimento_saida_id uuid not null references public.estoque_movimentos(id),
  quantidade_recebida numeric(14,3),
  movimento_entrada_id uuid references public.estoque_movimentos(id),
  observacao text check (observacao is null or char_length(observacao) <= 300),
  conferido_em timestamptz,
  constraint estoque_transferencia_envios_recebida_valida
    check (quantidade_recebida is null or (quantidade_recebida >= 0 and quantidade_recebida <= quantidade_enviada)),
  constraint estoque_transferencia_envios_conferencia_completa
    check ((quantidade_recebida is null) = (conferido_em is null))
);

comment on table public.estoque_transferencia_envios is
  'Linha despachada (por lote, FEFO) com custo carimbado, frete rateado e a conferência da loja. Migration 0253.';

create index if not exists idx_estoque_transferencia_envios_transf on public.estoque_transferencia_envios (transferencia_id);

create table if not exists public.estoque_transferencia_eventos (
  id uuid primary key default gen_random_uuid(),
  transferencia_id uuid not null references public.estoque_transferencias(id) on delete cascade,
  status text not null,
  organization_id uuid not null references public.organizations(id) on delete cascade,  -- quem agiu (loja ou central)
  ator uuid references auth.users(id) on delete set null,
  ator_nome text,
  nota text check (nota is null or char_length(nota) <= 500),
  em timestamptz not null default now()
);

comment on table public.estoque_transferencia_eventos is
  'Linha do tempo do pedido: um registro por passo, com quem agiu e quando. Só cresce. Migration 0253.';

create index if not exists idx_estoque_transferencia_eventos_transf on public.estoque_transferencia_eventos (transferencia_id, em);

-- Vínculo produto da central → produto da loja (primeira transferência cria).
create table if not exists public.estoque_produto_vinculos (
  organization_id uuid not null references public.organizations(id) on delete cascade,  -- a loja
  produto_central_id uuid not null references public.clinica_produtos(id) on delete cascade,
  produto_id uuid not null references public.clinica_produtos(id) on delete cascade,     -- produto da loja
  created_at timestamptz not null default now(),
  primary key (organization_id, produto_central_id)
);

comment on table public.estoque_produto_vinculos is
  'Qual produto da loja corresponde a cada produto da central (preenchido no primeiro recebimento). Migration 0253.';

-- RLS: a loja e a central do pedido leem (ambas precisam do módulo de estoque).
alter table public.estoque_transferencias enable row level security;
alter table public.estoque_transferencia_itens enable row level security;
alter table public.estoque_transferencia_envios enable row level security;
alter table public.estoque_transferencia_eventos enable row level security;
alter table public.estoque_produto_vinculos enable row level security;

drop policy if exists estoque_transferencias_select on public.estoque_transferencias;
create policy estoque_transferencias_select on public.estoque_transferencias for select
  using (
    origem_org_id in (select public.fn_orgs_com_modulo('clinica_estoque'))
    or destino_org_id in (select public.fn_orgs_com_modulo('clinica_estoque'))
  );

drop policy if exists estoque_transferencia_itens_select on public.estoque_transferencia_itens;
create policy estoque_transferencia_itens_select on public.estoque_transferencia_itens for select
  using (exists (
    select 1 from public.estoque_transferencias t
     where t.id = transferencia_id
       and (t.origem_org_id in (select public.fn_orgs_com_modulo('clinica_estoque'))
            or t.destino_org_id in (select public.fn_orgs_com_modulo('clinica_estoque')))
  ));

drop policy if exists estoque_transferencia_envios_select on public.estoque_transferencia_envios;
create policy estoque_transferencia_envios_select on public.estoque_transferencia_envios for select
  using (exists (
    select 1 from public.estoque_transferencias t
     where t.id = transferencia_id
       and (t.origem_org_id in (select public.fn_orgs_com_modulo('clinica_estoque'))
            or t.destino_org_id in (select public.fn_orgs_com_modulo('clinica_estoque')))
  ));

drop policy if exists estoque_transferencia_eventos_select on public.estoque_transferencia_eventos;
create policy estoque_transferencia_eventos_select on public.estoque_transferencia_eventos for select
  using (exists (
    select 1 from public.estoque_transferencias t
     where t.id = transferencia_id
       and (t.origem_org_id in (select public.fn_orgs_com_modulo('clinica_estoque'))
            or t.destino_org_id in (select public.fn_orgs_com_modulo('clinica_estoque')))
  ));

drop policy if exists estoque_produto_vinculos_select on public.estoque_produto_vinculos;
create policy estoque_produto_vinculos_select on public.estoque_produto_vinculos for select
  using (organization_id in (select public.fn_orgs_com_modulo('clinica_estoque')));

revoke all on public.estoque_transferencias from anon;
revoke all on public.estoque_transferencia_itens from anon;
revoke all on public.estoque_transferencia_envios from anon;
revoke all on public.estoque_transferencia_eventos from anon;
revoke all on public.estoque_produto_vinculos from anon;
revoke insert, update, delete, truncate on public.estoque_transferencias from authenticated;
revoke insert, update, delete, truncate on public.estoque_transferencia_itens from authenticated;
revoke insert, update, delete, truncate on public.estoque_transferencia_envios from authenticated;
revoke insert, update, delete, truncate on public.estoque_transferencia_eventos from authenticated;
revoke insert, update, delete, truncate on public.estoque_produto_vinculos from authenticated;
grant all on public.estoque_transferencias to service_role;
grant all on public.estoque_transferencia_itens to service_role;
grant all on public.estoque_transferencia_envios to service_role;
grant all on public.estoque_transferencia_eventos to service_role;
grant all on public.estoque_produto_vinculos to service_role;

-- ---------------------------------------------------------------------------
-- Rede: loja com pedido em andamento não sai da rede (gancho da 0252).
-- ---------------------------------------------------------------------------
create or replace function public.fn_rede_pendencias_da_org(p_network uuid, p_org uuid)
returns text
language sql
stable
security definer
set search_path to 'public'
as $$
  select case when count(*) > 0
              then count(*)::text || ' pedido(s) de transferência em andamento'
         end
    from public.estoque_transferencias
   where network_id = p_network
     and (destino_org_id = p_org or origem_org_id = p_org)
     and status in ('solicitado', 'aceito', 'em_separacao', 'despachado');
$$;

revoke execute on function public.fn_rede_pendencias_da_org(uuid, uuid) from public, anon, authenticated;
grant execute on function public.fn_rede_pendencias_da_org(uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- Internas
-- ---------------------------------------------------------------------------
create or replace function public.fn_estoque_nome_do_usuario(p_user uuid)
returns text
language sql
stable
security definer
set search_path to 'public'
as $$
  -- to_jsonb(u): lê o nome sem depender da coluna raw_user_meta_data (o auth.users
  -- do self-host e do banco de teste só tem id/email).
  select coalesce(nullif(btrim(to_jsonb(u) -> 'raw_user_meta_data' ->> 'full_name'), ''), u.email)
    from auth.users u where u.id = p_user;
$$;

revoke execute on function public.fn_estoque_nome_do_usuario(uuid) from public, anon, authenticated;

-- Um passo do pedido: linha do tempo + aviso na Central da org avisada + evento
-- (e-mail). Os avisos ABERTOS anteriores deste pedido, nas duas orgs, são
-- resolvidos: o aviso que vale é sempre o do passo atual.
create or replace function public.fn_estoque_transferencia_passo(
  p_transf uuid,
  p_status text,
  p_org_ator uuid,
  p_nota text,
  p_org_avisada uuid,
  p_titulo text,
  p_corpo text,
  p_severidade text
)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_t record;
begin
  select * into v_t from public.estoque_transferencias where id = p_transf;

  insert into public.estoque_transferencia_eventos (transferencia_id, status, organization_id, ator, ator_nome, nota)
  values (p_transf, p_status, p_org_ator, auth.uid(), public.fn_estoque_nome_do_usuario(auth.uid()), nullif(btrim(coalesce(p_nota, '')), ''));

  update public.agent_inbox_items
     set status = 'resolved'
   where ref_kind = 'estoque_transferencia'
     and ref_id = p_transf
     and organization_id in (v_t.origem_org_id, v_t.destino_org_id)
     and status <> 'resolved';

  if p_org_avisada is not null then
    insert into public.agent_inbox_items (organization_id, kind, severity, title, body, ref_kind, ref_id)
    values (p_org_avisada, 'estoque_transferencia', p_severidade, p_titulo, p_corpo, 'estoque_transferencia', p_transf);

    insert into public.event_log (organization_id, event_type, entity_kind, entity_id, payload)
    values (p_org_avisada, 'estoque_transferencia.status', 'estoque_transferencia', p_transf,
            jsonb_build_object('transferencia_id', p_transf, 'status', p_status, 'numero', v_t.numero,
                               'origem_org_id', v_t.origem_org_id, 'destino_org_id', v_t.destino_org_id,
                               'titulo', p_titulo, 'corpo', p_corpo));
  end if;
end;
$$;

revoke execute on function public.fn_estoque_transferencia_passo(uuid, text, uuid, text, uuid, text, text, text) from public, anon, authenticated;

-- Carrega e trava o pedido, conferindo de que lado o chamador está.
create or replace function public.fn_estoque_transferencia_travar(p_org uuid, p_transf uuid, p_lado text)
returns public.estoque_transferencias
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v public.estoque_transferencias;
begin
  select * into v from public.estoque_transferencias where id = p_transf for update;
  if not found
     or (p_lado = 'central' and v.origem_org_id <> p_org)
     or (p_lado = 'loja' and v.destino_org_id <> p_org) then
    raise exception 'estoque_transferencia_nao_encontrada' using errcode = 'P0002';
  end if;
  return v;
end;
$$;

revoke execute on function public.fn_estoque_transferencia_travar(uuid, uuid, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Catálogo da central para a loja pedir: produtos ativos e se há saldo (sem a
-- quantidade exata — é dado da central). { central: null } fora de rede.
-- ---------------------------------------------------------------------------
create or replace function public.fn_estoque_rede_catalogo(p_org uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_central uuid;
  v_deposito uuid;
begin
  perform public.fn_estoque_exigir_acesso(p_org, 'agent');
  v_central := public.fn_rede_central_da_org(p_org);
  if v_central is null or v_central = p_org then
    return jsonb_build_object('central', null, 'produtos', '[]'::jsonb);
  end if;
  if not public.fn_estoque_org_tem_modulo(v_central) then
    return jsonb_build_object('central', null, 'produtos', '[]'::jsonb, 'motivo', 'central_sem_estoque');
  end if;
  select id into v_deposito from public.estoque_depositos where organization_id = v_central and padrao;

  return jsonb_build_object(
    'central', (select jsonb_build_object('id', o.id, 'nome', o.display_name) from public.organizations o where o.id = v_central),
    'produtos', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', p.id, 'nome', p.nome, 'sku', p.sku, 'unidade', p.unidade, 'controla_lote', p.controla_lote,
               'disponivel', coalesce(ps.quantidade, 0) > 0
             ) order by lower(p.nome))
        from public.clinica_produtos p
        left join public.estoque_posicoes ps on ps.produto_id = p.id and ps.deposito_id = v_deposito
       where p.organization_id = v_central and p.arquivado_em is null
    ), '[]'::jsonb)
  );
end;
$$;

revoke execute on function public.fn_estoque_rede_catalogo(uuid) from public, anon;
grant execute on function public.fn_estoque_rede_catalogo(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 1. Solicitar (loja, atendente+). p_dados: { idempotency_key, observacao?,
--    itens: [{ produto_id (da central), quantidade }] }
-- ---------------------------------------------------------------------------
create or replace function public.fn_estoque_transferencia_solicitar(p_org uuid, p_dados jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_chave uuid := (p_dados ->> 'idempotency_key')::uuid;
  v_rede record;
  v_central uuid;
  v_id uuid;
  v_numero integer;
  v_itens integer;
  v_destino_nome text;
  v_origem_nome text;
  v_obs text := nullif(btrim(coalesce(p_dados ->> 'observacao', '')), '');
begin
  perform public.fn_estoque_exigir_acesso(p_org, 'agent');
  if v_chave is null then
    raise exception 'estoque_idempotency_key_obrigatoria' using errcode = '23514';
  end if;
  select id, numero into v_id, v_numero from public.estoque_transferencias where destino_org_id = p_org and idempotency_key = v_chave;
  if v_id is not null then
    return jsonb_build_object('id', v_id, 'numero', v_numero, 'ja_existia', true);
  end if;

  select * into v_rede from public.fn_rede_da_org(p_org);
  if not found then
    raise exception 'estoque_transferencia_sem_rede' using errcode = '55000';
  end if;
  if v_rede.role = 'franchisor' then
    raise exception 'estoque_transferencia_central_nao_pede' using errcode = '55000';
  end if;
  v_central := public.fn_rede_central_da_org(p_org);
  if v_central is null or not public.fn_estoque_org_tem_modulo(v_central) then
    raise exception 'estoque_transferencia_central_sem_estoque' using errcode = '55000';
  end if;
  if v_obs is not null and char_length(v_obs) > 500 then
    raise exception 'estoque_observacao_longa' using errcode = '23514';
  end if;
  if jsonb_typeof(p_dados -> 'itens') <> 'array' or jsonb_array_length(p_dados -> 'itens') = 0
     or jsonb_array_length(p_dados -> 'itens') > 300 then
    raise exception 'estoque_transferencia_sem_itens' using errcode = '23514';
  end if;
  -- Quantidade válida, produto da central, ativo e sem repetição.
  if exists (
    select 1 from jsonb_array_elements(p_dados -> 'itens') x
     where (x ->> 'quantidade')::numeric is null
        or (x ->> 'quantidade')::numeric <= 0
        or (x ->> 'quantidade')::numeric > 1000000
  ) then
    raise exception 'estoque_quantidade_invalida' using errcode = '23514';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_dados -> 'itens') x
      left join public.clinica_produtos p
        on p.id = (x ->> 'produto_id')::uuid and p.organization_id = v_central and p.arquivado_em is null
     where p.id is null
  ) then
    raise exception 'estoque_produto_nao_encontrado' using errcode = 'P0002';
  end if;
  if (select count(*) from jsonb_array_elements(p_dados -> 'itens'))
     <> (select count(distinct x ->> 'produto_id') from jsonb_array_elements(p_dados -> 'itens') x) then
    raise exception 'estoque_transferencia_item_repetido' using errcode = '23514';
  end if;

  select display_name into v_destino_nome from public.organizations where id = p_org;
  select display_name into v_origem_nome from public.organizations where id = v_central;

  perform pg_advisory_xact_lock(hashtextextended('estoque_transferencia_numero:' || v_rede.network_id::text, 0));
  select coalesce(max(numero), 0) + 1 into v_numero from public.estoque_transferencias where network_id = v_rede.network_id;

  begin
    insert into public.estoque_transferencias
      (network_id, numero, origem_org_id, destino_org_id, origem_nome, destino_nome, observacao,
       idempotency_key, solicitado_por, solicitado_por_nome)
    values (v_rede.network_id, v_numero, v_central, p_org, v_origem_nome, v_destino_nome, v_obs,
            v_chave, auth.uid(), public.fn_estoque_nome_do_usuario(auth.uid()))
    returning id into v_id;
  exception when unique_violation then
    select id, numero into v_id, v_numero from public.estoque_transferencias where destino_org_id = p_org and idempotency_key = v_chave;
    if v_id is not null then
      return jsonb_build_object('id', v_id, 'numero', v_numero, 'ja_existia', true);
    end if;
    raise;
  end;

  insert into public.estoque_transferencia_itens (transferencia_id, produto_central_id, nome, unidade, quantidade_solicitada, posicao)
  select v_id, p.id, p.nome, p.unidade, (x.e ->> 'quantidade')::numeric, x.n::integer
    from jsonb_array_elements(p_dados -> 'itens') with ordinality as x(e, n)
    join public.clinica_produtos p on p.id = (x.e ->> 'produto_id')::uuid;
  get diagnostics v_itens = row_count;

  perform public.fn_estoque_transferencia_passo(
    v_id, 'solicitado', p_org, v_obs, v_central,
    'Novo pedido nº ' || lpad(v_numero::text, 4, '0') || ' — ' || v_destino_nome,
    v_destino_nome || ' pediu ' || v_itens || ' ' || case when v_itens = 1 then 'item' else 'itens' end
      || '. Abra o pedido e toque em "Receber pedido" para a loja saber que a central viu.',
    'warn'
  );

  return jsonb_build_object('id', v_id, 'numero', v_numero, 'itens', v_itens, 'ja_existia', false);
end;
$$;

revoke execute on function public.fn_estoque_transferencia_solicitar(uuid, jsonb) from public, anon;
grant execute on function public.fn_estoque_transferencia_solicitar(uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- 2. Aceitar ("Receber pedido") e 3. Separar — central, atendente+.
-- ---------------------------------------------------------------------------
create or replace function public.fn_estoque_transferencia_aceitar(p_org uuid, p_transf uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v public.estoque_transferencias;
begin
  perform public.fn_estoque_exigir_acesso(p_org, 'agent');
  v := public.fn_estoque_transferencia_travar(p_org, p_transf, 'central');
  if v.status = 'aceito' then
    return jsonb_build_object('id', v.id, 'status', v.status, 'ja_estava', true);
  end if;
  if v.status <> 'solicitado' then
    raise exception 'estoque_transferencia_estado_invalido' using errcode = '55000';
  end if;
  update public.estoque_transferencias set status = 'aceito', aceito_em = now(), atualizado_em = now() where id = v.id;
  perform public.fn_estoque_transferencia_passo(
    v.id, 'aceito', p_org, null, v.destino_org_id,
    'Pedido nº ' || lpad(v.numero::text, 4, '0') || ' recebido pela central',
    v.origem_nome || ' recebeu o seu pedido e vai separar os produtos.',
    'info'
  );
  return jsonb_build_object('id', v.id, 'status', 'aceito', 'ja_estava', false);
end;
$$;

revoke execute on function public.fn_estoque_transferencia_aceitar(uuid, uuid) from public, anon;
grant execute on function public.fn_estoque_transferencia_aceitar(uuid, uuid) to authenticated;

create or replace function public.fn_estoque_transferencia_separar(p_org uuid, p_transf uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v public.estoque_transferencias;
begin
  perform public.fn_estoque_exigir_acesso(p_org, 'agent');
  v := public.fn_estoque_transferencia_travar(p_org, p_transf, 'central');
  if v.status = 'em_separacao' then
    return jsonb_build_object('id', v.id, 'status', v.status, 'ja_estava', true);
  end if;
  if v.status <> 'aceito' then
    raise exception 'estoque_transferencia_estado_invalido' using errcode = '55000';
  end if;
  update public.estoque_transferencias set status = 'em_separacao', separacao_em = now(), atualizado_em = now() where id = v.id;
  perform public.fn_estoque_transferencia_passo(
    v.id, 'em_separacao', p_org, null, v.destino_org_id,
    'Pedido nº ' || lpad(v.numero::text, 4, '0') || ' em separação',
    v.origem_nome || ' está separando os produtos do seu pedido.',
    'info'
  );
  return jsonb_build_object('id', v.id, 'status', 'em_separacao', 'ja_estava', false);
end;
$$;

revoke execute on function public.fn_estoque_transferencia_separar(uuid, uuid) from public, anon;
grant execute on function public.fn_estoque_transferencia_separar(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 4. Despachar — central, atendente+. p_dados: { itens: [{ item_id, quantidade }],
--    frete_cents?, previsao_entrega?, observacao? }. Item ausente = manda o que
--    foi pedido. Saída por FEFO; sem saldo suficiente → erro com o produto.
-- ---------------------------------------------------------------------------
create or replace function public.fn_estoque_transferencia_despachar(p_org uuid, p_transf uuid, p_dados jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v public.estoque_transferencias;
  v_deposito uuid;
  v_item record;
  v_qtd numeric;
  v_resto numeric;
  v_lote record;
  v_tira numeric;
  v_mov uuid;
  v_custo numeric;
  v_n integer;
  v_linhas integer := 0;
  v_total numeric;
  v_qtd_total numeric;
  v_frete bigint := coalesce((p_dados ->> 'frete_cents')::bigint, 0);
  v_previsao date := nullif(p_dados ->> 'previsao_entrega', '')::date;
  v_obs text := nullif(btrim(coalesce(p_dados ->> 'observacao', '')), '');
  v_saldo numeric;
begin
  perform public.fn_estoque_exigir_acesso(p_org, 'agent');
  v := public.fn_estoque_transferencia_travar(p_org, p_transf, 'central');
  if v.status in ('despachado', 'recebido') then
    return jsonb_build_object('id', v.id, 'status', v.status, 'ja_estava', true);
  end if;
  if v.status not in ('aceito', 'em_separacao') then
    raise exception 'estoque_transferencia_estado_invalido' using errcode = '55000';
  end if;
  if v_frete < 0 or v_frete > 100000000 then
    raise exception 'estoque_frete_invalido' using errcode = '23514';
  end if;
  if v_obs is not null and char_length(v_obs) > 500 then
    raise exception 'estoque_observacao_longa' using errcode = '23514';
  end if;
  if jsonb_typeof(p_dados -> 'itens') = 'array' and exists (
    select 1 from jsonb_array_elements(p_dados -> 'itens') x
      left join public.estoque_transferencia_itens i on i.id = (x ->> 'item_id')::uuid and i.transferencia_id = v.id
     where i.id is null
        or (x ->> 'quantidade')::numeric is null
        or (x ->> 'quantidade')::numeric < 0
        or (x ->> 'quantidade')::numeric > 1000000
  ) then
    raise exception 'estoque_quantidade_invalida' using errcode = '23514';
  end if;

  v_deposito := public.fn_estoque_deposito_padrao(p_org);

  for v_item in
    select i.*, p.controla_lote, p.arquivado_em,
           coalesce((select (x ->> 'quantidade')::numeric
                       from jsonb_array_elements(case when jsonb_typeof(p_dados -> 'itens') = 'array' then p_dados -> 'itens' else '[]'::jsonb end) x
                      where (x ->> 'item_id')::uuid = i.id), i.quantidade_solicitada) as qtd
      from public.estoque_transferencia_itens i
      join public.clinica_produtos p on p.id = i.produto_central_id
     where i.transferencia_id = v.id
     order by i.posicao
  loop
    v_qtd := v_item.qtd;
    update public.estoque_transferencia_itens set quantidade_enviada = v_qtd where id = v_item.id;
    continue when v_qtd = 0;

    perform pg_advisory_xact_lock(hashtextextended(v_deposito::text || ':' || v_item.produto_central_id::text, 0));
    v_resto := v_qtd;
    v_n := 0;

    if v_item.controla_lote then
      for v_lote in
        select l.id, l.codigo, l.validade, sum(m.quantidade) as saldo
          from public.estoque_lotes l
          join public.estoque_movimentos m on m.lote_id = l.id and m.deposito_id = v_deposito
         where l.produto_id = v_item.produto_central_id
           and (l.validade is null or l.validade >= current_date)
         group by l.id, l.codigo, l.validade, l.created_at
        having sum(m.quantidade) > 0
         order by l.validade nulls last, l.created_at, l.id
      loop
        exit when v_resto <= 0;
        v_tira := least(v_resto, v_lote.saldo);
        v_n := v_n + 1;
        insert into public.estoque_movimentos
          (organization_id, deposito_id, produto_id, lote_id, tipo, quantidade, motivo,
           referencia_tipo, referencia_id, idempotency_key, criado_por)
        values (p_org, v_deposito, v_item.produto_central_id, v_lote.id, 'transferencia_saida', -v_tira,
                'Pedido nº ' || lpad(v.numero::text, 4, '0') || ' — ' || v.destino_nome,
                'estoque_transferencia', v.id, 'transferencia_saida:' || v_item.id || ':' || v_n, auth.uid())
        returning id, custo_unitario_cents into v_mov, v_custo;
        insert into public.estoque_transferencia_envios
          (transferencia_id, item_id, lote_codigo, validade, quantidade_enviada, custo_unitario_cents, movimento_saida_id)
        values (v.id, v_item.id, v_lote.codigo, v_lote.validade, v_tira, coalesce(v_custo, 0), v_mov);
        v_resto := v_resto - v_tira;
        v_linhas := v_linhas + 1;
      end loop;
      if v_resto > 0 then
        raise exception 'estoque_transferencia_sem_saldo' using errcode = '55000', detail = v_item.nome;
      end if;
    else
      select coalesce(quantidade, 0) into v_saldo from public.estoque_posicoes
       where deposito_id = v_deposito and produto_id = v_item.produto_central_id;
      if coalesce(v_saldo, 0) < v_qtd then
        raise exception 'estoque_transferencia_sem_saldo' using errcode = '55000', detail = v_item.nome;
      end if;
      insert into public.estoque_movimentos
        (organization_id, deposito_id, produto_id, tipo, quantidade, motivo,
         referencia_tipo, referencia_id, idempotency_key, criado_por)
      values (p_org, v_deposito, v_item.produto_central_id, 'transferencia_saida', -v_qtd,
              'Pedido nº ' || lpad(v.numero::text, 4, '0') || ' — ' || v.destino_nome,
              'estoque_transferencia', v.id, 'transferencia_saida:' || v_item.id || ':1', auth.uid())
      returning id, custo_unitario_cents into v_mov, v_custo;
      insert into public.estoque_transferencia_envios
        (transferencia_id, item_id, quantidade_enviada, custo_unitario_cents, movimento_saida_id)
      values (v.id, v_item.id, v_qtd, coalesce(v_custo, 0), v_mov);
      v_linhas := v_linhas + 1;
    end if;
  end loop;

  if v_linhas = 0 then
    raise exception 'estoque_transferencia_nada_a_enviar' using errcode = '23514';
  end if;

  -- Frete rateado pelo VALOR de cada linha (custo × quantidade); tudo a custo zero
  -- → pela quantidade. Fica por unidade: entra no custo de aquisição da loja.
  if v_frete > 0 then
    select sum(custo_unitario_cents * quantidade_enviada), sum(quantidade_enviada)
      into v_total, v_qtd_total
      from public.estoque_transferencia_envios where transferencia_id = v.id;
    if v_total > 0 then
      update public.estoque_transferencia_envios
         set frete_unitario_cents = round(v_frete * custo_unitario_cents / v_total, 4)
       where transferencia_id = v.id;
    else
      update public.estoque_transferencia_envios
         set frete_unitario_cents = round(v_frete / v_qtd_total, 4)
       where transferencia_id = v.id;
    end if;
  end if;

  update public.estoque_transferencias
     set status = 'despachado', despachado_em = now(), frete_cents = v_frete, previsao_entrega = v_previsao,
         separacao_em = coalesce(separacao_em, now()), atualizado_em = now()
   where id = v.id;

  perform public.fn_estoque_transferencia_passo(
    v.id, 'despachado', p_org, v_obs, v.destino_org_id,
    'Pedido nº ' || lpad(v.numero::text, 4, '0') || ' a caminho',
    v.origem_nome || ' despachou o seu pedido'
      || case when v_previsao is not null then ' (previsão: ' || to_char(v_previsao, 'DD/MM') || ')' else '' end
      || '. Quando chegar, confira e dê o recebimento: só então os produtos entram no seu estoque.',
    'warn'
  );

  return jsonb_build_object('id', v.id, 'status', 'despachado', 'linhas', v_linhas, 'ja_estava', false);
end;
$$;

revoke execute on function public.fn_estoque_transferencia_despachar(uuid, uuid, jsonb) from public, anon;
grant execute on function public.fn_estoque_transferencia_despachar(uuid, uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- Produto da loja para um produto da central: vínculo → SKU → nome → cria.
-- ---------------------------------------------------------------------------
create or replace function public.fn_estoque_produto_da_loja(p_org uuid, p_produto_central uuid)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_central record;
  v_id uuid;
  v_lote boolean;
begin
  select pv.produto_id, p.controla_lote into v_id, v_lote
    from public.estoque_produto_vinculos pv
    join public.clinica_produtos p on p.id = pv.produto_id and p.arquivado_em is null
   where pv.organization_id = p_org and pv.produto_central_id = p_produto_central;
  if v_id is not null then
    return v_id;
  end if;

  select * into v_central from public.clinica_produtos where id = p_produto_central;

  if v_central.sku is not null then
    select id into v_id from public.clinica_produtos
     where organization_id = p_org and arquivado_em is null and lower(sku) = lower(v_central.sku);
  end if;
  if v_id is null then
    select id into v_id from public.clinica_produtos
     where organization_id = p_org and arquivado_em is null and lower(nome) = lower(v_central.nome);
  end if;

  if v_id is not null then
    select controla_lote into v_lote from public.clinica_produtos where id = v_id;
    if v_lote and not v_central.controla_lote then
      -- A loja controla lote e a central não manda lote: não há como dar entrada.
      raise exception 'estoque_transferencia_produto_incompativel' using errcode = '23514', detail = v_central.nome;
    end if;
  else
    insert into public.clinica_produtos
      (organization_id, nome, sku, ean, unidade, revenda, insumo, controla_lote, preco_venda_cents, created_by)
    values (p_org, v_central.nome, v_central.sku, v_central.ean, v_central.unidade, v_central.revenda,
            v_central.insumo, v_central.controla_lote, v_central.preco_venda_cents, auth.uid())
    returning id into v_id;
  end if;

  insert into public.estoque_produto_vinculos (organization_id, produto_central_id, produto_id)
  values (p_org, p_produto_central, v_id)
  on conflict (organization_id, produto_central_id) do update set produto_id = excluded.produto_id;
  return v_id;
end;
$$;

revoke execute on function public.fn_estoque_produto_da_loja(uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5. Receber (loja, atendente+): conferência de TODAS as linhas despachadas.
--    p_dados: { linhas: [{ envio_id, quantidade_recebida, observacao? }], observacao? }
-- ---------------------------------------------------------------------------
create or replace function public.fn_estoque_transferencia_receber(p_org uuid, p_transf uuid, p_dados jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v public.estoque_transferencias;
  v_deposito uuid;
  r record;
  v_produto uuid;
  v_controla boolean;
  v_lote uuid;
  v_mov uuid;
  v_divergente boolean := false;
  v_faltou numeric := 0;
  v_obs text := nullif(btrim(coalesce(p_dados ->> 'observacao', '')), '');
  v_linhas integer;
  v_informadas integer;
begin
  perform public.fn_estoque_exigir_acesso(p_org, 'agent');
  v := public.fn_estoque_transferencia_travar(p_org, p_transf, 'loja');
  if v.status = 'recebido' then
    return jsonb_build_object('id', v.id, 'status', v.status, 'ja_estava', true);
  end if;
  if v.status <> 'despachado' then
    raise exception 'estoque_transferencia_estado_invalido' using errcode = '55000';
  end if;
  if v_obs is not null and char_length(v_obs) > 500 then
    raise exception 'estoque_observacao_longa' using errcode = '23514';
  end if;
  if jsonb_typeof(p_dados -> 'linhas') <> 'array' then
    raise exception 'estoque_transferencia_conferencia_incompleta' using errcode = '23514';
  end if;

  select count(*) into v_linhas from public.estoque_transferencia_envios where transferencia_id = v.id;
  select count(distinct e.id) into v_informadas
    from jsonb_array_elements(p_dados -> 'linhas') x
    join public.estoque_transferencia_envios e on e.id = (x ->> 'envio_id')::uuid and e.transferencia_id = v.id;
  if v_informadas <> v_linhas or jsonb_array_length(p_dados -> 'linhas') <> v_linhas then
    raise exception 'estoque_transferencia_conferencia_incompleta' using errcode = '23514';
  end if;

  v_deposito := public.fn_estoque_deposito_padrao(p_org);

  for r in
    select e.*, i.produto_central_id,
           (x ->> 'quantidade_recebida')::numeric as recebida,
           nullif(btrim(coalesce(x ->> 'observacao', '')), '') as obs_linha
      from jsonb_array_elements(p_dados -> 'linhas') x
      join public.estoque_transferencia_envios e on e.id = (x ->> 'envio_id')::uuid
      join public.estoque_transferencia_itens i on i.id = e.item_id
     order by i.posicao, e.validade nulls last
  loop
    if r.recebida is null or r.recebida < 0 or r.recebida > r.quantidade_enviada then
      raise exception 'estoque_transferencia_recebida_invalida' using errcode = '23514';
    end if;
    if r.obs_linha is not null and char_length(r.obs_linha) > 300 then
      raise exception 'estoque_observacao_longa' using errcode = '23514';
    end if;

    v_mov := null;
    if r.recebida > 0 then
      v_produto := public.fn_estoque_produto_da_loja(p_org, r.produto_central_id);
      update public.estoque_transferencia_itens set produto_destino_id = v_produto where id = r.item_id;
      select controla_lote into v_controla from public.clinica_produtos where id = v_produto;
      v_lote := null;
      if v_controla then
        if r.lote_codigo is null then
          raise exception 'estoque_transferencia_produto_incompativel' using errcode = '23514';
        end if;
        v_lote := public.fn_estoque_lote(p_org, v_produto, r.lote_codigo, r.validade);
      end if;
      insert into public.estoque_movimentos
        (organization_id, deposito_id, produto_id, lote_id, tipo, quantidade, custo_unitario_cents, motivo,
         referencia_tipo, referencia_id, idempotency_key, criado_por)
      values (p_org, v_deposito, v_produto, v_lote, 'transferencia_entrada', r.recebida,
              round(r.custo_unitario_cents + r.frete_unitario_cents, 4),
              'Pedido nº ' || lpad(v.numero::text, 4, '0') || ' — ' || v.origem_nome,
              'estoque_transferencia', v.id, 'transferencia_entrada:' || r.id, auth.uid())
      returning id into v_mov;
    end if;

    if r.recebida <> r.quantidade_enviada then
      v_divergente := true;
      v_faltou := v_faltou + (r.quantidade_enviada - r.recebida);
    end if;

    update public.estoque_transferencia_envios
       set quantidade_recebida = r.recebida, movimento_entrada_id = v_mov, observacao = r.obs_linha, conferido_em = now()
     where id = r.id;
  end loop;

  update public.estoque_transferencias
     set status = 'recebido', recebido_em = now(), divergente = v_divergente, atualizado_em = now()
   where id = v.id;

  perform public.fn_estoque_transferencia_passo(
    v.id, 'recebido', p_org, v_obs,
    case when v_divergente then v.origem_org_id end,
    'Pedido nº ' || lpad(v.numero::text, 4, '0') || ' recebido com divergência',
    v.destino_nome || ' conferiu o pedido e registrou diferença de '
      || public.fn_estoque_qtd_texto(v_faltou) || ' unidade(s) em relação ao que foi enviado.',
    'warn'
  );

  -- Alertas de mínimo/validade da loja refletem a entrada agora (0245).
  perform public.fn_estoque_reconciliar_alertas(p_org, now());

  return jsonb_build_object('id', v.id, 'status', 'recebido', 'divergente', v_divergente, 'faltou', v_faltou, 'ja_estava', false);
end;
$$;

revoke execute on function public.fn_estoque_transferencia_receber(uuid, uuid, jsonb) from public, anon;
grant execute on function public.fn_estoque_transferencia_receber(uuid, uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- 6. Cancelar (loja, antes de a central aceitar) e 7. Recusar (central, gerente+,
--    antes do despacho). Nada saiu do estoque ainda: não há movimento a desfazer.
-- ---------------------------------------------------------------------------
create or replace function public.fn_estoque_transferencia_cancelar(p_org uuid, p_transf uuid, p_motivo text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v public.estoque_transferencias;
begin
  perform public.fn_estoque_exigir_acesso(p_org, 'agent');
  perform public.fn_estoque_exigir_motivo(p_motivo);
  v := public.fn_estoque_transferencia_travar(p_org, p_transf, 'loja');
  if v.status = 'cancelado' then
    return jsonb_build_object('id', v.id, 'status', v.status, 'ja_estava', true);
  end if;
  if v.status <> 'solicitado' then
    raise exception 'estoque_transferencia_estado_invalido' using errcode = '55000';
  end if;
  update public.estoque_transferencias
     set status = 'cancelado', encerrado_motivo = btrim(p_motivo), encerrado_em = now(), atualizado_em = now()
   where id = v.id;
  perform public.fn_estoque_transferencia_passo(
    v.id, 'cancelado', p_org, btrim(p_motivo), v.origem_org_id,
    'Pedido nº ' || lpad(v.numero::text, 4, '0') || ' cancelado pela loja',
    v.destino_nome || ' cancelou o pedido: ' || btrim(p_motivo),
    'info'
  );
  return jsonb_build_object('id', v.id, 'status', 'cancelado', 'ja_estava', false);
end;
$$;

revoke execute on function public.fn_estoque_transferencia_cancelar(uuid, uuid, text) from public, anon;
grant execute on function public.fn_estoque_transferencia_cancelar(uuid, uuid, text) to authenticated;

create or replace function public.fn_estoque_transferencia_recusar(p_org uuid, p_transf uuid, p_motivo text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v public.estoque_transferencias;
begin
  perform public.fn_estoque_exigir_acesso(p_org, 'manager');
  perform public.fn_estoque_exigir_motivo(p_motivo);
  v := public.fn_estoque_transferencia_travar(p_org, p_transf, 'central');
  if v.status = 'recusado' then
    return jsonb_build_object('id', v.id, 'status', v.status, 'ja_estava', true);
  end if;
  if v.status not in ('solicitado', 'aceito', 'em_separacao') then
    raise exception 'estoque_transferencia_estado_invalido' using errcode = '55000';
  end if;
  update public.estoque_transferencias
     set status = 'recusado', encerrado_motivo = btrim(p_motivo), encerrado_em = now(), atualizado_em = now()
   where id = v.id;
  perform public.fn_estoque_transferencia_passo(
    v.id, 'recusado', p_org, btrim(p_motivo), v.destino_org_id,
    'Pedido nº ' || lpad(v.numero::text, 4, '0') || ' recusado pela central',
    v.origem_nome || ' recusou o pedido: ' || btrim(p_motivo),
    'warn'
  );
  return jsonb_build_object('id', v.id, 'status', 'recusado', 'ja_estava', false);
end;
$$;

revoke execute on function public.fn_estoque_transferencia_recusar(uuid, uuid, text) from public, anon;
grant execute on function public.fn_estoque_transferencia_recusar(uuid, uuid, text) to authenticated;

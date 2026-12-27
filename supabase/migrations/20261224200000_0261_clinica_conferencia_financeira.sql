-- 0261 — Conferência financeira das vendas (substitui a planilha do financeiro).
--
-- O que nasce:
--   1. `clinica_financeiro_membros`: quem é da EQUIPE FINANCEIRA da unidade.
--      É uma capacidade, não um papel novo: o financeiro entra na unidade com o
--      papel que o dono quiser (o normal é "leitor") e, por estar nesta lista,
--      confere as vendas — sem poder vender, cancelar ou mexer na agenda.
--      Quem gerencia a lista: o dono (admin).
--   2. `clinica_conferencias`: a situação de CADA PAGAMENTO de venda — uma linha
--      do extrato é um pagamento (Pix + cartão = 2 linhas), porque é o que bate
--      com o extrato do banco e da maquininha. Sem linha = pendente.
--        pendente → conferido               (financeiro; referência opcional, ex. NSU)
--        pendente/conferido → divergente    (financeiro; motivo obrigatório)
--        divergente → respondido            (gerente da unidade; resposta obrigatória)
--        respondido → divergente            (financeiro discorda; novo motivo)
--        divergente/respondido → conferido  (financeiro resolve)
--        conferido → pendente               (financeiro desfaz; motivo obrigatório)
--   3. `clinica_conferencia_eventos`: a trilha de auditoria — um evento por ação,
--      com quem, quando, de/para e o texto. SÓ INSERE: um gatilho recusa UPDATE e
--      DELETE até para o dono do banco. É o que responde "quem conferiu isto?".
--   4. Aviso na Central (kind `clinica_conferencia`): divergência apontada avisa a
--      unidade; resposta do gerente avisa o financeiro; conferir resolve os avisos.
--   5. `fn_clinica_extrato_vendas(org, de, ate)`: o extrato linha a linha (venda,
--      cliente, vendedor, itens, forma, parcelas, valor, situação da conferência).
--
-- Acesso (conferido no banco por `fn_clinica_financeiro_acesso`):
--   ver o extrato ........ gerente, dono, equipe financeira
--   conferir/divergir/desfazer ... dono, equipe financeira
--   responder divergência .. gerente, dono
--   gerenciar a equipe ...... dono

-- ---------------------------------------------------------------------------
-- 1. Kind novo na Central (lista inteira — doutrina #159)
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
    'clinica_conferencia',
    'other'
  ));

-- ---------------------------------------------------------------------------
-- 2. Tabelas
-- ---------------------------------------------------------------------------
create table if not exists public.clinica_financeiro_membros (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  criado_por uuid references auth.users(id) on delete set null,
  criado_em timestamptz not null default now(),
  primary key (organization_id, user_id)
);

comment on table public.clinica_financeiro_membros is
  'Equipe financeira da unidade (capacidade de conferir vendas). Escrita só por fn_clinica_financeiro_membro_definir. Migration 0261.';

create table if not exists public.clinica_conferencias (
  pagamento_id uuid primary key references public.clinica_venda_pagamentos(id) on delete cascade,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  venda_id uuid not null references public.clinica_vendas(id) on delete cascade,
  status text not null check (status in ('pendente', 'conferido', 'divergente', 'respondido')),
  referencia text check (referencia is null or char_length(referencia) <= 120),
  motivo text check (motivo is null or char_length(motivo) <= 1000),
  resposta text check (resposta is null or char_length(resposta) <= 1000),
  atualizado_por uuid references auth.users(id) on delete set null,
  atualizado_em timestamptz not null default now()
);

comment on table public.clinica_conferencias is
  'Situação da conferência financeira de cada pagamento de venda. Sem linha = pendente. Migration 0261.';

create index if not exists idx_clinica_conferencias_org_status
  on public.clinica_conferencias (organization_id, status);

create table if not exists public.clinica_conferencia_eventos (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  pagamento_id uuid not null references public.clinica_venda_pagamentos(id) on delete cascade,
  acao text not null check (acao in ('conferir', 'divergir', 'responder', 'desfazer')),
  status_de text not null,
  status_para text not null,
  texto text check (texto is null or char_length(texto) <= 1000),
  ator uuid references auth.users(id) on delete set null,
  ator_nome text,
  criado_em timestamptz not null default now()
);

comment on table public.clinica_conferencia_eventos is
  'Trilha de auditoria da conferência financeira. Só insere (gatilho recusa update/delete). Migration 0261.';

create index if not exists idx_clinica_conferencia_eventos_pag
  on public.clinica_conferencia_eventos (pagamento_id, criado_em);

-- Trilha imutável: nem o dono do banco reescreve a história pela aplicação.
create or replace function public.fn_clinica_conferencia_evento_imutavel()
returns trigger
language plpgsql
set search_path to 'public'
as $$
begin
  -- A cascata de exclusão da org/venda (on delete cascade) continua possível:
  -- só a alteração/remoção DIRETA de um evento é recusada.
  if tg_op = 'DELETE' and pg_trigger_depth() > 1 then
    return old;
  end if;
  raise exception 'clinica_conferencia_evento_imutavel' using errcode = '42501';
end;
$$;

revoke execute on function public.fn_clinica_conferencia_evento_imutavel() from public, anon, authenticated;

drop trigger if exists trg_clinica_conferencia_evento_imutavel on public.clinica_conferencia_eventos;
create trigger trg_clinica_conferencia_evento_imutavel
  before update or delete on public.clinica_conferencia_eventos
  for each row execute function public.fn_clinica_conferencia_evento_imutavel();

alter table public.clinica_financeiro_membros enable row level security;
alter table public.clinica_conferencias enable row level security;
alter table public.clinica_conferencia_eventos enable row level security;

drop policy if exists clinica_financeiro_membros_select on public.clinica_financeiro_membros;
create policy clinica_financeiro_membros_select on public.clinica_financeiro_membros for select
  using (organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes')));

drop policy if exists clinica_conferencias_select on public.clinica_conferencias;
create policy clinica_conferencias_select on public.clinica_conferencias for select
  using (organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes')));

drop policy if exists clinica_conferencia_eventos_select on public.clinica_conferencia_eventos;
create policy clinica_conferencia_eventos_select on public.clinica_conferencia_eventos for select
  using (organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes')));

revoke all on public.clinica_financeiro_membros from anon;
revoke all on public.clinica_conferencias from anon;
revoke all on public.clinica_conferencia_eventos from anon;
revoke insert, update, delete on public.clinica_financeiro_membros from authenticated;
revoke insert, update, delete on public.clinica_conferencias from authenticated;
revoke insert, update, delete on public.clinica_conferencia_eventos from authenticated;

-- ---------------------------------------------------------------------------
-- 3. Acesso
-- ---------------------------------------------------------------------------

-- Devolve o que a pessoa pode fazer na conferência desta unidade:
-- {ver, conferir, responder, gerenciar_equipe, financeiro}. Sem sessão ou sem
-- módulo: tudo false. Interna (definer) — as funções abaixo usam; a tela
-- pergunta por `fn_clinica_financeiro_minhas_permissoes`.
create or replace function public.fn_clinica_financeiro_acesso(p_org uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_papel text;
  v_fin boolean;
begin
  if auth.uid() is null or not exists (
    select 1 from public.organization_modules
     where organization_id = p_org and module = 'clinica_pacotes' and status = 'active'
  ) then
    return jsonb_build_object('ver', false, 'conferir', false, 'responder', false,
                              'gerenciar_equipe', false, 'financeiro', false);
  end if;

  -- coalesce para '': quem não é da unidade tem papel NULL, e `NULL in (...)`
  -- daria NULL — que um `if not ...` deixaria passar. Aqui tudo é true/false.
  v_papel := coalesce(case when public.fn_is_platform_admin() then 'admin' else public.fn_user_role_in_org(p_org) end, '');
  v_fin := v_papel <> '' and exists (
    select 1 from public.clinica_financeiro_membros m
     where m.organization_id = p_org and m.user_id = auth.uid()
  );

  return jsonb_build_object(
    'ver',              v_fin or v_papel in ('manager', 'admin'),
    'conferir',         v_fin or v_papel = 'admin',
    'responder',        v_papel in ('manager', 'admin'),
    'gerenciar_equipe', v_papel = 'admin',
    'financeiro',       v_fin
  );
end;
$$;

revoke execute on function public.fn_clinica_financeiro_acesso(uuid) from public, anon, authenticated;

create or replace function public.fn_clinica_financeiro_minhas_permissoes(p_org uuid)
returns jsonb
language sql
stable
security definer
set search_path to 'public'
as $$
  select public.fn_clinica_financeiro_acesso(p_org);
$$;

revoke execute on function public.fn_clinica_financeiro_minhas_permissoes(uuid) from public, anon;
grant execute on function public.fn_clinica_financeiro_minhas_permissoes(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 4. Extrato linha a linha
-- ---------------------------------------------------------------------------
create or replace function public.fn_clinica_extrato_vendas(p_org uuid, p_de date, p_ate date)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_tz text;
  v_ini timestamptz;
  v_fim timestamptz;
  v_linhas jsonb;
begin
  if not (public.fn_clinica_financeiro_acesso(p_org) ->> 'ver')::boolean then
    raise exception 'clinica_sem_permissao' using errcode = '42501';
  end if;
  if p_de is null or p_ate is null or p_ate < p_de or p_ate - p_de > 92 then
    raise exception 'clinica_extrato_periodo_invalido' using errcode = '22023';
  end if;

  select coalesce(nullif(o.timezone, ''), 'America/Sao_Paulo') into v_tz
    from public.organizations o where o.id = p_org;
  v_ini := p_de::timestamp at time zone v_tz;
  v_fim := (p_ate + 1)::timestamp at time zone v_tz;

  with vendas as (
    select v.id, v.created_at, v.status, v.subtotal_cents, v.desconto_cents, v.total_cents,
           v.contact_id, v.vendedor_user_id, v.cancelamento_motivo
      from public.clinica_vendas v
     where v.organization_id = p_org
       and v.created_at >= v_ini and v.created_at < v_fim
  ),
  vendedores as (
    select distinct on (u) u, public.fn_estoque_nome_do_usuario(u) as nome
      from (select vendedor_user_id as u from vendas where vendedor_user_id is not null) x
  ),
  itens as (
    select i.venda_id,
           string_agg(i.descricao || case when i.quantidade > 1 then ' ×' || i.quantidade else '' end, ' + '
                      order by i.posicao) as descricao,
           coalesce(sum(i.total_cents) filter (where i.tipo = 'pacote'), 0) as servicos_cents,
           coalesce(sum(i.total_cents) filter (where i.tipo = 'produto'), 0) as produtos_cents
      from public.clinica_venda_itens i
     where i.venda_id in (select id from vendas)
     group by i.venda_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'pagamento_id',        p.id,
           'venda_id',            v.id,
           'criado_em',           v.created_at,
           'data',                (v.created_at at time zone v_tz)::date,
           'venda_status',        v.status,
           'cancelamento_motivo', v.cancelamento_motivo,
           'cliente',             coalesce(nullif(btrim(c.name), ''), nullif(btrim(c.display_name), ''), c.phone_number, 'Sem nome'),
           'cliente_telefone',    c.phone_number,
           'vendedor',            vd.nome,
           'itens',               coalesce(it.descricao, '—'),
           'servicos_cents',      coalesce(it.servicos_cents, 0),
           'produtos_cents',      coalesce(it.produtos_cents, 0),
           'venda_subtotal_cents', v.subtotal_cents,
           'venda_desconto_cents', v.desconto_cents,
           'venda_total_cents',   v.total_cents,
           'forma',               p.forma,
           'parcelas',            p.parcelas,
           'valor_cents',         p.valor_cents,
           'primeiro_vencimento', p.primeiro_vencimento,
           'observacao',          p.observacao,
           'conferencia_status',  coalesce(cf.status, 'pendente'),
           'referencia',          cf.referencia,
           'motivo',              cf.motivo,
           'resposta',            cf.resposta,
           'atualizado_por',      case when cf.atualizado_por is not null then public.fn_estoque_nome_do_usuario(cf.atualizado_por) end,
           'atualizado_em',       cf.atualizado_em
         ) order by v.created_at desc, p.posicao), '[]'::jsonb)
    into v_linhas
    from vendas v
    join public.clinica_venda_pagamentos p on p.venda_id = v.id
    left join public.contacts c on c.id = v.contact_id
    left join vendedores vd on vd.u = v.vendedor_user_id
    left join itens it on it.venda_id = v.id
    left join public.clinica_conferencias cf on cf.pagamento_id = p.id;

  return jsonb_build_object(
    'de', p_de,
    'ate', p_ate,
    'permissoes', public.fn_clinica_financeiro_acesso(p_org),
    'linhas', v_linhas
  );
end;
$$;

revoke execute on function public.fn_clinica_extrato_vendas(uuid, date, date) from public, anon;
grant execute on function public.fn_clinica_extrato_vendas(uuid, date, date) to authenticated;

-- Histórico de um pagamento (trilha de auditoria), mais antigo primeiro.
create or replace function public.fn_clinica_conferencia_historico(p_org uuid, p_pagamento uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $$
begin
  if not (public.fn_clinica_financeiro_acesso(p_org) ->> 'ver')::boolean then
    raise exception 'clinica_sem_permissao' using errcode = '42501';
  end if;
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
             'id', e.id, 'acao', e.acao, 'status_de', e.status_de, 'status_para', e.status_para,
             'texto', e.texto, 'ator_nome', e.ator_nome, 'criado_em', e.criado_em
           ) order by e.criado_em), '[]'::jsonb)
      from public.clinica_conferencia_eventos e
     where e.organization_id = p_org and e.pagamento_id = p_pagamento
  );
end;
$$;

revoke execute on function public.fn_clinica_conferencia_historico(uuid, uuid) from public, anon;
grant execute on function public.fn_clinica_conferencia_historico(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 5. Ações (uma função, uma transação por chamada)
-- ---------------------------------------------------------------------------
create or replace function public.fn_clinica_conferencia_acao(
  p_org uuid,
  p_pagamentos uuid[],
  p_acao text,
  p_texto text
)
returns integer
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_acesso jsonb := public.fn_clinica_financeiro_acesso(p_org);
  v_texto text := nullif(btrim(coalesce(p_texto, '')), '');
  v_nome text := public.fn_estoque_nome_do_usuario(auth.uid());
  v_pag record;
  v_de text;
  v_para text;
  v_n integer := 0;
begin
  if p_acao is null or p_acao not in ('conferir', 'divergir', 'responder', 'desfazer') then
    raise exception 'clinica_conferencia_acao_invalida' using errcode = '22023';
  end if;
  if p_acao = 'responder' then
    if not (v_acesso ->> 'responder')::boolean then
      raise exception 'clinica_sem_permissao' using errcode = '42501';
    end if;
  elsif not (v_acesso ->> 'conferir')::boolean then
    raise exception 'clinica_sem_permissao' using errcode = '42501';
  end if;

  if p_pagamentos is null or cardinality(p_pagamentos) = 0 or cardinality(p_pagamentos) > 500 then
    raise exception 'clinica_conferencia_sem_linhas' using errcode = '22023';
  end if;
  if p_acao <> 'conferir' and cardinality(p_pagamentos) > 1 then
    raise exception 'clinica_conferencia_uma_por_vez' using errcode = '22023';
  end if;
  if p_acao in ('divergir', 'responder', 'desfazer') and char_length(coalesce(v_texto, '')) < 5 then
    raise exception 'clinica_conferencia_texto_obrigatorio' using errcode = '22023';
  end if;
  if char_length(coalesce(v_texto, '')) > 1000 then
    raise exception 'clinica_conferencia_texto_longo' using errcode = '22023';
  end if;

  for v_pag in
    select p.id, p.venda_id, p.forma, p.valor_cents,
           coalesce(cf.status, 'pendente') as status,
           coalesce(nullif(btrim(c.name), ''), nullif(btrim(c.display_name), ''), c.phone_number, 'cliente') as cliente
      from public.clinica_venda_pagamentos p
      join public.clinica_vendas v on v.id = p.venda_id
      left join public.contacts c on c.id = v.contact_id
      left join public.clinica_conferencias cf on cf.pagamento_id = p.id
     where p.organization_id = p_org and p.id = any (p_pagamentos)
     order by p.id
     for update of p
  loop
    v_de := v_pag.status;
    v_para := case p_acao
      when 'conferir'  then case when v_de in ('pendente', 'divergente', 'respondido') then 'conferido' end
      when 'divergir'  then case when v_de in ('pendente', 'conferido', 'respondido') then 'divergente' end
      when 'responder' then case when v_de = 'divergente' then 'respondido' end
      when 'desfazer'  then case when v_de = 'conferido' then 'pendente' end
    end;

    if v_para is null then
      -- Em lote (conferir), linha já conferida é pulada em silêncio; ação
      -- individual numa situação que não permite é erro.
      if p_acao = 'conferir' and v_de = 'conferido' then
        continue;
      end if;
      raise exception 'clinica_conferencia_transicao_invalida' using errcode = '55000';
    end if;

    insert into public.clinica_conferencias as cf
      (pagamento_id, organization_id, venda_id, status, referencia, motivo, resposta, atualizado_por, atualizado_em)
    values (v_pag.id, p_org, v_pag.venda_id, v_para,
            case when p_acao = 'conferir' then v_texto end,
            case when p_acao = 'divergir' then v_texto end,
            null, auth.uid(), now())
    on conflict (pagamento_id) do update
      set status = excluded.status,
          referencia = case when p_acao = 'conferir' then coalesce(excluded.referencia, cf.referencia) else cf.referencia end,
          motivo = case when p_acao = 'divergir' then excluded.motivo else cf.motivo end,
          resposta = case when p_acao = 'responder' then v_texto
                          when p_acao = 'divergir' then null
                          else cf.resposta end,
          atualizado_por = excluded.atualizado_por,
          atualizado_em = excluded.atualizado_em;

    insert into public.clinica_conferencia_eventos
      (organization_id, pagamento_id, acao, status_de, status_para, texto, ator, ator_nome)
    values (p_org, v_pag.id, p_acao, v_de, v_para, v_texto, auth.uid(), v_nome);

    -- Central: o aviso que vale é o do passo atual.
    update public.agent_inbox_items
       set status = 'resolved'
     where organization_id = p_org and ref_kind = 'clinica_conferencia'
       and ref_id = v_pag.id and status <> 'resolved';

    if p_acao = 'divergir' then
      insert into public.agent_inbox_items (organization_id, kind, severity, title, body, ref_kind, ref_id)
      values (p_org, 'clinica_conferencia', 'warn',
              'Financeiro apontou divergência: ' || v_pag.cliente || ' — R$ ' ||
                replace(to_char(v_pag.valor_cents / 100.0, 'FM999999990.00'), '.', ','),
              v_texto || E'\n\nO gerente precisa responder em Conferência de vendas.',
              'clinica_conferencia', v_pag.id);
    elsif p_acao = 'responder' then
      insert into public.agent_inbox_items (organization_id, kind, severity, title, body, ref_kind, ref_id)
      values (p_org, 'clinica_conferencia', 'info',
              'Gerente respondeu a divergência: ' || v_pag.cliente,
              v_texto || E'\n\nO financeiro confere de novo em Conferência de vendas.',
              'clinica_conferencia', v_pag.id);
    end if;

    v_n := v_n + 1;
  end loop;

  if v_n = 0 and p_acao <> 'conferir' then
    raise exception 'clinica_conferencia_nao_encontrada' using errcode = 'P0002';
  end if;
  return v_n;
end;
$$;

revoke execute on function public.fn_clinica_conferencia_acao(uuid, uuid[], text, text) from public, anon;
grant execute on function public.fn_clinica_conferencia_acao(uuid, uuid[], text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 6. Equipe financeira (dono)
-- ---------------------------------------------------------------------------
create or replace function public.fn_clinica_financeiro_equipe(p_org uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $$
begin
  if not (public.fn_clinica_financeiro_acesso(p_org) ->> 'gerenciar_equipe')::boolean then
    raise exception 'clinica_sem_permissao' using errcode = '42501';
  end if;
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
             'user_id', uo.user_id,
             'nome', public.fn_estoque_nome_do_usuario(uo.user_id),
             'papel', uo.role,
             'financeiro', m.user_id is not null
           ) order by public.fn_estoque_nome_do_usuario(uo.user_id)), '[]'::jsonb)
      from public.user_organizations uo
      left join public.clinica_financeiro_membros m
        on m.organization_id = uo.organization_id and m.user_id = uo.user_id
     where uo.organization_id = p_org and uo.accepted_at is not null
  );
end;
$$;

revoke execute on function public.fn_clinica_financeiro_equipe(uuid) from public, anon;
grant execute on function public.fn_clinica_financeiro_equipe(uuid) to authenticated;

create or replace function public.fn_clinica_financeiro_membro_definir(p_org uuid, p_user uuid, p_financeiro boolean)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  if not (public.fn_clinica_financeiro_acesso(p_org) ->> 'gerenciar_equipe')::boolean then
    raise exception 'clinica_sem_permissao' using errcode = '42501';
  end if;
  if not exists (select 1 from public.user_organizations
                  where organization_id = p_org and user_id = p_user and accepted_at is not null) then
    raise exception 'clinica_financeiro_nao_e_membro' using errcode = 'P0002';
  end if;

  if p_financeiro then
    insert into public.clinica_financeiro_membros (organization_id, user_id, criado_por)
    values (p_org, p_user, auth.uid())
    on conflict do nothing;
  else
    delete from public.clinica_financeiro_membros
     where organization_id = p_org and user_id = p_user;
  end if;
end;
$$;

revoke execute on function public.fn_clinica_financeiro_membro_definir(uuid, uuid, boolean) from public, anon;
grant execute on function public.fn_clinica_financeiro_membro_definir(uuid, uuid, boolean) to authenticated;

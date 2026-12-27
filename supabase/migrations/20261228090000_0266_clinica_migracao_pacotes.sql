-- 0266 — Módulos Clínica: pacotes vindos de OUTRO SISTEMA (migração Zandu/Uno).
--
-- Até aqui todo pacote nascia de uma venda confirmada no CRM (0232). Clínica que
-- chega de outro sistema já tem clientes no meio do tratamento: o saldo deles
-- tem que entrar EXATO, por serviço, com o contrato de origem — sem inventar
-- venda (sujaria faturamento, caixa e comissão).
--
-- Desenho (área de preparação → conferência → gravação, nunca direto):
--
--   clinica_migracao_lotes   um arquivo importado (capturado do sistema de origem).
--                            conferencia → gravado → desfeito.
--   clinica_migracao_itens   um pacote do sistema de origem, como veio + o que o
--                            banco resolveu (contato pelo celular, serviço pelo
--                            nome) + BLOQUEIOS (impedem gravar) e AVISOS (só
--                            informam: sem contrato, contrato não assinado…).
--
--   clinica_pacotes_cliente  ganha origem ('venda' | 'migracao'). Pacote migrado
--                            não tem venda; tem sistema + código de origem (único
--                            enquanto não cancelado → importar de novo não duplica)
--                            e o lote. A cópia (snapshot) guarda o pacote e o
--                            CONTRATO como estavam na origem (texto + assinatura),
--                            congelados.
--
-- Livro-razão: nada muda. O saldo migrado entra com os tipos que já existem:
--   compra (+comprado), ajuste (± ajustes da origem, com motivo) e consumo
--   (−consumido ANTES da migração, sem sessão, com motivo). Assim "usadas" e
--   "saldo" da view continuam certos e o histórico mostra de onde veio.
--
-- Desfazer = cancelar os pacotes do lote (movimento de cancelamento), só se
-- nenhum deles foi usado depois da gravação. Nada é apagado.
--
-- Só ACRESCENTA; o ALTER em clinica_pacotes_cliente afrouxa NOT NULL de
-- venda_id/venda_item_id, mas a nova CHECK exige os dois para origem 'venda'
-- (todas as linhas existentes) — a regra antiga continua valendo para venda.

-- ---------------------------------------------------------------------------
-- Área de preparação
-- ---------------------------------------------------------------------------
create table if not exists public.clinica_migracao_lotes (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  sistema text not null check (sistema in ('zandu', 'uno')),
  status text not null default 'conferencia' check (status in ('conferencia', 'gravado', 'desfeito')),
  arquivo_nome text not null check (char_length(arquivo_nome) between 1 and 200),
  capturado_em timestamptz not null,
  totais_origem jsonb not null default '{}'::jsonb,
  validade_meses integer not null default 12 check (validade_meses between 1 and 60),
  criado_por uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  gravado_em timestamptz,
  gravado_por uuid references auth.users(id) on delete set null,
  desfeito_em timestamptz,
  desfeito_por uuid references auth.users(id) on delete set null,
  desfeito_motivo text,
  constraint clinica_migracao_lotes_gravado_tem_data check ((status = 'conferencia') = (gravado_em is null)),
  constraint clinica_migracao_lotes_desfeito_tem_motivo
    check ((status = 'desfeito') = (desfeito_em is not null and desfeito_motivo is not null))
);

comment on table public.clinica_migracao_lotes is
  'Lote de migração de pacotes de outro sistema (Zandu/Uno): conferencia → gravado → desfeito. Escrita só por função. Migration 0266.';

create index if not exists idx_clinica_migracao_lotes_org on public.clinica_migracao_lotes (organization_id, created_at desc);

create table if not exists public.clinica_migracao_itens (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  lote_id uuid not null references public.clinica_migracao_lotes(id) on delete cascade,
  posicao integer not null,
  origem_ref text not null check (char_length(origem_ref) between 1 and 200),
  cliente jsonb not null,
  pacote jsonb not null,
  contrato jsonb,
  contact_id uuid references public.contacts(id),
  contato_por text check (contato_por in ('telefone', 'manual')),
  bloqueios text[] not null default '{}',
  avisos text[] not null default '{}',
  pacote_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint clinica_migracao_itens_ref_unica unique (lote_id, origem_ref),
  constraint clinica_migracao_itens_contato_coerente check ((contact_id is null) = (contato_por is null))
);

comment on table public.clinica_migracao_itens is
  'Pacote do sistema de origem na área de preparação: como veio + contato/serviço resolvidos + bloqueios/avisos. Migration 0266.';

create index if not exists idx_clinica_migracao_itens_lote on public.clinica_migracao_itens (lote_id, posicao);

-- ---------------------------------------------------------------------------
-- Pacote do cliente: origem
-- ---------------------------------------------------------------------------
alter table public.clinica_pacotes_cliente alter column venda_id drop not null;
alter table public.clinica_pacotes_cliente alter column venda_item_id drop not null;
alter table public.clinica_pacotes_cliente add column if not exists origem text not null default 'venda';
alter table public.clinica_pacotes_cliente add column if not exists origem_sistema text;
alter table public.clinica_pacotes_cliente add column if not exists origem_ref text;
alter table public.clinica_pacotes_cliente
  add column if not exists migracao_lote_id uuid references public.clinica_migracao_lotes(id);

alter table public.clinica_pacotes_cliente drop constraint if exists clinica_pacotes_cliente_origem_coerente;
alter table public.clinica_pacotes_cliente add constraint clinica_pacotes_cliente_origem_coerente check (
  (origem = 'venda'
     and venda_id is not null and venda_item_id is not null
     and origem_sistema is null and origem_ref is null and migracao_lote_id is null)
  or (origem = 'migracao'
     and venda_id is null and venda_item_id is null
     and origem_sistema in ('zandu', 'uno') and origem_ref is not null and migracao_lote_id is not null)
);

create unique index if not exists uq_clinica_pacotes_cliente_origem
  on public.clinica_pacotes_cliente (organization_id, origem_sistema, origem_ref)
  where origem = 'migracao' and status <> 'cancelado';

alter table public.clinica_migracao_itens drop constraint if exists clinica_migracao_itens_pacote_fk;
alter table public.clinica_migracao_itens
  add constraint clinica_migracao_itens_pacote_fk foreign key (pacote_id) references public.clinica_pacotes_cliente(id);

-- Guarda (0232) + as colunas de origem também são identidade (imutáveis).
create or replace function public.fn_clinica_pacote_guarda()
returns trigger
language plpgsql
set search_path to 'public'
as $$
begin
  if new.organization_id is distinct from old.organization_id
     or new.contact_id is distinct from old.contact_id
     or new.venda_id is distinct from old.venda_id
     or new.venda_item_id is distinct from old.venda_item_id
     or new.origem is distinct from old.origem
     or new.origem_sistema is distinct from old.origem_sistema
     or new.origem_ref is distinct from old.origem_ref
     or new.migracao_lote_id is distinct from old.migracao_lote_id
     or new.snapshot is distinct from old.snapshot
     or new.ativado_em is distinct from old.ativado_em
     or new.congelavel is distinct from old.congelavel
     or new.max_congelamento_dias is distinct from old.max_congelamento_dias
     or new.created_at is distinct from old.created_at
     or new.expira_em < old.expira_em
     or new.dias_congelados < old.dias_congelados then
    raise exception 'clinica_pacote_imutavel' using errcode = '55000';
  end if;
  if new.status is distinct from old.status and not (
       (old.status = 'ativo' and new.status in ('congelado', 'cancelado'))
    or (old.status = 'congelado' and new.status in ('ativo', 'cancelado'))
  ) then
    raise exception 'clinica_pacote_transicao_invalida' using errcode = '55000';
  end if;
  return new;
end;
$$;

revoke execute on function public.fn_clinica_pacote_guarda() from public, anon;

-- ---------------------------------------------------------------------------
-- RLS: área de preparação só para gerente+ (tem texto de contrato e telefone).
-- ---------------------------------------------------------------------------
alter table public.clinica_migracao_lotes enable row level security;
alter table public.clinica_migracao_itens enable row level security;

drop policy if exists clinica_migracao_lotes_select on public.clinica_migracao_lotes;
create policy clinica_migracao_lotes_select on public.clinica_migracao_lotes for select
  using (
    organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes'))
    and (public.fn_is_platform_admin() or public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists clinica_migracao_itens_select on public.clinica_migracao_itens;
create policy clinica_migracao_itens_select on public.clinica_migracao_itens for select
  using (
    organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes'))
    and (public.fn_is_platform_admin() or public.fn_role_at_least(organization_id, 'manager'))
  );

revoke all on public.clinica_migracao_lotes from anon;
revoke all on public.clinica_migracao_itens from anon;
revoke insert, update, delete on public.clinica_migracao_lotes from authenticated;
revoke insert, update, delete on public.clinica_migracao_itens from authenticated;

-- ---------------------------------------------------------------------------
-- Resolução e conferência de UM item (contato, serviços, saldo, avisos).
-- Chamada pela preparação e de novo antes de gravar (o banco pode ter mudado).
-- ---------------------------------------------------------------------------
create or replace function public.fn_clinica_migracao_conferir_item(p_item uuid)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  it public.clinica_migracao_itens%rowtype;
  v_sistema text;
  v_bloq text[] := '{}';
  v_avisos text[] := '{}';
  v_contato uuid;
  v_contato_por text;
  v_n integer;
  v_srv jsonb;
  v_nome text;
  v_comprado integer;
  v_ajustes integer;
  v_consumido integer;
  v_agendado integer;
  v_a_agendar integer;
  v_saldo_total integer := 0;
  v_vistos text[] := '{}';
begin
  select * into it from public.clinica_migracao_itens where id = p_item for update;
  if not found then
    raise exception 'clinica_migracao_item_nao_encontrado' using errcode = 'P0002';
  end if;
  select sistema into v_sistema from public.clinica_migracao_lotes where id = it.lote_id;

  -- Contato: escolhido à mão vale (se ainda existe e não foi fundido); senão pelo celular.
  v_contato := null;
  v_contato_por := null;
  if it.contato_por = 'manual' and exists (
       select 1 from public.contacts c
        where c.id = it.contact_id and c.organization_id = it.organization_id and c.is_merged_into is null) then
    v_contato := it.contact_id;
    v_contato_por := 'manual';
  else
    select count(*), min(c.id::text)::uuid
      into v_n, v_contato
      from public.contacts c
     where c.organization_id = it.organization_id
       and c.is_merged_into is null
       and c.phone_number = any (public.fn_telefone_variantes(it.cliente ->> 'telefone'));
    if v_n = 0 then
      v_contato := null;
      v_bloq := array_append(v_bloq, 'sem_contato');
    elsif v_n > 1 then
      v_contato := null;
      v_bloq := array_append(v_bloq, 'contato_ambiguo');
    else
      v_contato_por := 'telefone';
    end if;
  end if;

  -- Serviços: nome igual a um tipo de agendamento da clínica; conta fechada.
  if jsonb_typeof(it.pacote -> 'servicos') <> 'array' or jsonb_array_length(it.pacote -> 'servicos') = 0 then
    v_bloq := array_append(v_bloq, 'sem_servicos');
  else
    for v_srv in select * from jsonb_array_elements(it.pacote -> 'servicos') loop
      v_nome := btrim(coalesce(v_srv ->> 'servico', ''));
      v_comprado := coalesce((v_srv ->> 'comprado')::integer, 0);
      v_ajustes := coalesce((v_srv ->> 'ajustes')::integer, 0);
      v_consumido := coalesce((v_srv ->> 'consumido')::integer, 0);
      v_agendado := coalesce((v_srv ->> 'agendado')::integer, 0);
      v_a_agendar := coalesce((v_srv ->> 'a_agendar')::integer, 0);
      if lower(v_nome) = any (v_vistos) then
        v_bloq := array_append(v_bloq, 'servico_repetido:' || v_nome);
      end if;
      v_vistos := array_append(v_vistos, lower(v_nome));
      if not exists (
           select 1 from public.calendar_event_types t
            where t.organization_id = it.organization_id and lower(btrim(t.name)) = lower(v_nome)) then
        v_bloq := array_append(v_bloq, 'servico_desconhecido:' || v_nome);
      end if;
      if v_comprado <= 0 or v_consumido < 0 or v_agendado < 0 or v_a_agendar < 0
         or v_comprado + v_ajustes - v_consumido <> v_agendado + v_a_agendar then
        v_bloq := array_append(v_bloq, 'saldo_divergente:' || v_nome);
      end if;
      v_saldo_total := v_saldo_total + greatest(v_comprado + v_ajustes - v_consumido, 0);
    end loop;
    if v_saldo_total = 0 then
      v_bloq := array_append(v_bloq, 'sem_saldo');
    end if;
  end if;

  if it.pacote_id is null and exists (
       select 1 from public.clinica_pacotes_cliente p
        where p.organization_id = it.organization_id and p.origem = 'migracao'
          and p.origem_sistema = v_sistema and p.origem_ref = it.origem_ref and p.status <> 'cancelado') then
    v_bloq := array_append(v_bloq, 'ja_migrado');
  end if;

  if it.contrato is null or jsonb_typeof(it.contrato) <> 'object' then
    v_avisos := array_append(v_avisos, 'sem_contrato');
  else
    if nullif(it.contrato #>> '{assinatura,assinado_em}', '') is null then
      v_avisos := array_append(v_avisos, 'contrato_nao_assinado');
    end if;
    if coalesce((it.contrato ->> 'outros_contratos')::integer, 0) > 0 then
      v_avisos := array_append(v_avisos, 'contratos_duplicados');
    end if;
  end if;

  update public.clinica_migracao_itens
     set contact_id = v_contato, contato_por = v_contato_por, bloqueios = v_bloq, avisos = v_avisos, updated_at = now()
   where id = p_item;
end;
$$;

revoke execute on function public.fn_clinica_migracao_conferir_item(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Preparar: recebe o arquivo (formato deskcomm.migracao.v1) e cria o lote.
-- ---------------------------------------------------------------------------
create or replace function public.fn_clinica_migracao_preparar(p_org uuid, p_dados jsonb)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_lote uuid;
  v_item jsonb;
  v_pos integer := 0;
  v_id uuid;
begin
  perform public.fn_clinica_exigir_acesso(p_org, 'manager');
  if p_dados ->> 'formato' is distinct from 'deskcomm.migracao.v1'
     or p_dados ->> 'sistema' not in ('zandu', 'uno')
     or jsonb_typeof(p_dados -> 'itens') <> 'array'
     or jsonb_array_length(p_dados -> 'itens') = 0
     or jsonb_array_length(p_dados -> 'itens') > 5000
     or nullif(p_dados ->> 'capturado_em', '') is null then
    raise exception 'clinica_migracao_arquivo_invalido' using errcode = '22023';
  end if;

  insert into public.clinica_migracao_lotes (organization_id, sistema, arquivo_nome, capturado_em, totais_origem, validade_meses, criado_por)
  values (p_org, p_dados ->> 'sistema', left(coalesce(nullif(btrim(p_dados ->> 'arquivo_nome'), ''), 'arquivo'), 200),
          (p_dados ->> 'capturado_em')::timestamptz, coalesce(p_dados -> 'totais_origem', '{}'::jsonb),
          coalesce((p_dados ->> 'validade_meses')::integer, 12), auth.uid())
  returning id into v_lote;

  for v_item in select * from jsonb_array_elements(p_dados -> 'itens') loop
    v_pos := v_pos + 1;
    if nullif(btrim(v_item ->> 'origem_ref'), '') is null
       or jsonb_typeof(v_item -> 'cliente') <> 'object'
       or jsonb_typeof(v_item -> 'pacote') <> 'object' then
      raise exception 'clinica_migracao_arquivo_invalido' using errcode = '22023';
    end if;
    insert into public.clinica_migracao_itens (organization_id, lote_id, posicao, origem_ref, cliente, pacote, contrato)
    values (p_org, v_lote, v_pos, btrim(v_item ->> 'origem_ref'), v_item -> 'cliente', v_item -> 'pacote',
            case when jsonb_typeof(v_item -> 'contrato') = 'object' then v_item -> 'contrato' end)
    returning id into v_id;
    perform public.fn_clinica_migracao_conferir_item(v_id);
  end loop;
  return v_lote;
end;
$$;

revoke execute on function public.fn_clinica_migracao_preparar(uuid, jsonb) from public, anon;
grant execute on function public.fn_clinica_migracao_preparar(uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- Escolher o contato à mão (duplicado, celular diferente…) e reconferir.
-- ---------------------------------------------------------------------------
create or replace function public.fn_clinica_migracao_definir_contato(p_org uuid, p_item uuid, p_contato uuid)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  perform public.fn_clinica_exigir_acesso(p_org, 'manager');
  if not exists (
       select 1 from public.clinica_migracao_itens i
         join public.clinica_migracao_lotes l on l.id = i.lote_id
        where i.id = p_item and i.organization_id = p_org and l.status = 'conferencia' and i.pacote_id is null) then
    raise exception 'clinica_migracao_item_nao_encontrado' using errcode = 'P0002';
  end if;
  if not exists (
       select 1 from public.contacts c where c.id = p_contato and c.organization_id = p_org and c.is_merged_into is null) then
    raise exception 'clinica_migracao_contato_invalido' using errcode = '23514';
  end if;
  update public.clinica_migracao_itens set contact_id = p_contato, contato_por = 'manual', updated_at = now() where id = p_item;
  perform public.fn_clinica_migracao_conferir_item(p_item);
end;
$$;

revoke execute on function public.fn_clinica_migracao_definir_contato(uuid, uuid, uuid) from public, anon;
grant execute on function public.fn_clinica_migracao_definir_contato(uuid, uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Gravar: tudo numa transação. Reconfere cada item; grava só os sem bloqueio.
-- ---------------------------------------------------------------------------
create or replace function public.fn_clinica_migracao_gravar(p_org uuid, p_lote uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  l public.clinica_migracao_lotes%rowtype;
  it public.clinica_migracao_itens%rowtype;
  v_srv jsonb;
  v_pacote uuid;
  v_saldo uuid;
  v_tipo uuid;
  v_pos integer;
  v_comprado integer;
  v_ajustes integer;
  v_consumido integer;
  v_compra timestamptz;
  v_expira timestamptz;
  v_gravados integer := 0;
  v_pulados integer := 0;
  v_sessoes integer := 0;
  v_rotulo text;
begin
  perform public.fn_clinica_exigir_acesso(p_org, 'manager');
  select * into l from public.clinica_migracao_lotes where id = p_lote and organization_id = p_org for update;
  if not found then
    raise exception 'clinica_migracao_lote_nao_encontrado' using errcode = 'P0002';
  end if;
  if l.status <> 'conferencia' then
    raise exception 'clinica_migracao_lote_estado_invalido' using errcode = '55000';
  end if;
  v_rotulo := case l.sistema when 'zandu' then 'Zandu' else 'Uno' end;
  v_expira := now() + make_interval(months => l.validade_meses);

  for it in select * from public.clinica_migracao_itens where lote_id = p_lote and pacote_id is null order by posicao loop
    perform public.fn_clinica_migracao_conferir_item(it.id);
    select * into it from public.clinica_migracao_itens where id = it.id;
    if cardinality(it.bloqueios) > 0 then
      v_pulados := v_pulados + 1;
      continue;
    end if;

    v_compra := least(coalesce(nullif(it.pacote ->> 'compra_em', '')::timestamptz, now()), now());
    insert into public.clinica_pacotes_cliente (
      organization_id, contact_id, origem, origem_sistema, origem_ref, migracao_lote_id,
      nome, status, ativado_em, expira_em, congelavel, snapshot)
    values (
      p_org, it.contact_id, 'migracao', l.sistema, it.origem_ref, p_lote,
      left(coalesce(nullif(btrim(it.pacote ->> 'nome'), ''), 'Pacote migrado do ' || v_rotulo), 200),
      'ativo', v_compra, greatest(v_expira, v_compra + interval '1 day'), false,
      jsonb_build_object(
        'origem', 'migracao', 'sistema', l.sistema, 'origem_ref', it.origem_ref, 'lote_id', p_lote,
        'capturado_em', l.capturado_em, 'validade_meses', l.validade_meses,
        'cliente', it.cliente, 'pacote', it.pacote, 'contrato', it.contrato, 'avisos', to_jsonb(it.avisos)))
    returning id into v_pacote;

    v_pos := 0;
    for v_srv in select * from jsonb_array_elements(it.pacote -> 'servicos') loop
      v_comprado := (v_srv ->> 'comprado')::integer;
      v_ajustes := coalesce((v_srv ->> 'ajustes')::integer, 0);
      v_consumido := coalesce((v_srv ->> 'consumido')::integer, 0);
      select t.id into v_tipo from public.calendar_event_types t
       where t.organization_id = p_org and lower(btrim(t.name)) = lower(btrim(v_srv ->> 'servico'))
       order by t.created_at limit 1;
      insert into public.clinica_pacote_saldos (organization_id, pacote_id, event_type_id, servico_nome, quantidade_contratada, valor_unitario_cents, posicao)
      values (p_org, v_pacote, v_tipo, btrim(v_srv ->> 'servico'), v_comprado,
              greatest(coalesce((v_srv ->> 'valor_unitario_cents')::bigint, 0), 0), v_pos)
      returning id into v_saldo;
      v_pos := v_pos + 1;

      insert into public.clinica_pacote_movimentos (organization_id, pacote_id, saldo_id, tipo, quantidade, motivo, criado_por)
      values (p_org, v_pacote, v_saldo, 'compra', v_comprado,
              'Comprado no ' || v_rotulo || ' em ' || to_char(v_compra at time zone 'America/Sao_Paulo', 'DD/MM/YYYY') || ' (migração)', auth.uid());
      if v_ajustes <> 0 then
        insert into public.clinica_pacote_movimentos (organization_id, pacote_id, saldo_id, tipo, quantidade, motivo, criado_por)
        values (p_org, v_pacote, v_saldo, 'ajuste', v_ajustes, 'Ajuste feito no ' || v_rotulo || ' antes da migração', auth.uid());
      end if;
      if v_consumido > 0 then
        insert into public.clinica_pacote_movimentos (organization_id, pacote_id, saldo_id, tipo, quantidade, motivo, criado_por)
        values (p_org, v_pacote, v_saldo, 'consumo', -v_consumido, 'Consumido no ' || v_rotulo || ' antes da migração', auth.uid());
      end if;
      v_sessoes := v_sessoes + v_comprado + v_ajustes - v_consumido;
    end loop;

    insert into public.clinica_pacote_eventos (organization_id, pacote_id, tipo, motivo, payload, ator_user_id)
    values (p_org, v_pacote, 'ativado', 'Migrado do ' || v_rotulo,
            jsonb_build_object('origem', 'migracao', 'sistema', l.sistema, 'origem_ref', it.origem_ref, 'lote_id', p_lote,
                               'avisos', to_jsonb(it.avisos)), auth.uid());
    update public.clinica_migracao_itens set pacote_id = v_pacote, updated_at = now() where id = it.id;
    v_gravados := v_gravados + 1;
  end loop;

  update public.clinica_migracao_lotes set status = 'gravado', gravado_em = now(), gravado_por = auth.uid() where id = p_lote;
  return jsonb_build_object('gravados', v_gravados, 'pulados', v_pulados, 'sessoes', v_sessoes);
end;
$$;

revoke execute on function public.fn_clinica_migracao_gravar(uuid, uuid) from public, anon;
grant execute on function public.fn_clinica_migracao_gravar(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Desfazer: cancela os pacotes do lote — só se nenhum foi usado depois.
-- ---------------------------------------------------------------------------
create or replace function public.fn_clinica_migracao_desfazer(p_org uuid, p_lote uuid, p_motivo text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  l public.clinica_migracao_lotes%rowtype;
  v_pacote uuid;
  r record;
  v_cancelados integer := 0;
begin
  perform public.fn_clinica_exigir_acesso(p_org, 'manager');
  perform public.fn_clinica_pacote_exigir_motivo(p_motivo);
  select * into l from public.clinica_migracao_lotes where id = p_lote and organization_id = p_org for update;
  if not found then
    raise exception 'clinica_migracao_lote_nao_encontrado' using errcode = 'P0002';
  end if;
  if l.status <> 'gravado' then
    raise exception 'clinica_migracao_lote_estado_invalido' using errcode = '55000';
  end if;

  -- Usado depois da gravação = qualquer movimento além dos da migração, ou
  -- pacote já mexido (congelado, cancelado à parte).
  if exists (
       select 1 from public.clinica_pacote_movimentos m
         join public.clinica_pacotes_cliente p on p.id = m.pacote_id
        where p.migracao_lote_id = p_lote
          and (m.sessao_id is not null or m.created_at > l.gravado_em))
     or exists (
       select 1 from public.clinica_pacote_eventos e
         join public.clinica_pacotes_cliente p on p.id = e.pacote_id
        where p.migracao_lote_id = p_lote and e.tipo <> 'ativado')
     or exists (
       select 1 from public.clinica_pacotes_cliente p
        where p.migracao_lote_id = p_lote and p.status <> 'ativo') then
    raise exception 'clinica_migracao_pacote_em_uso' using errcode = '55000';
  end if;

  for v_pacote in
    select id from public.clinica_pacotes_cliente where migracao_lote_id = p_lote and status <> 'cancelado' for update
  loop
    for r in select saldo_id, saldo from public.clinica_pacote_saldos_atuais where pacote_id = v_pacote and saldo > 0 loop
      insert into public.clinica_pacote_movimentos (organization_id, pacote_id, saldo_id, tipo, quantidade, motivo, criado_por)
      values (p_org, v_pacote, r.saldo_id, 'cancelamento', -r.saldo, 'Migração desfeita: ' || btrim(p_motivo), auth.uid());
    end loop;
    update public.clinica_pacotes_cliente
       set status = 'cancelado', congelado_desde = null, cancelado_em = now(),
           cancelado_motivo = 'Migração desfeita: ' || btrim(p_motivo), updated_at = now()
     where id = v_pacote;
    insert into public.clinica_pacote_eventos (organization_id, pacote_id, tipo, motivo, payload, ator_user_id)
    values (p_org, v_pacote, 'cancelado', 'Migração desfeita: ' || btrim(p_motivo),
            jsonb_build_object('origem', 'migracao', 'lote_id', p_lote), auth.uid());
    v_cancelados := v_cancelados + 1;
  end loop;

  update public.clinica_migracao_lotes
     set status = 'desfeito', desfeito_em = now(), desfeito_por = auth.uid(), desfeito_motivo = btrim(p_motivo)
   where id = p_lote;
  return jsonb_build_object('cancelados', v_cancelados);
end;
$$;

revoke execute on function public.fn_clinica_migracao_desfazer(uuid, uuid, text) from public, anon;
grant execute on function public.fn_clinica_migracao_desfazer(uuid, uuid, text) to authenticated;

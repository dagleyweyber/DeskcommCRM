-- 0283 — Financeiro F2b: cartões de crédito e empréstimos/financiamentos.
--
-- Briefing v0.3 §3.10 e §3.11 (aprovado 2026-12-29).
--
-- CARTÕES
--   O cartão NÃO é uma conta: a compra no cartão é uma despesa PENDENTE na conta
--   que paga a fatura, com vencimento = vencimento da fatura. Assim:
--     * DRE por competência pega a compra na data da compra, com a categoria dela;
--     * DRE por caixa e fluxo de caixa pegam no dia em que a fatura é paga;
--     * o saldo da conta só cai quando a fatura é paga.
--   Pagar a fatura = marcar todos os itens dela como pagos de uma vez. Se o valor
--   da fatura for maior que a soma dos itens lançados, a diferença vira um item
--   "restante não detalhado" na categoria padrão do cartão (quem não detalha a
--   fatura lança só o total). Cartão de sócio = titular 'terceiro': a fatura paga
--   é o reembolso ao sócio.
--   Compra parcelada: uma parcela por fatura, centavos que sobram na 1ª.
--   Compra no dia do fechamento vai para a fatura seguinte.
--
-- EMPRÉSTIMOS
--   O cronograma (Price, SAC ou parcela informada) é calculado na tela
--   (lib/financeiro/emprestimos.ts, testado) e conferido aqui: soma do principal
--   = valor contratado, parcelas numeradas 1..N com vencimento crescente.
--   Cada parcela vira até 2 lançamentos pendentes: principal (amortização) e
--   juros (despesa financeira), cada um na sua categoria — o painel executivo
--   (F3) tira a amortização do EBITDA. Sem categoria de juros, a parcela vai
--   inteira numa linha só. Parcelas pagas antes de usar o sistema entram como
--   "quitadas fora" (sem lançamento). Saldo devedor é calculado, nunca gravado.
--
-- Mexe em funções existentes (create or replace, mesma assinatura):
--   fn_fin_pagar, fn_fin_estornar  → recusam item de fatura (paga-se pela fatura)
--   fn_fin_salvar_conta            → não desativa conta usada por cartão/empréstimo ativo
--
-- ⚠️ Tem DROP CONSTRAINT (CHECK de origem_tipo): rodar no SQL Editor.
-- Pode rodar ANTES da imagem: a tela atual não chama nada daqui e as travas novas
-- só valem para itens de cartão, que ainda não existem.

begin;

-- ---------------------------------------------------------------------------
-- 0. fin_lancamentos: novas origens + vínculo com a fatura
-- ---------------------------------------------------------------------------
alter table public.fin_lancamentos drop constraint if exists fin_lancamentos_origem_tipo_check;
alter table public.fin_lancamentos add constraint fin_lancamentos_origem_tipo_check
  check (origem_tipo is null or origem_tipo in
    ('venda','sangria','caixa','manual','csv','agente_ia','cartao','emprestimo'));

-- ---------------------------------------------------------------------------
-- 1. fin_cartoes
-- ---------------------------------------------------------------------------
create table if not exists public.fin_cartoes (
  id                  uuid primary key default gen_random_uuid(),
  organization_id     uuid not null references public.organizations(id) on delete cascade,
  nome                text not null check (char_length(btrim(nome)) between 2 and 80),
  bandeira            text check (bandeira is null or bandeira in
                        ('visa','mastercard','elo','amex','hipercard','outra')),
  final               text check (final is null or final ~ '^\d{4}$'),
  titular             text not null default 'empresa' check (titular in ('empresa','terceiro')),
  titular_nome        text check (titular_nome is null or char_length(btrim(titular_nome)) between 2 and 120),
  conta_pagamento_id  uuid not null references public.fin_contas_bancarias(id),
  categoria_padrao_id uuid references public.fin_plano_contas(id),
  dia_fechamento      integer not null check (dia_fechamento between 1 and 31),
  dia_vencimento      integer not null check (dia_vencimento between 1 and 31),
  limite_cents        bigint check (limite_cents is null or limite_cents > 0),
  ativo               boolean not null default true,
  created_by          uuid references auth.users(id) on delete set null,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  constraint fin_cartoes_terceiro_tem_nome check (titular = 'empresa' or titular_nome is not null)
);

comment on table public.fin_cartoes is
  'Cartões de crédito (da empresa ou de terceiro/sócio). Escrita só por fn_fin_*. Migration 0283.';

create unique index if not exists uq_fin_cartoes_nome
  on public.fin_cartoes (organization_id, lower(btrim(nome))) where ativo = true;

alter table public.fin_cartoes enable row level security;
drop policy if exists fin_cartoes_select on public.fin_cartoes;
create policy fin_cartoes_select on public.fin_cartoes for select
  using (organization_id in (select public.fn_orgs_com_modulo('financeiro')));
revoke all on table public.fin_cartoes from anon;
revoke insert, update, delete, truncate on table public.fin_cartoes from authenticated;

-- ---------------------------------------------------------------------------
-- 2. fin_faturas_cartao — uma por cartão e mês de vencimento
-- ---------------------------------------------------------------------------
create table if not exists public.fin_faturas_cartao (
  id                    uuid primary key default gen_random_uuid(),
  organization_id       uuid not null references public.organizations(id) on delete cascade,
  cartao_id             uuid not null references public.fin_cartoes(id),
  competencia           date not null check (extract(day from competencia) = 1),
  fechamento            date not null,
  vencimento            date not null,
  valor_informado_cents bigint check (valor_informado_cents is null or valor_informado_cents >= 0),
  status                text not null default 'aberta' check (status in ('aberta','paga')),
  paga_em               date,
  valor_pago_cents      bigint,
  conta_pagamento_id    uuid references public.fin_contas_bancarias(id),
  observacoes           text,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  constraint fin_faturas_paga_completa
    check (status <> 'paga' or (paga_em is not null and valor_pago_cents is not null and conta_pagamento_id is not null)),
  constraint fin_faturas_datas check (fechamento <= vencimento)
);

comment on table public.fin_faturas_cartao is
  'Fatura mensal do cartão (competência = mês do vencimento). Itens = fin_lancamentos.fatura_id. Migration 0283.';

create unique index if not exists uq_fin_faturas_cartao_mes
  on public.fin_faturas_cartao (cartao_id, competencia);
create index if not exists idx_fin_faturas_cartao_org
  on public.fin_faturas_cartao (organization_id, competencia desc);

alter table public.fin_faturas_cartao enable row level security;
drop policy if exists fin_faturas_cartao_select on public.fin_faturas_cartao;
create policy fin_faturas_cartao_select on public.fin_faturas_cartao for select
  using (organization_id in (select public.fn_orgs_com_modulo('financeiro')));
revoke all on table public.fin_faturas_cartao from anon;
revoke insert, update, delete, truncate on table public.fin_faturas_cartao from authenticated;

alter table public.fin_lancamentos
  add column if not exists fatura_id uuid references public.fin_faturas_cartao(id);
create index if not exists idx_fin_lancamentos_fatura
  on public.fin_lancamentos (fatura_id) where fatura_id is not null;

-- ---------------------------------------------------------------------------
-- 3. fin_emprestimos + fin_emprestimo_parcelas
-- ---------------------------------------------------------------------------
create table if not exists public.fin_emprestimos (
  id                     uuid primary key default gen_random_uuid(),
  organization_id        uuid not null references public.organizations(id) on delete cascade,
  credor                 text not null check (char_length(btrim(credor)) between 2 and 120),
  descricao              text check (descricao is null or char_length(descricao) <= 300),
  modalidade             text not null default 'emprestimo' check (modalidade in ('emprestimo','financiamento')),
  valor_contratado_cents bigint not null check (valor_contratado_cents > 0),
  taxa_mensal_pct        numeric(9,6) check (taxa_mensal_pct is null or taxa_mensal_pct >= 0),
  sistema                text not null check (sistema in ('price','sac','parcela_fixa','manual')),
  numero_parcelas        integer not null check (numero_parcelas between 1 and 480),
  data_contratacao       date,
  conta_pagamento_id     uuid not null references public.fin_contas_bancarias(id),
  categoria_principal_id uuid not null references public.fin_plano_contas(id),
  categoria_juros_id     uuid references public.fin_plano_contas(id),
  status                 text not null default 'ativo' check (status in ('ativo','quitado','cancelado')),
  encerrado_em           date,
  motivo_encerramento    text,
  idempotency_key        uuid not null,
  created_by             uuid references auth.users(id) on delete set null,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  constraint fin_emprestimos_encerrado check ((status = 'ativo') = (encerrado_em is null))
);

comment on table public.fin_emprestimos is
  'Contratos de empréstimo/financiamento. Saldo devedor é calculado pelas parcelas. Migration 0283.';

create unique index if not exists uq_fin_emprestimos_idem
  on public.fin_emprestimos (organization_id, idempotency_key);
create index if not exists idx_fin_emprestimos_org
  on public.fin_emprestimos (organization_id, status);

create table if not exists public.fin_emprestimo_parcelas (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  emprestimo_id   uuid not null references public.fin_emprestimos(id),
  numero          integer not null check (numero >= 1),
  vencimento      date not null,
  principal_cents bigint not null check (principal_cents >= 0),
  juros_cents     bigint not null check (juros_cents >= 0),
  quitada_fora    boolean not null default false,
  created_at      timestamptz not null default now(),
  constraint fin_emprestimo_parcelas_valor check (principal_cents + juros_cents > 0)
);

comment on table public.fin_emprestimo_parcelas is
  'Cronograma do empréstimo. Lançamentos: origem_tipo emprestimo, origem_id = parcela. Migration 0283.';

create unique index if not exists uq_fin_emprestimo_parcelas_numero
  on public.fin_emprestimo_parcelas (emprestimo_id, numero);

alter table public.fin_emprestimos enable row level security;
drop policy if exists fin_emprestimos_select on public.fin_emprestimos;
create policy fin_emprestimos_select on public.fin_emprestimos for select
  using (organization_id in (select public.fn_orgs_com_modulo('financeiro')));
revoke all on table public.fin_emprestimos from anon;
revoke insert, update, delete, truncate on table public.fin_emprestimos from authenticated;

alter table public.fin_emprestimo_parcelas enable row level security;
drop policy if exists fin_emprestimo_parcelas_select on public.fin_emprestimo_parcelas;
create policy fin_emprestimo_parcelas_select on public.fin_emprestimo_parcelas for select
  using (organization_id in (select public.fn_orgs_com_modulo('financeiro')));
revoke all on table public.fin_emprestimo_parcelas from anon;
revoke insert, update, delete, truncate on table public.fin_emprestimo_parcelas from authenticated;

-- ---------------------------------------------------------------------------
-- 4. Datas da fatura (espelho de lib/financeiro/cartoes.ts — manter iguais)
-- ---------------------------------------------------------------------------
-- Competência = 1º dia do mês do vencimento. Dia 31 vira o último dia do mês.
-- Fechamento no mesmo mês do vencimento quando o dia de fechamento é menor que
-- o de vencimento; senão no mês anterior.
create or replace function public.fn_fin_fatura_datas(p_dia_fech integer, p_dia_venc integer, p_competencia date)
returns table (fechamento date, vencimento date)
language sql
immutable
set search_path to 'public'
as $$
  with m as (
    select date_trunc('month', p_competencia)::date as mes_venc,
           case when p_dia_fech < p_dia_venc
                then date_trunc('month', p_competencia)::date
                else (date_trunc('month', p_competencia) - interval '1 month')::date end as mes_fech
  )
  select
    make_date(extract(year from mes_fech)::int, extract(month from mes_fech)::int,
              least(p_dia_fech, extract(day from (mes_fech + interval '1 month' - interval '1 day'))::int)),
    make_date(extract(year from mes_venc)::int, extract(month from mes_venc)::int,
              least(p_dia_venc, extract(day from (mes_venc + interval '1 month' - interval '1 day'))::int))
  from m;
$$;

-- Fatura em que cai uma compra: a primeira cujo fechamento é DEPOIS da data
-- (compra no dia do fechamento já vai para a seguinte).
create or replace function public.fn_fin_fatura_da_compra(p_dia_fech integer, p_dia_venc integer, p_data date)
returns date
language plpgsql
immutable
set search_path to 'public'
as $$
declare
  v_comp date := date_trunc('month', p_data)::date;
  v_fech date;
begin
  for i in 1..3 loop
    select d.fechamento into v_fech from public.fn_fin_fatura_datas(p_dia_fech, p_dia_venc, v_comp) d;
    if p_data < v_fech then
      return v_comp;
    end if;
    v_comp := (v_comp + interval '1 month')::date;
  end loop;
  return v_comp;
end;
$$;

revoke execute on function public.fn_fin_fatura_datas(integer, integer, date) from public, anon;
revoke execute on function public.fn_fin_fatura_da_compra(integer, integer, date) from public, anon;
grant execute on function public.fn_fin_fatura_datas(integer, integer, date) to authenticated, service_role;
grant execute on function public.fn_fin_fatura_da_compra(integer, integer, date) to authenticated, service_role;

-- Acha ou cria a fatura do mês e a devolve TRAVADA (for update). Interna.
create or replace function public.fn_fin_fatura_travar(p_org uuid, p_cartao uuid, p_competencia date)
returns public.fin_faturas_cartao
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_cartao public.fin_cartoes;
  v_fatura public.fin_faturas_cartao;
  v_fech date;
  v_venc date;
begin
  select * into v_cartao from public.fin_cartoes where id = p_cartao and organization_id = p_org;
  if not found then
    raise exception 'fin_cartao_nao_encontrado' using errcode = 'P0002';
  end if;

  select d.fechamento, d.vencimento into v_fech, v_venc
    from public.fn_fin_fatura_datas(v_cartao.dia_fechamento, v_cartao.dia_vencimento, p_competencia) d;

  insert into public.fin_faturas_cartao (organization_id, cartao_id, competencia, fechamento, vencimento)
  values (p_org, p_cartao, date_trunc('month', p_competencia)::date, v_fech, v_venc)
  on conflict (cartao_id, competencia) do nothing;

  select * into v_fatura from public.fin_faturas_cartao
   where cartao_id = p_cartao and competencia = date_trunc('month', p_competencia)::date
   for update;
  return v_fatura;
end;
$$;

revoke execute on function public.fn_fin_fatura_travar(uuid, uuid, date) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5. fn_fin_salvar_cartao (manager+)
-- ---------------------------------------------------------------------------
-- p_dados: { id?, nome, bandeira?, final?, titular, titular_nome?, conta_pagamento_id,
--            categoria_padrao_id?, dia_fechamento, dia_vencimento, limite_cents?, ativo? }
-- Dias novos valem para as faturas que ainda não existem; as já abertas mantêm as datas.
create or replace function public.fn_fin_salvar_cartao(p_org uuid, p_dados jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_id uuid := (p_dados->>'id')::uuid;
  v_conta uuid := (p_dados->>'conta_pagamento_id')::uuid;
  v_cat uuid := (p_dados->>'categoria_padrao_id')::uuid;
  v_titular text := coalesce(p_dados->>'titular', 'empresa');
  v_titular_nome text := nullif(btrim(p_dados->>'titular_nome'), '');
begin
  perform public.fn_fin_exigir_acesso(p_org, 'manager');

  if not exists (
    select 1 from public.fin_contas_bancarias
     where id = v_conta and organization_id = p_org and ativa = true
  ) then
    raise exception 'fin_conta_invalida' using errcode = 'P0002';
  end if;

  if v_cat is not null and not exists (
    select 1 from public.fin_plano_contas
     where id = v_cat and organization_id = p_org and ativa = true and tipo = 'despesa'
  ) then
    raise exception 'fin_categoria_invalida' using errcode = 'P0002';
  end if;

  if v_titular = 'terceiro' and v_titular_nome is null then
    raise exception 'fin_cartao_terceiro_sem_nome' using errcode = '22023';
  end if;
  if v_titular = 'empresa' then
    v_titular_nome := null;
  end if;

  if v_id is null then
    insert into public.fin_cartoes (
      organization_id, nome, bandeira, final, titular, titular_nome,
      conta_pagamento_id, categoria_padrao_id, dia_fechamento, dia_vencimento,
      limite_cents, created_by
    ) values (
      p_org, btrim(p_dados->>'nome'), p_dados->>'bandeira', nullif(btrim(p_dados->>'final'), ''),
      v_titular, v_titular_nome, v_conta, v_cat,
      (p_dados->>'dia_fechamento')::int, (p_dados->>'dia_vencimento')::int,
      (p_dados->>'limite_cents')::bigint, auth.uid()
    )
    returning id into v_id;
    return jsonb_build_object('id', v_id);
  end if;

  perform 1 from public.fin_cartoes where id = v_id and organization_id = p_org for update;
  if not found then
    raise exception 'fin_cartao_nao_encontrado' using errcode = 'P0002';
  end if;

  update public.fin_cartoes
     set nome = btrim(p_dados->>'nome'),
         bandeira = p_dados->>'bandeira',
         final = nullif(btrim(p_dados->>'final'), ''),
         titular = v_titular,
         titular_nome = v_titular_nome,
         conta_pagamento_id = v_conta,
         categoria_padrao_id = v_cat,
         dia_fechamento = (p_dados->>'dia_fechamento')::int,
         dia_vencimento = (p_dados->>'dia_vencimento')::int,
         limite_cents = (p_dados->>'limite_cents')::bigint,
         ativo = coalesce((p_dados->>'ativo')::boolean, ativo),
         updated_at = now()
   where id = v_id;

  return jsonb_build_object('id', v_id);
end;
$$;

revoke execute on function public.fn_fin_salvar_cartao(uuid, jsonb) from public, anon;
grant execute on function public.fn_fin_salvar_cartao(uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- 6. fn_fin_lancar_compra_cartao (agent+)
-- ---------------------------------------------------------------------------
-- p_dados: { idempotency_key, cartao_id, descricao, valor_cents, parcelas (1..24),
--            data_compra, categoria_id, beneficiario?, fatura_competencia? (AAAA-MM-01) }
-- origem_id de todas as parcelas = idempotency_key (é o "id da compra").
create or replace function public.fn_fin_lancar_compra_cartao(p_org uuid, p_dados jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_idem uuid := (p_dados->>'idempotency_key')::uuid;
  v_cartao public.fin_cartoes;
  v_fatura public.fin_faturas_cartao;
  v_cat uuid := (p_dados->>'categoria_id')::uuid;
  v_valor bigint := (p_dados->>'valor_cents')::bigint;
  v_n int := coalesce((p_dados->>'parcelas')::int, 1);
  v_data date := (p_dados->>'data_compra')::date;
  v_desc text := btrim(coalesce(p_dados->>'descricao', ''));
  v_comp date;
  v_parcela bigint;
  v_primeira bigint;
  v_faturas jsonb := '[]'::jsonb;
begin
  perform public.fn_fin_exigir_acesso(p_org, 'agent');

  if v_idem is null then
    raise exception 'fin_chave_obrigatoria' using errcode = '22023';
  end if;
  if exists (
    select 1 from public.fin_lancamentos
     where organization_id = p_org and idempotency_key = public.fn_fin_idem_sufixo(v_idem, '1')
  ) then
    return jsonb_build_object('compra_id', v_idem, 'duplicado', true);
  end if;

  if v_valor is null or v_valor <= 0 then
    raise exception 'fin_valor_invalido' using errcode = '22023';
  end if;
  if v_n < 1 or v_n > 24 or v_valor < v_n then
    raise exception 'fin_parcelas_invalidas' using errcode = '22023';
  end if;
  if char_length(v_desc) < 3 then
    raise exception 'fin_descricao_curta' using errcode = '22023';
  end if;
  if v_data is null then
    raise exception 'fin_data_obrigatoria' using errcode = '22023';
  end if;

  select * into v_cartao from public.fin_cartoes
   where id = (p_dados->>'cartao_id')::uuid and organization_id = p_org and ativo = true;
  if not found then
    raise exception 'fin_cartao_nao_encontrado' using errcode = 'P0002';
  end if;

  if not exists (
    select 1 from public.fin_plano_contas
     where id = v_cat and organization_id = p_org and ativa = true and tipo = 'despesa'
  ) then
    raise exception 'fin_categoria_invalida' using errcode = 'P0002';
  end if;

  v_comp := coalesce(
    date_trunc('month', (p_dados->>'fatura_competencia')::date)::date,
    public.fn_fin_fatura_da_compra(v_cartao.dia_fechamento, v_cartao.dia_vencimento, v_data)
  );

  v_parcela := v_valor / v_n;
  v_primeira := v_valor - v_parcela * (v_n - 1);

  for k in 1..v_n loop
    v_fatura := public.fn_fin_fatura_travar(p_org, v_cartao.id, (v_comp + make_interval(months => k - 1))::date);
    if v_fatura.status <> 'aberta' then
      raise exception 'fin_fatura_ja_paga' using errcode = '55000',
        detail = to_char(v_fatura.competencia, 'MM/YYYY');
    end if;

    insert into public.fin_lancamentos (
      organization_id, conta_id, categoria_id, tipo, descricao,
      valor_cents, currency, data_competencia, data_vencimento,
      status, forma_pagamento, beneficiario, origem_tipo, origem_id, fatura_id,
      observacoes, idempotency_key, created_by
    ) values (
      p_org, v_cartao.conta_pagamento_id, v_cat, 'despesa',
      left(v_desc, 480) || case when v_n > 1 then ' (' || k || '/' || v_n || ')' else '' end,
      case when k = 1 then v_primeira else v_parcela end, 'BRL',
      v_data, v_fatura.vencimento,
      'pendente', 'cartao_credito', nullif(btrim(p_dados->>'beneficiario'), ''),
      'cartao', v_idem, v_fatura.id,
      'Cartão ' || v_cartao.nome,
      public.fn_fin_idem_sufixo(v_idem, k::text), auth.uid()
    );

    v_faturas := v_faturas || jsonb_build_object('competencia', v_fatura.competencia, 'vencimento', v_fatura.vencimento);
  end loop;

  return jsonb_build_object('compra_id', v_idem, 'duplicado', false, 'faturas', v_faturas);
end;
$$;

revoke execute on function public.fn_fin_lancar_compra_cartao(uuid, jsonb) from public, anon;
grant execute on function public.fn_fin_lancar_compra_cartao(uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- 7. fn_fin_cancelar_compra_cartao (manager+)
-- ---------------------------------------------------------------------------
-- p_dados: { lancamento_id (qualquer parcela), motivo }
-- Cancela as parcelas ainda pendentes (faturas abertas). As que já estão em
-- fatura paga ficam: o crédito do estorno vem na próxima fatura do banco.
create or replace function public.fn_fin_cancelar_compra_cartao(p_org uuid, p_dados jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_lanc record;
  v_motivo text := nullif(btrim(p_dados->>'motivo'), '');
  v_canceladas int;
  v_pagas int;
begin
  perform public.fn_fin_exigir_acesso(p_org, 'manager');

  if v_motivo is null or char_length(v_motivo) < 5 then
    raise exception 'fin_motivo_curto' using errcode = '22023';
  end if;

  select * into v_lanc from public.fin_lancamentos
   where id = (p_dados->>'lancamento_id')::uuid and organization_id = p_org;
  if not found then
    raise exception 'fin_lancamento_nao_encontrado' using errcode = 'P0002';
  end if;
  if v_lanc.origem_tipo is distinct from 'cartao' or v_lanc.origem_id is null then
    raise exception 'fin_nao_e_compra_cartao' using errcode = '55000';
  end if;

  -- Trava as faturas envolvidas (mesma ordem de quem lança/paga) antes dos itens.
  perform 1 from public.fin_faturas_cartao f
   where f.id in (select fatura_id from public.fin_lancamentos
                   where organization_id = p_org and origem_tipo = 'cartao' and origem_id = v_lanc.origem_id)
   order by f.competencia
   for update;

  update public.fin_lancamentos
     set status = 'cancelado',
         observacoes = left(concat_ws(E'\n', observacoes, 'Compra cancelada: ' || v_motivo), 2000),
         updated_at = now()
   where organization_id = p_org and origem_tipo = 'cartao'
     and origem_id = v_lanc.origem_id and status = 'pendente';
  get diagnostics v_canceladas = row_count;

  select count(*) into v_pagas from public.fin_lancamentos
   where organization_id = p_org and origem_tipo = 'cartao'
     and origem_id = v_lanc.origem_id and status = 'pago';

  return jsonb_build_object('canceladas', v_canceladas, 'ja_pagas', v_pagas);
end;
$$;

revoke execute on function public.fn_fin_cancelar_compra_cartao(uuid, jsonb) from public, anon;
grant execute on function public.fn_fin_cancelar_compra_cartao(uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- 8. fn_fin_informar_total_fatura (agent+) — o valor que veio no banco
-- ---------------------------------------------------------------------------
-- p_dados: { fatura_id?, cartao_id?, competencia? (AAAA-MM-01), valor_informado_cents (null limpa) }
-- Sem fatura_id, acha/cria a do cartão naquele mês (quem só lança o total).
create or replace function public.fn_fin_informar_total_fatura(p_org uuid, p_dados jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_fatura public.fin_faturas_cartao;
  v_valor bigint := (p_dados->>'valor_informado_cents')::bigint;
begin
  perform public.fn_fin_exigir_acesso(p_org, 'agent');

  if v_valor is not null and v_valor < 0 then
    raise exception 'fin_valor_invalido' using errcode = '22023';
  end if;

  if p_dados->>'fatura_id' is not null then
    select * into v_fatura from public.fin_faturas_cartao
     where id = (p_dados->>'fatura_id')::uuid and organization_id = p_org
     for update;
    if not found then
      raise exception 'fin_fatura_nao_encontrada' using errcode = 'P0002';
    end if;
  else
    if not exists (
      select 1 from public.fin_cartoes
       where id = (p_dados->>'cartao_id')::uuid and organization_id = p_org and ativo = true
    ) then
      raise exception 'fin_cartao_nao_encontrado' using errcode = 'P0002';
    end if;
    v_fatura := public.fn_fin_fatura_travar(p_org, (p_dados->>'cartao_id')::uuid, (p_dados->>'competencia')::date);
  end if;

  if v_fatura.status <> 'aberta' then
    raise exception 'fin_fatura_ja_paga' using errcode = '55000', detail = to_char(v_fatura.competencia, 'MM/YYYY');
  end if;

  update public.fin_faturas_cartao
     set valor_informado_cents = v_valor, updated_at = now()
   where id = v_fatura.id;

  return jsonb_build_object('id', v_fatura.id, 'valor_informado_cents', v_valor);
end;
$$;

revoke execute on function public.fn_fin_informar_total_fatura(uuid, jsonb) from public, anon;
grant execute on function public.fn_fin_informar_total_fatura(uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- 9. fn_fin_pagar_fatura (agent+)
-- ---------------------------------------------------------------------------
-- p_dados: { fatura_id, data_pagamento, conta_id?, valor_pago_cents? }
-- valor = valor_pago_cents ?? valor_informado_cents ?? soma dos itens.
-- Menor que a soma dos itens → recusa (confira os itens). Maior → a diferença
-- vira "restante não detalhado" na categoria padrão do cartão.
create or replace function public.fn_fin_pagar_fatura(p_org uuid, p_dados jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_fatura public.fin_faturas_cartao;
  v_cartao public.fin_cartoes;
  v_data date := (p_dados->>'data_pagamento')::date;
  v_conta uuid;
  v_itens bigint;
  v_total bigint;
  v_restante bigint;
  v_n int;
begin
  perform public.fn_fin_exigir_acesso(p_org, 'agent');

  if v_data is null then
    raise exception 'fin_data_obrigatoria' using errcode = '22023';
  end if;

  select * into v_fatura from public.fin_faturas_cartao
   where id = (p_dados->>'fatura_id')::uuid and organization_id = p_org
   for update;
  if not found then
    raise exception 'fin_fatura_nao_encontrada' using errcode = 'P0002';
  end if;
  if v_fatura.status <> 'aberta' then
    raise exception 'fin_fatura_ja_paga' using errcode = '55000', detail = to_char(v_fatura.competencia, 'MM/YYYY');
  end if;

  select * into v_cartao from public.fin_cartoes where id = v_fatura.cartao_id;

  v_conta := coalesce((p_dados->>'conta_id')::uuid, v_cartao.conta_pagamento_id);
  if not exists (
    select 1 from public.fin_contas_bancarias
     where id = v_conta and organization_id = p_org and ativa = true
  ) then
    raise exception 'fin_conta_invalida' using errcode = 'P0002';
  end if;

  select coalesce(sum(valor_cents), 0) into v_itens
    from public.fin_lancamentos
   where fatura_id = v_fatura.id and status = 'pendente';

  v_total := coalesce((p_dados->>'valor_pago_cents')::bigint, v_fatura.valor_informado_cents, v_itens);
  if v_total <= 0 then
    raise exception 'fin_fatura_vazia' using errcode = '55000';
  end if;
  if v_total < v_itens then
    raise exception 'fin_fatura_menor_que_itens' using errcode = '55000',
      detail = v_itens::text;
  end if;

  v_restante := v_total - v_itens;
  if v_restante > 0 then
    if v_cartao.categoria_padrao_id is null then
      raise exception 'fin_cartao_sem_categoria_padrao' using errcode = '55000';
    end if;
    -- origem_id nulo marca o item "restante" (reabrir a fatura o cancela).
    insert into public.fin_lancamentos (
      organization_id, conta_id, categoria_id, tipo, descricao,
      valor_cents, currency, data_competencia, data_vencimento,
      status, forma_pagamento, origem_tipo, fatura_id, observacoes,
      idempotency_key, created_by
    ) values (
      p_org, v_conta, v_cartao.categoria_padrao_id, 'despesa',
      left('Fatura ' || v_cartao.nome || ' ' || to_char(v_fatura.competencia, 'MM/YYYY') || ' — não detalhado', 500),
      v_restante, 'BRL', v_fatura.vencimento, v_fatura.vencimento,
      'pendente', 'cartao_credito', 'cartao', v_fatura.id, 'Cartão ' || v_cartao.nome,
      gen_random_uuid(), auth.uid()
    );
  end if;

  update public.fin_lancamentos
     set status = 'pago',
         data_pagamento = v_data,
         conta_id = v_conta,
         updated_at = now()
   where fatura_id = v_fatura.id and status = 'pendente';
  get diagnostics v_n = row_count;

  update public.fin_faturas_cartao
     set status = 'paga', paga_em = v_data, valor_pago_cents = v_total,
         conta_pagamento_id = v_conta, updated_at = now()
   where id = v_fatura.id;

  return jsonb_build_object('id', v_fatura.id, 'itens_pagos', v_n,
                            'valor_pago_cents', v_total, 'restante_cents', v_restante);
end;
$$;

revoke execute on function public.fn_fin_pagar_fatura(uuid, jsonb) from public, anon;
grant execute on function public.fn_fin_pagar_fatura(uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- 10. fn_fin_reabrir_fatura (manager+) — pagamento registrado errado
-- ---------------------------------------------------------------------------
create or replace function public.fn_fin_reabrir_fatura(p_org uuid, p_dados jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_fatura public.fin_faturas_cartao;
  v_motivo text := nullif(btrim(p_dados->>'motivo'), '');
  v_n int;
begin
  perform public.fn_fin_exigir_acesso(p_org, 'manager');

  if v_motivo is null or char_length(v_motivo) < 5 then
    raise exception 'fin_motivo_curto' using errcode = '22023';
  end if;

  select * into v_fatura from public.fin_faturas_cartao
   where id = (p_dados->>'fatura_id')::uuid and organization_id = p_org
   for update;
  if not found then
    raise exception 'fin_fatura_nao_encontrada' using errcode = 'P0002';
  end if;
  if v_fatura.status <> 'paga' then
    raise exception 'fin_fatura_nao_paga' using errcode = '55000';
  end if;

  -- O "restante não detalhado" deixa de existir; volta a ser calculado no próximo pagamento.
  update public.fin_lancamentos
     set status = 'cancelado',
         observacoes = left(concat_ws(E'\n', observacoes, 'Fatura reaberta: ' || v_motivo), 2000),
         updated_at = now()
   where fatura_id = v_fatura.id and origem_id is null and status = 'pago';

  update public.fin_lancamentos
     set status = 'pendente', data_pagamento = null, updated_at = now()
   where fatura_id = v_fatura.id and status = 'pago';
  get diagnostics v_n = row_count;

  update public.fin_faturas_cartao
     set status = 'aberta', paga_em = null, valor_pago_cents = null, conta_pagamento_id = null,
         observacoes = left(concat_ws(E'\n', observacoes, 'Reaberta: ' || v_motivo), 2000),
         updated_at = now()
   where id = v_fatura.id;

  return jsonb_build_object('id', v_fatura.id, 'itens_reabertos', v_n);
end;
$$;

revoke execute on function public.fn_fin_reabrir_fatura(uuid, jsonb) from public, anon;
grant execute on function public.fn_fin_reabrir_fatura(uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- 11. fn_fin_painel_cartoes (agent+) — cartões + faturas dos últimos 6 meses em diante
-- ---------------------------------------------------------------------------
create or replace function public.fn_fin_painel_cartoes(p_org uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_hoje date := (now() at time zone 'America/Sao_Paulo')::date;
  v_out jsonb;
begin
  perform public.fn_fin_exigir_acesso(p_org, 'agent');

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', c.id, 'nome', c.nome, 'bandeira', c.bandeira, 'final', c.final,
           'titular', c.titular, 'titular_nome', c.titular_nome,
           'conta_pagamento_id', c.conta_pagamento_id, 'categoria_padrao_id', c.categoria_padrao_id,
           'dia_fechamento', c.dia_fechamento, 'dia_vencimento', c.dia_vencimento,
           'limite_cents', c.limite_cents, 'ativo', c.ativo,
           'em_aberto_cents', coalesce((
             select sum(l.valor_cents) from public.fin_lancamentos l
               join public.fin_faturas_cartao f on f.id = l.fatura_id
              where f.cartao_id = c.id and l.status = 'pendente'), 0),
           'faturas', coalesce((
             select jsonb_agg(jsonb_build_object(
                      'id', f.id, 'competencia', f.competencia, 'fechamento', f.fechamento,
                      'vencimento', f.vencimento, 'status', f.status, 'paga_em', f.paga_em,
                      'valor_informado_cents', f.valor_informado_cents,
                      'valor_pago_cents', f.valor_pago_cents,
                      'itens_cents', coalesce(t.itens, 0), 'qtd_itens', coalesce(t.qtd, 0))
                    order by f.competencia desc)
               from public.fin_faturas_cartao f
               left join lateral (
                 select sum(l.valor_cents) as itens, count(*) as qtd
                   from public.fin_lancamentos l
                  where l.fatura_id = f.id and l.status <> 'cancelado'
               ) t on true
              where f.cartao_id = c.id
                and (f.status = 'aberta' or f.competencia >= (date_trunc('month', v_hoje) - interval '6 months'))
           ), '[]'::jsonb))
         order by c.ativo desc, c.nome), '[]'::jsonb)
    into v_out
    from public.fin_cartoes c
   where c.organization_id = p_org;

  return v_out;
end;
$$;

revoke execute on function public.fn_fin_painel_cartoes(uuid) from public, anon;
grant execute on function public.fn_fin_painel_cartoes(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 12. fn_fin_criar_emprestimo (manager+)
-- ---------------------------------------------------------------------------
-- p_dados: { idempotency_key, credor, descricao?, modalidade, valor_contratado_cents,
--            taxa_mensal_pct?, sistema, data_contratacao?, conta_pagamento_id,
--            categoria_principal_id, categoria_juros_id?, primeira_em_aberto (1..N),
--            parcelas: [{ numero, vencimento, principal_cents, juros_cents }] }
create or replace function public.fn_fin_criar_emprestimo(p_org uuid, p_dados jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_idem uuid := (p_dados->>'idempotency_key')::uuid;
  v_id uuid;
  v_n int;
  v_valor bigint := (p_dados->>'valor_contratado_cents')::bigint;
  v_conta uuid := (p_dados->>'conta_pagamento_id')::uuid;
  v_cat_p uuid := (p_dados->>'categoria_principal_id')::uuid;
  v_cat_j uuid := (p_dados->>'categoria_juros_id')::uuid;
  v_primeira int := coalesce((p_dados->>'primeira_em_aberto')::int, 1);
  v_credor text := btrim(coalesce(p_dados->>'credor', ''));
  v_rotulo text;
  v_soma bigint;
  v_ok boolean;
  v_p record;
  v_parcela_id uuid;
  v_lancs int := 0;
begin
  perform public.fn_fin_exigir_acesso(p_org, 'manager');

  if v_idem is null then
    raise exception 'fin_chave_obrigatoria' using errcode = '22023';
  end if;
  select id into v_id from public.fin_emprestimos where organization_id = p_org and idempotency_key = v_idem;
  if found then
    return jsonb_build_object('id', v_id, 'duplicado', true);
  end if;

  if char_length(v_credor) < 2 then
    raise exception 'fin_credor_obrigatorio' using errcode = '22023';
  end if;
  if v_valor is null or v_valor <= 0 then
    raise exception 'fin_valor_invalido' using errcode = '22023';
  end if;
  if jsonb_typeof(p_dados->'parcelas') is distinct from 'array' then
    raise exception 'fin_cronograma_invalido' using errcode = '22023';
  end if;
  v_n := jsonb_array_length(p_dados->'parcelas');
  if v_n < 1 or v_n > 480 then
    raise exception 'fin_cronograma_invalido' using errcode = '22023';
  end if;
  if v_primeira < 1 or v_primeira > v_n then
    raise exception 'fin_primeira_parcela_invalida' using errcode = '22023';
  end if;

  -- Números 1..N, vencimento crescente, valores >= 0 e parcela > 0, principal soma o contratado.
  with p as (
    select (e->>'numero')::int as numero, (e->>'vencimento')::date as venc,
           (e->>'principal_cents')::bigint as pr, (e->>'juros_cents')::bigint as ju
      from jsonb_array_elements(p_dados->'parcelas') e
  ), o as (
    select *, lag(venc) over (order by numero) as venc_ant, row_number() over (order by numero) as rn from p
  )
  select coalesce(sum(pr), 0),
         bool_and(numero = rn and venc is not null and (venc_ant is null or venc > venc_ant)
                  and pr >= 0 and ju >= 0 and pr + ju > 0)
    into v_soma, v_ok
    from o;
  if not coalesce(v_ok, false) then
    raise exception 'fin_cronograma_invalido' using errcode = '22023';
  end if;
  if v_soma <> v_valor then
    raise exception 'fin_cronograma_nao_fecha' using errcode = '22023', detail = v_soma::text;
  end if;

  if not exists (
    select 1 from public.fin_contas_bancarias where id = v_conta and organization_id = p_org and ativa = true
  ) then
    raise exception 'fin_conta_invalida' using errcode = 'P0002';
  end if;
  if not exists (
    select 1 from public.fin_plano_contas
     where id = v_cat_p and organization_id = p_org and ativa = true and tipo = 'despesa'
  ) then
    raise exception 'fin_categoria_invalida' using errcode = 'P0002';
  end if;
  if v_cat_j is not null and not exists (
    select 1 from public.fin_plano_contas
     where id = v_cat_j and organization_id = p_org and ativa = true and tipo = 'despesa'
  ) then
    raise exception 'fin_categoria_invalida' using errcode = 'P0002';
  end if;
  if v_cat_j = v_cat_p then
    v_cat_j := null;   -- mesma categoria = uma linha só por parcela
  end if;

  insert into public.fin_emprestimos (
    organization_id, credor, descricao, modalidade, valor_contratado_cents, taxa_mensal_pct,
    sistema, numero_parcelas, data_contratacao, conta_pagamento_id,
    categoria_principal_id, categoria_juros_id, idempotency_key, created_by
  ) values (
    p_org, v_credor, nullif(btrim(p_dados->>'descricao'), ''),
    coalesce(p_dados->>'modalidade', 'emprestimo'), v_valor,
    (p_dados->>'taxa_mensal_pct')::numeric, p_dados->>'sistema', v_n,
    (p_dados->>'data_contratacao')::date, v_conta, v_cat_p, v_cat_j, v_idem, auth.uid()
  )
  returning id into v_id;

  v_rotulo := case when coalesce(p_dados->>'modalidade', 'emprestimo') = 'financiamento'
                   then 'Financiamento ' else 'Empréstimo ' end || v_credor;

  for v_p in
    select (e->>'numero')::int as numero, (e->>'vencimento')::date as venc,
           (e->>'principal_cents')::bigint as pr, (e->>'juros_cents')::bigint as ju
      from jsonb_array_elements(p_dados->'parcelas') e
     order by 1
  loop
    insert into public.fin_emprestimo_parcelas (
      organization_id, emprestimo_id, numero, vencimento, principal_cents, juros_cents, quitada_fora
    ) values (p_org, v_id, v_p.numero, v_p.venc, v_p.pr, v_p.ju, v_p.numero < v_primeira)
    returning id into v_parcela_id;

    continue when v_p.numero < v_primeira;

    -- Principal (sem categoria de juros, leva os juros junto).
    if v_p.pr + (case when v_cat_j is null then v_p.ju else 0 end) > 0 then
      insert into public.fin_lancamentos (
        organization_id, conta_id, categoria_id, tipo, descricao, valor_cents, currency,
        data_competencia, data_vencimento, status, beneficiario, origem_tipo, origem_id,
        idempotency_key, created_by
      ) values (
        p_org, v_conta, v_cat_p, 'despesa',
        left(v_rotulo, 440) || ' — parcela ' || v_p.numero || '/' || v_n,
        v_p.pr + case when v_cat_j is null then v_p.ju else 0 end, 'BRL',
        v_p.venc, v_p.venc, 'pendente', v_credor, 'emprestimo', v_parcela_id,
        public.fn_fin_idem_sufixo(v_parcela_id, 'principal'), auth.uid()
      );
      v_lancs := v_lancs + 1;
    end if;

    if v_cat_j is not null and v_p.ju > 0 then
      insert into public.fin_lancamentos (
        organization_id, conta_id, categoria_id, tipo, descricao, valor_cents, currency,
        data_competencia, data_vencimento, status, beneficiario, origem_tipo, origem_id,
        idempotency_key, created_by
      ) values (
        p_org, v_conta, v_cat_j, 'despesa',
        'Juros — ' || left(v_rotulo, 430) || ' — parcela ' || v_p.numero || '/' || v_n,
        v_p.ju, 'BRL',
        v_p.venc, v_p.venc, 'pendente', v_credor, 'emprestimo', v_parcela_id,
        public.fn_fin_idem_sufixo(v_parcela_id, 'juros'), auth.uid()
      );
      v_lancs := v_lancs + 1;
    end if;
  end loop;

  return jsonb_build_object('id', v_id, 'duplicado', false, 'lancamentos', v_lancs);
end;
$$;

revoke execute on function public.fn_fin_criar_emprestimo(uuid, jsonb) from public, anon;
grant execute on function public.fn_fin_criar_emprestimo(uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- 13. fn_fin_pagar_parcela_emprestimo (agent+) — principal e juros juntos
-- ---------------------------------------------------------------------------
-- p_dados: { parcela_id, data_pagamento, conta_id? }
create or replace function public.fn_fin_pagar_parcela_emprestimo(p_org uuid, p_dados jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_parcela record;
  v_data date := (p_dados->>'data_pagamento')::date;
  v_conta uuid := (p_dados->>'conta_id')::uuid;
  v_n int;
begin
  perform public.fn_fin_exigir_acesso(p_org, 'agent');

  if v_data is null then
    raise exception 'fin_data_obrigatoria' using errcode = '22023';
  end if;

  select p.*, e.status as emprestimo_status into v_parcela
    from public.fin_emprestimo_parcelas p
    join public.fin_emprestimos e on e.id = p.emprestimo_id
   where p.id = (p_dados->>'parcela_id')::uuid and p.organization_id = p_org;
  if not found then
    raise exception 'fin_parcela_nao_encontrada' using errcode = 'P0002';
  end if;
  if v_parcela.emprestimo_status <> 'ativo' then
    raise exception 'fin_emprestimo_encerrado' using errcode = '55000';
  end if;

  if v_conta is not null and not exists (
    select 1 from public.fin_contas_bancarias where id = v_conta and organization_id = p_org and ativa = true
  ) then
    raise exception 'fin_conta_invalida' using errcode = 'P0002';
  end if;

  perform 1 from public.fin_lancamentos
   where organization_id = p_org and origem_tipo = 'emprestimo' and origem_id = v_parcela.id
   order by id
   for update;

  update public.fin_lancamentos
     set status = 'pago', data_pagamento = v_data,
         conta_id = coalesce(v_conta, conta_id), updated_at = now()
   where organization_id = p_org and origem_tipo = 'emprestimo'
     and origem_id = v_parcela.id and status = 'pendente';
  get diagnostics v_n = row_count;

  if v_n = 0 then
    raise exception 'fin_parcela_sem_pendencia' using errcode = '55000';
  end if;

  return jsonb_build_object('parcela_id', v_parcela.id, 'lancamentos_pagos', v_n);
end;
$$;

revoke execute on function public.fn_fin_pagar_parcela_emprestimo(uuid, jsonb) from public, anon;
grant execute on function public.fn_fin_pagar_parcela_emprestimo(uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- 14. fn_fin_encerrar_emprestimo (manager+) — quitado antes ou cadastrado errado
-- ---------------------------------------------------------------------------
-- p_dados: { emprestimo_id, situacao ('quitado'|'cancelado'), motivo }
-- Cancela as parcelas ainda pendentes. A quitação antecipada em si é lançada à parte.
create or replace function public.fn_fin_encerrar_emprestimo(p_org uuid, p_dados jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_emp record;
  v_situacao text := p_dados->>'situacao';
  v_motivo text := nullif(btrim(p_dados->>'motivo'), '');
  v_n int;
begin
  perform public.fn_fin_exigir_acesso(p_org, 'manager');

  if v_situacao not in ('quitado', 'cancelado') then
    raise exception 'fin_situacao_invalida' using errcode = '22023';
  end if;
  if v_motivo is null or char_length(v_motivo) < 5 then
    raise exception 'fin_motivo_curto' using errcode = '22023';
  end if;

  select * into v_emp from public.fin_emprestimos
   where id = (p_dados->>'emprestimo_id')::uuid and organization_id = p_org
   for update;
  if not found then
    raise exception 'fin_emprestimo_nao_encontrado' using errcode = 'P0002';
  end if;
  if v_emp.status <> 'ativo' then
    raise exception 'fin_emprestimo_encerrado' using errcode = '55000';
  end if;

  update public.fin_lancamentos l
     set status = 'cancelado',
         observacoes = left(concat_ws(E'\n', l.observacoes, 'Contrato encerrado: ' || v_motivo), 2000),
         updated_at = now()
    from public.fin_emprestimo_parcelas p
   where p.emprestimo_id = v_emp.id
     and l.organization_id = p_org and l.origem_tipo = 'emprestimo'
     and l.origem_id = p.id and l.status = 'pendente';
  get diagnostics v_n = row_count;

  update public.fin_emprestimos
     set status = v_situacao,
         encerrado_em = (now() at time zone 'America/Sao_Paulo')::date,
         motivo_encerramento = v_motivo,
         updated_at = now()
   where id = v_emp.id;

  return jsonb_build_object('id', v_emp.id, 'lancamentos_cancelados', v_n);
end;
$$;

revoke execute on function public.fn_fin_encerrar_emprestimo(uuid, jsonb) from public, anon;
grant execute on function public.fn_fin_encerrar_emprestimo(uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- 15. Leitura: situação de cada parcela e resumo dos contratos (agent+)
-- ---------------------------------------------------------------------------
-- Situação: quitada_fora | paga (nada pendente e algo pago) | pendente | cancelada.
-- Saldo devedor = principal das parcelas nem pagas nem quitadas fora, em contrato ativo.
create or replace function public.fn_fin_emprestimo_parcelas(p_org uuid, p_emprestimo uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_out jsonb;
begin
  perform public.fn_fin_exigir_acesso(p_org, 'agent');

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', p.id, 'numero', p.numero, 'vencimento', p.vencimento,
           'principal_cents', p.principal_cents, 'juros_cents', p.juros_cents,
           'situacao', s.situacao, 'pago_em', s.pago_em)
         order by p.numero), '[]'::jsonb)
    into v_out
    from public.fin_emprestimo_parcelas p
    cross join lateral (
      select case
               when p.quitada_fora then 'quitada_fora'
               when count(*) filter (where l.status = 'pendente') > 0 then 'pendente'
               when count(*) filter (where l.status = 'pago') > 0 then 'paga'
               else 'cancelada' end as situacao,
             max(l.data_pagamento) as pago_em
        from public.fin_lancamentos l
       where l.organization_id = p_org and l.origem_tipo = 'emprestimo' and l.origem_id = p.id
    ) s
   where p.emprestimo_id = p_emprestimo and p.organization_id = p_org;

  return v_out;
end;
$$;

revoke execute on function public.fn_fin_emprestimo_parcelas(uuid, uuid) from public, anon;
grant execute on function public.fn_fin_emprestimo_parcelas(uuid, uuid) to authenticated;

create or replace function public.fn_fin_emprestimos(p_org uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_hoje date := (now() at time zone 'America/Sao_Paulo')::date;
  v_out jsonb;
begin
  perform public.fn_fin_exigir_acesso(p_org, 'agent');

  with situ as (
    select p.emprestimo_id, p.numero, p.vencimento, p.principal_cents, p.juros_cents,
           case
             when p.quitada_fora then 'quitada_fora'
             when exists (select 1 from public.fin_lancamentos l
                           where l.organization_id = p_org and l.origem_tipo = 'emprestimo'
                             and l.origem_id = p.id and l.status = 'pendente') then 'pendente'
             when exists (select 1 from public.fin_lancamentos l
                           where l.organization_id = p_org and l.origem_tipo = 'emprestimo'
                             and l.origem_id = p.id and l.status = 'pago') then 'paga'
             else 'cancelada' end as situacao
      from public.fin_emprestimo_parcelas p
     where p.organization_id = p_org
  ), agg as (
    select emprestimo_id,
           count(*) filter (where situacao in ('paga', 'quitada_fora')) as pagas,
           count(*) filter (where situacao = 'pendente' and vencimento < v_hoje) as atrasadas,
           coalesce(sum(principal_cents) filter (where situacao = 'pendente'), 0) as saldo_devedor,
           coalesce(sum(juros_cents) filter (where situacao = 'pendente'), 0) as juros_a_pagar,
           coalesce(sum(juros_cents), 0) as juros_total
      from situ group by emprestimo_id
  ), prox as (
    select distinct on (emprestimo_id) emprestimo_id, numero, vencimento, principal_cents + juros_cents as valor
      from situ where situacao = 'pendente'
     order by emprestimo_id, numero
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', e.id, 'credor', e.credor, 'descricao', e.descricao, 'modalidade', e.modalidade,
           'valor_contratado_cents', e.valor_contratado_cents, 'taxa_mensal_pct', e.taxa_mensal_pct,
           'sistema', e.sistema, 'numero_parcelas', e.numero_parcelas,
           'data_contratacao', e.data_contratacao, 'conta_pagamento_id', e.conta_pagamento_id,
           'categoria_principal_id', e.categoria_principal_id, 'categoria_juros_id', e.categoria_juros_id,
           'status', e.status, 'encerrado_em', e.encerrado_em, 'motivo_encerramento', e.motivo_encerramento,
           'parcelas_pagas', coalesce(a.pagas, 0), 'parcelas_atrasadas', coalesce(a.atrasadas, 0),
           'saldo_devedor_cents', coalesce(a.saldo_devedor, 0),
           'juros_a_pagar_cents', coalesce(a.juros_a_pagar, 0),
           'juros_total_cents', coalesce(a.juros_total, 0),
           'proxima', case when pr.emprestimo_id is null then null else jsonb_build_object(
             'numero', pr.numero, 'vencimento', pr.vencimento, 'valor_cents', pr.valor) end)
         order by (e.status = 'ativo') desc, e.credor), '[]'::jsonb)
    into v_out
    from public.fin_emprestimos e
    left join agg a on a.emprestimo_id = e.id
    left join prox pr on pr.emprestimo_id = e.id
   where e.organization_id = p_org;

  return v_out;
end;
$$;

revoke execute on function public.fn_fin_emprestimos(uuid) from public, anon;
grant execute on function public.fn_fin_emprestimos(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 16. Travas nas funções existentes
-- ---------------------------------------------------------------------------
-- Item de fatura não se paga nem se estorna sozinho: a fatura é uma só no banco.
create or replace function public.fn_fin_pagar(p_org uuid, p_dados jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_lanc record;
begin
  perform public.fn_fin_exigir_acesso(p_org, 'agent');

  select * into v_lanc
    from public.fin_lancamentos
   where id = (p_dados->>'lancamento_id')::uuid
     and organization_id = p_org
   for update;

  if not found then
    raise exception 'fin_lancamento_nao_encontrado' using errcode = 'P0002';
  end if;
  if v_lanc.fatura_id is not null then
    raise exception 'fin_item_de_fatura' using errcode = '55000';
  end if;
  if v_lanc.status <> 'pendente' then
    raise exception 'fin_lancamento_nao_pendente' using errcode = '55000',
      detail = v_lanc.status;
  end if;

  update public.fin_lancamentos
     set status = 'pago',
         data_pagamento = (p_dados->>'data_pagamento')::date,
         forma_pagamento = coalesce(p_dados->>'forma_pagamento', v_lanc.forma_pagamento),
         observacoes = coalesce(p_dados->>'observacoes', v_lanc.observacoes),
         updated_at = now()
   where id = v_lanc.id;

  return jsonb_build_object('id', v_lanc.id, 'status', 'pago');
end;
$$;

revoke execute on function public.fn_fin_pagar(uuid, jsonb) from public, anon;
grant execute on function public.fn_fin_pagar(uuid, jsonb) to authenticated;

create or replace function public.fn_fin_estornar(p_org uuid, p_dados jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_lanc record;
  v_estorno_id uuid;
  v_idem uuid;
  v_alvo uuid;
begin
  perform public.fn_fin_exigir_acesso(p_org, 'manager');

  v_alvo := (p_dados->>'lancamento_id')::uuid;
  v_idem := coalesce(
    (p_dados->>'idempotency_key')::uuid,
    public.fn_fin_idem_sufixo(v_alvo, 'estorno')
  );

  select id into v_estorno_id
    from public.fin_lancamentos
   where organization_id = p_org and idempotency_key = v_idem;
  if found then
    return jsonb_build_object('id', v_alvo, 'estorno_id', v_estorno_id);
  end if;

  select * into v_lanc
    from public.fin_lancamentos
   where id = v_alvo and organization_id = p_org
   for update;

  if not found then
    raise exception 'fin_lancamento_nao_encontrado' using errcode = 'P0002';
  end if;
  if v_lanc.fatura_id is not null then
    raise exception 'fin_item_de_fatura' using errcode = '55000';
  end if;
  if v_lanc.status <> 'pago' then
    raise exception 'fin_lancamento_nao_pago' using errcode = '55000';
  end if;
  if v_lanc.tipo not in ('receita', 'despesa') then
    raise exception 'fin_lancamento_nao_estornavel' using errcode = '55000';
  end if;

  update public.fin_lancamentos
     set status = 'cancelado', updated_at = now()
   where id = v_lanc.id;

  insert into public.fin_lancamentos (
    organization_id, conta_id, categoria_id, tipo, descricao,
    valor_cents, currency, data_competencia, data_pagamento,
    status, estorno_de, origem_tipo, observacoes,
    idempotency_key, created_by
  ) values (
    p_org, v_lanc.conta_id, v_lanc.categoria_id, 'estorno',
    left('Estorno: ' || v_lanc.descricao, 500),
    v_lanc.valor_cents, v_lanc.currency,
    current_date, current_date, 'pago', v_lanc.id, 'manual',
    p_dados->>'motivo', v_idem, auth.uid()
  )
  returning id into v_estorno_id;

  return jsonb_build_object('id', v_lanc.id, 'estorno_id', v_estorno_id);
end;
$$;

revoke execute on function public.fn_fin_estornar(uuid, jsonb) from public, anon;
grant execute on function public.fn_fin_estornar(uuid, jsonb) to authenticated;

-- Conta usada por cartão ativo ou empréstimo ativo não pode ser desativada.
create or replace function public.fn_fin_salvar_conta(p_org uuid, p_dados jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_id uuid := (p_dados->>'id')::uuid;
  v_ativa boolean := coalesce((p_dados->>'ativa')::boolean, true);
begin
  perform public.fn_fin_exigir_acesso(p_org, 'manager');

  if v_id is null then
    insert into public.fin_contas_bancarias (
      organization_id, nome, tipo, banco, agencia, numero_conta, saldo_inicial_cents
    ) values (
      p_org,
      btrim(p_dados->>'nome'),
      p_dados->>'tipo',
      nullif(btrim(p_dados->>'banco'), ''),
      nullif(btrim(p_dados->>'agencia'), ''),
      nullif(btrim(p_dados->>'numero_conta'), ''),
      coalesce((p_dados->>'saldo_inicial_cents')::bigint, 0)
    )
    returning id into v_id;
    return jsonb_build_object('id', v_id);
  end if;

  perform 1 from public.fin_contas_bancarias
   where id = v_id and organization_id = p_org
   for update;
  if not found then
    raise exception 'fin_conta_nao_encontrada' using errcode = 'P0002';
  end if;

  if not v_ativa and not exists (
    select 1 from public.fin_contas_bancarias
     where organization_id = p_org and ativa = true and id <> v_id
  ) then
    raise exception 'fin_ultima_conta' using errcode = '55000';
  end if;

  if not v_ativa and (
    exists (select 1 from public.fin_cartoes
             where organization_id = p_org and ativo = true and conta_pagamento_id = v_id)
    or exists (select 1 from public.fin_emprestimos
                where organization_id = p_org and status = 'ativo' and conta_pagamento_id = v_id)
  ) then
    raise exception 'fin_conta_em_uso' using errcode = '55000';
  end if;

  update public.fin_contas_bancarias
     set nome = coalesce(btrim(p_dados->>'nome'), nome),
         tipo = coalesce(p_dados->>'tipo', tipo),
         banco = case when p_dados ? 'banco' then nullif(btrim(p_dados->>'banco'), '') else banco end,
         agencia = case when p_dados ? 'agencia' then nullif(btrim(p_dados->>'agencia'), '') else agencia end,
         numero_conta = case when p_dados ? 'numero_conta' then nullif(btrim(p_dados->>'numero_conta'), '') else numero_conta end,
         saldo_inicial_cents = coalesce((p_dados->>'saldo_inicial_cents')::bigint, saldo_inicial_cents),
         ativa = v_ativa,
         updated_at = now()
   where id = v_id;

  return jsonb_build_object('id', v_id);
end;
$$;

revoke execute on function public.fn_fin_salvar_conta(uuid, jsonb) from public, anon;
grant execute on function public.fn_fin_salvar_conta(uuid, jsonb) to authenticated;

commit;

-- ---------------------------------------------------------------------------
-- Conferência (rodar depois do commit)
-- ---------------------------------------------------------------------------
select p.proname,
       has_function_privilege('authenticated', p.oid, 'execute') as authenticated_executa,
       has_function_privilege('anon', p.oid, 'execute') as anon_executa
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public'
   and p.proname in ('fn_fin_salvar_cartao','fn_fin_lancar_compra_cartao','fn_fin_cancelar_compra_cartao',
                     'fn_fin_informar_total_fatura','fn_fin_pagar_fatura','fn_fin_reabrir_fatura',
                     'fn_fin_painel_cartoes','fn_fin_criar_emprestimo','fn_fin_pagar_parcela_emprestimo',
                     'fn_fin_encerrar_emprestimo','fn_fin_emprestimos','fn_fin_emprestimo_parcelas',
                     'fn_fin_fatura_travar','fn_fin_pagar','fn_fin_estornar','fn_fin_salvar_conta')
 order by 1;

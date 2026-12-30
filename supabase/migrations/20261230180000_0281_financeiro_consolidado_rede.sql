-- 0281 — Financeiro F5: consolidado da rede com eliminação intercompany
--
-- Substitui a fn_fin_consolidado_rede da 0271, que nunca foi usada pela tela e
-- estava errada em quatro pontos:
--   * somava ESTORNO como receita (o original estornado já fica cancelado →
--     o valor saía duas vezes);
--   * agrupava por categoria_id — cada empresa tem o próprio plano de contas,
--     então nenhuma categoria se somava entre lojas;
--   * incluía loja sem o módulo financeiro e não olhava a data de saída da rede;
--   * não eliminava nada entre empresas da rede (decisão 3 do briefing).
--
-- O que entra:
--   1. fin_lancamentos.contraparte_org_id — a OUTRA empresa da rede num
--      lançamento intercompany (royalties, fundo de marketing, venda de produto
--      da central). Só classificação: não muda valor, data nem situação.
--   2. fn_fin_criar_lancamento aceita contraparte_org_id; nova
--      fn_fin_marcar_intercompany (manager+) classifica um lançamento já feito.
--   3. fn_fin_unidades_da_rede: as outras empresas da rede da org (para a tela
--      de lançamento escolher a contraparte).
--   4. Acesso ao consolidado: NEGADO por padrão. Só o admin da plataforma e quem
--      recebeu acesso em fin_rede_acesso — e só enquanto continuar usuário ativo
--      de alguma empresa da rede (acesso de quem saiu morre sozinho).
--      Conceder/revogar: fn_fin_rede_conceder / fn_fin_rede_revogar, só
--      service_role (rota /api/v1/admin/redes/[id]/financeiro-acesso, auditada).
--   5. fn_fin_consolidado_rede(p_network, p_ano, p_regime): os números de cada
--      loja por código do plano de contas e mês, com a parte intercompany à
--      parte, mais o orçamento e a conciliação intercompany. A tela soma e
--      elimina (lib/financeiro/consolidado.ts).
--
-- Regras do consolidado:
--   * mesmo regime da DRE (fn_fin_resumo_anual): caixa = pagos pela data de
--     pagamento; competência = pagos + pendentes pela data de competência;
--     estorno e transferência ficam fora;
--   * perímetro = lojas da rede COM o módulo financeiro ativo; loja que saiu da
--     rede entra só até o dia em que saiu. A data de entrada não corta: o
--     cadastro da rede no sistema é recente, o histórico da loja é da rede;
--   * soma por CÓDIGO do plano (o plano padrão é o mesmo em todas). Subcategoria
--     criada pela loja que não bate com o nome padrão daquele código (ex.: 1.11
--     "Salário Fulano" numa, "Uber" noutra) sobe para o grupo — nunca se soma
--     coisa diferente sob o mesmo nome. Nome padrão = o da central;
--   * intercompany só é eliminado quando a contraparte também está no perímetro.
--
-- Tem DROP (assinatura nova da fn_fin_consolidado_rede) → rodar no SQL Editor.
-- Rodar ANTES da imagem: a tela atual não chama nada daqui, e a imagem nova
-- precisa das funções.

-- ---------------------------------------------------------------------------
-- 1. Contraparte intercompany
-- ---------------------------------------------------------------------------
alter table public.fin_lancamentos
  add column if not exists contraparte_org_id uuid references public.organizations(id) on delete set null;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'fin_lancamentos_contraparte_outra_org'
  ) then
    alter table public.fin_lancamentos
      add constraint fin_lancamentos_contraparte_outra_org
      check (contraparte_org_id is null or contraparte_org_id <> organization_id);
  end if;
end $$;

create index if not exists idx_fin_lancamentos_contraparte
  on public.fin_lancamentos (organization_id, contraparte_org_id)
  where contraparte_org_id is not null;

comment on column public.fin_lancamentos.contraparte_org_id is
  'Outra empresa da MESMA rede neste lançamento (intercompany). Eliminado no consolidado da rede. Migration 0281.';

-- As duas empresas estão hoje na mesma rede (participação ativa, rede não arquivada)?
create or replace function public.fn_fin_mesma_rede(p_a uuid, p_b uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $$
  select exists (
    select 1
      from public.org_network_members a
      join public.org_network_members b on b.network_id = a.network_id
      join public.org_networks n on n.id = a.network_id
     where a.organization_id = p_a and a.left_at is null
       and b.organization_id = p_b and b.left_at is null
       and n.arquivada_em is null
       and p_a <> p_b
  );
$$;

revoke execute on function public.fn_fin_mesma_rede(uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. fn_fin_criar_lancamento — igual à 0277 + contraparte_org_id opcional
-- ---------------------------------------------------------------------------
create or replace function public.fn_fin_criar_lancamento(p_org uuid, p_dados jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_id uuid;
  v_idem uuid;
  v_conta uuid;
  v_cat uuid;
  v_cat_tipo text;
  v_existente record;
  v_status text;
  v_pagamento date;
  v_contraparte uuid;
begin
  perform public.fn_fin_exigir_acesso(p_org, 'agent');

  v_idem := (p_dados->>'idempotency_key')::uuid;
  if v_idem is null then
    raise exception 'fin_idempotency_obrigatoria' using errcode = '23502';
  end if;

  select id, status into v_existente
    from public.fin_lancamentos
   where organization_id = p_org and idempotency_key = v_idem;
  if found then
    return jsonb_build_object('id', v_existente.id, 'status', v_existente.status, 'ja_existia', true);
  end if;

  if p_dados->>'tipo' not in ('receita', 'despesa') then
    raise exception 'fin_tipo_invalido' using errcode = '22023';
  end if;

  v_conta := (p_dados->>'conta_id')::uuid;
  if not exists (
    select 1 from public.fin_contas_bancarias
     where id = v_conta and organization_id = p_org and ativa = true
  ) then
    raise exception 'fin_conta_invalida' using errcode = 'P0002';
  end if;

  v_cat := (p_dados->>'categoria_id')::uuid;
  if v_cat is not null then
    select tipo into v_cat_tipo
      from public.fin_plano_contas
     where id = v_cat and organization_id = p_org and ativa = true;
    if not found then
      raise exception 'fin_categoria_invalida' using errcode = 'P0002';
    end if;
    if v_cat_tipo <> p_dados->>'tipo' then
      raise exception 'fin_categoria_tipo_diferente' using errcode = '22023';
    end if;
  end if;

  v_contraparte := nullif(p_dados->>'contraparte_org_id', '')::uuid;
  if v_contraparte is not null and not public.fn_fin_mesma_rede(p_org, v_contraparte) then
    raise exception 'fin_contraparte_invalida' using errcode = '22023';
  end if;

  v_status := coalesce(p_dados->>'status', 'pendente');
  if v_status not in ('pendente', 'pago') then
    raise exception 'fin_status_invalido' using errcode = '22023';
  end if;
  v_pagamento := case when v_status = 'pago'
    then coalesce((p_dados->>'data_pagamento')::date, (p_dados->>'data_competencia')::date)
  end;

  insert into public.fin_lancamentos (
    organization_id, conta_id, categoria_id, tipo, descricao,
    valor_cents, currency, data_competencia, data_vencimento, data_pagamento,
    status, forma_pagamento, beneficiario, observacoes,
    origem_tipo, idempotency_key, created_by, contraparte_org_id
  ) values (
    p_org, v_conta, v_cat, p_dados->>'tipo', p_dados->>'descricao',
    (p_dados->>'valor_cents')::bigint,
    coalesce(p_dados->>'currency', 'BRL'),
    (p_dados->>'data_competencia')::date,
    (p_dados->>'data_vencimento')::date,
    v_pagamento,
    v_status,
    p_dados->>'forma_pagamento',
    p_dados->>'beneficiario',
    p_dados->>'observacoes',
    'manual', v_idem, auth.uid(), v_contraparte
  )
  returning id into v_id;

  return jsonb_build_object('id', v_id, 'status', v_status, 'ja_existia', false);
end;
$$;

revoke execute on function public.fn_fin_criar_lancamento(uuid, jsonb) from public, anon;
grant execute on function public.fn_fin_criar_lancamento(uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- 3. fn_fin_marcar_intercompany — classifica (ou desclassifica) um lançamento
-- p_dados: { lancamento_id, contraparte_org_id | null }
-- ---------------------------------------------------------------------------
create or replace function public.fn_fin_marcar_intercompany(p_org uuid, p_dados jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_lanc record;
  v_contraparte uuid;
begin
  perform public.fn_fin_exigir_acesso(p_org, 'manager');

  select id, tipo, status into v_lanc
    from public.fin_lancamentos
   where id = (p_dados->>'lancamento_id')::uuid and organization_id = p_org
   for update;
  if not found then
    raise exception 'fin_lancamento_nao_encontrado' using errcode = 'P0002';
  end if;
  if v_lanc.tipo not in ('receita', 'despesa') or v_lanc.status = 'cancelado' then
    raise exception 'fin_lancamento_nao_classificavel' using errcode = '55000';
  end if;

  v_contraparte := nullif(p_dados->>'contraparte_org_id', '')::uuid;
  if v_contraparte is not null and not public.fn_fin_mesma_rede(p_org, v_contraparte) then
    raise exception 'fin_contraparte_invalida' using errcode = '22023';
  end if;

  update public.fin_lancamentos
     set contraparte_org_id = v_contraparte, updated_at = now()
   where id = v_lanc.id;

  return jsonb_build_object('id', v_lanc.id, 'contraparte_org_id', v_contraparte);
end;
$$;

revoke execute on function public.fn_fin_marcar_intercompany(uuid, jsonb) from public, anon;
grant execute on function public.fn_fin_marcar_intercompany(uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- 4. fn_fin_unidades_da_rede — as outras empresas da rede da org (só nome)
-- ---------------------------------------------------------------------------
create or replace function public.fn_fin_unidades_da_rede(p_org uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v jsonb;
begin
  perform public.fn_fin_exigir_acesso(p_org, 'agent');

  select coalesce(jsonb_agg(jsonb_build_object(
           'organization_id', o.id,
           'nome', o.display_name,
           'papel', b.role,
           'rede_nome', n.nome)
         order by (b.role = 'franchisor') desc, o.display_name), '[]'::jsonb)
    into v
    from public.org_network_members a
    join public.org_networks n on n.id = a.network_id and n.arquivada_em is null
    join public.org_network_members b on b.network_id = a.network_id and b.left_at is null
    join public.organizations o on o.id = b.organization_id
   where a.organization_id = p_org and a.left_at is null
     and b.organization_id <> p_org;

  return v;
end;
$$;

revoke execute on function public.fn_fin_unidades_da_rede(uuid) from public, anon;
grant execute on function public.fn_fin_unidades_da_rede(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 5. Acesso ao consolidado
-- ---------------------------------------------------------------------------
-- O usuário é ativo em alguma empresa ativa da rede?
create or replace function public.fn_fin_usuario_na_rede(p_network uuid, p_user uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $$
  select exists (
    select 1
      from public.user_organizations u
      join public.org_network_members m
        on m.organization_id = u.organization_id and m.left_at is null
     where u.user_id = p_user and u.revoked_at is null
       and m.network_id = p_network
  );
$$;

revoke execute on function public.fn_fin_usuario_na_rede(uuid, uuid) from public, anon, authenticated;

create or replace function public.fn_fin_pode_ver_consolidado(p_network uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $$
  select auth.uid() is not null
     and exists (select 1 from public.org_networks n where n.id = p_network and n.arquivada_em is null)
     and (
       public.fn_is_platform_admin()
       or (
         exists (
           select 1 from public.fin_rede_acesso a
            where a.network_id = p_network and a.user_id = auth.uid()
              and a.pode_ver_consolidado
         )
         and public.fn_fin_usuario_na_rede(p_network, auth.uid())
       )
     );
$$;

revoke execute on function public.fn_fin_pode_ver_consolidado(uuid) from public, anon, authenticated;

-- Redes cujo consolidado o usuário pode abrir.
create or replace function public.fn_fin_redes_visiveis()
returns jsonb
language sql
stable
security definer
set search_path to 'public'
as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', n.id, 'nome', n.nome) order by n.nome), '[]'::jsonb)
    from public.org_networks n
   where n.arquivada_em is null
     and public.fn_fin_pode_ver_consolidado(n.id);
$$;

revoke execute on function public.fn_fin_redes_visiveis() from public, anon;
grant execute on function public.fn_fin_redes_visiveis() to authenticated;

-- Conceder / revogar: só pela rota de admin da plataforma (service_role).
create or replace function public.fn_fin_rede_conceder(p_network uuid, p_user uuid, p_ator uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  if not exists (select 1 from public.org_networks where id = p_network and arquivada_em is null) then
    raise exception 'fin_rede_nao_encontrada' using errcode = 'P0002';
  end if;
  if not public.fn_fin_usuario_na_rede(p_network, p_user) then
    raise exception 'fin_usuario_fora_da_rede' using errcode = '22023';
  end if;

  if exists (
    select 1 from public.fin_rede_acesso
     where network_id = p_network and user_id = p_user and pode_ver_consolidado
  ) then
    return jsonb_build_object('ja_tinha', true);
  end if;

  insert into public.fin_rede_acesso (network_id, user_id, pode_ver_consolidado, created_by)
  values (p_network, p_user, true, p_ator)
  on conflict (network_id, user_id) do update
     set pode_ver_consolidado = true, created_by = excluded.created_by, updated_at = now();

  return jsonb_build_object('ja_tinha', false);
end;
$$;

create or replace function public.fn_fin_rede_revogar(p_network uuid, p_user uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  delete from public.fin_rede_acesso where network_id = p_network and user_id = p_user;
  return jsonb_build_object('revogado', found);
end;
$$;

-- Quem tem acesso e quem pode receber (usuários ativos das empresas da rede).
create or replace function public.fn_fin_rede_acessos(p_network uuid)
returns jsonb
language sql
stable
security definer
set search_path to 'public'
as $$
  with usuarios as (
    select u.user_id,
           min(au.email)::text as email,
           jsonb_agg(distinct jsonb_build_object('empresa', o.display_name, 'papel', u.role)) as empresas
      from public.org_network_members m
      join public.user_organizations u on u.organization_id = m.organization_id and u.revoked_at is null
      join public.organizations o on o.id = m.organization_id
      join auth.users au on au.id = u.user_id
     where m.network_id = p_network and m.left_at is null
     group by u.user_id
  )
  select jsonb_build_object(
    'com_acesso', coalesce((
      select jsonb_agg(jsonb_build_object(
               'user_id', a.user_id,
               'email', coalesce(us.email, au.email::text),
               'empresas', coalesce(us.empresas, '[]'::jsonb),
               'ativo', us.user_id is not null,
               'desde', a.created_at)
             order by coalesce(us.email, au.email::text))
        from public.fin_rede_acesso a
        left join usuarios us on us.user_id = a.user_id
        left join auth.users au on au.id = a.user_id
       where a.network_id = p_network and a.pode_ver_consolidado), '[]'::jsonb),
    'candidatos', coalesce((
      select jsonb_agg(jsonb_build_object('user_id', us.user_id, 'email', us.email, 'empresas', us.empresas)
             order by us.email)
        from usuarios us
       where not exists (
         select 1 from public.fin_rede_acesso a
          where a.network_id = p_network and a.user_id = us.user_id and a.pode_ver_consolidado
       )), '[]'::jsonb)
  );
$$;

revoke execute on function public.fn_fin_rede_conceder(uuid, uuid, uuid) from public, anon, authenticated;
revoke execute on function public.fn_fin_rede_revogar(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.fn_fin_rede_acessos(uuid) from public, anon, authenticated;
grant execute on function public.fn_fin_rede_conceder(uuid, uuid, uuid) to service_role;
grant execute on function public.fn_fin_rede_revogar(uuid, uuid) to service_role;
grant execute on function public.fn_fin_rede_acessos(uuid) to service_role;

-- A tabela só é escrita pelas funções acima.
revoke insert, update, delete on table public.fin_rede_acesso from anon, authenticated;


-- ---------------------------------------------------------------------------
-- 6. fn_fin_consolidado_rede — números por loja × código × mês
-- ---------------------------------------------------------------------------
-- Uma consulta só, com CTEs: a função é STABLE e o PostgREST a roda em
-- transação somente-leitura (tabela temporária não pode).
drop function if exists public.fn_fin_consolidado_rede(uuid, integer, integer);

create or replace function public.fn_fin_consolidado_rede(
  p_network uuid,
  p_ano integer,
  p_regime text default 'caixa'
)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_inicio date;
  v_fim date;
begin
  if not public.fn_fin_pode_ver_consolidado(p_network) then
    raise exception 'fin_sem_acesso_consolidado' using errcode = '42501';
  end if;
  if p_regime is null or p_regime not in ('caixa', 'competencia') then
    raise exception 'fin_regime_invalido' using errcode = '22023';
  end if;
  if p_ano is null or p_ano < 2000 or p_ano > 2100 then
    raise exception 'fin_periodo_invalido' using errcode = '22023';
  end if;
  v_inicio := make_date(p_ano, 1, 1);
  v_fim := make_date(p_ano + 1, 1, 1);

  return (
    with
    central as (
      select m.organization_id
        from public.org_network_members m
       where m.network_id = p_network and m.role = 'franchisor' and m.left_at is null
       limit 1
    ),
    -- Perímetro: lojas com financeiro ativo que estavam na rede em algum dia do
    -- ano. `ate` = último dia na rede (null = continua). Participação ativa
    -- vence saída antiga (saiu e voltou).
    perimetro as (
      select m.organization_id,
             case when bool_or(m.left_at is null) then null
                  else max((m.left_at at time zone 'America/Sao_Paulo')::date) end as ate,
             (array_agg(m.role order by m.left_at desc nulls first))[1] as papel
        from public.org_network_members m
       where m.network_id = p_network
         and (m.left_at is null or (m.left_at at time zone 'America/Sao_Paulo')::date >= v_inicio)
         and exists (
           select 1 from public.organization_modules om
            where om.organization_id = m.organization_id
              and om.module = 'financeiro' and om.status = 'active'
         )
       group by m.organization_id
    ),
    -- Plano da rede: um nome por código, o da central quando ela tem o código.
    plano_rede as (
      select distinct on (c.codigo)
             c.codigo, pai.codigo as parent_codigo, c.nome, c.tipo, c.natureza, c.posicao
        from public.fin_plano_contas c
        join perimetro p on p.organization_id = c.organization_id
        left join public.fin_plano_contas pai on pai.id = c.parent_id
       order by c.codigo,
                (c.organization_id = (select organization_id from central)) desc nulls last,
                c.ativa desc, c.created_at
    ),
    -- Código da rede de cada categoria das lojas: o próprio quando nome e tipo
    -- batem com o padrão; senão o do grupo (pai).
    mapa as (
      select c.id as categoria_id,
             case
               when r.codigo is not null
                    and lower(btrim(c.nome)) = lower(btrim(r.nome)) and c.tipo = r.tipo then c.codigo
               else coalesce(pai.codigo, c.codigo)
             end as codigo
        from public.fin_plano_contas c
        join perimetro p on p.organization_id = c.organization_id
        left join plano_rede r on r.codigo = c.codigo
        left join public.fin_plano_contas pai on pai.id = c.parent_id
    ),
    -- Mesmas regras de regime da DRE (fn_fin_resumo_anual).
    base as (
      select l.organization_id, l.contraparte_org_id, l.tipo, l.valor_cents, mp.codigo,
             extract(month from case when p_regime = 'caixa' then l.data_pagamento
                                     else l.data_competencia end)::int as mes,
             l.contraparte_org_id in (select organization_id from perimetro) as intercompany
        from public.fin_lancamentos l
        join perimetro p on p.organization_id = l.organization_id
        left join mapa mp on mp.categoria_id = l.categoria_id
       where l.tipo in ('receita', 'despesa')
         and (
           (p_regime = 'caixa' and l.status = 'pago'
             and l.data_pagamento >= v_inicio and l.data_pagamento < v_fim
             and (p.ate is null or l.data_pagamento <= p.ate))
           or
           (p_regime = 'competencia' and l.status in ('pago', 'pendente')
             and l.data_competencia >= v_inicio and l.data_competencia < v_fim
             and (p.ate is null or l.data_competencia <= p.ate))
         )
    )
    select jsonb_build_object(
      'rede', (select jsonb_build_object('id', n.id, 'nome', n.nome) from public.org_networks n where n.id = p_network),
      'ano', p_ano,
      'regime', p_regime,
      'lojas', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'organization_id', p.organization_id, 'nome', o.display_name,
                 'papel', p.papel, 'saiu_em', p.ate)
               order by (p.papel = 'franchisor') desc, o.display_name)
          from perimetro p join public.organizations o on o.id = p.organization_id), '[]'::jsonb),
      'categorias', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'codigo', r.codigo, 'parent_codigo', r.parent_codigo, 'nome', r.nome,
                 'tipo', r.tipo, 'natureza', r.natureza)
               order by r.posicao, r.codigo)
          from plano_rede r), '[]'::jsonb),
      'realizado', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'organization_id', s.organization_id, 'codigo', s.codigo, 'tipo', s.tipo, 'mes', s.mes,
                 'valor_cents', s.total, 'intercompany_cents', s.ic))
          from (
            select b.organization_id, b.codigo, b.tipo, b.mes,
                   sum(b.valor_cents) as total,
                   coalesce(sum(b.valor_cents) filter (where b.intercompany), 0) as ic
              from base b
             group by 1, 2, 3, 4
          ) s), '[]'::jsonb),
      'previsto', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'organization_id', s.organization_id, 'codigo', s.codigo, 'mes', s.mes, 'valor_cents', s.total))
          from (
            select o.organization_id, mp.codigo, o.mes, sum(o.previsto_cents) as total
              from public.fin_orcamento o
              join perimetro p on p.organization_id = o.organization_id
              join mapa mp on mp.categoria_id = o.categoria_id
             where o.ano = p_ano
               and (p.ate is null or make_date(p_ano, o.mes, 1) <= p.ate)
             group by 1, 2, 3
          ) s), '[]'::jsonb),
      -- Conciliação: o que cada loja lançou contra cada outra do perímetro.
      'intercompany', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'organization_id', s.organization_id, 'contraparte_org_id', s.contraparte_org_id,
                 'tipo', s.tipo, 'valor_cents', s.total))
          from (
            select b.organization_id, b.contraparte_org_id, b.tipo, sum(b.valor_cents) as total
              from base b
             where b.intercompany
             group by 1, 2, 3
          ) s), '[]'::jsonb)
    )
  );
end;
$$;

revoke execute on function public.fn_fin_consolidado_rede(uuid, integer, text) from public, anon;
grant execute on function public.fn_fin_consolidado_rede(uuid, integer, text) to authenticated;

-- Conferência
select p.proname,
       pg_get_function_identity_arguments(p.oid) as args,
       has_function_privilege('authenticated', p.oid, 'execute') as authenticated_executa,
       has_function_privilege('anon', p.oid, 'execute') as anon_executa
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public'
   and p.proname in ('fn_fin_mesma_rede', 'fn_fin_criar_lancamento', 'fn_fin_marcar_intercompany',
                     'fn_fin_unidades_da_rede', 'fn_fin_usuario_na_rede', 'fn_fin_pode_ver_consolidado',
                     'fn_fin_redes_visiveis', 'fn_fin_rede_conceder', 'fn_fin_rede_revogar',
                     'fn_fin_rede_acessos', 'fn_fin_consolidado_rede')
 order by 1;

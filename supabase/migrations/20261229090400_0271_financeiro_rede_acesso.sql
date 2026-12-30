-- 0271 — Módulo Financeiro, Fase 1: acesso financeiro da rede + consolidado.
--
-- Spec: Claude Doc "Spec Técnica F1" §1.7, §3.7.
--
-- Tabela:
--   fin_rede_acesso           quem vê o consolidado / lojas individuais
--
-- Função:
--   fn_fin_consolidado_rede   retorna totais agregados de todas as lojas da rede
--
-- Depende de org_networks / org_network_members (0252).
-- Aditiva. Nenhum DROP.

-- ---------------------------------------------------------------------------
-- 1. fin_rede_acesso
-- ---------------------------------------------------------------------------
create table if not exists public.fin_rede_acesso (
  id                   uuid primary key default gen_random_uuid(),
  network_id           uuid not null references public.org_networks(id) on delete cascade,
  user_id              uuid not null references auth.users(id) on delete cascade,
  pode_ver_consolidado boolean not null default false,
  pode_ver_lojas       uuid[] not null default '{}',
  created_by           uuid references auth.users(id) on delete set null,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);

comment on table public.fin_rede_acesso is
  'Permissão de acesso financeiro na rede. pode_ver_consolidado = soma todas as lojas. Migration 0271.';

create unique index if not exists uq_fin_rede_acesso_user
  on public.fin_rede_acesso (network_id, user_id);

alter table public.fin_rede_acesso enable row level security;

drop policy if exists fin_rede_acesso_select on public.fin_rede_acesso;
create policy fin_rede_acesso_select on public.fin_rede_acesso for select
  using (
    public.fn_is_platform_admin()
    or network_id in (
      select m.network_id from public.org_network_members m
       where m.left_at is null
         and m.organization_id in (select public.fn_user_org_ids())
    )
  );

revoke all on table public.fin_rede_acesso from anon;

-- ---------------------------------------------------------------------------
-- 2. fn_fin_consolidado_rede
-- ---------------------------------------------------------------------------
-- Retorna totais do mês por categoria, somando todas as lojas ativas da rede.
-- Acesso: o usuário precisa ter fin_rede_acesso.pode_ver_consolidado = true.
create or replace function public.fn_fin_consolidado_rede(
  p_network uuid,
  p_ano integer,
  p_mes integer
)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_uid uuid;
  v_mes_inicio date;
  v_mes_fim date;
  v_lojas uuid[];
  v_totais jsonb;
  v_por_categoria jsonb;
  v_por_loja jsonb;
begin
  v_uid := auth.uid();
  if v_uid is null then
    raise exception 'fin_sem_sessao' using errcode = '42501';
  end if;

  -- Verifica permissão de consolidado
  if not public.fn_is_platform_admin() then
    if not exists (
      select 1 from public.fin_rede_acesso
       where network_id = p_network
         and user_id = v_uid
         and pode_ver_consolidado = true
    ) then
      raise exception 'fin_sem_acesso_consolidado' using errcode = '42501';
    end if;
  end if;

  v_mes_inicio := make_date(p_ano, p_mes, 1);
  v_mes_fim := (v_mes_inicio + interval '1 month' - interval '1 day')::date;

  -- Lojas ativas da rede (franqueados + central)
  select array_agg(m.organization_id) into v_lojas
    from public.org_network_members m
   where m.network_id = p_network
     and m.left_at is null;

  if v_lojas is null or array_length(v_lojas, 1) is null then
    return jsonb_build_object('lojas', '[]'::jsonb, 'totais', null, 'por_categoria', '[]'::jsonb);
  end if;

  -- Totais gerais
  select jsonb_build_object(
    'receita_cents', coalesce(sum(case when l.tipo = 'receita' then l.valor_cents else 0 end), 0),
    'despesa_cents', coalesce(sum(case when l.tipo = 'despesa' then l.valor_cents else 0 end), 0),
    'estorno_cents', coalesce(sum(case when l.tipo = 'estorno' then l.valor_cents else 0 end), 0),
    'saldo_cents',   coalesce(sum(case
      when l.tipo in ('receita','estorno') then l.valor_cents
      when l.tipo = 'despesa' then -l.valor_cents
      else 0
    end), 0)
  ) into v_totais
    from public.fin_lancamentos l
   where l.organization_id = any(v_lojas)
     and l.status = 'pago'
     and l.data_competencia between v_mes_inicio and v_mes_fim;

  -- Por categoria
  select coalesce(jsonb_agg(row_to_json(sub)), '[]'::jsonb) into v_por_categoria
    from (
      select
        c.id as categoria_id,
        c.nome as categoria_nome,
        c.tipo as categoria_tipo,
        sum(case when l.tipo in ('receita','estorno') then l.valor_cents else -l.valor_cents end) as saldo_cents,
        count(*) as qtd_lancamentos
      from public.fin_lancamentos l
      join public.fin_plano_contas c on c.id = l.categoria_id
     where l.organization_id = any(v_lojas)
       and l.status = 'pago'
       and l.data_competencia between v_mes_inicio and v_mes_fim
       and l.categoria_id is not null
     group by c.id, c.nome, c.tipo
     order by c.nome
    ) sub;

  -- Por loja
  select coalesce(jsonb_agg(row_to_json(sub)), '[]'::jsonb) into v_por_loja
    from (
      select
        o.id as organization_id,
        o.display_name as loja_nome,
        coalesce(sum(case when l.tipo = 'receita' then l.valor_cents else 0 end), 0) as receita_cents,
        coalesce(sum(case when l.tipo = 'despesa' then l.valor_cents else 0 end), 0) as despesa_cents
      from unnest(v_lojas) as lid(org_id)
      join public.organizations o on o.id = lid.org_id
      left join public.fin_lancamentos l
        on l.organization_id = lid.org_id
       and l.status = 'pago'
       and l.data_competencia between v_mes_inicio and v_mes_fim
     group by o.id, o.display_name
     order by o.display_name
    ) sub;

  return jsonb_build_object(
    'lojas', v_por_loja,
    'totais', v_totais,
    'por_categoria', v_por_categoria
  );
end;
$$;

revoke execute on function public.fn_fin_consolidado_rede(uuid, integer, integer) from public, anon;
grant execute on function public.fn_fin_consolidado_rede(uuid, integer, integer) to authenticated;

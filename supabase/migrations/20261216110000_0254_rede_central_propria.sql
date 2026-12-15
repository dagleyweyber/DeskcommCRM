-- 0254 — Rede de franquia: central PRÓPRIA da franqueadora e troca de central.
--
-- Prática de mercado (ERPs de franquia): a franqueadora / centro de distribuição
-- é uma EMPRESA À PARTE no sistema — estoque, equipe e custo próprios — e não uma
-- das lojas que atende paciente. A 0252 já modela a central como organização;
-- faltava (a) criar essa empresa pela tela da rede e (b) trocar a central de uma
-- rede que nasceu com uma clínica no papel (a regra "a central não sai da própria
-- rede" bloqueava qualquer troca).
--
--   fn_rede_admin_trocar_central  troca a franqueadora de uma rede. A antiga vira
--                                 franqueada (padrão) ou sai. Pedido em andamento
--                                 (de qualquer uma das duas) trava a troca: os
--                                 pedidos abertos têm a central antiga como origem.
--   fn_rede_admin_criar_central   cria a empresa da central (estoque ligado, sem
--                                 onboarding de WhatsApp) e, NA MESMA TRANSAÇÃO,
--                                 cria a rede com ela ou a põe como central de uma
--                                 rede existente. Falhou um passo, nada fica.
--
-- Só ACRESCENTA funções (service_role; a rota do admin confere MFA e audita).

-- ---------------------------------------------------------------------------
-- Trocar a central
-- ---------------------------------------------------------------------------
create or replace function public.fn_rede_admin_trocar_central(
  p_network uuid,
  p_nova uuid,
  p_ator uuid,
  p_antiga_vira_franqueada boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_antiga record;
  v_nova record;
  v_pendencia text;
begin
  if not exists (select 1 from public.org_networks where id = p_network and arquivada_em is null) then
    raise exception 'rede_nao_encontrada' using errcode = 'P0002';
  end if;
  if not exists (select 1 from public.organizations where id = p_nova and status <> 'redacted') then
    raise exception 'rede_org_nao_encontrada' using errcode = 'P0002';
  end if;

  select * into v_antiga from public.org_network_members
   where network_id = p_network and role = 'franchisor' and left_at is null
   for update;

  if found and v_antiga.organization_id = p_nova then
    return jsonb_build_object('ja_era', true, 'central_anterior', p_nova);
  end if;

  -- A nova central: livre, ou franqueada DESTA rede (promoção). De outra rede, não.
  select * into v_nova from public.org_network_members
   where organization_id = p_nova and left_at is null
   for update;
  if found and v_nova.network_id <> p_network then
    raise exception 'rede_org_ja_em_rede' using errcode = '23505';
  end if;

  -- Pedido aberto tem a central antiga como origem (e a loja como destino):
  -- trocar no meio deixaria a guia sem quem despachar ou receber.
  if v_antiga.id is not null then
    v_pendencia := public.fn_rede_pendencias_da_org(p_network, v_antiga.organization_id);
    if v_pendencia is not null then
      raise exception 'rede_org_com_pendencia' using errcode = '55000', detail = v_pendencia;
    end if;
  end if;
  if v_nova.id is not null then
    v_pendencia := public.fn_rede_pendencias_da_org(p_network, p_nova);
    if v_pendencia is not null then
      raise exception 'rede_org_com_pendencia' using errcode = '55000', detail = v_pendencia;
    end if;
    update public.org_network_members set left_at = now(), left_by = p_ator where id = v_nova.id;
  end if;

  if v_antiga.id is not null then
    update public.org_network_members set left_at = now(), left_by = p_ator where id = v_antiga.id;
  end if;

  insert into public.org_network_members (network_id, organization_id, role, joined_by)
  values (p_network, p_nova, 'franchisor', p_ator);

  if v_antiga.id is not null and coalesce(p_antiga_vira_franqueada, true) then
    insert into public.org_network_members (network_id, organization_id, role, joined_by)
    values (p_network, v_antiga.organization_id, 'franchisee', p_ator);
  end if;

  update public.org_networks set updated_at = now() where id = p_network;

  return jsonb_build_object(
    'ja_era', false,
    'central_anterior', v_antiga.organization_id,
    'antiga_ficou', v_antiga.id is not null and coalesce(p_antiga_vira_franqueada, true)
  );
end;
$$;

revoke execute on function public.fn_rede_admin_trocar_central(uuid, uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function public.fn_rede_admin_trocar_central(uuid, uuid, uuid, boolean) to service_role;

-- ---------------------------------------------------------------------------
-- Criar a central própria (empresa + estoque + rede), atômico.
-- Exatamente um destino: p_rede_nome (rede nova) OU p_network (rede existente,
-- troca a central).
-- ---------------------------------------------------------------------------
create or replace function public.fn_rede_admin_criar_central(
  p_nome_central text,
  p_ator uuid,
  p_rede_nome text default null,
  p_network uuid default null,
  p_antiga_vira_franqueada boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_nome text := btrim(coalesce(p_nome_central, ''));
  v_base text;
  v_slug text;
  v_org uuid;
  v_rede uuid;
  v_tentativa int := 0;
begin
  if char_length(v_nome) not between 2 and 120 then
    raise exception 'rede_central_nome_invalido' using errcode = '23514';
  end if;
  if (p_rede_nome is null) = (p_network is null) then
    raise exception 'rede_central_destino_invalido' using errcode = '22023';
  end if;

  -- Slug no mesmo formato do cadastro (lib/auth/provision.ts): sem acento,
  -- minúsculo, hífens, até 32 caracteres; colisão ganha sufixo aleatório.
  v_base := left(
    btrim(regexp_replace(
      lower(translate(v_nome,
        'ÁÀÂÃÄáàâãäÉÈÊËéèêëÍÌÎÏíìîïÓÒÔÕÖóòôõöÚÙÛÜúùûüÇçÑñ',
        'AAAAAaaaaaEEEEeeeeIIIIiiiiOOOOOoooooUUUUuuuuCcNn')),
      '[^a-z0-9]+', '-', 'g'), '-'),
    32);
  if v_base = '' then
    v_base := 'central';
  end if;

  loop
    v_tentativa := v_tentativa + 1;
    v_slug := case when v_tentativa = 1 then v_base
                   else left(v_base, 27) || '-' || substr(md5(random()::text), 1, 4) end;
    begin
      insert into public.organizations (slug, display_name, legal_name, status, settings, created_by, onboarded_at)
      values (v_slug, v_nome, v_nome, 'active',
              jsonb_build_object('plan', 'standard', 'central_da_rede', true),
              p_ator, now())
      returning id into v_org;
      exit;
    exception when unique_violation then
      if v_tentativa >= 5 then
        raise exception 'rede_central_slug_esgotado' using errcode = '23505';
      end if;
    end;
  end loop;

  -- A central existe para o estoque da rede: o módulo nasce ligado (ADR-0003:
  -- organization_modules é escrito só pelo admin — este é um caminho do admin).
  insert into public.organization_modules
    (organization_id, module, status, activated_at, activated_by, notes, updated_at)
  values
    (v_org, 'clinica_estoque', 'active', now(), p_ator, 'Central da rede (criada em /admin/redes).', now());

  if p_rede_nome is not null then
    v_rede := (public.fn_rede_admin_criar(p_rede_nome, v_org, p_ator) ->> 'id')::uuid;
  else
    perform public.fn_rede_admin_trocar_central(p_network, v_org, p_ator, p_antiga_vira_franqueada);
    v_rede := p_network;
  end if;

  return jsonb_build_object('organization_id', v_org, 'slug', v_slug, 'network_id', v_rede);
end;
$$;

revoke execute on function public.fn_rede_admin_criar_central(text, uuid, text, uuid, boolean) from public, anon, authenticated;
grant execute on function public.fn_rede_admin_criar_central(text, uuid, text, uuid, boolean) to service_role;

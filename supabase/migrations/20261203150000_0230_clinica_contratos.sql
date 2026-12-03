-- 0230 — Módulos Clínica, Fase 2c: modelo de contrato versionado e contrato em PDF.
--
-- Spec: docs/specs/clinica/SPEC-modulo-clinica-estetica.md §3.5, §8.2 (passo 1).
-- Adaptações: ADR-0002, ADR-0006. Só ACRESCENTA (tabelas, funções, bucket).
--
--   clinica_contrato_modelos         o "documento" (nome, tipo).
--   clinica_contrato_modelo_versoes  o TEXTO, versionado: no máximo 1 rascunho por
--                                    modelo; versão publicada NUNCA muda (trigger —
--                                    vale até para o service role). Corrigir = nova versão.
--   clinica_contratos                o contrato de UMA venda: versão do modelo usada,
--                                    caminho do PDF no bucket e SHA-256 dele. Estados
--                                    já incluem os da assinatura (2d), para a 2d não
--                                    precisar mexer na máquina.
--   clinica_contrato_eventos         trilha append-only (UPDATE/DELETE barrados por
--                                    grant E por trigger).
--   bucket `contratos`               privado, sem policy para authenticated: só o
--                                    servidor (service role) sobe e lê, e confere o hash
--                                    em toda leitura. Nome do objeto = <org>/<venda>/<sha256>.pdf.
--
-- O PDF é gerado no servidor (rota da venda) a partir da versão PUBLICADA; o banco
-- só registra (fn_clinica_registrar_contrato), e confere que o arquivo existe no
-- bucket com o nome que o hash exige — registro apontando para PDF inexistente ou
-- trocado não entra.
--
-- Rascunho: gerente+ (RLS, via fn_clinica_salvar_rascunho_contrato, security
-- invoker). Publicar: só dono (fn_clinica_publicar_modelo_contrato, definer).

-- ---------------------------------------------------------------------------
-- Modelos
-- ---------------------------------------------------------------------------
create table if not exists public.clinica_contrato_modelos (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  nome text not null check (char_length(btrim(nome)) between 1 and 120),
  tipo text not null default 'contrato' check (tipo in ('contrato', 'distrato')),
  arquivado_em timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null
);

comment on table public.clinica_contrato_modelos is
  'Modelos de contrato da clínica (o texto fica em clinica_contrato_modelo_versoes). Migration 0230.';

create unique index if not exists uq_clinica_contrato_modelos_nome
  on public.clinica_contrato_modelos (organization_id, lower(nome))
  where arquivado_em is null;

alter table public.clinica_contrato_modelos enable row level security;

drop policy if exists clinica_contrato_modelos_select on public.clinica_contrato_modelos;
create policy clinica_contrato_modelos_select on public.clinica_contrato_modelos for select
  using (organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes')));

drop policy if exists clinica_contrato_modelos_insert on public.clinica_contrato_modelos;
create policy clinica_contrato_modelos_insert on public.clinica_contrato_modelos for insert
  with check (
    organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes'))
    and (public.fn_is_platform_admin() or public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists clinica_contrato_modelos_update on public.clinica_contrato_modelos;
create policy clinica_contrato_modelos_update on public.clinica_contrato_modelos for update
  using (
    organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes'))
    and (public.fn_is_platform_admin() or public.fn_role_at_least(organization_id, 'manager'))
  )
  with check (
    organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes'))
    and (public.fn_is_platform_admin() or public.fn_role_at_least(organization_id, 'manager'))
  );

revoke all on public.clinica_contrato_modelos from anon;
revoke delete on public.clinica_contrato_modelos from authenticated;

-- ---------------------------------------------------------------------------
-- Versões (o texto)
-- ---------------------------------------------------------------------------
create table if not exists public.clinica_contrato_modelo_versoes (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  modelo_id uuid not null references public.clinica_contrato_modelos(id) on delete cascade,
  versao integer not null check (versao >= 1),
  corpo text not null check (char_length(corpo) between 1 and 100000),
  clausula_aceite text not null check (char_length(btrim(clausula_aceite)) between 10 and 4000),
  status text not null default 'rascunho' check (status in ('rascunho', 'publicada')),
  publicada_em timestamptz,
  publicada_por uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null,
  constraint uq_clinica_contrato_modelo_versoes unique (modelo_id, versao),
  constraint clinica_contrato_modelo_versoes_publicada_tem_data
    check ((status = 'publicada') = (publicada_em is not null))
);

comment on table public.clinica_contrato_modelo_versoes is
  'Texto versionado do modelo de contrato. Publicada = imutável (trigger). 1 rascunho por modelo. Migration 0230.';

create unique index if not exists uq_clinica_contrato_modelo_um_rascunho
  on public.clinica_contrato_modelo_versoes (modelo_id)
  where status = 'rascunho';

-- Versão e modelo da MESMA org; publicada não muda nem some.
create or replace function public.fn_clinica_versao_contrato_guarda()
returns trigger
language plpgsql
set search_path to 'public'
as $$
begin
  if tg_op = 'DELETE' then
    -- Exceção única: a org inteira está sendo apagada (cascata) — ela já não existe.
    if old.status = 'publicada'
       and exists (select 1 from public.organizations o where o.id = old.organization_id) then
      raise exception 'clinica_versao_publicada_imutavel' using errcode = '55000';
    end if;
    return old;
  end if;

  if not exists (
    select 1 from public.clinica_contrato_modelos m
     where m.id = new.modelo_id and m.organization_id = new.organization_id
  ) then
    raise exception 'clinica_versao_de_outra_org' using errcode = '23514';
  end if;

  if tg_op = 'UPDATE' then
    if old.status = 'publicada' then
      raise exception 'clinica_versao_publicada_imutavel' using errcode = '55000';
    end if;
    if new.modelo_id is distinct from old.modelo_id
       or new.organization_id is distinct from old.organization_id
       or new.versao is distinct from old.versao then
      raise exception 'clinica_versao_publicada_imutavel' using errcode = '55000';
    end if;
  end if;
  return new;
end;
$$;

revoke execute on function public.fn_clinica_versao_contrato_guarda() from public, anon;

drop trigger if exists trg_clinica_versao_contrato_guarda on public.clinica_contrato_modelo_versoes;
create trigger trg_clinica_versao_contrato_guarda
  before insert or update or delete on public.clinica_contrato_modelo_versoes
  for each row execute function public.fn_clinica_versao_contrato_guarda();

alter table public.clinica_contrato_modelo_versoes enable row level security;

drop policy if exists clinica_contrato_modelo_versoes_select on public.clinica_contrato_modelo_versoes;
create policy clinica_contrato_modelo_versoes_select on public.clinica_contrato_modelo_versoes for select
  using (organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes')));

-- Gerente escreve RASCUNHO; publicar é pela função do dono (with check barra status publicada).
drop policy if exists clinica_contrato_modelo_versoes_insert on public.clinica_contrato_modelo_versoes;
create policy clinica_contrato_modelo_versoes_insert on public.clinica_contrato_modelo_versoes for insert
  with check (
    status = 'rascunho'
    and organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes'))
    and (public.fn_is_platform_admin() or public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists clinica_contrato_modelo_versoes_update on public.clinica_contrato_modelo_versoes;
create policy clinica_contrato_modelo_versoes_update on public.clinica_contrato_modelo_versoes for update
  using (
    status = 'rascunho'
    and organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes'))
    and (public.fn_is_platform_admin() or public.fn_role_at_least(organization_id, 'manager'))
  )
  with check (
    status = 'rascunho'
    and organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes'))
    and (public.fn_is_platform_admin() or public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists clinica_contrato_modelo_versoes_delete on public.clinica_contrato_modelo_versoes;
create policy clinica_contrato_modelo_versoes_delete on public.clinica_contrato_modelo_versoes for delete
  using (
    status = 'rascunho'
    and organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes'))
    and (public.fn_is_platform_admin() or public.fn_role_at_least(organization_id, 'manager'))
  );

revoke all on public.clinica_contrato_modelo_versoes from anon;

-- ---------------------------------------------------------------------------
-- Contratos
-- ---------------------------------------------------------------------------
create table if not exists public.clinica_contratos (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  venda_id uuid not null references public.clinica_vendas(id),
  contact_id uuid not null references public.contacts(id),
  modelo_versao_id uuid not null references public.clinica_contrato_modelo_versoes(id),
  tipo text not null default 'contrato' check (tipo in ('contrato', 'distrato')),
  status text not null default 'gerado'
    check (status in ('gerado', 'enviado', 'visualizado', 'assinado', 'expirado', 'cancelado')),
  pdf_path text not null,
  pdf_sha256 text not null check (pdf_sha256 ~ '^[0-9a-f]{64}$'),
  pdf_bytes integer not null check (pdf_bytes > 0),
  cancelado_em timestamptz,
  cancelado_motivo text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null,
  constraint clinica_contratos_cancelado_tem_motivo
    check (status <> 'cancelado' or (cancelado_em is not null and cancelado_motivo is not null))
);

comment on table public.clinica_contratos is
  'Contrato de uma venda: versão do modelo, PDF no bucket `contratos` e SHA-256. Escrita só por função. Migration 0230.';

-- Um contrato VIVO por venda (cancelado/expirado não contam: gerar de novo é permitido).
create unique index if not exists uq_clinica_contratos_vivo_por_venda
  on public.clinica_contratos (venda_id)
  where status in ('gerado', 'enviado', 'visualizado', 'assinado');
create index if not exists idx_clinica_contratos_org_criado
  on public.clinica_contratos (organization_id, created_at desc);

create or replace function public.fn_clinica_contrato_guarda()
returns trigger
language plpgsql
set search_path to 'public'
as $$
begin
  if new.organization_id is distinct from old.organization_id
     or new.venda_id is distinct from old.venda_id
     or new.contact_id is distinct from old.contact_id
     or new.modelo_versao_id is distinct from old.modelo_versao_id
     or new.tipo is distinct from old.tipo
     or new.pdf_path is distinct from old.pdf_path
     or new.pdf_sha256 is distinct from old.pdf_sha256
     or new.pdf_bytes is distinct from old.pdf_bytes
     or new.created_at is distinct from old.created_at then
    raise exception 'clinica_contrato_imutavel' using errcode = '55000';
  end if;
  if new.status is distinct from old.status and not (
       (old.status = 'gerado' and new.status in ('enviado', 'cancelado'))
    or (old.status = 'enviado' and new.status in ('visualizado', 'assinado', 'expirado', 'cancelado'))
    or (old.status = 'visualizado' and new.status in ('assinado', 'expirado', 'cancelado'))
  ) then
    raise exception 'clinica_contrato_transicao_invalida' using errcode = '55000';
  end if;
  return new;
end;
$$;

revoke execute on function public.fn_clinica_contrato_guarda() from public, anon;

drop trigger if exists trg_clinica_contrato_guarda on public.clinica_contratos;
create trigger trg_clinica_contrato_guarda
  before update on public.clinica_contratos
  for each row execute function public.fn_clinica_contrato_guarda();

alter table public.clinica_contratos enable row level security;

drop policy if exists clinica_contratos_select on public.clinica_contratos;
create policy clinica_contratos_select on public.clinica_contratos for select
  using (organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes')));

revoke all on public.clinica_contratos from anon;
revoke insert, update, delete on public.clinica_contratos from authenticated;

-- ---------------------------------------------------------------------------
-- Eventos do contrato (append-only)
-- ---------------------------------------------------------------------------
create table if not exists public.clinica_contrato_eventos (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  contrato_id uuid not null references public.clinica_contratos(id),
  tipo text not null
    check (tipo in ('gerado', 'cancelado', 'enviado', 'visualizado', 'codigo_enviado', 'assinado', 'expirado')),
  payload jsonb not null default '{}'::jsonb,
  ator_user_id uuid references auth.users(id) on delete set null,
  ocorrido_em timestamptz not null default now()
);

comment on table public.clinica_contrato_eventos is
  'Trilha do contrato (spec contract_events). Append-only: UPDATE/DELETE barrados por grant e trigger. Migration 0230.';

create index if not exists idx_clinica_contrato_eventos_contrato
  on public.clinica_contrato_eventos (contrato_id, ocorrido_em);

create or replace function public.fn_clinica_contrato_evento_imutavel()
returns trigger
language plpgsql
set search_path to 'public'
as $$
begin
  -- Exceção única: DELETE em cascata da org inteira (a org já não existe).
  if tg_op = 'DELETE'
     and not exists (select 1 from public.organizations o where o.id = old.organization_id) then
    return old;
  end if;
  raise exception 'clinica_contrato_evento_imutavel' using errcode = '55000';
end;
$$;

revoke execute on function public.fn_clinica_contrato_evento_imutavel() from public, anon;

drop trigger if exists trg_clinica_contrato_evento_imutavel on public.clinica_contrato_eventos;
create trigger trg_clinica_contrato_evento_imutavel
  before update or delete on public.clinica_contrato_eventos
  for each row execute function public.fn_clinica_contrato_evento_imutavel();

alter table public.clinica_contrato_eventos enable row level security;

drop policy if exists clinica_contrato_eventos_select on public.clinica_contrato_eventos;
create policy clinica_contrato_eventos_select on public.clinica_contrato_eventos for select
  using (organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes')));

revoke all on public.clinica_contrato_eventos from anon;
revoke insert, update, delete on public.clinica_contrato_eventos from authenticated;

-- ---------------------------------------------------------------------------
-- Bucket privado `contratos` (sem policy para authenticated: só o servidor)
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('contratos', 'contratos', false, 10485760, array['application/pdf'])
on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- Salvar rascunho (gerente+; security invoker: roda com a RLS de quem chama)
-- ---------------------------------------------------------------------------
-- p_modelo NULL cria o modelo e a versão 1. Com modelo: atualiza o rascunho, ou
-- abre o próximo número de versão se só houver publicadas. Devolve
-- { modelo_id, versao_id, versao }.
create or replace function public.fn_clinica_salvar_rascunho_contrato(p_org uuid, p_modelo uuid, p_dados jsonb)
returns jsonb
language plpgsql
security invoker
set search_path to 'public'
as $$
declare
  v_modelo uuid := p_modelo;
  v_versao_id uuid;
  v_versao integer;
begin
  if v_modelo is null then
    insert into public.clinica_contrato_modelos (organization_id, nome, tipo, created_by)
    values (p_org, btrim(p_dados ->> 'nome'), coalesce(p_dados ->> 'tipo', 'contrato'), auth.uid())
    returning id into v_modelo;
  else
    update public.clinica_contrato_modelos
       set nome = btrim(p_dados ->> 'nome'), updated_at = now()
     where id = v_modelo and organization_id = p_org and arquivado_em is null;
    if not found then
      raise exception 'clinica_contrato_modelo_nao_encontrado' using errcode = 'P0002';
    end if;
  end if;

  update public.clinica_contrato_modelo_versoes
     set corpo = p_dados ->> 'corpo',
         clausula_aceite = btrim(p_dados ->> 'clausula_aceite'),
         updated_at = now()
   where modelo_id = v_modelo and organization_id = p_org and status = 'rascunho'
  returning id, versao into v_versao_id, v_versao;

  if v_versao_id is null then
    select coalesce(max(versao), 0) + 1 into v_versao
      from public.clinica_contrato_modelo_versoes where modelo_id = v_modelo;
    insert into public.clinica_contrato_modelo_versoes
      (organization_id, modelo_id, versao, corpo, clausula_aceite, status, created_by)
    values (p_org, v_modelo, v_versao, p_dados ->> 'corpo', btrim(p_dados ->> 'clausula_aceite'), 'rascunho', auth.uid())
    returning id into v_versao_id;
  end if;

  return jsonb_build_object('modelo_id', v_modelo, 'versao_id', v_versao_id, 'versao', v_versao);
end;
$$;

revoke execute on function public.fn_clinica_salvar_rascunho_contrato(uuid, uuid, jsonb) from public, anon;
grant execute on function public.fn_clinica_salvar_rascunho_contrato(uuid, uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- Publicar o rascunho (só dono)
-- ---------------------------------------------------------------------------
create or replace function public.fn_clinica_publicar_modelo_contrato(p_org uuid, p_modelo uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_versao_id uuid;
  v_versao integer;
begin
  perform public.fn_clinica_exigir_acesso(p_org, 'admin');

  select v.id, v.versao into v_versao_id, v_versao
    from public.clinica_contrato_modelo_versoes v
    join public.clinica_contrato_modelos m on m.id = v.modelo_id
   where v.modelo_id = p_modelo and v.organization_id = p_org and v.status = 'rascunho'
     and m.arquivado_em is null
   for update of v;
  if v_versao_id is null then
    raise exception 'clinica_contrato_sem_rascunho' using errcode = 'P0002';
  end if;

  update public.clinica_contrato_modelo_versoes
     set status = 'publicada', publicada_em = now(), publicada_por = auth.uid(), updated_at = now()
   where id = v_versao_id;

  return jsonb_build_object('versao_id', v_versao_id, 'versao', v_versao);
end;
$$;

revoke execute on function public.fn_clinica_publicar_modelo_contrato(uuid, uuid) from public, anon;
grant execute on function public.fn_clinica_publicar_modelo_contrato(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Registrar o contrato gerado (atendente+)
-- ---------------------------------------------------------------------------
-- O servidor já gerou o PDF e o subiu no bucket. Aqui o banco confere: venda
-- aguardando contrato, versão PUBLICADA da org, e o objeto existe no bucket com
-- o nome que o hash exige (<org>/<venda>/<sha256>.pdf). Contrato anterior ainda
-- não enviado é cancelado (fica na trilha); já enviado bloqueia — cancelar envio
-- é outra decisão (2d). Devolve { id }.
create or replace function public.fn_clinica_registrar_contrato(
  p_org uuid,
  p_venda uuid,
  p_contrato uuid,
  p_versao uuid,
  p_sha256 text,
  p_bytes integer
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_venda record;
  v_path text;
  v_anterior record;
begin
  perform public.fn_clinica_exigir_acesso(p_org, 'agent');

  select id, contact_id, status into v_venda
    from public.clinica_vendas
   where id = p_venda and organization_id = p_org
   for update;
  if not found then
    raise exception 'clinica_venda_nao_encontrada' using errcode = 'P0002';
  end if;
  if v_venda.status <> 'aguardando_contrato' then
    raise exception 'clinica_venda_estado_invalido' using errcode = '55000';
  end if;

  if not exists (
    select 1 from public.clinica_contrato_modelo_versoes
     where id = p_versao and organization_id = p_org and status = 'publicada'
  ) then
    raise exception 'clinica_contrato_versao_invalida' using errcode = '23514';
  end if;

  if p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'clinica_contrato_hash_invalido' using errcode = '22023';
  end if;
  v_path := p_org::text || '/' || p_venda::text || '/' || p_sha256 || '.pdf';
  if not exists (select 1 from storage.objects where bucket_id = 'contratos' and name = v_path) then
    raise exception 'clinica_contrato_pdf_ausente' using errcode = '23514';
  end if;

  for v_anterior in
    select id, status from public.clinica_contratos
     where venda_id = p_venda and organization_id = p_org
       and status in ('gerado', 'enviado', 'visualizado', 'assinado')
     for update
  loop
    if v_anterior.status <> 'gerado' then
      raise exception 'clinica_contrato_ja_enviado' using errcode = '55000';
    end if;
    update public.clinica_contratos
       set status = 'cancelado', cancelado_em = now(),
           cancelado_motivo = 'Substituído por um contrato gerado de novo', updated_at = now()
     where id = v_anterior.id;
    insert into public.clinica_contrato_eventos (organization_id, contrato_id, tipo, payload, ator_user_id)
    values (p_org, v_anterior.id, 'cancelado', jsonb_build_object('motivo', 'substituido', 'por', p_contrato), auth.uid());
  end loop;

  insert into public.clinica_contratos (
    id, organization_id, venda_id, contact_id, modelo_versao_id, status, pdf_path, pdf_sha256, pdf_bytes, created_by
  ) values (
    p_contrato, p_org, p_venda, v_venda.contact_id, p_versao, 'gerado', v_path, p_sha256, p_bytes, auth.uid()
  );

  insert into public.clinica_contrato_eventos (organization_id, contrato_id, tipo, payload, ator_user_id)
  values (p_org, p_contrato, 'gerado', jsonb_build_object('sha256', p_sha256, 'bytes', p_bytes, 'versao_id', p_versao), auth.uid());

  return jsonb_build_object('id', p_contrato);
end;
$$;

revoke execute on function public.fn_clinica_registrar_contrato(uuid, uuid, uuid, uuid, text, integer) from public, anon;
grant execute on function public.fn_clinica_registrar_contrato(uuid, uuid, uuid, uuid, text, integer) to authenticated;

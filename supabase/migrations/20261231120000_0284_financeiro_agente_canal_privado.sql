-- 0284 — Financeiro F6a: Agente Financeiro no WhatsApp — canal privado,
-- vínculo do celular e base do turno do agente.
--
-- Briefing v0.3 (F6), decisões do Dagley em 2026-12-31:
--   * número PRÓPRIO do financeiro, privado: ninguém da clínica vê as
--     conversas — só o gestor que conversa com o agente;
--   * o agente age em qualquer unidade que a pessoa já gere.
--
-- SIGILO (por construção, não por filtro de tela)
--   * O canal do financeiro (`channel_sessions.finalidade = 'financeiro'`) não
--     grava NADA nas tabelas do atendimento: a rota do webhook desvia antes do
--     log bruto (`webhook_events_log`), de `messages` e de `conversations`.
--   * Trava no banco: nenhuma conversa, mensagem, log de webhook, campanha,
--     automação, agente, roteador, resgate, aviso ou assinatura pode apontar
--     para esse canal (`fn_canal_reservado_*`). Vale para qualquer caminho de
--     código, presente ou futuro.
--   * `fin_agente_mensagens`: RLS só do próprio usuário (nem o admin da empresa
--     nem o admin da plataforma leem pela aplicação).
--   * Número desconhecido: a mensagem é descartada sem guardar conteúdo.
--   * Só canal por QR (WAHA) nesta versão (CHECK): é o que as clínicas usam e
--     não depende de modelo aprovado para os alertas da F6c.
--
-- IDENTIDADE
--   O gestor gera na tela (logado, com MFA quando o perfil exige) um código
--   FIN-XXXX-XXXX de uso único (15 min, ~31^8 combinações) e o MANDA do próprio
--   WhatsApp para o número do financeiro. Isso prova a posse do celular e liga
--   o vínculo ao identificador do chat que o WhatsApp entrega (telefone ou @lid)
--   — sem depender de formato de telefone. Só o hash do código fica no banco.
--
-- PERMISSÃO DO AGENTE = PERMISSÃO DA PESSOA
--   O worker executa as ferramentas "vestido" como o usuário: dentro de uma
--   transação, `set local role authenticated` + `request.jwt.claims` com o id
--   dele — o mesmo mecanismo do PostgREST. Todas as funções e políticas do
--   financeiro valem iguais às da tela. Para isso `agent_worker` pode ASSUMIR
--   `authenticated` sem HERDAR os privilégios dele (igual ao `authenticator`).
--   Unidades permitidas = onde a pessoa é membro ativo com papel admin, manager
--   ou financeiro e o módulo está ativo (o "vê tudo" do admin da plataforma NÃO
--   vale para o agente).
--
-- FILA
--   `job_queue.kind` ganha 'fin_agente_turn' (sem contato). Uma tarefa pendente
--   por vínculo: rajada de mensagens vira um turno só.
--
-- Tem DROP CONSTRAINT (CHECK de job_queue.kind) → SQL Editor. Pode rodar ANTES
-- da imagem: a versão no ar não usa nada daqui e as travas só disparam para
-- canal marcado como financeiro (nenhum ainda).

begin;

-- ─── 1. Finalidade do canal ────────────────────────────────────────────────
alter table public.channel_sessions
  add column if not exists finalidade text not null default 'atendimento';

alter table public.channel_sessions drop constraint if exists channel_sessions_finalidade_check;
alter table public.channel_sessions
  add constraint channel_sessions_finalidade_check
  check (finalidade in ('atendimento', 'financeiro'));

alter table public.channel_sessions drop constraint if exists channel_sessions_financeiro_so_qr;
alter table public.channel_sessions
  add constraint channel_sessions_financeiro_so_qr
  check (finalidade <> 'financeiro' or provider = 'waha');

create unique index if not exists uniq_channel_sessions_um_financeiro_por_org
  on public.channel_sessions (organization_id)
  where finalidade = 'financeiro' and archived_at is null;

-- ─── 2. Trava: o canal do financeiro não serve a mais nada ─────────────────
create or replace function public.fn_canal_reservado_channel_session()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  if new.channel_session_id is not null
     and exists (select 1 from public.channel_sessions
                  where id = new.channel_session_id and finalidade = 'financeiro') then
    raise exception 'canal_reservado_ao_financeiro'
      using errcode = 'P0001',
            hint = 'O número do financeiro é privado: não atende conversas, campanhas nem automações.';
  end if;
  return new;
end;
$$;

create or replace function public.fn_canal_reservado_canal_id()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  if new.canal_id is not null
     and exists (select 1 from public.channel_sessions
                  where id = new.canal_id and finalidade = 'financeiro') then
    raise exception 'canal_reservado_ao_financeiro'
      using errcode = 'P0001',
            hint = 'O número do financeiro é privado: não atende conversas, campanhas nem automações.';
  end if;
  return new;
end;
$$;

revoke execute on function public.fn_canal_reservado_channel_session() from public, anon, authenticated;
revoke execute on function public.fn_canal_reservado_canal_id() from public, anon, authenticated;

do $$
declare
  t text;
begin
  foreach t in array array[
    'conversations', 'messages', 'webhook_events_log', 'whatsapp_campaigns',
    'whatsapp_template_automations', 'ai_agent_versions', 'ai_routers',
    'resgate_config', 'resgate_envios', 'clinica_contrato_assinaturas', 'outbound_copies'
  ] loop
    execute format('drop trigger if exists trg_canal_reservado_financeiro on public.%I', t);
    execute format(
      'create trigger trg_canal_reservado_financeiro before insert or update of channel_session_id on public.%I
         for each row execute function public.fn_canal_reservado_channel_session()', t);
  end loop;
end;
$$;

drop trigger if exists trg_canal_reservado_financeiro on public.clinica_pacote_avisos;
create trigger trg_canal_reservado_financeiro
  before insert or update of canal_id on public.clinica_pacote_avisos
  for each row execute function public.fn_canal_reservado_canal_id();

-- ─── 3. Vínculos (quem pode falar com o agente) ────────────────────────────
create table if not exists public.fin_agente_vinculos (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  channel_session_id uuid not null references public.channel_sessions(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  wa_chat_id text,
  codigo_hash text,
  codigo_expira_em timestamptz,
  verificado_em timestamptz,
  ativo boolean not null default true,
  revogado_em timestamptz,
  revogado_por uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint fin_agente_vinculos_verificado_tem_chat check (verificado_em is null or wa_chat_id is not null),
  constraint fin_agente_vinculos_codigo_completo check ((codigo_hash is null) = (codigo_expira_em is null))
);

create unique index if not exists uniq_fin_agente_vinculo_usuario
  on public.fin_agente_vinculos (channel_session_id, user_id) where ativo;
create unique index if not exists uniq_fin_agente_vinculo_chat
  on public.fin_agente_vinculos (channel_session_id, wa_chat_id) where ativo and wa_chat_id is not null;
create index if not exists idx_fin_agente_vinculo_codigo
  on public.fin_agente_vinculos (channel_session_id, codigo_hash) where codigo_hash is not null;

alter table public.fin_agente_vinculos enable row level security;
drop policy if exists fin_agente_vinculos_proprio on public.fin_agente_vinculos;
create policy fin_agente_vinculos_proprio on public.fin_agente_vinculos
  for select to authenticated using (user_id = auth.uid());
revoke all on public.fin_agente_vinculos from anon;
revoke insert, update, delete, truncate on public.fin_agente_vinculos from authenticated;
grant select, update on public.fin_agente_vinculos to agent_worker;

-- ─── 4. Mensagens (privadas do gestor) ─────────────────────────────────────
create table if not exists public.fin_agente_mensagens (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  vinculo_id uuid not null references public.fin_agente_vinculos(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  direcao text not null check (direcao in ('entrada', 'saida')),
  texto text,
  midia_tipo text,
  midia_ref text,
  external_id text,
  status text not null check (status in ('pendente', 'respondida', 'ignorada', 'erro', 'enviada', 'falhou')),
  created_at timestamptz not null default now()
);

create unique index if not exists uniq_fin_agente_mensagem_externa
  on public.fin_agente_mensagens (vinculo_id, external_id) where external_id is not null;
create index if not exists idx_fin_agente_mensagens_vinculo
  on public.fin_agente_mensagens (vinculo_id, created_at desc);

alter table public.fin_agente_mensagens enable row level security;
drop policy if exists fin_agente_mensagens_proprio on public.fin_agente_mensagens;
create policy fin_agente_mensagens_proprio on public.fin_agente_mensagens
  for select to authenticated using (user_id = auth.uid());
revoke all on public.fin_agente_mensagens from anon;
revoke insert, update, delete, truncate on public.fin_agente_mensagens from authenticated;
grant select, insert, update on public.fin_agente_mensagens to agent_worker;

-- ─── 5. Fila e identidade do worker ────────────────────────────────────────
alter table public.job_queue drop constraint if exists job_queue_kind_check;
alter table public.job_queue
  add constraint job_queue_kind_check
  check (kind = any (array['inbound_turn', 'followup_turn', 'watchdog', 'flywheel', 'case_reply_turn',
                           'operator_turn', 'fin_agente_turn']));

-- Assumir sem herdar, como o `authenticator` do PostgREST.
grant authenticated to agent_worker with inherit false, set true;

-- ─── 6. Quem é gestor financeiro onde ──────────────────────────────────────
-- Membro ativo com papel admin/manager/financeiro em org com o módulo ativo.
-- Sem platform_admin de propósito: o agente não herda o "vê tudo".
create or replace function public.fn_fin_agente_unidades(p_user uuid)
returns table (organization_id uuid, nome text, papel text)
language sql
stable
security definer
set search_path to 'public'
as $$
  select o.id, coalesce(o.display_name, o.legal_name, o.slug), uo.role
    from public.user_organizations uo
    join public.organizations o on o.id = uo.organization_id
    join public.organization_modules m
      on m.organization_id = uo.organization_id and m.module = 'financeiro' and m.status = 'active'
   where uo.user_id = p_user
     and uo.revoked_at is null
     and uo.role in ('admin', 'manager', 'financeiro')
   order by coalesce(o.display_name, o.legal_name, o.slug);
$$;

revoke execute on function public.fn_fin_agente_unidades(uuid) from public, anon, authenticated;
grant execute on function public.fn_fin_agente_unidades(uuid) to service_role, agent_worker;

-- ─── 7. Tela: canal do financeiro e vínculos ───────────────────────────────
-- Painel da tela: canal escolhido, canais que podem virar o do financeiro,
-- o meu vínculo e (para admin) os vínculos ativos — nomes, nunca mensagens.
create or replace function public.fn_fin_agente_painel(p_org uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_papel text;
  v_canal jsonb;
  v_opcoes jsonb := '[]'::jsonb;
  v_meu jsonb;
  v_todos jsonb := '[]'::jsonb;
begin
  v_papel := public.fn_fin_exigir_acesso(p_org, 'manager');

  select jsonb_build_object('id', c.id, 'nome', coalesce(c.display_name, c.waha_session_name),
                            'telefone', c.phone_number, 'status', c.status)
    into v_canal
    from public.channel_sessions c
   where c.organization_id = p_org and c.finalidade = 'financeiro' and c.archived_at is null;

  if v_papel = 'admin' then
    select coalesce(jsonb_agg(jsonb_build_object(
             'id', c.id, 'nome', coalesce(c.display_name, c.waha_session_name),
             'telefone', c.phone_number, 'status', c.status,
             'em_uso', exists (select 1 from public.conversations cv where cv.channel_session_id = c.id))
             order by c.created_at), '[]'::jsonb)
      into v_opcoes
      from public.channel_sessions c
     where c.organization_id = p_org and c.provider = 'waha' and c.finalidade = 'atendimento'
       and c.archived_at is null;

    select coalesce(jsonb_agg(jsonb_build_object(
             'id', v.id, 'user_id', v.user_id,
             'nome', coalesce(u.raw_user_meta_data->>'full_name', u.raw_user_meta_data->>'name', split_part(u.email, '@', 1)),
             'verificado_em', v.verificado_em, 'aguardando_codigo', v.codigo_hash is not null)
             order by v.created_at), '[]'::jsonb)
      into v_todos
      from public.fin_agente_vinculos v
      join auth.users u on u.id = v.user_id
     where v.organization_id = p_org and v.ativo
       and v.channel_session_id = (v_canal->>'id')::uuid;
  end if;

  select jsonb_build_object('id', v.id, 'verificado_em', v.verificado_em,
                            'codigo_expira_em', v.codigo_expira_em)
    into v_meu
    from public.fin_agente_vinculos v
   where v.organization_id = p_org and v.user_id = auth.uid() and v.ativo
     and v.channel_session_id = (v_canal->>'id')::uuid;

  return jsonb_build_object('papel', v_papel, 'canal', v_canal, 'opcoes', v_opcoes,
                            'meu_vinculo', v_meu, 'vinculos', v_todos);
end;
$$;

-- Escolhe (ou tira) o número do financeiro. Só admin. O número tem de ser QR,
-- da empresa, sem conversa nem uso no atendimento: o histórico de pacientes de
-- um número reaproveitado ficaria órfão no inbox.
create or replace function public.fn_fin_agente_definir_canal(p_org uuid, p_canal uuid)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_c record;
begin
  perform public.fn_fin_exigir_acesso(p_org, 'admin');

  if p_canal is null then
    update public.fin_agente_vinculos v
       set ativo = false, revogado_em = now(), revogado_por = auth.uid(), codigo_hash = null,
           codigo_expira_em = null, updated_at = now()
     where v.organization_id = p_org and v.ativo;
    update public.channel_sessions
       set finalidade = 'atendimento', updated_at = now()
     where organization_id = p_org and finalidade = 'financeiro';
    return;
  end if;

  select id, organization_id, provider, finalidade, archived_at
    into v_c
    from public.channel_sessions
   where id = p_canal
   for update;
  if not found or v_c.organization_id <> p_org or v_c.archived_at is not null then
    raise exception 'fin_canal_invalido' using errcode = 'P0002';
  end if;
  if v_c.finalidade = 'financeiro' then
    return;
  end if;
  if v_c.provider <> 'waha' then
    raise exception 'fin_canal_so_qr' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.conversations where channel_session_id = p_canal)
     or exists (select 1 from public.whatsapp_campaigns where channel_session_id = p_canal)
     or exists (select 1 from public.whatsapp_template_automations where channel_session_id = p_canal)
     or exists (select 1 from public.ai_agent_versions where channel_session_id = p_canal)
     or exists (select 1 from public.ai_routers where channel_session_id = p_canal)
     or exists (select 1 from public.resgate_config where channel_session_id = p_canal)
     or exists (select 1 from public.clinica_pacote_avisos where canal_id = p_canal) then
    raise exception 'fin_canal_em_uso' using errcode = 'P0001';
  end if;

  -- Troca de número: os vínculos do antigo caem (o gestor revincula no novo).
  update public.fin_agente_vinculos v
     set ativo = false, revogado_em = now(), revogado_por = auth.uid(), codigo_hash = null,
         codigo_expira_em = null, updated_at = now()
   where v.organization_id = p_org and v.ativo and v.channel_session_id <> p_canal;
  update public.channel_sessions
     set finalidade = 'atendimento', updated_at = now()
   where organization_id = p_org and finalidade = 'financeiro' and id <> p_canal;
  update public.channel_sessions
     set finalidade = 'financeiro', updated_at = now()
   where id = p_canal;
end;
$$;

-- Código de vínculo do PRÓPRIO usuário. Devolve o código em texto UMA vez; o
-- banco guarda só o hash. Gerar de novo invalida o anterior; o celular já
-- vinculado continua valendo até o novo código chegar.
create or replace function public.fn_fin_agente_gerar_codigo(p_org uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_canal uuid;
  v_alfabeto constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  v_bytes bytea;
  v_codigo text := '';
  v_expira timestamptz := now() + interval '15 minutes';
  i int;
begin
  perform public.fn_fin_exigir_acesso(p_org, 'manager');
  if not exists (select 1 from public.fn_fin_agente_unidades(auth.uid()) u where u.organization_id = p_org) then
    raise exception 'fin_sem_permissao' using errcode = '42501';
  end if;

  select id into v_canal
    from public.channel_sessions
   where organization_id = p_org and finalidade = 'financeiro' and archived_at is null;
  if v_canal is null then
    raise exception 'fin_agente_sem_canal' using errcode = 'P0002';
  end if;

  v_bytes := extensions.gen_random_bytes(8);
  for i in 0..7 loop
    v_codigo := v_codigo || substr(v_alfabeto, (get_byte(v_bytes, i) % length(v_alfabeto)) + 1, 1);
  end loop;

  insert into public.fin_agente_vinculos (organization_id, channel_session_id, user_id, codigo_hash, codigo_expira_em)
  values (p_org, v_canal, auth.uid(), encode(extensions.digest('FIN' || v_codigo, 'sha256'), 'hex'), v_expira)
  on conflict (channel_session_id, user_id) where ativo
  do update set codigo_hash = excluded.codigo_hash, codigo_expira_em = excluded.codigo_expira_em,
                updated_at = now();

  return jsonb_build_object(
    'codigo', 'FIN-' || substr(v_codigo, 1, 4) || '-' || substr(v_codigo, 5, 4),
    'expira_em', v_expira);
end;
$$;

-- Desfaz um vínculo: o próprio usuário, ou um admin da empresa.
create or replace function public.fn_fin_agente_desvincular(p_org uuid, p_vinculo uuid)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_papel text;
  v_dono uuid;
begin
  v_papel := public.fn_fin_exigir_acesso(p_org, 'manager');
  select user_id into v_dono
    from public.fin_agente_vinculos
   where id = p_vinculo and organization_id = p_org and ativo
   for update;
  if v_dono is null then
    raise exception 'fin_agente_vinculo_nao_encontrado' using errcode = 'P0002';
  end if;
  if v_dono <> auth.uid() and v_papel <> 'admin' then
    raise exception 'fin_sem_permissao' using errcode = '42501';
  end if;
  update public.fin_agente_vinculos
     set ativo = false, revogado_em = now(), revogado_por = auth.uid(), codigo_hash = null,
         codigo_expira_em = null, updated_at = now()
   where id = p_vinculo;
end;
$$;

revoke execute on function public.fn_fin_agente_painel(uuid) from public, anon;
revoke execute on function public.fn_fin_agente_definir_canal(uuid, uuid) from public, anon;
revoke execute on function public.fn_fin_agente_gerar_codigo(uuid) from public, anon;
revoke execute on function public.fn_fin_agente_desvincular(uuid, uuid) from public, anon;
grant execute on function public.fn_fin_agente_painel(uuid) to authenticated, service_role;
grant execute on function public.fn_fin_agente_definir_canal(uuid, uuid) to authenticated, service_role;
grant execute on function public.fn_fin_agente_gerar_codigo(uuid) to authenticated, service_role;
grant execute on function public.fn_fin_agente_desvincular(uuid, uuid) to authenticated, service_role;

-- ─── 8. Entrada (rota do webhook, service_role) ────────────────────────────
-- Decide o destino de uma mensagem que chegou no número do financeiro. A org
-- vem do CANAL (linha do banco), nunca do conteúdo. Devolve a ação para a rota
-- registrar só a contagem — conteúdo de número desconhecido não é guardado.
create or replace function public.fn_fin_agente_receber(
  p_canal uuid,
  p_chat_id text,
  p_external_id text,
  p_texto text,
  p_midia_tipo text,
  p_midia_ref text
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_org uuid;
  v_finalidade text;
  v_compacto text;
  v_vinc record;
  v_msg uuid;
begin
  select organization_id, finalidade into v_org, v_finalidade
    from public.channel_sessions
   where id = p_canal and archived_at is null;
  if v_org is null or v_finalidade <> 'financeiro' then
    return jsonb_build_object('acao', 'canal_invalido');
  end if;
  if p_chat_id is null or p_chat_id like '%@g.us' or p_chat_id like '%@broadcast'
     or p_chat_id like '%@newsletter' then
    return jsonb_build_object('acao', 'ignorada');
  end if;

  -- Código de vínculo? (aceita com ou sem traço/espaço, maiúscula ou não)
  v_compacto := upper(regexp_replace(coalesce(p_texto, ''), '[^A-Za-z0-9]', '', 'g'));
  if v_compacto ~ '^FIN[A-Z0-9]{8}$' then
    select * into v_vinc
      from public.fin_agente_vinculos
     where channel_session_id = p_canal and ativo
       and codigo_hash = encode(extensions.digest(v_compacto, 'sha256'), 'hex')
       and codigo_expira_em > now()
     for update;
    if found then
      if not exists (select 1 from public.fn_fin_agente_unidades(v_vinc.user_id) u
                      where u.organization_id = v_org) then
        update public.fin_agente_vinculos
           set ativo = false, revogado_em = now(), codigo_hash = null, codigo_expira_em = null,
               updated_at = now()
         where id = v_vinc.id;
        return jsonb_build_object('acao', 'sem_acesso');
      end if;
      -- O mesmo celular só fala por uma pessoa.
      update public.fin_agente_vinculos
         set ativo = false, revogado_em = now(), updated_at = now()
       where channel_session_id = p_canal and ativo and wa_chat_id = p_chat_id and id <> v_vinc.id;
      update public.fin_agente_vinculos
         set wa_chat_id = p_chat_id, verificado_em = now(), codigo_hash = null, codigo_expira_em = null,
             updated_at = now()
       where id = v_vinc.id;
      -- O código não é guardado: só o registro de que o vínculo aconteceu.
      insert into public.fin_agente_mensagens (organization_id, vinculo_id, user_id, direcao, texto, external_id, status)
      values (v_org, v_vinc.id, v_vinc.user_id, 'entrada', '[código de vínculo]', p_external_id, 'pendente')
      on conflict (vinculo_id, external_id) where external_id is not null do nothing
      returning id into v_msg;
      if v_msg is not null then
        insert into public.job_queue (organization_id, kind, source_event_id, payload, priority)
        values (v_org, 'fin_agente_turn', v_msg,
                jsonb_build_object('vinculo_id', v_vinc.id, 'evento', 'vinculado'), 50)
        on conflict do nothing;
      end if;
      return jsonb_build_object('acao', 'vinculado');
    end if;
  end if;

  select * into v_vinc
    from public.fin_agente_vinculos
   where channel_session_id = p_canal and ativo and wa_chat_id = p_chat_id and verificado_em is not null;
  if not found then
    return jsonb_build_object('acao', 'desconhecido');
  end if;

  -- Perdeu o papel de gestor (ou o módulo foi desligado)? O vínculo cai.
  if not exists (select 1 from public.fn_fin_agente_unidades(v_vinc.user_id) u
                  where u.organization_id = v_org) then
    update public.fin_agente_vinculos
       set ativo = false, revogado_em = now(), updated_at = now()
     where id = v_vinc.id;
    return jsonb_build_object('acao', 'sem_acesso');
  end if;

  insert into public.fin_agente_mensagens
    (organization_id, vinculo_id, user_id, direcao, texto, midia_tipo, midia_ref, external_id, status)
  values (v_org, v_vinc.id, v_vinc.user_id, 'entrada', left(p_texto, 4000), p_midia_tipo, p_midia_ref,
          p_external_id, 'pendente')
  on conflict (vinculo_id, external_id) where external_id is not null do nothing
  returning id into v_msg;
  if v_msg is null then
    return jsonb_build_object('acao', 'duplicada');
  end if;

  -- Uma tarefa pendente por vínculo: o turno lê todas as mensagens pendentes.
  if not exists (select 1 from public.job_queue
                  where organization_id = v_org and kind = 'fin_agente_turn' and status = 'pending'
                    and payload->>'vinculo_id' = v_vinc.id::text) then
    insert into public.job_queue (organization_id, kind, source_event_id, payload, priority)
    values (v_org, 'fin_agente_turn', v_msg, jsonb_build_object('vinculo_id', v_vinc.id), 50)
    on conflict do nothing;
  end if;
  return jsonb_build_object('acao', 'enfileirada');
end;
$$;

revoke execute on function public.fn_fin_agente_receber(uuid, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.fn_fin_agente_receber(uuid, text, text, text, text, text) to service_role;

commit;

-- Conferência (só leitura)
select
  (select count(*) from information_schema.columns where table_name = 'channel_sessions' and column_name = 'finalidade') as col_finalidade,
  (select count(*) from pg_trigger where tgname = 'trg_canal_reservado_financeiro') as travas,
  (select count(*) from pg_proc where proname like 'fn_fin_agente_%') as funcoes,
  (select pg_has_role('agent_worker', 'authenticated', 'SET')) as worker_assume,
  (select pg_has_role('agent_worker', 'authenticated', 'USAGE')) as worker_herda;

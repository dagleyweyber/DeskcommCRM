-- ============================================================================
-- 0266 — Resgate: mensagens, volume e envio (nasce DESLIGADO)
--
-- ## Por quê
--
-- Cada caso do Resgate manda até 3 mensagens, no volume que a Meta libera, e
-- para quando a pessoa responde, marca, compra, sai ou é atendida por alguém.
--
-- ## Por que um motor próprio, e não o de Fluxos
--
-- O motor de Fluxos leva 20 pessoas por rodada e uma clínica pode ter milhares
-- na fila. Aqui a reserva é por lote e o volume é medido na conta da Meta.
--
-- ## As travas, todas no banco (o despachante não decide nada disto)
--
--   * fn_resgate_pode_enviar  — chaves da clínica, pausa e número de pé.
--   * fn_resgate_capacidade   — quanto ainda cabe nas últimas 24 h, somando os
--                               números que dividem o mesmo limite.
--   * fn_resgate_reservar     — confere a pessoa de novo e grava a reserva ANTES
--                               do envio; `unique (entrada_id, passo)` impede a
--                               segunda. Reserva sem desfecho não é reenviada:
--                               perder uma mensagem é melhor que mandar em dobro.
--
-- Uma trava única para a instalação (advisory lock) serializa entrada e reserva:
-- duas clínicas podem dividir a mesma conta na Meta. Cada uma dura milissegundos.
--
-- Grupo sem mensagem: 1 em cada 10, sorteado pelo id (a pessoa não muda de
-- grupo). Entra já `terminada`, então nenhuma consulta de envio a alcança.
-- ============================================================================

-- Consumo das últimas 24 h por número: sem isto seria varrer a tabela de mensagens.
create index if not exists idx_messages_modelo_por_canal
  on public.messages (channel_session_id, created_at)
  where direction = 'outbound' and type = 'template';

create table if not exists public.resgate_config (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  channel_session_id uuid references public.channel_sessions(id) on delete set null,
  velocidade text not null default 'normal',
  volume_manual int,
  limite_informado int,
  custo_mensagem_centavos numeric(8,2),
  sem_mensagem_pct int not null default 10,
  humano_parado_dias int,
  assuntos text[] not null default '{}',
  assunto_padrao text not null default 'seu atendimento',
  pausado_em timestamptz,
  pausa_motivo text,
  pausa_detalhe text,
  retomado_em timestamptz,
  freios_dispensados text[] not null default '{}',
  primeiro_envio_em timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint resgate_config_velocidade_check check (velocidade in ('cuidadosa', 'normal', 'rapida')),
  constraint resgate_config_numeros_check check (
    (volume_manual is null or volume_manual > 0)
    and (limite_informado is null or limite_informado > 0)
    and (custo_mensagem_centavos is null or custo_mensagem_centavos >= 0)
    and sem_mensagem_pct between 0 and 50
    and (humano_parado_dias is null or humano_parado_dias >= 7)
  )
);

create table if not exists public.resgate_casos (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  caso text not null,
  ativo boolean not null default false,
  ativado_em timestamptz,
  ativado_por uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key (organization_id, caso),
  constraint resgate_casos_caso_check check (caso in ('avaliacao', 'parou', 'nunca'))
);

create table if not exists public.resgate_mensagens (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  caso text not null,
  passo int not null,
  texto text not null,
  botoes text[] not null default '{}',
  -- Passo 1: dias depois de a pessoa parar. Passos 2 e 3: dias depois da anterior.
  espera_dias int not null,
  template_name text,
  template_language text not null default 'pt_BR',
  updated_at timestamptz not null default now(),
  primary key (organization_id, caso, passo),
  constraint resgate_mensagens_caso_check check (caso in ('avaliacao', 'parou', 'nunca')),
  constraint resgate_mensagens_passo_check check (passo between 1 and 3),
  constraint resgate_mensagens_espera_check check (espera_dias between 1 and 60)
);

create table if not exists public.resgate_entradas (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  contact_id uuid not null references public.contacts(id) on delete cascade,
  caso text not null,
  grupo text not null,
  status text not null default 'ativa',
  passo int not null default 0,
  proximo_em timestamptz,
  motivo_fim text,
  referencia timestamptz not null,
  lead_antigo boolean not null default false,
  veio_de_humano boolean not null default false,
  entrou_em timestamptz not null default now(),
  terminou_em timestamptz,
  constraint resgate_entradas_caso_check check (caso in ('avaliacao', 'parou', 'nunca')),
  constraint resgate_entradas_grupo_check check (grupo in ('mensagem', 'sem_mensagem')),
  constraint resgate_entradas_status_check check (status in ('ativa', 'terminada')),
  constraint resgate_entradas_motivo_fim_check check (motivo_fim in (
    'respondeu', 'saiu', 'marcou', 'comprou', 'assumida', 'entrou_em_fluxo', 'completou',
    'sem_mensagem', 'falha_envio', 'caso_desligado', 'contato_unido')),
  constraint resgate_entradas_fim_check check (
    (status = 'ativa') = (terminou_em is null) and (status = 'ativa') = (motivo_fim is null)),
  constraint resgate_entradas_controle_check check (grupo = 'mensagem' or status = 'terminada')
);
create unique index if not exists resgate_entradas_uma_ativa
  on public.resgate_entradas (organization_id, contact_id) where status = 'ativa';
create index if not exists idx_resgate_entradas_contato
  on public.resgate_entradas (contact_id);
create index if not exists idx_resgate_entradas_vencidas
  on public.resgate_entradas (organization_id, proximo_em) where status = 'ativa';

create table if not exists public.resgate_envios (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  entrada_id uuid not null references public.resgate_entradas(id) on delete cascade,
  contact_id uuid not null references public.contacts(id) on delete cascade,
  channel_session_id uuid not null references public.channel_sessions(id) on delete cascade,
  passo int not null,
  status text not null default 'reservado',
  message_id uuid references public.messages(id) on delete set null,
  erro text,
  reservado_em timestamptz not null default now(),
  enviado_em timestamptz,
  constraint resgate_envios_passo_check check (passo between 1 and 3),
  constraint resgate_envios_status_check check (status in ('reservado', 'enviado', 'incerto', 'falhou')),
  constraint resgate_envios_uma_vez unique (entrada_id, passo)
);
create index if not exists idx_resgate_envios_org on public.resgate_envios (organization_id, reservado_em);
create index if not exists idx_resgate_envios_contato on public.resgate_envios (contact_id);
create index if not exists idx_resgate_envios_canal on public.resgate_envios (channel_session_id, reservado_em);
create index if not exists idx_resgate_envios_mensagem on public.resgate_envios (message_id) where message_id is not null;

-- Leitura por membro da organização; escrita só pelo servidor (sem policy de escrita).
do $$
declare t text;
begin
  foreach t in array array['resgate_config', 'resgate_casos', 'resgate_mensagens', 'resgate_entradas', 'resgate_envios'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists tenant_isolation_%s_select on public.%I', t, t);
    execute format(
      'create policy tenant_isolation_%s_select on public.%I for select using (organization_id in (select public.fn_user_org_ids()) or public.fn_is_platform_admin())',
      t, t);
    execute format('revoke all on public.%I from anon', t);
    execute format('revoke insert, update, delete, truncate on public.%I from authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
end $$;

-- União de contatos aponta a entrada para quem fica. Se os dois estavam ativos, a que
-- chega é encerrada em vez de derrubar a união inteira pelo índice único.
create or replace function public.fn_resgate_contato_unido()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.contact_id is distinct from old.contact_id and new.status = 'ativa'
     and exists (select 1 from public.resgate_entradas e
                  where e.organization_id = new.organization_id and e.contact_id = new.contact_id
                    and e.status = 'ativa' and e.id <> new.id) then
    new.status := 'terminada';
    new.motivo_fim := 'contato_unido';
    new.terminou_em := now();
    new.proximo_em := null;
  end if;
  return new;
end;
$$;
drop trigger if exists trg_resgate_contato_unido on public.resgate_entradas;
create trigger trg_resgate_contato_unido before update of contact_id on public.resgate_entradas
  for each row execute function public.fn_resgate_contato_unido();

create or replace function public.fn_resgate_classificar_com(p_org uuid, p_humano_dias int)
returns table (
  contact_id uuid,
  grupo text,
  referencia timestamptz,
  ultima_da_pessoa timestamptz,
  ultima_da_clinica timestamptz,
  negocio text
)
language sql
stable
set search_path = public
as $$
  with conv as (
    select v.contact_id,
           max(v.last_inbound_at) as entrada,
           max(v.last_outbound_at) as saida,
           coalesce(bool_or(v.bot_silenced_until > now()), false) as humano
      from public.conversations v
     where v.organization_id = p_org and not v.is_group and v.contact_id is not null
     group by v.contact_id
  ),
  agenda as (
    select a.contact_id,
           bool_or(a.status = 'completed') as veio,
           bool_or(a.status = 'completed' and not t.avaliacao) as fez_sessao,
           bool_or(a.status in ('pending', 'confirmed') and a.starts_at > now()) as futura,
           max(a.starts_at) filter (where t.avaliacao and a.status in ('cancelled', 'no_show')) as caiu,
           max(a.starts_at) filter (where a.status in ('pending', 'confirmed') and a.starts_at <= now()) as vencida
      from public.calendar_appointments a
      left join public.calendar_event_types et
        on et.id = a.event_type_id and et.organization_id = a.organization_id
      cross join lateral (
        select (coalesce(et.name, '') || ' ' || coalesce(a.title, '')) ~* '\mavalia' as avaliacao
      ) t
     where a.organization_id = p_org and a.contact_id is not null
     group by a.contact_id
  ),
  negocios as (
    select l.contact_id,
           bool_or(l.status = 'won') as ganho,
           bool_or(l.status = 'open') as aberto,
           bool_or(l.status = 'open'
                   and (s.slug = 'avaliacao_nao_compareceu' or s.name ~* 'avalia.*n[ãÃa]o compareceu')) as faltou
      from public.crm_leads l
      left join public.crm_stages s on s.id = l.stage_id and s.organization_id = l.organization_id
     where l.organization_id = p_org and l.contact_id is not null
     group by l.contact_id
  ),
  vendas as (
    select distinct v.contact_id
      from public.clinica_vendas v
     where v.organization_id = p_org and v.status = 'confirmada'
  ),
  campanha as (
    select distinct r.contact_id
      from public.whatsapp_campaign_recipients r
     where r.organization_id = p_org and r.status = 'sent'
  ),
  em_fluxo as (
    select e.contact_id
      from public.followup_enrollments e
     where e.organization_id = p_org
       and e.status in ('active', 'waiting_reply', 'paused_handoff', 'paused_manual')
  ),
  resgate as (
    select r.contact_id, bool_or(r.status = 'ativa') as ativo
      from public.resgate_entradas r
     where r.organization_id = p_org
       and (r.status = 'ativa' or coalesce(r.terminou_em, r.entrou_em) > now() - interval '90 days')
     group by r.contact_id
  ),
  base as (
    select c.id,
           c.created_at,
           conv.entrada,
           conv.saida,
           agenda.caiu,
           agenda.vencida,
           coalesce(agenda.veio, false) as veio,
           coalesce(agenda.futura, false) as futura,
           coalesce(negocios.faltou, false) as faltou,
           c.is_blocked or c.is_anonymized as bloqueado,
           (c.force_human or coalesce(conv.humano, false))
             and not (p_humano_dias is not null
                      and coalesce(greatest(conv.entrada, conv.saida), '-infinity'::timestamptz)
                          < now() - make_interval(days => p_humano_dias)) as humano,
           c.became_customer_at is not null
             or coalesce(negocios.ganho, false)
             or coalesce(agenda.fez_sessao, false)
             or vendas.contact_id is not null as cliente,
           campanha.contact_id is not null as campanha,
           em_fluxo.contact_id is not null as em_fluxo,
           coalesce(resgate.ativo, false) as em_resgate,
           resgate.contact_id is not null as resgatado,
           case when negocios.contact_id is null then 'sem_negocio'
                when negocios.aberto then 'aberto'
                else 'fechado' end as negocio
      from public.contacts c
      left join conv on conv.contact_id = c.id
      left join agenda on agenda.contact_id = c.id
      left join negocios on negocios.contact_id = c.id
      left join vendas on vendas.contact_id = c.id
      left join campanha on campanha.contact_id = c.id
      left join em_fluxo on em_fluxo.contact_id = c.id
      left join resgate on resgate.contact_id = c.id
     where c.organization_id = p_org and c.is_merged_into is null
  ),
  classificado as (
    select b.*,
           case
             when b.bloqueado then 'bloqueado'
             when b.cliente then 'cliente'
             when b.futura then 'horario_futuro'
             when b.humano then 'atendimento_humano'
             when b.em_fluxo then 'em_fluxo'
             when b.em_resgate then 'em_resgate'
             when b.entrada is not null and (b.saida is null or b.entrada > b.saida) then 'esperando'
             when b.saida > now() - interval '1 day' then 'recente'
             when not b.veio and b.vencida is not null and (b.caiu is null or b.vencida > b.caiu) then 'confirmar'
             when b.resgatado then 'resgatado_recente'
             when not b.veio and (b.caiu is not null or b.faltou) then 'avaliacao'
             when b.saida is null then 'sem_conversa'
             when b.entrada is not null then 'parou'
             when b.campanha then 'so_campanha'
             else 'nunca'
           end as grupo
      from base b
  )
  select k.id,
         k.grupo,
         coalesce(
           case k.grupo
             when 'avaliacao' then k.caiu
             when 'confirmar' then k.vencida
             when 'parou' then k.entrada
             when 'esperando' then k.entrada
           end,
           k.saida, k.entrada, k.created_at),
         k.entrada,
         k.saida,
         k.negocio
    from classificado k;
$$;

-- A assinatura de sempre: a lista da tela e a fila de envio leem a MESMA regra.
create or replace function public.fn_resgate_classificar(p_org uuid)
returns table (
  contact_id uuid,
  grupo text,
  referencia timestamptz,
  ultima_da_pessoa timestamptz,
  ultima_da_clinica timestamptz,
  negocio text
)
language sql
stable
set search_path = public
as $$
  select * from public.fn_resgate_classificar_com(
    p_org, (select c.humano_parado_dias from public.resgate_config c where c.organization_id = p_org));
$$;

create or replace function public.fn_resgate_limite_da_meta(p_nivel text)
returns int
language sql
immutable
set search_path = public
as $$
  select case
    when upper(p_nivel) = 'TIER_UNLIMITED' then 1000000000
    when upper(p_nivel) ~ '^TIER_[0-9]{1,6}K?$' then
      (substring(p_nivel from '[0-9]+'))::int * case when upper(p_nivel) like '%K' then 1000 else 1 end
  end;
$$;

create or replace function public.fn_resgate_pode_enviar(p_org uuid)
returns boolean
language sql
stable
set search_path = public
as $$
  select exists (
    select 1
      from public.resgate_config c
      join public.organizations o on o.id = c.organization_id
      join public.channel_sessions s on s.id = c.channel_session_id and s.organization_id = c.organization_id
     where c.organization_id = p_org
       and c.pausado_em is null
       and o.settings #>> '{resgate,habilitado}' = 'true'
       and o.settings #>> '{resgate,envio}' = 'true'
       and s.status = 'WORKING' and s.archived_at is null and s.meta_phone_number_id is not null);
$$;

create or replace function public.fn_resgate_capacidade(p_org uuid)
returns jsonb
language plpgsql
stable
set search_path = public
as $$
declare
  c public.resgate_config;
  s public.channel_sessions;
  v_sessoes uuid[];
  v_limite int;
  v_origem text;
  v_outros int;
  v_campanhas int;
  v_meus int;
  v_livre int;
  v_pct int;
  v_teto int;
  v_inicial boolean;
begin
  select * into c from public.resgate_config where organization_id = p_org;
  if c.channel_session_id is null then return null; end if;
  select * into s from public.channel_sessions where id = c.channel_session_id and organization_id = p_org;
  if not found then return null; end if;

  v_limite := public.fn_resgate_limite_da_meta(s.meta_messaging_limit);
  v_origem := 'meta';
  if v_limite is null then
    v_limite := coalesce(c.limite_informado, 250);
    v_origem := case when c.limite_informado is null then 'padrao' else 'informado' end;
  end if;

  -- Quem divide o limite. A Meta conta por conta empresarial e não informa qual é a de cada
  -- número; todos os números oficiais da clínica, e os da mesma conta do WhatsApp, contam juntos.
  select coalesce(array_agg(x.id), '{}') into v_sessoes
    from public.channel_sessions x
   where x.meta_phone_number_id is not null
     and (x.organization_id = p_org or x.meta_waba_id = s.meta_waba_id);

  select count(distinct q.contact_id) into v_outros from (
    select m.contact_id
      from public.messages m
     where m.channel_session_id = any (v_sessoes)
       and m.direction = 'outbound' and m.type = 'template'
       and m.created_at > now() - interval '24 hours'
       and (m.status <> 'failed' or m.external_id is not null)
       and not exists (select 1 from public.resgate_envios e where e.message_id = m.id and e.organization_id = p_org)
    union all
    select e.contact_id
      from public.resgate_envios e
     where e.channel_session_id = any (v_sessoes) and e.organization_id <> p_org
       and e.status <> 'falhou' and e.reservado_em > now() - interval '24 hours'
  ) q;

  select count(*) into v_campanhas
    from public.whatsapp_campaigns w
    join public.whatsapp_campaign_recipients r on r.campaign_id = w.id and r.status in ('pending', 'sending')
   where w.channel_session_id = any (v_sessoes) and w.status in ('queued', 'running');

  select count(distinct e.contact_id) into v_meus
    from public.resgate_envios e
   where e.organization_id = p_org and e.channel_session_id = any (v_sessoes)
     and e.status <> 'falhou' and e.reservado_em > now() - interval '24 hours';

  v_livre := greatest(v_limite - v_outros - v_campanhas, 0);
  v_pct := case upper(coalesce(s.meta_quality_rating, '')) when 'RED' then 0 when 'YELLOW' then 40 else 80 end;
  v_teto := case
    when v_pct = 0 then 0
    when c.volume_manual is not null then least(c.volume_manual, v_livre)
    when v_limite >= 1000000000 and v_pct = 80 then v_livre
    else floor(v_livre * (v_pct / 100.0))::int end;
  v_inicial := c.primeiro_envio_em is null or c.primeiro_envio_em > now() - interval '24 hours';
  if v_inicial then v_teto := least(v_teto, 100); end if;

  return jsonb_build_object(
    'limite', v_limite, 'sem_limite', v_limite >= 1000000000, 'origem_do_limite', v_origem,
    'usados_por_outros', v_outros, 'reservado_campanhas', v_campanhas, 'livre', v_livre,
    'percentual', v_pct, 'nota', upper(s.meta_quality_rating), 'teto', v_teto,
    'usados_pelo_resgate', v_meus, 'disponivel', greatest(v_teto - v_meus, 0), 'lote_inicial', v_inicial);
end;
$$;

-- Quem pode entrar agora: o caso, o prazo, telefone e conversa no número escolhido.
create or replace function public.fn_resgate_elegiveis(p_org uuid)
returns table (contact_id uuid, caso text, referencia timestamptz, entra_em timestamptz)
language sql
stable
set search_path = public
as $$
  select k.contact_id, k.grupo, k.referencia, k.referencia + make_interval(days => coalesce(m.espera_dias, 1))
    from public.fn_resgate_classificar(p_org) k
    join public.resgate_config cfg on cfg.organization_id = p_org
    join public.contacts c on c.id = k.contact_id and c.organization_id = p_org and c.phone_number is not null
    left join public.resgate_mensagens m on m.organization_id = p_org and m.caso = k.grupo and m.passo = 1
   where k.grupo in ('avaliacao', 'parou', 'nunca')
     and k.referencia + make_interval(days => coalesce(m.espera_dias, 1)) <= now()
     and exists (select 1 from public.conversations v
                  where v.organization_id = p_org and v.contact_id = k.contact_id
                    and v.channel_session_id = cfg.channel_session_id and not v.is_group);
$$;

-- Números da tela: a fila por caso, o que está andando e quem voltaria do atendimento humano.
create or replace function public.fn_resgate_fila(p_org uuid)
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object(
    'prontos', (select coalesce(jsonb_object_agg(q.caso, q.n), '{}'::jsonb)
                  from (select e.caso, count(*) as n from public.fn_resgate_elegiveis(p_org) e group by e.caso) q),
    'andando', (select coalesce(jsonb_object_agg(q.caso, q.n), '{}'::jsonb)
                  from (select r.caso, count(*) as n from public.resgate_entradas r
                         where r.organization_id = p_org and r.status = 'ativa' group by r.caso) q),
    'humano_parado', (select count(*)
                        from public.fn_resgate_classificar_com(p_org, null) a
                        join public.fn_resgate_classificar_com(p_org, 7) b on b.contact_id = a.contact_id
                       where a.grupo = 'atendimento_humano' and b.grupo in ('avaliacao', 'parou', 'nunca')));
$$;

-- Por que uma entrada ativa deve parar. `p_ids` nulo = todas as da clínica.
create or replace function public.fn_resgate_motivos(p_org uuid, p_ids uuid[])
returns table (entrada_id uuid, motivo text)
language sql
stable
set search_path = public
as $$
  select q.id, q.motivo
    from (
      select e.id,
        case
          when c.is_blocked or c.is_anonymized then 'saiu'
          when c.is_merged_into is not null then 'contato_unido'
          when c.became_customer_at is not null
            or exists (select 1 from public.crm_leads l where l.organization_id = p_org and l.contact_id = e.contact_id and l.status = 'won')
            or exists (select 1 from public.clinica_vendas v where v.organization_id = p_org and v.contact_id = e.contact_id and v.status = 'confirmada')
            then 'comprou'
          when exists (select 1 from public.calendar_appointments a
                        where a.organization_id = p_org and a.contact_id = e.contact_id
                          and ((a.status in ('pending', 'confirmed') and a.starts_at > now())
                               or (a.created_at > e.entrou_em and a.status <> 'cancelled')))
            then 'marcou'
          when exists (select 1 from public.conversations v
                        where v.organization_id = p_org and v.contact_id = e.contact_id and not v.is_group
                          and v.last_inbound_at > e.entrou_em)
            then 'respondeu'
          when (not e.veio_de_humano and (c.force_human or exists (
                  select 1 from public.conversations v
                   where v.organization_id = p_org and v.contact_id = e.contact_id and not v.is_group
                     and v.bot_silenced_until > now())))
            or exists (select 1 from public.conversations v
                        where v.organization_id = p_org and v.contact_id = e.contact_id and not v.is_group
                          and ((v.assigned_to_user_id is not null and v.assigned_at > e.entrou_em)
                               or (v.last_outbound_at > e.entrou_em and exists (
                                    select 1 from public.messages m
                                     where m.conversation_id = v.id and m.sent_at > e.entrou_em
                                       and m.direction = 'outbound'
                                       and (m.sent_via = 'user'
                                            or (m.sent_via = 'external_device' and m.type <> 'template'))))))
            then 'assumida'
          when exists (select 1 from public.followup_enrollments f
                        where f.organization_id = p_org and f.contact_id = e.contact_id
                          and f.status in ('active', 'waiting_reply', 'paused_handoff', 'paused_manual'))
            then 'entrou_em_fluxo'
          when not exists (select 1 from public.resgate_casos k
                            where k.organization_id = p_org and k.caso = e.caso and k.ativo)
            then 'caso_desligado'
        end as motivo
        from public.resgate_entradas e
        join public.contacts c on c.id = e.contact_id
       where e.organization_id = p_org and e.status = 'ativa'
         and (p_ids is null or e.id = any (p_ids))
    ) q
   where q.motivo is not null;
$$;

create or replace function public.fn_resgate_encerrar(p_org uuid, p_ids uuid[] default null)
returns int
language plpgsql
set search_path = public
as $$
declare v_n int;
begin
  update public.resgate_entradas e
     set status = 'terminada', motivo_fim = m.motivo, terminou_em = now(), proximo_em = null
    from public.fn_resgate_motivos(p_org, p_ids) m
   where e.id = m.entrada_id and e.status = 'ativa';
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

-- Reserva sem desfecho (o processo caiu no meio): pode ter saído, então não repete — segue o prazo.
create or replace function public.fn_resgate_recuperar(p_org uuid)
returns int
language plpgsql
set search_path = public
as $$
declare v_n int;
begin
  with presas as (
    update public.resgate_envios
       set status = 'incerto', erro = 'sem_confirmacao'
     where organization_id = p_org and status = 'reservado' and reservado_em < now() - interval '10 minutes'
    returning entrada_id, passo
  )
  update public.resgate_entradas e
     set status = case when p.passo = 3 then 'terminada' else 'ativa' end,
         motivo_fim = case when p.passo = 3 then 'completou' end,
         terminou_em = case when p.passo = 3 then now() end,
         proximo_em = case when p.passo < 3 then now() + make_interval(days => coalesce(
           (select m.espera_dias from public.resgate_mensagens m
             where m.organization_id = p_org and m.caso = e.caso and m.passo = p.passo + 1), 2)) end
    from presas p
   where e.id = p.entrada_id and e.status = 'ativa';
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

-- Traz gente nova, só o que cabe agora. Quem já está no meio da sequência tem a vez.
create or replace function public.fn_resgate_entrar(p_org uuid, p_vagas int)
returns int
language plpgsql
set search_path = public
as $$
declare
  c public.resgate_config;
  v_vagas int;
  v_n int;
begin
  perform pg_advisory_xact_lock(hashtext('resgate_capacidade'));
  if not public.fn_resgate_pode_enviar(p_org) then return 0; end if;
  select * into c from public.resgate_config where organization_id = p_org;
  v_vagas := least(p_vagas, (public.fn_resgate_capacidade(p_org) ->> 'disponivel')::int)
    - (select count(*) from public.resgate_entradas e
        where e.organization_id = p_org and e.status = 'ativa' and e.proximo_em <= now());
  if v_vagas <= 0 then return 0; end if;

  insert into public.resgate_entradas
    (organization_id, contact_id, caso, grupo, status, motivo_fim, terminou_em, proximo_em,
     referencia, lead_antigo, veio_de_humano)
  select p_org, f.contact_id, f.caso,
         case when f.controle then 'sem_mensagem' else 'mensagem' end,
         case when f.controle then 'terminada' else 'ativa' end,
         case when f.controle then 'sem_mensagem' end,
         case when f.controle then now() end,
         case when f.controle then null else now() end,
         f.referencia,
         f.entra_em <= f.ativado_em,
         f.humano
    from (
      select s.*, sum(case when s.controle then 0 else 1 end) over (order by s.referencia desc, s.contact_id) as vez
        from (
          select e.*, k.ativado_em,
                 (('x' || substr(md5(e.contact_id::text), 1, 8))::bit(32)::bigint % 100) < c.sem_mensagem_pct as controle,
                 ct.force_human or exists (
                   select 1 from public.conversations v
                    where v.organization_id = p_org and v.contact_id = e.contact_id and not v.is_group
                      and v.bot_silenced_until > now()) as humano
            from public.fn_resgate_elegiveis(p_org) e
            join public.resgate_casos k on k.organization_id = p_org and k.caso = e.caso and k.ativo
            join public.contacts ct on ct.id = e.contact_id
        ) s
    ) f
   where f.vez <= v_vagas
  on conflict do nothing;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

-- Reserva o próximo lote. O que volta daqui já foi conferido e está gravado como reservado.
create or replace function public.fn_resgate_reservar(p_org uuid, p_limite int)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  c public.resgate_config;
  v_cabe int;
  v_ids uuid[];
  v_saida jsonb;
begin
  perform pg_advisory_xact_lock(hashtext('resgate_capacidade'));
  if not public.fn_resgate_pode_enviar(p_org) then return '[]'::jsonb; end if;
  select * into c from public.resgate_config where organization_id = p_org;
  v_cabe := least(p_limite, (public.fn_resgate_capacidade(p_org) ->> 'disponivel')::int);
  if v_cabe <= 0 then return '[]'::jsonb; end if;

  select array_agg(q.id) into v_ids from (
    select e.id
      from public.resgate_entradas e
     where e.organization_id = p_org and e.status = 'ativa' and e.grupo = 'mensagem'
       and e.proximo_em <= now() and e.passo < 3
     order by (e.passo > 0) desc, e.referencia desc, e.id
     limit v_cabe
     for update skip locked
  ) q;
  if v_ids is null then return '[]'::jsonb; end if;

  perform public.fn_resgate_encerrar(p_org, v_ids);

  with vez as (
    update public.resgate_entradas e
       set passo = e.passo + 1, proximo_em = null
     where e.id = any (v_ids) and e.status = 'ativa'
    returning e.id, e.contact_id, e.caso, e.passo
  ),
  reservas as (
    insert into public.resgate_envios (organization_id, entrada_id, contact_id, channel_session_id, passo)
    select p_org, vez.id, vez.contact_id, c.channel_session_id, vez.passo from vez
    on conflict (entrada_id, passo) do nothing
    returning id, entrada_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'envio_id', r.id, 'entrada_id', vez.id, 'contact_id', vez.contact_id,
           'caso', vez.caso, 'passo', vez.passo,
           'display_name', ct.display_name, 'name', ct.name)), '[]'::jsonb)
    into v_saida
    from reservas r
    join vez on vez.id = r.entrada_id
    join public.contacts ct on ct.id = vez.contact_id;
  return v_saida;
end;
$$;

create or replace function public.fn_resgate_registrar(p_org uuid, p_envio uuid, p_saiu boolean, p_message_id uuid, p_erro text)
returns void
language plpgsql
set search_path = public
as $$
declare v public.resgate_envios;
begin
  update public.resgate_envios
     set status = case when p_saiu then 'enviado' else 'falhou' end,
         message_id = p_message_id,
         erro = left(p_erro, 500),
         enviado_em = case when p_saiu then now() end
   where id = p_envio and organization_id = p_org and status in ('reservado', 'incerto')
  returning * into v;
  if not found then return; end if;

  if not p_saiu then
    update public.resgate_entradas
       set status = 'terminada', motivo_fim = 'falha_envio', terminou_em = now(), proximo_em = null
     where id = v.entrada_id and status = 'ativa';
    return;
  end if;

  update public.resgate_config set primeiro_envio_em = coalesce(primeiro_envio_em, now()) where organization_id = p_org;
  update public.resgate_entradas e
     set status = case when v.passo = 3 then 'terminada' else 'ativa' end,
         motivo_fim = case when v.passo = 3 then 'completou' end,
         terminou_em = case when v.passo = 3 then now() end,
         proximo_em = case when v.passo < 3 then now() + make_interval(days => coalesce(
           (select m.espera_dias from public.resgate_mensagens m
             where m.organization_id = p_org and m.caso = e.caso and m.passo = v.passo + 1), 2)) end
   where e.id = v.entrada_id and e.status = 'ativa';
end;
$$;

-- A Meta recusou o MODELO, não a pessoa: ela volta para a fila no mesmo passo.
create or replace function public.fn_resgate_devolver(p_org uuid, p_envio uuid)
returns void
language plpgsql
set search_path = public
as $$
declare v public.resgate_envios;
begin
  delete from public.resgate_envios
   where id = p_envio and organization_id = p_org and status = 'reservado'
  returning * into v;
  if not found then return; end if;
  update public.resgate_entradas set passo = v.passo - 1, proximo_em = now()
   where id = v.entrada_id and status = 'ativa' and passo = v.passo;
end;
$$;

-- O que os freios medem, desde a última retomada: cobrança recusada e pedidos para sair.
create or replace function public.fn_resgate_saude(p_org uuid, p_desde timestamptz default null)
returns jsonb
language sql
stable
set search_path = public
as $$
  with enviados as (
    select e.contact_id, e.message_id, e.enviado_em
      from public.resgate_envios e
     where e.organization_id = p_org and e.status = 'enviado'
       and (p_desde is null or e.enviado_em >= p_desde)
  )
  select jsonb_build_object(
    'aceitas', (select count(distinct contact_id) from enviados),
    'saidas', (select count(distinct x.contact_id) from enviados x
                 join public.contacts c on c.id = x.contact_id where c.is_blocked),
    'cobrancas_recusadas', (select count(*)
                              from (select message_id from enviados where message_id is not null
                                     order by enviado_em desc limit 5) u
                              join public.messages m on m.id = u.message_id
                             where m.status = 'failed' and m.metadata ->> 'failure_code' = '131042'));
$$;

do $$
declare f text;
begin
  foreach f in array array[
    'fn_resgate_contato_unido()', 'fn_resgate_classificar_com(uuid, int)', 'fn_resgate_classificar(uuid)',
    'fn_resgate_limite_da_meta(text)', 'fn_resgate_pode_enviar(uuid)', 'fn_resgate_capacidade(uuid)',
    'fn_resgate_elegiveis(uuid)', 'fn_resgate_fila(uuid)', 'fn_resgate_motivos(uuid, uuid[])',
    'fn_resgate_encerrar(uuid, uuid[])', 'fn_resgate_recuperar(uuid)', 'fn_resgate_entrar(uuid, int)',
    'fn_resgate_reservar(uuid, int)', 'fn_resgate_registrar(uuid, uuid, boolean, uuid, text)',
    'fn_resgate_devolver(uuid, uuid)', 'fn_resgate_saude(uuid, timestamptz)'
  ] loop
    execute format('revoke execute on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;

notify pgrst, 'reload schema';

-- 0233 — Módulos Clínica, Fase 3b: baixa de sessão e confirmação pelo cliente.
--
-- Spec: §3.6 (session_consumptions), §5 (consumo), §6.2, R-PAC-03/04/05/06/07/11/12.
-- Só ACRESCENTA (tabela, funções, bucket e a FK sessao_id do livro-razão da 0232).
--
-- DECISÃO: o saldo é debitado NO REGISTRO (movimento 'consumo'), não na
-- confirmação. Debitar só ao confirmar deixaria duas sessões pendentes usarem o
-- mesmo saldo (pacote negativo). Contestou ou o gerente estornou → movimento
-- 'estorno' devolve a sessão (R-PAC-07). O ESTADO da sessão segue a spec (R-PAC-12):
-- só vira 'confirmada' com o cliente (WhatsApp ou presencial) ou com override do
-- gerente, com motivo.
--
-- CONFIRMAÇÃO PELO WHATSAPP — mesmo princípio da assinatura (ADR-0006, emenda):
-- vale a RESPOSTA do cliente (mensagem inbound), não a marcação da clínica.
-- fn_clinica_sessoes_processar_resposta lê a mensagem NO BANCO e decide (SIM /
-- NÃO); o handler de `message.received` só a chama.
--
-- "Sem confirmação há 24 h" NÃO é estado gravado: é calculado na fila da
-- gerência (pendente + created_at). Nada de job que possa falhar.

-- ---------------------------------------------------------------------------
-- Sessões
-- ---------------------------------------------------------------------------
create table if not exists public.clinica_sessoes (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  pacote_id uuid not null references public.clinica_pacotes_cliente(id),
  saldo_id uuid not null references public.clinica_pacote_saldos(id),
  contact_id uuid not null references public.contacts(id),
  appointment_id uuid references public.calendar_appointments(id) on delete set null,
  tipo text not null default 'realizada' check (tipo in ('realizada', 'falta')),
  consome boolean not null,
  status text not null default 'pendente' check (status in ('pendente', 'confirmada', 'contestada', 'estornada')),
  realizada_em timestamptz not null default now(),
  profissional_user_id uuid references auth.users(id) on delete set null,
  registrado_por uuid references auth.users(id) on delete set null,
  idempotency_key uuid not null,
  pedido_canal_id uuid references public.channel_sessions(id) on delete set null,
  pedido_conversation_id uuid references public.conversations(id) on delete set null,
  pedido_enviado_em timestamptz,
  pedido_mensagem_id uuid,
  pedido_erro text,
  confirmacao_metodo text check (confirmacao_metodo is null or confirmacao_metodo in ('whatsapp', 'presencial', 'gerencia')),
  confirmada_em timestamptz,
  confirmacao_evidencia jsonb,
  contestada_em timestamptz,
  estornada_em timestamptz,
  estornada_por uuid references auth.users(id) on delete set null,
  estorno_motivo text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint clinica_sessoes_confirmada_completa
    check (status <> 'confirmada' or (confirmada_em is not null and confirmacao_metodo is not null and confirmacao_evidencia is not null)),
  constraint clinica_sessoes_estornada_completa
    check (status <> 'estornada' or (estornada_em is not null and char_length(btrim(coalesce(estorno_motivo, ''))) >= 5))
);

comment on table public.clinica_sessoes is
  'Sessão registrada contra o saldo de um pacote. Débito no registro; confirmação do cliente (WhatsApp/presencial) ou override. Escrita só por função. Migration 0233.';

create unique index if not exists uq_clinica_sessoes_idempotency on public.clinica_sessoes (organization_id, idempotency_key);
-- R-PAC-03: o mesmo agendamento nunca baixa duas vezes (a estornada libera).
create unique index if not exists uq_clinica_sessoes_agendamento
  on public.clinica_sessoes (appointment_id) where appointment_id is not null and status <> 'estornada';
create index if not exists idx_clinica_sessoes_pacote on public.clinica_sessoes (pacote_id, realizada_em desc);
create index if not exists idx_clinica_sessoes_fila on public.clinica_sessoes (organization_id, status, created_at)
  where status in ('pendente', 'contestada');
create index if not exists idx_clinica_sessoes_conversa_pendente on public.clinica_sessoes (pedido_conversation_id)
  where status = 'pendente' and pedido_conversation_id is not null;

-- Livro-razão aponta para a sessão (a coluna nasceu na 0232 sem FK).
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'clinica_pacote_movimentos_sessao_fk') then
    alter table public.clinica_pacote_movimentos
      add constraint clinica_pacote_movimentos_sessao_fk foreign key (sessao_id) references public.clinica_sessoes(id);
  end if;
end;
$$;

-- Identidade e evidência imutáveis; estado só pela máquina (§5).
create or replace function public.fn_clinica_sessao_guarda()
returns trigger
language plpgsql
set search_path to 'public'
as $$
begin
  if new.organization_id is distinct from old.organization_id
     or new.pacote_id is distinct from old.pacote_id
     or new.saldo_id is distinct from old.saldo_id
     or new.contact_id is distinct from old.contact_id
     or new.tipo is distinct from old.tipo
     or new.consome is distinct from old.consome
     or new.realizada_em is distinct from old.realizada_em
     or new.idempotency_key is distinct from old.idempotency_key
     or new.created_at is distinct from old.created_at
     or (new.appointment_id is distinct from old.appointment_id and new.appointment_id is not null)
     or (old.confirmada_em is not null and new.confirmada_em is distinct from old.confirmada_em)
     -- Evidência gravada não muda — exceto quando o gerente decide uma contestada
     -- (a nova evidência guarda a resposta anterior dentro dela).
     or (old.confirmacao_evidencia is not null and new.confirmacao_evidencia is distinct from old.confirmacao_evidencia
         and not (old.status = 'contestada' and new.status = 'confirmada'))
     or (old.estornada_em is not null and new.estornada_em is distinct from old.estornada_em) then
    raise exception 'clinica_sessao_imutavel' using errcode = '55000';
  end if;
  if new.status is distinct from old.status and not (
       (old.status = 'pendente' and new.status in ('confirmada', 'contestada', 'estornada'))
    or (old.status = 'contestada' and new.status in ('confirmada', 'estornada'))
    or (old.status = 'confirmada' and new.status = 'estornada')
  ) then
    raise exception 'clinica_sessao_transicao_invalida' using errcode = '55000';
  end if;
  return new;
end;
$$;

revoke execute on function public.fn_clinica_sessao_guarda() from public, anon;

drop trigger if exists trg_clinica_sessao_guarda on public.clinica_sessoes;
create trigger trg_clinica_sessao_guarda
  before update on public.clinica_sessoes
  for each row execute function public.fn_clinica_sessao_guarda();

alter table public.clinica_sessoes enable row level security;

drop policy if exists clinica_sessoes_select on public.clinica_sessoes;
create policy clinica_sessoes_select on public.clinica_sessoes for select
  using (organization_id in (select public.fn_orgs_com_modulo('clinica_pacotes')));

revoke all on public.clinica_sessoes from anon;
revoke insert, update, delete on public.clinica_sessoes from authenticated;

-- Bucket privado da assinatura presencial (imagem). Sem policy: só o servidor.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('clinica-evidencias', 'clinica-evidencias', false, 1048576, array['image/png'])
on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- Registrar sessão (atendente+)
-- ---------------------------------------------------------------------------
-- p_dados: { idempotency_key, saldo_id, tipo: 'realizada'|'falta', appointment_id?,
--            profissional_user_id? }. Devolve { id, status, consome, saldo, ja_existia }.
create or replace function public.fn_clinica_sessao_registrar(p_org uuid, p_dados jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_chave uuid;
  v_existente record;
  v_saldo record;
  v_ag record;
  v_ag_id uuid;
  v_tipo text := coalesce(p_dados ->> 'tipo', 'realizada');
  v_consome boolean;
  v_atual integer;
  v_id uuid;
  v_realizada timestamptz := now();
  v_constraint text;
begin
  perform public.fn_clinica_exigir_acesso(p_org, 'agent');

  begin
    v_chave := (p_dados ->> 'idempotency_key')::uuid;
  exception when others then
    v_chave := null;
  end;
  if v_chave is null then
    raise exception 'clinica_sessao_sem_chave' using errcode = '22023';
  end if;
  if v_tipo not in ('realizada', 'falta') then
    raise exception 'clinica_sessao_tipo_invalido' using errcode = '22023';
  end if;

  select id, status into v_existente from public.clinica_sessoes where organization_id = p_org and idempotency_key = v_chave;
  if found then
    return jsonb_build_object('id', v_existente.id, 'status', v_existente.status, 'ja_existia', true);
  end if;

  -- Trava a linha do PACOTE: duas baixas simultâneas não usam o mesmo saldo.
  select s.id, s.pacote_id, s.event_type_id, p.contact_id, p.status as pacote_status, p.expira_em
    into v_saldo
    from public.clinica_pacote_saldos s
    join public.clinica_pacotes_cliente p on p.id = s.pacote_id
   where s.id = (p_dados ->> 'saldo_id')::uuid and s.organization_id = p_org
   for update of p;
  if not found then
    raise exception 'clinica_sessao_saldo_invalido' using errcode = 'P0002';
  end if;
  if v_saldo.pacote_status = 'congelado' then
    raise exception 'clinica_sessao_pacote_congelado' using errcode = '55000';     -- R-PAC-06
  end if;
  if v_saldo.pacote_status <> 'ativo' then
    raise exception 'clinica_sessao_pacote_inativo' using errcode = '55000';
  end if;
  if v_saldo.expira_em <= now() then
    raise exception 'clinica_sessao_pacote_vencido' using errcode = '55000';       -- R-PAC-05
  end if;

  if nullif(p_dados ->> 'appointment_id', '') is not null then
    select id, contact_id, event_type_id, status, starts_at into v_ag
      from public.calendar_appointments
     where id = (p_dados ->> 'appointment_id')::uuid and organization_id = p_org;
    if not found or v_ag.contact_id <> v_saldo.contact_id then
      raise exception 'clinica_sessao_agendamento_invalido' using errcode = '23514';
    end if;
    if v_ag.status = 'cancelled' then
      raise exception 'clinica_sessao_agendamento_cancelado' using errcode = '55000';
    end if;
    if v_ag.event_type_id is not null and v_saldo.event_type_id is not null and v_ag.event_type_id <> v_saldo.event_type_id then
      raise exception 'clinica_sessao_servico_diferente' using errcode = '23514';
    end if;
    v_realizada := v_ag.starts_at;
    v_ag_id := v_ag.id;
  end if;

  -- R-PAC-11: falta só consome se a regra da clínica mandar.
  v_consome := v_tipo = 'realizada' or coalesce(
    (select noshow_consome_sessao from public.clinica_configuracoes where organization_id = p_org), false);

  if v_consome then
    select coalesce(sum(quantidade), 0) into v_atual from public.clinica_pacote_movimentos where saldo_id = v_saldo.id;
    if v_atual <= 0 then
      raise exception 'clinica_sessao_sem_saldo' using errcode = '55000';          -- R-PAC-04
    end if;
  end if;

  begin
    insert into public.clinica_sessoes (
      organization_id, pacote_id, saldo_id, contact_id, appointment_id, tipo, consome, realizada_em,
      profissional_user_id, registrado_por, idempotency_key
    ) values (
      p_org, v_saldo.pacote_id, v_saldo.id, v_saldo.contact_id, v_ag_id, v_tipo, v_consome, v_realizada,
      nullif(p_dados ->> 'profissional_user_id', '')::uuid, auth.uid(), v_chave
    )
    returning id into v_id;
  exception when unique_violation then
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint = 'uq_clinica_sessoes_idempotency' then
      select id, status into v_existente from public.clinica_sessoes where organization_id = p_org and idempotency_key = v_chave;
      return jsonb_build_object('id', v_existente.id, 'status', v_existente.status, 'ja_existia', true);
    end if;
    if v_constraint = 'uq_clinica_sessoes_agendamento' then
      raise exception 'clinica_sessao_agendamento_ja_baixado' using errcode = '23505';   -- R-PAC-03
    end if;
    raise;
  end;

  if v_consome then
    insert into public.clinica_pacote_movimentos (organization_id, pacote_id, saldo_id, tipo, quantidade, sessao_id, criado_por)
    values (p_org, v_saldo.pacote_id, v_saldo.id, 'consumo', -1, v_id, auth.uid());
  end if;

  select coalesce(sum(quantidade), 0) into v_atual from public.clinica_pacote_movimentos where saldo_id = v_saldo.id;
  return jsonb_build_object('id', v_id, 'status', 'pendente', 'consome', v_consome, 'saldo', v_atual, 'ja_existia', false);
end;
$$;

revoke execute on function public.fn_clinica_sessao_registrar(uuid, jsonb) from public, anon;
grant execute on function public.fn_clinica_sessao_registrar(uuid, jsonb) to authenticated;

-- Registra o pedido de confirmação enviado pelo WhatsApp (ou a falha do envio).
create or replace function public.fn_clinica_sessao_marcar_pedido(
  p_org uuid, p_sessao uuid, p_canal uuid, p_conversa uuid, p_mensagem uuid, p_erro text
)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  perform public.fn_clinica_exigir_acesso(p_org, 'agent');
  if not exists (
    select 1 from public.conversations c
      join public.clinica_sessoes s on s.contact_id = c.contact_id
     where c.id = p_conversa and c.organization_id = p_org and c.channel_session_id = p_canal
       and s.id = p_sessao and s.organization_id = p_org
  ) then
    raise exception 'clinica_conversa_invalida' using errcode = '23514';
  end if;
  update public.clinica_sessoes
     set pedido_canal_id = p_canal, pedido_conversation_id = p_conversa,
         pedido_enviado_em = case when p_mensagem is not null then now() else pedido_enviado_em end,
         pedido_mensagem_id = coalesce(p_mensagem, pedido_mensagem_id),
         pedido_erro = case when p_mensagem is null then left(coalesce(p_erro, 'falha no envio'), 500) else null end,
         updated_at = now()
   where id = p_sessao and organization_id = p_org and status = 'pendente';
  if not found then
    raise exception 'clinica_sessao_estado_invalido' using errcode = '55000';
  end if;
end;
$$;

revoke execute on function public.fn_clinica_sessao_marcar_pedido(uuid, uuid, uuid, uuid, uuid, text) from public, anon;
grant execute on function public.fn_clinica_sessao_marcar_pedido(uuid, uuid, uuid, uuid, uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Resposta do cliente pelo WhatsApp (SÓ service role; chamada pelo handler)
-- ---------------------------------------------------------------------------
-- Lê a mensagem NO BANCO: precisa ser recebida (inbound), na conversa de um
-- pedido pendente e depois do pedido (7 dias no máximo). "SIM" confirma, "NÃO"
-- contesta (vai para a fila da gerência e devolve o saldo); outra coisa é
-- ignorada. Devolve as sessões afetadas, para a resposta com o saldo.
create or replace function public.fn_clinica_sessoes_processar_resposta(p_mensagem uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_msg record;
  v_texto text;
  v_decisao text;
  v_s record;
  v_afetadas jsonb := '[]'::jsonb;
begin
  select id, organization_id, conversation_id, direction, body, sent_at into v_msg
    from public.messages where id = p_mensagem;
  if not found or v_msg.direction <> 'inbound' or v_msg.body is null then
    return jsonb_build_object('decisao', null, 'sessoes', v_afetadas);
  end if;
  if not exists (
    select 1 from public.organization_modules
     where organization_id = v_msg.organization_id and module = 'clinica_pacotes' and status = 'active'
  ) then
    return jsonb_build_object('decisao', null, 'sessoes', v_afetadas);
  end if;

  v_texto := lower(btrim(regexp_replace(v_msg.body, '[[:punct:]]', ' ', 'g')));
  v_decisao := case
    when v_texto ~ '^(sim|s|1|confirmo|confirmado|ok|isso)( |$)' then 'confirmar'
    when v_texto ~ '^(nao|não|n|2)( |$)' then 'contestar'
    else null
  end;
  if v_decisao is null then
    return jsonb_build_object('decisao', null, 'sessoes', v_afetadas);
  end if;

  for v_s in
    select s.id, s.pacote_id, s.saldo_id, s.consome
      from public.clinica_sessoes s
     where s.organization_id = v_msg.organization_id
       and s.pedido_conversation_id = v_msg.conversation_id
       and s.status = 'pendente'
       and s.pedido_enviado_em is not null
       and s.pedido_enviado_em <= v_msg.sent_at
       and s.pedido_enviado_em >= v_msg.sent_at - interval '7 days'
     for update
  loop
    if v_decisao = 'confirmar' then
      update public.clinica_sessoes
         set status = 'confirmada', confirmacao_metodo = 'whatsapp', confirmada_em = now(),
             confirmacao_evidencia = jsonb_build_object('mensagem_id', v_msg.id, 'texto', left(v_msg.body, 200)),
             updated_at = now()
       where id = v_s.id;
    else
      update public.clinica_sessoes
         set status = 'contestada', contestada_em = now(),
             confirmacao_evidencia = jsonb_build_object('mensagem_id', v_msg.id, 'texto', left(v_msg.body, 200)),
             updated_at = now()
       where id = v_s.id;
      -- Contestou: a sessão volta ao saldo enquanto a gerência decide.
      if v_s.consome then
        insert into public.clinica_pacote_movimentos (organization_id, pacote_id, saldo_id, tipo, quantidade, motivo, sessao_id)
        values (v_msg.organization_id, v_s.pacote_id, v_s.saldo_id, 'estorno', 1, 'Cliente contestou pelo WhatsApp', v_s.id);
      end if;
    end if;
    v_afetadas := v_afetadas || jsonb_build_array(v_s.id);
  end loop;

  return jsonb_build_object('decisao', v_decisao, 'sessoes', v_afetadas, 'conversation_id', v_msg.conversation_id,
                            'organization_id', v_msg.organization_id);
end;
$$;

revoke execute on function public.fn_clinica_sessoes_processar_resposta(uuid) from public, anon, authenticated;
grant execute on function public.fn_clinica_sessoes_processar_resposta(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- Confirmação presencial (assinatura com o dedo) — atendente+
-- ---------------------------------------------------------------------------
-- O servidor sobe o PNG em clinica-evidencias/<org>/<sessao>/<sha256>.png; aqui
-- o banco confere que o objeto existe com esse nome.
create or replace function public.fn_clinica_sessao_confirmar_presencial(p_org uuid, p_sessao uuid, p_sha256 text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_path text;
begin
  perform public.fn_clinica_exigir_acesso(p_org, 'agent');
  if p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'clinica_sessao_evidencia_invalida' using errcode = '22023';
  end if;
  v_path := p_org::text || '/' || p_sessao::text || '/' || p_sha256 || '.png';
  if not exists (select 1 from storage.objects where bucket_id = 'clinica-evidencias' and name = v_path) then
    raise exception 'clinica_sessao_evidencia_ausente' using errcode = '23514';
  end if;
  update public.clinica_sessoes
     set status = 'confirmada', confirmacao_metodo = 'presencial', confirmada_em = now(),
         confirmacao_evidencia = jsonb_build_object('assinatura_path', v_path, 'sha256', p_sha256, 'registrado_por', auth.uid()),
         updated_at = now()
   where id = p_sessao and organization_id = p_org and status = 'pendente';
  if not found then
    raise exception 'clinica_sessao_estado_invalido' using errcode = '55000';
  end if;
  return jsonb_build_object('id', p_sessao, 'status', 'confirmada');
end;
$$;

revoke execute on function public.fn_clinica_sessao_confirmar_presencial(uuid, uuid, text) from public, anon;
grant execute on function public.fn_clinica_sessao_confirmar_presencial(uuid, uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Gerência: confirmar sem o cliente (override) e estornar — com motivo
-- ---------------------------------------------------------------------------
create or replace function public.fn_clinica_sessao_override(p_org uuid, p_sessao uuid, p_motivo text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v record;
begin
  perform public.fn_clinica_exigir_acesso(p_org, 'manager');
  perform public.fn_clinica_pacote_exigir_motivo(p_motivo);
  select * into v from public.clinica_sessoes where id = p_sessao and organization_id = p_org for update;
  if not found then
    raise exception 'clinica_sessao_nao_encontrada' using errcode = 'P0002';
  end if;
  if v.status not in ('pendente', 'contestada') then
    raise exception 'clinica_sessao_estado_invalido' using errcode = '55000';
  end if;
  -- Contestada já devolveu o saldo: confirmar de novo debita outra vez.
  if v.status = 'contestada' and v.consome then
    if (select coalesce(sum(quantidade), 0) from public.clinica_pacote_movimentos where saldo_id = v.saldo_id) <= 0 then
      raise exception 'clinica_sessao_sem_saldo' using errcode = '55000';
    end if;
    insert into public.clinica_pacote_movimentos (organization_id, pacote_id, saldo_id, tipo, quantidade, motivo, sessao_id, criado_por)
    values (p_org, v.pacote_id, v.saldo_id, 'consumo', -1, btrim(p_motivo), v.id, auth.uid());
  end if;
  update public.clinica_sessoes
     set status = 'confirmada', confirmacao_metodo = 'gerencia', confirmada_em = now(),
         confirmacao_evidencia = jsonb_build_object('motivo', btrim(p_motivo), 'por', auth.uid(), 'status_anterior', v.status,
                                                    'resposta_anterior', v.confirmacao_evidencia),
         updated_at = now()
   where id = p_sessao;
  return jsonb_build_object('id', p_sessao, 'status', 'confirmada');
end;
$$;

revoke execute on function public.fn_clinica_sessao_override(uuid, uuid, text) from public, anon;
grant execute on function public.fn_clinica_sessao_override(uuid, uuid, text) to authenticated;

-- Estorno (R-PAC-07): devolve a sessão ao saldo (se ainda não devolvida).
create or replace function public.fn_clinica_sessao_estornar(p_org uuid, p_sessao uuid, p_motivo text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v record;
begin
  perform public.fn_clinica_exigir_acesso(p_org, 'manager');
  perform public.fn_clinica_pacote_exigir_motivo(p_motivo);
  select * into v from public.clinica_sessoes where id = p_sessao and organization_id = p_org for update;
  if not found then
    raise exception 'clinica_sessao_nao_encontrada' using errcode = 'P0002';
  end if;
  if v.status not in ('pendente', 'confirmada', 'contestada') then
    raise exception 'clinica_sessao_estado_invalido' using errcode = '55000';
  end if;
  -- Contestada já devolveu o saldo; as outras devolvem agora (se consumiram).
  if v.consome and v.status <> 'contestada' then
    insert into public.clinica_pacote_movimentos (organization_id, pacote_id, saldo_id, tipo, quantidade, motivo, sessao_id, criado_por)
    values (p_org, v.pacote_id, v.saldo_id, 'estorno', 1, btrim(p_motivo), v.id, auth.uid());
  end if;
  update public.clinica_sessoes
     set status = 'estornada', estornada_em = now(), estornada_por = auth.uid(), estorno_motivo = btrim(p_motivo), updated_at = now()
   where id = p_sessao;
  return jsonb_build_object('id', p_sessao, 'status', 'estornada');
end;
$$;

revoke execute on function public.fn_clinica_sessao_estornar(uuid, uuid, text) from public, anon;
grant execute on function public.fn_clinica_sessao_estornar(uuid, uuid, text) to authenticated;

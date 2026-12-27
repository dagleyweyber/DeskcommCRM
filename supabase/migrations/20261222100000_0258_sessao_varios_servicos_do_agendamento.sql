-- 0258 — Registrar sessão de VÁRIOS serviços do mesmo agendamento (uma baixa por serviço).
--
-- Antes: R-PAC-03 impedia mais de uma sessão por agendamento. Com o agendamento de vários
-- serviços (0256) a atendente baixa todos de uma vez, então a trava passa a ser por
-- (agendamento + serviço do pacote): o MESMO serviço continua não baixando duas vezes
-- (a estornada libera). Também: o serviço do pacote pode ser qualquer ITEM do agendamento.
-- Troca um índice único (drop + create, mesmo nome); a função é recriada por inteiro.

drop index if exists public.uq_clinica_sessoes_agendamento;
create unique index if not exists uq_clinica_sessoes_agendamento
  on public.clinica_sessoes (appointment_id, saldo_id) where appointment_id is not null and status <> 'estornada';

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
    -- 0256: o agendamento pode ter VÁRIOS serviços; vale o principal, qualquer item, ou o pacote ligado ao item.
    if v_ag.event_type_id is not null and v_saldo.event_type_id is not null and v_ag.event_type_id <> v_saldo.event_type_id
       and not exists (
         select 1 from public.calendar_appointment_items i
          where i.appointment_id = v_ag.id
            and (i.event_type_id = v_saldo.event_type_id or i.saldo_id = v_saldo.id)
       ) then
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

notify pgrst, 'reload schema';

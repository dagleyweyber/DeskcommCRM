-- 0243 — o dono do lead e o atendente da conversa andam juntos
--
-- Pedido do dono do produto (2026-12-12): quando uma atendente ASSUME a conversa no
-- Inbox, ela já aparece como responsável no cartão do lead; e quando alguém é posta
-- como responsável no cartão do lead, a conversa é transferida para ela no Inbox.
--
-- MEDIDO ANTES (produção, 2026-12-12): das 995 conversas com atendente e lead aberto,
-- 897 tinham lead SEM dono; só 98 batiam; 0 tinham donos diferentes. A função
-- `fn_conversation_assign` só escreve em `conversations` e a edição do dono do lead só
-- escreve em `crm_leads` — dois cadastros da mesma verdade (quem cuida desta pessoa).
--
-- POR QUE NO BANCO, E NÃO EM CADA ROTA: o dono da conversa muda por claim, transfer,
-- rodízio, handoff da IA e MCP; o dono do lead muda por PATCH, lote, kanban, MCP e
-- automação. Remendar cada escritor deixa o próximo escritor (o que ainda não foi
-- escrito) fora da regra. Dois gatilhos cobrem todos, na MESMA transação da mudança.
--
-- REGRAS
--   • Conversa -> lead: quem assume (claim/transfer/rodízio) vira dono do lead ABERTO
--     do contato, sobrescrevendo o dono anterior (quem assumiu a conversa é quem cuida).
--   • Lead -> conversa: o dono posto no cartão recebe as conversas NÃO fechadas do
--     contato (1:1, não grupo), como numa transferência: status 'claimed', não lidas
--     zeradas, evento de atribuição com motivo 'lead_owner'.
--   • Só atendente humano elegível (agent/manager/admin ativo da MESMA org).
--   • Liberar a conversa ou limpar o dono do lead NÃO desfaz o outro lado: sair do
--     atendimento não é dizer que o lead ficou sem responsável.
--   • Sem cascata: a mudança que um gatilho faz no outro lado não dispara a volta
--     (marcador de transação `deskcomm.sincroniza_dono`); o outro lado só é tocado
--     quando a pessoa mudou aquele lado de propósito.
--   • Termina sempre: cada gatilho só escreve quando o destino DIFERE do valor novo.
--   • Nenhum gatilho levanta exceção por regra de negócio: sincronizar não pode
--     derrubar a ação que a pessoa fez.
--
-- Só vale daqui para frente. As 897 conversas já atendidas com lead sem dono NÃO são
-- mexidas por esta migration (alterar dono de lead muda visibilidade e métricas; é
-- decisão separada, com aprovação).

-- 1) auditoria de atribuição aceita o motivo novo
alter table public.conversation_assignment_events
  drop constraint if exists conversation_assignment_events_reason_check;
alter table public.conversation_assignment_events
  add constraint conversation_assignment_events_reason_check
  check (reason in ('claim','transfer','release','routing','handoff','lead_owner'));

-- 2) conversa -> lead
create or replace function public.fn_lead_segue_conversa()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'UPDATE' and new.assigned_to_user_id is not distinct from old.assigned_to_user_id then
    return null;
  end if;
  if new.assigned_to_user_id is null
     or new.contact_id is null
     or new.is_group
     or new.status not in ('open', 'pending', 'claimed', 'ai_handling') then
    return null;
  end if;
  if not exists (
    select 1 from public.user_organizations uo
     where uo.user_id = new.assigned_to_user_id
       and uo.organization_id = new.organization_id
       and uo.revoked_at is null
       and uo.role in ('agent', 'manager', 'admin')
  ) then
    return null;
  end if;

  perform set_config('deskcomm.sincroniza_dono', 'on', true);

  with alterados as (
    update public.crm_leads l
       set owner_user_id = new.assigned_to_user_id,
           owner_agent_id = null,
           owner_kind = 'user',
           assigned_at = now()
     where l.organization_id = new.organization_id
       and l.contact_id = new.contact_id
       and l.status = 'open'
       and l.owner_user_id is distinct from new.assigned_to_user_id
    returning l.id, l.organization_id, l.contact_id
  )
  insert into public.crm_lead_activities
    (organization_id, lead_id, contact_id, source_module, source_id, type, payload,
     performed_by_user_id, actor_kind, reason)
  select a.organization_id, a.id, a.contact_id, 'crm', a.id, 'lead_edited',
         jsonb_build_object('fields', jsonb_build_array('owner_user_id'),
                            'origem', 'conversa', 'conversation_id', new.id),
         auth.uid(), 'system',
         'Alterou o responsável — acompanhou quem assumiu a conversa'
    from alterados a;

  perform set_config('deskcomm.sincroniza_dono', 'off', true);
  return null;
end;
$$;

revoke all on function public.fn_lead_segue_conversa() from public;
revoke execute on function public.fn_lead_segue_conversa() from anon, authenticated;

drop trigger if exists trg_lead_segue_conversa on public.conversations;
create trigger trg_lead_segue_conversa
  after insert or update of assigned_to_user_id on public.conversations
  for each row
  when (new.assigned_to_user_id is not null)
  execute function public.fn_lead_segue_conversa();

-- 3) lead -> conversa
create or replace function public.fn_conversa_segue_lead()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_conv record;
begin
  -- A mudança veio da conversa (gatilho acima): não devolve, senão a conversa de
  -- OUTRO número do mesmo contato seria puxada junto.
  if coalesce(current_setting('deskcomm.sincroniza_dono', true), 'off') = 'on' then
    return null;
  end if;
  if tg_op = 'UPDATE' and new.owner_user_id is not distinct from old.owner_user_id then
    return null;
  end if;
  if new.owner_user_id is null or new.contact_id is null or new.status <> 'open' then
    return null;
  end if;
  if not exists (
    select 1 from public.user_organizations uo
     where uo.user_id = new.owner_user_id
       and uo.organization_id = new.organization_id
       and uo.revoked_at is null
       and uo.role in ('agent', 'manager', 'admin')
  ) then
    return null;
  end if;

  for v_conv in
    select c.id, c.assigned_to_user_id
      from public.conversations c
     where c.organization_id = new.organization_id
       and c.contact_id = new.contact_id
       and c.is_group = false
       and c.status in ('open', 'pending', 'claimed', 'ai_handling')
       and c.assigned_to_user_id is distinct from new.owner_user_id
     order by c.id
       for update
  loop
    -- Mesma semântica de `fn_conversation_assign` (claim/transfer), sem a checagem
    -- de membership por `auth.uid()` — que falha em modo impersonate e abortaria a
    -- edição do lead. A elegibilidade do destino foi checada acima.
    update public.conversations
       set assigned_to_user_id = new.owner_user_id,
           assigned_at = now(),
           assignee_kind = 'user',
           status = 'claimed',
           status_changed_at = now(),
           unread_count_for_assignee = 0,
           updated_at = now()
     where id = v_conv.id;

    insert into public.conversation_assignment_events
      (organization_id, conversation_id, from_user_id, to_user_id, changed_by, reason)
    values
      (new.organization_id, v_conv.id, v_conv.assigned_to_user_id, new.owner_user_id,
       auth.uid(), 'lead_owner');
  end loop;

  return null;
end;
$$;

revoke all on function public.fn_conversa_segue_lead() from public;
revoke execute on function public.fn_conversa_segue_lead() from anon, authenticated;

drop trigger if exists trg_conversa_segue_lead on public.crm_leads;
create trigger trg_conversa_segue_lead
  after insert or update of owner_user_id on public.crm_leads
  for each row
  when (new.owner_user_id is not null and new.status = 'open')
  execute function public.fn_conversa_segue_lead();

notify pgrst, 'reload schema';

-- 0234 — Módulos Clínica, Fase 3b: sessão registrada atualiza o agendamento da Agenda.
--
-- "Fez a sessão" → o agendamento vira "Compareceu" (completed); "Faltou" → "Faltou"
-- (no_show). O módulo NÃO escreve em tabela do CRM (ADR-0002): este trigger só
-- EMITE `clinica_sessao.registrada` no event_log; o handler `clinica-sessao-agenda`
-- muda o agendamento pelo MESMO caminho da tela da Agenda (alterarAgendamentoHandler:
-- revisão, audit, timeline do lead) — e respeita agendamento importado (Belle/Uno/
-- Zandu é a fonte da verdade; lá a recepção marca).
--
-- Só ACRESCENTA (função + trigger) e reprocessa sessões já registradas com
-- agendamento ainda aberto (vale para qualquer clone; idempotente: só emite se
-- ainda não houver evento para a sessão).

create or replace function public.fn_clinica_sessao_emite_registrada()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  if new.appointment_id is not null then
    insert into public.event_log (organization_id, event_type, entity_kind, entity_id, payload)
    values (
      new.organization_id,
      'clinica_sessao.registrada',
      'clinica_sessao',
      new.id,
      jsonb_build_object(
        'sessao_id', new.id,
        'appointment_id', new.appointment_id,
        'tipo', new.tipo,
        'registrado_por', new.registrado_por
      )
    );
  end if;
  return new;
end;
$$;

revoke execute on function public.fn_clinica_sessao_emite_registrada() from public, anon, authenticated;

drop trigger if exists trg_clinica_sessao_emite_registrada on public.clinica_sessoes;
create trigger trg_clinica_sessao_emite_registrada
  after insert on public.clinica_sessoes
  for each row execute function public.fn_clinica_sessao_emite_registrada();

-- Sessões já registradas (antes deste trigger) com agendamento ainda aberto.
insert into public.event_log (organization_id, event_type, entity_kind, entity_id, payload)
select s.organization_id, 'clinica_sessao.registrada', 'clinica_sessao', s.id,
       jsonb_build_object('sessao_id', s.id, 'appointment_id', s.appointment_id, 'tipo', s.tipo, 'registrado_por', s.registrado_por)
  from public.clinica_sessoes s
  join public.calendar_appointments a on a.id = s.appointment_id
 where s.status <> 'estornada'
   and a.status in ('pending', 'confirmed', 'declined')
   and not exists (
     select 1 from public.event_log e
      where e.event_type = 'clinica_sessao.registrada' and e.entity_id = s.id
   );

-- 0237 — Funde os contatos duplicados pelo nono dígito (mesma pessoa, dois cadastros).
--
-- Até a 0236 o banco comparava telefone EXATO: a pessoa cadastrada com o 9
-- (Belle, formulário, landing) que escrevia pelo WhatsApp — que manda o celular
-- antigo SEM o 9 — virava um segundo contato. Medido em 2026-12-04: 206 pares em
-- 6 organizações; 60 com conversa no mesmo número da clínica; uma assinatura de
-- contrato que nunca concluía porque a resposta caiu no gêmeo.
--
-- A 0236 para de criar gêmeos. Esta migration junta os que já existem — por
-- decisão do dono do produto (2026-12-04), sem fila de revisão manual.
--
-- ─── Regras ──────────────────────────────────────────────────────────────────
--
-- Par = dois contatos vivos (não fundidos, não anonimizados) da MESMA org cujos
-- telefones são variantes um do outro em `fn_telefone_variantes` — só celular
-- brasileiro; fixo e estrangeiro nunca formam par.
--
-- Quem fica: o que tem registro da Clínica (contrato, venda, pacote, sessão —
-- tabelas com `contact_id` IMUTÁVEL por trigger, de propósito); senão o mais
-- antigo. Se os dois têm registro da Clínica, o par é PULADO (notice) — decisão
-- humana.
--
-- Pulado também se juntar violaria uma regra de "um por pessoa" que não temos
-- como resolver sem decidir negócio: dois `lead_state`, dois follow-ups vivos,
-- dois jobs rodando. (Medido em produção: zero pares nesse caso.)
--
-- Conversas: se as duas metades conversaram pelo MESMO número da clínica, as
-- duas conversas viram UMA (a de atividade mais recente fica; mensagens, notas,
-- casos, vínculos — todo FK que aponta para a outra — vêm para ela). Negócios
-- (crm_leads) NÃO são fundidos: dois negócios abertos é decisão comercial.
--
-- Todo FK que aponta para `contacts` é repontado, descoberto pelo CATÁLOGO (não
-- uma lista: a 0108 repontou 7 tabelas, hoje são 29). Exceções: as 4 tabelas
-- imutáveis da Clínica (o perdedor não tem linhas nelas, pela regra acima) e o
-- próprio `contacts.is_merged_into`.
--
-- O que fica é COMPLETADO com o que falta (nome, e-mail, CPF, nascimento, LID,
-- BSUID, tags), nunca sobrescrito. O perdedor vira `is_merged_into = quem fica`
-- — não é apagado; o histórico de quem ele foi continua consultável.
--
-- Cada fusão deixa uma linha em `contato_fusoes` (o que foi movido, por tabela,
-- e a foto do perdedor), só para service role.
--
-- Idempotente: na segunda execução não há par (o perdedor já está fundido).
-- No baseline a chamada roda a cada `update.sh`: um gêmeo que escape (dado
-- antigo, caminho ainda não coberto) é fundido na próxima atualização.

create table if not exists public.contato_fusoes (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  contato_que_fica uuid not null references public.contacts (id) on delete cascade,
  contato_fundido uuid not null references public.contacts (id) on delete cascade,
  motivo text not null,
  movidos jsonb not null default '{}'::jsonb,
  foto_do_fundido jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint contato_fusoes_um_destino unique (contato_fundido)
);

alter table public.contato_fusoes enable row level security;
revoke all on public.contato_fusoes from anon, authenticated;
grant all on public.contato_fusoes to service_role;

-- A fusão é uma função (só service role) para poder ser TESTADA com dados
-- semeados (tests/invariants/fundir-contatos-nono-digito.test.ts) e rodar de
-- novo se um gêmeo escapar. A migration a chama uma vez, no fim.
create or replace function public.fn_fundir_contatos_nono_digito()
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  p record;
  fk record;
  cv record;
  v_fica uuid;
  v_sai uuid;
  v_clin_a boolean;
  v_clin_b boolean;
  v_n bigint;
  v_movidos jsonb;
  v_conv_fica uuid;
  v_conv_sai uuid;
  v_fundidos int := 0;
  v_pulados int := 0;
  -- Tabelas cujo contact_id é imutável por trigger (Clínica).
  v_imutaveis text[] := array['clinica_contratos', 'clinica_vendas', 'clinica_pacotes_cliente', 'clinica_sessoes'];
begin
  for p in
    select c13.organization_id as org, c13.id as a, c12.id as b
      from public.contacts c13
      join public.contacts c12
        on c12.organization_id = c13.organization_id
       and c12.id <> c13.id
       and c12.phone_number = (public.fn_telefone_variantes(c13.phone_number))[2]
       and c12.is_merged_into is null
       and coalesce(c12.is_anonymized, false) = false
     where c13.is_merged_into is null
       and coalesce(c13.is_anonymized, false) = false
       and length(regexp_replace(coalesce(c13.phone_number, ''), '\D', '', 'g')) = 13
     order by c13.organization_id, c13.created_at
  loop
    -- Um dos dois pode ter sido fundido num par anterior desta mesma rodada.
    if exists (select 1 from public.contacts where id in (p.a, p.b) and is_merged_into is not null) then
      continue;
    end if;

    v_clin_a := exists (select 1 from public.clinica_vendas where contact_id = p.a)
             or exists (select 1 from public.clinica_contratos where contact_id = p.a)
             or exists (select 1 from public.clinica_pacotes_cliente where contact_id = p.a)
             or exists (select 1 from public.clinica_sessoes where contact_id = p.a);
    v_clin_b := exists (select 1 from public.clinica_vendas where contact_id = p.b)
             or exists (select 1 from public.clinica_contratos where contact_id = p.b)
             or exists (select 1 from public.clinica_pacotes_cliente where contact_id = p.b)
             or exists (select 1 from public.clinica_sessoes where contact_id = p.b);

    if v_clin_a and v_clin_b then
      raise notice '0237: par % / % pulado — os dois têm registros da Clínica', p.a, p.b;
      v_pulados := v_pulados + 1;
      continue;
    elsif v_clin_a then
      v_fica := p.a; v_sai := p.b;
    elsif v_clin_b then
      v_fica := p.b; v_sai := p.a;
    else
      select id into v_fica from public.contacts where id in (p.a, p.b) order by created_at asc, id asc limit 1;
      v_sai := case when v_fica = p.a then p.b else p.a end;
    end if;

    -- "Um por pessoa" que exigiria decisão de negócio → pula.
    if (exists (select 1 from public.lead_state where contact_id = v_fica)
        and exists (select 1 from public.lead_state where contact_id = v_sai))
       or (exists (select 1 from public.followup_enrollments where contact_id = v_fica
                    and status in ('active', 'waiting_reply', 'paused_handoff', 'paused_manual'))
           and exists (select 1 from public.followup_enrollments where contact_id = v_sai
                    and status in ('active', 'waiting_reply', 'paused_handoff', 'paused_manual')))
       or (exists (select 1 from public.job_queue where contact_id = v_fica and status = 'running')
           and exists (select 1 from public.job_queue where contact_id = v_sai and status = 'running')) then
      raise notice '0237: par % / % pulado — estado único por pessoa nos dois lados', v_fica, v_sai;
      v_pulados := v_pulados + 1;
      continue;
    end if;

    v_movidos := '{}'::jsonb;

    -- 1 · Conversas no MESMO número da clínica viram uma.
    for cv in
      select s.id as conv_sai, f.id as conv_fica_orig,
             s.last_message_at as lm_sai, f.last_message_at as lm_fica
        from public.conversations s
        join public.conversations f
          on f.organization_id = s.organization_id
         and f.channel_session_id is not distinct from s.channel_session_id
         and coalesce(f.is_group, false) = false
         and f.contact_id = v_fica
       where s.contact_id = v_sai and coalesce(s.is_group, false) = false
    loop
      -- Fica a de atividade mais recente (é a que a equipe está vendo).
      if coalesce(cv.lm_sai, '-infinity'::timestamptz) > coalesce(cv.lm_fica, '-infinity'::timestamptz) then
        v_conv_fica := cv.conv_sai; v_conv_sai := cv.conv_fica_orig;
      else
        v_conv_fica := cv.conv_fica_orig; v_conv_sai := cv.conv_sai;
      end if;

      -- Vínculo conversa↔demanda que já existe na que fica não pode duplicar.
      delete from public.demanda_conversas d
       where d.conversation_id = v_conv_sai
         and exists (select 1 from public.demanda_conversas k
                      where k.demanda_id = d.demanda_id and k.conversation_id = v_conv_fica);
      -- Só uma execução de IA "rodando" por conversa.
      if exists (select 1 from public.ai_agent_runs where conversation_id = v_conv_fica and status = 'running' and is_dry_run = false) then
        update public.ai_agent_runs set status = 'aborted'
         where conversation_id = v_conv_sai and status = 'running' and is_dry_run = false;
      end if;

      for fk in
        select con.conrelid::regclass::text as tabela, a.attname as coluna
          from pg_constraint con
          join pg_attribute a on a.attrelid = con.conrelid and a.attnum = any (con.conkey)
         where con.contype = 'f' and con.confrelid = 'public.conversations'::regclass
           and array_length(con.conkey, 1) = 1
      loop
        execute format('update %s set %I = $1 where %I = $2', fk.tabela, fk.coluna, fk.coluna)
          using v_conv_fica, v_conv_sai;
        get diagnostics v_n = row_count;
        if v_n > 0 then
          v_movidos := jsonb_set(v_movidos, array['conversa:' || fk.tabela || '.' || fk.coluna],
                                 to_jsonb(coalesce((v_movidos ->> ('conversa:' || fk.tabela || '.' || fk.coluna))::bigint, 0) + v_n));
        end if;
      end loop;

      -- A que fica herda o melhor dos dois.
      update public.conversations k set
        last_message_at = greatest(k.last_message_at, d.last_message_at),
        last_inbound_at = greatest(k.last_inbound_at, d.last_inbound_at),
        last_outbound_at = greatest(k.last_outbound_at, d.last_outbound_at),
        last_message_preview = case when coalesce(d.last_message_at, '-infinity'::timestamptz) > coalesce(k.last_message_at, '-infinity'::timestamptz)
                                    then d.last_message_preview else k.last_message_preview end,
        unread_count_for_assignee = coalesce(k.unread_count_for_assignee, 0) + coalesce(d.unread_count_for_assignee, 0),
        tags = (select coalesce(array_agg(distinct t), '{}'::text[]) from unnest(coalesce(k.tags, '{}') || coalesce(d.tags, '{}')) t),
        metadata = coalesce(d.metadata, '{}'::jsonb) || coalesce(k.metadata, '{}'::jsonb)
             || jsonb_build_object('conversa_fundida_0237', v_conv_sai),
        updated_at = now()
        from public.conversations d
       where k.id = v_conv_fica and d.id = v_conv_sai;

      -- A foto da conversa que some fica na trilha (desfazer, se um dia precisar).
      v_movidos := v_movidos || jsonb_build_object('conversa_absorvida:' || v_conv_sai::text,
        jsonb_build_object('ficou_em', v_conv_fica,
                           'foto', (select to_jsonb(c) from public.conversations c where c.id = v_conv_sai)));
      delete from public.conversations where id = v_conv_sai;
    end loop;

    -- 2 · Libera as unicidades do perdedor (todas valem só com is_merged_into null)
    --     ANTES de completar quem fica com os dados dele.
    v_movidos := v_movidos || jsonb_build_object('_foto', (select to_jsonb(c) from public.contacts c where c.id = v_sai));
    update public.contacts set is_merged_into = v_fica, merged_at = now(), updated_at = now() where id = v_sai;

    -- 3 · Reponta todo FK para contatos (catálogo), menos as imutáveis da Clínica.
    for fk in
      select con.conrelid::regclass::text as tabela, a.attname as coluna, c.relname
        from pg_constraint con
        join pg_attribute a on a.attrelid = con.conrelid and a.attnum = any (con.conkey)
        join pg_class c on c.oid = con.conrelid
       where con.contype = 'f' and con.confrelid = 'public.contacts'::regclass
         and array_length(con.conkey, 1) = 1
         and not (c.relname = 'contacts' and a.attname = 'is_merged_into')
         and c.relname <> 'contato_fusoes'
         and not (c.relname = any (v_imutaveis))
    loop
      if fk.relname = 'contact_field_proposals' then
        delete from public.contact_field_proposals x
         where x.contact_id = v_sai and x.status = 'pending'
           and exists (select 1 from public.contact_field_proposals y
                        where y.contact_id = v_fica and y.status = 'pending' and y.campo = x.campo);
      end if;
      execute format('update %s set %I = $1 where %I = $2', fk.tabela, fk.coluna, fk.coluna)
        using v_fica, v_sai;
      get diagnostics v_n = row_count;
      if v_n > 0 then
        v_movidos := v_movidos || jsonb_build_object(fk.tabela || '.' || fk.coluna, v_n);
      end if;
    end loop;

    -- 4 · Completa quem fica, nunca sobrescreve.
    update public.contacts f set
      name = coalesce(f.name, s.name),
      display_name = coalesce(f.display_name, s.display_name),
      -- `email_normalized`, `wa_lid` e `wa_bsuid` são colunas GERADAS: o e-mail
      -- vem de `email`, e LID/BSUID vêm de `source_metadata` (mesclado abaixo,
      -- com o que fica vencendo).
      email = coalesce(f.email, s.email),
      cpf_hash = coalesce(f.cpf_hash, s.cpf_hash),
      cpf_encrypted = case when f.cpf_hash is null then s.cpf_encrypted else f.cpf_encrypted end,
      birthdate = coalesce(f.birthdate, s.birthdate),
      tags = (select coalesce(array_agg(distinct t), '{}'::text[]) from unnest(coalesce(f.tags, '{}') || coalesce(s.tags, '{}')) t),
      source_metadata = coalesce(s.source_metadata, '{}'::jsonb) || coalesce(f.source_metadata, '{}'::jsonb)
        || jsonb_build_object('fundido_0237', jsonb_build_object('de', v_sai, 'telefone_alternativo', s.phone_number)),
      last_activity_at = greatest(f.last_activity_at, s.last_activity_at),
      updated_at = now()
      from public.contacts s
     where f.id = v_fica and s.id = v_sai;

    insert into public.contato_fusoes (organization_id, contato_que_fica, contato_fundido, motivo, movidos, foto_do_fundido)
    values (p.org, v_fica, v_sai, 'nono_digito_0237', v_movidos - '_foto', coalesce(v_movidos -> '_foto', '{}'::jsonb))
    on conflict (contato_fundido) do nothing;

    v_fundidos := v_fundidos + 1;
  end loop;

  raise notice '0237: % pares fundidos, % pulados', v_fundidos, v_pulados;
  return jsonb_build_object('fundidos', v_fundidos, 'pulados', v_pulados);
end;
$$;

revoke execute on function public.fn_fundir_contatos_nono_digito() from public, anon, authenticated;
grant execute on function public.fn_fundir_contatos_nono_digito() to service_role;

select public.fn_fundir_contatos_nono_digito();

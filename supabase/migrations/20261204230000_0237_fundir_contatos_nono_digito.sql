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
-- Quem fica: o que tem registro da Clínica (contrato, venda, pacote, sessão, assinatura —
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
-- imutáveis da Clínica (5, com a assinatura; o perdedor não tem linhas nelas) e o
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
-- semeados (tests/invariants/nono-digito.test.ts) e rodar de
-- novo se um gêmeo escapar. A migration a chama uma vez, no fim.
create or replace function public.fn_fundir_contatos_nono_digito()
returns jsonb
language plpgsql
set search_path = public
as $$
-- EM LOTE, não par a par: cada tabela é atualizada UMA vez para todos os pares
-- (join com o mapa sai→fica). A primeira versão fazia 29 updates por par — com
-- 206 pares, ~6.000 varreduras, e estourou o tempo do SQL Editor (2026-12-04,
-- desfeita inteira pela transação, nada mudou).
declare
  fk record;
  v_sai uuid[];
  v_fica uuid[];
  v_csai uuid[];
  v_cfica uuid[];
  v_n bigint;
  v_movidos jsonb := '{}'::jsonb;
  v_pulados int;
  v_pular uuid[];
  -- Tabelas com contact_id IMUTÁVEL por trigger (Clínica) — conferido no
  -- catálogo em 2026-12-04: todo BEFORE UPDATE que levanta exceção sobre a coluna.
  v_imutaveis text[] := array['clinica_contratos', 'clinica_vendas', 'clinica_pacotes_cliente',
                              'clinica_sessoes', 'clinica_contrato_assinaturas'];
  -- E as referências IMUTÁVEIS a conversas: a conversa de uma assinatura e a do
  -- pedido de confirmação de sessão não podem mudar (evidência).
  v_conv_imutaveis text[] := array['clinica_contrato_assinaturas.conversation_id',
                                   'clinica_sessoes.pedido_conversation_id'];
begin
  -- 1 · Pares e quem fica.
  with pares as (
    select c13.organization_id as org, c13.id as a, c12.id as b, c13.created_at as ta, c12.created_at as tb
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
  ),
  clin as (
    select p.*,
      (exists (select 1 from public.clinica_vendas where contact_id = p.a)
       or exists (select 1 from public.clinica_contratos where contact_id = p.a)
       or exists (select 1 from public.clinica_pacotes_cliente where contact_id = p.a)
       or exists (select 1 from public.clinica_sessoes where contact_id = p.a)
       or exists (select 1 from public.clinica_contrato_assinaturas where contact_id = p.a)) as ca,
      (exists (select 1 from public.clinica_vendas where contact_id = p.b)
       or exists (select 1 from public.clinica_contratos where contact_id = p.b)
       or exists (select 1 from public.clinica_pacotes_cliente where contact_id = p.b)
       or exists (select 1 from public.clinica_sessoes where contact_id = p.b)
       or exists (select 1 from public.clinica_contrato_assinaturas where contact_id = p.b)) as cb
      from pares p
  ),
  decisao as (
    select org,
           case when ca and not cb then a
                when cb and not ca then b
                when ta < tb or (ta = tb and a < b) then a else b end as fica,
           case when ca and not cb then b
                when cb and not ca then a
                when ta < tb or (ta = tb and a < b) then b else a end as sai,
           (ca and cb) as pula_clinica
      from clin
  ),
  validos as (
    select d.* from decisao d
     where not d.pula_clinica
       -- "Um por pessoa" que exigiria decisão de negócio → pula.
       and not (exists (select 1 from public.lead_state where contact_id = d.fica)
                and exists (select 1 from public.lead_state where contact_id = d.sai))
       and not (exists (select 1 from public.followup_enrollments where contact_id = d.fica
                         and status in ('active', 'waiting_reply', 'paused_handoff', 'paused_manual'))
                and exists (select 1 from public.followup_enrollments where contact_id = d.sai
                         and status in ('active', 'waiting_reply', 'paused_handoff', 'paused_manual')))
       and not (exists (select 1 from public.job_queue where contact_id = d.fica and status = 'running')
                and exists (select 1 from public.job_queue where contact_id = d.sai and status = 'running'))
  )
  select coalesce(array_agg(sai), '{}'), coalesce(array_agg(fica), '{}'),
         (select count(*) from decisao) - count(*)
    into v_sai, v_fica, v_pulados
    from validos;

  -- Par cujas DUAS conversas no mesmo número estão presas a evidência da Clínica
  -- (assinatura, pedido de sessão): não dá para fundir as conversas, e sem isso
  -- não dá para fundir os contatos (uma conversa por pessoa por número) → pula.
  select coalesce(array_agg(distinct m.sai), '{}')
    into v_pular
    from unnest(v_sai, v_fica) as m(sai, fica)
    join public.conversations s on s.contact_id = m.sai and coalesce(s.is_group, false) = false
    join public.conversations f on f.contact_id = m.fica and coalesce(f.is_group, false) = false
                               and f.organization_id = s.organization_id
                               and f.channel_session_id is not distinct from s.channel_session_id
   where (exists (select 1 from public.clinica_contrato_assinaturas x where x.conversation_id = s.id)
          or exists (select 1 from public.clinica_sessoes x where x.pedido_conversation_id = s.id))
     and (exists (select 1 from public.clinica_contrato_assinaturas x where x.conversation_id = f.id)
          or exists (select 1 from public.clinica_sessoes x where x.pedido_conversation_id = f.id));
  if cardinality(v_pular) > 0 then
    raise notice '0237: % pares pulados — as duas conversas presas a evidência da Clínica', cardinality(v_pular);
    select coalesce(array_agg(m.sai), '{}'), coalesce(array_agg(m.fica), '{}')
      into v_sai, v_fica
      from unnest(v_sai, v_fica) as m(sai, fica)
     where m.sai <> all (v_pular);
    v_pulados := v_pulados + cardinality(v_pular);
  end if;

  if cardinality(v_sai) = 0 then
    return jsonb_build_object('fundidos', 0, 'pulados', v_pulados);
  end if;

  -- 2 · Trilha ANTES de mexer: a foto de quem sai.
  insert into public.contato_fusoes (organization_id, contato_que_fica, contato_fundido, motivo, foto_do_fundido)
  select s.organization_id, m.fica, m.sai, 'nono_digito_0237', to_jsonb(s)
    from unnest(v_sai, v_fica) as m(sai, fica)
    join public.contacts s on s.id = m.sai
  on conflict (contato_fundido) do nothing;

  -- 3 · Conversas no MESMO número da clínica viram uma. Fica a que está presa a
  --     evidência da Clínica (não pode mudar); senão a de atividade mais recente
  --     (é a que a equipe está vendo).
  with par_conv as (
    select s.id as conv_do_sai, f.id as conv_do_fica,
           coalesce(s.last_message_at, '-infinity'::timestamptz) > coalesce(f.last_message_at, '-infinity'::timestamptz) as sai_mais_recente,
           (exists (select 1 from public.clinica_contrato_assinaturas x where x.conversation_id = s.id)
            or exists (select 1 from public.clinica_sessoes x where x.pedido_conversation_id = s.id)) as sai_presa,
           (exists (select 1 from public.clinica_contrato_assinaturas x where x.conversation_id = f.id)
            or exists (select 1 from public.clinica_sessoes x where x.pedido_conversation_id = f.id)) as fica_presa
      from unnest(v_sai, v_fica) as m(sai, fica)
      join public.conversations s on s.contact_id = m.sai and coalesce(s.is_group, false) = false
      join public.conversations f on f.contact_id = m.fica and coalesce(f.is_group, false) = false
                                 and f.organization_id = s.organization_id
                                 and f.channel_session_id is not distinct from s.channel_session_id
  ),
  escolha as (
    select conv_do_sai, conv_do_fica,
           case when fica_presa then false
                when sai_presa then true
                else sai_mais_recente end as fica_a_do_sai
      from par_conv
  )
  select coalesce(array_agg(case when fica_a_do_sai then conv_do_fica else conv_do_sai end), '{}'),
         coalesce(array_agg(case when fica_a_do_sai then conv_do_sai else conv_do_fica end), '{}')
    into v_csai, v_cfica
    from escolha;

  if cardinality(v_csai) > 0 then
    -- Foto de cada conversa que some, na trilha do par.
    update public.contato_fusoes z
       set movidos = z.movidos || agg.fotos
      from (
        select z2.contato_fundido,
               jsonb_object_agg('conversa_absorvida:' || c.id::text,
                                jsonb_build_object('ficou_em', m.fica, 'foto', to_jsonb(c))) as fotos
          from unnest(v_csai, v_cfica) as m(sai, fica)
          join public.conversations c on c.id = m.sai
          join public.contato_fusoes z2
            on z2.contato_fundido = any (v_sai)
           and c.contact_id in (z2.contato_fundido, z2.contato_que_fica)
         group by z2.contato_fundido
      ) agg
     where z.contato_fundido = agg.contato_fundido;

    -- Vínculo conversa↔demanda que já existe na que fica não pode duplicar.
    delete from public.demanda_conversas d
     using unnest(v_csai, v_cfica) as m(sai, fica)
     where d.conversation_id = m.sai
       and exists (select 1 from public.demanda_conversas k where k.demanda_id = d.demanda_id and k.conversation_id = m.fica);
    -- Só uma execução de IA "rodando" por conversa.
    update public.ai_agent_runs r set status = 'aborted'
      from unnest(v_csai, v_cfica) as m(sai, fica)
     where r.conversation_id = m.sai and r.status = 'running' and r.is_dry_run = false
       and exists (select 1 from public.ai_agent_runs k where k.conversation_id = m.fica and k.status = 'running' and k.is_dry_run = false);

    for fk in
      select con.conrelid::regclass::text as tabela, a.attname as coluna
        from pg_constraint con
        join pg_attribute a on a.attrelid = con.conrelid and a.attnum = any (con.conkey)
       where con.contype = 'f' and con.confrelid = 'public.conversations'::regclass
         and array_length(con.conkey, 1) = 1
         -- Nunca apontam para a conversa que some (ela foi escolhida para ficar).
         and not ((con.conrelid::regclass::text || '.' || a.attname) = any (v_conv_imutaveis))
    loop
      execute format(
        'update %s t set %I = m.fica from unnest($1::uuid[], $2::uuid[]) as m(sai, fica) where t.%I = m.sai',
        fk.tabela, fk.coluna, fk.coluna) using v_csai, v_cfica;
      get diagnostics v_n = row_count;
      if v_n > 0 then
        v_movidos := v_movidos || jsonb_build_object('conversa:' || fk.tabela || '.' || fk.coluna, v_n);
      end if;
    end loop;

    -- A que fica herda o melhor das duas.
    update public.conversations k set
      last_message_at = greatest(k.last_message_at, d.last_message_at),
      last_inbound_at = greatest(k.last_inbound_at, d.last_inbound_at),
      last_outbound_at = greatest(k.last_outbound_at, d.last_outbound_at),
      last_message_preview = case when coalesce(d.last_message_at, '-infinity'::timestamptz) > coalesce(k.last_message_at, '-infinity'::timestamptz)
                                  then d.last_message_preview else k.last_message_preview end,
      unread_count_for_assignee = coalesce(k.unread_count_for_assignee, 0) + coalesce(d.unread_count_for_assignee, 0),
      tags = (select coalesce(array_agg(distinct t), '{}'::text[]) from unnest(coalesce(k.tags, '{}') || coalesce(d.tags, '{}')) t),
      metadata = coalesce(d.metadata, '{}'::jsonb) || coalesce(k.metadata, '{}'::jsonb)
           || jsonb_build_object('conversa_fundida_0237', d.id),
      updated_at = now()
      from unnest(v_csai, v_cfica) as m(sai, fica)
      join public.conversations d on d.id = m.sai
     where k.id = m.fica;

    delete from public.conversations where id = any (v_csai);
    v_movidos := v_movidos || jsonb_build_object('conversas_absorvidas', cardinality(v_csai));
  end if;

  -- 4 · Libera as unicidades de quem sai (todas valem só com is_merged_into null).
  update public.contacts c set is_merged_into = m.fica, merged_at = now(), updated_at = now()
    from unnest(v_sai, v_fica) as m(sai, fica)
   where c.id = m.sai;

  -- 5 · Reponta todo FK para contatos (catálogo), uma vez por tabela.
  delete from public.contact_field_proposals x
   using unnest(v_sai, v_fica) as m(sai, fica)
   where x.contact_id = m.sai and x.status = 'pending'
     and exists (select 1 from public.contact_field_proposals y
                  where y.contact_id = m.fica and y.status = 'pending' and y.campo = x.campo);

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
    execute format(
      'update %s t set %I = m.fica from unnest($1::uuid[], $2::uuid[]) as m(sai, fica) where t.%I = m.sai',
      fk.tabela, fk.coluna, fk.coluna) using v_sai, v_fica;
    get diagnostics v_n = row_count;
    if v_n > 0 then
      v_movidos := v_movidos || jsonb_build_object(fk.tabela || '.' || fk.coluna, v_n);
    end if;
  end loop;

  -- 6 · Completa quem fica, nunca sobrescreve. `email_normalized`, `wa_lid` e
  --     `wa_bsuid` são GERADAS: vêm de `email` e de `source_metadata`.
  update public.contacts f set
    name = coalesce(f.name, s.name),
    display_name = coalesce(f.display_name, s.display_name),
    email = coalesce(f.email, s.email),
    cpf_hash = coalesce(f.cpf_hash, s.cpf_hash),
    cpf_encrypted = case when f.cpf_hash is null then s.cpf_encrypted else f.cpf_encrypted end,
    birthdate = coalesce(f.birthdate, s.birthdate),
    tags = (select coalesce(array_agg(distinct t), '{}'::text[]) from unnest(coalesce(f.tags, '{}') || coalesce(s.tags, '{}')) t),
    source_metadata = coalesce(s.source_metadata, '{}'::jsonb) || coalesce(f.source_metadata, '{}'::jsonb)
      || jsonb_build_object('fundido_0237', jsonb_build_object('de', s.id, 'telefone_alternativo', s.phone_number)),
    last_activity_at = greatest(f.last_activity_at, s.last_activity_at),
    updated_at = now()
    from unnest(v_sai, v_fica) as m(sai, fica)
    join public.contacts s on s.id = m.sai
   where f.id = m.fica;

  raise notice '0237: % pares fundidos, % pulados', cardinality(v_sai), v_pulados;
  return jsonb_build_object('fundidos', cardinality(v_sai), 'pulados', v_pulados, 'movidos', v_movidos);
end;
$$;

revoke execute on function public.fn_fundir_contatos_nono_digito() from public, anon, authenticated;
grant execute on function public.fn_fundir_contatos_nono_digito() to service_role;

select public.fn_fundir_contatos_nono_digito();

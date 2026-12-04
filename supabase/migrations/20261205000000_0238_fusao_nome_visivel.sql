-- 0238 — a fusão do nono dígito não troca o nome que a equipe vê.
--
-- A 0237 completava quem fica com `coalesce(display_name, do gêmeo)`. Mas a tela
-- mostra `display_name` ANTES de `name`: quem tinha o nome cadastrado em `name`
-- e `display_name` vazio passou a aparecer com o apelido do WhatsApp do gêmeo.
-- Medido em 2026-12-04: 14 de 206 fusões — "Lindomar Andrade" virou
-- "lindomarandrade74", "Argimiro Oliveira" virou "L.A.K PREMOLDADOS". Fere a
-- regra da própria 0237: completar, nunca sobrescrever o que se vê.
--
-- 1 · A função passa a preencher `display_name` só quando quem fica não tem
--     nome nenhum.
-- 2 · Devolve o nome visível desses casos: `display_name` volta a vazio (era
--     vazio antes — por isso a 0237 o preencheu) e a tela volta a mostrar `name`.
--     O apelido fica registrado em `source_metadata.nome_restaurado_0238`; a
--     marca também impede que uma nova aplicação (update.sh) desfaça uma edição
--     feita depois pela equipe.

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
    -- 0238: o apelido do WhatsApp só entra quando quem fica não tem NOME nenhum.
    -- A tela mostra display_name antes de name; preencher o vazio com o apelido
    -- do gêmeo trocava o nome que a equipe cadastrou ("Lindomar Andrade" virou
    -- "lindomarandrade74"). O apelido segue em source_metadata.notify_name.
    display_name = case when f.name is null and f.display_name is null then s.display_name else f.display_name end,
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

update public.contacts f
   set display_name = null,
       source_metadata = coalesce(f.source_metadata, '{}'::jsonb)
         || jsonb_build_object('nome_restaurado_0238', f.display_name),
       updated_at = now()
  from public.contato_fusoes z
 where z.contato_que_fica = f.id
   and z.motivo = 'nono_digito_0237'
   and f.name is not null
   and f.display_name is not null
   and f.display_name <> f.name
   and f.display_name = z.foto_do_fundido ->> 'display_name'
   and not (coalesce(f.source_metadata, '{}'::jsonb) ? 'nome_restaurado_0238');

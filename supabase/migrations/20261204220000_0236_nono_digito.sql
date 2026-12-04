-- 0236 — o mesmo celular COM e SEM o nono dígito é a mesma pessoa.
--
-- ─── O defeito (medido em produção, 2026-12-04) ─────────────────────────────
--
-- O WhatsApp identifica celulares brasileiros antigos SEM o 9 (55 84 9646-6335),
-- e as pessoas digitam COM o 9 (55 84 99646-6335). `lib/channels/phone-variants.ts`
-- já tratava isso para a BUSCA no TypeScript (envio, importação, Belle), mas o
-- banco comparava o telefone EXATO em três lugares:
--
--   - `fn_upsert_wa_contact` (todo inbound do WhatsApp por QR) e
--     `fn_upsert_wa_contact_bsuid` (API oficial): a pessoa já cadastrada com o 9
--     (Belle, formulário, landing) que escrevia pelo WhatsApp virava um SEGUNDO
--     contato. 206 pares em 6 clínicas — 144 nascidos exatamente aqui.
--   - `fn_clinica_assinatura_checar_confirmacao`: procurava o código só na
--     conversa para onde o link foi enviado. A resposta da cliente caía na
--     conversa do gêmeo e a assinatura nunca concluía (Ads Pro, 2026-12-04).
--   - `fn_clinica_sessoes_processar_resposta`: o mesmo, para o SIM/NÃO da sessão.
--
-- ─── O conserto ─────────────────────────────────────────────────────────────
--
-- `fn_telefone_variantes` espelha `phoneLookupVariants` (mesma regra prudente:
-- só celular brasileiro gera variante; fixo e estrangeiro não). Um invariante
-- compara as duas implementações caso a caso.
--
-- `fn_conversas_equivalentes(conversa)` = as conversas da MESMA pessoa no MESMO
-- número da clínica: mesmo contato, contato fundido nele (ou ele no outro), ou
-- contato com o mesmo celular em outra forma. Assinatura e sessão passam a
-- aceitar a resposta vinda de qualquer uma delas. O canal (número da clínica) e
-- a organização continuam travados — não amplia quem pode confirmar, só deixa
-- de perder a confirmação legítima.
--
-- Os upserts de contato passam a reencontrar a pessoa por qualquer variante
-- (a forma exata tem preferência). Assinaturas das funções NÃO mudam.

create or replace function public.fn_telefone_variantes(p_raw text)
returns text[]
language plpgsql
immutable
set search_path = public
as $$
declare
  d text := regexp_replace(coalesce(p_raw, ''), '\D', '', 'g');
  v_ddd text;
  v_local text;
begin
  if d = '' then
    return '{}'::text[];
  end if;
  -- Fora do Brasil o nono dígito não existe.
  if left(d, 2) <> '55' then
    return array['+' || d];
  end if;
  v_ddd := substr(d, 3, 2);
  v_local := substr(d, 5);
  if length(v_ddd) <> 2 or v_ddd !~ '^[1-9][0-9]$' then
    return array['+' || d];
  end if;
  -- 12 dígitos: celular antigo sem o 9 (local começando em 6-9) → devolve o 9.
  if length(v_local) = 8 then
    if v_local !~ '^[6-9]' then
      return array['+' || d];
    end if;
    return array['+' || d, '+55' || v_ddd || '9' || v_local];
  end if;
  -- 13 dígitos: 9 + celular → remove o 9 só se o que sobra também é celular
  -- (um 9 grudado num fixo geraria o fixo REAL de outra pessoa).
  if length(v_local) = 9 and left(v_local, 1) = '9' and substr(v_local, 2) ~ '^[6-9]' then
    return array['+' || d, '+55' || v_ddd || substr(v_local, 2)];
  end if;
  return array['+' || d];
end;
$$;

revoke execute on function public.fn_telefone_variantes(text) from public, anon, authenticated;
grant execute on function public.fn_telefone_variantes(text) to service_role;

create or replace function public.fn_conversas_equivalentes(p_conversation uuid)
returns uuid[]
language sql
stable
set search_path = public
as $$
  with base as (
    select cv.organization_id, cv.channel_session_id, cv.contact_id, ct.phone_number,
           coalesce(ct.is_merged_into, ct.id) as raiz
      from public.conversations cv
      join public.contacts ct on ct.id = cv.contact_id
     where cv.id = p_conversation
  ),
  pessoas as (
    select c.id
      from public.contacts c, base b
     where c.organization_id = b.organization_id
       and (c.id = b.contact_id
            or coalesce(c.is_merged_into, c.id) = b.raiz
            or (b.phone_number is not null
                and c.phone_number = any (public.fn_telefone_variantes(b.phone_number))))
  )
  select coalesce(
    (select array_agg(cv.id)
       from public.conversations cv, base b
      where cv.organization_id = b.organization_id
        and cv.channel_session_id is not distinct from b.channel_session_id
        and coalesce(cv.is_group, false) = false
        and cv.contact_id in (select id from pessoas)),
    array[p_conversation]);
$$;

revoke execute on function public.fn_conversas_equivalentes(uuid) from public, anon, authenticated;
grant execute on function public.fn_conversas_equivalentes(uuid) to service_role;

-- Inbound do WhatsApp (QR): reencontra a pessoa por QUALQUER variante do
-- telefone, com preferência pela forma exata. Resto idêntico à versão anterior
-- (0108/0190): LID primeiro, completar sem sobrescrever, telefone em conflito
-- vai para `source_metadata` em vez de estourar a unicidade.
create or replace function public.fn_upsert_wa_contact(
  p_org uuid, p_kind text, p_phone text, p_lid text, p_chat_id text, p_notify text
) returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
  v_conflito text;
  v_lid text := nullif(regexp_replace(coalesce(p_lid, ''), '@.*$', ''), '');
  v_phone text := nullif(p_phone, '');
begin
  -- A assinatura NÃO muda (grants e invariantes de hardening a citam).

  -- 1 · pela correlação do WhatsApp, que não depende do telefone.
  if v_lid is not null then
    select id into v_id from public.contacts
     where organization_id = p_org and wa_lid = v_lid and is_merged_into is null
     limit 1;
  end if;

  -- 2 · pelo telefone EM QUALQUER FORMA (0236). Antes era igualdade exata, e a
  --     pessoa cadastrada com o 9 que escrevia pelo WhatsApp (que manda sem o 9)
  --     virava um segundo contato. A forma exata tem preferência.
  if v_id is null and v_phone is not null then
    select id into v_id from public.contacts
     where organization_id = p_org and is_merged_into is null
       and phone_number = any (public.fn_telefone_variantes(v_phone))
     order by (phone_number = v_phone) desc, created_at asc
     limit 1;
  end if;

  -- 3 · COMPLETA o que falta, nunca sobrescreve. O telefone só sobe para a
  --     coluna se nenhuma OUTRA pessoa viva da org já o tiver em alguma forma —
  --     senão vai para `source_metadata.telefone_em_conflito` (fundir é decisão
  --     de quem opera, nunca do webhook).
  if v_id is not null and v_phone is not null and exists (
    select 1 from public.contacts
     where organization_id = p_org and is_merged_into is null and id <> v_id
       and phone_number = any (public.fn_telefone_variantes(v_phone))
  ) then
    v_conflito := v_phone;
    v_phone := null;
  end if;

  if v_id is not null then
    update public.contacts set
      phone_number = coalesce(phone_number, v_phone),
      display_name = coalesce(display_name, nullif(p_notify, '')),
      source_metadata = source_metadata
        || case when v_lid is not null then jsonb_build_object('waha_lid', v_lid) else '{}'::jsonb end
        || case when p_chat_id is not null then jsonb_build_object('waha_chat_id', p_chat_id) else '{}'::jsonb end
        || case when nullif(p_notify, '') is not null then jsonb_build_object('notify_name', p_notify) else '{}'::jsonb end
        || case when v_conflito is not null then jsonb_build_object('telefone_em_conflito', v_conflito) else '{}'::jsonb end,
      updated_at = now()
    where id = v_id;
    return v_id;
  end if;

  insert into public.contacts (organization_id, phone_number, source, consent, tags, source_metadata, display_name)
  values (p_org, v_phone, 'whatsapp', '{}'::jsonb, '{}'::text[],
    case when v_lid is not null
      then jsonb_build_object('waha_lid', v_lid, 'waha_chat_id', p_chat_id, 'notify_name', nullif(p_notify, ''))
      else jsonb_build_object('waha_chat_id', p_chat_id, 'notify_name', nullif(p_notify, '')) end,
    nullif(p_notify, ''))
  returning id into v_id;
  return v_id;
end; $$;

revoke execute on function public.fn_upsert_wa_contact(uuid, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.fn_upsert_wa_contact(uuid, text, text, text, text, text) to service_role;

-- API oficial (BSUID): a mesma regra de variante na busca por telefone e na
-- guarda que completa o telefone.
create or replace function public.fn_upsert_wa_contact_bsuid(p_org uuid, p_bsuid text, p_phone text, p_notify text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_por_telefone uuid;
begin
  if p_bsuid is null or btrim(p_bsuid) = '' then
    raise exception 'fn_upsert_wa_contact_bsuid: bsuid obrigatorio';
  end if;

  select id into v_id
    from public.contacts
   where organization_id = p_org and wa_bsuid = p_bsuid and is_merged_into is null
   limit 1;
  if v_id is not null then
    if p_phone is not null then
      update public.contacts c
         set phone_number = p_phone, updated_at = now()
       where c.id = v_id
         and c.phone_number is null
         and not exists (
           select 1 from public.contacts o
            where o.organization_id = p_org and o.is_merged_into is null and o.id <> v_id
              and o.phone_number = any (public.fn_telefone_variantes(p_phone))
         );
    end if;
    return v_id;
  end if;

  if p_phone is not null then
    select id into v_por_telefone
      from public.contacts
     where organization_id = p_org and is_merged_into is null
       and phone_number = any (public.fn_telefone_variantes(p_phone))
     order by (phone_number = p_phone) desc, created_at asc
     limit 1;
    if v_por_telefone is not null then
      update public.contacts
         set source_metadata = coalesce(source_metadata, '{}'::jsonb)
                               || jsonb_build_object('wa_bsuid', p_bsuid),
             updated_at = now()
       where id = v_por_telefone;
      return v_por_telefone;
    end if;
  end if;

  begin
    insert into public.contacts
      (organization_id, phone_number, source, consent, tags, source_metadata, display_name)
    values
      (p_org, p_phone, 'whatsapp', '{}'::jsonb, '{}'::text[],
       jsonb_build_object('wa_bsuid', p_bsuid, 'notify_name', nullif(p_notify, '')),
       nullif(p_notify, ''))
    returning id into v_id;
  exception when unique_violation then
    select id into v_id
      from public.contacts
     where organization_id = p_org and is_merged_into is null
       and (wa_bsuid = p_bsuid or (p_phone is not null and phone_number = p_phone))
     limit 1;
  end;
  return v_id;
end;
$$;

revoke execute on function public.fn_upsert_wa_contact_bsuid(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.fn_upsert_wa_contact_bsuid(uuid, text, text, text) to service_role;

-- Assinatura: o código pode chegar por qualquer conversa EQUIVALENTE (mesma
-- pessoa, mesmo número da clínica) — não só pela conversa para onde o link foi.
create or replace function public.fn_clinica_assinatura_checar_confirmacao(p_token_hash text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v record;
  v_msg uuid;
begin
  select a.id, a.organization_id, a.contrato_id, a.status, a.expira_em, a.conversation_id,
         a.confirmacao_solicitada_em, a.telefone_confirmado_em, s.codigo_confirmacao
    into v
    from public.clinica_contrato_assinatura_segredos s
    join public.clinica_contrato_assinaturas a on a.id = s.assinatura_id
    join public.organization_modules om on om.organization_id = a.organization_id and om.module = 'clinica_pacotes' and om.status = 'active'
   where s.token_hash = p_token_hash
   for update of a;
  if not found or v.status <> 'ativo' or v.expira_em <= now() then
    return jsonb_build_object('confirmado', false, 'motivo', 'link_invalido');
  end if;
  if v.telefone_confirmado_em is not null then
    return jsonb_build_object('confirmado', true);
  end if;
  if v.codigo_confirmacao is null then
    return jsonb_build_object('confirmado', false, 'motivo', 'sem_pedido');
  end if;

  select m.id into v_msg
    from public.messages m
   where m.conversation_id = any (public.fn_conversas_equivalentes(v.conversation_id))
     and m.organization_id = v.organization_id
     and m.direction = 'inbound'
     and m.sent_at >= v.confirmacao_solicitada_em - interval '1 minute'
     and m.body is not null
     and regexp_replace(m.body, '\D', '', 'g') like '%' || v.codigo_confirmacao || '%'
   order by m.sent_at asc
   limit 1;

  if v_msg is null then
    return jsonb_build_object('confirmado', false, 'motivo', 'aguardando');
  end if;

  update public.clinica_contrato_assinaturas
     set telefone_confirmado_em = now(), confirmacao_mensagem_id = v_msg, updated_at = now()
   where id = v.id;
  insert into public.clinica_contrato_eventos (organization_id, contrato_id, tipo, payload)
  values (v.organization_id, v.contrato_id, 'telefone_confirmado', jsonb_build_object('assinatura_id', v.id, 'mensagem_id', v_msg));
  return jsonb_build_object('confirmado', true);
end;
$$;

revoke execute on function public.fn_clinica_assinatura_checar_confirmacao(text) from public, anon, authenticated;
grant execute on function public.fn_clinica_assinatura_checar_confirmacao(text) to service_role;


-- Confirmação de sessão: idem para o SIM/NÃO.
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
       and s.pedido_conversation_id = any (public.fn_conversas_equivalentes(v_msg.conversation_id))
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

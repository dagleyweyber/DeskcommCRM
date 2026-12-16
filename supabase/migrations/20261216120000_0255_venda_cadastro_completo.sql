-- 0255 — Venda da clínica exige o cadastro completo do cliente (contrato completo)
--
-- Pedido do Dagley (2026-12-16): ao vender, o CRM tem de pedir nome completo,
-- CPF, telefone e CEP, para o contrato sair com os dados do cliente completos.
-- CPF e nascimento já eram exigidos (0229). Aqui:
--
--   1. contacts.postal_code — CEP só dígitos (8). Nulo para quem não tem.
--      Dado pessoal: apagado na anonimização (gatilho próprio abaixo, sem
--      tocar na função de anonimização).
--   2. fn_clinica_completar_cadastro_cliente — grava nome completo, CEP e o
--      telefone (só se o contato ainda não tem: o telefone é a identidade do
--      WhatsApp e se troca em Contatos, não na venda). Mesma porta de acesso da
--      venda (fn_clinica_exigir_acesso 'agent').
--
-- Aditiva: coluna nula + função nova + gatilho. Nada é apagado.

alter table public.contacts
  add column if not exists postal_code text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'contacts_postal_code_formato' and conrelid = 'public.contacts'::regclass
  ) then
    alter table public.contacts
      add constraint contacts_postal_code_formato check (postal_code is null or postal_code ~ '^[0-9]{8}$');
  end if;
end $$;

comment on column public.contacts.postal_code is
  'CEP do cliente, só dígitos (8). Pedido na venda da clínica; vai para o contrato ({{cliente.cep}}). Migration 0255.';

-- ---------------------------------------------------------------------------
-- Anonimização apaga o CEP (LGPD) — BEFORE UPDATE, junto da mesma escrita
-- ---------------------------------------------------------------------------
create or replace function public.fn_contacts_anonimizado_limpa_cep()
returns trigger
language plpgsql
set search_path to 'public'
as $$
begin
  new.postal_code := null;
  return new;
end;
$$;

revoke all on function public.fn_contacts_anonimizado_limpa_cep() from public;
revoke execute on function public.fn_contacts_anonimizado_limpa_cep() from anon, authenticated;

drop trigger if exists trg_contacts_anonimizado_limpa_cep on public.contacts;
create trigger trg_contacts_anonimizado_limpa_cep
  before update of is_anonymized on public.contacts
  for each row
  when (new.is_anonymized = true and coalesce(old.is_anonymized, false) = false)
  execute function public.fn_contacts_anonimizado_limpa_cep();

-- ---------------------------------------------------------------------------
-- Completar o cadastro do cliente na venda
-- ---------------------------------------------------------------------------
-- p_dados: { nome, cep, telefone? }. Devolve { nome, cep, telefone }.
create or replace function public.fn_clinica_completar_cadastro_cliente(p_org uuid, p_contato uuid, p_dados jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_contato record;
  v_nome text := regexp_replace(btrim(coalesce(p_dados ->> 'nome', '')), '\s+', ' ', 'g');
  v_cep text := regexp_replace(coalesce(p_dados ->> 'cep', ''), '[^0-9]', '', 'g');
  v_tel text := nullif(btrim(coalesce(p_dados ->> 'telefone', '')), '');
  v_tel_final text;
begin
  perform public.fn_clinica_exigir_acesso(p_org, 'agent');

  select id, phone_number, is_anonymized, is_merged_into
    into v_contato
    from public.contacts
   where id = p_contato and organization_id = p_org
   for update;
  if not found or v_contato.is_anonymized or v_contato.is_merged_into is not null then
    raise exception 'clinica_venda_contato_invalido' using errcode = 'P0002';
  end if;

  -- Nome completo: ao menos nome e sobrenome.
  if char_length(v_nome) not between 5 and 200 or v_nome !~ '^\S+( \S+)+$' then
    raise exception 'clinica_cliente_nome_incompleto' using errcode = '23514';
  end if;
  if v_cep !~ '^[0-9]{8}$' or v_cep = '00000000' then
    raise exception 'clinica_cliente_cep_invalido' using errcode = '23514';
  end if;

  -- Telefone: só preenche quem não tem (formato do CRM: +DDI...).
  v_tel_final := v_contato.phone_number;
  if v_tel_final is null then
    if v_tel is null or v_tel !~ '^\+[0-9]{10,15}$' then
      raise exception 'clinica_cliente_telefone_invalido' using errcode = '23514';
    end if;
    v_tel_final := v_tel;
  end if;

  begin
    update public.contacts
       set name = v_nome,
           postal_code = v_cep,
           phone_number = v_tel_final,
           updated_at = now()
     where id = v_contato.id and organization_id = p_org;
  exception when unique_violation then
    raise exception 'clinica_cliente_telefone_em_uso' using errcode = '23505';
  end;

  return jsonb_build_object('nome', v_nome, 'cep', v_cep, 'telefone', v_tel_final);
end;
$$;

revoke execute on function public.fn_clinica_completar_cadastro_cliente(uuid, uuid, jsonb) from public, anon;
grant execute on function public.fn_clinica_completar_cadastro_cliente(uuid, uuid, jsonb) to authenticated;

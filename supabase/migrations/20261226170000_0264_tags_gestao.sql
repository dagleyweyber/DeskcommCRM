-- ============================================================================
-- 0264 — Tela de Tags: ver todas as tags em uso, renomear, juntar e apagar
--
-- ## Por quê
--
-- Tag nasce digitada em vários lugares (Inbox, card do funil, ação em massa,
-- importação, Brevo, automação) e não havia lugar nenhum para VER quais existem
-- nem consertar grafia: "AGENDA CLARA" e "agenda clara" viram duas tags, e o
-- filtro / o público de campanha passa a mentir.
--
-- ## Por que funções no banco, e não tabela nova de tags
--
-- `tags text[]` em contacts / crm_leads / conversations é lido por filtro do
-- funil, público de campanha, automações, follow-up, MCP e Brevo (ver
-- lib/tags/estruturadas.ts). Uma tabela de tags obrigaria todos a aprender um
-- segundo lugar. A tela só precisa de duas operações sobre o que já existe:
--
--   fn_tags_em_uso(org)            — cada tag e em quantos contatos/negócios/
--                                    conversas ela está.
--   fn_tags_substituir(org, de, para, lote)
--                                  — troca `de` por `para` (renomear; se `para`
--                                    já existe, é juntar) ou tira `de` (para =
--                                    null, apagar). Faz no máximo `lote` linhas
--                                    por tabela e devolve quantas mudou: quem
--                                    chama repete até voltar tudo zero. Lote
--                                    pequeno = trava curta (a Parnamirim tem tag
--                                    em 10 mil contatos) e cabe no tempo da rota.
--
-- Trocar tag NÃO emite `lead.tag_added`/`contact.tag_added` de propósito: é
-- arrumação, não tag nova — não pode disparar automação nem follow-up.
-- (Conferido: nenhum trigger de contacts/crm_leads/conversations olha `tags`.)
--
-- A lista da Brevo (`email_marketing_listas.tag`) acompanha a renomeação; senão a
-- próxima sincronização recriaria a tag antiga.
--
-- Só o service role executa (as rotas conferem o papel antes).
-- ============================================================================

-- Troca dentro de um array, sem repetir e mantendo a ordem da primeira aparição.
create or replace function public.fn_tags_trocar(p_tags text[], p_de text, p_para text)
returns text[]
language sql
immutable
set search_path = public
as $$
  select coalesce(array_agg(s.t order by s.primeira), '{}'::text[])
    from (
      select u.t, min(u.ord) as primeira
        from unnest(
               case when p_para is null then array_remove(p_tags, p_de)
                    else array_replace(p_tags, p_de, p_para) end
             ) with ordinality as u(t, ord)
       where u.t is not null
       group by u.t
    ) s;
$$;

create or replace function public.fn_tags_em_uso(p_org uuid)
returns table (tag text, contatos int, negocios int, conversas int)
language sql
stable
security definer
set search_path = public
as $$
  with todas as (
    select x as tag, 1 as c, 0 as n, 0 as v
      from public.contacts ct, unnest(ct.tags) as x
     where ct.organization_id = p_org and cardinality(ct.tags) > 0
    union all
    select x, 0, 1, 0
      from public.crm_leads l, unnest(l.tags) as x
     where l.organization_id = p_org and cardinality(l.tags) > 0
    union all
    select x, 0, 0, 1
      from public.conversations cv, unnest(cv.tags) as x
     where cv.organization_id = p_org and cardinality(cv.tags) > 0
  )
  select tag, sum(c)::int, sum(n)::int, sum(v)::int
    from todas
   where tag is not null
   group by tag
   order by tag;
$$;

create or replace function public.fn_tags_substituir(
  p_org uuid,
  p_de text,
  p_para text,
  p_lote int default 1000
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_lote int := least(greatest(coalesce(p_lote, 1000), 1), 5000);
  v_contatos int;
  v_negocios int;
  v_conversas int;
begin
  if p_org is null or p_de is null or btrim(p_de) = '' then
    raise exception 'tag de origem obrigatória' using errcode = '22023';
  end if;
  if p_para is not null and (btrim(p_para) = '' or p_para = p_de or char_length(p_para) > 80) then
    raise exception 'tag de destino inválida' using errcode = '22023';
  end if;

  update public.contacts c
     set tags = public.fn_tags_trocar(c.tags, p_de, p_para)
   where c.id in (
     select id from public.contacts
      where organization_id = p_org and tags @> array[p_de]
      limit v_lote);
  get diagnostics v_contatos = row_count;

  update public.crm_leads l
     set tags = public.fn_tags_trocar(l.tags, p_de, p_para)
   where l.id in (
     select id from public.crm_leads
      where organization_id = p_org and tags @> array[p_de]
      limit v_lote);
  get diagnostics v_negocios = row_count;

  update public.conversations cv
     set tags = public.fn_tags_trocar(cv.tags, p_de, p_para)
   where cv.id in (
     select id from public.conversations
      where organization_id = p_org and tags @> array[p_de]
      limit v_lote);
  get diagnostics v_conversas = row_count;

  if p_para is not null and char_length(p_para) <= 60 then
    update public.email_marketing_listas
       set tag = p_para
     where organization_id = p_org and tag = p_de;
  end if;

  return jsonb_build_object('contatos', v_contatos, 'negocios', v_negocios, 'conversas', v_conversas);
end;
$$;

revoke execute on function public.fn_tags_trocar(text[], text, text) from public, anon, authenticated;
revoke execute on function public.fn_tags_em_uso(uuid) from public, anon, authenticated;
revoke execute on function public.fn_tags_substituir(uuid, text, text, int) from public, anon, authenticated;
grant  execute on function public.fn_tags_trocar(text[], text, text) to service_role;
grant  execute on function public.fn_tags_em_uso(uuid) to service_role;
grant  execute on function public.fn_tags_substituir(uuid, text, text, int) to service_role;

notify pgrst, 'reload schema';

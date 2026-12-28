-- ============================================================================
-- 0268 — Resgate: a clínica escolhe a categoria de cada mensagem na Meta
--
-- ## Por quê
--
-- Todo modelo do Resgate era pedido como marketing. A categoria muda o preço e a
-- regra de entrega, e a decisão é da clínica: `categoria` guarda o que ela pediu.
-- O que a Meta DECIDIU continua em `meta_templates.category`; quando diverge para
-- pior, o despachante pausa em vez de cobrar mais caro sem avisar.
--
-- ## {data} e {hora} da avaliação
--
-- Aviso sobre um horário precisa dizer qual horário. Quem está em "avaliacao" só
-- pela etapa do funil não tem horário na agenda: se o texto usa a data, a pessoa
-- não entra na fila (melhor não mandar do que mandar com a data errada).
-- ============================================================================

alter table public.resgate_mensagens add column if not exists categoria text not null default 'UTILITY';
alter table public.resgate_mensagens drop constraint if exists resgate_mensagens_categoria_check;
alter table public.resgate_mensagens add constraint resgate_mensagens_categoria_check
  check (categoria in ('UTILITY', 'MARKETING'));

-- `custo_mensagem_centavos` segue sendo o preço de marketing.
alter table public.resgate_config add column if not exists custo_utilidade_centavos numeric(8,2);
alter table public.resgate_config drop constraint if exists resgate_config_custo_utilidade_check;
alter table public.resgate_config add constraint resgate_config_custo_utilidade_check
  check (custo_utilidade_centavos is null or custo_utilidade_centavos >= 0);

create or replace function public.fn_resgate_elegiveis(p_org uuid)
returns table (contact_id uuid, caso text, referencia timestamptz, entra_em timestamptz)
language sql
stable
set search_path = public
as $$
  select k.contact_id, k.grupo, k.referencia, k.referencia + make_interval(days => coalesce(m.espera_dias, 1))
    from public.fn_resgate_classificar(p_org) k
    join public.resgate_config cfg on cfg.organization_id = p_org
    join public.contacts c on c.id = k.contact_id and c.organization_id = p_org and c.phone_number is not null
    left join public.resgate_mensagens m on m.organization_id = p_org and m.caso = k.grupo and m.passo = 1
   where k.grupo in ('avaliacao', 'parou', 'nunca')
     and k.referencia + make_interval(days => coalesce(m.espera_dias, 1)) <= now()
     and exists (select 1 from public.conversations v
                  where v.organization_id = p_org and v.contact_id = k.contact_id
                    and v.channel_session_id = cfg.channel_session_id and not v.is_group)
     and (k.grupo <> 'avaliacao'
          or not exists (select 1 from public.resgate_mensagens t
                          where t.organization_id = p_org and t.caso = 'avaliacao' and t.texto ~ '\{(data|hora)\}')
          or exists (select 1 from public.calendar_appointments a
                      where a.organization_id = p_org and a.contact_id = k.contact_id
                        and a.starts_at = k.referencia and a.status in ('cancelled', 'no_show')));
$$;

revoke execute on function public.fn_resgate_elegiveis(uuid) from public, anon, authenticated;
grant  execute on function public.fn_resgate_elegiveis(uuid) to service_role;

notify pgrst, 'reload schema';

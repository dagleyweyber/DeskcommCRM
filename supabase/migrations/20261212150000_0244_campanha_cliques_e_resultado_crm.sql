-- 0244 — cliques nos botões de resposta e resultado do CRM no painel da campanha.
--
-- Dois pedidos do dono do produto, a partir do painel da campanha "Um Presente." (RevitaFio
-- Mossoró, 2026-12-11): "Cliques no botão" aparecia como "—" mesmo com gente tocando no botão
-- (inclusive o próprio dono, no teste).
--
-- 1. CLIQUES NO BOTÃO. O painel só lia `whatsapp_campaign_links.cliques`, que conta o clique
--    no LINK do CRM (`/l/<código>`, migration 0216). O modelo desta campanha tem botões de
--    RESPOSTA RÁPIDA ("Quero meu presente" / "Não tenho interesse"): ali não há link, o toque
--    chega como mensagem recebida `type = 'button'` com o texto do botão em `body`. Esse toque
--    nunca era contado. Agora conta PESSOAS (cada uma uma vez), até 72 h depois do envio — a
--    mesma régua de "Responderam" —, e guarda quantas tocaram em cada botão.
--
-- 2. RESULTADO DO CRM. Três números do lado do CRM, não da Meta, SEM limite de tempo (entram
--    no painel no instante em que o registro acontece no CRM):
--      - agendamentos realizados: atendimento da agenda com status `completed`, marcado DEPOIS
--        do envio (criado e com data a partir do envio) para quem recebeu a campanha;
--      - vendas: negócio `won` de quem recebeu, fechado DEPOIS do envio;
--      - valor vendido: soma do valor desses negócios.
--    Quem já tinha atendimento ou fechou antes de receber não entra: a campanha não causou isso.
--
-- Função separada da `fn_resultado_da_campanha` (0218): aquela roda a cada rodada do despachante
-- (freio de saídas) e não pode ficar mais pesada por causa de números que só o painel usa.
-- Só `service_role` (a rota do painel usa o cliente admin). plpgsql: no baseline a função fica
-- antes das tabelas. Idempotente.

create or replace function public.fn_resultado_complementar_da_campanha(
  p_org uuid,
  p_campaign uuid
)
returns jsonb
language plpgsql
stable
set search_path = public
as $$
declare
  v_resultado jsonb;
begin
  with dest as (
    -- Um registro por contato (o primeiro envio aceito) e a conversa em que o modelo saiu.
    select distinct on (r.contact_id)
           r.contact_id,
           r.sent_at as enviado_em,
           m.conversation_id
      from public.whatsapp_campaign_recipients r
      left join public.messages m
        on m.organization_id = r.organization_id
       and m.external_id = r.external_id
     where r.campaign_id = p_campaign
       and r.organization_id = p_org
       and r.status = 'sent'
       and r.contact_id is not null
     order by r.contact_id, r.sent_at
  ),
  toques as (
    -- Toque em botão de resposta rápida = mensagem recebida do tipo `button`.
    select d.contact_id,
           coalesce(nullif(btrim(i.body), ''), '(botão sem texto)') as botao
      from dest d
      join public.messages i
        on i.conversation_id = d.conversation_id
       and i.organization_id = p_org
       and i.direction = 'inbound'
       and i.type = 'button'
       and i.sent_at >= d.enviado_em
       and i.sent_at < d.enviado_em + interval '72 hours'
  ),
  por_botao as (
    select botao, count(distinct contact_id) as pessoas
      from toques
     group by botao
  ),
  agendamentos as (
    select count(*) as total
      from dest d
      join public.calendar_appointments a
        on a.organization_id = p_org
       and a.contact_id = d.contact_id
       and a.status = 'completed'
       and a.created_at >= d.enviado_em
       and a.starts_at >= d.enviado_em
  ),
  vendas as (
    select count(*) as total,
           coalesce(sum(l.value_cents), 0) as valor_cents
      from dest d
      join public.crm_leads l
        on l.organization_id = p_org
       and l.contact_id = d.contact_id
       and l.status = 'won'
       and l.closed_at >= d.enviado_em
  )
  select jsonb_build_object(
           'cliques_botao', (select count(distinct contact_id) from toques),
           'cliques_por_botao', coalesce(
             (select jsonb_object_agg(botao, pessoas) from por_botao), '{}'::jsonb),
           'agendamentos_realizados', (select total from agendamentos),
           'vendas', (select total from vendas),
           'valor_vendido_cents', (select valor_cents from vendas)
         )
    into v_resultado;
  return v_resultado;
end;
$$;

revoke execute on function public.fn_resultado_complementar_da_campanha(uuid, uuid) from public, anon;
revoke execute on function public.fn_resultado_complementar_da_campanha(uuid, uuid) from authenticated;
grant execute on function public.fn_resultado_complementar_da_campanha(uuid, uuid) to service_role;

notify pgrst, 'reload schema';

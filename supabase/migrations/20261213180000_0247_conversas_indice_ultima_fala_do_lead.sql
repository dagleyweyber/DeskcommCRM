-- 0247 — índice para o gatilho de silêncio do follow-up.
--
-- A varredura "lead sumiu" (lib/followup/silence-sweep.ts) passou a filtrar no banco a
-- FAIXA em que a última fala do lead caiu (last_inbound_at entre o teto e o corte). Sem
-- índice isso lê a tabela toda de conversas a cada minuto — o mesmo padrão que já
-- esgotou o Disk IO (ver 0225). Índice parcial: conversa que nunca recebeu inbound não
-- entra em nenhuma faixa.
create index if not exists idx_conversations_org_last_inbound
  on public.conversations (organization_id, last_inbound_at)
  where last_inbound_at is not null;

notify pgrst, 'reload schema';

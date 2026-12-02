-- 0226 — índice na FK webhook_events_log.channel_session_id.
--
-- 2026-12-02: excluir uma conexão de WhatsApp SEM histórico falhava na tela. A
-- exclusão é um DELETE em `channel_sessions`; `webhook_events_log.channel_session_id`
-- referencia a linha com ON DELETE SET NULL, então o Postgres precisa, antes de
-- apagar, rodar `update webhook_events_log set channel_session_id = null where
-- channel_session_id = $1`. A coluna NÃO tinha índice: o filtro varria a tabela
-- inteira (751 mil linhas, 4,1 GB em produção) e estourava o statement_timeout.
-- Conexões COM conversas só são arquivadas (UPDATE, sem esse custo), por isso o
-- defeito só aparecia nas conexões novas/vazias — exatamente as que o operador
-- quer excluir depois de uma tentativa de pareamento que não deu certo.
--
-- Cada tentativa que estoura ainda gasta leitura de disco à toa (a mesma classe
-- de problema da 0225: Disk IO budget do Supabase).
--
-- Índice PARCIAL: a consulta da FK é sempre por igualdade com um id, então linhas
-- com a coluna nula (que a própria FK produz) nunca precisam ser achadas.
--
-- Sem CONCURRENTLY porque o runner envolve a migration numa transação (doutrina).
-- Em banco grande segura escrita na tabela enquanto o índice é construído — rodar
-- fora do horário de pico. Idempotente: `if not exists`.

create index if not exists idx_webhook_events_log_channel_session
  on public.webhook_events_log (channel_session_id)
  where channel_session_id is not null;

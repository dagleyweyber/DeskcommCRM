-- 0278 — Financeiro: lançamento pago deixa de falhar.
--
-- O trigger `trg_fin_lancamento_pago` (0268) grava 'fin_lancamento.pago' no
-- event_log SEM organization_id — coluna NOT NULL. Resultado: todo INSERT/UPDATE
-- que deixa um lançamento como 'pago' falha (criar como Pago, Pagar, estornar,
-- transferir, importar histórico pago). Em produção desde a 0268; só não
-- apareceu porque até 2026-12-30 nenhum lançamento tinha ficado pago.
--
-- O evento não tem consumidor: mesmo corrigido, ficaria em 'pending' para
-- sempre (o dreno só lê tipos com handler e a retenção só apaga done/dead) e
-- viraria enxurrada no dia em que alguém o consumisse. Removido; quando houver
-- consumidor (agente financeiro, F6), volta com organization_id e entity_id.
--
-- Independente de imagem: pode rodar já. ⚠️ Tem DROP: rodar no SQL Editor.

drop trigger if exists trg_fin_lancamento_pago on public.fin_lancamentos;
drop function if exists public.fn_fin_lancamento_emite_pago();

-- Conferência: deve voltar zero linhas.
select tgname from pg_trigger
 where tgrelid = 'public.fin_lancamentos'::regclass and not tgisinternal;

/**
 * Centralised handler registration for the event_log dispatcher.
 *
 * Imported by the cron drain route (and the workers entry point) so a single
 * call wires every consumer. Keep it lightweight — no DB calls at import time.
 */

import { aiResponseHandler } from "@/workers/ai-response-worker.handler";
import { aiSentimentHandler } from "@/workers/ai-sentiment-worker.handler";
import { aiHandoffFromSentimentHandler } from "@/workers/ai-handoff-from-sentiment.handler";
import { ragIndexerHandler } from "@/workers/rag-indexer.handler";
import { lgpdExportHandler } from "@/workers/lgpd-export-worker.handler";
import { lgpdRedactHandler } from "@/workers/lgpd-redact-worker.handler";
import { automationRulesHandler } from "@/lib/automation/engine.handler";
import { metaCapiPurchaseHandler } from "@/lib/meta-ads/won-handler";
import { metaAdsHierarchyHandler } from "@/lib/meta-ads/hierarchy-handler";
import { metaCapiStageHandler } from "@/lib/meta-ads/schedule-handler";
import { clienteExistenteWonHandler } from "@/lib/leads/cliente-existente-won-handler";
import { clinicaVendaLeadGanhoHandler } from "@/lib/clinica/vendas/server";
import { clinicaSessaoAgendaHandler, clinicaSessaoRespostaHandler } from "@/lib/clinica/pacotes/server";
import {
  estoqueSessaoInsumosHandler,
  estoqueTransferenciaEmailHandler,
  estoqueVendaBaixaHandler,
} from "@/lib/clinica/estoque/server";
import { financeiroSangriaHandler, financeiroVendaHandler } from "@/lib/financeiro/integracoes.handler";
import { followupReactivityHandler } from "@/lib/followup/reactivity.handler";
import { followupGatilhoEtapaHandler } from "@/lib/followup/gatilho-etapa.handler";
import { followupGatilhoCasoHandler } from "@/lib/followup/gatilho-caso.handler";
import { mediaPersistHandler } from "@/workers/media-persist-worker.handler";
import { mediaDeriveHandler } from "@/workers/media-derive-worker.handler";
import { registerHandler } from "@/lib/event-log/dispatcher";

let _registered = false;

export function ensureHandlersRegistered(): void {
  if (_registered) return;
  registerHandler(aiResponseHandler);
  registerHandler(aiSentimentHandler);
  registerHandler(aiHandoffFromSentimentHandler);
  registerHandler(ragIndexerHandler);
  registerHandler(lgpdExportHandler);
  registerHandler(lgpdRedactHandler);
  registerHandler(automationRulesHandler);
  registerHandler(metaCapiPurchaseHandler);
  registerHandler(metaAdsHierarchyHandler);
  registerHandler(metaCapiStageHandler);
  registerHandler(clienteExistenteWonHandler);
  registerHandler(clinicaVendaLeadGanhoHandler);
  registerHandler(clinicaSessaoRespostaHandler);
  registerHandler(clinicaSessaoAgendaHandler);
  registerHandler(estoqueVendaBaixaHandler);
  registerHandler(estoqueSessaoInsumosHandler);
  registerHandler(estoqueTransferenciaEmailHandler);
  registerHandler(financeiroVendaHandler);
  registerHandler(financeiroSangriaHandler);
  registerHandler(followupReactivityHandler);
  registerHandler(followupGatilhoEtapaHandler);
  registerHandler(followupGatilhoCasoHandler);
  registerHandler(mediaPersistHandler);
  registerHandler(mediaDeriveHandler);
  _registered = true;
}

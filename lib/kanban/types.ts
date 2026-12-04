import type { Lead } from "@/lib/types/leads";

export interface PipelineVocabulary {
  lead?: string;
  deal?: string;
  won?: string;
  lost?: string;
}

export interface Pipeline {
  id: string;
  organization_id: string;
  name: string;
  slug: string;
  description: string | null;
  is_default: boolean;
  is_archived: boolean;
  position: number;
  vocabulary: PipelineVocabulary;
  settings: Record<string, unknown>;
}

export interface Stage {
  id: string;
  organization_id: string;
  pipeline_id: string;
  name: string;
  slug: string;
  position: number;
  color: string | null;
  is_won: boolean;
  is_lost: boolean;
  is_archived: boolean;
  expected_duration_hours: number | null;
}

export interface BoardData {
  pipeline: Pipeline;
  stages: Stage[];
  leads: Lead[];
}

/**
 * Resposta de `GET /api/v1/pipelines/[id]/board?leads=a,b` — só os leads pedidos,
 * já enriquecidos como no board inteiro. `ausentes` são os ids pedidos que não
 * valem mais neste board (arquivado, cliente existente, movido de pipeline,
 * apagado): a aba os tira da tela.
 */
export interface BoardDelta {
  leads: Lead[];
  ausentes: string[];
}

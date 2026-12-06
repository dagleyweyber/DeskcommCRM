import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * O cron do radar de risco processa TODAS as organizações ativas.
 *
 * Achado em 2026-12-06: a lista saía de `crm_leads where status = 'open'` sem
 * paginar; o PostgREST corta em 1000 linhas e, com 9.241 leads abertos em 14
 * clínicas, só ~3 eram processadas por passada. Aqui o "banco" devolve as orgs
 * em páginas de 1000, como o PostgREST, e a rota tem de chegar à última.
 */

vi.mock("@/lib/env", () => ({ env: { INTERNAL_CRON_SECRET: "segredo", INTERNAL_SECRET: undefined } }));

const observa = vi.fn(async () => ({
  avaliados: 0,
  travessias: 0,
  esfriaram: 0,
  reativaram: 0,
  silenciosas: 0,
  falhasDeAtividade: 0,
  propostas: 0,
}));
vi.mock("@/lib/leads/risk-worker", () => ({ observaTravessias: (...a: unknown[]) => observa(...(a as [])) }));
vi.mock("@/lib/leads/reactivation", () => ({ venceReativacoes: vi.fn(async () => ({ vencidas: 0, falhasDeAtividade: 0 })) }));

const TOTAL = 1001;
const ORGS = Array.from({ length: TOTAL }, (_, i) => ({ id: `org-${String(i).padStart(4, "0")}` }));
const consultas: string[] = [];
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (tabela: string) => {
      consultas.push(tabela);
      const q = {
        select: () => q,
        eq: () => q,
        order: () => q,
        range: async (de: number, ate: number) => ({ data: ORGS.slice(de, Math.min(ate, de + 999) + 1), error: null }),
      };
      return q;
    },
  }),
}));

import { GET } from "@/app/api/v1/cron/risk-watcher/route";

beforeEach(() => {
  observa.mockClear();
  consultas.length = 0;
});

describe("risk-watcher", () => {
  it("⭐ processa todas as orgs ativas, mesmo acima de 1000 (paginado)", async () => {
    const res = await GET(new NextRequest("http://t/api/v1/cron/risk-watcher", { headers: { authorization: "Bearer segredo" } }));
    expect(res.status).toBe(200);
    expect(observa).toHaveBeenCalledTimes(TOTAL);
    expect(consultas.every((t) => t === "organizations")).toBe(true);
  });

  it("sem o segredo: 403 e nada roda", async () => {
    const res = await GET(new NextRequest("http://t/api/v1/cron/risk-watcher"));
    expect(res.status).toBe(403);
    expect(observa).not.toHaveBeenCalled();
  });
});

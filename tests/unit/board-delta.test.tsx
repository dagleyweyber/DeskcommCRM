import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { MAX_LEADS_NO_DELTA, aplicarDelta } from "@/lib/kanban/aplicar-delta";
import type { BoardData } from "@/lib/kanban/types";
import type { Lead } from "@/lib/types/leads";

/**
 * Camada 2 da queda de 2026-12-03: evento do Realtime vira busca de UM lead,
 * não recarga dos 1000+.
 *
 * Duas metades: a regra pura de encaixe (`aplicarDelta`) e o encanamento do hook
 * — o evento com id pede `?leads=<id>`; o evento sem id (a reassinatura do
 * canal, quando eventos podem ter se perdido) recarrega tudo; mudança demais de
 * uma vez recarrega tudo; e a Agenda chega pelo contato.
 */

const PIPE = "11111111-1111-4111-8111-111111111111";
const uuid = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;

function lead(i: number, extra: Partial<Lead> = {}): Lead {
  return {
    id: uuid(i),
    contact_id: uuid(5000 + i),
    stage_id: "s1",
    position_in_stage: i,
    updated_at: "2026-12-04T10:00:00Z",
    title: `Lead ${i}`,
    ...extra,
  } as unknown as Lead;
}

function board(leads: Lead[]): BoardData {
  return { pipeline: { id: PIPE } as BoardData["pipeline"], stages: [], leads };
}

describe("aplicarDelta — encaixe de poucos leads no board", () => {
  it("substitui o lead de mesmo id e mantém os outros", () => {
    const b = board([lead(1), lead(2), lead(3)]);
    const r = aplicarDelta(b, { leads: [lead(2, { title: "novo" } as Partial<Lead>)], ausentes: [] });
    expect(r.leads.map((l) => l.id)).toEqual([uuid(1), uuid(2), uuid(3)]);
    expect((r.leads[1] as unknown as { title: string }).title).toBe("novo");
  });

  it("lead novo entra na posição certa (position_in_stage)", () => {
    const b = board([lead(1), lead(3)]);
    const r = aplicarDelta(b, { leads: [lead(2)], ausentes: [] });
    expect(r.leads.map((l) => l.id)).toEqual([uuid(1), uuid(2), uuid(3)]);
  });

  it("lead que mudou de posição é reordenado", () => {
    const b = board([lead(1), lead(2), lead(3)]);
    const r = aplicarDelta(b, { leads: [lead(1, { position_in_stage: 10 })], ausentes: [] });
    expect(r.leads.map((l) => l.id)).toEqual([uuid(2), uuid(3), uuid(1)]);
  });

  it("ausente sai da tela (arquivado, cliente existente, movido, apagado)", () => {
    const b = board([lead(1), lead(2)]);
    const r = aplicarDelta(b, { leads: [], ausentes: [uuid(1)] });
    expect(r.leads.map((l) => l.id)).toEqual([uuid(2)]);
  });

  it("não volta no tempo: delta mais velho que a tela é ignorado", () => {
    const b = board([lead(1, { updated_at: "2026-12-04T10:05:00Z", title: "atual" } as Partial<Lead>)]);
    const r = aplicarDelta(b, {
      leads: [lead(1, { updated_at: "2026-12-04T10:01:00Z", title: "velho" } as Partial<Lead>)],
      ausentes: [],
    });
    expect((r.leads[0] as unknown as { title: string }).title).toBe("atual");
  });

  it("mesmo updated_at: o delta vence (score/conversa mudam sem tocar o lead)", () => {
    const b = board([lead(1, { title: "antes" } as Partial<Lead>)]);
    const r = aplicarDelta(b, { leads: [lead(1, { title: "depois" } as Partial<Lead>)], ausentes: [] });
    expect((r.leads[0] as unknown as { title: string }).title).toBe("depois");
  });

  it("delta vazio devolve o MESMO objeto (sem re-render à toa)", () => {
    const b = board([lead(1)]);
    expect(aplicarDelta(b, { leads: [], ausentes: [] })).toBe(b);
  });
});

// ── O hook ──────────────────────────────────────────────────────────────────

type Handler = (payload: unknown) => void;
const handlers = new Map<string, Handler>();
vi.mock("@/hooks/realtime/useRealtimeChannel", () => ({
  useRealtimeChannel: (opts: { name: string; onChange: Handler }) => {
    handlers.set(opts.name.startsWith("kanban-agenda") ? "agenda" : "leads", opts.onChange);
    return { status: "SUBSCRIBED", ultimaEntrega: null };
  },
}));
vi.mock("@/hooks/realtime/useRefetchDeSeguranca", () => ({ useRefetchDeSeguranca: () => null }));
vi.mock("@/hooks/auth/AuthProvider", () => ({ useActiveOrg: () => ({ orgId: "org-1" }) }));
vi.mock("@/lib/kanban/local-echo", () => ({ ehEcoLocal: () => false }));

const BOARD_INICIAL = board([lead(1), lead(2), lead(3)]);
const getSpy = vi.fn(async (url: string) => {
  if (url.includes("?leads=")) {
    const ids = decodeURIComponent(url.split("?leads=")[1] ?? "").split(",");
    return { data: { leads: ids.map((id) => ({ ...lead(2), id, title: "do delta" })), ausentes: [] } };
  }
  return { data: BOARD_INICIAL };
});
vi.mock("@/lib/api/client", () => ({ apiClient: { get: (url: string) => getSpy(url) } }));

import { useBoard } from "@/hooks/kanban/useBoard";

async function montar() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  const r = renderHook(() => useBoard(PIPE), { wrapper });
  await waitFor(() => expect(r.result.current.data?.leads.length).toBe(3));
  getSpy.mockClear();
  return r;
}

const urls = () => getSpy.mock.calls.map((c) => c[0]);
const completas = () => urls().filter((u) => !u.includes("?leads="));
const deltas = () => urls().filter((u) => u.includes("?leads="));

describe("useBoard — evento vira delta, não recarga dos 1000+", () => {
  beforeEach(() => {
    handlers.clear();
    getSpy.mockClear();
  });

  it("⭐ evento com id pede SÓ aquele lead e o encaixa no board", async () => {
    const r = await montar();
    act(() => handlers.get("leads")!({ eventType: "UPDATE", new: { id: uuid(2) } }));
    await waitFor(() => expect(deltas()).toHaveLength(1));
    expect(deltas()[0]).toContain(`?leads=${uuid(2)}`);
    expect(completas()).toHaveLength(0);
    await waitFor(() =>
      expect((r.result.current.data?.leads[1] as unknown as { title: string }).title).toBe("do delta"),
    );
  });

  it("reassinatura do canal (sem id): recarga completa — eventos podem ter se perdido", async () => {
    await montar();
    act(() => handlers.get("leads")!({ tipo: "reassinado" }));
    await waitFor(() => expect(completas().length).toBeGreaterThan(0));
    expect(deltas()).toHaveLength(0);
  });

  it(`mais de ${MAX_LEADS_NO_DELTA} leads na mesma janela: recarga completa, não N deltas`, async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await montar();
      // O primeiro evento sai na hora (agrupador: leading); os outros acumulam.
      act(() => handlers.get("leads")!({ new: { id: uuid(100) } }));
      act(() => {
        for (let i = 0; i <= MAX_LEADS_NO_DELTA; i++) handlers.get("leads")!({ new: { id: uuid(200 + i) } });
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3_100);
      });
      await waitFor(() => expect(completas().length).toBeGreaterThan(0));
      expect(deltas()).toHaveLength(1); // só o primeiro, antes da rajada
    } finally {
      vi.useRealTimers();
    }
  });

  it("evento da Agenda chega pelo contato e atualiza só os cards dele", async () => {
    await montar();
    act(() => handlers.get("agenda")!({ new: { contact_id: uuid(5003) } }));
    await waitFor(() => expect(deltas()).toHaveLength(1));
    expect(deltas()[0]).toContain(`?leads=${uuid(3)}`);
    expect(completas()).toHaveLength(0);
  });

  it("Agenda de contato sem card neste board: nada a buscar", async () => {
    await montar();
    act(() => handlers.get("agenda")!({ new: { contact_id: uuid(9999) } }));
    await new Promise((r) => setTimeout(r, 50));
    expect(urls()).toHaveLength(0);
  });

  it("delete da Agenda sem contact_id (só a chave no old): recarga completa", async () => {
    await montar();
    act(() => handlers.get("agenda")!({ eventType: "DELETE", old: { id: "x" } }));
    await waitFor(() => expect(completas().length).toBeGreaterThan(0));
  });

  it("delta que falha cai na recarga completa — a tela nunca fica velha", async () => {
    await montar();
    getSpy.mockImplementationOnce(async () => {
      throw new Error("rede caiu");
    });
    act(() => handlers.get("leads")!({ new: { id: uuid(1) } }));
    await waitFor(() => expect(completas().length).toBeGreaterThan(0));
  });
});

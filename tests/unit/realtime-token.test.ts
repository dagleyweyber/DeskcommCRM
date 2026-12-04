import { beforeEach, describe, expect, it, vi } from "vitest";

import { autenticarRealtime, esperaDaTentativa } from "@/hooks/realtime/useRealtimeChannel";
import { MARGEM_MS, __resetTokenRealtime, obterTokenRealtime } from "@/lib/supabase/realtime-token";

/**
 * O token do Realtime vem do SERVIDOR, renova antes de expirar e NUNCA cai para
 * a anon key.
 *
 * O defeito que estes casos guardam (produção, 2026-12-03/04): a fonte padrão do
 * supabase-js lê a sessão do browser, não acha (cookie httpOnly) e devolve a
 * anon key — e o heartbeat do realtime-js a empurrava para todos os canais. 17
 * de 27 assinaturas anônimas; `apply_rls` falhando para o lote inteiro;
 * reassinatura em laço; board recarregando até derrubar o banco.
 */

const T0 = 1_800_000_000_000; // relógio fixo do teste (ms)
const resposta = (token: string | undefined, expiraEmSeg: number | null) => ({
  ok: true,
  status: 200,
  json: async () => ({ data: { access_token: token, expires_at: expiraEmSeg } }),
});

beforeEach(() => {
  __resetTokenRealtime();
  vi.unstubAllGlobals();
});

describe("fonte do token do Realtime", () => {
  it("busca na rota do servidor e guarda enquanto estiver longe de expirar", async () => {
    const fetchSpy = vi.fn().mockResolvedValue(resposta("t-1", T0 / 1000 + 3600));
    vi.stubGlobal("fetch", fetchSpy);
    expect(await obterTokenRealtime(() => T0)).toBe("t-1");
    // O heartbeat chama a cada ~25 s: não pode virar uma requisição por heartbeat.
    expect(await obterTokenRealtime(() => T0 + 25_000)).toBe("t-1");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0]![0]).toBe("/api/v1/auth/realtime-token");
  });

  it("renova ANTES de expirar (dentro da margem)", async () => {
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(resposta("t-velho", T0 / 1000 + 3600))
      .mockResolvedValueOnce(resposta("t-novo", T0 / 1000 + 7200));
    vi.stubGlobal("fetch", fetchSpy);
    await obterTokenRealtime(() => T0);
    const quaseExpirando = T0 + 3600_000 - MARGEM_MS + 1;
    expect(await obterTokenRealtime(() => quaseExpirando)).toBe("t-novo");
  });

  it("N canais ao mesmo tempo = UMA requisição", async () => {
    const fetchSpy = vi.fn().mockResolvedValue(resposta("t-2", T0 / 1000 + 3600));
    vi.stubGlobal("fetch", fetchSpy);
    const r = await Promise.all([1, 2, 3, 4, 5].map(() => obterTokenRealtime(() => T0)));
    expect(new Set(r)).toEqual(new Set(["t-2"]));
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("falha na renovação com token ainda válido: segue com o atual (não rebaixa)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce(resposta("t-3", T0 / 1000 + 3600)).mockResolvedValueOnce({ ok: false, status: 500 }),
    );
    await obterTokenRealtime(() => T0);
    expect(await obterTokenRealtime(() => T0 + 3600_000 - 60_000)).toBe("t-3");
  });

  it("sem token válido LANÇA — nunca devolve anon key nem string vazia", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 401 }));
    await expect(obterTokenRealtime(() => T0)).rejects.toThrow(/401/);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(resposta(undefined, null)));
    await expect(obterTokenRealtime(() => T0)).rejects.toThrow(/sem token/);
  });

  it("401 transitório não condena a aba: a próxima chamada tenta de novo", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce({ ok: false, status: 401 }).mockResolvedValueOnce(resposta("t-4", T0 / 1000 + 3600)),
    );
    await expect(obterTokenRealtime(() => T0)).rejects.toThrow();
    expect(await obterTokenRealtime(() => T0)).toBe("t-4");
  });

  it("sem expires_at, usa o exp do próprio JWT", async () => {
    const exp = T0 / 1000 + 3600;
    const jwt = `x.${btoa(JSON.stringify({ exp })).replace(/=+$/, "")}.y`;
    const fetchSpy = vi.fn().mockResolvedValue(resposta(jwt, null));
    vi.stubGlobal("fetch", fetchSpy);
    await obterTokenRealtime(() => T0);
    await obterTokenRealtime(() => T0 + 30 * 60_000); // meia hora depois: ainda vale
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});

describe("autenticação do canal", () => {
  function clienteFake() {
    const setAuth = vi.fn().mockResolvedValue(undefined);
    return { supabase: { realtime: { setAuth } } as never, setAuth };
  }

  it("com token: aplica pela FONTE configurada (setAuth sem argumento) e libera a assinatura", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(resposta("t-5", T0 / 1000 + 3600)));
    const { supabase, setAuth } = clienteFake();
    expect(await autenticarRealtime(supabase)).toBe(true);
    // Sem argumento de propósito: token manual seria trocado no próximo heartbeat.
    expect(setAuth).toHaveBeenCalledWith();
  });

  it("sem token: NÃO libera a assinatura (anônimo não entrega e derruba o lote dos outros)", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 401 }));
    const { supabase, setAuth } = clienteFake();
    expect(await autenticarRealtime(supabase)).toBe(false);
    expect(setAuth).not.toHaveBeenCalled();
  });
});

describe("recuo entre tentativas", () => {
  it("exponencial, com teto de 30 s e jitter entre metade e o teto", () => {
    expect(esperaDaTentativa(0, () => 0)).toBe(500);
    expect(esperaDaTentativa(0, () => 1)).toBe(1_000);
    expect(esperaDaTentativa(3, () => 1)).toBe(8_000);
    expect(esperaDaTentativa(20, () => 1)).toBe(30_000);
    expect(esperaDaTentativa(20, () => 0)).toBe(15_000);
  });
});

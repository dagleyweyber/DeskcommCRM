import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import { resultadoComplementarDaCampanha, temBotaoDeResposta, totalDeCliques } from "./resultado-complementar";

/** O modelo da campanha "Um Presente." (RevitaFio Mossoró): dois botões de resposta rápida. */
const MODELO_COM_RESPOSTA_RAPIDA = [
  { type: "HEADER", format: "IMAGE" },
  { type: "BODY", text: "Olá, {{1}}!" },
  {
    type: "BUTTONS",
    buttons: [
      { type: "QUICK_REPLY", text: "Quero meu presente" },
      { type: "QUICK_REPLY", text: "Não tenho interesse" },
    ],
  },
];

describe("temBotaoDeResposta", () => {
  it("⭐ reconhece o modelo com botões de resposta rápida (o caso que o painel não via)", () => {
    expect(temBotaoDeResposta(MODELO_COM_RESPOSTA_RAPIDA)).toBe(true);
  });

  it("modelo só com botão de link, sem botão ou com dado estranho não conta", () => {
    expect(temBotaoDeResposta([{ type: "BUTTONS", buttons: [{ type: "URL", text: "Ver", url: "https://x.test" }] }])).toBe(false);
    expect(temBotaoDeResposta([{ type: "BODY", text: "oi" }])).toBe(false);
    expect(temBotaoDeResposta(null)).toBe(false);
    expect(temBotaoDeResposta({ type: "BUTTONS" })).toBe(false);
    expect(temBotaoDeResposta([null, { type: "BUTTONS", buttons: null }])).toBe(false);
  });

  it("aceita a grafia em minúsculas que algumas sincronizações gravam", () => {
    expect(temBotaoDeResposta([{ type: "buttons", buttons: [{ type: "quick_reply", text: "Sim" }] }])).toBe(true);
  });
});

describe("totalDeCliques", () => {
  it("⭐ campanha de botão de resposta: 15 pessoas tocaram, o cartão mostra 15 (antes mostrava —)", () => {
    expect(totalDeCliques({ cliquesNosLinks: null, cliquesNosBotoes: 15, modeloTemBotaoDeResposta: true })).toBe(15);
  });

  it("modelo com botão de resposta e ninguém tocou ainda: 0, não —", () => {
    expect(totalDeCliques({ cliquesNosLinks: null, cliquesNosBotoes: 0, modeloTemBotaoDeResposta: true })).toBe(0);
  });

  it("sem link, sem botão de resposta e sem toque: não há como medir, fica —", () => {
    expect(totalDeCliques({ cliquesNosLinks: null, cliquesNosBotoes: 0, modeloTemBotaoDeResposta: false })).toBeNull();
  });

  it("campanha de link: continua contando o clique no link do CRM", () => {
    expect(totalDeCliques({ cliquesNosLinks: 7, cliquesNosBotoes: 0, modeloTemBotaoDeResposta: false })).toBe(7);
  });

  it("link e botão de resposta no mesmo modelo: soma os dois", () => {
    expect(totalDeCliques({ cliquesNosLinks: 7, cliquesNosBotoes: 3, modeloTemBotaoDeResposta: true })).toBe(10);
  });

  it("toque sem o modelo ter sido encontrado ainda conta (o dado existe)", () => {
    expect(totalDeCliques({ cliquesNosLinks: null, cliquesNosBotoes: 2, modeloTemBotaoDeResposta: false })).toBe(2);
  });
});

describe("resultadoComplementarDaCampanha", () => {
  function bancoQueResponde(resposta: { data: unknown; error: unknown }) {
    const rpc = vi.fn(async (..._a: unknown[]) => resposta);
    return { admin: { rpc } as unknown as SupabaseClient, rpc };
  }

  it("chama a função do banco com a organização e a campanha, e devolve números", async () => {
    const { admin, rpc } = bancoQueResponde({
      data: {
        cliques_botao: 15,
        cliques_por_botao: { "Quero meu presente": 13, "Não tenho interesse": 2 },
        agendamentos_realizados: 1,
        vendas: 2,
        valor_vendido_cents: "175000",
      },
      error: null,
    });
    const r = await resultadoComplementarDaCampanha(admin, "org-1", "camp-1");
    expect(rpc).toHaveBeenCalledWith("fn_resultado_complementar_da_campanha", { p_org: "org-1", p_campaign: "camp-1" });
    expect(r).toEqual({
      cliques_botao: 15,
      cliques_por_botao: { "Quero meu presente": 13, "Não tenho interesse": 2 },
      agendamentos_realizados: 1,
      vendas: 2,
      valor_vendido_cents: 175000,
    });
  });

  it("⭐ erro do banco devolve null — a rota mostra — em vez de zero falso", async () => {
    const { admin } = bancoQueResponde({ data: null, error: { message: "function does not exist" } });
    expect(await resultadoComplementarDaCampanha(admin, "org-1", "camp-1")).toBeNull();
  });
});

/**
 * Agente Financeiro no WhatsApp (F6a) — partes puras: o que entra do webhook,
 * a identidade que vai ao banco, o escopo de unidades e o que vai ao modelo.
 */
import { describe, expect, it } from "vitest";

import { extrairMensagem, IDADE_MAXIMA_MS } from "@/lib/financeiro/agente/entrada";
import { resolverUnidades, TODAS } from "@/lib/financeiro/agente/ferramentas";
import { claimsDoUsuario } from "@/lib/financeiro/agente/identidade";
import { contextoDoTurno, quebrarMensagem } from "@/lib/financeiro/agente/prompt";
import { linkDoCodigo } from "@/lib/financeiro/agente/tipos";
import { hojeEmBrasilia, montarMensagens } from "@/lib/financeiro/agente/turno";
import type { WahaEnvelope } from "@/lib/waha/ingest";

const AGORA = Date.UTC(2026, 11, 31, 15, 0, 0);
const env = (payload: Record<string, unknown>, event = "message"): WahaEnvelope =>
  ({ event, session: "s", payload: { timestamp: AGORA / 1000, from: "5584999990000@c.us", id: "m1", ...payload } }) as WahaEnvelope;

describe("extrairMensagem", () => {
  it("texto de quem mandou vira entrada com chat e id externo", () => {
    expect(extrairMensagem(env({ body: "saldo?" }), AGORA)).toMatchObject({
      chatId: "5584999990000@c.us",
      externalId: "m1",
      texto: "saldo?",
      midiaTipo: null,
    });
  });

  it("ignora o que o próprio número enviou (senão o agente responde a si mesmo)", () => {
    expect(extrairMensagem(env({ body: "oi", fromMe: true }), AGORA)).toBeNull();
  });

  it("ignora mensagem antiga — reconexão da sessão reentrega histórico", () => {
    const velha = AGORA / 1000 - IDADE_MAXIMA_MS / 1000 - 60;
    expect(extrairMensagem(env({ body: "oi", timestamp: velha }), AGORA)).toBeNull();
  });

  it("ignora eventos que não são mensagem e mensagem vazia", () => {
    expect(extrairMensagem(env({ body: "oi" }, "message.ack"), AGORA)).toBeNull();
    expect(extrairMensagem(env({ body: "   " }), AGORA)).toBeNull();
  });

  it("arquivo sem texto ainda entra, marcado como mídia", () => {
    const r = extrairMensagem(env({ hasMedia: true, media: { url: "http://waha/f.jpg", mimetype: "image/jpeg" } }), AGORA);
    expect(r?.texto).toBeNull();
    expect(r?.midiaTipo).toBeTruthy();
  });
});

describe("claimsDoUsuario", () => {
  it("só o necessário para o RLS: sub e papel authenticated", () => {
    const id = "6f1c2a8e-1234-4abc-9def-0123456789ab";
    expect(JSON.parse(claimsDoUsuario(id))).toEqual({ sub: id, role: "authenticated", aud: "authenticated" });
  });

  it("recusa id que não é uuid (nada de texto livre no set_config)", () => {
    expect(() => claimsDoUsuario("x'; drop table y; --")).toThrow();
  });
});

describe("resolverUnidades", () => {
  const unidades = [
    { organization_id: "a", nome: "Natal", papel: "admin" },
    { organization_id: "b", nome: "Mossoró", papel: "manager" },
  ];

  it("'todas' devolve só as unidades da pessoa", () => {
    expect(resolverUnidades({ unidades }, TODAS)).toEqual(unidades);
  });

  it("unidade fora do acesso vira erro, nunca consulta", () => {
    expect(resolverUnidades({ unidades }, "c")).toHaveProperty("erro");
    expect(resolverUnidades({ unidades }, "b")).toEqual([unidades[1]]);
  });
});

describe("prompt", () => {
  it("contexto lista as unidades e diz quando não há padrão", () => {
    const c = contextoDoTurno({
      hoje: "2026-12-31",
      diaDaSemana: "quinta-feira",
      nomeDaPessoa: null,
      unidades: [{ organization_id: "a", nome: "Natal", papel: "admin" }],
      unidadePadrao: null,
    });
    expect(c).toContain("Natal (id: a)");
    expect(c).toContain("Não há unidade padrão");
  });

  it("quebra resposta longa em partes que cabem no WhatsApp, sem perder texto", () => {
    const longo = Array.from({ length: 30 }, (_, i) => `Parágrafo ${i} ` + "x".repeat(200)).join("\n\n");
    const partes = quebrarMensagem(longo, 1000);
    expect(partes.length).toBeGreaterThan(1);
    expect(partes.every((p) => p.length <= 1000)).toBe(true);
    expect(partes.join("\n\n").replace(/\s/g, "")).toBe(longo.replace(/\s/g, ""));
    expect(quebrarMensagem("  ")).toEqual([]);
  });
});

describe("turno", () => {
  it("data de hoje é a de Brasília, não a UTC", () => {
    // 31/12 01:00 UTC ainda é 30/12 em Brasília.
    expect(hojeEmBrasilia(new Date(Date.UTC(2026, 11, 31, 1, 0)))).toEqual({ hoje: "2026-12-30", diaDaSemana: "quarta-feira" });
  });

  it("histórico vira user/assistant e as pendentes viram uma pergunta só", () => {
    const m = (id: string, direcao: "entrada" | "saida", texto: string | null, midia_tipo: string | null = null) => ({
      id,
      direcao,
      texto,
      midia_tipo,
      status: "respondida",
    });
    const msgs = montarMensagens(
      [m("1", "entrada", "saldo?"), m("2", "saida", "R$ 10,00")],
      [m("3", "entrada", "e o que vence?"), m("4", "entrada", null, "image/jpeg")],
    );
    expect(msgs).toEqual([
      { role: "user", content: "saldo?" },
      { role: "assistant", content: "R$ 10,00" },
      { role: "user", content: "e o que vence?\n[enviou um arquivo]" },
    ]);
  });
});

describe("linkDoCodigo", () => {
  it("abre o WhatsApp do número do financeiro com o código digitado", () => {
    expect(linkDoCodigo("+55 (84) 99999-0000", "FIN-ABCD-EF23")).toBe("https://wa.me/5584999990000?text=FIN-ABCD-EF23");
    expect(linkDoCodigo(null, "FIN-ABCD-EF23")).toBeNull();
  });
});

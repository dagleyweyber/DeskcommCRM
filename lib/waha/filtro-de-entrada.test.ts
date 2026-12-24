import { describe, expect, it } from "vitest";

import { decidirEntrada, IDADE_DE_HISTORICO_MS } from "./filtro-de-entrada";

const AGORA = Date.UTC(2026, 11, 23, 18, 0, 0);
const seg = (msAtras: number) => Math.floor((AGORA - msAtras) / 1000);

describe("decidirEntrada", () => {
  it("ignora `message` (message.any cobre a mesma mensagem)", () => {
    expect(decidirEntrada({ event: "message", payload: { id: "x", timestamp: seg(0) } }, AGORA)).toEqual({
      acao: "ignorar",
      motivo: "message_coberto_por_message_any",
    });
  });

  it("message.any recente vai direto para a ingestão", () => {
    expect(decidirEntrada({ event: "message.any", payload: { id: "false_5584@c.us_3EB0AA", timestamp: seg(1000) } }, AGORA)).toEqual({
      acao: "processar",
    });
  });

  it("message.any antiga: confere o id completo e a cauda", () => {
    const r = decidirEntrada({ event: "message.any", payload: { id: "false_5584@c.us_3EB0AA", timestamp: seg(IDADE_DE_HISTORICO_MS + 5000) } }, AGORA);
    expect(r).toEqual({ acao: "conferir_duplicata", externalIds: ["false_5584@c.us_3EB0AA", "3EB0AA"] });
  });

  it("id já só com a cauda: confere uma vez", () => {
    const r = decidirEntrada({ event: "message.any", payload: { id: "3EB0AA", timestamp: seg(IDADE_DE_HISTORICO_MS + 5000) } }, AGORA);
    expect(r).toEqual({ acao: "conferir_duplicata", externalIds: ["3EB0AA"] });
  });

  it("sem timestamp ou sem id: processa como antes (nunca descarta por dúvida)", () => {
    expect(decidirEntrada({ event: "message.any", payload: { id: "a" } }, AGORA)).toEqual({ acao: "processar" });
    expect(decidirEntrada({ event: "message.any", payload: { timestamp: seg(10 * 60_000) } }, AGORA)).toEqual({ acao: "processar" });
    expect(decidirEntrada({ event: "message.any", payload: null }, AGORA)).toEqual({ acao: "processar" });
  });

  it("outros eventos seguem o caminho de sempre", () => {
    for (const event of ["message.ack", "message.edited", "message.revoked", "session.status", "state.change", undefined]) {
      expect(decidirEntrada({ event, payload: { id: "a", timestamp: seg(60 * 60_000) } }, AGORA)).toEqual({ acao: "processar" });
    }
  });
});

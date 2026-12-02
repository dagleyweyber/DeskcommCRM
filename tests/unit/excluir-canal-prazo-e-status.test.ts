import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Excluir/reconectar canal por QR (achado ao vivo em 2026-12-02, RevitaFio Mossoró
 * e Ads Pro Company).
 *
 * Dois defeitos que juntos transformavam uma exclusão lenta em número deslogado +
 * canal ainda na lista + código-fonte de página de erro na tela:
 *
 *  1. o `logout` do WAHA 2026.11.1 levou ~45s num número com 1.331 conversas e o
 *     cliente desistia aos 15s — o WhatsApp era deslogado e o CRM respondia erro;
 *  2. a falha saía como 502, e o proxy da hospedagem troca QUALQUER 502/503/504
 *     pela própria página HTML ("Service is not reachable"), engolindo a mensagem.
 *
 * Teste de fonte (mesma técnica de `templates-do-canal-oficial.test.ts`): a rota
 * DELETE depende do admin client e do impacto, e o que se quer travar aqui é a
 * decisão — prazo longo e status fora do trio interceptado —, não o mock.
 */
const ROTAS = [
  "app/api/v1/channel-sessions/[id]/route.ts",
  "app/api/v1/channel-sessions/[id]/reconnect/route.ts",
  "app/api/v1/channel-sessions/route.ts",
];

describe("falha do WAHA nas rotas de canal não pode virar página de infra", () => {
  for (const arquivo of ROTAS) {
    it(`${arquivo} devolve waha_error com 424, nunca 502`, () => {
      const fonte = readFileSync(arquivo, "utf8");
      expect(fonte).toMatch(/fail\("waha_error", wahaFriendlyError\(err\), 424,/);
      expect(fonte, "502 some sob o proxy — não pode voltar aqui").not.toMatch(
        /fail\("waha_error"[^)]*\)[^)]*502/,
      );
    });
  }
});

describe("logout e exclusão de sessão têm prazo para operação lenta", () => {
  it("o cliente aceita timeout próprio e o padrão continua 15s", () => {
    const fonte = readFileSync("lib/waha/client.ts", "utf8");
    expect(fonte).toMatch(/WAHA_SESSAO_LENTA_TIMEOUT_MS = 60_000/);
    expect(fonte).toMatch(/logoutSession\(name: string, opcoes: \{ timeoutMs\?: number \} = \{\}\)/);
    expect(fonte).toMatch(/deleteSession\(name: string, opcoes: \{ timeoutMs\?: number \} = \{\}\)/);
    expect(fonte).toMatch(/opcoes\.timeoutMs \?\? WAHA_TIMEOUT_MS/);
  });

  it("a exclusão do canal usa o prazo longo no logout e no delete", () => {
    const fonte = readFileSync("app/api/v1/channel-sessions/[id]/route.ts", "utf8");
    expect(fonte.match(/timeoutMs: WAHA_SESSAO_LENTA_TIMEOUT_MS/g)?.length).toBe(2);
  });
});

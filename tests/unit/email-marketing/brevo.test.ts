import { describe, expect, it } from "vitest";

import { hashDoToken, tokenConfere } from "@/lib/email-marketing/aviso";
import { ChaveBrevoInvalida, FalhaNaBrevo, criarClienteBrevo, type ContatoBrevo } from "@/lib/email-marketing/brevo/api";
import { proximoCursor } from "@/lib/email-marketing/cursor";
import { configurarBrevoSchema } from "@/lib/email-marketing/schemas";
import { classificarEvento, consentimentoNovo, juntarTags, tagSugerida, traduzirContato } from "@/lib/email-marketing/traduzir";

const auto = { campo_nome: null, campo_telefone: null };
const ativas = [
  { lista_externa_id: 7, tag: "Expansão - Meta" },
  { lista_externa_id: 9, tag: "Expansão - Google" },
];
const contato = (over: Partial<ContatoBrevo> = {}): ContatoBrevo => ({
  id: 101,
  email: "Maria@Exemplo.com ",
  emailBlacklisted: false,
  modifiedAt: "2026-12-25T12:00:00.000Z",
  listIds: [7, 3],
  attributes: { NOME: "Maria", SOBRENOME: "Silva", SMS: "5584999990000" },
  ...over,
});

describe("Brevo → CRM: tradução do contato", () => {
  it("nome e WhatsApp por palpite; e-mail minúsculo; só tags de listas ativas", () => {
    const t = traduzirContato(contato(), auto, ativas);
    expect(t.nome).toBe("Maria Silva");
    expect(t.telefone).toBe("+5584999990000");
    expect(t.email).toBe("maria@exemplo.com");
    expect(t.tags).toEqual(["Expansão - Meta"]);
    expect(t.entra).toBe(true);
  });

  it("WHATSAPP ganha de SMS; FIRSTNAME/LASTNAME em conta em inglês", () => {
    const t = traduzirContato(
      contato({ attributes: { FIRSTNAME: "Ana", LASTNAME: "Lima", SMS: "5584911112222", WHATSAPP: "(84) 98888-7777" } }),
      auto,
      ativas,
    );
    expect(t.nome).toBe("Ana Lima");
    expect(t.telefone).toBe("+5584988887777");
  });

  it("campo escolhido na tela vale mais que o palpite", () => {
    const t = traduzirContato(
      contato({ attributes: { NOME_COMPLETO: "João Souza", CELULAR_LOJA: "84 3222-1111", SMS: "5584999990000" } }),
      { campo_nome: "nome_completo", campo_telefone: "CELULAR_LOJA" },
      ativas,
    );
    expect(t.nome).toBe("João Souza");
    expect(t.telefone).toBe("+558432221111");
  });

  it("fora das listas ativas não entra; bloqueado na Brevo = sem permissão", () => {
    const t = traduzirContato(contato({ listIds: [3], emailBlacklisted: true }), auto, ativas);
    expect(t.entra).toBe(false);
    expect(t.tags).toEqual([]);
    expect(t.semPermissaoDeEmail).toBe(true);
  });

  it("UTM e clique viram rastreamento; parâmetro não substituído é descartado", () => {
    const t = traduzirContato(
      contato({ attributes: { UTM_SOURCE: "facebook", UTM_CAMPAIGN: "{{campaign.name}}", FBCLID: "abc123", CIDADE: "Natal" } }),
      auto,
      ativas,
    );
    expect(t.sourceMetadata).toEqual({ utm_source: "facebook", fbclid: "abc123" });
  });

  it("tag sugerida, junção sem repetir", () => {
    expect(tagSugerida("  Lead   Meta  ")).toBe("Lead Meta");
    expect(tagSugerida("x".repeat(90))).toHaveLength(60);
    expect(juntarTags(["a", "b"], ["b", "c"])).toEqual({ tags: ["a", "b", "c"], adicionadas: ["c"] });
  });
});

describe("consentimento de e-mail", () => {
  const agora = "2026-12-25T12:00:00.000Z";
  it("entrou em lista e não está bloqueado → concedido pela Brevo", () => {
    expect(consentimentoNovo({}, { entra: true, semPermissaoDeEmail: false }, agora)).toEqual({
      marketing: { granted_at: agora, source: "brevo" },
    });
  });
  it("bloqueado → revogado (uma vez só), preservando o resto", () => {
    const atual = { lgpd: { ok: true }, marketing: { granted_at: "2026-01-01" } };
    expect(consentimentoNovo(atual, { entra: true, semPermissaoDeEmail: true }, agora)).toEqual({
      lgpd: { ok: true },
      marketing: { granted_at: "2026-01-01", revoked_at: agora, source: "brevo" },
    });
    expect(consentimentoNovo({ marketing: { revoked_at: "x" } }, { entra: true, semPermissaoDeEmail: true }, agora)).toBeNull();
  });
  it("já concedido não regrava; fora de lista não mexe", () => {
    expect(consentimentoNovo({ marketing: { granted_at: "x" } }, { entra: true, semPermissaoDeEmail: false }, agora)).toBeNull();
    expect(consentimentoNovo({}, { entra: false, semPermissaoDeEmail: false }, agora)).toBeNull();
  });
});

describe("aviso da Brevo", () => {
  it("evento do corpo (snake_case) → o que fazer", () => {
    expect(classificarEvento("list_addition")).toBe("pedir_sincronizacao");
    expect(classificarEvento("contact_updated")).toBe("pedir_sincronizacao");
    expect(classificarEvento("unsubscribe")).toBe("sem_permissao");
    expect(classificarEvento("hard_bounce")).toBe("sem_permissao");
    expect(classificarEvento("opened")).toBe("ignorar");
    expect(classificarEvento(undefined)).toBe("ignorar");
  });
  it("token: confere só o certo, com ou sem Bearer", () => {
    const h = hashDoToken("segredo-da-brevo");
    expect(tokenConfere("Bearer segredo-da-brevo", h)).toBe(true);
    expect(tokenConfere("segredo-da-brevo", h)).toBe(true);
    expect(tokenConfere("Bearer outro", h)).toBe(false);
    expect(tokenConfere(null, h)).toBe(false);
    expect(tokenConfere("Bearer segredo-da-brevo", null)).toBe(false);
  });
});

describe("cursor da consulta", () => {
  it("avança para o último alterado menos 1 s", () => {
    expect(proximoCursor({ cursor: null, offset: 0 }, ["2026-12-25T10:00:00.000Z", "2026-12-25T11:00:05.000Z"], true)).toEqual({
      cursor: "2026-12-25T11:00:04.000Z",
      offset: 0,
    });
  });
  it("lote inteiro no mesmo segundo: anda pelo offset e, no fim, pula o segundo", () => {
    const c = "2026-12-25T10:59:59.000Z";
    const mesmo = Array(500).fill("2026-12-25T11:00:00.000Z");
    expect(proximoCursor({ cursor: c, offset: 0 }, mesmo, false)).toEqual({ cursor: c, offset: 500 });
    expect(proximoCursor({ cursor: c, offset: 500 }, mesmo.slice(0, 20), true)).toEqual({ cursor: "2026-12-25T11:00:00.000Z", offset: 0 });
  });
  it("nada novo: fica onde está", () => {
    expect(proximoCursor({ cursor: "2026-12-25T11:00:00.000Z", offset: 0 }, [], true)).toEqual({ cursor: "2026-12-25T11:00:00.000Z", offset: 0 });
  });
});

describe("configuração", () => {
  const id = "00000000-0000-4000-8000-000000000001";
  it("funil e etapa vão juntos; tag não pode ser vazia", () => {
    const base = { campo_nome: null, campo_telefone: null, listas: [{ lista_externa_id: 7, ativa: true, tag: "Meta" }] };
    expect(configurarBrevoSchema.safeParse({ ...base, pipeline_id: id, stage_id: id }).success).toBe(true);
    expect(configurarBrevoSchema.safeParse({ ...base, pipeline_id: id, stage_id: null }).success).toBe(false);
    expect(
      configurarBrevoSchema.safeParse({ ...base, pipeline_id: null, stage_id: null, listas: [{ lista_externa_id: 7, ativa: false, tag: " " }] }).success,
    ).toBe(false);
  });
});

describe("cliente HTTP da Brevo", () => {
  function falso(respostas: { status: number; body?: unknown }[]) {
    const chamadas: { url: string; init: RequestInit }[] = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      chamadas.push({ url, init });
      const r = respostas.shift() ?? { status: 200, body: {} };
      return new Response(r.body === undefined ? "" : JSON.stringify(r.body), { status: r.status });
    }) as unknown as typeof fetch;
    return { chamadas, cliente: criarClienteBrevo({ chave: "xkeysib-teste", fetchImpl }) };
  }

  it("manda a chave em api-key e lê a conta", async () => {
    const { chamadas, cliente } = falso([{ status: 200, body: { email: "a@b.com", companyName: "Expansão" } }]);
    expect((await cliente.conta()).companyName).toBe("Expansão");
    expect(chamadas[0]!.url).toBe("https://api.brevo.com/v3/account");
    expect((chamadas[0]!.init.headers as Record<string, string>)["api-key"]).toBe("xkeysib-teste");
  });

  it("401, 403 e code=unauthorized são chave inválida; 429 e 500 são falha passageira", async () => {
    await expect(falso([{ status: 401 }]).cliente.conta()).rejects.toBeInstanceOf(ChaveBrevoInvalida);
    await expect(falso([{ status: 403 }]).cliente.conta()).rejects.toBeInstanceOf(ChaveBrevoInvalida);
    await expect(falso([{ status: 400, body: { code: "unauthorized", message: "Key not found" } }]).cliente.conta()).rejects.toBeInstanceOf(
      ChaveBrevoInvalida,
    );
    await expect(falso([{ status: 429 }]).cliente.conta()).rejects.toBeInstanceOf(FalhaNaBrevo);
    await expect(falso([{ status: 500 }]).cliente.conta()).rejects.toBeInstanceOf(FalhaNaBrevo);
  });

  it("listas: pagina de 50 em 50 até acabar", async () => {
    const cheia = Array.from({ length: 50 }, (_, i) => ({ id: i + 1, name: `L${i + 1}`, uniqueSubscribers: 3 }));
    const { chamadas, cliente } = falso([
      { status: 200, body: { lists: cheia, count: 52 } },
      { status: 200, body: { lists: [{ id: 51, name: "L51" }, { id: "52", name: "L52" }], count: 52 } },
    ]);
    const listas = await cliente.listas();
    expect(listas).toHaveLength(52);
    expect(listas[51]).toEqual({ id: 52, nome: "L52", inscritos: null });
    expect(chamadas[1]!.url).toContain("offset=50");
  });

  it("contatos alterados: modifiedSince, ordem crescente, limite e offset", async () => {
    const { chamadas, cliente } = falso([{ status: 200, body: { contacts: [{ id: 5, email: "x@y.com", listIds: [7] }, { lixo: true }], count: 2 } }]);
    const r = await cliente.contatosAlterados({ desde: "2026-12-25T10:00:00.000Z", offset: 500, limite: 500 });
    expect(r.map((c) => c.id)).toEqual([5]);
    const u = new URL(chamadas[0]!.url);
    expect(u.pathname).toBe("/v3/contacts");
    expect(u.searchParams.get("modifiedSince")).toBe("2026-12-25T10:00:00.000Z");
    expect(u.searchParams.get("sort")).toBe("asc");
    expect(u.searchParams.get("offset")).toBe("500");
  });

  it("cria o aviso de marketing com token bearer", async () => {
    const { chamadas, cliente } = falso([{ status: 201, body: { id: 42 } }]);
    expect(await cliente.criarWebhook({ url: "https://crm/api/v1/webhooks/email/abc", token: "t0k" })).toBe("42");
    const corpo = JSON.parse(String(chamadas[0]!.init.body)) as Record<string, unknown>;
    expect(corpo).toMatchObject({ type: "marketing", auth: { type: "bearer", token: "t0k" } });
    expect(corpo.events).toEqual(["listAddition", "contactUpdated", "unsubscribed", "hardBounce", "spam"]);
  });
});

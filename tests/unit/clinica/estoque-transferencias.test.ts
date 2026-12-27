import { beforeEach, describe, expect, it, vi } from "vitest";

import { linkDoAviso } from "@/lib/ai/agent-inbox-copy";
import {
  STATUS_TRANSFERENCIA,
  acoesDaTransferencia,
  custoDeEntradaCents,
  despacharTransferenciaSchema,
  divergenciaDaTransferencia,
  numeroDoPedido,
  receberTransferenciaSchema,
  solicitarTransferenciaSchema,
  transferenciaEmAndamento,
  valorDaGuiaCents,
  type ItemDaTransferencia,
} from "@/lib/clinica/estoque";
import { escaparHtml, linkDoPedido, montarEmail } from "@/lib/clinica/estoque/transferencias.handler";
import { MENSAGENS_TRANSFERENCIA, mensagensComDetalhe } from "@/lib/clinica/estoque/transferencias";
import { criarRedeSchema, incluirNaRedeSchema, MENSAGENS_REDE } from "@/lib/rede";
import { mensagemDaRede } from "@/lib/rede/server";

/** Fase 4f (migrations 0252/0253): regras puras dos pedidos da rede, e-mail e a rota dos passos. */

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

describe("o que cada lado pode fazer em cada status", () => {
  it("loja: cancela só o pedido ainda não aceito; recebe só o que está a caminho", () => {
    expect(acoesDaTransferencia("solicitado", "loja")).toEqual(["cancelar"]);
    expect(acoesDaTransferencia("aceito", "loja")).toEqual([]);
    expect(acoesDaTransferencia("despachado", "loja")).toEqual(["receber"]);
    expect(acoesDaTransferencia("recebido", "loja")).toEqual([]);
  });

  it("central: recebe o pedido, separa, despacha; recusa só antes do despacho", () => {
    expect(acoesDaTransferencia("solicitado", "central")).toEqual(["aceitar", "recusar"]);
    expect(acoesDaTransferencia("aceito", "central")).toEqual(["separar", "despachar", "recusar"]);
    expect(acoesDaTransferencia("em_separacao", "central")).toEqual(["despachar", "recusar"]);
    expect(acoesDaTransferencia("despachado", "central")).toEqual([]);
  });

  it("nenhum status encerrado tem ação; em andamento = antes de recebido/recusado/cancelado", () => {
    for (const s of ["recebido", "recusado", "cancelado"] as const) {
      expect(acoesDaTransferencia(s, "loja")).toEqual([]);
      expect(acoesDaTransferencia(s, "central")).toEqual([]);
      expect(transferenciaEmAndamento(s)).toBe(false);
    }
    expect(STATUS_TRANSFERENCIA.filter(transferenciaEmAndamento)).toEqual(["solicitado", "aceito", "em_separacao", "despachado"]);
  });
});

describe("validação", () => {
  it("pedido: ao menos um item, sem repetir produto, quantidade > 0", () => {
    const base = { idempotency_key: U(1), itens: [{ produto_id: U(2), quantidade: 2 }] };
    expect(solicitarTransferenciaSchema.safeParse(base).success).toBe(true);
    expect(solicitarTransferenciaSchema.safeParse({ ...base, itens: [] }).success).toBe(false);
    expect(solicitarTransferenciaSchema.safeParse({ ...base, itens: [{ produto_id: U(2), quantidade: 0 }] }).success).toBe(false);
    expect(
      solicitarTransferenciaSchema.safeParse({ ...base, itens: [{ produto_id: U(2), quantidade: 1 }, { produto_id: U(2), quantidade: 3 }] }).success,
    ).toBe(false);
  });

  it("despacho: item pode ir com 0; frete inteiro e não negativo; padrão sem itens", () => {
    expect(despacharTransferenciaSchema.parse({})).toEqual({ itens: [], frete_cents: 0 });
    expect(despacharTransferenciaSchema.safeParse({ itens: [{ item_id: U(1), quantidade: 0 }] }).success).toBe(true);
    expect(despacharTransferenciaSchema.safeParse({ frete_cents: -1 }).success).toBe(false);
    expect(despacharTransferenciaSchema.safeParse({ frete_cents: 10.5 }).success).toBe(false);
  });

  it("recebimento: ao menos uma linha, quantidade não negativa", () => {
    expect(receberTransferenciaSchema.safeParse({ linhas: [] }).success).toBe(false);
    expect(receberTransferenciaSchema.safeParse({ linhas: [{ envio_id: U(1), quantidade_recebida: -1 }] }).success).toBe(false);
    expect(receberTransferenciaSchema.safeParse({ linhas: [{ envio_id: U(1), quantidade_recebida: 0, observacao: "quebrou" }] }).success).toBe(true);
  });

  it("rede: nome e franqueadora; mover é opcional (padrão não)", () => {
    expect(criarRedeSchema.safeParse({ nome: "B", franqueadora_id: U(1) }).success).toBe(false);
    expect(criarRedeSchema.safeParse({ nome: "B'Laser", franqueadora_id: U(1) }).success).toBe(true);
    expect(incluirNaRedeSchema.parse({ organization_id: U(1) })).toEqual({ organization_id: U(1), mover: false });
  });
});

describe("contas da guia", () => {
  const itens: ItemDaTransferencia[] = [
    {
      id: "i1",
      produto_central_id: "p1",
      nome: "Ácido",
      unidade: "fr",
      quantidade_solicitada: 5,
      quantidade_enviada: 4,
      envios: [
        { id: "e1", item_id: "i1", lote_codigo: "A", validade: null, quantidade_enviada: 3, custo_unitario_cents: 1000, frete_unitario_cents: 50, quantidade_recebida: 3, observacao: null },
        { id: "e2", item_id: "i1", lote_codigo: "B", validade: null, quantidade_enviada: 1, custo_unitario_cents: 2000, frete_unitario_cents: 100, quantidade_recebida: 0, observacao: "quebrou" },
      ],
    },
  ];

  it("divergência = enviado − recebido, por linha", () => {
    expect(divergenciaDaTransferencia(itens)).toEqual({ enviado: 4, recebido: 3, faltou: 1, linhasComDiferenca: 1 });
  });

  it("custo de entrada = custo da central + frete rateado; valor da guia é a custo, sem frete", () => {
    expect(custoDeEntradaCents({ custo_unitario_cents: 1000, frete_unitario_cents: 33.3333 })).toBe(1033.3333);
    expect(valorDaGuiaCents(itens)).toBe(5000);
  });

  it("número do pedido com 4 dígitos", () => {
    expect(numeroDoPedido(7)).toBe("nº 0007");
    expect(numeroDoPedido(12345)).toBe("nº 12345");
  });
});

describe("aviso e e-mail", () => {
  it("o aviso do pedido abre a guia; o de alerta abre Repor; outros não têm link", () => {
    expect(linkDoAviso("estoque_transferencia", U(9))).toBe(`/app/clinica/estoque?aba=pedidos&pedido=${U(9)}`);
    expect(linkDoAviso("estoque_alerta", U(9))).toBe("/app/clinica/estoque?aba=repor");
    expect(linkDoAviso("conversation", U(9))).toBeNull();
    expect(linkDoAviso(null, null)).toBeNull();
  });

  it("link do e-mail leva à clínica certa (troca de org) e ao pedido", () => {
    expect(linkDoPedido("https://crm.test/", U(1), U(2))).toBe(`https://crm.test/app/clinica/estoque?aba=pedidos&pedido=${U(2)}&org=${U(1)}`);
  });

  it("e-mail escapa o que vem do usuário e traz o botão quando há link", () => {
    const e = montarEmail({
      status: "solicitado",
      numero: 3,
      titulo: "Novo pedido nº 0003 — Loja <b>X</b>",
      corpo: "Loja \"X\" pediu 2 itens",
      clinica: "Central & Cia",
      link: "https://crm.test/app?x=1&y=2",
    });
    expect(e.subject).toBe("Novo pedido nº 0003 — Loja <b>X</b> · Central & Cia");
    expect(e.html).toContain("Loja &lt;b&gt;X&lt;/b&gt;");
    expect(e.html).toContain("Central &amp; Cia");
    expect(e.html).toContain('href="https://crm.test/app?x=1&amp;y=2"');
    expect(e.html).toContain("Pedido enviado");
    expect(e.text).toContain("Abrir o pedido: https://crm.test/app?x=1&y=2");
    expect(montarEmail({ status: "aceito", numero: 1, titulo: "t", corpo: "c", clinica: "c", link: null }).html).not.toContain("Abrir o pedido");
    expect(escaparHtml(`'"<>&`)).toBe("&#39;&quot;&lt;&gt;&amp;");
  });
});

describe("mensagens de erro", () => {
  it("sem saldo diz qual produto (detail do banco)", () => {
    const m = mensagensComDetalhe({ message: "estoque_transferencia_sem_saldo", details: "Ácido X" }, MENSAGENS_TRANSFERENCIA);
    expect(m.estoque_transferencia_sem_saldo).toMatch(/: Ácido X\.$/);
    expect(mensagensComDetalhe({ message: "estoque_transferencia_sem_saldo" }, MENSAGENS_TRANSFERENCIA)).toBe(MENSAGENS_TRANSFERENCIA);
  });

  it("rede: mensagem pt-BR, com a pendência quando houver; erro desconhecido não vaza o banco", () => {
    expect(mensagemDaRede({ message: "rede_org_com_pendencia", details: "2 pedido(s)" }, MENSAGENS_REDE)).toMatch(/\(2 pedido\(s\)\)$/);
    expect(mensagemDaRede({ message: "rede_central_nao_sai" }, MENSAGENS_REDE)).toBe(MENSAGENS_REDE.rede_central_nao_sai);
    expect(mensagemDaRede({ message: "duplicate key value violates unique constraint" }, MENSAGENS_REDE)).toBe("Não foi possível gravar. Tente de novo.");
  });
});

// ---------------------------------------------------------------------------
// Rota dos passos: tabela de ação → permissão; passo repetido não audita
// ---------------------------------------------------------------------------

const gate = vi.fn();
vi.mock("@/app/api/v1/clinica/_gate", async (original) => {
  const real = await original<typeof import("@/app/api/v1/clinica/_gate")>();
  return { ...real, exigirClinica: (...a: unknown[]) => gate(...a) };
});
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn(async () => ({})) }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
const aceitar = vi.fn();
const recusar = vi.fn();
vi.mock("@/lib/clinica/estoque/server", async (original) => {
  const real = await original<typeof import("@/lib/clinica/estoque/server")>();
  return {
    ...real,
    aceitarTransferencia: (...a: unknown[]) => aceitar(...a),
    recusarTransferencia: (...a: unknown[]) => recusar(...a),
  };
});

describe("POST /transferencias/[id]/[acao]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    gate.mockResolvedValue({ ok: true, user: { id: "u1" }, org: { orgId: "org-1", role: "manager" } });
  });
  const ctx = (acao: string, id = U(5)) => ({ params: Promise.resolve({ id, acao }) });
  const req = (corpo?: unknown) =>
    new Request("http://t/x", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(corpo ?? {}) });

  it("ação desconhecida é 404 antes do gate", async () => {
    const { POST } = await import("@/app/api/v1/clinica/estoque/transferencias/[id]/[acao]/route");
    expect((await POST(req(), ctx("apagar"))).status).toBe(404);
    expect((await POST(req(), ctx("__proto__"))).status).toBe(404);
    expect(gate).not.toHaveBeenCalled();
  });

  it("cada passo pede a permissão certa (recusar = gerente)", async () => {
    const { POST } = await import("@/app/api/v1/clinica/estoque/transferencias/[id]/[acao]/route");
    aceitar.mockResolvedValue({ ok: true, data: { id: U(5), status: "aceito", ja_estava: false } });
    recusar.mockResolvedValue({ ok: true, data: { id: U(5), status: "recusado", ja_estava: false } });
    await POST(req(), ctx("aceitar"));
    await POST(req({ motivo: "sem estoque agora" }), ctx("recusar"));
    expect(gate.mock.calls.map((c) => (c[0] as { acao: string }).acao)).toEqual(["estoque.atender_pedido", "estoque.recusar_pedido"]);
    expect(recusar).toHaveBeenCalledWith(expect.anything(), "org-1", U(5), "sem estoque agora");
  });

  it("passo novo audita; repetido (ja_estava) não audita de novo", async () => {
    const { POST } = await import("@/app/api/v1/clinica/estoque/transferencias/[id]/[acao]/route");
    const { audit } = await import("@/lib/audit");
    aceitar.mockResolvedValueOnce({ ok: true, data: { id: U(5), status: "aceito", ja_estava: false } });
    expect((await POST(req(), ctx("aceitar"))).status).toBe(200);
    aceitar.mockResolvedValueOnce({ ok: true, data: { id: U(5), status: "aceito", ja_estava: true } });
    expect((await POST(req(), ctx("aceitar"))).status).toBe(200);
    expect(audit).toHaveBeenCalledTimes(1);
    expect((audit as unknown as { mock: { calls: Array<[{ action: string }]> } }).mock.calls[0]?.[0].action).toBe("estoque.transfer_accepted");
  });

  it("recusar sem motivo é recusado pela validação, sem chegar ao banco", async () => {
    const { POST } = await import("@/app/api/v1/clinica/estoque/transferencias/[id]/[acao]/route");
    expect((await POST(req({ motivo: "x" }), ctx("recusar"))).status).toBe(422);
    expect(recusar).not.toHaveBeenCalled();
  });

  it("erro de saldo do banco vira mensagem com o produto, sem o código interno", async () => {
    const { POST } = await import("@/app/api/v1/clinica/estoque/transferencias/[id]/[acao]/route");
    aceitar.mockResolvedValueOnce({ ok: false, error: { code: "55000", message: "estoque_transferencia_sem_saldo", details: "Ácido X" } });
    const res = await POST(req(), ctx("aceitar"));
    expect(res.status).toBe(409);
    const corpo = (await res.json()) as { error: { message: string } };
    expect(corpo.error.message).toMatch(/Ácido X/);
    expect(corpo.error.message).not.toContain("estoque_transferencia_sem_saldo");
  });
});

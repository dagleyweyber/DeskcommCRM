import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Fase 3c (migration 0239): avisos de "pacote vencendo" e "saldo parado".
 *
 * Duas metades: as regras puras (janela de horário, textos, variáveis dos
 * modelos da Meta) e a passada do cron — quando NÃO manda (desligado, sem
 * número, fora do horário, modelo não aprovado, outra passada já reservou) e
 * quando manda.
 */

const enviar = vi.fn();
vi.mock("@/app/api/v1/messages/_handler", () => ({ sendMessageHandler: (...a: unknown[]) => enviar(...a) }));
vi.mock("@/lib/automation/start-conversation", () => ({ ensureConversation: vi.fn(async () => "conversa-1") }));
const canais = vi.fn();
vi.mock("@/lib/clinica/assinatura/server", () => ({ canaisParaEnvio: (...a: unknown[]) => canais(...a) }));
vi.mock("@/lib/clinica/contratos/server", () => ({
  dadosDaClinica: vi.fn(async () => ({
    ok: true,
    data: { nome_fantasia: "Clínica Bela", fuso: "America/Sao_Paulo", razao_social: "x", cnpj: null },
  })),
}));

import { passadaDeVencimento } from "@/lib/clinica/pacotes/avisos";
import {
  dentroDoHorarioDeAvisos,
  textoAvisoSaldoParado,
  textoAvisoVencendo,
  variaveisDoModelo,
} from "@/lib/clinica/pacotes";

// 2026-12-07 é segunda-feira. 13:00 UTC = 10:00 em São Paulo.
const SEGUNDA_10H = new Date("2026-12-07T13:00:00Z");
const SEGUNDA_8H = new Date("2026-12-07T11:00:00Z");
const SEGUNDA_19H = new Date("2026-12-07T22:00:00Z");
const DOMINGO_10H = new Date("2026-12-06T13:00:00Z");

const DADOS = {
  nome: "Maria Silva",
  pacote: "Laser 10 sessões",
  clinica: "Clínica Bela",
  vence_em: "03/03/2027",
  saldo: 3,
  servicos: "Laser (3)",
};

describe("janela de envio", () => {
  it("segunda a sábado, das 9h às 19h no fuso da clínica", () => {
    expect(dentroDoHorarioDeAvisos(SEGUNDA_10H, "America/Sao_Paulo")).toBe(true);
    expect(dentroDoHorarioDeAvisos(SEGUNDA_8H, "America/Sao_Paulo")).toBe(false);
    expect(dentroDoHorarioDeAvisos(SEGUNDA_19H, "America/Sao_Paulo")).toBe(false);
    expect(dentroDoHorarioDeAvisos(DOMINGO_10H, "America/Sao_Paulo")).toBe(false);
  });

  it("o fuso é o da clínica, não o do servidor", () => {
    // 13:00 UTC = 10h em São Paulo (dentro), mas 08h em Rio Branco (UTC-5) — fora.
    expect(dentroDoHorarioDeAvisos(SEGUNDA_10H, "America/Rio_Branco")).toBe(false);
  });
});

describe("textos dos avisos", () => {
  it("vencendo: primeiro nome, pacote, data e sessões restantes", () => {
    const t = textoAvisoVencendo(DADOS);
    expect(t).toContain("Olá, Maria!");
    expect(t).toContain("*Laser 10 sessões*");
    expect(t).toContain("*03/03/2027*");
    expect(t).toContain("3 sessões: Laser (3)");
  });

  it("singular: '1 sessão'", () => {
    expect(textoAvisoSaldoParado({ ...DADOS, saldo: 1, servicos: "Laser (1)" })).toContain("1 sessão do pacote");
  });

  it("variáveis na ordem que cada modelo da Meta declara", () => {
    expect(variaveisDoModelo("vencendo", DADOS)).toEqual({
      "1": "Maria",
      "2": "Laser 10 sessões",
      "3": "Clínica Bela",
      "4": "03/03/2027",
      "5": "3",
    });
    expect(variaveisDoModelo("saldo_parado", DADOS)).toEqual({
      "1": "Maria",
      "2": "3",
      "3": "Laser 10 sessões",
      "4": "Clínica Bela",
      "5": "03/03/2027",
    });
  });
});

// ── A passada do cron ───────────────────────────────────────────────────────

const ORG = "org-1";
const CANAL = "canal-1";

interface Cenario {
  config?: { avisos_cliente_ativos: boolean; avisos_canal_id: string | null } | null;
  candidatos?: unknown[];
  conflito?: boolean;
}

function adminFalso(c: Cenario) {
  const rpc = vi.fn(async (nome: string) => {
    if (nome === "fn_clinica_pacotes_expirar") return { data: 2, error: null };
    if (nome === "fn_clinica_pacotes_para_avisar") return { data: c.candidatos ?? [], error: null };
    return { data: null, error: { message: `rpc inesperada: ${nome}` } };
  });
  const updates: Array<Record<string, unknown>> = [];
  const from = vi.fn((tabela: string) => {
    const q: Record<string, unknown> = {};
    const eu = () => q;
    Object.assign(q, { select: eu, eq: eu });
    if (tabela === "clinica_configuracoes") {
      q.maybeSingle = async () => ({ data: c.config ?? null, error: null });
    } else if (tabela === "contacts") {
      q.maybeSingle = async () => ({ data: { name: "Maria Silva", display_name: null, phone_number: "+5584999990000" }, error: null });
    } else if (tabela === "clinica_pacote_avisos") {
      q.insert = () => ({
        select: () => ({
          maybeSingle: async () =>
            c.conflito ? { data: null, error: { code: "23505", message: "dup" } } : { data: { id: "aviso-1" }, error: null },
        }),
      });
      q.update = (dados: Record<string, unknown>) => {
        updates.push(dados);
        return { eq: () => ({ eq: async () => ({ error: null }) }) };
      };
    }
    return q;
  });
  return { admin: { rpc, from } as never, updates };
}

const CANDIDATO = {
  pacote_id: "pac-1",
  contact_id: "ct-1",
  tipo: "vencendo",
  referencia: "30d:2027-03-03",
  pacote_nome: "Laser 10 sessões",
  expira_em: "2027-03-03T12:00:00Z",
  saldo_total: 3,
  servicos: "Laser (3)",
};

function canalCom(o: Partial<{ conectado: boolean; bloqueio: string | null; exige_modelo: boolean }> = {}) {
  return {
    ok: true,
    data: [{ id: CANAL, nome: "Recepção", telefone: "+5584988880000", exige_modelo: false, conectado: true, bloqueio: null, ...o }],
  };
}

beforeEach(() => {
  enviar.mockReset();
  enviar.mockResolvedValue({ id: "msg-1", status: "queued" });
  canais.mockReset();
  canais.mockResolvedValue(canalCom());
});

describe("passadaDeVencimento", () => {
  it("expira SEMPRE, mesmo com os avisos desligados", async () => {
    const { admin } = adminFalso({ config: { avisos_cliente_ativos: false, avisos_canal_id: null } });
    const r = await passadaDeVencimento(admin, ORG, SEGUNDA_10H);
    expect(r.expirados).toBe(2);
    expect(r.semAvisos).toBe("desligados");
    expect(enviar).not.toHaveBeenCalled();
  });

  it("ligado mas sem número escolhido: não envia", async () => {
    const { admin } = adminFalso({ config: { avisos_cliente_ativos: true, avisos_canal_id: null }, candidatos: [CANDIDATO] });
    expect((await passadaDeVencimento(admin, ORG, SEGUNDA_10H)).semAvisos).toBe("sem_numero");
    expect(enviar).not.toHaveBeenCalled();
  });

  it("fora do horário comercial: não envia (a próxima passada pega)", async () => {
    const { admin } = adminFalso({ config: { avisos_cliente_ativos: true, avisos_canal_id: CANAL }, candidatos: [CANDIDATO] });
    expect((await passadaDeVencimento(admin, ORG, DOMINGO_10H)).semAvisos).toBe("fora_do_horario");
    expect(enviar).not.toHaveBeenCalled();
  });

  it("⭐ dentro do horário: reserva, envia o texto e marca 'enviado'", async () => {
    const { admin, updates } = adminFalso({ config: { avisos_cliente_ativos: true, avisos_canal_id: CANAL }, candidatos: [CANDIDATO] });
    const r = await passadaDeVencimento(admin, ORG, SEGUNDA_10H);
    expect(r.avisos.enviados).toBe(1);
    const [, , entrada] = enviar.mock.calls[0]!;
    expect(entrada).toMatchObject({ conversation_id: "conversa-1", type: "text" });
    expect((entrada as { body: string }).body).toContain("vence em");
    expect(updates.at(-1)).toMatchObject({ status: "enviado", mensagem_id: "msg-1" });
  });

  it("número da API oficial: vai como MODELO, com as variáveis", async () => {
    canais.mockResolvedValue(canalCom({ exige_modelo: true }));
    const { admin } = adminFalso({ config: { avisos_cliente_ativos: true, avisos_canal_id: CANAL }, candidatos: [CANDIDATO] });
    await passadaDeVencimento(admin, ORG, SEGUNDA_10H);
    const [, , entrada] = enviar.mock.calls[0]!;
    expect(entrada).toMatchObject({ type: "template", template_name: "clinica_pacote_vencendo", template_language: "pt_BR" });
  });

  it("modelo não aprovado: NÃO envia e fica registrado com o motivo", async () => {
    canais.mockResolvedValue(canalCom({ exige_modelo: true, bloqueio: 'Modelo "x" ainda não aprovado na Meta' }));
    const { admin, updates } = adminFalso({ config: { avisos_cliente_ativos: true, avisos_canal_id: CANAL }, candidatos: [CANDIDATO] });
    const r = await passadaDeVencimento(admin, ORG, SEGUNDA_10H);
    expect(enviar).not.toHaveBeenCalled();
    expect(r.avisos.pulados).toBe(1);
    expect(updates.at(-1)).toMatchObject({ status: "pulado", motivo: "modelo_nao_aprovado" });
  });

  it("⭐ outra passada já reservou (unique): não envia de novo", async () => {
    const { admin } = adminFalso({
      config: { avisos_cliente_ativos: true, avisos_canal_id: CANAL },
      candidatos: [CANDIDATO],
      conflito: true,
    });
    const r = await passadaDeVencimento(admin, ORG, SEGUNDA_10H);
    expect(enviar).not.toHaveBeenCalled();
    expect(r.avisos).toEqual({ enviados: 0, falharam: 0, pulados: 0 });
  });

  it("envio que falha fica 'falhou' — sem reenvio automático", async () => {
    enviar.mockResolvedValue({ id: "msg-2", status: "failed", error_message: "número inválido" });
    const { admin, updates } = adminFalso({ config: { avisos_cliente_ativos: true, avisos_canal_id: CANAL }, candidatos: [CANDIDATO] });
    const r = await passadaDeVencimento(admin, ORG, SEGUNDA_10H);
    expect(r.avisos.falharam).toBe(1);
    expect(updates.at(-1)).toMatchObject({ status: "falhou", motivo: "número inválido" });
  });
});

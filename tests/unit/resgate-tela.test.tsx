import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ResgateTab } from "@/app/app/ai/followups/_components/ResgateTab";
import { textosIniciais, type CasoDoResgate } from "@/lib/resgate/mensagens";
import type { PainelDoResgate } from "@/lib/resgate/painel";

const usePessoas = vi.fn();
const useResumo = vi.fn();
vi.mock("@/hooks/followup/useResgate", () => ({
  usePessoasDoResgate: (g: string) => usePessoas(g),
  useResumoDoResgate: () => useResumo(),
}));

const usePainel = vi.fn();
const acoes = {
  comecar: vi.fn(),
  config: vi.fn(),
  mensagens: vi.fn(),
  modelos: vi.fn(),
  caso: vi.fn(),
  pausa: vi.fn(),
};
const acao = (mutate: unknown) => ({ mutate, isPending: false });
vi.mock("@/hooks/followup/useResgateEnvio", () => ({
  usePainelDoResgate: () => usePainel(),
  useComecarComTextos: () => acao(acoes.comecar),
  useSalvarConfig: () => acao(acoes.config),
  useSalvarMensagens: () => acao(acoes.mensagens),
  useCriarModelos: () => acao(acoes.modelos),
  useMudarCaso: () => acao(acoes.caso),
  usePausarResgate: () => acao(acoes.pausa),
}));

function painel(muda: (p: PainelDoResgate) => void = () => {}): PainelDoResgate {
  const textos = textosIniciais("capilar", "Clínica Exemplo");
  const caso = (c: CasoDoResgate) => ({
    ativo: false,
    salvo: true,
    mensagens: textos[c].map((m) => ({ ...m, modelo: { nome: "m", situacao: "APPROVED", motivo: null, categoria: "UTILITY" } })),
  });
  const p: PainelDoResgate = {
    clinica: "Clínica Exemplo",
    liberado: { modelos: false, envio: false },
    podeCriarModelos: true,
    numeros: [{ id: "n", nome: "Número 1", conectado: true, qualidade: "GREEN", limite: "TIER_250" }],
    config: {
      canalId: "n",
      velocidade: "normal",
      volumeManual: null,
      limiteInformado: null,
      custoCentavos: 90,
      custoUtilidadeCentavos: 35,
      incluirHumanoParado: false,
      assuntos: [],
      assuntoPadrao: "seu cabelo",
    },
    capacidade: null,
    fila: { prontos: { nunca: 100 }, andando: {}, humano_parado: 167 },
    pausa: null,
    casos: { avaliacao: caso("avaliacao"), parou: caso("parou"), nunca: caso("nunca") },
  };
  muda(p);
  return p;
}

const conta = (pessoas: number) => ({ pessoas, ultimos30Dias: 0, semNegocio: 0 });
const lista = (pessoas: unknown[]) => ({ data: { pages: [{ pessoas, proximo: null }] }, refetch: vi.fn() });
const maria = {
  id: "c1",
  nome: "Maria",
  telefone: null,
  conversaId: "conv-1",
  referencia: "2026-12-20T10:00:00Z",
  ultimaDaPessoa: null,
  ultimaDaClinica: null,
  negocio: "aberto",
};

beforeEach(() => {
  vi.clearAllMocks();
  usePainel.mockReturnValue({ data: painel() });
});
afterEach(cleanup);

describe("aba Resgate", () => {
  it("⭐ mostra as contagens e as pessoas, e não oferece envio nem ativação", () => {
    useResumo.mockReturnValue({ data: { grupos: { avaliacao: conta(9), parou: conta(480) }, agendaIntegrada: true } });
    usePessoas.mockReturnValue(lista([maria]));
    render(<ResgateTab />);
    expect(screen.getByText("Envios desligados.")).toBeTruthy();
    expect(screen.getByText("480")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Abrir conversa" }).getAttribute("href")).toBe("/app/inbox?id=conv-1");
    expect(screen.queryByRole("button", { name: /ligar|enviar/i })).toBeNull();
    // Fuso fixo: 10h UTC é 7h em São Paulo, no servidor e no navegador.
    expect(screen.getByText(/20\/12\/2026,? 07:00/)).toBeTruthy();
  });

  it("clicar em um caso troca a lista", () => {
    useResumo.mockReturnValue({ data: { grupos: {}, agendaIntegrada: true } });
    usePessoas.mockReturnValue(lista([]));
    render(<ResgateTab />);
    fireEvent.click(screen.getByRole("button", { name: /Nunca respondeu/ }));
    expect(usePessoas).toHaveBeenLastCalledWith("nunca");
  });

  it("“Nunca respondeu” não repete a coluna da última mensagem da clínica", () => {
    useResumo.mockReturnValue({ data: { grupos: {}, agendaIntegrada: true } });
    usePessoas.mockReturnValue(lista([maria]));
    render(<ResgateTab />);
    fireEvent.click(screen.getByRole("button", { name: /Nunca respondeu/ }));
    expect(screen.getAllByRole("columnheader", { name: "Última mensagem da clínica" })).toHaveLength(1);
  });

  it("sem agenda integrada, avisa; com erro, oferece tentar de novo", () => {
    useResumo.mockReturnValue({ data: { grupos: {}, agendaIntegrada: false } });
    usePessoas.mockReturnValue(lista([]));
    const { unmount } = render(<ResgateTab />);
    expect(screen.getByRole("note").textContent).toContain("não tem agenda integrada");
    unmount();
    useResumo.mockReturnValue({ isError: true, refetch: vi.fn() });
    render(<ResgateTab />);
    expect(screen.getByRole("button", { name: "Tentar de novo" })).toBeTruthy();
  });
});

describe("Mensagens e envio", () => {
  const abrir = (p: PainelDoResgate) => {
    useResumo.mockReturnValue({ data: { grupos: {}, agendaIntegrada: true } });
    usePessoas.mockReturnValue(lista([]));
    usePainel.mockReturnValue({ data: p });
    render(<ResgateTab />);
    fireEvent.click(screen.getByRole("button", { name: "Mensagens e envio" }));
  };

  it("⭐ sem os envios liberados, nenhum caso pode ser ligado e a tela diz o motivo", () => {
    abrir(painel());
    const botoes = screen.getAllByRole("button", { name: "Ligar envios" }) as HTMLButtonElement[];
    expect(botoes).toHaveLength(3);
    expect(botoes.every((b) => b.disabled)).toBe(true);
    expect(screen.getAllByText(/ainda não foram liberados/)).toHaveLength(3);
    expect(screen.getByText(/167 pessoas/)).toBeTruthy();
    expect(screen.getByText(/R\$\s94,50/)).toBeTruthy();
  });

  it("⭐ ligar pede confirmação com pessoas e custo antes de chamar o servidor", () => {
    abrir(painel((p) => void (p.liberado.envio = true)));
    fireEvent.click(screen.getAllByRole("button", { name: "Ligar envios" })[2]!);
    expect(acoes.caso).not.toHaveBeenCalled();
    const dialogo = screen.getByRole("alertdialog");
    expect(dialogo.textContent).toContain("100 pessoas");
    expect(dialogo.textContent).toMatch(/R\$\s94,50/);
    fireEvent.click(within(dialogo).getByRole("button", { name: "Ligar envios" }));
    expect(acoes.caso).toHaveBeenCalledWith({ caso: "nunca", ativo: true });
  });

  it("editar e salvar manda o texto novo; texto com problema não salva", () => {
    abrir(painel());
    const secao = within(screen.getByRole("region", { name: /Nunca respondeu/ }));
    const salvar = () => secao.getByRole("button", { name: "Salvar mensagens" }) as HTMLButtonElement;
    expect(salvar().disabled).toBe(true);
    fireEvent.change(secao.getByLabelText("Mensagem 1"), { target: { value: "Fale comigo, {nome}" } });
    expect(salvar().disabled).toBe(true);
    fireEvent.change(secao.getByLabelText("Mensagem 1"), { target: { value: "Oi, {nome}! Posso ajudar?" } });
    fireEvent.click(salvar());
    expect(acoes.mensagens.mock.calls[0]![0]).toMatchObject({
      caso: "nunca",
      mensagens: [{ passo: 1, texto: "Oi, {nome}! Posso ajudar?" }, { passo: 2 }, { passo: 3 }],
    });
  });

  it("⭐ escolher a categoria é por mensagem; a resposta da Meta aparece e diz como aceitar", () => {
    abrir(painel((p) => void (p.casos.nunca.mensagens[1]!.modelo!.categoria = "MARKETING")));
    const secao = within(screen.getByRole("region", { name: /Nunca respondeu/ }));
    expect(secao.getAllByText("Aprovada na Meta como utilidade")).toHaveLength(2);
    expect(secao.getByText("Aprovada na Meta como marketing")).toBeTruthy();
    expect(secao.getByText(/Você pediu utilidade e a Meta definiu marketing/)).toBeTruthy();
    fireEvent.change(secao.getAllByLabelText("Pedir à Meta como")[1]!, { target: { value: "MARKETING" } });
    fireEvent.click(secao.getByRole("button", { name: "Salvar mensagens" }));
    expect(acoes.mensagens.mock.calls[0]![0].mensagens.map((m: { categoria: string }) => m.categoria)).toEqual([
      "UTILITY",
      "MARKETING",
      "UTILITY",
    ]);
  });

  it("textos em tom de aviso entram no rascunho, com o exemplo da data, e só valem depois de salvar", () => {
    abrir(painel());
    const secao = within(screen.getByRole("region", { name: /Agendou avaliação/ }));
    fireEvent.click(secao.getByRole("button", { name: "Usar textos em tom de aviso" }));
    expect(acoes.mensagens).not.toHaveBeenCalled();
    expect(secao.getByText(/Sua avaliação marcada para 10\/01, às 14:00, não foi realizada/)).toBeTruthy();
    expect(secao.queryByRole("button", { name: "Usar textos em tom de aviso" })).toBeNull();
    fireEvent.click(secao.getByRole("button", { name: "Salvar mensagens" }));
    expect(acoes.mensagens.mock.calls[0]![0].mensagens[0].texto).toContain("{data}, às {hora}");
  });

  it("ligado: dá para pausar e desligar, e o texto fica travado; pausado: dá para retomar", () => {
    const ligado = (p: PainelDoResgate) => void (p.casos.nunca.ativo = true);
    abrir(painel(ligado));
    expect(screen.getByRole("status").textContent).toContain("Envios ligados");
    fireEvent.click(screen.getByRole("button", { name: "Pausar o Resgate" }));
    expect(acoes.pausa).toHaveBeenCalledWith(true);
    const secao = within(screen.getByRole("region", { name: /Nunca respondeu/ }));
    expect((secao.getByLabelText("Mensagem 1") as HTMLTextAreaElement).disabled).toBe(true);
    cleanup();
    abrir(painel((p) => { ligado(p); p.pausa = { motivo: "manual", detalhe: "Pausado pela equipe.", em: "2026-12-27T10:00:00Z" }; }));
    expect(screen.getByRole("status").textContent).toContain("Resgate pausado");
    fireEvent.click(screen.getByRole("button", { name: "Retomar o Resgate" }));
    expect(acoes.pausa).toHaveBeenLastCalledWith(false);
  });

  it("clínica nova começa pelos textos prontos, com um clique", () => {
    abrir(painel((p) => { for (const c of Object.values(p.casos)) c.salvo = false; }));
    fireEvent.click(screen.getByRole("button", { name: "Clínica capilar" }));
    const pedido = acoes.comecar.mock.calls[0]![0];
    expect(Object.keys(pedido.textos)).toEqual(["avaliacao", "parou", "nunca"]);
    expect(pedido.assuntos.assuntoPadrao).toBe("seu cabelo");
  });
});

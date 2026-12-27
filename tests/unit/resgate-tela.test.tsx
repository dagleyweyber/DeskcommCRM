import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ResgateTab } from "@/app/app/ai/followups/_components/ResgateTab";

const usePessoas = vi.fn();
const useResumo = vi.fn();
vi.mock("@/hooks/followup/useResgate", () => ({
  usePessoasDoResgate: (g: string) => usePessoas(g),
  useResumoDoResgate: () => useResumo(),
}));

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

afterEach(cleanup);

describe("aba Resgate", () => {
  it("⭐ mostra as contagens e as pessoas, e não oferece envio nem ativação", () => {
    useResumo.mockReturnValue({ data: { grupos: { avaliacao: conta(9), parou: conta(480) }, agendaIntegrada: true } });
    usePessoas.mockReturnValue(lista([maria]));
    render(<ResgateTab />);
    expect(screen.getByText("Só visualização.")).toBeTruthy();
    expect(screen.getByText("480")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Abrir conversa" }).getAttribute("href")).toBe("/app/inbox?id=conv-1");
    expect(screen.queryByRole("button", { name: /ativar|enviar/i })).toBeNull();
  });

  it("clicar em um caso troca a lista", () => {
    useResumo.mockReturnValue({ data: { grupos: {}, agendaIntegrada: true } });
    usePessoas.mockReturnValue(lista([]));
    render(<ResgateTab />);
    fireEvent.click(screen.getByRole("button", { name: /Nunca respondeu/ }));
    expect(usePessoas).toHaveBeenLastCalledWith("nunca");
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

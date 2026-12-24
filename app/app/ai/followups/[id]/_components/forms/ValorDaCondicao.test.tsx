import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/followup/useEtapasDeGatilho", () => ({
  useEtapasDeGatilho: () => ({
    carregando: false,
    etapas: [
      { stageId: "s-agendada", stageName: "Avaliação Agendada", pipelineId: "p1", pipelineName: "Padrão" },
      { stageId: "s-perdido", stageName: "Perdido", pipelineId: "p1", pipelineName: "Padrão" },
    ],
  }),
}));

import { ValorDaCondicao } from "./ValorDaCondicao";

describe("ValorDaCondicao", () => {
  it("etapa do funil: mostra o NOME da etapa e a frase com o nome, não o código", () => {
    render(<ValorDaCondicao campo="lead_stage" operador="eq" valor="s-agendada" onChange={() => {}} />);
    expect(screen.getAllByText(/Avaliação Agendada/).length).toBeGreaterThan(0);
    expect(screen.getByText(/O lead está na etapa .Avaliação Agendada./)).toBeTruthy();
    expect(screen.queryByText(/s-agendada/)).toBeNull();
  });

  it("etapa que não existe mais: avisa em vez de mostrar o código", () => {
    render(<ValorDaCondicao campo="lead_stage" operador="eq" valor="apagada-123" onChange={() => {}} />);
    expect(screen.getAllByText(/não existe mais|apagada ou arquivada/i).length).toBeGreaterThan(0);
  });

  it("sem etapa escolhida: avisa que a regra nunca é verdadeira", () => {
    render(<ValorDaCondicao campo="lead_stage" operador="eq" valor="" onChange={() => {}} />);
    expect(screen.getByText(/nunca é verdadeira/)).toBeTruthy();
  });

  it("outros campos continuam com caixa de texto", async () => {
    const onChange = vi.fn();
    render(<ValorDaCondicao campo="tag" operador="eq" valor="" onChange={onChange} />);
    await userEvent.type(screen.getByLabelText("Valor"), "a");
    expect(onChange).toHaveBeenCalledWith("a");
  });
});

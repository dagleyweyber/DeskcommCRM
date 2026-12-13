/**
 * Nó Ação — texto personalizado: grava só quando há texto; vazio mostra a frase em português
 * (e não a do Zod, em inglês) e mantém a última configuração válida.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ActionForm } from "./ActionForm";

function montar(onChange: (c: unknown) => void) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ActionForm config={{ mode: "custom_text", text: "Oi" }} onChange={onChange as never} />
    </QueryClientProvider>,
  );
}

describe("ActionForm — texto personalizado", () => {
  it("grava o texto digitado", () => {
    const onChange = vi.fn();
    montar(onChange);
    fireEvent.change(screen.getByLabelText("Mensagem"), { target: { value: "Olá, tudo bem?" } });
    expect(onChange).toHaveBeenLastCalledWith({ mode: "custom_text", text: "Olá, tudo bem?" });
  });

  it("texto vazio não grava e explica em português", () => {
    const onChange = vi.fn();
    montar(onChange);
    fireEvent.change(screen.getByLabelText("Mensagem"), { target: { value: "  " } });
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByText("Digite a mensagem que será enviada.")).toBeTruthy();
  });
});

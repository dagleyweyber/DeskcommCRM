/**
 * Excluir etapa: o início do fluxo não oferece o botão; as demais pedem confirmação e só
 * então chamam `onDelete`. O Radix AlertDialog precisa do mesmo remendo de jsdom do Select.
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it, vi } from "vitest";

import type { RFNode } from "@/lib/followup/graph-mappers";

import { NodeConfigPanel } from "./NodeConfigPanel";

beforeAll(() => {
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.setPointerCapture ??= () => {};
  Element.prototype.releasePointerCapture ??= () => {};
  Element.prototype.scrollIntoView ??= () => {};
});

const usuario = () => userEvent.setup({ delay: null });

const fim: RFNode = {
  id: "end-1",
  type: "end",
  position: { x: 0, y: 0 },
  data: { label: "Fim do fluxo", config: { outcome: "converted" } },
};
const gatilho: RFNode = {
  id: "trigger-1",
  type: "trigger",
  position: { x: 0, y: 0 },
  data: { label: "Início do fluxo", config: {} },
};

describe("NodeConfigPanel — excluir etapa", () => {
  it("não oferece exclusão sem onDelete (início do fluxo)", () => {
    render(<NodeConfigPanel node={gatilho} onChange={() => {}} />);
    expect(screen.queryByTestId("excluir-etapa")).toBeNull();
  });

  it("pede confirmação e só então exclui", async () => {
    const onDelete = vi.fn();
    const u = usuario();
    render(<NodeConfigPanel node={fim} onChange={() => {}} onDelete={onDelete} />);

    await u.click(screen.getByTestId("excluir-etapa"));
    expect(onDelete).not.toHaveBeenCalled();

    await u.click(await screen.findByTestId("excluir-etapa-confirmar"));
    expect(onDelete).toHaveBeenCalledTimes(1);
  });

  it("cancelar não exclui", async () => {
    const onDelete = vi.fn();
    const u = usuario();
    render(<NodeConfigPanel node={fim} onChange={() => {}} onDelete={onDelete} />);
    await u.click(screen.getByTestId("excluir-etapa"));
    await u.click(await screen.findByRole("button", { name: "Cancelar" }));
    expect(onDelete).not.toHaveBeenCalled();
  });
});

import { describe, expect, it } from "vitest";

import {
  ServicoNaoEncontrado,
  duracaoTotal,
  itensGravadosComoPedidos,
  resolverItens,
  resumoDoCompromisso,
  rotuloDaDuracao,
  salasEmComum,
  tipoCombinado,
} from "./servicos-combinados";
import type { TipoDeCompromisso } from "./tipos";

function tipo(id: string, over: Partial<TipoDeCompromisso> = {}): TipoDeCompromisso {
  return {
    id,
    organization_id: "org",
    name: `Serviço ${id}`,
    slug: id,
    duration_minutes: 30,
    buffer_before_minutes: 0,
    buffer_after_minutes: 0,
    minimum_notice_minutes: 60,
    booking_window_days: 30,
    slot_interval_minutes: null,
    location_kind: "in_person",
    location_detail: null,
    default_owner_user_id: null,
    is_active: true,
    ...over,
  };
}

const A = tipo("a", { name: "Eletroterapia Capilar", duration_minutes: 30, buffer_before_minutes: 5, buffer_after_minutes: 10 });
const B = tipo("b", { name: "Fotobiomodulação Capilar", duration_minutes: 45, buffer_before_minutes: 15, buffer_after_minutes: 20, minimum_notice_minutes: 120, booking_window_days: 14, slot_interval_minutes: 15 });
const MAPA = new Map([A, B].map((t) => [t.id, t] as const));

describe("resolverItens", () => {
  it("⭐ preserva a ORDEM pedida e usa a duração do cadastro quando não há ajuste", () => {
    const r = resolverItens([{ event_type_id: "b" }, { event_type_id: "a" }], MAPA);
    expect(r.map((i) => i.tipo.id)).toEqual(["b", "a"]);
    expect(r.map((i) => i.duration_minutes)).toEqual([45, 30]);
  });

  it("o ajuste de duração vale só para o item que o recebeu; o saldo do pacote acompanha", () => {
    const r = resolverItens([{ event_type_id: "a", duration_minutes: 50, saldo_id: "s1" }, { event_type_id: "b" }], MAPA);
    expect(r.map((i) => i.duration_minutes)).toEqual([50, 45]);
    expect(r.map((i) => i.saldo_id)).toEqual(["s1", null]);
  });

  it("serviço desconhecido falha com o id (a rota vira 422)", () => {
    expect(() => resolverItens([{ event_type_id: "x" }], MAPA)).toThrow(ServicoNaoEncontrado);
  });

  it("o mesmo serviço duas vezes é permitido (duas sessões na mesma visita)", () => {
    const r = resolverItens([{ event_type_id: "a" }, { event_type_id: "a" }], MAPA);
    expect(duracaoTotal(r)).toBe(60);
  });
});

describe("tipoCombinado — o que o motor de disponibilidade enxerga", () => {
  it("⭐ um serviço sem ajuste devolve o PRÓPRIO tipo (nada muda para quem agenda um serviço só)", () => {
    expect(tipoCombinado(resolverItens([{ event_type_id: "b" }], MAPA))).toBe(B);
  });

  it("um serviço COM ajuste de duração vira tipo novo, mantendo o passo da grade do cadastro", () => {
    const t = tipoCombinado(resolverItens([{ event_type_id: "a", duration_minutes: 90 }], MAPA));
    expect(t.duration_minutes).toBe(90);
    expect(t.slot_interval_minutes).toBe(30); // passo nulo = a duração do CADASTRO (30), não a do ajuste
  });

  it("⭐ vários: duração somada, folga antes do primeiro, folga depois do último", () => {
    const t = tipoCombinado(resolverItens([{ event_type_id: "a" }, { event_type_id: "b" }], MAPA));
    expect(t.duration_minutes).toBe(75);
    expect(t.buffer_before_minutes).toBe(5); // do A (primeiro)
    expect(t.buffer_after_minutes).toBe(20); // do B (último)
    expect(t.id).toBe("a");
    expect(t.name).toBe("Eletroterapia Capilar + Fotobiomodulação Capilar");
  });

  it("a regra mais restritiva vence: maior antecedência, menor janela de reserva", () => {
    const t = tipoCombinado(resolverItens([{ event_type_id: "a" }, { event_type_id: "b" }], MAPA));
    expect(t.minimum_notice_minutes).toBe(120);
    expect(t.booking_window_days).toBe(14);
  });

  it("passo da grade = o menor passo entre os serviços (quem não tem passo usa a duração)", () => {
    const t = tipoCombinado(resolverItens([{ event_type_id: "a" }, { event_type_id: "b" }], MAPA));
    expect(t.slot_interval_minutes).toBe(15); // A: 30 (duração), B: 15 → 15
  });

  it("lista vazia é erro de programação, não resultado silencioso", () => {
    expect(() => tipoCombinado([])).toThrow();
  });
});

describe("salasEmComum", () => {
  it("nenhum serviço restringe → null (qualquer sala serve)", () => {
    expect(salasEmComum([null, []])).toBeNull();
  });

  it("⭐ um restringe e o outro não → vale a restrição do que restringe", () => {
    expect(salasEmComum([["s1", "s2"], null])).toEqual(["s1", "s2"]);
  });

  it("interseção quando os dois restringem", () => {
    expect(salasEmComum([["s1", "s2"], ["s2", "s3"]])).toEqual(["s2"]);
  });

  it("⭐ interseção vazia = nenhuma sala atende a combinação (lista vazia, NÃO null)", () => {
    expect(salasEmComum([["s1"], ["s2"]])).toEqual([]);
  });
});

describe("itensGravadosComoPedidos", () => {
  it("ordena por position e mantém duração e pacote; ignora item cujo serviço foi apagado", () => {
    const pedidos = itensGravadosComoPedidos([
      { event_type_id: "b", position: 1, duration_minutes: 45, service_name: "B", saldo_id: "s9" },
      { event_type_id: null, position: 2, duration_minutes: 20, service_name: "Apagado", saldo_id: null },
      { event_type_id: "a", position: 0, duration_minutes: 30, service_name: "A", saldo_id: null },
    ]);
    expect(pedidos).toEqual([
      { event_type_id: "a", duration_minutes: 30, saldo_id: null },
      { event_type_id: "b", duration_minutes: 45, saldo_id: "s9" },
    ]);
  });
});

describe("resumoDoCompromisso / rotuloDaDuracao", () => {
  it("junta os serviços; sem itens usa o tipo ligado; por último o título", () => {
    expect(resumoDoCompromisso({ title: "T", servicos: [{ service_name: "A" }, { service_name: "B" }] })).toBe("A + B");
    expect(resumoDoCompromisso({ title: "T", servicos: [], calendar_event_types: { name: "Avaliação" } })).toBe("Avaliação");
    expect(resumoDoCompromisso({ title: "T" })).toBe("T");
  });

  it("duração como a recepção lê", () => {
    expect(rotuloDaDuracao(45)).toBe("45min");
    expect(rotuloDaDuracao(60)).toBe("1h");
    expect(rotuloDaDuracao(75)).toBe("1h15");
    expect(rotuloDaDuracao(125)).toBe("2h05");
  });
});

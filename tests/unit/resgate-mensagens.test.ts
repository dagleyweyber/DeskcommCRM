import { describe, expect, it } from "vitest";

import {
  CASOS_DO_RESGATE,
  componentesDoModelo,
  dataEHora,
  escolherAssunto,
  nomeParaSaudacao,
  problemaDaMensagem,
  textoPreenchido,
  textosDeAviso,
  textosIniciais,
  valoresDoModelo,
} from "@/lib/resgate/mensagens";
import { custoMaximo, pendenciasDoCaso, type PainelDoResgate } from "@/lib/resgate/painel";

describe("textos do Resgate", () => {
  it("os 18 textos prontos são válidos, levam o nome da clínica e os dias 1, 3 e 7", () => {
    for (const conjunto of ["capilar", "geral"] as const) {
      const textos = textosIniciais(conjunto, "Clínica Exemplo");
      for (const caso of CASOS_DO_RESGATE) {
        expect(textos[caso].map((m) => m.esperaDias)).toEqual([1, 2, 4]);
        expect(textos[caso][0]!.texto).toContain("Aqui é da Clínica Exemplo");
        for (const m of textos[caso]) expect(problemaDaMensagem(caso, m), m.texto).toBeNull();
      }
    }
  });

  it("⭐ vira modelo da Meta com exemplo por variável e botões de resposta", () => {
    const m = { texto: "Oi, {nome}! Falamos de {assunto}, {nome}?", botoes: ["Sim"] };
    expect(componentesDoModelo(m)).toEqual([
      {
        type: "BODY",
        text: "Oi, {{1}}! Falamos de {{2}}, {{1}}?",
        example: { body_text: [["Maria", "o seu tratamento"]] },
      },
      { type: "BUTTONS", buttons: [{ type: "QUICK_REPLY", text: "Sim" }] },
    ]);
    const valores = { nome: "Ana", assunto: "calvície" };
    expect(valoresDoModelo(m.texto, valores)).toEqual({ "1": "Ana", "2": "calvície" });
    expect(textoPreenchido(m.texto, valores)).toBe("Oi, Ana! Falamos de calvície, Ana?");
  });

  it.each([
    ["{nome}, tudo certo por aí?", "começar"],
    ["Queria falar com você, {nome}", "terminar"],
    ["Oi, {telefone}, tudo bem com você?", "Use só"],
    ["Oi, {nome}. Seu horário de {data} passou.", "Use só {nome} e {assunto}"],
    ["Oi, {nome} {assunto} ficou alguma dúvida?", "alguma palavra"],
  ])("recusa %s", (texto, trecho) => {
    expect(problemaDaMensagem("nunca", { texto, botoes: [], esperaDias: 1 })).toContain(trecho);
  });
});

describe("textos em tom de aviso", () => {
  it("⭐ são válidos, pedem utilidade e só a avaliação fala de data e hora", () => {
    for (const caso of CASOS_DO_RESGATE) {
      const textos = textosDeAviso(caso, "Clínica Exemplo");
      expect(textos).toHaveLength(3);
      for (const m of textos) {
        expect(problemaDaMensagem(caso, m), m.texto).toBeNull();
        expect(m.categoria).toBe("UTILITY");
        expect(/\{(data|hora)\}/.test(m.texto)).toBe(caso === "avaliacao");
      }
    }
  });

  it("a data sai no fuso da clínica", () => {
    expect(dataEHora("2026-12-29T01:30:00Z", "America/Sao_Paulo")).toEqual({ data: "28/12", hora: "22:30" });
    expect(dataEHora("2026-12-29T03:00:00Z", "America/Sao_Paulo")).toEqual({ data: "29/12", hora: "00:00" });
  });
});

describe("nome e assunto", () => {
  it.each([
    [{ name: "ANA PAULA" }, "Ana"],
    [{ name: "joão da silva" }, "João"],
    [{ name: null, display_name: "MaBel" }, "MaBel"],
    [{ display_name: "+55 84 99999-0000" }, "tudo bem"],
    [{ display_name: "✨Lu✨" }, "tudo bem"],
    [{ name: "Cliente 32" }, "tudo bem"],
    [{}, "tudo bem"],
  ])("%j → %s", (contato, esperado) => {
    expect(nomeParaSaudacao(contato)).toBe(esperado);
  });

  it("⭐ só usa assunto da lista que a pessoa citou; na dúvida, o padrão", () => {
    const lista = ["queda", "queda de cabelo", "transplante capilar"];
    const escolher = (falas: string[]) => escolherAssunto(lista, falas, "seu cabelo");
    expect(escolher(["Tenho QUEDA de cabelo faz anos"])).toBe("queda de cabelo");
    expect(escolher(["ok", "quanto é o transplante capilar?"])).toBe("transplante capilar");
    expect(escolher(["queda de cabelo ou transplante capilar?"])).toBe("seu cabelo");
    expect(escolher(["quero emagrecer"])).toBe("seu cabelo");
    expect(escolher([])).toBe("seu cabelo");
  });
});

describe("o que falta para ligar", () => {
  const painel = (): PainelDoResgate => {
    const caso = (c: (typeof CASOS_DO_RESGATE)[number]) => ({
      ativo: false,
      salvo: true,
      mensagens: textosIniciais("geral", "X")[c].map((m) => ({
        ...m,
        modelo: { nome: "m", situacao: "APPROVED", motivo: null, categoria: "UTILITY" },
      })),
    });
    return {
      clinica: "X",
      liberado: { modelos: true, envio: true },
      podeCriarModelos: true,
      numeros: [{ id: "n", nome: "N", conectado: true, qualidade: "GREEN", limite: "TIER_250" }],
      config: {
        canalId: "n",
        velocidade: "normal",
        volumeManual: null,
        limiteInformado: null,
        custoCentavos: 35,
        custoUtilidadeCentavos: 5,
        incluirHumanoParado: false,
        assuntos: [],
        assuntoPadrao: "x",
      },
      capacidade: null,
      fila: { prontos: {}, andando: {}, humano_parado: 0 },
      pausa: null,
      casos: { avaliacao: caso("avaliacao"), parou: caso("parou"), nunca: caso("nunca") },
    };
  };

  it("⭐ tudo certo não falta nada; cada trava aparece sozinha", () => {
    expect(pendenciasDoCaso(painel(), "nunca")).toEqual([]);
    const sem = (muda: (p: PainelDoResgate) => void) => {
      const p = painel();
      muda(p);
      return pendenciasDoCaso(p, "nunca");
    };
    expect(sem((p) => void (p.liberado.envio = false))[0]).toContain("não foram liberados");
    expect(sem((p) => void (p.config.custoUtilidadeCentavos = null))[0]).toContain("preço de utilidade");
    expect(sem((p) => void (p.numeros[0]!.qualidade = "RED"))[0]).toContain("vermelha");
    expect(sem((p) => void (p.casos.nunca.mensagens[1]!.modelo!.situacao = "PENDING"))[0]).toContain("aprovadas");
    expect(sem((p) => void (p.config.canalId = null))[0]).toContain("número");
  });

  it("custo máximo: 9 em cada 10 pessoas, cada mensagem no preço da categoria dela", () => {
    const p = painel();
    p.fila.prontos.nunca = 100;
    expect(custoMaximo(p, "nunca")).toEqual({ pessoas: 90, centavos: 90 * 15 });
    p.casos.nunca.mensagens[2]!.categoria = "MARKETING";
    expect(custoMaximo(p, "nunca")!.centavos).toBe(90 * 45);
    p.config.custoCentavos = null;
    expect(custoMaximo(p, "nunca")).toBeNull();
    expect(pendenciasDoCaso(p, "nunca")).toEqual(["Informe o preço de marketing para ver o custo."]);
  });

  it("⭐ pedida como utilidade e aprovada como marketing: não liga, e o custo já conta marketing", () => {
    const p = painel();
    p.fila.prontos.nunca = 100;
    p.casos.nunca.mensagens[0]!.modelo!.categoria = "MARKETING";
    expect(pendenciasDoCaso(p, "nunca")[0]).toContain("aprovou uma mensagem como marketing");
    expect(custoMaximo(p, "nunca")!.centavos).toBe(90 * 45);
    p.casos.nunca.mensagens[0]!.categoria = "MARKETING";
    expect(pendenciasDoCaso(p, "nunca")).toEqual([]);
  });
});

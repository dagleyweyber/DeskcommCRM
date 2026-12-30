import { describe, expect, it } from "vitest";

import {
  agruparParecidas,
  chaveDeSemelhanca,
  grupoDaTag,
  montarLinhas,
  sugeridasDepoisDaTroca,
  textosDoJson,
  validarDestino,
  validarNovaTag,
} from "@/lib/tags/gestao";

describe("tela de Tags — regras puras (0264)", () => {
  it("tag de grupo conhecido é do sistema; tag comum e grupo desconhecido não", () => {
    expect(grupoDaTag("origem:meta-ads")).toBe("Origem");
    expect(grupoDaTag("campanha:BLACK FRIDAY")).toBe("Campanha");
    expect(grupoDaTag("temperatura:frio")).toBe("Temperatura");
    expect(grupoDaTag("AGENDA CLARA")).toBeNull();
    expect(grupoDaTag("cliente:vip")).toBeNull();
  });

  it("renomear: limpa espaços, recusa vazio, igual, nome reservado e longo demais", () => {
    const existentes = new Set(["AGENDA CLARA", "agenda clara"]);
    expect(validarDestino("x", "  nova   tag ", existentes)).toEqual({ ok: true, nome: "nova tag", juntar: false });
    expect(validarDestino("x", "   ", existentes).ok).toBe(false);
    expect(validarDestino("x", "x", existentes).ok).toBe(false);
    expect(validarDestino("x", "origem:google", existentes).ok).toBe(false);
    expect(validarDestino("x", "a".repeat(61), existentes).ok).toBe(false);
  });

  it("nome que já existe vira JUNTAR (e aí o teto de tamanho não vale, a tag já está lá)", () => {
    const longa = "b".repeat(70);
    expect(validarDestino("AGENDA CLARA", "agenda clara", new Set(["agenda clara"]))).toEqual({
      ok: true,
      nome: "agenda clara",
      juntar: true,
    });
    expect(validarDestino("x", longa, new Set([longa]))).toMatchObject({ ok: true, juntar: true });
  });

  it("parecidas: ignora maiúscula, acento e _/-/espaço; não mistura tag automática", () => {
    expect(chaveDeSemelhanca("AGENDA_RECEPÇÃO")).toBe(chaveDeSemelhanca("agenda recepcao"));
    const r = agruparParecidas(["AGENDA CLARA", "agenda-clara", "VIP", "origem:vip", "vip"]);
    expect(r.get("AGENDA CLARA")).toEqual(["agenda-clara"]);
    expect(r.get("VIP")).toEqual(["vip"]);
    expect(r.has("origem:vip")).toBe(false);
  });

  it("acha a tag em qualquer canto do JSON da configuração, só com o nome exato", () => {
    const textos = textosDoJson({ actions: [{ type: "add_tag", config: { tags: ["vip", "quente"] } }], n: 3 });
    expect(textos.has("vip")).toBe(true);
    expect(textos.has("VIP")).toBe(false);
  });

  it("monta as linhas com grupo, parecidas e onde a tag é usada", () => {
    const uso = { tipo: "campanha" as const, id: "c1", nome: "Black", href: "/app/campaigns" };
    const linhas = montarLinhas(
      [
        { tag: "vip", contatos: 3, negocios: 1, conversas: 0 },
        { tag: "VIP", contatos: 1, negocios: 0, conversas: 0 },
        { tag: "origem:instagram", contatos: 0, negocios: 9, conversas: 0 },
      ],
      [{ uso, textos: new Set(["vip"]) }],
    );
    const por = (t: string) => linhas.find((l) => l.tag === t);
    expect(por("vip")).toMatchObject({ grupo: null, parecidas: ["VIP"], usos: [uso], sugerida: false });
    expect(por("VIP")!.usos).toEqual([]);
    expect(por("origem:instagram")).toMatchObject({ grupo: "Origem", parecidas: [] });
  });

  it("tag criada aparece mesmo sem uso (zerada) e marcada como sugerida", () => {
    const linhas = montarLinhas([{ tag: "vip", contatos: 2, negocios: 0, conversas: 0 }], [], ["vip", "retorno"]);
    expect(linhas.map((l) => l.tag).sort()).toEqual(["retorno", "vip"]);
    expect(linhas.find((l) => l.tag === "retorno")).toMatchObject({ contatos: 0, negocios: 0, conversas: 0, sugerida: true });
    expect(linhas.find((l) => l.tag === "vip")).toMatchObject({ contatos: 2, sugerida: true });
  });

  it("criar: minúscula, sem nome do sistema, até 40 letras, sem repetir, no máximo 50", () => {
    expect(validarNovaTag("  Cliente   VIP ", new Set())).toEqual({ ok: true, nome: "cliente vip" });
    expect(validarNovaTag("  ", new Set()).ok).toBe(false);
    expect(validarNovaTag("origem:google", new Set()).ok).toBe(false);
    expect(validarNovaTag("a".repeat(41), new Set()).ok).toBe(false);
    expect(validarNovaTag("VIP", new Set(["vip"])).ok).toBe(false);
    const cheias = new Set(Array.from({ length: 50 }, (_, i) => `t${i}`));
    expect(validarNovaTag("nova", cheias).ok).toBe(false);
  });

  it("renomear/apagar leva a sugestão junto; nome que não cabe só tira a antiga", () => {
    expect(sugeridasDepoisDaTroca(["a", "vip", "b"], "vip", "cliente vip")).toEqual(["a", "cliente vip", "b"]);
    expect(sugeridasDepoisDaTroca(["a", "vip"], "vip", null)).toEqual(["a"]);
    expect(sugeridasDepoisDaTroca(["a", "vip"], "vip", "a")).toEqual(["a"]);
    expect(sugeridasDepoisDaTroca(["vip"], "vip", "VIP")).toEqual([]);
    expect(sugeridasDepoisDaTroca(["a"], "outra", null)).toEqual(["a"]);
  });
});

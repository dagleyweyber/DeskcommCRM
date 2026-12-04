import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  INTERVALO_MIN_ENTRE_RECARGAS_MS,
  OCIOSO_MS,
  decidirRecarga,
  type Sinais,
} from "@/lib/versao/decidir-recarga";

const AGORA = 1_800_000_000_000;

function sinais(parcial: Partial<Sinais> = {}): Sinais {
  return {
    versaoDaAba: "abc1234",
    versaoDoServidor: "def5678",
    oculta: false,
    ociosoHaMs: 0,
    digitando: false,
    ultimaRecargaEm: null,
    agora: AGORA,
    ...parcial,
  };
}

describe("decidirRecarga — quando a aba antiga se atualiza sozinha", () => {
  it("mesma versão: nada", () => {
    expect(decidirRecarga(sinais({ versaoDoServidor: "abc1234", oculta: true }))).toBe("nada");
  });

  it("sem resposta do servidor: nada (não recarrega no escuro)", () => {
    expect(decidirRecarga(sinais({ versaoDoServidor: null, oculta: true }))).toBe("nada");
  });

  it("build de dev (aba ou servidor): nunca recarrega", () => {
    expect(decidirRecarga(sinais({ versaoDaAba: "dev", oculta: true }))).toBe("nada");
    expect(decidirRecarga(sinais({ versaoDoServidor: "dev", oculta: true }))).toBe("nada");
  });

  it("versão nova e aba escondida: recarrega (ninguém está olhando)", () => {
    expect(decidirRecarga(sinais({ oculta: true }))).toBe("recarregar");
  });

  it("versão nova e ninguém mexe há OCIOSO_MS: recarrega (computador da recepção)", () => {
    expect(decidirRecarga(sinais({ ociosoHaMs: OCIOSO_MS }))).toBe("recarregar");
    expect(decidirRecarga(sinais({ ociosoHaMs: OCIOSO_MS - 1 }))).toBe("avisar");
  });

  it("alguém digitando: só avisa, mesmo com a aba escondida e ociosa", () => {
    expect(decidirRecarga(sinais({ digitando: true, oculta: true, ociosoHaMs: OCIOSO_MS * 10 }))).toBe(
      "avisar",
    );
  });

  it("recarregou há pouco e a versão ainda não bate: para de recarregar (anti-laço)", () => {
    const recente = AGORA - INTERVALO_MIN_ENTRE_RECARGAS_MS + 1;
    expect(decidirRecarga(sinais({ oculta: true, ultimaRecargaEm: recente }))).toBe("avisar");
  });

  it("a trava anti-laço expira: depois do intervalo volta a recarregar", () => {
    const antiga = AGORA - INTERVALO_MIN_ENTRE_RECARGAS_MS;
    expect(decidirRecarga(sinais({ oculta: true, ultimaRecargaEm: antiga }))).toBe("recarregar");
  });

  it("aba visível, em uso: avisa (faixa com 'Atualizar agora')", () => {
    expect(decidirRecarga(sinais())).toBe("avisar");
  });
});

/**
 * A versão tem que chegar ao bundle. Se o ARG sumir do estágio de build do
 * Dockerfile (ou vier depois do `pnpm build`), toda imagem sai com "dev" e a
 * recarga automática fica desligada EM SILÊNCIO — nenhum outro teste percebe.
 */
describe("a versão da imagem chega ao bundle", () => {
  const raiz = join(__dirname, "..", "..");

  it("Dockerfile declara ARG APP_VERSION no estágio de build, antes do `pnpm build`", () => {
    const docker = readFileSync(join(raiz, "Dockerfile"), "utf8");
    const estagioBuild = docker.slice(docker.indexOf("AS build"), docker.indexOf("AS runner"));
    const arg = estagioBuild.indexOf("ARG APP_VERSION");
    const build = estagioBuild.indexOf("RUN pnpm build");
    expect(arg).toBeGreaterThan(-1);
    expect(build).toBeGreaterThan(arg);
  });

  it("next.config grava APP_VERSION em DESKCOMM_VERSAO_DO_BUILD", () => {
    const config = readFileSync(join(raiz, "next.config.ts"), "utf8");
    expect(config).toMatch(/DESKCOMM_VERSAO_DO_BUILD:\s*process\.env\.APP_VERSION/);
  });

  it("o CI passa APP_VERSION para o build da imagem", () => {
    const wf = readFileSync(join(raiz, ".github", "workflows", "publish-image.yml"), "utf8");
    expect(wf).toMatch(/APP_VERSION=\$\{\{ steps\.ver\.outputs\.value \}\}/);
  });
});

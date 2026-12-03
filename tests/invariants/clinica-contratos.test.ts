import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";

import { beforeAll, describe, expect, it } from "vitest";

/**
 * Contrato da clínica (migration 0230) contra o Postgres do `pnpm test:db`,
 * com o papel `authenticated` e JWT simulado. Prova o que não pode depender da
 * tela nem da rota (ADR-0006):
 *
 *  - rascunho: gerente escreve, atendente não; 1 rascunho por modelo;
 *  - publicar: só o dono; versão PUBLICADA nunca muda nem some (vale até para
 *    o service role) — exceto na cascata da org inteira;
 *  - registrar contrato: só com versão publicada, venda aguardando contrato e o
 *    PDF existindo no bucket com o nome que o hash exige; gerar de novo cancela
 *    o anterior não enviado; enviado bloqueia;
 *  - contrato e eventos imutáveis; escrita direta barrada; módulo e isolamento.
 */

const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error("TEST_DB_CONTAINER not set — run this suite via `pnpm test:db` (scripts/test-db.sh)");
}
const containerName: string = container;

function sql(script: string): string {
  return execFileSync(
    "docker",
    ["exec", "-i", containerName, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-tA", "-f", "-"],
    { input: script, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] },
  ).trim();
}

function prefixo(userId: string): string {
  return `
    set role authenticated;
    select set_config('request.jwt.claims', '{"sub":"${userId}","role":"authenticated"}', false);
  `;
}

function comoUsuario(userId: string, consulta: string): string {
  const linhas = sql(prefixo(userId) + consulta).split("\n");
  return linhas[linhas.length - 1] ?? "";
}

function erro(comando: string, userId?: string): string {
  try {
    sql((userId ? prefixo(userId) : "") + comando);
    return "";
  } catch (e) {
    const err = e as { stderr?: string; message?: string };
    return String(err.stderr ?? err.message ?? e);
  }
}

const ORG_A = "c1ca0000-0000-4000-8000-0000000000e1";
const ORG_B = "c1ca0000-0000-4000-8000-0000000000e2";
const A_DONO = "c1ca0000-1111-4000-8000-0000000000e1";
const A_GERENTE = "c1ca0000-1111-4000-8000-0000000000e2";
const A_ATENDENTE = "c1ca0000-1111-4000-8000-0000000000e3";
const A_LEITOR = "c1ca0000-1111-4000-8000-0000000000e4";
const B_DONO = "c1ca0000-1111-4000-8000-0000000000f1";
const SERV = "c1ca0000-2222-4000-8000-0000000000e1";
const PACOTE = "c1ca0000-4444-4000-8000-0000000000e1";
const PRODUTO = "c1ca0000-3333-4000-8000-0000000000e1";
const CONTATO = "c1ca0000-5555-4000-8000-0000000000e1";
const PRECO = 10 * 10000;

const CLAUSULA = "Declaro que aceito assinar este contrato por meio eletrônico, nos termos da MP 2.200-2/2001.";
const dadosRascunho = (nome: string, corpo = "# Contrato\n\nCliente: {{cliente.nome}}") =>
  JSON.stringify({ nome, corpo, clausula_aceite: CLAUSULA });

const salvar = (org: string, modelo: string | null, dados: string) =>
  `select public.fn_clinica_salvar_rascunho_contrato('${org}', ${modelo ? `'${modelo}'` : "null"}, '${dados}'::jsonb);`;
const publicar = (modelo: string) => `select public.fn_clinica_publicar_modelo_contrato('${ORG_A}', '${modelo}');`;

/** Cria e publica um modelo; devolve { modelo, versao }. */
function modeloPublicado(nome: string): { modelo: string; versao: string } {
  const r = JSON.parse(comoUsuario(A_GERENTE, salvar(ORG_A, null, dadosRascunho(nome)))) as {
    modelo_id: string;
    versao_id: string;
  };
  comoUsuario(A_DONO, publicar(r.modelo_id));
  return { modelo: r.modelo_id, versao: r.versao_id };
}

/** Venda de pacote aguardando contrato, criada pela função da 0229. */
function vendaAguardandoContrato(): string {
  const dados = {
    idempotency_key: randomUUID(),
    contact_id: CONTATO,
    itens: [{ tipo: "pacote", ref_id: PACOTE, quantidade: 1 }],
    pagamentos: [{ forma: "pix", valor_cents: PRECO, parcelas: 1 }],
  };
  const r = JSON.parse(
    comoUsuario(A_ATENDENTE, `select public.fn_clinica_criar_venda('${ORG_A}', '${JSON.stringify(dados)}'::jsonb);`),
  ) as { id: string; status: string };
  expect(r.status).toBe("aguardando_contrato");
  return r.id;
}

const sha = () => randomUUID().replace(/-/g, "").padEnd(64, "0").slice(0, 64);

/** Simula o upload que o servidor faz antes de registrar. */
function subirPdf(venda: string, hash: string): void {
  sql(`insert into storage.objects (bucket_id, name) values ('contratos', '${ORG_A}/${venda}/${hash}.pdf');`);
}

const registrar = (venda: string, contrato: string, versao: string, hash: string) =>
  `select public.fn_clinica_registrar_contrato('${ORG_A}', '${venda}', '${contrato}', '${versao}', '${hash}', 12345);`;

beforeAll(() => {
  sql(`
    insert into auth.users (id, email) values
      ('${A_DONO}', 'clinica-contrato-a-dono@invariant.test'),
      ('${A_GERENTE}', 'clinica-contrato-a-gerente@invariant.test'),
      ('${A_ATENDENTE}', 'clinica-contrato-a-atendente@invariant.test'),
      ('${A_LEITOR}', 'clinica-contrato-a-leitor@invariant.test'),
      ('${B_DONO}', 'clinica-contrato-b-dono@invariant.test')
      on conflict (id) do nothing;
    insert into public.organizations (id, slug, legal_name, display_name) values
      ('${ORG_A}', 'clinica-contrato-inv-a', 'Clinica Contrato A', 'Clinica Contrato A'),
      ('${ORG_B}', 'clinica-contrato-inv-b', 'Clinica Contrato B', 'Clinica Contrato B')
      on conflict (id) do nothing;
    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
      ('${A_DONO}', '${ORG_A}', 'admin', now()),
      ('${A_GERENTE}', '${ORG_A}', 'manager', now()),
      ('${A_ATENDENTE}', '${ORG_A}', 'agent', now()),
      ('${A_LEITOR}', '${ORG_A}', 'viewer', now()),
      ('${B_DONO}', '${ORG_B}', 'admin', now())
      on conflict do nothing;
    insert into public.organization_modules (organization_id, module) values ('${ORG_A}', 'clinica_pacotes')
      on conflict (organization_id, module) do nothing;
    insert into public.calendar_event_types (id, organization_id, name, slug) values
      ('${SERV}', '${ORG_A}', 'Laser', 'contrato-inv-laser') on conflict (id) do nothing;
    insert into public.clinica_pacote_modelos (id, organization_id, nome, validade_dias) values
      ('${PACOTE}', '${ORG_A}', 'Laser 10', 365) on conflict (id) do nothing;
    insert into public.clinica_pacote_modelo_itens
      (organization_id, modelo_id, event_type_id, quantidade, preco_unitario_cents) values
      ('${ORG_A}', '${PACOTE}', '${SERV}', 10, 10000) on conflict do nothing;
    insert into public.clinica_produtos (id, organization_id, nome, revenda, preco_venda_cents) values
      ('${PRODUTO}', '${ORG_A}', 'Protetor', true, 5000) on conflict (id) do nothing;
    insert into public.contacts (id, organization_id, name, cpf_hash, cpf_encrypted, birthdate) values
      ('${CONTATO}', '${ORG_A}', 'Paciente do contrato', '${"c".repeat(64)}', '\\x01ff', '1990-01-01')
      on conflict (id) do nothing;
  `);
});

describe("rascunho e publicação", () => {
  it("gerente cria o modelo com a versão 1 em rascunho; atendente não", () => {
    const r = JSON.parse(comoUsuario(A_GERENTE, salvar(ORG_A, null, dadosRascunho("Contrato padrão")))) as {
      versao: number;
    };
    expect(r.versao).toBe(1);
    expect(erro(salvar(ORG_A, null, dadosRascunho("Do atendente")), A_ATENDENTE)).toContain("row-level security");
  });

  it("salvar de novo atualiza o MESMO rascunho (não cria versão)", () => {
    const r = JSON.parse(comoUsuario(A_GERENTE, salvar(ORG_A, null, dadosRascunho("Rascunho único")))) as {
      modelo_id: string;
    };
    comoUsuario(A_GERENTE, salvar(ORG_A, r.modelo_id, dadosRascunho("Rascunho único", "# Texto novo")));
    expect(sql(`select count(*), max(corpo) from public.clinica_contrato_modelo_versoes where modelo_id = '${r.modelo_id}';`)).toBe(
      "1|# Texto novo",
    );
  });

  it("gerente não publica; dono publica", () => {
    const r = JSON.parse(comoUsuario(A_GERENTE, salvar(ORG_A, null, dadosRascunho("Para publicar")))) as {
      modelo_id: string;
    };
    expect(erro(publicar(r.modelo_id), A_GERENTE)).toContain("clinica_sem_permissao");
    expect(JSON.parse(comoUsuario(A_DONO, publicar(r.modelo_id))).versao).toBe(1);
    expect(sql(`select status, publicada_por from public.clinica_contrato_modelo_versoes where modelo_id = '${r.modelo_id}';`)).toBe(
      `publicada|${A_DONO}`,
    );
  });

  it("gerente não consegue gravar versão já como publicada (policy)", () => {
    const r = JSON.parse(comoUsuario(A_GERENTE, salvar(ORG_A, null, dadosRascunho("Atalho")))) as { modelo_id: string };
    expect(
      erro(
        `insert into public.clinica_contrato_modelo_versoes (organization_id, modelo_id, versao, corpo, clausula_aceite, status, publicada_em)
         values ('${ORG_A}', '${r.modelo_id}', 9, 'x', '${CLAUSULA}', 'publicada', now());`,
        A_GERENTE,
      ),
    ).toContain("row-level security");
  });

  it("depois de publicada, salvar abre a versão 2 em rascunho", () => {
    const { modelo } = modeloPublicado("Versionado");
    expect(JSON.parse(comoUsuario(A_GERENTE, salvar(ORG_A, modelo, dadosRascunho("Versionado", "# v2")))).versao).toBe(2);
  });

  it("versão publicada NÃO muda nem some — nem para o service role", () => {
    const { versao } = modeloPublicado("Imutável");
    expect(erro(`update public.clinica_contrato_modelo_versoes set corpo = 'trocado' where id = '${versao}';`)).toContain(
      "clinica_versao_publicada_imutavel",
    );
    expect(erro(`delete from public.clinica_contrato_modelo_versoes where id = '${versao}';`)).toContain(
      "clinica_versao_publicada_imutavel",
    );
  });
});

describe("registrar contrato", () => {
  it("sem o PDF no bucket: recusa", () => {
    const venda = vendaAguardandoContrato();
    const { versao } = modeloPublicado("Sem PDF");
    expect(erro(registrar(venda, randomUUID(), versao, sha()), A_ATENDENTE)).toContain("clinica_contrato_pdf_ausente");
  });

  it("com o PDF no bucket: grava contrato 'gerado' e o evento", () => {
    const venda = vendaAguardandoContrato();
    const { versao } = modeloPublicado("Com PDF");
    const hash = sha();
    const contrato = randomUUID();
    subirPdf(venda, hash);
    comoUsuario(A_ATENDENTE, registrar(venda, contrato, versao, hash));
    expect(sql(`select status, pdf_path, pdf_sha256 from public.clinica_contratos where id = '${contrato}';`)).toBe(
      `gerado|${ORG_A}/${venda}/${hash}.pdf|${hash}`,
    );
    expect(sql(`select string_agg(tipo, ',') from public.clinica_contrato_eventos where contrato_id = '${contrato}';`)).toBe("gerado");
  });

  it("versão em rascunho não serve", () => {
    const venda = vendaAguardandoContrato();
    const r = JSON.parse(comoUsuario(A_GERENTE, salvar(ORG_A, null, dadosRascunho("Só rascunho")))) as { versao_id: string };
    const hash = sha();
    subirPdf(venda, hash);
    expect(erro(registrar(venda, randomUUID(), r.versao_id, hash), A_ATENDENTE)).toContain("clinica_contrato_versao_invalida");
  });

  it("gerar de novo cancela o anterior (fica na trilha) e deixa um só vivo", () => {
    const venda = vendaAguardandoContrato();
    const { versao } = modeloPublicado("Regerar");
    const [h1, h2] = [sha(), sha()];
    const [c1, c2] = [randomUUID(), randomUUID()];
    subirPdf(venda, h1);
    subirPdf(venda, h2);
    comoUsuario(A_ATENDENTE, registrar(venda, c1, versao, h1));
    comoUsuario(A_ATENDENTE, registrar(venda, c2, versao, h2));
    expect(sql(`select string_agg(status, ',' order by created_at) from public.clinica_contratos where venda_id = '${venda}';`)).toBe(
      "cancelado,gerado",
    );
    expect(sql(`select count(*) from public.clinica_contrato_eventos where contrato_id = '${c1}' and tipo = 'cancelado';`)).toBe("1");
  });

  it("contrato já enviado bloqueia gerar de novo", () => {
    const venda = vendaAguardandoContrato();
    const { versao } = modeloPublicado("Enviado");
    const [h1, h2] = [sha(), sha()];
    const c1 = randomUUID();
    subirPdf(venda, h1);
    subirPdf(venda, h2);
    comoUsuario(A_ATENDENTE, registrar(venda, c1, versao, h1));
    sql(`update public.clinica_contratos set status = 'enviado' where id = '${c1}';`);
    expect(erro(registrar(venda, randomUUID(), versao, h2), A_ATENDENTE)).toContain("clinica_contrato_ja_enviado");
  });

  it("venda que não está aguardando contrato: recusa", () => {
    const dados = {
      idempotency_key: randomUUID(),
      contact_id: CONTATO,
      itens: [{ tipo: "produto", ref_id: PRODUTO, quantidade: 1 }],
      pagamentos: [{ forma: "pix", valor_cents: 5000, parcelas: 1 }],
    };
    const venda = (
      JSON.parse(comoUsuario(A_ATENDENTE, `select public.fn_clinica_criar_venda('${ORG_A}', '${JSON.stringify(dados)}'::jsonb);`)) as {
        id: string;
      }
    ).id;
    const { versao } = modeloPublicado("Venda confirmada");
    const hash = sha();
    subirPdf(venda, hash);
    expect(erro(registrar(venda, randomUUID(), versao, hash), A_ATENDENTE)).toContain("clinica_venda_estado_invalido");
  });

  it("leitor não registra contrato", () => {
    expect(erro(registrar(randomUUID(), randomUUID(), randomUUID(), sha()), A_LEITOR)).toContain("clinica_sem_permissao");
  });
});

describe("imutabilidade e escrita direta", () => {
  it("PDF e hash do contrato não mudam; evento não muda nem some", () => {
    const venda = vendaAguardandoContrato();
    const { versao } = modeloPublicado("Trilha");
    const hash = sha();
    const contrato = randomUUID();
    subirPdf(venda, hash);
    comoUsuario(A_ATENDENTE, registrar(venda, contrato, versao, hash));
    expect(erro(`update public.clinica_contratos set pdf_sha256 = '${sha()}' where id = '${contrato}';`)).toContain(
      "clinica_contrato_imutavel",
    );
    expect(erro(`update public.clinica_contrato_eventos set tipo = 'assinado' where contrato_id = '${contrato}';`)).toContain(
      "clinica_contrato_evento_imutavel",
    );
    expect(erro(`delete from public.clinica_contrato_eventos where contrato_id = '${contrato}';`)).toContain(
      "clinica_contrato_evento_imutavel",
    );
  });

  it("atendente não insere contrato direto", () => {
    expect(
      erro(
        `insert into public.clinica_contratos (organization_id, venda_id, contact_id, modelo_versao_id, pdf_path, pdf_sha256, pdf_bytes)
         values ('${ORG_A}', gen_random_uuid(), '${CONTATO}', gen_random_uuid(), 'x', '${sha()}', 1);`,
        A_ATENDENTE,
      ),
    ).toContain("permission denied");
  });

  it("anon não executa o registro", () => {
    expect(
      sql(
        `select has_function_privilege('anon', 'public.fn_clinica_registrar_contrato(uuid, uuid, uuid, uuid, text, integer)', 'EXECUTE');`,
      ),
    ).toBe("f");
  });

  it("bucket `contratos` é privado", () => {
    expect(sql(`select public from storage.buckets where id = 'contratos';`)).toBe("f");
  });
});

describe("módulo, isolamento e cascata da org", () => {
  it("dono de B não lê modelos nem contratos de A", () => {
    expect(comoUsuario(B_DONO, `select count(*) from public.clinica_contrato_modelos;`)).toBe("0");
    expect(comoUsuario(B_DONO, `select count(*) from public.clinica_contratos;`)).toBe("0");
  });

  it("dono de B não cria modelo na própria org: B não contratou o módulo", () => {
    expect(erro(salvar(ORG_B, null, dadosRascunho("De B")), B_DONO)).toContain("row-level security");
  });

  it("apagar a org inteira leva a versão publicada junto (única exceção)", () => {
    const orgC = randomUUID();
    const modelo = randomUUID();
    sql(`
      insert into public.organizations (id, slug, legal_name, display_name)
        values ('${orgC}', 'clinica-contrato-inv-${orgC.slice(0, 8)}', 'C', 'C');
      insert into public.clinica_contrato_modelos (id, organization_id, nome) values ('${modelo}', '${orgC}', 'M');
      insert into public.clinica_contrato_modelo_versoes
        (organization_id, modelo_id, versao, corpo, clausula_aceite, status, publicada_em)
        values ('${orgC}', '${modelo}', 1, 'x', '${CLAUSULA}', 'publicada', now());
    `);
    expect(erro(`delete from public.organizations where id = '${orgC}';`)).toBe("");
    expect(sql(`select count(*) from public.clinica_contrato_modelo_versoes where organization_id = '${orgC}';`)).toBe("0");
  });
});

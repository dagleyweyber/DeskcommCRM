import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";

import { beforeAll, describe, expect, it } from "vitest";

/**
 * Pacote do cliente e saldo de sessões (migration 0232) contra o Postgres do
 * `pnpm test:db`. Prova as regras que não podem depender da tela:
 *
 *  - R-PAC-01: pacote só nasce quando a venda vira CONFIRMADA (contrato
 *    assinado), na mesma transação; idempotente;
 *  - R-PAC-02/10: um saldo por serviço, com a cópia da venda e o valor unitário
 *    já com o desconto;
 *  - R-PAC-09: livro-razão imutável; correção só por movimento 'ajuste' com
 *    motivo; saldo nunca negativo;
 *  - R-PAC-05/06: prorrogar, congelar e descongelar (validade avança pelos dias
 *    congelados até o máximo do pacote), só gerente, sempre com motivo;
 *  - escrita só pelas funções; módulo e isolamento.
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

const ORG = "c1ca0000-0000-4000-8000-0000000000f1";
const ORG_B = "c1ca0000-0000-4000-8000-0000000000f2";
const DONO = "c1ca0000-1111-4000-8000-0000000000f1";
const GERENTE = "c1ca0000-1111-4000-8000-0000000000f2";
const ATENDENTE = "c1ca0000-1111-4000-8000-0000000000f3";
const B_DONO = "c1ca0000-1111-4000-8000-0000000000f4";
const SERV_1 = "c1ca0000-2222-4000-8000-0000000000f1";
const SERV_2 = "c1ca0000-2222-4000-8000-0000000000f2";
const PACOTE_MODELO = "c1ca0000-4444-4000-8000-0000000000f1";
const PRODUTO = "c1ca0000-3333-4000-8000-0000000000f1";
const CONTATO = "c1ca0000-5555-4000-8000-0000000000f1";

/** Venda de 1 pacote (10×R$100 + 5×R$200 = R$2.000) com 10% de desconto → total R$1.800. */
function vendaDePacote(): string {
  const dados = {
    idempotency_key: randomUUID(),
    contact_id: CONTATO,
    itens: [{ tipo: "pacote", ref_id: PACOTE_MODELO, quantidade: 1 }],
    desconto: { tipo: "pct", valor: 10 },
    pagamentos: [{ forma: "pix", valor_cents: 180000, parcelas: 1 }],
  };
  return (
    JSON.parse(comoUsuario(ATENDENTE, `select public.fn_clinica_criar_venda('${ORG}', '${JSON.stringify(dados)}'::jsonb);`)) as {
      id: string;
    }
  ).id;
}

/** Simula a assinatura: a venda vira confirmada (o trigger ativa os pacotes). */
function confirmar(venda: string): void {
  sql(`update public.clinica_vendas set status = 'confirmada', confirmada_em = now(), updated_at = now() where id = '${venda}';`);
}

function pacoteDaVenda(venda: string): string {
  return sql(`select id from public.clinica_pacotes_cliente where venda_id = '${venda}';`);
}

function saldoDe(pacote: string, servico: string): string {
  return sql(`select saldo_id from public.clinica_pacote_saldos_atuais where pacote_id = '${pacote}' and event_type_id = '${servico}';`);
}

beforeAll(() => {
  sql(`
    insert into auth.users (id, email) values
      ('${DONO}', 'clinica-pacotes-dono@invariant.test'),
      ('${GERENTE}', 'clinica-pacotes-gerente@invariant.test'),
      ('${ATENDENTE}', 'clinica-pacotes-atendente@invariant.test'),
      ('${B_DONO}', 'clinica-pacotes-b@invariant.test')
      on conflict (id) do nothing;
    insert into public.organizations (id, slug, legal_name, display_name) values
      ('${ORG}', 'clinica-pacotes-inv', 'Clinica Pacotes', 'Clinica Pacotes'),
      ('${ORG_B}', 'clinica-pacotes-inv-b', 'Clinica B', 'Clinica B')
      on conflict (id) do nothing;
    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
      ('${DONO}', '${ORG}', 'admin', now()),
      ('${GERENTE}', '${ORG}', 'manager', now()),
      ('${ATENDENTE}', '${ORG}', 'agent', now()),
      ('${B_DONO}', '${ORG_B}', 'admin', now())
      on conflict do nothing;
    insert into public.organization_modules (organization_id, module) values ('${ORG}', 'clinica_pacotes')
      on conflict (organization_id, module) do nothing;
    insert into public.calendar_event_types (id, organization_id, name, slug) values
      ('${SERV_1}', '${ORG}', 'Laser axila', 'pacotes-inv-laser'),
      ('${SERV_2}', '${ORG}', 'Criolipólise', 'pacotes-inv-crio')
      on conflict (id) do nothing;
    insert into public.clinica_pacote_modelos (id, organization_id, nome, validade_dias, congelavel, max_congelamento_dias) values
      ('${PACOTE_MODELO}', '${ORG}', 'Laser + Crio', 365, true, 30) on conflict (id) do nothing;
    insert into public.clinica_pacote_modelo_itens (organization_id, modelo_id, event_type_id, quantidade, preco_unitario_cents, posicao) values
      ('${ORG}', '${PACOTE_MODELO}', '${SERV_1}', 10, 10000, 0),
      ('${ORG}', '${PACOTE_MODELO}', '${SERV_2}', 5, 20000, 1)
      on conflict do nothing;
    insert into public.clinica_produtos (id, organization_id, nome, revenda, preco_venda_cents) values
      ('${PRODUTO}', '${ORG}', 'Protetor', true, 5000) on conflict (id) do nothing;
    insert into public.contacts (id, organization_id, name, cpf_hash, cpf_encrypted, birthdate) values
      ('${CONTATO}', '${ORG}', 'Paciente', '${"e".repeat(64)}', '\\x01ff', '1990-01-01') on conflict (id) do nothing;
  `);
});

describe("R-PAC-01: ativação só com a venda confirmada", () => {
  it("venda aguardando contrato não tem pacote; confirmada tem, ativo e com a validade do modelo", () => {
    const venda = vendaDePacote();
    expect(sql(`select count(*) from public.clinica_pacotes_cliente where venda_id = '${venda}';`)).toBe("0");
    confirmar(venda);
    expect(
      sql(`select status, (expira_em - ativado_em) = interval '365 days', congelavel, max_congelamento_dias
             from public.clinica_pacotes_cliente where venda_id = '${venda}';`),
    ).toBe("ativo|t|t|30");
  });

  it("ativar de novo não duplica (idempotente)", () => {
    const venda = vendaDePacote();
    confirmar(venda);
    expect(sql(`select public.fn_clinica_ativar_pacotes_da_venda('${venda}');`)).toBe("0");
    expect(sql(`select count(*) from public.clinica_pacotes_cliente where venda_id = '${venda}';`)).toBe("1");
  });

  it("venda só de produto não cria pacote", () => {
    const dados = {
      idempotency_key: randomUUID(),
      contact_id: CONTATO,
      itens: [{ tipo: "produto", ref_id: PRODUTO, quantidade: 1 }],
      pagamentos: [{ forma: "pix", valor_cents: 5000, parcelas: 1 }],
    };
    const venda = (
      JSON.parse(comoUsuario(ATENDENTE, `select public.fn_clinica_criar_venda('${ORG}', '${JSON.stringify(dados)}'::jsonb);`)) as {
        id: string;
      }
    ).id;
    expect(sql(`select count(*) from public.clinica_pacotes_cliente where venda_id = '${venda}';`)).toBe("0");
  });
});

describe("R-PAC-02/10: saldo por serviço, valor com desconto", () => {
  it("dois saldos (10 e 5), valor unitário com os 10% de desconto e movimento de compra", () => {
    const venda = vendaDePacote();
    confirmar(venda);
    const pacote = pacoteDaVenda(venda);
    expect(
      sql(`select string_agg(servico_nome || ':' || quantidade_contratada || ':' || valor_unitario_cents || ':' || saldo, ',' order by posicao)
             from public.clinica_pacote_saldos_atuais where pacote_id = '${pacote}';`),
    ).toBe("Laser axila:10:9000:10,Criolipólise:5:18000:5");
    expect(sql(`select count(*), sum(quantidade) from public.clinica_pacote_movimentos where pacote_id = '${pacote}' and tipo = 'compra';`)).toBe(
      "2|15",
    );
  });
});

describe("R-PAC-09: livro-razão", () => {
  it("movimento não muda nem some — nem para o service role", () => {
    const venda = vendaDePacote();
    confirmar(venda);
    const pacote = pacoteDaVenda(venda);
    expect(erro(`update public.clinica_pacote_movimentos set quantidade = 99 where pacote_id = '${pacote}';`)).toContain(
      "clinica_pacote_registro_imutavel",
    );
    expect(erro(`delete from public.clinica_pacote_movimentos where pacote_id = '${pacote}';`)).toContain("clinica_pacote_registro_imutavel");
  });

  it("ajuste: só gerente, com motivo, e o saldo nunca fica negativo", () => {
    const venda = vendaDePacote();
    confirmar(venda);
    const saldo = saldoDe(pacoteDaVenda(venda), SERV_1);
    const ajustar = (q: number, m = "Sessão de cortesia por atraso") =>
      `select public.fn_clinica_pacote_ajustar('${ORG}', '${saldo}', ${q}, '${m}');`;
    expect(erro(ajustar(-2), ATENDENTE)).toContain("clinica_sem_permissao");
    expect(erro(ajustar(-2, "x"), GERENTE)).toContain("clinica_motivo_obrigatorio");
    expect(erro(ajustar(-100), GERENTE)).toContain("clinica_pacote_saldo_insuficiente");
    expect(JSON.parse(comoUsuario(GERENTE, ajustar(-2))).saldo).toBe(8);
    expect(sql(`select saldo from public.clinica_pacote_saldos_atuais where saldo_id = '${saldo}';`)).toBe("8");
  });

  it("atendente não grava movimento direto", () => {
    const venda = vendaDePacote();
    confirmar(venda);
    const pacote = pacoteDaVenda(venda);
    const saldo = saldoDe(pacote, SERV_1);
    expect(
      erro(
        `insert into public.clinica_pacote_movimentos (organization_id, pacote_id, saldo_id, tipo, quantidade) values ('${ORG}', '${pacote}', '${saldo}', 'compra', 50);`,
        ATENDENTE,
      ),
    ).toContain("permission denied");
  });
});

describe("R-PAC-05/06: validade, congelar e prorrogar", () => {
  it("congelar e descongelar: a validade avança pelos dias congelados", () => {
    const venda = vendaDePacote();
    confirmar(venda);
    const pacote = pacoteDaVenda(venda);
    const antes = sql(`select expira_em from public.clinica_pacotes_cliente where id = '${pacote}';`);
    expect(erro(`select public.fn_clinica_pacote_congelar('${ORG}', '${pacote}', 'Viagem a trabalho');`, ATENDENTE)).toContain(
      "clinica_sem_permissao",
    );
    comoUsuario(GERENTE, `select public.fn_clinica_pacote_congelar('${ORG}', '${pacote}', 'Viagem a trabalho');`);
    expect(erro(`select public.fn_clinica_pacote_congelar('${ORG}', '${pacote}', 'De novo, por engano');`, GERENTE)).toContain(
      "clinica_pacote_estado_invalido",
    );
    // Simula 10 dias congelado.
    sql(`update public.clinica_pacotes_cliente set congelado_desde = now() - interval '10 days' where id = '${pacote}';`);
    expect(
      JSON.parse(comoUsuario(GERENTE, `select public.fn_clinica_pacote_descongelar('${ORG}', '${pacote}', 'Voltou de viagem');`)).dias_somados,
    ).toBe(10);
    expect(sql(`select status, dias_congelados, expira_em = '${antes}'::timestamptz + interval '10 days' from public.clinica_pacotes_cliente where id = '${pacote}';`)).toBe(
      "ativo|10|t",
    );
  });

  it("congelamento respeita o máximo do pacote (30 dias)", () => {
    const venda = vendaDePacote();
    confirmar(venda);
    const pacote = pacoteDaVenda(venda);
    comoUsuario(GERENTE, `select public.fn_clinica_pacote_congelar('${ORG}', '${pacote}', 'Cirurgia programada');`);
    sql(`update public.clinica_pacotes_cliente set congelado_desde = now() - interval '45 days' where id = '${pacote}';`);
    expect(
      JSON.parse(comoUsuario(GERENTE, `select public.fn_clinica_pacote_descongelar('${ORG}', '${pacote}', 'Liberada pelo médico');`)).dias_somados,
    ).toBe(30);
    expect(erro(`select public.fn_clinica_pacote_congelar('${ORG}', '${pacote}', 'Mais uma viagem');`, GERENTE)).toContain(
      "clinica_pacote_congelamento_esgotado",
    );
  });

  it("prorrogar: gerente, com motivo; vencido conta a partir de hoje", () => {
    const venda = vendaDePacote();
    confirmar(venda);
    const pacote = pacoteDaVenda(venda);
    expect(erro(`select public.fn_clinica_pacote_prorrogar('${ORG}', '${pacote}', 30, 'ok');`, GERENTE)).toContain("clinica_motivo_obrigatorio");
    const antes = sql(`select expira_em from public.clinica_pacotes_cliente where id = '${pacote}';`);
    comoUsuario(GERENTE, `select public.fn_clinica_pacote_prorrogar('${ORG}', '${pacote}', 30, 'Cliente fidelizada');`);
    expect(sql(`select expira_em = '${antes}'::timestamptz + interval '30 days' from public.clinica_pacotes_cliente where id = '${pacote}';`)).toBe("t");
  });

  it("validade nunca diminui nem a cópia muda — nem para o service role", () => {
    const venda = vendaDePacote();
    confirmar(venda);
    const pacote = pacoteDaVenda(venda);
    expect(erro(`update public.clinica_pacotes_cliente set expira_em = expira_em - interval '1 day' where id = '${pacote}';`)).toContain(
      "clinica_pacote_imutavel",
    );
    expect(erro(`update public.clinica_pacotes_cliente set snapshot = '{}'::jsonb where id = '${pacote}';`)).toContain("clinica_pacote_imutavel");
  });
});

describe("módulo e isolamento", () => {
  it("dono de B não lê pacote, saldo nem movimento de A", () => {
    expect(comoUsuario(B_DONO, `select count(*) from public.clinica_pacotes_cliente;`)).toBe("0");
    expect(comoUsuario(B_DONO, `select count(*) from public.clinica_pacote_saldos_atuais;`)).toBe("0");
    expect(comoUsuario(B_DONO, `select count(*) from public.clinica_pacote_movimentos;`)).toBe("0");
  });

  it("atendente de A lê os pacotes de A (pela view também)", () => {
    expect(Number(comoUsuario(ATENDENTE, `select count(*) from public.clinica_pacote_saldos_atuais;`))).toBeGreaterThan(0);
  });

  it("authenticated não executa a ativação direto", () => {
    expect(sql(`select has_function_privilege('authenticated', 'public.fn_clinica_ativar_pacotes_da_venda(uuid)', 'EXECUTE');`)).toBe("f");
  });
});

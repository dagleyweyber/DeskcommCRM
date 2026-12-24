import { execFileSync } from "node:child_process";

import { beforeAll, describe, expect, it } from "vitest";

/**
 * Caixa diário (migration 0260), contra o Postgres do `pnpm test:db`, com o
 * papel `authenticated` e JWT simulado:
 *
 *  - abrir: atendente+; o primeiro caixa exige a abertura; os seguintes abrem
 *    com o valor contado no último fechamento; caixa anterior aberto bloqueia;
 *    abrir de novo devolve o mesmo caixa;
 *  - o recebido sai das vendas do dia (crédito à vista x parcelado, formas
 *    novas transferência e link) e ignora venda cancelada;
 *  - sangria exige quem e destino; saída exige descrição; excluir é lógico;
 *  - fechar exige motivo se a contagem não bate e congela o resumo; caixa
 *    fechado não aceita lançamento;
 *  - reabrir: só gerente, com motivo, e só o último caixa;
 *  - leitura é INVOKER (outra org não enxerga); ninguém escreve direto na
 *    tabela; anon não executa nada.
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

const prefixo = (userId: string) => `
  set role authenticated;
  select set_config('request.jwt.claims', '{"sub":"${userId}","role":"authenticated"}', false);
`;

function comoUsuario(userId: string, consulta: string): string {
  const linhas = sql(prefixo(userId) + consulta).split("\n");
  return linhas[linhas.length - 1] ?? "";
}

function erroComoUsuario(userId: string, comando: string): string {
  try {
    sql(prefixo(userId) + comando);
    return "";
  } catch (e) {
    const err = e as { stderr?: string; message?: string };
    return String(err.stderr ?? err.message ?? e);
  }
}

const ORG_A = "ca1e0000-0000-4000-8000-0000000000a1";
const ORG_B = "ca1e0000-0000-4000-8000-0000000000b1";
const ORG_C = "ca1e0000-0000-4000-8000-0000000000c1"; // já tem caixa fechado ontem
const ORG_D = "ca1e0000-0000-4000-8000-0000000000d1"; // caixa de ontem esquecido aberto
const ATENDENTE = "ca1e0000-1111-4000-8000-0000000000a1";
const GERENTE = "ca1e0000-1111-4000-8000-0000000000a2";
const LEITOR = "ca1e0000-1111-4000-8000-0000000000a3";
const B_DONO = "ca1e0000-1111-4000-8000-0000000000b1";
const CONTATO = "ca1e0000-2222-4000-8000-0000000000a1";
const VENDA = "ca1e0000-3333-4000-8000-0000000000a1";
const VENDA_CANCELADA = "ca1e0000-3333-4000-8000-0000000000a2";

const hojeSql = `(now() at time zone 'America/Sao_Paulo')::date`;

beforeAll(() => {
  sql(`
    insert into auth.users (id, email) values
      ('${ATENDENTE}', 'caixa-atendente@invariant.test'),
      ('${GERENTE}', 'caixa-gerente@invariant.test'),
      ('${LEITOR}', 'caixa-leitor@invariant.test'),
      ('${B_DONO}', 'caixa-b@invariant.test')
      on conflict (id) do nothing;
    insert into public.organizations (id, slug, legal_name, display_name) values
      ('${ORG_A}', 'caixa-inv-a', 'Caixa A', 'Caixa A'),
      ('${ORG_B}', 'caixa-inv-b', 'Caixa B', 'Caixa B'),
      ('${ORG_C}', 'caixa-inv-c', 'Caixa C', 'Caixa C'),
      ('${ORG_D}', 'caixa-inv-d', 'Caixa D', 'Caixa D')
      on conflict (id) do nothing;
    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
      ('${ATENDENTE}', '${ORG_A}', 'agent', now()),
      ('${GERENTE}', '${ORG_A}', 'manager', now()),
      ('${LEITOR}', '${ORG_A}', 'viewer', now()),
      ('${B_DONO}', '${ORG_B}', 'admin', now()),
      ('${GERENTE}', '${ORG_C}', 'manager', now()),
      ('${GERENTE}', '${ORG_D}', 'manager', now())
      on conflict do nothing;
    insert into public.organization_modules (organization_id, module) values
      ('${ORG_A}', 'clinica_pacotes'), ('${ORG_B}', 'clinica_pacotes'),
      ('${ORG_C}', 'clinica_pacotes'), ('${ORG_D}', 'clinica_pacotes')
      on conflict (organization_id, module) do nothing;

    insert into public.contacts (id, organization_id, display_name)
      values ('${CONTATO}', '${ORG_A}', 'Cliente do Caixa') on conflict (id) do nothing;

    -- Venda de hoje: dinheiro 10,00 + crédito 3x 30,00 + link 2x 5,00 + transferência 2,00.
    insert into public.clinica_vendas (id, organization_id, contact_id, status, subtotal_cents, total_cents, idempotency_key)
      values ('${VENDA}', '${ORG_A}', '${CONTATO}', 'aguardando_contrato', 4700, 4700, gen_random_uuid())
      on conflict (id) do nothing;
    insert into public.clinica_venda_pagamentos (organization_id, venda_id, forma, valor_cents, parcelas, posicao) values
      ('${ORG_A}', '${VENDA}', 'dinheiro', 1000, 1, 0),
      ('${ORG_A}', '${VENDA}', 'cartao_credito', 3000, 3, 1),
      ('${ORG_A}', '${VENDA}', 'link_pagamento', 500, 2, 2),
      ('${ORG_A}', '${VENDA}', 'transferencia', 200, 1, 3);

    -- Venda cancelada de hoje: não entra no caixa.
    insert into public.clinica_vendas (id, organization_id, contact_id, status, subtotal_cents, total_cents,
                                       idempotency_key, cancelada_em, cancelamento_motivo)
      values ('${VENDA_CANCELADA}', '${ORG_A}', '${CONTATO}', 'cancelada', 9900, 9900, gen_random_uuid(), now(), 'teste de caixa')
      on conflict (id) do nothing;
    insert into public.clinica_venda_pagamentos (organization_id, venda_id, forma, valor_cents, parcelas, posicao)
      values ('${ORG_A}', '${VENDA_CANCELADA}', 'pix', 9900, 1, 0);

    -- Org C: caixa de ontem fechado com R$ 123,45 contados.
    insert into public.clinica_caixas (organization_id, data, status, abertura_cents, abertura_origem,
                                       fechado_em, contado_cents, esperado_cents, diferenca_cents, resumo)
      values ('${ORG_C}', ${hojeSql} - 1, 'fechado', 0, 'informada', now(), 12345, 12345, 0, '{}'::jsonb)
      on conflict do nothing;
    -- Org D: caixa de ontem esquecido aberto.
    insert into public.clinica_caixas (organization_id, data, status, abertura_cents, abertura_origem)
      values ('${ORG_D}', ${hojeSql} - 1, 'aberto', 0, 'informada')
      on conflict do nothing;
  `);
});

const caixaHojeA = () => sql(`select id from public.clinica_caixas where organization_id = '${ORG_A}' and data = ${hojeSql};`);
const resumoA = (campo: string) =>
  comoUsuario(ATENDENTE, `select public.fn_clinica_caixa_resumo('${ORG_A}', ${hojeSql}) #>> '{${campo}}';`);

describe("0260 — abrir", () => {
  it("leitor e usuário de outra org não abrem", () => {
    expect(erroComoUsuario(LEITOR, `select public.fn_clinica_caixa_abrir('${ORG_A}', 0);`)).toContain("clinica_sem_permissao");
    expect(erroComoUsuario(B_DONO, `select public.fn_clinica_caixa_abrir('${ORG_A}', 0);`)).toContain("clinica_sem_permissao");
  });

  it("o primeiro caixa exige a abertura; depois abre e é idempotente", () => {
    expect(erroComoUsuario(ATENDENTE, `select public.fn_clinica_caixa_abrir('${ORG_A}', null);`)).toContain(
      "clinica_caixa_abertura_obrigatoria",
    );
    const r = JSON.parse(comoUsuario(ATENDENTE, `select public.fn_clinica_caixa_abrir('${ORG_A}', 10000);`)) as {
      ja_existia: boolean;
      abertura_origem: string;
    };
    expect(r.ja_existia).toBe(false);
    expect(r.abertura_origem).toBe("informada");
    const de_novo = JSON.parse(comoUsuario(ATENDENTE, `select public.fn_clinica_caixa_abrir('${ORG_A}', 999);`)) as {
      ja_existia: boolean;
    };
    expect(de_novo.ja_existia).toBe(true);
    expect(sql(`select abertura_cents from public.clinica_caixas where id = '${caixaHojeA()}';`)).toBe("10000");
  });

  it("abre com o valor contado no último fechamento (ignora o informado)", () => {
    const r = JSON.parse(comoUsuario(GERENTE, `select public.fn_clinica_caixa_abrir('${ORG_C}', 1);`)) as {
      abertura_cents: number;
      abertura_origem: string;
    };
    expect(r.abertura_cents).toBe(12345);
    expect(r.abertura_origem).toBe("fechamento_anterior");
  });

  it("caixa de dia anterior aberto bloqueia abrir hoje", () => {
    expect(erroComoUsuario(GERENTE, `select public.fn_clinica_caixa_abrir('${ORG_D}', 0);`)).toContain(
      "clinica_caixa_anterior_aberto",
    );
  });

  it("ninguém escreve direto na tabela", () => {
    expect(
      erroComoUsuario(
        GERENTE,
        `insert into public.clinica_caixas (organization_id, data, abertura_cents, abertura_origem)
           values ('${ORG_A}', '2000-01-01', 0, 'informada');`,
      ),
    ).toMatch(/permission denied|row-level security/);
  });
});

describe("0260 — contas do dia", () => {
  it("recebido por forma: crédito parcelado, link, transferência; cancelada fora", () => {
    expect(resumoA("recebido,dinheiro")).toBe("1000");
    expect(resumoA("recebido,credito_parcelado")).toBe("3000");
    expect(resumoA("recebido,credito_avista")).toBe("0");
    expect(resumoA("recebido,link_pagamento")).toBe("500");
    expect(resumoA("recebido,transferencia")).toBe("200");
    expect(resumoA("recebido,pix")).toBe("0");
    expect(resumoA("recebido,total")).toBe("4700");
    expect(resumoA("vendas,qtd")).toBe("1");
  });

  it("gaveta esperada = abertura + dinheiro", () => {
    expect(resumoA("esperado_gaveta_cents")).toBe("11000");
  });
});

describe("0260 — lançamentos", () => {
  it("sangria sem quem/destino e saída sem descrição são recusadas", () => {
    const cx = caixaHojeA();
    expect(
      erroComoUsuario(ATENDENTE, `select public.fn_clinica_caixa_movimentar('${ORG_A}', '${cx}', 'sangria', 100, null, null, null);`),
    ).toContain("clinica_caixa_sangria_incompleta");
    expect(
      erroComoUsuario(ATENDENTE, `select public.fn_clinica_caixa_movimentar('${ORG_A}', '${cx}', 'saida', 100, '', null, null);`),
    ).toContain("clinica_caixa_saida_sem_descricao");
  });

  it("sangria e saída baixam a gaveta; excluir devolve", () => {
    const cx = caixaHojeA();
    comoUsuario(ATENDENTE, `select public.fn_clinica_caixa_movimentar('${ORG_A}', '${cx}', 'sangria', 3000, null, 'Gestor', 'deposito');`);
    const saida = comoUsuario(
      ATENDENTE,
      `select public.fn_clinica_caixa_movimentar('${ORG_A}', '${cx}', 'saida', 500, 'Café', null, null);`,
    );
    expect(resumoA("esperado_gaveta_cents")).toBe("7500");
    comoUsuario(ATENDENTE, `select public.fn_clinica_caixa_movimento_excluir('${ORG_A}', '${saida}');`);
    expect(resumoA("esperado_gaveta_cents")).toBe("8000");
    expect(sql(`select count(*) from public.clinica_caixa_movimentos where id = '${saida}' and excluido_em is not null;`)).toBe("1");
  });
});

describe("0260 — fechar e reabrir", () => {
  it("diferença sem motivo é recusada; com motivo fecha e congela o resumo", () => {
    const cx = caixaHojeA();
    expect(erroComoUsuario(ATENDENTE, `select public.fn_clinica_caixa_fechar('${ORG_A}', '${cx}', 7000, null);`)).toContain(
      "clinica_caixa_justificativa_obrigatoria",
    );
    const r = JSON.parse(
      comoUsuario(ATENDENTE, `select public.fn_clinica_caixa_fechar('${ORG_A}', '${cx}', 7000, 'troco a mais');`),
    ) as { diferenca_cents: number; esperado_cents: number };
    expect(r.esperado_cents).toBe(8000);
    expect(r.diferenca_cents).toBe(-1000);
    expect(sql(`select status || ':' || (resumo->'recebido'->>'total') from public.clinica_caixas where id = '${cx}';`)).toBe(
      "fechado:4700",
    );
  });

  it("caixa fechado não aceita lançamento", () => {
    expect(
      erroComoUsuario(
        ATENDENTE,
        `select public.fn_clinica_caixa_movimentar('${ORG_A}', '${caixaHojeA()}', 'entrada', 100, null, null, null);`,
      ),
    ).toContain("clinica_caixa_fechado");
  });

  it("reabrir: atendente não; gerente sem motivo não; com motivo reabre", () => {
    const cx = caixaHojeA();
    expect(erroComoUsuario(ATENDENTE, `select public.fn_clinica_caixa_reabrir('${ORG_A}', '${cx}', 'conferir de novo');`)).toContain(
      "clinica_sem_permissao",
    );
    expect(erroComoUsuario(GERENTE, `select public.fn_clinica_caixa_reabrir('${ORG_A}', '${cx}', 'x');`)).toContain(
      "clinica_caixa_motivo_obrigatorio",
    );
    comoUsuario(GERENTE, `select public.fn_clinica_caixa_reabrir('${ORG_A}', '${cx}', 'conferir de novo');`);
    expect(sql(`select status || ':' || reaberturas || ':' || (resumo is null) from public.clinica_caixas where id = '${cx}';`)).toBe(
      "aberto:1:true",
    );
    const r = JSON.parse(comoUsuario(ATENDENTE, `select public.fn_clinica_caixa_fechar('${ORG_A}', '${cx}', 8000, null);`)) as {
      diferenca_cents: number;
    };
    expect(r.diferenca_cents).toBe(0);
  });

  it("só o último caixa reabre (o seguinte já abriu com o valor dele)", () => {
    const ontem = sql(`select id from public.clinica_caixas where organization_id = '${ORG_C}' and data = ${hojeSql} - 1;`);
    expect(erroComoUsuario(GERENTE, `select public.fn_clinica_caixa_reabrir('${ORG_C}', '${ontem}', 'conferir de novo');`)).toContain(
      "clinica_caixa_tem_posterior",
    );
  });
});

describe("0260 — isolamento", () => {
  it("leitura é INVOKER: outra org não enxerga a unidade", () => {
    expect(comoUsuario(B_DONO, `select public.fn_clinica_caixa_dia('${ORG_A}', null) is null;`)).toBe("t");
    expect(comoUsuario(B_DONO, `select count(*) from public.clinica_caixas where organization_id = '${ORG_A}';`)).toBe("0");
  });

  it("o dia traz caixa, lançamentos e histórico para quem é da unidade", () => {
    const dia = JSON.parse(comoUsuario(ATENDENTE, `select public.fn_clinica_caixa_dia('${ORG_A}', null);`)) as {
      caixa: { status: string };
      movimentos: unknown[];
      historico: unknown[];
    };
    expect(dia.caixa.status).toBe("fechado");
    expect(dia.movimentos).toHaveLength(1); // a saída excluída não volta
    expect(dia.historico.length).toBeGreaterThanOrEqual(1);
  });

  it("anon não executa nenhuma função do caixa", () => {
    const r = sql(`
      select bool_or(has_function_privilege('anon', p.oid, 'execute'))
        from pg_proc p
       where p.pronamespace = 'public'::regnamespace and p.proname like 'fn_clinica_caixa%';
    `);
    expect(r).toBe("f");
  });
});

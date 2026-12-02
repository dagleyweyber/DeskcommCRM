import { execFileSync } from "node:child_process";
import { beforeAll, describe, expect, it } from "vitest";

import { CONFIG_PADRAO } from "@/lib/clinica/catalogo";

/**
 * Catálogo da clínica (migration 0228) contra o Postgres do `pnpm test:db`.
 *
 * Prova, com o papel `authenticated` e JWT simulado:
 *  - módulo: org sem o módulo não lê nem os PRÓPRIOS produtos;
 *  - isolamento: membro de A não lê nada de B e vice-versa;
 *  - papel: atendente lê, gerente edita catálogo, só dono grava as regras;
 *  - ninguém apaga produto/modelo pela API (arquiva);
 *  - fn_clinica_salvar_pacote_modelo: cria e substitui itens numa transação,
 *    recusa pacote vazio e serviço de OUTRA org (trigger, vale até para service role);
 *  - os padrões das colunas de clinica_configuracoes == CONFIG_PADRAO do TS.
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

function erroComoUsuario(userId: string, comando: string): string {
  try {
    sql(prefixo(userId) + comando);
    return "";
  } catch (e) {
    const err = e as { stderr?: string; message?: string };
    return String(err.stderr ?? err.message ?? e);
  }
}

// IDs/e-mails exclusivos desta suíte.
const ORG_A = "c1ca0000-0000-4000-8000-0000000000a1";
const ORG_B = "c1ca0000-0000-4000-8000-0000000000b2";
const A_DONO = "c1ca0000-1111-4000-8000-0000000000a1";
const A_GERENTE = "c1ca0000-1111-4000-8000-0000000000a2";
const A_ATENDENTE = "c1ca0000-1111-4000-8000-0000000000a3";
const B_DONO = "c1ca0000-1111-4000-8000-0000000000b1";
const SERV_A1 = "c1ca0000-2222-4000-8000-0000000000a1";
const SERV_A2 = "c1ca0000-2222-4000-8000-0000000000a2";
const SERV_B = "c1ca0000-2222-4000-8000-0000000000b1";
const PROD_B = "c1ca0000-3333-4000-8000-0000000000b1";

const dadosPacote = (itens: Array<{ s: string; q: number; p: number }>, nome = "Laser 10 sessões") =>
  JSON.stringify({
    nome,
    descricao: null,
    validade_dias: 365,
    congelavel: false,
    max_congelamento_dias: null,
    itens: itens.map((i) => ({ event_type_id: i.s, quantidade: i.q, preco_unitario_cents: i.p })),
  });

beforeAll(() => {
  sql(`
    insert into auth.users (id, email) values
      ('${A_DONO}', 'clinica-cat-a-dono@invariant.test'),
      ('${A_GERENTE}', 'clinica-cat-a-gerente@invariant.test'),
      ('${A_ATENDENTE}', 'clinica-cat-a-atendente@invariant.test'),
      ('${B_DONO}', 'clinica-cat-b-dono@invariant.test')
      on conflict (id) do nothing;
    insert into public.organizations (id, slug, legal_name, display_name) values
      ('${ORG_A}', 'clinica-cat-inv-a', 'Clinica Catalogo A', 'Clinica Catalogo A'),
      ('${ORG_B}', 'clinica-cat-inv-b', 'Clinica Catalogo B', 'Clinica Catalogo B')
      on conflict (id) do nothing;
    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
      ('${A_DONO}', '${ORG_A}', 'admin', now()),
      ('${A_GERENTE}', '${ORG_A}', 'manager', now()),
      ('${A_ATENDENTE}', '${ORG_A}', 'agent', now()),
      ('${B_DONO}', '${ORG_B}', 'admin', now())
      on conflict do nothing;
    -- Só A contratou Contratos e Pacotes.
    insert into public.organization_modules (organization_id, module) values ('${ORG_A}', 'clinica_pacotes')
      on conflict (organization_id, module) do nothing;
    insert into public.calendar_event_types (id, organization_id, name, slug) values
      ('${SERV_A1}', '${ORG_A}', 'Laser axila', 'cat-inv-laser'),
      ('${SERV_A2}', '${ORG_A}', 'Criolipólise', 'cat-inv-crio'),
      ('${SERV_B}', '${ORG_B}', 'Laser B', 'cat-inv-laser-b')
      on conflict (id) do nothing;
    -- Produto de B gravado por fora (superusuário): B NÃO tem o módulo, então
    -- nem o dono de B deve enxergá-lo.
    insert into public.clinica_produtos (id, organization_id, nome, insumo) values
      ('${PROD_B}', '${ORG_B}', 'Gel condutor B', true)
      on conflict (id) do nothing;
  `);
});

describe("produtos — módulo, isolamento e papel", () => {
  it("gerente de A cadastra produto", () => {
    expect(
      erroComoUsuario(
        A_GERENTE,
        `insert into public.clinica_produtos (organization_id, nome, revenda, preco_venda_cents)
           values ('${ORG_A}', 'Protetor FPS 50 inv', true, 8990);`,
      ),
    ).toBe("");
  });

  it("atendente de A NÃO cadastra produto (RLS)", () => {
    expect(
      erroComoUsuario(
        A_ATENDENTE,
        `insert into public.clinica_produtos (organization_id, nome, insumo) values ('${ORG_A}', 'Gel inv', true);`,
      ),
    ).toMatch(/row-level security/i);
  });

  it("atendente de A lê os produtos de A", () => {
    expect(
      Number(comoUsuario(A_ATENDENTE, `select count(*) from public.clinica_produtos where organization_id = '${ORG_A}';`)),
    ).toBeGreaterThanOrEqual(1);
  });

  it("dono de B não lê nada de A", () => {
    expect(comoUsuario(B_DONO, `select count(*) from public.clinica_produtos where organization_id = '${ORG_A}';`)).toBe("0");
  });

  it("dono de B não lê nem o PRÓPRIO produto: B não contratou o módulo", () => {
    expect(comoUsuario(B_DONO, `select count(*) from public.clinica_produtos where id = '${PROD_B}';`)).toBe("0");
  });

  it("dono de B não cadastra produto sem o módulo", () => {
    expect(
      erroComoUsuario(B_DONO, `insert into public.clinica_produtos (organization_id, nome, insumo) values ('${ORG_B}', 'X', true);`),
    ).toMatch(/row-level security/i);
  });

  it("ninguém apaga produto pela API — arquiva", () => {
    expect(erroComoUsuario(A_DONO, `delete from public.clinica_produtos where organization_id = '${ORG_A}';`)).toMatch(
      /permission denied/i,
    );
  });
});

describe("fn_clinica_salvar_pacote_modelo — transação e travas", () => {
  let modeloId = "";

  it("gerente cria pacote com dois serviços (laser + criolipólise)", () => {
    modeloId = comoUsuario(
      A_GERENTE,
      `select public.fn_clinica_salvar_pacote_modelo('${ORG_A}', null,
         '${dadosPacote([
           { s: SERV_A1, q: 10, p: 15000 },
           { s: SERV_A2, q: 5, p: 30000 },
         ])}'::jsonb);`,
    );
    expect(modeloId).toMatch(/^[0-9a-f-]{36}$/);
    expect(sql(`select count(*) from public.clinica_pacote_modelo_itens where modelo_id = '${modeloId}';`)).toBe("2");
  });

  it("salvar de novo SUBSTITUI os itens (não acumula)", () => {
    comoUsuario(
      A_GERENTE,
      `select public.fn_clinica_salvar_pacote_modelo('${ORG_A}', '${modeloId}',
         '${dadosPacote([{ s: SERV_A1, q: 12, p: 14000 }])}'::jsonb);`,
    );
    expect(
      sql(`select string_agg(quantidade || 'x' || preco_unitario_cents, ',') from public.clinica_pacote_modelo_itens where modelo_id = '${modeloId}';`),
    ).toBe("12x14000");
  });

  it("serviço de OUTRA org é recusado pelo trigger", () => {
    expect(
      erroComoUsuario(
        A_GERENTE,
        `select public.fn_clinica_salvar_pacote_modelo('${ORG_A}', null,
           '${dadosPacote([{ s: SERV_B, q: 1, p: 100 }], "Pacote com serviço alheio")}'::jsonb);`,
      ),
    ).toMatch(/clinica_item_servico_de_outra_org/);
  });

  it("o trigger vale até para o service role (superusuário aqui)", () => {
    const msg = (() => {
      try {
        sql(
          `insert into public.clinica_pacote_modelo_itens (organization_id, modelo_id, event_type_id, quantidade, preco_unitario_cents)
             values ('${ORG_A}', '${modeloId}', '${SERV_B}', 1, 100);`,
        );
        return "";
      } catch (e) {
        return String((e as { stderr?: string }).stderr ?? e);
      }
    })();
    expect(msg).toMatch(/clinica_item_servico_de_outra_org/);
  });

  it("pacote sem serviço é recusado", () => {
    expect(
      erroComoUsuario(
        A_GERENTE,
        `select public.fn_clinica_salvar_pacote_modelo('${ORG_A}', null, '${dadosPacote([], "Vazio")}'::jsonb);`,
      ),
    ).toMatch(/clinica_pacote_sem_itens/);
  });

  it("atendente não cria pacote (a função roda com a RLS de quem chama)", () => {
    expect(
      erroComoUsuario(
        A_ATENDENTE,
        `select public.fn_clinica_salvar_pacote_modelo('${ORG_A}', null,
           '${dadosPacote([{ s: SERV_A1, q: 1, p: 100 }], "Do atendente")}'::jsonb);`,
      ),
    ).toMatch(/row-level security/i);
  });

  it("dono de B não lê o pacote de A", () => {
    expect(comoUsuario(B_DONO, `select count(*) from public.clinica_pacote_modelos where id = '${modeloId}';`)).toBe("0");
    expect(
      comoUsuario(B_DONO, `select count(*) from public.clinica_pacote_modelo_itens where modelo_id = '${modeloId}';`),
    ).toBe("0");
  });

  it("ninguém apaga modelo pela API — arquiva", () => {
    expect(erroComoUsuario(A_DONO, `delete from public.clinica_pacote_modelos where id = '${modeloId}';`)).toMatch(
      /permission denied/i,
    );
  });
});

describe("regras da clínica", () => {
  it("gerente NÃO grava as regras; dono grava", () => {
    expect(
      erroComoUsuario(
        A_GERENTE,
        `insert into public.clinica_configuracoes (organization_id, desconto_max_pct_atendente) values ('${ORG_A}', 15);`,
      ),
    ).toMatch(/row-level security/i);
    expect(
      erroComoUsuario(
        A_DONO,
        `insert into public.clinica_configuracoes (organization_id, desconto_max_pct_atendente) values ('${ORG_A}', 15)
           on conflict (organization_id) do update set desconto_max_pct_atendente = excluded.desconto_max_pct_atendente;`,
      ),
    ).toBe("");
  });

  it("gerente com limite menor que o atendente é recusado pelo banco", () => {
    expect(
      erroComoUsuario(
        A_DONO,
        `update public.clinica_configuracoes set desconto_max_pct_gerente = 1 where organization_id = '${ORG_A}';`,
      ),
    ).toMatch(/clinica_configuracoes_gerente_ge_atendente/);
  });

  it("os padrões das colunas são os mesmos de CONFIG_PADRAO (TS)", () => {
    const linhas = sql(`
      select column_name || '=' || column_default
        from information_schema.columns
       where table_schema = 'public' and table_name = 'clinica_configuracoes'
         and column_name in (${Object.keys(CONFIG_PADRAO)
           .map((k) => `'${k}'`)
           .join(", ")})
       order by column_name;
    `)
      .split("\n")
      .filter(Boolean);
    const doBanco = Object.fromEntries(
      linhas.map((l) => {
        const [k, v] = l.split("=");
        const valor = v === "true" ? true : v === "false" ? false : Number(v);
        return [k, valor];
      }),
    );
    expect(doBanco).toEqual({ ...CONFIG_PADRAO });
  });
});

describe("fn_orgs_com_modulo", () => {
  it("anon não executa", () => {
    const msg = (() => {
      try {
        sql(`set role anon; select * from public.fn_orgs_com_modulo('clinica_pacotes');`);
        return "";
      } catch (e) {
        return String((e as { stderr?: string }).stderr ?? e);
      }
    })();
    expect(msg).toMatch(/permission denied/i);
  });

  it("devolve só as orgs do chamador com o módulo", () => {
    expect(comoUsuario(A_ATENDENTE, `select count(*) from public.fn_orgs_com_modulo('clinica_pacotes') o where o = '${ORG_A}';`)).toBe("1");
    expect(comoUsuario(B_DONO, `select count(*) from public.fn_orgs_com_modulo('clinica_pacotes');`)).toBe("0");
  });
});

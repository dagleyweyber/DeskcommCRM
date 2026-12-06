import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";

import { beforeAll, describe, expect, it } from "vitest";

/**
 * Módulos Clínica, Fase 4a (migration 0240): fundação do estoque.
 *
 * O que não pode quebrar: saldo = soma do livro-razão (a posição é projeção e
 * tem de bater), movimento nunca muda nem some, custo médio ponderado por
 * depósito (R-EST-08), correção só por movimento novo com motivo (R-EST-07),
 * idempotência no banco, isolamento por org e por módulo, e a regra do ADR-0005
 * (nenhuma FK de `estoque_*` para fora de organizations/auth.users/catálogo).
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

const ORG = "e5701240-0000-4000-8000-000000000001";
const ORG_B = "e5701240-0000-4000-8000-000000000002";
const ORG_SEM = "e5701240-0000-4000-8000-000000000003";
const GERENTE = "e5701240-1111-4000-8000-000000000001";
const ATENDENTE = "e5701240-1111-4000-8000-000000000002";
const LEITOR = "e5701240-1111-4000-8000-000000000003";
const B_DONO = "e5701240-1111-4000-8000-000000000004";
const SEM_DONO = "e5701240-1111-4000-8000-000000000005";
const PRODUTO_B = "e5701240-3333-4000-8000-0000000000b1";

type Resposta = { movimento_id: string; ja_existia: boolean; produto_id: string; quantidade: number; custo_medio_cents: number };

/** Produto novo da org (revenda), com ou sem controle de lote. */
function produtoNovo(opts: { lote?: boolean; org?: string } = {}): string {
  const id = randomUUID();
  sql(`
    insert into public.clinica_produtos (id, organization_id, nome, revenda, preco_venda_cents, controla_lote)
    values ('${id}', '${opts.org ?? ORG}', 'Produto ${id.slice(0, 8)}', true, 5000, ${opts.lote ? "true" : "false"});
  `);
  return id;
}

function entrada(
  usuario: string,
  dados: { produto_id: string; quantidade: number; custo_unitario_cents: number; lote_codigo?: string; validade?: string; idempotency_key?: string },
  org = ORG,
): Resposta {
  const corpo = { idempotency_key: randomUUID(), ...dados };
  return JSON.parse(comoUsuario(usuario, `select public.fn_estoque_entrada('${org}', '${JSON.stringify(corpo)}'::jsonb);`)) as Resposta;
}

function ajustar(
  usuario: string,
  dados: { produto_id: string; quantidade: number; tipo: "ajuste" | "perda"; motivo: string; lote_id?: string; idempotency_key?: string },
): Resposta {
  const corpo = { idempotency_key: randomUUID(), ...dados };
  return JSON.parse(comoUsuario(usuario, `select public.fn_estoque_ajustar('${ORG}', '${JSON.stringify(corpo)}'::jsonb);`)) as Resposta;
}

const posicao = (produto: string) =>
  sql(`select quantidade::numeric(14,3) || '|' || round(custo_medio_cents, 2) from public.estoque_posicoes where produto_id = '${produto}';`);

const movimentos = (produto: string) => Number(sql(`select count(*) from public.estoque_movimentos where produto_id = '${produto}';`));

beforeAll(() => {
  sql(`
    insert into auth.users (id, email) values
      ('${GERENTE}', 'estoque-gerente@invariant.test'),
      ('${ATENDENTE}', 'estoque-atendente@invariant.test'),
      ('${LEITOR}', 'estoque-leitor@invariant.test'),
      ('${B_DONO}', 'estoque-b@invariant.test'),
      ('${SEM_DONO}', 'estoque-sem@invariant.test')
      on conflict (id) do nothing;
    insert into public.organizations (id, slug, legal_name, display_name) values
      ('${ORG}', 'estoque-inv', 'Estoque Inv', 'Estoque Inv'),
      ('${ORG_B}', 'estoque-inv-b', 'Estoque Inv B', 'Estoque Inv B'),
      ('${ORG_SEM}', 'estoque-inv-sem', 'Estoque Inv Sem', 'Estoque Inv Sem')
      on conflict (id) do nothing;
    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
      ('${GERENTE}', '${ORG}', 'manager', now()),
      ('${ATENDENTE}', '${ORG}', 'agent', now()),
      ('${LEITOR}', '${ORG}', 'viewer', now()),
      ('${B_DONO}', '${ORG_B}', 'admin', now()),
      ('${SEM_DONO}', '${ORG_SEM}', 'admin', now())
      on conflict do nothing;
    insert into public.organization_modules (organization_id, module) values
      ('${ORG}', 'clinica_estoque'),
      ('${ORG_B}', 'clinica_estoque')
      on conflict (organization_id, module) do nothing;
    insert into public.clinica_produtos (id, organization_id, nome, revenda, preco_venda_cents)
    values ('${PRODUTO_B}', '${ORG_B}', 'Produto da B', true, 1000) on conflict (id) do nothing;
  `);
});

describe("estoque — entrada e custo médio (R-EST-08)", () => {
  it("primeira entrada é 'inicial', a seguinte é 'entrada'; custo médio ponderado", () => {
    const p = produtoNovo();
    entrada(ATENDENTE, { produto_id: p, quantidade: 10, custo_unitario_cents: 1000 });
    const r = entrada(ATENDENTE, { produto_id: p, quantidade: 30, custo_unitario_cents: 2000 });
    expect(Number(r.quantidade)).toBe(40);
    // (10×1000 + 30×2000) / 40 = 1750
    expect(Number(r.custo_medio_cents)).toBe(1750);
    expect(sql(`select count(*) from public.estoque_movimentos where produto_id = '${p}' and tipo = 'inicial';`)).toBe("1");
    expect(sql(`select count(*) from public.estoque_movimentos where produto_id = '${p}' and tipo = 'entrada';`)).toBe("1");
  });

  it("saída carimba o custo médio do momento e não muda a média", () => {
    const p = produtoNovo();
    entrada(ATENDENTE, { produto_id: p, quantidade: 10, custo_unitario_cents: 1000 });
    const r = ajustar(GERENTE, { produto_id: p, quantidade: -4, tipo: "perda", motivo: "Frasco quebrou na prateleira" });
    expect(Number(r.quantidade)).toBe(6);
    expect(Number(r.custo_medio_cents)).toBe(1000);
    expect(sql(`select custo_unitario_cents::numeric(18,2) from public.estoque_movimentos where id = '${r.movimento_id}';`)).toBe("1000.00");
  });

  it("idempotência no banco: a mesma chave não grava duas vezes", () => {
    const p = produtoNovo();
    const chave = randomUUID();
    const a = entrada(ATENDENTE, { produto_id: p, quantidade: 5, custo_unitario_cents: 100, idempotency_key: chave });
    const b = entrada(ATENDENTE, { produto_id: p, quantidade: 5, custo_unitario_cents: 100, idempotency_key: chave });
    expect(a.ja_existia).toBe(false);
    expect(b.ja_existia).toBe(true);
    expect(b.movimento_id).toBe(a.movimento_id);
    expect(movimentos(p)).toBe(1);
    expect(posicao(p)).toBe("5.000|100.00");
  });

  it("quem só lê não dá entrada; quantidade e custo inválidos são recusados", () => {
    const p = produtoNovo();
    const corpo = (q: number, c: number) => JSON.stringify({ idempotency_key: randomUUID(), produto_id: p, quantidade: q, custo_unitario_cents: c });
    expect(erro(`select public.fn_estoque_entrada('${ORG}', '${corpo(1, 1)}'::jsonb);`, LEITOR)).toContain("clinica_sem_permissao");
    expect(erro(`select public.fn_estoque_entrada('${ORG}', '${corpo(0, 1)}'::jsonb);`, ATENDENTE)).toContain("estoque_quantidade_invalida");
    expect(erro(`select public.fn_estoque_entrada('${ORG}', '${corpo(1, -1)}'::jsonb);`, ATENDENTE)).toContain("estoque_custo_invalido");
    expect(movimentos(p)).toBe(0);
  });
});

describe("estoque — ajuste, perda e estorno (R-EST-07)", () => {
  it("ajuste é de gerente, com motivo; atendente não ajusta", () => {
    const p = produtoNovo();
    entrada(ATENDENTE, { produto_id: p, quantidade: 3, custo_unitario_cents: 100 });
    const corpo = JSON.stringify({ idempotency_key: randomUUID(), produto_id: p, quantidade: 1, tipo: "ajuste", motivo: "Achei mais um" });
    expect(erro(`select public.fn_estoque_ajustar('${ORG}', '${corpo}'::jsonb);`, ATENDENTE)).toContain("clinica_sem_permissao");
    const semMotivo = JSON.stringify({ idempotency_key: randomUUID(), produto_id: p, quantidade: 1, tipo: "ajuste", motivo: "ok" });
    expect(erro(`select public.fn_estoque_ajustar('${ORG}', '${semMotivo}'::jsonb);`, GERENTE)).toContain("clinica_motivo_obrigatorio");
    expect(Number(ajustar(GERENTE, { produto_id: p, quantidade: 2, tipo: "ajuste", motivo: "Contagem achou duas a mais" }).quantidade)).toBe(5);
  });

  it("saída manual não deixa o saldo negativo; perda tem de ser saída", () => {
    const p = produtoNovo();
    entrada(ATENDENTE, { produto_id: p, quantidade: 2, custo_unitario_cents: 100 });
    const demais = JSON.stringify({ idempotency_key: randomUUID(), produto_id: p, quantidade: -3, tipo: "perda", motivo: "Vencido e descartado" });
    expect(erro(`select public.fn_estoque_ajustar('${ORG}', '${demais}'::jsonb);`, GERENTE)).toContain("estoque_saldo_insuficiente");
    const positiva = JSON.stringify({ idempotency_key: randomUUID(), produto_id: p, quantidade: 1, tipo: "perda", motivo: "Vencido e descartado" });
    expect(erro(`select public.fn_estoque_ajustar('${ORG}', '${positiva}'::jsonb);`, GERENTE)).toContain("estoque_quantidade_invalida");
    expect(posicao(p)).toBe("2.000|100.00");
  });

  it("estorno de entrada desfaz a quantidade e a média; só uma vez", () => {
    const p = produtoNovo();
    entrada(ATENDENTE, { produto_id: p, quantidade: 10, custo_unitario_cents: 1000 });
    const errada = entrada(ATENDENTE, { produto_id: p, quantidade: 10, custo_unitario_cents: 3000 });
    expect(posicao(p)).toBe("20.000|2000.00");
    comoUsuario(GERENTE, `select public.fn_estoque_estornar('${ORG}', '${errada.movimento_id}', 'Nota lançada com custo errado');`);
    expect(posicao(p)).toBe("10.000|1000.00");
    expect(erro(`select public.fn_estoque_estornar('${ORG}', '${errada.movimento_id}', 'De novo, por engano');`, GERENTE)).toContain(
      "estoque_ja_estornado",
    );
  });

  it("estorno de entrada cuja mercadoria já saiu é recusado", () => {
    const p = produtoNovo();
    const e = entrada(ATENDENTE, { produto_id: p, quantidade: 5, custo_unitario_cents: 100 });
    ajustar(GERENTE, { produto_id: p, quantidade: -4, tipo: "perda", motivo: "Usado em demonstração" });
    expect(erro(`select public.fn_estoque_estornar('${ORG}', '${e.movimento_id}', 'Tentando desfazer');`, GERENTE)).toContain(
      "estoque_saldo_insuficiente",
    );
  });
});

describe("estoque — lote (R-EST-04)", () => {
  it("produto com lote exige o código; saldo por lote; validade não muda", () => {
    const p = produtoNovo({ lote: true });
    const semLote = JSON.stringify({ idempotency_key: randomUUID(), produto_id: p, quantidade: 1, custo_unitario_cents: 100 });
    expect(erro(`select public.fn_estoque_entrada('${ORG}', '${semLote}'::jsonb);`, ATENDENTE)).toContain("estoque_lote_obrigatorio");

    entrada(ATENDENTE, { produto_id: p, quantidade: 4, custo_unitario_cents: 100, lote_codigo: "L-01", validade: "2027-06-30" });
    entrada(ATENDENTE, { produto_id: p, quantidade: 6, custo_unitario_cents: 100, lote_codigo: "l-01" });
    entrada(ATENDENTE, { produto_id: p, quantidade: 2, custo_unitario_cents: 100, lote_codigo: "L-02", validade: "2027-01-31" });
    expect(sql(`select string_agg(codigo || ':' || quantidade::numeric(14,0), ',' order by codigo) from public.estoque_lote_saldos where produto_id = '${p}';`)).toBe(
      "L-01:10,L-02:2",
    );

    const outra = JSON.stringify({ idempotency_key: randomUUID(), produto_id: p, quantidade: 1, custo_unitario_cents: 100, lote_codigo: "L-01", validade: "2028-01-01" });
    expect(erro(`select public.fn_estoque_entrada('${ORG}', '${outra}'::jsonb);`, ATENDENTE)).toContain("estoque_lote_validade_diferente");

    const l2 = sql(`select id from public.estoque_lotes where produto_id = '${p}' and codigo = 'L-02';`);
    const demais = JSON.stringify({ idempotency_key: randomUUID(), produto_id: p, lote_id: l2, quantidade: -3, tipo: "perda", motivo: "Lote vencido descartado" });
    expect(erro(`select public.fn_estoque_ajustar('${ORG}', '${demais}'::jsonb);`, GERENTE)).toContain("estoque_saldo_insuficiente");
  });

  it("produto sem controle de lote não aceita lote", () => {
    const p = produtoNovo();
    const corpo = JSON.stringify({ idempotency_key: randomUUID(), produto_id: p, quantidade: 1, custo_unitario_cents: 100, lote_codigo: "X" });
    expect(erro(`select public.fn_estoque_entrada('${ORG}', '${corpo}'::jsonb);`, ATENDENTE)).toContain("estoque_produto_sem_lote");
  });
});

describe("estoque — livro-razão e projeção", () => {
  it("movimento nunca muda nem some, nem pelo service role", () => {
    const p = produtoNovo();
    const e = entrada(ATENDENTE, { produto_id: p, quantidade: 1, custo_unitario_cents: 100 });
    expect(erro(`update public.estoque_movimentos set quantidade = 99 where id = '${e.movimento_id}';`)).toContain("estoque_registro_imutavel");
    expect(erro(`delete from public.estoque_movimentos where id = '${e.movimento_id}';`)).toContain("estoque_registro_imutavel");
  });

  it("posição só muda pelo movimento: UPDATE solto é recusado", () => {
    const p = produtoNovo();
    entrada(ATENDENTE, { produto_id: p, quantidade: 1, custo_unitario_cents: 100 });
    expect(erro(`update public.estoque_posicoes set quantidade = 50 where produto_id = '${p}';`)).toContain("estoque_posicao_so_por_movimento");
  });

  it("usuário autenticado não escreve direto em nenhuma tabela do estoque", () => {
    const p = produtoNovo();
    const dep = sql(`select public.fn_estoque_deposito_padrao('${ORG}');`);
    expect(
      erro(
        `insert into public.estoque_movimentos (organization_id, deposito_id, produto_id, tipo, quantidade, motivo)
         values ('${ORG}', '${dep}', '${p}', 'ajuste', 10, 'tentando burlar');`,
        GERENTE,
      ),
    ).toMatch(/permission denied|row-level security/);
  });

  it("saldo negativo é aceito na posição (venda sem saldo segue com alerta) e a média reinicia na entrada seguinte", () => {
    const p = produtoNovo();
    entrada(ATENDENTE, { produto_id: p, quantidade: 1, custo_unitario_cents: 1000 });
    const dep = sql(`select public.fn_estoque_deposito_padrao('${ORG}');`);
    sql(`
      insert into public.estoque_movimentos (organization_id, deposito_id, produto_id, tipo, quantidade, referencia_tipo, referencia_id)
      values ('${ORG}', '${dep}', '${p}', 'venda', -3, 'clinica_venda', '${randomUUID()}');
    `);
    expect(posicao(p)).toBe("-2.000|1000.00");
    entrada(ATENDENTE, { produto_id: p, quantidade: 5, custo_unitario_cents: 2000 });
    expect(posicao(p)).toBe("3.000|2000.00");
  });

  it("produto de outra org não entra no depósito desta (trava no banco, não só na RLS)", () => {
    const dep = sql(`select public.fn_estoque_deposito_padrao('${ORG}');`);
    expect(
      erro(`
        insert into public.estoque_movimentos (organization_id, deposito_id, produto_id, tipo, quantidade, custo_unitario_cents)
        values ('${ORG}', '${dep}', '${PRODUTO_B}', 'entrada', 1, 100);
      `),
    ).toContain("estoque_produto_de_outra_org");
  });

  it("⭐ posição = soma do livro-razão em todo o banco", () => {
    expect(sql(`select count(*) from public.fn_estoque_conferir_posicoes(null);`)).toBe("0");
  });
});

describe("estoque — isolamento e módulo (ADR-0003)", () => {
  it("outra org não vê nada; org sem o módulo não movimenta", () => {
    const p = produtoNovo();
    entrada(ATENDENTE, { produto_id: p, quantidade: 1, custo_unitario_cents: 100 });
    expect(comoUsuario(B_DONO, `select count(*) from public.estoque_movimentos where organization_id = '${ORG}';`)).toBe("0");
    expect(comoUsuario(B_DONO, `select count(*) from public.estoque_posicoes where organization_id = '${ORG}';`)).toBe("0");
    expect(comoUsuario(B_DONO, `select count(*) from public.estoque_lote_saldos where organization_id = '${ORG}';`)).toBe("0");
    expect(comoUsuario(LEITOR, `select count(*) > 0 from public.estoque_movimentos where organization_id = '${ORG}';`)).toBe("t");

    const pSem = produtoNovo({ org: ORG_SEM });
    const corpo = JSON.stringify({ idempotency_key: randomUUID(), produto_id: pSem, quantidade: 1, custo_unitario_cents: 1 });
    expect(erro(`select public.fn_estoque_entrada('${ORG_SEM}', '${corpo}'::jsonb);`, SEM_DONO)).toContain("clinica_modulo_inativo");
    // Membro de outra org chamando a função com a org alheia.
    expect(erro(`select public.fn_estoque_entrada('${ORG}', '${corpo}'::jsonb);`, B_DONO)).toContain("clinica_sem_permissao");
  });

  it("apagar a org leva o estoque junto (cascata atravessa as travas de imutabilidade)", () => {
    const org = randomUUID();
    const dono = randomUUID();
    sql(`
      insert into auth.users (id, email) values ('${dono}', 'estoque-cascata-${dono.slice(0, 8)}@invariant.test');
      insert into public.organizations (id, slug, legal_name, display_name) values ('${org}', 'estoque-cascata-${org.slice(0, 8)}', 'C', 'C');
      insert into public.user_organizations (user_id, organization_id, role, accepted_at) values ('${dono}', '${org}', 'admin', now());
      insert into public.organization_modules (organization_id, module) values ('${org}', 'clinica_estoque');
    `);
    const p = produtoNovo({ org, lote: true });
    entrada(dono, { produto_id: p, quantidade: 2, custo_unitario_cents: 100, lote_codigo: "C1" }, org);
    sql(`delete from public.organizations where id = '${org}';`);
    expect(sql(`select count(*) from public.estoque_movimentos where organization_id = '${org}';`)).toBe("0");
    expect(sql(`select count(*) from public.estoque_posicoes where organization_id = '${org}';`)).toBe("0");
  });

  it("apagar o usuário que movimentou só anula a autoria", () => {
    const u = randomUUID();
    sql(`
      insert into auth.users (id, email) values ('${u}', 'estoque-autor-${u.slice(0, 8)}@invariant.test');
      insert into public.user_organizations (user_id, organization_id, role, accepted_at) values ('${u}', '${ORG}', 'agent', now());
    `);
    const p = produtoNovo();
    const e = entrada(u, { produto_id: p, quantidade: 1, custo_unitario_cents: 100 });
    sql(`delete from public.user_organizations where user_id = '${u}'; delete from auth.users where id = '${u}';`);
    expect(sql(`select criado_por is null from public.estoque_movimentos where id = '${e.movimento_id}';`)).toBe("t");
  });
});

describe("ADR-0005 — estoque isolado por regra verificada", () => {
  it("nenhuma FK de estoque_* aponta para fora de organizations, auth.users, o catálogo (produtos e serviços) e o próprio estoque", () => {
    const fora = sql(`
      select coalesce(string_agg(c.conrelid::regclass::text || ' -> ' || c.confrelid::regclass::text, ', '), '')
        from pg_constraint c
        join pg_class t on t.oid = c.conrelid
        join pg_namespace n on n.oid = t.relnamespace
        join pg_class r on r.oid = c.confrelid
        join pg_namespace rn on rn.oid = r.relnamespace
       where c.contype = 'f'
         and n.nspname = 'public'
         and t.relname like 'estoque\\_%'
         and not (
           (rn.nspname = 'public' and (r.relname in ('organizations', 'clinica_produtos', 'calendar_event_types') or r.relname like 'estoque\\_%'))
           or (rn.nspname = 'auth' and r.relname = 'users')
         );
    `);
    expect(fora).toBe("");
    // A regra só vale se houver tabelas para conferir.
    expect(Number(sql(`select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' and c.relname like 'estoque\\_%';`))).toBeGreaterThanOrEqual(4);
  });
});

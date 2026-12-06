import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";

import { beforeAll, describe, expect, it } from "vitest";

/**
 * Módulos Clínica, Fase 4b (migration 0241): saídas automáticas do estoque.
 *
 * Venda e sessão PUBLICAM fatos (ADR-0005); o handler do estoque chama
 * `fn_estoque_baixar` / `fn_estoque_estornar_referencia`. Aqui provamos o banco:
 * o fato nasce com o que o handler precisa (e só para quem tem o módulo), a baixa
 * segue FEFO (R-EST-04), não barra a venda sem saldo (R-EST-02, "permitir com
 * alerta"), é idempotente, e o estorno devolve.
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

const ORG = "e5701241-0000-4000-8000-000000000001";
const ORG_SEM = "e5701241-0000-4000-8000-000000000002";
const GERENTE = "e5701241-1111-4000-8000-000000000001";
const ATENDENTE = "e5701241-1111-4000-8000-000000000002";
const SEM_DONO = "e5701241-1111-4000-8000-000000000003";
const SERVICO = "e5701241-2222-4000-8000-000000000001";
const SERVICO_SEM = "e5701241-2222-4000-8000-000000000002";
const MODELO = "e5701241-4444-4000-8000-000000000001";
const MODELO_SEM = "e5701241-4444-4000-8000-000000000002";

type Baixa = { ja_existia?: boolean; pulado?: string; movimentos?: number; sem_lote?: number; saldo_depois?: number; lotes?: Array<{ lote: string; quantidade: number }> };

function produtoNovo(opts: { lote?: boolean; insumo?: boolean; org?: string } = {}): string {
  const id = randomUUID();
  const insumo = opts.insumo ?? false;
  sql(`
    insert into public.clinica_produtos (id, organization_id, nome, revenda, insumo, preco_venda_cents, controla_lote)
    values ('${id}', '${opts.org ?? ORG}', 'Prod ${id.slice(0, 8)}', ${insumo ? "false" : "true"}, ${insumo ? "true" : "false"},
            ${insumo ? "null" : "5000"}, ${opts.lote ? "true" : "false"});
  `);
  return id;
}

function entrada(produto: string, quantidade: number, lote?: { codigo: string; validade: string }, org = ORG, usuario = ATENDENTE): void {
  const corpo = {
    idempotency_key: randomUUID(),
    produto_id: produto,
    quantidade,
    custo_unitario_cents: 1000,
    ...(lote ? { lote_codigo: lote.codigo, validade: lote.validade } : {}),
  };
  comoUsuario(usuario, `select public.fn_estoque_entrada('${org}', '${JSON.stringify(corpo)}'::jsonb);`);
}

function baixar(produto: string, quantidade: number, chave: string, org = ORG, tipo = "venda"): Baixa {
  return JSON.parse(
    sql(`select public.fn_estoque_baixar('${org}', '${produto}', ${quantidade}, '${tipo}', 'teste', '${randomUUID()}', '${chave}');`),
  ) as Baixa;
}

const saldo = (produto: string) => sql(`select quantidade::numeric(14,0) from public.estoque_posicoes where produto_id = '${produto}';`);
const saldoLote = (produto: string, codigo: string) =>
  sql(`select coalesce(sum(quantidade), 0)::numeric(14,0) from public.estoque_lote_saldos where produto_id = '${produto}' and codigo = '${codigo}';`);

/** Data relativa a hoje, em ISO (yyyy-mm-dd), calculada pelo banco. */
const dia = (dias: number) => sql(`select (current_date + ${dias})::text;`);

function contatoNovo(org = ORG): string {
  const id = randomUUID();
  sql(`
    insert into public.contacts (id, organization_id, name, cpf_hash, cpf_encrypted, birthdate)
    values ('${id}', '${org}', 'Cliente ${id.slice(0, 4)}', '${randomUUID().replace(/-/g, "")}${randomUUID().replace(/-/g, "")}', '\\x01ff', '1990-01-01');
  `);
  return id;
}

function vendaDeProduto(org: string, usuario: string, produto: string, quantidade: number): string {
  const dados = {
    idempotency_key: randomUUID(),
    contact_id: contatoNovo(org),
    itens: [{ tipo: "produto", ref_id: produto, quantidade }],
    pagamentos: [{ forma: "pix", valor_cents: 5000 * quantidade, parcelas: 1 }],
  };
  return (JSON.parse(comoUsuario(usuario, `select public.fn_clinica_criar_venda('${org}', '${JSON.stringify(dados)}'::jsonb);`)) as { id: string }).id;
}

/** Pacote ativo (5 sessões do SERVICO) e uma sessão PENDENTE inserida direto (o fluxo de registro é da 0233). */
function sessaoPendente(org = ORG, modelo = MODELO): string {
  const contato = contatoNovo(org);
  const dados = {
    idempotency_key: randomUUID(),
    contact_id: contato,
    itens: [{ tipo: "pacote", ref_id: modelo, quantidade: 1 }],
    pagamentos: [{ forma: "pix", valor_cents: 50000, parcelas: 1 }],
  };
  const usuario = org === ORG ? ATENDENTE : SEM_DONO;
  const venda = (JSON.parse(comoUsuario(usuario, `select public.fn_clinica_criar_venda('${org}', '${JSON.stringify(dados)}'::jsonb);`)) as { id: string }).id;
  sql(`update public.clinica_vendas set status = 'confirmada', confirmada_em = now(), updated_at = now() where id = '${venda}';`);
  const saldoId = sql(`select s.id from public.clinica_pacote_saldos s join public.clinica_pacotes_cliente p on p.id = s.pacote_id where p.venda_id = '${venda}';`);
  const sessao = randomUUID();
  sql(`
    insert into public.clinica_sessoes (id, organization_id, pacote_id, saldo_id, contact_id, tipo, consome, idempotency_key)
    select '${sessao}', s.organization_id, s.pacote_id, s.id, p.contact_id, 'realizada', true, '${randomUUID()}'
      from public.clinica_pacote_saldos s join public.clinica_pacotes_cliente p on p.id = s.pacote_id
     where s.id = '${saldoId}';
  `);
  return sessao;
}

const confirmarSessao = (s: string) =>
  sql(`update public.clinica_sessoes set status = 'confirmada', confirmacao_metodo = 'gerencia', confirmada_em = now(),
         confirmacao_evidencia = '{"teste":true}'::jsonb, updated_at = now() where id = '${s}';`);
const estornarSessao = (s: string) =>
  sql(`update public.clinica_sessoes set status = 'estornada', estornada_em = now(), estorno_motivo = 'Lançada por engano', updated_at = now() where id = '${s}';`);
const eventos = (tipo: string, entidade: string) =>
  sql(`select count(*) from public.event_log where event_type = '${tipo}' and entity_id = '${entidade}';`);

beforeAll(() => {
  sql(`
    insert into auth.users (id, email) values
      ('${GERENTE}', 'estoque-baixa-gerente@invariant.test'),
      ('${ATENDENTE}', 'estoque-baixa-atendente@invariant.test'),
      ('${SEM_DONO}', 'estoque-baixa-sem@invariant.test')
      on conflict (id) do nothing;
    insert into public.organizations (id, slug, legal_name, display_name) values
      ('${ORG}', 'estoque-baixa-inv', 'Estoque Baixa', 'Estoque Baixa'),
      ('${ORG_SEM}', 'estoque-baixa-inv-sem', 'Estoque Baixa Sem', 'Estoque Baixa Sem')
      on conflict (id) do nothing;
    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
      ('${GERENTE}', '${ORG}', 'manager', now()),
      ('${ATENDENTE}', '${ORG}', 'agent', now()),
      ('${SEM_DONO}', '${ORG_SEM}', 'admin', now())
      on conflict do nothing;
    insert into public.organization_modules (organization_id, module) values
      ('${ORG}', 'clinica_estoque'), ('${ORG}', 'clinica_pacotes'), ('${ORG_SEM}', 'clinica_pacotes')
      on conflict (organization_id, module) do nothing;
    insert into public.calendar_event_types (id, organization_id, name, slug) values
      ('${SERVICO}', '${ORG}', 'Peeling', 'baixa-inv-peeling'),
      ('${SERVICO_SEM}', '${ORG_SEM}', 'Peeling', 'baixa-inv-peeling-sem')
      on conflict (id) do nothing;
    insert into public.clinica_pacote_modelos (id, organization_id, nome, validade_dias) values
      ('${MODELO}', '${ORG}', 'Peeling 5x', 365), ('${MODELO_SEM}', '${ORG_SEM}', 'Peeling 5x', 365)
      on conflict (id) do nothing;
    insert into public.clinica_pacote_modelo_itens (organization_id, modelo_id, event_type_id, quantidade, preco_unitario_cents) values
      ('${ORG}', '${MODELO}', '${SERVICO}', 5, 10000), ('${ORG_SEM}', '${MODELO_SEM}', '${SERVICO_SEM}', 5, 10000)
      on conflict do nothing;
  `);
});

describe("baixa automática — FEFO (R-EST-04)", () => {
  it("sai do lote que vence primeiro; lote vencido não sai", () => {
    const p = produtoNovo({ lote: true });
    entrada(p, 5, { codigo: "TARDE", validade: dia(120) });
    entrada(p, 4, { codigo: "CEDO", validade: dia(40) });
    entrada(p, 10, { codigo: "VENCIDO", validade: dia(-3) });
    const r = baixar(p, 7, `t:${randomUUID()}`);
    expect(r.movimentos).toBe(2);
    expect(saldoLote(p, "CEDO")).toBe("0");
    expect(saldoLote(p, "TARDE")).toBe("2");
    expect(saldoLote(p, "VENCIDO")).toBe("10");
    expect(saldo(p)).toBe("12");
  });

  it("⭐ sem saldo a baixa NÃO falha (venda segue com alerta): o que falta sai sem lote e o saldo fica negativo", () => {
    const p = produtoNovo({ lote: true });
    entrada(p, 2, { codigo: "UNICO", validade: dia(90) });
    const r = baixar(p, 5, `t:${randomUUID()}`);
    expect(r.sem_lote).toBe(3);
    expect(Number(r.saldo_depois)).toBe(-3);
    expect(saldoLote(p, "UNICO")).toBe("0");
    expect(sql(`select count(*) from public.fn_estoque_conferir_posicoes('${ORG}');`)).toBe("0");
  });

  it("produto sem lote e sem nenhuma entrada também baixa (fica negativo)", () => {
    const p = produtoNovo();
    const r = baixar(p, 2, `t:${randomUUID()}`);
    expect(Number(r.saldo_depois)).toBe(-2);
  });

  it("idempotente: a mesma chave não baixa duas vezes", () => {
    const p = produtoNovo({ lote: true });
    entrada(p, 3, { codigo: "A", validade: dia(30) });
    entrada(p, 3, { codigo: "B", validade: dia(60) });
    const chave = `t:${randomUUID()}`;
    baixar(p, 4, chave);
    const de_novo = baixar(p, 4, chave);
    expect(de_novo.ja_existia).toBe(true);
    expect(saldo(p)).toBe("2");
  });

  it("org sem o módulo: a baixa é pulada, nada é gravado", () => {
    const p = produtoNovo({ org: ORG_SEM });
    expect(baixar(p, 1, `t:${randomUUID()}`, ORG_SEM).pulado).toBe("modulo_inativo");
    expect(sql(`select count(*) from public.estoque_movimentos where produto_id = '${p}';`)).toBe("0");
  });

  it("só o service role baixa: usuário logado não chama a função", () => {
    const p = produtoNovo();
    expect(
      erro(`select public.fn_estoque_baixar('${ORG}', '${p}', 1, 'venda', 'teste', '${randomUUID()}', 'x:${randomUUID()}');`, GERENTE),
    ).toContain("permission denied");
  });
});

describe("estorno por documento", () => {
  it("devolve as baixas do documento (inclusive as sem lote) e é idempotente", () => {
    const p = produtoNovo({ lote: true });
    entrada(p, 2, { codigo: "L", validade: dia(90) });
    const ref = randomUUID();
    sql(`select public.fn_estoque_baixar('${ORG}', '${p}', 3, 'consumo', 'clinica_sessao', '${ref}', 'consumo:${ref}:${p}');`);
    expect(saldo(p)).toBe("-1");
    expect(sql(`select public.fn_estoque_estornar_referencia('${ORG}', 'clinica_sessao', '${ref}', 'Sessão estornada');`)).toBe("2");
    expect(saldo(p)).toBe("2");
    expect(saldoLote(p, "L")).toBe("2");
    expect(sql(`select public.fn_estoque_estornar_referencia('${ORG}', 'clinica_sessao', '${ref}', 'Sessão estornada');`)).toBe("0");
    expect(sql(`select count(*) from public.fn_estoque_conferir_posicoes('${ORG}');`)).toBe("0");
  });
});

describe("fatos publicados pela venda (R-EST-01 por evento)", () => {
  it("⭐ venda de produto confirmada publica os itens (trigger adiado vê os itens)", () => {
    const p = produtoNovo();
    const venda = vendaDeProduto(ORG, ATENDENTE, p, 3);
    expect(eventos("clinica_venda.produtos_confirmados", venda)).toBe("1");
    const itens = JSON.parse(
      sql(`select payload -> 'itens' from public.event_log where event_type = 'clinica_venda.produtos_confirmados' and entity_id = '${venda}';`),
    ) as Array<{ produto_id: string; quantidade: number; item_id: string }>;
    expect(itens).toHaveLength(1);
    expect(itens[0]?.produto_id).toBe(p);
    expect(itens[0]?.quantidade).toBe(3);
  });

  it("org sem o módulo de estoque não ganha o evento", () => {
    const p = produtoNovo({ org: ORG_SEM });
    const venda = vendaDeProduto(ORG_SEM, SEM_DONO, p, 1);
    expect(eventos("clinica_venda.produtos_confirmados", venda)).toBe("0");
  });
});

describe("fatos publicados pela sessão (R-EST-03)", () => {
  it("confirmada publica o serviço; estornada depois de confirmada publica o estorno", () => {
    const s = sessaoPendente();
    expect(eventos("clinica_sessao.confirmada", s)).toBe("0");
    confirmarSessao(s);
    expect(eventos("clinica_sessao.confirmada", s)).toBe("1");
    expect(sql(`select payload ->> 'event_type_id' from public.event_log where event_type = 'clinica_sessao.confirmada' and entity_id = '${s}';`)).toBe(
      SERVICO,
    );
    estornarSessao(s);
    expect(eventos("clinica_sessao.estornada", s)).toBe("1");
  });

  it("pendente estornada nunca consumiu: não publica estorno", () => {
    const s = sessaoPendente();
    estornarSessao(s);
    expect(eventos("clinica_sessao.estornada", s)).toBe("0");
  });

  it("org sem o módulo de estoque não ganha evento de sessão", () => {
    const s = sessaoPendente(ORG_SEM, MODELO_SEM);
    confirmarSessao(s);
    expect(eventos("clinica_sessao.confirmada", s)).toBe("0");
  });
});

describe("ficha técnica", () => {
  it("gerente salva os insumos do serviço; substitui em bloco", () => {
    const a = produtoNovo({ insumo: true });
    const b = produtoNovo({ insumo: true });
    const salvar = (itens: unknown[]) =>
      comoUsuario(GERENTE, `select public.fn_estoque_salvar_ficha('${ORG}', '${SERVICO}', '${JSON.stringify(itens)}'::jsonb);`);
    expect(salvar([{ produto_id: a, quantidade: 2.5 }, { produto_id: b, quantidade: 1 }])).toBe("2");
    expect(salvar([{ produto_id: b, quantidade: 3 }])).toBe("1");
    expect(sql(`select string_agg(produto_id::text || ':' || quantidade::numeric(14,1), ',') from public.estoque_fichas_tecnicas where event_type_id = '${SERVICO}';`)).toBe(
      `${b}:3.0`,
    );
  });

  it("atendente não edita; produto que não é insumo é recusado; serviço de outra org não existe", () => {
    const revenda = produtoNovo();
    const insumo = produtoNovo({ insumo: true });
    const chamada = (servico: string, itens: unknown[]) =>
      `select public.fn_estoque_salvar_ficha('${ORG}', '${servico}', '${JSON.stringify(itens)}'::jsonb);`;
    expect(erro(chamada(SERVICO, [{ produto_id: insumo, quantidade: 1 }]), ATENDENTE)).toContain("clinica_sem_permissao");
    expect(erro(chamada(SERVICO, [{ produto_id: revenda, quantidade: 1 }]), GERENTE)).toContain("estoque_ficha_produto_invalido");
    expect(erro(chamada(SERVICO_SEM, [{ produto_id: insumo, quantidade: 1 }]), GERENTE)).toContain("estoque_servico_nao_encontrado");
  });
});

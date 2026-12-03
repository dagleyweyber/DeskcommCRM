import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";

import { beforeAll, describe, expect, it } from "vitest";

import { CONFIG_PADRAO } from "@/lib/clinica/catalogo";

/**
 * Venda da clínica (migration 0229) contra o Postgres do `pnpm test:db`,
 * com o papel `authenticated` e JWT simulado. Prova as regras que não podem
 * depender da tela nem da rota:
 *
 *  - R-PAC-10: preço e cópia saem do CATÁLOGO, nunca do pedido; mudar o
 *    catálogo depois não muda a venda.
 *  - R-DES-01: desconto acima do limite do papel espera aprovação; o gerente
 *    aprova até o limite DELE, acima disso só o dono; sempre com motivo.
 *  - idempotência no banco (mesma chave = mesma venda);
 *  - CPF e nascimento obrigatórios (gravados no contato que não tem; nunca
 *    sobrescreve);
 *  - escrita só pelas funções: nem atendente nem gerente escrevem direto;
 *  - imutabilidade de itens/valores e máquina de estados (vale até para o
 *    service role);
 *  - módulo e isolamento entre orgs;
 *  - venda confirmada emite `clinica_venda.confirmada` no event_log.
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

function erroSuper(comando: string): string {
  try {
    sql(comando);
    return "";
  } catch (e) {
    const err = e as { stderr?: string; message?: string };
    return String(err.stderr ?? err.message ?? e);
  }
}

const ORG_A = "c1ca0000-0000-4000-8000-0000000000c1";
const ORG_B = "c1ca0000-0000-4000-8000-0000000000c2";
const A_DONO = "c1ca0000-1111-4000-8000-0000000000c1";
const A_GERENTE = "c1ca0000-1111-4000-8000-0000000000c2";
const A_ATENDENTE = "c1ca0000-1111-4000-8000-0000000000c3";
const A_LEITOR = "c1ca0000-1111-4000-8000-0000000000c4";
const B_DONO = "c1ca0000-1111-4000-8000-0000000000d1";
const SERV_1 = "c1ca0000-2222-4000-8000-0000000000c1";
const SERV_2 = "c1ca0000-2222-4000-8000-0000000000c2";
const PACOTE = "c1ca0000-4444-4000-8000-0000000000c1";
const PRODUTO = "c1ca0000-3333-4000-8000-0000000000c1";
const INSUMO = "c1ca0000-3333-4000-8000-0000000000c2";
const CONTATO_SEM_DOC = "c1ca0000-5555-4000-8000-0000000000c1";
const CONTATO_COM_DOC = "c1ca0000-5555-4000-8000-0000000000c2";
const CONTATO_B = "c1ca0000-5555-4000-8000-0000000000d1";

// Pacote: 10 × R$ 100,00 + 5 × R$ 200,00 = R$ 2.000,00. Produto: R$ 50,00.
const PRECO_PACOTE = 10 * 10000 + 5 * 20000;
const PRECO_PRODUTO = 5000;

const DOC = { cpf_hash: "a".repeat(64), cpf_cifrado_hex: "01aabbcc", nascimento: "1990-05-20" };

type Dados = Record<string, unknown>;

function venda(contato: string, extra: Dados = {}): Dados {
  return {
    idempotency_key: randomUUID(),
    contact_id: contato,
    itens: [{ tipo: "pacote", ref_id: PACOTE, quantidade: 1 }],
    pagamentos: [{ forma: "pix", valor_cents: PRECO_PACOTE, parcelas: 1 }],
    ...extra,
  };
}

const criar = (org: string, dados: Dados) =>
  `select public.fn_clinica_criar_venda('${org}', '${JSON.stringify(dados)}'::jsonb);`;

function criarComo(userId: string, dados: Dados): { id: string; status: string; ja_existia: boolean } {
  return JSON.parse(comoUsuario(userId, criar(ORG_A, dados)));
}

/** Contato novo e sem documento, para cada teste que grava documento. */
function contatoNovo(): string {
  const id = randomUUID();
  sql(`insert into public.contacts (id, organization_id, name) values ('${id}', '${ORG_A}', 'Paciente ${id.slice(0, 6)}');`);
  return id;
}

let leadA = "";

beforeAll(() => {
  sql(`
    insert into auth.users (id, email) values
      ('${A_DONO}', 'clinica-venda-a-dono@invariant.test'),
      ('${A_GERENTE}', 'clinica-venda-a-gerente@invariant.test'),
      ('${A_ATENDENTE}', 'clinica-venda-a-atendente@invariant.test'),
      ('${A_LEITOR}', 'clinica-venda-a-leitor@invariant.test'),
      ('${B_DONO}', 'clinica-venda-b-dono@invariant.test')
      on conflict (id) do nothing;
    insert into public.organizations (id, slug, legal_name, display_name) values
      ('${ORG_A}', 'clinica-venda-inv-a', 'Clinica Venda A', 'Clinica Venda A'),
      ('${ORG_B}', 'clinica-venda-inv-b', 'Clinica Venda B', 'Clinica Venda B')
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
      ('${SERV_1}', '${ORG_A}', 'Laser axila', 'venda-inv-laser'),
      ('${SERV_2}', '${ORG_A}', 'Criolipólise', 'venda-inv-crio')
      on conflict (id) do nothing;
    insert into public.clinica_pacote_modelos (id, organization_id, nome, validade_dias) values
      ('${PACOTE}', '${ORG_A}', 'Laser + Crio', 365) on conflict (id) do nothing;
    insert into public.clinica_pacote_modelo_itens
      (organization_id, modelo_id, event_type_id, quantidade, preco_unitario_cents, posicao) values
      ('${ORG_A}', '${PACOTE}', '${SERV_1}', 10, 10000, 0),
      ('${ORG_A}', '${PACOTE}', '${SERV_2}', 5, 20000, 1)
      on conflict do nothing;
    insert into public.clinica_produtos (id, organization_id, nome, revenda, preco_venda_cents) values
      ('${PRODUTO}', '${ORG_A}', 'Protetor solar', true, ${PRECO_PRODUTO}) on conflict (id) do nothing;
    insert into public.clinica_produtos (id, organization_id, nome, insumo) values
      ('${INSUMO}', '${ORG_A}', 'Gel condutor', true) on conflict (id) do nothing;
    insert into public.contacts (id, organization_id, name) values
      ('${CONTATO_SEM_DOC}', '${ORG_A}', 'Paciente sem documento'),
      ('${CONTATO_B}', '${ORG_B}', 'Paciente B')
      on conflict (id) do nothing;
    insert into public.contacts (id, organization_id, name, cpf_hash, cpf_encrypted, birthdate) values
      ('${CONTATO_COM_DOC}', '${ORG_A}', 'Paciente com documento', '${"b".repeat(64)}', '\\x01ff', '1985-01-01')
      on conflict (id) do nothing;
  `);
  // WITH … SELECT: o psql -tA devolve só o id (INSERT … RETURNING imprimiria a tag).
  leadA = sql(`
    with novo as (
      insert into public.crm_leads (organization_id, pipeline_id, stage_id, contact_id, title, source, source_metadata)
      select '${ORG_A}', p.id, s.id, '${CONTATO_COM_DOC}', 'Lead da venda', 'meta_ads', '{"campaign":"Laser verão"}'::jsonb
        from public.crm_pipelines p
        join public.crm_stages s on s.pipeline_id = p.id and not s.is_won and not s.is_lost and not s.is_archived
       where p.organization_id = '${ORG_A}'
       order by s.position limit 1
      returning id
    )
    select id from novo;
  `);
});

describe("criar venda — documento obrigatório", () => {
  it("sem CPF/nascimento no contato e sem documento no pedido: recusa", () => {
    expect(erroComoUsuario(A_ATENDENTE, criar(ORG_A, venda(CONTATO_SEM_DOC)))).toContain(
      "clinica_venda_sem_documento",
    );
  });

  it("com documento no pedido: grava no contato (hash + cifrado + nascimento)", () => {
    const c = contatoNovo();
    const r = criarComo(A_ATENDENTE, venda(c, { documento: DOC }));
    expect(r.status).toBe("aguardando_contrato");
    expect(sql(`select cpf_hash = '${DOC.cpf_hash}', cpf_encrypted is not null, birthdate from public.contacts where id = '${c}';`)).toBe(
      "t|t|1990-05-20",
    );
  });

  it("nunca sobrescreve o CPF que o contato já tem", () => {
    expect(
      erroComoUsuario(A_ATENDENTE, criar(ORG_A, venda(CONTATO_COM_DOC, { documento: DOC }))),
    ).toContain("clinica_venda_cpf_divergente");
  });

  it("CPF de outro contato da mesma org é recusado (índice único)", () => {
    expect(erroComoUsuario(A_ATENDENTE, criar(ORG_A, venda(contatoNovo(), { documento: { ...DOC, cpf_hash: "b".repeat(64) } })))).toContain(
      "uniq_contacts_org_cpf",
    );
  });
});

describe("criar venda — R-PAC-10: preço e cópia saem do catálogo", () => {
  it("pacote + 2 produtos: subtotal do catálogo; preço enviado no pedido é ignorado", () => {
    const r = criarComo(
      A_ATENDENTE,
      venda(CONTATO_COM_DOC, {
        itens: [
          { tipo: "pacote", ref_id: PACOTE, quantidade: 1, preco: 1, preco_unitario_cents: 1 },
          { tipo: "produto", ref_id: PRODUTO, quantidade: 2 },
        ],
        pagamentos: [{ forma: "pix", valor_cents: PRECO_PACOTE + 2 * PRECO_PRODUTO, parcelas: 1 }],
      }),
    );
    expect(sql(`select subtotal_cents, total_cents, status from public.clinica_vendas where id = '${r.id}';`)).toBe(
      `${PRECO_PACOTE + 2 * PRECO_PRODUTO}|${PRECO_PACOTE + 2 * PRECO_PRODUTO}|aguardando_contrato`,
    );
    expect(
      sql(`select snapshot -> 'itens' -> 0 ->> 'servico', (snapshot ->> 'preco_cents')::bigint from public.clinica_venda_itens where venda_id = '${r.id}' and tipo = 'pacote';`),
    ).toBe(`Laser axila|${PRECO_PACOTE}`);
  });

  it("mudar o preço do catálogo depois não muda a venda", () => {
    const r = criarComo(A_ATENDENTE, venda(CONTATO_COM_DOC));
    sql(`update public.clinica_pacote_modelo_itens set preco_unitario_cents = 99999 where modelo_id = '${PACOTE}' and event_type_id = '${SERV_1}';`);
    try {
      expect(sql(`select total_cents, (select (snapshot ->> 'preco_cents')::bigint from public.clinica_venda_itens where venda_id = v.id) from public.clinica_vendas v where id = '${r.id}';`)).toBe(
        `${PRECO_PACOTE}|${PRECO_PACOTE}`,
      );
    } finally {
      sql(`update public.clinica_pacote_modelo_itens set preco_unitario_cents = 10000 where modelo_id = '${PACOTE}' and event_type_id = '${SERV_1}';`);
    }
  });

  it("insumo (não é revenda) não se vende", () => {
    expect(
      erroComoUsuario(
        A_ATENDENTE,
        criar(ORG_A, venda(CONTATO_COM_DOC, { itens: [{ tipo: "produto", ref_id: INSUMO, quantidade: 1 }], pagamentos: [] })),
      ),
    ).toContain("clinica_venda_item_indisponivel");
  });

  it("guarda o lead aberto do contato e a ORIGEM dele", () => {
    const r = criarComo(A_ATENDENTE, venda(CONTATO_COM_DOC));
    expect(sql(`select lead_id, origem ->> 'lead_source', origem -> 'source_metadata' ->> 'campaign' from public.clinica_vendas where id = '${r.id}';`)).toBe(
      `${leadA}|meta_ads|Laser verão`,
    );
  });

  it("pagamento que não fecha com o total é recusado", () => {
    expect(
      erroComoUsuario(
        A_ATENDENTE,
        criar(ORG_A, venda(CONTATO_COM_DOC, { pagamentos: [{ forma: "pix", valor_cents: 100, parcelas: 1 }] })),
      ),
    ).toContain("clinica_venda_pagamento_nao_fecha");
  });

  it("pix não parcela", () => {
    expect(
      erroComoUsuario(
        A_ATENDENTE,
        criar(ORG_A, venda(CONTATO_COM_DOC, { pagamentos: [{ forma: "pix", valor_cents: PRECO_PACOTE, parcelas: 3 }] })),
      ),
    ).toContain("clinica_venda_pagamentos_parcelado");
  });
});

describe("idempotência no banco", () => {
  it("mesma chave devolve a MESMA venda e não cria outra", () => {
    const dados = venda(CONTATO_COM_DOC);
    const a = criarComo(A_ATENDENTE, dados);
    const b = criarComo(A_ATENDENTE, dados);
    expect(b.id).toBe(a.id);
    expect(b.ja_existia).toBe(true);
    expect(sql(`select count(*) from public.clinica_vendas where idempotency_key = '${dados.idempotency_key as string}';`)).toBe("1");
  });
});

describe("desconto — rateio e R-DES-01", () => {
  it("rateio por maiores restos: soma fecha no centavo e nenhum item fica negativo", () => {
    const total = PRECO_PACOTE + PRECO_PRODUTO;
    const r = criarComo(
      A_ATENDENTE,
      venda(CONTATO_COM_DOC, {
        itens: [
          { tipo: "pacote", ref_id: PACOTE, quantidade: 1 },
          { tipo: "produto", ref_id: PRODUTO, quantidade: 1 },
        ],
        desconto: { tipo: "valor", valor: 1001 },
        pagamentos: [{ forma: "cartao_credito", valor_cents: total - 1001, parcelas: 10 }],
      }),
    );
    expect(
      sql(`select sum(desconto_cents), bool_and(total_cents = subtotal_cents - desconto_cents and total_cents >= 0) from public.clinica_venda_itens where venda_id = '${r.id}';`),
    ).toBe("1001|t");
  });

  it("atendente dentro do limite (10%): segue sem aprovação", () => {
    const r = criarComo(
      A_ATENDENTE,
      venda(CONTATO_COM_DOC, {
        desconto: { tipo: "pct", valor: 10 },
        pagamentos: [{ forma: "pix", valor_cents: 180000, parcelas: 1 }],
      }),
    );
    expect(r.status).toBe("aguardando_contrato");
  });

  it("atendente acima do limite: espera aprovação; atendente não aprova; gerente aprova com motivo", () => {
    const r = criarComo(
      A_ATENDENTE,
      venda(CONTATO_COM_DOC, {
        desconto: { tipo: "pct", valor: 15 },
        pagamentos: [{ forma: "pix", valor_cents: 170000, parcelas: 1 }],
      }),
    );
    expect(r.status).toBe("aguardando_aprovacao");
    const aprovar = (motivo: string) =>
      `select public.fn_clinica_aprovar_desconto_venda('${ORG_A}', '${r.id}', '${motivo}');`;
    expect(erroComoUsuario(A_ATENDENTE, aprovar("Cliente antiga"))).toContain("clinica_sem_permissao");
    expect(erroComoUsuario(A_GERENTE, aprovar("ok"))).toContain("clinica_motivo_obrigatorio");
    expect(JSON.parse(comoUsuario(A_GERENTE, aprovar("Cliente antiga, fidelidade"))).status).toBe("aguardando_contrato");
    expect(sql(`select desconto_aprovado_por, desconto_motivo from public.clinica_vendas where id = '${r.id}';`)).toBe(
      `${A_GERENTE}|Cliente antiga, fidelidade`,
    );
  });

  it("acima do limite do GERENTE (20%): gerente não aprova, dono aprova", () => {
    const r = criarComo(
      A_ATENDENTE,
      venda(CONTATO_COM_DOC, {
        desconto: { tipo: "pct", valor: 30 },
        pagamentos: [{ forma: "pix", valor_cents: 140000, parcelas: 1 }],
      }),
    );
    const aprovar = `select public.fn_clinica_aprovar_desconto_venda('${ORG_A}', '${r.id}', 'Campanha de aniversário');`;
    expect(erroComoUsuario(A_GERENTE, aprovar)).toContain("clinica_desconto_acima_do_seu_limite");
    expect(JSON.parse(comoUsuario(A_DONO, aprovar)).status).toBe("aguardando_contrato");
  });

  it("dono vende com qualquer desconto sem aprovação", () => {
    const r = criarComo(
      A_DONO,
      venda(CONTATO_COM_DOC, {
        desconto: { tipo: "pct", valor: 50 },
        pagamentos: [{ forma: "pix", valor_cents: 100000, parcelas: 1 }],
      }),
    );
    expect(r.status).toBe("aguardando_contrato");
  });

  it("limite padrão sem linha de configuração == CONFIG_PADRAO (TS)", () => {
    expect(
      sql(`select public.fn_clinica_limite_desconto('${ORG_A}', 'agent')::float8, public.fn_clinica_limite_desconto('${ORG_A}', 'manager')::float8, public.fn_clinica_limite_desconto('${ORG_A}', 'admin') is null;`),
    ).toBe(`${CONFIG_PADRAO.desconto_max_pct_atendente}|${CONFIG_PADRAO.desconto_max_pct_gerente}|t`);
  });
});

describe("venda só de produto: confirma na hora e emite o evento", () => {
  it("status confirmada + linha clinica_venda.confirmada no event_log", () => {
    const r = criarComo(
      A_ATENDENTE,
      venda(CONTATO_COM_DOC, {
        itens: [{ tipo: "produto", ref_id: PRODUTO, quantidade: 1 }],
        pagamentos: [{ forma: "dinheiro", valor_cents: PRECO_PRODUTO, parcelas: 1 }],
      }),
    );
    expect(r.status).toBe("confirmada");
    expect(
      sql(`select count(*), max(payload ->> 'lead_id'), max((payload ->> 'total_cents')::bigint) from public.event_log where event_type = 'clinica_venda.confirmada' and entity_id = '${r.id}';`),
    ).toBe(`1|${leadA}|${PRECO_PRODUTO}`);
  });

  it("pacote aguardando contrato NÃO emite evento", () => {
    const r = criarComo(A_ATENDENTE, venda(CONTATO_COM_DOC));
    expect(sql(`select count(*) from public.event_log where entity_id = '${r.id}';`)).toBe("0");
  });
});

describe("cancelar", () => {
  it("gerente cancela venda aguardando contrato, com motivo; atendente não", () => {
    const r = criarComo(A_ATENDENTE, venda(CONTATO_COM_DOC));
    const cancelar = (m: string) => `select public.fn_clinica_cancelar_venda('${ORG_A}', '${r.id}', '${m}');`;
    expect(erroComoUsuario(A_ATENDENTE, cancelar("Desistiu da compra"))).toContain("clinica_sem_permissao");
    expect(erroComoUsuario(A_GERENTE, cancelar("x"))).toContain("clinica_motivo_obrigatorio");
    expect(JSON.parse(comoUsuario(A_GERENTE, cancelar("Desistiu da compra"))).status).toBe("cancelada");
  });

  it("venda confirmada não se cancela por aqui (distrato é outra fase)", () => {
    const r = criarComo(
      A_ATENDENTE,
      venda(CONTATO_COM_DOC, {
        itens: [{ tipo: "produto", ref_id: PRODUTO, quantidade: 1 }],
        pagamentos: [{ forma: "pix", valor_cents: PRECO_PRODUTO, parcelas: 1 }],
      }),
    );
    expect(
      erroComoUsuario(A_GERENTE, `select public.fn_clinica_cancelar_venda('${ORG_A}', '${r.id}', 'Desistiu da compra');`),
    ).toContain("clinica_venda_estado_invalido");
  });
});

describe("escrita só pelas funções", () => {
  it("atendente não insere venda direto (sem INSERT para authenticated)", () => {
    expect(
      erroComoUsuario(
        A_ATENDENTE,
        `insert into public.clinica_vendas (organization_id, contact_id, status, subtotal_cents, total_cents, idempotency_key)
         values ('${ORG_A}', '${CONTATO_COM_DOC}', 'confirmada', 1, 1, gen_random_uuid());`,
      ),
    ).toContain("permission denied");
  });

  it("gerente não muda o estado direto (pularia a aprovação)", () => {
    const r = criarComo(
      A_ATENDENTE,
      venda(CONTATO_COM_DOC, {
        desconto: { tipo: "pct", valor: 40 },
        pagamentos: [{ forma: "pix", valor_cents: 120000, parcelas: 1 }],
      }),
    );
    expect(
      erroComoUsuario(A_GERENTE, `update public.clinica_vendas set status = 'aguardando_contrato' where id = '${r.id}';`),
    ).toContain("permission denied");
  });

  it("leitor (viewer) não vende", () => {
    expect(erroComoUsuario(A_LEITOR, criar(ORG_A, venda(CONTATO_COM_DOC)))).toContain("clinica_sem_permissao");
  });

  it("anon não executa a função", () => {
    expect(
      sql(`select has_function_privilege('anon', 'public.fn_clinica_criar_venda(uuid, jsonb)', 'EXECUTE');`),
    ).toBe("f");
  });
});

describe("imutabilidade (vale até para o service role)", () => {
  it("item gravado não muda", () => {
    const r = criarComo(A_ATENDENTE, venda(CONTATO_COM_DOC));
    expect(erroSuper(`update public.clinica_venda_itens set total_cents = 1, subtotal_cents = 1, preco_unitario_cents = 1 where venda_id = '${r.id}';`)).toContain(
      "clinica_venda_imutavel",
    );
  });

  it("valor da venda não muda", () => {
    const r = criarComo(A_ATENDENTE, venda(CONTATO_COM_DOC));
    expect(erroSuper(`update public.clinica_vendas set desconto_cents = 1, total_cents = subtotal_cents - 1 where id = '${r.id}';`)).toContain(
      "clinica_venda_imutavel",
    );
  });

  it("estado só anda pela máquina: confirmada não volta", () => {
    const r = criarComo(
      A_ATENDENTE,
      venda(CONTATO_COM_DOC, {
        itens: [{ tipo: "produto", ref_id: PRODUTO, quantidade: 1 }],
        pagamentos: [{ forma: "pix", valor_cents: PRECO_PRODUTO, parcelas: 1 }],
      }),
    );
    expect(erroSuper(`update public.clinica_vendas set status = 'aguardando_contrato' where id = '${r.id}';`)).toContain(
      "clinica_venda_transicao_invalida",
    );
  });
});

describe("módulo e isolamento", () => {
  it("dono de B não vende em A (não é membro)", () => {
    expect(erroComoUsuario(B_DONO, criar(ORG_A, venda(CONTATO_COM_DOC)))).toContain("clinica_sem_permissao");
  });

  it("dono de B não vende nem na PRÓPRIA org: B não contratou o módulo", () => {
    expect(erroComoUsuario(B_DONO, criar(ORG_B, venda(CONTATO_B)))).toContain("clinica_modulo_inativo");
  });

  it("dono de B não lê nenhuma venda de A", () => {
    expect(comoUsuario(B_DONO, `select count(*) from public.clinica_vendas;`)).toBe("0");
    expect(comoUsuario(B_DONO, `select count(*) from public.clinica_venda_itens;`)).toBe("0");
  });

  it("contato de OUTRA org não entra na venda", () => {
    expect(erroComoUsuario(A_ATENDENTE, criar(ORG_A, venda(CONTATO_B)))).toContain("clinica_venda_contato_invalido");
  });

  it("leitor de A lê as vendas de A", () => {
    expect(Number(comoUsuario(A_LEITOR, `select count(*) from public.clinica_vendas;`))).toBeGreaterThan(0);
  });
});

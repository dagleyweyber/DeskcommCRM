import { execFileSync } from "node:child_process";

import { beforeAll, describe, expect, it } from "vitest";

/**
 * Conferência financeira das vendas (migration 0261), contra o Postgres do
 * `pnpm test:db`, com o papel `authenticated` e JWT simulado:
 *
 *  - acesso: equipe financeira (mesmo leitor) vê e confere; gerente vê e
 *    responde, não confere; dono faz tudo e monta a equipe; atendente e
 *    leitor fora da equipe não veem; outra org não vê;
 *  - extrato: uma linha por pagamento, venda cancelada aparece (marcada),
 *    período inválido é recusado;
 *  - transições: conferir em lote pula o já conferido; divergir/responder/
 *    desfazer exigem texto e vão uma por vez; transição fora do fluxo é erro;
 *  - Central: divergir abre aviso; responder resolve o anterior e abre outro;
 *  - auditoria: cada ação vira evento; evento não é alterado nem apagado;
 *    ninguém escreve direto nas tabelas; anon não executa nada.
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

const ORG_A = "c0f10000-0000-4000-8000-0000000000a1";
const ORG_B = "c0f10000-0000-4000-8000-0000000000b1";
const DONO = "c0f10000-1111-4000-8000-0000000000a1";
const GERENTE = "c0f10000-1111-4000-8000-0000000000a2";
const ATENDENTE = "c0f10000-1111-4000-8000-0000000000a3";
const FINANCEIRO = "c0f10000-1111-4000-8000-0000000000a4"; // leitor + equipe financeira
const LEITOR = "c0f10000-1111-4000-8000-0000000000a5";
const B_DONO = "c0f10000-1111-4000-8000-0000000000b1";
const FORA = "c0f10000-1111-4000-8000-0000000000f1"; // sem unidade nenhuma
const CONTATO = "c0f10000-2222-4000-8000-0000000000a1";
const VENDA = "c0f10000-3333-4000-8000-0000000000a1";
const VENDA_CANCELADA = "c0f10000-3333-4000-8000-0000000000a2";
const PAG_PIX = "c0f10000-4444-4000-8000-0000000000a1";
const PAG_CARTAO = "c0f10000-4444-4000-8000-0000000000a2";
const PAG_CANCELADA = "c0f10000-4444-4000-8000-0000000000a3";

const hoje = `(now() at time zone 'America/Sao_Paulo')::date`;
const extrato = (org: string) => `select public.fn_clinica_extrato_vendas('${org}', ${hoje} - 1, ${hoje});`;
const acao = (pags: string[], a: string, texto: string | null) =>
  `select public.fn_clinica_conferencia_acao('${ORG_A}', array[${pags.map((p) => `'${p}'`).join(",")}]::uuid[], '${a}', ${
    texto === null ? "null" : `'${texto}'`
  });`;
const statusDe = (pag: string) =>
  sql(`select coalesce((select status from public.clinica_conferencias where pagamento_id = '${pag}'), 'pendente');`);

beforeAll(() => {
  sql(`
    insert into auth.users (id, email) values
      ('${DONO}', 'conf-dono@invariant.test'),
      ('${GERENTE}', 'conf-gerente@invariant.test'),
      ('${ATENDENTE}', 'conf-atendente@invariant.test'),
      ('${FINANCEIRO}', 'conf-financeiro@invariant.test'),
      ('${LEITOR}', 'conf-leitor@invariant.test'),
      ('${B_DONO}', 'conf-b@invariant.test'),
      ('${FORA}', 'conf-fora@invariant.test')
      on conflict (id) do nothing;
    insert into public.organizations (id, slug, legal_name, display_name) values
      ('${ORG_A}', 'conf-inv-a', 'Conf A', 'Conf A'),
      ('${ORG_B}', 'conf-inv-b', 'Conf B', 'Conf B')
      on conflict (id) do nothing;
    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
      ('${DONO}', '${ORG_A}', 'admin', now()),
      ('${GERENTE}', '${ORG_A}', 'manager', now()),
      ('${ATENDENTE}', '${ORG_A}', 'agent', now()),
      ('${FINANCEIRO}', '${ORG_A}', 'viewer', now()),
      ('${LEITOR}', '${ORG_A}', 'viewer', now()),
      ('${B_DONO}', '${ORG_B}', 'admin', now())
      on conflict do nothing;
    insert into public.organization_modules (organization_id, module) values
      ('${ORG_A}', 'clinica_pacotes'), ('${ORG_B}', 'clinica_pacotes')
      on conflict (organization_id, module) do nothing;

    insert into public.contacts (id, organization_id, display_name)
      values ('${CONTATO}', '${ORG_A}', 'Cliente da Conferência') on conflict (id) do nothing;

    insert into public.clinica_vendas (id, organization_id, contact_id, status, subtotal_cents, total_cents, idempotency_key)
      values ('${VENDA}', '${ORG_A}', '${CONTATO}', 'aguardando_contrato', 50000, 50000, gen_random_uuid())
      on conflict (id) do nothing;
    insert into public.clinica_venda_pagamentos (id, organization_id, venda_id, forma, valor_cents, parcelas, posicao) values
      ('${PAG_PIX}', '${ORG_A}', '${VENDA}', 'pix', 20000, 1, 0),
      ('${PAG_CARTAO}', '${ORG_A}', '${VENDA}', 'cartao_credito', 30000, 3, 1)
      on conflict (id) do nothing;

    insert into public.clinica_vendas (id, organization_id, contact_id, status, subtotal_cents, total_cents,
                                       idempotency_key, cancelada_em, cancelamento_motivo)
      values ('${VENDA_CANCELADA}', '${ORG_A}', '${CONTATO}', 'cancelada', 9900, 9900, gen_random_uuid(), now(), 'desistiu')
      on conflict (id) do nothing;
    insert into public.clinica_venda_pagamentos (id, organization_id, venda_id, forma, valor_cents, parcelas, posicao)
      values ('${PAG_CANCELADA}', '${ORG_A}', '${VENDA_CANCELADA}', 'dinheiro', 9900, 1, 0)
      on conflict (id) do nothing;
  `);
});

describe("0261 — equipe financeira e acesso", () => {
  it("só o dono monta a equipe, e só com quem já é da unidade", () => {
    expect(
      erroComoUsuario(GERENTE, `select public.fn_clinica_financeiro_membro_definir('${ORG_A}', '${FINANCEIRO}', true);`),
    ).toContain("clinica_sem_permissao");
    expect(
      erroComoUsuario(DONO, `select public.fn_clinica_financeiro_membro_definir('${ORG_A}', '${FORA}', true);`),
    ).toContain("clinica_financeiro_nao_e_membro");
    comoUsuario(DONO, `select public.fn_clinica_financeiro_membro_definir('${ORG_A}', '${FINANCEIRO}', true);`);
    const equipe = JSON.parse(comoUsuario(DONO, `select public.fn_clinica_financeiro_equipe('${ORG_A}');`)) as {
      user_id: string;
      financeiro: boolean;
    }[];
    expect(equipe.find((m) => m.user_id === FINANCEIRO)?.financeiro).toBe(true);
    expect(equipe.find((m) => m.user_id === LEITOR)?.financeiro).toBe(false);
  });

  it("matriz de permissões por papel", () => {
    const perm = (u: string) =>
      JSON.parse(comoUsuario(u, `select public.fn_clinica_financeiro_minhas_permissoes('${ORG_A}');`)) as Record<
        string,
        boolean
      >;
    expect(perm(FINANCEIRO)).toMatchObject({ ver: true, conferir: true, responder: false, gerenciar_equipe: false });
    expect(perm(GERENTE)).toMatchObject({ ver: true, conferir: false, responder: true, gerenciar_equipe: false });
    expect(perm(DONO)).toMatchObject({ ver: true, conferir: true, responder: true, gerenciar_equipe: true });
    expect(perm(ATENDENTE)).toMatchObject({ ver: false, conferir: false, responder: false });
    expect(perm(LEITOR)).toMatchObject({ ver: false, conferir: false, responder: false });
    expect(perm(B_DONO)).toMatchObject({ ver: false, conferir: false, responder: false });
  });

  it("atendente, leitor fora da equipe e outra org não leem o extrato", () => {
    for (const u of [ATENDENTE, LEITOR, B_DONO, FORA]) {
      expect(erroComoUsuario(u, extrato(ORG_A))).toContain("clinica_sem_permissao");
    }
  });
});

describe("0261 — extrato", () => {
  it("uma linha por pagamento, venda cancelada aparece marcada", () => {
    const r = JSON.parse(comoUsuario(FINANCEIRO, extrato(ORG_A))) as {
      linhas: { pagamento_id: string; venda_status: string; conferencia_status: string; cliente: string }[];
    };
    const ids = r.linhas.map((l) => l.pagamento_id).sort();
    expect(ids).toEqual([PAG_PIX, PAG_CARTAO, PAG_CANCELADA].sort());
    expect(r.linhas.find((l) => l.pagamento_id === PAG_CANCELADA)?.venda_status).toBe("cancelada");
    expect(r.linhas.every((l) => l.conferencia_status === "pendente")).toBe(true);
    expect(r.linhas[0]?.cliente).toBe("Cliente da Conferência");
  });

  it("período invertido ou maior que 92 dias é recusado", () => {
    expect(erroComoUsuario(FINANCEIRO, `select public.fn_clinica_extrato_vendas('${ORG_A}', ${hoje}, ${hoje} - 1);`)).toContain(
      "clinica_extrato_periodo_invalido",
    );
    expect(erroComoUsuario(FINANCEIRO, `select public.fn_clinica_extrato_vendas('${ORG_A}', ${hoje} - 100, ${hoje});`)).toContain(
      "clinica_extrato_periodo_invalido",
    );
  });
});

describe("0261 — fluxo da conferência", () => {
  it("gerente não confere; financeiro não responde", () => {
    expect(erroComoUsuario(GERENTE, acao([PAG_PIX], "conferir", null))).toContain("clinica_sem_permissao");
    expect(erroComoUsuario(FINANCEIRO, acao([PAG_PIX], "responder", "texto qualquer"))).toContain("clinica_sem_permissao");
  });

  it("conferir em lote; repetir pula o que já está conferido", () => {
    expect(comoUsuario(FINANCEIRO, acao([PAG_PIX, PAG_CARTAO], "conferir", "extrato 23/12"))).toBe("2");
    expect(comoUsuario(FINANCEIRO, acao([PAG_PIX, PAG_CARTAO], "conferir", null))).toBe("0");
    expect(statusDe(PAG_PIX)).toBe("conferido");
    expect(sql(`select referencia from public.clinica_conferencias where pagamento_id = '${PAG_PIX}';`)).toBe("extrato 23/12");
  });

  it("divergir exige texto e vai uma linha por vez", () => {
    expect(erroComoUsuario(FINANCEIRO, acao([PAG_PIX], "divergir", "x"))).toContain("clinica_conferencia_texto_obrigatorio");
    expect(erroComoUsuario(FINANCEIRO, acao([PAG_PIX, PAG_CARTAO], "divergir", "não caiu"))).toContain(
      "clinica_conferencia_uma_por_vez",
    );
  });

  it("divergir abre aviso na Central", () => {
    comoUsuario(FINANCEIRO, acao([PAG_PIX], "divergir", "Pix não caiu na conta"));
    expect(statusDe(PAG_PIX)).toBe("divergente");
    expect(
      sql(`select severity || '|' || status || '|' || title from public.agent_inbox_items
            where ref_kind = 'clinica_conferencia' and ref_id = '${PAG_PIX}' order by created_at;`),
    ).toBe("warn|open|Financeiro apontou divergência: Cliente da Conferência — R$ 200,00");
  });

  it("responder: só de divergente; resolve o aviso anterior e abre outro", () => {
    expect(erroComoUsuario(GERENTE, acao([PAG_CARTAO], "responder", "não há o que responder"))).toContain(
      "clinica_conferencia_transicao_invalida",
    );
    comoUsuario(GERENTE, acao([PAG_PIX], "responder", "Cliente pagou no débito, não no Pix"));
    expect(statusDe(PAG_PIX)).toBe("respondido");
    expect(
      sql(`select string_agg(severity || ':' || status, ',' order by created_at) from public.agent_inbox_items
            where ref_kind = 'clinica_conferencia' and ref_id = '${PAG_PIX}';`),
    ).toBe("warn:resolved,info:open");
    expect(sql(`select resposta from public.clinica_conferencias where pagamento_id = '${PAG_PIX}';`)).toBe(
      "Cliente pagou no débito, não no Pix",
    );
  });

  it("financeiro fecha conferindo de novo; desfazer exige motivo", () => {
    comoUsuario(FINANCEIRO, acao([PAG_PIX], "conferir", null));
    expect(statusDe(PAG_PIX)).toBe("conferido");
    expect(erroComoUsuario(FINANCEIRO, acao([PAG_CARTAO], "desfazer", null))).toContain(
      "clinica_conferencia_texto_obrigatorio",
    );
    comoUsuario(FINANCEIRO, acao([PAG_CARTAO], "desfazer", "conferi a linha errada"));
    expect(statusDe(PAG_CARTAO)).toBe("pendente");
    expect(erroComoUsuario(FINANCEIRO, acao([PAG_CARTAO], "desfazer", "de novo, sem estar conferida"))).toContain(
      "clinica_conferencia_transicao_invalida",
    );
  });
});

describe("0261 — auditoria", () => {
  it("histórico guarda cada passo, com quem fez", () => {
    const h = JSON.parse(
      comoUsuario(GERENTE, `select public.fn_clinica_conferencia_historico('${ORG_A}', '${PAG_PIX}');`),
    ) as { acao: string; status_para: string; ator_nome: string | null }[];
    expect(h.map((e) => `${e.acao}>${e.status_para}`).sort()).toEqual(
      ["conferir>conferido", "divergir>divergente", "responder>respondido", "conferir>conferido"].sort(),
    );
    expect(h.every((e) => e.ator_nome !== null && e.ator_nome !== "")).toBe(true);
  });

  it("evento não é alterado nem apagado (nem pelo dono do banco)", () => {
    expect(
      erroComoUsuario(
        DONO,
        `update public.clinica_conferencia_eventos set texto = 'apagado' where pagamento_id = '${PAG_PIX}';`,
      ),
    ).not.toBe("");
    let erro = "";
    try {
      sql(`update public.clinica_conferencia_eventos set texto = 'apagado' where pagamento_id = '${PAG_PIX}';`);
    } catch (e) {
      erro = String((e as { stderr?: string }).stderr ?? e);
    }
    expect(erro).toContain("clinica_conferencia_evento_imutavel");
    erro = "";
    try {
      sql(`delete from public.clinica_conferencia_eventos where pagamento_id = '${PAG_PIX}';`);
    } catch (e) {
      erro = String((e as { stderr?: string }).stderr ?? e);
    }
    expect(erro).toContain("clinica_conferencia_evento_imutavel");
  });

  it("ninguém escreve direto nas tabelas da conferência", () => {
    expect(
      erroComoUsuario(
        DONO,
        `insert into public.clinica_conferencias (pagamento_id, organization_id, venda_id, status)
           values ('${PAG_CANCELADA}', '${ORG_A}', '${VENDA_CANCELADA}', 'conferido');`,
      ),
    ).not.toBe("");
    expect(
      erroComoUsuario(DONO, `insert into public.clinica_financeiro_membros (organization_id, user_id) values ('${ORG_A}', '${LEITOR}');`),
    ).not.toBe("");
  });

  it("outra org não enxerga conferências nem eventos", () => {
    expect(comoUsuario(B_DONO, `select count(*) from public.clinica_conferencias where organization_id = '${ORG_A}';`)).toBe("0");
    expect(comoUsuario(B_DONO, `select count(*) from public.clinica_conferencia_eventos where organization_id = '${ORG_A}';`)).toBe(
      "0",
    );
  });

  it("anon não executa nenhuma função da conferência; o acesso interno não é exposto", () => {
    const r = sql(`
      select bool_or(has_function_privilege('anon', p.oid, 'execute'))
        from pg_proc p
       where p.pronamespace = 'public'::regnamespace
         and (p.proname like 'fn_clinica_conferencia%' or p.proname like 'fn_clinica_financeiro%' or p.proname = 'fn_clinica_extrato_vendas');
    `);
    expect(r).toBe("f");
    expect(
      sql(`select has_function_privilege('authenticated', 'public.fn_clinica_financeiro_acesso(uuid)', 'execute');`),
    ).toBe("f");
  });
});

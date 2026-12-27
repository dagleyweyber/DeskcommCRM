import { execFileSync } from "node:child_process";

import { beforeAll, describe, expect, it } from "vitest";

/**
 * Migração de pacotes de outro sistema (migration 0266) contra o Postgres do
 * `pnpm test:db`. Prova as regras que não podem depender da tela:
 *
 *  - só gerente+ prepara, liga contato, grava e desfaz; área de preparação
 *    invisível para atendente e para outra org;
 *  - contato casa pelo celular com OU sem o nono dígito; serviço pelo nome;
 *    conta fechada (comprado + ajustes − consumido = agendado + a agendar);
 *  - gravar cria pacote de origem 'migracao' sem venda, com saldo e "usadas"
 *    certos no livro-razão, e pula o item com bloqueio;
 *  - o mesmo pacote de origem não entra duas vezes;
 *  - origem é imutável; pacote de venda continua exigindo venda;
 *  - desfazer cancela (não apaga) e recusa se o pacote já foi usado no CRM.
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

const ORG = "c1ca0000-0000-4000-8000-0000000006a1";
const ORG_B = "c1ca0000-0000-4000-8000-0000000006a2";
const GERENTE = "c1ca0000-1111-4000-8000-0000000006a1";
const ATENDENTE = "c1ca0000-1111-4000-8000-0000000006a2";
const B_DONO = "c1ca0000-1111-4000-8000-0000000006a3";
const SERV_1 = "c1ca0000-2222-4000-8000-0000000006a1";
const SERV_2 = "c1ca0000-2222-4000-8000-0000000006a2";
const CONTATO_A = "c1ca0000-5555-4000-8000-0000000006a1";
const CONTATO_B = "c1ca0000-5555-4000-8000-0000000006a2";

let seq = 0;

interface Servico {
  servico: string;
  comprado: number;
  ajustes?: number;
  consumido?: number;
  agendado?: number;
  a_agendar?: number;
}

function item(ref: string, telefone: string, servicos: Servico[], contrato: unknown = null) {
  return {
    origem_ref: ref,
    cliente: { nome: `Cliente ${ref}`, telefone },
    pacote: { nome: `Pacote ${ref}`, compra_em: "2026-09-20T13:00:00Z", servicos },
    contrato,
  };
}

function preparar(itens: unknown[], usuario = GERENTE): string {
  const dados = { formato: "deskcomm.migracao.v1", sistema: "zandu", capturado_em: "2026-12-27T21:00:00Z", validade_meses: 12, itens };
  const json = JSON.stringify(dados).replace(/'/g, "''");
  return comoUsuario(usuario, `select public.fn_clinica_migracao_preparar('${ORG}', '${json}'::jsonb);`);
}

function itemDoLote(lote: string, ref: string): string {
  return sql(`select id from public.clinica_migracao_itens where lote_id = '${lote}' and origem_ref = '${ref}';`);
}

function ref(): string {
  seq += 1;
  return `inv-${Date.now()}-${seq}`;
}

const ASSINADO = {
  titulo: "Contrato Capilar",
  criado_em: "2026-09-20T13:00:00Z",
  texto: "Cláusula 1.\n\nCláusula 2.",
  assinatura: { assinado_em: "2026-09-25T18:54:00Z", chave: "ABC123" },
  outros_contratos: 0,
};

beforeAll(() => {
  sql(`
    insert into auth.users (id, email) values
      ('${GERENTE}', 'clinica-migracao-gerente@invariant.test'),
      ('${ATENDENTE}', 'clinica-migracao-atendente@invariant.test'),
      ('${B_DONO}', 'clinica-migracao-b@invariant.test')
      on conflict (id) do nothing;
    insert into public.organizations (id, slug, legal_name, display_name) values
      ('${ORG}', 'clinica-migracao-inv', 'Clinica Migracao', 'Clinica Migracao'),
      ('${ORG_B}', 'clinica-migracao-inv-b', 'Clinica Migracao B', 'Clinica Migracao B')
      on conflict (id) do nothing;
    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
      ('${GERENTE}', '${ORG}', 'manager', now()),
      ('${ATENDENTE}', '${ORG}', 'agent', now()),
      ('${B_DONO}', '${ORG_B}', 'admin', now())
      on conflict do nothing;
    insert into public.organization_modules (organization_id, module) values
      ('${ORG}', 'clinica_pacotes'), ('${ORG_B}', 'clinica_pacotes')
      on conflict (organization_id, module) do nothing;
    insert into public.calendar_event_types (id, organization_id, name, slug) values
      ('${SERV_1}', '${ORG}', 'Reprogramação Capilar', 'migracao-inv-reprog'),
      ('${SERV_2}', '${ORG}', 'ILIB', 'migracao-inv-ilib')
      on conflict (id) do nothing;
    -- Contato A gravado COM o nono dígito; o arquivo traz SEM.
    insert into public.contacts (id, organization_id, name, phone_number) values
      ('${CONTATO_A}', '${ORG}', 'Paciente A', '+5584999990001'),
      ('${CONTATO_B}', '${ORG}', 'Paciente B', '+5584999990002')
      on conflict (id) do nothing;
  `);
});

describe("preparar: casa contato e serviço, marca bloqueios e avisos", () => {
  it("atendente não prepara; gerente prepara e o banco confere cada item", () => {
    const [rA, rB, rC, rD] = [ref(), ref(), ref(), ref()];
    const itens = [
      item(rA, "+558499990001", [{ servico: "Reprogramação Capilar", comprado: 10, ajustes: 1, consumido: 3, agendado: 2, a_agendar: 6 }], ASSINADO),
      item(rB, "+5584988887777", [{ servico: "ILIB", comprado: 5, a_agendar: 5 }]),
      item(rC, "+5584999990002", [{ servico: "Massagem", comprado: 4, a_agendar: 4 }]),
      item(rD, "+5584999990002", [{ servico: "ILIB", comprado: 4, consumido: 1, a_agendar: 2 }]),
    ];
    expect(erro(`select public.fn_clinica_migracao_preparar('${ORG}', '{}'::jsonb);`, ATENDENTE)).toContain("clinica_sem_permissao");
    const lote = preparar(itens);

    expect(sql(`select status, validade_meses from public.clinica_migracao_lotes where id = '${lote}';`)).toBe("conferencia|12");
    expect(sql(`select contact_id || '|' || contato_por || '|' || cardinality(bloqueios) from public.clinica_migracao_itens where id = '${itemDoLote(lote, rA)}';`)).toBe(
      `${CONTATO_A}|telefone|0`,
    );
    expect(sql(`select array_to_string(bloqueios, ',') || '|' || array_to_string(avisos, ',') from public.clinica_migracao_itens where id = '${itemDoLote(lote, rB)}';`)).toBe(
      "sem_contato|sem_contrato",
    );
    expect(sql(`select array_to_string(bloqueios, ',') from public.clinica_migracao_itens where id = '${itemDoLote(lote, rC)}';`)).toBe(
      "servico_desconhecido:Massagem",
    );
    expect(sql(`select array_to_string(bloqueios, ',') from public.clinica_migracao_itens where id = '${itemDoLote(lote, rD)}';`)).toBe(
      "saldo_divergente:ILIB",
    );
  });

  it("arquivo fora do formato é recusado", () => {
    expect(erro(`select public.fn_clinica_migracao_preparar('${ORG}', '{"formato":"outro"}'::jsonb);`, GERENTE)).toContain(
      "clinica_migracao_arquivo_invalido",
    );
  });

  it("área de preparação: atendente e outra org não veem", () => {
    preparar([item(ref(), "+5584999990001", [{ servico: "ILIB", comprado: 2, a_agendar: 2 }])]);
    expect(comoUsuario(ATENDENTE, `select count(*) from public.clinica_migracao_lotes;`)).toBe("0");
    expect(comoUsuario(B_DONO, `select count(*) from public.clinica_migracao_itens;`)).toBe("0");
    expect(Number(comoUsuario(GERENTE, `select count(*) from public.clinica_migracao_lotes;`))).toBeGreaterThan(0);
    expect(erro(`insert into public.clinica_migracao_lotes (organization_id, sistema, arquivo_nome, capturado_em) values ('${ORG}', 'zandu', 'x', now());`, GERENTE)).toContain(
      "permission denied",
    );
  });
});

describe("gravar: pacote de origem 'migracao' com saldo exato", () => {
  it("liga contato à mão, grava os prontos e pula o bloqueado", () => {
    const [rA, rB, rC] = [ref(), ref(), ref()];
    const lote = preparar([
      item(rA, "+558499990001", [
        { servico: "Reprogramação Capilar", comprado: 10, ajustes: 1, consumido: 3, agendado: 2, a_agendar: 6 },
        { servico: "ILIB", comprado: 4, a_agendar: 4 },
      ], ASSINADO),
      item(rB, "+5584988887777", [{ servico: "ILIB", comprado: 5, a_agendar: 5 }]),
      item(rC, "+5584999990002", [{ servico: "Massagem", comprado: 4, a_agendar: 4 }]),
    ]);
    const itemB = itemDoLote(lote, rB);
    expect(erro(`select public.fn_clinica_migracao_definir_contato('${ORG}', '${itemB}', '${CONTATO_B}');`, ATENDENTE)).toContain(
      "clinica_sem_permissao",
    );
    comoUsuario(GERENTE, `select public.fn_clinica_migracao_definir_contato('${ORG}', '${itemB}', '${CONTATO_B}');`);
    expect(sql(`select contato_por || '|' || cardinality(bloqueios) from public.clinica_migracao_itens where id = '${itemB}';`)).toBe("manual|0");

    const r = JSON.parse(comoUsuario(GERENTE, `select public.fn_clinica_migracao_gravar('${ORG}', '${lote}');`)) as {
      gravados: number;
      pulados: number;
      sessoes: number;
    };
    expect(r).toEqual({ gravados: 2, pulados: 1, sessoes: 8 + 4 + 5 });

    const pacoteA = sql(`select pacote_id from public.clinica_migracao_itens where id = '${itemDoLote(lote, rA)}';`);
    expect(
      sql(`select origem, origem_sistema, origem_ref = '${rA}', venda_id is null, contact_id = '${CONTATO_A}', status,
                  ativado_em = '2026-09-20T13:00:00Z'::timestamptz, expira_em > now() + interval '11 months',
                  snapshot #>> '{contrato,assinatura,chave}'
             from public.clinica_pacotes_cliente where id = '${pacoteA}';`),
    ).toBe("migracao|zandu|t|t|t|ativo|t|t|ABC123");
    expect(
      sql(`select string_agg(servico_nome || ':' || quantidade_contratada || ':' || saldo || ':' || usadas, ',' order by posicao)
             from public.clinica_pacote_saldos_atuais where pacote_id = '${pacoteA}';`),
    ).toBe("Reprogramação Capilar:10:8:3,ILIB:4:4:0");
    expect(sql(`select count(*) from public.clinica_pacote_eventos where pacote_id = '${pacoteA}' and tipo = 'ativado';`)).toBe("1");
    expect(sql(`select status from public.clinica_migracao_lotes where id = '${lote}';`)).toBe("gravado");
    expect(sql(`select pacote_id is null from public.clinica_migracao_itens where id = '${itemDoLote(lote, rC)}';`)).toBe("t");

    expect(erro(`select public.fn_clinica_migracao_gravar('${ORG}', '${lote}');`, GERENTE)).toContain(
      "clinica_migracao_lote_estado_invalido",
    );

    // O mesmo pacote de origem não entra duas vezes.
    const lote2 = preparar([item(rA, "+558499990001", [{ servico: "ILIB", comprado: 4, a_agendar: 4 }])]);
    expect(sql(`select array_to_string(bloqueios, ',') from public.clinica_migracao_itens where lote_id = '${lote2}';`)).toBe("ja_migrado");
  });

  it("origem é imutável e pacote de venda continua exigindo venda", () => {
    const rA = ref();
    const lote = preparar([item(rA, "+5584999990001", [{ servico: "ILIB", comprado: 3, a_agendar: 3 }])]);
    comoUsuario(GERENTE, `select public.fn_clinica_migracao_gravar('${ORG}', '${lote}');`);
    const pacote = sql(`select pacote_id from public.clinica_migracao_itens where lote_id = '${lote}';`);
    expect(erro(`update public.clinica_pacotes_cliente set origem_ref = 'outro' where id = '${pacote}';`)).toContain("clinica_pacote_imutavel");
    expect(
      erro(`insert into public.clinica_pacotes_cliente (organization_id, contact_id, nome, ativado_em, expira_em, snapshot)
            values ('${ORG}', '${CONTATO_A}', 'x', now(), now() + interval '1 day', '{}');`),
    ).toContain("clinica_pacotes_cliente_origem_coerente");
  });
});

describe("desfazer: cancela, não apaga; recusa se já usado", () => {
  it("lote intacto: pacotes cancelados com saldo zerado; pode migrar de novo", () => {
    const rA = ref();
    const lote = preparar([item(rA, "+5584999990001", [{ servico: "ILIB", comprado: 6, consumido: 2, a_agendar: 4 }])]);
    comoUsuario(GERENTE, `select public.fn_clinica_migracao_gravar('${ORG}', '${lote}');`);
    const pacote = sql(`select pacote_id from public.clinica_migracao_itens where lote_id = '${lote}';`);

    expect(erro(`select public.fn_clinica_migracao_desfazer('${ORG}', '${lote}', 'x');`, GERENTE)).toContain("clinica_motivo_obrigatorio");
    expect(comoUsuario(GERENTE, `select public.fn_clinica_migracao_desfazer('${ORG}', '${lote}', 'Arquivo errado');`)).toBe('{"cancelados": 1}');
    expect(sql(`select status from public.clinica_pacotes_cliente where id = '${pacote}';`)).toBe("cancelado");
    expect(sql(`select sum(saldo) from public.clinica_pacote_saldos_atuais where pacote_id = '${pacote}';`)).toBe("0");
    expect(sql(`select status from public.clinica_migracao_lotes where id = '${lote}';`)).toBe("desfeito");

    const lote2 = preparar([item(rA, "+5584999990001", [{ servico: "ILIB", comprado: 6, consumido: 2, a_agendar: 4 }])]);
    expect(sql(`select cardinality(bloqueios) from public.clinica_migracao_itens where lote_id = '${lote2}';`)).toBe("0");
  });

  it("pacote ajustado depois da gravação: desfazer recusa", () => {
    const lote = preparar([item(ref(), "+5584999990001", [{ servico: "ILIB", comprado: 6, a_agendar: 6 }])]);
    comoUsuario(GERENTE, `select public.fn_clinica_migracao_gravar('${ORG}', '${lote}');`);
    const saldo = sql(`select s.id from public.clinica_pacote_saldos s
                         join public.clinica_migracao_itens i on i.pacote_id = s.pacote_id where i.lote_id = '${lote}';`);
    comoUsuario(GERENTE, `select public.fn_clinica_pacote_ajustar('${ORG}', '${saldo}', -1, 'Sessão dada em papel');`);
    expect(erro(`select public.fn_clinica_migracao_desfazer('${ORG}', '${lote}', 'Arquivo errado');`, GERENTE)).toContain(
      "clinica_migracao_pacote_em_uso",
    );
  });
});

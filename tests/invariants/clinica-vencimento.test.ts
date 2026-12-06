import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";

import { beforeAll, describe, expect, it } from "vitest";

/**
 * Módulos Clínica, Fase 3c (migration 0239): vencimento, expiração e avisos.
 *
 * A validade de um pacote só AUMENTA (trigger de guarda), então o tempo passa
 * pelo parâmetro `p_agora` das funções — "daqui a 400 dias" em vez de envelhecer
 * o pacote.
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

function ultima(s: string): string {
  const linhas = s.split("\n");
  return linhas[linhas.length - 1] ?? "";
}

function comoUsuario(userId: string, consulta: string): string {
  return ultima(
    sql(`
      set role authenticated;
      select set_config('request.jwt.claims', '{"sub":"${userId}","role":"authenticated"}', false);
      ${consulta}
    `),
  );
}

const ORG = "c1ca0239-0000-4000-8000-000000000001";
const ORG_B = "c1ca0239-0000-4000-8000-000000000002";
const GERENTE = "c1ca0239-1111-4000-8000-000000000001";
const ATENDENTE = "c1ca0239-1111-4000-8000-000000000002";
const B_DONO = "c1ca0239-1111-4000-8000-000000000003";
const SERV_1 = "c1ca0239-2222-4000-8000-000000000001";
const SERV_2 = "c1ca0239-2222-4000-8000-000000000002";
const MODELO = "c1ca0239-4444-4000-8000-000000000001";

/** Cliente novo, com telefone, e um pacote ATIVO (10 + 5 sessões, 365 dias). */
function pacoteNovo(opts: { telefone?: string | null; bloqueado?: boolean } = {}): { pacote: string; contato: string } {
  const contato = randomUUID();
  const tel = opts.telefone === undefined ? `+5584${String(Math.floor(Math.random() * 1e9)).padStart(9, "9")}` : opts.telefone;
  sql(`
    insert into public.contacts (id, organization_id, name, phone_number, is_blocked, cpf_hash, cpf_encrypted, birthdate)
    values ('${contato}', '${ORG}', 'Cliente ${contato.slice(0, 4)}', ${tel ? `'${tel}'` : "null"}, ${opts.bloqueado ? "true" : "false"},
            '${randomUUID().replace(/-/g, "")}${randomUUID().replace(/-/g, "")}', '\\x01ff', '1990-01-01');
  `);
  const dados = {
    idempotency_key: randomUUID(),
    contact_id: contato,
    itens: [{ tipo: "pacote", ref_id: MODELO, quantidade: 1 }],
    pagamentos: [{ forma: "pix", valor_cents: 200000, parcelas: 1 }],
  };
  const venda = (
    JSON.parse(comoUsuario(ATENDENTE, `select public.fn_clinica_criar_venda('${ORG}', '${JSON.stringify(dados)}'::jsonb);`)) as {
      id: string;
    }
  ).id;
  sql(`update public.clinica_vendas set status = 'confirmada', confirmada_em = now(), updated_at = now() where id = '${venda}';`);
  return { pacote: sql(`select id from public.clinica_pacotes_cliente where venda_id = '${venda}';`), contato };
}

const saldoTotal = (pacote: string) =>
  sql(`select coalesce(sum(saldo), 0) from public.clinica_pacote_saldos_atuais where pacote_id = '${pacote}';`);

/** "Daqui a N dias", em SQL. */
const daqui = (dias: number) => `now() + interval '${dias} days'`;

function paraAvisar(agora: string): Array<{ pacote: string; tipo: string; referencia: string; dias: number; saldo: number }> {
  const out = sql(`
    select coalesce(json_agg(json_build_object('pacote', pacote_id, 'tipo', tipo, 'referencia', referencia,
                                               'dias', dias_para_vencer, 'saldo', saldo_total)), '[]')
      from public.fn_clinica_pacotes_para_avisar('${ORG}', ${agora});
  `);
  return JSON.parse(out) as Array<{ pacote: string; tipo: string; referencia: string; dias: number; saldo: number }>;
}

beforeAll(() => {
  sql(`
    insert into auth.users (id, email) values
      ('${GERENTE}', 'clinica-venc-gerente@invariant.test'),
      ('${ATENDENTE}', 'clinica-venc-atendente@invariant.test'),
      ('${B_DONO}', 'clinica-venc-b@invariant.test')
      on conflict (id) do nothing;
    insert into public.organizations (id, slug, legal_name, display_name) values
      ('${ORG}', 'clinica-venc-inv', 'Clinica Venc', 'Clinica Venc'),
      ('${ORG_B}', 'clinica-venc-inv-b', 'Clinica Venc B', 'Clinica Venc B')
      on conflict (id) do nothing;
    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
      ('${GERENTE}', '${ORG}', 'manager', now()),
      ('${ATENDENTE}', '${ORG}', 'agent', now()),
      ('${B_DONO}', '${ORG_B}', 'admin', now())
      on conflict do nothing;
    insert into public.organization_modules (organization_id, module) values ('${ORG}', 'clinica_pacotes')
      on conflict (organization_id, module) do nothing;
    insert into public.calendar_event_types (id, organization_id, name, slug) values
      ('${SERV_1}', '${ORG}', 'Laser', 'venc-inv-laser'),
      ('${SERV_2}', '${ORG}', 'Crio', 'venc-inv-crio')
      on conflict (id) do nothing;
    insert into public.clinica_pacote_modelos (id, organization_id, nome, validade_dias, congelavel, max_congelamento_dias) values
      ('${MODELO}', '${ORG}', 'Laser + Crio', 365, true, 30) on conflict (id) do nothing;
    insert into public.clinica_pacote_modelo_itens (organization_id, modelo_id, event_type_id, quantidade, preco_unitario_cents, posicao) values
      ('${ORG}', '${MODELO}', '${SERV_1}', 10, 10000, 0),
      ('${ORG}', '${MODELO}', '${SERV_2}', 5, 20000, 1)
      on conflict do nothing;
  `);
});

describe("R-PAC-08: expiração", () => {
  it("antes de vencer não expira nada", () => {
    const { pacote } = pacoteNovo();
    sql(`select public.fn_clinica_pacotes_expirar('${ORG}', ${daqui(364)});`);
    expect(saldoTotal(pacote)).toBe("15");
  });

  it("⭐ vencido: as sessões que sobraram viram movimento 'expiracao' por serviço e o saldo zera", () => {
    const { pacote } = pacoteNovo();
    sql(`select public.fn_clinica_pacotes_expirar('${ORG}', ${daqui(366)});`);
    expect(saldoTotal(pacote)).toBe("0");
    expect(
      sql(`select string_agg(quantidade::text, ',' order by quantidade) from public.clinica_pacote_movimentos
             where pacote_id = '${pacote}' and tipo = 'expiracao';`),
    ).toBe("-10,-5");
  });

  it("rodar de novo não lança nada (idempotente pelo próprio saldo)", () => {
    const { pacote } = pacoteNovo();
    sql(`select public.fn_clinica_pacotes_expirar('${ORG}', ${daqui(366)});`);
    sql(`select public.fn_clinica_pacotes_expirar('${ORG}', ${daqui(367)});`);
    expect(sql(`select count(*) from public.clinica_pacote_movimentos where pacote_id = '${pacote}' and tipo = 'expiracao';`)).toBe("2");
  });

  it("congelado não expira (o congelamento estende a validade ao descongelar)", () => {
    const { pacote } = pacoteNovo();
    comoUsuario(GERENTE, `select public.fn_clinica_pacote_congelar('${ORG}', '${pacote}', 'Viagem do cliente');`);
    sql(`select public.fn_clinica_pacotes_expirar('${ORG}', ${daqui(366)});`);
    expect(saldoTotal(pacote)).toBe("15");
  });

  it("org sem o módulo: não expira nada", () => {
    expect(sql(`select public.fn_clinica_pacotes_expirar('${ORG_B}', ${daqui(9999)});`)).toBe("0");
  });

  it("só o servidor expira — authenticated não executa", () => {
    expect(
      sql(`select has_function_privilege('authenticated', 'public.fn_clinica_pacotes_expirar(uuid, timestamptz)', 'execute');`),
    ).toBe("f");
  });
});

describe("R-PAC-05: prorrogar devolve as sessões que expiraram", () => {
  it("⭐ expirou e a gerência prorrogou: o saldo volta, ligado à expiração que ele desfaz", () => {
    const { pacote } = pacoteNovo();
    sql(`select public.fn_clinica_pacotes_expirar('${ORG}', ${daqui(366)});`);
    expect(saldoTotal(pacote)).toBe("0");
    const r = JSON.parse(
      comoUsuario(GERENTE, `select public.fn_clinica_pacote_prorrogar('${ORG}', '${pacote}', 30, 'Cliente pediu mais prazo');`),
    ) as { sessoes_devolvidas: number };
    expect(r.sessoes_devolvidas).toBe(15);
    expect(saldoTotal(pacote)).toBe("15");
    expect(
      sql(`select count(*) from public.clinica_pacote_movimentos r
             join public.clinica_pacote_movimentos m on m.id = r.reverte_movimento_id
            where r.pacote_id = '${pacote}' and m.tipo = 'expiracao' and r.tipo = 'ajuste';`),
    ).toBe("2");
  });

  it("prorrogar de novo não devolve em dobro (cada expiração é revertida uma vez)", () => {
    const { pacote } = pacoteNovo();
    sql(`select public.fn_clinica_pacotes_expirar('${ORG}', ${daqui(366)});`);
    comoUsuario(GERENTE, `select public.fn_clinica_pacote_prorrogar('${ORG}', '${pacote}', 30, 'Primeira prorrogação');`);
    const r = JSON.parse(
      comoUsuario(GERENTE, `select public.fn_clinica_pacote_prorrogar('${ORG}', '${pacote}', 30, 'Segunda prorrogação');`),
    ) as { sessoes_devolvidas: number };
    expect(r.sessoes_devolvidas).toBe(0);
    expect(saldoTotal(pacote)).toBe("15");
  });

  it("prorrogar pacote que não expirou não mexe no saldo", () => {
    const { pacote } = pacoteNovo();
    const r = JSON.parse(
      comoUsuario(GERENTE, `select public.fn_clinica_pacote_prorrogar('${ORG}', '${pacote}', 10, 'Cortesia da clínica');`),
    ) as { sessoes_devolvidas: number };
    expect(r.sessoes_devolvidas).toBe(0);
    expect(saldoTotal(pacote)).toBe("15");
  });
});

describe("§6.4: quem avisar", () => {
  it("⭐ 'vencendo' na janela de 30 dias, e de novo na de 7 (referências diferentes)", () => {
    const { pacote } = pacoteNovo();
    const aos25 = paraAvisar(daqui(340)).find((a) => a.pacote === pacote);
    expect(aos25?.tipo).toBe("vencendo");
    expect(aos25?.referencia).toMatch(/^30d:/);
    expect(aos25?.saldo).toBe(15);
    const aos5 = paraAvisar(daqui(360)).find((a) => a.pacote === pacote);
    expect(aos5?.referencia).toMatch(/^7d:/);
  });

  it("aviso já registrado com a mesma referência não volta", () => {
    const { pacote } = pacoteNovo();
    const a = paraAvisar(daqui(340)).find((x) => x.pacote === pacote)!;
    sql(`insert into public.clinica_pacote_avisos (organization_id, pacote_id, tipo, referencia, status)
         values ('${ORG}', '${pacote}', '${a.tipo}', '${a.referencia}', 'enviado');`);
    expect(paraAvisar(daqui(341)).find((x) => x.pacote === pacote)).toBeUndefined();
    // …mas a janela de 7 dias é outro aviso.
    expect(paraAvisar(daqui(360)).find((x) => x.pacote === pacote)?.referencia).toMatch(/^7d:/);
  });

  it("⭐ 'saldo_parado' sem sessão há 30+ dias e sem agendamento futuro", () => {
    const { pacote } = pacoteNovo();
    expect(paraAvisar(daqui(20)).find((a) => a.pacote === pacote)).toBeUndefined();
    const aos40 = paraAvisar(daqui(40)).find((a) => a.pacote === pacote);
    expect(aos40?.tipo).toBe("saldo_parado");
    expect(aos40?.referencia).toMatch(/^desde:/);
  });

  it("quem já tem agendamento futuro não recebe convite para agendar", () => {
    const { pacote, contato } = pacoteNovo();
    sql(`insert into public.calendar_appointments (organization_id, event_type_id, contact_id, title, starts_at, ends_at, status)
         values ('${ORG}', '${SERV_1}', '${contato}', 'Laser', ${daqui(45)}, ${daqui(45)} + interval '1 hour', 'pending');`);
    expect(paraAvisar(daqui(40)).find((a) => a.pacote === pacote)).toBeUndefined();
  });

  it("contato bloqueado (opt-out) ou sem telefone fica de fora", () => {
    const bloqueado = pacoteNovo({ bloqueado: true });
    const semTelefone = pacoteNovo({ telefone: null });
    const lista = paraAvisar(daqui(340)).map((a) => a.pacote);
    expect(lista).not.toContain(bloqueado.pacote);
    expect(lista).not.toContain(semTelefone.pacote);
  });

  it("pacote expirado (saldo zero) não é avisado", () => {
    const { pacote } = pacoteNovo();
    sql(`select public.fn_clinica_pacotes_expirar('${ORG}', ${daqui(366)});`);
    expect(paraAvisar(daqui(340)).find((a) => a.pacote === pacote)).toBeUndefined();
  });

  it("org sem o módulo não tem nada a avisar", () => {
    expect(sql(`select count(*) from public.fn_clinica_pacotes_para_avisar('${ORG_B}', ${daqui(340)});`)).toBe("0");
  });
});

describe("clinica_pacote_avisos: RLS e escrita", () => {
  it("membro da clínica lê; outra org não vê; ninguém escreve pelo app", () => {
    const { pacote } = pacoteNovo();
    sql(`insert into public.clinica_pacote_avisos (organization_id, pacote_id, tipo, referencia, status)
         values ('${ORG}', '${pacote}', 'vencendo', 'rls-teste', 'enviado');`);
    expect(comoUsuario(ATENDENTE, `select count(*) from public.clinica_pacote_avisos where pacote_id = '${pacote}';`)).toBe("1");
    expect(comoUsuario(B_DONO, `select count(*) from public.clinica_pacote_avisos where pacote_id = '${pacote}';`)).toBe("0");
    expect(
      sql(`select has_table_privilege('authenticated', 'public.clinica_pacote_avisos', 'insert')::text || ','
               || has_table_privilege('anon', 'public.clinica_pacote_avisos', 'select')::text;`),
    ).toBe("false,false");
  });

  it("o mesmo aviso não entra duas vezes (unique)", () => {
    const { pacote } = pacoteNovo();
    const ins = `insert into public.clinica_pacote_avisos (organization_id, pacote_id, tipo, referencia)
                 values ('${ORG}', '${pacote}', 'saldo_parado', 'desde:2026-01-01') on conflict do nothing;`;
    sql(ins);
    sql(ins);
    expect(sql(`select count(*) from public.clinica_pacote_avisos where pacote_id = '${pacote}';`)).toBe("1");
  });
});

describe("config dos avisos: padrões do banco == TypeScript", () => {
  it("aviso_vencimento_dias padrão é o mesmo nos dois lados, e os avisos nascem DESLIGADOS", async () => {
    const { AVISO_VENCIMENTO_DIAS_PADRAO, CONFIG_PADRAO } = await import("@/lib/clinica/catalogo");
    const padrao = sql(`
      select column_default from information_schema.columns
       where table_schema = 'public' and table_name = 'clinica_configuracoes' and column_name = 'aviso_vencimento_dias';
    `);
    expect(padrao).toBe(`'{${AVISO_VENCIMENTO_DIAS_PADRAO.join(",")}}'::integer[]`);
    expect(CONFIG_PADRAO.avisos_cliente_ativos).toBe(false);
  });
});

import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";

import { beforeAll, describe, expect, it } from "vitest";

/**
 * Baixa de sessão e confirmação (migration 0233) contra o Postgres do `pnpm test:db`.
 *
 *  - R-PAC-03: o mesmo agendamento não baixa duas vezes; mesma chave = mesma sessão;
 *  - R-PAC-04/05/06: sem saldo, vencido ou congelado → recusa;
 *  - R-PAC-11: falta só consome com a regra ligada;
 *  - débito NO REGISTRO; contestar/estornar devolve;
 *  - R-PAC-12: confirmada só com o cliente (resposta INBOUND "SIM" na conversa do
 *    pedido, ou assinatura presencial existente no bucket) ou override do gerente;
 *  - R-PAC-07: estorno só gerente, com motivo;
 *  - escrita só por função; módulo e isolamento.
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

const ORG = "c1ca0000-0000-4000-8000-0000000001a1";
const ORG_B = "c1ca0000-0000-4000-8000-0000000001b1";
const GERENTE = "c1ca0000-1111-4000-8000-0000000001a2";
const ATENDENTE = "c1ca0000-1111-4000-8000-0000000001a3";
const B_DONO = "c1ca0000-1111-4000-8000-0000000001b1";
const SERV = "c1ca0000-2222-4000-8000-0000000001a1";
const OUTRO_SERV = "c1ca0000-2222-4000-8000-0000000001a2";
const MODELO = "c1ca0000-4444-4000-8000-0000000001a1";
const CONTATO = "c1ca0000-5555-4000-8000-0000000001a1";
const CANAL = "c1ca0000-6666-4000-8000-0000000001a1";
const CONVERSA = "c1ca0000-7777-4000-8000-0000000001a1";

/** Venda de 1 pacote (5 sessões), confirmada em `diasAtras` → pacote ativado. Devolve o saldo_id. */
function saldoNovo(opts: { diasAtras?: number; congelavel?: boolean } = {}): { saldo: string; pacote: string } {
  const dados = {
    idempotency_key: randomUUID(),
    contact_id: CONTATO,
    itens: [{ tipo: "pacote", ref_id: MODELO, quantidade: 1 }],
    pagamentos: [{ forma: "pix", valor_cents: 50000, parcelas: 1 }],
  };
  const venda = (
    JSON.parse(comoUsuario(ATENDENTE, `select public.fn_clinica_criar_venda('${ORG}', '${JSON.stringify(dados)}'::jsonb);`)) as { id: string }
  ).id;
  sql(`update public.clinica_vendas set status = 'confirmada', confirmada_em = now() - interval '${opts.diasAtras ?? 0} days' where id = '${venda}';`);
  const linha = sql(`select s.saldo_id || '|' || s.pacote_id from public.clinica_pacote_saldos_atuais s join public.clinica_pacotes_cliente p on p.id = s.pacote_id where p.venda_id = '${venda}';`);
  const [saldo, pacote] = linha.split("|") as [string, string];
  return { saldo, pacote };
}

const saldoAtual = (saldo: string) => sql(`select saldo from public.clinica_pacote_saldos_atuais where saldo_id = '${saldo}';`);

function registrar(saldo: string, extra: Record<string, unknown> = {}, quem = ATENDENTE): { id: string; status: string; consome: boolean; saldo: number; ja_existia: boolean } {
  const dados = { idempotency_key: randomUUID(), saldo_id: saldo, tipo: "realizada", ...extra };
  return JSON.parse(comoUsuario(quem, `select public.fn_clinica_sessao_registrar('${ORG}', '${JSON.stringify(dados)}'::jsonb);`));
}
const registrarErro = (saldo: string, extra: Record<string, unknown> = {}) =>
  erro(
    `select public.fn_clinica_sessao_registrar('${ORG}', '${JSON.stringify({ idempotency_key: randomUUID(), saldo_id: saldo, tipo: "realizada", ...extra })}'::jsonb);`,
    ATENDENTE,
  );

function agendamento(servico = SERV): string {
  return sql(`with n as (insert into public.calendar_appointments (organization_id, event_type_id, title, starts_at, ends_at, contact_id)
              values ('${ORG}', '${servico}', 'Sessão', now() - interval '1 hour', now(), '${CONTATO}') returning id) select id from n;`);
}

function pedir(sessao: string): void {
  comoUsuario(ATENDENTE, `select public.fn_clinica_sessao_marcar_pedido('${ORG}', '${sessao}', '${CANAL}', '${CONVERSA}', gen_random_uuid(), null);`);
}

function mensagem(direcao: "inbound" | "outbound", corpo: string, minutos = 1): string {
  return sql(`with n as (insert into public.messages (organization_id, conversation_id, channel_session_id, contact_id, type, direction, body, status, sent_at)
              values ('${ORG}', '${CONVERSA}', '${CANAL}', '${CONTATO}', 'text', '${direcao}', '${corpo}', 'delivered', now() + interval '${minutos} minutes')
              returning id) select id from n;`);
}

const processar = (msg: string) =>
  JSON.parse(sql(`select public.fn_clinica_sessoes_processar_resposta('${msg}');`)) as { decisao: string | null; sessoes: string[] };
const statusDe = (sessao: string) => sql(`select status from public.clinica_sessoes where id = '${sessao}';`);

beforeAll(() => {
  sql(`
    insert into auth.users (id, email) values
      ('${GERENTE}', 'clinica-sessoes-gerente@invariant.test'),
      ('${ATENDENTE}', 'clinica-sessoes-atendente@invariant.test'),
      ('${B_DONO}', 'clinica-sessoes-b@invariant.test')
      on conflict (id) do nothing;
    insert into public.organizations (id, slug, legal_name, display_name) values
      ('${ORG}', 'clinica-sessoes-inv', 'Clinica Sessoes', 'Clinica Sessoes'),
      ('${ORG_B}', 'clinica-sessoes-inv-b', 'Clinica B', 'Clinica B')
      on conflict (id) do nothing;
    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
      ('${GERENTE}', '${ORG}', 'manager', now()),
      ('${ATENDENTE}', '${ORG}', 'agent', now()),
      ('${B_DONO}', '${ORG_B}', 'admin', now())
      on conflict do nothing;
    insert into public.organization_modules (organization_id, module) values ('${ORG}', 'clinica_pacotes')
      on conflict (organization_id, module) do nothing;
    insert into public.calendar_event_types (id, organization_id, name, slug) values
      ('${SERV}', '${ORG}', 'Laser', 'sessoes-inv-laser'),
      ('${OUTRO_SERV}', '${ORG}', 'Limpeza de pele', 'sessoes-inv-limpeza')
      on conflict (id) do nothing;
    insert into public.clinica_pacote_modelos (id, organization_id, nome, validade_dias, congelavel, max_congelamento_dias) values
      ('${MODELO}', '${ORG}', 'Laser 5', 365, true, 60) on conflict (id) do nothing;
    insert into public.clinica_pacote_modelo_itens (organization_id, modelo_id, event_type_id, quantidade, preco_unitario_cents)
      values ('${ORG}', '${MODELO}', '${SERV}', 5, 10000) on conflict do nothing;
    insert into public.contacts (id, organization_id, name, phone_number, cpf_hash, cpf_encrypted, birthdate) values
      ('${CONTATO}', '${ORG}', 'Paciente', '+5584999990101', '${"f".repeat(64)}', '\\x01ff', '1990-01-01') on conflict (id) do nothing;
    insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted, provider, status) values
      ('${CANAL}', '${ORG}', 'sessoes-inv', '\\x00', 'waha', 'WORKING') on conflict (id) do nothing;
    insert into public.conversations (id, organization_id, contact_id, channel_session_id) values
      ('${CONVERSA}', '${ORG}', '${CONTATO}', '${CANAL}') on conflict (id) do nothing;
  `);
});

describe("registrar: débito no registro e idempotência", () => {
  it("realizada consome 1 na hora e fica pendente", () => {
    const { saldo } = saldoNovo();
    const r = registrar(saldo);
    expect([r.status, r.consome, r.saldo]).toEqual(["pendente", true, 4]);
    expect(sql(`select count(*) from public.clinica_pacote_movimentos where sessao_id = '${r.id}' and tipo = 'consumo';`)).toBe("1");
  });

  it("mesma chave devolve a mesma sessão (não debita de novo)", () => {
    const { saldo } = saldoNovo();
    const chave = randomUUID();
    const a = registrar(saldo, { idempotency_key: chave });
    const b = registrar(saldo, { idempotency_key: chave });
    expect(b.id).toBe(a.id);
    expect(b.ja_existia).toBe(true);
    expect(saldoAtual(saldo)).toBe("4");
  });

  it("R-PAC-03: o mesmo agendamento não baixa duas vezes; estornada libera", () => {
    const { saldo } = saldoNovo();
    const ag = agendamento();
    const a = registrar(saldo, { appointment_id: ag });
    expect(registrarErro(saldo, { appointment_id: ag })).toContain("clinica_sessao_agendamento_ja_baixado");
    comoUsuario(GERENTE, `select public.fn_clinica_sessao_estornar('${ORG}', '${a.id}', 'Registrada no pacote errado');`);
    expect(registrar(saldo, { appointment_id: ag }).status).toBe("pendente");
  });

  it("0258: agendamento de vários serviços baixa um pacote por serviço; o mesmo serviço continua travado", () => {
    const um = saldoNovo().saldo;
    const dois = saldoNovo().saldo;
    const ag = agendamento();
    // O segundo pacote é de um serviço que NÃO é o principal do agendamento: só vale se for item dele.
    sql(`update public.clinica_pacote_saldos set event_type_id = '${OUTRO_SERV}' where id = '${dois}';`);
    expect(registrarErro(dois, { appointment_id: ag })).toContain("clinica_sessao_servico_diferente");
    sql(`insert into public.calendar_appointment_items (organization_id, appointment_id, event_type_id, position, duration_minutes, service_name)
          select organization_id, id, '${OUTRO_SERV}', 1, 30, 'Limpeza de pele' from public.calendar_appointments where id = '${ag}';`);
    const a = registrar(um, { appointment_id: ag });
    const b = registrar(dois, { appointment_id: ag });
    expect([a.status, b.status]).toEqual(["pendente", "pendente"]);
    expect(registrarErro(um, { appointment_id: ag })).toContain("clinica_sessao_agendamento_ja_baixado");
    expect(registrarErro(dois, { appointment_id: ag })).toContain("clinica_sessao_agendamento_ja_baixado");
  });

  it("0234: sessão com agendamento emite clinica_sessao.registrada (o handler atualiza a Agenda); sem agendamento, não", () => {
    const { saldo } = saldoNovo();
    const ag = agendamento();
    const a = registrar(saldo, { appointment_id: ag, tipo: "falta" });
    expect(
      sql(`select count(*) || '|' || max(payload ->> 'appointment_id') || '|' || max(payload ->> 'tipo') || '|' || max(payload ->> 'registrado_por')
             from public.event_log where event_type = 'clinica_sessao.registrada' and entity_id = '${a.id}';`),
    ).toBe(`1|${ag}|falta|${ATENDENTE}`);
    const b = registrar(saldoNovo().saldo);
    expect(sql(`select count(*) from public.event_log where event_type = 'clinica_sessao.registrada' and entity_id = '${b.id}';`)).toBe("0");
    // A sessão não escreve no agendamento: quem muda o status é o handler, pelo caminho da Agenda.
    expect(sql(`select status from public.calendar_appointments where id = '${ag}';`)).not.toBe("no_show");
  });

  it("agendamento de outro serviço é recusado", () => {
    const { saldo } = saldoNovo();
    expect(registrarErro(saldo, { appointment_id: agendamento(OUTRO_SERV) })).toContain("clinica_sessao_servico_diferente");
  });
});

describe("R-PAC-04/05/06: bloqueios", () => {
  it("sem saldo", () => {
    const { saldo } = saldoNovo();
    for (let i = 0; i < 5; i++) registrar(saldo);
    expect(registrarErro(saldo)).toContain("clinica_sessao_sem_saldo");
  });

  it("vencido", () => {
    const { saldo } = saldoNovo({ diasAtras: 400 });
    expect(registrarErro(saldo)).toContain("clinica_sessao_pacote_vencido");
  });

  it("congelado", () => {
    const { saldo, pacote } = saldoNovo();
    comoUsuario(GERENTE, `select public.fn_clinica_pacote_congelar('${ORG}', '${pacote}', 'Viagem a trabalho');`);
    expect(registrarErro(saldo)).toContain("clinica_sessao_pacote_congelado");
  });
});

describe("R-PAC-11: falta", () => {
  it("não consome com a regra desligada; consome com ela ligada", () => {
    const { saldo } = saldoNovo();
    expect(registrar(saldo, { tipo: "falta" }).consome).toBe(false);
    expect(saldoAtual(saldo)).toBe("5");
    sql(`insert into public.clinica_configuracoes (organization_id, noshow_consome_sessao) values ('${ORG}', true)
         on conflict (organization_id) do update set noshow_consome_sessao = true;`);
    try {
      expect(registrar(saldo, { tipo: "falta" }).consome).toBe(true);
      expect(saldoAtual(saldo)).toBe("4");
    } finally {
      sql(`update public.clinica_configuracoes set noshow_consome_sessao = false where organization_id = '${ORG}';`);
    }
  });
});

describe("R-PAC-12: confirmação pela RESPOSTA do cliente", () => {
  it("SIM inbound depois do pedido confirma; mensagem da clínica e mensagem antes do pedido não", () => {
    const { saldo } = saldoNovo();
    const s = registrar(saldo);
    const antes = mensagem("inbound", "sim", -5);
    pedir(s.id);
    expect(processar(antes).sessoes).toEqual([]);
    expect(processar(mensagem("outbound", "SIM")).sessoes).toEqual([]);
    expect(statusDe(s.id)).toBe("pendente");
    const r = processar(mensagem("inbound", "Sim, confirmo!"));
    expect(r.decisao).toBe("confirmar");
    expect(statusDe(s.id)).toBe("confirmada");
    expect(sql(`select confirmacao_metodo from public.clinica_sessoes where id = '${s.id}';`)).toBe("whatsapp");
  });

  it("NÃO contesta e devolve o saldo; texto qualquer é ignorado", () => {
    const { saldo } = saldoNovo();
    const s = registrar(saldo);
    pedir(s.id);
    expect(processar(mensagem("inbound", "quando é a próxima?")).decisao).toBeNull();
    expect(processar(mensagem("inbound", "Não fui", 2)).decisao).toBe("contestar");
    expect(statusDe(s.id)).toBe("contestada");
    expect(saldoAtual(saldo)).toBe("5");
  });

  it("gerente confirma a contestada (override com motivo) e debita de novo", () => {
    const { saldo } = saldoNovo();
    const s = registrar(saldo);
    pedir(s.id);
    processar(mensagem("inbound", "nao"));
    expect(erro(`select public.fn_clinica_sessao_override('${ORG}', '${s.id}', 'Prontuário mostra a sessão');`, ATENDENTE)).toContain(
      "clinica_sem_permissao",
    );
    comoUsuario(GERENTE, `select public.fn_clinica_sessao_override('${ORG}', '${s.id}', 'Prontuário mostra a sessão');`);
    expect(statusDe(s.id)).toBe("confirmada");
    expect(saldoAtual(saldo)).toBe("4");
    expect(sql(`select confirmacao_evidencia ? 'resposta_anterior' from public.clinica_sessoes where id = '${s.id}';`)).toBe("t");
  });

  it("authenticated não executa o processamento de resposta", () => {
    expect(sql(`select has_function_privilege('authenticated', 'public.fn_clinica_sessoes_processar_resposta(uuid)', 'EXECUTE');`)).toBe("f");
  });
});

describe("confirmação presencial", () => {
  it("só confirma com a imagem da assinatura no bucket", () => {
    const { saldo } = saldoNovo();
    const s = registrar(saldo);
    const sha = (randomUUID() + randomUUID()).replace(/-/g, "").slice(0, 64);
    const confirmar = `select public.fn_clinica_sessao_confirmar_presencial('${ORG}', '${s.id}', '${sha}');`;
    expect(erro(confirmar, ATENDENTE)).toContain("clinica_sessao_evidencia_ausente");
    sql(`insert into storage.objects (bucket_id, name) values ('clinica-evidencias', '${ORG}/${s.id}/${sha}.png');`);
    comoUsuario(ATENDENTE, confirmar);
    expect(sql(`select status, confirmacao_metodo from public.clinica_sessoes where id = '${s.id}';`)).toBe("confirmada|presencial");
  });
});

describe("R-PAC-07: estorno", () => {
  it("só gerente, com motivo; devolve ao saldo", () => {
    const { saldo } = saldoNovo();
    const s = registrar(saldo);
    expect(erro(`select public.fn_clinica_sessao_estornar('${ORG}', '${s.id}', 'Engano no registro');`, ATENDENTE)).toContain(
      "clinica_sem_permissao",
    );
    expect(erro(`select public.fn_clinica_sessao_estornar('${ORG}', '${s.id}', 'x');`, GERENTE)).toContain("clinica_motivo_obrigatorio");
    comoUsuario(GERENTE, `select public.fn_clinica_sessao_estornar('${ORG}', '${s.id}', 'Engano no registro');`);
    expect([statusDe(s.id), saldoAtual(saldo)]).toEqual(["estornada", "5"]);
  });
});

describe("escrita só por função, imutabilidade e isolamento", () => {
  it("atendente não grava sessão direto", () => {
    const { saldo, pacote } = saldoNovo();
    expect(
      erro(
        `insert into public.clinica_sessoes (organization_id, pacote_id, saldo_id, contact_id, consome, idempotency_key) values ('${ORG}', '${pacote}', '${saldo}', '${CONTATO}', false, gen_random_uuid());`,
        ATENDENTE,
      ),
    ).toContain("permission denied");
  });

  it("data da sessão não muda — nem para o service role", () => {
    const { saldo } = saldoNovo();
    const s = registrar(saldo);
    expect(erro(`update public.clinica_sessoes set realizada_em = now() - interval '9 days' where id = '${s.id}';`)).toContain(
      "clinica_sessao_imutavel",
    );
  });

  it("dono de B não lê sessões de A", () => {
    expect(comoUsuario(B_DONO, `select count(*) from public.clinica_sessoes;`)).toBe("0");
  });
});

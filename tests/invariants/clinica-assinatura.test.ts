import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";

import { beforeAll, describe, expect, it } from "vitest";

/**
 * Assinatura do contrato (migration 0231) contra o Postgres do `pnpm test:db`.
 *
 * Prova as garantias que sustentam a validade da assinatura (ADR-0006, emenda):
 *  - envio: só número conectado da org e conversa do MESMO contato; reenviar
 *    invalida o link anterior;
 *  - segredos (hash do token, código) ilegíveis para QUALQUER papel da clínica;
 *  - funções da página pública só para o service role;
 *  - CPF/nascimento: 5 tentativas e trava;
 *  - AUTORIA: só mensagem RECEBIDA (inbound) do cliente, na conversa do pedido,
 *    depois do pedido, com o código confirma o telefone — mensagem enviada pela
 *    clínica (outbound) com o mesmo código NÃO conta;
 *  - assinar exige as etapas, a cláusula EXATA e o hash do PDF; confirma a venda;
 *  - evidência gravada não muda; link expirado/substituído não assina.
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

/** Funções da página pública rodam como service role; aqui, superusuário. */
const publico = (consulta: string) => JSON.parse(sql(consulta)) as Record<string, unknown>;

const ORG = "c1ca0000-0000-4000-8000-0000000000a9";
const ORG_B = "c1ca0000-0000-4000-8000-0000000000b9";
const DONO = "c1ca0000-1111-4000-8000-0000000000a9";
const ATENDENTE = "c1ca0000-1111-4000-8000-0000000000aa";
const B_DONO = "c1ca0000-1111-4000-8000-0000000000b9";
const SERV = "c1ca0000-2222-4000-8000-0000000000a9";
const PACOTE = "c1ca0000-4444-4000-8000-0000000000a9";
const CONTATO = "c1ca0000-5555-4000-8000-0000000000a9";
const OUTRO_CONTATO = "c1ca0000-5555-4000-8000-0000000000aa";
const CANAL = "c1ca0000-6666-4000-8000-0000000000a9";
const CANAL_OFF = "c1ca0000-6666-4000-8000-0000000000aa";
const CONVERSA = "c1ca0000-7777-4000-8000-0000000000a9";
const CONVERSA_OUTRO = "c1ca0000-7777-4000-8000-0000000000aa";
const CPF_HASH = "d".repeat(64);
const NASC = "1991-07-15";
const CLAUSULA = "Aceito assinar este contrato por meio eletrônico, nos termos da MP 2.200-2/2001.";

const hex64 = () => (randomUUID() + randomUUID()).replace(/-/g, "").slice(0, 64);

let versao = "";

/** Venda aguardando contrato + contrato gerado (PDF "no bucket"). Devolve { contrato, sha }. */
function contratoGerado(): { contrato: string; sha: string; venda: string } {
  const venda = (
    JSON.parse(
      comoUsuario(
        ATENDENTE,
        `select public.fn_clinica_criar_venda('${ORG}', '${JSON.stringify({
          idempotency_key: randomUUID(),
          contact_id: CONTATO,
          itens: [{ tipo: "pacote", ref_id: PACOTE, quantidade: 1 }],
          pagamentos: [{ forma: "pix", valor_cents: 100000, parcelas: 1 }],
        })}'::jsonb);`,
      ),
    ) as { id: string }
  ).id;
  const sha = hex64();
  const contrato = randomUUID();
  sql(`insert into storage.objects (bucket_id, name) values ('contratos', '${ORG}/${venda}/${sha}.pdf');`);
  comoUsuario(
    ATENDENTE,
    `select public.fn_clinica_registrar_contrato('${ORG}', '${venda}', '${contrato}', '${versao}', '${sha}', 1000);`,
  );
  return { contrato, sha, venda };
}

const enviar = (contrato: string, token: string, canal = CANAL, conversa = CONVERSA) =>
  `select public.fn_clinica_contrato_enviar('${ORG}', '${contrato}', '${canal}', '${conversa}', '${token}');`;

/** Contrato enviado e pronto para a página: devolve o token (hash) e o resto. */
function pedidoAtivo(): { token: string; contrato: string; sha: string; venda: string; assinatura: string } {
  const c = contratoGerado();
  const token = hex64();
  const r = JSON.parse(comoUsuario(ATENDENTE, enviar(c.contrato, token))) as { assinatura_id: string };
  return { ...c, token, assinatura: r.assinatura_id };
}

const conferir = (token: string, cpf = CPF_HASH, nasc = NASC) =>
  publico(`select public.fn_clinica_assinatura_conferir_documento('${token}', '${cpf}', '${nasc}');`);
const pedirConfirmacao = (token: string) => publico(`select public.fn_clinica_assinatura_pedir_confirmacao('${token}');`);
const checar = (token: string) => publico(`select public.fn_clinica_assinatura_checar_confirmacao('${token}');`);

function mensagem(direcao: "inbound" | "outbound", corpo: string, conversa = CONVERSA, contato = CONTATO): void {
  sql(`insert into public.messages (organization_id, conversation_id, channel_session_id, contact_id, type, direction, body, status)
       values ('${ORG}', '${conversa}', '${CANAL}', '${contato}', 'text', '${direcao}', '${corpo}', 'delivered');`);
}

/** Leva o pedido até "telefone confirmado". */
function confirmado(): ReturnType<typeof pedidoAtivo> {
  const p = pedidoAtivo();
  expect(conferir(p.token).ok).toBe(true);
  const { codigo } = pedirConfirmacao(p.token) as { codigo: string };
  mensagem("inbound", `Confirmo a assinatura. Código ${codigo.slice(0, 3)} ${codigo.slice(3)}`);
  expect(checar(p.token).confirmado).toBe(true);
  return p;
}

const assinar = (token: string, aceite: string, sha: string) =>
  `select public.fn_clinica_assinatura_assinar('${token}', '${aceite}', '203.0.113.7', 'Teste/1.0', '${sha}');`;

beforeAll(() => {
  sql(`
    insert into auth.users (id, email) values
      ('${DONO}', 'clinica-assinatura-dono@invariant.test'),
      ('${ATENDENTE}', 'clinica-assinatura-atendente@invariant.test'),
      ('${B_DONO}', 'clinica-assinatura-b@invariant.test')
      on conflict (id) do nothing;
    insert into public.organizations (id, slug, legal_name, display_name) values
      ('${ORG}', 'clinica-assinatura-inv', 'Clinica Assinatura', 'Clinica Assinatura'),
      ('${ORG_B}', 'clinica-assinatura-inv-b', 'Clinica B', 'Clinica B')
      on conflict (id) do nothing;
    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
      ('${DONO}', '${ORG}', 'admin', now()),
      ('${ATENDENTE}', '${ORG}', 'agent', now()),
      ('${B_DONO}', '${ORG_B}', 'admin', now())
      on conflict do nothing;
    insert into public.organization_modules (organization_id, module) values ('${ORG}', 'clinica_pacotes')
      on conflict (organization_id, module) do nothing;
    insert into public.calendar_event_types (id, organization_id, name, slug) values
      ('${SERV}', '${ORG}', 'Laser', 'assinatura-inv-laser') on conflict (id) do nothing;
    insert into public.clinica_pacote_modelos (id, organization_id, nome, validade_dias) values
      ('${PACOTE}', '${ORG}', 'Laser 10', 365) on conflict (id) do nothing;
    insert into public.clinica_pacote_modelo_itens (organization_id, modelo_id, event_type_id, quantidade, preco_unitario_cents)
      values ('${ORG}', '${PACOTE}', '${SERV}', 10, 10000) on conflict do nothing;
    insert into public.contacts (id, organization_id, name, phone_number, cpf_hash, cpf_encrypted, birthdate) values
      ('${CONTATO}', '${ORG}', 'Paciente', '+5584999990001', '${CPF_HASH}', '\\x01ff', '${NASC}'),
      ('${OUTRO_CONTATO}', '${ORG}', 'Outro', '+5584999990002', null, null, null)
      on conflict (id) do nothing;
    insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted, provider, status) values
      ('${CANAL}', '${ORG}', 'assinatura-inv', '\\x00', 'waha', 'WORKING'),
      ('${CANAL_OFF}', '${ORG}', 'assinatura-inv-off', '\\x00', 'waha', 'STOPPED')
      on conflict (id) do nothing;
    insert into public.conversations (id, organization_id, contact_id, channel_session_id) values
      ('${CONVERSA}', '${ORG}', '${CONTATO}', '${CANAL}'),
      ('${CONVERSA_OUTRO}', '${ORG}', '${OUTRO_CONTATO}', '${CANAL}')
      on conflict (id) do nothing;
  `);
  const m = JSON.parse(
    comoUsuario(
      DONO,
      `select public.fn_clinica_salvar_rascunho_contrato('${ORG}', null, '${JSON.stringify({
        nome: "Contrato assinatura",
        corpo: "# Contrato",
        clausula_aceite: CLAUSULA,
      })}'::jsonb);`,
    ),
  ) as { modelo_id: string; versao_id: string };
  comoUsuario(DONO, `select public.fn_clinica_publicar_modelo_contrato('${ORG}', '${m.modelo_id}');`);
  versao = m.versao_id;
});

describe("enviar", () => {
  it("registra o pedido ativo, marca o contrato como enviado e guarda só o HASH do token", () => {
    const p = pedidoAtivo();
    expect(sql(`select status from public.clinica_contratos where id = '${p.contrato}';`)).toBe("enviado");
    expect(sql(`select status, canal_provider from public.clinica_contrato_assinaturas where id = '${p.assinatura}';`)).toBe(
      "ativo|waha",
    );
    expect(sql(`select token_hash from public.clinica_contrato_assinatura_segredos where assinatura_id = '${p.assinatura}';`)).toBe(
      p.token,
    );
  });

  it("número desconectado e conversa de outro contato são recusados", () => {
    const c = contratoGerado();
    expect(erro(enviar(c.contrato, hex64(), CANAL_OFF, CONVERSA), ATENDENTE)).toContain("clinica_canal_desconectado");
    expect(erro(enviar(c.contrato, hex64(), CANAL, CONVERSA_OUTRO), ATENDENTE)).toContain("clinica_conversa_invalida");
  });

  it("reenviar invalida o link anterior", () => {
    const p = pedidoAtivo();
    comoUsuario(ATENDENTE, enviar(p.contrato, hex64()));
    expect(sql(`select status from public.clinica_contrato_assinaturas where id = '${p.assinatura}';`)).toBe("substituido");
    expect(publico(`select public.fn_clinica_assinatura_abrir('${p.token}');`).estado).toBe("substituido");
  });

  it("dono de B não envia contrato de A", () => {
    const c = contratoGerado();
    expect(
      erro(`select public.fn_clinica_contrato_enviar('${ORG}', '${c.contrato}', '${CANAL}', '${CONVERSA}', '${hex64()}');`, B_DONO),
    ).toContain("clinica_sem_permissao");
  });
});

describe("segredos e funções públicas fechados para a clínica", () => {
  it("nem o DONO lê a tabela de segredos", () => {
    expect(erro(`select count(*) from public.clinica_contrato_assinatura_segredos;`, DONO)).toContain("permission denied");
  });

  it("authenticated não executa nenhuma função da página pública", () => {
    for (const fn of [
      "fn_clinica_assinatura_abrir(text)",
      "fn_clinica_assinatura_conferir_documento(text, text, date)",
      "fn_clinica_assinatura_pedir_confirmacao(text)",
      "fn_clinica_assinatura_checar_confirmacao(text)",
      "fn_clinica_assinatura_assinar(text, text, text, text, text)",
      "fn_clinica_assinatura_registrar_pdf(uuid, text)",
    ]) {
      expect(sql(`select has_function_privilege('authenticated', 'public.${fn}', 'EXECUTE');`), fn).toBe("f");
      expect(sql(`select has_function_privilege('anon', 'public.${fn}', 'EXECUTE');`), fn).toBe("f");
    }
  });
});

describe("página pública", () => {
  it("abrir marca a 1ª visualização (contrato → visualizado)", () => {
    const p = pedidoAtivo();
    expect(publico(`select public.fn_clinica_assinatura_abrir('${p.token}');`).estado).toBe("ativo");
    expect(sql(`select status from public.clinica_contratos where id = '${p.contrato}';`)).toBe("visualizado");
  });

  it("token desconhecido: inválido", () => {
    expect(publico(`select public.fn_clinica_assinatura_abrir('${hex64()}');`).estado).toBe("invalido");
  });

  it("CPF/nascimento errados 5 vezes travam o link", () => {
    const p = pedidoAtivo();
    for (let i = 0; i < 5; i++) expect(conferir(p.token, hex64()).ok).toBe(false);
    expect(conferir(p.token).motivo).toBe("bloqueado");
  });

  it("código de confirmação só depois do documento, e é sempre o mesmo", () => {
    const p = pedidoAtivo();
    expect(pedirConfirmacao(p.token).motivo).toBe("documento_pendente");
    conferir(p.token);
    const a = pedirConfirmacao(p.token).codigo as string;
    expect(a).toMatch(/^\d{6}$/);
    expect(pedirConfirmacao(p.token).codigo).toBe(a);
  });
});

describe("AUTORIA: só mensagem recebida do cliente confirma", () => {
  it("mensagem ENVIADA pela clínica com o código não conta; outra conversa não conta; a do cliente conta", () => {
    const p = pedidoAtivo();
    conferir(p.token);
    const codigo = pedirConfirmacao(p.token).codigo as string;
    expect(checar(p.token).confirmado).toBe(false);
    mensagem("outbound", `Seu código é ${codigo}`);
    expect(checar(p.token).confirmado).toBe(false);
    mensagem("inbound", `${codigo}`, CONVERSA_OUTRO, OUTRO_CONTATO);
    expect(checar(p.token).confirmado).toBe(false);
    mensagem("inbound", `ok ${codigo}`);
    expect(checar(p.token).confirmado).toBe(true);
    expect(sql(`select confirmacao_mensagem_id is not null from public.clinica_contrato_assinaturas where id = '${p.assinatura}';`)).toBe("t");
  });
});

describe("assinar", () => {
  it("sem as etapas: recusa", () => {
    const p = pedidoAtivo();
    expect(erro(assinar(p.token, CLAUSULA, p.sha))).toContain("clinica_assinatura_etapa_pendente");
  });

  it("cláusula diferente ou PDF diferente: recusa", () => {
    const p = confirmado();
    expect(erro(assinar(p.token, "Aceito qualquer coisa", p.sha))).toContain("clinica_assinatura_aceite_divergente");
    expect(erro(assinar(p.token, CLAUSULA, hex64()))).toContain("clinica_assinatura_documento_divergente");
  });

  it("assina: evidências, contrato assinado, venda confirmada e evento do lead", () => {
    const p = confirmado();
    const r = publico(assinar(p.token, CLAUSULA, p.sha));
    expect(r.codigo_verificacao).toMatch(/^[0-9A-F]{12}$/);
    expect(
      sql(`select status, ip, user_agent, documento_sha256_no_aceite = '${p.sha}' from public.clinica_contrato_assinaturas where id = '${p.assinatura}';`),
    ).toBe("assinado|203.0.113.7|Teste/1.0|t");
    expect(sql(`select status from public.clinica_contratos where id = '${p.contrato}';`)).toBe("assinado");
    expect(sql(`select status from public.clinica_vendas where id = '${p.venda}';`)).toBe("confirmada");
    expect(sql(`select count(*) from public.event_log where event_type = 'clinica_venda.confirmada' and entity_id = '${p.venda}';`)).toBe("1");
    // Assinar de novo não duplica nada.
    expect(publico(assinar(p.token, CLAUSULA, p.sha)).ja_assinado).toBe(true);
  });

  it("evidência gravada não muda — nem para o service role", () => {
    const p = confirmado();
    publico(assinar(p.token, CLAUSULA, p.sha));
    expect(erro(`update public.clinica_contrato_assinaturas set ip = '1.1.1.1' where id = '${p.assinatura}';`)).toContain(
      "clinica_assinatura_evidencia_imutavel",
    );
  });

  it("PDF final só registra com o objeto no bucket", () => {
    const p = confirmado();
    publico(assinar(p.token, CLAUSULA, p.sha));
    const sha = hex64();
    expect(erro(`select public.fn_clinica_assinatura_registrar_pdf('${p.assinatura}', '${sha}');`)).toContain(
      "clinica_contrato_pdf_ausente",
    );
    sql(`insert into storage.objects (bucket_id, name) values ('contratos', '${ORG}/${p.venda}/assinado-${sha}.pdf');`);
    publico(`select public.fn_clinica_assinatura_registrar_pdf('${p.assinatura}', '${sha}');`);
    expect(sql(`select pdf_assinado_sha256 = '${sha}' from public.clinica_contrato_assinaturas where id = '${p.assinatura}';`)).toBe("t");
  });

  it("link expirado não assina", () => {
    const c = contratoGerado();
    const token = hex64();
    const a = randomUUID();
    sql(`
      update public.clinica_contratos set status = 'enviado' where id = '${c.contrato}';
      insert into public.clinica_contrato_assinaturas (id, organization_id, contrato_id, contact_id, channel_session_id, conversation_id, canal_provider, expira_em)
        values ('${a}', '${ORG}', '${c.contrato}', '${CONTATO}', '${CANAL}', '${CONVERSA}', 'waha', now() - interval '1 hour');
      insert into public.clinica_contrato_assinatura_segredos (assinatura_id, organization_id, token_hash) values ('${a}', '${ORG}', '${token}');
    `);
    expect(publico(`select public.fn_clinica_assinatura_abrir('${token}');`).estado).toBe("expirado");
    expect(conferir(token).motivo).toBe("link_invalido");
  });
});

describe("módulo suspenso (trava 4, ADR-0003)", () => {
  it("link já enviado deixa de abrir e de assinar enquanto o módulo estiver suspenso", () => {
    const p = pedidoAtivo();
    sql(`update public.organization_modules set status = 'suspended', suspended_at = now() where organization_id = '${ORG}' and module = 'clinica_pacotes';`);
    try {
      expect(publico(`select public.fn_clinica_assinatura_abrir('${p.token}');`).estado).toBe("invalido");
      expect(conferir(p.token).motivo).toBe("link_invalido");
    } finally {
      sql(`update public.organization_modules set status = 'active', suspended_at = null where organization_id = '${ORG}' and module = 'clinica_pacotes';`);
    }
    expect(publico(`select public.fn_clinica_assinatura_abrir('${p.token}');`).estado).toBe("ativo");
  });
});

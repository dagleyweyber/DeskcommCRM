import { beforeAll, describe, expect, it } from "vitest";

import {
  GOV_ADMIN,
  GOV_AGENT_A,
  GOV_AGENT_B,
  GOV_ORG,
  GOV_PIPELINE,
  GOV_SESSION,
  GOV_STAGE,
  GOV_VIEWER,
  lastLine,
  seedGov,
  sql,
} from "./gov-helpers";

/**
 * 0243 — o dono do lead e o atendente da conversa andam juntos.
 *
 * Pedido do dono do produto (2026-12-12): quem assume a conversa no Inbox aparece
 * como responsável no cartão do lead; quem é posto como responsável no cartão recebe
 * a conversa no Inbox. Medido em produção antes: 897 de 995 conversas atendidas
 * tinham lead SEM dono — dois cadastros da mesma verdade, sem ponte.
 *
 * O que se mede aqui é comportamento do BANCO (gatilhos), contra o schema real:
 * quem escreve (claim, transfer, rodízio, kanban, MCP) não importa — por isso o
 * teste usa `fn_conversation_assign` e UPDATE direto, os dois extremos.
 *
 * Congela, além do caminho feliz, o que a regra NÃO pode fazer: cascata entre
 * números, tocar lead fechado, tocar conversa fechada, dar conversa a quem não é
 * atendente, e desfazer o outro lado ao liberar/limpar.
 */

// Namespace próprio (eeeeeeee) — não mexe nas fixtures do gov-helpers.
const id = (n: number) => `eeeeeeee-0243-4000-8000-${String(n).padStart(12, "0")}`;
const SESSION_2 = "eeeeeeee-2243-4000-8000-000000000001";

let seq = 100;

/** Contato + lead aberto (sem dono) + conversa(s) abertas, sem atendente. Devolve os ids. */
function cenario(opts: { sessoes?: string[]; leadStatus?: "open" | "lost" } = {}): {
  contato: string;
  lead: string;
  conversas: string[];
} {
  const contato = id(seq++);
  const lead = id(seq++);
  const sessoes = opts.sessoes ?? [GOV_SESSION];
  const conversas = sessoes.map(() => id(seq++));
  const convs = sessoes
    .map(
      (s, i) => `insert into public.conversations (id, organization_id, contact_id, channel_session_id, status)
        values ('${conversas[i]}', '${GOV_ORG}', '${contato}', '${s}', 'open');`,
    )
    .join("\n");
  const fechar =
    opts.leadStatus === "lost"
      ? `update public.crm_leads set status = 'lost', lost_reason = 'other', closed_at = now() where id = '${lead}';`
      : "";
  sql(`
    insert into public.contacts (id, organization_id, display_name) values ('${contato}', '${GOV_ORG}', 'Dono sync ${contato.slice(-4)}');
    insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, contact_id, title)
      values ('${lead}', '${GOV_ORG}', '${GOV_PIPELINE}', '${GOV_STAGE}', '${contato}', 'Lead dono sync');
    ${convs}
    ${fechar}
  `);
  return { contato, lead, conversas };
}

const donoDoLead = (lead: string): string =>
  lastLine(
    sql(`select coalesce(owner_user_id::text, '-') || '|' || coalesce(owner_kind, '-') || '|' || coalesce(owner_agent_id::text, '-')
           from public.crm_leads where id = '${lead}';`),
  );

const atendenteDaConversa = (conv: string): string =>
  lastLine(
    sql(`select coalesce(assigned_to_user_id::text, '-') || '|' || coalesce(assignee_kind, '-') || '|' || status || '|' || unread_count_for_assignee
           from public.conversations where id = '${conv}';`),
  );

const eventos = (conv: string, motivo: string): number =>
  Number(
    lastLine(
      sql(`select count(*) from public.conversation_assignment_events where conversation_id = '${conv}' and reason = '${motivo}';`),
    ),
  );

const atribuir = (conv: string, para: string | null, motivo: string): void => {
  sql(`select count(*) from public.fn_conversation_assign('${GOV_ORG}'::uuid, '${conv}'::uuid, ${para ? `'${para}'::uuid` : "null::uuid"}, '${motivo}', null::uuid, false);`);
};

beforeAll(() => {
  seedGov();
  sql(`
    do $d$ begin
      insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted)
        values ('${SESSION_2}', '${GOV_ORG}', 'dono-sync-2', '\\x00'::bytea);
    exception when unique_violation then null; end $d$;
  `);
});

describe("conversa → lead: quem assume a conversa vira o responsável do cartão", () => {
  it("⭐ claim: o lead aberto do contato ganha o dono, com o trio coerente e rastro na timeline", () => {
    const { lead, conversas } = cenario();
    expect(donoDoLead(lead)).toBe("-|-|-");

    atribuir(conversas[0]!, GOV_AGENT_A, "claim");

    expect(donoDoLead(lead)).toBe(`${GOV_AGENT_A}|user|-`);
    const atividade = lastLine(
      sql(`select count(*) from public.crm_lead_activities
            where lead_id = '${lead}' and type = 'lead_edited' and actor_kind = 'system'
              and payload->>'origem' = 'conversa';`),
    );
    expect(atividade, "a mudança de responsável aparece na timeline do lead").toBe("1");
  });

  it("⭐ transfer: o novo atendente SOBRESCREVE o dono anterior do lead", () => {
    const { lead, conversas } = cenario();
    atribuir(conversas[0]!, GOV_AGENT_A, "claim");
    atribuir(conversas[0]!, GOV_AGENT_B, "transfer");
    expect(donoDoLead(lead)).toBe(`${GOV_AGENT_B}|user|-`);
  });

  it("⭐ funciona quando quem assume é um usuário autenticado sem permissão de editar o lead (gatilho é definer)", () => {
    const { lead, conversas } = cenario();
    sql(`
      set role authenticated;
      select set_config('request.jwt.claims', '{"sub":"${GOV_AGENT_A}"}', false);
      select count(*) from public.fn_conversation_assign('${GOV_ORG}'::uuid, '${conversas[0]}'::uuid, '${GOV_AGENT_A}'::uuid, 'claim', null::uuid, true);
    `);
    expect(donoDoLead(lead)).toBe(`${GOV_AGENT_A}|user|-`);
  });

  it("lead FECHADO (perdido) não é tocado — só a demanda aberta tem responsável", () => {
    const { lead, conversas } = cenario({ leadStatus: "lost" });
    atribuir(conversas[0]!, GOV_AGENT_A, "claim");
    expect(donoDoLead(lead)).toBe("-|-|-");
  });

  it("liberar a conversa NÃO tira o responsável do lead", () => {
    const { lead, conversas } = cenario();
    atribuir(conversas[0]!, GOV_AGENT_A, "claim");
    atribuir(conversas[0]!, null, "release");
    expect(atendenteDaConversa(conversas[0]!)).toBe("-|-|open|0");
    expect(donoDoLead(lead), "sair do atendimento não é dizer que o lead ficou sem responsável").toBe(
      `${GOV_AGENT_A}|user|-`,
    );
  });

  it("dono do lead que era a IA passa a ser o humano que assumiu (takeover), sem sobrar owner_agent_id", () => {
    const { lead, conversas } = cenario();
    const agente = id(seq++);
    sql(`
      insert into public.ai_agents (id, organization_id, name, system_prompt)
        values ('${agente}', '${GOV_ORG}', 'Agente dono sync', 'teste') on conflict do nothing;
      update public.crm_leads set owner_agent_id = '${agente}', owner_kind = 'ai' where id = '${lead}';
    `);
    atribuir(conversas[0]!, GOV_AGENT_A, "claim");
    expect(donoDoLead(lead)).toBe(`${GOV_AGENT_A}|user|-`);
  });
});

describe("lead → conversa: quem é posto no cartão recebe a conversa", () => {
  it("⭐ dono posto no cartão: a conversa é transferida como numa transferência normal", () => {
    const { lead, conversas } = cenario();
    sql(`update public.conversations set unread_count_for_assignee = 4 where id = '${conversas[0]}';`);

    sql(`update public.crm_leads set owner_user_id = '${GOV_AGENT_A}', owner_kind = 'user' where id = '${lead}';`);

    expect(atendenteDaConversa(conversas[0]!)).toBe(`${GOV_AGENT_A}|user|claimed|0`);
    expect(eventos(conversas[0]!, "lead_owner"), "a auditoria de atribuição registra o motivo").toBe(1);
    const evento = lastLine(
      sql(`select coalesce(from_user_id::text,'-') || '|' || to_user_id from public.conversation_assignment_events
            where conversation_id = '${conversas[0]}' and reason = 'lead_owner';`),
    );
    expect(evento).toBe(`-|${GOV_AGENT_A}`);
  });

  it("⭐ mesma semântica de `fn_conversation_assign`: o estado final da conversa é idêntico", () => {
    const viaFuncao = cenario();
    const viaLead = cenario();
    atribuir(viaFuncao.conversas[0]!, GOV_AGENT_B, "transfer");
    sql(`update public.crm_leads set owner_user_id = '${GOV_AGENT_B}', owner_kind = 'user' where id = '${viaLead.lead}';`);
    expect(atendenteDaConversa(viaLead.conversas[0]!)).toBe(atendenteDaConversa(viaFuncao.conversas[0]!));
  });

  it("⭐ trocar o dono do cartão TIRA a conversa do atendente anterior", () => {
    const { lead, conversas } = cenario();
    atribuir(conversas[0]!, GOV_AGENT_A, "claim");
    sql(`update public.crm_leads set owner_user_id = '${GOV_AGENT_B}', owner_kind = 'user' where id = '${lead}';`);
    expect(atendenteDaConversa(conversas[0]!)).toBe(`${GOV_AGENT_B}|user|claimed|0`);
  });

  it("lead criado JÁ com dono também leva a conversa", () => {
    const contato = id(seq++);
    const lead = id(seq++);
    const conv = id(seq++);
    sql(`
      insert into public.contacts (id, organization_id, display_name) values ('${contato}', '${GOV_ORG}', 'Nasce com dono');
      insert into public.conversations (id, organization_id, contact_id, channel_session_id, status)
        values ('${conv}', '${GOV_ORG}', '${contato}', '${GOV_SESSION}', 'open');
      insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, contact_id, title, owner_user_id, owner_kind)
        values ('${lead}', '${GOV_ORG}', '${GOV_PIPELINE}', '${GOV_STAGE}', '${contato}', 'Com dono', '${GOV_AGENT_A}', 'user');
    `);
    expect(atendenteDaConversa(conv)).toBe(`${GOV_AGENT_A}|user|claimed|0`);
  });

  it("limpar o dono do cartão NÃO desatribui a conversa", () => {
    const { lead, conversas } = cenario();
    atribuir(conversas[0]!, GOV_AGENT_A, "claim");
    sql(`update public.crm_leads set owner_user_id = null, owner_agent_id = null, owner_kind = null where id = '${lead}';`);
    expect(atendenteDaConversa(conversas[0]!)).toBe(`${GOV_AGENT_A}|user|claimed|0`);
  });

  it("conversa FECHADA não é transferida", () => {
    const { lead, conversas } = cenario();
    sql(`update public.conversations set status = 'closed' where id = '${conversas[0]}';`);
    sql(`update public.crm_leads set owner_user_id = '${GOV_AGENT_A}', owner_kind = 'user' where id = '${lead}';`);
    expect(atendenteDaConversa(conversas[0]!)).toBe("-|-|closed|0");
  });

  it("⭐ quem não é atendente (visualizador) posto como dono NÃO recebe conversa", () => {
    const { lead, conversas } = cenario();
    sql(`update public.crm_leads set owner_user_id = '${GOV_VIEWER}', owner_kind = 'user' where id = '${lead}';`);
    expect(atendenteDaConversa(conversas[0]!)).toBe("-|-|open|0");
  });

  it("⭐ quem não é atendente assumindo a conversa NÃO vira dono do lead (visualizador)", () => {
    const { lead, conversas } = cenario();
    // Escrita crua: a função de atribuição recusaria o visualizador; o gatilho tem que se defender sozinho.
    sql(`update public.conversations set assigned_to_user_id = '${GOV_VIEWER}', assignee_kind = 'user', status = 'claimed' where id = '${conversas[0]}';`);
    expect(donoDoLead(lead)).toBe("-|-|-");
  });
});

describe("sem cascata e sem laço", () => {
  it("⭐ contato em DOIS números: assumir uma conversa não puxa a do outro número", () => {
    const { lead, conversas } = cenario({ sessoes: [GOV_SESSION, SESSION_2] });
    // Recepção (conversa 0) com A; Comercial (conversa 1) assumida por B.
    atribuir(conversas[0]!, GOV_AGENT_A, "claim");
    atribuir(conversas[1]!, GOV_AGENT_B, "claim");

    expect(donoDoLead(lead), "o lead segue quem assumiu por último").toBe(`${GOV_AGENT_B}|user|-`);
    expect(
      atendenteDaConversa(conversas[0]!),
      "a conversa do outro número continua com quem estava — a mudança veio da conversa, não do cartão",
    ).toBe(`${GOV_AGENT_A}|user|claimed|0`);
    expect(eventos(conversas[0]!, "lead_owner")).toBe(0);
  });

  it("⭐ mas posto o dono NO CARTÃO, todas as conversas abertas do contato vão para ele", () => {
    const { lead, conversas } = cenario({ sessoes: [GOV_SESSION, SESSION_2] });
    atribuir(conversas[0]!, GOV_AGENT_A, "claim");
    atribuir(conversas[1]!, GOV_AGENT_B, "claim");

    sql(`update public.crm_leads set owner_user_id = '${GOV_ADMIN}', owner_kind = 'user' where id = '${lead}';`);

    expect(atendenteDaConversa(conversas[0]!)).toBe(`${GOV_ADMIN}|user|claimed|0`);
    expect(atendenteDaConversa(conversas[1]!)).toBe(`${GOV_ADMIN}|user|claimed|0`);
    expect(donoDoLead(lead)).toBe(`${GOV_ADMIN}|user|-`);
  });

  it("⭐ termina: uma atribuição gera exatamente UM evento de cada lado, sem vai-e-volta", () => {
    const { lead, conversas } = cenario();
    sql(`update public.crm_leads set owner_user_id = '${GOV_AGENT_A}', owner_kind = 'user' where id = '${lead}';`);
    expect(eventos(conversas[0]!, "lead_owner")).toBe(1);
    // Repetir o mesmo dono é no-op: nada novo.
    sql(`update public.crm_leads set owner_user_id = '${GOV_AGENT_A}', owner_kind = 'user' where id = '${lead}';`);
    expect(eventos(conversas[0]!, "lead_owner")).toBe(1);
    const atividades = lastLine(
      sql(`select count(*) from public.crm_lead_activities where lead_id = '${lead}' and payload->>'origem' = 'conversa';`),
    );
    expect(atividades, "o gatilho da conversa não escreveu de volta no lead").toBe("0");
  });

  it("o motivo novo é aceito pela auditoria de atribuição e os antigos continuam valendo", () => {
    const motivos = lastLine(
      sql(`select pg_get_constraintdef(oid) from pg_constraint where conname = 'conversation_assignment_events_reason_check';`),
    );
    for (const m of ["claim", "transfer", "release", "routing", "handoff", "lead_owner"]) {
      expect(motivos).toContain(`'${m}'`);
    }
  });
});

describe("blindagem das funções de gatilho", () => {
  it("nenhuma é chamável por anon/authenticated como RPC", () => {
    for (const fn of ["fn_lead_segue_conversa", "fn_conversa_segue_lead"]) {
      // grantee = 0 é PUBLIC: o grant que o Postgres dá a toda função nova.
      const exposta = lastLine(
        sql(`select has_function_privilege('anon', 'public.${fn}()', 'execute')
                  or has_function_privilege('authenticated', 'public.${fn}()', 'execute')
                  or exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                              where p.proname = '${fn}' and a.grantee = 0 and a.privilege_type = 'EXECUTE');`),
      );
      expect(exposta, `${fn} não pode ser RPC`).toBe("f");
    }
  });
});

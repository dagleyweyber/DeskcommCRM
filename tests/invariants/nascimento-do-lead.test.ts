import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";

import { funilDeEntrada, garantirLeadDaConversa } from "@/lib/leads/nascimento-do-lead";

import { pgComoSupabase } from "../pg-como-supabase";

/**
 * A CONVERSA VIRA LEAD — o elo que faltava (spec 17 §3).
 *
 * Aqui roda a FUNÇÃO, não uma reescrita da consulta em SQL: `pgComoSupabase`
 * troca só o transporte, e o instrumento tem teste próprio
 * (`pg-como-supabase.test.ts`) porque adaptador que ignora filtro faz tudo
 * abaixo passar pelo motivo errado.
 *
 * Invariante de banco e não teste de unidade porque o que se mede é escolha
 * feita **contra o schema real**: qual etapa é a de entrada depende de
 * `position`, `is_won`, `is_lost` e `is_archived` existirem e valerem — e da
 * organização nascer com funil, o que é um TRIGGER
 * (`fn_seed_default_pipeline_for_org`). Nada disso existe fora do Postgres.
 *
 * Congela: (1) o lead nasce na etapa de entrada e emite atividade; (2) um por
 * demanda, não um por mensagem; (3) demanda nova depois de fechada; (4) quem
 * pediu para sair não vira oportunidade; (5) cada recusa tem motivo próprio;
 * (6) etapa de ganho/perda nunca é a de entrada, mesmo sendo a primeira.
 */
const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:db` (scripts/test-db.sh)");
}

const PORT = Number(process.env.TEST_DB_PORT ?? 54329);
const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${PORT}/postgres`,
  max: 3,
});
const db = pgComoSupabase(pool);

/** Org normal: fica com o funil que o trigger semeia. */
const ORG_VIVA = "1ead7e00-0000-4000-8000-000000000001";
/** Org sem funil padrão — o semeado é apagado no setup. */
const ORG_SEM_FUNIL = "1ead7e00-0000-4000-8000-000000000002";
/** Org cujo único funil só tem etapas de ganho/perda. */
const ORG_SO_FECHADAS = "1ead7e00-0000-4000-8000-000000000003";
/** Org com etapa de GANHO na posição 0 — a armadilha do §6. */
const ORG_GANHO_PRIMEIRO = "1ead7e00-0000-4000-8000-000000000004";

const CONVERSA = "1ead7e00-0000-4000-8000-00000000c001";

async function criarOrg(id: string, slug: string): Promise<void> {
  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name)
     values ($1, $2, 'Nascimento LTDA', 'Nascimento') on conflict (id) do nothing`,
    [id, slug],
  );
}

async function criarContato(org: string, nome: string | null): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `insert into contacts (organization_id, display_name, source) values ($1, $2, 'whatsapp') returning id`,
    [org, nome],
  );
  return rows[0]!.id;
}

beforeAll(async () => {
  await criarOrg(ORG_VIVA, "org-nascimento-viva");
  await criarOrg(ORG_SEM_FUNIL, "org-nascimento-sem-funil");
  await criarOrg(ORG_SO_FECHADAS, "org-nascimento-so-fechadas");
  await criarOrg(ORG_GANHO_PRIMEIRO, "org-nascimento-ganho-primeiro");

  // ORG_SEM_FUNIL: apaga o que o trigger semeou. Um tenant que arquivou ou
  // apagou o funil padrão chega neste estado sem fazer nada de errado.
  await pool.query("delete from crm_stages where organization_id = $1", [ORG_SEM_FUNIL]);
  await pool.query("delete from crm_pipelines where organization_id = $1", [ORG_SEM_FUNIL]);

  // ORG_SO_FECHADAS: mantém o funil padrão, remove toda etapa aberta.
  await pool.query(
    "delete from crm_stages where organization_id = $1 and is_won = false and is_lost = false",
    [ORG_SO_FECHADAS],
  );

  // ORG_GANHO_PRIMEIRO: funil próprio, com "Ganho" ANTES da entrada.
  await pool.query("delete from crm_stages where organization_id = $1", [ORG_GANHO_PRIMEIRO]);
  await pool.query("delete from crm_pipelines where organization_id = $1", [ORG_GANHO_PRIMEIRO]);
  const { rows } = await pool.query<{ id: string }>(
    `insert into crm_pipelines (organization_id, name, slug, is_default, position)
     values ($1, 'Funil torto', 'funil-torto', true, 1000) returning id`,
    [ORG_GANHO_PRIMEIRO],
  );
  const funilTorto = rows[0]!.id;
  await pool.query(
    `insert into crm_stages (organization_id, pipeline_id, name, slug, position, is_won, is_lost) values
       ($1, $2, 'Ganho',   'ganho-torto',   0, true,  false),
       ($1, $2, 'Perdido', 'perdido-torto', 1, false, true),
       ($1, $2, 'Entrada', 'entrada-torta', 2, false, false)`,
    [ORG_GANHO_PRIMEIRO, funilTorto],
  );
});

afterAll(async () => {
  await pool.query("delete from organizations where id = any($1)", [
    [ORG_VIVA, ORG_SEM_FUNIL, ORG_SO_FECHADAS, ORG_GANHO_PRIMEIRO],
  ]);
  await pool.end();
});

describe("o lead NASCE", () => {
  it("a organização nasce com funil padrão — sem isto, todo caminho feliz abaixo é vazio", async () => {
    // Controle positivo do AMBIENTE: o caminho feliz depende de um TRIGGER
    // (`fn_seed_default_pipeline_for_org`). Se ele sumisse do baseline, os casos
    // seguintes cairiam em `sem_funil_de_entrada` e alguém leria isso como
    // "a regra está funcionando" em vez de "o produto perdeu o funil padrão".
    const destino = await funilDeEntrada(db, ORG_VIVA);
    expect(destino, "org recém-criada tem de ter funil de entrada").not.toHaveProperty("erro");
  });

  it("entra na primeira etapa do funil padrão, ligado ao contato", async () => {
    const contato = await criarContato(ORG_VIVA, "Joana da Silva");
    const r = await garantirLeadDaConversa(db, {
      organizationId: ORG_VIVA,
      contactId: contato,
      conversationId: CONVERSA,
      nomeDoContato: "Joana da Silva",
    });

    expect(r.criado, `esperava criar, veio ${JSON.stringify(r)}`).toBe(true);
    if (!r.criado) return;

    const { rows } = await pool.query<{
      title: string;
      contact_id: string | null;
      status: string;
      stage_name: string;
      stage_position: string;
      pipeline_is_default: boolean;
    }>(
      `select l.title, l.contact_id, l.status, s.name as stage_name, s.position as stage_position,
              p.is_default as pipeline_is_default
         from crm_leads l
         join crm_stages s on s.id = l.stage_id
         join crm_pipelines p on p.id = l.pipeline_id
        where l.id = $1`,
      [r.leadId],
    );
    const lead = rows[0]!;
    // O VÍNCULO — é literalmente o defeito medido: 13 de 15 leads da produção
    // tinham este campo nulo.
    expect(lead.contact_id, "o lead tem de apontar para o contato").toBe(contato);
    expect(lead.title).toBe("Joana da Silva");
    expect(lead.status).toBe("open");
    expect(lead.pipeline_is_default, "tem de nascer no funil de entrada").toBe(true);

    // E é a PRIMEIRA etapa aberta do funil, não uma qualquer.
    const { rows: primeira } = await pool.query<{ name: string }>(
      `select name from crm_stages
        where pipeline_id = (select pipeline_id from crm_leads where id = $1)
          and is_archived = false and is_won = false and is_lost = false
        order by position asc limit 1`,
      [r.leadId],
    );
    expect(lead.stage_name).toBe(primeira[0]!.name);
  });

  it("emite atividade de sistema — card que aparece sozinho destrói a confiança no automatismo", async () => {
    const contato = await criarContato(ORG_VIVA, "Registro Silva");
    const r = await garantirLeadDaConversa(db, {
      organizationId: ORG_VIVA,
      contactId: contato,
      conversationId: CONVERSA,
      nomeDoContato: "Registro Silva",
    });
    expect(r.criado).toBe(true);
    if (!r.criado) return;

    const { rows } = await pool.query<{
      type: string;
      actor_kind: string | null;
      source_module: string;
      source_id: string | null;
      contact_id: string | null;
      reason: string | null;
    }>(
      `select type, actor_kind, source_module, source_id, contact_id, reason
         from crm_lead_activities where lead_id = $1`,
      [r.leadId],
    );
    expect(rows, "uma linha na timeline, exatamente").toHaveLength(1);
    const at = rows[0]!;
    expect(at.type).toBe("lead_created");
    // `system` e não `ai`: quem criou foi o runtime, e afirmar autoria da IA sem
    // lastro é o que a 0071 existe para impedir.
    expect(at.actor_kind).toBe("system");
    expect(at.source_module).toBe("canal.ingest");
    expect(at.source_id, "a conversa que originou fica registrada").toBe(CONVERSA);
    expect(at.contact_id).toBe(contato);
    expect(at.reason).toBeTruthy();
  });

  it("o título vem do CADASTRO, não do payload — contato conhecido não vira 'Novo contato'", async () => {
    // O defeito era do próprio passo 1: `nomeDoContato` vinha de
    // `notifyNameOf(p)` cru. O WAHA manda inbound SEM `pushName` (2 de 271
    // medidos) e TODO ack vem assim — então um cliente que o CRM conhece pelo
    // nome abria um card chamado "Novo contato pelo WhatsApp".
    const contato = await criarContato(ORG_VIVA, "Conhecido Andrade");
    const r = await garantirLeadDaConversa(db, {
      organizationId: ORG_VIVA,
      contactId: contato,
      conversationId: CONVERSA,
      nomeDoContato: null, // a mensagem veio sem nome
    });
    expect(r.criado).toBe(true);
    if (!r.criado) return;
    const { rows } = await pool.query<{ title: string }>("select title from crm_leads where id = $1", [
      r.leadId,
    ]);
    expect(rows[0]!.title).toBe("Conhecido Andrade");
  });

  it("rótulo TÉCNICO no cadastro não vaza para o título do card", async () => {
    // Ler o cadastro abriu esta porta: 3 contatos da produção têm
    // `Contato 543134@lid` gravado. Sem a guarda, o kanban — que hoje está
    // limpo — receberia o resíduo no primeiro card.
    const contato = await criarContato(ORG_VIVA, "Contato 543134@lid");
    await pool.query("update contacts set phone_number = '+5531955554444' where id = $1", [contato]);
    const r = await garantirLeadDaConversa(db, {
      organizationId: ORG_VIVA,
      contactId: contato,
      conversationId: CONVERSA,
      nomeDoContato: "Contato 543134@lid",
    });
    expect(r.criado).toBe(true);
    if (!r.criado) return;
    const { rows } = await pool.query<{ title: string }>("select title from crm_leads where id = $1", [
      r.leadId,
    ]);
    expect(rows[0]!.title).not.toMatch(/@lid|@c\.us/);
    // Cai no telefone, que é informação útil — melhor que "Sem nome".
    expect(rows[0]!.title).toBe("+5531955554444");
  });

  it("sem nome do contato, o título ainda é legível — nunca identificador técnico", async () => {
    const contato = await criarContato(ORG_VIVA, null);
    const r = await garantirLeadDaConversa(db, {
      organizationId: ORG_VIVA,
      contactId: contato,
      conversationId: CONVERSA,
      nomeDoContato: "   ",
    });
    expect(r.criado).toBe(true);
    if (!r.criado) return;

    const { rows } = await pool.query<{ title: string }>("select title from crm_leads where id = $1", [
      r.leadId,
    ]);
    expect(rows[0]!.title).toBe("Novo contato pelo WhatsApp");
  });
});

describe("UM lead por DEMANDA, não um por mensagem", () => {
  it("a segunda mensagem não abre um segundo card", async () => {
    const contato = await criarContato(ORG_VIVA, "Repetido Souza");
    const dados = {
      organizationId: ORG_VIVA,
      contactId: contato,
      conversationId: CONVERSA,
      nomeDoContato: "Repetido Souza",
    };

    const primeira = await garantirLeadDaConversa(db, dados);
    const segunda = await garantirLeadDaConversa(db, dados);

    expect(primeira.criado).toBe(true);
    expect(segunda.criado).toBe(false);
    if (segunda.criado) return;
    expect(segunda.motivo).toBe("ja_existe");

    const { rows } = await pool.query<{ n: string }>(
      "select count(*) as n from crm_leads where contact_id = $1",
      [contato],
    );
    expect(rows[0]!.n, "um contato, um card").toBe("1");
  });

  it("⭐ GANHO nunca volta para a coluna de entrada — nem antes do handler gravar became_customer_at", async () => {
    // Regra do dono do produto (2026-12-12): lead movido para ganho NÃO volta para
    // "Novo" quando a pessoa fala de novo. `became_customer_at` é gravado por um
    // handler assíncrono, então a regra não pode depender dele: aqui o contato NÃO
    // tem a marca, e mesmo assim o lead ganho segura a porta. Antes desta regra, este
    // mesmo cenário criava um segundo card em "Novo".
    const contato = await criarContato(ORG_VIVA, "Voltou Pereira");
    const dados = {
      organizationId: ORG_VIVA,
      contactId: contato,
      conversationId: CONVERSA,
      nomeDoContato: "Voltou Pereira",
    };

    const primeira = await garantirLeadDaConversa(db, dados);
    expect(primeira.criado).toBe(true);
    if (!primeira.criado) return;

    await pool.query(
      "update crm_leads set status = 'won', closed_at = now(), value_cents = 10000 where id = $1",
      [primeira.leadId],
    );

    const segunda = await garantirLeadDaConversa(db, dados);
    expect(segunda.criado, "ganho não gera card novo sozinho").toBe(false);
    if (segunda.criado) return;
    expect(segunda.motivo).toBe("cliente_existente");

    const { rows } = await pool.query<{ n: string; status: string }>(
      "select count(*) as n, min(status) as status from crm_leads where contact_id = $1",
      [contato],
    );
    expect(rows[0]!.n, "continua só o lead ganho, onde estava").toBe("1");
    expect(rows[0]!.status).toBe("won");
  });

  it("⭐ cliente reconhecido à mão (existing_customer) também não volta para a entrada", async () => {
    const contato = await criarContato(ORG_VIVA, "Cliente Antigo Reconhecido");
    const dados = {
      organizationId: ORG_VIVA,
      contactId: contato,
      conversationId: CONVERSA,
      nomeDoContato: "Cliente Antigo Reconhecido",
    };
    const primeira = await garantirLeadDaConversa(db, dados);
    expect(primeira.criado).toBe(true);
    if (!primeira.criado) return;

    await pool.query(
      "update crm_leads set status = 'existing_customer', closed_at = now() where id = $1",
      [primeira.leadId],
    );

    const segunda = await garantirLeadDaConversa(db, dados);
    expect(segunda.criado).toBe(false);
    if (segunda.criado) return;
    expect(segunda.motivo).toBe("cliente_existente");
  });

  it("⭐ QUEM JÁ É CLIENTE (became_customer_at) não abre demanda nova sozinho", async () => {
    // Achado ao vivo (B'Laser Caruaru): um lead fecha `won` com um atendimento
    // agendado pra dias depois, a cliente escreve de novo só pra CONFIRMAR
    // aquele mesmo atendimento — e virava card novo de "lead", igual a quem
    // nunca comprou nada. `became_customer_at` é o MESMO sinal que
    // `cliente-existente-won-handler.ts` grava automaticamente em todo `won`
    // — não é um campo novo pra este teste simular à parte.
    const contato = await criarContato(ORG_VIVA, "Cliente Fiel");
    const dados = {
      organizationId: ORG_VIVA,
      contactId: contato,
      conversationId: CONVERSA,
      nomeDoContato: "Cliente Fiel",
    };

    const primeira = await garantirLeadDaConversa(db, dados);
    expect(primeira.criado).toBe(true);
    if (!primeira.criado) return;

    await pool.query(
      "update crm_leads set status = 'won', closed_at = now(), value_cents = 10000 where id = $1",
      [primeira.leadId],
    );
    await pool.query("update contacts set became_customer_at = now() where id = $1", [contato]);

    const segunda = await garantirLeadDaConversa(db, dados);
    expect(segunda.criado, "cliente reconhecido não gera card sozinho").toBe(false);
    if (segunda.criado) return;
    expect(segunda.motivo).toBe("cliente_existente");

    // A conversa não fica travada por isto — só o card automático não nasce.
    // Abrir negociação nova continua um clique de distância (botão "Lead" do
    // painel do Inbox), decisão de quem atende, não do sistema.
    const { rows } = await pool.query<{ n: string }>(
      "select count(*) as n from crm_leads where contact_id = $1",
      [contato],
    );
    expect(rows[0]!.n, "continua só o lead original, fechado").toBe("1");
  });
});

describe("⭐ reativação SEM PRAZO — reabre a MESMA demanda em vez de duplicar", () => {
  // Achado ao vivo (Ads Pro Company): "é comum um lead falar agora no
  // WhatsApp, não dar continuidade, e 3-5 dias depois chamar de novo — e
  // isso gera um lead novo, poluindo relatório". Decisão de produto
  // (2026-09-12, revista no mesmo dia): permanente, sem prazo — "nunca
  // vamos criar lead novo, não vamos duplicar leads no CRM".
  it("perdido há 5 dias: REABRE o mesmo lead, não cria outro", async () => {
    const contato = await criarContato(ORG_VIVA, "Retomou Cardoso");
    const dados = {
      organizationId: ORG_VIVA,
      contactId: contato,
      conversationId: CONVERSA,
      nomeDoContato: "Retomou Cardoso",
    };

    const primeira = await garantirLeadDaConversa(db, dados);
    expect(primeira.criado).toBe(true);
    if (!primeira.criado) return;

    await pool.query(
      "update crm_leads set status = 'lost', lost_reason = 'price', closed_at = now() - interval '5 days' where id = $1",
      [primeira.leadId],
    );

    const segunda = await garantirLeadDaConversa(db, dados);
    expect(segunda.criado, "reabre, não recusa").toBe(true);
    if (!segunda.criado) return;
    expect(segunda.leadId, "é o MESMO lead — não um segundo").toBe(primeira.leadId);
    expect(segunda.reaberto).toBe(true);

    const { rows } = await pool.query<{ n: string }>(
      "select count(*) as n from crm_leads where contact_id = $1",
      [contato],
    );
    expect(rows[0]!.n, "um contato, um card — mesmo depois de perdido e retomado").toBe("1");

    const { rows: lead } = await pool.query<{
      status: string;
      closed_at: string | null;
      lost_reason: string | null;
      stage_is_lost: boolean;
    }>(
      `select l.status, l.closed_at, l.lost_reason, s.is_lost as stage_is_lost
         from crm_leads l join crm_stages s on s.id = l.stage_id
        where l.id = $1`,
      [primeira.leadId],
    );
    expect(lead[0]!.status).toBe("open");
    expect(lead[0]!.closed_at).toBeNull();
    expect(lead[0]!.lost_reason).toBeNull();
    expect(lead[0]!.stage_is_lost, "volta pra coluna de ENTRADA, não fica na de perdido").toBe(false);
  });

  it("⭐ volta pra ETAPA DE ENTRADA, não pra onde tinha parado antes de perder", async () => {
    const contato = await criarContato(ORG_VIVA, "Progresso Teixeira");
    const dados = {
      organizationId: ORG_VIVA,
      contactId: contato,
      conversationId: CONVERSA,
      nomeDoContato: "Progresso Teixeira",
    };
    const primeira = await garantirLeadDaConversa(db, dados);
    expect(primeira.criado).toBe(true);
    if (!primeira.criado) return;

    // Simula progresso no funil ANTES de perder: uma etapa aberta qualquer,
    // diferente da de entrada.
    const { rows: outraEtapa } = await pool.query<{ id: string }>(
      `select id from crm_stages where pipeline_id = $1 and is_won = false and is_lost = false
         and id <> $2 limit 1`,
      [primeira.pipelineId, primeira.stageId],
    );
    if (outraEtapa[0]) {
      await pool.query("update crm_leads set stage_id = $1 where id = $2", [
        outraEtapa[0].id,
        primeira.leadId,
      ]);
    }
    await pool.query(
      "update crm_leads set status = 'lost', lost_reason = 'other', closed_at = now() - interval '2 days' where id = $1",
      [primeira.leadId],
    );

    const segunda = await garantirLeadDaConversa(db, dados);
    expect(segunda.criado).toBe(true);
    if (!segunda.criado) return;
    expect(segunda.stageId, "reabre na entrada, não na etapa onde tinha avançado").toBe(
      primeira.stageId,
    );
  });

  it("⭐ perdido há 400 dias: REABRE do mesmo jeito — sem prazo, nunca nasce lead novo pra quem já teve um", async () => {
    // Decisão revista no mesmo dia da primeira versão: a janela de 30 dias
    // virou permanente por pedido explícito do dono do produto ("nunca
    // vamos criar lead novo, não vamos duplicar leads no CRM"). Este caso
    // prova que não sobrou nenhum corte de tempo escondido no código.
    const contato = await criarContato(ORG_VIVA, "Retorno Tardio Farias");
    const dados = {
      organizationId: ORG_VIVA,
      contactId: contato,
      conversationId: CONVERSA,
      nomeDoContato: "Retorno Tardio Farias",
    };
    const primeira = await garantirLeadDaConversa(db, dados);
    expect(primeira.criado).toBe(true);
    if (!primeira.criado) return;

    await pool.query(
      "update crm_leads set status = 'lost', lost_reason = 'other', closed_at = now() - interval '400 days' where id = $1",
      [primeira.leadId],
    );

    const segunda = await garantirLeadDaConversa(db, dados);
    expect(segunda.criado, "reabre, não recusa").toBe(true);
    if (!segunda.criado) return;
    expect(segunda.leadId, "é o MESMO lead, mesmo depois de mais de um ano").toBe(primeira.leadId);
    expect(segunda.reaberto).toBe(true);

    const { rows } = await pool.query<{ n: string }>(
      "select count(*) as n from crm_leads where contact_id = $1",
      [contato],
    );
    expect(rows[0]!.n, "um contato, um card — não importa há quanto tempo perdeu").toBe("1");
  });

  it("cliente reconhecido (became_customer_at) NUNCA reabre sozinho — única exceção à regra permanente", async () => {
    // Ordem que importa: um contato pode ter um lead PERDIDO antigo (uma
    // consulta que não foi adiante) e DEPOIS ter comprado outra coisa
    // (became_customer_at). O sinal de "já é cliente" vence — reabrir o
    // lead perdido sozinho seria reviver uma negociação morta em vez de
    // simplesmente reconhecer quem já é cliente.
    const contato = await criarContato(ORG_VIVA, "Cliente Com Historico");
    const dados = {
      organizationId: ORG_VIVA,
      contactId: contato,
      conversationId: CONVERSA,
      nomeDoContato: "Cliente Com Historico",
    };
    const primeira = await garantirLeadDaConversa(db, dados);
    expect(primeira.criado).toBe(true);
    if (!primeira.criado) return;

    await pool.query(
      "update crm_leads set status = 'lost', lost_reason = 'other', closed_at = now() - interval '5 days' where id = $1",
      [primeira.leadId],
    );
    await pool.query("update contacts set became_customer_at = now() where id = $1", [contato]);

    const segunda = await garantirLeadDaConversa(db, dados);
    expect(segunda.criado).toBe(false);
    if (segunda.criado) return;
    expect(segunda.motivo).toBe("cliente_existente");

    const { rows } = await pool.query<{ n: string }>(
      "select count(*) as n from crm_leads where contact_id = $1",
      [contato],
    );
    expect(rows[0]!.n, "não reabriu, não criou — só o lead perdido original").toBe("1");
  });

  it("⭐ `created_at` do lead não muda ao reabrir — continua contando desde o primeiro contato", async () => {
    const contato = await criarContato(ORG_VIVA, "Data Preservada Rocha");
    const dados = {
      organizationId: ORG_VIVA,
      contactId: contato,
      conversationId: CONVERSA,
      nomeDoContato: "Data Preservada Rocha",
    };
    const primeira = await garantirLeadDaConversa(db, dados);
    expect(primeira.criado).toBe(true);
    if (!primeira.criado) return;

    const { rows: antes } = await pool.query<{ created_at: string }>(
      "select created_at from crm_leads where id = $1",
      [primeira.leadId],
    );
    await pool.query(
      "update crm_leads set status = 'lost', lost_reason = 'other', closed_at = now() - interval '3 days' where id = $1",
      [primeira.leadId],
    );

    await garantirLeadDaConversa(db, dados);

    const { rows: depois } = await pool.query<{ created_at: string }>(
      "select created_at from crm_leads where id = $1",
      [primeira.leadId],
    );
    expect(depois[0]!.created_at).toEqual(antes[0]!.created_at);
  });

  it("⭐ atividade e evento de reabertura ficam registrados, com o motivo da perda anterior", async () => {
    const contato = await criarContato(ORG_VIVA, "Historico Nogueira");
    const dados = {
      organizationId: ORG_VIVA,
      contactId: contato,
      conversationId: CONVERSA,
      nomeDoContato: "Historico Nogueira",
    };
    const primeira = await garantirLeadDaConversa(db, dados);
    expect(primeira.criado).toBe(true);
    if (!primeira.criado) return;

    await pool.query(
      "update crm_leads set status = 'lost', lost_reason = 'no_response', closed_at = now() - interval '4 days' where id = $1",
      [primeira.leadId],
    );

    const segunda = await garantirLeadDaConversa(db, dados);
    expect(segunda.criado).toBe(true);
    if (!segunda.criado) return;

    const { rows: atividade } = await pool.query<{ type: string; reason: string }>(
      `select type, reason from crm_lead_activities
        where lead_id = $1 and type = 'lead_reactivated'`,
      [primeira.leadId],
    );
    expect(atividade, "exatamente uma atividade de reabertura").toHaveLength(1);
    expect(atividade[0]!.reason).toMatch(/Sem resposta do cliente/);

    const { rows: evento } = await pool.query<{ event_type: string }>(
      "select event_type from event_log where entity_id = $1 and event_type = 'lead.reactivated'",
      [primeira.leadId],
    );
    expect(evento).toHaveLength(1);
  });

  it("clique de anúncio NOVO ao reabrir atualiza a atribuição — sem clique novo, preserva a antiga", async () => {
    const semNovoClique = await criarContato(ORG_VIVA, "Sem Clique Novo Assis");
    const dadosSemClique = {
      organizationId: ORG_VIVA,
      contactId: semNovoClique,
      conversationId: CONVERSA,
      nomeDoContato: "Sem Clique Novo Assis",
      adReferral: { clickId: "clique-original", sourceId: "ad-original" },
    };
    const primeira1 = await garantirLeadDaConversa(db, dadosSemClique);
    expect(primeira1.criado).toBe(true);
    if (!primeira1.criado) return;
    await pool.query(
      "update crm_leads set status = 'lost', lost_reason = 'other', closed_at = now() - interval '1 days' where id = $1",
      [primeira1.leadId],
    );
    // Reabre SEM clique novo (mensagem de texto direta, não veio de anúncio).
    await garantirLeadDaConversa(db, {
      organizationId: ORG_VIVA,
      contactId: semNovoClique,
      conversationId: CONVERSA,
      nomeDoContato: "Sem Clique Novo Assis",
    });
    const { rows: preservado } = await pool.query<{ source_metadata: Record<string, unknown> }>(
      "select source_metadata from crm_leads where id = $1",
      [primeira1.leadId],
    );
    expect(preservado[0]!.source_metadata).toMatchObject({ ad_id: "ad-original" });

    const comNovoClique = await criarContato(ORG_VIVA, "Clique Novo Barreto");
    const dadosComClique = {
      organizationId: ORG_VIVA,
      contactId: comNovoClique,
      conversationId: CONVERSA,
      nomeDoContato: "Clique Novo Barreto",
      adReferral: { clickId: "clique-manha", sourceId: "ad-manha" },
    };
    const primeira2 = await garantirLeadDaConversa(db, dadosComClique);
    expect(primeira2.criado).toBe(true);
    if (!primeira2.criado) return;
    await pool.query(
      "update crm_leads set status = 'lost', lost_reason = 'other', closed_at = now() where id = $1",
      [primeira2.leadId],
    );
    // Reabre COM clique novo — mesmo dia, ad diferente (o caso real: manhã
    // fechou, tarde clicou de novo).
    await garantirLeadDaConversa(db, {
      organizationId: ORG_VIVA,
      contactId: comNovoClique,
      conversationId: CONVERSA,
      nomeDoContato: "Clique Novo Barreto",
      adReferral: { clickId: "clique-tarde", sourceId: "ad-tarde" },
    });
    const { rows: atualizado } = await pool.query<{ source_metadata: Record<string, unknown> }>(
      "select source_metadata from crm_leads where id = $1",
      [primeira2.leadId],
    );
    expect(atualizado[0]!.source_metadata).toMatchObject({ ad_id: "ad-tarde" });
  });
});

describe("quando o lead NÃO nasce — e cada recusa diz por quê", () => {
  it("quem pediu para sair não vira oportunidade", async () => {
    const contato = await criarContato(ORG_VIVA, "Saiu Lima");
    await pool.query(
      "update contacts set is_blocked = true, blocked_reason = 'stop_keyword' where id = $1",
      [contato],
    );

    const r = await garantirLeadDaConversa(db, {
      organizationId: ORG_VIVA,
      contactId: contato,
      conversationId: CONVERSA,
      nomeDoContato: "Saiu Lima",
    });

    expect(r.criado).toBe(false);
    if (r.criado) return;
    expect(r.motivo).toBe("contato_bloqueado");

    const { rows } = await pool.query<{ n: string }>(
      "select count(*) as n from crm_leads where contact_id = $1",
      [contato],
    );
    expect(rows[0]!.n, "nenhum card para quem pediu para sair").toBe("0");
  });

  it("organização sem funil padrão recusa com motivo próprio — e não pega o do vizinho", async () => {
    // ORG_VIVA TEM funil padrão e existe neste mesmo banco. Se o filtro de
    // organização falhasse, este caso criaria um lead no funil dela — e é
    // exatamente o vazamento entre tenants que não pode passar.
    const contato = await criarContato(ORG_SEM_FUNIL, "Órfão Costa");
    const r = await garantirLeadDaConversa(db, {
      organizationId: ORG_SEM_FUNIL,
      contactId: contato,
      conversationId: CONVERSA,
      nomeDoContato: "Órfão Costa",
    });

    expect(r.criado).toBe(false);
    if (r.criado) return;
    expect(r.motivo).toBe("sem_funil_de_entrada");

    const { rows } = await pool.query<{ n: string }>(
      "select count(*) as n from crm_leads where contact_id = $1",
      [contato],
    );
    expect(rows[0]!.n).toBe("0");
  });

  it("funil só com etapas de ganho/perda recusa por FALTA DE ETAPA, não por falta de funil", async () => {
    // Os dois motivos apontam para consertos diferentes: um é "crie um funil",
    // o outro é "seu funil não tem onde entrar". Colapsá-los num só mandaria
    // quem configura procurar no lugar errado.
    const contato = await criarContato(ORG_SO_FECHADAS, "Sem Etapa Dias");
    const r = await garantirLeadDaConversa(db, {
      organizationId: ORG_SO_FECHADAS,
      contactId: contato,
      conversationId: CONVERSA,
      nomeDoContato: "Sem Etapa Dias",
    });

    expect(r.criado).toBe(false);
    if (r.criado) return;
    expect(r.motivo).toBe("sem_etapa");
  });
});

describe("a etapa de entrada nunca é uma etapa de fechamento", () => {
  it("funil com 'Ganho' na posição 0 ainda faz o lead nascer em 'Entrada'", async () => {
    // Um funil pode ser montado em qualquer ordem — é do dono do negócio. Se a
    // regra fosse só "menor position", este lead nasceria GANHO: um negócio
    // fechado que ninguém vendeu, poluindo qualquer métrica de conversão.
    const contato = await criarContato(ORG_GANHO_PRIMEIRO, "Torto Alves");
    const r = await garantirLeadDaConversa(db, {
      organizationId: ORG_GANHO_PRIMEIRO,
      contactId: contato,
      conversationId: CONVERSA,
      nomeDoContato: "Torto Alves",
    });

    expect(r.criado, `esperava criar, veio ${JSON.stringify(r)}`).toBe(true);
    if (!r.criado) return;

    const { rows } = await pool.query<{ name: string; is_won: boolean; is_lost: boolean }>(
      `select s.name, s.is_won, s.is_lost from crm_stages s
         join crm_leads l on l.stage_id = s.id where l.id = $1`,
      [r.leadId],
    );
    expect(rows[0]!.name).toBe("Entrada");
    expect(rows[0]!.is_won).toBe(false);
    expect(rows[0]!.is_lost).toBe(false);
  });
});

describe("adReferral — atribuição de anúncio (Fase A do Meta Ads)", () => {
  it("⭐ ctwa_clid vira source_metadata no lead recém-nascido", async () => {
    const contato = await criarContato(ORG_VIVA, "Anúncio Ferreira");
    const r = await garantirLeadDaConversa(db, {
      organizationId: ORG_VIVA,
      contactId: contato,
      conversationId: CONVERSA,
      nomeDoContato: "Anúncio Ferreira",
      adReferral: {
        clickId: "AbCdEf123",
        sourceId: "120210000000000",
        headline: "Promoção de Botox",
        sourceUrl: "https://fb.me/xyz",
      },
    });
    expect(r.criado).toBe(true);
    if (!r.criado) return;

    const { rows } = await pool.query<{ source_metadata: Record<string, unknown> }>(
      "select source_metadata from crm_leads where id = $1",
      [r.leadId],
    );
    expect(rows[0]!.source_metadata).toEqual({
      ad_click_id: "AbCdEf123",
      ad_click_id_type: "ctwa_clid",
      ad_id: "120210000000000",
      ad_headline: "Promoção de Botox",
      ad_source_url: "https://fb.me/xyz",
    });
  });

  it("⭐ lead com clique de anúncio nasce com source='meta_ads', não 'whatsapp' — senão some do relatório de tráfego pago", async () => {
    const contato = await criarContato(ORG_VIVA, "Anúncio Pago Nunes");
    const r = await garantirLeadDaConversa(db, {
      organizationId: ORG_VIVA,
      contactId: contato,
      conversationId: CONVERSA,
      nomeDoContato: "Anúncio Pago Nunes",
      adReferral: { clickId: "clique-1", sourceId: "111" },
    });
    expect(r.criado).toBe(true);
    if (!r.criado) return;

    const { rows } = await pool.query<{ source: string }>(
      "select source from crm_leads where id = $1",
      [r.leadId],
    );
    expect(rows[0]!.source).toBe("meta_ads");
  });

  it("sem adReferral, source_metadata continua vazio — zero mudança pra quem não anuncia", async () => {
    const contato = await criarContato(ORG_VIVA, "Sem Anúncio Rocha");
    const r = await garantirLeadDaConversa(db, {
      organizationId: ORG_VIVA,
      contactId: contato,
      conversationId: CONVERSA,
      nomeDoContato: "Sem Anúncio Rocha",
    });
    expect(r.criado).toBe(true);
    if (!r.criado) return;

    const { rows } = await pool.query<{ source_metadata: Record<string, unknown>; source: string }>(
      "select source_metadata, source from crm_leads where id = $1",
      [r.leadId],
    );
    expect(rows[0]!.source_metadata).toEqual({});
    expect(rows[0]!.source).toBe("whatsapp");
  });

  it("⭐ emite lead.created em event_log — sem isso, resolução de campanha e automações nunca disparam para lead orgânico", async () => {
    // Achado ao vivo: 3 leads de um cliente real tinham `ad_id` capturado mas
    // campanha jamais resolvida, porque este caminho (o que cria a imensa
    // maioria dos leads) nunca emitia `lead.created` — só a rota de criação
    // MANUAL emitia. O handler de hierarquia do Meta Ads e as regras de
    // automação escutam este evento; sem ele, rodam só para o punhado de
    // leads criados à mão no Kanban.
    const contato = await criarContato(ORG_VIVA, "Evento Barros");
    const r = await garantirLeadDaConversa(db, {
      organizationId: ORG_VIVA,
      contactId: contato,
      conversationId: CONVERSA,
      nomeDoContato: "Evento Barros",
      adReferral: { clickId: "clique-evento", sourceId: "222" },
    });
    expect(r.criado).toBe(true);
    if (!r.criado) return;

    const { rows } = await pool.query<{
      event_type: string;
      entity_kind: string;
      entity_id: string;
      organization_id: string;
    }>(
      `select event_type, entity_kind, entity_id, organization_id
         from event_log where entity_id = $1 and event_type = 'lead.created'`,
      [r.leadId],
    );
    expect(rows, "exatamente um lead.created para este lead").toHaveLength(1);
    expect(rows[0]!.entity_kind, "mesmo entity_kind da rota manual — senão o motor de automação ignora por entity_kind_mismatch").toBe(
      "crm_lead",
    );
    expect(rows[0]!.organization_id).toBe(ORG_VIVA);
  });

  it("adReferral com só sourceId (sem clickId) grava o que houver, sem inventar o click_id", async () => {
    const contato = await criarContato(ORG_VIVA, "Post Orgânico Melo");
    const r = await garantirLeadDaConversa(db, {
      organizationId: ORG_VIVA,
      contactId: contato,
      conversationId: CONVERSA,
      nomeDoContato: "Post Orgânico Melo",
      adReferral: { clickId: null, sourceId: "999" },
    });
    expect(r.criado).toBe(true);
    if (!r.criado) return;

    const { rows } = await pool.query<{ source_metadata: Record<string, unknown> }>(
      "select source_metadata from crm_leads where id = $1",
      [r.leadId],
    );
    expect(rows[0]!.source_metadata).toEqual({ ad_id: "999" });
  });
});

describe("funil de entrada por número (migration 0204)", () => {
  const ORG_OUTRA = "1ead7e00-0000-4000-8000-000000000005";
  const CANAL_COM_FUNIL = "1ead7e00-0000-4000-8000-00000000ca01";
  const CANAL_SEM_FUNIL = "1ead7e00-0000-4000-8000-00000000ca02";
  const CANAL_FUNIL_ARQUIVADO = "1ead7e00-0000-4000-8000-00000000ca03";
  const CANAL_FUNIL_ALHEIO = "1ead7e00-0000-4000-8000-00000000ca04";
  let funilDoNumero: string;
  let primeiraEtapaDoNumero: string;
  let funilArquivado: string;
  let funilAlheio: string;

  async function criarFunil(org: string, slug: string, arquivado = false): Promise<string> {
    const { rows } = await pool.query<{ id: string }>(
      `insert into crm_pipelines (organization_id, name, slug, is_default, is_archived, position)
       values ($1, $2, $2, false, $3, 5000) returning id`,
      [org, slug, arquivado],
    );
    await pool.query(
      `insert into crm_stages (organization_id, pipeline_id, name, slug, position, is_won, is_lost)
       values ($1, $2, 'Primeiro contato', $3, 10, false, false),
              ($1, $2, 'Ganho', $4, 20, true, false)`,
      [org, rows[0]!.id, `pc-${slug}`, `g-${slug}`],
    );
    return rows[0]!.id;
  }

  async function criarCanal(id: string, org: string, funil: string | null): Promise<void> {
    await pool.query(
      `insert into channel_sessions (id, organization_id, waha_session_name, status, webhook_secret_encrypted, entry_pipeline_id)
       values ($1, $2, $3, 'WORKING', '\\x00'::bytea, $4) on conflict (id) do nothing`,
      [id, org, `fe-${id.slice(-4)}`, funil],
    );
  }

  beforeAll(async () => {
    await criarOrg(ORG_OUTRA, "org-nascimento-outra");
    funilDoNumero = await criarFunil(ORG_VIVA, "funil-do-numero");
    funilArquivado = await criarFunil(ORG_VIVA, "funil-arquivado", true);
    funilAlheio = await criarFunil(ORG_OUTRA, "funil-alheio");
    const { rows } = await pool.query<{ id: string }>(
      "select id from crm_stages where pipeline_id = $1 and name = 'Primeiro contato'",
      [funilDoNumero],
    );
    primeiraEtapaDoNumero = rows[0]!.id;

    await criarCanal(CANAL_COM_FUNIL, ORG_VIVA, funilDoNumero);
    await criarCanal(CANAL_SEM_FUNIL, ORG_VIVA, null);
    await criarCanal(CANAL_FUNIL_ARQUIVADO, ORG_VIVA, funilArquivado);
    // A FK aceita o funil de outra organização — só a regra de entrada barra.
    await criarCanal(CANAL_FUNIL_ALHEIO, ORG_VIVA, funilAlheio);
  });

  afterAll(async () => {
    await pool.query("delete from channel_sessions where id = any($1)", [
      [CANAL_COM_FUNIL, CANAL_SEM_FUNIL, CANAL_FUNIL_ARQUIVADO, CANAL_FUNIL_ALHEIO],
    ]);
    await pool.query("delete from organizations where id = $1", [ORG_OUTRA]);
  });

  async function padrao() {
    const d = await funilDeEntrada(db, ORG_VIVA);
    if ("erro" in d) throw new Error(`org viva sem funil padrão: ${d.erro}`);
    return d;
  }

  it("⭐ número com funil próprio: o lead nasce na primeira etapa DELE, não do padrão", async () => {
    const d = await funilDeEntrada(db, ORG_VIVA, CANAL_COM_FUNIL);
    expect(d).toEqual({ pipelineId: funilDoNumero, stageId: primeiraEtapaDoNumero });
    expect(d).not.toEqual(await padrao());
  });

  it("⭐ ponta a ponta: garantirLeadDaConversa grava o lead no funil do número", async () => {
    const contato = await criarContato(ORG_VIVA, "Contato do Segundo Número");
    const r = await garantirLeadDaConversa(db, {
      organizationId: ORG_VIVA,
      contactId: contato,
      conversationId: CONVERSA,
      nomeDoContato: "Contato do Segundo Número",
      channelSessionId: CANAL_COM_FUNIL,
    });
    expect(r.criado, JSON.stringify(r)).toBe(true);
    if (!r.criado) return;
    expect(r.pipelineId).toBe(funilDoNumero);
    const { rows } = await pool.query<{ pipeline_id: string; stage_id: string }>(
      "select pipeline_id, stage_id from crm_leads where id = $1",
      [r.leadId],
    );
    expect(rows[0]).toEqual({ pipeline_id: funilDoNumero, stage_id: primeiraEtapaDoNumero });
  });

  it("número SEM funil próprio segue o padrão — quem não configura não muda", async () => {
    expect(await funilDeEntrada(db, ORG_VIVA, CANAL_SEM_FUNIL)).toEqual(await padrao());
  });

  it("sem informar o número, segue o padrão (chamadas antigas continuam valendo)", async () => {
    expect(await funilDeEntrada(db, ORG_VIVA)).toEqual(await padrao());
    expect(await funilDeEntrada(db, ORG_VIVA, null)).toEqual(await padrao());
  });

  it("funil escolhido que foi ARQUIVADO cai no padrão — o contato não fica sem card", async () => {
    expect(await funilDeEntrada(db, ORG_VIVA, CANAL_FUNIL_ARQUIVADO)).toEqual(await padrao());
  });

  it("⭐ funil de OUTRA organização nunca recebe lead: cai no padrão", async () => {
    const d = await funilDeEntrada(db, ORG_VIVA, CANAL_FUNIL_ALHEIO);
    expect(d).toEqual(await padrao());
    expect(d).not.toHaveProperty("pipelineId", funilAlheio);
  });

  it("canal de OUTRA organização não é lido: o id vem da conversa, mas o filtro é da org", async () => {
    expect(await funilDeEntrada(db, ORG_OUTRA, CANAL_COM_FUNIL)).not.toEqual({
      pipelineId: funilDoNumero,
      stageId: primeiraEtapaDoNumero,
    });
  });
});

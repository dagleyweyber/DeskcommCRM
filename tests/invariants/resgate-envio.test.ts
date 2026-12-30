import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import pg from "pg";

import { lerPainel, mudarCaso, salvarConfig, salvarMensagens } from "@/lib/resgate/configuracao";
import { dispatchResgateTick } from "@/lib/resgate/despacho";
import { textosDeAviso, textosIniciais, type CasoDoResgate } from "@/lib/resgate/mensagens";
import { pausarResgate, pausarResgatePorAviso, retomarResgate } from "@/lib/resgate/pausa";
import type { Message } from "@/lib/types/messaging";

import { pgComoSupabase } from "../pg-como-supabase";

/**
 * Envio do Resgate (migration 0267) contra Postgres real. O envio em si é dublê (`sendMessageFn`): o
 * que se prova é quem recebe, quantos, quando para e que ninguém recebe a mesma mensagem duas vezes.
 */
if (!process.env.TEST_DB_CONTAINER) {
  throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:db` (scripts/test-db.sh)");
}
const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${Number(process.env.TEST_DB_PORT ?? 54329)}/postgres`,
  max: 3,
});
const admin = pgComoSupabase(pool);

const ORG = "7a660000-0000-4000-8000-0000000000a1";
const OUTRA = "7a660000-0000-4000-8000-0000000000b2";
const CANAL = "7a660000-1111-4000-8000-0000000000a1";
const CANAL_OUTRA = "7a660000-1111-4000-8000-0000000000b2";
const USUARIO = "7a660000-3333-4000-8000-0000000000a1";
const DE_DIA = () => new Date("2026-12-28T14:00:00Z");

const q = async <T extends pg.QueryResultRow = pg.QueryResultRow>(texto: string, valores: unknown[] = []) =>
  (await pool.query<T>(texto, valores)).rows;
const valor = async <T>(texto: string, valores: unknown[] = []): Promise<T> =>
  Object.values((await q(texto, valores))[0]!)[0] as T;

let telefones = 10_000_000;

/** Pessoas que nunca responderam, paradas há `dias`. Devolve os ids. */
async function pessoas(n: number, { dias = 3, org = ORG, canal = CANAL } = {}): Promise<string[]> {
  const ids = await q<{ id: string }>(
    `insert into contacts (organization_id, display_name, phone_number, source)
     select $1, 'Pessoa ' || g, '+55119' || ($3::int + g), 'whatsapp'
       from generate_series(1, $2::int) g returning id`,
    [org, n, telefones],
  );
  telefones += n;
  await q(
    `insert into conversations (organization_id, contact_id, channel_session_id, status, is_group, last_outbound_at)
     select $1, x, $2, 'open', false, now() - make_interval(days => $4) from unnest($3::uuid[]) x`,
    [org, canal, ids.map((i) => i.id), dias],
  );
  return ids.map((i) => i.id);
}

function envioFalso(status: "sent" | "failed" = "sent", erro: string | null = null) {
  return vi.fn(async (_a: unknown, _c: unknown, _i: unknown): Promise<Message> =>
    ({ id: null, status, error_message: erro, type: "template" }) as unknown as Message);
}
const tick = (sendMessageFn = envioFalso(), now = DE_DIA) =>
  dispatchResgateTick(admin, { now, sleep: async () => {}, sendMessageFn: sendMessageFn as never, orcamentoMs: 15_000 });

const chaves = (org: string, resgate: Record<string, boolean>) =>
  q("update organizations set settings = $2::jsonb where id = $1", [org, JSON.stringify({ resgate })]);
const capacidade = (org = ORG) => valor<Record<string, number>>("select fn_resgate_capacidade($1)", [org]);
const vencer = () => q("update resgate_entradas set proximo_em = now() - interval '1 minute' where status = 'ativa'");
const enviosPorPasso = () =>
  q<{ passo: number; n: number }>(
    "select passo, count(*)::int n from resgate_envios where organization_id = $1 group by passo order by passo",
    [ORG],
  );

beforeAll(async () => {
  await q("insert into auth.users (id, email) values ($1, 'resgate-envio@teste.local') on conflict do nothing", [USUARIO]);
});

async function limpar() {
  await q("delete from organizations where id = any($1::uuid[])", [[ORG, OUTRA]]);
}

/** Cada teste começa com a clínica pronta e LIGADA em "nunca", sem ninguém na lista. */
beforeEach(async () => {
  await limpar();
  for (const [org, canal, waba] of [[ORG, CANAL, "waba-a"], [OUTRA, CANAL_OUTRA, "waba-b"]] as const) {
    await q("insert into organizations (id, slug, legal_name, display_name) values ($1, $2, 'R', 'Clínica Exemplo')", [org, `resgate-envio-${waba}`]);
    await q(
      `insert into channel_sessions (id, organization_id, provider, meta_phone_number_id, meta_waba_id, status,
         webhook_secret_encrypted, meta_quality_rating, meta_messaging_limit)
       values ($1, $2, 'meta_cloud', $3, $3, 'WORKING', '\\x00'::bytea, 'GREEN', 'TIER_250')`,
      [canal, org, waba],
    );
  }
  await chaves(ORG, { habilitado: true, envio: true });
  await salvarConfig(admin, ORG, { canalId: CANAL, custoCentavos: 35, custoUtilidadeCentavos: 5, velocidade: "rapida" });
  await q("update resgate_config set sem_mensagem_pct = 0 where organization_id = $1", [ORG]);
  for (const [caso, mensagens] of Object.entries(textosIniciais("geral", "Clínica Exemplo"))) {
    await salvarMensagens(admin, ORG, { caso: caso as CasoDoResgate, mensagens });
  }
  await q("update resgate_mensagens set template_name = 'resgate_' || caso || '_' || passo where organization_id = $1", [ORG]);
  await q(
    `insert into meta_templates (organization_id, waba_id, channel_session_id, name, language, status, category, components, contract_hash)
     select $1, 'waba-a', $2, template_name, 'pt_BR', 'APPROVED', 'UTILITY', '[]'::jsonb, 'h' from resgate_mensagens where organization_id = $1`,
    [ORG, CANAL],
  );
  await mudarCaso(admin, ORG, USUARIO, "nunca", true);
});

afterAll(async () => {
  await limpar();
  await q("delete from auth.users where id = $1", [USUARIO]);
  await pool.end();
});

describe("0267 — travas", () => {
  it("⭐ sem a chave de envio, sem caso ligado, pausado, sem número de pé ou de madrugada: nada sai", async () => {
    await pessoas(3);
    const envio = envioFalso();

    await chaves(ORG, { habilitado: true });
    await tick(envio);
    await chaves(ORG, { habilitado: true, envio: true });

    await q("update resgate_casos set ativo = false where organization_id = $1", [ORG]);
    await tick(envio);
    await q("update resgate_casos set ativo = true where organization_id = $1 and caso = 'nunca'", [ORG]);

    await q("update channel_sessions set status = 'FAILED' where id = $1", [CANAL]);
    await tick(envio);
    await q("update channel_sessions set status = 'WORKING' where id = $1", [CANAL]);

    await tick(envio, () => new Date("2026-12-28T06:00:00Z"));
    await pausarResgate(admin, ORG, { motivo: "manual", detalhe: "Pausado pela equipe." });
    await tick(envio);
    expect(envio).not.toHaveBeenCalled();
    expect(await valor("select count(*)::int from resgate_entradas")).toBe(0);

    await retomarResgate(admin, ORG);
    expect((await tick(envio)).enviadas).toBe(3);
  });

  it("⭐ a pausa segura até a mensagem que já estava agendada", async () => {
    await pessoas(2);
    await tick();
    await vencer();
    await pausarResgate(admin, ORG, { motivo: "manual", detalhe: "Pausado pela equipe." });
    const envio = envioFalso();
    await tick(envio);
    expect(envio).not.toHaveBeenCalled();
    expect(await valor("select fn_resgate_reservar($1, 10)", [ORG])).toEqual([]);
    expect(await enviosPorPasso()).toEqual([{ passo: 1, n: 2 }]);
  });

  it("anon e authenticated não executam as funções nem escrevem nas tabelas; outra clínica não lê", async () => {
    const abertas = await q(
      `select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname like 'fn\\_resgate\\_%'
          and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))`,
    );
    expect(abertas).toEqual([]);
    await pessoas(1);
    await tick();
    for (const t of ["resgate_config", "resgate_casos", "resgate_mensagens", "resgate_entradas", "resgate_envios"]) {
      expect(await valor("select has_table_privilege('anon', $1, 'select')", [t]), t).toBe(false);
      expect(await valor("select has_table_privilege('authenticated', $1, 'insert, update, delete')", [t]), t).toBe(false);
      const c = await pool.connect();
      try {
        await c.query("begin");
        await c.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: USUARIO })]);
        await c.query("set local role authenticated");
        expect((await c.query(`select count(*)::int n from ${t}`)).rows[0].n, t).toBe(0);
      } finally {
        await c.query("rollback");
        c.release();
      }
    }
  });
});

describe("0267 — a sequência", () => {
  it("⭐ manda as 3, uma por prazo, e termina; repetir o minuto não manda de novo", async () => {
    await pessoas(2);
    const envio = envioFalso();
    await tick(envio);
    await tick(envio);
    expect(envio).toHaveBeenCalledTimes(2);
    const pedido = envio.mock.calls[0]![2] as { template_name: string; template_values: unknown; body: string };
    expect(pedido).toMatchObject({ template_name: "resgate_nunca_1", template_values: { "1": "Pessoa" } });
    expect(pedido.body).toBe("Oi, Pessoa! Aqui é da Clínica Exemplo. Você pediu informações com a gente. Ainda quer ajuda?");

    await vencer();
    await tick(envio);
    await vencer();
    await tick(envio);
    await tick(envio);
    expect(await enviosPorPasso()).toEqual([{ passo: 1, n: 2 }, { passo: 2, n: 2 }, { passo: 3, n: 2 }]);
    expect(await q("select distinct status, motivo_fim from resgate_entradas")).toEqual([
      { status: "terminada", motivo_fim: "completou" },
    ]);
    // Quem terminou não volta por 90 dias.
    expect(await q("select distinct grupo from fn_resgate_classificar($1)", [ORG])).toEqual([{ grupo: "resgatado_recente" }]);
  });

  it("⭐ respondeu, marcou, comprou, saiu ou foi atendida: para antes da próxima", async () => {
    const [respondeu, marcou, comprou, saiu, assumida, segue] = await pessoas(6);
    await tick();
    await q("update conversations set last_inbound_at = now() + interval '1 second' where contact_id = $1", [respondeu]);
    await q(
      `insert into calendar_appointments (organization_id, contact_id, title, status, starts_at, ends_at)
       values ($1, $2, 'Avaliação', 'confirmed', now() + interval '2 days', now() + interval '2 days 1 hour')`,
      [ORG, marcou],
    );
    await q("update contacts set became_customer_at = now() where id = $1", [comprou]);
    await q("update contacts set is_blocked = true where id = $1", [saiu]);
    await q("update contacts set force_human = true where id = $1", [assumida]);
    await vencer();
    const envio = envioFalso();
    await tick(envio);
    expect(envio).toHaveBeenCalledTimes(1);
    const fim = Object.fromEntries(
      (await q<{ contact_id: string; motivo_fim: string | null }>("select contact_id, motivo_fim from resgate_entradas")).map(
        (l) => [l.contact_id, l.motivo_fim],
      ),
    );
    expect(fim).toEqual({
      [respondeu!]: "respondeu",
      [marcou!]: "marcou",
      [comprou!]: "comprou",
      [saiu!]: "saiu",
      [assumida!]: "assumida",
      [segue!]: null,
    });
  });

  it("⭐ quem responde entre a varredura e a reserva também não recebe", async () => {
    const [id] = await pessoas(1);
    await tick();
    await vencer();
    await q("update conversations set last_inbound_at = now() + interval '1 second' where contact_id = $1", [id]);
    expect(await valor("select fn_resgate_reservar($1, 10)", [ORG])).toEqual([]);
  });

  it("processo morto no meio do envio: a mensagem fica incerta e não é repetida", async () => {
    await pessoas(1);
    await valor("select fn_resgate_entrar($1, 10)", [ORG]);
    expect(await valor<unknown[]>("select fn_resgate_reservar($1, 10)", [ORG])).toHaveLength(1);
    await q("update resgate_envios set reservado_em = now() - interval '11 minutes'");
    const envio = envioFalso();
    await tick(envio);
    expect(envio).not.toHaveBeenCalled();
    expect(await q("select passo, status from resgate_envios")).toEqual([{ passo: 1, status: "incerto" }]);
    await vencer();
    await tick(envio);
    expect((envio.mock.calls[0]![2] as { template_name: string }).template_name).toBe("resgate_nunca_2");
  });

  it("a Meta recusou o modelo: pausa e a pessoa volta para a fila no mesmo passo", async () => {
    await pessoas(1);
    await tick(envioFalso("failed", "meta_132015: template paused"));
    expect(await valor("select pausa_motivo from resgate_config where organization_id = $1", [ORG])).toBe("modelo_pausado");
    expect(await q("select status, passo from resgate_entradas")).toEqual([{ status: "ativa", passo: 0 }]);
    expect(await enviosPorPasso()).toEqual([]);
  });

  it("falha da pessoa encerra só ela; muitas seguidas pausam a clínica", async () => {
    await pessoas(1);
    await tick(envioFalso("failed", "meta_131026: undeliverable"));
    expect(await valor("select motivo_fim from resgate_entradas")).toBe("falha_envio");
    expect(await valor("select pausado_em from resgate_config where organization_id = $1", [ORG])).toBeNull();
    await pessoas(20);
    await tick(envioFalso("failed", "meta_131000: erro"));
    expect(await valor("select pausa_motivo from resgate_config where organization_id = $1", [ORG])).toBe("falhas_seguidas");
  });

  it("aviso da Meta sobre o número pausa; sobre um modelo que o Resgate não usa, não", async () => {
    const freio = { motivo: "modelo_pausado" as const, detalhe: "x" };
    const base = { organizationId: ORG, channelSessionIds: [CANAL] };
    expect(await pausarResgatePorAviso(admin, { ...base, templateName: "outra_campanha" }, freio)).toBe(false);
    expect(await pausarResgatePorAviso(admin, { ...base, templateName: "resgate_parou_1" }, freio)).toBe(false);
    expect(await pausarResgatePorAviso(admin, { ...base, templateName: "resgate_nunca_2" }, freio)).toBe(true);
  });

  it("unir dois contatos com o Resgate ativo encerra um deles em vez de falhar", async () => {
    const [a, b] = await pessoas(2);
    await tick();
    await q("update resgate_entradas set contact_id = $1 where contact_id = $2", [a, b]);
    expect(await q("select status, motivo_fim from resgate_entradas order by status")).toEqual([
      { status: "ativa", motivo_fim: null },
      { status: "terminada", motivo_fim: "contato_unido" },
    ]);
  });
});

describe("0267 — quantos cabem", () => {
  const passouOPrimeiroDia = () =>
    q("update resgate_config set primeiro_envio_em = now() - interval '3 days' where organization_id = $1", [ORG]);

  it("nota e limite da Meta mandam no volume; vermelha zera; o primeiro dia vai até 100", async () => {
    expect(await capacidade()).toMatchObject({ limite: 250, teto: 100, lote_inicial: true });
    await passouOPrimeiroDia();
    const teto = async (nota: string, limite: string | null) => {
      await q("update channel_sessions set meta_quality_rating = $2, meta_messaging_limit = $3 where id = $1", [CANAL, nota, limite]);
      return (await capacidade()).teto;
    };
    expect(await teto("GREEN", "TIER_250")).toBe(200);
    expect(await teto("YELLOW", "TIER_2K")).toBe(800);
    expect(await teto("RED", "TIER_100K")).toBe(0);
    expect(await teto("GREEN", "TIER_10K")).toBe(8000);
    expect(await teto("GREEN", "TIER_UNLIMITED")).toBeGreaterThan(1_000_000);
    expect(await teto("GREEN", null)).toBe(200);
    await salvarConfig(admin, ORG, { limiteInformado: 1000 });
    expect(await capacidade()).toMatchObject({ teto: 800, origem_do_limite: "informado" });
    await salvarConfig(admin, ORG, { volumeManual: 40 });
    expect((await capacidade()).teto).toBe(40);
  });

  it("⭐ desconta o que outros números e campanhas da clínica já usaram, e nunca passa do limite", async () => {
    await passouOPrimeiroDia();
    const segundo = "7a660000-1111-4000-8000-0000000000a9";
    await q(
      `insert into channel_sessions (id, organization_id, provider, meta_phone_number_id, meta_waba_id, status, webhook_secret_encrypted)
       values ($1, $2, 'meta_cloud', 'outro', 'waba-c', 'WORKING', '\\x00'::bytea)`,
      [segundo, ORG],
    );
    await q("update channel_sessions set meta_messaging_limit = 'TIER_50' where id = $1", [CANAL]);
    // 30 pessoas receberam modelo pelo outro número: sobram 20, e 80% disso são 16.
    const usados = await pessoas(30, { dias: 0, canal: segundo });
    await q(
      `insert into messages (organization_id, conversation_id, channel_session_id, contact_id, direction, status, type, external_id, sent_at)
       select $1, c.id, $2, c.contact_id, 'outbound', 'sent', 'template', 'w' || c.id, now()
         from conversations c where c.contact_id = any($3::uuid[])`,
      [ORG, segundo, usados],
    );
    expect(await capacidade()).toMatchObject({ usados_por_outros: 30, livre: 20, teto: 16 });
    await pessoas(40);
    await tick();
    await tick();
    expect(await enviosPorPasso()).toEqual([{ passo: 1, n: 16 }]);
    expect((await capacidade()).disponivel).toBe(0);
  });

  it("outra clínica não entra na conta nem na lista", async () => {
    await pessoas(5, { org: OUTRA, canal: CANAL_OUTRA });
    const envio = envioFalso();
    await tick(envio);
    expect(envio).not.toHaveBeenCalled();
    expect(await capacidade()).toMatchObject({ usados_por_outros: 0 });
  });

  it("⭐ fila de 10.000: entra só o que cabe agora, ninguém se perde e 1 em 10 fica sem mensagem", async () => {
    await q("update channel_sessions set meta_messaging_limit = 'TIER_10K' where id = $1", [CANAL]);
    await passouOPrimeiroDia();
    await q("update resgate_config set sem_mensagem_pct = 10 where organization_id = $1", [ORG]);
    await pessoas(10_000);
    // Em produção o autovacuum mantém as estatísticas; aqui a carga acabou de entrar.
    await q("analyze contacts, conversations");
    const inicio = Date.now();
    expect(await valor<number>("select fn_resgate_entrar($1, 65)", [ORG])).toBeGreaterThanOrEqual(65);
    expect(Date.now() - inicio).toBeLessThan(15_000);
    expect(await valor("select count(*)::int from resgate_entradas where status = 'ativa'")).toBe(65);

    // O resto do dia de uma vez: para exatamente no teto, com o grupo de comparação à parte.
    await valor("select fn_resgate_entrar($1, 100000)", [ORG]);
    await valor("select fn_resgate_reservar($1, 100000)", [ORG]);
    expect(await enviosPorPasso()).toEqual([{ passo: 1, n: 8000 }]);
    expect((await capacidade()).disponivel).toBe(0);
    expect(await valor("select fn_resgate_reservar($1, 100000)", [ORG])).toEqual([]);

    await q("analyze resgate_entradas, resgate_envios");
    const sem = await valor<number>("select count(*)::int from resgate_entradas where grupo = 'sem_mensagem'");
    expect(sem / (8000 + sem)).toBeGreaterThan(0.08);
    expect(sem / (8000 + sem)).toBeLessThan(0.12);
    expect(
      await valor("select count(*)::int from resgate_envios v join resgate_entradas e on e.id = v.entrada_id where e.grupo = 'sem_mensagem'"),
    ).toBe(0);
    expect(await valor("select count(*)::int from fn_resgate_elegiveis($1)", [ORG])).toBe(10_000 - 8000 - sem);
  }, 60_000);
});

describe("0268 — categoria e horário da avaliação", () => {
  const categorias = (caso: string) =>
    q("select categoria, template_name is not null as tem_modelo from resgate_mensagens where organization_id = $1 and caso = $2 order by passo", [ORG, caso]);

  it("⭐ a Meta passou para marketing: pausa antes de enviar; retomar aceita e segue", async () => {
    await pessoas(1);
    await q("update meta_templates set category = 'MARKETING' where name = 'resgate_nunca_2' and organization_id = $1", [ORG]);
    const envio = envioFalso();
    await tick(envio);
    expect(envio).not.toHaveBeenCalled();
    expect(await valor("select pausa_motivo from resgate_config where organization_id = $1", [ORG])).toBe("categoria_mudou");
    await retomarResgate(admin, ORG);
    expect((await categorias("nunca")).map((l) => l.categoria)).toEqual(["UTILITY", "MARKETING", "UTILITY"]);
    await tick(envio);
    expect(envio).toHaveBeenCalledTimes(1);
  });

  it("trocar a categoria pede aprovação de novo, menos quando é a que a Meta já deu", async () => {
    await q("update meta_templates set category = 'MARKETING' where name = 'resgate_parou_1' and organization_id = $1", [ORG]);
    const parou = textosIniciais("geral", "Clínica Exemplo").parou;
    await salvarMensagens(admin, ORG, {
      caso: "parou",
      mensagens: parou.map((m) => (m.passo === 3 ? m : { ...m, categoria: "MARKETING" })),
    });
    expect(await categorias("parou")).toEqual([
      { categoria: "MARKETING", tem_modelo: true },
      { categoria: "MARKETING", tem_modelo: false },
      { categoria: "UTILITY", tem_modelo: true },
    ]);
  });

  it("⭐ texto com {data}: vai com o horário da agenda, e quem não tem horário não recebe", async () => {
    const [faltou, soFunil] = await pessoas(2);
    await q(
      `insert into calendar_appointments (organization_id, contact_id, title, status, starts_at, ends_at)
       values ($1, $2, 'Avaliação', 'no_show', '2026-01-10T17:00:00Z', '2026-01-10T18:00:00Z')`,
      [ORG, faltou],
    );
    const [funil] = await q<{ id: string }>(
      "insert into crm_pipelines (organization_id, name, slug) values ($1, 'Funil', 'funil') returning id", [ORG]);
    const [etapa] = await q<{ id: string }>(
      "insert into crm_stages (organization_id, pipeline_id, name, slug, position) values ($1, $2, 'Avaliação não compareceu', 'avaliacao_nao_compareceu', 1) returning id",
      [ORG, funil!.id]);
    await q(
      "insert into crm_leads (organization_id, pipeline_id, stage_id, contact_id, title, status) values ($1, $2, $3, $4, 'L', 'open')",
      [ORG, funil!.id, etapa!.id, soFunil]);
    const naFila = async () =>
      (await q<{ contact_id: string }>("select contact_id from fn_resgate_elegiveis($1) where caso = 'avaliacao'", [ORG]))
        .map((l) => l.contact_id).sort();
    expect(await naFila()).toEqual([faltou, soFunil].sort());

    await salvarMensagens(admin, ORG, { caso: "avaliacao", mensagens: textosDeAviso("avaliacao", "Clínica Exemplo") });
    await q("update resgate_mensagens set template_name = 'resgate_avaliacao_' || passo where organization_id = $1 and caso = 'avaliacao'", [ORG]);
    expect(await naFila()).toEqual([faltou]);
    await mudarCaso(admin, ORG, USUARIO, "avaliacao", true);
    const envio = envioFalso();
    await tick(envio);
    expect(envio).toHaveBeenCalledTimes(1);
    expect(envio.mock.calls[0]![2]).toMatchObject({
      template_values: { "1": "Pessoa", "2": "10/01", "3": "14:00" },
      body: "Olá, Pessoa. Aqui é da Clínica Exemplo. Sua avaliação marcada para 10/01, às 14:00, não foi realizada. Deseja remarcar ou cancelar?",
    });
  });
});

describe("0267 — o que a clínica configura", () => {
  it("quem está em atendimento humano só entra com a opção ligada e parado há 7 dias", async () => {
    const [recente] = await pessoas(1, { dias: 3 });
    const [antigo] = await pessoas(1, { dias: 9 });
    await q("update contacts set force_human = true where id = any($1::uuid[])", [[recente, antigo]]);
    const prontos = async () => (await lerPainel(admin, ORG, true))!.fila;
    expect(await prontos()).toMatchObject({ prontos: {}, humano_parado: 1 });
    await salvarConfig(admin, ORG, { incluirHumanoParado: true });
    expect(await prontos()).toMatchObject({ prontos: { nunca: 1 } });
    const envio = envioFalso();
    await tick(envio);
    expect(envio).toHaveBeenCalledTimes(1);
    // A marca de atendimento humano que ela já tinha não conta como "assumida agora".
    expect(await q("select contact_id, status from resgate_entradas")).toEqual([{ contact_id: antigo, status: "ativa" }]);
  });

  it("mudar o texto derruba a aprovação; prazo não; caso ligado não aceita mudança", async () => {
    const parou = textosIniciais("geral", "Clínica Exemplo").parou;
    const modelos = async () =>
      (await q<{ template_name: string | null }>(
        "select template_name from resgate_mensagens where organization_id = $1 and caso = 'parou' order by passo",
        [ORG],
      )).map((l) => l.template_name);
    await salvarMensagens(admin, ORG, { caso: "parou", mensagens: parou.map((m) => ({ ...m, esperaDias: 5 })) });
    expect(await modelos()).toEqual(["resgate_parou_1", "resgate_parou_2", "resgate_parou_3"]);
    await salvarMensagens(admin, ORG, {
      caso: "parou",
      mensagens: parou.map((m) => (m.passo === 2 ? { ...m, texto: "Oi, {nome}! Posso te ajudar?" } : m)),
    });
    expect(await modelos()).toEqual(["resgate_parou_1", null, "resgate_parou_3"]);
    await expect(
      salvarMensagens(admin, ORG, { caso: "nunca", mensagens: textosIniciais("geral", "x").nunca }),
    ).rejects.toThrow("Desligue este caso");
    await expect(salvarConfig(admin, ORG, { canalId: CANAL_OUTRA })).rejects.toThrow("desta clínica");
  });

  it("desligar o caso encerra quem estava no meio", async () => {
    await pessoas(1);
    await tick();
    await mudarCaso(admin, ORG, USUARIO, "nunca", false);
    expect(await valor("select motivo_fim from resgate_entradas")).toBe("caso_desligado");
  });
});

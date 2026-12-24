import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";

/**
 * Migrations 0256/0257 — agendamento com VÁRIOS serviços.
 *
 * Um agendamento continua sendo um card/uma sala/um horário, mas guarda a lista de serviços em
 * `calendar_appointment_items`. O serviço principal (posição 0) segue espelhado em
 * `calendar_appointments.event_type_id`. A confirmação por WhatsApp (`fn_due_appointment_reminders`)
 * passa a casar o serviço da automação com QUALQUER item.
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

const ORG = "a91da000-0000-4000-8000-0000000000a1";
const SESSION = "a91da000-0000-4000-8000-0000000000a2";
const SERV_A = "a91da000-0000-4000-8000-0000000000b1"; // Eletroterapia
const SERV_B = "a91da000-0000-4000-8000-0000000000b2"; // Fotobiomodulação
const AUTO_TODOS = "a91da000-0000-4000-8000-0000000000c1";
const AUTO_B = "a91da000-0000-4000-8000-0000000000c2";

/** 15:00Z = 12:00 em São Paulo. */
const AGORA = "2026-03-10T15:00:00.000Z";
/** O compromisso é às 15h (SP): ainda vai acontecer quando o lembrete é avaliado ao meio-dia. */
const HOJE_15H = "2026-03-10T18:00:00.000Z";

let seq = 0;

/** Contato + agendamento (principal = `principal`) + os itens dados, em ordem. */
async function agendamento(principal: string | null, itens: { servico: string; min?: number }[]): Promise<string> {
  seq += 1;
  const { rows: c } = await pool.query<{ id: string }>(
    `insert into contacts (organization_id, display_name, phone_number, source)
     values ($1, $2, $3, 'whatsapp') returning id`,
    [ORG, `Paciente ${seq}`, `+55119100${String(seq).padStart(5, "0")}`],
  );
  const { rows: a } = await pool.query<{ id: string }>(
    `insert into calendar_appointments
       (organization_id, event_type_id, title, starts_at, ends_at, status, contact_id)
     values ($1, $2, 'Consulta', $3, $3::timestamptz + interval '60 minutes', 'pending', $4)
     returning id`,
    [ORG, principal, HOJE_15H, c[0]!.id],
  );
  const id = a[0]!.id;
  for (const [posicao, item] of itens.entries()) {
    await pool.query(
      `insert into calendar_appointment_items
         (organization_id, appointment_id, event_type_id, position, duration_minutes, service_name)
       values ($1, $2, $3, $4, $5, $6)`,
      [ORG, id, item.servico, posicao, item.min ?? 30, `Serviço ${item.servico.slice(-2)}`],
    );
  }
  return id;
}

async function devidos(automacao: string): Promise<string[]> {
  const { rows } = await pool.query<{ activity_id: string }>(
    "select activity_id from fn_due_appointment_reminders($1, $2, $3)",
    [ORG, automacao, AGORA],
  );
  return rows.map((r) => r.activity_id);
}

async function ativa(id: string, ligada: boolean) {
  await pool.query("update whatsapp_template_automations set status = $2 where id = $1", [id, ligada ? "active" : "paused"]);
}

beforeAll(async () => {
  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name)
     values ($1, 'org-agenda-varios-servicos', 'Varios Servicos LTDA', 'Varios Servicos')
     on conflict (id) do nothing`,
    [ORG],
  );
  await pool.query(
    `insert into channel_sessions (id, organization_id, provider, meta_phone_number_id, meta_waba_id, status, webhook_secret_encrypted)
     values ($1, $2, 'meta_cloud', '5511900000299', '998', 'WORKING', '\\x00'::bytea)
     on conflict (id) do nothing`,
    [SESSION, ORG],
  );
  await pool.query(
    `insert into calendar_event_types (id, organization_id, name, slug) values
       ($1, $3, 'Eletroterapia Capilar', 'eletro'),
       ($2, $3, 'Fotobiomodulação Capilar', 'foto')`,
    [SERV_A, SERV_B, ORG],
  );
  for (const [id, nome, servico] of [
    [AUTO_TODOS, "Todos os serviços", null],
    [AUTO_B, "Só fotobiomodulação", SERV_B],
  ] as const) {
    await pool.query(
      `insert into whatsapp_template_automations
         (id, organization_id, name, trigger_kind, channel_session_id, template_name, template_language,
          variable_mapping, status, event_type_id)
       values ($1, $2, $3, 'appointment_reminder', $4, 'modelo', 'pt_BR', '{}'::jsonb, 'paused', $5)`,
      [id, ORG, nome, SESSION, servico],
    );
  }
});

afterAll(async () => {
  await pool.query("delete from organizations where id = $1", [ORG]);
  await pool.end();
});

describe("calendar_appointment_items — forma da tabela (0256)", () => {
  it("⭐ RLS ligada, anon sem acesso, authenticated com acesso", async () => {
    const { rows } = await pool.query<{ rls: boolean; anon: boolean; auth: boolean; service: boolean }>(
      `select c.relrowsecurity as rls,
              has_table_privilege('anon', c.oid, 'select') as anon,
              has_table_privilege('authenticated', c.oid, 'select') as auth,
              has_table_privilege('service_role', c.oid, 'insert') as service
         from pg_class c
        where c.oid = 'public.calendar_appointment_items'::regclass`,
    );
    expect(rows[0]).toEqual({ rls: true, anon: false, auth: true, service: true });
  });

  it("tem a política de leitura da organização e a de escrita (agent+)", async () => {
    const { rows } = await pool.query<{ policyname: string }>(
      "select policyname from pg_policies where schemaname = 'public' and tablename = 'calendar_appointment_items' order by 1",
    );
    expect(rows.map((r) => r.policyname)).toEqual(["calendar_appointment_items_select", "calendar_appointment_items_write"]);
  });

  it("⭐ a mesma posição não repete no mesmo agendamento; duração e posição têm limites", async () => {
    const id = await agendamento(SERV_A, [{ servico: SERV_A }]);
    const inserir = (posicao: number, minutos: number) =>
      pool.query(
        `insert into calendar_appointment_items
           (organization_id, appointment_id, event_type_id, position, duration_minutes, service_name)
         values ($1, $2, $3, $4, $5, 'x')`,
        [ORG, id, SERV_B, posicao, minutos],
      );
    await expect(inserir(0, 30)).rejects.toThrow(/posicao_unica/);
    await expect(inserir(1, 0)).rejects.toThrow(/duration_minutes/);
    await expect(inserir(1, 1441)).rejects.toThrow(/duration_minutes/);
    await expect(inserir(-1, 30)).rejects.toThrow(/position/);
    await inserir(1, 30); // o válido passa
  });

  it("⭐ apagar o agendamento apaga os itens; apagar o SERVIÇO mantém o item com o nome (histórico)", async () => {
    const id = await agendamento(SERV_A, [{ servico: SERV_A }, { servico: SERV_B }]);
    const { rows: antes } = await pool.query("select 1 from calendar_appointment_items where appointment_id = $1", [id]);
    expect(antes).toHaveLength(2);

    await pool.query("delete from calendar_appointments where id = $1", [id]);
    const { rows: depois } = await pool.query("select 1 from calendar_appointment_items where appointment_id = $1", [id]);
    expect(depois).toHaveLength(0);

    const efemero = "a91da000-0000-4000-8000-0000000000b9";
    await pool.query(`insert into calendar_event_types (id, organization_id, name, slug) values ($1, $2, 'Efêmero', 'efemero')`, [efemero, ORG]);
    const id2 = await agendamento(null, [{ servico: efemero }]);
    await pool.query("delete from calendar_event_types where id = $1", [efemero]);
    const { rows: item } = await pool.query<{ event_type_id: string | null; service_name: string }>(
      "select event_type_id, service_name from calendar_appointment_items where appointment_id = $1",
      [id2],
    );
    expect(item[0]!.event_type_id).toBeNull();
    expect(item[0]!.service_name).toMatch(/^Serviço /);
  });
});

describe("fn_due_appointment_reminders — olha TODOS os serviços do agendamento (0257)", () => {
  it("⭐ a automação do serviço B dispara quando B é o SEGUNDO serviço (o principal é A)", async () => {
    await ativa(AUTO_B, true);
    const combinado = await agendamento(SERV_A, [{ servico: SERV_A }, { servico: SERV_B }]);
    const soA = await agendamento(SERV_A, [{ servico: SERV_A }]);

    const ids = await devidos(AUTO_B);
    expect(ids).toContain(combinado);
    expect(ids).not.toContain(soA);

    await ativa(AUTO_B, false);
  });

  it("agendamento SEM itens (importado) continua casando pelo event_type_id", async () => {
    await ativa(AUTO_B, true);
    const importado = await agendamento(SERV_B, []);
    const outro = await agendamento(SERV_A, []);

    const ids = await devidos(AUTO_B);
    expect(ids).toContain(importado);
    expect(ids).not.toContain(outro);

    await ativa(AUTO_B, false);
  });

  it("⭐ 'todos os serviços' cede a vez quando QUALQUER serviço do agendamento tem automação própria ativa", async () => {
    await ativa(AUTO_TODOS, true);
    await ativa(AUTO_B, true);
    const comB = await agendamento(SERV_A, [{ servico: SERV_A }, { servico: SERV_B }]);
    const soA = await agendamento(SERV_A, [{ servico: SERV_A }]);

    const ids = await devidos(AUTO_TODOS);
    expect(ids).not.toContain(comB); // B tem automação própria → o específico vence
    expect(ids).toContain(soA); // nenhum serviço dele tem automação própria → o geral pega

    await ativa(AUTO_TODOS, false);
    await ativa(AUTO_B, false);
  });
});

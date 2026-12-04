import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";

import { observaTravessias } from "@/lib/leads/risk-worker";

import { MAX_ROWS_DO_POSTGREST, pgComoSupabase } from "../pg-como-supabase";

/**
 * O observador de risco numa clínica com MAIS leads que o teto do PostgREST.
 *
 * Achado em produção (2026-12-04, B'Laser Parnamirim): os leads abertos e os
 * estados gravados eram lidos sem paginar — cada leitura trazia um recorte
 * DIFERENTE de 1000. O lead que ficava fora do recorte dos estados era lido como
 * "sem estado" e "esfriava" de novo a cada 15 min: ~395 leads, 35 mil linhas
 * falsas por dia na timeline.
 *
 * O cenário força recortes diferentes: os estados são gravados na ordem INVERSA
 * dos leads. Sem paginação, a segunda passada ainda vê "travessias"; com ela,
 * nenhuma — nada mudou.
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
const admin = pgComoSupabase(pool);

const ORG = "71500c00-0000-4000-8000-000000000001";
const TOTAL = MAX_ROWS_DO_POSTGREST + 150;

beforeAll(async () => {
  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name)
     values ($1, 'org-risco-teto', 'Risco LTDA', 'Risco') on conflict (id) do nothing`,
    [ORG],
  );
  const { rows: pipe } = await pool.query<{ id: string }>(
    `insert into crm_pipelines (organization_id, name, slug, is_default, position)
     values ($1, 'Funil do teto', 'funil-do-teto', false, 100) returning id`,
    [ORG],
  );
  const { rows: stage } = await pool.query<{ id: string }>(
    `insert into crm_stages (organization_id, pipeline_id, name, slug, position, is_won, is_lost)
     values ($1, $2, 'Novo', 'novo-teto', 0, false, false) returning id`,
    [ORG, pipe[0]!.id],
  );
  // Leads "em dia" (atividade agora): a travessia de nada → em_dia é SILENCIOSA,
  // então o teste mede só o que importa — se o worker acha que algo mudou.
  await pool.query(
    `with c as (
       insert into contacts (organization_id, display_name, phone_number, source)
       select $1, 'Teto ' || g, '+55219' || lpad(g::text, 8, '0'), 'import'
         from generate_series(1, $3::int) g
       returning id
     )
     insert into crm_leads (organization_id, contact_id, pipeline_id, stage_id, title, status, last_activity_at)
     select $1, c.id, $2, $4, 'lead do teto', 'open', now() from c`,
    [ORG, pipe[0]!.id, TOTAL, stage[0]!.id],
  );
});

afterAll(async () => {
  await pool.query("delete from organizations where id = $1", [ORG]);
  await pool.end();
});

describe("observador de risco acima do teto do PostgREST", () => {
  it("⭐ primeira passada grava o estado de TODOS os leads, não só de 1000", async () => {
    const r = await observaTravessias(admin, ORG);
    expect(r.avaliados).toBe(TOTAL);
    const { rows } = await pool.query<{ n: string }>(
      "select count(*) as n from crm_lead_risk_states where organization_id = $1",
      [ORG],
    );
    expect(Number(rows[0]!.n)).toBe(TOTAL);
  });

  it("⭐ segunda passada sem nenhuma mudança: zero travessias, mesmo com recortes em ordens diferentes", async () => {
    // Regrava os estados na ordem INVERSA da dos leads: sem paginação, os dois
    // recortes de 1000 não coincidiriam e ~150 leads "atravessariam" de novo.
    await pool.query(
      `with velhos as (delete from crm_lead_risk_states where organization_id = $1 returning *)
       insert into crm_lead_risk_states select * from velhos order by lead_id desc`,
      [ORG],
    );
    const r = await observaTravessias(admin, ORG);
    expect(r.avaliados).toBe(TOTAL);
    expect(r.travessias).toBe(0);
  });
});

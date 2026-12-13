import { beforeAll, describe, expect, it } from "vitest";

import { GOV_ORG, seedGov, sql } from "./gov-helpers";

/**
 * Migration 0246 — admin da plataforma em Impersonate cria fluxo de follow-up.
 * O admin nunca é membro de user_organizations do tenant; as políticas de
 * followup_flow_pointers/versions só liam fn_user_org_ids() e davam erro de RLS.
 * FF_OUTSIDER não é admin nem membro: continua barrado (a exceção é só do admin).
 */
const FF_ADMIN = "eeeeeeee-5555-4000-8000-000000000001";
const FF_OUTSIDER = "eeeeeeee-5555-4000-8000-000000000002";

function insertPointerAs(userId: string, name: string): { ok: boolean; error: string } {
  try {
    sql(`
      set role authenticated;
      select set_config('request.jwt.claims', '{"sub":"${userId}"}', false);
      insert into public.followup_flow_pointers (organization_id, name)
        values ('${GOV_ORG}', '${name}');
    `);
    return { ok: true, error: "" };
  } catch (err) {
    return { ok: false, error: (err as { stderr?: string }).stderr ?? String(err) };
  }
}

beforeAll(() => {
  seedGov();
  sql(`
    insert into auth.users (id, email) values
      ('${FF_ADMIN}', 'ff-admin@invariant.test'),
      ('${FF_OUTSIDER}', 'ff-outsider@invariant.test')
      on conflict do nothing;
    insert into public.platform_admins (user_id, granted_by, scope, mfa_required, reason)
      values ('${FF_ADMIN}', '${FF_ADMIN}', 'full', true, 'invariant test')
      on conflict do nothing;
  `);
});

describe("follow-up — admin da plataforma sem membership", () => {
  it("⭐ admin de plataforma (não-membro) cria fluxo no tenant", () => {
    const r = insertPointerAs(FF_ADMIN, `ff-admin-${Date.now()}`);
    expect(r.error).toBe("");
    expect(r.ok).toBe(true);
  });

  it("quem não é membro nem admin continua barrado", () => {
    const r = insertPointerAs(FF_OUTSIDER, `ff-outsider-${Date.now()}`);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/row-level security/i);
  });
});

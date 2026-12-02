/**
 * GET  /api/v1/admin/tenants/[id]/modules — estado de cada módulo da org.
 * POST /api/v1/admin/tenants/[id]/modules — liga ou suspende um módulo.
 *
 * Único caminho de escrita em `organization_modules` (ADR-0003): a tabela não
 * aceita INSERT/UPDATE/DELETE de `authenticated`, só do service role, e só esta
 * rota — atrás de `requirePlatformAdmin()` (MFA AAL2) — o usa para isso.
 *
 * Motivo obrigatório nas duas direções: ligar um módulo é ato comercial
 * ("contratou em 02/12") e suspender corta o acesso da clínica a dados que ela
 * usa no dia a dia. Os dois vão para o audit com o estado anterior.
 *
 * Suspender não apaga nada (ADR-0003): reativar devolve tudo como estava.
 */
import { type NextRequest } from "next/server";
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { requirePlatformAdmin } from "@/lib/auth/requirePlatformAdmin";
import { createAdminClient } from "@/lib/supabase/admin";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { MODULOS_CLINICA, moduloClinicaSchema } from "@/lib/clinica/modulos";

const idSchema = z.string().uuid();

const bodySchema = z.object({
  module: moduloClinicaSchema,
  status: z.enum(["active", "suspended"]),
  reason: z.string().trim().min(5).max(500),
});

interface ModuloRow {
  module: string;
  status: "active" | "suspended";
  activated_at: string;
  activated_by: string | null;
  suspended_at: string | null;
  suspended_by: string | null;
  notes: string | null;
  updated_at: string;
}

async function exigirAdmin(requestId: string) {
  try {
    return { ok: true as const, ctx: await requirePlatformAdmin() };
  } catch {
    return {
      ok: false as const,
      response: fail("forbidden", "Platform admin required", 403, { requestId }),
    };
  }
}

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const requestId = randomUUID();
  const { id } = await params;

  const auth = await exigirAdmin(requestId);
  if (!auth.ok) return auth.response;

  if (!idSchema.safeParse(id).success) {
    return fail("not_found", "Tenant not found", 404, { requestId });
  }

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("organization_modules")
    .select("module, status, activated_at, activated_by, suspended_at, suspended_by, notes, updated_at")
    .eq("organization_id", id);

  if (error) {
    return fail("internal_error", "Failed to load modules", 500, { requestId });
  }

  const porModulo = new Map((data as ModuloRow[]).map((r) => [r.module, r]));
  // Todo módulo do catálogo aparece, contratado ou não — a tela lista o que dá
  // para ligar, não só o que já foi ligado.
  const modules = MODULOS_CLINICA.map((m) => {
    const row = porModulo.get(m);
    return {
      module: m,
      status: row?.status ?? ("not_contracted" as const),
      activated_at: row?.activated_at ?? null,
      suspended_at: row?.suspended_at ?? null,
      notes: row?.notes ?? null,
      updated_at: row?.updated_at ?? null,
    };
  });

  return ok({ organization_id: id, modules }, { requestId });
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const requestId = randomUUID();
  const { id } = await params;

  const auth = await exigirAdmin(requestId);
  if (!auth.ok) return auth.response;

  if (!idSchema.safeParse(id).success) {
    return fail("not_found", "Tenant not found", 404, { requestId });
  }

  let body: z.infer<typeof bodySchema>;
  try {
    body = bodySchema.parse(await req.json());
  } catch {
    return fail(
      "validation_failed",
      "Informe o módulo, o novo status e um motivo (mínimo de 5 caracteres).",
      400,
      { requestId },
    );
  }

  const admin = createAdminClient();

  const { data: org, error: orgError } = await admin
    .from("organizations")
    .select("id, slug, status")
    .eq("id", id)
    .maybeSingle();
  if (orgError || !org) {
    return fail("not_found", "Tenant not found", 404, { requestId });
  }
  if (body.status === "active" && org.status === "redacted") {
    return fail("state_conflict", "Tenant redigido não recebe módulo.", 409, { requestId });
  }

  const { data: atual } = await admin
    .from("organization_modules")
    .select("status")
    .eq("organization_id", id)
    .eq("module", body.module)
    .maybeSingle();
  const statusAnterior: string = (atual as { status?: string } | null)?.status ?? "not_contracted";

  // Já está como pedido: nada a gravar, nada a auditar.
  if (statusAnterior === body.status) {
    return ok({ module: body.module, status: body.status, changed: false }, { requestId });
  }
  // Suspender o que nunca foi contratado não é transição.
  if (body.status === "suspended" && statusAnterior === "not_contracted") {
    return fail("state_conflict", "Este módulo não está contratado para a organização.", 409, {
      requestId,
    });
  }

  const agora = new Date().toISOString();
  const actor = auth.ctx.user.id;
  // Suspender não toca em activated_at/by: a data em que foi contratado fica.
  const linha: Record<string, unknown> =
    body.status === "active"
      ? {
          organization_id: id,
          module: body.module,
          status: "active",
          activated_at: agora,
          activated_by: actor,
          suspended_at: null,
          suspended_by: null,
          notes: body.reason,
          updated_at: agora,
        }
      : {
          organization_id: id,
          module: body.module,
          status: "suspended",
          suspended_at: agora,
          suspended_by: actor,
          notes: body.reason,
          updated_at: agora,
        };

  const { error: upsertError } = await admin
    .from("organization_modules")
    .upsert(linha, { onConflict: "organization_id,module" });
  if (upsertError) {
    return fail("internal_error", "Failed to update module", 500, { requestId });
  }

  void audit({
    action: body.status === "active" ? "module.activated" : "module.suspended",
    actorUserId: actor,
    actingAsPlatformAdmin: true,
    bypassedRls: true,
    organizationId: id,
    resourceType: "organization_module",
    resourceId: id,
    requestId,
    metadata: {
      tenant_slug: org.slug,
      module: body.module,
      previous_status: statusAnterior,
      new_status: body.status,
      reason: body.reason,
    },
  });

  return ok({ module: body.module, status: body.status, changed: true }, { requestId });
}

/**
 * Core handlers para /api/v1/contacts (lista + get + create + patch).
 *
 * Reusados pelo Route Handler REST e por MCP tools (S-13.03/04).
 * - Recebem actor polimórfico (`user` | `ai_agent`).
 * - Lançam `ApiError` em caso de erro estruturado; sucesso retorna data.
 * - Audit + emit_event são responsabilidade do handler (DRY entre REST e MCP).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { ApiError } from "@/lib/api/types";
import type { Actor, HandlerCtx } from "@/lib/api/handlers/types";
import { audit } from "@/lib/audit";
import { acharContatoPorTelefone } from "@/lib/contacts/achar-por-telefone";
import {
  CpfCifragemIndisponivel,
  cifrarCpf,
  cpfCifragemDisponivel,
  decifrarCpf,
  hashCpf,
} from "@/lib/contacts/cpf";
import type { Contact } from "@/lib/types/contacts";
import type {
  ContactCreate,
  ContactPatch,
  ContactListQuery,
} from "@/lib/schemas";

type SB = SupabaseClient;

const SELECT_COLS =
  "id, organization_id, name, display_name, email, email_normalized, phone_number, cpf_hash, birthdate, is_blocked, blocked_reason, is_anonymized, anonymized_at, is_merged_into, merged_at, consent, tags, source, source_metadata, created_at, updated_at, last_activity_at";

const ROLE_RANK: Record<string, number> = {
  viewer: 1,
  agent: 2,
  manager: 3,
  admin: 4,
};

/**
 * `cpf_hash` + `cpf_encrypted` sempre juntos (o banco exige: constraint
 * `contacts_cpf_consistency`). Sem chave de cifragem configurada → 503 claro,
 * em vez do 500 da constraint que existia antes.
 */
function colunasDoCpf(cpf: string, requestId: string): { cpf_hash: string; cpf_encrypted: string } {
  try {
    return { cpf_hash: hashCpf(cpf), cpf_encrypted: cifrarCpf(cpf) };
  } catch (err) {
    if (err instanceof CpfCifragemIndisponivel) {
      throw new ApiError(
        503,
        "cpf_encryption_unavailable",
        undefined,
        requestId,
        "O cadastro de CPF não está configurado nesta instalação (CPF_ENCRYPTION_KEY).",
      );
    }
    throw err;
  }
}

/** Lê e decifra o CPF do contato. `null` se não houver ou se a chave não decifrar. */
async function lerCpfDecifrado(supabase: SB, orgId: string, contactId: string): Promise<string | null> {
  const { data } = await supabase
    .from("contacts")
    .select("cpf_encrypted")
    .eq("id", contactId)
    .eq("organization_id", orgId)
    .maybeSingle();
  const cifrado = (data as { cpf_encrypted?: unknown } | null)?.cpf_encrypted;
  if (!cifrado) return null;
  try {
    return decifrarCpf(cifrado);
  } catch {
    return null;
  }
}

interface CursorPayload {
  last_activity_at: string | null;
  created_at: string;
  id: string;
}

function encodeCursor(p: CursorPayload): string {
  return Buffer.from(JSON.stringify(p), "utf8").toString("base64url");
}
function decodeCursor(raw: string): CursorPayload | null {
  try {
    const json = Buffer.from(raw, "base64url").toString("utf8");
    const parsed = JSON.parse(json) as CursorPayload;
    if (typeof parsed.id !== "string" || typeof parsed.created_at !== "string") return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Quem já ocupa o telefone/e-mail que colidiu — pra quem chama poder OFERECER
 * o contato existente em vez de só recusar. Achado ao vivo (RevitaFio
 * Mossoró): criar lead manual pra um número que já é contato (o caso comum
 * numa base que veio do WhatsApp) parava aqui sem nenhum jeito de continuar —
 * a tela sabia dizer "já existe", nunca "é este aqui, quer usar?". Best-effort
 * de propósito: se esta consulta falhar, a resposta ainda tem o código/mensagem
 * de sempre, só sem o atalho.
 */
async function existingContactDetails(
  supabase: SB,
  organizationId: string,
  column: "phone_number" | "email",
  value: string | null | undefined,
): Promise<{ existing_contact_id: string; existing_contact_name: string | null } | undefined> {
  if (!value) return undefined;
  const { data } = await supabase
    .from("contacts")
    .select("id, name, display_name")
    .eq("organization_id", organizationId)
    .eq(column, value)
    .is("is_merged_into", null)
    .maybeSingle();
  if (!data) return undefined;
  return {
    existing_contact_id: data.id as string,
    existing_contact_name: (data.display_name as string | null) ?? (data.name as string | null),
  };
}

function actorAuditPayload(actor: Actor): {
  actorUserId: string | null;
  metadataActor: Record<string, unknown>;
} {
  if (actor.type === "user") {
    return { actorUserId: actor.id, metadataActor: { actor_type: "user" } };
  }
  return {
    actorUserId: null,
    metadataActor: {
      actor_type: actor.type,
      actor_id: actor.id,
      ...(actor.type === "ai_agent" && actor.api_token_id
        ? { actor_api_token_id: actor.api_token_id }
        : {}),
    },
  };
}

// ---------------------------------------------------------------------------
// list
// ---------------------------------------------------------------------------

export interface ListContactsResult {
  contacts: Contact[];
  cursor: string | null;
  has_more: boolean;
}

export async function listContactsHandler(
  supabase: SB,
  ctx: HandlerCtx,
  q: ContactListQuery,
): Promise<ListContactsResult> {
  let query = supabase
    .from("contacts")
    .select(SELECT_COLS)
    .eq("organization_id", ctx.organization_id)
    .order("last_activity_at", { ascending: false, nullsFirst: false })
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(q.limit + 1);

  if (q.search) {
    // ⚠️ `%` e `_` são curingas do LIKE, e `,`/`(`/`)` são delimitadores do DSL
    // do `.or()` — um nome com vírgula ("Silva, Maria") injetaria uma condição
    // extra na string do filtro. Mesmo escape de conversations/_handler.ts.
    const s = q.search.trim().replace(/[%_]/g, (m) => `\\${m}`).replace(/[,()]/g, " ");
    const digits = q.search.replace(/\D/g, "");
    const orParts = [
      `name.ilike.%${s}%`,
      // ⚠️ `display_name` ESTAVA DE FORA, e é a coluna que a tela MOSTRA.
      //
      // Contato que entra pelo WhatsApp nasce só com `display_name` (o pushName);
      // `name` fica nulo até alguém editar à mão. `resolveContactName` e o resto
      // da UI preferem `display_name` — então a busca ignorava exatamente o nome
      // que o usuário vê e digita. Medido nesta instalação: 15 de 33 contatos
      // têm `display_name` e nenhum `name`.
      //
      // Achado por um turno de agente REAL (IA 360 · wave 2): pedido para marcar
      // um retorno para "Cliente Retorno E2E", o modelo chamou esta busca, levou
      // zero resultados para um contato que EXISTE, e desistiu — a demanda
      // morreria por uma coluna faltando no OR.
      `display_name.ilike.%${s}%`,
      `email.ilike.%${s}%`,
      `phone_number.ilike.%${s}%`,
    ];
    if (digits.length === 11 && cpfCifragemDisponivel()) {
      orParts.push(`cpf_hash.eq.${hashCpf(digits)}`);
    }
    query = query.or(orParts.join(","));
  }
  if (q.tag) query = query.contains("tags", [q.tag]);
  if (q.source) query = query.eq("source", q.source);

  if (q.cursor) {
    const c = decodeCursor(q.cursor);
    if (!c) {
      throw new ApiError(400, "invalid_cursor", undefined, ctx.requestId, "Cursor inválido.");
    }
    query = query.or(
      `created_at.lt.${c.created_at},and(created_at.eq.${c.created_at},id.lt.${c.id})`,
    );
  }

  const { data, error } = await query;
  if (error) {
    throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
  }

  const rows = (data ?? []) as Contact[];
  const hasMore = rows.length > q.limit;
  const page = hasMore ? rows.slice(0, q.limit) : rows;
  const last = page[page.length - 1];
  const nextCursor =
    hasMore && last
      ? encodeCursor({
          last_activity_at: last.last_activity_at,
          created_at: last.created_at,
          id: last.id,
        })
      : null;

  return { contacts: page, cursor: nextCursor, has_more: hasMore };
}

// ---------------------------------------------------------------------------
// get
// ---------------------------------------------------------------------------

export interface GetContactInput {
  contactId: string;
  decryptPurpose?: string | null;
}

export interface GetContactResult extends Contact {
  cpf_available: boolean;
  cpf_decrypted: string | null;
  cpf_decrypt_denied?: boolean;
}

export async function getContactHandler(
  supabase: SB,
  ctx: HandlerCtx,
  input: GetContactInput,
): Promise<GetContactResult> {
  const { data, error } = await supabase
    .from("contacts")
    .select(SELECT_COLS)
    .eq("id", input.contactId)
    .eq("organization_id", ctx.organization_id)
    .maybeSingle();

  if (error) {
    throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
  }
  if (!data) {
    throw new ApiError(404, "not_found", undefined, ctx.requestId, "Contato não encontrado.");
  }
  const contact = data as Contact;

  let cpfDecrypted: string | null = null;
  let cpfDecryptDenied = false;

  if (input.decryptPurpose && contact.cpf_hash && ctx.actor.type === "user") {
    const { data: membership } = await supabase
      .from("user_organizations")
      .select("role")
      .eq("user_id", ctx.actor.id)
      .eq("organization_id", contact.organization_id)
      .is("revoked_at", null)
      .maybeSingle();

    const role = membership?.role as string | undefined;
    const rank = role ? (ROLE_RANK[role] ?? 0) : 0;
    if (rank < ROLE_RANK.manager!) {
      cpfDecryptDenied = true;
    } else {
      cpfDecrypted = await lerCpfDecifrado(supabase, ctx.organization_id, input.contactId);
      const a = actorAuditPayload(ctx.actor);
      await audit({
        action: "contact.updated",
        actorUserId: a.actorUserId,
        organizationId: contact.organization_id,
        resourceType: "contact",
        resourceId: contact.id,
        requestId: ctx.requestId,
        metadata: {
          ...a.metadataActor,
          decrypt_purpose: input.decryptPurpose,
          success: !!cpfDecrypted,
        },
      });
    }
  }

  return {
    ...contact,
    cpf_available: !!contact.cpf_hash,
    cpf_decrypted: cpfDecrypted,
    cpf_decrypt_denied: cpfDecryptDenied || undefined,
  };
}

// ---------------------------------------------------------------------------
// create
// ---------------------------------------------------------------------------

export interface CreateContactResult {
  contact: Contact;
  action: "created";
}

export async function createContactHandler(
  supabase: SB,
  ctx: HandlerCtx,
  input: ContactCreate,
): Promise<CreateContactResult> {
  const a = actorAuditPayload(ctx.actor);
  const insertRow: Record<string, unknown> = {
    organization_id: ctx.organization_id,
    created_by_user_id: ctx.actor.type === "user" ? ctx.actor.id : null,
    name: input.name ?? null,
    display_name: input.display_name ?? null,
    email: input.email ?? null,
    phone_number: input.phone_number ?? null,
    birthdate: input.birthdate ?? null,
    tags: input.tags ?? [],
    source: input.source,
    source_metadata: input.source_metadata ?? {},
    consent: input.consent ?? {},
  };

  if (input.cpf) {
    Object.assign(insertRow, colunasDoCpf(input.cpf, ctx.requestId));
  }

  // O índice único só pega o telefone EXATO. O mesmo celular com/sem o nono
  // dígito é a mesma pessoa (migration 0236) — recusar com o contato existente,
  // igual ao 23505 abaixo, em vez de criar o gêmeo.
  const gemeo = await acharContatoPorTelefone(supabase, ctx.organization_id, input.phone_number);
  if (gemeo) {
    throw new ApiError(
      409,
      "contact_duplicate_phone",
      { existing_contact_id: gemeo.id, existing_contact_name: gemeo.display_name ?? gemeo.name },
      ctx.requestId,
      "Já existe um contato com este telefone nesta organização.",
    );
  }

  const { data: created, error: insErr } = await supabase
    .from("contacts")
    .insert(insertRow)
    .select(SELECT_COLS)
    .single();

  if (insErr) {
    // 23505 = já existe contato com este telefone/e-mail na org
    // (`uniq_contacts_org_phone`/`uniq_contacts_org_email`). Achado ao vivo:
    // sem este tratamento, o erro cru do Postgres ("duplicate key value
    // violates unique constraint...") ia direto pro toast do usuário — o
    // `internal_error` genérico é desenhado pra deixar passar mensagem real
    // do servidor (ver `ApiErrorToast.tsx`), então isto não é bug de exibição,
    // é a rota nunca ter reconhecido o caso como coisa esperada.
    if (insErr.code === "23505") {
      if (insErr.message.includes("uniq_contacts_org_phone")) {
        throw new ApiError(
          409,
          "contact_duplicate_phone",
          await existingContactDetails(supabase, ctx.organization_id, "phone_number", input.phone_number),
          ctx.requestId,
          "Já existe um contato com este telefone nesta organização.",
        );
      }
      if (insErr.message.includes("uniq_contacts_org_email")) {
        throw new ApiError(
          409,
          "contact_duplicate_email",
          await existingContactDetails(supabase, ctx.organization_id, "email", input.email),
          ctx.requestId,
          "Já existe um contato com este e-mail nesta organização.",
        );
      }
    }
    throw new ApiError(500, "internal_error", undefined, ctx.requestId, insErr.message);
  }

  const contact = created as Contact;

  await supabase
    .rpc("emit_event", {
      p_event_type: "contact.created",
      p_entity_kind: "contact",
      p_entity_id: contact.id,
      p_payload: {
        source: contact.source,
        has_email: !!contact.email,
        has_phone: !!contact.phone_number,
        has_cpf: !!contact.cpf_hash,
      },
      p_metadata: { request_id: ctx.requestId, ...a.metadataActor },
      p_organization_id: contact.organization_id,
    })
    .then(({ error }) => {
      if (error) console.error("[contacts.create] emit_event failed", error.message);
    });

  await audit({
    action: "contact.created",
    actorUserId: a.actorUserId,
    organizationId: contact.organization_id,
    resourceType: "contact",
    resourceId: contact.id,
    requestId: ctx.requestId,
    metadata: { ...a.metadataActor, source: contact.source },
  });

  return { contact, action: "created" };
}

// ---------------------------------------------------------------------------
// patch
// ---------------------------------------------------------------------------

export async function patchContactHandler(
  supabase: SB,
  ctx: HandlerCtx,
  contactId: string,
  input: ContactPatch,
): Promise<Contact> {
  const { data: existing, error: selErr } = await supabase
    .from("contacts")
    // ⚠️ Os campos sensíveis entram aqui para existir o **`from`** da regra L-06
    // ("audit com who/what/which/when/**from/to**", exceção: "Nenhuma"). Antes
    // este select pedia só `id, organization_id, is_anonymized, tags`, e o audit
    // gravava apenas os NOMES dos campos alterados — quem quisesse saber qual
    // e-mail foi substituído não tinha onde olhar. `consent` vem junto porque o
    // patch dele passou a ser MERGE (ver abaixo), e merge precisa do estado
    // anterior.
    .select("id, organization_id, is_anonymized, tags, email, phone_number, name, display_name, consent")
    .eq("id", contactId)
    .maybeSingle();

  if (selErr) {
    throw new ApiError(500, "internal_error", undefined, ctx.requestId, selErr.message);
  }
  if (!existing) {
    throw new ApiError(404, "not_found", undefined, ctx.requestId, "Contato não encontrado.");
  }
  if (existing.is_anonymized) {
    throw new ApiError(
      403,
      "lgpd_anonymization_irreversible",
      undefined,
      ctx.requestId,
      "Contato anonimizado — edição bloqueada (LGPD).",
    );
  }

  const patch: Record<string, unknown> = {};
  if (input.name !== undefined) patch.name = input.name;
  if (input.display_name !== undefined) patch.display_name = input.display_name;
  // `email_normalized` NÃO entra no patch — é `GENERATED ALWAYS AS
  // (lower(trim(email))) STORED` (baseline.sql:1349), e o Postgres RECUSA
  // qualquer atribuição a coluna gerada (SQLSTATE 428C9), abortando o UPDATE
  // inteiro. Efeito medido: salvar o email de um contato pela tela devolvia 500,
  // e junto morriam todos os outros campos do mesmo PATCH.
  //
  // O banco deriva a coluna sozinho — era só não escrever nela.
  if (input.email !== undefined) patch.email = input.email;
  if (input.phone_number !== undefined) {
    // Trocar o telefone para o de OUTRA pessoa já cadastrada (em qualquer forma
    // do nono dígito) criaria o gêmeo pela porta da edição.
    if (input.phone_number) {
      const gemeo = await acharContatoPorTelefone(supabase, ctx.organization_id, input.phone_number, contactId);
      if (gemeo) {
        throw new ApiError(
          409,
          "contact_duplicate_phone",
          { existing_contact_id: gemeo.id, existing_contact_name: gemeo.display_name ?? gemeo.name },
          ctx.requestId,
          "Já existe um contato com este telefone nesta organização.",
        );
      }
    }
    patch.phone_number = input.phone_number;
  }
  if (input.birthdate !== undefined) patch.birthdate = input.birthdate;
  if (input.tags !== undefined) patch.tags = input.tags;
  if (input.source !== undefined) patch.source = input.source;
  if (input.source_metadata !== undefined) patch.source_metadata = input.source_metadata;
  if (input.consent !== undefined) {
    // MERGE por finalidade, nunca substituição.
    //
    // `contacts.consent` é um mapa de finalidades — a regra L-05 nomeia
    // `marketing`, `transactional` e `profiling`. Atribuir o objeto inteiro
    // (o que esta linha fazia) significa que gravar UMA finalidade APAGA as
    // outras duas: registrar o consentimento transacional de alguém apagaria em
    // silêncio o consentimento de marketing que essa pessoa tinha dado.
    //
    // Perda de consentimento não é bug barulhento — é a base legal de um envio
    // futuro sumindo sem ninguém ver.
    const anterior = ((existing as { consent?: Record<string, unknown> }).consent ?? {}) as Record<
      string,
      unknown
    >;
    patch.consent = { ...anterior, ...input.consent };
  }
  if (input.cpf !== undefined) {
    Object.assign(patch, colunasDoCpf(input.cpf, ctx.requestId));
  }

  if (Object.keys(patch).length === 0) {
    throw new ApiError(
      400,
      "invalid_request",
      undefined,
      ctx.requestId,
      "Nenhum campo para atualizar.",
    );
  }

  patch.updated_at = new Date().toISOString();

  const { data: updated, error: updErr } = await supabase
    .from("contacts")
    .update(patch)
    .eq("id", contactId)
    .select(SELECT_COLS)
    .maybeSingle();

  if (updErr) {
    throw new ApiError(500, "internal_error", undefined, ctx.requestId, updErr.message);
  }
  if (!updated) {
    throw new ApiError(
      404,
      "not_found",
      undefined,
      ctx.requestId,
      "Contato não encontrado após update.",
    );
  }

  const contact = updated as Contact;
  const a = actorAuditPayload(ctx.actor);
  const fields = Object.keys(patch).filter((k) => k !== "updated_at");

  /**
   * O par ANTES/DEPOIS dos campos que a L-06 nomeia.
   *
   * Grafia `old_`/`new_` seguindo o precedente de `team.role_changed`
   * (app/api/v1/team/[user_id]/_shared.ts:93-94), que tem teste-guarda. O repo
   * tem mais de uma grafia para este conceito; escolher a que já é vigiada evita
   * criar a quinta.
   *
   * Só os campos SENSÍVEIS e só quando mudaram: o audit é lido por humano e
   * despejar o objeto inteiro afogaria o que importa. `consent` entra como
   * lista de finalidades tocadas, não como jsonb cru — o valor é um mapa e o
   * que se audita é qual finalidade mudou.
   */
  const antes = existing as Record<string, unknown>;
  const sensiveis: Record<string, unknown> = {};
  for (const campo of ["email", "phone_number", "name", "display_name"]) {
    if (patch[campo] !== undefined && patch[campo] !== antes[campo]) {
      sensiveis[`old_${campo}`] = antes[campo] ?? null;
      sensiveis[`new_${campo}`] = patch[campo] ?? null;
    }
  }
  if (input.consent !== undefined) {
    sensiveis.consent_scopes = Object.keys(input.consent);
  }

  await supabase
    .rpc("emit_event", {
      p_event_type: "contact.updated",
      p_entity_kind: "contact",
      p_entity_id: contact.id,
      p_payload: { fields },
      p_metadata: { request_id: ctx.requestId, ...a.metadataActor },
      p_organization_id: contact.organization_id,
    })
    .then(({ error }) => {
      if (error) console.error("[contacts.patch] emit_event failed", error.message);
    });

  if (input.tags !== undefined) {
    const prevTags: string[] = (existing as { tags?: string[] }).tags ?? [];
    const addedTags = input.tags.filter((t) => !prevTags.includes(t));
    if (addedTags.length) {
      await supabase
        .rpc("emit_event", {
          p_event_type: "contact.tag_added",
          p_entity_kind: "contact",
          p_entity_id: contact.id,
          p_payload: { added_tags: addedTags, tags: input.tags },
          p_metadata: { request_id: ctx.requestId, ...a.metadataActor },
          p_organization_id: contact.organization_id,
        })
        .then(({ error }) => {
          if (error) console.error("[contacts.patch] emit_event failed", error.message);
        });
    }
  }

  await audit({
    action: "contact.updated",
    actorUserId: a.actorUserId,
    organizationId: contact.organization_id,
    resourceType: "contact",
    resourceId: contact.id,
    requestId: ctx.requestId,
    metadata: { ...a.metadataActor, fields, ...sensiveis },
  });

  return contact;
}

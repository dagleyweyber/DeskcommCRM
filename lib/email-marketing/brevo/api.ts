/**
 * Cliente HTTP da API v3 da Brevo — só o que a integração usa.
 *
 * Fonte de cada endereço (lida em 2026-12-25, developers.brevo.com):
 *   GET    /v3/account                         reference/getaccount
 *   GET    /v3/contacts/lists?limit&offset     reference/getlists-1
 *   GET    /v3/contacts/attributes             reference/get-attributes
 *   GET    /v3/contacts?modifiedSince&limit≤1000&offset&sort   reference/getcontacts-1
 *   POST   /v3/webhooks {url, events, type, auth}              reference/createwebhook
 *   DELETE /v3/webhooks/{id}                   reference/delete-webhook
 * Chave no cabeçalho `api-key`. A documentação NÃO diz o código de chave inválida:
 * 401/403, ou corpo com `code: "unauthorized"`, viram `ChaveBrevoInvalida`.
 */
import { z } from "zod";

const BASE = "https://api.brevo.com/v3";

/** Chave recusada — a tela pede outra. */
export class ChaveBrevoInvalida extends Error {
  constructor() {
    super("A Brevo recusou a chave de API.");
  }
}

export class FalhaNaBrevo extends Error {}

/** Eventos de marketing que o CRM assina (nomes da assinatura, em camelCase). */
export const EVENTOS_DO_WEBHOOK = ["listAddition", "contactUpdated", "unsubscribed", "hardBounce", "spam"] as const;

const id = z.union([z.number(), z.string()]).transform((v) => Number(v));

export const contaSchema = z
  .object({ email: z.string().nullish(), companyName: z.string().nullish(), organization_id: z.string().nullish() })
  .passthrough();
export type ContaBrevo = z.infer<typeof contaSchema>;

const listaSchema = z.object({ id, name: z.string(), uniqueSubscribers: z.number().nullish() }).passthrough();
const listasSchema = z.object({ lists: z.array(listaSchema).nullish(), count: z.number().nullish() });
export interface ListaBrevo {
  id: number;
  nome: string;
  inscritos: number | null;
}

const atributosSchema = z.object({
  attributes: z.array(z.object({ name: z.string(), category: z.string().nullish(), type: z.string().nullish() }).passthrough()).nullish(),
});
export interface AtributoBrevo {
  nome: string;
  categoria: string | null;
  tipo: string | null;
}

export const contatoSchema = z
  .object({
    id,
    email: z.string().nullish(),
    emailBlacklisted: z.boolean().nullish(),
    createdAt: z.string().nullish(),
    modifiedAt: z.string().nullish(),
    listIds: z.array(id).nullish(),
    attributes: z.record(z.string(), z.unknown()).nullish(),
  })
  .passthrough();
export type ContatoBrevo = z.infer<typeof contatoSchema>;
const contatosSchema = z.object({ contacts: z.array(z.unknown()).nullish(), count: z.number().nullish() });

export interface ClienteBrevo {
  conta(): Promise<ContaBrevo>;
  listas(): Promise<ListaBrevo[]>;
  atributos(): Promise<AtributoBrevo[]>;
  /** Uma página de contatos alterados desde `desde` (mais antigo primeiro). */
  contatosAlterados(args: { desde: string | null; offset: number; limite: number }): Promise<ContatoBrevo[]>;
  criarWebhook(args: { url: string; token: string }): Promise<string>;
  apagarWebhook(webhookId: string): Promise<void>;
}

export function criarClienteBrevo(opts: { chave: string; timeoutMs?: number; fetchImpl?: typeof fetch }): ClienteBrevo {
  const f = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 15_000;

  async function chamar(metodo: "GET" | "POST" | "DELETE", caminho: string, corpo?: unknown): Promise<unknown> {
    let resp: Response;
    try {
      resp = await f(`${BASE}${caminho}`, {
        method: metodo,
        headers: {
          "api-key": opts.chave,
          Accept: "application/json",
          ...(corpo === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: corpo === undefined ? undefined : JSON.stringify(corpo),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw new FalhaNaBrevo(err instanceof Error && err.name === "TimeoutError" ? "a Brevo demorou a responder" : "sem conexão com a Brevo");
    }
    const texto = await resp.text();
    let json: unknown = null;
    if (texto) {
      try {
        json = JSON.parse(texto);
      } catch {
        json = null;
      }
    }
    const codigo = (json as { code?: unknown } | null)?.code;
    if (resp.status === 401 || resp.status === 403 || codigo === "unauthorized") throw new ChaveBrevoInvalida();
    if (resp.status === 429) throw new FalhaNaBrevo("limite de consultas da Brevo atingido; o CRM tenta de novo");
    if (!resp.ok) {
      const msg = (json as { message?: unknown } | null)?.message;
      throw new FalhaNaBrevo(`a Brevo respondeu ${resp.status}${typeof msg === "string" ? `: ${msg.slice(0, 200)}` : ""}`);
    }
    return json;
  }

  return {
    async conta() {
      const r = contaSchema.safeParse(await chamar("GET", "/account"));
      if (!r.success) throw new FalhaNaBrevo("resposta da Brevo fora do formato (conta)");
      return r.data;
    },
    async listas() {
      const todas: ListaBrevo[] = [];
      for (let offset = 0; offset < 5_000; offset += 50) {
        const r = listasSchema.safeParse(await chamar("GET", `/contacts/lists?limit=50&offset=${offset}&sort=asc`));
        const pagina = (r.success ? r.data.lists : null) ?? [];
        for (const l of pagina) todas.push({ id: l.id, nome: l.name, inscritos: l.uniqueSubscribers ?? null });
        if (pagina.length < 50) break;
      }
      return todas;
    },
    async atributos() {
      const r = atributosSchema.safeParse(await chamar("GET", "/contacts/attributes"));
      return ((r.success ? r.data.attributes : null) ?? []).map((a) => ({
        nome: a.name,
        categoria: a.category ?? null,
        tipo: a.type ?? null,
      }));
    },
    async contatosAlterados({ desde, offset, limite }) {
      const q = new URLSearchParams({ limit: String(limite), offset: String(offset), sort: "asc" });
      if (desde) q.set("modifiedSince", desde);
      const r = contatosSchema.safeParse(await chamar("GET", `/contacts?${q.toString()}`));
      if (!r.success) throw new FalhaNaBrevo("resposta da Brevo fora do formato (contatos)");
      return (r.data.contacts ?? [])
        .map((c) => contatoSchema.safeParse(c))
        .filter((c) => c.success)
        .map((c) => c.data!);
    },
    async criarWebhook({ url, token }) {
      const corpo = await chamar("POST", "/webhooks", {
        url,
        description: "DeskcommCRM — leads e descadastros",
        events: [...EVENTOS_DO_WEBHOOK],
        type: "marketing",
        auth: { type: "bearer", token },
      });
      const novo = (corpo as { id?: unknown } | null)?.id;
      if (novo === undefined || novo === null) throw new FalhaNaBrevo("a Brevo não devolveu o número do aviso");
      return String(novo);
    },
    async apagarWebhook(webhookId) {
      await chamar("DELETE", `/webhooks/${encodeURIComponent(webhookId)}`);
    },
  };
}

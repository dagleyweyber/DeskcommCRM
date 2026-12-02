/**
 * Minimal WAHA REST client used during onboarding (and elsewhere). Returns
 * `null` from `getWahaClient()` when env is not configured so callers can
 * gracefully render a "Docker is not up" banner instead of crashing.
 *
 * WAHA Plus auth: `X-Api-Key` header. The current devlikeapro/waha-plus
 * image expects the SHA512 HEX HASH directly in the header (matches what's
 * stored in container env). Plaintext-then-hash is NOT used in this version.
 * So WAHA_API_KEY in .env.local IS the hex hash.
 */
import { classificarFalhaDeAlcance, explicarFalhaDeAlcance } from "@/lib/net/alcance";

/**
 * Nenhuma chamada deste cliente tinha timeout — achado revisando capacidade
 * antes de escalar pra mais clínicas: um WAHA travado (ou uma chamada presa
 * esperando o WhatsApp) ocupava uma das vagas de concorrência do worker
 * (`QUEUE_MAX_CONCURRENCY`) INDEFINIDAMENTE, já que nada aqui jamais desistia
 * sozinho. 15s é generoso pro tráfego normal (rede interna do compose, não
 * internet) e ainda limita o estrago de uma chamada presa — mesmo padrão já
 * usado em `lib/automation/actions/call-webhook.ts`.
 */
const WAHA_TIMEOUT_MS = 15_000;
/** Leitura de uma página da agenda/chats: a resposta carrega milhares de itens, 15s é pouco. */
const WAHA_LEITURA_EM_LOTE_TIMEOUT_MS = 45_000;
/**
 * Logout e exclusão de sessão: 15s é pouco. Medido em produção (2026-12-02, WAHA
 * 2026.11.1): o `logout` de um número de 1.331 conversas levou ~45s — o WAHA
 * enfileira a operação por sessão e a fila só andava quando a sessão terminava
 * de parar. Com 15s a chamada era abortada no meio, o CRM devolvia erro, mas o
 * WhatsApp já tinha sido desconectado: número deslogado e canal ainda na lista.
 * Quem chama (excluir/reconectar canal) é uma ação do operador, que espera uma
 * tela — não um worker com vaga de concorrência a proteger.
 */
export const WAHA_SESSAO_LENTA_TIMEOUT_MS = 60_000;

/**
 * Configuração com que TODA sessão nasce.
 *
 * Sem `store`, o WAHA não guarda a agenda nem a lista de conversas — só repassa
 * as mensagens que chegam —, e `/contacts/all` e `/chats/overview` respondem 400
 * (medido em produção: as 12 sessões existentes foram criadas com `config: {}`).
 * `fullSync` pede ao WhatsApp o histórico e a agenda COMPLETOS, e isso só
 * acontece no PAREAMENTO: ligar depois não recupera o passado, só passa a
 * guardar o que chegar dali em diante.
 *
 * O armazenamento fica no WAHA, não no CRM. O CRM lê sob demanda e descarta.
 */
export const CONFIG_DE_SESSAO = {
  noweb: { store: { enabled: true, fullSync: true } },
} as const;

/** O WAHA recusou a leitura porque a sessão foi criada sem o armazenamento ligado. */
export class WahaStoreDesligadoError extends Error {
  constructor() {
    super("waha_store_disabled");
    this.name = "WahaStoreDesligadoError";
  }
}

/** Contato como o WAHA o devolve (campos que o CRM usa; o resto é ignorado). */
export interface WahaContatoCru {
  id?: string;
  name?: string | null;
  pushname?: string | null;
  isMyContact?: boolean | null;
  isGroup?: boolean | null;
}

/** Item de `/chats/overview`. */
export interface WahaChatCru {
  id?: string;
  name?: string | null;
}

export interface OpcoesDeInicio {
  /**
   * Sessão que JÁ existe: reaplica a configuração antes de iniciar. Sem isto o
   * `create` devolve 422 e a configuração nova é ignorada em silêncio — que é
   * exatamente o que impediria o armazenamento de ligar num número reconectado.
   */
  reaplicarConfig?: boolean;
}

export class WahaClient {
  constructor(
    private readonly baseUrl: string,
    private readonly apiKey: string,
  ) {}

  /**
   * Idempotent: ensures session exists, then starts it.
   * WAHA Plus split the API:
   *   POST /api/sessions               → create (422 if exists)
   *   PUT  /api/sessions/{name}        → update config (só com `reaplicarConfig`)
   *   POST /api/sessions/{name}/start  → start (422 if already starting/working)
   */
  async startSession(
    name: string,
    opcoes: OpcoesDeInicio = {},
  ): Promise<{ qr?: string; status: string }> {
    // 1) Create session (ignore 422/409 = already exists)
    const createRes = await fetch(`${this.baseUrl}/api/sessions`, {
      method: "POST",
      headers: { "X-Api-Key": this.apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({ name, config: CONFIG_DE_SESSAO }),
      signal: AbortSignal.timeout(WAHA_TIMEOUT_MS),
    });
    if (!createRes.ok && createRes.status !== 422 && createRes.status !== 409) {
      const body = await createRes.text().catch(() => "");
      throw new Error(`waha_create_${createRes.status}: ${body.slice(0, 200)}`);
    }

    if (opcoes.reaplicarConfig && (createRes.status === 422 || createRes.status === 409)) {
      const updateRes = await fetch(`${this.baseUrl}/api/sessions/${encodeURIComponent(name)}`, {
        method: "PUT",
        headers: { "X-Api-Key": this.apiKey, "Content-Type": "application/json" },
        body: JSON.stringify({ name, config: CONFIG_DE_SESSAO }),
        signal: AbortSignal.timeout(WAHA_TIMEOUT_MS),
      });
      if (!updateRes.ok) {
        const body = await updateRes.text().catch(() => "");
        throw new Error(`waha_update_${updateRes.status}: ${body.slice(0, 200)}`);
      }
    }

    // 2) Start session
    const startRes = await fetch(
      `${this.baseUrl}/api/sessions/${encodeURIComponent(name)}/start`,
      {
        method: "POST",
        headers: { "X-Api-Key": this.apiKey, "Content-Type": "application/json" },
        body: JSON.stringify({}),
        signal: AbortSignal.timeout(WAHA_TIMEOUT_MS),
      },
    );
    if (!startRes.ok && startRes.status !== 422 && startRes.status !== 409) {
      const body = await startRes.text().catch(() => "");
      throw new Error(`waha_start_${startRes.status}: ${body.slice(0, 200)}`);
    }
    if (startRes.status === 422 || startRes.status === 409) {
      // Already started — fetch and return current state
      return this.getSessionQr(name);
    }
    return (await startRes.json()) as { qr?: string; status: string };
  }

  /**
   * Stop a session. Idempotent: 404 (unknown) / 422 / 409 (already stopped)
   * are treated as success so callers can compose reconnect = stop + start.
   */
  async stopSession(name: string): Promise<void> {
    const res = await fetch(
      `${this.baseUrl}/api/sessions/${encodeURIComponent(name)}/stop`,
      {
        method: "POST",
        headers: { "X-Api-Key": this.apiKey, "Content-Type": "application/json" },
        body: JSON.stringify({}),
        signal: AbortSignal.timeout(WAHA_TIMEOUT_MS),
      },
    );
    if (!res.ok && ![404, 422, 409].includes(res.status)) {
      const body = await res.text().catch(() => "");
      throw new Error(`waha_stop_${res.status}: ${body.slice(0, 200)}`);
    }
  }

  /**
   * Logout: descarta as CREDENCIAIS pareadas da sessão (o conteúdo de
   * `/app/.sessions`), mantendo a sessão registrada no WAHA.
   *
   * É o passo que falta para reconectar um número desvinculado pelo celular:
   * `stop + start` sozinho reaproveita as credenciais em disco; se o WhatsApp já
   * as revogou, o engine tenta reconectar com credencial morta e cai direto em
   * FAILED — sem NUNCA passar por SCAN_QR_CODE, então a UI fica esperando um QR
   * que nunca vem. Com logout antes do start, o pareamento recomeça do zero.
   *
   * Idempotente: 404 (sessão desconhecida) / 422 / 409 (já deslogada) contam
   * como sucesso — quem chama quer o efeito, não a transição.
   */
  async logoutSession(name: string, opcoes: { timeoutMs?: number } = {}): Promise<void> {
    const res = await fetch(
      `${this.baseUrl}/api/sessions/${encodeURIComponent(name)}/logout`,
      {
        method: "POST",
        headers: { "X-Api-Key": this.apiKey, "Content-Type": "application/json" },
        body: JSON.stringify({}),
        signal: AbortSignal.timeout(opcoes.timeoutMs ?? WAHA_TIMEOUT_MS),
      },
    );
    if (!res.ok && ![404, 422, 409].includes(res.status)) {
      const body = await res.text().catch(() => "");
      throw new Error(`waha_logout_${res.status}: ${body.slice(0, 200)}`);
    }
  }

  /**
   * Remove a sessão do WAHA por completo (registro + credenciais em disco).
   * Idempotente pelo mesmo motivo do logout: 404 = já não existe = sucesso.
   */
  async deleteSession(name: string, opcoes: { timeoutMs?: number } = {}): Promise<void> {
    const res = await fetch(
      `${this.baseUrl}/api/sessions/${encodeURIComponent(name)}`,
      {
        method: "DELETE",
        headers: { "X-Api-Key": this.apiKey, "Content-Type": "application/json" },
        signal: AbortSignal.timeout(opcoes.timeoutMs ?? WAHA_TIMEOUT_MS),
      },
    );
    if (!res.ok && ![404, 422, 409].includes(res.status)) {
      const body = await res.text().catch(() => "");
      throw new Error(`waha_delete_${res.status}: ${body.slice(0, 200)}`);
    }
  }

  async getSessionQr(name: string): Promise<{ qr?: string; status: string }> {
    const res = await fetch(`${this.baseUrl}/api/sessions/${encodeURIComponent(name)}`, {
      headers: { "X-Api-Key": this.apiKey },
      signal: AbortSignal.timeout(WAHA_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`waha_${res.status}`);
    return (await res.json()) as { qr?: string; status: string };
  }

  /**
   * URL da foto de perfil do contato, ou null.
   *
   * NÃO lança quando falha: contato sem foto, com privacidade fechada ou
   * simplesmente desconhecido é o caso COMUM, não erro. Quem chama é um cron de
   * varredura — transformar isso em exceção encheria o log de ruído sobre o
   * estado normal da maioria dos contatos.
   *
   * A URL vem assinada pelo CDN do WhatsApp e expira (~9 dias, medido em
   * instalação real). Quem chama baixa e persiste; guardar a URL faz a foto
   * sumir sozinha depois.
   */
  async getProfilePictureUrl(session: string, chatId: string): Promise<string | null> {
    try {
      const res = await fetch(
        `${this.baseUrl}/api/contacts/profile-picture` +
          `?session=${encodeURIComponent(session)}&contactId=${encodeURIComponent(chatId)}`,
        { headers: { "X-Api-Key": this.apiKey }, signal: AbortSignal.timeout(WAHA_TIMEOUT_MS) },
      );
      if (!res.ok) return null;
      const body = (await res.json()) as { profilePictureURL?: string | null };
      return body.profilePictureURL ?? null;
    } catch {
      return null;
    }
  }

  /**
   * O telefone por trás de um id opaco (`<lid>@lid`), quando o canal souber.
   *
   * ─── Por que isto não é sempre possível ─────────────────────────────────
   *
   * O WhatsApp passou a identificar quem escreve por um id opaco em vez do
   * número. O canal mantém uma tabela de tradução, mas ela só existe com o
   * STORE habilitado na sessão (`noweb.store.enabled`) — sem isso, todo pedido
   * volta 400 dizendo exatamente isso, medido numa instalação real.
   *
   * E mesmo com o store ligado a tabela é POVOADA POR ATIVIDADE: ela nasce
   * vazia e enche conforme as conversas acontecem. `null` aqui significa "ainda
   * não sei", não "não existe" — quem chama precisa poder tentar de novo depois
   * sem tratar isto como erro.
   */
  async resolvePhoneForLid(session: string, lid: string): Promise<string | null> {
    try {
      const res = await fetch(
        `${this.baseUrl}/api/${encodeURIComponent(session)}/lids/${encodeURIComponent(lid)}`,
        { headers: { "X-Api-Key": this.apiKey }, signal: AbortSignal.timeout(WAHA_TIMEOUT_MS) },
      );
      if (!res.ok) return null;
      const body = (await res.json()) as { pn?: string | null };
      // `595981402525@c.us` → `+595981402525`. O sufixo é endereçamento do
      // canal, não parte do número, e guardá-lo faria a tela mostrar lixo.
      const pn = body.pn;
      if (!pn) return null;
      const digitos = String(pn).split("@")[0]?.replace(/\D/g, "") ?? "";
      return digitos.length >= 8 ? `+${digitos}` : null;
    } catch {
      return null;
    }
  }

  /**
   * O chatId REAL de um telefone, segundo o próprio WhatsApp — não o que dá
   * para montar às cegas com `${dígitos}@c.us`.
   *
   * Existe por causa do nono dígito brasileiro: achado ao vivo (Ads Pro
   * Company) — um envio para o número de 9 dígitos saiu sem erro nenhum,
   * ganhou um id de mensagem do WAHA, e nunca foi confirmado pelo WhatsApp
   * (`ack` preso em 0 para sempre, nenhum webhook `message.ack` chegou)
   * porque a conta real daquele número é indexada pelo formato de 8 dígitos
   * — `check-exists` devolve o `chatId` CANÔNICO, que pode vir diferente do
   * que foi perguntado.
   *
   * NÃO lança quando não existe ou a chamada falha: "este número não tem
   * WhatsApp" é desfecho NORMAL (contato errado, número errado), não erro —
   * quem chama decide o que fazer (tipicamente, cair no formato ingênuo).
   */
  async checkExists(session: string, phoneDigits: string): Promise<string | null> {
    try {
      const res = await fetch(
        `${this.baseUrl}/api/contacts/check-exists` +
          `?session=${encodeURIComponent(session)}&phone=${encodeURIComponent(phoneDigits)}`,
        { headers: { "X-Api-Key": this.apiKey }, signal: AbortSignal.timeout(WAHA_TIMEOUT_MS) },
      );
      if (!res.ok) return null;
      const body = (await res.json()) as { numberExists?: boolean; chatId?: string };
      return body.numberExists && body.chatId ? body.chatId : null;
    } catch {
      return null;
    }
  }

  /**
   * Uma página da agenda que o WAHA guarda para a sessão.
   *
   * Lança `WahaStoreDesligadoError` quando a sessão foi criada sem o
   * armazenamento (400 citando o `store`) — é um estado do número, não uma
   * falha: quem chama explica ao usuário que é preciso reconectar.
   */
  async listContacts(
    session: string,
    pagina: { limit: number; offset: number },
  ): Promise<WahaContatoCru[]> {
    return this.lerEmLote(
      `/api/contacts/all?session=${encodeURIComponent(session)}` +
        `&limit=${pagina.limit}&offset=${pagina.offset}`,
    );
  }

  /** Uma página das conversas que o WAHA conhece (traz também quem NÃO está salvo na agenda). */
  async listChatsOverview(
    session: string,
    pagina: { limit: number; offset: number },
  ): Promise<WahaChatCru[]> {
    return this.lerEmLote(
      `/api/${encodeURIComponent(session)}/chats/overview` +
        `?limit=${pagina.limit}&offset=${pagina.offset}`,
    );
  }

  private async lerEmLote<T>(caminho: string): Promise<T[]> {
    const res = await fetch(`${this.baseUrl}${caminho}`, {
      headers: { "X-Api-Key": this.apiKey },
      signal: AbortSignal.timeout(WAHA_LEITURA_EM_LOTE_TIMEOUT_MS),
    });
    if (!res.ok) {
      const corpo = await res.text().catch(() => "");
      if (res.status === 400 && /store/i.test(corpo)) throw new WahaStoreDesligadoError();
      throw new Error(`waha_${res.status}: ${corpo.slice(0, 200)}`);
    }
    const json: unknown = await res.json();
    return Array.isArray(json) ? (json as T[]) : [];
  }

  async sendMessage(session: string, chatId: string, text: string): Promise<unknown> {
    const res = await fetch(`${this.baseUrl}/api/sendText`, {
      method: "POST",
      headers: {
        "X-Api-Key": this.apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ session, chatId, text }),
      signal: AbortSignal.timeout(WAHA_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`waha_${res.status}`);
    return res.json();
  }

  async sendMedia(
    session: string,
    chatId: string,
    plan: { endpoint: string; payload: Record<string, unknown> },
  ): Promise<unknown> {
    const res = await fetch(`${this.baseUrl}/api/${plan.endpoint}`, {
      method: "POST",
      headers: { "X-Api-Key": this.apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({ session, chatId, ...plan.payload }),
      signal: AbortSignal.timeout(WAHA_TIMEOUT_MS),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`waha_${res.status}: ${body.slice(0, 200)}`);
    }
    return res.json();
  }
}

/**
 * Traduz erros crus do WAHA numa mensagem que aponta ONDE mexer.
 *
 * A versão anterior mandava TODA falha de rede para a mesma frase — "confirme
 * que o container está no ar" —, inclusive `ENOTFOUND`, que significa o oposto:
 * o endereço configurado não existe, então não há container nenhum a conferir.
 * Em produção isso mandou o dono reiniciar durante semanas um container que
 * nunca havia caído. Reiniciar o que está de pé não conserta um endereço errado,
 * e a frase errada é pior que nenhuma: ela encerra a investigação.
 *
 * Aceita o erro CRU, e não só a mensagem, porque o código real (`ENOTFOUND`,
 * `ECONNREFUSED`) vive na cadeia de `cause` — `err.message` sozinho é sempre
 * "fetch failed". Continua aceitando string para os pontos que já achataram o
 * erro; lá a classificação cai no texto e degrada para "indeterminada", que é a
 * verdade disponível.
 */
export function wahaFriendlyError(erro: unknown): string {
  const falha = classificarFalhaDeAlcance(erro);
  if (falha !== "indeterminada") {
    return explicarFalhaDeAlcance(falha, "o WhatsApp (WAHA)");
  }
  const msg = erro instanceof Error ? erro.message : String(erro ?? "unknown");
  return `Falha na comunicação com o WhatsApp (WAHA): ${msg}`;
}

/**
 * Returns a configured client or null. Null means the WAHA Docker isn't up
 * or the env is using the dev placeholder; the UI must render a banner
 * prompting the user to start it.
 */
export function getWahaClient(): WahaClient | null {
  const url = process.env.WAHA_API_BASE_URL;
  const key = process.env.WAHA_API_KEY;
  if (!url || !key || key === "dev_plaintext_change_me") return null;
  return new WahaClient(url, key);
}

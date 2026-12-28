/**
 * Porta neutra para criar modelos de mensagem num número oficial: quem mora fora de `lib/channels/`
 * não importa caminho de provider (`lint:channels`). Cria um por vez e sincroniza o espelho no fim,
 * mesmo quando um deles é recusado — o que já nasceu precisa aparecer na tela.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { getAdapter } from "./index";
import { CHANNEL_PROVIDER_META } from "./capabilities";
import { resolveMetaCreds } from "./meta/credentials";
import { metaSessionEscolhida } from "./meta/session";
import { syncTemplates } from "./meta/template-sync";
import type { ChannelTemplateDraft } from "./types";

export interface ModeloNovo extends ChannelTemplateDraft {
  /** Chamado assim que a plataforma aceita, para o nome não se perder se o próximo falhar. */
  aoCriar: (nome: string) => Promise<void>;
}

export async function criarModelosDoNumero(
  admin: SupabaseClient,
  organizationId: string,
  channelSessionId: string,
  modelos: readonly ModeloNovo[],
): Promise<void> {
  const sessao = await metaSessionEscolhida(organizationId, channelSessionId);
  const adapter = getAdapter(CHANNEL_PROVIDER_META);
  if (!sessao?.wabaId || !sessao.phoneNumberId || !adapter.templates) throw new Error("no_meta_channel");
  const creds = await resolveMetaCreds(admin, sessao.phoneNumberId);
  if (!creds) throw new Error("missing_meta_token");

  try {
    for (const { aoCriar, ...draft } of modelos) {
      await adapter.templates.create({ sessionRef: sessao.phoneNumberId, draft });
      await aoCriar(draft.name);
    }
  } finally {
    await syncTemplates({
      organizationId,
      wabaId: sessao.wabaId,
      channelSessionId: sessao.id,
      token: creds.token,
      graphVersion: creds.graphVersion,
    });
  }
}

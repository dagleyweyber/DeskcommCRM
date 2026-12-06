/**
 * Vencimento e avisos do pacote — a passada do cron (Fase 3c, migration 0239).
 *
 * Por organização com o módulo:
 *   1. EXPIRA o que venceu (`fn_clinica_pacotes_expirar` — livro-razão, R-PAC-08).
 *   2. Se a clínica LIGOU os avisos e escolheu o número, e se é horário
 *      comercial no fuso dela, AVISA quem `fn_clinica_pacotes_para_avisar` manda.
 *
 * Cada aviso é RESERVADO antes de sair (`insert` em `clinica_pacote_avisos`,
 * único por pacote+tipo+referência): duas passadas ao mesmo tempo não mandam a
 * mesma mensagem duas vezes — quem perde a corrida no `insert` não envia. O que
 * não sai fica registrado com o motivo (`pulado`/`falhou`), nunca some calado.
 *
 * Não reenvia o que falhou: mensagem automática repetida a cliente é pior que
 * uma que a equipe vê como "falhou" no detalhe do pacote.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { sendMessageHandler } from "@/app/api/v1/messages/_handler";
import { ensureConversation } from "@/lib/automation/start-conversation";
import { mesmoNumero } from "@/lib/clinica/assinatura";
import { canaisParaEnvio } from "@/lib/clinica/assinatura/server";
import { dadosDaClinica } from "@/lib/clinica/contratos/server";
import { rotuloDoContato } from "@/lib/contacts/rotulo-do-contato";
import { logger } from "@/lib/logger";

import {
  TEMPLATE_PACOTE_SALDO_PARADO,
  TEMPLATE_PACOTE_VENCENDO,
  dentroDoHorarioDeAvisos,
  textoAvisoSaldoParado,
  textoAvisoVencendo,
  variaveisDoModelo,
  type TipoAvisoPacote,
} from "./index";

/** Teto de avisos por clínica por passada (de hora em hora): o resto sai na próxima. */
export const AVISOS_POR_PASSADA = 25;

const ATOR = "clinica-avisos";

interface Candidato {
  pacote_id: string;
  contact_id: string;
  tipo: TipoAvisoPacote;
  referencia: string;
  pacote_nome: string;
  expira_em: string;
  saldo_total: number;
  servicos: string;
}

export interface ResultadoDaPassada {
  expirados: number;
  avisos: { enviados: number; falharam: number; pulados: number };
  /** Por que os avisos não rodaram nesta clínica (desligados, fora do horário…). */
  semAvisos?: string;
}

const dataCurta = (iso: string, fuso: string) =>
  new Intl.DateTimeFormat("pt-BR", { timeZone: fuso, day: "2-digit", month: "2-digit", year: "numeric" }).format(new Date(iso));

export async function passadaDeVencimento(
  admin: SupabaseClient,
  orgId: string,
  agora: Date = new Date(),
): Promise<ResultadoDaPassada> {
  const r: ResultadoDaPassada = { expirados: 0, avisos: { enviados: 0, falharam: 0, pulados: 0 } };

  // 1 · Expirar (sempre — é contabilidade, não mensagem).
  const { data: expirados, error: errExp } = await admin.rpc("fn_clinica_pacotes_expirar" as never, {
    p_org: orgId,
  } as never);
  if (errExp) throw new Error(`expirar: ${errExp.message}`);
  r.expirados = Number(expirados ?? 0);

  // 2 · Avisos: só com a clínica tendo ligado e escolhido o número.
  const { data: cfg, error: errCfg } = await admin
    .from("clinica_configuracoes")
    .select("avisos_cliente_ativos, avisos_canal_id")
    .eq("organization_id", orgId)
    .maybeSingle();
  if (errCfg) throw new Error(`configuracoes: ${errCfg.message}`);
  const config = cfg as { avisos_cliente_ativos: boolean; avisos_canal_id: string | null } | null;
  if (!config?.avisos_cliente_ativos) return { ...r, semAvisos: "desligados" };
  if (!config.avisos_canal_id) return { ...r, semAvisos: "sem_numero" };

  const clinica = await dadosDaClinica(admin, orgId);
  if (!clinica.ok) throw new Error(`clinica: ${clinica.error.message ?? "?"}`);
  if (!dentroDoHorarioDeAvisos(agora, clinica.data.fuso)) return { ...r, semAvisos: "fora_do_horario" };

  const { data: lista, error: errLista } = await admin.rpc("fn_clinica_pacotes_para_avisar" as never, {
    p_org: orgId,
  } as never);
  if (errLista) throw new Error(`para_avisar: ${errLista.message}`);
  const candidatos = ((lista ?? []) as Candidato[]).slice(0, AVISOS_POR_PASSADA);
  if (candidatos.length === 0) return r;

  // O número escolhido, com o estado de cada modelo (aprovado ou não) — pela
  // doutrina de canal: o módulo pergunta a capacidade, não nomeia provider.
  const porTipo = new Map<TipoAvisoPacote, { conectado: boolean; bloqueio: boolean; exige_modelo: boolean; telefone: string | null } | null>();
  for (const [tipo, modelo] of [
    ["vencendo", TEMPLATE_PACOTE_VENCENDO],
    ["saldo_parado", TEMPLATE_PACOTE_SALDO_PARADO],
  ] as const) {
    const canais = await canaisParaEnvio(admin, orgId, modelo);
    if (!canais.ok) throw new Error(`canais: ${canais.error.message ?? "?"}`);
    const c = canais.data.find((x) => x.id === config.avisos_canal_id);
    porTipo.set(tipo, c ? { conectado: c.conectado, bloqueio: Boolean(c.bloqueio), exige_modelo: c.exige_modelo, telefone: c.telefone } : null);
  }

  for (const cand of candidatos) {
    // Reserva: só quem inserir manda. Conflito = outra passada já pegou.
    const { data: reserva, error: errRes } = await admin
      .from("clinica_pacote_avisos")
      .insert({
        organization_id: orgId,
        pacote_id: cand.pacote_id,
        tipo: cand.tipo,
        referencia: cand.referencia,
        status: "enviando",
        canal_id: config.avisos_canal_id,
      })
      .select("id")
      .maybeSingle();
    if (errRes) {
      if (errRes.code === "23505") continue;
      throw new Error(`reservar aviso: ${errRes.message}`);
    }
    const avisoId = (reserva as { id: string }).id;
    const marcar = async (dados: Record<string, unknown>) => {
      const { error } = await admin
        .from("clinica_pacote_avisos")
        .update({ ...dados, updated_at: new Date().toISOString() })
        .eq("organization_id", orgId)
        .eq("id", avisoId);
      if (error) logger.error("[clinica/avisos] não marcou o aviso", { avisoId, erro: error.message });
    };

    const canal = porTipo.get(cand.tipo) ?? null;
    if (!canal) {
      await marcar({ status: "pulado", motivo: "canal_invalido" });
      r.avisos.pulados += 1;
      continue;
    }
    if (!canal.conectado) {
      await marcar({ status: "pulado", motivo: "canal_desconectado" });
      r.avisos.pulados += 1;
      continue;
    }
    if (canal.bloqueio) {
      await marcar({ status: "pulado", motivo: "modelo_nao_aprovado" });
      r.avisos.pulados += 1;
      continue;
    }

    const { data: ct } = await admin
      .from("contacts")
      .select("name, display_name, phone_number")
      .eq("organization_id", orgId)
      .eq("id", cand.contact_id)
      .maybeSingle();
    const contato = ct as { name: string | null; display_name: string | null; phone_number: string | null } | null;
    if (contato?.phone_number && canal.telefone && mesmoNumero(contato.phone_number, canal.telefone)) {
      await marcar({ status: "pulado", motivo: "mesmo_numero" });
      r.avisos.pulados += 1;
      continue;
    }

    const dados = {
      nome: rotuloDoContato(contato),
      pacote: cand.pacote_nome,
      clinica: clinica.data.nome_fantasia,
      vence_em: dataCurta(cand.expira_em, clinica.data.fuso),
      saldo: cand.saldo_total,
      servicos: cand.servicos,
    };
    const corpo = cand.tipo === "vencendo" ? textoAvisoVencendo(dados) : textoAvisoSaldoParado(dados);
    const modelo = cand.tipo === "vencendo" ? TEMPLATE_PACOTE_VENCENDO : TEMPLATE_PACOTE_SALDO_PARADO;

    try {
      const conversa = await ensureConversation(admin, orgId, cand.contact_id, config.avisos_canal_id);
      const msg = await sendMessageHandler(
        admin,
        { organization_id: orgId, actor: { type: "webhook_source", id: ATOR }, requestId: `aviso:${avisoId}` },
        canal.exige_modelo
          ? {
              conversation_id: conversa,
              type: "template",
              template_name: modelo.nome,
              template_language: modelo.idioma,
              template_values: variaveisDoModelo(cand.tipo, dados),
              body: corpo,
            }
          : { conversation_id: conversa, type: "text", body: corpo },
      );
      if (msg.status === "failed") {
        await marcar({ status: "falhou", motivo: msg.error_message ?? "falha no envio", conversation_id: conversa, mensagem_id: msg.id });
        r.avisos.falharam += 1;
      } else {
        await marcar({ status: "enviado", conversation_id: conversa, mensagem_id: msg.id });
        r.avisos.enviados += 1;
      }
    } catch (e) {
      await marcar({ status: "falhou", motivo: e instanceof Error ? e.message.slice(0, 300) : String(e) });
      r.avisos.falharam += 1;
    }
  }

  return r;
}

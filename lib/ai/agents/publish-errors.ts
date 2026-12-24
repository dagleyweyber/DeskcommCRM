/**
 * Mensagem em português para cada motivo pelo qual publicar/reativar um agente pode
 * ser recusado. Quem reativa pela lista vê isto num aviso — o código cru
 * ("credential_not_validated") não diz nada a quem não é técnico.
 */
const MENSAGENS: Record<string, string> = {
  agent_not_found: "Agente não encontrado.",
  agent_archived: "Este agente está arquivado.",
  version_not_found: "A versão a reativar não foi encontrada.",
  version_invalid_state: "A versão está num estado que não permite reativar.",
  credential_missing: "A versão não tem chave de acesso da inteligência artificial. Abra o agente e escolha uma.",
  credential_not_found: "A chave de acesso desta versão não existe mais. Abra o agente e escolha outra.",
  credential_inactive: "A chave de acesso desta versão está desativada. Reative-a ou escolha outra no agente.",
  credential_not_validated: "A chave de acesso ainda não foi validada. Valide-a em Credenciais.",
  credential_provider_mismatch: "A chave de acesso é de outra empresa de IA, diferente do modelo escolhido.",
  channel_session_not_found: "O número de WhatsApp desta versão não existe mais. Abra o agente e escolha outro.",
  channel_session_offline: "O número de WhatsApp do agente está desconectado. Reconecte-o e tente de novo.",
  model_not_found: "O modelo de IA desta versão não está mais disponível. Abra o agente e escolha outro.",
  tool_id_invalid: "A versão usa uma capacidade que não existe mais. Abra o agente e ajuste.",
};

export function mensagemDePublicacao(code: string | undefined): string {
  return (code && MENSAGENS[code]) || "Não foi possível reativar o agente. Abra o agente e publique uma versão.";
}

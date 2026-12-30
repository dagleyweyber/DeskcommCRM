/**
 * Texto livre com variáveis do contato — usado pelo nó Ação "Texto personalizado"
 * do follow-up. Determinístico (sem LLM): o que a pessoa digitou é o que sai, só
 * com `{{primeiro_nome}}` e `{{nome}}` trocados.
 *
 * Sem nome confiável o marcador SOME junto com o espaço que o precedia, em vez de
 * deixar "Oi , tudo bem?" — a mensagem continua natural ("Oi, tudo bem?").
 */
export const VARIAVEIS_DO_TEXTO = ["{{primeiro_nome}}", "{{nome}}"] as const;

function primeiroNome(nomeCompleto: string): string {
  return nomeCompleto.trim().split(/\s+/)[0] ?? "";
}

export function renderizarTextoComVariaveis(texto: string, nomeDoContato: string | null | undefined): string {
  const nome = (nomeDoContato ?? "").trim();
  const primeiro = nome === "" ? "" : primeiroNome(nome);
  const troca = (valor: string) => (_: string, antes: string) => (valor === "" ? "" : `${antes}${valor}`);
  return texto
    .replace(/(\s*)\{\{primeiro_nome\}\}/g, troca(primeiro))
    .replace(/(\s*)\{\{nome\}\}/g, troca(nome));
}

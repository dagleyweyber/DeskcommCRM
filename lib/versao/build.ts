/**
 * A versão do CRM que ESTE código é — a mesma no servidor e no browser.
 *
 * Vem de `next.config.ts` (`env.DESKCOMM_VERSAO_DO_BUILD`), que o Next grava como
 * texto nos dois bundles no momento do build. A fonte é o `ARG APP_VERSION` da
 * imagem publicada pelo CI (SHA curto ou tag de release). Fora da imagem do CI
 * (dev, testes) vale "dev", e a recarga automática fica desligada.
 *
 * Por que existe: o servidor muda de versão num deploy, mas a aba que já estava
 * aberta continua rodando o JavaScript antigo até alguém apertar F5. Em
 * 2026-12-04 foram abas assim, numa recepção, que mantiveram vivo o defeito do
 * Realtime anônimo horas depois do conserto estar no ar. A aba compara esta
 * constante (a dela) com a que o servidor responde em `/api/v1/versao` (a nova).
 */
export const VERSAO_DO_BUILD: string = process.env.DESKCOMM_VERSAO_DO_BUILD || "dev";

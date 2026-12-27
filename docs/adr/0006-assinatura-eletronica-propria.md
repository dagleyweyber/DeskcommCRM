# ADR-0006 — Assinatura eletrônica própria atrás de `SignatureProvider`

- **Status:** aceito
- **Data:** 2026-12-02
- **Base:** spec §8; decisão do dono do produto em 2026-12-02 ("assinatura eu quero própria")

## Decisão

Implementação própria (`InHouseSignatureProvider`) de **assinatura eletrônica simples** (MP
2.200-2/2001, art. 10, §2º), atrás da interface `SignatureProvider` da spec, para que ZapSign,
Clicksign ou ICP-Brasil possam entrar depois por organização sem reescrita.

## Garantias técnicas

| Garantia | Como |
|---|---|
| Integridade | PDF renderizado do modelo **versionado** → SHA-256 gravado antes do envio; hash conferido no momento do aceite (`document_hash_at_sign`) |
| Autoria | Link com token aleatório de 256 bits, **só o hash** no banco, uso único, 72 h; OTP de 6 dígitos por WhatsApp oficial (hash + no máximo 5 tentativas + 10 min); CPF e nascimento conferidos com `contacts.cpf_hash` e `birthdate` |
| Concordância | Checkbox com o texto da cláusula de aceite gravado literalmente |
| Contexto | IP, user agent, data/hora UTC, geolocalização só com permissão |
| Trilha | `contract_events` append-only (sem UPDATE/DELETE por RLS e por trigger) |
| Abuso | Rate limit (Upstash) em token, OTP e verificação; página pública com `noindex` |
| Verificação | Página pública: o hash do PDF enviado é comparado aos hashes gravados |

## Limites conhecidos (aceitos para os testes internos)

1. **Selagem PAdES** depende de um certificado A1 da empresa. Sem ele, o PDF final leva a página
   "Relatório de assinaturas" e o hash, mas não a assinatura digital do arquivo.
   **Obrigatório antes da primeira clínica real.**
2. **Armazenamento imutável:** o Supabase Storage não tem object lock. Mitigação: bucket
   privado `contratos`, policy sem UPDATE/DELETE, nome do objeto = hash e hash conferido em
   toda leitura. Bucket com object lock (S3/R2) fica como melhoria antes da escala.
3. **Revisão jurídica** do modelo e da cláusula: obrigatória antes da primeira clínica real.

## Gate de liberação

A liberação para clínica real (fora da Ads Pro Company) exige os três itens acima resolvidos
ou aceitos por escrito pelo dono do produto.

## Emenda (2026-12-03) — prova de autoria pelo WhatsApp DO CLIENTE

A tabela acima previa **OTP enviado pela clínica** ao WhatsApp do cliente. Na implementação
(Fase 2d, migration 0231) isso foi invertido, por segurança:

- O código sairia do WhatsApp **da clínica** — pela conexão por QR (o próprio celular da
  clínica) ou pela API oficial — e ficaria gravado na conversa do inbox. Qualquer pessoa da
  equipe o leria; como ela também conhece CPF e nascimento (foi ela que cadastrou), poderia
  assinar pelo cliente. O OTP não provaria autoria contra a parte mais interessada.
- **Agora:** a página mostra um código de 6 dígitos e o **cliente o envia do próprio WhatsApp**
  para a conversa da clínica (botão `wa.me` já preenchido). O banco procura sozinho a mensagem
  **recebida** (`direction = 'inbound'`) na conversa do pedido, depois do pedido
  (`fn_clinica_assinatura_checar_confirmacao`). Ninguém da clínica consegue mandar mensagem a
  partir do número do cliente; nada que o navegador envie é aceito como prova.
- Consequências: não há modelo de **autenticação** da Meta (só o de link, para a API oficial);
  pela API oficial, a mensagem do cliente abre a janela de 24 h e a cópia assinada pode ir como
  documento. O id da mensagem de confirmação entra nas evidências.
- Segredos (hash do token, código) ficam em `clinica_contrato_assinatura_segredos`, **sem
  policy e sem grant** — nenhum papel da clínica lê. As funções da página pública só o service
  role executa, sempre a partir do hash do token, e exigem o módulo ativo.
- PDF final = **bytes do original intactos** + página "Relatório de assinatura" anexada com
  `pdf-lib` (regerar o contrato mudaria o hash aceito). Código de verificação + QR para
  `/verificar/<código>`; verificação por arquivo calcula o SHA-256 no navegador.
- Só o cliente assina; a clínica é a emissora do documento.

## Adendo — confirmação sem link wa.me (2026-12-16)

**Problema (RevitaFio Mossoró, 2 testes):** o contrato saiu do número 4155 e o código chegou
nele, mas o botão "Enviar pelo WhatsApp" (link `wa.me`) abria o WhatsApp **padrão do celular**,
que no aparelho do teste era o WhatsApp Business da loja (6458). O cliente via "outro número".
Nenhum link `wa.me` controla qual app/conta abre.

**Considerado e recusado:** inverter o sentido (a clínica envia o código e o cliente digita).
Derruba a prova de autoria desta ADR: o código ficaria no celular e no inbox da clínica, que já
conhece CPF e nascimento. Dagley escolheu manter o sentido cliente → clínica.

**Decisão:** sem link. A página mostra o código e **copia a mensagem**; o cliente responde
**na conversa em que recebeu o contrato** (o número certo por construção), e a tela mostra o
número do canal só para conferência. A mensagem do link (canal por QR) já avisa que a
confirmação é respondendo "aqui, nesta conversa". A checagem no banco não muda. Régua:
`tests/unit/clinica/assinatura-sem-wame.test.ts`.


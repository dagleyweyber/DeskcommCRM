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

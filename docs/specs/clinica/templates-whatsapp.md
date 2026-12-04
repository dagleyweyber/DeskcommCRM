# Templates do WhatsApp — Módulos Clínica

Modelos que precisam estar **aprovados na Meta** (WhatsApp Cloud API) antes de cada fase.
Submeter no WhatsApp Manager da WABA do número que vai enviar (primeiro: Ads Pro Company).
Idioma: **Português (BR) — `pt_BR`**.

| Fase | Nome do template | Categoria | Para quê |
|---|---|---|---|
| ~~2d~~ | ~~`clinica_codigo_assinatura`~~ | ~~Autenticação~~ | **Não é mais necessário** (ADR-0006, emenda 2026-12-03: o cliente é quem envia o código) |
| 2d | `clinica_contrato_para_assinar` | Utilidade | Link de assinatura — **só para envio pela API oficial**; pela conexão por QR o link vai em texto livre |
| 3 | `clinica_confirmar_sessao` | Utilidade | Pedido de confirmação da sessão realizada (botão) |
| 3 | `clinica_saldo_atualizado` | Utilidade | Saldo depois da sessão confirmada |

Os da Fase 3 serão detalhados quando a fase começar.

---

## `clinica_codigo_assinatura` (Autenticação)

Categoria **Autenticação** tem texto fixo definido pela Meta; o que se escolhe são as opções.

- Tipo de entrega do código: **Copiar código**
- Adicionar aviso de segurança: **sim** ("Para sua segurança, não compartilhe este código.")
- Adicionar validade: **sim**, **10 minutos**
- Texto do botão: **Copiar código**

Resultado que o cliente recebe (texto gerado pela Meta):

> **123456** é seu código de verificação. Para sua segurança, não compartilhe este código.
> Este código expira em 10 minutos.
> [Copiar código]

Variável: `{{1}}` = o código (o sistema gera; guarda só o hash).

---

## `clinica_contrato_para_assinar` (Utilidade)

**Corpo:**

```
Olá, {{1}}! Seu contrato com a {{2}} está pronto para assinatura.

Ele inclui: {{3}}.

Toque no botão abaixo para ler e assinar pelo celular. O link é pessoal e vale por {{4}} horas.
```

Exemplos para a Meta (aba "Amostras"):
- `{{1}}` = Maria
- `{{2}}` = Clínica Exemplo
- `{{3}}` = 10 sessões de Laser axila e 5 sessões de Criolipólise
- `{{4}}` = 72

**Botão:** "Visitar site" (URL **dinâmica**)
- Texto do botão: `Ler e assinar`
- URL: `https://<domínio do CRM>/assinar/{{1}}`
- Exemplo da variável: `exemplo-token-123`

> O domínio do botão é fixo no template. Se o CRM mudar de domínio, o template precisa ser
> recriado. O `{{1}}` do botão é o token de uso único (o banco guarda só o hash dele).

**Rodapé (opcional):** `Se você não reconhece este contrato, ignore esta mensagem.`

---

## Observações

- Utilidade **não** pode ter conteúdo promocional; estes dois são transacionais.
- A aprovação costuma levar de minutos a 2 dias. Rejeição comum: variável sem amostra, ou
  variável no começo/fim do texto. Os textos acima já evitam isso.
- Sem número oficial ativo na WABA, não há onde submeter: reativar o número da Ads Pro antes.

---

## `clinica_confirmar_sessao` (Utilidade) — Fase 3b, só para a API oficial

Pela conexão por QR o pedido vai em texto livre; este modelo só é necessário para enviar pela
API oficial. Quem confirma é a **resposta** do cliente (SIM/NÃO), lida no banco.

**Corpo:**

```
Olá, {{1}}! Registramos sua sessão de {{2}} em {{3}}.

Saldo do pacote: {{4}} de {{5}} sessões.

Responda SIM para confirmar ou NÃO se não reconhece esta sessão.
```

Exemplos: `{{1}}` = Maria · `{{2}}` = Laser axila · `{{3}}` = 03/12 14:00 · `{{4}}` = 7 · `{{5}}` = 10.
Sem botão (a resposta em texto é a prova; botão de resposta rápida também chega como texto).

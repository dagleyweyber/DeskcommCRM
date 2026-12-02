# SPEC — Módulo Clínica de Estética (CRM)

> Documento de especificação para construção com Claude Code.
> Versão 1.0 — 02/12/2026
> Coloque este arquivo em `docs/SPEC-modulo-clinica-estetica.md` e copie a seção **"Regras para o Claude Code"** para o `CLAUDE.md` da raiz do repositório.

---

## 0. Como usar este documento (leia primeiro, Claude Code)

1. **Antes de escrever qualquer código**, explore o repositório do CRM existente e descubra:
   - stack (linguagem, framework, ORM, banco, hospedagem);
   - como funcionam autenticação, usuários e papéis (Atendente, Administrador);
   - onde estão leads, clientes, **origem da venda**, campanhas e **agenda**;
   - padrão de pastas, de testes, de migrations e de API já usados.
2. Escreva um resumo dessas descobertas em `docs/adr/000-contexto-do-crm.md` e **adapte** esta spec ao que existe (nomes de tabelas, convenções). Onde a spec conflitar com um padrão já consolidado no CRM, siga o CRM e registre a decisão em um ADR.
3. Construa **por fases** (seção 13), sempre em modo de planejamento primeiro: proponha o plano da fase, aguarde aprovação, depois implemente.
4. Para cada regra de negócio da seção 7, escreva o **teste antes do código**.
5. Nunca avance de fase sem os critérios de "pronto" atendidos.

---

## 1. Visão geral

Módulo do CRM para gestão de clínicas de estética, vendido como **SaaS multi-tenant**, com hierarquia **franqueadora → franqueado → unidade**.

Cobre o ciclo completo:
venda do pacote → contrato com assinatura eletrônica → consumo de sessões com confirmação do cliente → estoque → faturamento, metas e royalties → relatórios.

### 1.1 Escopo do MVP
- Gestão de contratos com modelos e variáveis.
- Assinatura eletrônica simples com validade jurídica (evidências + hash + trilha de auditoria).
- Venda de **vários pacotes por cliente** (ex.: 10 sessões de laser + 10 de criolipólise) e de produtos.
- Baixa de sessões pela recepção ou profissional, **sempre confirmada pelo cliente**.
- Estoque por unidade + **estoque central** da franqueadora, transferências, **pedidos de reposição** (data de solicitação e data de recebimento), lote e validade, compras, fornecedores, inventário periódico.
- Baixa automática de estoque na venda de produtos e no consumo de insumos por sessão (ficha técnica).
- Faturamento mensal, metas de faturamento, performance dos franqueados, cálculo de royalties.
- Relatórios: vendas por origem (vinda do CRM), clientes ativos, inativos, com saldo de sessões, estoque.
- Notificações pela **API oficial do WhatsApp (WhatsApp Cloud API / Meta)**.
- Usa os acessos de **Atendente** e **Administrador** que já existem no CRM.

### 1.2 Fora do MVP (V2)
- Portal/app do cliente final (saldo, contratos, agendamento).
- Comissão de vendedores e profissionais.
- Anamnese, prontuário e fotos de antes/depois (dados de saúde — LGPD sensível).
- Integração com gateway de pagamento e emissão de nota fiscal.
- Campanhas automáticas avançadas de reativação.

### 1.3 Premissas (pendentes de confirmação do dono do produto)
| # | Premissa | Configurável? |
|---|---|---|
| P1 | Banco PostgreSQL (se Supabase, isolamento via RLS) | — |
| P2 | **Cliente ativo** = tem pacote com saldo > 0 **OU** teve sessão nos últimos 90 dias. **Inativo** = nenhuma das duas | Sim, dias por rede |
| P3 | Pacote tem validade (padrão 12 meses) e pode ser congelado | Sim, por modelo de pacote |
| P4 | No-show consome sessão conforme política da rede (padrão: não consome) | Sim, por rede |
| P5 | Cancelamento: reembolso proporcional às sessões não usadas, menos multa contratual | Sim, % multa por rede |
| P6 | Royalties = % sobre base configurável, com opção de valor mínimo fixo | Sim, por rede/franqueado |
| P7 | Pagamento apenas **registrado** no MVP (sem cobrança integrada) | — |
| P8 | Sem dados de saúde no MVP | — |

---

## 2. Arquitetura

### 2.1 Estilo
**Monolito modular** dentro da plataforma do CRM. Um repositório, um deploy, um banco. Seis domínios com fronteiras rígidas que se comunicam por **interface pública do módulo** e **eventos de domínio (Outbox)**.

```
Usuários
 ├─ Equipe da clínica  → telas dentro do CRM
 ├─ Cliente final      → WhatsApp + link seguro (sem login/senha)
 └─ Franqueadora       → painéis da rede
        │
CRM existente: Login e papéis · Leads e origem da venda · Agenda
        │  (API / eventos — nunca acesso direto a tabelas)
Módulo Clínica de Estética
 ├─ organization   (hierarquia, unidades, configurações)
 ├─ catalog        (serviços, produtos, modelos de pacote, preços)
 ├─ sales          (vendas, itens, pagamentos, parcelas)
 ├─ contracts      (modelos, contratos, assinatura, evidências)
 ├─ packages       (pacotes do cliente, saldos, consumos)
 ├─ inventory      (SCHEMA PRÓPRIO — depósitos, lotes, movimentos, transferências, compras)
 ├─ finance        (receita, metas, royalties)
 ├─ notifications  (WhatsApp)
 └─ reporting      (camada de leitura — views materializadas)
        │
Outbox de eventos: VendaConfirmada · ContratoAssinado · SessaoRealizada · ProdutoVendido ...
        │
Externos: WhatsApp Cloud API · Armazenamento imutável (PDFs) · PostgreSQL (RLS)
```

### 2.2 Estrutura de pastas sugerida (adaptar à stack do CRM)
```
modules/
  organization/
  catalog/
  sales/
  contracts/
  packages/
  inventory/
  finance/
  notifications/
  reporting/
shared/
  kernel/        # Money, TenantContext, Result, erros de domínio
  outbox/
  audit/
  idempotency/
docs/
  SPEC-modulo-clinica-estetica.md
  adr/
```
Cada módulo:
```
modules/<nome>/
  domain/          # entidades, value objects, regras puras (sem framework)
  application/     # casos de uso / serviços
  infrastructure/  # repositórios, ORM, integrações
  api/             # rotas/controllers, DTOs, validação
  events/          # eventos publicados e handlers consumidos
  index.(ts|py|...) # INTERFACE PÚBLICA — único ponto que outros módulos podem importar
  tests/
```

### 2.3 Regras de fronteira (obrigatórias)
- Um módulo **só importa** o `index` (interface pública) de outro módulo. Nunca `domain/`, `infrastructure/` etc. Configure lint/regra de dependência para quebrar o build se isso for violado.
- Um módulo **nunca lê/escreve** tabelas de outro módulo.
- O módulo **nunca escreve** em tabelas do CRM; o CRM nunca escreve nas tabelas do módulo. Integração via API e eventos.
- `inventory` vive em schema próprio do banco (`inventory`), não importa código de `sales`/`packages` e conhece apenas IDs (produto, unidade, documento de origem). Isso permite extraí-lo como serviço no futuro.

### 2.4 Decisão: estoque separado ou módulo?
**Decisão:** módulo isolado na mesma plataforma (não sistema separado agora).

| Critério | Sistema separado | Módulo isolado (escolhido) |
|---|---|---|
| Baixa automática na venda | Integração entre sistemas, risco de dessincronizar | Mesma transação ou evento interno, consistente |
| Hierarquia franqueadora → unidade | Duplicada | Uma só |
| Login/permissões | Segundo login ou SSO | Os mesmos do CRM |
| Custo de operar | 2 deploys, 2 bancos | 1 deploy, 1 banco |
| Vender estoque sozinho no futuro | Pronto | Possível, seguindo 2.3 |

**Quando separar:** se o estoque central virar centro de distribuição com operação própria (WMS, NF de transferência em volume, integração com ERP).

### 2.5 Multi-tenant
- **Tenant** = uma rede cliente do SaaS (limite de isolamento no banco).
- **Organization** = franqueadora ou franqueado (árvore via `parent_id`). Clínica independente = organização sem filhos.
- **Unit** = loja física, com estoque, preços (opcionais) e meta próprios.
- **Warehouse central** = depósito ligado à franqueadora que abastece unidades.
- Toda tabela de negócio tem `tenant_id` e, quando aplicável, `organization_id` e `unit_id`.
- Isolamento **no banco** por Row Level Security (RLS) usando o contexto da requisição (`app.tenant_id`, e escopo da árvore). Não confiar só em filtros da aplicação.
- Escopo do usuário = papel + nó da árvore. Usuário da franqueadora enxerga todos os franqueados abaixo; usuário do franqueado enxerga apenas suas unidades; atendente enxerga apenas sua unidade.

### 2.6 Integração com o CRM
**Lê do CRM (API):** cliente, lead, origem da venda (`lead_source`), campanha, usuário, papéis, agenda/agendamentos.

**Envia ao CRM (eventos/API):**
| Evento | Efeito no CRM |
|---|---|
| `VendaConfirmada` | Marca o lead como ganho, registra valor |
| `SessaoRealizada` | Conclui o agendamento |
| `SaldoAtualizado` | Mostra saldo de sessões na ficha do cliente |

Criar um **adapter** `CrmGateway` (interface) no módulo; a implementação chama a API do CRM. Em testes, usar fake.

---

## 3. Modelo de dados

### 3.1 Convenções
- PK `id` UUID (v7 se disponível).
- Toda tabela: `tenant_id`, `created_at`, `updated_at`, `created_by`.
- Dinheiro em **centavos** (`bigint`), coluna com sufixo `_cents`. Nunca float.
- Datas/horas em **UTC** (`timestamptz`); exibir no fuso da unidade (`units.timezone`, padrão `America/Sao_Paulo`).
- Enums como `text` com `CHECK` ou enum do banco (seguir padrão do CRM).
- Soft delete apenas em cadastros (`deleted_at`). **Movimentos, consumos, contratos, evidências e extratos nunca são apagados nem editados.**

### 3.2 Organização
```
tenants(id, name, plan, status, settings jsonb)
organizations(id, tenant_id, parent_id NULL, type['franchisor','franchisee','independent'],
              legal_name, trade_name, cnpj, status)
units(id, tenant_id, organization_id, name, cnpj NULL, address jsonb, timezone, phone, status)
unit_settings(unit_id PK, allow_negative_stock bool, noshow_consumes_session bool,
              inactive_after_days int DEFAULT 90, max_discount_pct_by_role jsonb)
user_scopes(id, tenant_id, crm_user_id, organization_id NULL, unit_id NULL, role)
  -- role: 'franchisor_admin','franchisee_admin','attendant','professional','central_stock'
```

### 3.3 Catálogo
```
services(id, tenant_id, organization_id, name, category, duration_min,
         default_price_cents, active)
products(id, tenant_id, organization_id, sku, name, unit_of_measure, ean NULL,
         is_resale bool, is_supply bool, tracks_batch bool, min_stock_default numeric, active)
package_templates(id, tenant_id, organization_id, name, validity_days, price_cents,
                  freezable bool, max_freeze_days int, active, version int)
package_template_items(id, package_template_id, service_id, quantity int, unit_price_cents)
price_lists(id, tenant_id, unit_id, item_type['service','product','package'],
            item_id, price_cents, valid_from, valid_to NULL)
```

### 3.4 Vendas
```
sales(id, tenant_id, unit_id, customer_id (CRM), seller_user_id,
      lead_source_id (CRM), campaign_id NULL (CRM),
      status['draft','awaiting_signature','confirmed','cancelled'],
      subtotal_cents, discount_cents, total_cents, confirmed_at, cancelled_at,
      idempotency_key UNIQUE)
sale_items(id, sale_id, item_type['package','product'], item_ref_id,
           description_snapshot, quantity, unit_price_cents, discount_cents, total_cents,
           snapshot jsonb)  -- cópia do modelo de pacote/produto no momento da venda
payments(id, sale_id, method['pix','credit_card','debit_card','cash','boleto','other'],
         amount_cents, installments int, paid_at NULL, status)
installments(id, payment_id, number, due_date, amount_cents, paid_at NULL, status)
```

### 3.5 Contratos
```
contract_templates(id, tenant_id, organization_id, name, version int, body_html,
                   variables jsonb, active, published_at)
  -- versionado: nunca editar versão publicada; criar nova versão
contracts(id, tenant_id, unit_id, sale_id, customer_id, template_id, template_version,
          status['draft','sent','viewed','signed','expired','cancelled'],
          rendered_pdf_path, rendered_hash_sha256,
          signed_pdf_path NULL, signed_hash_sha256 NULL,
          sent_at, signed_at, expires_at, kind['contract','termination'])
contract_signers(id, contract_id, role['customer','clinic'], name, cpf, phone, email,
                 signed_at NULL, sign_token_hash, token_expires_at, token_used_at)
signature_evidences(id, contract_signer_id, otp_channel, otp_verified_at,
                    cpf_checked bool, birthdate_checked bool, selfie_path NULL,
                    ip, user_agent, geolocation jsonb NULL, accepted_terms_text,
                    accepted_at, document_hash_at_sign)
contract_events(id, contract_id, type, payload jsonb, occurred_at, actor)
```

### 3.6 Pacotes e sessões (livro-razão)
```
customer_packages(id, tenant_id, unit_id, customer_id, sale_item_id, contract_id,
                  status['pending_activation','active','frozen','expired','cancelled','completed'],
                  activated_at, expires_at, frozen_until NULL, snapshot jsonb)
package_balances(id, customer_package_id, service_id, quantity_purchased,
                 unit_value_cents)   -- saldo NÃO é coluna editável
package_movements(id, tenant_id, package_balance_id,
                  type['purchase','consumption','reversal','bonus','expiration','cancellation','adjustment'],
                  quantity int  -- positivo crédito / negativo débito
                  , reason, reference_type, reference_id, created_by, created_at)
session_consumptions(id, tenant_id, unit_id, package_balance_id, appointment_id (CRM),
                     professional_user_id, registered_by,
                     status['pending_confirmation','confirmed','reversed','expired_unconfirmed'],
                     confirmation_method['tablet_signature','whatsapp','manager_override'] NULL,
                     confirmed_at, confirmation_evidence jsonb,
                     idempotency_key UNIQUE)
```
Saldo = `SUM(package_movements.quantity)` por `package_balance_id`. Pode ter view/materialização `package_balance_view` para leitura rápida.

### 3.7 Estoque (schema `inventory`)
```
inventory.warehouses(id, tenant_id, organization_id, unit_id NULL,
                     type['central','unit'], name, active)
inventory.suppliers(id, tenant_id, organization_id, name, cnpj, contact jsonb, active)
inventory.batches(id, tenant_id, product_id, batch_code, expires_on, supplier_id NULL,
                  UNIQUE(tenant_id, product_id, batch_code))
inventory.stock_movements(id, tenant_id, warehouse_id, product_id, batch_id NULL,
                  type['purchase_receipt','sale','session_consumption','transfer_out',
                       'transfer_in','adjustment_count','adjustment_loss','reversal','initial'],
                  quantity numeric  -- + entrada / - saída
                  , unit_cost_cents, reference_type, reference_id, reason, created_by, created_at)
inventory.stock_balances(warehouse_id, product_id, batch_id, quantity, avg_cost_cents, updated_at)
  -- PROJEÇÃO dos movimentos; atualizada na mesma transação; pode ser recalculada
inventory.stock_minimums(warehouse_id, product_id, min_qty, reorder_qty)
inventory.transfer_requests(id, tenant_id, from_warehouse_id, to_warehouse_id,
                  status['requested','approved','partially_approved','rejected',
                         'in_transit','received','received_with_divergence','cancelled'],
                  requested_at, requested_by, approved_at, approved_by,
                  shipped_at, received_at, received_by, notes)
inventory.transfer_items(id, transfer_request_id, product_id, requested_qty,
                  approved_qty, shipped_qty, received_qty, batch_id NULL, divergence_reason NULL)
inventory.purchase_orders(id, tenant_id, warehouse_id, supplier_id,
                  status['draft','sent','partially_received','received','cancelled'],
                  ordered_at, expected_at, received_at, total_cents)
inventory.purchase_order_items(id, purchase_order_id, product_id, qty, unit_cost_cents,
                  received_qty, batch_code NULL, expires_on NULL)
inventory.inventory_counts(id, tenant_id, warehouse_id,
                  status['open','counting','closed'], started_at, closed_at, closed_by)
inventory.inventory_count_items(id, inventory_count_id, product_id, batch_id NULL,
                  system_qty, counted_qty, difference)
inventory.service_recipes(id, tenant_id, service_id, product_id, quantity)
  -- ficha técnica: insumos consumidos por sessão do serviço
```

### 3.8 Financeiro
```
revenue_entries(id, tenant_id, organization_id, unit_id,
                type['billed','realized','cancelled','refund'],
                amount_cents, competence_month date, reference_type, reference_id, occurred_at)
monthly_targets(id, tenant_id, unit_id, month date, target_cents, set_by)
royalty_rules(id, tenant_id, franchisee_organization_id NULL (NULL = padrão da rede),
              base['gross_billed','billed_minus_cancellations','realized'],
              percentage numeric(5,2), minimum_cents NULL, valid_from, valid_to NULL)
royalty_statements(id, tenant_id, franchisee_organization_id, month date,
                   base_amount_cents, percentage, royalty_cents, adjustments_cents,
                   total_due_cents, status['open','closed'], closed_at, details jsonb)
  -- imutável após 'closed'; correções entram como ajuste no mês seguinte
```

### 3.9 Notificações
```
message_templates(id, tenant_id, key, meta_template_name, language, category, variables jsonb, status)
outbound_messages(id, tenant_id, customer_id, phone, template_key, payload jsonb,
                  status['queued','sent','delivered','read','failed'],
                  provider_message_id, error, related_type, related_id, created_at, updated_at)
whatsapp_webhook_events(id, provider_event_id UNIQUE, payload jsonb, received_at, processed_at)
marketing_consents(customer_id, tenant_id, channel, granted bool, granted_at, revoked_at)
```

### 3.10 Plataforma (transversal)
```
audit_log(id, tenant_id, actor_user_id, action, entity_type, entity_id,
          before jsonb, after jsonb, reason NULL, ip, user_agent, occurred_at)
outbox_events(id, tenant_id, event_type, aggregate_type, aggregate_id, payload jsonb,
              occurred_at, published_at NULL, attempts int, last_error NULL)
idempotency_keys(key PK, tenant_id, scope, response jsonb, created_at)
feature_flags(tenant_id, flag, enabled)
```

---

## 4. Eventos de domínio

Publicados via **Outbox**: gravados na mesma transação da mudança; um worker publica e marca `published_at`. Handlers devem ser **idempotentes** (usar `event.id`).

| Evento | Publicado por | Consumido por | Efeito |
|---|---|---|---|
| `VendaConfirmada` | sales | contracts, finance, CRM | Gera contrato; lança faturamento; marca lead ganho |
| `ContratoAssinado` | contracts | packages, notifications | Ativa pacotes; envia PDF assinado |
| `ContratoExpirado` | contracts | sales, notifications | Venda volta a pendente; avisa consultora |
| `SessaoRegistrada` | packages | notifications | Envia pedido de confirmação no WhatsApp |
| `SessaoRealizada` (confirmada) | packages | inventory, finance, notifications, reporting, CRM | Baixa insumos da ficha técnica; receita realizada; envia saldo; conclui agendamento |
| `SessaoEstornada` | packages | inventory, finance | Devolve insumos; estorna receita realizada |
| `ProdutoVendido` | sales | inventory | Baixa estoque (pode ser síncrono na mesma transação — ver 7.2) |
| `PacoteExpirado` | packages | finance, notifications | Reconhece receita das sessões restantes |
| `PacoteVencendo` (30/7 dias) | job agendado | notifications | Avisa cliente |
| `EstoqueAbaixoDoMinimo` | inventory | notifications, inventory | Sugere pedido de reposição |
| `LoteVencendo` (30 dias) | job agendado | notifications | Alerta unidade/central |
| `TransferenciaDespachada` / `TransferenciaRecebida` | inventory | notifications, reporting | Atualiza tempos de reposição |
| `VendaCancelada` | sales | packages, finance, contracts | Cancela pacotes, calcula reembolso, gera distrato |
| `MesFechado` | finance | finance | Gera `royalty_statements` |

---

## 5. Máquinas de estado

**Venda:** `draft → awaiting_signature → confirmed` · `draft|awaiting_signature → cancelled` · `confirmed → cancelled` (via fluxo de cancelamento com distrato).

**Contrato:** `draft → sent → viewed → signed` · `sent|viewed → expired` (72 h sem assinar; pode reenviar) · `* → cancelled`.

**Pacote do cliente:** `pending_activation → active` (contrato assinado [+ 1º pagamento, se configurado]) · `active ⇄ frozen` · `active → completed` (saldo zero) · `active → expired` (venceu) · `active|frozen → cancelled`.

**Consumo de sessão:** `pending_confirmation → confirmed` · `pending_confirmation → expired_unconfirmed` (24 h; vai para fila da gerência) · `confirmed → reversed` (gerente + motivo) · gerente pode `expired_unconfirmed → confirmed` com `manager_override` + motivo.

**Transferência:** `requested → approved|partially_approved|rejected → in_transit → received|received_with_divergence` · `requested → cancelled`.

---

## 6. Jornadas de UX

Princípio: o cliente **nunca** baixa app nem cria senha — tudo pelo WhatsApp com link de uso único. A equipe resolve cada tarefa em **no máximo 3 cliques** a partir da ficha do cliente no CRM.

### 6.1 Venda e contrato (meta: < 5 min até assinatura)
1. Consultora abre o lead no CRM → "Nova venda" (origem do lead já preenchida).
2. Monta carrinho com 1+ pacotes e produtos; desconto limitado por papel; forma de pagamento.
3. Sistema gera o contrato do modelo da rede, preenchendo variáveis.
4. Cliente recebe link pelo WhatsApp, revisa e assina no celular (OTP).
5. Pacotes ativados, primeira sessão pode ser agendada, PDF assinado enviado ao cliente.

### 6.2 Baixa de sessão (meta: < 30 s)
1. A partir do agendamento no CRM; tela mostra saldo de cada pacote do cliente.
2. Recepção/profissional seleciona o serviço → "Registrar sessão".
3. Cliente confirma: assinatura com o dedo no tablet **ou** botão "Confirmar" no WhatsApp (mostra serviço, data e saldo restante).
4. Confirmado → consome sessão, baixa insumos, envia saldo ("Restam 7 de 10 sessões de laser").
5. Sem confirmação em 24 h → "pendente de confirmação" na fila da gerência.

### 6.3 Reposição de estoque da unidade
1. Alerta de item abaixo do mínimo com quantidade sugerida.
2. Unidade cria pedido de reposição (data de solicitação automática).
3. Central aprova (total/parcial), separa por lote (FEFO), despacha → "em trânsito".
4. Unidade confere e confirma recebimento (data + divergências) → saldo entra na unidade.
5. Relatório de tempo médio pedido → recebimento por unidade.

### 6.4 Mensagens automáticas (WhatsApp)
| Gatilho | Mensagem |
|---|---|
| Contrato gerado | Link para assinar |
| Contrato assinado | PDF assinado + resumo dos pacotes |
| 24 h antes da sessão | Lembrete com botões confirmar/remarcar |
| Sessão registrada | Pedido de confirmação |
| Sessão confirmada | Saldo atualizado |
| 30 e 7 dias antes de vencer | Aviso de pacote vencendo |
| Saldo parado > 30 dias sem agendamento | Convite para agendar (exige consentimento de marketing se for promocional) |

Todos os templates precisam ser aprovados na Meta. Toda mensagem de marketing tem opt-out.

### 6.5 Telas do MVP
- Ficha do cliente (aba "Estética"): pacotes, saldos, contratos, histórico de sessões, compras de produtos.
- Nova venda (carrinho).
- Página pública de assinatura (mobile-first).
- Tela de atendimento (a partir da agenda): registrar sessão + confirmação no tablet.
- Fila de pendências da gerência (sessões não confirmadas, estornos, contratos expirados).
- Catálogo: serviços, produtos, modelos de pacote, preços por unidade, fichas técnicas.
- Modelos de contrato (editor com variáveis + versionamento).
- Estoque: posição, movimentos, pedidos de reposição, transferências, compras, fornecedores, inventário.
- Financeiro: painel de faturamento x meta, metas, regras de royalties, fechamento do mês.
- Relatórios (seção 9).
- Configurações da rede/unidade.

---

## 7. Regras de negócio críticas (cada uma vira teste)

### 7.1 Pacotes e sessões
- R-PAC-01: Pacote só fica `active` após contrato assinado (e, se configurado, após o primeiro pagamento).
- R-PAC-02: Cada serviço do pacote tem saldo próprio; consumir um não afeta outro.
- R-PAC-03: Baixa é **idempotente**: mesmo `appointment_id`/`idempotency_key` nunca consome duas vezes.
- R-PAC-04: Saldo zero bloqueia a baixa.
- R-PAC-05: Pacote vencido bloqueia a baixa, salvo prorrogação por gerente (auditada).
- R-PAC-06: Pacote congelado bloqueia a baixa; congelamento estende `expires_at` pelos dias congelados, até `max_freeze_days`.
- R-PAC-07: Estorno exige papel de gerente + motivo; devolve a sessão (movimento `reversal`) e os insumos.
- R-PAC-08: Expiração gera movimento `expiration` com as sessões restantes e lança receita reconhecida.
- R-PAC-09: Saldo nunca é editado; correção só por movimento `adjustment` com motivo.
- R-PAC-10: Venda guarda **snapshot** (preço, itens, validade); mudanças no catálogo não afetam vendas passadas.
- R-PAC-11: No-show segue `noshow_consumes_session` da unidade.
- R-PAC-12: Consumo só vira `confirmed` com confirmação do cliente ou `manager_override` com motivo.

### 7.2 Estoque
- R-EST-01: Venda de produto baixa estoque **na mesma transação** da confirmação da venda.
- R-EST-02: Sem saldo: bloqueia a venda ou permite com alerta, conforme `allow_negative_stock`.
- R-EST-03: Sessão confirmada baixa insumos da ficha técnica (`service_recipes`) no depósito da unidade.
- R-EST-04: Saída escolhe lote por **FEFO** (vence primeiro, sai primeiro). Lote vencido não sai.
- R-EST-05: Alerta 30 dias antes do vencimento do lote.
- R-EST-06: Transferência: `transfer_out` no despacho (fica "em trânsito"); `transfer_in` só no recebimento. Diferença gera divergência registrada.
- R-EST-07: Inventário gera movimentos de ajuste com motivo; nunca sobrescreve saldo.
- R-EST-08: Custo médio ponderado por depósito, atualizado a cada entrada.
- R-EST-09: Pedido de reposição registra `requested_at` e `received_at` obrigatoriamente.
- R-EST-10: Item abaixo do mínimo dispara `EstoqueAbaixoDoMinimo` uma vez por cruzamento do limite (sem spam).
- R-EST-11: Unidade só vê e movimenta o próprio depósito; central só pela franqueadora.

### 7.3 Financeiro e royalties
- R-FIN-01: **Faturamento** (vendido no mês) e **receita realizada** (sessões feitas no mês) são métricas distintas; ambas no painel.
- R-FIN-02: Base dos royalties configurável: faturamento bruto, faturamento − cancelamentos, ou receita realizada.
- R-FIN-03: Royalty = max(base × %, mínimo) quando há mínimo.
- R-FIN-04: Fechamento do mês gera `royalty_statement` imutável por franqueado; correções = ajuste no mês seguinte.
- R-FIN-05: Meta por unidade e mês; projeção = faturado até hoje ÷ dias decorridos × dias do mês.
- R-FIN-06: Valores sempre em centavos; arredondamento bancário documentado em um único lugar.

### 7.4 Cancelamento
- R-CAN-01: Reembolso = valor pago − (sessões usadas × preço unitário definido no contrato) − multa contratual. Nunca negativo (mínimo 0).
- R-CAN-02: Cancelamento gera termo de distrato assinado pelo mesmo fluxo de assinatura.
- R-CAN-03: Cancelamento lança `revenue_entries` do tipo `cancelled`/`refund`.

### 7.5 Descontos
- R-DES-01: Desconto acima do limite do papel exige aprovação de administrador (auditada).

---

## 8. Assinatura eletrônica com validade jurídica

Base legal: assinatura eletrônica simples é válida entre particulares quando prova **autoria** e **integridade** e as partes aceitam o meio (MP 2.200-2/2001, art. 10, § 2º). O contrato **deve** ter cláusula expressa de aceite da assinatura eletrônica. **Validar o modelo de contrato com advogado antes do lançamento.**

### 8.1 Evidências coletadas
| Evidência | Coleta | Prova |
|---|---|---|
| OTP | Enviado por WhatsApp ao telefone do cliente | Autoria |
| CPF + data de nascimento | Digitados e conferidos com cadastro | Identificação |
| Selfie (opcional/configurável) | Câmera no momento da assinatura | Reforço de autoria |
| IP, data/hora, user agent, geolocalização (se autorizada) | Servidor | Contexto |
| Hash SHA-256 do PDF | Antes e depois | Integridade |
| Aceite expresso | Checkbox com texto da cláusula | Concordância com o meio eletrônico |

### 8.2 Fluxo técnico
1. Renderizar contrato do modelo versionado → PDF congelado → calcular hash.
2. Gerar token de uso único (guardar só o hash do token), validade 72 h; enviar link.
3. Página pública valida token → mostra PDF → coleta CPF/nascimento → envia OTP → valida OTP → aceite.
4. Gravar `signature_evidences` e `contract_events`.
5. Gerar PDF final com página "Relatório de assinaturas" (evidências + hash + QR de verificação) e **selar com certificado da plataforma (PAdES)**.
6. Salvar em armazenamento imutável (bucket com object lock / write-once). Enviar cópia ao cliente.
7. Página pública de verificação: upload/QR → confere hash.

### 8.3 Interface
```
interface SignatureProvider {
  createEnvelope(contract, signers): Envelope
  getStatus(envelopeId): Status
  getSignedDocument(envelopeId): File + Evidences
}
```
Implementação inicial: `InHouseSignatureProvider`. Futuras: ZapSign, Clicksign, D4Sign, ICP-Brasil — configuráveis por rede, sem mudar o restante do sistema.

---

## 9. Relatórios

Leem de **camada de leitura** (views materializadas atualizadas por evento ou a cada poucos minutos), nunca direto das tabelas transacionais. Todos filtram por período, unidade e franqueado; exportam Excel e PDF; respeitam escopo do usuário.

| Relatório | Pergunta | Métricas | Quem vê |
|---|---|---|---|
| Vendas por origem | De onde vem o dinheiro? | Faturamento, nº vendas, ticket médio, conversão por origem/campanha do CRM | Unidade, franqueado, franqueadora |
| Faturamento e meta | Vamos bater a meta? | Faturado x meta, projeção, receita realizada | Unidade, franqueado, franqueadora |
| Performance da rede | Quem vai bem/mal? | Ranking por faturamento, crescimento, ticket, % meta | Franqueadora |
| Royalties | Quanto cobrar? | Base, %, valor devido, ajustes | Franqueadora; franqueado (só o próprio) |
| Clientes ativos | Quem está em tratamento? | Total, novos, frequência média | Unidade, franqueado |
| Clientes inativos | Quem perdemos? | Total, dias sem visita, último serviço, valor histórico, ação "reativar" | Unidade, franqueado |
| Saldo de sessões a realizar | Quanto falta entregar? | Sessões e valor em aberto por serviço, sem agendamento, vencendo | Unidade, franqueado, franqueadora |
| Estoque | O que falta/vence/custa? | Posição, abaixo do mínimo, lotes a vencer, giro, tempo de reposição | Unidade, central, franqueadora |
| Margem por procedimento | Quais serviços dão lucro? | Preço médio por sessão − custo dos insumos | Franqueado, franqueadora |

O saldo de sessões a realizar é um **passivo** (serviço pago e não entregue): destaque nos painéis.

---

## 10. Permissões

| Papel | Alcance | Pode |
|---|---|---|
| `franchisor_admin` | Toda a rede | Tudo; modelos de contrato, catálogo padrão, royalties, metas; estoque central |
| `franchisee_admin` | Suas unidades | Vendas, preços locais, metas, estornos, inventário, reposição, relatórios das suas unidades |
| `attendant` | Uma unidade | Vender, gerar contrato, registrar sessão, vender produto, receber mercadoria |
| `professional` | Uma unidade | Ver agenda e saldo, registrar sessão |
| `central_stock` | Estoque central | Compras, fornecedores, aprovar e despachar transferências |

Mapeamento: `Administrador` do CRM → `franchisor_admin` ou `franchisee_admin` conforme o nó; `Atendente` do CRM → `attendant`. Permissões finas em código (`can(user, 'session.reverse', resource)`), nunca checar papel por string espalhada.

Ações sensíveis (exigem permissão específica + **motivo** + auditoria): estorno de sessão, desconto acima do limite, ajuste de estoque, prorrogação de pacote, override de confirmação, cancelamento de venda, reabertura de mês.

---

## 11. Segurança e LGPD

- RLS em todas as tabelas com `tenant_id`; teste automático de isolamento: usuário da rede A tenta ler/escrever cada tabela da rede B → deve falhar. Roda em todo CI.
- Base legal: execução de contrato (cadastro, sessões); consentimento separado para marketing no WhatsApp, opt-out em toda mensagem.
- CPF e telefone mascarados em telas e exports para quem não precisa do dado completo.
- Direitos do titular: exportar dados e anonimizar; contratos e registros fiscais mantidos pelo prazo legal.
- Clínica = controladora; SaaS = operadora → DPA no contrato do SaaS.
- V2 com dados de saúde: consentimento específico, criptografia em nível de campo, log de acesso.
- Webhooks do WhatsApp com verificação de assinatura (`X-Hub-Signature-256`).
- Tokens de link do cliente: aleatórios, uso único, expiram; guardar apenas hash.
- Segredos em cofre/variáveis de ambiente, nunca no repositório.
- Rate limit em endpoints públicos (assinatura, OTP, verificação).
- Backups diários + teste de restauração mensal.

---

## 12. Decisões técnicas (ADRs)

Criar cada uma em `docs/adr/NNN-titulo.md` (contexto, decisão, alternativas, consequências).

| # | Decisão | Descartado | Motivo |
|---|---|---|---|
| 001 | Monolito modular | Microsserviços | Time pequeno + Claude Code; fronteiras no código e no banco |
| 002 | Multi-tenant compartilhado com `tenant_id` + RLS | Banco por cliente | Custo/operação menores; RLS barra vazamento mesmo com bug |
| 003 | Saldos (sessões e estoque) como livro-razão | Coluna de saldo editada | Auditoria, estorno limpo, sem inconsistência |
| 004 | Eventos com Outbox | Chamadas diretas | Evento só publica se a transação confirmar |
| 005 | Estoque em schema próprio, acesso só pela interface | Sistema separado | Ver 2.4 |
| 006 | `SignatureProvider` com implementação própria | Provedor fixo | Custo zero por assinatura; troca sem reescrita |
| 007 | Idempotency key em operações de saldo/dinheiro | Confiar no front | Clique duplo nunca duplica |
| 008 | Centavos inteiros; UTC + fuso da unidade | Float; hora local | Sem arredondamento; multi-fuso |
| 009 | Relatórios em camada de leitura | Query nas tabelas transacionais | Operação não fica lenta |
| 010 | Feature flags por rede | Versões diferentes | Liberação gradual |

### 12.1 Padrões de engenharia
- Regras de negócio em código puro (sem framework) com testes unitários.
- Testes de integração por fluxo crítico: venda → contrato → ativação; baixa → estoque; transferência; fechamento de royalties; cancelamento.
- API versionada (`/v1/...`) com contrato OpenAPI.
- Migrations versionadas e revisáveis; nunca alterar migration já aplicada.
- Logs estruturados com `tenant_id`, `request_id`; rastreamento de erros; alertas para falhas de webhook/WhatsApp e outbox parado.
- Jobs agendados: expiração de pacotes, sessões não confirmadas (24 h), pacotes vencendo, lotes vencendo, contratos expirados, refresh das views, fechamento mensal.

---

## 13. Roadmap e fases de construção

Cada fase entrega algo utilizável por uma **unidade-piloto**.

### Fase 1 — Fundação
- [ ] ADR-000 com contexto do CRM (exploração do repositório)
- [ ] Estrutura de módulos + regra de lint de fronteiras
- [ ] `tenants`, `organizations`, `units`, `unit_settings`, `user_scopes`
- [ ] RLS + contexto de tenant por requisição + **teste de isolamento no CI**
- [ ] `audit_log`, `outbox_events` + worker, `idempotency_keys`, `feature_flags`
- [ ] `CrmGateway` (login, papéis, clientes, leads, origem, agenda) + fake para testes
- [ ] Mapeamento de papéis CRM → papéis do módulo; função `can()`
- **Pronto quando:** teste de isolamento passa; admin da franqueadora vê só a própria rede; admin do franqueado só suas unidades.

### Fase 2 — Catálogo, vendas e contratos
- [ ] Serviços, produtos, modelos de pacote, preços por unidade
- [ ] Venda com vários pacotes e produtos, desconto por papel, pagamentos/parcelas (registro)
- [ ] Modelos de contrato versionados com variáveis + renderização PDF + hash
- [ ] Assinatura (`InHouseSignatureProvider`): token, OTP via WhatsApp, evidências, PDF selado, armazenamento imutável, página de verificação
- [ ] Integração WhatsApp Cloud API (envio + webhook de status) e templates
- **Pronto quando:** uma venda real é assinada no celular em < 5 min, com PDF verificável.

### Fase 3 — Pacotes e baixa de sessões
- [ ] Ativação por `ContratoAssinado`, saldos por serviço (ledger)
- [ ] Tela de atendimento a partir da agenda; registrar sessão (idempotente)
- [ ] Confirmação por tablet (assinatura com dedo) e por WhatsApp (botão)
- [ ] Fila de pendências da gerência; estorno; override
- [ ] Validade, congelamento, expiração (job), avisos de vencimento
- [ ] Aba "Estética" na ficha do cliente
- **Pronto quando:** unidade-piloto opera 1 semana sem planilha paralela.

### Fase 4 — Estoque
- [ ] Depósitos (central e unidade), produtos com lote/validade, fornecedores
- [ ] Movimentos (ledger) + saldos projetados + custo médio
- [ ] Venda de produto com baixa automática (R-EST-01/02)
- [ ] Fichas técnicas e baixa de insumos por sessão
- [ ] Mínimos, alertas, pedidos de reposição (datas), aprovação, despacho FEFO, recebimento com divergência
- [ ] Compras (pedido → recebimento com lote)
- [ ] Inventário periódico
- **Pronto quando:** inventário da piloto bate com o sistema.

### Fase 5 — Financeiro e relatórios
- [ ] `revenue_entries` alimentado por eventos (faturado, realizado, cancelado, reembolso)
- [ ] Metas mensais + projeção
- [ ] Regras de royalties + fechamento mensal + extrato imutável
- [ ] Cancelamento com cálculo de reembolso e distrato
- [ ] Camada de leitura + todos os relatórios da seção 9 + exportação
- [ ] Painéis: unidade, franqueado, franqueadora
- **Pronto quando:** fechamento do mês da piloto sai sem ajuste manual. **Fim do MVP.**

### Fase 6 — V2
Portal do cliente, comissões, campanhas de reativação, anamnese/fotos (LGPD sensível), gateway de pagamento, nota fiscal.

---

## 14. Regras para o Claude Code (copiar para `CLAUDE.md`)

```markdown
# Módulo Clínica de Estética — regras do projeto

Spec completa: docs/SPEC-modulo-clinica-estetica.md. Leia antes de qualquer tarefa do módulo.

## Arquitetura
- Monolito modular. Módulos em modules/<nome>. Só importe o index (interface pública) de outro módulo.
- Nenhum módulo lê/escreve tabela de outro módulo. Nunca escrever em tabelas do CRM; usar CrmGateway.
- Estoque fica no schema `inventory` e não importa código de sales/packages.
- Comunicação entre módulos: interface pública ou eventos via Outbox. Handlers idempotentes.

## Dados
- Toda tabela de negócio tem tenant_id; RLS obrigatória. Nova tabela sem RLS = PR recusado.
- Dinheiro em centavos (inteiro, sufixo _cents). Nunca float.
- Datas em UTC (timestamptz); exibir no fuso da unidade.
- Saldos de sessões e de estoque são LIVRO-RAZÃO: só se insere movimento; nunca UPDATE/DELETE de movimento.
- Venda guarda snapshot do catálogo.
- Contratos, evidências, extratos de royalties fechados: imutáveis.

## Operações
- Toda operação que altera saldo ou dinheiro exige idempotency key.
- Ações sensíveis exigem permissão específica + motivo + audit_log.
- Permissões via can(user, action, resource). Nunca comparar nome de papel espalhado no código.

## Qualidade
- Regra de negócio nova = teste primeiro (IDs R-XXX-NN da spec no nome do teste).
- Teste de isolamento entre tenants roda no CI e não pode ser desligado.
- Uma fatia por branch/PR. Planeje antes de implementar.
- Ao terminar cada fase, revise segurança: isolamento entre redes e permissões.
- Registre decisões novas em docs/adr/.
```

---

## 15. Prompt inicial sugerido para o Claude Code

```
Leia docs/SPEC-modulo-clinica-estetica.md inteiro.
Depois, sem escrever código ainda:
1. Explore este repositório do CRM e documente em docs/adr/000-contexto-do-crm.md:
   stack, autenticação e papéis, onde estão clientes/leads/origem da venda/agenda,
   padrões de pasta, testes, migrations e API.
2. Liste conflitos entre a spec e o que já existe, com sua recomendação para cada um.
3. Proponha o plano detalhado da Fase 1 (arquivos, migrations, testes, ordem).
Aguarde minha aprovação antes de implementar.
```

---

## 16. Pontos em aberto
- Confirmar premissas P1–P8 (seção 1.3).
- Gateway de pagamento (V2) e emissão de nota fiscal.
- Portal do cliente na V2: escopo.
- Modelo de contrato e cláusula de aceite eletrônico revisados por advogado.
- Certificado para selagem PAdES dos PDFs (A1 da empresa do SaaS).
- Conta Business na Meta, número verificado e templates aprovados para o WhatsApp.

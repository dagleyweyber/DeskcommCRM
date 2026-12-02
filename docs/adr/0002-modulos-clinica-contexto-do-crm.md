# ADR-0002 — Módulos Clínica: contexto do CRM e adaptações da spec

- **Status:** aceito
- **Data:** 2026-12-02
- **Contexto medido em:** `d96dbdf5` (= produção `51e91e7e` + correção de teste) e banco de produção (consulta só de leitura)
- **Spec de origem:** [`docs/specs/clinica/SPEC-modulo-clinica-estetica.md`](../specs/clinica/SPEC-modulo-clinica-estetica.md) v1.0
- **Equivale a:** "ADR-000 — contexto do CRM" pedido na §0 da spec

> A spec foi escrita sem conhecer este repositório. Ela própria manda: *"onde a spec conflitar
> com um padrão já consolidado no CRM, siga o CRM e registre a decisão em um ADR"*. Este é o
> registro. Quando a spec e este ADR discordarem, **vale este ADR** (e os ADRs 0003–0006).

---

## 1. O que o CRM é hoje (medido)

| Tema | Como é | Onde |
|---|---|---|
| Stack | Next.js 16 App Router + React 19 + TS estrito; Supabase (Postgres 17, Auth, Storage, Realtime); workers + scheduler em contêineres próprios | `CLAUDE.md` §Stack |
| Tenant | **`organizations` = uma loja.** Isolamento por `organization_id` + RLS via `fn_user_org_ids()` | `supabase/baseline.sql` |
| Rede/franquia | **Não existe.** Cada loja de uma rede é uma org independente (ex.: a B'Laser tem 6 orgs) | banco de produção, 2026-12-02 |
| Usuários e papéis | `user_organizations.role` ∈ `viewer < agent < manager < admin`; `platform_admins` transversal; gate único `requireRole()`; no banco `fn_role_at_least()` | `lib/auth/require-role.ts` |
| Cliente | `contacts` (já tem `cpf_encrypted`, `cpf_hash`, `birthdate`, `consent`, `source`) | baseline |
| Lead e origem | `crm_leads` + `lead_touchpoints` / `rastreio_cliques` / `meta_ads_ad_metadata` | `lib/atribuicao`, migrations 0203+ |
| Agenda | `calendar_appointments` (`contact_id`, `event_type_id`, `status`), `calendar_event_types` (= serviço), `calendar_rooms` (salas); importação Belle/Uno/Zandu | migrations 0182, 0200, 0205, 0224 |
| Eventos | `event_log` + dispatcher + handlers registrados + cron de drenagem (**é o outbox**) | `lib/event-log/` |
| Auditoria | `api_audit_log` append-only, helper `audit()` | `lib/audit` |
| Idempotência | header `Idempotency-Key` + tabela `idempotency_keys` | baseline |
| WhatsApp oficial | `channel_sessions.provider = 'meta_cloud'`, `meta_templates`, envio por template | `lib/messaging`, `lib/meta-ads` |
| Dinheiro | centavos `bigint` + `lib/money.ts` | `lib/money.ts` |
| Navegação | registro único `lib/navigation/registry.ts`; CI reprova tela sem porta | `tests/unit/navegacao-completude.test.ts` |
| API | `/api/v1/*`, `ok()`/`fail()`, Zod, `X-Request-Id` | `lib/api/wrappers.ts` |
| Testes | `test:unit` (Vitest), `test:db` (Postgres efêmero + `baseline.sql` + invariantes, inclusive `rls-isolation.test.ts`), `test:e2e` (Playwright) | `CLAUDE.md` §Testes |
| Migrations | `supabase/migrations/<ts>_<NNNN>_<slug>.sql` **+** apêndice idempotente no `baseline.sql` **+** linha no `MANIFEST.md` | `CLAUDE.md` §Migrations |
| Ligar/desligar recurso por org | **Não existe** | — |

## 2. Adaptações da spec

| # | Spec | Decisão | Por quê |
|---|---|---|---|
| A1 | `tenant_id` em toda tabela | **`organization_id`** (a loja), como o resto do CRM | Um só modelo de isolamento; reaproveita `fn_user_org_ids()` e o teste de isolamento existente |
| A2 | `tenants` → `organizations` (árvore) → `units` | **Unidade = organização.** Rede é camada opcional acima — ver [ADR-0004](0004-rede-acima-das-organizacoes.md) | Refazer o tenant mexeria no CRM inteiro e em todos os clientes atuais |
| A3 | `feature_flags(tenant_id, flag)` | **`organization_modules`** com travas em 4 camadas — ver [ADR-0003](0003-modulos-contrataveis-por-organizacao.md) | É o que permite "só a Ads Pro Company primeiro" sem afetar ninguém |
| A4 | `outbox_events` + worker | **`event_log`** + handlers existentes | Segunda fila seria duplicação sem fonte da verdade (anti-padrão nº 2) |
| A5 | `audit_log` | **`api_audit_log`** + `audit()` | Já é append-only e tem retenção definida |
| A6 | `idempotency_keys` | Reaproveitar o existente; em saldo/estoque, **também** `unique` no banco (`idempotency_key` por org) | O banco é a última linha de defesa contra clique duplo |
| A7 | `user_scopes` + papéis próprios | Papéis do CRM + matriz `can(user, acao, recurso)` do módulo: `agent` = atendente, `manager` = gerente (estorno, override, ajuste), `admin` = dono. "Profissional" é permissão do módulo, não papel novo | Não duplicar RBAC; `requireRole()` continua o gate único |
| A8 | `modules/<nome>/{domain,application,infrastructure,api}` | `lib/clinica/<modulo>/` com `index.ts` público; rotas em `app/api/v1/clinica/*`; telas em `app/app/clinica/*`. Fronteira por regra de ESLint | Segue o padrão de pastas do repo |
| A9 | `CrmGateway` via API HTTP | Gateway **em código** (`lib/clinica/crm-gateway`): leitura com FK para `contacts` e `calendar_appointments`; **escrita no CRM só por handler de evento** | Mesmo processo e mesmo banco: HTTP interno só acrescentaria falha |
| A10 | Schema `inventory` | Tabelas `estoque_*` em `public` — ver [ADR-0005](0005-estoque-em-public-com-prefixo.md) | Segurança e packaging |
| A11 | `services` | **`calendar_event_types` é o serviço.** O catálogo da clínica referencia o event type, sem cadastro paralelo | DIRC "Integrar": agendar e vender o mesmo serviço |
| A12 | Enums | `text` + `check`, como a doutrina | `CLAUDE.md` §Modelagem |
| A13 | WhatsApp Cloud API | Reaproveitar o envio `meta_cloud` + `meta_templates` | Já em produção com campanhas e confirmação de agenda |
| A14 | Views materializadas para relatórios | No MVP, consultas com índice e escopo por org; materialização só com medição | O CRM caiu em 2026-11-25 por Disk IO; `refresh` pesado é risco real |
| A15 | Assinatura `InHouseSignatureProvider` | Mantida: assinatura própria, atrás de uma interface — ver [ADR-0006](0006-assinatura-eletronica-propria.md) | Decisão do dono do produto |

## 3. Premissas (spec §1.3) — adotadas como padrão configurável

P2 ativo = saldo > 0 ou sessão em 90 dias · P3 validade 12 meses, congelável · P4 no-show **não** consome ·
P5 reembolso proporcional − multa · P6 royalties % com mínimo (só no módulo de rede) · P7 pagamento só registrado ·
P8 sem dado de saúde. Todas viram configuração por organização, com esses valores de padrão.

## 4. Escopo e ordem

- **Módulo 1 — Contratos e Pacotes** (`clinica_pacotes`): catálogo, venda, contrato, assinatura, pacotes, baixa de sessão.
- **Módulo 2 — Estoque** (`clinica_estoque`): contratável sem o módulo 1; a baixa de insumo por sessão só existe quando os dois estão ativos.
- **Fora do MVP:** faturamento × meta, royalties e painéis de rede (futuro módulo "Gestão de Rede", depende do ADR-0004).
- Liberação: **Ads Pro Company** (`cc05fae4-…`) → uma clínica piloto → venda.

## 5. Pré-requisitos externos

1. Revisão jurídica do modelo de contrato e da cláusula de aceite eletrônico.
2. Templates da Meta aprovados: OTP, link de assinatura, pedido de confirmação de sessão, saldo atualizado, pacote vencendo.
3. Número oficial ativo na Ads Pro Company (em 2026-12-02 o `meta_cloud` dela está `STOPPED`).
4. Certificado A1 para selar os PDFs (PAdES). Necessário antes da primeira clínica real, não para os testes internos.

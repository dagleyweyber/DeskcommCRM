# ADR-0003 — Módulos contratáveis por organização

- **Status:** aceito
- **Data:** 2026-12-02
- **Relacionado:** [ADR-0002](0002-modulos-clinica-contexto-do-crm.md)

## Contexto

Os módulos Clínica são vendidos à parte. Precisam ser liberados primeiro **só** para o tenant
de testes (Ads Pro Company), depois para uma clínica piloto, e nunca podem alterar o que as
demais organizações veem ou o desempenho delas. O CRM não tem nenhum mecanismo de recurso por
organização.

## Decisão

### Tabela

```sql
organization_modules(
  organization_id uuid references organizations on delete cascade,
  module          text check (module in ('clinica_pacotes','clinica_estoque')),
  status          text check (status in ('active','suspended')),
  activated_at, activated_by, suspended_at, suspended_by, notes,
  primary key (organization_id, module)
)
```

Só o **admin da plataforma** escreve (rota própria + `requirePlatformAdmin`). O admin da
org só lê. Toda mudança gera `api_audit_log` (`module.activated` / `module.suspended`).

### Quatro travas

1. **Banco.** `fn_org_has_module(org, module)` (`security definer`, `stable`, grants revogados
   de `public, anon` conforme a doutrina). Toda policy RLS de tabela de módulo exige
   `organization_id in (select fn_user_org_ids()) and fn_org_has_module(organization_id, '<mod>')`.
   Org sem módulo não lê nem grava, mesmo com bug no app.
2. **API.** `requireModule(mod)` depois de `requireRole()` em toda rota `/api/v1/clinica/*`.
   Sem módulo: **404** (não revela a existência do recurso).
3. **Tela.** `NavDestination.module?` em `lib/navigation/registry.ts`: sidebar, hubs e ⌘K
   escondem o item. As páginas também chamam o gate no servidor (esconder não é proteger).
4. **Jobs.** Handlers de `event_log` e crons do módulo começam pela lista de orgs com o módulo
   ativo. Org sem módulo não custa nenhuma query.

### Sequência de liberação de cada entrega

1. Migration (tabelas novas, inertes) aplicada sozinha.
2. Imagem nova no ar com o módulo **desligado para todos**: prova de que nada mudou.
3. Liga para a Ads Pro Company → QA pela tela → piloto → venda.

### Regras de migration para estes módulos

- Só **aditivas**. Em tabela existente, no máximo coluna anulável sem default volátil.
  Nada de reescrita de tabela grande nem `NOT NULL` novo.
- Índices em tabela grande existente: só com medição e janela combinada (lição do incidente de Disk IO de 2026-11-25).

## Consequências

- Desligar é instantâneo e sem deploy. Voltar a imagem anterior funciona sem desfazer banco.
- Suspender um módulo **não apaga dados**: eles ficam inacessíveis até reativar. Contratos
  assinados continuam existindo (obrigação legal de guarda).
- Custo: um `security definer` a mais por linha nas policies. Ele é `stable` e consulta PK.
  Medir no teste de carga da Fase 1 (a lição da RLS lenta do inbox em 2026-10-30).

## Alternativas recusadas

- **Flag em `organizations.settings` (jsonb).** Sem FK, sem auditoria, e a RLS teria de ler jsonb.
- **Só esconder o menu.** A API e o banco continuariam abertos.
- **Deploy separado para o piloto.** Não existe ambiente de homologação, e duplicaria a operação.

# ADR-0004 — Rede como camada opcional acima das organizações

- **Status:** aceito (implementação adiada: entra quando o estoque central ou o módulo "Gestão de Rede" precisarem)
- **Data:** 2026-12-02
- **Relacionado:** [ADR-0002](0002-modulos-clinica-contexto-do-crm.md)

## Contexto

A spec modela **tenant (rede) → organização (franqueadora/franqueado) → unidade**. No CRM, a
organização **já é a unidade**: a B'Laser tem 6 orgs (Caruaru, Gravatá, Parnamirim, Cabo, São
Lourenço, Boa Viagem), cada uma com usuários, contatos, agenda e WhatsApp próprios. Não há
nada acima delas.

## Decisão

- **Unidade = organização.** Todos os dados operacionais (venda, contrato, pacote, sessão,
  depósito da loja) têm `organization_id` da loja.
- A rede vira uma camada **aditiva e opcional**:
  ```sql
  org_networks(id, name, legal_name, cnpj, created_at, …)
  org_network_members(network_id, organization_id, role in ('franchisor','franchisee'), …)
  org_network_users(network_id, user_id, role in ('network_admin','central_stock'), …)
  ```
  A coluna nova em `organizations` fica descartada: uma tabela de vínculo evita mexer na tabela
  mais central do sistema.
- Usuário de rede **não ganha acesso automático aos dados operacionais** das lojas. Ele ganha
  acesso a **visões agregadas** (relatórios, estoque central, royalties) por funções e policies
  próprias de rede. Para operar uma loja, continua precisando ser membro dela.
- Estoque central = depósito de uma organização marcada como `franchisor` na rede.

## Consequências

- Nada muda para os clientes atuais: quem não tem rede não tem linha nessas tabelas.
- O teste de isolamento ganha um caso: usuário de rede A não vê nada da rede B, nem das lojas
  fora da rede dele.
- Clínica independente = organização sem rede. Funciona igual.

## Alternativas recusadas

- **Transformar o tenant em rede** (`tenant_id` acima de `organization_id`): reescreveria a RLS
  de todas as tabelas e todos os clientes atuais. Risco desproporcional.
- **`organizations.parent_id`**: mistura loja e holding na mesma tabela e faria cada policy
  percorrer a árvore.

## Adendo — implementação (2026-12-16, migration 0252)

Implementada quando a central de estoque (Fase 4f) passou a precisar dela.

- **Status:** aceito e implementado. Tabelas `org_networks` e `org_network_members`
  (`franchisor` = a CENTRAL, uma por rede; `franchisee` = franqueado; uma rede
  ativa por org). `org_network_users` **não** foi criada: até aqui ninguém opera a
  rede sem ser membro da org central; entra quando houver painel de rede.
- **Entrar/sair é histórico** (`left_at`), nunca delete: o pedido antigo continua
  apontando para a rede de onde veio. "Mover" uma loja de rede é sair + entrar na
  MESMA transação (`fn_rede_admin_incluir(..., p_mover => true)`).
- **Escrita só do admin da plataforma** (/admin/redes, MFA), pelas funções
  `fn_rede_admin_*` executáveis só pelo service role; cada mudança auditada
  (`network.*`).
- **Leitura do app por função**, não pela tabela: `fn_rede_minha(org)` devolve à
  loja a rede e a central (nunca os outros franqueados) e à central a lista de
  franqueados. A RLS das tabelas só mostra a própria participação.
- **Gancho de saída**: `fn_rede_pendencias_da_org` — cada módulo que depende da
  rede a redefine para recusar a saída enquanto houver pendência (a 0253 trava
  loja com pedido de transferência em andamento).

## Adendo — central própria (2026-12-16, migration 0254)

- **A central é, por padrão, uma empresa à parte** (prática dos ERPs de franquia:
  estoque, equipe e custo da franqueadora separados de qualquer loja). Em
  /admin/redes o caminho recomendado é "Criar central nova":
  `fn_rede_admin_criar_central` cria, NUMA TRANSAÇÃO, a organização da central
  (`settings.central_da_rede = true`, estoque ligado, `onboarded_at` preenchido
  — não passa pelo onboarding de WhatsApp) e a rede, ou a põe como central de uma
  rede existente. Falhou um passo, a empresa não fica. O responsável recebe
  convite de administrador (mesma peça do /admin/tenants).
- **"Usar empresa existente" continua valendo** para a rede pequena em que uma
  clínica própria abastece as outras.
- **Trocar a central** (`fn_rede_admin_trocar_central`): a antiga vira franqueada
  (padrão) ou sai; a nova pode ser livre ou franqueada da própria rede. Pedido de
  transferência em andamento trava (a guia aberta tem a central antiga como
  origem).
- **Não** há "tipo de empresa" que esconda agenda/CRM para a central: decisão do
  produto (2026-12-15), a central usa só o que precisa.

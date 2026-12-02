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

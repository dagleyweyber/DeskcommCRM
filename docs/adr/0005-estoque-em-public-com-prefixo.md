# ADR-0005 — Estoque em `public` com prefixo `estoque_`, isolado por código

- **Status:** aceito
- **Data:** 2026-12-02
- **Substitui:** spec §2.3 / §3.7 / ADR-005 da spec (schema próprio `inventory`)

## Contexto

A spec pede o estoque num schema próprio (`inventory`) para que ele possa virar um serviço
separado no futuro. Neste CRM:

- O PostgREST/Supabase expõe só os schemas configurados (por padrão `public`). Um schema novo
  precisa ser exposto em **cada instalação**, e a doutrina de packaging proíbe atualização que
  exija editar configuração à mão.
- As redes de segurança do repositório olham para `public`: o teste de isolamento RLS, a
  varredura de `security definer` exposta (`hardening-definer-varredura.test.ts`), os grants
  padrão do baseline. Um schema novo nasceria fora delas.

## Decisão

- Tabelas do estoque em `public` com prefixo **`estoque_`** (ex.: `estoque_depositos`,
  `estoque_movimentos`, `estoque_lotes`).
- O isolamento que permite extrair o estoque no futuro é garantido por **regras verificadas**,
  não pelo schema:
  1. `lib/clinica/estoque/**` não importa `lib/clinica/{vendas,contratos,pacotes}/**`
     (ESLint `no-restricted-imports`, build quebra).
  2. Nenhuma FK de `estoque_*` para tabelas de outros módulos. Referência a documento de
     origem só por `reference_type` + `reference_id`. FKs permitidas: `organizations`,
     `auth.users` e o catálogo de produtos.
  3. Outros módulos só acionam o estoque pelo `index.ts` público dele ou por evento no
     `event_log`.
  4. Um invariante em `tests/invariants/` lê o catálogo (`information_schema`) e reprova FK
     proibida.

## Consequências

- Mesma RLS, mesmos helpers, mesmas varreduras de segurança. Zero passo manual para quem instala.
- Para extrair no futuro: as tabelas `estoque_*` já não dependem de nada fora delas e o código
  já só conversa pela interface. Mover para outro banco é trabalho mecânico.

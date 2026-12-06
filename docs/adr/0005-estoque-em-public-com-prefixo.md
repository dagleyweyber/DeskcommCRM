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

## Adendo — Fase 4a (2026-12-06, migration 0240)

Decisões tomadas ao construir a fundação, para quem for estender:

- **Posição é projeção, não view.** O saldo continua sendo a soma do livro-razão
  (`estoque_movimentos`), mas o **custo médio ponderado** (R-EST-08) depende da
  *ordem* das entradas — não é soma. Por isso `estoque_posicoes` guarda
  quantidade + custo médio por (depósito, produto), atualizada pelo trigger
  `BEFORE INSERT` do movimento **na mesma transação**, sob `FOR UPDATE` da linha.
  Escrita direta é recusada até para o service role (guarda por
  `pg_trigger_depth()`). `fn_estoque_conferir_posicoes` compara posição × soma
  do livro-razão; o invariante exige vazio.
- **Saldo negativo é permitido na posição.** Decisão do dono do produto para a
  Fase 4b: venda de produto sem saldo segue **com alerta** (R-EST-02, modo
  `allow_negative_stock`). Ajuste/perda manuais, ao contrário, não deixam produto
  nem lote abaixo de zero. Quando a base está negativa, a entrada seguinte
  reinicia a média no custo dela.
- **Saída carimba o custo médio do momento** em `custo_unitario_cents` — base do
  custo da mercadoria vendida/consumida, sem recalcular depois.
- **R-EST-01 ("mesma transação da venda") vira evento idempotente** na Fase 4b:
  pela regra 3 deste ADR, vendas não chama o estoque direto. O handler do
  `event_log` grava o movimento com `referencia_tipo`/`referencia_id` e
  `idempotency_key` derivada do documento — reprocessar não baixa duas vezes.
- **Um depósito por org nesta fase** ("Estoque da clínica", criado na primeira
  entrada). Central e transferência (R-EST-06, R-EST-11) esperam a camada de
  rede (ADR-0004); `tipo` e os tipos de movimento de transferência já existem no
  vocabulário para não exigir migration de CHECK depois.

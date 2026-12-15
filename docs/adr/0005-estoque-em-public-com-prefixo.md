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

## Adendo — Fase 4b (2026-12-07, migration 0241)

- **FK permitida: `calendar_event_types`.** A ficha técnica liga insumos ao
  serviço, e o serviço É o `calendar_event_types` da Agenda (ADR-0002 A11: o
  catálogo de serviços). Entra na lista ao lado de `clinica_produtos`; o
  invariante de FK foi atualizado. Vendas, contratos e pacotes continuam fora.
- **Fatos, não chamadas.** A venda publica `clinica_venda.produtos_confirmados`
  com os itens (constraint trigger **adiado**: a venda nasce antes dos itens) e
  a sessão publica `clinica_sessao.confirmada` / `clinica_sessao.estornada`. Os
  handlers `estoque-venda-baixa` e `estoque-sessao-insumos` chamam
  `fn_estoque_baixar` / `fn_estoque_estornar_referencia` (service role). Só org
  com `clinica_estoque` recebe esses eventos.
- **R-EST-01 por evento, não na mesma transação.** A baixa acontece no próximo
  ciclo do dreno (~1 min). Idempotência por chave derivada do documento
  (`venda:<item>`, `consumo:<sessão>:<produto>`).
- **Sem saldo = permite com alerta (R-EST-02).** O alerta é na tela da venda,
  antes de confirmar; a baixa nunca falha por falta de saldo. FEFO tira dos
  lotes válidos e o que faltar sai **sem lote** — por isso `venda`, `consumo` e o
  estorno deles podem não ter lote mesmo em produto que controla lote.
- **Insumo na CONFIRMAÇÃO da sessão** (spec R-EST-03), não no registro. Estorno
  de sessão já confirmada devolve; confirmação reprocessada depois do estorno é
  ignorada pelo handler.
- **Pendente:** cancelamento de venda confirmada ainda não existe no módulo de
  vendas; quando existir, publica um fato e o estoque estorna por
  `referencia_tipo = 'clinica_venda_item'`.

## Adendo — Fase 4c (2026-12-07, migration 0242)

- **Recebido não é coluna.** A quantidade recebida de cada item do pedido é a
  soma dos movimentos com `referencia = ('estoque_pedido_item', item)` — o
  recebimento (`compra`) e o estorno dele, que agora **herda a referência** do
  movimento original. O status do pedido (`enviado` / `recebido_parcial` /
  `recebido`) é derivado disso por `fn_estoque_pedido_recalcular`, chamada no
  recebimento e no estorno. Uma fonte de verdade só: o livro-razão.
- **R-EST-09:** `solicitado_em` nasce com o pedido; `enviado_em` e `recebido_em`
  são exigidos por CHECK quando o status os implica.
- Pedido cancelado mantém o que já chegou; desfazer recebimento é estorno.

## Adendo — Fase 4d (2026-12-14, migration 0245)

- **Alerta é ESTADO, não evento.** `estoque_alertas` guarda o alerta aberto
  enquanto a condição vale e o fecha quando passa; o índice único parcial
  (um aberto por depósito+produto+tipo, ou depósito+lote+tipo) é o que garante
  "uma vez por cruzamento" (R-EST-10). Não publicamos `EstoqueAbaixoDoMinimo`
  no `event_log`: o único consumidor hoje é a Central, e evento sem handler
  registrado vira `done` e se perde.
- **Reconciliação, não gatilho no movimento.** `fn_estoque_reconciliar_alertas`
  compara o que vale agora (`fn_estoque_condicoes_alerta`) com o que está
  aberto. Roda no cron de 10 min e ao salvar um mínimo. Não pesa na venda nem na
  sessão, cobre o que muda sem movimento (mínimo editado, a data passando para a
  validade) e é idempotente.
- **Central na mesma transação.** O item de `agent_inbox_items` (kinds
  `estoque_abaixo_minimo` / `estoque_lote_validade`) nasce e é resolvido junto
  com o alerta. `inbox_item_id` fica sem FK (regra deste ADR); a função é a
  única que escreve os dois.
- **Mínimo por depósito.** `estoque_niveis` já é por `(deposito, produto)`:
  quando vier a central da rede (4f), cada depósito terá o seu.
- "Abaixo" é estrito (saldo < mínimo). A sugestão de compra repõe até o máximo
  ou, sem máximo, até 2× o mínimo — mesma regra no SQL e no TypeScript.

## Adendo — Fase 4e (2026-12-15, migration 0249)

- **Saldo do sistema fotografado NA CONTAGEM, não na abertura.** A clínica não
  para durante o inventário. Cada linha guarda o contado e o saldo do sistema no
  mesmo instante; ao concluir, o ajuste é `contado − saldo_na_contagem`, lançado
  por cima do saldo atual, então o que saiu depois da contagem continua valendo.
- **Um movimento `inventario` por linha com diferença**, motivo "Inventário nº N",
  idempotente por item (`inventario:<item>`), referência
  `estoque_inventario_item`. Nada é sobrescrito (R-EST-07). Não se reabre um
  inventário concluído: correção depois é ajuste com motivo.
- **Produto com lote conta por lote.** A parte "sem lote" (deixada pela venda sem
  saldo de lote, 4b) não existe na prateleira: a linha dela só aceita 0, e por isso
  o gatilho do movimento passa a aceitar `inventario` sem lote.
- **Contagem às cegas** é da tela: quem conta não vê o saldo do sistema; a
  revisão (gerente) vê contado × sistema × diferença em R$ antes de concluir.
- Concluir reconcilia os alertas da 0245 na mesma transação.

## Adendo — Fase 4f (2026-12-16, migration 0253): central da rede e transferências

- **Pedido, não movimento solto.** A loja pede no catálogo da CENTRAL; a guia tem
  número único por rede e passa por solicitado → aceito ("Receber pedido") →
  em separação → despachado → recebido (ou recusado/cancelado). Cada passo é uma
  função com a trava do lado certo (loja ou central), do estado e do papel.
- **R-EST-06.** `transferencia_saida` no despacho (a mercadoria fica "em trânsito"),
  por FEFO e sem lote vencido, sem deixar a central negativa (sem saldo = recusa);
  `transferencia_entrada` só no recebimento CONFERIDO, linha a linha, ≤ enviado.
  A diferença fica na linha e o pedido sai `divergente` — a central é avisada.
- **Custo.** A transferência não é cobrada: a entrada na loja leva o custo médio da
  central no momento da saída + o frete rateado pelo valor de cada linha (custo de
  aquisição). Frete zero = custo da central.
- **Produto de duas orgs.** O pedido usa o produto da central; no recebimento, o
  produto da loja vem do vínculo (`estoque_produto_vinculos`), ou do SKU, ou do
  nome, ou é criado com os dados da central — uma vez só.
- **FK.** `network_id` é carimbo sem FK (como `inbox_item_id`): o estoque não
  depende da tabela da rede, só da função `fn_rede_central_da_org`. As FKs de
  `estoque_*` continuam só para `estoque_*`, catálogo, organizations e auth.users.
- **Avisos.** Cada passo, na mesma transação: linha do tempo
  (`estoque_transferencia_eventos`), aviso na Central da org que precisa agir
  (kind `estoque_transferencia`; o anterior do pedido é resolvido) e evento
  `estoque_transferencia.status` no event_log, cujo consumidor manda o e-mail
  (gerentes e donos; na loja, também quem pediu). E-mail é canal a mais: sem
  Resend configurado, o aviso na Central continua.
- **RLS.** A loja e a central do pedido leem (as duas com o módulo); outra loja da
  mesma rede não vê. Escrita só pelas funções.

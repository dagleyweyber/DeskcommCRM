import { describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";

/**
 * VARREDURA de `security definer` no schema public (issue #128).
 *
 * ## O defeito que fez este arquivo existir
 *
 * `baseline.sql` tem, por paridade com o Supabase:
 *
 *     ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
 *       GRANT ALL ON FUNCTIONS TO anon;      (e a irmã, TO authenticated)
 *
 * Ele vale para toda função criada DEPOIS dele — ou seja, para **todo apêndice
 * novo**, que por construção nasce no fim do arquivo — e concede um grant
 * DIRETO, que `revoke all ... from public` não remove. Copiar as duas linhas
 * padrão de uma função antiga, que é o que qualquer pessoa faz, produz função
 * exposta. O produto é self-host e o kit aplica SÓ o baseline: uma migration
 * com os revokes certos não protege ninguém se o apêndice não os repetir.
 *
 * ## Por que uma varredura, e não mais uma lista
 *
 * O gate anterior (`gov-hardening-anon-definer.test.ts`) prova o revoke numa
 * lista FIXA de 6 funções. Ele continua valendo — prova o `permission denied`
 * sob role anon real, que é evidência de comportamento, mais forte do que ler
 * catálogo. Mas lista fixa não cobre função nova: no dia em que este arquivo
 * foi escrito, **8 das 25** definer de public tinham EXECUTE para anon e os
 * seis gates obrigatórios estavam verdes. Entre elas
 * `fn_publish_ai_agent_version`, que ESCREVE e recebe o org por argumento sem
 * checar membership.
 *
 * ## As duas regras, e por que são duas
 *
 * `anon` e `authenticated` correm riscos diferentes, então uma regra só não
 * serve — e fundi-las esconderia qual das duas está de fato vigiada:
 *
 *   - **anon**: nenhuma definer de public executável. Sem exceção. É a anon key
 *     que vai para o browser; qualquer definer aqui é RPC pública do PostgREST.
 *   - **authenticated**: definer **volátil** (a que pode escrever) só continua
 *     executável se houver call site com a sessão do usuário. Sem isso, o grant
 *     é superfície morta que permite escrita cross-tenant — usuário logado no
 *     tenant A chamando a função com o org do tenant B.
 *
 * Definer **estável** (só lê) não entra na segunda regra de propósito: os
 * helpers de RLS (`fn_user_org_ids`, `fn_can_view_lead`, …) são avaliados
 * dentro das policies com o papel de quem consulta, então `authenticated`
 * PRECISA de EXECUTE neles. Proibi-los quebraria toda leitura logada.
 */

/** Uma exceção só existe com razão escrita — entrada sem razão é dívida muda. */
interface Excecao {
  readonly fn: string;
  readonly razao: string;
}

/**
 * Vazia, e é para continuar assim. Se você precisa expor uma definer à anon,
 * o caminho é uma função `security invoker` com policy — não uma exceção aqui.
 */
const ANON_PERMITIDO: readonly Excecao[] = [];

/**
 * Definer volátil que `authenticated` PRECISA chamar, com o call site nomeado.
 * Cada uma foi verificada em `app/`, `lib/` e `workers/`: só entra quem é
 * chamada com o client de sessão do usuário, nunca com o de service role.
 */
const AUTHENTICATED_PERMITIDO: readonly Excecao[] = [
  {
    fn: "emit_event(text,text,uuid,jsonb,jsonb,uuid)",
    razao:
      "Server Actions chamam com a sessão do usuário " +
      "(app/actions/settings/updateProfile.ts, updateTenant.ts).",
  },
  {
    fn: "fn_conversation_assign(uuid,uuid,uuid,text,uuid,boolean)",
    razao:
      "Rotas de claim/release/transfer chamam com a sessão do usuário " +
      "(app/api/v1/conversations/[id]/*). A função faz a própria checagem de " +
      "membership e papel.",
  },
  {
    fn: "fn_clinica_criar_venda(uuid,jsonb)",
    razao:
      "POST /api/v1/clinica/vendas chama com a sessão do usuário. As tabelas de " +
      "venda não têm INSERT para authenticated de propósito (preço sai do banco); " +
      "a função confere sessão, módulo, papel e org (fn_clinica_exigir_acesso). Migration 0229.",
  },
  {
    fn: "fn_clinica_completar_cadastro_cliente(uuid,uuid,jsonb)",
    razao:
      "POST /api/v1/clinica/vendas chama com a sessão do usuário, antes de fn_clinica_criar_venda. " +
      "Grava nome completo, CEP e telefone (só se o contato não tem) do cliente da venda; confere " +
      "sessão, módulo, papel e org (fn_clinica_exigir_acesso). Migration 0255.",
  },
  {
    fn: "fn_clinica_meta_definir(uuid,date,bigint,bigint)",
    razao:
      "PUT /api/v1/clinica/vendas/meta chama com a sessão do usuário. Grava a meta do mês da " +
      "unidade (upsert); confere sessão, módulo, papel ≥ gerente e org (fn_clinica_exigir_acesso). " +
      "Migration 0259.",
  },
  {
    fn: "fn_clinica_caixa_abrir(uuid,bigint)",
    razao:
      "POST /api/v1/clinica/caixa/abrir chama com a sessão do usuário. Abre o caixa de hoje da unidade (atendente+). Confere sessão, módulo, papel e org " +
      "(fn_clinica_exigir_acesso). Migration 0260.",
  },
  {
    fn: "fn_clinica_caixa_movimentar(uuid,uuid,text,bigint,text,text,text)",
    razao:
      "POST /api/v1/clinica/caixa/[id]/movimentos chama com a sessão do usuário. Lança entrada, saída ou sangria no caixa aberto (atendente+). Confere sessão, módulo, papel e org " +
      "(fn_clinica_exigir_acesso). Migration 0260.",
  },
  {
    fn: "fn_clinica_caixa_movimento_excluir(uuid,uuid)",
    razao:
      "DELETE /api/v1/clinica/caixa/movimentos/[id] chama com a sessão do usuário. Exclusão lógica de movimento do caixa aberto (atendente+). Confere sessão, módulo, papel e org " +
      "(fn_clinica_exigir_acesso). Migration 0260.",
  },
  {
    fn: "fn_clinica_caixa_fechar(uuid,uuid,bigint,text)",
    razao:
      "POST /api/v1/clinica/caixa/[id]/fechar chama com a sessão do usuário. Fecha o caixa com a contagem e congela o resumo (atendente+). Confere sessão, módulo, papel e org " +
      "(fn_clinica_exigir_acesso). Migration 0260.",
  },
  {
    fn: "fn_clinica_caixa_reabrir(uuid,uuid,text)",
    razao:
      "POST /api/v1/clinica/caixa/[id]/reabrir chama com a sessão do usuário. Reabre o último caixa fechado, com motivo (gerente+). Confere sessão, módulo, papel e org " +
      "(fn_clinica_exigir_acesso). Migration 0260.",
  },
  {
    fn: "fn_clinica_conferencia_acao(uuid,uuid[],text,text)",
    razao:
      "POST /api/v1/clinica/conferencia chama com a sessão do usuário: conferir em lote, apontar divergência, responder, desfazer; grava a trilha de auditoria e o aviso da Central. Confere sessão, módulo e a capacidade (fn_clinica_financeiro_acesso: equipe financeira, " +
      "gerente ou dono). Migration 0261.",
  },
  {
    fn: "fn_clinica_financeiro_membro_definir(uuid,uuid,boolean)",
    razao:
      "PUT /api/v1/clinica/conferencia/equipe chama com a sessão do dono: põe/tira alguém da equipe financeira. Confere sessão, módulo e a capacidade (fn_clinica_financeiro_acesso: equipe financeira, " +
      "gerente ou dono). Migration 0261.",
  },
  {
    fn: "fn_clinica_aprovar_desconto_venda(uuid,uuid,text)",
    razao:
      "POST /api/v1/clinica/vendas/[id]/aprovar com a sessão do usuário. Confere " +
      "papel ≥ gerente e o limite de desconto DO aprovador (R-DES-01). Migration 0229.",
  },
  {
    fn: "fn_clinica_cancelar_venda(uuid,uuid,text)",
    razao:
      "POST /api/v1/clinica/vendas/[id]/cancelar com a sessão do usuário. Confere " +
      "papel ≥ gerente, motivo e estado. Migration 0229.",
  },
  {
    fn: "fn_clinica_publicar_modelo_contrato(uuid,uuid)",
    razao:
      "POST /api/v1/clinica/contratos/modelos/[id]/publicar com a sessão do usuário. " +
      "Confere papel = dono; a policy de versões barra status publicada para quem escreve direto. Migration 0230.",
  },
  {
    fn: "fn_clinica_registrar_contrato(uuid,uuid,uuid,uuid,text,integer)",
    razao:
      "POST /api/v1/clinica/vendas/[id]/contrato com a sessão do usuário, depois de subir o PDF. " +
      "clinica_contratos não tem INSERT para authenticated; a função confere papel, venda, versão " +
      "publicada e que o objeto <org>/<venda>/<sha256>.pdf existe no bucket. Migration 0230.",
  },
  {
    fn: "fn_clinica_contrato_enviar(uuid,uuid,uuid,uuid,text)",
    razao:
      "POST /api/v1/clinica/contratos/[id]/enviar com a sessão do usuário. As tabelas de assinatura " +
      "não têm escrita para authenticated; a função confere papel, contrato, número conectado da org " +
      "e conversa do mesmo contato. Recebe só o HASH do token. Migration 0231.",
  },
  {
    fn: "fn_clinica_contrato_envio_resultado(uuid,uuid,uuid,text)",
    razao:
      "A mesma rota de envio grava o id da mensagem ou o erro, com a sessão do usuário. Confere papel " +
      "e org; o trigger de guarda impede reescrever evidência. Migration 0231.",
  },
  {
    fn: "fn_clinica_pacote_congelar(uuid,uuid,text)",
    razao:
      "POST /api/v1/clinica/pacotes/[id]/congelar com a sessão do usuário. Pacotes não têm escrita " +
      "para authenticated; a função confere gerente+, módulo, org, motivo e estado (R-PAC-06). Migration 0232.",
  },
  {
    fn: "fn_clinica_pacote_descongelar(uuid,uuid,text)",
    razao:
      "POST /api/v1/clinica/pacotes/[id]/descongelar com a sessão do usuário. Gerente+, motivo; a " +
      "validade só avança pelos dias congelados até o máximo do pacote. Migration 0232.",
  },
  {
    fn: "fn_clinica_pacote_prorrogar(uuid,uuid,integer,text)",
    razao:
      "POST /api/v1/clinica/pacotes/[id]/prorrogar com a sessão do usuário. Gerente+, motivo, dias " +
      "1..3650 (R-PAC-05). Migration 0232.",
  },
  {
    fn: "fn_clinica_pacote_ajustar(uuid,uuid,integer,text)",
    razao:
      "POST /api/v1/clinica/pacotes/saldos/[id]/ajustar com a sessão do usuário. Gerente+, motivo; " +
      "grava movimento 'ajuste' e recusa saldo negativo (R-PAC-09). Migration 0232.",
  },
  {
    fn: "fn_clinica_migracao_preparar(uuid,jsonb)",
    razao:
      "POST /api/v1/clinica/migracao/lotes com a sessão do usuário. Gerente+ com o módulo; cria o lote em " +
      "conferência (área de preparação), não cria pacote. Migration 0266.",
  },
  {
    fn: "fn_clinica_migracao_definir_contato(uuid,uuid,uuid)",
    razao:
      "POST /api/v1/clinica/migracao/itens/[id]/contato com a sessão do usuário. Gerente+; contato da " +
      "própria org, lote em conferência. Migration 0266.",
  },
  {
    fn: "fn_clinica_migracao_gravar(uuid,uuid)",
    razao:
      "POST /api/v1/clinica/migracao/lotes/[id]/gravar com a sessão do usuário. Gerente+; reconfere cada " +
      "item e grava os pacotes de origem 'migracao' numa transação. Migration 0266.",
  },
  {
    fn: "fn_clinica_migracao_desfazer(uuid,uuid,text)",
    razao:
      "POST /api/v1/clinica/migracao/lotes/[id]/desfazer com a sessão do usuário. Gerente+, motivo; " +
      "cancela (não apaga) e recusa pacote já usado. Migration 0266.",
  },
  {
    fn: "fn_estoque_entrada(uuid,jsonb)",
    razao:
      "POST /api/v1/clinica/estoque/entradas com a sessão do usuário. Atendente+ com o módulo clinica_estoque " +
      "(fn_estoque_exigir_acesso); idempotente por (org, idempotency_key). Migration 0240.",
  },
  {
    fn: "fn_estoque_ajustar(uuid,jsonb)",
    razao:
      "POST /api/v1/clinica/estoque/ajustes com a sessão do usuário. Gerente+, motivo; ajuste/perda manual " +
      "não deixa saldo negativo (R-EST-07). Migration 0240.",
  },
  {
    fn: "fn_estoque_estornar(uuid,uuid,text)",
    razao:
      "POST /api/v1/clinica/estoque/movimentos/[id]/estornar com a sessão do usuário. Gerente+, motivo; " +
      "movimento oposto, uma vez só (índice único). Migration 0240.",
  },
  {
    fn: "fn_estoque_salvar_ficha(uuid,uuid,jsonb)",
    razao:
      "PUT /api/v1/clinica/estoque/fichas/[servico] com a sessão do usuário. Gerente+ com o módulo clinica_estoque; " +
      "só serviço e insumo da própria org. Migration 0241.",
  },
  {
    fn: "fn_estoque_fornecedor_salvar(uuid,uuid,jsonb)",
    razao: "POST/PATCH /api/v1/clinica/estoque/fornecedores com a sessão do usuário. Gerente+ com o módulo clinica_estoque. Migration 0242.",
  },
  {
    fn: "fn_estoque_pedido_salvar(uuid,uuid,jsonb)",
    razao:
      "POST /api/v1/clinica/estoque/compras e PATCH /compras/[id] com a sessão do usuário. Gerente+; idempotente; " +
      "itens só no rascunho. Migration 0242.",
  },
  {
    fn: "fn_estoque_pedido_enviar(uuid,uuid)",
    razao: "POST /api/v1/clinica/estoque/compras/[id]/enviar com a sessão do usuário. Gerente+; só rascunho. Migration 0242.",
  },
  {
    fn: "fn_estoque_pedido_cancelar(uuid,uuid,text)",
    razao: "POST /api/v1/clinica/estoque/compras/[id]/cancelar com a sessão do usuário. Gerente+, motivo. Migration 0242.",
  },
  {
    fn: "fn_estoque_pedido_receber(uuid,uuid,jsonb)",
    razao:
      "POST /api/v1/clinica/estoque/compras/[id]/receber com a sessão do usuário. Atendente+; movimento compra; " +
      "não recebe além do pedido; idempotente. Migration 0242.",
  },
  {
    fn: "fn_estoque_nivel_salvar(uuid,uuid,numeric,numeric)",
    razao:
      "PUT /api/v1/clinica/estoque/niveis/[produto] com a sessão do usuário. Gerente+ com o módulo clinica_estoque; " +
      "só produto ativo da própria org; reconcilia os alertas da org na hora. Migration 0245.",
  },
  {
    fn: "fn_estoque_inventario_abrir(uuid,jsonb)",
    razao: "POST /api/v1/clinica/estoque/inventarios com a sessão do usuário. Gerente+; um aberto por depósito; idempotente. Migration 0249.",
  },
  {
    fn: "fn_estoque_inventario_contar(uuid,uuid,jsonb)",
    razao:
      "POST /api/v1/clinica/estoque/inventarios/[id]/contagem com a sessão do usuário. Atendente+; só inventário aberto " +
      "da própria org; fotografa o saldo do sistema. Migration 0249.",
  },
  {
    fn: "fn_estoque_inventario_concluir(uuid,uuid)",
    razao:
      "POST /api/v1/clinica/estoque/inventarios/[id]/concluir com a sessão do usuário. Gerente+; movimento inventario " +
      "por diferença, idempotente por item. Migration 0249.",
  },
  {
    fn: "fn_estoque_inventario_cancelar(uuid,uuid,text)",
    razao: "POST /api/v1/clinica/estoque/inventarios/[id]/cancelar com a sessão do usuário. Gerente+, motivo. Migration 0249.",
  },
  {
    fn: "fn_estoque_transferencia_solicitar(uuid,jsonb)",
    razao:
      "POST /api/v1/clinica/estoque/transferencias com a sessão do usuário. Atendente+ da LOJA; a org precisa " +
      "estar numa rede como franqueado; produtos do catálogo da central; idempotente. Migration 0253.",
  },
  {
    fn: "fn_estoque_transferencia_aceitar(uuid,uuid)",
    razao: "POST .../transferencias/[id]/aceitar com a sessão do usuário. Atendente+ da CENTRAL do pedido; só 'solicitado'. Migration 0253.",
  },
  {
    fn: "fn_estoque_transferencia_separar(uuid,uuid)",
    razao: "POST .../transferencias/[id]/separar com a sessão do usuário. Atendente+ da CENTRAL do pedido; só 'aceito'. Migration 0253.",
  },
  {
    fn: "fn_estoque_transferencia_despachar(uuid,uuid,jsonb)",
    razao:
      "POST .../transferencias/[id]/despachar com a sessão do usuário. Atendente+ da CENTRAL; saída FEFO no " +
      "depósito da central, sem deixar saldo negativo; idempotente por item. Migration 0253.",
  },
  {
    fn: "fn_estoque_transferencia_receber(uuid,uuid,jsonb)",
    razao:
      "POST .../transferencias/[id]/receber com a sessão do usuário. Atendente+ da LOJA do pedido; conferência " +
      "de todas as linhas (≤ enviado); entrada no depósito da loja, idempotente por linha. Migration 0253.",
  },
  {
    fn: "fn_estoque_transferencia_cancelar(uuid,uuid,text)",
    razao: "POST .../transferencias/[id]/cancelar com a sessão do usuário. Atendente+ da LOJA, motivo; só 'solicitado'. Migration 0253.",
  },
  {
    fn: "fn_estoque_transferencia_recusar(uuid,uuid,text)",
    razao: "POST .../transferencias/[id]/recusar com a sessão do usuário. Gerente+ da CENTRAL, motivo; antes do despacho. Migration 0253.",
  },
  {
    fn: "fn_clinica_sessao_registrar(uuid,jsonb)",
    razao:
      "POST /api/v1/clinica/sessoes com a sessão do usuário. clinica_sessoes e o livro-razão não têm " +
      "escrita para authenticated; a função confere atendente+, módulo, org, pacote (ativo, não vencido, " +
      "não congelado), saldo, agendamento e idempotência (R-PAC-03/04/05/06). Migration 0233.",
  },
  {
    fn: "fn_clinica_sessao_marcar_pedido(uuid,uuid,uuid,uuid,uuid,text)",
    razao:
      "A mesma rota grava o pedido de confirmação enviado (ou a falha), com a sessão do usuário. Confere " +
      "papel, org e que a conversa é do contato da sessão. Migration 0233.",
  },
  {
    fn: "fn_clinica_sessao_confirmar_presencial(uuid,uuid,text)",
    razao:
      "POST /api/v1/clinica/sessoes/[id]/presencial com a sessão do usuário, depois de subir o PNG. " +
      "Confere papel, org e que o objeto existe no bucket com o nome do hash. Migration 0233.",
  },
  {
    fn: "fn_clinica_sessao_override(uuid,uuid,text)",
    razao:
      "POST /api/v1/clinica/sessoes/[id]/confirmar com a sessão do usuário. Gerente+, motivo, estado " +
      "(R-PAC-12). Migration 0233.",
  },
  {
    fn: "fn_clinica_sessao_estornar(uuid,uuid,text)",
    razao:
      "POST /api/v1/clinica/sessoes/[id]/estornar com a sessão do usuário. Gerente+, motivo; devolve a " +
      "sessão ao saldo por movimento 'estorno' (R-PAC-07). Migration 0233.",
  },
  {
    fn: "fn_log_event(uuid,text,jsonb)",
    razao:
      "Chamada de dentro dos triggers de domínio; o grant a authenticated foi " +
      "declarado pela migration 0034 e não há call site de RPC para removê-lo " +
      "com segurança sem medir o disparo de cada trigger.",
  },
];

interface Definer {
  readonly assinatura: string;
  readonly anon: boolean;
  readonly authenticated: boolean;
  /** provolatile: 'v' volátil (pode escrever), 's' estável, 'i' imutável. */
  readonly volatilidade: string;
}

function inventario(): Definer[] {
  const out = sql(`
    select p.oid::regprocedure::text
           || '\t' || has_function_privilege('anon', p.oid, 'EXECUTE')::text
           || '\t' || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text
           || '\t' || p.provolatile::text
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.prosecdef
     order by 1;
  `);
  return out
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((linha) => {
      const [assinatura, anon, auth, vol] = linha.split("\t");
      return {
        assinatura: (assinatura ?? "").replace(/\s+/g, ""),
        anon: anon === "true",
        authenticated: auth === "true",
        volatilidade: vol ?? "",
      };
    });
}

describe("varredura: SECURITY DEFINER de public não fica exposta", () => {
  it("o inventário não vem vazio (guarda de vacuidade)", () => {
    // Sem isto, um `pg_proc` que deixasse de casar (schema renomeado, coluna
    // trocada de nome numa versão futura) faria as asserções abaixo passarem
    // por AUSÊNCIA de dado — instrumento cego devolvendo verde. O número é o
    // medido em 2026-08-05; a asserção é de ordem de grandeza, não de igualdade,
    // para não virar um contador que reprova a cada função nova.
    expect(inventario().length).toBeGreaterThanOrEqual(20);
  });

  it("nenhuma é executável por anon", () => {
    const permitidas = new Set(ANON_PERMITIDO.map((e) => e.fn));
    const expostas = inventario()
      .filter((f) => f.anon)
      .map((f) => f.assinatura)
      .filter((s) => !permitidas.has(s));
    expect(
      expostas,
      "SECURITY DEFINER executável pela anon key (que vai para o browser). O " +
        "`revoke all ... from public` NÃO cobre o grant direto do ALTER DEFAULT " +
        "PRIVILEGES: acrescente `revoke execute on function ... from anon` no " +
        "apêndice do baseline E na migration.",
    ).toEqual([]);
  });

  it("nenhuma definer VOLÁTIL é executável por authenticated sem razão escrita", () => {
    const permitidas = new Set(AUTHENTICATED_PERMITIDO.map((e) => e.fn));
    const expostas = inventario()
      .filter((f) => f.volatilidade === "v" && f.authenticated)
      .map((f) => f.assinatura)
      .filter((s) => !permitidas.has(s));
    expect(
      expostas,
      "SECURITY DEFINER que pode ESCREVER, executável por qualquer usuário " +
        "logado de qualquer tenant. Se o único call site usa o client de " +
        "service role, revogue de authenticated; se a sessão do usuário chama " +
        "de fato, declare em AUTHENTICATED_PERMITIDO com o call site nomeado.",
    ).toEqual([]);
  });

  it("as exceções declaradas ainda existem e ainda são exceção", () => {
    // Duas mortes possíveis desta lista, e cada uma engana de um jeito:
    // entrada de função que sumiu vira ruído que ninguém ousa apagar; entrada
    // de função que JÁ foi revogada mente dizendo "isto é aceito" sobre algo
    // que já está resolvido.
    const inv = inventario();
    const porAssinatura = new Map(inv.map((f) => [f.assinatura, f]));

    for (const { fn } of AUTHENTICATED_PERMITIDO) {
      const alvo = porAssinatura.get(fn);
      expect(alvo, `exceção para função inexistente: ${fn}`).toBeDefined();
      expect(
        alvo?.authenticated,
        `saiu da exceção: ${fn} já não tem EXECUTE para authenticated — remova de AUTHENTICATED_PERMITIDO`,
      ).toBe(true);
    }

    for (const { fn } of ANON_PERMITIDO) {
      expect(
        porAssinatura.get(fn)?.anon,
        `saiu da exceção: ${fn} já não tem EXECUTE para anon — remova de ANON_PERMITIDO`,
      ).toBe(true);
    }
  });

  it("service_role continua com EXECUTE nas de escrita (probe positivo)", () => {
    // Sem este caso, revogar de TODO MUNDO passaria nos três primeiros — o
    // jeito trivial de deixar a varredura verde é quebrar a ingestão.
    const escrita = [
      "public.fn_upsert_wa_contact(uuid, text, text, text, text, text)",
      "public.fn_upsert_wa_conversation(uuid, uuid, uuid)",
      "public.fn_mark_conversation_message(uuid, text, text, timestamptz)",
      "public.fn_publish_ai_agent_version(uuid, uuid, uuid)",
      "public.activate_kb_version(uuid, uuid)",
    ];
    const semExecute = escrita.filter(
      (assinatura) =>
        sql(
          `select has_function_privilege('service_role', '${assinatura}'::regprocedure, 'EXECUTE');`,
        ) !== "t",
    );
    expect(semExecute, "service_role perdeu EXECUTE — a ingestão para de funcionar").toEqual([]);
  });
});

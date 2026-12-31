import type { Icon as PhosphorIcon } from "@phosphor-icons/react";

import { decidirRotaDoPerfilFinanceiro, ehPerfilFinanceiro, papelNoDominio } from "@/lib/auth/perfil-financeiro";
import { ROLE_RANK, type Role } from "@/lib/auth/types";
import { temModulo, type ModuloClinica } from "@/lib/clinica/modulos";
import {
  Bell,
  BookOpen,
  Brain,
  Buildings,
  Calendar,
  ChartBar,
  ChartLineUp,
  ClipboardText,
  ClockCountdown,
  ClockCounterClockwise,
  FileText,
  Flag,
  FlowArrow,
  Funnel,
  Gauge,
  Inbox,
  Kanban,
  Key,
  Lightbulb,
  ListChecks,
  Lock,
  Plugs,
  PlugsConnected,
  PuzzlePiece,
  Receipt,
  CashRegister,
  Checks,
  Robot,
  ScalesSimple,
  ShieldCheck,
  PaperPlaneTilt,
  Signpost,
  Storefront,
  Tag,
  Megaphone,
  Package,
  CalendarCheck,
  UserCheck,
  UserCircle,
  Users,
  UsersThree,
  Warehouse,
  WebhooksLogo,
  CurrencyDollar,
  Bank,
  Target,
  TrendUp,
  CreditCard,
  HandCoins,
  PresentationChart,
  WhatsappLogo,
  UploadSimple,
} from "@/lib/ui/icons";

/**
 * Registro de navegação — a ÚNICA lista de destinos do app do tenant.
 *
 * Antes disto, três listas descreviam o mesmo conjunto e divergiam: `NAV_ITEMS`
 * no Sidebar, `LINKS` no hub de Configurações e `TABS` na área de IA. Sete telas
 * só eram alcançáveis por dentro da própria seção e uma não tinha link nenhum.
 *
 * Sidebar, hubs e a paleta ⌘K são PROJEÇÕES puras deste array — nenhum deles
 * decide o que existe, só desenha o que sai daqui. Tela nova aparece nos três
 * sem editar três arquivos, e `tests/unit/navegacao-completude.test.ts` reprova
 * o CI se uma rota nascer fora daqui.
 *
 * Doutrina: docs/doctrine/sistema-vivo.md — "por qual porta se chega até mim?"
 */

export type NavGroupId =
  | "atendimento"
  | "crm"
  | "clinica"
  | "financeiro"
  | "ia"
  | "canais"
  | "analise"
  | "organizacao";

export interface NavGroup {
  id: NavGroupId;
  label: string;
  /**
   * Hub do grupo, quando ele tem telas demais para caber no sidebar.
   * O rótulo é declarado junto do href porque não é derivável: "Ver tudo em IA"
   * é útil, "Ver tudo em Organização" seria gratuito quando a tela já se chama
   * Configurações e o usuário a conhece por esse nome.
   */
  hub?: { href: string; label: string };
}

export interface NavDestination {
  href: string;
  label: string;
  /** Aparece no card do hub e é texto buscável no ⌘K. Nunca vazio. */
  description: string;
  icon: PhosphorIcon;
  group: NavGroupId;
  /** Obrigatória em grupo com hub — é o agrupamento por jornada dentro dele. */
  section?: string;
  /** Ausente = viewer. Ver a regra de escolha abaixo. */
  minRole?: Role;
  /** Ausente = só no hub. `true` = uso diário, sobe para o sidebar. */
  sidebar?: boolean;
  healthDot?: boolean;
  /**
   * Tela de módulo contratado (ADR-0003, trava 3). Presente = só aparece se a
   * org ativa tem o módulo — para TODO mundo, inclusive o admin da plataforma
   * em impersonate: mostrar a porta de algo que a org não tem só leva a um 404.
   * Esconder não protege: a página e a API têm o próprio gate.
   */
  module?: ModuloClinica;
}

/**
 * Grupos por OBJETIVO, na ordem de uso: o que se abre toda hora primeiro, o que
 * se ajusta uma vez por mês por último.
 *
 * "Análise" e não "Observabilidade": quem instala isto numa VPS é dono de PME,
 * não engenheiro. E configurar o sistema (grupo IA) é atividade diferente de
 * observar o sistema funcionando (grupo Análise) — por isso Evolução da IA mora
 * aqui, e não junto dos agentes.
 *
 * Hub só onde o grupo passa de 4 telas. Abaixo disso ele cabe inteiro no
 * sidebar, e um hub de 3 itens seria só um clique a mais para chegar onde já
 * dava para chegar.
 */
export const NAV_GROUPS: NavGroup[] = [
  { id: "atendimento", label: "Atendimento" },
  { id: "crm", label: "CRM" },
  // Módulos Clínica (ADR-0003): só aparece para org que contratou — grupo sem
  // item visível some do sidebar.
  { id: "clinica", label: "Clínica" },
  { id: "financeiro", label: "Financeiro" },
  { id: "ia", label: "Agente de IA", hub: { href: "/app/ai", label: "Ver tudo em IA" } },
  { id: "canais", label: "Canais" },
  { id: "analise", label: "Análise" },
  {
    id: "organizacao",
    label: "Organização",
    hub: { href: "/app/settings", label: "Configurações" },
  },
];

/**
 * Grupo cujo hub vive no RODAPÉ fixo do sidebar, fora da área que rola.
 *
 * Medido em tela (1280×768, o notebook comum): com todos os grupos na área
 * rolável, o conteúdo dava 1019px contra 663px visíveis — Configurações ficava
 * fora da dobra em TODAS as alturas testadas, inclusive 1080px. É o item que
 * mais se procura quando não se acha algo; deixá-lo dependendo de scroll
 * recriaria, em outra forma, o problema que esta reorganização veio resolver.
 */
export const GRUPO_NO_RODAPE: NavGroupId = "organizacao";

/**
 * Como `minRole` foi escolhido — medido tela a tela, não estimado:
 *
 *   1. A página redireciona por papel?  → usa esse papel. Assim a navegação
 *      nunca mostra um link que morre em /403.
 *   2. Não redireciona, mas a navegação antiga já filtrava? → mantém o filtro
 *      antigo, para esta mudança reorganizar sem alterar quem vê o quê.
 *   3. Nenhum dos dois → viewer.
 *
 * `ROLE_RANK` só distingue papel dentro do tenant; capacidade interna da tela
 * (`canShare` em Respostas rápidas, `canCompare` em Desempenho) NÃO é porta
 * fechada e por isso não vira `minRole`.
 */
export const NAV_DESTINATIONS: NavDestination[] = [
  // ---- Atendimento — onde o operador passa o dia ----
  {
    href: "/app/inbox",
    label: "Inbox",
    description: "As conversas de WhatsApp, com você e a IA atendendo lado a lado.",
    icon: Inbox,
    group: "atendimento",
    sidebar: true,
  },
  {
    href: "/app/radar",
    label: "Radar",
    description: "Quem esfriou e ainda está aberto — o que corre risco de morrer sem resposta.",
    icon: ClockCountdown,
    group: "atendimento",
    sidebar: true,
  },
  {
    // Renomeado de "Templates": estes são scripts do atendente, consumidos pelo
    // Composer do inbox. O nome "Templates" fica livre para os da Meta (HSM),
    // onde é o termo técnico correto.
    href: "/app/templates",
    label: "Respostas rápidas",
    description: "Scripts salvos para responder mais rápido, seus ou da equipe.",
    icon: FileText,
    group: "atendimento",
    sidebar: true,
  },
  {
    // Núcleo (Fase 1, sem Google Calendar) — ver o plano desta sessão.
    href: "/app/agenda",
    label: "Agenda",
    description: "Compromissos marcados com contatos — quem, quando e com qual dono.",
    icon: Calendar,
    group: "atendimento",
    sidebar: true,
  },

  // ---- Clínica — módulos contratados (ADR-0003) ----
  {
    href: "/app/clinica/catalogo",
    label: "Catálogo da clínica",
    description: "Pacotes de sessões, produtos e regras de venda (desconto por papel, validade).",
    icon: Package,
    group: "clinica",
    sidebar: true,
    module: "clinica_pacotes",
  },
  {
    href: "/app/clinica/vendas",
    label: "Vendas da clínica",
    description: "Pacotes e produtos vendidos: situação, aprovação de desconto e cancelamento.",
    icon: Receipt,
    group: "clinica",
    sidebar: true,
    module: "clinica_pacotes",
  },
  {
    href: "/app/clinica/caixa",
    label: "Caixa do dia",
    description: "Abrir e fechar o caixa: recebido por forma de pagamento, sangria, saídas e mensagem de fechamento ao gestor.",
    icon: CashRegister,
    group: "clinica",
    sidebar: true,
    module: "clinica_pacotes",
    minRole: "agent",
  },
  {
    href: "/app/clinica/conferencia",
    label: "Conferência de vendas",
    description: "Extrato linha a linha de cada pagamento para o financeiro conferir com banco e maquininha; divergências com resposta da unidade e histórico auditável.",
    icon: Checks,
    group: "clinica",
    sidebar: true,
    module: "clinica_pacotes",
  },
  {
    href: "/app/clinica/pacotes",
    label: "Pacotes dos clientes",
    description: "Saldo de sessões por cliente, validade, congelamento e histórico.",
    icon: ClipboardText,
    group: "clinica",
    sidebar: true,
    module: "clinica_pacotes",
  },
  {
    href: "/app/clinica/migracao",
    label: "Migração de pacotes",
    description: "Trazer contratos ativos e saldo de sessões de outro sistema (Zandu, Uno): conferir, gravar e desfazer.",
    icon: ClockCounterClockwise,
    group: "clinica",
    sidebar: true,
    module: "clinica_pacotes",
    minRole: "manager",
  },
  {
    href: "/app/clinica/sessoes",
    label: "Sessões a confirmar",
    description: "Sessões contestadas pelo cliente ou sem confirmação há mais de 24 h: confirmar ou estornar.",
    icon: ListChecks,
    group: "clinica",
    sidebar: true,
    module: "clinica_pacotes",
  },
  {
    href: "/app/clinica/contratos",
    label: "Modelos de contrato",
    description: "Texto do contrato com variáveis, versões publicadas e prévia em PDF.",
    icon: FileText,
    group: "clinica",
    sidebar: true,
    module: "clinica_pacotes",
  },
  {
    href: "/app/clinica/estoque",
    label: "Estoque",
    description: "Saldo de produtos e insumos, custo médio, lotes e validade; entradas, ajustes e perdas com motivo.",
    icon: Warehouse,
    group: "clinica",
    sidebar: true,
    module: "clinica_estoque",
  },

  // ---- Financeiro — módulo contratado ----
  {
    href: "/app/financeiro",
    label: "Lançamentos",
    description: "Contas a pagar e a receber do mês: lançar, marcar como pago, estornar e exportar.",
    icon: CurrencyDollar,
    group: "financeiro",
    sidebar: true,
    module: "financeiro",
  },
  {
    href: "/app/financeiro/painel",
    label: "Painel executivo",
    description: "EBITDA, margens, ponto de equilíbrio, orçado × realizado e ranking das unidades da rede.",
    icon: PresentationChart,
    group: "financeiro",
    sidebar: true,
    module: "financeiro",
  },
  {
    href: "/app/financeiro/agente",
    label: "Agente no WhatsApp",
    description: "Gestores perguntam saldo, contas a vencer e resultado pelo WhatsApp, num número privado do financeiro.",
    icon: WhatsappLogo,
    group: "financeiro",
    sidebar: true,
    module: "financeiro",
  },
  {
    href: "/app/financeiro/fluxo",
    label: "Fluxo de caixa",
    description: "Entradas e saídas por dia, realizadas e previstas, com saldo projetado e contas vencidas.",
    icon: TrendUp,
    group: "financeiro",
    sidebar: true,
    module: "financeiro",
  },
  {
    href: "/app/financeiro/dre",
    label: "DRE",
    description: "Resultado do ano por categoria e mês, em regime de caixa ou competência, com exportação para o contador.",
    icon: ChartBar,
    group: "financeiro",
    sidebar: true,
    module: "financeiro",
  },
  {
    href: "/app/financeiro/orcamento",
    label: "Orçamento",
    description: "Previsto por categoria e mês, comparado com o realizado.",
    icon: Target,
    group: "financeiro",
    sidebar: true,
    module: "financeiro",
  },
  {
    href: "/app/financeiro/cartoes",
    label: "Cartões",
    description: "Cartões de crédito da empresa e de sócios: compras por fatura, parcelas e pagamento da fatura.",
    icon: CreditCard,
    group: "financeiro",
    sidebar: true,
    module: "financeiro",
  },
  {
    href: "/app/financeiro/emprestimos",
    label: "Empréstimos",
    description: "Empréstimos e financiamentos: parcelas a pagar, juros separados da amortização e saldo devedor.",
    icon: HandCoins,
    group: "financeiro",
    sidebar: true,
    module: "financeiro",
  },
  {
    href: "/app/financeiro/cadastros",
    label: "Contas e categorias",
    description: "Contas bancárias e caixas, plano de contas e despesas recorrentes.",
    icon: Bank,
    group: "financeiro",
    sidebar: true,
    module: "financeiro",
  },
  {
    // Quem vê qual rede é decidido no banco (acesso dado em /admin/redes); a
    // tela explica quando a pessoa não tem acesso a nenhuma.
    href: "/app/financeiro/rede",
    label: "Consolidado da rede",
    description: "Todas as unidades da rede lado a lado, DRE da rede sem os valores entre unidades e conciliação.",
    icon: Storefront,
    group: "financeiro",
    sidebar: true,
    minRole: "admin",
    module: "financeiro",
  },
  {
    href: "/app/financeiro/importar",
    label: "Importar lançamentos",
    description: "Importar histórico de lançamentos a partir de planilha CSV.",
    icon: UploadSimple,
    group: "financeiro",
    minRole: "admin",
    module: "financeiro",
  },

  // ---- CRM — o funil ----
  {
    href: "/app/kanban",
    label: "Kanban",
    description: "O quadro de cards: onde cada negócio está no funil.",
    icon: Kanban,
    group: "crm",
    sidebar: true,
  },
  {
    href: "/app/contacts",
    label: "Contatos",
    description: "As pessoas do outro lado da conversa e seu histórico.",
    icon: Users,
    group: "crm",
    sidebar: true,
  },
  {
    // "Cliente" = became_customer_at preenchido (migration 0164): já comprou
    // (won automático) ou foi reconhecido na mão. Pedido do dono da agência
    // pra separar quem já é cliente de quem ainda é só contato/lead.
    href: "/app/customers",
    label: "Clientes",
    description: "Quem já comprou, ou foi marcado como cliente já existente — desde quando, quantas compras e LTV.",
    icon: UserCheck,
    group: "crm",
    sidebar: true,
  },
  {
    // Estava enterrado em Configurações e ninguém sabia que existia — o achado
    // que originou esta reorganização. A URL não muda; só o lugar na navegação.
    href: "/app/settings/tenant/pipelines",
    label: "Funis",
    description: "As etapas do seu funil, o vocabulário do negócio e os motivos de perda.",
    icon: Funnel,
    group: "crm",
    minRole: "manager",
    sidebar: true,
  },
  {
    // Tag nasce digitada em vários lugares e não havia onde ver nem arrumar
    // (migration 0264): renomear, juntar repetidas, apagar.
    href: "/app/settings/tags",
    label: "Tags",
    description: "Todas as tags em uso: quantos contatos e negócios têm cada uma. Renomeie, junte as repetidas e apague.",
    icon: Tag,
    // No hub de Configurações (Sua empresa): o grupo "crm" não tem hub, e fora
    // do sidebar a tela só aparecia na busca — o usuário não achou (2026-12-26).
    group: "organizacao",
    section: "Sua empresa",
    minRole: "manager",
  },
  {
    href: "/app/tasks",
    label: "Tarefas",
    description: "Lembretes e pendências, com ou sem negócio vinculado.",
    icon: ListChecks,
    group: "crm",
    sidebar: true,
  },

  // ---- Agente de IA — montar, ensinar, acompanhar ----
  {
    href: "/app/ai/agents",
    label: "Agentes",
    description: "Quem atende por você: instruções, modelo, ferramentas e publicação.",
    icon: Robot,
    group: "ia",
    section: "Montar o agente",
    minRole: "manager",
    sidebar: true,
  },
  {
    href: "/app/ai/followups",
    label: "Follow-ups",
    description: "Como o agente retoma uma conversa que esfriou, para nenhuma morrer no silêncio.",
    icon: FlowArrow,
    group: "ia",
    section: "Montar o agente",
    minRole: "manager",
    sidebar: true,
  },
  {
    href: "/app/ai/routers",
    label: "Roteadores",
    description: "Qual agente pega qual conversa, e quando o humano assume.",
    icon: Signpost,
    group: "ia",
    section: "Montar o agente",
    minRole: "manager",
    sidebar: true,
  },
  {
    href: "/app/ai/credentials",
    label: "Credenciais",
    description: "A chave do provedor de IA que os agentes usam para pensar.",
    icon: Key,
    group: "ia",
    section: "Montar o agente",
    minRole: "manager",
  },
  {
    // O sistema chama modelo em 23 lugares e, até esta tela, a escolha vivia
    // espalhada por três pilhas de código e sete variáveis de ambiente — não
    // havia onde responder "quem usa IA aqui, e com qual chave?".
    href: "/app/ai/providers",
    label: "Provedores",
    description: "Qual inteligência atende cada parte do sistema — e o que acontece se ela falhar.",
    icon: Plugs,
    group: "ia",
    section: "Montar o agente",
    minRole: "manager",
    // SEM `sidebar: true`, como as outras nove telas deste grupo. Adicionar as
    // duas telas novas à sidebar estourou a dobra em 900px — medido pelo e2e
    // `navegacao.spec.ts`, que existe justamente porque agrupar o menu o faz
    // crescer. Configurar provedor é tarefa de poucas vezes; o caminho é o hub
    // "Ver tudo em IA", igual a Credenciais, Conhecimento, Memória e Skills.
  },
  {
    href: "/app/ai/knowledge/sources",
    label: "Conhecimento",
    description: "Os materiais que o agente consulta antes de responder sobre o seu negócio.",
    icon: BookOpen,
    group: "ia",
    section: "Ensinar o agente",
    minRole: "manager",
  },
  {
    href: "/app/ai/memory",
    label: "Memória",
    description: "O que o agente já aprendeu sobre a sua operação e reaproveita.",
    icon: Brain,
    group: "ia",
    section: "Ensinar o agente",
    minRole: "manager",
  },
  {
    href: "/app/ai/skills",
    label: "Skills",
    description: "As ações que o agente pode executar sozinho durante o atendimento.",
    icon: PuzzlePiece,
    group: "ia",
    section: "Ensinar o agente",
    minRole: "manager",
  },
  {
    href: "/app/ai/cases",
    label: "Casos",
    description: "Os atendimentos que o agente conduziu, do início ao desfecho.",
    icon: ClipboardText,
    group: "ia",
    section: "Acompanhar o agente",
    minRole: "agent",
  },
  {
    href: "/app/ai/inbox",
    label: "Alertas",
    description: "O que a IA encontrou e precisa de uma decisão sua.",
    icon: Flag,
    group: "ia",
    section: "Acompanhar o agente",
  },
  {
    // Órfã: nenhum lugar do app linkava para cá. O flywheel gerava propostas de
    // melhoria do agente e a fila só era vista por quem soubesse a URL.
    href: "/app/ai/proposals",
    label: "Propostas",
    description: "Melhorias que a IA sugere para si mesma, esperando sua decisão.",
    icon: Lightbulb,
    group: "ia",
    section: "Acompanhar o agente",
  },
  {
    // A tela de Uso responde "quanto gastei". Esta responde a pergunta que não
    // tinha lugar nenhum: "o agente parou de responder, o que aconteceu?".
    // Antes da migration 0128 ela seria impossível de construir com honestidade
    // — llm_calls só registrava sucesso.
    href: "/app/ai/runs",
    label: "Execuções",
    description: "O que a IA fez — e, quando falhou, o que aconteceu e o que fazer.",
    icon: ListChecks,
    group: "ia",
    section: "Acompanhar o agente",
    minRole: "manager",
    // Idem: fora da sidebar para o menu não passar da dobra. Quem vem para cá
    // está diagnosticando, e chega pelo hub ou pelo link do aviso na Central.
  },
  {
    href: "/app/ai/usage",
    label: "Uso e orçamento",
    description: "Quanto a IA consumiu e qual é o teto de gasto do mês.",
    icon: Gauge,
    group: "ia",
    section: "Acompanhar o agente",
    minRole: "manager",
  },

  // ---- Canais — por onde as mensagens entram e saem ----
  {
    href: "/app/connections",
    label: "Conexões",
    // Cobre os DOIS caminhos desde o PR #105: número por QR e canal oficial da
    // Meta (com os templates dele), cada um numa aba. A descrição cita "oficial"
    // e "Meta" de propósito — é por esses nomes que se procura no ⌘K, e a busca
    // varre a descrição além do rótulo.
    description:
      "Seus números de WhatsApp: por QR ou canal oficial da Meta, com saúde, reconexão e templates.",
    icon: PlugsConnected,
    group: "canais",
    minRole: "admin",
    sidebar: true,
    healthDot: true,
  },
  {
    // Não tinha link nenhum no app inteiro: só se chegava digitando a URL.
    href: "/app/integrations/nuvemshop",
    label: "Nuvemshop",
    description: "Conecte a loja para trazer pedidos e clientes para dentro do CRM.",
    icon: Storefront,
    group: "canais",
    // A página não filtra por papel, mas as Server Actions de conectar e
    // desconectar exigem admin — mostrar a um viewer seria oferecer botão morto.
    minRole: "admin",
    sidebar: true,
  },
  {
    // Pedido do dono do produto: a integração de agenda mora junto das outras
    // conexões externas, em Canais. Era "Belle"; em 2026-11-21 virou "Integrações"
    // (Belle, Uno, Zandu — cada um é um cartão desta tela). GET é manager+;
    // conectar/sincronizar, admin.
    href: "/app/integrations",
    label: "Integrações",
    description:
      "Agenda do sistema da clínica (Belle, Uno, Zandu) e e-mail marketing (Brevo): o lead do formulário entra no funil com a tag da lista.",
    icon: CalendarCheck,
    group: "canais",
    minRole: "manager",
    sidebar: true,
  },
  {
    href: "/app/settings/integrations/meta-ads",
    label: "Meta Ads",
    description:
      "Conecte o Meta Ads pra mandar vendas automaticamente pro Conversions API e saber qual anúncio vendeu.",
    icon: Megaphone,
    group: "canais",
    // GET é manager+; POST/DELETE (conectar/desconectar) exigem admin na rota
    // — mesmo raciocínio da entrada da Nuvemshop acima.
    minRole: "manager",
    sidebar: true,
  },
  {
    // Pedido do dono da agência depois de criar seu primeiro template
    // aprovado: mandar pra uma lista de leads/contatos, não um de cada vez
    // abrindo conversa por conversa no Inbox.
    href: "/app/campaigns",
    label: "Campanhas",
    description: "Dispare um template aprovado pra uma tag ou etapa do funil inteira, com segurança contra banimento.",
    icon: PaperPlaneTilt,
    group: "canais",
    // Mesmo piso da RLS de escrita das tabelas — disparo em massa é ação de
    // gestor, mesmo raciocínio do `assign` em lote de leads.
    minRole: "manager",
    sidebar: true,
  },
  {
    href: "/app/webhooks",
    label: "Webhooks",
    description: "Avise outros sistemas quando algo acontecer aqui dentro.",
    icon: WebhooksLogo,
    group: "canais",
    minRole: "manager",
    sidebar: true,
  },

  // ---- Análise — olhar o sistema funcionando ----
  {
    href: "/app/metrics",
    label: "Desempenho",
    description: "Funil e performance por atendente nos últimos 30 dias.",
    icon: ChartBar,
    group: "analise",
    sidebar: true,
  },
  {
    // Observabilidade, não configuração: por isso não fica junto dos agentes.
    href: "/app/ai/evolution",
    label: "Evolução da IA",
    description: "Se o agente está melhorando, onde ele erra e o que falta ensinar.",
    icon: ChartLineUp,
    group: "analise",
    minRole: "manager",
    sidebar: true,
  },
  {
    href: "/app/audit",
    label: "Audit Log",
    description: "Quem fez o quê, quando — o histórico que não se apaga.",
    icon: ClockCounterClockwise,
    group: "analise",
    minRole: "manager",
    sidebar: true,
  },

  // ---- Organização — conta, empresa, acesso ----
  {
    href: "/app/settings/profile",
    label: "Perfil",
    description: "Seu nome, idioma, fuso horário e avatar.",
    icon: UserCircle,
    group: "organizacao",
    section: "Sua conta",
  },
  {
    href: "/app/settings/security",
    label: "Segurança",
    description: "Verificação em duas etapas, códigos de recuperação e sessões.",
    icon: ShieldCheck,
    group: "organizacao",
    section: "Sua conta",
  },
  {
    href: "/app/settings/notifications",
    label: "Notificações",
    description: "Por onde e sobre o quê você quer ser avisado.",
    icon: Bell,
    group: "organizacao",
    section: "Sua conta",
  },
  {
    href: "/app/team",
    label: "Equipe",
    description: "Quem trabalha aqui, com qual papel e quanta conversa cada um aguenta.",
    icon: UsersThree,
    group: "organizacao",
    section: "Sua empresa",
  },
  {
    // A porta que faltava (issue #144): rodízio de atendimento e restrição de
    // visibilidade existiam inteiros no backend e não tinham NENHUMA tela — só
    // dava para ligar com UPDATE à mão no banco.
    href: "/app/settings/atendimento",
    label: "Distribuição de atendimento",
    description: "Quem recebe cada cliente novo, e o que cada atendente enxerga.",
    icon: UsersThree,
    group: "organizacao",
    section: "Sua empresa",
    minRole: "manager",
  },
  {
    href: "/app/settings/tenant/agenda",
    label: "Agenda: salas e serviços",
    description: "Salas da clínica, horário de funcionamento, serviços (e em quais salas) e bloqueios da Agenda.",
    icon: Calendar,
    group: "organizacao",
    section: "Sua empresa",
    minRole: "manager",
  },
  {
    href: "/app/settings/tenant",
    label: "Organização",
    description: "Dados da empresa, retenção de dados e encarregado de LGPD.",
    icon: Buildings,
    group: "organizacao",
    section: "Sua empresa",
    minRole: "admin",
  },
  {
    href: "/app/settings/billing",
    label: "Billing",
    description: "Plano e cobrança.",
    icon: Receipt,
    group: "organizacao",
    section: "Sua empresa",
    minRole: "admin",
  },
  {
    href: "/app/lgpd/requests",
    label: "LGPD",
    description: "Pedidos de exportação e exclusão de dados feitos por clientes.",
    icon: ScalesSimple,
    group: "organizacao",
    section: "Dados e acesso",
    minRole: "admin",
  },
  {
    href: "/app/settings/api-tokens",
    label: "API Tokens",
    description: "Chaves para outro sistema conversar com o seu CRM.",
    icon: Lock,
    group: "organizacao",
    section: "Dados e acesso",
    minRole: "admin",
  },
];

/**
 * Único ponto de decisão de permissão da navegação.
 *
 * É o que dispensa os sete `usePermission()` que o Sidebar chamava em sequência
 * — hooks não rodam em laço condicional, então cada permissão exigia sua linha.
 * Como função pura, um `.filter()` resolve todas.
 */
export function canSee(
  d: NavDestination,
  isPlatformAdmin: boolean,
  role: Role | null,
  modules: readonly string[] = [],
): boolean {
  // Módulo vem ANTES do bypass do admin da plataforma: a org não contratou,
  // a tela não existe para ela — nem em impersonate.
  if (d.module && !temModulo(modules, d.module)) return false;
  if (isPlatformAdmin) return true;
  if (!role) return false;
  if (ehPerfilFinanceiro(role)) return perfilFinanceiroVe(d, role);
  return ROLE_RANK[role] >= ROLE_RANK[d.minRole ?? "viewer"];
}

/**
 * Perfil Financeiro (0282): a navegação usa a MESMA lista do proxy — item que o
 * perímetro barraria não aparece, então menu e bloqueio nunca divergem. Dentro
 * do módulo, o papel mínimo é o do papel traduzido para o domínio.
 */
function perfilFinanceiroVe(d: NavDestination, role: Role): boolean {
  if (decidirRotaDoPerfilFinanceiro(d.href, "GET").tipo !== "seguir") return false;
  if (!d.module) return true; // a própria conta: perfil e segurança
  const papel = papelNoDominio(role, d.module === "financeiro" ? "financeiro" : "clinica");
  return ROLE_RANK[papel] >= ROLE_RANK[d.minRole ?? "viewer"];
}

/** Projeção do sidebar: só o uso diário, agrupado, sem grupo vazio. */
export function sidebarGroups(
  isPlatformAdmin: boolean,
  role: Role | null,
  modules: readonly string[] = [],
): Array<{ group: NavGroup; items: NavDestination[] }> {
  return NAV_GROUPS.map((group) => ({
    group,
    items: NAV_DESTINATIONS.filter(
      (d) => d.group === group.id && d.sidebar && canSee(d, isPlatformAdmin, role, modules),
    ),
  })).filter((g) => g.items.length > 0);
}

/**
 * Projeção do hub: TODAS as telas do grupo — inclusive as que já estão no
 * sidebar. O hub é inventário, não sobra; é onde se descobre o que existe.
 *
 * A ordem das seções é a de primeira aparição no registro, então reordenar a
 * jornada é reordenar o array — não há uma segunda lista para manter em sincronia.
 */
export function hubSections(
  group: NavGroupId,
  isPlatformAdmin: boolean,
  role: Role | null,
  modules: readonly string[] = [],
): Array<{ section: string; items: NavDestination[] }> {
  const porSecao = new Map<string, NavDestination[]>();
  for (const d of NAV_DESTINATIONS) {
    if (d.group !== group || !canSee(d, isPlatformAdmin, role, modules)) continue;
    const secao = d.section ?? "";
    const atual = porSecao.get(secao);
    if (atual) atual.push(d);
    else porSecao.set(secao, [d]);
  }
  return [...porSecao.entries()].map(([section, items]) => ({ section, items }));
}

/** Projeção do ⌘K: todo destino visível, do sidebar ou não. */
export function searchable(
  isPlatformAdmin: boolean,
  role: Role | null,
  modules: readonly string[] = [],
): NavDestination[] {
  return NAV_DESTINATIONS.filter((d) => canSee(d, isPlatformAdmin, role, modules));
}

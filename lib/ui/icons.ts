/**
 * Canonical icon map. Toda feature importa daqui — não direto de @phosphor-icons/react.
 * ADR-05 (Spec 09 §12). Permite swap futuro sem big-bang refactor.
 *
 * Re-exporting from `@phosphor-icons/react/dist/ssr` so Server Components can
 * render icons without forcing the entire CSR React-context module client-side.
 * Client Components still get fully interactive icons (size/weight/color).
 */

export {
  // navigation (inbox icon = Tray in Phosphor)
  Tray as Inbox,
  ListChecks,
  CalendarBlank,
  Plugs,
  PlugsConnected,
  QrCode,
  Kanban,
  Users,
  UsersThree,
  Storefront,
  Robot,
  Sparkle,
  ShieldCheck,
  Gear,
  House,
  // admin platform
  Buildings,
  FlowArrow,
  ChatsCircle,
  ClipboardText,
  Scales,
  Gauge,
  WifiSlash,
  Clock,
  // health dashboard
  WifiHigh,
  Brain,
  ArrowsClockwise,
  Dot,
  // saúde das clínicas (painel cross-tenant)
  Heartbeat,
  // actions
  Bell,
  PaperPlaneTilt,
  Smiley,
  Check,
  Checks,
  X,
  Plus,
  Trash,
  PencilSimple,
  MagnifyingGlass,
  Pause,
  Play,
  SkipForward,
  Copy,
  DownloadSimple,
  Archive,
  // feedback
  CheckCircle,
  Warning,
  WarningOctagon,
  Info,
  CircleNotch,
  // lgpd
  Scales as ScalesSimple,
  Eye,
  ChartBar,
  ClockCountdown,
  // painéis de evolução / aprendizado
  ChartLineUp,
  Lightbulb,
  // theme
  Sun,
  Moon,
  MonitorPlay,
  // conversation
  ChatCircle,
  Phone,
  Paperclip,
  Microphone,
  Image as ImageIcon,
  ImageSquare,
  MusicNote,
  Note,
  FileText,
  ChatCircleText,
  Lock,
  Receipt,
  // Módulos Clínica (catálogo de pacotes)
  Package,
  Tag,
  Question,
  Keyboard,
  // followup flow builder (Task 6.2)
  GitBranch,
  Flag,
  // misc
  DotsThree,
  CaretDown,
  CaretUp,
  CaretDoubleLeft,
  CaretDoubleRight,
  CaretLeft,
  CaretRight,
  ArrowRight,
  ArrowsLeftRight,
  SignOut,
  WebhooksLogo,
  PuzzlePiece,
  UploadSimple,
  Signpost,
  // atualização de versão
  ArrowCircleUp,
  // navegação agrupada (registro em lib/navigation/registry.ts)
  Funnel,
  BookOpen,
  Key,
  UserCircle,
  ClockCounterClockwise,
  // Pedidos de transferência da rede (estoque 4f)
  Truck,
  ShoppingCart,
  Minus,
  XCircle,
  // funil real (Fase 3 do dashboard): agendar visita/reunião, registrar presença
  CalendarPlus,
  Calendar,
  UserCheck,
  // integração de anúncios (Meta Ads)
  Megaphone,
  // agenda externa (Belle)
  CalendarCheck,
  // e-mail marketing (Brevo)
  EnvelopeSimple,
  // botões de mensagem de modelo no inbox
  ArrowSquareOut,
  ArrowBendUpLeft,
  // estoque da clínica
  Warehouse,
  // financeiro
  CurrencyDollar,
  Bank,
  Target,
  TrendUp,
  CreditCard,
  HandCoins,
  PresentationChart,
  WhatsappLogo,
  // caixa do dia da clínica
  CashRegister,
} from "@phosphor-icons/react/dist/ssr";

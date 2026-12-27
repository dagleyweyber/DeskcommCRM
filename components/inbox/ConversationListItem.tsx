"use client";
import { format, formatDistanceToNowStrict } from "date-fns";
import { ptBR } from "date-fns/locale";
import { Phone, Robot, UserCheck } from "@/lib/ui/icons";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import type { ConversationWithContact } from "@/hooks/inbox/useConversationsRealtime";
import { rotuloDoContato } from "@/lib/contacts/rotulo-do-contato";

interface Props {
  conversation: ConversationWithContact;
  isSelected: boolean;
  onSelect: (id: string) => void;
  /** Posição 1-based na fila (G5-03). Presente só na visão Fila. */
  queuePosition?: number;
  /**
   * Mostrar POR ONDE a conversa entrou.
   *
   * Só com mais de um número conectado. Com um só, o rótulo seria a mesma
   * palavra em toda linha da lista — ruído que ensina o olho a ignorar a área
   * onde vivem os avisos que importam (bloqueado, tags).
   */
  mostrarCanal?: boolean;
  /**
   * Nome de quem assumiu — `null` quando ninguém assumiu ou quem está
   * atendendo é a IA (`assignee_kind !== 'user'`). Resolvido pelo pai
   * (`ConversationList`) a partir do mesmo mapa uuid→nome do Kanban/
   * ReassignDialog — um card sozinho não vale uma consulta própria.
   */
  assigneeName?: string | null;
}

const STATUS_DOT: Record<string, string> = {
  open: "bg-muted-foreground/60",
  claimed: "bg-blue-500",
  ai_handling: "bg-purple-500",
  closed: "bg-muted-foreground/30",
  archived: "bg-muted-foreground/20",
};

function initials(name: string | null | undefined, fallback: string): string {
  const v = (name ?? "").trim();
  if (!v) return fallback.slice(0, 2).toUpperCase();
  const parts = v.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return fallback.slice(0, 2).toUpperCase();
  if (parts.length === 1) return (parts[0] ?? "").slice(0, 2).toUpperCase();
  const first = parts[0]?.[0] ?? "";
  const last = parts[parts.length - 1]?.[0] ?? "";
  return (first + last).toUpperCase();
}

function relativeTime(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  if (sameDay) return format(d, "HH:mm");
  const diff = (now.getTime() - d.getTime()) / (1000 * 60 * 60 * 24);
  if (diff < 7) return formatDistanceToNowStrict(d, { addSuffix: false, locale: ptBR });
  return format(d, "dd/MM");
}

/** "Aguardando há 5 min" — desde a última mensagem do cliente (fallback: criação). */
function waitingLabel(conversation: ConversationWithContact): string {
  const since = conversation.last_inbound_at ?? conversation.created_at;
  if (!since) return "Aguardando";
  return `Aguardando ${formatDistanceToNowStrict(new Date(since), { addSuffix: true, locale: ptBR })}`;
}

export function ConversationListItem({
  conversation,
  isSelected,
  onSelect,
  queuePosition,
  mostrarCanal,
  assigneeName,
}: Props) {
  const c = conversation.contacts ?? null;
  const displayName = rotuloDoContato(c);
  const phoneFallback = c?.phone_number ?? "??";
  const tags = c?.tags ?? [];
  const visibleTags = tags.slice(0, 2);
  const overflow = tags.length - visibleTags.length;
  const preview = conversation.last_message_preview?.trim() || "Sem mensagens";
  const truncated = preview.length > 60 ? `${preview.slice(0, 60)}…` : preview;
  const time = relativeTime(conversation.last_message_at);
  const unread = conversation.unread_count_for_assignee ?? 0;
  const dot = STATUS_DOT[conversation.status] ?? STATUS_DOT.open;
  const isAi = conversation.status === "ai_handling";

  // O número DA EMPRESA por onde esta conversa chegou — não o do cliente. Com
  // dois canais é o que decide o tom da resposta e qual número a pessoa vê
  // respondendo. Cai no nome do canal quando não há número (canal recém-criado).
  const canal = conversation.channel_sessions ?? null;
  const rotuloCanal = canal?.phone_number ?? canal?.display_name ?? null;

  return (
    <button
      type="button"
      onClick={() => onSelect(conversation.id)}
      // Selecionada: fundo SUAVE da marca + barra verde à esquerda (o `border-l`
      // existe sempre, transparente, para o texto não pular 3px ao selecionar).
      // Já foi `bg-accent` (verde cheio) — cobria nome, prévia e selos com texto
      // escuro em cima. O hover é neutro e mais fraco que a seleção, como no
      // WhatsApp Web.
      className={cn(
        "group flex w-full items-start gap-3 border-b border-l-[3px] border-b-border border-l-transparent px-3 py-3 text-left transition-colors hover:bg-surface-elevated",
        isSelected && "border-l-primary bg-accent-soft hover:bg-accent-soft",
      )}
      aria-current={isSelected ? "true" : undefined}
    >
      <div className="relative shrink-0">
        <Avatar className="h-10 w-10">
          {/* Só monta a <img> quando existe arquivo: sem isso o browser pediria
              a rota para TODO contato da lista e levaria 404 em cada um sem
              foto — que é a maioria. O AvatarFallback do Radix já cobre o caso
              de a imagem não carregar, então as iniciais nunca somem. */}
          {c?.avatar_storage_path && !c?.is_anonymized ? (
            <AvatarImage
              src={`/api/v1/contacts/${c.id}/avatar`}
              alt=""
              className="object-cover"
            />
          ) : null}
          <AvatarFallback className="text-xs">
            {initials(displayName, phoneFallback)}
          </AvatarFallback>
        </Avatar>
        <span
          className={cn(
            "absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full border border-background",
            dot,
          )}
          aria-hidden
        />
      </div>

      <div className="min-w-0 flex-1">
        {queuePosition !== undefined && (
          <div className="mb-1 flex items-center gap-1.5">
            <span
              className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-primary/10 px-1 text-[10px] font-medium tabular-nums text-primary"
              aria-label={`Posição ${queuePosition} na fila`}
            >
              {queuePosition}º
            </span>
            <span className="text-[10px] text-muted-foreground">
              {waitingLabel(conversation)}
            </span>
          </div>
        )}
        <div className="flex items-baseline justify-between gap-2">
          <span
            className={cn(
              "truncate text-sm font-medium",
              c?.is_anonymized && "italic text-muted-foreground",
            )}
          >
            {displayName}
          </span>
          <span
            className={cn(
              "shrink-0 text-[10px] uppercase tracking-wide",
              // emerald-700, não 600: em 10px o 600 dá 3,57:1 sobre o fundo
              // (#faf9f6) e reprova o WCAG AA (4,5:1) no axe do e2e. O 700 dá ~5,2:1.
              unread > 0 ? "font-semibold text-emerald-700 dark:text-emerald-400" : "text-muted-foreground",
            )}
          >
            {time}
          </span>
        </div>

        {/* Bolinha verde com a quantidade, como no WhatsApp Web — na linha da
            prévia, onde o olho bate ao descer a lista. */}
        <div className="mt-0.5 flex items-center gap-2">
          <p className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
            {isAi ? <Robot size={10} weight="duotone" className="mr-1 inline" aria-hidden /> : null}
            {truncated}
          </p>
          {unread > 0 && (
            <span
              className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-emerald-500 px-1.5 text-[11px] font-semibold tabular-nums text-white"
              aria-label={`${unread} mensagem(ns) não lida(s)`}
              data-testid="nao-lidas"
            >
              {unread > 99 ? "99+" : unread}
            </span>
          )}
        </div>

        <div className="mt-1.5 flex flex-wrap items-center gap-1">
          {visibleTags.map((t) => (
            <Badge key={t} variant="secondary" className="h-4 px-1.5 text-[10px]">
              {t}
            </Badge>
          ))}
          {overflow > 0 && (
            <span className="text-[10px] text-muted-foreground">+{overflow}</span>
          )}
          {mostrarCanal && rotuloCanal && (
            <Badge
              variant="outline"
              className="h-4 gap-1 px-1.5 text-[10px] font-normal text-muted-foreground"
              title={`Entrou por ${rotuloCanal}`}
            >
              <Phone size={9} weight="regular" aria-hidden />
              {rotuloCanal}
            </Badge>
          )}
          {assigneeName && (
            <Badge
              variant="outline"
              className="h-4 max-w-24 gap-1 px-1.5 text-[10px] font-normal text-muted-foreground"
              title={`Assumida por ${assigneeName}`}
            >
              <UserCheck size={9} weight="regular" aria-hidden className="shrink-0" />
              <span className="truncate">{assigneeName}</span>
            </Badge>
          )}
          {c?.is_blocked && (
            <Badge variant="destructive" className="h-4 px-1.5 text-[10px]">
              Bloqueado
            </Badge>
          )}
          {c?.is_anonymized && (
            <Badge variant="outline" className="h-4 px-1.5 text-[10px]">
              Anonimizado
            </Badge>
          )}
        </div>
      </div>
    </button>
  );
}

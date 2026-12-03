import { Badge } from "@/components/ui/badge";
import { ROTULO_STATUS_VENDA, type StatusVenda } from "@/lib/clinica/vendas";

const VARIANTE: Record<StatusVenda, "warning" | "info" | "success" | "neutral"> = {
  aguardando_aprovacao: "warning",
  aguardando_contrato: "info",
  confirmada: "success",
  cancelada: "neutral",
};

export function BadgeStatusVenda({ status }: { status: StatusVenda }) {
  return (
    <Badge variant={VARIANTE[status]} className="shrink-0 whitespace-nowrap">
      {ROTULO_STATUS_VENDA[status]}
    </Badge>
  );
}

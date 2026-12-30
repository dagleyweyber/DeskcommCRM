"use client";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { apiClient } from "@/lib/api/client";
import { toast } from "sonner";

interface Args {
  conversation_id: string;
}

interface Resposta {
  data: { acionada: boolean; travas_soltas: boolean };
}

/**
 * Pede ao agente que responda agora a última mensagem do cliente
 * (ver `lib/escalacao/responder-com-ia.ts`). A resposta chega pelo realtime das
 * mensagens, como qualquer resposta da IA — aqui só se confirma que o pedido foi
 * aceito, ou se explica em português por que não foi.
 */
export function useResponderComIa() {
  const qc = useQueryClient();

  return useMutation({
    mutationFn: async (args: Args) =>
      apiClient.post<Resposta>(`/api/v1/conversations/${args.conversation_id}/responder-com-ia`, {}),
    onError: (err) => showApiError(err),
    onSuccess: (_data, args) => {
      toast.success("IA acionada — a resposta chega em alguns segundos.");
      qc.invalidateQueries({ queryKey: ["conversations"] });
      qc.invalidateQueries({ queryKey: ["conversation", args.conversation_id] });
    },
  });
}

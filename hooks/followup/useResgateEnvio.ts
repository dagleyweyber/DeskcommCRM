"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { apiClient } from "@/lib/api/client";
import type { CasoDoResgate, MensagemDoResgate } from "@/lib/resgate/mensagens";
import type { ConfigDoResgate, PainelDoResgate } from "@/lib/resgate/painel";

const RAIZ = "/api/v1/ai/followups/resgate";

export function usePainelDoResgate() {
  return useQuery({
    queryKey: ["followup", "resgate", "envio"],
    queryFn: async () => (await apiClient.get<{ data: PainelDoResgate }>(`${RAIZ}/envio`)).data,
    staleTime: 30_000,
  });
}

/** Toda mudança recarrega o painel E as listas: opções como "parado há 7 dias" mudam quem aparece. */
function useMudanca<T>(acao: (v: T) => Promise<unknown>, feito: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: acao,
    onSuccess: () => toast.success(feito),
    onError: (err) => toast.error(err instanceof Error ? err.message : "Não foi possível concluir."),
    onSettled: () => qc.invalidateQueries({ queryKey: ["followup", "resgate"] }),
  });
}

export const useSalvarConfig = () =>
  useMudanca((mudanca: Partial<ConfigDoResgate>) => apiClient.patch(`${RAIZ}/envio`, mudanca), "Salvo.");

export const useSalvarMensagens = () =>
  useMudanca(
    (pedido: { caso: CasoDoResgate; mensagens: MensagemDoResgate[] }) => apiClient.put(`${RAIZ}/mensagens`, pedido),
    "Mensagens salvas.",
  );

/** Um caso por vez, e os assuntos no fim: parar no meio deixa só o que faltou para refazer. */
export const useComecarComTextos = () =>
  useMudanca(
    async (v: {
      textos: Record<CasoDoResgate, MensagemDoResgate[]>;
      assuntos: Pick<ConfigDoResgate, "assuntos" | "assuntoPadrao">;
    }) => {
      for (const [caso, mensagens] of Object.entries(v.textos)) {
        await apiClient.put(`${RAIZ}/mensagens`, { caso, mensagens });
      }
      await apiClient.patch(`${RAIZ}/envio`, v.assuntos);
    },
    "Textos prontos para você revisar.",
  );

export const useCriarModelos = () =>
  useMudanca(
    // São três cadastros na Meta e uma leitura: passa dos 10 s padrão.
    (caso: CasoDoResgate) => apiClient.post(`${RAIZ}/modelos`, { caso }, { timeoutMs: 60_000 }),
    "Mensagens enviadas para aprovação da Meta.",
  );

export const useMudarCaso = () =>
  useMudanca((v: { caso: CasoDoResgate; ativo: boolean }) => apiClient.post(`${RAIZ}/ativacao`, v), "Feito.");

export const usePausarResgate = () =>
  useMudanca((pausado: boolean) => apiClient.post(`${RAIZ}/pausa`, { pausado }), "Feito.");

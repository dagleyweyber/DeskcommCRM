"use client";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";

import { apiClient } from "@/lib/api/client";
import type { GrupoListado, PessoaDoResgate, ResumoDoResgate } from "@/lib/resgate/grupos";

export function useResumoDoResgate() {
  return useQuery({
    queryKey: ["followup", "resgate", "resumo"],
    queryFn: async () => (await apiClient.get<{ data: ResumoDoResgate }>("/api/v1/ai/followups/resgate")).data,
    staleTime: 60_000,
  });
}

export function usePessoasDoResgate(grupo: GrupoListado) {
  return useInfiniteQuery({
    queryKey: ["followup", "resgate", "pessoas", grupo],
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }) => {
      const qs = new URLSearchParams({ grupo });
      if (pageParam) qs.set("cursor", pageParam);
      const r = await apiClient.get<{ data: { pessoas: PessoaDoResgate[]; proximo: string | null } }>(
        `/api/v1/ai/followups/resgate/pessoas?${qs.toString()}`,
      );
      return r.data;
    },
    getNextPageParam: (ultima) => ultima.proximo,
    staleTime: 60_000,
  });
}

"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { apiClient } from "@/lib/api/client";
import type { ModuloClinica } from "@/lib/clinica/modulos";

export type StatusModuloTenant = "active" | "suspended" | "not_contracted";

export interface ModuloDoTenant {
  module: ModuloClinica;
  status: StatusModuloTenant;
  activated_at: string | null;
  suspended_at: string | null;
  notes: string | null;
  updated_at: string | null;
}

interface ModulosResponse {
  data: { organization_id: string; modules: ModuloDoTenant[] };
}

export function useTenantModules(id: string) {
  return useQuery({
    queryKey: ["admin", "tenant", id, "modules"] as const,
    queryFn: () => apiClient.get<ModulosResponse>(`/api/v1/admin/tenants/${id}/modules`),
    staleTime: 30_000,
    enabled: !!id,
  });
}

export interface ChangeTenantModulePayload {
  id: string;
  module: ModuloClinica;
  status: "active" | "suspended";
  reason: string;
}

export function useChangeTenantModule() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, module, status, reason }: ChangeTenantModulePayload) =>
      apiClient.post(`/api/v1/admin/tenants/${id}/modules`, { module, status, reason }),
    onSuccess: (_data, v) => {
      void queryClient.invalidateQueries({ queryKey: ["admin", "tenant", v.id, "modules"] });
      toast.success(v.status === "active" ? "Módulo ligado" : "Módulo suspenso");
    },
    onError: (err: Error) => {
      toast.error("Não foi possível alterar o módulo", { description: err.message });
    },
  });
}

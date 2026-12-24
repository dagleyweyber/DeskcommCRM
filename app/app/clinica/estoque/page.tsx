import { notFound, redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { temModulo } from "@/lib/clinica/modulos";
import { modulosAtivosDaOrg } from "@/lib/clinica/modulos/server";
import { can } from "@/lib/clinica/permissoes";

import { EstoqueClient } from "./_client";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const umValor = (v: string | string[] | undefined) => (typeof v === "string" ? v : null);

/**
 * Estoque da clínica (Fase 4a — migration 0240). Org sem o módulo: 404 (ADR-0003).
 * `?aba=pedidos&pedido=<id>&org=<id>` (link do e-mail/aviso do pedido da rede)
 * abre o pedido, trocando para a clínica do pedido se for preciso.
 */
export default async function EstoquePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireAuth();
  const org = await resolveActiveOrg(user);
  if (!org) redirect("/app");
  const modulos = await modulosAtivosDaOrg(org.orgId);
  if (!temModulo(modulos, "clinica_estoque")) notFound();
  const ator = { role: org.role };
  const admin = user.is_platform_admin;
  const sp = await searchParams;
  const pedido = umValor(sp.pedido);
  const orgDoLink = umValor(sp.org);
  return (
    <div className="flex h-full min-h-0 flex-col gap-4 p-4 md:p-6">
      <EstoqueClient
        orgAtiva={org.orgId}
        inicial={{
          aba: umValor(sp.aba),
          pedido: pedido && UUID.test(pedido) ? pedido : null,
          org: orgDoLink && UUID.test(orgDoLink) ? orgDoLink : null,
        }}
        pode={{
          receber: admin || can(ator, "estoque.receber"),
          ajustar: admin || can(ator, "estoque.ajustar"),
          ficha: admin || can(ator, "estoque.ficha_tecnica"),
          compra: admin || can(ator, "estoque.compra"),
          niveis: admin || can(ator, "estoque.niveis"),
          inventario: admin || can(ator, "estoque.inventario"),
          contar: admin || can(ator, "estoque.contar"),
          // O cadastro de produtos mora no Catálogo, que hoje é tela do módulo de pacotes.
          catalogo: temModulo(modulos, "clinica_pacotes") && (admin || can(ator, "catalogo.editar")),
          pedidos: {
            pedir: admin || can(ator, "estoque.pedir_reposicao"),
            atender: admin || can(ator, "estoque.atender_pedido"),
            recusar: admin || can(ator, "estoque.recusar_pedido"),
            receber: admin || can(ator, "estoque.receber"),
          },
        }}
      />
    </div>
  );
}

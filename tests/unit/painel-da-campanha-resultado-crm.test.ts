import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * O painel de uma campanha (RevitaFio Mossoró, "Um Presente.", 2026-12-11): "Cliques no botão"
 * aparecia como — mesmo com gente tocando no botão, e o dono pediu agendamentos realizados, vendas e
 * valor vendido do CRM. Confere, no código-fonte, que a rota e a tela ligam os números novos e que a
 * função do banco que os calcula é só do servidor.
 */
const raiz = process.cwd();
const ler = (...p: string[]) => readFileSync(join(raiz, ...p), "utf8");

describe("painel da campanha: cliques nos botões e resultado do CRM (migration 0244)", () => {
  const rota = ler("app", "api", "v1", "campaigns", "[id]", "resultado", "route.ts");
  const tela = ler("app", "app", "campaigns", "_components", "PainelDaCampanha.tsx");
  const migration = ler("supabase", "migrations", "20261212150000_0244_campanha_cliques_e_resultado_crm.sql");

  it("a rota junta o toque em botão ao clique no link e devolve os números do CRM", () => {
    expect(rota).toContain("resultadoComplementarDaCampanha");
    expect(rota).toContain("totalDeCliques");
    expect(rota).toContain("cliques_por_botao");
    expect(rota).toContain("agendamentos_realizados");
    expect(rota).toContain("valor_vendido_cents");
  });

  it("a rota lê o modelo do canal da campanha para saber se há botão de resposta", () => {
    expect(rota).toContain('.from("meta_templates")');
    expect(rota).toContain('.eq("channel_session_id", campanha.channel_session_id)');
  });

  it("⭐ se o cálculo do CRM falhar, a rota não inventa zero: devolve null e a tela mostra —", () => {
    expect(rota).toContain("complementar?.agendamentos_realizados ?? null");
    expect(rota).toContain("complementar?.vendas ?? null");
    expect(rota).toContain("complementar?.valor_vendido_cents ?? null");
  });

  it("a tela mostra o detalhe por botão e o bloco 'Resultado no CRM' com os três números", () => {
    expect(tela).toContain("cliques_por_botao");
    expect(tela).toContain('testId="painel-agendamentos"');
    expect(tela).toContain('testId="painel-vendas"');
    expect(tela).toContain('testId="painel-valor-vendido"');
    expect(tela).toContain("Agendamentos realizados");
    expect(tela).toContain('currency: "BRL"');
  });

  it("a função do banco só roda para o servidor (service_role)", () => {
    expect(migration).toContain("revoke execute on function public.fn_resultado_complementar_da_campanha(uuid, uuid) from public, anon;");
    expect(migration).toContain("revoke execute on function public.fn_resultado_complementar_da_campanha(uuid, uuid) from authenticated;");
    expect(migration).toContain("grant execute on function public.fn_resultado_complementar_da_campanha(uuid, uuid) to service_role;");
  });

  it("agenda e vendas contam só o que aconteceu DEPOIS do envio, sem teto de tempo", () => {
    expect(migration).toContain("a.status = 'completed'");
    expect(migration).toContain("a.created_at >= d.enviado_em");
    expect(migration).toContain("l.status = 'won'");
    expect(migration).toContain("l.closed_at >= d.enviado_em");
    // O toque no botão usa a janela de 72 h; agendamentos e vendas não.
    const trechoAgendamentosEVendas = migration.slice(migration.indexOf("agendamentos as ("));
    expect(trechoAgendamentosEVendas).not.toContain("interval '72 hours'");
  });
});

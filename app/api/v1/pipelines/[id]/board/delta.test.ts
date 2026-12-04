import { beforeEach, describe, expect, it, vi } from "vitest";

import { MAX_LEADS_NO_DELTA } from "@/lib/kanban/aplicar-delta";

/**
 * `GET /api/v1/pipelines/[id]/board?leads=a,b` — o delta da camada 2.
 *
 * Prova o que importa para a carga: a consulta de leads é recortada pelos ids
 * pedidos (e pelo pipeline, e pelos mesmos filtros do board inteiro), os
 * enriquecimentos só veem esses leads, e o que não volta é devolvido como
 * `ausentes` — para a aba tirar o card da tela.
 */
const PIPELINE = "e86702dc-a7a8-4125-9352-838113392046";
const ORG = "fd8c0543-31e9-422f-b2df-74285d32520b";
const uuid = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;

interface Chamada {
  tabela: string;
  metodo: string;
  args: unknown[];
}
const chamadas: Chamada[] = [];
/** Os leads que "existem" no pipeline (visíveis no board). */
let existentes: string[] = [];

function consulta(tabela: string) {
  let selecao = "";
  let idsPedidos: string[] | null = null;
  const b: Record<string, unknown> = {};
  const registra =
    (metodo: string) =>
    (...args: unknown[]) => {
      chamadas.push({ tabela, metodo, args });
      return b;
    };
  b.select = (colunas: string) => {
    selecao = colunas;
    return b;
  };
  b.in = (coluna: string, valores: string[]) => {
    chamadas.push({ tabela, metodo: "in", args: [coluna, valores] });
    if (tabela === "crm_leads" && coluna === "id") idsPedidos = valores;
    return b;
  };
  for (const metodo of ["eq", "neq", "not", "order", "gte"]) b[metodo] = registra(metodo);
  b.maybeSingle = async () => ({
    data: tabela === "crm_pipelines" ? { id: PIPELINE, organization_id: ORG } : null,
    error: null,
  });
  b.then = (resolve: (r: unknown) => unknown) => {
    let linhas: unknown[] = [];
    if (tabela === "crm_leads" && selecao === "*") {
      const ids = idsPedidos ?? existentes;
      linhas = ids
        .filter((id) => existentes.includes(id))
        .map((id, i) => ({
          id,
          organization_id: ORG,
          pipeline_id: PIPELINE,
          stage_id: uuid(900000),
          contact_id: uuid(500000 + i),
          status: "open",
          owner_kind: "human",
          owner_agent_id: null,
        }));
    }
    return Promise.resolve({ data: linhas, error: null }).then(resolve);
  };
  return b;
}

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: "u1" } }, error: null }) },
    from: (tabela: string) => consulta(tabela),
  }),
}));

async function pedir(query: string) {
  const { GET } = await import("./route");
  return GET(new Request(`http://t/api/v1/pipelines/${PIPELINE}/board${query}`) as never, {
    params: Promise.resolve({ id: PIPELINE }),
  });
}

describe("GET /board?leads= — o delta", () => {
  beforeEach(() => {
    chamadas.length = 0;
    existentes = Array.from({ length: 1000 }, (_, i) => uuid(i));
  });

  it("⭐ devolve só os leads pedidos, e a consulta é recortada por id E pelo pipeline", async () => {
    const res = await pedir(`?leads=${uuid(7)},${uuid(8)}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { leads: { id: string }[]; ausentes: string[] } };
    expect(body.data.leads.map((l) => l.id).sort()).toEqual([uuid(7), uuid(8)]);
    expect(body.data.ausentes).toEqual([]);

    const leads = chamadas.filter((c) => c.tabela === "crm_leads");
    expect(leads).toContainEqual({ tabela: "crm_leads", metodo: "in", args: ["id", [uuid(7), uuid(8)]] });
    expect(leads).toContainEqual({ tabela: "crm_leads", metodo: "eq", args: ["pipeline_id", PIPELINE] });
    // Os mesmos filtros do board inteiro — senão o delta poria de volta um card que o board esconde.
    expect(leads).toContainEqual({ tabela: "crm_leads", metodo: "neq", args: ["status", "archived"] });
    expect(leads).toContainEqual({ tabela: "crm_leads", metodo: "neq", args: ["status", "existing_customer"] });
  });

  it("⭐ os enriquecimentos só veem os leads pedidos — não os 1000 do funil", async () => {
    await pedir(`?leads=${uuid(7)}`);
    // Só os `.in()` por chave de lead/contato — `.in("status", [...])` é filtro fixo, não cresce com o funil.
    const ins = chamadas.filter(
      (c) => c.metodo === "in" && c.tabela !== "crm_leads" && /^(lead_id|contact_id)$/.test(String(c.args[0])),
    );
    expect(ins.length).toBeGreaterThan(0);
    for (const c of ins) expect((c.args[1] as string[]).length, `${c.tabela}.${c.args[0]}`).toBeLessThanOrEqual(1);
  });

  it("id que não vale mais no board volta em `ausentes`", async () => {
    existentes = [uuid(1)];
    const res = await pedir(`?leads=${uuid(1)},${uuid(2)}`);
    const body = (await res.json()) as { data: { leads: { id: string }[]; ausentes: string[] } };
    expect(body.data.leads.map((l) => l.id)).toEqual([uuid(1)]);
    expect(body.data.ausentes).toEqual([uuid(2)]);
  });

  it("ids repetidos contam uma vez", async () => {
    await pedir(`?leads=${uuid(7)},${uuid(7)}`);
    expect(chamadas).toContainEqual({ tabela: "crm_leads", metodo: "in", args: ["id", [uuid(7)]] });
  });

  it("recusa id que não é uuid, lista vazia e mais que o teto", async () => {
    expect((await pedir("?leads=abc")).status).toBe(400);
    expect((await pedir("?leads=")).status).toBe(400);
    const muitos = Array.from({ length: MAX_LEADS_NO_DELTA + 1 }, (_, i) => uuid(i)).join(",");
    expect((await pedir(`?leads=${muitos}`)).status).toBe(400);
  });

  it("sem ?leads continua devolvendo o board inteiro", async () => {
    existentes = [uuid(1), uuid(2), uuid(3)];
    const res = await pedir("");
    const body = (await res.json()) as { data: { leads: unknown[]; pipeline: unknown; stages: unknown[] } };
    expect(body.data.leads).toHaveLength(3);
    expect(body.data.pipeline).toBeTruthy();
  });
});

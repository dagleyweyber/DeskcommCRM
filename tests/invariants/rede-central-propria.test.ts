import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";

import { beforeAll, describe, expect, it } from "vitest";

/**
 * Central própria da franqueadora e troca de central (0254).
 *
 * Prática de mercado: a central é uma EMPRESA À PARTE (estoque, equipe e custo
 * próprios). `fn_rede_admin_criar_central` cria a empresa + estoque + rede (ou
 * troca a central de uma rede existente) numa transação só: se a rede falha, a
 * empresa não fica. `fn_rede_admin_trocar_central` troca a franqueadora — a
 * antiga vira franqueada (padrão) ou sai — e pedido em andamento trava.
 */

const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error("TEST_DB_CONTAINER not set — run this suite via `pnpm test:db` (scripts/test-db.sh)");
}
const containerName: string = container;

function sql(script: string): string {
  return execFileSync(
    "docker",
    ["exec", "-i", containerName, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-tA", "-f", "-"],
    { input: script, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] },
  ).trim();
}

function erro(comando: string): string {
  try {
    sql(comando);
    return "";
  } catch (e) {
    const err = e as { stderr?: string; message?: string };
    return String(err.stderr ?? err.message ?? e);
  }
}

const json = <T>(s: string) => JSON.parse(s) as T;
const id = (n: number) => `c3a71254-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ADMIN = `c3a71254-1111-4000-8000-000000000001`;
const sufixo = () => randomUUID().slice(0, 8);

const CLINICA = id(1); // clínica que nasceu como central (o caso de hoje)
const LOJA = id(2);
const LOJA_B = id(3);
const DE_OUTRA_REDE = id(4);
const CENTRAL_OUTRA = id(5);

type Central = { organization_id: string; slug: string; network_id: string };

const papelNaRede = (rede: string, org: string) =>
  sql(`select coalesce((select role from public.org_network_members where network_id = '${rede}' and organization_id = '${org}' and left_at is null), 'fora');`);
const centralDa = (rede: string) =>
  sql(`select organization_id from public.org_network_members where network_id = '${rede}' and role = 'franchisor' and left_at is null;`);
const criarRede = (nome: string, central: string) =>
  json<{ id: string }>(sql(`select public.fn_rede_admin_criar('${nome}', '${central}', '${ADMIN}');`)).id;

beforeAll(() => {
  sql(`
    insert into auth.users (id, email) values ('${ADMIN}', 'central-admin@invariant.test') on conflict (id) do nothing;
    insert into public.organizations (id, slug, legal_name, display_name) values
      ('${CLINICA}', 'cp-clinica', 'CP Clínica', 'CP Clínica'),
      ('${LOJA}', 'cp-loja', 'CP Loja', 'CP Loja'),
      ('${LOJA_B}', 'cp-loja-b', 'CP Loja B', 'CP Loja B'),
      ('${DE_OUTRA_REDE}', 'cp-outra', 'CP Outra', 'CP Outra'),
      ('${CENTRAL_OUTRA}', 'cp-central-outra', 'CP Central Outra', 'CP Central Outra')
      on conflict (id) do nothing;
  `);
});

describe("criar central própria (0254)", () => {
  it("cria a empresa (sem onboarding, marcada como central), liga o estoque e a rede, com slug sem acento", () => {
    const nome = `Central São João ${sufixo()}`;
    const c = json<Central>(sql(`select public.fn_rede_admin_criar_central('${nome}', '${ADMIN}', 'Rede SJ ${sufixo()}');`));
    expect(c.slug).toMatch(/^central-sao-joao-[a-z0-9-]+$/);
    const org = json<{ display_name: string; status: string; central: boolean; onboarded: boolean; criador: string }>(
      sql(`select json_build_object('display_name', display_name, 'status', status, 'central', (settings ->> 'central_da_rede')::boolean,
                                    'onboarded', onboarded_at is not null, 'criador', created_by)
             from public.organizations where id = '${c.organization_id}';`),
    );
    expect(org).toEqual({ display_name: nome, status: "active", central: true, onboarded: true, criador: ADMIN });
    expect(sql(`select status from public.organization_modules where organization_id = '${c.organization_id}' and module = 'clinica_estoque';`)).toBe(
      "active",
    );
    expect(centralDa(c.network_id)).toBe(c.organization_id);
  });

  it("nome repetido ganha sufixo no slug (não falha)", () => {
    const nome = `Central Repetida ${sufixo()}`;
    const a = json<Central>(sql(`select public.fn_rede_admin_criar_central('${nome}', '${ADMIN}', 'Rede A ${sufixo()}');`));
    const b = json<Central>(sql(`select public.fn_rede_admin_criar_central('${nome}', '${ADMIN}', 'Rede B ${sufixo()}');`));
    expect(a.slug).not.toBe(b.slug);
    expect(b.slug.startsWith(a.slug.slice(0, 20))).toBe(true);
  });

  it("é atômico: rede com nome em uso → erro e a empresa da central NÃO fica", () => {
    const rede = `Rede Em Uso ${sufixo()}`;
    sql(`select public.fn_rede_admin_criar_central('Central Primeira ${sufixo()}', '${ADMIN}', '${rede}');`);
    const nome = `Central Órfã ${sufixo()}`;
    expect(erro(`select public.fn_rede_admin_criar_central('${nome}', '${ADMIN}', '${rede}');`)).toContain("rede_nome_em_uso");
    expect(sql(`select count(*) from public.organizations where display_name = '${nome}';`)).toBe("0");
  });

  it("exige exatamente um destino (rede nova OU rede existente) e nome válido", () => {
    expect(erro(`select public.fn_rede_admin_criar_central('Central X', '${ADMIN}');`)).toContain("rede_central_destino_invalido");
    expect(
      erro(`select public.fn_rede_admin_criar_central('Central X', '${ADMIN}', 'Rede X ${sufixo()}', '${randomUUID()}');`),
    ).toContain("rede_central_destino_invalido");
    expect(erro(`select public.fn_rede_admin_criar_central(' x ', '${ADMIN}', 'Rede Y ${sufixo()}');`)).toContain("rede_central_nome_invalido");
  });
});

describe("trocar a central (0254)", () => {
  it("rede que nasceu com uma clínica: central nova assume e a clínica vira franqueada (com as lojas intactas)", () => {
    const rede = criarRede(`Rede Clinica ${sufixo()}`, CLINICA);
    sql(`select public.fn_rede_admin_incluir('${rede}', '${LOJA}', '${ADMIN}');`);
    const c = json<Central>(sql(`select public.fn_rede_admin_criar_central('Central Nova ${sufixo()}', '${ADMIN}', null, '${rede}');`));
    expect(c.network_id).toBe(rede);
    expect(centralDa(rede)).toBe(c.organization_id);
    expect(papelNaRede(rede, CLINICA)).toBe("franchisee");
    expect(papelNaRede(rede, LOJA)).toBe("franchisee");
    // Histórico: a participação antiga como central ficou com data de saída.
    expect(
      sql(`select count(*) from public.org_network_members where network_id = '${rede}' and organization_id = '${CLINICA}' and role = 'franchisor' and left_at is not null;`),
    ).toBe("1");
    // Desfaz para o próximo teste reaproveitar as orgs.
    sql(`
      update public.org_network_members set left_at = now() where network_id = '${rede}' and left_at is null;
    `);
  });

  it("promove franqueada desta rede; com antiga_vira_franqueada=false a central antiga sai", () => {
    const rede = criarRede(`Rede Promove ${sufixo()}`, CLINICA);
    sql(`select public.fn_rede_admin_incluir('${rede}', '${LOJA_B}', '${ADMIN}');`);
    const r = json<{ ja_era: boolean; central_anterior: string; antiga_ficou: boolean }>(
      sql(`select public.fn_rede_admin_trocar_central('${rede}', '${LOJA_B}', '${ADMIN}', false);`),
    );
    expect(r).toEqual({ ja_era: false, central_anterior: CLINICA, antiga_ficou: false });
    expect(centralDa(rede)).toBe(LOJA_B);
    expect(papelNaRede(rede, CLINICA)).toBe("fora");
    // Trocar pela própria central: nada muda.
    expect(json<{ ja_era: boolean }>(sql(`select public.fn_rede_admin_trocar_central('${rede}', '${LOJA_B}', '${ADMIN}');`)).ja_era).toBe(true);
    sql(`update public.org_network_members set left_at = now() where network_id = '${rede}' and left_at is null;`);
  });

  it("empresa de OUTRA rede não vira central (rede_org_ja_em_rede); a troca falha inteira", () => {
    const rede = criarRede(`Rede Alvo ${sufixo()}`, CLINICA);
    const outra = criarRede(`Rede Outra ${sufixo()}`, CENTRAL_OUTRA);
    sql(`select public.fn_rede_admin_incluir('${outra}', '${DE_OUTRA_REDE}', '${ADMIN}');`);
    expect(erro(`select public.fn_rede_admin_trocar_central('${rede}', '${DE_OUTRA_REDE}', '${ADMIN}');`)).toContain("rede_org_ja_em_rede");
    expect(centralDa(rede)).toBe(CLINICA);
    expect(papelNaRede(outra, DE_OUTRA_REDE)).toBe("franchisee");
    sql(`update public.org_network_members set left_at = now() where network_id in ('${rede}', '${outra}') and left_at is null;`);
  });

  it("pedido de transferência em andamento trava a troca (a guia aberta tem a central antiga como origem)", () => {
    const rede = criarRede(`Rede Pendente ${sufixo()}`, CLINICA);
    sql(`select public.fn_rede_admin_incluir('${rede}', '${LOJA}', '${ADMIN}');`);
    sql(`
      insert into public.estoque_transferencias (network_id, numero, origem_org_id, destino_org_id, origem_nome, destino_nome, idempotency_key)
      values ('${rede}', 1, '${CLINICA}', '${LOJA}', 'CP Clínica', 'CP Loja', gen_random_uuid());
    `);
    const msg = erro(`select public.fn_rede_admin_criar_central('Central Travada ${sufixo()}', '${ADMIN}', null, '${rede}');`);
    expect(msg).toContain("rede_org_com_pendencia");
    expect(centralDa(rede)).toBe(CLINICA);
    sql(`
      update public.estoque_transferencias set status = 'cancelado', encerrado_em = now(), encerrado_motivo = 'teste encerrado'
       where network_id = '${rede}';
    `);
    const c = json<Central>(sql(`select public.fn_rede_admin_criar_central('Central Liberada ${sufixo()}', '${ADMIN}', null, '${rede}');`));
    expect(centralDa(rede)).toBe(c.organization_id);
    sql(`update public.org_network_members set left_at = now() where network_id = '${rede}' and left_at is null;`);
  });
});

describe("só o admin da plataforma (service_role) executa", () => {
  it("authenticated e anon não executam as funções da 0254", () => {
    for (const papel of ["authenticated", "anon"]) {
      expect(
        sql(`select has_function_privilege('${papel}', 'public.fn_rede_admin_criar_central(text, uuid, text, uuid, boolean)', 'execute');`),
      ).toBe("f");
      expect(sql(`select has_function_privilege('${papel}', 'public.fn_rede_admin_trocar_central(uuid, uuid, uuid, boolean)', 'execute');`)).toBe(
        "f",
      );
    }
  });
});

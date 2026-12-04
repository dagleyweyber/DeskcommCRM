import { beforeAll, describe, expect, it } from "vitest";

import { phoneLookupVariants } from "@/lib/channels/phone-variants";

import { GOV_AGENT_A, GOV_ORG, GOV_SESSION, seedGov, sql } from "./gov-helpers";

/**
 * Migrations 0236/0237 — o mesmo celular com e sem o nono dígito é a mesma pessoa.
 *
 * Em 2026-12-04 havia 206 pares de contatos duplicados em 6 clínicas: quem
 * estava cadastrado com o 9 e escrevia pelo WhatsApp (que manda o celular antigo
 * sem o 9) virava outro contato, e a assinatura de um contrato não concluía
 * porque a resposta caía no gêmeo.
 */

const ultima = (s: string) => s.trim().split("\n").pop() ?? "";

describe("0236: fn_telefone_variantes é o espelho de phoneLookupVariants", () => {
  // Os casos de borda da regra prudente: só celular brasileiro gera variante.
  const casos = [
    "+5584996466335", // 13 dígitos, celular → tira o 9
    "+558496466335", // 12 dígitos, celular antigo → põe o 9
    "+558432345678", // fixo (2-5) → só o original
    "+5584932345678", // 9 grudado num fixo → NÃO vira o fixo de outra pessoa
    "+5511987654321",
    "+551187654321",
    "+14155550123", // fora do Brasil
    "+550196466335", // DDD inválido
    "5584996466335", // sem o +
    "+55 (84) 99646-6335", // formatado
    "",
  ];

  for (const caso of casos) {
    it(`mesmo resultado para «${caso}»`, () => {
      const literal = caso.replace(/'/g, "''");
      const out = ultima(sql(`select array_to_json(public.fn_telefone_variantes('${literal}'));`));
      expect(JSON.parse(out || "[]")).toEqual(phoneLookupVariants(caso));
    });
  }

  it("não é executável por anon nem authenticated", () => {
    const out = ultima(
      sql(`select has_function_privilege('anon', 'public.fn_telefone_variantes(text)', 'execute')::text
              || ',' || has_function_privilege('authenticated', 'public.fn_telefone_variantes(text)', 'execute')::text;`),
    );
    expect(out).toBe("false,false");
  });
});

describe("0236: o inbound do WhatsApp reencontra quem foi cadastrado com o 9", () => {
  const COM_9 = "cccccccc-9236-4000-8000-000000000001";

  beforeAll(() => {
    seedGov();
    sql(`
      insert into public.contacts (id, organization_id, display_name, phone_number, source)
        values ('${COM_9}', '${GOV_ORG}', 'Paciente do Belle', '+5584991110001', 'belle')
        on conflict do nothing;
    `);
  });

  it("mensagem do número SEM o 9 cai no contato que já existia COM o 9", () => {
    const id = ultima(
      sql(`select public.fn_upsert_wa_contact('${GOV_ORG}', 'phone', '+558491110001', null, '558491110001@c.us', 'Paciente');`),
    );
    expect(id).toBe(COM_9);
    const n = ultima(
      sql(`select count(*) from public.contacts where organization_id = '${GOV_ORG}'
             and phone_number in ('+5584991110001', '+558491110001') and is_merged_into is null;`),
    );
    expect(n).toBe("1");
  });

  it("a forma exata tem preferência sobre a variante", () => {
    const SEM_9 = "cccccccc-9236-4000-8000-000000000002";
    const COM_9_2 = "cccccccc-9236-4000-8000-000000000003";
    sql(`
      insert into public.contacts (id, organization_id, phone_number, source, created_at)
        values ('${COM_9_2}', '${GOV_ORG}', '+5584991110002', 'belle', now() - interval '2 days'),
               ('${SEM_9}', '${GOV_ORG}', '+558491110002', 'whatsapp', now() - interval '1 day')
        on conflict do nothing;
    `);
    const id = ultima(sql(`select public.fn_upsert_wa_contact('${GOV_ORG}', 'phone', '+558491110002', null, null, null);`));
    expect(id).toBe(SEM_9);
  });
});

describe("0236: conversas equivalentes", () => {
  const A = "cccccccc-9236-4000-8000-000000000011"; // com o 9
  const B = "cccccccc-9236-4000-8000-000000000012"; // sem o 9
  const OUTRO = "cccccccc-9236-4000-8000-000000000013"; // outra pessoa
  const CONV_A = "cccccccc-9236-4000-8000-000000000021";
  const CONV_B = "cccccccc-9236-4000-8000-000000000022";
  const CONV_B_OUTRO_CANAL = "cccccccc-9236-4000-8000-000000000023";
  const CONV_OUTRO = "cccccccc-9236-4000-8000-000000000024";
  const OUTRO_CANAL = "cccccccc-9236-4000-8000-000000000031";

  beforeAll(() => {
    seedGov();
    sql(`
      insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted)
        values ('${OUTRO_CANAL}', '${GOV_ORG}', 'nono-outro-canal', '\\x00'::bytea) on conflict do nothing;
      insert into public.contacts (id, organization_id, phone_number, source) values
        ('${A}', '${GOV_ORG}', '+5584991110011', 'manual'),
        ('${B}', '${GOV_ORG}', '+558491110011', 'whatsapp'),
        ('${OUTRO}', '${GOV_ORG}', '+5584991110099', 'manual')
        on conflict do nothing;
      insert into public.conversations (id, organization_id, contact_id, channel_session_id, status) values
        ('${CONV_A}', '${GOV_ORG}', '${A}', '${GOV_SESSION}', 'open'),
        ('${CONV_B}', '${GOV_ORG}', '${B}', '${GOV_SESSION}', 'open'),
        ('${CONV_B_OUTRO_CANAL}', '${GOV_ORG}', '${B}', '${OUTRO_CANAL}', 'open'),
        ('${CONV_OUTRO}', '${GOV_ORG}', '${OUTRO}', '${GOV_SESSION}', 'open')
        on conflict do nothing;
    `);
  });

  it("a conversa do gêmeo no MESMO número da clínica é equivalente", () => {
    const out = ultima(sql(`select array_to_json(public.fn_conversas_equivalentes('${CONV_A}'));`));
    const ids = JSON.parse(out) as string[];
    expect(ids.sort()).toEqual([CONV_A, CONV_B].sort());
  });

  it("outro número da clínica e outra pessoa ficam de fora", () => {
    const out = ultima(sql(`select array_to_json(public.fn_conversas_equivalentes('${CONV_B}'));`));
    const ids = JSON.parse(out) as string[];
    expect(ids).not.toContain(CONV_B_OUTRO_CANAL);
    expect(ids).not.toContain(CONV_OUTRO);
  });
});

describe("0237: fn_fundir_contatos_nono_digito junta os gêmeos", () => {
  const VELHO = "cccccccc-9237-4000-8000-000000000001"; // com o 9, mais antigo
  const NOVO = "cccccccc-9237-4000-8000-000000000002"; // sem o 9, nasceu pelo WhatsApp
  const CONV_VELHO = "cccccccc-9237-4000-8000-000000000011";
  const CONV_NOVO = "cccccccc-9237-4000-8000-000000000012";
  const TAREFA = "cccccccc-9237-4000-8000-000000000021";
  const FIXO_A = "cccccccc-9237-4000-8000-000000000031";
  const FIXO_B = "cccccccc-9237-4000-8000-000000000032";
  const COM_NOME = "cccccccc-9237-4000-8000-000000000041"; // nome cadastrado, sem display_name
  const APELIDO = "cccccccc-9237-4000-8000-000000000042"; // gêmeo com o apelido do WhatsApp

  beforeAll(() => {
    seedGov();
    sql(`
      insert into public.contacts (id, organization_id, display_name, phone_number, email, source, created_at, source_metadata) values
        ('${VELHO}', '${GOV_ORG}', null, '+5584991110021', null, 'belle', now() - interval '30 days', '{}'::jsonb),
        ('${NOVO}', '${GOV_ORG}', 'Maria pelo WhatsApp', '+558491110021', 'maria@nono.test', 'whatsapp', now() - interval '1 day',
          '{"waha_lid":"99887766"}'::jsonb),
        -- Fixo com e sem um 9 grudado NÃO é par: seriam duas pessoas.
        ('${FIXO_A}', '${GOV_ORG}', 'Fixo', '+558432341234', null, 'manual', now(), '{}'::jsonb),
        ('${FIXO_B}', '${GOV_ORG}', 'Outro', '+5584932341234', null, 'manual', now(), '{}'::jsonb),
        ('${APELIDO}', '${GOV_ORG}', 'lindomarandrade74', '+558491110041', null, 'whatsapp', now() - interval '1 day', '{}'::jsonb)
        on conflict do nothing;
      insert into public.contacts (id, organization_id, name, display_name, phone_number, source, created_at)
        values ('${COM_NOME}', '${GOV_ORG}', 'Lindomar Andrade', null, '+5584991110041', 'manual', now() - interval '20 days')
        on conflict do nothing;
      insert into public.conversations (id, organization_id, contact_id, channel_session_id, status, last_message_at) values
        ('${CONV_VELHO}', '${GOV_ORG}', '${VELHO}', '${GOV_SESSION}', 'open', now() - interval '10 days'),
        ('${CONV_NOVO}', '${GOV_ORG}', '${NOVO}', '${GOV_SESSION}', 'open', now() - interval '1 hour')
        on conflict do nothing;
      insert into public.messages (organization_id, conversation_id, channel_session_id, contact_id, type, direction, status, sent_at) values
        ('${GOV_ORG}', '${CONV_VELHO}', '${GOV_SESSION}', '${VELHO}', 'text', 'outbound', 'sent', now() - interval '10 days'),
        ('${GOV_ORG}', '${CONV_NOVO}', '${GOV_SESSION}', '${NOVO}', 'text', 'inbound', 'received', now() - interval '1 hour');
      insert into public.crm_tasks (id, organization_id, title, created_by, contact_id)
        values ('${TAREFA}', '${GOV_ORG}', 'Ligar para a Maria', '${GOV_AGENT_A}', '${NOVO}')
        on conflict do nothing;
    `);
    sql(`select public.fn_fundir_contatos_nono_digito();`);
  });

  it("fica o mais antigo; o outro aponta para ele", () => {
    expect(ultima(sql(`select is_merged_into from public.contacts where id = '${NOVO}';`))).toBe(VELHO);
    expect(ultima(sql(`select coalesce(is_merged_into::text, 'vivo') from public.contacts where id = '${VELHO}';`))).toBe("vivo");
  });

  it("as duas conversas no mesmo número viram uma, com as mensagens das duas", () => {
    const conversas = ultima(
      sql(`select count(*) from public.conversations where contact_id = '${VELHO}' and channel_session_id = '${GOV_SESSION}';`),
    );
    expect(conversas).toBe("1");
    const msgs = ultima(
      sql(`select count(*) from public.messages m join public.conversations c on c.id = m.conversation_id
             where c.contact_id = '${VELHO}';`),
    );
    expect(msgs).toBe("2");
    // Fica a de atividade mais recente.
    expect(ultima(sql(`select count(*) from public.conversations where id = '${CONV_NOVO}' and contact_id = '${VELHO}';`))).toBe("1");
  });

  it("todo FK é repontado (tarefa do gêmeo passa para quem fica)", () => {
    expect(ultima(sql(`select contact_id from public.crm_tasks where id = '${TAREFA}';`))).toBe(VELHO);
  });

  it("quem fica é COMPLETADO (nome, e-mail, LID), nunca sobrescrito", () => {
    const linha = ultima(
      sql(`select coalesce(display_name,'') || '|' || coalesce(email,'') || '|' || coalesce(wa_lid,'') || '|' || phone_number
             from public.contacts where id = '${VELHO}';`),
    );
    expect(linha).toBe("Maria pelo WhatsApp|maria@nono.test|99887766|+5584991110021");
  });

  it("0238: quem tem NOME cadastrado continua aparecendo com ele (o apelido do gêmeo não vira o nome visível)", () => {
    expect(ultima(sql(`select is_merged_into from public.contacts where id = '${APELIDO}';`))).toBe(COM_NOME);
    const linha = ultima(
      sql(`select coalesce(display_name, '(vazio)') || '|' || name from public.contacts where id = '${COM_NOME}';`),
    );
    expect(linha).toBe("(vazio)|Lindomar Andrade");
  });

  it("fixo com um 9 grudado não é tratado como a mesma pessoa", () => {
    expect(
      ultima(sql(`select count(*) from public.contacts where id in ('${FIXO_A}', '${FIXO_B}') and is_merged_into is null;`)),
    ).toBe("2");
  });

  it("deixa trilha em contato_fusoes, e rodar de novo não faz nada", () => {
    expect(ultima(sql(`select count(*) from public.contato_fusoes where contato_fundido = '${NOVO}';`))).toBe("1");
    const segunda = ultima(sql(`select public.fn_fundir_contatos_nono_digito()->>'fundidos';`));
    expect(segunda).toBe("0");
  });

  it("contato_fusoes e a função não são alcançáveis por anon/authenticated", () => {
    const out = ultima(
      sql(`select has_table_privilege('anon', 'public.contato_fusoes', 'select')::text || ','
               || has_table_privilege('authenticated', 'public.contato_fusoes', 'select')::text || ','
               || has_function_privilege('authenticated', 'public.fn_fundir_contatos_nono_digito()', 'execute')::text;`),
    );
    expect(out).toBe("false,false,false");
  });
});

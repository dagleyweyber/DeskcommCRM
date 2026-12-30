-- 0272 — Módulo Financeiro, Fase 1: seed do plano de contas padrão B'Laser.
--
-- Spec: Claude Doc "Spec Técnica F1" §8 (migration plan).
-- Fonte: Planilha "Despesas Blaser 2026.xlsx" (6 categorias + subcategorias).
--
-- A seed insere um plano de contas modelo que é copiado para cada org ao ativar
-- o módulo financeiro. Aqui rodamos direto para as orgs que já terão o módulo.
--
-- Idempotente: ON CONFLICT DO NOTHING (pelo código único por org).
-- Aditiva. Nenhum DROP.

-- ---------------------------------------------------------------------------
-- Função auxiliar: insere plano de contas padrão para uma org
-- ---------------------------------------------------------------------------
create or replace function public.fn_fin_seed_plano_contas(p_org uuid)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_cat uuid;
begin
  -- =========================================================================
  -- 1. DESPESAS FIXAS
  -- =========================================================================
  insert into public.fin_plano_contas (organization_id, codigo, nome, tipo, natureza, posicao)
  values (p_org, '1', 'Despesas Fixas', 'despesa', 'fixa', 1)
  on conflict do nothing
  returning id into v_cat;

  if v_cat is not null then
    insert into public.fin_plano_contas (organization_id, parent_id, codigo, nome, tipo, natureza, posicao) values
      (p_org, v_cat, '1.01', 'Aluguel',              'despesa', 'fixa', 1),
      (p_org, v_cat, '1.02', 'Condomínio',            'despesa', 'fixa', 2),
      (p_org, v_cat, '1.03', 'IPTU',                  'despesa', 'fixa', 3),
      (p_org, v_cat, '1.04', 'Energia Elétrica',      'despesa', 'fixa', 4),
      (p_org, v_cat, '1.05', 'Água',                  'despesa', 'fixa', 5),
      (p_org, v_cat, '1.06', 'Internet/Telefone',     'despesa', 'fixa', 6),
      (p_org, v_cat, '1.07', 'Seguro',                'despesa', 'fixa', 7),
      (p_org, v_cat, '1.08', 'Sistema/Software',      'despesa', 'fixa', 8),
      (p_org, v_cat, '1.09', 'Contador',              'despesa', 'fixa', 9),
      (p_org, v_cat, '1.10', 'Limpeza',               'despesa', 'fixa', 10)
    on conflict do nothing;
  end if;

  -- =========================================================================
  -- 2. DESPESAS VARIÁVEIS
  -- =========================================================================
  insert into public.fin_plano_contas (organization_id, codigo, nome, tipo, natureza, posicao)
  values (p_org, '2', 'Despesas Variáveis', 'despesa', 'variavel', 2)
  on conflict do nothing
  returning id into v_cat;

  if v_cat is not null then
    insert into public.fin_plano_contas (organization_id, parent_id, codigo, nome, tipo, natureza, posicao) values
      (p_org, v_cat, '2.01', 'Material de Consumo',   'despesa', 'variavel', 1),
      (p_org, v_cat, '2.02', 'Produtos Revenda',      'despesa', 'variavel', 2),
      (p_org, v_cat, '2.03', 'Marketing/Publicidade', 'despesa', 'variavel', 3),
      (p_org, v_cat, '2.04', 'Comissões',             'despesa', 'variavel', 4),
      (p_org, v_cat, '2.05', 'Taxa Cartão',           'despesa', 'variavel', 5),
      (p_org, v_cat, '2.06', 'Frete/Transporte',      'despesa', 'variavel', 6),
      (p_org, v_cat, '2.07', 'Manutenção Equipamento','despesa', 'variavel', 7)
    on conflict do nothing;
  end if;

  -- =========================================================================
  -- 3. EXTRAS / BANCOS / EQUIPAMENTOS
  -- =========================================================================
  insert into public.fin_plano_contas (organization_id, codigo, nome, tipo, natureza, posicao)
  values (p_org, '3', 'Extras / Bancos / Equipamentos', 'despesa', 'variavel', 3)
  on conflict do nothing
  returning id into v_cat;

  if v_cat is not null then
    insert into public.fin_plano_contas (organization_id, parent_id, codigo, nome, tipo, natureza, posicao) values
      (p_org, v_cat, '3.01', 'Parcela Equipamento',   'despesa', 'fixa', 1),
      (p_org, v_cat, '3.02', 'Empréstimo Bancário',   'despesa', 'fixa', 2),
      (p_org, v_cat, '3.03', 'Financiamento',         'despesa', 'fixa', 3),
      (p_org, v_cat, '3.04', 'Cartão de Crédito (fatura)', 'despesa', 'variavel', 4),
      (p_org, v_cat, '3.05', 'Juros e Multas',        'despesa', 'variavel', 5),
      (p_org, v_cat, '3.06', 'Investimento em Equipamento', 'despesa', 'variavel', 6)
    on conflict do nothing;
  end if;

  -- =========================================================================
  -- 4. EMPRESA / FOLHA + ENCARGOS
  -- =========================================================================
  insert into public.fin_plano_contas (organization_id, codigo, nome, tipo, natureza, posicao)
  values (p_org, '4', 'Folha de Pagamento + Encargos', 'despesa', 'fixa', 4)
  on conflict do nothing
  returning id into v_cat;

  if v_cat is not null then
    insert into public.fin_plano_contas (organization_id, parent_id, codigo, nome, tipo, natureza, posicao) values
      (p_org, v_cat, '4.01', 'Salários',              'despesa', 'fixa', 1),
      (p_org, v_cat, '4.02', 'INSS Patronal',         'despesa', 'fixa', 2),
      (p_org, v_cat, '4.03', 'FGTS',                  'despesa', 'fixa', 3),
      (p_org, v_cat, '4.04', 'Férias + 1/3',          'despesa', 'fixa', 4),
      (p_org, v_cat, '4.05', '13º Salário',           'despesa', 'fixa', 5),
      (p_org, v_cat, '4.06', 'Vale Transporte',       'despesa', 'fixa', 6),
      (p_org, v_cat, '4.07', 'Vale Alimentação',      'despesa', 'fixa', 7),
      (p_org, v_cat, '4.08', 'Plano de Saúde',        'despesa', 'fixa', 8),
      (p_org, v_cat, '4.09', 'Pró-labore',            'despesa', 'fixa', 9),
      (p_org, v_cat, '4.10', 'Impostos (DAS/ISS/IRPJ)', 'despesa', 'fixa', 10)
    on conflict do nothing;
  end if;

  -- =========================================================================
  -- 5. OUTROS / ADICIONAIS
  -- =========================================================================
  insert into public.fin_plano_contas (organization_id, codigo, nome, tipo, natureza, posicao)
  values (p_org, '5', 'Outros / Adicionais', 'despesa', 'variavel', 5)
  on conflict do nothing
  returning id into v_cat;

  if v_cat is not null then
    insert into public.fin_plano_contas (organization_id, parent_id, codigo, nome, tipo, natureza, posicao) values
      (p_org, v_cat, '5.01', 'Retirada de Sócios',    'despesa', 'variavel', 1),
      (p_org, v_cat, '5.02', 'Despesas Eventuais',    'despesa', 'variavel', 2),
      (p_org, v_cat, '5.03', 'Treinamento/Capacitação','despesa', 'variavel', 3),
      (p_org, v_cat, '5.04', 'Viagens',               'despesa', 'variavel', 4),
      (p_org, v_cat, '5.05', 'Doações/Patrocínios',   'despesa', 'variavel', 5)
    on conflict do nothing;
  end if;

  -- =========================================================================
  -- 6. RECEITAS
  -- =========================================================================
  insert into public.fin_plano_contas (organization_id, codigo, nome, tipo, natureza, posicao)
  values (p_org, '6', 'Receitas', 'receita', 'variavel', 6)
  on conflict do nothing
  returning id into v_cat;

  if v_cat is not null then
    insert into public.fin_plano_contas (organization_id, parent_id, codigo, nome, tipo, natureza, posicao) values
      (p_org, v_cat, '6.01', 'Vendas Clínica',        'receita', 'variavel', 1),
      (p_org, v_cat, '6.02', 'Dinheiro',              'receita', 'variavel', 2),
      (p_org, v_cat, '6.03', 'Pix/Transferência',     'receita', 'variavel', 3),
      (p_org, v_cat, '6.04', 'Cartão Crédito',        'receita', 'variavel', 4),
      (p_org, v_cat, '6.05', 'Cartão Débito',         'receita', 'variavel', 5),
      (p_org, v_cat, '6.06', 'Links de Pagamento',    'receita', 'variavel', 6),
      (p_org, v_cat, '6.07', 'Outras Receitas',       'receita', 'variavel', 7)
    on conflict do nothing;
  end if;

  -- Conta bancária padrão: Caixa
  insert into public.fin_contas_bancarias (organization_id, nome, tipo)
  values (p_org, 'Caixa', 'caixa')
  on conflict do nothing;
end;
$$;

-- A função não fica exposta ao PostgREST (só chamada internamente ou pelo admin)
revoke execute on function public.fn_fin_seed_plano_contas(uuid) from public, anon, authenticated;

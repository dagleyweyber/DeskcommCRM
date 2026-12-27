/**
 * Extrator Zandu → arquivo `deskcomm.migracao.v1` (migration 0266).
 *
 * Roda NA ABA do Zandu (pro.zandu.com.br, logado), colado no console ou
 * injetado. Só faz GET, com a sessão de quem está logado; o token nunca sai da
 * página nem entra no arquivo. O arquivo gerado é subido em
 * /app/clinica/migracao no CRM, que confere tudo de novo antes de gravar.
 *
 * Uso:
 *   await window.extrairZandu({ clientes: [{ nome: "Fulano", telefone: "+5584..." }] }); // → { totais, problemas }
 *   window.baixarArquivoMigracao(window.__migracao, "mossoro-5-clientes.json");
 *   // sem `clientes`: todos os clientes com saldo do relatório oficial "Saldo de clientes".
 *
 * Regras (as mesmas conferidas no teste de 5 clientes de 2026-12-27):
 *   - saldo por serviço = purchased + adjustments − consumed = scheduled + unscheduled;
 *   - linha com finishedAt = finalizada, não migra;
 *   - pacote = invoiceId (comanda); serviço repetido na mesma comanda é somado;
 *   - nome do serviço sem o prefixo de ordem do Zandu ("2 - Reprogramação Capilar " → "Reprogramação Capilar");
 *   - contrato = formulário com "Contrato" no título ligado à mesma comanda; o mais recente;
 *     assinado → links do PDF assinado e do relatório (o CRM copia); não assinado →
 *     texto do modelo com as variáveis preenchidas pelos dados da comanda (CPF mascarado).
 */
(() => {
  const API = {
    busca: "https://events-api.zandu.com.br/persons/search",
    pessoa: (id) => `https://events-api.zandu.com.br/persons/${id}/`,
    saldo: "https://pos-api.zandu.com.br/balance-results/",
    relatorio: "https://api.zandu.com.br/reports/customers/balance",
    formularios: "https://nps-api.zandu.com.br/forms-v2/forms/",
    formulario: (id) => `https://nps-api.zandu.com.br/forms-v2/forms/${id}/`,
    assinaturas: "https://nps-api.zandu.com.br/forms-v2/form-signatures/",
  };

  function sessao() {
    const t = JSON.parse(localStorage.getItem("token") || "null");
    if (!t || !t.token) throw new Error("Abra o Zandu logado antes de extrair.");
    return t.token;
  }

  async function get(base, params = {}) {
    const tok = sessao();
    const u = new URL(base);
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
    u.searchParams.set("token", tok);
    for (let tentativa = 1; ; tentativa++) {
      const r = await fetch(u, { headers: { Authorization: `Bearer ${tok}` } });
      if (r.ok) {
        const tx = await r.text();
        return tx ? JSON.parse(tx) : null;
      }
      if (tentativa >= 3 || (r.status < 500 && r.status !== 429)) throw new Error(`Zandu respondeu ${r.status} em ${u.pathname}`);
      await new Promise((ok) => setTimeout(ok, 1500 * tentativa));
    }
  }
  const lista = (x) => (Array.isArray(x) ? x : (x && (x.data || x.results || x.items)) || []);
  const pausa = (ms) => new Promise((ok) => setTimeout(ok, ms));

  const digitos = (s) => String(s || "").replace(/\D/g, "");
  function e164(tel) {
    const d = digitos(tel);
    if (!d) return null;
    return d.startsWith("55") ? `+${d}` : d.length >= 10 && d.length <= 11 ? `+55${d}` : `+${d}`;
  }
  const mesmoTelefone = (a, b) => {
    const x = digitos(a), y = digitos(b);
    if (!x || !y) return false;
    const semNove = (d) => (d.length === 13 ? d.slice(0, 4) + d.slice(5) : d.length === 11 ? d.slice(0, 2) + d.slice(3) : d);
    return x.endsWith(y.slice(-8)) && semNove(x.replace(/^55/, "")) === semNove(y.replace(/^55/, ""));
  };
  const nomeDoServico = (n) => String(n || "").replace(/^\s*\d+\s*-\s*/, "").trim();
  const normal = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();

  // ---- texto do contrato não assinado ----------------------------------
  const FUSO = "America/Sao_Paulo";
  const data = (iso) => (iso ? new Date(iso).toLocaleDateString("pt-BR", { timeZone: FUSO }) : "");
  const hora = (iso) => (iso ? new Date(iso).toLocaleTimeString("pt-BR", { timeZone: FUSO, hour: "2-digit", minute: "2-digit" }) : "");
  const reais = (v) => Number(v || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  function mascararCpf(doc) {
    const d = digitos(doc);
    return d.length === 11 ? `***.${d.slice(3, 6)}.${d.slice(6, 9)}-**` : d ? "***" : "";
  }
  function extenso(valor) {
    const U = ["", "um", "dois", "três", "quatro", "cinco", "seis", "sete", "oito", "nove", "dez", "onze", "doze", "treze", "quatorze", "quinze", "dezesseis", "dezessete", "dezoito", "dezenove"];
    const D = ["", "", "vinte", "trinta", "quarenta", "cinquenta", "sessenta", "setenta", "oitenta", "noventa"];
    const C = ["", "cento", "duzentos", "trezentos", "quatrocentos", "quinhentos", "seiscentos", "setecentos", "oitocentos", "novecentos"];
    const ate999 = (n) => {
      if (n === 100) return "cem";
      const c = Math.floor(n / 100), r = n % 100, p = [];
      if (c) p.push(C[c]);
      if (r) p.push(r < 20 ? U[r] : D[Math.floor(r / 10)] + (r % 10 ? ` e ${U[r % 10]}` : ""));
      return p.join(" e ");
    };
    const inteiro = (n) => {
      if (n === 0) return "zero";
      const mil = Math.floor(n / 1000), resto = n % 1000, p = [];
      if (mil) p.push(mil === 1 ? "mil" : `${ate999(mil)} mil`);
      if (resto) p.push((mil && (resto < 100 || resto % 100 === 0) ? "e " : "") + ate999(resto));
      return p.join(" ");
    };
    const total = Math.round(Number(valor || 0) * 100);
    const r = Math.floor(total / 100), c = total % 100;
    const partes = [];
    if (r || !c) partes.push(`${inteiro(r)} ${r === 1 ? "real" : "reais"}`);
    if (c) partes.push(`${inteiro(c)} ${c === 1 ? "centavo" : "centavos"}`);
    return partes.join(" e ");
  }
  function htmlParaTexto(html) {
    const el = document.createElement("div");
    el.innerHTML = String(html || "")
      .replace(/<img[^>]*>/gi, "")
      .replace(/<\/p>\s*/gi, "\n\n")
      .replace(/<br\s*\/?>/gi, "\n");
    return el.textContent.replace(/ /g, " ").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  }
  function textoDoContrato(det) {
    const doc = det.document || {};
    const ctx = doc.contextSnapshot || {};
    const p = ctx.person || {};
    const inv = ctx.invoice || {};
    const endereco = [p.address, p.number, p.complement, p.district, [p.city, p.state].filter(Boolean).join("/"), p.CEP]
      .filter(Boolean)
      .join(", ");
    const compra = (inv.services || [])
      .map((s) => `${s.quantity || 1}x ${nomeDoServico(s.service && s.service.name)}`)
      .join(", ");
    const pagamento = (inv.payments || [])
      .map((x) => `${(x.paymentMethod && x.paymentMethod.label) || x.type || "pagamento"} ${reais(x.value)}${x.installments > 1 ? ` em ${x.installments}x` : ""}`)
      .join(" + ");
    const vars = {
      nome: p.name || det.personName || "",
      nascimento: data(p.born),
      documento: mascararCpf(p.document),
      rg: p.RG || "",
      endereco,
      compra,
      datacompra: data(inv.createdAt),
      pagamento: pagamento || reais(inv.total),
      pagamentoporextenso: extenso(inv.total),
      vendedor: (ctx.attendant && ctx.attendant.userName) || det.attendantName || "",
      datadocumento: data(det.createdAt),
      datadocumentoporextenso: det.createdAt
        ? new Date(det.createdAt).toLocaleDateString("pt-BR", { timeZone: FUSO, day: "numeric", month: "long", year: "numeric" })
        : "",
      horadocumento: hora(det.createdAt),
    };
    const respostas = doc.answers || {};
    const blocos = ((doc.templateSnapshot && doc.templateSnapshot.blocks) || []).map((b) =>
      b.type === "label" ? htmlParaTexto(b.data && b.data.text) : `${b.label}: ${respostas[b.id] ?? ""}`,
    );
    return blocos
      .join("\n\n")
      .replace(/\{\{?\s*([a-z]+)\s*\}?\}/gi, (m, v) => (v.toLowerCase() in vars ? vars[v.toLowerCase()] : m))
      .slice(0, 190000);
  }

  // ---- pessoa ------------------------------------------------------------
  async function acharPessoa(c) {
    const achados = lista(await get(API.busca, { query: c.nome }));
    const porNome = achados.filter((x) => normal(x.name) === normal(c.nome));
    const candidatos = c.telefone ? porNome.filter((x) => mesmoTelefone(x.phone, c.telefone) || mesmoTelefone(x.phone2, c.telefone)) : porNome;
    if (candidatos.length !== 1) {
      throw new Error(`${c.nome}: ${candidatos.length === 0 ? "não achei no Zandu" : `${candidatos.length} cadastros iguais`} — confira à mão.`);
    }
    return candidatos[0];
  }

  // ---- contrato da comanda --------------------------------------------
  async function contratosDaPessoa(personId) {
    const forms = lista(await get(API.formularios, { personId })).filter((f) => /contrato/i.test(f.title || ""));
    const detalhes = [];
    for (const f of forms) {
      detalhes.push(await get(API.formulario(f.formV2FormId)));
      await pausa(150);
    }
    return detalhes;
  }
  async function contratoDaComanda(detalhes, invoiceId) {
    const daComanda = detalhes
      .filter((d) => d && d.document && d.document.invoiceId === invoiceId)
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    const det = daComanda[0];
    if (!det) return null;
    const assinaturas = lista(await get(API.assinaturas, { formV2FormId: det.formV2FormId }));
    const assinada = assinaturas.find((s) => s.signedAt) || null;
    const vista = assinaturas.find((s) => s.viewedAt) || null;
    const assinadoEm = det.signedAt || (assinada && assinada.signedAt) || null;
    return {
      titulo: det.title || "Contrato",
      criado_em: det.createdAt || null,
      origem_ref: det.formV2FormId,
      texto: textoDoContrato(det),
      assinatura: assinadoEm
        ? {
            assinado_em: assinadoEm,
            visualizado_em: (assinada && assinada.viewedAt) || (vista && vista.viewedAt) || null,
            chave: (assinada && assinada.friendlySignatureKey) || null,
            nome: (assinada && assinada.personName) || null,
          }
        : null,
      outros_contratos: daComanda.length - 1,
      arquivos_origem:
        assinadoEm && det.signedDocumentUrl
          ? { assinado_url: det.signedDocumentUrl, ...(det.signatureReportUrl ? { relatorio_url: det.signatureReportUrl } : {}) }
          : undefined,
    };
  }

  // ---- extração ------------------------------------------------------------
  async function clientesDoRelatorio() {
    const r = lista(await get(API.relatorio));
    const vistos = new Map();
    for (const l of r) {
      if (Number(l.scheduled || 0) + Number(l.unscheduled || 0) <= 0) continue;
      const chave = `${normal(l.name)}|${digitos(l.phone)}`;
      if (!vistos.has(chave)) vistos.set(chave, { nome: l.name, telefone: l.phone });
    }
    return [...vistos.values()];
  }

  window.extrairZandu = async function extrairZandu(opcoes = {}) {
    const clientes = opcoes.clientes || (await clientesDoRelatorio());
    const itens = [];
    const problemas = [];
    const totais = { clientes: 0, pacotes: 0, servicos: 0, agendado: 0, a_agendar: 0, sessoes: 0 };
    for (const c of clientes) {
      try {
        const pessoa = await acharPessoa(c);
        const linhas = lista(await get(API.saldo, { personId: pessoa.personId })).filter((l) => !l.finishedAt);
        const porComanda = new Map();
        for (const l of linhas) {
          const k = l.invoiceId || `sem-comanda-${l.balanceResultId}`;
          if (!porComanda.has(k)) porComanda.set(k, []);
          porComanda.get(k).push(l);
        }
        const detalhes = porComanda.size ? await contratosDaPessoa(pessoa.personId) : [];
        let pacotesDoCliente = 0;
        for (const [invoiceId, ls] of porComanda) {
          const porServico = new Map();
          for (const l of ls) {
            const nome = nomeDoServico(l.service && l.service.name);
            const s = porServico.get(nome) || { servico: nome, nome_origem: String((l.service && l.service.name) || "").trim(), comprado: 0, ajustes: 0, consumido: 0, agendado: 0, a_agendar: 0 };
            s.comprado += Number(l.purchased || 0);
            s.ajustes += Number(l.adjustments || 0);
            s.consumido += Number(l.consumed || 0);
            s.agendado += Number(l.scheduled || 0);
            s.a_agendar += Number(l.unscheduled || 0);
            porServico.set(nome, s);
          }
          const servicos = [...porServico.values()].map(({ nome_origem, ...s }) => ({ ...s, origem_ref: nome_origem }));
          const saldo = servicos.reduce((t, s) => t + s.agendado + s.a_agendar, 0);
          if (saldo <= 0) continue;
          const compraEm = ls.map((l) => l.purchaseAt).filter(Boolean).sort()[0] || null;
          itens.push({
            origem_ref: invoiceId,
            cliente: { nome: pessoa.name, telefone: e164(pessoa.phone), email: pessoa.email || null, origem_ref: pessoa.personId },
            pacote: { nome: servicos.map((s) => s.servico).join(" + ").slice(0, 200), compra_em: compraEm, servicos },
            contrato: await contratoDaComanda(detalhes, invoiceId),
          });
          pacotesDoCliente += 1;
          totais.pacotes += 1;
          totais.servicos += servicos.length;
          for (const s of servicos) {
            totais.agendado += s.agendado;
            totais.a_agendar += s.a_agendar;
          }
        }
        if (pacotesDoCliente) totais.clientes += 1;
        else problemas.push(`${c.nome}: sem saldo em aberto no Zandu.`);
      } catch (e) {
        problemas.push(e instanceof Error ? e.message : String(e));
      }
      await pausa(300);
    }
    totais.sessoes = totais.agendado + totais.a_agendar;
    const arquivo = {
      formato: "deskcomm.migracao.v1",
      sistema: "zandu",
      capturado_em: new Date().toISOString(),
      validade_meses: opcoes.validadeMeses || 12,
      totais_origem: { ...totais, problemas },
      itens,
    };
    window.__migracao = arquivo;
    return { totais, problemas };
  };

  window.baixarArquivoMigracao = function baixarArquivoMigracao(arquivo, nome) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify({ ...arquivo, arquivo_nome: nome }, null, 2)], { type: "application/json" }));
    a.download = nome;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };
})();

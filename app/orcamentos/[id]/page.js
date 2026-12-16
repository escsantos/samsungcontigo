"use client";
import { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { FileSpreadsheet, Repeat, UserCog, ArrowLeft, Check, X, Pencil, Save, Trash2, Plus, Search, CheckCircle2, Receipt, Paperclip, ExternalLink, AlertTriangle, XCircle, FileCheck2, Clock, Ban } from "lucide-react";
import { supabase, getPerfilAtual } from "../../../lib/supabaseClient";
import { nomeArquivoSeguro } from "../../../lib/arquivos";
import { buscarPecas } from "../../../lib/buscaPecas";
import AppShell from "../../../components/AppShell";
import Modal from "../../../components/Modal";
import CancelarPedidoModal from "../../../components/CancelarPedidoModal";
import LinhaDoTempo from "../../../components/LinhaDoTempo";
import { corCategoria, iconeCategoria } from "../../../lib/categorias";
import { getUnidadeAtiva } from "../../../lib/unidade";
import { registrarAuditoria } from "../../../lib/auditoria";
import { CORES_STATUS, ICONES_STATUS, FORMAS_PAGAMENTO, BANDEIRAS_CARTAO, PARCELAS_CARTAO, rotuloPagamentoPendente, textoDataPagamento, pagamentoTravado } from "../../../lib/estoque";
import { STATUS_ELEGIVEIS_NF, statusNotaFiscal, RESUMO_STATUS_NF } from "../../../lib/fiscal";
import { calcularPreco } from "../../../lib/precos";
import { ehClienteCustoZero } from "../../../lib/clientes";
import { exportarPecasPedido } from "../../../lib/exportarPecasPedido";

function fmtBRL(v) {
  if (v === null || v === undefined || isNaN(v)) return "—";
  return "R$ " + Number(v).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function hoje() {
  return new Date().toISOString().slice(0, 10);
}

const CORES_STATUS_FALLBACK = { bg: "rgba(139,147,161,0.14)", fg: "#5D6572" };
export default function DetalheOrcamentoPage() {
  const { id } = useParams();
  const router = useRouter();
  const [perfil, setPerfil] = useState(undefined);
  const [orcamento, setOrcamento] = useState(undefined);
  const [itens, setItens] = useState([]);
  const [ajustesPedido, setAjustesPedido] = useState([]); // ajustes feitos pelo Estoque (03/11/2026)
  const [alteracoesEntrega, setAlteracoesEntrega] = useState([]); // data da entrega corrigida (12/11/2026)
  const [ajustando, setAjustando] = useState(false);
  const [confirmarRejeitar, setConfirmarRejeitar] = useState(false);
  const [motivoRejeicao, setMotivoRejeicao] = useState("");
  const [processando, setProcessando] = useState(false);
  const [erro, setErro] = useState("");
  const [foraDaUnidade, setForaDaUnidade] = useState(false);
  const [cancelandoPedido, setCancelandoPedido] = useState(false);

  // JM3 Cliente escolhe peça alternativa quando o Estoque marca uma peça indisponível na Samsung
  const [trocandoIndisponivelJM3, setTrocandoIndisponivelJM3] = useState(null);
  const [termoBuscaAlternativa, setTermoBuscaAlternativa] = useState("");
  const [resultadosBuscaAlternativa, setResultadosBuscaAlternativa] = useState([]);
  const [buscandoAlternativa, setBuscandoAlternativa] = useState(false);
  const [salvandoAlternativa, setSalvandoAlternativa] = useState(false);
  const [erroAlternativa, setErroAlternativa] = useState("");

  // OS Interna — nº da ordem de serviço do sistema interno da loja
  const [editandoOS, setEditandoOS] = useState(false);
  const [osInternaEdit, setOsInternaEdit] = useState("");
  const [processandoOS, setProcessandoOS] = useState(false);

  const [buscaAberta, setBuscaAberta] = useState(false);
  const [termoBusca, setTermoBusca] = useState("");
  const [resultadosBusca, setResultadosBusca] = useState([]);
  const [buscando, setBuscando] = useState(false);
  const [qtdsBusca, setQtdsBusca] = useState({});
  const [pecasAdicionadasAgora, setPecasAdicionadasAgora] = useState([]);
  const [desconto, setDesconto] = useState("0");
  // Alteração do pedido aprovado pelo Vendedor (16/12/2026)
  const [modoAlteracao, setModoAlteracao] = useState(false);
  const [trocaAlvoId, setTrocaAlvoId] = useState(null);
  const [confirmarAlteracao, setConfirmarAlteracao] = useState(false);
  const [justificativaAlteracao, setJustificativaAlteracao] = useState("");
  const [salvandoAlteracao, setSalvandoAlteracao] = useState(false);
  const [erroAlteracao, setErroAlteracao] = useState("");

  // pagamento na revisão
  const [pagamentos, setPagamentos] = useState([]);
  const [seguirSemPagamento, setSeguirSemPagamento] = useState(false);
  const [pagamentoModalAberto, setPagamentoModalAberto] = useState(false);
  const [formaPagamento, setFormaPagamento] = useState(FORMAS_PAGAMENTO[0]);
  const [valorPagamento, setValorPagamento] = useState("");
  const [dataPagamento, setDataPagamento] = useState(hoje());
  const [arquivoAnexo, setArquivoAnexo] = useState(null);
  const [bandeiraCartao, setBandeiraCartao] = useState(BANDEIRAS_CARTAO[0]);
  const [parcelasCartao, setParcelasCartao] = useState(1);
  const [processandoPagamento, setProcessandoPagamento] = useState(false);

  useEffect(() => {
    carregar();
  }, [id]);

  async function carregar() {
    const p = await getPerfilAtual();
    setPerfil(p);
    const { data: orc } = await supabase
      .from("orcamentos")
      .select(`*, clientes(nome, celular, email, cnpj),
        criador:perfis!orcamentos_criado_por_fkey(nome),
        revisor:perfis!orcamentos_revisado_por_fkey(nome),
        validador:perfis!orcamentos_pagamento_validado_por_fkey(nome),
        liberador:perfis!orcamentos_liberado_sem_pagamento_por_fkey(nome),
        separador:perfis!orcamentos_separado_por_fkey(nome),
        entregador:perfis!orcamentos_entregue_por_fkey(nome),
        recebedor:perfis!orcamentos_recebimento_confirmado_por_fkey(nome),
        informanteOS:perfis!orcamentos_os_interna_por_fkey(nome),
        cancelador:perfis!orcamentos_cancelado_por_fkey(nome)`)
      .eq("id", id)
      .single();
    const unidadeAtiva = getUnidadeAtiva();
    if (orc && !["Cliente", "JM3 Cliente"].includes(p?.cargo) && unidadeAtiva && orc.unidade_id !== unidadeAtiva.id) {
      setOrcamento(null);
      setForaDaUnidade(true);
      return;
    }
    setOrcamento(orc);
    setDesconto(String(orc?.desconto || 0));
    const { data: its } = await supabase
      .from("orcamento_itens")
      .select("*, liberador:perfis!orcamento_itens_liberado_por_fkey(nome), indisponivelPor:perfis!orcamento_itens_indisponivel_por_fkey(nome), pnAlternativoPor:perfis!orcamento_itens_pn_alternativo_por_fkey(nome)")
      .eq("orcamento_id", id)
      .order("id");
    setItens(its || []);
    supabase.from("orcamento_ajustes").select("*").eq("orcamento_id", id).order("criado_em").then(({ data }) => setAjustesPedido(data || []));
    supabase.from("orcamento_entrega_alteracoes").select("*").eq("orcamento_id", id).order("criado_em").then(({ data }) => setAlteracoesEntrega(data || []));
    const { data: pags } = await supabase
      .from("pagamentos_orcamento")
      .select("*, registrador:perfis!pagamentos_orcamento_registrado_por_fkey(nome)")
      .eq("orcamento_id", id)
      .order("registrado_em");
    setPagamentos(pags || []);
    if (orc) {
      const totalPago = (pags || []).reduce((s, p) => s + Number(p.valor), 0);
      const faltando = Number(orc.valor_total || 0) - totalPago;
      setValorPagamento(faltando > 0 ? faltando.toFixed(2) : "");
    }
  }

  async function salvarOsInterna() {
    setProcessandoOS(true);
    const valor = osInternaEdit.trim() || null;
    const { error } = await supabase.rpc("salvar_os_interna", { p_orcamento_id: Number(id), p_valor: valor });
    setProcessandoOS(false);
    if (error) { setErro("Falha ao salvar a OS Interna: " + error.message); return; }
    await registrarAuditoria({
      tipoEvento: "edicao",
      entidade: "orcamentos",
      entidadeId: id,
      descricao: `OS Interna do pedido #${orcamento.numero_unidade} definida como "${valor || "—"}".`
    });
    setEditandoOS(false);
    carregar();
  }

  // Cliente J Macedo vende sempre pelo valor de custo — não existe desconto
  // a aplicar (já não tem margem pra descontar) nem exigência de pagamento
  // antecipado (paga no fechamento da semana).
  const ehCustoZero = ehClienteCustoZero(orcamento?.clientes?.cnpj);
  const subtotalItens = itens.reduce((s, i) => s + Number(i.venda_total || 0), 0);
  const descontoNum = ehCustoZero ? 0 : Math.min(Math.max(parseFloat(desconto) || 0, 0), subtotalItens);
  const totalComDesconto = subtotalItens - descontoNum;
  const custoTotalGeral = itens.reduce((s, i) => s + Number(i.custo_unitario || 0) * i.qtd, 0);
  const impostoPct = Number(orcamento?.imposto_total || 0);
  const impostoTotalGeral = totalComDesconto * (impostoPct / 100);
  const lucroFinal = totalComDesconto - custoTotalGeral - impostoTotalGeral;
  const margemFinal = totalComDesconto > 0 ? (lucroFinal / totalComDesconto) * 100 : 0;

  const totalAtual = totalComDesconto;

  function mudarQtdItem(itemId, valor) {
    const n = Math.max(1, parseInt(valor, 10) || 1);
    setItens((atual) =>
      atual.map((i) => (i.id === itemId ? { ...i, qtd: n, venda_total: Number(i.venda_unitario) * n } : i))
    );
  }

  function mudarCustoItem(itemId, valor) {
    const novoCusto = parseFloat(valor);
    setItens((atual) =>
      atual.map((i) => {
        if (i.id !== itemId) return i;
        const custo = isNaN(novoCusto) ? 0 : novoCusto;
        const { venda } = calcularPreco(custo, Number(orcamento.margem), Number(orcamento.imposto_total));
        return { ...i, custo_unitario: custo, venda_unitario: venda, venda_total: venda !== null ? venda * i.qtd : i.venda_total };
      })
    );
  }

  // Valor de venda da linha editável direto (ex: negociar um valor maior/menor
  // com o cliente) — não mexe no custo. O imposto e a margem (por item e no
  // resumo final) são sempre calculados a partir de i.venda_total, então já
  // recalculam sozinhos assim que esse valor muda. Edita o total da linha
  // (não o unitário) pra caber num campo só, numa linha só.
  function mudarVendaItem(itemId, valor) {
    const novoTotal = parseFloat(valor);
    setItens((atual) =>
      atual.map((i) => {
        if (i.id !== itemId) return i;
        const total = isNaN(novoTotal) ? 0 : novoTotal;
        return { ...i, venda_total: total, venda_unitario: i.qtd > 0 ? total / i.qtd : total };
      })
    );
  }

  function removerItem(itemId) {
    setItens((atual) => atual.filter((i) => i.id !== itemId));
  }

  // Duas formas de lançar o desconto, que ficam sincronizadas entre si:
  // 1) digita o desconto total → distribui proporcionalmente ao valor de
  //    venda de cada peça (método do maior resto, pra fechar exatamente o
  //    valor digitado mesmo com arredondamento de centavos);
  // 2) digita o desconto peça a peça → o campo do desconto total passa a
  //    mostrar a soma do que foi lançado em cada peça.
  function handleDescontoTotalChange(valorStr) {
    setDesconto(valorStr);
    if (itens.length === 0) return;
    const subtotal = itens.reduce((s, i) => s + Number(i.venda_total || 0), 0);
    const valor = Math.min(Math.max(parseFloat(valorStr) || 0, 0), subtotal);

    const base = itens.map((i) => {
      const share = subtotal > 0 ? Number(i.venda_total || 0) / subtotal : 1 / itens.length;
      const exato = valor * share;
      const arred = Math.floor(exato * 100) / 100;
      return { id: i.id, arred, resto: exato - arred };
    });
    const somaArred = base.reduce((s, b) => s + b.arred, 0);
    const faltamCentavos = Math.round((valor - somaArred) * 100);
    const ordemPorResto = [...base].sort((a, b) => b.resto - a.resto);
    const extraPorId = {};
    ordemPorResto.forEach((b, k) => { extraPorId[b.id] = k < faltamCentavos ? 0.01 : 0; });

    setItens((atual) =>
      atual.map((i) => {
        const b = base.find((x) => x.id === i.id);
        if (!b) return i;
        const valorItem = Math.round((b.arred + (extraPorId[i.id] || 0)) * 100) / 100;
        return { ...i, desconto_item: valorItem };
      })
    );
  }

  function mudarDescontoItem(itemId, valorStr) {
    setItens((atual) => {
      const novoItens = atual.map((i) => {
        if (i.id !== itemId) return i;
        const bruto = Number(i.venda_total || 0);
        const d = Math.min(Math.max(parseFloat(valorStr) || 0, 0), bruto);
        return { ...i, desconto_item: d };
      });
      const soma = novoItens.reduce((s, i) => s + Number(i.desconto_item || 0), 0);
      setDesconto(String(Math.round(soma * 100) / 100));
      return novoItens;
    });
  }

  useEffect(() => {
    if (!buscaAberta) return;
    const termo = termoBusca.trim();
    if (!termo) {
      setResultadosBusca([]);
      return;
    }
    const unidadeAtiva = getUnidadeAtiva();
    if (!unidadeAtiva) return;
    setBuscando(true);
    const t = setTimeout(async () => {
      const { data } = await buscarPecas(supabase, { unidadeId: unidadeAtiva.id, termos: [termo], limite: 30 });
      setResultadosBusca(data || []);
      setBuscando(false);
    }, 300);
    return () => clearTimeout(t);
  }, [termoBusca, buscaAberta]);

  function fecharBusca() {
    setTrocaAlvoId(null);
    setBuscaAberta(false);
    setTermoBusca("");
    setResultadosBusca([]);
    setQtdsBusca({});
    setPecasAdicionadasAgora([]);
  }

  function adicionarPeca(peca) {
    const qtdEscolhida = Math.max(1, parseInt(qtdsBusca[peca.id], 10) || 1);

    // trocar a peça (Part Number) de uma linha — mantém a quantidade
    if (trocaAlvoId !== null) {
      const { venda } = calcularPreco(peca.valor_unitario, Number(orcamento.margem), Number(orcamento.imposto_total));
      setItens((atual) =>
        atual.map((i) =>
          i.id === trocaAlvoId
            ? {
                ...i,
                peca_id: peca.id > 0 ? peca.id : null,
                modelo: peca.modelo,
                categoria: peca.categoria,
                codigo: peca.codigo,
                descricao_resumida: peca.descricao_resumida,
                descricao_peca: peca.descricao_peca,
                custo_unitario: peca.valor_unitario,
                venda_unitario: venda,
                venda_total: venda !== null ? venda * i.qtd : i.venda_total,
                desconto_item: 0,
                _trocada: true
              }
            : i
        )
      );
      fecharBusca();
      return;
    }

    if (itens.some((i) => i.codigo === peca.codigo)) {
      setItens((atual) =>
        atual.map((i) =>
          i.codigo === peca.codigo
            ? { ...i, qtd: i.qtd + qtdEscolhida, venda_total: Number(i.venda_unitario) * (i.qtd + qtdEscolhida) }
            : i
        )
      );
      setPecasAdicionadasAgora((atual) => [...atual, peca.id]);
      return;
    }
    const { venda } = calcularPreco(peca.valor_unitario, Number(orcamento.margem), Number(orcamento.imposto_total));
    const novoItem = {
      id: `novo-${peca.id}-${Date.now()}`,
      _novo: true,
      // peças "Não Classificado" (só existem em lotes_pecas, sem entrada no
      // catálogo GSPN) chegam com um id sintético negativo — não é um id
      // real de pecas_catalogo, então não pode ir na FK peca_id.
      peca_id: peca.id > 0 ? peca.id : null,
      modelo: peca.modelo,
      categoria: peca.categoria,
      codigo: peca.codigo,
      descricao_resumida: peca.descricao_resumida,
      descricao_peca: peca.descricao_peca,
      qtd: qtdEscolhida,
      custo_unitario: peca.valor_unitario,
      venda_unitario: venda,
      venda_total: venda * qtdEscolhida,
      desconto_item: 0
    };
    setItens((atual) => [...atual, novoItem]);
    setPecasAdicionadasAgora((atual) => [...atual, peca.id]);
  }

  // ---------- peça indisponível na Samsung — JM3 escolhe a peça alternativa ----------

  useEffect(() => {
    if (!trocandoIndisponivelJM3) return;
    const termo = termoBuscaAlternativa.trim();
    if (!termo) {
      setResultadosBuscaAlternativa([]);
      return;
    }
    const unidadeAtiva = getUnidadeAtiva();
    if (!unidadeAtiva) return;
    setBuscandoAlternativa(true);
    const t = setTimeout(async () => {
      const { data } = await buscarPecas(supabase, { unidadeId: unidadeAtiva.id, termos: [termo], limite: 30 });
      setResultadosBuscaAlternativa(data || []);
      setBuscandoAlternativa(false);
    }, 300);
    return () => clearTimeout(t);
  }, [termoBuscaAlternativa, trocandoIndisponivelJM3]);

  function abrirAlternativa(item) {
    setTrocandoIndisponivelJM3(item);
    setTermoBuscaAlternativa("");
    setResultadosBuscaAlternativa([]);
    setErroAlternativa("");
  }

  function fecharAlternativa() {
    setTrocandoIndisponivelJM3(null);
    setTermoBuscaAlternativa("");
    setResultadosBuscaAlternativa([]);
    setErroAlternativa("");
  }

  async function confirmarAlternativa(peca) {
    if (!trocandoIndisponivelJM3) return;
    setSalvandoAlternativa(true);
    setErroAlternativa("");
    const { error } = await supabase.rpc("trocar_peca_indisponivel_jm3", {
      p_item_id: trocandoIndisponivelJM3.id,
      p_peca_id: peca.id > 0 ? peca.id : null,
      p_modelo: peca.modelo,
      p_categoria: peca.categoria,
      p_codigo: peca.codigo,
      p_descricao_resumida: peca.descricao_resumida,
      p_descricao_peca: peca.descricao_peca
    });
    setSalvandoAlternativa(false);
    if (error) {
      setErroAlternativa("Falha ao trocar o Part Number: " + error.message);
      return;
    }
    await registrarAuditoria({
      tipoEvento: "edicao",
      entidade: "orcamentos",
      entidadeId: id,
      descricao: `JM3 escolheu peça alternativa para ${trocandoIndisponivelJM3.codigo} (indisponível na Samsung) no pedido #${orcamento.numero_unidade}: ${peca.codigo}.`
    });
    fecharAlternativa();
    carregar();
  }

  async function salvarAlteracaoVendedor() {
    setErroAlteracao("");
    if (justificativaAlteracao.trim().length < 5) {
      setErroAlteracao("Escreva a justificativa da alteração.");
      return;
    }
    setSalvandoAlteracao(true);
    const lista = itens.map((i) => ({
      id: i._novo ? null : i.id,
      peca_id: i.peca_id,
      modelo: i.modelo,
      categoria: i.categoria,
      codigo: i.codigo,
      descricao_resumida: i.descricao_resumida,
      descricao_peca: i.descricao_peca,
      qtd: i.qtd,
      custo_unitario: i.custo_unitario,
      venda_total: Math.round(Number(i.venda_total || 0) * 100) / 100,
      desconto_item: Math.round(Number(i.desconto_item || 0) * 100) / 100
    }));
    const { data, error } = await supabase.rpc("vendedor_alterar_pedido", {
      p_orcamento_id: Number(id),
      p_itens: lista,
      p_justificativa: justificativaAlteracao.trim()
    });
    setSalvandoAlteracao(false);
    if (error) {
      setErroAlteracao(error.message);
      return;
    }
    await registrarAuditoria({
      tipoEvento: "edicao",
      entidade: "orcamentos",
      entidadeId: id,
      descricao: `Pedido #${orcamento.numero_unidade} alterado após aprovação (total ${fmtBRL(data?.valor_antes)} → ${fmtBRL(data?.valor_depois)}). Motivo: ${justificativaAlteracao.trim()}`
    });
    setConfirmarAlteracao(false);
    setJustificativaAlteracao("");
    setAjustando(false);
    setModoAlteracao(false);
    carregar();
  }

  async function salvarAjustes() {
    setProcessando(true);
    setErro("");

    // 1º: descobre quais itens já existiam no banco ANTES de qualquer alteração
    const { data: itensNoBancoAntes } = await supabase.from("orcamento_itens").select("id").eq("orcamento_id", id);
    const idsExistentesAntes = (itensNoBancoAntes || []).map((i) => i.id);

    // 2º: dos que já existiam, quais continuam na lista local (não foram removidos com a lixeira)
    const idsParaManter = itens.filter((i) => !i._novo).map((i) => i.id);
    const idsParaExcluir = idsExistentesAntes.filter((oid) => !idsParaManter.includes(oid));
    if (idsParaExcluir.length > 0) {
      await supabase.from("orcamento_itens").delete().in("id", idsParaExcluir);
    }

    // 3º: atualiza qtd/custo/venda/desconto dos itens que já existiam e continuam
    for (const i of itens.filter((i) => !i._novo)) {
      const descontoItemClamp = Math.min(Math.max(Number(i.desconto_item) || 0, 0), Number(i.venda_total) || 0);
      await supabase
        .from("orcamento_itens")
        .update({
          qtd: i.qtd, custo_unitario: i.custo_unitario, venda_unitario: i.venda_unitario, venda_total: i.venda_total, desconto_item: descontoItemClamp,
          // peça trocada (botão de trocar Part Number)
          peca_id: i.peca_id ?? null, modelo: i.modelo, categoria: i.categoria, codigo: i.codigo,
          descricao_resumida: i.descricao_resumida, descricao_peca: i.descricao_peca
        })
        .eq("id", i.id);
    }

    // 4º: só agora insere os itens novos (depois de já ter decidido o que excluir)
    for (const i of itens.filter((i) => i._novo)) {
      const descontoItemClamp = Math.min(Math.max(Number(i.desconto_item) || 0, 0), Number(i.venda_total) || 0);
      const { error } = await supabase.from("orcamento_itens").insert({
        orcamento_id: id,
        peca_id: i.peca_id,
        modelo: i.modelo,
        categoria: i.categoria,
        codigo: i.codigo,
        descricao_resumida: i.descricao_resumida,
        descricao_peca: i.descricao_peca,
        qtd: i.qtd,
        custo_unitario: i.custo_unitario,
        venda_unitario: i.venda_unitario,
        venda_total: i.venda_total,
        desconto_item: descontoItemClamp
      });
      if (error) {
        setProcessando(false);
        setErro("Falha ao adicionar peça " + i.codigo + ": " + error.message);
        return;
      }
    }

    const novoTotal = itens.reduce((s, i) => s + Number(i.venda_total || 0), 0);
    const novoDesconto = Math.min(Math.max(parseFloat(desconto) || 0, 0), novoTotal);
    const { error } = await supabase
      .from("orcamentos")
      .update({ valor_total: novoTotal - novoDesconto, desconto: novoDesconto })
      .eq("id", id);
    setProcessando(false);
    if (error) {
      setErro("Falha ao salvar ajustes: " + error.message);
      return;
    }
    await registrarAuditoria({
      tipoEvento: "edicao",
      entidade: "orcamentos",
      entidadeId: id,
      descricao: `Orçamento #${orcamento.numero_unidade} ajustado (novo total ${fmtBRL(novoTotal - novoDesconto)}).`
    });
    setAjustando(false);
    carregar();
  }

  const totalPagoAgora = pagamentos.reduce((s, p) => s + Number(p.valor), 0) + Number(orcamento?.valor_herdado_pai || 0);
  const rotuloSemPagamento = rotuloPagamentoPendente(totalPagoAgora);
  const faltandoAgora = Number(orcamento?.valor_total || 0) - totalPagoAgora;
  const pagamentoCompleto = faltandoAgora <= 0.004;
  const percentualPagoAgora = Number(orcamento?.valor_total || 0) > 0 ? (totalPagoAgora / Number(orcamento.valor_total)) * 100 : 0;
  const atingiu30Porcento = percentualPagoAgora >= 30;
  // Cliente J Macedo paga no fechamento da semana — não exige pagamento
  // antecipado pra aprovar.
  const podeAprovar = ehCustoZero || atingiu30Porcento || seguirSemPagamento;

  async function adicionarPagamentoRevisao() {
    const valor = parseFloat(valorPagamento);
    if (!valor || valor <= 0) return;
    if (valor > faltandoAgora + 0.004) {
      setErro(`O valor não pode ser maior que o restante do pedido (${fmtBRL(faltandoAgora)}).`);
      return;
    }
    if (!arquivoAnexo) {
      setErro("Anexe o comprovante de pagamento pra concluir o registro.");
      return;
    }
    setProcessandoPagamento(true);
    setErro("");

    const nomeArquivo = `${id}/${Date.now()}-${nomeArquivoSeguro(arquivoAnexo.name)}`;
    const { error: errUpload } = await supabase.storage.from("comprovantes").upload(nomeArquivo, arquivoAnexo);
    if (errUpload) {
      setProcessandoPagamento(false);
      setErro("Falha ao subir o anexo: " + errUpload.message);
      return;
    }
    const anexoPath = nomeArquivo;

    const ehCartaoCredito = formaPagamento === "Cartão de Crédito";
    const { data: { user } } = await supabase.auth.getUser();
    const { error } = await supabase.from("pagamentos_orcamento").insert({
      orcamento_id: id,
      forma_pagamento: formaPagamento,
      valor,
      data_pagamento: null, // a data do pagamento é informada pelo Financeiro na confirmação do recebimento
      anexo_url: anexoPath,
      bandeira_cartao: ehCartaoCredito ? bandeiraCartao : null,
      parcelas: ehCartaoCredito ? parcelasCartao : null,
      registrado_por: user.id
    });

    if (error) {
      setProcessandoPagamento(false);
      setErro("Falha ao registrar pagamento: " + error.message);
      return;
    }

    const { data: pagsAtuais } = await supabase.from("pagamentos_orcamento").select("*").eq("orcamento_id", id);
    const totalPago = (pagsAtuais || []).reduce((s, p) => s + Number(p.valor), 0);
    if (totalPago >= Number(orcamento.valor_total) - 0.01 && orcamento.sem_pagamento) {
      await supabase.from("orcamentos").update({ sem_pagamento: false }).eq("id", id);
    }

    await registrarAuditoria({
      tipoEvento: "pagamento",
      entidade: "pagamentos_orcamento",
      entidadeId: id,
      descricao: `Pagamento registrado no orçamento #${orcamento.numero_unidade}: ${formaPagamento} — ${fmtBRL(valor)}.`
    });

    setArquivoAnexo(null);
    setBandeiraCartao(BANDEIRAS_CARTAO[0]);
    setParcelasCartao(1);
    setProcessandoPagamento(false);
    setPagamentoModalAberto(false);
    carregar();
  }

  async function excluirPagamentoRevisao(pagamentoId) {
    setProcessando(true);
    await supabase.from("pagamentos_orcamento").delete().eq("id", pagamentoId);
    await registrarAuditoria({
      tipoEvento: "exclusao",
      entidade: "pagamentos_orcamento",
      entidadeId: pagamentoId,
      descricao: `Pagamento excluído do orçamento #${orcamento.numero_unidade}.`
    });
    setProcessando(false);
    carregar();
  }

  const [editandoPagamento, setEditandoPagamento] = useState(null);
  const [edicaoPagamento, setEdicaoPagamento] = useState({});

  function iniciarEdicaoPagamento(p) {
    setEditandoPagamento(p.id);
    setEdicaoPagamento({
      forma_pagamento: p.forma_pagamento,
      valor: String(p.valor),
      data_pagamento: p.data_pagamento,
      bandeira_cartao: p.bandeira_cartao || BANDEIRAS_CARTAO[0],
      parcelas: p.parcelas || 1
    });
  }

  async function salvarEdicaoPagamento(pagamentoId) {
    const valor = parseFloat(edicaoPagamento.valor);
    if (!valor || valor <= 0) return;
    setProcessando(true);
    const ehCartaoCredito = edicaoPagamento.forma_pagamento === "Cartão de Crédito";
    await supabase
      .from("pagamentos_orcamento")
      .update({
        forma_pagamento: edicaoPagamento.forma_pagamento,
        valor,
        bandeira_cartao: ehCartaoCredito ? edicaoPagamento.bandeira_cartao : null,
        parcelas: ehCartaoCredito ? edicaoPagamento.parcelas : null
      })
      .eq("id", pagamentoId);
    await registrarAuditoria({
      tipoEvento: "edicao",
      entidade: "pagamentos_orcamento",
      entidadeId: pagamentoId,
      descricao: `Pagamento editado no orçamento #${orcamento.numero_unidade}: ${edicaoPagamento.forma_pagamento} — ${fmtBRL(valor)}.`
    });
    setProcessando(false);
    setEditandoPagamento(null);
    carregar();
  }

  async function verComprovanteRevisao(anexoUrl) {
    if (!anexoUrl) return;
    const { data, error } = await supabase.storage.from("comprovantes").createSignedUrl(anexoUrl, 3600);
    if (!error && data) window.open(data.signedUrl, "_blank");
  }

  async function aprovar() {
    if (!podeAprovar) {
      setErro("Receba pelo menos 30% do valor ou marque \"Concordo em seguir com pagamento inferior a 30%\" antes de aprovar.");
      return;
    }
    setProcessando(true);
    setErro("");
    const { data: { user } } = await supabase.auth.getUser();

    if (!atingiu30Porcento && seguirSemPagamento) {
      await supabase.from("notificacoes").insert({
        tipo: "pedido_sem_pagamento",
        mensagem: `Pedido #${orcamento.numero_unidade} (${orcamento.clientes?.nome || ""}) foi aprovado com pagamento abaixo de 30% (recebido ${fmtBRL(totalPagoAgora)} de ${fmtBRL(orcamento.valor_total)}).`
      });
    }

    const { error } = await supabase
      .from("orcamentos")
      .update({
        status: "Aguardando Separação/Compra",
        revisado_por: user.id,
        revisado_em: new Date().toISOString(),
        // Cliente J Macedo paga no fechamento da semana — não é uma
        // pendência de pagamento (não bloqueia liberar entrega no Estoque).
        sem_pagamento: ehCustoZero ? false : !pagamentoCompleto
      })
      .eq("id", id);
    setProcessando(false);
    if (error) {
      setErro("Falha ao aprovar: " + error.message);
      return;
    }
    await registrarAuditoria({
      tipoEvento: "status",
      entidade: "orcamentos",
      entidadeId: id,
      descricao: `Orçamento #${orcamento.numero_unidade} aprovado (${orcamento.status} → Aguardando Separação/Compra).`
    });
    carregar();
  }

  async function rejeitar() {
    setProcessando(true);
    setErro("");
    const { data: { user } } = await supabase.auth.getUser();
    const { error } = await supabase
      .from("orcamentos")
      .update({
        status: "Rejeitado",
        motivo_rejeicao: motivoRejeicao.trim() || null,
        revisado_por: user.id,
        revisado_em: new Date().toISOString()
      })
      .eq("id", id);
    setProcessando(false);
    setConfirmarRejeitar(false);
    if (error) {
      setErro("Falha ao rejeitar: " + error.message);
      return;
    }
    await registrarAuditoria({
      tipoEvento: "status",
      entidade: "orcamentos",
      entidadeId: id,
      descricao: `Orçamento #${orcamento.numero_unidade} rejeitado.${motivoRejeicao.trim() ? " Motivo: " + motivoRejeicao.trim() : ""}`
    });
    carregar();
  }

  if (perfil === undefined || orcamento === undefined) {
    return <AppShell titulo="Orçamento"><p className="text-muted text-sm">Carregando...</p></AppShell>;
  }

  if (!orcamento) {
    return (
      <AppShell titulo="Orçamento">
        <p className="text-sm text-muted">
          {foraDaUnidade
            ? "Esse pedido pertence a outra unidade. Troque de unidade pra acessá-lo."
            : "Orçamento não encontrado."}
        </p>
      </AppShell>
    );
  }

  // CORREÇÃO — JM3 Cliente volta a poder ajustar/aprovar/rejeitar o próprio
  // pedido, mas só enquanto "Pendente de Análise" (é a condição acima, no
  // "orcamento.status ==="). Depois de confirmado (aprovado ou rejeitado) o
  // status muda e essa mesma checagem já tira o botão — vira a equipe quem
  // trata dali pra frente (editar OS Interna, cancelar etc. continuam só da
  // equipe, ver mais abaixo). Não precisou mudar RLS: como cada login JM3
  // Cliente já é o vendedor_id do próprio pedido (ver carrinho/page.js),
  // as policies genéricas de "vendedor_id = auth.uid()" em orcamentos e
  // orcamento_itens já cobrem esse update/insert/delete.
  const podeRevisar = orcamento.status === "Pendente de Análise" && ["Administrador", "Diretor", "Gerente", "Supervisor", "JM3 Cliente", "Vendedor"].includes(perfil?.cargo);
  const cor = CORES_STATUS[orcamento.status] || CORES_STATUS_FALLBACK;
  const IconeStatusAtual = ICONES_STATUS[orcamento.status];
  const mostraCusto = perfil?.cargo !== "Cliente";
  // (16/12/2026) depois de aprovado, o pedido ainda pode ser alterado em
  // "Aguardando Separação/Compra", sem pedido de compra Samsung e sem Delivery
  const temPedidoCompra = !!String(orcamento.numero_pedido_compra || "").trim();
  const podeAlterarAprovado =
    orcamento.status === "Aguardando Separação/Compra" &&
    !temPedidoCompra &&
    !itens.some((i) => i.liberado) &&
    ["Administrador", "Diretor", "Gerente", "Supervisor", "Vendedor"].includes(perfil?.cargo) &&
    (perfil?.cargo !== "Vendedor" || orcamento.vendedor_id === perfil?.id || orcamento.criado_por === perfil?.id);
  const alteracaoPendente = !!orcamento.alterado_vendedor_em && !orcamento.alterado_vendedor_ciente_em;
  const totalPagoAlteracao = pagamentos.reduce((s, p) => s + Number(p.valor), 0) + Number(orcamento.valor_herdado_pai || 0);

  return (
    <AppShell titulo={`Orçamento #${orcamento.numero_unidade}`}>
      <div className="flex items-center justify-between gap-3 mb-4 flex-wrap">
      <button onClick={() => router.push("/orcamentos")} className="flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <ArrowLeft size={15} />
        Voltar para Orçamentos
      </button>
        <button
          className="btn-secondary text-sm"
          onClick={() => exportarPecasPedido({ orcamento, itens, mostrarCusto: mostraCusto })}
          disabled={!itens || itens.length === 0}
          title="Baixar as peças deste pedido em Excel"
        >
          <FileSpreadsheet size={15} />
          Baixar peças (Excel)
        </button>
      </div>

      <div className="card p-6 mb-4">
        <div className="flex items-center justify-between flex-wrap gap-3">
          <div>
            <p className="font-display font-semibold text-lg">{orcamento.clientes?.nome}</p>
            <p className="text-sm text-muted">{orcamento.clientes?.celular || orcamento.clientes?.email || ""}</p>
          </div>
          <span className="text-xs font-mono font-bold px-3 py-1 rounded-full inline-flex items-center gap-1.5" style={{ background: cor.bg, color: cor.fg }}>
            {IconeStatusAtual && <IconeStatusAtual size={13} />}
            {orcamento.status}
          </span>
        </div>
        {perfil?.cargo !== "Cliente" && (
          <div className="flex items-center gap-2 mt-3">
            <p className="text-xs text-muted">OS Interna:</p>
            {editandoOS ? (
              <>
                <input
                  className="field-input py-1 px-2 text-xs font-mono w-32"
                  placeholder="nº da OS"
                  value={osInternaEdit}
                  onChange={(e) => setOsInternaEdit(e.target.value)}
                  autoFocus
                />
                <button className="text-muted hover:text-ink" disabled={processandoOS} onClick={salvarOsInterna}>
                  <Save size={13} />
                </button>
                <button className="text-muted hover:text-danger" onClick={() => setEditandoOS(false)}>
                  <X size={13} />
                </button>
              </>
            ) : (
              <>
                <span className="font-mono text-xs font-semibold">{orcamento.os_interna || "—"}</span>
                {["Administrador", "Diretor", "Gerente", "Supervisor", "Vendedor", "JM3 Cliente"].includes(perfil?.cargo) && (
                  <button
                    className="text-muted hover:text-ink"
                    onClick={() => { setOsInternaEdit(orcamento.os_interna || ""); setEditandoOS(true); }}
                    title="Editar OS Interna"
                  >
                    <Pencil size={12} />
                  </button>
                )}
              </>
            )}
          </div>
        )}
        {orcamento.alterado_vendedor_em && (
          <div
            className={`mt-4 rounded-lg px-3 py-2 text-xs font-semibold flex items-center gap-2 ${alteracaoPendente ? "selo-alterado-vendedor" : ""}`}
            style={alteracaoPendente ? undefined : { background: "var(--canvas)", color: "var(--muted, #5D6572)" }}
          >
            <UserCog size={14} className={alteracaoPendente ? "icone-alterado-vendedor" : ""} />
            {orcamento.alterado_vendedor_cargo === "Vendedor" ? "ALTERADO PELO VENDEDOR" : "ALTERADO APÓS APROVAÇÃO"} — {orcamento.alterado_vendedor_por_nome}, {new Date(orcamento.alterado_vendedor_em).toLocaleString("pt-BR")}
            {alteracaoPendente ? " · aguardando ciente do Estoque" : ` · Estoque ciente (${orcamento.alterado_vendedor_ciente_por_nome || ""})`}
          </div>
        )}
        {podeAlterarAprovado && !ajustando && (
          <div className="mt-4 rounded-lg px-3 py-2 text-xs flex items-center justify-between gap-2 flex-wrap" style={{ background: "rgba(122,79,176,0.10)", color: "#6B3FA0" }}>
            <span>O pedido ainda pode ser alterado (quantidade, peças, valor e desconto) até o Estoque registrar o pedido de compra Samsung.</span>
            <button className="btn-secondary text-xs py-1.5" onClick={() => { setModoAlteracao(true); setAjustando(true); }}>
              <Pencil size={13} />
              Alterar pedido
            </button>
          </div>
        )}
        {orcamento.sem_pagamento && (
          <div
            className="mt-4 rounded-lg px-3 py-2 text-xs font-semibold flex items-center gap-2"
            style={{ background: rotuloSemPagamento.bg, color: rotuloSemPagamento.fg }}
          >
            <AlertTriangle size={14} />
            {rotuloSemPagamento.texto} — este pedido segue o fluxo antes do pagamento estar completo
          </div>
        )}
        {orcamento.status === "Rejeitado" && orcamento.motivo_rejeicao && (
          <div className="mt-4 rounded-lg bg-danger-soft text-danger text-sm px-3 py-2">
            Motivo: {orcamento.motivo_rejeicao}
          </div>
        )}
        {orcamento.status === "Cancelado" && (
          <div className="mt-4 rounded-lg bg-danger-soft text-danger text-sm px-3 py-2">
            Pedido cancelado{orcamento.cancelado_em ? ` em ${new Date(orcamento.cancelado_em).toLocaleString("pt-BR")}` : ""}.
            {orcamento.motivo_cancelamento && <> Motivo: {orcamento.motivo_cancelamento}</>}
          </div>
        )}
        {STATUS_ELEGIVEIS_NF.includes(orcamento.status) && (() => {
          const statusNF = statusNotaFiscal(orcamento);
          const resumo = RESUMO_STATUS_NF[statusNF];
          return (
            <div className="mt-4 rounded-lg px-3 py-2 text-xs flex items-center gap-2" style={{ background: resumo.bg, color: resumo.fg }}>
              {statusNF === "marcada_depois" ? <Clock size={14} /> : <FileCheck2 size={14} />}
              {statusNF === "emitida"
                ? <>Nota Fiscal nº <b className="font-mono">{orcamento.nota_fiscal_numero}</b> emitida{orcamento.nota_fiscal_emitida_em ? ` em ${new Date(orcamento.nota_fiscal_emitida_em).toLocaleDateString("pt-BR")}` : ""}.</>
                : statusNF === "marcada_depois"
                ? "Nota Fiscal marcada pra emitir depois — ainda não saiu."
                : "Nota Fiscal ainda não registrada."}
            </div>
          );
        })()}
        {!["Pendente de Análise", "Rejeitado", "Cancelado"].includes(orcamento.status) && !orcamento.entregue &&
          (["Administrador", "Diretor", "Gerente", "Supervisor", "Vendedor"].includes(perfil?.cargo) ||
            (perfil?.cargo === "JM3 Cliente" && (orcamento.numero_pedido_compra == null || orcamento.status === "Peça Indisponível Samsung"))) && (
          <button
            onClick={() => setCancelandoPedido(true)}
            className="text-sm mt-4 hover:underline flex items-center gap-1.5"
            style={{ color: "var(--danger)" }}
          >
            <XCircle size={14} />
            Cancelar pedido / registrar desistência
          </button>
        )}
        {orcamento.status !== "Pendente de Análise" && orcamento.status !== "Rejeitado" && ["Administrador", "Diretor", "Gerente", "Supervisor", "JM3 Cliente", "Estoque"].includes(perfil?.cargo) && (
          <button
            onClick={() => router.push(`/estoque/${orcamento.id}`)}
            className="text-sm mt-4 hover:underline"
            style={{ color: "var(--accent)" }}
          >
            Ver acompanhamento no Estoque →
          </button>
        )}
      </div>

      {ajustando && (
        <div className="mb-4">
          <button className="btn-secondary text-sm" onClick={() => setBuscaAberta(true)}>
            <Plus size={15} />
            Adicionar peça
          </button>
        </div>
      )}

      <div className="card overflow-hidden mb-4">
        <table className="w-full text-sm table-fixed">
          <thead>
            <tr className="bg-canvas border-b border-line text-[10px] uppercase tracking-wide text-muted font-mono">
              <th className="text-left px-3 py-2.5" style={{ width: mostraCusto ? "28%" : "58%" }}>Peça</th>
              <th className="text-center px-3 py-2.5" style={{ width: "8%" }}>Qtd</th>
              {mostraCusto && (
                <>
                  <th className="text-right px-3 py-2.5" style={{ width: "15%" }}>Custo / Imposto</th>
                  <th className="text-right px-3 py-2.5" style={{ width: "13%" }}>Lucro / Margem</th>
                </>
              )}
              <th className="text-right px-3 py-2.5" style={{ width: mostraCusto ? "13%" : "28%" }}>{mostraCusto ? "Venda" : "Valor"}</th>
              {mostraCusto && !ehCustoZero && <th className="text-right px-3 py-2.5" style={{ width: "15%" }}>{ajustando ? "Desconto" : "Vlr. C/ Desc."}</th>}
              {ajustando && <th style={{ width: "6%" }}></th>}
            </tr>
          </thead>
          <tbody>
            {itens.map((i) => {
              const corCat = corCategoria(i.categoria);
              const Icone = iconeCategoria(i.categoria);
              const custoTotal = Number(i.custo_unitario || 0) * i.qtd;
              const impostoPct = Number(orcamento.imposto_total || 0);
              const impostoValor = Number(i.venda_total || 0) * (impostoPct / 100);
              const lucroLiquido = Number(i.venda_total || 0) - custoTotal - impostoValor;
              const margemItem = Number(i.venda_total || 0) > 0 ? (lucroLiquido / Number(i.venda_total)) * 100 : 0;
              return (
                <tr key={i.id} className="border-b border-line last:border-0 align-top" style={{ background: i._novo ? "var(--accent-soft)" : "transparent" }}>
                  <td className="px-3 py-2.5">
                    <p className="font-mono font-medium text-xs truncate">{i.modelo}</p>
                    <span className="text-[9.5px] font-mono font-bold px-1.5 py-0.5 rounded inline-flex items-center gap-1 my-1" style={{ background: corCat.bg, color: corCat.fg }}>
                      <Icone size={10} />
                      {i.categoria}
                    </span>
                    <p className="font-mono text-xs truncate" style={{ color: "var(--accent)" }}>{i.codigo}</p>
                    <p className="text-muted text-xs truncate">{i.descricao_resumida}</p>
                    {i.indisponivel && (
                      <div className="mt-1.5 rounded-md px-2 py-1.5" style={{ background: "rgba(214,51,108,0.1)" }}>
                        <p className="text-[10.5px] font-semibold flex items-center gap-1" style={{ color: "#D6336C" }}>
                          <Ban size={11} />
                          Indisponível na Samsung{i.indisponivelPor?.nome ? ` — ${i.indisponivelPor.nome}` : ""}
                        </p>
                        {i.indisponivel_motivo && <p className="text-[10.5px] text-muted mt-0.5">{i.indisponivel_motivo}</p>}
                        {perfil?.cargo === "JM3 Cliente" && (
                          <button
                            onClick={() => abrirAlternativa(i)}
                            className="text-[10.5px] font-semibold mt-1 hover:underline"
                            style={{ color: "var(--accent)" }}
                          >
                            Escolher peça alternativa →
                          </button>
                        )}
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-2.5 text-center">
                    {ajustando ? (
                      <input
                        type="number"
                        min={1}
                        className="field-input py-1 px-1.5 text-center font-mono w-14 mx-auto"
                        value={i.qtd}
                        onChange={(e) => mudarQtdItem(i.id, e.target.value)}
                      />
                    ) : (
                      i.qtd
                    )}
                  </td>
                  {mostraCusto && (
                    <>
                      <td className="px-3 py-2.5 text-right text-xs">
                        {ajustando ? (
                          <input
                            type="number"
                            step="0.01"
                            className="field-input py-1 px-1.5 text-right font-mono w-full"
                            value={i.custo_unitario ?? ""}
                            onChange={(e) => mudarCustoItem(i.id, e.target.value)}
                            title="Custo editável só pra este pedido — não altera a base de peças"
                          />
                        ) : (
                          <p className="font-mono">{fmtBRL(custoTotal)}</p>
                        )}
                        <p className="font-mono text-muted mt-0.5">imp. {fmtBRL(impostoValor)}</p>
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono text-xs">
                        <p>{fmtBRL(lucroLiquido)}</p>
                        <p className="text-muted">{margemItem.toFixed(1)}%</p>
                      </td>
                    </>
                  )}
                  <td className="px-3 py-2.5 text-right text-sm">
                    {ajustando ? (
                      <input
                        type="number"
                        step="0.01"
                        className="field-input py-1 px-1.5 text-right font-mono font-semibold w-full"
                        value={i.venda_total ?? ""}
                        onChange={(e) => mudarVendaItem(i.id, e.target.value)}
                        title="Valor de venda da linha editável só pra este pedido — o imposto e a margem recalculam na hora"
                      />
                    ) : (
                      <p className="font-mono font-semibold" style={{ color: mostraCusto ? "#2C7C6E" : undefined }}>{fmtBRL(i.venda_total)}</p>
                    )}
                  </td>
                  {mostraCusto && !ehCustoZero && (
                    <td className="px-3 py-2.5 text-right text-sm">
                      {ajustando ? (
                        <>
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            className="field-input py-1 px-1.5 text-right font-mono w-full"
                            value={i.desconto_item ?? 0}
                            onChange={(e) => mudarDescontoItem(i.id, e.target.value)}
                            title="Desconto lançado só nesta peça — o campo de desconto total acima passa a somar os valores lançados peça a peça"
                          />
                          {Number(i.desconto_item || 0) > 0 && (
                            <p className="font-mono text-[10px] text-muted mt-0.5">= {fmtBRL(Number(i.venda_total || 0) - Number(i.desconto_item || 0))}</p>
                          )}
                        </>
                      ) : Number(i.desconto_item || 0) > 0 ? (
                        <>
                          <p className="font-mono font-semibold">{fmtBRL(Number(i.venda_total || 0) - Number(i.desconto_item || 0))}</p>
                          <p className="font-mono text-[10px] text-danger">- {fmtBRL(i.desconto_item)}</p>
                        </>
                      ) : (
                        <p className="font-mono font-semibold">{fmtBRL(i.venda_total)}</p>
                      )}
                    </td>
                  )}
                  {ajustando && (
                    <td className="px-3 py-2.5 text-right whitespace-nowrap">
                      <button
                        onClick={() => { setTrocaAlvoId(i.id); setBuscaAberta(true); }}
                        className="text-muted hover:text-ink mr-2"
                        title="Trocar a peça (Part Number)"
                      >
                        <Repeat size={15} />
                      </button>
                      <button onClick={() => removerItem(i.id)} className="text-muted hover:text-danger" title="Remover peça">
                        <Trash2 size={15} />
                      </button>
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {ajustando && mostraCusto && (
        <div className="card p-5 mb-4">
          <p className="font-display font-semibold text-sm mb-3">Desconto no valor final</p>
          <div className="flex items-center gap-2 max-w-xs mb-4">
            <span className="text-sm text-muted">R$</span>
            <input
              type="number"
              step="0.01"
              min="0"
              className="field-input disabled:opacity-60"
              value={ehCustoZero ? 0 : desconto}
              disabled={ehCustoZero}
              onChange={(e) => handleDescontoTotalChange(e.target.value)}
            />
          </div>
          {ehCustoZero && (
            <p className="text-xs text-muted -mt-2 mb-4">Não há desconto pra esse cliente — o pedido já é vendido pelo valor de custo.</p>
          )}
          {!ehCustoZero && (
            <p className="text-xs text-muted -mt-2 mb-4">
              Digite aqui pra distribuir o desconto proporcionalmente entre as peças, ou lance o desconto peça a peça na coluna "Desconto" da tabela acima — os dois campos ficam sincronizados.
            </p>
          )}

          <p className="text-xs font-semibold text-muted mb-2">Resumo da negociação</p>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="bg-canvas rounded-lg p-3">
              <p className="text-[11px] text-muted">Subtotal</p>
              <p className="font-mono font-semibold">{fmtBRL(subtotalItens)}</p>
            </div>
            <div className="bg-canvas rounded-lg p-3">
              <p className="text-[11px] text-muted">Desconto</p>
              <p className="font-mono font-semibold text-danger">- {fmtBRL(descontoNum)}</p>
            </div>
            <div className="bg-canvas rounded-lg p-3">
              <p className="text-[11px] text-muted">Total com desconto</p>
              <p className="font-mono font-semibold" style={{ color: "var(--accent)" }}>{fmtBRL(totalComDesconto)}</p>
            </div>
            <div className="bg-canvas rounded-lg p-3">
              <p className="text-[11px] text-muted">Lucro líquido final</p>
              <p className="font-mono font-semibold" style={{ color: lucroFinal >= 0 ? "#2C7C6E" : "var(--danger)" }}>{fmtBRL(lucroFinal)}</p>
            </div>
          </div>
          <div className="mt-3 flex items-center gap-2">
            <span className="text-xs text-muted">Margem final:</span>
            <span
              className="text-xs font-mono font-bold px-2 py-0.5 rounded"
              style={{
                background: margemFinal >= 30 ? "rgba(63,167,150,0.14)" : margemFinal >= 20 ? "rgba(232,163,61,0.14)" : "var(--danger-soft)",
                color: margemFinal >= 30 ? "#2C7C6E" : margemFinal >= 20 ? "#C2801F" : "var(--danger)"
              }}
            >
              {margemFinal.toFixed(1)}%
            </span>
          </div>
        </div>
      )}

      {podeRevisar && !ajustando && (
        <div className="card p-5 mb-4">
          <div className="flex items-center justify-between flex-wrap gap-3">
            <div>
              <p className="font-display font-semibold text-sm flex items-center gap-2 mb-1">
                <Receipt size={16} style={{ color: "var(--accent)" }} />
                Pagamento
              </p>
              <p className="text-xs text-muted">
                Total pago: <b className="font-mono text-ink">{fmtBRL(totalPagoAgora)}</b>
                {" ("}{percentualPagoAgora.toFixed(0)}%{") · "}
                {ehCustoZero ? (
                  <span className="font-semibold" style={{ color: "var(--accent)" }}>Pagamento no fechamento da semana</span>
                ) : pagamentoCompleto ? (
                  <span className="font-semibold" style={{ color: "#2C7C6E" }}>Completo ✓</span>
                ) : atingiu30Porcento ? (
                  <span className="font-semibold" style={{ color: "#2C7C6E" }}>≥ 30% recebido — pode aprovar ✓</span>
                ) : (
                  <span className="font-semibold text-danger">Faltam {fmtBRL(faltandoAgora)} pra completar (mín. 30%: {fmtBRL(Number(orcamento.valor_total) * 0.3)})</span>
                )}
              </p>
            </div>
            <button className="btn-secondary" onClick={() => setPagamentoModalAberto(true)}>
              <Plus size={15} />
              Registrar pagamento
            </button>
          </div>

          {ehCustoZero ? (
            <div className="flex items-start gap-2.5 mt-4 p-3 rounded-lg border border-line" style={{ background: "var(--accent-soft)" }}>
              <span className="text-xs">
                <span className="font-medium">Esse cliente não precisa de pagamento antecipado.</span>
                <span className="block text-muted mt-0.5">
                  O pagamento é feito no fechamento da semana — o pedido pode ser aprovado normalmente sem receber nada adiantado.
                </span>
              </span>
            </div>
          ) : (
            !atingiu30Porcento && (
              <label className="flex items-start gap-2.5 mt-4 p-3 rounded-lg border border-line cursor-pointer">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={seguirSemPagamento}
                  onChange={(e) => setSeguirSemPagamento(e.target.checked)}
                />
                <span className="text-xs">
                  <span className="font-medium">Concordo em seguir com pagamento inferior a 30%</span>
                  <span className="block text-muted mt-0.5">
                    O pedido segue o fluxo mesmo abaixo dos 30%. O gerente é avisado, e o pedido fica marcado até o pagamento ser concluído.
                  </span>
                </span>
              </label>
            )
          )}
        </div>
      )}

      <div className="card p-5 flex items-center justify-between mb-4">
        <div>
          <p className="text-xs text-muted">Total do orçamento</p>
          <p className="font-display font-bold text-2xl" style={{ color: "var(--accent)" }}>{fmtBRL(totalAtual)}</p>
          {descontoNum > 0 && !ajustando && (
            <p className="text-xs text-muted mt-0.5">Desconto aplicado: {fmtBRL(descontoNum)}</p>
          )}
        </div>

        {modoAlteracao && ajustando && (
          <div className="flex gap-2">
            <button className="btn-secondary" onClick={() => { setAjustando(false); setModoAlteracao(false); carregar(); }}>Cancelar</button>
            <button
              className="btn-primary"
              disabled={itens.length === 0}
              onClick={() => { setErroAlteracao(""); setConfirmarAlteracao(true); }}
            >
              <Save size={15} />
              Salvar alteração
            </button>
          </div>
        )}

        {podeRevisar && (
          <div className="flex gap-2">
            {ajustando ? (
              <>
                <button className="btn-secondary" onClick={() => { setAjustando(false); carregar(); }}>Cancelar</button>
                <button className="btn-primary" disabled={processando} onClick={salvarAjustes}>
                  <Save size={15} />
                  Salvar ajustes
                </button>
              </>
            ) : (
              <>
                <button className="btn-secondary" onClick={() => setAjustando(true)}>
                  <Pencil size={15} />
                  Ajustar
                </button>
                <button className="btn-secondary text-danger" onClick={() => setConfirmarRejeitar(true)}>
                  <X size={15} />
                  Rejeitar
                </button>
                <button
                  className="btn-primary"
                  disabled={processando || !podeAprovar}
                  onClick={aprovar}
                  title={!podeAprovar ? "Receba pelo menos 30% ou marque a caixa de concordância" : ""}
                >
                  <Check size={15} />
                  Aprovar
                </button>
              </>
            )}
          </div>
        )}
      </div>

      {erro && <div className="rounded-lg bg-danger-soft text-danger text-sm px-3 py-2 mb-4">{erro}</div>}

      <LinhaDoTempo orcamento={orcamento} itens={itens} pagamentos={pagamentos} ajustes={ajustesPedido} alteracoesEntrega={alteracoesEntrega} />

      <Modal
        open={confirmarAlteracao}
        onClose={() => !salvandoAlteracao && setConfirmarAlteracao(false)}
        title={`Confirmar alteração do pedido #${orcamento.numero_unidade}`}
        footer={
          <>
            <button className="btn-secondary" disabled={salvandoAlteracao} onClick={() => setConfirmarAlteracao(false)}>Voltar</button>
            <button className="btn-primary" disabled={salvandoAlteracao || justificativaAlteracao.trim().length < 5} onClick={salvarAlteracaoVendedor}>
              <Save size={15} />
              {salvandoAlteracao ? "Salvando..." : "Confirmar alteração"}
            </button>
          </>
        }
      >
        {(() => {
          const novoTotal = Math.round((itens.reduce((s, i) => s + Number(i.venda_total || 0) - Number(i.desconto_item || 0), 0)) * 100) / 100;
          const diferenca = Math.round((totalPagoAlteracao - novoTotal) * 100) / 100;
          return (
            <div className="space-y-3 text-sm">
              <div className="grid grid-cols-3 gap-2 text-center">
                <div className="rounded-lg border border-line p-2">
                  <p className="text-[11px] text-muted">Total atual</p>
                  <p className="font-mono font-semibold">{fmtBRL(orcamento.valor_total)}</p>
                </div>
                <div className="rounded-lg border border-line p-2">
                  <p className="text-[11px] text-muted">Novo total</p>
                  <p className="font-mono font-semibold" style={{ color: "var(--accent)" }}>{fmtBRL(novoTotal)}</p>
                </div>
                <div className="rounded-lg border border-line p-2">
                  <p className="text-[11px] text-muted">Já pago</p>
                  <p className="font-mono font-semibold">{fmtBRL(totalPagoAlteracao)}</p>
                </div>
              </div>
              {totalPagoAlteracao > 0.004 && diferenca > 0.004 && (
                <div className="rounded-lg px-3 py-2 text-xs font-semibold flex items-center gap-2" style={{ background: "rgba(225,97,79,0.12)", color: "#C2412E" }}>
                  <AlertTriangle size={14} />
                  O cliente já pagou {fmtBRL(diferenca)} a mais que o novo total — combine a devolução/crédito com o Financeiro.
                </div>
              )}
              {totalPagoAlteracao > 0.004 && diferenca < -0.004 && (
                <div className="rounded-lg px-3 py-2 text-xs font-semibold flex items-center gap-2" style={{ background: "rgba(232,163,61,0.14)", color: "#C2801F" }}>
                  <AlertTriangle size={14} />
                  Com a alteração, o cliente ainda precisa pagar {fmtBRL(-diferenca)}.
                </div>
              )}
              <p className="text-xs text-muted">
                O pedido fica marcado como alterado e o Estoque recebe um aviso para conferir antes de comprar as peças.
              </p>
              <div>
                <label className="field-label">Justificativa *</label>
                <textarea
                  className="field-input"
                  rows={3}
                  value={justificativaAlteracao}
                  onChange={(e) => setJustificativaAlteracao(e.target.value)}
                  placeholder="Ex.: cliente pediu mais 2 unidades / trocou o modelo da peça"
                  autoFocus
                />
              </div>
              {erroAlteracao && <div className="rounded-lg bg-danger-soft text-danger text-sm px-3 py-2">{erroAlteracao}</div>}
            </div>
          );
        })()}
      </Modal>

      <Modal
        open={pagamentoModalAberto}
        onClose={() => setPagamentoModalAberto(false)}
        title="Registrar pagamento"
        tamanho="lg"
      >
        <p className="text-xs text-muted mb-4">
          Valor do pedido: <b className="text-ink">{fmtBRL(orcamento.valor_total)}</b>. Pode registrar quantas formas de pagamento precisar.
        </p>

        {pagamentos.length > 0 && (
          <div className="mb-4 border border-line rounded-lg overflow-hidden">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-canvas border-b border-line text-[10px] uppercase tracking-wide text-muted font-mono">
                  <th className="text-left px-3 py-2">Forma</th>
                  <th className="text-left px-3 py-2">Cartão</th>
                  <th className="text-left px-3 py-2">Data pagamento</th>
                  <th className="text-right px-3 py-2">Valor</th>
                  <th className="px-3 py-2"></th>
                </tr>
              </thead>
              <tbody>
                {pagamentos.map((p) => {
                  const emEdicao = editandoPagamento === p.id;
                  const emEdicaoEhCartao = emEdicao && edicaoPagamento.forma_pagamento === "Cartão de Crédito";
                  return (
                    <tr key={p.id} className="border-b border-line last:border-0">
                      <td className="px-3 py-2">
                        {emEdicao ? (
                          <select className="field-input py-1 text-xs" value={edicaoPagamento.forma_pagamento} onChange={(e) => setEdicaoPagamento((a) => ({ ...a, forma_pagamento: e.target.value }))}>
                            {FORMAS_PAGAMENTO.map((f) => <option key={f} value={f}>{f}</option>)}
                          </select>
                        ) : (
                          p.forma_pagamento
                        )}
                      </td>
                      <td className="px-3 py-2 text-muted">
                        {emEdicaoEhCartao ? (
                          <div className="flex items-center gap-1">
                            <select className="field-input py-1 text-xs w-24" value={edicaoPagamento.bandeira_cartao} onChange={(e) => setEdicaoPagamento((a) => ({ ...a, bandeira_cartao: e.target.value }))}>
                              {BANDEIRAS_CARTAO.map((b) => <option key={b} value={b}>{b}</option>)}
                            </select>
                            <select className="field-input py-1 text-xs w-14" value={edicaoPagamento.parcelas} onChange={(e) => setEdicaoPagamento((a) => ({ ...a, parcelas: Number(e.target.value) }))}>
                              {PARCELAS_CARTAO.map((n) => <option key={n} value={n}>{n}x</option>)}
                            </select>
                          </div>
                        ) : p.bandeira_cartao ? (
                          `${p.bandeira_cartao} ${p.parcelas || 1}x`
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className="px-3 py-2 text-muted">
                        {textoDataPagamento(p)}
                      </td>
                      <td className="px-3 py-2 text-right font-mono">
                        {emEdicao ? (
                          <input type="number" step="0.01" className="field-input py-1 text-xs text-right w-24 ml-auto" value={edicaoPagamento.valor} onChange={(e) => setEdicaoPagamento((a) => ({ ...a, valor: e.target.value }))} />
                        ) : (
                          fmtBRL(p.valor)
                        )}
                      </td>
                      <td className="px-3 py-2 text-right">
                        <div className="flex items-center justify-end gap-2">
                          {emEdicao ? (
                            <button onClick={() => salvarEdicaoPagamento(p.id)} className="text-muted hover:text-ink" title="Salvar">
                              <Save size={13} />
                            </button>
                          ) : (
                            pagamentoTravado(orcamento, perfil) ? (
                                <span className="text-[10px] text-muted whitespace-nowrap" title="Recebimento já confirmado pelo Financeiro — só Administrador ou Financeiro podem alterar.">🔒 confirmado</span>
                              ) : (
                                <button onClick={() => iniciarEdicaoPagamento(p)} className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-md whitespace-nowrap hover:opacity-80" style={{ background: "var(--accent-soft)", color: "var(--accent)" }} title="Corrigir forma de pagamento / valor">
                                  <Pencil size={12} /> Editar forma
                                </button>
                              )
                          )}
                          {p.anexo_url && (
                            <button onClick={() => verComprovanteRevisao(p.anexo_url)} className="text-muted hover:text-ink" title="Ver comprovante">
                              <ExternalLink size={13} />
                            </button>
                          )}
                          <button onClick={() => excluirPagamentoRevisao(p.id)} className="text-muted hover:text-danger" title="Excluir">
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        <div className="flex items-center justify-between mb-4 px-1">
          <span className="text-xs text-muted">Total pago: <b className="font-mono text-ink">{fmtBRL(totalPagoAgora)}</b></span>
          {pagamentoCompleto ? (
            <span className="text-xs font-semibold" style={{ color: "#2C7C6E" }}>Valor completo ✓</span>
          ) : (
            <span className="text-xs font-semibold text-danger">Faltam {fmtBRL(faltandoAgora)}</span>
          )}
        </div>

        {!pagamentoCompleto && (
          <>
            <p className="text-xs font-semibold mb-2">{pagamentos.length > 0 ? "Adicionar mais uma forma de pagamento" : "Registrar pagamento"}</p>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="field-label">Forma de pagamento</label>
                <select className="field-input" value={formaPagamento} onChange={(e) => setFormaPagamento(e.target.value)}>
                  {FORMAS_PAGAMENTO.map((f) => <option key={f} value={f}>{f}</option>)}
                </select>
              </div>
              <div>
                <label className="field-label">Valor</label>
                <input type="number" step="0.01" max={faltandoAgora > 0 ? faltandoAgora.toFixed(2) : undefined} className="field-input" value={valorPagamento} onChange={(e) => setValorPagamento(e.target.value)} />
              </div>
              <div>
                <label className="field-label">Anexo *</label>
                <label className={`flex items-center gap-2 border rounded-[10px] px-3.5 py-2.5 cursor-pointer text-sm truncate ${arquivoAnexo ? "border-line text-muted hover:border-brand-400" : "border-danger text-danger"}`}>
                  <Paperclip size={14} className="shrink-0" />
                  <span className="truncate">{arquivoAnexo ? arquivoAnexo.name : "Escolher (obrigatório)"}</span>
                  <input type="file" className="hidden" onChange={(e) => setArquivoAnexo(e.target.files[0] || null)} />
                </label>
              </div>
              {formaPagamento === "Cartão de Crédito" && (
                <>
                  <div>
                    <label className="field-label">Bandeira</label>
                    <select className="field-input" value={bandeiraCartao} onChange={(e) => setBandeiraCartao(e.target.value)}>
                      {BANDEIRAS_CARTAO.map((b) => <option key={b} value={b}>{b}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="field-label">Parcelamento</label>
                    <select className="field-input" value={parcelasCartao} onChange={(e) => setParcelasCartao(Number(e.target.value))}>
                      {PARCELAS_CARTAO.map((n) => <option key={n} value={n}>{n}x</option>)}
                    </select>
                  </div>
                </>
              )}
            </div>
            <button
              className="btn-primary mt-5"
              disabled={processandoPagamento || !valorPagamento || !arquivoAnexo}
              onClick={adicionarPagamentoRevisao}
            >
              <Plus size={15} />
              {processandoPagamento ? "Salvando..." : "Adicionar pagamento"}
            </button>
          </>
        )}
      </Modal>

      <Modal
        open={confirmarRejeitar}
        onClose={() => setConfirmarRejeitar(false)}
        title="Rejeitar orçamento?"
        footer={
          <>
            <button className="btn-secondary" onClick={() => setConfirmarRejeitar(false)}>Cancelar</button>
            <button className="btn-primary" disabled={processando} onClick={rejeitar}>Confirmar rejeição</button>
          </>
        }
      >
        <label className="field-label">Motivo (opcional, o cliente vai ver)</label>
        <textarea className="field-input" rows={3} value={motivoRejeicao} onChange={(e) => setMotivoRejeicao(e.target.value)} />
      </Modal>

      <Modal
        open={buscaAberta}
        onClose={fecharBusca}
        title={trocaAlvoId !== null ? "Trocar a peça (Part Number)" : "Adicionar peça ao pedido"}
        tamanho="xl"
        footer={<button className="btn-primary" onClick={fecharBusca}>Concluído</button>}
      >
        <div className="relative mb-3">
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
          <input
            className="field-input pl-9"
            placeholder="Buscar por código, modelo ou descrição..."
            value={termoBusca}
            onChange={(e) => setTermoBusca(e.target.value)}
            autoFocus
          />
        </div>
        <div className="max-h-96 overflow-auto -mx-6 border-t border-line">
          {buscando ? (
            <p className="text-sm text-muted px-6 py-3">Buscando...</p>
          ) : resultadosBusca.length === 0 ? (
            <p className="text-sm text-muted px-6 py-3">{termoBusca ? "Nenhuma peça encontrada." : "Digite para buscar."}</p>
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-canvas border-b border-line text-[10px] uppercase tracking-wide text-muted font-mono">
                  <th className="text-left px-3 py-2">Código</th>
                  <th className="text-left px-3 py-2">Descrição</th>
                  <th className="text-left px-3 py-2">Modelo</th>
                  <th className="text-right px-3 py-2">Custo</th>
                  <th className="text-right px-3 py-2">Imposto</th>
                  <th className="text-right px-3 py-2">Venda</th>
                  <th className="text-center px-3 py-2">Qtd</th>
                  <th className="px-3 py-2"></th>
                </tr>
              </thead>
              <tbody>
                {resultadosBusca.map((p) => {
                  const { venda, imposto } = calcularPreco(p.valor_unitario, Number(orcamento.margem), Number(orcamento.imposto_total));
                  const jaAdicionada = pecasAdicionadasAgora.includes(p.id);
                  return (
                    <tr key={p.id} className="border-b border-line last:border-0 hover:bg-canvas">
                      <td className="px-3 py-2 font-mono whitespace-nowrap" style={{ color: "var(--accent)" }}>{p.codigo}</td>
                      <td className="px-3 py-2 whitespace-nowrap">{p.descricao_resumida}</td>
                      <td className="px-3 py-2 font-mono text-xs text-muted whitespace-nowrap">{p.modelo}</td>
                      <td className="px-3 py-2 text-right font-mono">{fmtBRL(p.valor_unitario)}</td>
                      <td className="px-3 py-2 text-right font-mono">{fmtBRL(imposto)}</td>
                      <td className="px-3 py-2 text-right font-mono font-semibold">{fmtBRL(venda)}</td>
                      <td className="px-3 py-2 text-center">
                        <input
                          type="number"
                          min={1}
                          className="field-input py-1 px-1 text-center font-mono w-12 mx-auto"
                          value={qtdsBusca[p.id] ?? 1}
                          onChange={(e) => setQtdsBusca((atual) => ({ ...atual, [p.id]: e.target.value }))}
                        />
                      </td>
                      <td className="px-3 py-2 text-right">
                        {jaAdicionada ? (
                          <span className="inline-flex items-center gap-1 text-xs font-medium" style={{ color: "#2C7C6E" }}>
                            <CheckCircle2 size={15} /> Adicionada
                          </span>
                        ) : (
                          <button onClick={() => adicionarPeca(p)} className="btn-secondary py-1.5 px-3 text-xs">
                            <Plus size={13} />
                            Adicionar
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </Modal>

      <CancelarPedidoModal
        open={cancelandoPedido}
        onClose={() => setCancelandoPedido(false)}
        orcamento={orcamento}
        perfil={perfil}
        totalPago={totalPagoAgora}
        onCancelado={carregar}
      />

      <Modal
        open={!!trocandoIndisponivelJM3}
        onClose={fecharAlternativa}
        title="Escolher peça alternativa"
        tamanho="xl"
        footer={<button className="btn-secondary" onClick={fecharAlternativa} disabled={salvandoAlternativa}>Fechar</button>}
      >
        {trocandoIndisponivelJM3 && (
          <p className="text-xs text-muted mb-3">
            Peça indisponível: <span className="font-mono" style={{ color: "var(--accent)" }}>{trocandoIndisponivelJM3.codigo}</span> — {trocandoIndisponivelJM3.descricao_resumida}
          </p>
        )}
        <div className="relative mb-3">
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
          <input
            className="field-input pl-9"
            placeholder="Buscar por código, modelo ou descrição..."
            value={termoBuscaAlternativa}
            onChange={(e) => setTermoBuscaAlternativa(e.target.value)}
            autoFocus
          />
        </div>
        {erroAlternativa && <p className="text-xs text-danger mb-2">{erroAlternativa}</p>}
        <div className="max-h-96 overflow-auto -mx-6 border-t border-line">
          {buscandoAlternativa ? (
            <p className="text-sm text-muted px-6 py-3">Buscando...</p>
          ) : resultadosBuscaAlternativa.length === 0 ? (
            <p className="text-sm text-muted px-6 py-3">{termoBuscaAlternativa ? "Nenhuma peça encontrada." : "Digite para buscar."}</p>
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-canvas border-b border-line text-[10px] uppercase tracking-wide text-muted font-mono">
                  <th className="text-left px-3 py-2">Código</th>
                  <th className="text-left px-3 py-2">Descrição</th>
                  <th className="text-left px-3 py-2">Modelo</th>
                  <th className="px-3 py-2"></th>
                </tr>
              </thead>
              <tbody>
                {resultadosBuscaAlternativa.map((p) => (
                  <tr key={p.id} className="border-b border-line last:border-0 hover:bg-canvas">
                    <td className="px-3 py-2 font-mono whitespace-nowrap" style={{ color: "var(--accent)" }}>{p.codigo}</td>
                    <td className="px-3 py-2 whitespace-nowrap">{p.descricao_resumida}</td>
                    <td className="px-3 py-2 font-mono text-xs text-muted whitespace-nowrap">{p.modelo}</td>
                    <td className="px-3 py-2 text-right">
                      <button onClick={() => confirmarAlternativa(p)} disabled={salvandoAlternativa} className="btn-secondary py-1.5 px-3 text-xs">
                        <Check size={13} />
                        Usar esta
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </Modal>
    </AppShell>
  );
}

"use client";
import { useEffect, useState, Suspense } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import {
  ArrowLeft, ShieldAlert, Search, Check, AlertTriangle, Package,
  Receipt, Paperclip, PackageCheck, Send, ExternalLink, RefreshCw, Plus, Trash2, Copy, ArrowRight, Pencil, Save, XCircle,
  FileCheck2, Clock, Ban, Printer, Minus, Repeat, FileSpreadsheet, UserCog
} from "lucide-react";
import { supabase, getPerfilAtual } from "../../../lib/supabaseClient";
import { nomeArquivoSeguro } from "../../../lib/arquivos";
import { buscarPecas } from "../../../lib/buscaPecas";
import { buscarLoteDelivery, listarDeliveriesDoPN } from "../../../lib/deliveries";
import { getUnidadeAtiva } from "../../../lib/unidade";
import AppShell from "../../../components/AppShell";
import Modal from "../../../components/Modal";
import LinhaDoTempo from "../../../components/LinhaDoTempo";
import CancelarPedidoModal from "../../../components/CancelarPedidoModal";
import { registrarAuditoria } from "../../../lib/auditoria";
import { corCategoria, iconeCategoria } from "../../../lib/categorias";
import { CORES_STATUS, ICONES_STATUS, FORMAS_PAGAMENTO, BANDEIRAS_CARTAO, PARCELAS_CARTAO, rotuloPagamentoPendente, textoDataPagamento, pagamentoTravado } from "../../../lib/estoque";
import { STATUS_ELEGIVEIS_NF, statusNotaFiscal, RESUMO_STATUS_NF } from "../../../lib/fiscal";
import { parseBRDate } from "../../../lib/classificacao";
import { calcularPreco } from "../../../lib/precos";
import { rotuloSemana } from "../../../lib/relatorios";
import { exportarPecasPedido } from "../../../lib/exportarPecasPedido";

function fmtBRL(v) {
  if (v === null || v === undefined || isNaN(v)) return "—";
  return "R$ " + Number(v).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function hoje() {
  return new Date().toISOString().slice(0, 10);
}
// CNPJ fixo do cliente J MACEDO ELETRONICA LTDA (JM3) — mesmo usado no banco
// (fixar_cliente_jm3()) pra identificar esse cliente de forma estável.
const CNPJ_JM3 = "01405991000317";
function ehClienteJm3(cnpj) {
  return !!cnpj && cnpj.replace(/\D/g, "") === CNPJ_JM3;
}

export default function EstoquePedidoPage() {
  return (
    <Suspense fallback={<AppShell titulo="Pedido"><p className="text-muted text-sm">Carregando...</p></AppShell>}>
      <EstoquePedidoPageInner />
    </Suspense>
  );
}

function EstoquePedidoPageInner() {
  const { id } = useParams();
  const router = useRouter();
  const searchParams = useSearchParams();
  const [perfil, setPerfil] = useState(undefined);
  const [orcamento, setOrcamento] = useState(undefined);
  const [itens, setItens] = useState([]);
  const [processando, setProcessando] = useState(false);
  const [erro, setErro] = useState("");
  const [foraDaUnidade, setForaDaUnidade] = useState(false);
  const [cancelandoPedido, setCancelandoPedido] = useState(false);

  // pedido de compra (único pro pedido inteiro)
  const [numeroPedidoCompra, setNumeroPedidoCompra] = useState("");
  const [codigoCopiado, setCodigoCopiado] = useState(null);
  const [confirmarAvanco, setConfirmarAvanco] = useState(null);

  // delivery por peça (cada linha tem a sua)
  const [deliveries, setDeliveries] = useState({});
  const [buscandoItem, setBuscandoItem] = useState({});
  const [erroItem, setErroItem] = useState({});
  // item cuja Delivery já confirmada está sendo editada agora (id do item, ou null)
  const [editandoDeliveryId, setEditandoDeliveryId] = useState(null);

  // quando a peça tem mais de 1 unidade: perguntar se a delivery é a mesma
  // pra todas, ou dividir o item em deliveries diferentes por quantidade
  const [escolhaDivisao, setEscolhaDivisao] = useState({}); // { [itemId]: "mesma" | "diferentes" }
  const [linhasDivisao, setLinhasDivisao] = useState({}); // { [itemId]: [{qtd, delivery, validado, custoUnitario, buscando, erro}] }
  const [processandoDivisao, setProcessandoDivisao] = useState({});

  // sugestões de Delivery pro código da peça — clicou no campo, busca na base
  // de peças (lotes_pecas) quais deliveries já existem pra esse código, da
  // mais recente pra mais antiga, e mostra uma caixa de seleção suspensa.
  const [popoverDelivery, setPopoverDelivery] = useState(null); // { chave, codigo, top, left, width, onSelecionar }
  const [sugestoesPorCodigo, setSugestoesPorCodigo] = useState({}); // codigo -> lotes ordenados (cache)
  const [carregandoSugestao, setCarregandoSugestao] = useState(false);

  // OS Interna — nº da ordem de serviço do sistema interno da loja
  const [editandoOS, setEditandoOS] = useState(false);
  const [osInternaEdit, setOsInternaEdit] = useState("");

  // trocar o Part Number de um item ainda sem Delivery confirmada (ex:
  // Samsung manda um código substituto do que foi pedido originalmente)
  const [trocandoPeca, setTrocandoPeca] = useState(null); // item sendo editado, ou null
  // Ajuste do pedido pelo Estoque (03/11/2026): quantidade, remover e incluir peça
  const [editandoItem, setEditandoItem] = useState(null);
  const [novaQtd, setNovaQtd] = useState("");
  const [motivoAjuste, setMotivoAjuste] = useState("");
  const [cienteExcesso, setCienteExcesso] = useState(false);
  const [confirmandoRemocao, setConfirmandoRemocao] = useState(false);
  const [salvandoAjuste, setSalvandoAjuste] = useState(false);
  const [erroAjuste, setErroAjuste] = useState("");
  const [incluindoPeca, setIncluindoPeca] = useState(false);
  const [termoInclusao, setTermoInclusao] = useState("");
  const [resultadosInclusao, setResultadosInclusao] = useState([]);
  const [buscandoInclusao, setBuscandoInclusao] = useState(false);
  const [pecaInclusao, setPecaInclusao] = useState(null);
  const [qtdInclusao, setQtdInclusao] = useState("1");
  const [ajustesPedido, setAjustesPedido] = useState([]);
  const [processandoCiente, setProcessandoCiente] = useState(false); // ciente da alteração do vendedor (16/12/2026)
  // Alterar a data da entrega/retirada (12/11/2026)
  const [alteracoesEntrega, setAlteracoesEntrega] = useState([]);
  const [modalDataEntrega, setModalDataEntrega] = useState(false);
  const [novaDataEntrega, setNovaDataEntrega] = useState("");
  const [justificativaEntrega, setJustificativaEntrega] = useState("");
  const [salvandoDataEntrega, setSalvandoDataEntrega] = useState(false);
  const [erroDataEntrega, setErroDataEntrega] = useState("");
  const [divisaoIdxTroca, setDivisaoIdxTroca] = useState(null); // != null: troca é de UMA linha da divisão de delivery (estado local, só grava ao "Confirmar divisão")
  const [termoTrocaPeca, setTermoTrocaPeca] = useState("");
  const [resultadosTrocaPeca, setResultadosTrocaPeca] = useState([]);
  const [buscandoTrocaPeca, setBuscandoTrocaPeca] = useState(false);
  const [salvandoTrocaPeca, setSalvandoTrocaPeca] = useState(false);
  const [processandoOS, setProcessandoOS] = useState(false);

  // etapa "Em Estoque - Aguardando Faturamento"
  const [pagamentos, setPagamentos] = useState([]);
  const [formaPagamento, setFormaPagamento] = useState(FORMAS_PAGAMENTO[0]);
  const [valorPagamento, setValorPagamento] = useState("");
  const [dataPagamento, setDataPagamento] = useState(hoje());
  // vários arquivos podem ser anexados de uma vez ao registrar um pagamento
  const [arquivosAnexo, setArquivosAnexo] = useState([]);
  const [bandeiraCartao, setBandeiraCartao] = useState(BANDEIRAS_CARTAO[0]);
  const [parcelasCartao, setParcelasCartao] = useState(1);
  const [processandoPagamento, setProcessandoPagamento] = useState(false);
  const [pagamentoModalAberto, setPagamentoModalAberto] = useState(false);
  // comprovantes extras por pagamento (pagamento_id -> [{id, anexo_url}])
  const [anexosPagamentos, setAnexosPagamentos] = useState({});
  const [anexosPagamentoAberto, setAnexosPagamentoAberto] = useState(null); // pagamento sendo visto/gerenciado, ou null
  const [enviandoAnexoExtra, setEnviandoAnexoExtra] = useState(false);

  // liberação parcial (e também separação de peça indisponível — os dois
  // fluxos podem gerar um pedido filho, por isso é uma lista, não só um)
  const [confirmarParcial, setConfirmarParcial] = useState(false);
  const [processandoParcial, setProcessandoParcial] = useState(false);
  const [pedidosFilhos, setPedidosFilhos] = useState([]);
  const [pedidoPai, setPedidoPai] = useState(null);

  // peça indisponível na Samsung (marcada pelo Estoque, com observação)
  const [marcandoIndisponivel, setMarcandoIndisponivel] = useState(null); // item sendo marcado, ou null
  const [motivoIndisponivel, setMotivoIndisponivel] = useState("");
  const [processandoIndisponivel, setProcessandoIndisponivel] = useState(false);

  // romaneio
  const [romaneioAberto, setRomaneioAberto] = useState(false);
  const [pedidosIrmaos, setPedidosIrmaos] = useState([]);
  const [selecionados, setSelecionados] = useState([]);

  const [editandoPagamento, setEditandoPagamento] = useState(null);
  const [edicaoPagamento, setEdicaoPagamento] = useState({});

  // nota fiscal
  const [numeroNF, setNumeroNF] = useState("");
  const [editandoNF, setEditandoNF] = useState(false);
  const [processandoNF, setProcessandoNF] = useState(false);
  const [marcandoDepoisModal, setMarcandoDepoisModal] = useState(false);
  const [motivoDepois, setMotivoDepois] = useState("");
  // NF em lote pra JM3 — outros pedidos da JM3 (mesma unidade, sem NF ainda)
  // que podem receber esse mesmo número junto
  const [outrosPedidosJm3, setOutrosPedidosJm3] = useState([]);
  const [selecionadosOutrosNF, setSelecionadosOutrosNF] = useState([]);

  // nº do pedido de compra — editável depois de já registrado
  const [editandoPedidoCompra, setEditandoPedidoCompra] = useState(false);
  const [pedidoCompraEdit, setPedidoCompraEdit] = useState("");
  const [processandoPedidoCompra, setProcessandoPedidoCompra] = useState(false);

  // liberar pro faturamento sem pagamento total
  const [modalSemPagamentoAberto, setModalSemPagamentoAberto] = useState(false);
  const [motivoSemPagamento, setMotivoSemPagamento] = useState("");
  const [processandoSemPagamento, setProcessandoSemPagamento] = useState(false);

  useEffect(() => {
    carregar();
  }, [id]);

  useEffect(() => {
    if (orcamento && perfil?.cargo !== "JM3 Cliente" && searchParams.get("pagamento") === "1") {
      setPagamentoModalAberto(true);
    }
  }, [orcamento, perfil, searchParams]);

  useEffect(() => {
    if (!trocandoPeca) return;
    const termo = termoTrocaPeca.trim();
    if (!termo) {
      setResultadosTrocaPeca([]);
      return;
    }
    const unidadeAtiva = getUnidadeAtiva();
    if (!unidadeAtiva) return;
    setBuscandoTrocaPeca(true);
    const t = setTimeout(async () => {
      const { data } = await buscarPecas(supabase, { unidadeId: unidadeAtiva.id, termos: [termo], limite: 30 });
      setResultadosTrocaPeca(data || []);
      setBuscandoTrocaPeca(false);
    }, 300);
    return () => clearTimeout(t);
  }, [termoTrocaPeca, trocandoPeca]);

  // ---------- ajuste do pedido (quantidade / remover / incluir) ----------
  useEffect(() => {
    if (!incluindoPeca) return;
    const termo = termoInclusao.trim();
    if (!termo) { setResultadosInclusao([]); return; }
    const unidadeAtiva = getUnidadeAtiva();
    if (!unidadeAtiva) return;
    setBuscandoInclusao(true);
    const t = setTimeout(async () => {
      const { data } = await buscarPecas(supabase, { unidadeId: unidadeAtiva.id, termos: [termo], limite: 30 });
      setResultadosInclusao(data || []);
      setBuscandoInclusao(false);
    }, 300);
    return () => clearTimeout(t);
  }, [termoInclusao, incluindoPeca]);

  function abrirEdicaoItem(item) {
    setEditandoItem(item);
    setNovaQtd(String(item.qtd));
    setMotivoAjuste("");
    setCienteExcesso(false);
    setConfirmandoRemocao(false);
    setErroAjuste("");
  }

  function abrirInclusao() {
    setIncluindoPeca(true);
    setTermoInclusao("");
    setResultadosInclusao([]);
    setPecaInclusao(null);
    setQtdInclusao("1");
    setMotivoAjuste("");
    setCienteExcesso(false);
    setErroAjuste("");
  }

  async function executarAjuste(parametros, aoTerminar) {
    setSalvandoAjuste(true);
    setErroAjuste("");
    const { data, error } = await supabase.rpc("ajustar_item_pedido", {
      p_orcamento_id: Number(id),
      p_item_id: null,
      p_qtd: null,
      p_peca: null,
      p_motivo: motivoAjuste.trim() || null,
      ...parametros
    });
    if (error) {
      setSalvandoAjuste(false);
      setErroAjuste("Não foi possível ajustar: " + error.message);
      return;
    }
    await registrarAuditoria({
      tipoEvento: "edicao",
      entidade: "orcamentos",
      entidadeId: id,
      descricao: `Pedido #${orcamento.numero_unidade} ajustado pelo estoque: ${data?.descricao}. Total ${fmtBRL(data?.valor_antes)} → ${fmtBRL(data?.valor_depois)}${motivoAjuste.trim() ? `. Motivo: ${motivoAjuste.trim()}` : ""}.`
    });
    setSalvandoAjuste(false);
    aoTerminar && aoTerminar();
    await carregar();
  }

  // ---------- alterar a data da entrega/retirada ----------
  function isoDiaLocal(d) {
    const x = new Date(d);
    return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
  }
  function abrirDataEntrega() {
    setNovaDataEntrega(orcamento?.entregue_em ? isoDiaLocal(orcamento.entregue_em) : "");
    setJustificativaEntrega("");
    setErroDataEntrega("");
    setModalDataEntrega(true);
  }
  async function salvarDataEntrega() {
    if (!novaDataEntrega) { setErroDataEntrega("Informe a nova data."); return; }
    if (!justificativaEntrega.trim()) { setErroDataEntrega("Escreva a justificativa."); return; }
    setSalvandoDataEntrega(true);
    setErroDataEntrega("");
    const { data, error } = await supabase.rpc("alterar_data_entrega", {
      p_orcamento_id: Number(id),
      p_nova_data: novaDataEntrega,
      p_justificativa: justificativaEntrega.trim()
    });
    if (error) {
      setSalvandoDataEntrega(false);
      setErroDataEntrega("Não foi possível alterar: " + error.message);
      return;
    }
    await registrarAuditoria({
      tipoEvento: "edicao",
      entidade: "orcamentos",
      entidadeId: id,
      descricao: `Data da entrega do pedido #${orcamento.numero_unidade} alterada: ${new Date(data.data_antes).toLocaleDateString("pt-BR")} → ${new Date(data.data_depois).toLocaleDateString("pt-BR")}${data.mudou_semana ? " (mudou de semana)" : ""}${data.validacao_resetada ? " — validação do gerente voltou para pendente" : ""}. Justificativa: ${justificativaEntrega.trim()}.`
    });
    setSalvandoDataEntrega(false);
    setModalDataEntrega(false);
    await carregar();
  }

  function abrirTrocaPeca(item, divisaoIdx = null) {
    setTrocandoPeca(item);
    setDivisaoIdxTroca(divisaoIdx);
    setTermoTrocaPeca("");
    setResultadosTrocaPeca([]);
  }

  function fecharTrocaPeca() {
    setTrocandoPeca(null);
    setDivisaoIdxTroca(null);
    setTermoTrocaPeca("");
    setResultadosTrocaPeca([]);
  }

  async function confirmarTrocaPeca(peca) {
    if (!trocandoPeca) return;

    // troca o Part Number de UMA linha da divisão de deliveries diferentes
    // (chegou parte do pedido com um código diferente do que foi comprado) —
    // fica só no estado local até "Confirmar divisão" gravar tudo de uma vez.
    if (divisaoIdxTroca !== null) {
      setLinhasDivisao((a) => ({
        ...a,
        [trocandoPeca.id]: (a[trocandoPeca.id] || []).map((l, i) =>
          i === divisaoIdxTroca
            ? {
                ...l,
                peca_id: peca.id > 0 ? peca.id : null,
                modelo: peca.modelo,
                categoria: peca.categoria,
                codigo: peca.codigo,
                descricao_resumida: peca.descricao_resumida,
                descricao_peca: peca.descricao_peca,
                delivery: "",
                validado: false,
                custoUnitario: null,
                erro: ""
              }
            : l
        )
      }));
      fecharTrocaPeca();
      return;
    }

    setSalvandoTrocaPeca(true);
    const codigoAnterior = trocandoPeca.codigo;
    const { error } = await supabase
      .from("orcamento_itens")
      .update({
        // peças "Não Classificado" (só existem em lotes_pecas, sem entrada no
        // catálogo GSPN) chegam com um id sintético negativo — não é um id
        // real de pecas_catalogo, então não pode ir na FK peca_id.
        peca_id: peca.id > 0 ? peca.id : null,
        modelo: peca.modelo,
        categoria: peca.categoria,
        codigo: peca.codigo,
        descricao_resumida: peca.descricao_resumida,
        descricao_peca: peca.descricao_peca
      })
      .eq("id", trocandoPeca.id);
    setSalvandoTrocaPeca(false);
    if (error) {
      setErro("Falha ao trocar o Part Number: " + error.message);
      return;
    }
    setItens((atual) =>
      atual.map((i) =>
        i.id === trocandoPeca.id
          ? { ...i, peca_id: peca.id > 0 ? peca.id : null, modelo: peca.modelo, categoria: peca.categoria, codigo: peca.codigo, descricao_resumida: peca.descricao_resumida, descricao_peca: peca.descricao_peca }
          : i
      )
    );
    await registrarAuditoria({
      tipoEvento: "edicao",
      entidade: "orcamentos",
      entidadeId: id,
      descricao: `Part Number trocado no pedido #${orcamento.numero_unidade}: ${codigoAnterior} → ${peca.codigo}.`
    });
    fecharTrocaPeca();
  }

  // ---------- peça indisponível na Samsung ----------

  function abrirIndisponivel(item) {
    setMarcandoIndisponivel(item);
    setMotivoIndisponivel("");
  }

  function fecharIndisponivel() {
    setMarcandoIndisponivel(null);
    setMotivoIndisponivel("");
  }

  async function confirmarIndisponivel() {
    if (!marcandoIndisponivel) return;
    setProcessandoIndisponivel(true);
    setErro("");
    const item = marcandoIndisponivel;
    const { data: { user } } = await supabase.auth.getUser();
    const agora = new Date().toISOString();
    const motivo = motivoIndisponivel.trim() || null;

    // pedido com só essa peça — não tem o que separar, o pedido inteiro
    // já é só ela. Vira "Peça Indisponível Samsung" direto, sem gerar filho.
    if (itens.length <= 1) {
      const { error: errItem } = await supabase
        .from("orcamento_itens")
        .update({ indisponivel: true, indisponivel_motivo: motivo, indisponivel_por: user.id, indisponivel_em: agora })
        .eq("id", item.id);
      if (errItem) {
        setProcessandoIndisponivel(false);
        setErro("Falha ao marcar a peça como indisponível: " + errItem.message);
        return;
      }
      await supabase.from("orcamentos").update({ status: "Peça Indisponível Samsung" }).eq("id", id);
      await registrarAuditoria({
        tipoEvento: "status",
        entidade: "orcamentos",
        entidadeId: id,
        descricao: `Peça ${item.codigo} do pedido #${orcamento.numero_unidade} marcada indisponível na Samsung.${motivo ? " Obs: " + motivo : ""}`
      });
      setProcessandoIndisponivel(false);
      fecharIndisponivel();
      carregar();
      return;
    }

    // pedido com mais peças: separa só a indisponível — ela vira uma OS nova
    // (pedido filho, com número próprio e OS Interna em branco pra
    // preencher depois), e o restante do pedido original segue o fluxo
    // normal, sem travar por causa dessa peça. Mesmo mecanismo da liberação
    // parcial (orcamento_itens muda de orcamento_id, valor_total é dividido).
    const { data: numeroReservado, error: errNumero } = await supabase.rpc("proximo_numero_pedido", { p_unidade_id: orcamento.unidade_id });
    if (errNumero) {
      setProcessandoIndisponivel(false);
      setErro("Falha ao gerar o número da nova OS: " + errNumero.message);
      return;
    }

    const valorItem = Math.round((Number(item.venda_total || 0) - Number(item.desconto_item || 0)) * 100) / 100;
    const valorRestante = Math.round((Number(orcamento.valor_total || 0) - valorItem) * 100) / 100;
    const jaPagoNoOriginal = pagamentos.reduce((s, p) => s + Number(p.valor), 0) + Number(orcamento.valor_herdado_pai || 0);
    const subtotalOriginal = valorItem + valorRestante;
    const proporcaoItem = subtotalOriginal > 0 ? valorItem / subtotalOriginal : 0;
    const herdadoParaFilho = Math.round(jaPagoNoOriginal * proporcaoItem * 100) / 100;

    const { data: novoPedido, error: errNovo } = await supabase
      .from("orcamentos")
      .insert({
        cliente_id: orcamento.cliente_id,
        vendedor_id: orcamento.vendedor_id,
        criado_por: user.id,
        status: "Peça Indisponível Samsung",
        valor_total: valorItem,
        margem: orcamento.margem,
        imposto_total: orcamento.imposto_total,
        numero_pedido_compra: orcamento.numero_pedido_compra,
        pedido_pai_id: id,
        valor_herdado_pai: herdadoParaFilho,
        unidade_id: orcamento.unidade_id,
        numero_unidade: numeroReservado
        // os_interna fica em branco de propósito — é uma OS nova e separada.
      })
      .select()
      .single();
    if (errNovo) {
      setProcessandoIndisponivel(false);
      setErro("Falha ao separar a peça indisponível: " + errNovo.message);
      return;
    }

    const { error: errMove } = await supabase
      .from("orcamento_itens")
      .update({
        orcamento_id: novoPedido.id,
        indisponivel: true,
        indisponivel_motivo: motivo,
        indisponivel_por: user.id,
        indisponivel_em: agora
      })
      .eq("id", item.id);
    if (errMove) {
      setProcessandoIndisponivel(false);
      setErro("Falha ao mover a peça indisponível: " + errMove.message);
      return;
    }

    const { error: errAtualiza } = await supabase
      .from("orcamentos")
      .update({ valor_total: valorRestante, parcial: true })
      .eq("id", id);
    if (errAtualiza) {
      setProcessandoIndisponivel(false);
      setErro("Peça separada, mas falhou ao atualizar o valor do pedido original: " + errAtualiza.message);
      return;
    }

    await registrarAuditoria({
      tipoEvento: "status",
      entidade: "orcamentos",
      entidadeId: novoPedido.id,
      descricao: `Peça ${item.codigo} do pedido #${orcamento.numero_unidade} indisponível na Samsung — separada como pedido #${numeroReservado}.${motivo ? " Obs: " + motivo : ""} O restante do pedido #${orcamento.numero_unidade} segue o fluxo normal.`
    });

    setProcessandoIndisponivel(false);
    fecharIndisponivel();
    carregar();
  }

  async function carregar() {
    setPerfil(await getPerfilAtual());
    const { data: orc } = await supabase
      .from("orcamentos")
      .select(`*, clientes(id, nome, celular, email, cnpj), unidades(nome, obriga_nota_fiscal),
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
    if (orc && unidadeAtiva && orc.unidade_id !== unidadeAtiva.id) {
      setOrcamento(null);
      setForaDaUnidade(true);
      return;
    }
    setOrcamento(orc);
    const { data: its } = await supabase
      .from("orcamento_itens")
      .select("*, liberador:perfis!orcamento_itens_liberado_por_fkey(nome), indisponivelPor:perfis!orcamento_itens_indisponivel_por_fkey(nome), pnAlternativoPor:perfis!orcamento_itens_pn_alternativo_por_fkey(nome)")
      .eq("orcamento_id", id)
      .order("id");
    setItens(its || []);
    const { data: ajs } = await supabase.from("orcamento_ajustes").select("*").eq("orcamento_id", id).order("criado_em");
    setAjustesPedido(ajs || []);
    const { data: altEnt } = await supabase.from("orcamento_entrega_alteracoes").select("*").eq("orcamento_id", id).order("criado_em");
    setAlteracoesEntrega(altEnt || []);
    const { data: pags } = await supabase
      .from("pagamentos_orcamento")
      .select("*, registrador:perfis!pagamentos_orcamento_registrado_por_fkey(nome)")
      .eq("orcamento_id", id)
      .order("registrado_em");
    setPagamentos(pags || []);
    const idsPagamentos = (pags || []).map((p) => p.id);
    if (idsPagamentos.length > 0) {
      const { data: anexos } = await supabase
        .from("pagamento_anexos")
        .select("*")
        .in("pagamento_id", idsPagamentos)
        .order("criado_em");
      const porPagamento = {};
      (anexos || []).forEach((a) => {
        (porPagamento[a.pagamento_id] = porPagamento[a.pagamento_id] || []).push(a);
      });
      setAnexosPagamentos(porPagamento);
    } else {
      setAnexosPagamentos({});
    }
    if (orc?.parcial) {
      const { data: filhos } = await supabase.from("orcamentos").select("id, status, numero_unidade").eq("pedido_pai_id", id).order("id");
      setPedidosFilhos(filhos || []);
    } else {
      setPedidosFilhos([]);
    }
    if (orc?.pedido_pai_id) {
      const { data: pai } = await supabase.from("orcamentos").select("id, numero_unidade").eq("id", orc.pedido_pai_id).maybeSingle();
      setPedidoPai(pai || null);
    }
    if (orc) {
      const totalPago = (pags || []).reduce((s, p) => s + Number(p.valor), 0);
      const faltando = Number(orc.valor_total || 0) - totalPago;
      setValorPagamento(faltando > 0 ? faltando.toFixed(2) : "");
    }
    // outros pedidos da JM3, na mesma unidade, ainda sem NF — pra oferecer
    // "aplicar essa mesma NF também neles" na hora de registrar
    if (orc && ehClienteJm3(orc.clientes?.cnpj) && !orc.nota_fiscal_numero && STATUS_ELEGIVEIS_NF.includes(orc.status)) {
      const { data: outros } = await supabase
        .from("orcamentos")
        .select("id, numero_unidade, valor_total, status")
        .eq("unidade_id", orc.unidade_id)
        .eq("cliente_id", orc.cliente_id)
        .in("status", STATUS_ELEGIVEIS_NF)
        .is("nota_fiscal_numero", null)
        .neq("id", id)
        .order("numero_unidade");
      setOutrosPedidosJm3(outros || []);
    } else {
      setOutrosPedidosJm3([]);
    }
    setSelecionadosOutrosNF([]);
  }

  if (perfil === undefined || orcamento === undefined) {
    return <AppShell titulo="Pedido"><p className="text-muted text-sm">Carregando...</p></AppShell>;
  }

  const podeAcessarEstoquePedido =
    ["Administrador", "Diretor", "Gerente", "Supervisor", "JM3 Cliente", "Estoque", "Financeiro"].includes(perfil?.cargo) ||
    (perfil?.cargo === "Vendedor" && !!orcamento && perfil.id === orcamento.vendedor_id);

  if (perfil && !podeAcessarEstoquePedido) {
    return (
      <AppShell titulo="Pedido">
        <div className="card p-8 text-center max-w-md mx-auto mt-10">
          <ShieldAlert className="mx-auto mb-3 text-danger" size={28} />
          <p className="font-display font-semibold mb-1">Acesso restrito</p>
          <p className="text-sm text-muted">Só Administrador, Diretor, Gerente, Supervisor, Estoque e Financeiro acessam esta página (o Vendedor também acessa quando é o pedido dele).</p>
        </div>
      </AppShell>
    );
  }

  if (!orcamento) {
    return (
      <AppShell titulo="Pedido">
        <p className="text-sm text-muted">
          {foraDaUnidade
            ? "Esse pedido pertence a outra unidade. Troque de unidade pra acessá-lo."
            : "Pedido não encontrado."}
        </p>
      </AppShell>
    );
  }

  const cor = CORES_STATUS[orcamento.status] || { bg: "rgba(139,147,161,0.14)", fg: "#5D6572" };
  const totalPagoGeral = pagamentos.reduce((s, p) => s + Number(p.valor), 0) + Number(orcamento?.valor_herdado_pai || 0);
  const faltandoGeral = Number(orcamento.valor_total || 0) - totalPagoGeral;
  const aindaSemPagamento = orcamento.sem_pagamento && faltandoGeral > 0.004;
  // a autorização dada em "Liberar sem pagamento" (Estoque) já libera também a entrega —
  // não pede uma segunda autorização pra confirmar a entrega ao cliente.
  const entregaAutorizadaSemPagamento = aindaSemPagamento && !!orcamento.liberado_sem_pagamento_por;
  const entregaBloqueadaPorPagamento = aindaSemPagamento && !orcamento.liberado_sem_pagamento_por;
  // CORREÇÃO — JM3 Cliente deixou de ter nível de gerente: autorizar entrega
  // sem pagamento agora é só da equipe (Administrador/Diretor/Gerente/
  // Supervisor/Estoque/Vendedor do próprio pedido).
  const podeLiberarSemPagamento =
    ["Administrador", "Diretor", "Gerente", "Supervisor", "Estoque"].includes(perfil?.cargo) ||
    (perfil?.cargo === "Vendedor" && perfil?.id === orcamento?.vendedor_id);
  const rotuloSemPagamento = rotuloPagamentoPendente(totalPagoGeral);
  const IconeAtual = ICONES_STATUS[orcamento.status];
  // CORREÇÃO — todo o resto desta tela (Faturamento, separar peças, Nota
  // Fiscal, gerar romaneio/confirmar entrega, editar/excluir pagamento)
  // também é operação interna de estoque, igual as outras já tiradas do
  // JM3 Cliente acima — ele só acompanha, nunca é quem confirma.
  const somenteLeitura = perfil?.cargo === "JM3 Cliente";
  // Separação/Compra (informar Delivery, liberar parcialmente, confirmar
  // avanço pro Faturamento) é operação interna de estoque — igual
  // "Registrar pedido de compra" acima, fica de fora pro JM3 Cliente por
  // decisão de negócio, mesmo tendo nível de gerente nas outras ações desta
  // tela. Ele ainda enxerga o andamento (linha de cada peça, status), só não
  // interage com essa etapa.
  // "Peça Indisponível Samsung" entra aqui também — é o status do pedido
  // filho separado (só com a peça indisponível), e a única coisa que se faz
  // nele é justamente informar a Delivery quando a peça finalmente chegar.
  const podeInformarDelivery =
    ["Aguardando Separação/Compra", "Peças Compradas - Aguardando Chegada", "Peça Indisponível Samsung"].includes(orcamento.status) &&
    perfil?.cargo !== "JM3 Cliente";
  const todosLiberados = itens.length > 0 && itens.every((i) => i.liberado);
  // Part Number só pode ser trocado enquanto o item ainda não tem Delivery
  // confirmada — depois disso o custo/Delivery já estão amarrados àquele
  // código, então trocar deixaria de bater com o que foi comprado. Combinado
  // com podeInformarDelivery, que já tira o JM3 Cliente (ver acima).
  const podeTrocarPeca = ["Administrador", "Diretor", "Gerente", "Supervisor", "Estoque"].includes(perfil?.cargo);
  const mostraCusto = true;

  function copiarCodigo(codigo) {
    navigator.clipboard.writeText(codigo);
    setCodigoCopiado(codigo);
    setTimeout(() => setCodigoCopiado(null), 1500);
  }

  // ---------- ações ----------

  async function registrarCompra() {
    if (!numeroPedidoCompra.trim()) return;
    setProcessando(true);
    setErro("");
    const { error } = await supabase
      .from("orcamentos")
      .update({ numero_pedido_compra: numeroPedidoCompra.trim(), status: "Peças Compradas - Aguardando Chegada" })
      .eq("id", id);
    setProcessando(false);
    if (error) { setErro("Falha ao registrar: " + error.message); return; }
    await registrarAuditoria({
      tipoEvento: "edicao",
      entidade: "orcamentos",
      entidadeId: id,
      descricao: `Nº do pedido de compra registrado no pedido #${orcamento.numero_unidade}: ${numeroPedidoCompra.trim()}.`
    });
    carregar();
  }

  async function buscarDeliveryItem(item, valorOverride) {
    const valor = String(valorOverride || deliveries[item.id] || "").replace(/\s+/g, "");
    if (!valor) return;
    setBuscandoItem((b) => ({ ...b, [item.id]: true }));
    setErroItem((e) => ({ ...e, [item.id]: "" }));

    const unidadeAtiva = getUnidadeAtiva();
    const lote = await buscarLoteDelivery(supabase, { codigo: item.codigo, entrega: valor, ascCod: unidadeAtiva?.asc_cod });

    if (!lote) {
      setBuscandoItem((b) => ({ ...b, [item.id]: false }));
      setErroItem((e) => ({
        ...e,
        [item.id]: `Delivery "${valor}" não encontrada pro código ${item.codigo} nesta unidade (${unidadeAtiva?.nome}). A Delivery entra no sistema quando aparece na Base Peças da Samsung (atualizada 1x por dia, à tarde) — se ela é de hoje, tente de novo mais tarde ou peça para "Forçar atualização" em Carregar Bases. Confira também se a Delivery é de outra unidade.`
      }));
      return;
    }

    // se o item já estava liberado com outra Delivery, isso é uma EDIÇÃO —
    // guarda o valor anterior pra registrar na auditoria (custo já estava
    // travado e vai mudar junto com a Delivery nova).
    const eraEdicao = item.liberado && item.no_entrega && item.no_entrega !== valor;
    const deliveryAnterior = item.no_entrega;
    // se o item estava marcado indisponível na Samsung, isso é "a peça
    // chegou" — resolve a indisponibilidade junto com a Delivery.
    const eraIndisponivel = !!item.indisponivel;

    const { data: { user } } = await supabase.auth.getUser();
    const { error } = await supabase
      .from("orcamento_itens")
      .update({
        no_entrega: valor,
        custo_real: lote.valor_unitario,
        liberado: true,
        liberado_por: user.id,
        liberado_em: new Date().toISOString(),
        ...(eraIndisponivel ? { indisponivel: false, indisponivel_motivo: null } : {})
      })
      .eq("id", item.id);

    setBuscandoItem((b) => ({ ...b, [item.id]: false }));
    if (error) {
      setErroItem((e) => ({ ...e, [item.id]: "Falha ao salvar: " + error.message }));
      return;
    }

    if (eraIndisponivel) {
      await registrarAuditoria({
        tipoEvento: "edicao",
        entidade: "orcamento_itens",
        entidadeId: item.id,
        descricao: `Peça ${item.codigo} chegou depois de indisponível na Samsung — Delivery "${valor}" informada no pedido #${orcamento.numero_unidade} (custo ${fmtBRL(lote.valor_unitario)}).`
      });
    } else if (eraEdicao) {
      await registrarAuditoria({
        tipoEvento: "edicao",
        entidade: "orcamento_itens",
        entidadeId: item.id,
        descricao: `Delivery da peça ${item.codigo} alterada no pedido #${orcamento.numero_unidade}: "${deliveryAnterior}" → "${valor}" (custo unitário atualizado pra ${fmtBRL(lote.valor_unitario)}).`
      });
    }
    setEditandoDeliveryId(null);

    const itensAtualizados = itens.map((i) => (i.id === item.id ? { ...i, no_entrega: valor, custo_real: lote.valor_unitario, liberado: true, indisponivel: eraIndisponivel ? false : i.indisponivel } : i));
    setItens(itensAtualizados);

    if (itensAtualizados.every((i) => i.liberado)) {
      setConfirmarAvanco({ de: orcamento.status, para: "Em Estoque - Aguardando Faturamento" });
    }
  }

  // busca (com cache por código) as deliveries já cadastradas em lotes_pecas
  // pra esse código de peça, da mais recente pra mais antiga (por Data NF,
  // caindo pra data de cadastro quando a Data NF não existir/não for válida).
  async function carregarSugestoesPorCodigo(codigo) {
    // sem cache (23/11/2026): sempre busca de novo, pra já mostrar as Deliveries
    // que o robô gravou depois que a tela foi aberta
    setCarregandoSugestao(true);
    const unidadeAtiva = getUnidadeAtiva();
    const data = await listarDeliveriesDoPN(supabase, { codigo, ascCod: unidadeAtiva?.asc_cod });
    const ordenadas = (data || []).slice().sort((a, b) => {
      const ta = parseBRDate(a.data_nf);
      const tb = parseBRDate(b.data_nf);
      if (ta !== null && tb !== null) return tb - ta;
      if (ta !== null) return -1;
      if (tb !== null) return 1;
      return new Date(b.criado_em) - new Date(a.criado_em);
    });
    setSugestoesPorCodigo((s) => ({ ...s, [codigo]: ordenadas }));
    setCarregandoSugestao(false);
    return ordenadas;
  }

  function abrirSugestaoPrincipal(item, e) {
    const rect = e.currentTarget.getBoundingClientRect();
    setPopoverDelivery({
      chave: `item-${item.id}`,
      codigo: item.codigo,
      top: rect.bottom + 4,
      left: rect.left,
      width: Math.max(rect.width, 260),
      onSelecionar: (noEntrega) => {
        setDeliveries((atual) => ({ ...atual, [item.id]: noEntrega }));
        buscarDeliveryItem(item, noEntrega);
      }
    });
    carregarSugestoesPorCodigo(item.codigo);
  }

  function abrirSugestaoDivisao(item, idx, e) {
    const linha = (linhasDivisao[item.id] || [])[idx];
    const codigoLinha = linha?.codigo || item.codigo;
    const rect = e.currentTarget.getBoundingClientRect();
    setPopoverDelivery({
      chave: `div-${item.id}-${idx}`,
      codigo: codigoLinha,
      top: rect.bottom + 4,
      left: rect.left,
      width: Math.max(rect.width, 260),
      onSelecionar: (noEntrega) => {
        mudarLinhaDivisao(item.id, idx, "delivery", noEntrega);
        buscarLinhaDivisao(item, idx, noEntrega);
      }
    });
    carregarSugestoesPorCodigo(codigoLinha);
  }

  function fecharPopoverDelivery(chave) {
    // só fecha se ainda for o mesmo popover que estava aberto quando o campo
    // perdeu o foco — evita fechar por engano o popover de OUTRO campo que
    // acabou de abrir (quando o foco pula direto de um campo Delivery pro
    // próximo, o blur do antigo dispara antes do focus do novo).
    setTimeout(() => {
      setPopoverDelivery((atual) => (atual && atual.chave === chave ? null : atual));
    }, 150);
  }

  // ---------- delivery diferente por unidade (peça com qtd > 1) ----------

  function escolherMesmaDelivery(item) {
    setEscolhaDivisao((a) => ({ ...a, [item.id]: "mesma" }));
  }

  function iniciarDivisaoDelivery(item) {
    setEscolhaDivisao((a) => ({ ...a, [item.id]: "diferentes" }));
    // cada linha guarda seu próprio Part Number (começa igual ao do item,
    // mas pode ser trocado — ex: pediu 10 de um código, chegaram 5 dele e
    // 5 de um substituto).
    const basePeca = {
      peca_id: item.peca_id,
      modelo: item.modelo,
      categoria: item.categoria,
      codigo: item.codigo,
      descricao_resumida: item.descricao_resumida,
      descricao_peca: item.descricao_peca
    };
    setLinhasDivisao((a) => ({
      ...a,
      [item.id]: [
        { ...basePeca, qtd: 1, delivery: "", validado: false, custoUnitario: null, buscando: false, erro: "" },
        { ...basePeca, qtd: item.qtd - 1, delivery: "", validado: false, custoUnitario: null, buscando: false, erro: "" }
      ]
    }));
  }

  function cancelarDivisaoDelivery(itemId) {
    setEscolhaDivisao((a) => {
      const copia = { ...a };
      delete copia[itemId];
      return copia;
    });
    setLinhasDivisao((a) => {
      const copia = { ...a };
      delete copia[itemId];
      return copia;
    });
  }

  function adicionarLinhaDivisao(itemId) {
    const item = itens.find((x) => x.id === itemId);
    setLinhasDivisao((a) => ({
      ...a,
      [itemId]: [
        ...(a[itemId] || []),
        {
          peca_id: item?.peca_id,
          modelo: item?.modelo,
          categoria: item?.categoria,
          codigo: item?.codigo,
          descricao_resumida: item?.descricao_resumida,
          descricao_peca: item?.descricao_peca,
          qtd: 1,
          delivery: "",
          validado: false,
          custoUnitario: null,
          buscando: false,
          erro: ""
        }
      ]
    }));
  }

  function removerLinhaDivisao(itemId, idx) {
    setLinhasDivisao((a) => ({ ...a, [itemId]: (a[itemId] || []).filter((_, i) => i !== idx) }));
  }

  function mudarLinhaDivisao(itemId, idx, campo, valor) {
    setLinhasDivisao((a) => ({
      ...a,
      [itemId]: (a[itemId] || []).map((l, i) => (i === idx ? { ...l, [campo]: valor, validado: false, custoUnitario: null, erro: "" } : l))
    }));
  }

  async function buscarLinhaDivisao(item, idx, valorOverride) {
    const linha = (linhasDivisao[item.id] || [])[idx];
    const valor = String(valorOverride || linha?.delivery || "").replace(/\s+/g, "");
    if (!valor) return;
    setLinhasDivisao((a) => ({
      ...a,
      [item.id]: a[item.id].map((l, i) => (i === idx ? { ...l, buscando: true, erro: "" } : l))
    }));

    const codigoLinha = linha?.codigo || item.codigo;
    const unidadeAtiva = getUnidadeAtiva();
    const lote = await buscarLoteDelivery(supabase, { codigo: codigoLinha, entrega: valor, ascCod: unidadeAtiva?.asc_cod });

    setLinhasDivisao((a) => ({
      ...a,
      [item.id]: a[item.id].map((l, i) =>
        i === idx
          ? lote
            ? { ...l, buscando: false, validado: true, custoUnitario: lote.valor_unitario, erro: "" }
            : { ...l, buscando: false, validado: false, custoUnitario: null, erro: `Delivery "${valor}" não encontrada pro código ${codigoLinha} nesta unidade.` }
          : l
      )
    }));
  }

  function totalLinhasDivisao(itemId) {
    return (linhasDivisao[itemId] || []).reduce((s, l) => s + (Number(l.qtd) || 0), 0);
  }

  async function confirmarDivisaoDelivery(item) {
    const linhas = linhasDivisao[item.id] || [];
    const soma = linhas.reduce((s, l) => s + (Number(l.qtd) || 0), 0);
    if (soma !== item.qtd || linhas.some((l) => !l.validado || !Number(l.qtd) || Number(l.qtd) <= 0)) return;

    setProcessandoDivisao((p) => ({ ...p, [item.id]: true }));
    const { data: { user } } = await supabase.auth.getUser();
    const agora = new Date().toISOString();

    // primeira linha atualiza o item existente; as demais viram novas linhas.
    // Cada linha pode ter recebido um Part Number diferente do item original
    // (troca via lápis, pra quando chega um substituto pra parte da
    // quantidade) — cai no do item quando a linha não foi trocada.
    const [primeira, ...restantes] = linhas;

    // (15/12/2026) valor de venda e desconto são REPARTIDOS entre as linhas,
    // proporcional à quantidade, em centavos — a soma das linhas fica igual
    // ao valor original do item (antes a 1ª linha ficava com o valor cheio e
    // as novas somavam por cima, deixando o pedido divergente do que foi pago).
    const qtdTotal = Number(item.qtd) || 1;
    const centavos = (v) => Math.round((Number(v) || 0) * 100);
    const repartir = (valorTotal) => {
      const totalCent = centavos(valorTotal);
      const partes = linhas.map((l) => Math.floor((totalCent * Number(l.qtd)) / qtdTotal));
      partes[0] += totalCent - partes.reduce((s, x) => s + x, 0); // sobra de centavos na 1ª
      return partes.map((c) => c / 100);
    };
    const vendaPartes = repartir(item.venda_total);
    const descontoPartes = repartir(item.desconto_item);

    const { error: errUpdate } = await supabase
      .from("orcamento_itens")
      .update({
        peca_id: primeira.peca_id ?? item.peca_id,
        modelo: primeira.modelo ?? item.modelo,
        categoria: primeira.categoria ?? item.categoria,
        codigo: primeira.codigo ?? item.codigo,
        descricao_resumida: primeira.descricao_resumida ?? item.descricao_resumida,
        descricao_peca: primeira.descricao_peca ?? item.descricao_peca,
        qtd: primeira.qtd,
        venda_total: vendaPartes[0],
        desconto_item: descontoPartes[0],
        no_entrega: primeira.delivery.trim(),
        custo_real: primeira.custoUnitario,
        liberado: true,
        liberado_por: user.id,
        liberado_em: agora
      })
      .eq("id", item.id);

    if (errUpdate) {
      setProcessandoDivisao((p) => ({ ...p, [item.id]: false }));
      setErro("Falha ao dividir a delivery: " + errUpdate.message);
      return;
    }

    if (restantes.length > 0) {
      const novasLinhas = restantes.map((l, k) => ({
        orcamento_id: orcamento.id,
        peca_id: l.peca_id ?? item.peca_id,
        modelo: l.modelo ?? item.modelo,
        categoria: l.categoria ?? item.categoria,
        codigo: l.codigo ?? item.codigo,
        descricao_resumida: l.descricao_resumida ?? item.descricao_resumida,
        descricao_peca: l.descricao_peca ?? item.descricao_peca,
        qtd: l.qtd,
        custo_unitario: item.custo_unitario,
        venda_unitario: item.venda_unitario,
        venda_total: vendaPartes[k + 1],
        desconto_item: descontoPartes[k + 1],
        no_entrega: l.delivery.trim(),
        custo_real: l.custoUnitario,
        liberado: true,
        liberado_por: user.id,
        liberado_em: agora
      }));
      const { error: errInsert } = await supabase.from("orcamento_itens").insert(novasLinhas);
      if (errInsert) {
        setProcessandoDivisao((p) => ({ ...p, [item.id]: false }));
        setErro("Delivery da 1ª unidade salva, mas falhou ao dividir o restante: " + errInsert.message);
        return;
      }
    }

    await registrarAuditoria({
      tipoEvento: "edicao",
      entidade: "orcamentos",
      entidadeId: id,
      descricao: `Peça ${item.codigo} do pedido #${orcamento.numero_unidade} dividida em ${linhas.length} deliveries diferentes (${linhas
        .map((l) => `${l.qtd}un/${l.delivery}${l.codigo && l.codigo !== item.codigo ? ` [recebido como ${l.codigo}]` : ""}`)
        .join(", ")}).`
    });

    cancelarDivisaoDelivery(item.id);
    setProcessandoDivisao((p) => ({ ...p, [item.id]: false }));

    const { data: itsFrescos } = await supabase
      .from("orcamento_itens")
      .select("*, liberador:perfis!orcamento_itens_liberado_por_fkey(nome), indisponivelPor:perfis!orcamento_itens_indisponivel_por_fkey(nome), pnAlternativoPor:perfis!orcamento_itens_pn_alternativo_por_fkey(nome)")
      .eq("orcamento_id", id)
      .order("id");
    setItens(itsFrescos || []);
    if ((itsFrescos || []).length > 0 && itsFrescos.every((i) => i.liberado)) {
      setConfirmarAvanco({ de: orcamento.status, para: "Em Estoque - Aguardando Faturamento" });
    }
  }

  // ---------- OS Interna ----------

  // Estoque dá "Ciente" na alteração feita pelo vendedor (16/12/2026)
  async function darCienteAlteracao() {
    setProcessandoCiente(true);
    const { error } = await supabase.rpc("ciente_alteracao_vendedor", { p_orcamento_id: Number(id) });
    setProcessandoCiente(false);
    if (error) { setErro("Falha ao registrar o ciente: " + error.message); return; }
    await registrarAuditoria({
      tipoEvento: "edicao",
      entidade: "orcamentos",
      entidadeId: id,
      descricao: `Estoque ciente da alteração do pedido #${orcamento.numero_unidade} feita por ${orcamento.alterado_vendedor_por_nome || "vendedor"}.`
    });
    carregar();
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

  async function salvarPedidoCompra() {
    setProcessandoPedidoCompra(true);
    const valor = pedidoCompraEdit.trim() || null;
    const { error } = await supabase.rpc("salvar_numero_pedido_compra", { p_orcamento_id: Number(id), p_valor: valor });
    setProcessandoPedidoCompra(false);
    if (error) { setErro("Falha ao salvar o nº do pedido de compra: " + error.message); return; }
    await registrarAuditoria({
      tipoEvento: "edicao",
      entidade: "orcamentos",
      entidadeId: id,
      descricao: `Nº do pedido de compra do pedido #${orcamento.numero_unidade} alterado para "${valor || "—"}".`
    });
    setEditandoPedidoCompra(false);
    carregar();
  }

  async function liberarParcialmente() {
    setProcessandoParcial(true);
    setErro("");

    const itensProntos = itens.filter((i) => i.liberado);
    const itensPendentes = itens.filter((i) => !i.liberado);
    if (itensProntos.length === 0 || itensPendentes.length === 0) {
      setProcessandoParcial(false);
      return;
    }

    const { data: { user } } = await supabase.auth.getUser();
    // (15/12/2026) valores LÍQUIDOS (venda - desconto da peça), arredondados em
    // centavos, e o pai fica com o total atual menos o que foi para o filho —
    // assim a soma pai + filho é sempre igual ao total que o cliente fechou.
    const liquidoItem = (i) => Number(i.venda_total || 0) - Number(i.desconto_item || 0);
    const valorPendente = Math.round(itensPendentes.reduce((s, i) => s + liquidoItem(i), 0) * 100) / 100;
    const valorPronto = Math.round((Number(orcamento.valor_total || 0) - valorPendente) * 100) / 100;
    const statusFilho = orcamento.numero_pedido_compra ? "Peças Compradas - Aguardando Chegada" : "Aguardando Separação/Compra";

    // calcula quanto do que já foi pago no pedido original "pertence" proporcionalmente à parte que fica pendente
    const subtotalOriginal = valorPronto + valorPendente;
    const jaPagoNoOriginal = pagamentos.reduce((s, p) => s + Number(p.valor), 0) + Number(orcamento.valor_herdado_pai || 0);
    const proporcaoPendente = subtotalOriginal > 0 ? valorPendente / subtotalOriginal : 0;
    const herdadoParaFilho = Math.round(jaPagoNoOriginal * proporcaoPendente * 100) / 100;

    const { data: numeroReservado, error: errNumero } = await supabase.rpc("proximo_numero_pedido", { p_unidade_id: orcamento.unidade_id });
    if (errNumero) {
      setProcessandoParcial(false);
      setErro("Falha ao gerar o número do pedido: " + errNumero.message);
      return;
    }

    const { data: novoPedido, error: errNovo } = await supabase
      .from("orcamentos")
      .insert({
        cliente_id: orcamento.cliente_id,
        vendedor_id: orcamento.vendedor_id,
        criado_por: user.id,
        status: statusFilho,
        valor_total: valorPendente,
        margem: orcamento.margem,
        imposto_total: orcamento.imposto_total,
        numero_pedido_compra: orcamento.numero_pedido_compra,
        pedido_pai_id: id,
        valor_herdado_pai: herdadoParaFilho,
        unidade_id: orcamento.unidade_id,
        numero_unidade: numeroReservado,
        os_interna: orcamento.os_interna
      })
      .select()
      .single();

    if (errNovo) {
      setProcessandoParcial(false);
      setErro("Falha ao separar peça pendente: " + errNovo.message);
      return;
    }

    const idsPendentes = itensPendentes.map((i) => i.id);
    const { error: errMove } = await supabase.from("orcamento_itens").update({ orcamento_id: novoPedido.id }).in("id", idsPendentes);
    if (errMove) {
      setProcessandoParcial(false);
      setErro("Falha ao mover peças pendentes: " + errMove.message);
      return;
    }

    const { error: errAtualiza } = await supabase
      .from("orcamentos")
      .update({ valor_total: valorPronto, status: "Em Estoque - Aguardando Faturamento", parcial: true })
      .eq("id", id);

    setProcessandoParcial(false);
    if (errAtualiza) {
      setErro("Falha ao atualizar o pedido: " + errAtualiza.message);
      return;
    }
    await registrarAuditoria({
      tipoEvento: "criacao",
      entidade: "orcamentos",
      entidadeId: novoPedido.id,
      descricao: `Liberação parcial do pedido #${orcamento.numero_unidade}: peças pendentes viraram o pedido #${numeroReservado} (${fmtBRL(valorPendente)}).`
    });
    setConfirmarParcial(false);
    carregar();
  }

  async function confirmarAvancoStatus() {
    if (!confirmarAvanco) return;
    setProcessando(true);
    const statusAnterior = orcamento.status;
    const { error } = await supabase.from("orcamentos").update({ status: confirmarAvanco.para }).eq("id", id);
    if (!error && orcamento.pedido_pai_id) {
      await supabase.from("notificacoes").insert({
        tipo: "pedido_pendente_pronto",
        mensagem: `A peça pendente do pedido #${pedidoPai?.numero_unidade ?? orcamento.pedido_pai_id} chegou — pedido #${orcamento.numero_unidade} está em "${confirmarAvanco.para}".`
      });
    }
    setProcessando(false);
    setConfirmarAvanco(null);
    if (error) { setErro("Falha ao avançar etapa: " + error.message); return; }
    await registrarAuditoria({
      tipoEvento: "status",
      entidade: "orcamentos",
      entidadeId: id,
      descricao: `Pedido #${orcamento.numero_unidade} avançou de status: ${statusAnterior} → ${confirmarAvanco.para}.`
    });
    carregar();
  }

  async function confirmarFaturamentoJaPago() {
    setProcessandoPagamento(true);
    setErro("");
    const totalPago = pagamentos.reduce((s, p) => s + Number(p.valor), 0) + Number(orcamento?.valor_herdado_pai || 0);
    const { data: { user } } = await supabase.auth.getUser();
    const { error } = await supabase
      .from("orcamentos")
      .update({
        valor_pago: totalPago,
        pagamento_validado_por: user.id,
        pagamento_validado_em: new Date().toISOString(),
        status: "Faturamento Efetuado",
        sem_pagamento: false
      })
      .eq("id", id);
    setProcessandoPagamento(false);
    if (error) {
      setErro("Falha ao confirmar faturamento: " + error.message);
      return;
    }
    await registrarAuditoria({
      tipoEvento: "status",
      entidade: "orcamentos",
      entidadeId: id,
      descricao: `Faturamento confirmado (já estava pago) no pedido #${orcamento.numero_unidade}: ${fmtBRL(totalPago)}.`
    });
    carregar();
  }

  async function liberarSemPagamento() {
    if (!motivoSemPagamento.trim()) {
      setErro("Precisa justificar antes de liberar sem pagamento.");
      return;
    }
    setProcessandoSemPagamento(true);
    setErro("");
    const totalPago = pagamentos.reduce((s, p) => s + Number(p.valor), 0) + Number(orcamento?.valor_herdado_pai || 0);
    const { data: { user } } = await supabase.auth.getUser();
    const { error } = await supabase
      .from("orcamentos")
      .update({
        status: "Faturamento Efetuado",
        valor_pago: totalPago,
        sem_pagamento: true,
        liberado_sem_pagamento_por: user.id,
        liberado_sem_pagamento_em: new Date().toISOString(),
        liberado_sem_pagamento_motivo: motivoSemPagamento.trim()
      })
      .eq("id", id);
    setProcessandoSemPagamento(false);
    if (error) {
      setErro("Falha ao liberar sem pagamento: " + error.message);
      return;
    }
    await registrarAuditoria({
      tipoEvento: "status",
      entidade: "orcamentos",
      entidadeId: id,
      descricao: `Pedido #${orcamento.numero_unidade} liberado para faturamento SEM pagamento total (pago até agora: ${fmtBRL(totalPago)} de ${fmtBRL(orcamento.valor_total)}). Motivo: ${motivoSemPagamento.trim()}.`
    });
    setModalSemPagamentoAberto(false);
    setMotivoSemPagamento("");
    carregar();
  }

  async function adicionarPagamentoModal() {
    const valor = parseFloat(valorPagamento);
    if (!valor || valor <= 0) return;
    const jaPago = pagamentos.reduce((s, p) => s + Number(p.valor), 0) + Number(orcamento?.valor_herdado_pai || 0);
    const restante = Number(orcamento.valor_total) - jaPago;
    if (valor > restante + 0.004) {
      setErro(`O valor não pode ser maior que o restante do pedido (${fmtBRL(restante)}).`);
      return;
    }
    if (arquivosAnexo.length === 0) {
      setErro("Anexe pelo menos um comprovante de pagamento pra concluir o registro.");
      return;
    }
    setProcessandoPagamento(true);
    setErro("");

    const ehCartaoCredito = formaPagamento === "Cartão de Crédito";
    const { data: { user } } = await supabase.auth.getUser();
    const { data: novoPagamento, error } = await supabase
      .from("pagamentos_orcamento")
      .insert({
        orcamento_id: id,
        forma_pagamento: formaPagamento,
        valor,
        data_pagamento: null, // a data do pagamento é informada pelo Financeiro na confirmação do recebimento
        bandeira_cartao: ehCartaoCredito ? bandeiraCartao : null,
        parcelas: ehCartaoCredito ? parcelasCartao : null,
        registrado_por: user.id
      })
      .select()
      .single();

    if (error) {
      setProcessandoPagamento(false);
      setErro("Falha ao registrar pagamento: " + error.message);
      return;
    }

    // sobe cada comprovante escolhido e liga ao pagamento recém-criado —
    // se algum falhar no meio do caminho, o pagamento já está salvo (não
    // perde o que já foi registrado), só avisa qual anexo não subiu.
    for (const arquivo of arquivosAnexo) {
      const nomeArquivo = `${id}/${novoPagamento.id}/${Date.now()}-${nomeArquivoSeguro(arquivo.name)}`;
      const { error: errUpload } = await supabase.storage.from("comprovantes").upload(nomeArquivo, arquivo);
      if (errUpload) {
        setErro((atual) => `${atual ? atual + " " : ""}Falha ao subir o comprovante "${arquivo.name}": ${errUpload.message}`);
        continue;
      }
      await supabase.from("pagamento_anexos").insert({ pagamento_id: novoPagamento.id, anexo_url: nomeArquivo, enviado_por: user.id });
    }

    const { data: pagsAtuais } = await supabase.from("pagamentos_orcamento").select("*").eq("orcamento_id", id);
    const totalPago = (pagsAtuais || []).reduce((s, p) => s + Number(p.valor), 0);
    const completo = totalPago >= Number(orcamento.valor_total) - 0.01;

    if (completo && orcamento.status === "Em Estoque - Aguardando Faturamento") {
      await supabase
        .from("orcamentos")
        .update({
          valor_pago: totalPago,
          pagamento_validado_por: user.id,
          pagamento_validado_em: new Date().toISOString(),
          status: "Faturamento Efetuado",
          sem_pagamento: false
        })
        .eq("id", id);
    } else if (completo && orcamento.sem_pagamento) {
      await supabase.from("orcamentos").update({ valor_pago: totalPago, sem_pagamento: false }).eq("id", id);
    }

    setArquivosAnexo([]);
    setValorPagamento("");
    setBandeiraCartao(BANDEIRAS_CARTAO[0]);
    setParcelasCartao(1);
    setProcessandoPagamento(false);
    await registrarAuditoria({
      tipoEvento: "pagamento",
      entidade: "pagamentos_orcamento",
      entidadeId: id,
      descricao: `Pagamento registrado no pedido #${orcamento.numero_unidade}: ${formaPagamento} — ${fmtBRL(valor)}.`
    });
    carregar();
  }

  async function excluirPagamento(pagamentoId) {
    setProcessando(true);
    await supabase.from("pagamentos_orcamento").delete().eq("id", pagamentoId);
    await registrarAuditoria({
      tipoEvento: "exclusao",
      entidade: "pagamentos_orcamento",
      entidadeId: pagamentoId,
      descricao: `Pagamento excluído do pedido #${orcamento.numero_unidade}.`
    });
    setProcessando(false);
    carregar();
  }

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
      descricao: `Pagamento editado no pedido #${orcamento.numero_unidade}: ${edicaoPagamento.forma_pagamento} — ${fmtBRL(valor)}.`
    });
    setProcessando(false);
    setEditandoPagamento(null);
    carregar();
  }

  // comprovante(s) extra num pagamento que já foi salvo — usa o mesmo bucket
  // e a mesma tabela pagamento_anexos dos anexos escolhidos na hora de
  // registrar o pagamento.
  async function adicionarAnexoExtra(pagamentoId, arquivos) {
    if (!arquivos || arquivos.length === 0) return;
    setEnviandoAnexoExtra(true);
    setErro("");
    const { data: { user } } = await supabase.auth.getUser();
    for (const arquivo of Array.from(arquivos)) {
      const nomeArquivo = `${id}/${pagamentoId}/${Date.now()}-${nomeArquivoSeguro(arquivo.name)}`;
      const { error: errUpload } = await supabase.storage.from("comprovantes").upload(nomeArquivo, arquivo);
      if (errUpload) {
        setErro((atual) => `${atual ? atual + " " : ""}Falha ao subir "${arquivo.name}": ${errUpload.message}`);
        continue;
      }
      await supabase.from("pagamento_anexos").insert({ pagamento_id: pagamentoId, anexo_url: nomeArquivo, enviado_por: user.id });
    }
    await registrarAuditoria({
      tipoEvento: "edicao",
      entidade: "pagamentos_orcamento",
      entidadeId: pagamentoId,
      descricao: `Comprovante(s) adicional(is) anexado(s) a um pagamento do pedido #${orcamento.numero_unidade}.`
    });
    setEnviandoAnexoExtra(false);
    // o modal de comprovantes fica aberto (segue mostrando o mesmo
    // pagamento pelo id) — a lista já atualiza sozinha, pois lê de
    // anexosPagamentos, que o carregar() acabou de recarregar.
    await carregar();
  }

  async function excluirAnexoExtra(anexo) {
    setEnviandoAnexoExtra(true);
    await supabase.storage.from("comprovantes").remove([anexo.anexo_url]);
    await supabase.from("pagamento_anexos").delete().eq("id", anexo.id);
    await registrarAuditoria({
      tipoEvento: "exclusao",
      entidade: "pagamento_anexos",
      entidadeId: anexo.id,
      descricao: `Comprovante removido de um pagamento do pedido #${orcamento.numero_unidade}.`
    });
    setEnviandoAnexoExtra(false);
    await carregar();
  }

  async function confirmarSeparacao() {
    setProcessando(true);
    setErro("");
    const { data: { user } } = await supabase.auth.getUser();
    const { error } = await supabase
      .from("orcamentos")
      .update({ separado_por: user.id, separado_em: new Date().toISOString(), status: "Liberado para Retirada/Entrega" })
      .eq("id", id);
    setProcessando(false);
    if (error) { setErro("Falha ao confirmar separação: " + error.message); return; }
    await registrarAuditoria({
      tipoEvento: "status",
      entidade: "orcamentos",
      entidadeId: id,
      descricao: `Separação confirmada no pedido #${orcamento.numero_unidade} — liberado para retirada/entrega.`
    });
    carregar();
  }

  async function registrarNotaFiscal() {
    const numero = numeroNF.trim();
    if (!numero) return;
    setProcessandoNF(true);
    setErro("");
    const { data: { user } } = await supabase.auth.getUser();
    const payload = {
      nota_fiscal_numero: numero,
      nota_fiscal_emitida_por: user.id,
      nota_fiscal_emitida_em: new Date().toISOString(),
      nota_fiscal_emitir_depois: false
    };
    const { error } = await supabase.from("orcamentos").update(payload).eq("id", id);
    if (error) {
      setProcessandoNF(false);
      setErro(error.code === "23505" ? `Já existe outra NF com o número ${numero} registrada nesta unidade.` : "Falha ao registrar a Nota Fiscal: " + error.message);
      return;
    }
    await registrarAuditoria({
      tipoEvento: "edicao",
      entidade: "orcamentos",
      entidadeId: id,
      descricao: `Nota Fiscal nº ${numero} registrada no pedido #${orcamento.numero_unidade}.`
    });

    // JM3: aplica essa mesma NF nos outros pedidos marcados também (a
    // uniqueness fica liberada só pro cliente JM3, então isso não esbarra
    // no índice único de nota_fiscal_numero por unidade).
    for (const outroId of selecionadosOutrosNF) {
      const outro = outrosPedidosJm3.find((o) => o.id === outroId);
      const { error: errOutro } = await supabase.from("orcamentos").update(payload).eq("id", outroId);
      if (errOutro) {
        setErro((atual) => `${atual ? atual + " " : ""}Falha ao aplicar a NF ao pedido #${outro?.numero_unidade ?? outroId}: ${errOutro.message}`);
        continue;
      }
      await registrarAuditoria({
        tipoEvento: "edicao",
        entidade: "orcamentos",
        entidadeId: outroId,
        descricao: `Nota Fiscal nº ${numero} registrada no pedido #${outro?.numero_unidade ?? outroId} (mesma NF do pedido #${orcamento.numero_unidade}, JM3).`
      });
    }

    setProcessandoNF(false);
    setNumeroNF("");
    setEditandoNF(false);
    setSelecionadosOutrosNF([]);
    carregar();
  }

  async function marcarNotaFiscalDepois() {
    setProcessandoNF(true);
    setErro("");
    const motivo = motivoDepois.trim();
    const { data: { user } } = await supabase.auth.getUser();
    const { error } = await supabase
      .from("orcamentos")
      .update({
        nota_fiscal_emitir_depois: true,
        nota_fiscal_marcada_depois_por: user.id,
        nota_fiscal_marcada_depois_em: new Date().toISOString(),
        nota_fiscal_observacao: motivo || null
      })
      .eq("id", id);
    setProcessandoNF(false);
    if (error) { setErro("Falha ao marcar: " + error.message); return; }
    await registrarAuditoria({
      tipoEvento: "edicao",
      entidade: "orcamentos",
      entidadeId: id,
      descricao: `Pedido #${orcamento.numero_unidade} marcado para emitir Nota Fiscal depois.${motivo ? ` Motivo: ${motivo}` : ""}`
    });
    setMarcandoDepoisModal(false);
    setMotivoDepois("");
    carregar();
  }

  async function abrirRomaneio() {
    const { data } = await supabase
      .from("orcamentos")
      .select("id, valor_total, criado_em")
      .eq("cliente_id", orcamento.cliente_id)
      .eq("unidade_id", orcamento.unidade_id)
      .eq("status", "Liberado para Retirada/Entrega")
      .eq("entregue", false);
    setPedidosIrmaos(data || []);
    setSelecionados([Number(id)]);
    setRomaneioAberto(true);
  }

  function alternarSelecao(pid) {
    setSelecionados((atual) => (atual.includes(pid) ? atual.filter((x) => x !== pid) : [...atual, pid]));
  }

  function imprimirRomaneio() {
    window.open(`/estoque/romaneio?ids=${selecionados.join(",")}`, "_blank");
  }

  async function confirmarEntregaFinal() {
    setProcessando(true);
    setErro("");
    const { data: { user } } = await supabase.auth.getUser();
    const { error } = await supabase
      .from("orcamentos")
      .update({ entregue: true, entregue_por: user.id, entregue_em: new Date().toISOString(), status: "Produto Entregue" })
      .in("id", selecionados);
    setProcessando(false);
    if (error) { setErro("Falha ao confirmar entrega: " + error.message); return; }
    for (const pid of selecionados) {
      await registrarAuditoria({
        tipoEvento: "status",
        entidade: "orcamentos",
        entidadeId: pid,
        descricao: `Entrega confirmada no pedido #${pid === Number(id) ? orcamento.numero_unidade : pid} (romanéio).`
      });
    }
    setRomaneioAberto(false);
    carregar();
  }

  async function verComprovante(anexoUrl) {
    if (!anexoUrl) return;
    const { data, error } = await supabase.storage.from("comprovantes").createSignedUrl(anexoUrl, 3600);
    if (!error && data) window.open(data.signedUrl, "_blank");
  }

  return (
    <AppShell titulo={`Pedido #${orcamento.numero_unidade}`}>
      <div className="flex items-center justify-between gap-3 mb-4 flex-wrap">
      <button onClick={() => router.push("/estoque")} className="flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <ArrowLeft size={15} />
        Voltar para Estoque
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
          <span className="text-sm font-mono font-bold px-4 py-2 rounded-full inline-flex items-center gap-2" style={{ background: cor.bg, color: cor.fg }}>
            {IconeAtual && <IconeAtual size={17} />}
            {orcamento.status}
          </span>
        </div>
        {orcamento.alterado_vendedor_em && (() => {
          const pendente = !orcamento.alterado_vendedor_ciente_em;
          const ultimo = [...(ajustesPedido || [])].reverse().find((a) => a.acao === "vendedor");
          return (
            <div
              className={`mt-4 rounded-lg px-3 py-2.5 text-xs ${pendente ? "selo-alterado-vendedor" : ""}`}
              style={pendente ? undefined : { background: "var(--canvas)", color: "var(--muted, #5D6572)" }}
            >
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="font-semibold flex items-center gap-2">
                  <UserCog size={15} className={pendente ? "icone-alterado-vendedor" : ""} />
                  {orcamento.alterado_vendedor_cargo === "Vendedor" ? "ALTERADO PELO VENDEDOR" : "ALTERADO APÓS APROVAÇÃO"} — {orcamento.alterado_vendedor_por_nome}, {new Date(orcamento.alterado_vendedor_em).toLocaleString("pt-BR")}
                  {!pendente && ` · ciente: ${orcamento.alterado_vendedor_ciente_por_nome || ""}`}
                </span>
                {pendente && ["Administrador", "Diretor", "Gerente", "Supervisor", "Estoque"].includes(perfil?.cargo) && (
                  <button className="btn-primary text-xs py-1.5" disabled={processandoCiente} onClick={darCienteAlteracao}>
                    <Check size={13} />
                    {processandoCiente ? "Registrando..." : "Ciente da alteração"}
                  </button>
                )}
              </div>
              {ultimo && (
                <p className="mt-1.5 font-normal">
                  {ultimo.descricao} — total {Number(ultimo.valor_antes || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" })} → {Number(ultimo.valor_depois || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" })}
                  {ultimo.motivo ? ` · Motivo: ${ultimo.motivo}` : ""}
                </p>
              )}
            </div>
          );
        })()}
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
                <XCircle size={13} />
              </button>
            </>
          ) : (
            <>
              <span className="font-mono text-xs font-semibold">{orcamento.os_interna || "—"}</span>
              <button
                className="text-muted hover:text-ink"
                onClick={() => { setOsInternaEdit(orcamento.os_interna || ""); setEditandoOS(true); }}
                title="Editar OS Interna"
              >
                <Pencil size={12} />
              </button>
            </>
          )}
        </div>
        {orcamento.numero_pedido_compra && (
          <div className="flex items-center gap-2 mt-3">
            <p className="text-xs text-muted">Nº do pedido de compra:</p>
            {editandoPedidoCompra ? (
              <>
                <input
                  className="field-input py-1 px-2 text-xs font-mono w-40"
                  placeholder="nº do pedido de compra"
                  value={pedidoCompraEdit}
                  onChange={(e) => setPedidoCompraEdit(e.target.value)}
                  autoFocus
                />
                <button className="text-muted hover:text-ink" disabled={processandoPedidoCompra} onClick={salvarPedidoCompra}>
                  <Save size={13} />
                </button>
                <button className="text-muted hover:text-danger" onClick={() => setEditandoPedidoCompra(false)}>
                  <XCircle size={13} />
                </button>
              </>
            ) : (
              <>
                <span className="font-mono text-xs">{orcamento.numero_pedido_compra}</span>
                {!somenteLeitura && (
                  <button
                    className="text-muted hover:text-ink"
                    onClick={() => { setPedidoCompraEdit(orcamento.numero_pedido_compra || ""); setEditandoPedidoCompra(true); }}
                    title="Editar nº do pedido de compra"
                  >
                    <Pencil size={12} />
                  </button>
                )}
              </>
            )}
          </div>
        )}
        {orcamento.valor_pago && orcamento.status !== "Em Estoque - Aguardando Faturamento" && (
          <p className="text-xs text-muted mt-1">
            Pago: <span className="font-mono">{fmtBRL(orcamento.valor_pago)}</span> em {orcamento.data_pagamento && new Date(orcamento.data_pagamento + "T00:00:00").toLocaleDateString("pt-BR")}
          </p>
        )}
        {orcamento.entregue && (
          <div className="mt-2 flex items-center gap-2 flex-wrap">
            <p className="text-xs font-medium" style={{ color: "#2C7C6E" }}>
              ✓ Entregue em {new Date(orcamento.entregue_em).toLocaleDateString("pt-BR")}
              <span className="ml-1.5 font-mono text-[10.5px] text-muted">({rotuloSemana(new Date(orcamento.entregue_em))})</span>
              {alteracoesEntrega.length > 0 && <span className="ml-1.5 text-[10.5px] text-muted">· data alterada</span>}
            </p>
            {["Administrador", "Diretor", "Gerente", "Supervisor"].includes(perfil?.cargo) && (
              <button
                type="button"
                onClick={abrirDataEntrega}
                className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-md hover:opacity-80"
                style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
                title="Corrigir a data em que o produto foi entregue/retirado"
              >
                <Pencil size={11} /> Alterar data da entrega
              </button>
            )}
          </div>
        )}
        {orcamento.status === "Cancelado" && (
          <div className="mt-3 rounded-lg bg-danger-soft text-danger text-sm px-3 py-2">
            Pedido cancelado{orcamento.cancelado_em ? ` em ${new Date(orcamento.cancelado_em).toLocaleString("pt-BR")}` : ""}.
            {orcamento.motivo_cancelamento && <> Motivo: {orcamento.motivo_cancelamento}</>}
          </div>
        )}
        {!orcamento.entregue && orcamento.status !== "Cancelado" &&
          (perfil?.cargo !== "JM3 Cliente" || orcamento.numero_pedido_compra == null || orcamento.status === "Peça Indisponível Samsung") && (
          <button
            onClick={() => setCancelandoPedido(true)}
            className="text-sm mt-3 hover:underline flex items-center gap-1.5"
            style={{ color: "var(--danger)" }}
          >
            <XCircle size={14} />
            Cancelar pedido / registrar desistência
          </button>
        )}
        {aindaSemPagamento && (
          <div
            className="mt-3 rounded-lg px-3 py-2 text-xs font-semibold flex items-center gap-2 flex-wrap justify-between"
            style={{ background: rotuloSemPagamento.bg, color: rotuloSemPagamento.fg }}
          >
            <span className="flex items-center gap-2">
              <AlertTriangle size={14} />
              {rotuloSemPagamento.texto} — faltam {fmtBRL(faltandoGeral)}.
              {orcamento.entregue
                ? " Pedido já entregue — pendência de pagamento em aberto."
                : entregaAutorizadaSemPagamento
                ? ` Liberado para entrega mesmo assim por ${orcamento.liberador?.nome ?? "usuário"}.`
                : " Precisa quitar antes de liberar a entrega."}
            </span>
            {!somenteLeitura && (
              <button
                className="btn-secondary py-1.5 px-3 text-xs shrink-0"
                style={{ background: "#fff" }}
                onClick={() => setPagamentoModalAberto(true)}
              >
                <Receipt size={13} />
                Registrar pagamento
              </button>
            )}
          </div>
        )}
        {orcamento.pedido_pai_id && (
          <div className="mt-3 rounded-lg px-3 py-2 text-xs" style={{ background: "rgba(122,79,176,0.10)", color: "#7A4FB0" }}>
            Este pedido é uma peça pendente separada do{" "}
            <button onClick={() => router.push(`/estoque/${orcamento.pedido_pai_id}`)} className="underline font-medium">
              pedido #{pedidoPai?.numero_unidade ?? orcamento.pedido_pai_id}
            </button>.
            {Number(orcamento.valor_herdado_pai) > 0 && (
              <span className="block mt-1">
                <b>{fmtBRL(orcamento.valor_herdado_pai)}</b> já foi pago lá e conta aqui automaticamente.
              </span>
            )}
          </div>
        )}
        {orcamento.parcial && pedidosFilhos.map((filho) => (
          <div key={filho.id} className="mt-3 rounded-lg px-3 py-2 text-xs flex items-center justify-between gap-2" style={{ background: "rgba(232,163,61,0.12)", color: "#C2801F" }}>
            <span>
              {filho.status === "Peça Indisponível Samsung" ? "Peça indisponível separada — virou o" : "Liberado parcialmente — a peça pendente virou o"}{" "}
              <button onClick={() => router.push(`/estoque/${filho.id}`)} className="underline font-medium">
                pedido #{filho.numero_unidade}
              </button>{" "}
              ({filho.status}).
            </span>
          </div>
        ))}
      </div>

      {/* "Registrar pedido de compra" é reposição interna de estoque — fica de
          fora pro JM3 Cliente por decisão de negócio, mesmo tendo nível de
          gerente nas outras ações desta tela. */}
      {orcamento.status === "Aguardando Separação/Compra" && perfil?.cargo !== "JM3 Cliente" && (
        <div className="card p-5 mb-4">
          <p className="font-display font-semibold text-sm mb-1 flex items-center gap-2">
            <Package size={16} style={{ color: "var(--accent)" }} />
            Precisa comprar?
          </p>
          <p className="text-xs text-muted mb-3">
            Informe o número do pedido de compra feito à Samsung (vale pro pedido inteiro). Se já tiver alguma peça em estoque, pode informar a Delivery dela direto na tabela abaixo, sem precisar comprar.
          </p>
          <div className="flex gap-2 max-w-md">
            <input className="field-input" placeholder="Nº do pedido de compra" value={numeroPedidoCompra} onChange={(e) => setNumeroPedidoCompra(e.target.value)} />
            <button className="btn-primary shrink-0" disabled={processando || !numeroPedidoCompra.trim()} onClick={registrarCompra}>Registrar</button>
          </div>
        </div>
      )}

      {podeTrocarPeca && podeInformarDelivery && (
        <div className="flex justify-end mb-2">
          <button className="btn-secondary text-xs py-1.5" onClick={abrirInclusao} title="Incluir uma peça que não estava no pedido do vendedor">
            <Plus size={13} /> Incluir peça no pedido
          </button>
        </div>
      )}

      <div className="card overflow-hidden mb-4">
        <table className="w-full text-sm table-fixed">
          <thead>
            <tr className="bg-canvas border-b border-line text-[10px] uppercase tracking-wide text-muted font-mono">
              <th className="text-left px-3 py-2.5" style={{ width: mostraCusto ? "22%" : "34%" }}>Peça</th>
              <th className="text-center px-3 py-2.5" style={{ width: "7%" }}>Qtd</th>
              <th className="text-left px-3 py-2.5" style={{ width: mostraCusto ? "17%" : "24%" }}>Delivery</th>
              {mostraCusto && <th className="text-right px-3 py-2.5" style={{ width: "14%" }}>Custo</th>}
              <th className="text-right px-3 py-2.5" style={{ width: mostraCusto ? "13%" : "24%" }}>Venda</th>
              {mostraCusto && <th className="text-right px-3 py-2.5" style={{ width: "15%" }}>Vlr. C/ Desc.</th>}
              <th className="text-center px-3 py-2.5" style={{ width: "10%" }}>Status</th>
            </tr>
          </thead>
          <tbody>
            {itens.map((i) => {
              const corCat = corCategoria(i.categoria);
              const Icone = iconeCategoria(i.categoria);
              const custoTotalItem = Number(i.custo_real || 0) * i.qtd;
              return (
                <tr key={i.id} className="border-b border-line last:border-0 align-top">
                  <td className="px-3 py-2.5">
                    <p className="font-mono font-medium text-xs truncate">{i.modelo}</p>
                    <span className="inline-flex items-center gap-1.5 font-mono text-xs" style={{ color: "var(--accent)" }}>
                      <Icone size={11} style={{ color: corCat.fg }} />
                      {i.codigo}
                      <button
                        onClick={() => copiarCodigo(i.codigo)}
                        title="Copiar código"
                        className="text-muted hover:text-ink"
                      >
                        {codigoCopiado === i.codigo ? <Check size={11} style={{ color: "#2C7C6E" }} /> : <Copy size={11} />}
                      </button>
                      {podeTrocarPeca && podeInformarDelivery && !i.liberado && (
                        <button
                          onClick={() => abrirEdicaoItem(i)}
                          title="Ajustar peça: quantidade, trocar Part Number ou remover (só antes de confirmar a Delivery)"
                          className="text-muted hover:text-ink"
                        >
                          <Pencil size={11} />
                        </button>
                      )}
                      {podeTrocarPeca &&
                        // pedido explícito, 07/10/2026: dá pra marcar a
                        // peça indisponível na Samsung já em "Aguardando
                        // Separação/Compra" também — às vezes a informação
                        // de que a Samsung não tem o item chega ANTES de
                        // registrar o pedido de compra, não só depois
                        // (antes, só dava pra marcar depois de já ter
                        // registrado um nº de pedido de compra).
                        ["Aguardando Separação/Compra", "Peças Compradas - Aguardando Chegada"].includes(orcamento.status) &&
                        !i.liberado &&
                        !i.indisponivel && (
                        <button
                          onClick={() => abrirIndisponivel(i)}
                          title="Marcar peça indisponível na Samsung"
                          className="text-muted hover:text-danger"
                        >
                          <Ban size={11} />
                        </button>
                      )}
                    </span>
                    <p className="text-muted text-xs truncate">{i.descricao_resumida}</p>
                    {i.indisponivel && (
                      <p className="text-[10px] font-mono mt-1" style={{ color: "#D6336C" }}>
                        Indisponível{i.indisponivel_motivo ? ` — ${i.indisponivel_motivo}` : ""}
                      </p>
                    )}
                  </td>
                  <td className="px-3 py-2.5 text-center">{i.qtd}</td>
                  <td className="px-3 py-2.5">
                    {i.indisponivel ? (
                      editandoDeliveryId === i.id ? (
                        <div className="flex items-center gap-1">
                          <input
                            className="field-input py-1.5 text-xs w-full"
                            placeholder="nº delivery"
                            value={deliveries[i.id] || ""}
                            onChange={(e) => setDeliveries((atual) => ({ ...atual, [i.id]: e.target.value }))}
                            onFocus={(e) => abrirSugestaoPrincipal(i, e)}
                            onBlur={() => fecharPopoverDelivery(`item-${i.id}`)}
                            autoFocus
                          />
                          <button
                            onClick={() => buscarDeliveryItem(i)}
                            disabled={buscandoItem[i.id] || !deliveries[i.id]}
                            className="w-7 h-7 flex items-center justify-center rounded-lg text-muted hover:text-ink hover:bg-canvas shrink-0"
                          >
                            {buscandoItem[i.id] ? <RefreshCw size={13} className="animate-spin" /> : <Search size={13} />}
                          </button>
                          <button
                            onClick={() => { setEditandoDeliveryId(null); setErroItem((e) => ({ ...e, [i.id]: "" })); }}
                            title="Cancelar"
                            className="text-muted hover:text-ink shrink-0"
                          >
                            <XCircle size={14} />
                          </button>
                        </div>
                      ) : (
                        <div className="space-y-1">
                          <span className="text-[10.5px] font-mono font-semibold px-1.5 py-0.5 rounded inline-block" style={{ background: "rgba(214,51,108,0.14)", color: "#D6336C" }}>
                            Indisponível na Samsung
                          </span>
                          {podeInformarDelivery && (
                            <button
                              onClick={() => { setDeliveries((atual) => ({ ...atual, [i.id]: "" })); setErroItem((e) => ({ ...e, [i.id]: "" })); setEditandoDeliveryId(i.id); }}
                              className="text-[10.5px] font-mono font-semibold px-2 py-1 rounded-md hover:opacity-80 flex items-center gap-1"
                              style={{ background: "rgba(63,167,150,0.14)", color: "#2C7C6E" }}
                            >
                              <RefreshCw size={11} />
                              Peça chegou
                            </button>
                          )}
                        </div>
                      )
                    ) : i.liberado ? (
                      editandoDeliveryId === i.id ? (
                        <div className="flex items-center gap-1">
                          <input
                            className="field-input py-1.5 text-xs w-full"
                            placeholder="nº delivery"
                            value={deliveries[i.id] ?? ""}
                            onChange={(e) => setDeliveries((atual) => ({ ...atual, [i.id]: e.target.value }))}
                            onFocus={(e) => abrirSugestaoPrincipal(i, e)}
                            onBlur={() => fecharPopoverDelivery(`item-${i.id}`)}
                            autoFocus
                          />
                          <button
                            onClick={() => buscarDeliveryItem(i)}
                            disabled={buscandoItem[i.id] || !deliveries[i.id]}
                            className="w-7 h-7 flex items-center justify-center rounded-lg text-muted hover:text-ink hover:bg-canvas shrink-0"
                          >
                            {buscandoItem[i.id] ? <RefreshCw size={13} className="animate-spin" /> : <Search size={13} />}
                          </button>
                          <button
                            onClick={() => { setEditandoDeliveryId(null); setErroItem((e) => ({ ...e, [i.id]: "" })); }}
                            title="Cancelar"
                            className="text-muted hover:text-ink shrink-0"
                          >
                            <XCircle size={14} />
                          </button>
                        </div>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 font-mono text-xs">
                          {i.no_entrega}
                          {podeInformarDelivery && (
                            <button
                              onClick={() => { setDeliveries((atual) => ({ ...atual, [i.id]: i.no_entrega || "" })); setErroItem((e) => ({ ...e, [i.id]: "" })); setEditandoDeliveryId(i.id); }}
                              title="Alterar Delivery"
                              className="text-muted hover:text-ink"
                            >
                              <Pencil size={11} />
                            </button>
                          )}
                        </span>
                      )
                    ) : !podeInformarDelivery ? (
                      <span className="text-xs text-muted">—</span>
                    ) : i.qtd > 1 && !escolhaDivisao[i.id] ? (
                      <div className="space-y-1.5">
                        <p className="text-[10px] text-muted leading-snug">{i.qtd} unidades — mesma delivery pra todas?</p>
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <button
                            onClick={() => escolherMesmaDelivery(i)}
                            className="text-[10.5px] font-mono font-semibold px-2 py-1 rounded-md hover:opacity-80"
                            style={{ background: "rgba(63,167,150,0.14)", color: "#2C7C6E" }}
                          >
                            Sim, mesma
                          </button>
                          <button
                            onClick={() => iniciarDivisaoDelivery(i)}
                            className="text-[10.5px] font-mono font-semibold px-2 py-1 rounded-md hover:opacity-80"
                            style={{ background: "rgba(122,79,176,0.12)", color: "#7A4FB0" }}
                          >
                            Deliveries diferentes
                          </button>
                        </div>
                      </div>
                    ) : i.qtd > 1 && escolhaDivisao[i.id] === "diferentes" ? (
                      <div className="space-y-1.5">
                        {(linhasDivisao[i.id] || []).map((l, idx) => (
                          <div key={idx}>
                            <div className="flex items-center gap-1">
                              <input
                                type="number"
                                min={1}
                                className="field-input py-1 px-1 text-[11px] font-mono w-10 text-center shrink-0"
                                value={l.qtd}
                                onChange={(e) => mudarLinhaDivisao(i.id, idx, "qtd", Number(e.target.value))}
                              />
                              <input
                                className="field-input py-1 px-1.5 text-[11px] w-full"
                                placeholder="nº delivery"
                                value={l.delivery}
                                onChange={(e) => mudarLinhaDivisao(i.id, idx, "delivery", e.target.value)}
                                onFocus={(e) => abrirSugestaoDivisao(i, idx, e)}
                                onBlur={() => fecharPopoverDelivery(`div-${i.id}-${idx}`)}
                              />
                              {l.validado ? (
                                <Check size={13} className="shrink-0" style={{ color: "#2C7C6E" }} />
                              ) : (
                                <button
                                  onClick={() => buscarLinhaDivisao(i, idx)}
                                  disabled={l.buscando || !l.delivery}
                                  className="w-6 h-6 flex items-center justify-center rounded-md text-muted hover:text-ink hover:bg-canvas shrink-0"
                                >
                                  {l.buscando ? <RefreshCw size={12} className="animate-spin" /> : <Search size={12} />}
                                </button>
                              )}
                              {podeTrocarPeca && (
                                <button
                                  onClick={() => abrirTrocaPeca(i, idx)}
                                  title="Chegou com Part Number diferente do pedido"
                                  className="text-muted hover:text-ink shrink-0"
                                >
                                  <Pencil size={11} />
                                </button>
                              )}
                              {(linhasDivisao[i.id] || []).length > 1 && (
                                <button onClick={() => removerLinhaDivisao(i.id, idx)} className="text-muted hover:text-danger shrink-0">
                                  <Trash2 size={12} />
                                </button>
                              )}
                            </div>
                            {l.codigo && l.codigo !== i.codigo && (
                              <p className="text-[9.5px] font-mono pl-11" style={{ color: "#7A4FB0" }}>
                                PN recebido: {l.codigo}
                              </p>
                            )}
                          </div>
                        ))}
                        {(linhasDivisao[i.id] || []).map((l, idx) => l.erro && (
                          <p key={`erro-${idx}`} className="text-[9.5px] text-danger leading-snug">{l.erro}</p>
                        ))}
                        <div className="flex items-center justify-between gap-1">
                          <button onClick={() => adicionarLinhaDivisao(i.id)} className="text-[10px] text-muted hover:text-ink flex items-center gap-1">
                            <Plus size={11} />
                            Outra delivery
                          </button>
                          <span
                            className="text-[10px] font-mono font-semibold"
                            style={{ color: totalLinhasDivisao(i.id) === i.qtd ? "#2C7C6E" : "var(--danger)" }}
                          >
                            {totalLinhasDivisao(i.id)}/{i.qtd}
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            className="text-[10.5px] font-mono font-semibold px-2 py-1 rounded-md hover:opacity-80 disabled:opacity-40"
                            style={{ background: "rgba(63,167,150,0.14)", color: "#2C7C6E" }}
                            disabled={
                              processandoDivisao[i.id] ||
                              totalLinhasDivisao(i.id) !== i.qtd ||
                              (linhasDivisao[i.id] || []).some((l) => !l.validado)
                            }
                            onClick={() => confirmarDivisaoDelivery(i)}
                          >
                            Confirmar divisão
                          </button>
                          <button onClick={() => cancelarDivisaoDelivery(i.id)} className="text-[10.5px] text-muted hover:text-ink">
                            Cancelar
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex items-center gap-1">
                        <input
                          className="field-input py-1.5 text-xs w-full"
                          placeholder="nº delivery"
                          value={deliveries[i.id] || ""}
                          onChange={(e) => setDeliveries((atual) => ({ ...atual, [i.id]: e.target.value }))}
                          onFocus={(e) => abrirSugestaoPrincipal(i, e)}
                          onBlur={() => fecharPopoverDelivery(`item-${i.id}`)}
                        />
                        <button
                          onClick={() => buscarDeliveryItem(i)}
                          disabled={buscandoItem[i.id] || !deliveries[i.id]}
                          className="w-7 h-7 flex items-center justify-center rounded-lg text-muted hover:text-ink hover:bg-canvas shrink-0"
                        >
                          {buscandoItem[i.id] ? <RefreshCw size={13} className="animate-spin" /> : <Search size={13} />}
                        </button>
                      </div>
                    )}
                    {erroItem[i.id] && (
                      <p className="text-[10px] text-danger mt-1 leading-snug">{erroItem[i.id]}</p>
                    )}
                  </td>
                  {mostraCusto && (
                    <td className="px-3 py-2.5 text-right font-mono text-xs">
                      <p>{fmtBRL(i.custo_real)} un.</p>
                      <p className="font-semibold">{fmtBRL(custoTotalItem)}</p>
                    </td>
                  )}
                  <td className="px-3 py-2.5 text-right font-mono font-semibold text-sm" style={{ color: "#2C7C6E" }}>{fmtBRL(i.venda_total)}</td>
                  {mostraCusto && (
                    <td className="px-3 py-2.5 text-right font-mono text-sm">
                      {Number(i.desconto_item || 0) > 0 ? (
                        <>
                          <p className="font-semibold">{fmtBRL(Number(i.venda_total || 0) - Number(i.desconto_item || 0))}</p>
                          <p className="text-[10px] text-danger">- {fmtBRL(i.desconto_item)}</p>
                        </>
                      ) : (
                        <p className="font-semibold">{fmtBRL(i.venda_total)}</p>
                      )}
                    </td>
                  )}
                  <td className="px-3 py-2.5 text-center">
                    {i.indisponivel ? (
                      <Ban size={16} style={{ color: "#D6336C" }} className="inline" />
                    ) : i.liberado ? (
                      <Check size={16} style={{ color: "#2C7C6E" }} className="inline" />
                    ) : (
                      <AlertTriangle size={16} className="text-muted inline" />
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr className="border-t-2 border-line bg-canvas font-semibold">
              <td className="px-3 py-2.5" colSpan={3}>Total</td>
              {mostraCusto && (
                <td className="px-3 py-2.5 text-right font-mono text-xs">{fmtBRL(itens.reduce((s, i) => s + Number(i.custo_real || 0) * i.qtd, 0))}</td>
              )}
              <td className="px-3 py-2.5 text-right font-mono text-sm" style={{ color: "#2C7C6E" }}>{fmtBRL(itens.reduce((s, i) => s + Number(i.venda_total || 0), 0))}</td>
              {mostraCusto && (
                <td className="px-3 py-2.5 text-right font-mono text-sm">
                  {fmtBRL(itens.reduce((s, i) => s + Number(i.venda_total || 0) - Number(i.desconto_item || 0), 0))}
                </td>
              )}
              <td></td>
            </tr>
          </tfoot>
        </table>
      </div>

      {podeInformarDelivery && !todosLiberados && (
        <div className="flex items-center justify-between flex-wrap gap-3 -mt-2 mb-4">
          <p className="text-xs text-muted">
            Assim que todas as peças tiverem Delivery confirmada, o pedido avança sozinho pro Faturamento.
          </p>
          {itens.some((i) => i.liberado) && (
            <button className="btn-secondary text-xs py-2" onClick={() => setConfirmarParcial(true)}>
              Liberar Parcialmente
            </button>
          )}
        </div>
      )}

      {podeInformarDelivery && todosLiberados && (
        <div className="flex items-center justify-between flex-wrap gap-3 -mt-2 mb-4 px-4 py-3 rounded-lg" style={{ background: "var(--accent-soft)" }}>
          <p className="text-xs" style={{ color: "var(--accent)" }}>
            Todas as peças já têm Delivery confirmada — falta só confirmar o avanço pro Faturamento.
          </p>
          <button
            className="btn-primary text-xs py-2"
            onClick={() => setConfirmarAvanco({ de: orcamento.status, para: "Em Estoque - Aguardando Faturamento" })}
          >
            Confirmar avanço
          </button>
        </div>
      )}

      {orcamento.status === "Em Estoque - Aguardando Faturamento" && (() => {
        const totalPago = pagamentos.reduce((s, p) => s + Number(p.valor), 0) + Number(orcamento?.valor_herdado_pai || 0);
        const faltando = Number(orcamento.valor_total) - totalPago;
        return (
          <div className="card p-5 mb-4">
            <div className="flex items-center justify-between flex-wrap gap-3">
              <div>
                <p className="font-display font-semibold text-sm flex items-center gap-2 mb-1">
                  <Receipt size={16} style={{ color: "var(--accent)" }} />
                  Faturamento
                </p>
                <p className="text-xs text-muted">
                  Total pago: <b className="font-mono text-ink">{fmtBRL(totalPago)}</b>
                  {orcamento.pedido_pai_id && Number(orcamento.valor_herdado_pai) > 0 && (
                    <span> (inclui {fmtBRL(orcamento.valor_herdado_pai)} já pago no pedido #{pedidoPai?.numero_unidade ?? orcamento.pedido_pai_id})</span>
                  )}
                  {" · "}
                  {faltando > 0.004 ? (
                    <span className="font-semibold text-danger">Faltam {fmtBRL(faltando)}</span>
                  ) : (
                    <span className="font-semibold" style={{ color: "#2C7C6E" }}>Valor completo ✓</span>
                  )}
                </p>
              </div>
              {!somenteLeitura && (
                <div className="flex items-center gap-2 flex-wrap justify-end">
                  {faltando > 0.004 && podeLiberarSemPagamento && (
                    <button
                      className="btn-secondary"
                      style={{ borderColor: "var(--danger)", color: "var(--danger)" }}
                      onClick={() => setModalSemPagamentoAberto(true)}
                      disabled={processandoSemPagamento}
                    >
                      <AlertTriangle size={15} />
                      Liberar sem pagamento
                    </button>
                  )}
                  <button className="btn-primary" onClick={faltando <= 0.004 ? confirmarFaturamentoJaPago : () => setPagamentoModalAberto(true)} disabled={processandoPagamento}>
                    {faltando <= 0.004 ? (
                      <>
                        <Check size={15} />
                        {processandoPagamento ? "Confirmando..." : "Confirmar Faturamento (já pago)"}
                      </>
                    ) : (
                      <>
                        <Plus size={15} />
                        Inserir Pagamento
                      </>
                    )}
                  </button>
                </div>
              )}
            </div>
          </div>
        );
      })()}

      <Modal
        open={modalSemPagamentoAberto}
        onClose={() => { setModalSemPagamentoAberto(false); setMotivoSemPagamento(""); }}
        title="Liberar sem pagamento total"
        tamanho="md"
      >
        <div className="space-y-4">
          <div className="flex items-start gap-2 p-3 rounded-lg" style={{ background: "var(--danger-soft, #FDECEC)" }}>
            <AlertTriangle size={16} className="text-danger shrink-0 mt-0.5" />
            <p className="text-xs text-ink">
              Este pedido será liberado para faturamento mesmo sem o pagamento total confirmado. Essa ação fica registrada na linha do tempo com seu login e o motivo informado abaixo.
            </p>
          </div>
          <div>
            <label className="text-xs font-semibold text-muted block mb-1.5">Justificativa (obrigatória)</label>
            <textarea
              className="input"
              rows={3}
              value={motivoSemPagamento}
              onChange={(e) => setMotivoSemPagamento(e.target.value)}
              placeholder="Explique o motivo da liberação sem pagamento total..."
            />
          </div>
          <div className="flex justify-end gap-2">
            <button className="btn-secondary" onClick={() => { setModalSemPagamentoAberto(false); setMotivoSemPagamento(""); }}>
              Cancelar
            </button>
            <button
              className="btn-primary"
              onClick={liberarSemPagamento}
              disabled={processandoSemPagamento || !motivoSemPagamento.trim()}
            >
              <Check size={15} />
              {processandoSemPagamento ? "Liberando..." : "Confirmar liberação"}
            </button>
          </div>
        </div>
      </Modal>

      <Modal
        open={pagamentoModalAberto}
        onClose={() => setPagamentoModalAberto(false)}
        title="Registrar pagamento"
        tamanho="lg"
      >
        {faltandoGeral <= 0.004 ? (
          <div className="text-center py-4">
            <Check size={32} className="mx-auto mb-3" style={{ color: "#2C7C6E" }} />
            <p className="font-display font-semibold mb-1">Pagamento completo!</p>
            <p className="text-sm text-muted mb-5">O valor do pedido já está totalmente pago.</p>
            <button className="btn-primary" onClick={() => setPagamentoModalAberto(false)}>Fechar</button>
          </div>
        ) : (() => {
          const totalPago = pagamentos.reduce((s, p) => s + Number(p.valor), 0) + Number(orcamento?.valor_herdado_pai || 0);
          const faltando = Number(orcamento.valor_total) - totalPago;
          return (
            <>
              <p className="text-xs text-muted mb-4">
                Valor do pedido: <b className="text-ink">{fmtBRL(orcamento.valor_total)}</b>. Pode registrar quantas formas de pagamento precisar (ex: parte PIX, parte cartão).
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
                                {(p.anexo_url || (anexosPagamentos[p.id] || []).length > 0) && (
                                  <button onClick={() => setAnexosPagamentoAberto(p)} className="text-muted hover:text-ink inline-flex items-center gap-0.5" title="Ver comprovantes">
                                    <Paperclip size={13} />
                                    <span className="text-[10px] font-mono">
                                      {(p.anexo_url ? 1 : 0) + (anexosPagamentos[p.id] || []).length}
                                    </span>
                                  </button>
                                )}
                                {!pagamentoTravado(orcamento, perfil) && (<button onClick={() => excluirPagamento(p.id)} className="text-muted hover:text-danger" title="Excluir">
                                  <Trash2 size={13} />
                                </button>)}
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
                <span className="text-xs text-muted">Total pago: <b className="font-mono text-ink">{fmtBRL(totalPago)}</b></span>
                {faltando > 0.004 ? (
                  <span className="text-xs font-semibold text-danger">Faltam {fmtBRL(faltando)}</span>
                ) : (
                  <span className="text-xs font-semibold" style={{ color: "#2C7C6E" }}>Valor completo ✓</span>
                )}
              </div>

              {faltando > 0.004 && (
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
                      <input type="number" step="0.01" max={faltando > 0 ? faltando.toFixed(2) : undefined} className="field-input" value={valorPagamento} onChange={(e) => setValorPagamento(e.target.value)} />
                    </div>
                    <div>
                      <label className="field-label">Comprovante(s) *</label>
                      <label className={`flex items-center gap-2 border rounded-[10px] px-3.5 py-2.5 cursor-pointer text-sm truncate ${arquivosAnexo.length > 0 ? "border-line text-muted hover:border-brand-400" : "border-danger text-danger"}`}>
                        <Paperclip size={14} className="shrink-0" />
                        <span className="truncate">
                          {arquivosAnexo.length === 0
                            ? "Escolher (obrigatório)"
                            : arquivosAnexo.length === 1
                            ? arquivosAnexo[0].name
                            : `${arquivosAnexo.length} arquivos selecionados`}
                        </span>
                        <input type="file" multiple className="hidden" onChange={(e) => setArquivosAnexo(Array.from(e.target.files || []))} />
                      </label>
                      <p className="text-[11px] text-muted mt-1">Pode escolher mais de um arquivo (ex: 2 fotos do mesmo comprovante).</p>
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
                    disabled={processandoPagamento || !valorPagamento || arquivosAnexo.length === 0}
                    onClick={adicionarPagamentoModal}
                  >
                    <Plus size={15} />
                    {processandoPagamento ? "Salvando..." : "Adicionar pagamento"}
                  </button>
                </>
              )}

              {erro && <div className="mt-4 rounded-lg bg-danger-soft text-danger text-sm px-3 py-2">{erro}</div>}
            </>
          );
        })()}
      </Modal>

      <Modal
        open={!!anexosPagamentoAberto}
        onClose={() => setAnexosPagamentoAberto(null)}
        title="Comprovantes do pagamento"
      >
        {anexosPagamentoAberto && (() => {
          const p = pagamentos.find((x) => x.id === anexosPagamentoAberto.id) || anexosPagamentoAberto;
          const extras = anexosPagamentos[p.id] || [];
          const lista = [
            ...(p.anexo_url ? [{ id: "legacy", anexo_url: p.anexo_url, legado: true }] : []),
            ...extras
          ];
          return (
            <>
              <p className="text-xs text-muted mb-3">
                {p.forma_pagamento} — {fmtBRL(p.valor)}
              </p>
              {lista.length === 0 ? (
                <p className="text-sm text-muted mb-4">Nenhum comprovante anexado ainda.</p>
              ) : (
                <div className="space-y-1.5 mb-4">
                  {lista.map((a, idx) => (
                    <div key={a.id} className="flex items-center justify-between gap-2 border border-line rounded-lg px-3 py-2">
                      <button onClick={() => verComprovante(a.anexo_url)} className="flex items-center gap-2 text-sm hover:underline">
                        <ExternalLink size={13} />
                        Comprovante {idx + 1}
                      </button>
                      {!somenteLeitura && !a.legado && (
                        <button onClick={() => excluirAnexoExtra(a)} disabled={enviandoAnexoExtra} className="text-muted hover:text-danger" title="Remover comprovante">
                          <Trash2 size={13} />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
              {!somenteLeitura && (
                <label className="flex items-center justify-center gap-2 border border-dashed border-line rounded-lg px-3.5 py-2.5 cursor-pointer text-sm text-muted hover:border-brand-400">
                  <Plus size={14} />
                  {enviandoAnexoExtra ? "Enviando..." : "Adicionar mais comprovante(s)"}
                  <input
                    type="file"
                    multiple
                    className="hidden"
                    disabled={enviandoAnexoExtra}
                    onChange={(e) => { adicionarAnexoExtra(p.id, e.target.files); e.target.value = ""; }}
                  />
                </label>
              )}
            </>
          );
        })()}
      </Modal>

      {orcamento.status === "Faturamento Efetuado" && !somenteLeitura && (
        <div className="card p-5 mb-4 flex items-center justify-between">
          <div>
            <p className="font-display font-semibold text-sm">Separar peças</p>
            <p className="text-xs text-muted mt-0.5">Confirme quando o estoquista separar fisicamente as peças.</p>
          </div>
          <button className="btn-primary" disabled={processando} onClick={confirmarSeparacao}>
            <PackageCheck size={15} />
            Confirmar separação
          </button>
        </div>
      )}

      {STATUS_ELEGIVEIS_NF.includes(orcamento.status) && (() => {
        const statusNF = statusNotaFiscal(orcamento);
        const resumo = RESUMO_STATUS_NF[statusNF];
        const obrigaNF = orcamento.unidades?.obriga_nota_fiscal !== false;
        return (
          <div className="card p-5 mb-4">
            <div className="flex items-center justify-between flex-wrap gap-3 mb-1">
              <p className="font-display font-semibold text-sm flex items-center gap-2">
                <FileCheck2 size={16} style={{ color: "var(--accent)" }} />
                Nota Fiscal
                {!obrigaNF && <span className="text-[10px] font-mono font-normal text-muted">(opcional nesta unidade)</span>}
              </p>
              <span className="text-[10.5px] font-mono font-bold px-2.5 py-1 rounded-full" style={{ background: resumo.bg, color: resumo.fg }}>
                {resumo.texto}
              </span>
            </div>

            <div
              className="mb-3 text-xs px-3 py-2 rounded-lg"
              style={{
                background: orcamento.os_interna ? "rgba(63,167,150,0.10)" : "rgba(232,163,61,0.12)",
                color: orcamento.os_interna ? "#2C7C6E" : "#C2801F"
              }}
            >
              {orcamento.os_interna
                ? <>OS Interna pro chamado da Nota Fiscal: <span className="font-mono font-bold">{orcamento.os_interna}</span></>
                : "Nenhuma OS Interna registrada ainda — informe no topo do pedido antes de abrir o chamado da Nota Fiscal."}
            </div>

            {statusNF === "emitida" ? (
              <div className="flex items-center justify-between flex-wrap gap-2 mt-2">
                <p className="text-xs text-muted">
                  Nº <span className="font-mono font-semibold text-ink">{orcamento.nota_fiscal_numero}</span>
                  {orcamento.nota_fiscal_emitida_em && <> — emitida em {new Date(orcamento.nota_fiscal_emitida_em).toLocaleString("pt-BR")}</>}
                </p>
                {!somenteLeitura && !editandoNF && (
                  <button
                    className="text-xs text-muted hover:text-ink flex items-center gap-1"
                    onClick={() => { setNumeroNF(orcamento.nota_fiscal_numero || ""); setEditandoNF(true); }}
                  >
                    <Pencil size={12} />
                    Corrigir número
                  </button>
                )}
              </div>
            ) : (
              <>
                {statusNF === "marcada_depois" && (
                  <p className="text-xs mt-1 mb-3 flex items-center gap-1.5" style={{ color: "#C2801F" }}>
                    <Clock size={13} />
                    Marcado pra emitir depois{orcamento.nota_fiscal_observacao ? ` — ${orcamento.nota_fiscal_observacao}` : ""}. Registre o número assim que a NF sair.
                  </p>
                )}
                {!somenteLeitura && (
                  <>
                    <div className="flex items-center gap-2 mt-2 max-w-md">
                      <input
                        className="field-input font-mono"
                        placeholder="Nº da Nota Fiscal"
                        value={numeroNF}
                        onChange={(e) => setNumeroNF(e.target.value.replace(/[^0-9-]/g, "").slice(0, 20))}
                      />
                      <button className="btn-primary shrink-0" disabled={processandoNF || !numeroNF.trim()} onClick={registrarNotaFiscal}>
                        <Check size={15} />
                        Registrar
                      </button>
                    </div>
                    {ehClienteJm3(orcamento.clientes?.cnpj) && outrosPedidosJm3.length > 0 && (
                      <div className="mt-3 border border-line rounded-lg p-3 max-w-md">
                        <p className="text-xs font-semibold mb-2">Aplicar essa mesma NF também a outros pedidos da JM3 pendentes:</p>
                        <div className="space-y-1.5 max-h-36 overflow-auto">
                          {outrosPedidosJm3.map((o) => (
                            <label key={o.id} className="flex items-center gap-2 text-xs cursor-pointer">
                              <input
                                type="checkbox"
                                checked={selecionadosOutrosNF.includes(o.id)}
                                onChange={() =>
                                  setSelecionadosOutrosNF((atual) =>
                                    atual.includes(o.id) ? atual.filter((x) => x !== o.id) : [...atual, o.id]
                                  )
                                }
                              />
                              <span className="font-mono font-semibold">#{o.numero_unidade}</span>
                              <span className="text-muted">{fmtBRL(o.valor_total)} — {o.status}</span>
                            </label>
                          ))}
                        </div>
                      </div>
                    )}
                    {statusNF === "pendente" && (
                      <button className="text-xs text-muted hover:text-ink mt-2 flex items-center gap-1.5" disabled={processandoNF} onClick={() => { setMotivoDepois(""); setMarcandoDepoisModal(true); }}>
                        <Clock size={13} />
                        Ainda não saiu — marcar pra emitir depois
                      </button>
                    )}
                    {editandoNF && (
                      <button className="text-xs text-muted hover:text-ink mt-2 ml-3" onClick={() => { setEditandoNF(false); setNumeroNF(""); }}>
                        Cancelar
                      </button>
                    )}
                  </>
                )}
              </>
            )}
          </div>
        );
      })()}

      {orcamento.status === "Liberado para Retirada/Entrega" && !orcamento.entregue && (
        <div className="card p-5 mb-4">
          <div className="flex items-center justify-between flex-wrap gap-3">
            <div>
              <p className="font-display font-semibold text-sm">Pronto pra entrega</p>
              <p className="text-xs text-muted mt-0.5">
                {entregaBloqueadaPorPagamento
                  ? "Ainda falta pagamento — quite antes de confirmar a entrega."
                  : entregaAutorizadaSemPagamento
                  ? `Liberado sem pagamento total (faltam ${fmtBRL(faltandoGeral)}) — pode gerar o romaneio e confirmar a entrega.`
                  : "Gere o romaneio e confirme a entrega ao cliente."}
              </p>
            </div>
            {!somenteLeitura && (
              <div className="flex gap-2">
                {aindaSemPagamento && (
                  <button className="btn-secondary" onClick={() => setPagamentoModalAberto(true)}>
                    <Receipt size={15} />
                    Registrar pagamento
                  </button>
                )}
                <button className="btn-primary" disabled={entregaBloqueadaPorPagamento} onClick={abrirRomaneio} title={entregaBloqueadaPorPagamento ? "Quite o pagamento antes de liberar a entrega" : ""}>
                  <Send size={15} />
                  Confirmar Entrega
                </button>
              </div>
            )}
            {somenteLeitura && (
              <div className="flex gap-2">
                <button className="btn-secondary" onClick={() => window.open(`/estoque/romaneio?ids=${id}`, "_blank")}>
                  <Printer size={15} />
                  Ver / Imprimir Romaneio
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {erro && <div className="rounded-lg bg-danger-soft text-danger text-sm px-3 py-2 mb-4">{erro}</div>}

      <LinhaDoTempo orcamento={orcamento} itens={itens} pagamentos={pagamentos} numeroPedidoPai={pedidoPai?.numero_unidade} ajustes={ajustesPedido} alteracoesEntrega={alteracoesEntrega} />

      <Modal
        open={!!confirmarAvanco}
        onClose={() => setConfirmarAvanco(null)}
        title="Todas as peças foram liberadas"
        footer={
          <>
            <button className="btn-secondary" onClick={() => setConfirmarAvanco(null)}>Ainda não</button>
            <button className="btn-primary" disabled={processando} onClick={confirmarAvancoStatus}>Confirmar avanço</button>
          </>
        }
      >
        {confirmarAvanco && (
          <>
            <div className="flex items-center gap-2.5 flex-wrap mb-4">
              <span
                className="text-xs font-mono font-bold px-3 py-1.5 rounded-full"
                style={{ background: (CORES_STATUS[confirmarAvanco.de] || {}).bg, color: (CORES_STATUS[confirmarAvanco.de] || {}).fg }}
              >
                {confirmarAvanco.de}
              </span>
              <ArrowRight size={16} className="text-muted shrink-0" />
              <span
                className="text-xs font-mono font-bold px-3 py-1.5 rounded-full"
                style={{ background: (CORES_STATUS[confirmarAvanco.para] || {}).bg, color: (CORES_STATUS[confirmarAvanco.para] || {}).fg }}
              >
                {confirmarAvanco.para}
              </span>
            </div>
            <p className="text-sm text-muted">
              Todas as peças do pedido #{orcamento.numero_unidade} já têm Delivery confirmada. Confirma o avanço pra próxima etapa?
            </p>
          </>
        )}
      </Modal>

      {/* ---------- Alterar a data da entrega/retirada ---------- */}
      <Modal open={modalDataEntrega} onClose={() => !salvandoDataEntrega && setModalDataEntrega(false)} title="Alterar data da entrega">
        {modalDataEntrega && orcamento?.entregue_em && (() => {
          const semanaAtual = rotuloSemana(new Date(orcamento.entregue_em));
          const novaSemana = novaDataEntrega ? rotuloSemana(new Date(novaDataEntrega + "T12:00:00")) : null;
          const mudaSemana = novaSemana && novaSemana !== semanaAtual;
          const pagoFabricante = itens.some((i) => i.custo_pago_fabricante);
          return (
            <div className="space-y-3">
              <p className="text-sm">
                Hoje: <b>{new Date(orcamento.entregue_em).toLocaleDateString("pt-BR")}</b> <span className="font-mono text-xs text-muted">({semanaAtual})</span>
              </p>
              {pagoFabricante ? (
                <p className="text-sm rounded-lg px-3 py-2 bg-danger-soft text-danger">
                  Este pedido já foi pago ao fabricante — a data da entrega não pode mais ser alterada.
                </p>
              ) : (
                <>
                  <div>
                    <label className="field-label">Nova data da entrega/retirada *</label>
                    <input type="date" className="field-input w-auto" max={isoDiaLocal(new Date())} value={novaDataEntrega} onChange={(e) => setNovaDataEntrega(e.target.value)} />
                  </div>
                  {mudaSemana && (
                    <p className="text-xs rounded-lg px-3 py-2" style={{ background: "rgba(232,163,61,0.16)", color: "#B5771C" }}>
                      O pedido sai da semana <b>{semanaAtual}</b> e vai para a <b>{novaSemana}</b>: os valores das duas semanas (Resumo, Comissões, Fabricante) são recalculados
                      {orcamento.validacao_gerente ? " e a validação do gerente volta para pendente" : ""}.
                    </p>
                  )}
                  <div>
                    <label className="field-label">Justificativa *</label>
                    <textarea className="field-input" rows={3} value={justificativaEntrega} onChange={(e) => setJustificativaEntrega(e.target.value)} placeholder="Ex.: cliente retirou no sábado, mas a baixa foi dada na segunda" />
                  </div>
                </>
              )}
              {erroDataEntrega && <p className="text-sm text-danger">{erroDataEntrega}</p>}
              <div className="flex justify-end gap-2">
                <button className="btn-secondary" onClick={() => setModalDataEntrega(false)} disabled={salvandoDataEntrega}>Cancelar</button>
                {!pagoFabricante && (
                  <button className="btn-primary" onClick={salvarDataEntrega} disabled={salvandoDataEntrega}>
                    <Save size={14} /> {salvandoDataEntrega ? "Salvando..." : "Salvar nova data"}
                  </button>
                )}
              </div>
            </div>
          );
        })()}
      </Modal>

      {/* ---------- Ajustar peça (quantidade / trocar PN / remover) ---------- */}
      <Modal
        open={!!editandoItem}
        onClose={() => !salvandoAjuste && setEditandoItem(null)}
        title="Ajustar peça do pedido"
      >
        {editandoItem && (() => {
          const it = editandoItem;
          const qAtual = Number(it.qtd || 0);
          const vendaUnit = Number(it.venda_unitario ?? (qAtual > 0 ? Number(it.venda_total || 0) / qAtual : 0));
          const descAtual = Number(it.desconto_item || 0);
          const liquidoAtual = Number(it.venda_total || 0) - descAtual;
          const q = Math.max(0, parseInt(novaQtd, 10) || 0);
          const liquidoNovo = q > 0 ? vendaUnit * q - (qAtual > 0 ? descAtual * q / qAtual : 0) : 0;
          const totalAtual = Number(orcamento.valor_total || 0);
          const totalComQtd = totalAtual - liquidoAtual + liquidoNovo;
          const totalSemPeca = totalAtual - liquidoAtual;
          const qtdMudou = q >= 1 && q !== qAtual;
          const excessoQtd = qtdMudou ? totalPagoGeral - totalComQtd : 0;
          const excessoRemocao = totalPagoGeral - totalSemPeca;
          const ultimaPeca = itens.length <= 1;
          return (
            <div className="space-y-4">
              <div className="rounded-lg border border-line p-3 text-sm">
                <p className="font-mono text-xs" style={{ color: "var(--accent)" }}>{it.codigo}</p>
                <p className="text-xs text-muted">{it.descricao_resumida}</p>
                <p className="text-xs mt-1">Pedido do vendedor: <b>{qAtual} un.</b> × {fmtBRL(vendaUnit)} = <b>{fmtBRL(liquidoAtual)}</b>{descAtual > 0 ? ` (com desconto de ${fmtBRL(descAtual)})` : ""}</p>
              </div>

              <div>
                <label className="field-label">Nova quantidade</label>
                <div className="flex items-center gap-2">
                  <button type="button" className="btn-secondary px-2.5 py-2" onClick={() => setNovaQtd(String(Math.max(1, q - 1)))}><Minus size={14} /></button>
                  <input type="number" min="1" className="field-input w-24 text-center" value={novaQtd} onChange={(e) => { setNovaQtd(e.target.value); setCienteExcesso(false); }} />
                  <button type="button" className="btn-secondary px-2.5 py-2" onClick={() => setNovaQtd(String(q + 1))}><Plus size={14} /></button>
                  {qtdMudou && (
                    <span className="text-xs text-muted">
                      Peça: <b className="text-ink">{fmtBRL(liquidoNovo)}</b> · Novo total do pedido: <b className="text-ink">{fmtBRL(totalComQtd)}</b> <span className="text-[11px]">(era {fmtBRL(totalAtual)})</span>
                    </span>
                  )}
                </div>
              </div>

              <div>
                <label className="field-label">Motivo (opcional)</label>
                <input className="field-input" value={motivoAjuste} onChange={(e) => setMotivoAjuste(e.target.value)} placeholder="Ex.: Samsung liberou só 2 unidades" />
              </div>

              {((qtdMudou && excessoQtd > 0.004) || (confirmandoRemocao && excessoRemocao > 0.004)) && (
                <label className="flex items-start gap-2 text-sm rounded-lg p-3" style={{ background: "var(--danger-soft)", color: "var(--danger)" }}>
                  <input type="checkbox" className="mt-1" checked={cienteExcesso} onChange={(e) => setCienteExcesso(e.target.checked)} />
                  <span>
                    O cliente já pagou {fmtBRL(totalPagoGeral)} e o novo total fica menor: <b>pagou {fmtBRL(confirmandoRemocao ? excessoRemocao : excessoQtd)} a mais</b>.
                    Estou ciente — a diferença fica registrada na linha do tempo para o Financeiro tratar (estorno ou crédito).
                  </span>
                </label>
              )}

              {erroAjuste && <p className="text-sm text-danger">{erroAjuste}</p>}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <div className="flex gap-2">
                  <button
                    type="button"
                    className="btn-secondary text-xs py-2"
                    disabled={salvandoAjuste}
                    onClick={() => { const item = it; setEditandoItem(null); abrirTrocaPeca(item); }}
                  >
                    <Repeat size={13} /> Trocar Part Number
                  </button>
                  <button
                    type="button"
                    className="btn-secondary text-xs py-2"
                    style={{ color: "var(--danger)", borderColor: confirmandoRemocao ? "var(--danger)" : undefined }}
                    disabled={salvandoAjuste || ultimaPeca || (confirmandoRemocao && excessoRemocao > 0.004 && !cienteExcesso)}
                    title={ultimaPeca ? "O pedido precisa ter pelo menos 1 peça — use Cancelar pedido" : "Remover esta peça do pedido"}
                    onClick={() => {
                      if (!confirmandoRemocao) { setConfirmandoRemocao(true); setCienteExcesso(false); return; }
                      executarAjuste({ p_acao: "remover", p_item_id: it.id }, () => setEditandoItem(null));
                    }}
                  >
                    <Trash2 size={13} /> {confirmandoRemocao ? `Confirmar remoção (novo total ${fmtBRL(totalSemPeca)})` : "Remover peça"}
                  </button>
                </div>
                <button
                  type="button"
                  className="btn-primary"
                  disabled={salvandoAjuste || !qtdMudou || (excessoQtd > 0.004 && !cienteExcesso)}
                  onClick={() => executarAjuste({ p_acao: "qtd", p_item_id: it.id, p_qtd: q }, () => setEditandoItem(null))}
                >
                  <Save size={14} /> {salvandoAjuste ? "Salvando..." : "Salvar quantidade"}
                </button>
              </div>
            </div>
          );
        })()}
      </Modal>

      {/* ---------- Incluir peça no pedido ---------- */}
      <Modal
        open={incluindoPeca}
        onClose={() => !salvandoAjuste && setIncluindoPeca(false)}
        title="Incluir peça no pedido"
      >
        {incluindoPeca && (() => {
          const q = Math.max(0, parseInt(qtdInclusao, 10) || 0);
          const venda = pecaInclusao ? calcularPreco(Number(pecaInclusao.valor_unitario), Number(orcamento.margem || 0), Number(orcamento.imposto_total || 0)).venda : null;
          const vendaUnit = venda !== null && venda !== undefined ? Math.round(venda * 100) / 100 : null;
          const totalNovo = Number(orcamento.valor_total || 0) + (vendaUnit || 0) * q;
          return (
            <div className="space-y-3">
              {!pecaInclusao ? (
                <>
                  <div className="relative">
                    <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted pointer-events-none" />
                    <input autoFocus className="field-input pl-9" placeholder="Buscar por modelo, código ou descrição..." value={termoInclusao} onChange={(e) => setTermoInclusao(e.target.value)} />
                  </div>
                  <div className="max-h-72 overflow-auto space-y-1.5">
                    {buscandoInclusao ? (
                      <p className="text-sm text-muted px-2 py-3">Buscando...</p>
                    ) : resultadosInclusao.length === 0 ? (
                      <p className="text-sm text-muted px-2 py-3">{termoInclusao.trim() ? "Nenhuma peça encontrada." : "Digite para buscar."}</p>
                    ) : (
                      resultadosInclusao.map((p) => (
                        <button
                          key={p.id}
                          onClick={() => setPecaInclusao(p)}
                          disabled={p.valor_unitario === null || p.valor_unitario === undefined}
                          className="w-full text-left flex items-center justify-between gap-3 px-3 py-2 rounded-lg hover:bg-canvas border border-line disabled:opacity-50"
                        >
                          <span className="min-w-0">
                            <span className="block font-mono text-xs" style={{ color: "var(--accent)" }}>{p.codigo}</span>
                            <span className="block text-xs text-muted truncate">{p.modelo} — {p.descricao_resumida}</span>
                          </span>
                          <span className="text-[11px] font-mono shrink-0">{p.valor_unitario !== null && p.valor_unitario !== undefined ? `custo ${fmtBRL(p.valor_unitario)}` : "sem custo"}</span>
                        </button>
                      ))
                    )}
                  </div>
                </>
              ) : (
                <>
                  <div className="rounded-lg border border-line p-3 text-sm flex items-start justify-between gap-3">
                    <div>
                      <p className="font-mono text-xs" style={{ color: "var(--accent)" }}>{pecaInclusao.codigo}</p>
                      <p className="text-xs text-muted">{pecaInclusao.modelo} — {pecaInclusao.descricao_resumida}</p>
                      <p className="text-xs mt-1">Custo {fmtBRL(pecaInclusao.valor_unitario)} · Venda unitária <b>{fmtBRL(vendaUnit)}</b> <span className="text-muted">(margem/imposto do pedido)</span></p>
                    </div>
                    <button className="text-xs text-muted hover:text-ink shrink-0" onClick={() => setPecaInclusao(null)}>trocar</button>
                  </div>
                  <div className="flex items-end gap-3">
                    <div>
                      <label className="field-label">Quantidade</label>
                      <input type="number" min="1" className="field-input w-24 text-center" value={qtdInclusao} onChange={(e) => setQtdInclusao(e.target.value)} />
                    </div>
                    <p className="text-xs text-muted pb-2.5">Peça: <b className="text-ink">{fmtBRL((vendaUnit || 0) * q)}</b> · Novo total do pedido: <b className="text-ink">{fmtBRL(totalNovo)}</b></p>
                  </div>
                  <div>
                    <label className="field-label">Motivo (opcional)</label>
                    <input className="field-input" value={motivoAjuste} onChange={(e) => setMotivoAjuste(e.target.value)} placeholder="Ex.: cliente pediu mais uma peça" />
                  </div>
                </>
              )}
              {erroAjuste && <p className="text-sm text-danger">{erroAjuste}</p>}
              <div className="flex justify-end gap-2">
                <button className="btn-secondary" onClick={() => setIncluindoPeca(false)} disabled={salvandoAjuste}>Cancelar</button>
                <button
                  className="btn-primary"
                  disabled={salvandoAjuste || !pecaInclusao || q < 1 || vendaUnit === null}
                  onClick={() => executarAjuste({
                    p_acao: "incluir",
                    p_qtd: q,
                    p_peca: {
                      peca_id: pecaInclusao.id,
                      modelo: pecaInclusao.modelo,
                      categoria: pecaInclusao.categoria,
                      codigo: pecaInclusao.codigo,
                      descricao_resumida: pecaInclusao.descricao_resumida,
                      descricao_peca: pecaInclusao.descricao_peca,
                      valor_unitario: pecaInclusao.valor_unitario
                    }
                  }, () => setIncluindoPeca(false))}
                >
                  <Plus size={14} /> {salvandoAjuste ? "Incluindo..." : "Incluir peça"}
                </button>
              </div>
            </div>
          );
        })()}
      </Modal>

      <Modal
        open={!!trocandoPeca}
        onClose={fecharTrocaPeca}
        title="Trocar Part Number"
      >
        {trocandoPeca && (
          <>
            <p className="text-sm text-muted mb-3">
              {(() => {
                const linhaAtual = divisaoIdxTroca !== null ? (linhasDivisao[trocandoPeca.id] || [])[divisaoIdxTroca] : null;
                const codigoAtual = linhaAtual?.codigo || trocandoPeca.codigo;
                const descricaoAtual = linhaAtual?.descricao_resumida || trocandoPeca.descricao_resumida;
                return (
                  <>
                    Peça atual: <span className="font-mono font-medium" style={{ color: "var(--accent)" }}>{codigoAtual}</span> — {descricaoAtual}.{" "}
                    Busque o código que a Samsung realmente enviou/vai enviar (ex: quando manda um substituto do que foi pedido, ou parte da quantidade chegou com outro código).
                  </>
                );
              })()}
            </p>
            <div className="relative mb-3">
              <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted pointer-events-none" />
              <input
                autoFocus
                className="field-input pl-9"
                placeholder="Buscar por modelo, código ou descrição..."
                value={termoTrocaPeca}
                onChange={(e) => setTermoTrocaPeca(e.target.value)}
              />
            </div>
            <div className="max-h-72 overflow-auto space-y-1.5">
              {buscandoTrocaPeca ? (
                <p className="text-sm text-muted px-2 py-3">Buscando...</p>
              ) : resultadosTrocaPeca.length === 0 ? (
                <p className="text-sm text-muted px-2 py-3">{termoTrocaPeca.trim() ? "Nenhuma peça encontrada." : "Digite para buscar."}</p>
              ) : (
                resultadosTrocaPeca.map((p) => {
                  const cor = corCategoria(p.categoria);
                  const Icone = iconeCategoria(p.categoria);
                  return (
                    <button
                      key={p.id}
                      disabled={salvandoTrocaPeca}
                      onClick={() => confirmarTrocaPeca(p)}
                      className="w-full text-left flex items-center justify-between gap-3 px-3 py-2 rounded-lg hover:bg-canvas border border-line disabled:opacity-60"
                    >
                      <span className="min-w-0">
                        <span className="flex items-center gap-1.5 font-mono text-xs" style={{ color: "var(--accent)" }}>
                          <Icone size={11} style={{ color: cor.fg }} />
                          {p.codigo}
                        </span>
                        <span className="block text-xs text-muted truncate">{p.modelo} — {p.descricao_resumida}</span>
                      </span>
                      <span className="text-[10.5px] font-mono font-semibold px-2 py-1 rounded-md shrink-0" style={{ background: "rgba(63,167,150,0.14)", color: "#2C7C6E" }}>
                        Usar
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </>
        )}
      </Modal>

      <Modal
        open={!!marcandoIndisponivel}
        onClose={fecharIndisponivel}
        title="Marcar peça indisponível na Samsung"
        footer={
          <>
            <button className="btn-secondary" disabled={processandoIndisponivel} onClick={fecharIndisponivel}>Voltar</button>
            <button className="btn-primary" style={{ background: "var(--danger)" }} disabled={processandoIndisponivel} onClick={confirmarIndisponivel}>
              <Ban size={15} />
              {processandoIndisponivel ? "Marcando..." : "Confirmar indisponibilidade"}
            </button>
          </>
        }
      >
        {marcandoIndisponivel && (
          <>
            <p className="text-sm text-muted mb-3">
              Peça: <span className="font-mono font-medium" style={{ color: "var(--accent)" }}>{marcandoIndisponivel.codigo}</span> — {marcandoIndisponivel.descricao_resumida}.{" "}
              {itens.length > 1
                ? "Essa peça é separada do restante do pedido e vira um novo pedido (nova OS) no card \"Peça Indisponível Samsung\". O restante segue o fluxo normal. Quando a peça chegar, informe a Delivery nela; se a Samsung não liberar, dá pra cancelar esse pedido separado com justificativa."
                : "Como é a única peça do pedido, o pedido inteiro vai pro card \"Peça Indisponível Samsung\". Quando a peça chegar, informe a Delivery; se a Samsung não liberar, dá pra cancelar o pedido com justificativa."}
            </p>
            <label className="field-label">Observação (opcional)</label>
            <textarea
              className="field-input"
              rows={3}
              value={motivoIndisponivel}
              onChange={(e) => setMotivoIndisponivel(e.target.value)}
              placeholder="Ex: Samsung informou descontinuação do código"
            />
          </>
        )}
      </Modal>

      <Modal
        open={confirmarParcial}
        onClose={() => setConfirmarParcial(false)}
        title="Liberar parcialmente?"
        footer={
          <>
            <button className="btn-secondary" onClick={() => setConfirmarParcial(false)}>Cancelar</button>
            <button className="btn-primary" disabled={processandoParcial} onClick={liberarParcialmente}>Confirmar liberação parcial</button>
          </>
        }
      >
        <div className="flex items-center gap-2.5 flex-wrap mb-4">
          <span
            className="text-xs font-mono font-bold px-3 py-1.5 rounded-full"
            style={{ background: (CORES_STATUS[orcamento.status] || {}).bg, color: (CORES_STATUS[orcamento.status] || {}).fg }}
          >
            {orcamento.status}
          </span>
          <ArrowRight size={16} className="text-muted shrink-0" />
          <span
            className="text-xs font-mono font-bold px-3 py-1.5 rounded-full"
            style={{ background: CORES_STATUS["Em Estoque - Aguardando Faturamento"].bg, color: CORES_STATUS["Em Estoque - Aguardando Faturamento"].fg }}
          >
            Em Estoque - Aguardando Faturamento
          </span>
        </div>
        <p className="text-sm text-muted mb-3">
          As peças abaixo seguem agora pro Faturamento. As demais viram um pedido novo, separado, pra acompanhar até a delivery chegar.
        </p>
        <div className="space-y-1.5 mb-3">
          <p className="text-xs font-semibold" style={{ color: "#2C7C6E" }}>Seguem agora ({itens.filter((i) => i.liberado).length})</p>
          {itens.filter((i) => i.liberado).map((i) => (
            <p key={i.id} className="text-xs text-muted pl-2">{i.codigo} — {i.descricao_resumida}</p>
          ))}
        </div>
        <div className="space-y-1.5">
          <p className="text-xs font-semibold text-danger">Ficam pendentes ({itens.filter((i) => !i.liberado).length})</p>
          {itens.filter((i) => !i.liberado).map((i) => (
            <p key={i.id} className="text-xs text-muted pl-2">{i.codigo} — {i.descricao_resumida}</p>
          ))}
        </div>
      </Modal>

      <Modal
        open={romaneioAberto}
        onClose={() => setRomaneioAberto(false)}
        title="Confirmar entrega"
        footer={
          <>
            <button className="btn-secondary" onClick={imprimirRomaneio}>Ver / Imprimir Romaneio</button>
            <button className="btn-primary" disabled={processando || selecionados.length === 0} onClick={confirmarEntregaFinal}>
              Confirmar Entrega ({selecionados.length})
            </button>
          </>
        }
      >
        <p className="text-sm text-muted mb-3">
          Este pedido e outros do mesmo cliente já liberados pra retirada podem ser entregues juntos, no mesmo romaneio.
        </p>
        <div className="space-y-2">
          {pedidosIrmaos.map((p) => (
            <label key={p.id} className="flex items-center gap-2.5 p-2.5 rounded-lg border border-line cursor-pointer">
              <input type="checkbox" checked={selecionados.includes(p.id)} onChange={() => alternarSelecao(p.id)} />
              <span className="text-sm">Pedido #{p.numero_unidade} — {fmtBRL(p.valor_total)}</span>
            </label>
          ))}
        </div>
      </Modal>

      <Modal
        open={marcandoDepoisModal}
        onClose={() => !processandoNF && setMarcandoDepoisModal(false)}
        title="Marcar Nota Fiscal pra emitir depois"
        footer={
          <>
            <button className="btn-secondary" disabled={processandoNF} onClick={() => setMarcandoDepoisModal(false)}>Cancelar</button>
            <button className="btn-primary" disabled={processandoNF} onClick={marcarNotaFiscalDepois}>
              {processandoNF ? "Salvando..." : "Confirmar"}
            </button>
          </>
        }
      >
        <p className="text-sm text-muted mb-3">
          O pedido #{orcamento.numero_unidade} continua sem NF registrada, mas fica marcado como "emitir depois" — ele entra no controle de pendências do menu Fiscal até você registrar o número.
        </p>
        <label className="field-label">Motivo (opcional)</label>
        <textarea
          className="field-input"
          rows={2}
          value={motivoDepois}
          onChange={(e) => setMotivoDepois(e.target.value)}
          placeholder="Ex: aguardando XML da Samsung"
        />
      </Modal>

      <CancelarPedidoModal
        open={cancelandoPedido}
        onClose={() => setCancelandoPedido(false)}
        orcamento={orcamento}
        perfil={perfil}
        totalPago={totalPagoGeral}
        onCancelado={carregar}
      />

      {popoverDelivery && (
        <div
          className="fixed z-[999] rounded-lg border border-line overflow-hidden"
          style={{ top: popoverDelivery.top, left: popoverDelivery.left, width: popoverDelivery.width, background: "var(--surface)", boxShadow: "0 8px 24px rgba(20,24,31,0.16)" }}
          // impede o blur do input de fechar o popover antes do clique na sugestão registrar
          onMouseDown={(e) => e.preventDefault()}
        >
          {carregandoSugestao && !sugestoesPorCodigo[popoverDelivery.codigo] ? (
            <p className="text-xs text-muted px-3 py-2.5">Buscando deliveries...</p>
          ) : (sugestoesPorCodigo[popoverDelivery.codigo] || []).length === 0 ? (
            <p className="text-xs text-muted px-3 py-2.5">Nenhuma Delivery encontrada pro código {popoverDelivery.codigo} nesta unidade.</p>
          ) : (
            <div className="max-h-64 overflow-auto">
              {(sugestoesPorCodigo[popoverDelivery.codigo] || []).map((l, i) => (
                <button
                  key={`${l.no_entrega}-${i}`}
                  onClick={() => { popoverDelivery.onSelecionar(l.no_entrega); setPopoverDelivery(null); }}
                  className="w-full text-left px-3 py-2 hover:bg-canvas border-b border-line last:border-0 flex items-center justify-between gap-2"
                >
                  <span className="font-mono text-xs font-semibold">{l.no_entrega}</span>
                  <span className="text-[10px] text-muted font-mono text-right shrink-0">
                    {fmtBRL(l.valor_unitario)}
                    {l.data_nf ? <> · {l.data_nf}</> : ""}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </AppShell>
  );
}

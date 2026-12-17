"use client";
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Search, X, Download, AlertTriangle, ExternalLink, Clock, Wallet, Package, ClipboardList,
  User, Phone, FileCheck2, Hourglass, ChevronRight, RefreshCw, Printer, CalendarDays
} from "lucide-react";
import * as XLSX from "xlsx";
import { supabase, getPerfilAtual } from "../../../lib/supabaseClient";
import AppShell from "../../../components/AppShell";
import MultiSelect from "../../../components/MultiSelect";
import Modal from "../../../components/Modal";
import { getUnidadeAtiva } from "../../../lib/unidade";
import { ORDEM_STATUS, CORES_STATUS, ICONES_STATUS } from "../../../lib/estoque";

// Vendas > Acompanhamento de Pedidos (17/12/2026).
// O vendedor acompanha em que etapa está cada pedido dos seus clientes.
// Liberado para todos os cargos — a regra de acesso do banco (RLS) já
// limita o Vendedor aos pedidos dele e o Cliente/JM3 aos do próprio cliente.
// Cards por status (clicar filtra a lista), filtros de seleção múltipla
// (Cliente, Vendedor, Status, Pagamento), busca por nº/OS/Part Number,
// alerta de pedido parado e painel lateral com os dados principais.

const DIAS_PARADO = 3; // dias no mesmo status para acender o alerta
const STATUS_FINAIS = ["Produto Entregue", "Cancelado", "Rejeitado"];
const STATUS_CARDS = [...ORDEM_STATUS, "Cancelado", "Rejeitado"];
// (17/12/2026) período pela data de ABERTURA do pedido
const PERIODOS_ACOMP = [
  { id: "30", label: "Últimos 30 dias" },
  { id: "90", label: "90 dias" },
  { id: "365", label: "1 ano" },
  { id: "tudo", label: "Tudo" },
  { id: "personalizado", label: "Personalizado" }
];
const OPCOES_PAGAMENTO = [
  { id: "pago", nome: "Pago" },
  { id: "parcial", nome: "Pagamento parcial" },
  { id: "sem", nome: "Sem pagamento" }
];
const COR_PADRAO = { bg: "rgba(139,147,161,0.14)", fg: "#5D6572" };

function fmtBRL(v) {
  if (v === null || v === undefined || isNaN(v)) return "—";
  return "R$ " + Number(v).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function fmtCompacto(v) {
  const n = Number(v || 0);
  if (n >= 1000) return "R$ " + (n / 1000).toFixed(1).replace(".", ",") + "k";
  return fmtBRL(n);
}
function fmtData(iso) {
  return iso ? new Date(iso).toLocaleDateString("pt-BR") : "—";
}
function normaliza(s) {
  return String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
}
function statusDoPedido(o) {
  return o.entregue ? "Produto Entregue" : o.status;
}
function diasDesde(iso) {
  if (!iso) return 0;
  return Math.floor((Date.now() - new Date(iso).getTime()) / 86400000);
}

async function buscarTodas(montarQuery) {
  const tamanho = 1000;
  let todas = [];
  for (let de = 0; ; de += tamanho) {
    const { data, error } = await montarQuery().range(de, de + tamanho - 1);
    if (error || !data) break;
    todas = todas.concat(data);
    if (data.length < tamanho) break;
  }
  return todas;
}

export default function AcompanhamentoPedidosPage() {
  const router = useRouter();
  const [perfil, setPerfil] = useState(undefined);
  const [carregando, setCarregando] = useState(true);
  const [pedidos, setPedidos] = useState([]);
  const [itensPorPedido, setItensPorPedido] = useState({});
  const [pagoPorPedido, setPagoPorPedido] = useState({});
  const [recarregar, setRecarregar] = useState(0);

  const [periodo, setPeriodo] = useState("90");
  const [dataDe, setDataDe] = useState("");
  const [dataAte, setDataAte] = useState("");
  const [ocultarEntregues, setOcultarEntregues] = useState(false);
  const [receberAberto, setReceberAberto] = useState(false);
  const [filtroClientes, setFiltroClientes] = useState([]);
  const [filtroVendedores, setFiltroVendedores] = useState([]);
  const [filtroStatus, setFiltroStatus] = useState([]);
  const [filtroPagamento, setFiltroPagamento] = useState([]);
  const [busca, setBusca] = useState("");
  const [soParados, setSoParados] = useState(false);
  const [selecionado, setSelecionado] = useState(null);

  useEffect(() => { getPerfilAtual().then(setPerfil); }, []);

  useEffect(() => {
    if (perfil === undefined) return;
    (async () => {
      setCarregando(true);
      const unidadeAtiva = getUnidadeAtiva();
      const ehCliente = ["Cliente", "JM3 Cliente"].includes(perfil?.cargo);
      let de = null, ate = null;
      if (periodo === "personalizado") {
        if (dataDe) de = new Date(dataDe + "T00:00:00").toISOString();
        if (dataAte) ate = new Date(dataAte + "T23:59:59").toISOString();
      } else if (periodo !== "tudo") {
        de = new Date(Date.now() - Number(periodo) * 86400000).toISOString();
      }

      const orcs = await buscarTodas(() => {
        let q = supabase
          .from("orcamentos")
          .select("*, clientes(nome, nome_fantasia, celular, email), perfis!orcamentos_vendedor_id_fkey(nome)")
          .order("criado_em", { ascending: false });
        if (unidadeAtiva && !ehCliente) q = q.eq("unidade_id", unidadeAtiva.id);
        if (de) q = q.gte("criado_em", de);
        if (ate) q = q.lte("criado_em", ate);
        return q;
      });
      const lista = orcs;
      setPedidos(lista);

      const ids = lista.map((o) => o.id);
      const pagos = {};
      const itens = {};
      for (let k = 0; k < ids.length; k += 150) {
        const lote = ids.slice(k, k + 150);
        const [pg, it] = await Promise.all([
          buscarTodas(() => supabase.from("pagamentos_orcamento").select("orcamento_id, valor").in("orcamento_id", lote)),
          buscarTodas(() =>
            supabase
              .from("orcamento_itens")
              .select("id, orcamento_id, codigo, descricao_resumida, modelo, qtd, venda_total, desconto_item, no_entrega, liberado, indisponivel")
              .in("orcamento_id", lote)
              .order("id")
          )
        ]);
        pg.forEach((p) => { pagos[p.orcamento_id] = (pagos[p.orcamento_id] || 0) + Number(p.valor || 0); });
        it.forEach((i) => { (itens[i.orcamento_id] = itens[i.orcamento_id] || []).push(i); });
      }
      lista.forEach((o) => { pagos[o.id] = (pagos[o.id] || 0) + Number(o.valor_herdado_pai || 0); });
      setPagoPorPedido(pagos);
      setItensPorPedido(itens);
      setCarregando(false);
    })();
  }, [perfil, periodo, dataDe, dataAte, recarregar]);

  // dados calculados de cada pedido
  const enriquecidos = useMemo(() => pedidos.map((o) => {
    const status = statusDoPedido(o);
    const total = Number(o.valor_total || 0);
    const pago = pagoPorPedido[o.id] || 0;
    const falta = Math.max(0, Math.round((total - pago) * 100) / 100);
    const pagamento = falta <= 0.004 ? "pago" : pago > 0.004 ? "parcial" : "sem";
    const desde = o.status_alterado_em || o.criado_em;
    const dias = diasDesde(desde);
    const parado = !STATUS_FINAIS.includes(status) && dias >= DIAS_PARADO;
    return { ...o, _status: status, _total: total, _pago: pago, _falta: falta, _pagamento: pagamento, _desde: desde, _dias: dias, _parado: parado };
  }), [pedidos, pagoPorPedido]);

  const opcoesClientes = useMemo(() => {
    const m = new Map();
    enriquecidos.forEach((o) => { if (o.cliente_id != null && !m.has(o.cliente_id)) m.set(o.cliente_id, o.clientes?.nome || "—"); });
    return [...m.entries()].map(([id, nome]) => ({ id, nome })).sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));
  }, [enriquecidos]);
  const opcoesVendedores = useMemo(() => {
    const m = new Map();
    enriquecidos.forEach((o) => { if (o.vendedor_id && !m.has(o.vendedor_id)) m.set(o.vendedor_id, o.perfis?.nome || "—"); });
    return [...m.entries()].map(([id, nome]) => ({ id, nome })).sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));
  }, [enriquecidos]);
  const opcoesStatus = STATUS_CARDS.map((s) => ({ id: s, nome: s }));

  // filtros (menos o de status — os cards mostram a contagem por status)
  const baseFiltrada = useMemo(() => {
    const t = normaliza(busca);
    return enriquecidos.filter((o) => {
      if (filtroClientes.length && !filtroClientes.includes(o.cliente_id)) return false;
      if (filtroVendedores.length && !filtroVendedores.includes(o.vendedor_id)) return false;
      if (filtroPagamento.length && !filtroPagamento.includes(o._pagamento)) return false;
      if (soParados && !o._parado) return false;
      if (ocultarEntregues && o._status === "Produto Entregue") return false;
      if (t) {
        const pecas = itensPorPedido[o.id] || [];
        const achou =
          String(o.numero_unidade) === t.replace(/^#/, "") ||
          normaliza(o.os_interna).includes(t) ||
          normaliza(o.clientes?.nome).includes(t) ||
          normaliza(o.clientes?.nome_fantasia).includes(t) ||
          normaliza(o.numero_pedido_compra).includes(t) ||
          pecas.some((i) => normaliza(i.codigo).includes(t) || normaliza(i.no_entrega).includes(t));
        if (!achou) return false;
      }
      return true;
    });
  }, [enriquecidos, filtroClientes, filtroVendedores, filtroPagamento, soParados, ocultarEntregues, busca, itensPorPedido]);

  const lista = useMemo(
    () => (filtroStatus.length ? baseFiltrada.filter((o) => filtroStatus.includes(o._status)) : baseFiltrada),
    [baseFiltrada, filtroStatus]
  );

  const porStatus = useMemo(() => {
    const m = {};
    STATUS_CARDS.forEach((s) => { m[s] = { qtd: 0, valor: 0, parados: 0 }; });
    baseFiltrada.forEach((o) => {
      if (!m[o._status]) m[o._status] = { qtd: 0, valor: 0, parados: 0 };
      m[o._status].qtd++;
      m[o._status].valor += o._total;
      if (o._parado) m[o._status].parados++;
    });
    return m;
  }, [baseFiltrada]);

  const resumo = useMemo(() => ({
    pedidos: lista.length,
    andamento: lista.filter((o) => !STATUS_FINAIS.includes(o._status)).length,
    valor: lista.reduce((s, o) => s + (o._status === "Cancelado" || o._status === "Rejeitado" ? 0 : o._total), 0),
    receber: lista.reduce((s, o) => s + (["Cancelado", "Rejeitado"].includes(o._status) ? 0 : o._falta), 0),
    parados: lista.filter((o) => o._parado).length
  }), [lista]);

  const emAberto = useMemo(
    () => lista
      .filter((o) => !["Cancelado", "Rejeitado"].includes(o._status) && o._falta > 0.004)
      .sort((a, b) => new Date(a.criado_em) - new Date(b.criado_em)),
    [lista]
  );

  function exportarEmAbertoExcel() {
    const linhas = emAberto.map((o) => ({
      Pedido: o.numero_unidade,
      Cliente: o.clientes?.nome || "",
      "Data do pedido": fmtData(o.criado_em),
      Status: o._status,
      "Total (R$)": Math.round(o._total * 100) / 100,
      "Pago (R$)": Math.round(o._pago * 100) / 100,
      "Em aberto (R$)": o._falta
    }));
    linhas.push({ Pedido: "", Cliente: "TOTAL", "Em aberto (R$)": Math.round(emAberto.reduce((s, o) => s + o._falta, 0) * 100) / 100 });
    const ws = XLSX.utils.json_to_sheet(linhas);
    ws["!cols"] = [{ wch: 8 }, { wch: 40 }, { wch: 14 }, { wch: 32 }, { wch: 13 }, { wch: 13 }, { wch: 15 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "A receber");
    XLSX.writeFile(wb, `a-receber-${new Date().toISOString().slice(0, 10)}.xlsx`);
  }

  // PDF: abre uma página simples para imprimir / "Salvar como PDF"
  function gerarEmAbertoPDF() {
    const esc = (t) => String(t ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
    const unidade = getUnidadeAtiva()?.nome || "";
    const total = emAberto.reduce((s, o) => s + o._falta, 0);
    const linhas = emAberto.map((o) => `<tr><td>#${esc(o.numero_unidade)}</td><td>${esc(o.clientes?.nome || "")}</td><td>${esc(fmtData(o.criado_em))}</td><td>${esc(o._status)}</td><td class="n">${esc(fmtBRL(o._falta))}</td></tr>`).join("");
    const html = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><title>A receber dos clientes</title>
<style>
  body{font-family:Arial,Helvetica,sans-serif;color:#14181F;margin:24px;font-size:12.5px}
  h1{font-size:18px;margin:0 0 2px} p{margin:0 0 14px;color:#555}
  table{width:100%;border-collapse:collapse} th,td{border-bottom:1px solid #ddd;padding:6px 8px;text-align:left;vertical-align:top;word-break:break-word}
  th{background:#f1f3f6;font-size:11.5px;text-transform:uppercase} .n{text-align:right;white-space:nowrap}
  tfoot td{font-weight:bold;border-top:2px solid #999}
  @page{size:A4;margin:12mm}
</style></head><body>
<h1>A receber dos clientes</h1>
<p>${esc(unidade)} — gerado em ${new Date().toLocaleString("pt-BR")} — ${emAberto.length} pedido(s)</p>
<table><thead><tr><th>Pedido</th><th>Cliente</th><th>Data do pedido</th><th>Status</th><th class="n">Em aberto</th></tr></thead>
<tbody>${linhas}</tbody>
<tfoot><tr><td colspan="4">TOTAL</td><td class="n">${esc(fmtBRL(total))}</td></tr></tfoot></table>
<script>window.onload=function(){window.print();}<\/script>
</body></html>`;
    const w = window.open("", "_blank");
    if (!w) { alert("Libere os pop-ups do navegador para gerar o PDF."); return; }
    w.document.open();
    w.document.write(html);
    w.document.close();
  }

  const filtrosAtivos = filtroClientes.length + filtroVendedores.length + filtroStatus.length + filtroPagamento.length + (busca ? 1 : 0) + (soParados ? 1 : 0);
  function limparFiltros() {
    setFiltroClientes([]); setFiltroVendedores([]); setFiltroStatus([]); setFiltroPagamento([]); setBusca(""); setSoParados(false);
  }
  function alternarStatus(s) {
    setFiltroStatus((atual) => (atual.length === 1 && atual[0] === s ? [] : [s]));
  }

  function exportarExcel() {
    const linhas = lista.map((o) => ({
      Pedido: o.numero_unidade,
      Data: fmtData(o.criado_em),
      Cliente: o.clientes?.nome || "",
      Vendedor: o.perfis?.nome || "",
      Status: o._status,
      "No status desde": fmtData(o._desde),
      "Dias no status": STATUS_FINAIS.includes(o._status) ? "" : o._dias,
      "OS Interna": o.os_interna || "",
      "Pedido de compra": o.numero_pedido_compra || "",
      "Nota Fiscal": o.nota_fiscal_numero || "",
      "Total (R$)": Math.round(o._total * 100) / 100,
      "Pago (R$)": Math.round(o._pago * 100) / 100,
      "Falta (R$)": o._falta,
      Pagamento: OPCOES_PAGAMENTO.find((p) => p.id === o._pagamento)?.nome || "",
      Peças: (itensPorPedido[o.id] || []).map((i) => `${i.codigo} x${i.qtd}`).join(", ")
    }));
    const ws = XLSX.utils.json_to_sheet(linhas);
    ws["!cols"] = [{ wch: 8 }, { wch: 11 }, { wch: 32 }, { wch: 18 }, { wch: 30 }, { wch: 14 }, { wch: 8 }, { wch: 18 }, { wch: 18 }, { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 16 }, { wch: 50 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Pedidos");
    XLSX.writeFile(wb, `acompanhamento-pedidos-${new Date().toISOString().slice(0, 10)}.xlsx`);
  }

  if (perfil === undefined) {
    return <AppShell titulo="Acompanhamento de Pedidos"><p className="text-muted text-sm">Carregando...</p></AppShell>;
  }

  const sel = selecionado ? enriquecidos.find((o) => o.id === selecionado) : null;
  const ehEquipeEstoque = ["Estoque"].includes(perfil?.cargo);

  return (
    <AppShell titulo="Acompanhamento de Pedidos">
      {/* ---------- filtros ---------- */}
      <div className="card p-4 mb-4">
        <div className="flex items-center gap-2 flex-wrap">
          <div className="relative flex-1 min-w-[220px]">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
            <input
              className="field-input py-1.5 pl-8 pr-7 text-xs w-full"
              placeholder="Buscar nº do pedido, OS, cliente, Part Number ou Delivery..."
              value={busca}
              onChange={(e) => setBusca(e.target.value)}
            />
            {busca && (
              <button onClick={() => setBusca("")} className="absolute right-2 top-1/2 -translate-y-1/2 text-muted hover:text-ink"><X size={13} /></button>
            )}
          </div>
          <MultiSelect opcoes={opcoesClientes} valor={filtroClientes} onChange={setFiltroClientes} rotuloTodos="Todos os clientes" rotuloItem="clientes" largura="w-48" />
          <MultiSelect opcoes={opcoesVendedores} valor={filtroVendedores} onChange={setFiltroVendedores} rotuloTodos="Todos os vendedores" rotuloItem="vendedores" largura="w-44" />
          <MultiSelect opcoes={opcoesStatus} valor={filtroStatus} onChange={setFiltroStatus} rotuloTodos="Todos os status" rotuloItem="status" largura="w-48" />
          <MultiSelect opcoes={OPCOES_PAGAMENTO} valor={filtroPagamento} onChange={setFiltroPagamento} rotuloTodos="Qualquer pagamento" rotuloItem="situações" largura="w-44" />
        </div>
        <div className="flex items-center gap-2 flex-wrap mt-3">
          <span className="text-xs font-semibold text-muted inline-flex items-center gap-1"><CalendarDays size={14} /> Abertos em:</span>
          {PERIODOS_ACOMP.map((p) => (
            <button key={p.id} onClick={() => setPeriodo(p.id)} className={`chip ${periodo === p.id ? "chip-active" : ""}`}>{p.label}</button>
          ))}
          {periodo === "personalizado" && (
            <div className="flex items-center gap-1.5">
              <input type="date" className="field-input py-1.5 text-xs w-[9rem]" value={dataDe} onChange={(e) => setDataDe(e.target.value)} />
              <span className="text-xs text-muted">até</span>
              <input type="date" className="field-input py-1.5 text-xs w-[9rem]" value={dataAte} onChange={(e) => setDataAte(e.target.value)} />
            </div>
          )}
          <label className="inline-flex items-center gap-2 text-xs font-semibold cursor-pointer select-none ml-2" title="Liga/desliga: tira da tela e das somas os pedidos já entregues">
            <span
              className="relative inline-block w-9 h-5 rounded-full transition"
              style={{ background: ocultarEntregues ? "var(--accent)" : "var(--line, #D5DAE1)" }}
            >
              <span className="absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-all" style={{ left: ocultarEntregues ? "18px" : "2px" }} />
            </span>
            <input type="checkbox" className="sr-only" checked={ocultarEntregues} onChange={(e) => setOcultarEntregues(e.target.checked)} />
            Não contar entregues
          </label>
          <div className="ml-auto flex items-center gap-2">
            {filtrosAtivos > 0 && (
              <button className="text-xs text-muted hover:text-ink inline-flex items-center gap-1" onClick={limparFiltros}>
                <X size={12} /> Limpar filtros ({filtrosAtivos})
              </button>
            )}
            <button className="btn-secondary text-xs py-1.5" onClick={() => setRecarregar((n) => n + 1)} title="Atualizar">
              <RefreshCw size={13} />
            </button>
            <button className="btn-primary text-xs py-1.5" onClick={exportarExcel} disabled={lista.length === 0}>
              <Download size={13} /> Excel
            </button>
          </div>
        </div>
      </div>

      {/* ---------- resumo ---------- */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-4">
        <div className="card p-4 flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl flex items-center justify-center" style={{ background: "var(--accent-soft)", color: "var(--accent)" }}><ClipboardList size={19} /></div>
          <div><p className="text-[11px] text-muted">Pedidos na tela</p><p className="font-display font-bold text-xl">{resumo.pedidos}</p><p className="text-[10.5px] text-muted">{resumo.andamento} em andamento</p></div>
        </div>
        <div className="card p-4 flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl flex items-center justify-center" style={{ background: "rgba(63,167,150,0.14)", color: "#2C7C6E" }}><Package size={19} /></div>
          <div><p className="text-[11px] text-muted">Valor dos pedidos</p><p className="font-display font-bold text-xl">{fmtBRL(resumo.valor)}</p><p className="text-[10.5px] text-muted">{ocultarEntregues ? "sem os entregues" : "inclui os entregues"} · sem cancelados</p></div>
        </div>
        <button className="card p-4 flex items-center gap-3 text-left transition hover:-translate-y-0.5" onClick={() => setReceberAberto(true)} title="Ver os pedidos com valor em aberto">
          <div className="w-10 h-10 rounded-xl flex items-center justify-center" style={{ background: "rgba(232,163,61,0.14)", color: "#C2801F" }}><Wallet size={19} /></div>
          <div><p className="text-[11px] text-muted">A receber dos clientes</p><p className="font-display font-bold text-xl">{fmtBRL(resumo.receber)}</p><p className="text-[10.5px] text-muted">{emAberto.length} pedido(s) · clique para ver</p></div>
        </button>
        <button
          className="card p-4 flex items-center gap-3 text-left transition hover:-translate-y-0.5"
          onClick={() => setSoParados((v) => !v)}
          style={soParados ? { outline: "2px solid #E1614F", outlineOffset: "2px" } : undefined}
          title={`Pedidos há ${DIAS_PARADO} dias ou mais no mesmo status — clique para ver só esses`}
        >
          <div className={`w-10 h-10 rounded-xl flex items-center justify-center ${resumo.parados > 0 ? "icone-alterado-vendedor" : ""}`} style={{ background: "var(--danger-soft)", color: "var(--danger)" }}><Hourglass size={19} /></div>
          <div><p className="text-[11px] text-muted">Parados ({DIAS_PARADO}+ dias)</p><p className="font-display font-bold text-xl" style={{ color: resumo.parados > 0 ? "var(--danger)" : undefined }}>{resumo.parados}</p><p className="text-[10.5px] text-muted">{soParados ? "mostrando só esses" : "clique para filtrar"}</p></div>
        </button>
      </div>

      {/* ---------- cards por status ---------- */}
      <div className="card p-4 mb-4 overflow-x-auto">
        <p className="font-display font-semibold text-[15px] mb-3">Em que etapa estão os pedidos</p>
        <div className="flex items-stretch gap-1 min-w-[980px]">
          {STATUS_CARDS.map((s, i) => {
            const cor = CORES_STATUS[s] || COR_PADRAO;
            const Icone = ICONES_STATUS[s] || X;
            const dados = porStatus[s] || { qtd: 0, valor: 0, parados: 0 };
            const ativo = filtroStatus.includes(s);
            const fim = s === "Cancelado" || s === "Rejeitado";
            return (
              <div key={s} className="flex items-center flex-1">
                {s === "Cancelado" && <div className="w-px self-stretch bg-line mx-2" />}
                <button
                  onClick={() => alternarStatus(s)}
                  className="relative flex-1 rounded-xl p-3 text-center transition hover:-translate-y-0.5"
                  style={{
                    background: ativo ? cor.fg : cor.bg,
                    color: ativo ? "#fff" : cor.fg,
                    outline: ativo ? `2px solid ${cor.fg}` : "none",
                    outlineOffset: "2px",
                    opacity: dados.qtd === 0 && !ativo ? 0.55 : 1
                  }}
                  title={`${s}: ${dados.qtd} pedido(s)`}
                >
                  {dados.parados > 0 && (
                    <span className="absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 rounded-full text-[10px] font-bold flex items-center justify-center bg-danger text-white" title={`${dados.parados} parado(s)`}>
                      {dados.parados}
                    </span>
                  )}
                  <div className="w-8 h-8 rounded-full flex items-center justify-center mx-auto mb-1.5" style={{ background: ativo ? "rgba(255,255,255,0.25)" : "rgba(255,255,255,0.6)" }}>
                    <Icone size={15} />
                  </div>
                  <div className="font-mono font-bold text-lg">{dados.qtd}</div>
                  <div className="text-[9.5px] leading-tight mt-0.5">{s}</div>
                  <div className="text-[9px] font-mono opacity-80 mt-0.5">{fmtCompacto(dados.valor)}</div>
                </button>
                {!fim && i < ORDEM_STATUS.length - 1 && <ChevronRight size={14} className="text-muted mx-0.5 shrink-0" />}
              </div>
            );
          })}
        </div>
      </div>

      {/* ---------- lista ---------- */}
      <div className="flex items-center justify-between mb-2">
        <p className="text-sm text-muted">
          {carregando ? "Carregando..." : `${lista.length} pedido(s)`}
          {filtroStatus.length === 1 && <> — <b style={{ color: (CORES_STATUS[filtroStatus[0]] || COR_PADRAO).fg }}>{filtroStatus[0]}</b></>}
        </p>
        <p className="text-[11px] text-muted">Clique num pedido para ver os detalhes</p>
      </div>
      <div className="card overflow-hidden">
        {carregando ? (
          <p className="text-sm text-muted p-6">Carregando pedidos...</p>
        ) : lista.length === 0 ? (
          <p className="text-sm text-muted p-6 text-center">Nenhum pedido para esses filtros.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm table-fixed min-w-[900px]">
              <thead>
                <tr className="bg-canvas border-b border-line text-[10.5px] uppercase tracking-wide text-muted font-mono">
                  <th className="text-left px-3 py-2.5" style={{ width: "7%" }}>#</th>
                  <th className="text-left px-3 py-2.5" style={{ width: "27%" }}>Cliente</th>
                  <th className="text-left px-3 py-2.5" style={{ width: "13%" }}>Vendedor</th>
                  <th className="text-left px-3 py-2.5" style={{ width: "21%" }}>Status</th>
                  <th className="text-left px-3 py-2.5" style={{ width: "11%" }}>No status há</th>
                  <th className="text-right px-3 py-2.5" style={{ width: "11%" }}>Total</th>
                  <th className="text-left px-3 py-2.5" style={{ width: "10%" }}>Pagamento</th>
                </tr>
              </thead>
              <tbody>
                {lista.map((o) => {
                  const cor = CORES_STATUS[o._status] || COR_PADRAO;
                  const Icone = ICONES_STATUS[o._status];
                  const pg = o._pagamento === "pago"
                    ? { t: "Pago", bg: "rgba(63,167,150,0.14)", fg: "#2C7C6E" }
                    : o._pagamento === "parcial"
                      ? { t: "Parcial", bg: "rgba(232,163,61,0.16)", fg: "#C2801F" }
                      : { t: "Sem pagamento", bg: "rgba(214,51,108,0.14)", fg: "#D6336C" };
                  const ativo = selecionado === o.id;
                  return (
                    <tr
                      key={o.id}
                      onClick={() => setSelecionado(o.id)}
                      className="border-b border-line last:border-0 hover:bg-canvas cursor-pointer"
                      style={ativo ? { background: "var(--accent-soft)" } : o._parado ? { boxShadow: "inset 3px 0 0 var(--danger)" } : undefined}
                    >
                      <td className="px-3 py-2 font-mono text-muted whitespace-nowrap">#{o.numero_unidade}</td>
                      <td className="px-3 py-2 font-medium truncate" title={o.clientes?.nome || ""}>{o.clientes?.nome || "—"}</td>
                      <td className="px-3 py-2 text-muted truncate" title={o.perfis?.nome || ""}>{o.perfis?.nome || "—"}</td>
                      <td className="px-3 py-2">
                        <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded inline-flex items-center gap-1.5 max-w-full" style={{ background: cor.bg, color: cor.fg }} title={o._status}>
                          {Icone && <Icone size={11} className="shrink-0" />}
                          <span className="truncate">{o._status}</span>
                        </span>
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap text-xs">
                        {STATUS_FINAIS.includes(o._status) ? (
                          <span className="text-muted">{fmtData(o._desde)}</span>
                        ) : o._parado ? (
                          <span className="font-semibold inline-flex items-center gap-1" style={{ color: "var(--danger)" }}>
                            <AlertTriangle size={12} /> {o._dias} dias
                          </span>
                        ) : (
                          <span className="text-muted">{o._dias === 0 ? "hoje" : `${o._dias} dia(s)`}</span>
                        )}
                      </td>
                      <td className="px-3 py-2 text-right font-mono font-semibold whitespace-nowrap">{fmtBRL(o._total)}</td>
                      <td className="px-3 py-2">
                        <span className="text-[9.5px] font-mono font-bold px-1.5 py-0.5 rounded whitespace-nowrap" style={{ background: pg.bg, color: pg.fg }}>{pg.t}</span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* ---------- pop-up: a receber dos clientes ---------- */}
      <Modal
        open={receberAberto}
        onClose={() => setReceberAberto(false)}
        title={`A receber dos clientes — ${fmtBRL(resumo.receber)}`}
        tamanho="lg"
        footer={
          <>
            <button className="btn-secondary" onClick={gerarEmAbertoPDF} disabled={emAberto.length === 0}><Printer size={15} /> Gerar PDF</button>
            <button className="btn-primary" onClick={exportarEmAbertoExcel} disabled={emAberto.length === 0}><Download size={15} /> Exportar Excel</button>
          </>
        }
      >
        <p className="text-xs text-muted mb-3">{emAberto.length} pedido(s) com valor em aberto, conforme os filtros da tela (mais antigos primeiro).</p>
        {emAberto.length === 0 ? (
          <p className="text-sm text-muted text-center py-6">Nenhum valor em aberto.</p>
        ) : (
          <div className="border border-line rounded-xl overflow-hidden">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-canvas border-b border-line text-[11px] uppercase tracking-wide text-muted font-mono">
                  <th className="text-left px-3 py-2 whitespace-nowrap">Pedido</th>
                  <th className="text-left px-3 py-2">Cliente</th>
                  <th className="text-left px-3 py-2 whitespace-nowrap">Data do pedido</th>
                  <th className="text-right px-3 py-2 whitespace-nowrap">Em aberto</th>
                </tr>
              </thead>
              <tbody>
                {emAberto.map((o) => (
                  <tr key={o.id} className="border-b border-line last:border-0 hover:bg-canvas cursor-pointer align-top" onClick={() => { setReceberAberto(false); setSelecionado(o.id); }}>
                    <td className="px-3 py-2 font-mono whitespace-nowrap">#{o.numero_unidade}</td>
                    <td className="px-3 py-2 break-words">{o.clientes?.nome || "—"}</td>
                    <td className="px-3 py-2 whitespace-nowrap text-muted">{fmtData(o.criado_em)}</td>
                    <td className="px-3 py-2 text-right font-mono font-semibold whitespace-nowrap" style={{ color: "var(--danger)" }}>{fmtBRL(o._falta)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="bg-canvas font-semibold">
                  <td className="px-3 py-2" colSpan={3}>Total em aberto</td>
                  <td className="px-3 py-2 text-right font-mono whitespace-nowrap">{fmtBRL(emAberto.reduce((s, o) => s + o._falta, 0))}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </Modal>

      {/* ---------- painel lateral ---------- */}
      {sel && (
        <div className="fixed inset-0 z-50 flex justify-end">
          <div className="absolute inset-0 bg-black/30" onClick={() => setSelecionado(null)} />
          <aside className="relative h-full w-full max-w-md card rounded-none shadow-2xl overflow-y-auto painel-acompanhamento">
            {(() => {
              const cor = CORES_STATUS[sel._status] || COR_PADRAO;
              const Icone = ICONES_STATUS[sel._status];
              const pecas = itensPorPedido[sel.id] || [];
              const etapaAtual = ORDEM_STATUS.indexOf(sel._status);
              return (
                <div>
                  <div className="p-5 border-b border-line" style={{ background: cor.bg }}>
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <p className="text-[11px] font-mono" style={{ color: cor.fg }}>Pedido #{sel.numero_unidade} · {fmtData(sel.criado_em)}</p>
                        <p className="font-display font-semibold text-lg leading-tight mt-0.5">{sel.clientes?.nome || "—"}</p>
                      </div>
                      <button onClick={() => setSelecionado(null)} className="w-8 h-8 rounded-full flex items-center justify-center hover:bg-white/60" aria-label="Fechar"><X size={17} /></button>
                    </div>
                    <span className="mt-3 text-xs font-mono font-bold px-3 py-1 rounded-full inline-flex items-center gap-1.5" style={{ background: cor.fg, color: "#fff" }}>
                      {Icone && <Icone size={13} />}
                      {sel._status}
                    </span>
                    {!STATUS_FINAIS.includes(sel._status) && (
                      <p className="text-xs mt-2" style={{ color: sel._parado ? "var(--danger)" : cor.fg }}>
                        <Clock size={12} className="inline -mt-0.5 mr-1" />
                        Nesta etapa desde {fmtData(sel._desde)} ({sel._dias === 0 ? "hoje" : `${sel._dias} dia(s)`}){sel._parado ? " — PARADO" : ""}
                      </p>
                    )}
                  </div>

                  {/* trilha das etapas */}
                  {etapaAtual >= 0 && (
                    <div className="px-5 pt-4">
                      <div className="flex items-center gap-1">
                        {ORDEM_STATUS.map((s, k) => {
                          const c = CORES_STATUS[s];
                          const feito = k <= etapaAtual;
                          return <div key={s} title={s} className="h-1.5 flex-1 rounded-full" style={{ background: feito ? c.fg : "var(--line, #E5E7EB)" }} />;
                        })}
                      </div>
                      <p className="text-[10.5px] text-muted mt-1.5">Etapa {etapaAtual + 1} de {ORDEM_STATUS.length}</p>
                    </div>
                  )}

                  <div className="p-5 space-y-4 text-sm">
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <p className="text-[11px] text-muted flex items-center gap-1"><User size={11} /> Vendedor</p>
                        <p className="font-medium">{sel.perfis?.nome || "—"}</p>
                      </div>
                      <div>
                        <p className="text-[11px] text-muted flex items-center gap-1"><Phone size={11} /> Contato do cliente</p>
                        <p className="font-medium">{sel.clientes?.celular || sel.clientes?.email || "—"}</p>
                      </div>
                      <div>
                        <p className="text-[11px] text-muted">OS Interna</p>
                        <p className="font-mono text-xs break-all">{sel.os_interna || "—"}</p>
                      </div>
                      <div>
                        <p className="text-[11px] text-muted">Pedido de compra Samsung</p>
                        <p className="font-mono text-xs break-all">{sel.numero_pedido_compra || "—"}</p>
                      </div>
                      <div>
                        <p className="text-[11px] text-muted flex items-center gap-1"><FileCheck2 size={11} /> Nota Fiscal</p>
                        <p className="font-mono text-xs">{sel.nota_fiscal_numero ? `${sel.nota_fiscal_numero} (${fmtData(sel.nota_fiscal_emitida_em)})` : "—"}</p>
                      </div>
                      <div>
                        <p className="text-[11px] text-muted">Entregue em</p>
                        <p className="text-xs">{sel.entregue_em ? fmtData(sel.entregue_em) : "—"}</p>
                      </div>
                    </div>

                    <div className="rounded-xl border border-line p-3 grid grid-cols-3 gap-2 text-center">
                      <div><p className="text-[10.5px] text-muted">Total</p><p className="font-mono font-semibold text-sm">{fmtBRL(sel._total)}</p></div>
                      <div><p className="text-[10.5px] text-muted">Pago</p><p className="font-mono font-semibold text-sm" style={{ color: "#2C7C6E" }}>{fmtBRL(sel._pago)}</p></div>
                      <div><p className="text-[10.5px] text-muted">Falta</p><p className="font-mono font-semibold text-sm" style={{ color: sel._falta > 0.004 ? "var(--danger)" : undefined }}>{fmtBRL(sel._falta)}</p></div>
                    </div>

                    <div>
                      <p className="text-[11px] text-muted mb-1.5">Peças ({pecas.length})</p>
                      <div className="border border-line rounded-xl overflow-hidden">
                        {pecas.length === 0 && <p className="text-xs text-muted p-3">Sem peças.</p>}
                        {pecas.map((i) => (
                          <div key={i.id} className="px-3 py-2 border-b border-line last:border-0 flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <p className="font-mono text-xs font-semibold" style={{ color: "var(--accent)" }}>{i.codigo}</p>
                              <p className="text-[11px] text-muted truncate" title={i.descricao_resumida || ""}>{i.descricao_resumida || i.modelo || ""}</p>
                              <p className="text-[10.5px] mt-0.5">
                                {i.indisponivel ? (
                                  <span className="font-semibold" style={{ color: "#D6336C" }}>Indisponível na Samsung</span>
                                ) : i.liberado ? (
                                  <span style={{ color: "#2C7C6E" }}>Delivery {i.no_entrega} · liberada</span>
                                ) : i.no_entrega ? (
                                  <span className="text-muted">Delivery {i.no_entrega}</span>
                                ) : (
                                  <span className="text-muted">Aguardando Delivery</span>
                                )}
                              </p>
                            </div>
                            <div className="text-right shrink-0">
                              <p className="font-mono text-xs">{i.qtd} un.</p>
                              <p className="font-mono text-[11px] text-muted">{fmtBRL(Number(i.venda_total || 0) - Number(i.desconto_item || 0))}</p>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>

                    <div className="flex gap-2">
                      <button className="btn-primary text-sm flex-1" onClick={() => router.push(ehEquipeEstoque ? `/estoque/${sel.id}` : `/orcamentos/${sel.id}`)}>
                        <ExternalLink size={14} /> Abrir pedido completo
                      </button>
                    </div>
                  </div>
                </div>
              );
            })()}
          </aside>
        </div>
      )}
    </AppShell>
  );
}

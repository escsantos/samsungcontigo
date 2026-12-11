"use client";
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { ShieldAlert, Download, FileCheck2, FileClock, Receipt, Package } from "lucide-react";
import * as XLSX from "xlsx";
import { supabase, getPerfilAtual } from "../../../lib/supabaseClient";
import AppShell from "../../../components/AppShell";
import { getUnidadeAtiva } from "../../../lib/unidade";
import { PERIODOS, calcularIntervalo } from "../../../lib/periodo";
import { CARGOS_FISCAL, STATUS_ELEGIVEIS_NF } from "../../../lib/fiscal";

// Fiscal > Relatório Fiscal (11/12/2026).
// Escolhe cliente, período e "Notas emitidas" ou "Pendentes" e lista as
// peças: Nº da NF, data de emissão, Part Number, Delivery, quantidade,
// valor unitário e valor total — com exportação para Excel.
// A NF é registrada por pedido (orcamentos.nota_fiscal_numero), então cada
// peça do pedido herda o número/data da nota do pedido.
// Emitidas: período pela data de emissão da NF.
// Pendentes: pedidos já faturados/liberados/entregues sem NF; período pela
// data de entrega (ou de criação, se ainda não foi entregue).

function fmtBRL(v) {
  if (v === null || v === undefined || isNaN(v)) return "—";
  return "R$ " + Number(v).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function fmtData(iso) {
  return iso ? new Date(iso).toLocaleDateString("pt-BR") : "—";
}
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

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

const TIPOS = [
  { id: "emitidas", label: "Notas emitidas", icone: FileCheck2 },
  { id: "pendentes", label: "Pendentes de emissão", icone: FileClock }
];

export default function RelatorioFiscalPage() {
  const router = useRouter();
  const [perfil, setPerfil] = useState(undefined);
  const [carregando, setCarregando] = useState(true);
  const [pedidos, setPedidos] = useState([]);
  const [itens, setItens] = useState([]);

  const [tipo, setTipo] = useState("emitidas");
  const [periodo, setPeriodo] = useState("mes");
  const [dataDe, setDataDe] = useState("");
  const [dataAte, setDataAte] = useState("");
  const [clienteFiltro, setClienteFiltro] = useState("");

  const intervalo = useMemo(() => calcularIntervalo(periodo, dataDe, dataAte), [periodo, dataDe, dataAte]);

  useEffect(() => { getPerfilAtual().then(setPerfil); }, []);

  useEffect(() => {
    if (perfil === undefined) return;
    if (!CARGOS_FISCAL.includes(perfil?.cargo)) { setCarregando(false); return; }
    (async () => {
      setCarregando(true);
      const unidadeAtiva = getUnidadeAtiva();
      if (!unidadeAtiva) { setPedidos([]); setItens([]); setCarregando(false); return; }

      const campos = "id, numero_unidade, status, entregue, entregue_em, criado_em, cliente_id, nota_fiscal_numero, nota_fiscal_emitida_em, clientes(nome, cnpj, cpf)";
      let orcs = await buscarTodas(() => {
        let q = supabase.from("orcamentos").select(campos).eq("unidade_id", unidadeAtiva.id);
        if (tipo === "emitidas") {
          q = q.not("nota_fiscal_numero", "is", null).order("nota_fiscal_emitida_em", { ascending: false });
          if (intervalo) q = q.gte("nota_fiscal_emitida_em", intervalo.de.toISOString()).lte("nota_fiscal_emitida_em", intervalo.ate.toISOString());
        } else {
          const lista = STATUS_ELEGIVEIS_NF.map((s) => `"${s}"`).join(",");
          q = q.is("nota_fiscal_numero", null).or(`status.in.(${lista}),entregue.eq.true`).order("criado_em", { ascending: false });
        }
        return q;
      });
      orcs = orcs.filter((o) => o.status !== "Cancelado" && o.status !== "Rejeitado");
      if (tipo === "pendentes" && intervalo) {
        orcs = orcs.filter((o) => {
          const t = new Date(o.entregue_em || o.criado_em).getTime();
          return t >= intervalo.de.getTime() && t <= intervalo.ate.getTime();
        });
      }
      setPedidos(orcs);

      const ids = orcs.map((o) => o.id);
      let todosItens = [];
      for (let k = 0; k < ids.length; k += 150) {
        const lote = ids.slice(k, k + 150);
        const parte = await buscarTodas(() =>
          supabase
            .from("orcamento_itens")
            .select("id, orcamento_id, codigo, descricao_resumida, qtd, venda_unitario, venda_total, desconto_item, no_entrega, indisponivel")
            .in("orcamento_id", lote)
            .order("id")
        );
        todosItens = todosItens.concat(parte);
      }
      setItens(todosItens);
      setCarregando(false);
    })();
  }, [perfil, intervalo, tipo]);

  const pedidoPorId = useMemo(() => {
    const m = {};
    pedidos.forEach((o) => { m[o.id] = o; });
    return m;
  }, [pedidos]);

  const clientesLista = useMemo(() => {
    const m = new Map();
    pedidos.forEach((o) => { if (o.cliente_id != null && !m.has(String(o.cliente_id))) m.set(String(o.cliente_id), o.clientes?.nome || "—"); });
    return [...m.entries()].map(([id, nome]) => ({ id, nome })).sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));
  }, [pedidos]);

  // se o cliente escolhido não aparece no novo filtro, volta para "todos"
  useEffect(() => {
    if (clienteFiltro && !clientesLista.some((c) => c.id === clienteFiltro)) setClienteFiltro("");
  }, [clientesLista, clienteFiltro]);

  const linhas = useMemo(() => {
    const out = [];
    itens.forEach((i) => {
      const o = pedidoPorId[i.orcamento_id];
      if (!o) return;
      if (i.indisponivel) return; // peça indisponível não é faturada
      if (clienteFiltro && String(o.cliente_id) !== clienteFiltro) return;
      const qtd = Number(i.qtd) || 0;
      const total = Number(i.venda_total || 0) - Number(i.desconto_item || 0);
      out.push({
        id: i.id,
        orcamento_id: o.id,
        nf: o.nota_fiscal_numero || "",
        emissao: o.nota_fiscal_emitida_em,
        pedido: o.numero_unidade,
        cliente: o.clientes?.nome || "—",
        documento: o.clientes?.cnpj || o.clientes?.cpf || "",
        codigo: i.codigo || "",
        descricao: i.descricao_resumida || "",
        delivery: i.no_entrega || "",
        qtd,
        unitario: qtd > 0 ? total / qtd : 0,
        total
      });
    });
    out.sort((a, b) => {
      const ta = a.emissao ? new Date(a.emissao).getTime() : 0;
      const tb = b.emissao ? new Date(b.emissao).getTime() : 0;
      if (tb !== ta) return tb - ta;
      if (a.nf !== b.nf) return String(b.nf).localeCompare(String(a.nf), "pt-BR", { numeric: true });
      if (a.pedido !== b.pedido) return (b.pedido || 0) - (a.pedido || 0);
      return a.id - b.id;
    });
    return out;
  }, [itens, pedidoPorId, clienteFiltro]);

  const totais = useMemo(() => ({
    notas: new Set(linhas.map((l) => (tipo === "emitidas" ? l.nf : `p${l.orcamento_id}`))).size,
    qtd: linhas.reduce((s, l) => s + l.qtd, 0),
    valor: linhas.reduce((s, l) => s + l.total, 0)
  }), [linhas, tipo]);

  function exportarExcel() {
    const dados = linhas.map((l) => ({
      "Nº Nota Fiscal": l.nf || "PENDENTE",
      "Data da emissão": l.emissao ? fmtData(l.emissao) : "",
      Pedido: l.pedido,
      Cliente: l.cliente,
      "CNPJ/CPF": l.documento,
      "Part Number": l.codigo,
      Descrição: l.descricao,
      Delivery: l.delivery,
      Quantidade: l.qtd,
      "Vlr. unitário (R$)": r2(l.unitario),
      "Valor total (R$)": r2(l.total)
    }));
    if (dados.length > 0) {
      dados.push({ "Nº Nota Fiscal": "TOTAL", Quantidade: totais.qtd, "Valor total (R$)": r2(totais.valor) });
    }
    const ws = XLSX.utils.json_to_sheet(dados);
    ws["!cols"] = [{ wch: 14 }, { wch: 14 }, { wch: 8 }, { wch: 34 }, { wch: 20 }, { wch: 18 }, { wch: 34 }, { wch: 14 }, { wch: 11 }, { wch: 16 }, { wch: 16 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, tipo === "emitidas" ? "Notas emitidas" : "Pendentes");
    const cli = clienteFiltro ? "-" + String(clientesLista.find((c) => c.id === clienteFiltro)?.nome || "").replace(/[^\w\- ]+/g, "").trim().slice(0, 30) : "";
    XLSX.writeFile(wb, `relatorio-fiscal-${tipo}${cli}-${new Date().toISOString().slice(0, 10)}.xlsx`);
  }

  if (perfil === undefined) {
    return <AppShell titulo="Relatório Fiscal"><p className="text-muted text-sm">Carregando...</p></AppShell>;
  }
  if (perfil && !CARGOS_FISCAL.includes(perfil.cargo)) {
    return (
      <AppShell titulo="Relatório Fiscal">
        <div className="card p-8 text-center max-w-md mx-auto mt-10">
          <ShieldAlert className="mx-auto mb-3 text-danger" size={28} />
          <p className="font-display font-semibold mb-1">Acesso restrito</p>
          <p className="text-sm text-muted">Você não tem permissão para ver este relatório.</p>
        </div>
      </AppShell>
    );
  }

  return (
    <AppShell titulo="Relatório Fiscal">
      <div className="card p-4 mb-4">
        <div className="flex items-center gap-2 flex-wrap mb-3">
          {TIPOS.map((t) => {
            const Icone = t.icone;
            return (
              <button key={t.id} onClick={() => setTipo(t.id)} className={`chip ${tipo === t.id ? "chip-active" : ""}`}>
                <Icone size={13} className="inline mr-1 -mt-0.5" />
                {t.label}
              </button>
            );
          })}
          <button className="btn-primary text-xs py-2 ml-auto" onClick={exportarExcel} disabled={linhas.length === 0}>
            <Download size={14} />
            Exportar Excel
          </button>
        </div>

        <div className="flex items-center gap-2 flex-wrap mb-2">
          {PERIODOS.map((p) => (
            <button key={p.id} onClick={() => setPeriodo(p.id)} className={`chip ${periodo === p.id ? "chip-active" : ""}`}>
              {p.label}
            </button>
          ))}
          {periodo === "personalizado" && (
            <div className="flex items-center gap-1.5">
              <input type="date" className="field-input py-1.5 text-xs w-[8.5rem]" value={dataDe} onChange={(e) => setDataDe(e.target.value)} />
              <span className="text-xs text-muted">até</span>
              <input type="date" className="field-input py-1.5 text-xs w-[8.5rem]" value={dataAte} onChange={(e) => setDataAte(e.target.value)} />
            </div>
          )}
        </div>
        <p className="text-[11px] text-muted mb-3">
          {tipo === "emitidas"
            ? "O período considera a data de emissão da Nota Fiscal."
            : "Pedidos faturados, liberados ou entregues ainda sem NF. O período considera a data de entrega (ou de criação do pedido, se ainda não foi entregue)."}
        </p>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          <div>
            <label className="field-label">Cliente</label>
            <select className="field-input" value={clienteFiltro} onChange={(e) => setClienteFiltro(e.target.value)}>
              <option value="">Todos os clientes ({clientesLista.length})</option>
              {clientesLista.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}
            </select>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-4">
        <div className="card p-4 flex items-center gap-3">
          <Receipt size={20} className="text-muted" />
          <div>
            <p className="text-[11px] text-muted">{tipo === "emitidas" ? "Notas fiscais" : "Pedidos sem NF"}</p>
            <p className="font-display font-semibold text-lg">{totais.notas}</p>
          </div>
        </div>
        <div className="card p-4 flex items-center gap-3">
          <Package size={20} className="text-muted" />
          <div>
            <p className="text-[11px] text-muted">Peças (quantidade)</p>
            <p className="font-display font-semibold text-lg">{totais.qtd}</p>
          </div>
        </div>
        <div className="card p-4 flex items-center gap-3">
          <FileCheck2 size={20} className="text-muted" />
          <div>
            <p className="text-[11px] text-muted">Valor total</p>
            <p className="font-display font-semibold text-lg" style={{ color: "#2C7C6E" }}>{fmtBRL(totais.valor)}</p>
          </div>
        </div>
      </div>

      <div className="card overflow-hidden">
        {carregando ? (
          <p className="text-sm text-muted p-6">Carregando...</p>
        ) : linhas.length === 0 ? (
          <p className="text-sm text-muted p-6 text-center">
            {tipo === "emitidas" ? "Nenhuma nota fiscal emitida para esse filtro." : "Nenhum pedido pendente de nota fiscal para esse filtro."}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-canvas border-b border-line text-[10px] uppercase tracking-wide text-muted font-mono">
                  <th className="text-left px-3 py-2.5">Nº Nota Fiscal</th>
                  <th className="text-left px-3 py-2.5">Data da emissão</th>
                  <th className="text-left px-3 py-2.5">Pedido</th>
                  {!clienteFiltro && <th className="text-left px-3 py-2.5">Cliente</th>}
                  <th className="text-left px-3 py-2.5">Part Number</th>
                  <th className="text-left px-3 py-2.5">Delivery</th>
                  <th className="text-center px-3 py-2.5">Qtd</th>
                  <th className="text-right px-3 py-2.5">Vlr. unitário</th>
                  <th className="text-right px-3 py-2.5">Valor total</th>
                </tr>
              </thead>
              <tbody>
                {linhas.map((l, idx) => {
                  const novaNota = idx === 0 || linhas[idx - 1].orcamento_id !== l.orcamento_id;
                  return (
                    <tr
                      key={l.id}
                      className={`border-b border-line last:border-0 hover:bg-canvas cursor-pointer ${novaNota && idx > 0 ? "border-t-2" : ""}`}
                      onClick={() => router.push(`/orcamentos/${l.orcamento_id}`)}
                      title="Abrir o pedido"
                    >
                      <td className="px-3 py-2 font-mono font-semibold whitespace-nowrap">
                        {l.nf ? l.nf : <span className="text-[10px] font-bold px-1.5 py-0.5 rounded" style={{ background: "var(--danger-soft)", color: "var(--danger)" }}>PENDENTE</span>}
                      </td>
                      <td className="px-3 py-2 text-muted whitespace-nowrap">{l.emissao ? fmtData(l.emissao) : "—"}</td>
                      <td className="px-3 py-2 font-mono text-muted whitespace-nowrap">#{l.pedido}</td>
                      {!clienteFiltro && <td className="px-3 py-2 whitespace-nowrap max-w-[240px] truncate" title={l.cliente}>{l.cliente}</td>}
                      <td className="px-3 py-2 font-mono text-xs whitespace-nowrap" style={{ color: "var(--accent)" }} title={l.descricao}>{l.codigo || "—"}</td>
                      <td className="px-3 py-2 font-mono text-xs text-muted whitespace-nowrap">{l.delivery || "—"}</td>
                      <td className="px-3 py-2 text-center font-mono">{l.qtd}</td>
                      <td className="px-3 py-2 text-right font-mono whitespace-nowrap">{fmtBRL(l.unitario)}</td>
                      <td className="px-3 py-2 text-right font-mono font-semibold whitespace-nowrap">{fmtBRL(l.total)}</td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="border-t-2 border-line bg-canvas font-semibold">
                  <td className="px-3 py-2.5" colSpan={clienteFiltro ? 5 : 6}>Total</td>
                  <td className="px-3 py-2.5 text-center font-mono">{totais.qtd}</td>
                  <td></td>
                  <td className="px-3 py-2.5 text-right font-mono" style={{ color: "#2C7C6E" }}>{fmtBRL(totais.valor)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </div>
    </AppShell>
  );
}

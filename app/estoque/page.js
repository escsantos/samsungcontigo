"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ShieldAlert, ChevronRight, FileBarChart, Search, X, Cpu, UserCog } from "lucide-react";
import { supabase, getPerfilAtual } from "../../lib/supabaseClient";
import AppShell from "../../components/AppShell";
import { ORDEM_STATUS, CORES_STATUS, ICONES_STATUS, rotuloPagamentoPendente } from "../../lib/estoque";
import { semanaAtualStr, mesAtualStr, calcularSemanaISO, calcularMesEscolhido } from "../../lib/periodoEscolhido";
import { getUnidadeAtiva } from "../../lib/unidade";

function fmtBRL(v) {
  if (v === null || v === undefined || isNaN(v)) return "—";
  return "R$ " + Number(v).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function fmtBRLCompacto(v) {
  if (!v) return "R$ 0";
  if (v >= 1000) return "R$ " + (v / 1000).toFixed(1).replace(".", ",") + "k";
  return fmtBRL(v);
}

export default function EstoquePage() {
  const router = useRouter();
  const [perfil, setPerfil] = useState(undefined);
  const [todosPedidos, setTodosPedidos] = useState([]);
  const [pagosPorPedido, setPagosPorPedido] = useState({});
  const [carregando, setCarregando] = useState(true);
  const [filtro, setFiltro] = useState(null);
  const [pendenciasAbertas, setPendenciasAbertas] = useState(false);
  const balaoRef = useRef(null);

  const [periodo, setPeriodo] = useState("todos");
  const [semanaEscolhida, setSemanaEscolhida] = useState(semanaAtualStr());
  const [mesEscolhido, setMesEscolhido] = useState(mesAtualStr());
  const [deEscolhido, setDeEscolhido] = useState("");
  const [ateEscolhido, setAteEscolhido] = useState("");
  const [buscaCliente, setBuscaCliente] = useState("");
  // Busca por Part Number (09/12/2026): procura a peça em TODOS os pedidos da
  // unidade (inclusive entregues e cancelados) e mostra em quais está.
  const [buscaPN, setBuscaPN] = useState("");
  const [pedidosPN, setPedidosPN] = useState(null); // null = busca por PN inativa
  const [buscandoPN, setBuscandoPN] = useState(false);
  const [soAlterados, setSoAlterados] = useState(false); // pedidos alterados pelo vendedor aguardando ciente (16/12/2026)

  // Mantém os filtros ao abrir um pedido e clicar em "Voltar para Estoque"
  // (03/11/2026) — guardados só nesta aba do navegador (sessionStorage).
  const [filtrosRestaurados, setFiltrosRestaurados] = useState(false);
  useEffect(() => {
    try {
      const salvo = JSON.parse(sessionStorage.getItem("estoque-filtros") || "null");
      if (salvo) {
        if (salvo.buscaCliente !== undefined) setBuscaCliente(salvo.buscaCliente);
        if (salvo.buscaPN !== undefined) setBuscaPN(salvo.buscaPN);
        if (salvo.filtro !== undefined) setFiltro(salvo.filtro);
        if (salvo.periodo) setPeriodo(salvo.periodo);
        if (salvo.semanaEscolhida) setSemanaEscolhida(salvo.semanaEscolhida);
        if (salvo.mesEscolhido) setMesEscolhido(salvo.mesEscolhido);
        if (salvo.deEscolhido !== undefined) setDeEscolhido(salvo.deEscolhido);
        if (salvo.ateEscolhido !== undefined) setAteEscolhido(salvo.ateEscolhido);
      }
    } catch (e) {}
    setFiltrosRestaurados(true);
  }, []);
  useEffect(() => {
    if (!filtrosRestaurados) return;
    try {
      sessionStorage.setItem("estoque-filtros", JSON.stringify({ buscaCliente, buscaPN, filtro, periodo, semanaEscolhida, mesEscolhido, deEscolhido, ateEscolhido }));
    } catch (e) {}
  }, [filtrosRestaurados, buscaCliente, buscaPN, filtro, periodo, semanaEscolhida, mesEscolhido, deEscolhido, ateEscolhido]);

  // busca por Part Number (a partir de 3 caracteres, com pequeno atraso)
  useEffect(() => {
    const termo = buscaPN.trim().toUpperCase().replace(/\s+/g, "");
    if (termo.length < 3) { setPedidosPN(null); setBuscandoPN(false); return; }
    setBuscandoPN(true);
    const t = setTimeout(async () => {
      const unidadeAtiva = getUnidadeAtiva();
      let q = supabase
        .from("orcamento_itens")
        .select("id, orcamento_id, codigo, modelo, qtd, no_entrega, liberado, indisponivel, orcamentos!inner(id, numero_unidade, criado_em, valor_total, status, parcial, pedido_pai_id, sem_pagamento, entregue, valor_herdado_pai, unidade_id, alterado_vendedor_em, alterado_vendedor_ciente_em, alterado_vendedor_por_nome, clientes(nome))")
        .ilike("codigo", `%${termo}%`)
        .limit(2000);
      if (unidadeAtiva) q = q.eq("orcamentos.unidade_id", unidadeAtiva.id);
      const { data } = await q;
      const porPedido = new Map();
      (data || []).forEach((it) => {
        const o = it.orcamentos;
        if (!o) return;
        // pedido entregue aparece no card "Produto Entregue"
        if (!porPedido.has(o.id)) porPedido.set(o.id, { ...o, status: o.entregue ? "Produto Entregue" : o.status, _pecas: [] });
        porPedido.get(o.id)._pecas.push(it);
      });
      const pedidos = Array.from(porPedido.values()).sort((a, b) => new Date(b.criado_em) - new Date(a.criado_em));
      // pagamentos dos pedidos "sem pagamento" que ainda não estão carregados
      const faltam = pedidos.filter((o) => o.sem_pagamento).map((o) => o.id);
      if (faltam.length > 0) {
        const { data: pags } = await supabase.from("pagamentos_orcamento").select("orcamento_id, valor").in("orcamento_id", faltam);
        const soma = {};
        (pags || []).forEach((pg) => { soma[pg.orcamento_id] = (soma[pg.orcamento_id] || 0) + Number(pg.valor || 0); });
        pedidos.forEach((o) => { if (o.sem_pagamento) soma[o.id] = (soma[o.id] || 0) + Number(o.valor_herdado_pai || 0); });
        setPagosPorPedido((atual) => ({ ...atual, ...soma }));
      }
      setPedidosPN(pedidos);
      setBuscandoPN(false);
    }, 350);
    return () => clearTimeout(t);
  }, [buscaPN]);

  useEffect(() => {
    (async () => {
      setPerfil(await getPerfilAtual());
      const unidadeAtiva = getUnidadeAtiva();
      let query = supabase
        .from("orcamentos")
        .select("*, clientes(nome)")
        .neq("status", "Pendente de Análise")
        .eq("entregue", false)
        .order("criado_em", { ascending: false });
      if (unidadeAtiva) query = query.eq("unidade_id", unidadeAtiva.id);
      const { data } = await query;
      setTodosPedidos(data || []);

      const idsPedidos = (data || []).filter((o) => o.sem_pagamento).map((o) => o.id);
      if (idsPedidos.length > 0) {
        const { data: pagamentos } = await supabase.from("pagamentos_orcamento").select("orcamento_id, valor").in("orcamento_id", idsPedidos);
        const soma = {};
        (pagamentos || []).forEach((pg) => { soma[pg.orcamento_id] = (soma[pg.orcamento_id] || 0) + Number(pg.valor || 0); });
        (data || []).forEach((o) => { soma[o.id] = (soma[o.id] || 0) + Number(o.valor_herdado_pai || 0); });
        setPagosPorPedido(soma);
      }
      setCarregando(false);
    })();
  }, []);

  useEffect(() => {
    function fora(e) {
      if (balaoRef.current && !balaoRef.current.contains(e.target)) setPendenciasAbertas(false);
    }
    document.addEventListener("mousedown", fora);
    return () => document.removeEventListener("mousedown", fora);
  }, []);

  const intervalo = useMemo(() => {
    if (periodo === "semana") return calcularSemanaISO(semanaEscolhida);
    if (periodo === "mes") return calcularMesEscolhido(mesEscolhido);
    if (periodo === "personalizado" && (deEscolhido || ateEscolhido)) {
      return {
        de: deEscolhido ? new Date(deEscolhido + "T00:00:00") : new Date(0),
        ate: ateEscolhido ? new Date(ateEscolhido + "T23:59:59") : new Date()
      };
    }
    return null;
  }, [periodo, semanaEscolhida, mesEscolhido, deEscolhido, ateEscolhido]);

  function normaliza(s) {
    return (s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  }

  const lista = useMemo(() => {
    let base = pedidosPN !== null ? pedidosPN : todosPedidos;
    if (intervalo) {
      base = base.filter((o) => {
        const t = new Date(o.criado_em).getTime();
        return t >= intervalo.de.getTime() && t <= intervalo.ate.getTime();
      });
    }
    const termo = normaliza(buscaCliente.trim());
    if (termo) {
      base = base.filter((o) => normaliza(o.clientes?.nome).includes(termo));
    }
    return base;
  }, [todosPedidos, pedidosPN, intervalo, buscaCliente]);

  if (perfil === undefined) {
    return <AppShell titulo="Estoque"><p className="text-muted text-sm">Carregando...</p></AppShell>;
  }

  if (perfil && !["Administrador", "Diretor", "Gerente", "Supervisor", "JM3 Cliente", "Estoque"].includes(perfil.cargo)) {
    return (
      <AppShell titulo="Estoque">
        <div className="card p-8 text-center max-w-md mx-auto mt-10">
          <ShieldAlert className="mx-auto mb-3 text-danger" size={28} />
          <p className="font-display font-semibold mb-1">Acesso restrito</p>
          <p className="text-sm text-muted">Só Administrador, Diretor, Gerente, Supervisor e Estoque acessam esta página.</p>
        </div>
      </AppShell>
    );
  }

  const contagem = {};
  const somaValor = {};
  ORDEM_STATUS.forEach((s) => { contagem[s] = 0; somaValor[s] = 0; });
  lista.forEach((o) => {
    if (contagem[o.status] !== undefined) {
      contagem[o.status]++;
      somaValor[o.status] += Number(o.valor_total || 0);
    }
  });
  const rejeitados = lista.filter((o) => o.status === "Rejeitado").length;
  const pendencias = lista.filter((o) => o.parcial || o.pedido_pai_id);

  const ehAlteradoPendente = (o) => !!o.alterado_vendedor_em && !o.alterado_vendedor_ciente_em;
  const alteradosPendentes = lista.filter(ehAlteradoPendente);
  const filtrados = (filtro ? lista.filter((o) => o.status === filtro) : lista).filter((o) => !soAlterados || ehAlteradoPendente(o));

  return (
    <AppShell titulo="Estoque">
      <div className="flex items-center justify-between flex-wrap gap-3 mb-4">
        <div className="flex items-center gap-2 flex-wrap">
          <div className="relative">
            <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted" />
            <input
              type="text"
              className="field-input py-1.5 pl-7 pr-7 text-xs w-56"
              placeholder="Buscar por cliente..."
              value={buscaCliente}
              onChange={(e) => setBuscaCliente(e.target.value)}
            />
            {buscaCliente && (
              <button
                onClick={() => setBuscaCliente("")}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-muted hover:text-ink"
                title="Limpar busca"
              >
                <X size={13} />
              </button>
            )}
          </div>
          <div className="relative">
            <Cpu size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted" />
            <input
              type="text"
              className="field-input py-1.5 pl-7 pr-7 text-xs w-56 font-mono"
              placeholder="Buscar por Part Number..."
              value={buscaPN}
              onChange={(e) => setBuscaPN(e.target.value)}
              title="Mostra todos os pedidos (inclusive entregues e cancelados) que têm essa peça"
            />
            {buscaPN && (
              <button
                onClick={() => setBuscaPN("")}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-muted hover:text-ink"
                title="Limpar busca por Part Number"
              >
                <X size={13} />
              </button>
            )}
          </div>
          {[
            { id: "todos", label: "Todos" },
            { id: "semana", label: "Semana" },
            { id: "mes", label: "Mês" },
            { id: "personalizado", label: "Período" }
          ].map((p) => (
            <button key={p.id} onClick={() => setPeriodo(p.id)} className={`chip ${periodo === p.id ? "chip-active" : ""}`}>
              {p.label}
            </button>
          ))}
          {periodo === "semana" && (
            <input type="week" className="field-input py-1.5 text-xs" value={semanaEscolhida} onChange={(e) => setSemanaEscolhida(e.target.value)} />
          )}
          {periodo === "mes" && (
            <input type="month" className="field-input py-1.5 text-xs" value={mesEscolhido} onChange={(e) => setMesEscolhido(e.target.value)} />
          )}
          {periodo === "personalizado" && (
            <div className="flex items-center gap-1.5">
              <input type="date" className="field-input py-1.5 text-xs" value={deEscolhido} onChange={(e) => setDeEscolhido(e.target.value)} />
              <span className="text-xs text-muted">até</span>
              <input type="date" className="field-input py-1.5 text-xs" value={ateEscolhido} onChange={(e) => setAteEscolhido(e.target.value)} />
            </div>
          )}
          <button className="btn-secondary text-xs py-2" onClick={() => router.push("/estoque/pedidos")}>
            <FileBarChart size={13} />
            Relatório completo
          </button>
        </div>

        {pendencias.length > 0 && (
          <div className="relative" ref={balaoRef}>
            <button
              onClick={() => setPendenciasAbertas((v) => !v)}
              className="flex items-center gap-2 pl-2.5 pr-3 py-1.5 rounded-full border border-line text-xs font-medium hover:bg-canvas"
            >
              <span className="relative w-2.5 h-2.5 rounded-full shrink-0" style={{ background: "#E1614F" }}>
                <span className="absolute inset-0 rounded-full animate-ping" style={{ background: "#E1614F", opacity: 0.7 }} />
              </span>
              {pendencias.length} pendência(s) de liberação parcial
            </button>

            {pendenciasAbertas && (
              <div className="absolute right-0 top-10 z-40 card w-96 shadow-2xl p-3">
                <p className="text-xs font-semibold text-muted px-1 mb-1.5">Pedidos com pendência</p>
                <div className="max-h-72 overflow-auto space-y-1">
                  {pendencias.map((o) => (
                    <button
                      key={o.id}
                      onClick={() => { setPendenciasAbertas(false); router.push(`/estoque/${o.id}`); }}
                      className="w-full text-left flex items-center justify-between text-xs px-2.5 py-2 rounded-lg hover:bg-canvas"
                    >
                      <span>
                        Pedido #{o.numero_unidade} — {o.clientes?.nome || "—"}{" "}
                        {o.pedido_pai_id ? (
                          <span className="text-muted block">peça pendente de outro pedido</span>
                        ) : (
                          <span className="text-muted block">liberado parcialmente, aguardando o restante</span>
                        )}
                      </span>
                      <span className="text-[10px] font-mono px-2 py-0.5 rounded shrink-0" style={{ background: (CORES_STATUS[o.status] || {}).bg, color: (CORES_STATUS[o.status] || {}).fg }}>
                        {o.status}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="card p-5 mb-4 overflow-x-auto">
        <p className="font-display font-semibold text-[15px] mb-4">Linha do tempo dos pedidos</p>
        <div className="flex items-stretch gap-1 min-w-[900px]">
          {ORDEM_STATUS.map((s, i) => {
            const cor = CORES_STATUS[s];
            const Icone = ICONES_STATUS[s];
            const ativo = filtro === s;
            return (
              <div key={s} className="flex items-center flex-1">
                <button
                  onClick={() => setFiltro(ativo ? null : s)}
                  className="flex-1 rounded-xl p-3.5 text-center transition hover:-translate-y-0.5"
                  style={{
                    background: ativo ? cor.fg : cor.bg,
                    color: ativo ? "#fff" : cor.fg,
                    outline: ativo ? `2px solid ${cor.fg}` : "none",
                    outlineOffset: "2px",
                    boxShadow: ativo ? "0 4px 10px rgba(0,0,0,0.12)" : "0 1px 0 rgba(0,0,0,0.04), 0 2px 4px rgba(20,24,31,0.05)"
                  }}
                >
                  <div
                    className="w-9 h-9 rounded-full flex items-center justify-center mx-auto mb-2"
                    style={{ background: ativo ? "rgba(255,255,255,0.25)" : "rgba(255,255,255,0.6)" }}
                  >
                    <Icone size={17} />
                  </div>
                  <div className="font-mono font-bold text-xl">{contagem[s]}</div>
                  <div className="text-[10px] leading-tight mt-1">{s}</div>
                  <div className="text-[9.5px] font-mono opacity-80 mt-0.5">{fmtBRLCompacto(somaValor[s])}</div>
                </button>
                {i < ORDEM_STATUS.length - 1 && <ChevronRight size={16} className="text-muted mx-0.5 shrink-0" />}
              </div>
            );
          })}
        </div>
        {rejeitados > 0 && (
          <button
            onClick={() => setFiltro(filtro === "Rejeitado" ? null : "Rejeitado")}
            className="mt-3 text-xs font-mono px-3 py-1.5 rounded-full"
            style={{
              background: filtro === "Rejeitado" ? "var(--danger)" : "var(--danger-soft)",
              color: filtro === "Rejeitado" ? "#fff" : "var(--danger)"
            }}
          >
            {rejeitados} rejeitado(s)
          </button>
        )}
      </div>

      {alteradosPendentes.length > 0 && (
        <button
          onClick={() => setSoAlterados((v) => !v)}
          className="selo-alterado-vendedor w-full rounded-lg px-3 py-2 mb-3 text-xs font-semibold flex items-center gap-2 text-left"
          title="Mostrar só os pedidos alterados pelo vendedor que ainda não tiveram ciente"
        >
          <UserCog size={15} className="icone-alterado-vendedor" />
          {alteradosPendentes.length} pedido(s) alterado(s) pelo vendedor aguardando ciente do Estoque
          <span className="ml-auto underline">{soAlterados ? "Mostrar todos" : "Ver só esses"}</span>
        </button>
      )}

      <div className="flex justify-between items-center mb-3">
        <p className="text-sm text-muted">
          {pedidosPN !== null
            ? <>{buscandoPN ? "Buscando..." : `${filtrados.length} pedido(s) com a peça "${buscaPN.trim().toUpperCase()}" (todos os status)`} {filtro ? `— "${filtro}"` : ""}</>
            : buscandoPN
              ? "Buscando peça..."
              : <>{filtrados.length} pedido(s) em andamento {filtro ? `— "${filtro}"` : ""}</>}
        </p>
        {filtro && <button className="text-xs" style={{ color: "var(--accent)" }} onClick={() => setFiltro(null)}>Limpar filtro</button>}
      </div>

      <div className="card overflow-hidden">
        {carregando ? (
          <p className="text-sm text-muted p-6">Carregando...</p>
        ) : filtrados.length === 0 ? (
          <p className="text-sm text-muted p-6 text-center">{pedidosPN !== null ? "Nenhum pedido com essa peça." : "Nenhum pedido em andamento aqui."}</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-canvas border-b border-line text-[10.5px] uppercase tracking-wide text-muted font-mono">
                <th className="text-left px-4 py-2.5">#</th>
                <th className="text-left px-4 py-2.5">Cliente</th>
                {pedidosPN !== null && <th className="text-left px-4 py-2.5">Peça encontrada</th>}
                <th className="text-left px-4 py-2.5">Data</th>
                <th className="text-right px-4 py-2.5">Total</th>
                <th className="text-left px-4 py-2.5">Status</th>
              </tr>
            </thead>
            <tbody>
              {filtrados.map((o) => {
                const cor = CORES_STATUS[o.status] || { bg: "rgba(139,147,161,0.14)", fg: "#5D6572" };
                const IconeStatus = ICONES_STATUS[o.status];
                return (
                  <tr
                    key={o.id}
                    className={`border-b border-line last:border-0 hover:bg-canvas cursor-pointer ${ehAlteradoPendente(o) ? "linha-alterada-vendedor" : ""}`}
                    onClick={() => router.push(`/estoque/${o.id}`)}
                  >
                    <td className="px-4 py-2.5 font-mono text-muted">#{o.numero_unidade}</td>
                    <td className="px-4 py-2.5 font-medium">
                      {o.clientes?.nome || "—"}
                      {ehAlteradoPendente(o) && (
                        <span className="ml-2 text-[9.5px] font-mono font-bold px-1.5 py-0.5 rounded inline-flex items-center gap-1 selo-alterado-vendedor" title={`Alterado por ${o.alterado_vendedor_por_nome || "vendedor"} — abra o pedido e dê ciente`}>
                          <UserCog size={10} className="icone-alterado-vendedor" />
                          ALTERADO PELO VENDEDOR
                        </span>
                      )}
                      {(o.parcial || o.pedido_pai_id) && (
                        <span className="ml-2 text-[9.5px] font-mono font-bold px-1.5 py-0.5 rounded" style={{ background: "rgba(232,163,61,0.14)", color: "#C2801F" }}>
                          PARCIAL
                        </span>
                      )}
                      {o.sem_pagamento && (() => {
                        const r = rotuloPagamentoPendente(pagosPorPedido[o.id] || 0);
                        return (
                          <span className="ml-2 text-[9.5px] font-mono font-bold px-1.5 py-0.5 rounded" style={{ background: r.bg, color: r.fg }}>
                            {r.texto}
                          </span>
                        );
                      })()}
                    </td>
                    {pedidosPN !== null && (
                      <td className="px-4 py-2.5">
                        {(o._pecas || []).map((it) => (
                          <div key={it.id} className="text-xs font-mono leading-5">
                            <span className="font-semibold" style={{ color: "var(--accent)" }}>{it.codigo}</span>
                            <span className="text-muted"> · {it.qtd} un.</span>
                            {it.indisponivel ? (
                              <span className="text-danger"> · indisponível</span>
                            ) : it.no_entrega ? (
                              <span className="text-muted"> · Delivery {it.no_entrega}{it.liberado ? " (liberada)" : ""}</span>
                            ) : (
                              <span className="text-muted"> · sem Delivery</span>
                            )}
                          </div>
                        ))}
                      </td>
                    )}
                    <td className="px-4 py-2.5 text-muted">{new Date(o.criado_em).toLocaleDateString("pt-BR")}</td>
                    <td className="px-4 py-2.5 text-right font-mono font-semibold">{fmtBRL(o.valor_total)}</td>
                    <td className="px-4 py-2.5">
                      <span className="text-[10.5px] font-mono font-bold px-2 py-0.5 rounded inline-flex items-center gap-1.5" style={{ background: cor.bg, color: cor.fg }}>
                        {IconeStatus && <IconeStatus size={11} />}
                        {o.status}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </AppShell>
  );
}

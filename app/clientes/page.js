"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { UserPlus, Search, ShieldAlert, Building2, User, ArrowRightLeft } from "lucide-react";
import { supabase, getPerfilAtual } from "../../lib/supabaseClient";
import AppShell from "../../components/AppShell";
import { getUnidadeAtiva } from "../../lib/unidade";
import Modal from "../../components/Modal";
import { registrarAuditoria } from "../../lib/auditoria";

const CARGOS_TRANSFERIR_CLIENTES = ["Administrador", "Diretor", "Gerente"];

function normKey(s) {
  return String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase();
}

export default function ClientesPage() {
  const router = useRouter();
  const [perfil, setPerfil] = useState(undefined);
  const [lista, setLista] = useState([]);
  const [carregando, setCarregando] = useState(true);
  const [termo, setTermo] = useState("");
  const [recarregar, setRecarregar] = useState(0);

  // Transferência de clientes (02/12/2026)
  const [transfAberta, setTransfAberta] = useState(false);
  const [transfOrigem, setTransfOrigem] = useState("");
  const [transfDestino, setTransfDestino] = useState("");
  const [transfSelecionados, setTransfSelecionados] = useState({});
  const [transfMotivo, setTransfMotivo] = useState("");
  const [transfVendedoresUnidade, setTransfVendedoresUnidade] = useState([]);
  const [transfSalvando, setTransfSalvando] = useState(false);
  const [transfErro, setTransfErro] = useState("");
  const [transfOk, setTransfOk] = useState("");

  useEffect(() => {
    (async () => {
      const p = await getPerfilAtual();
      setPerfil(p);
      const unidadeAtiva = getUnidadeAtiva();
      let query = supabase
        .from("clientes")
        .select("*, perfis!clientes_vendedor_id_fkey(nome)")
        .order("nome");
      // JM3 Cliente é sempre preso a um único cliente (a RLS já garante
      // isso sozinha) — o filtro de vendedor/unidade abaixo é só pra
      // reduzir a lista pros outros cargos, não faz sentido pra ele.
      // (02/12/2026) o cliente pertence a uma unidade: mostra só os da
      // unidade ativa (e os que ainda estão sem unidade, pra serem ajustados)
      if (unidadeAtiva && p?.cargo !== "JM3 Cliente") {
        query = query.or(`unidade_id.eq.${unidadeAtiva.id},unidade_id.is.null`);
      }
      const { data } = await query;
      setLista(data || []);
      setCarregando(false);
    })();
  }, [recarregar]);

  const podeTransferir = CARGOS_TRANSFERIR_CLIENTES.includes(perfil?.cargo);
  const unidadeAtivaNome = getUnidadeAtiva()?.nome || "";

  async function abrirTransferencia() {
    setTransfOrigem("");
    setTransfDestino("");
    setTransfSelecionados({});
    setTransfMotivo("");
    setTransfErro("");
    setTransfOk("");
    setTransfAberta(true);
    const unidadeAtiva = getUnidadeAtiva();
    if (!unidadeAtiva) return;
    const { data: vinculos } = await supabase.from("perfis_unidades").select("perfil_id").eq("unidade_id", unidadeAtiva.id);
    const ids = (vinculos || []).map((v) => v.perfil_id);
    if (ids.length === 0) { setTransfVendedoresUnidade([]); return; }
    const { data: vends } = await supabase.from("perfis").select("id, nome").eq("cargo", "Vendedor").in("id", ids).order("nome");
    setTransfVendedoresUnidade(vends || []);
  }

  // vendedores que hoje têm clientes desta unidade (origem da transferência)
  const vendedoresComClientes = Array.from(
    new Map(lista.filter((c) => c.vendedor_id && c.unidade_id).map((c) => [c.vendedor_id, c.perfis?.nome || "—"])).entries()
  ).sort((a, b) => a[1].localeCompare(b[1]));
  const clientesDaOrigem = lista.filter((c) => c.unidade_id && c.vendedor_id === transfOrigem);
  const idsTransferir = clientesDaOrigem.filter((c) => transfSelecionados[c.id] !== false).map((c) => c.id);

  async function confirmarTransferencia() {
    setTransfErro("");
    if (!transfOrigem || !transfDestino) { setTransfErro("Escolha o vendedor de origem e o de destino."); return; }
    if (transfOrigem === transfDestino) { setTransfErro("Origem e destino são o mesmo vendedor."); return; }
    if (idsTransferir.length === 0) { setTransfErro("Selecione ao menos um cliente."); return; }
    setTransfSalvando(true);
    const { data, error } = await supabase.rpc("transferir_clientes", {
      p_clientes: idsTransferir,
      p_destino: transfDestino,
      p_motivo: transfMotivo || null
    });
    setTransfSalvando(false);
    if (error) { setTransfErro(error.message); return; }
    const nomeOrigem = vendedoresComClientes.find(([id]) => id === transfOrigem)?.[1] || "";
    const nomeDestino = transfVendedoresUnidade.find((v) => v.id === transfDestino)?.nome || "";
    await registrarAuditoria({
      tipoEvento: "edicao",
      entidade: "clientes",
      entidadeId: null,
      descricao: `Transferência de ${data || 0} cliente(s) de ${nomeOrigem} para ${nomeDestino} (${unidadeAtivaNome})${transfMotivo ? ` — ${transfMotivo}` : ""}.`
    });
    setTransfOk(`${data || 0} cliente(s) transferido(s) para ${nomeDestino}.`);
    setRecarregar((n) => n + 1);
  }

  if (perfil === undefined) {
    return <AppShell titulo="Clientes"><p className="text-muted text-sm">Carregando...</p></AppShell>;
  }

  if (perfil && !["Administrador", "Diretor", "Gerente", "Supervisor", "JM3 Cliente", "Vendedor"].includes(perfil.cargo)) {
    return (
      <AppShell titulo="Clientes">
        <div className="card p-8 text-center max-w-md mx-auto mt-10">
          <ShieldAlert className="mx-auto mb-3 text-danger" size={28} />
          <p className="font-display font-semibold mb-1">Acesso restrito</p>
          <p className="text-sm text-muted">Você não tem permissão para ver esta página.</p>
        </div>
      </AppShell>
    );
  }

  const filtrados = lista.filter((c) => {
    const t = normKey(termo);
    if (!t) return true;
    return (
      normKey(c.nome).includes(t) ||
      normKey(c.nome_fantasia).includes(t) ||
      normKey(c.cpf).includes(t) ||
      normKey(c.cnpj).includes(t) ||
      normKey(c.celular).includes(t) ||
      normKey(c.perfis?.nome).includes(t)
    );
  });

  return (
    <AppShell titulo="Clientes">
      <div className="flex justify-between items-center mb-4 gap-3 flex-wrap">
        <div className="flex-1 min-w-[240px] relative">
          <Search size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-muted pointer-events-none" />
          <input
            className="field-input pl-10"
            placeholder="Buscar por nome, CPF, CNPJ, celular ou vendedor..."
            value={termo}
            onChange={(e) => setTermo(e.target.value)}
          />
        </div>
        {podeTransferir && (
          <button className="btn-secondary" onClick={abrirTransferencia}>
            <ArrowRightLeft size={16} />
            Transferir clientes
          </button>
        )}
        {perfil?.cargo !== "JM3 Cliente" && (
          <button className="btn-primary" onClick={() => router.push("/clientes/novo")}>
            <UserPlus size={16} />
            Novo cliente
          </button>
        )}
      </div>

      <p className="text-sm text-muted mb-3">{filtrados.length} cliente(s)</p>

      <div className="card overflow-hidden">
        {carregando ? (
          <p className="text-sm text-muted p-6">Carregando...</p>
        ) : filtrados.length === 0 ? (
          <p className="text-sm text-muted p-6 text-center">Nenhum cliente encontrado.</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-canvas border-b border-line text-[10.5px] uppercase tracking-wide text-muted font-mono">
                <th className="text-left px-4 py-2.5">Nome</th>
                <th className="text-left px-4 py-2.5">Documento</th>
                <th className="text-left px-4 py-2.5">Contato</th>
                <th className="text-left px-4 py-2.5">Vendedor</th>
                <th className="text-left px-4 py-2.5">Categoria</th>
                <th className="text-left px-4 py-2.5">Status</th>
              </tr>
            </thead>
            <tbody>
              {filtrados.map((c) => (
                <tr
                  key={c.id}
                  className="border-b border-line last:border-0 hover:bg-canvas cursor-pointer"
                  onClick={() => router.push(`/clientes/${c.id}`)}
                >
                  <td className="px-4 py-2.5 font-medium">
                    <div className="flex items-center gap-2">
                      {c.tipo_pessoa === "juridica" ? <Building2 size={14} className="text-muted" /> : <User size={14} className="text-muted" />}
                      {c.nome}
                      {!c.unidade_id && (
                        <span className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded" style={{ background: "var(--danger-soft)", color: "var(--danger)" }} title="Abra o cliente e defina a unidade">
                          SEM UNIDADE
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="px-4 py-2.5 font-mono text-muted">{c.tipo_pessoa === "juridica" ? c.cnpj : c.cpf}</td>
                  <td className="px-4 py-2.5 text-muted">{c.celular || c.email || "—"}</td>
                  <td className="px-4 py-2.5 text-muted">{c.perfis?.nome || "—"}</td>
                  <td className="px-4 py-2.5">{c.categoria || "—"}</td>
                  <td className="px-4 py-2.5">
                    <span
                      className="text-[10.5px] font-mono font-bold px-2 py-0.5 rounded"
                      style={{
                        background: c.status === "Ativo" ? "rgba(63,167,150,0.14)" : c.status === "Bloqueado" ? "var(--danger-soft)" : "var(--canvas)",
                        color: c.status === "Ativo" ? "#2C7C6E" : c.status === "Bloqueado" ? "var(--danger)" : "var(--muted)"
                      }}
                    >
                      {c.status}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <Modal
        open={transfAberta}
        onClose={() => setTransfAberta(false)}
        title={`Transferir clientes — ${unidadeAtivaNome}`}
        tamanho="lg"
        footer={transfOk ? (
          <button className="btn-primary" onClick={() => setTransfAberta(false)}>Fechar</button>
        ) : (
          <>
            <button className="btn-secondary" onClick={() => setTransfAberta(false)}>Cancelar</button>
            <button className="btn-primary" disabled={transfSalvando || idsTransferir.length === 0 || !transfDestino} onClick={confirmarTransferencia}>
              {transfSalvando ? "Transferindo..." : `Transferir ${idsTransferir.length} cliente(s)`}
            </button>
          </>
        )}
      >
        {transfOk ? (
          <p className="text-sm" style={{ color: "#2C7C6E" }}>{transfOk}</p>
        ) : (
          <div className="space-y-4">
            <p className="text-xs text-muted">
              Os clientes continuam nesta unidade; muda só o vendedor que atende. Pedidos e comissões já feitos ficam com o vendedor anterior.
              O vendedor de destino precisa ter acesso a esta unidade (Sistema &gt; Usuários).
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="field-label">De (vendedor atual)</label>
                <select className="field-input" value={transfOrigem} onChange={(e) => { setTransfOrigem(e.target.value); setTransfSelecionados({}); }}>
                  <option value="">-</option>
                  {vendedoresComClientes.map(([id, nome]) => (
                    <option key={id} value={id}>{nome} ({lista.filter((c) => c.unidade_id && c.vendedor_id === id).length})</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="field-label">Para (novo vendedor)</label>
                <select className="field-input" value={transfDestino} onChange={(e) => setTransfDestino(e.target.value)}>
                  <option value="">-</option>
                  {transfVendedoresUnidade.filter((v) => v.id !== transfOrigem).map((v) => (
                    <option key={v.id} value={v.id}>{v.nome}</option>
                  ))}
                </select>
                {transfVendedoresUnidade.length === 0 && (
                  <p className="text-[11px] text-muted mt-1">Nenhum vendedor com acesso a esta unidade.</p>
                )}
              </div>
            </div>
            {transfOrigem && (
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="field-label mb-0">Clientes ({idsTransferir.length} de {clientesDaOrigem.length})</label>
                  <div className="flex gap-3 text-xs">
                    <button type="button" className="text-ink underline hover:opacity-70" onClick={() => setTransfSelecionados({})}>Marcar todos</button>
                    <button type="button" className="text-ink underline hover:opacity-70" onClick={() => setTransfSelecionados(Object.fromEntries(clientesDaOrigem.map((c) => [c.id, false])))}>Desmarcar todos</button>
                  </div>
                </div>
                <div className="border border-line rounded-lg max-h-64 overflow-auto">
                  {clientesDaOrigem.map((c) => (
                    <label key={c.id} className="flex items-center gap-2 px-3 py-2 border-b border-line last:border-0 text-sm cursor-pointer hover:bg-canvas">
                      <input
                        type="checkbox"
                        checked={transfSelecionados[c.id] !== false}
                        onChange={(e) => setTransfSelecionados((s) => ({ ...s, [c.id]: e.target.checked }))}
                      />
                      <span className="flex-1">{c.nome}</span>
                      <span className="font-mono text-xs text-muted">{c.tipo_pessoa === "juridica" ? c.cnpj : c.cpf}</span>
                    </label>
                  ))}
                </div>
              </div>
            )}
            <div>
              <label className="field-label">Motivo (opcional)</label>
              <input className="field-input" value={transfMotivo} onChange={(e) => setTransfMotivo(e.target.value)} placeholder="Ex.: Luiz de férias / mudança de carteira" />
            </div>
            {transfErro && <p className="text-sm text-danger">{transfErro}</p>}
          </div>
        )}
      </Modal>
    </AppShell>
  );
}

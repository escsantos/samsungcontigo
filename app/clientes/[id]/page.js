"use client";
import { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { ArrowLeft, ShieldAlert, Trash2 } from "lucide-react";
import { supabase, getPerfilAtual } from "../../../lib/supabaseClient";
import AppShell from "../../../components/AppShell";
import ClienteForm from "../../../components/ClienteForm";
import Modal from "../../../components/Modal";
import { registrarAuditoria } from "../../../lib/auditoria";

// vendedores com acesso à unidade (02/12/2026: o cliente é da unidade)
async function vendedoresDaUnidade(unidadeId) {
  if (!unidadeId) {
    const { data } = await supabase.from("perfis").select("id, nome").eq("cargo", "Vendedor").order("nome");
    return data || [];
  }
  const { data: vinculos } = await supabase.from("perfis_unidades").select("perfil_id").eq("unidade_id", unidadeId);
  const ids = (vinculos || []).map((v) => v.perfil_id);
  if (ids.length === 0) return [];
  const { data } = await supabase.from("perfis").select("id, nome").eq("cargo", "Vendedor").in("id", ids).order("nome");
  return data || [];
}

// quem pode mudar o cliente de unidade
const CARGOS_MUDAR_UNIDADE_CLIENTE = ["Administrador", "Diretor"];

export default function EditarClientePage() {
  const { id } = useParams();
  const router = useRouter();
  const [perfil, setPerfil] = useState(undefined);
  const [cliente, setCliente] = useState(undefined);
  const [vendedores, setVendedores] = useState([]);
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState("");
  const [sucesso, setSucesso] = useState(false);
  const [confirmarExcluir, setConfirmarExcluir] = useState(false);
  const [unidades, setUnidades] = useState([]);
  const [unidadeCliente, setUnidadeCliente] = useState("");

  useEffect(() => {
    (async () => {
      setPerfil(await getPerfilAtual());
      const { data } = await supabase.from("clientes").select("*").eq("id", id).single();
      setCliente(data);
      setUnidadeCliente(data?.unidade_id ? String(data.unidade_id) : "");
      const { data: unids } = await supabase.from("unidades").select("id, nome").eq("ativo", true).order("nome");
      setUnidades(unids || []);
      let vend = await vendedoresDaUnidade(data?.unidade_id);
      // mantém o vendedor atual na lista, mesmo sem acesso à unidade
      if (data?.vendedor_id && !vend.some((v) => v.id === data.vendedor_id)) {
        const { data: atual } = await supabase.from("perfis").select("id, nome").eq("id", data.vendedor_id).maybeSingle();
        if (atual) vend = [...vend, { ...atual, nome: `${atual.nome} (sem acesso à unidade)` }];
      }
      setVendedores(vend);
    })();
  }, [id]);

  async function salvar(dados) {
    setErro("");
    setSalvando(true);
    const payload = { ...dados };
    delete payload.id;
    delete payload.criado_em;
    delete payload.criado_por;
    if (!payload.vendedor_id) payload.vendedor_id = null;
    if (!payload.data_nascimento) payload.data_nascimento = null;
    delete payload.unidade_id;
    if (CARGOS_MUDAR_UNIDADE_CLIENTE.includes(perfil?.cargo) || !cliente?.unidade_id) {
      payload.unidade_id = unidadeCliente ? Number(unidadeCliente) : null;
    }

    const { error } = await supabase.from("clientes").update(payload).eq("id", id);
    setSalvando(false);
    if (error) {
      if (error.message.includes("idx_clientes_cpf")) setErro("Já existe um cliente cadastrado com esse CPF.");
      else if (error.message.includes("idx_clientes_cnpj")) setErro("Já existe um cliente cadastrado com esse CNPJ.");
      else setErro("Não consegui salvar: " + error.message);
      return;
    }
    await registrarAuditoria({
      tipoEvento: "edicao",
      entidade: "clientes",
      entidadeId: id,
      descricao: `Cliente editado: ${dados.nome}.`
    });
    setSucesso(true);
  }

  async function excluir() {
    await registrarAuditoria({
      tipoEvento: "exclusao",
      entidade: "clientes",
      entidadeId: id,
      descricao: `Cliente excluído: ${cliente?.nome || ""}.`
    });
    await supabase.from("clientes").delete().eq("id", id);
    router.push("/clientes");
  }

  if (perfil === undefined || cliente === undefined) {
    return <AppShell titulo="Cliente"><p className="text-muted text-sm">Carregando...</p></AppShell>;
  }

  if (perfil && !["Administrador", "Diretor", "Gerente", "Supervisor", "JM3 Cliente", "Vendedor"].includes(perfil.cargo)) {
    return (
      <AppShell titulo="Cliente">
        <div className="card p-8 text-center max-w-md mx-auto mt-10">
          <ShieldAlert className="mx-auto mb-3 text-danger" size={28} />
          <p className="font-display font-semibold mb-1">Acesso restrito</p>
          <p className="text-sm text-muted">Você não tem permissão para ver esta página.</p>
        </div>
      </AppShell>
    );
  }

  if (!cliente) {
    return (
      <AppShell titulo="Cliente">
        <p className="text-sm text-muted">Cliente não encontrado.</p>
      </AppShell>
    );
  }

  const somenteLeitura = perfil?.cargo === "JM3 Cliente";

  return (
    <AppShell titulo={somenteLeitura ? "Cliente" : "Editar Cliente"}>
      <div className="flex justify-between items-center mb-4">
        <button onClick={() => router.push("/clientes")} className="flex items-center gap-1.5 text-sm text-muted hover:text-ink">
          <ArrowLeft size={15} />
          Voltar para Clientes
        </button>
        {!somenteLeitura && (
          <button onClick={() => setConfirmarExcluir(true)} className="flex items-center gap-1.5 text-sm text-danger hover:opacity-80">
            <Trash2 size={15} />
            Excluir cliente
          </button>
        )}
      </div>
      {somenteLeitura && (
        <p className="text-xs text-muted mb-3">Você tem acesso somente para visualização a este cadastro.</p>
      )}
      <div className="max-w-3xl">
        <fieldset disabled={somenteLeitura} className={somenteLeitura ? "opacity-80" : undefined}>
          {!somenteLeitura && (
            <div className="card p-4 mb-4 flex flex-wrap items-center gap-3">
              <label className="field-label mb-0">Unidade do cliente</label>
              {CARGOS_MUDAR_UNIDADE_CLIENTE.includes(perfil?.cargo) || !cliente.unidade_id ? (
                <select className="field-input max-w-xs" value={unidadeCliente} onChange={(e) => setUnidadeCliente(e.target.value)}>
                  <option value="">— sem unidade —</option>
                  {unidades.map((u) => <option key={u.id} value={u.id}>{u.nome}</option>)}
                </select>
              ) : (
                <span className="font-semibold text-sm">{unidades.find((u) => u.id === cliente.unidade_id)?.nome || "—"}</span>
              )}
              <span className="text-xs text-muted">O cliente aparece só nesta unidade. Salve no botão do formulário abaixo.</span>
            </div>
          )}
          <ClienteForm inicial={cliente} vendedores={vendedores} onSalvar={salvar} salvando={salvando} onErro={setErro} />
        </fieldset>
      </div>

      <Modal
        open={!!erro}
        onClose={() => setErro("")}
        title="Não foi possível salvar"
        footer={<button className="btn-primary" onClick={() => setErro("")}>Entendi</button>}
      >
        <p className="text-sm text-muted">{erro}</p>
      </Modal>

      <Modal
        open={sucesso}
        onClose={() => router.push("/clientes")}
        title="Alterações salvas!"
        footer={<button className="btn-primary" onClick={() => router.push("/clientes")}>Voltar para Clientes</button>}
      >
        <p className="text-sm text-muted">Os dados de {cliente.nome} foram atualizados.</p>
      </Modal>

      <Modal
        open={confirmarExcluir}
        onClose={() => setConfirmarExcluir(false)}
        title="Excluir cliente?"
        footer={
          <>
            <button className="btn-secondary" onClick={() => setConfirmarExcluir(false)}>Cancelar</button>
            <button className="btn-primary" onClick={excluir}>Excluir</button>
          </>
        }
      >
        <p className="text-sm text-muted">Isso vai excluir permanentemente <b>{cliente.nome}</b>. Essa ação não pode ser desfeita.</p>
      </Modal>
    </AppShell>
  );
}

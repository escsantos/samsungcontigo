// Excel com as peças de um pedido/orçamento (09/12/2026).
// Usado na tela do Orçamento e no detalhe do pedido no Estoque.
// Custo/imposto/lucro só saem para quem já vê custo na tela (mostrarCusto).
import * as XLSX from "xlsx";

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

export function situacaoPeca(i) {
  if (i.indisponivel) return "Indisponível Samsung";
  if (i.liberado) return "Liberada";
  if (i.no_entrega) return "Delivery informada";
  return "Aguardando Delivery";
}

export function exportarPecasPedido({ orcamento, itens, mostrarCusto }) {
  const impostoPct = Number(orcamento?.imposto_total || 0);
  const linhas = (itens || []).map((i) => {
    const qtd = Number(i.qtd) || 0;
    const vendaTotal = Number(i.venda_total || 0);
    const desconto = Number(i.desconto_item || 0);
    const liquido = vendaTotal - desconto;
    const base = {
      Pedido: orcamento?.numero_unidade,
      Cliente: orcamento?.clientes?.nome || "",
      "Status do pedido": orcamento?.status || "",
      "Part Number": i.codigo || "",
      Modelo: i.modelo || "",
      Categoria: i.categoria || "",
      Descrição: i.descricao_resumida || i.descricao_peca || "",
      Qtd: qtd
    };
    if (mostrarCusto) {
      const custoTotal = Number(i.custo_unitario || 0) * qtd;
      const imposto = vendaTotal * (impostoPct / 100);
      const lucro = vendaTotal - custoTotal - imposto;
      Object.assign(base, {
        "Custo unit. (R$)": r2(i.custo_unitario),
        "Custo total (R$)": r2(custoTotal),
        "Custo real Delivery unit. (R$)": i.custo_real != null ? r2(i.custo_real) : "",
        "Imposto (R$)": r2(imposto),
        "Lucro (R$)": r2(lucro),
        "Margem (%)": vendaTotal > 0 ? r2((lucro / vendaTotal) * 100) : 0
      });
    }
    Object.assign(base, {
      "Venda unit. (R$)": r2(i.venda_unitario),
      "Venda total (R$)": r2(vendaTotal),
      "Desconto (R$)": r2(desconto),
      "Vlr. c/ desc. (R$)": r2(liquido),
      Delivery: i.no_entrega || "",
      "Situação da peça": situacaoPeca(i),
      "Liberada em": i.liberado_em ? new Date(i.liberado_em).toLocaleDateString("pt-BR") : "",
      "Motivo indisponível": i.indisponivel_motivo || ""
    });
    return base;
  });

  // linha de totais
  if (linhas.length > 0) {
    const soma = (campo) => r2(linhas.reduce((s, l) => s + (Number(l[campo]) || 0), 0));
    const total = { Pedido: "", Cliente: "TOTAL", Qtd: soma("Qtd") };
    if (mostrarCusto) {
      ["Custo total (R$)", "Imposto (R$)", "Lucro (R$)"].forEach((c) => (total[c] = soma(c)));
    }
    ["Venda total (R$)", "Desconto (R$)", "Vlr. c/ desc. (R$)"].forEach((c) => (total[c] = soma(c)));
    linhas.push(total);
  }

  const ws = XLSX.utils.json_to_sheet(linhas);
  const cab = Object.keys(linhas[0] || {});
  ws["!cols"] = cab.map((c) => ({ wch: Math.max(10, Math.min(40, c.length + 2)) }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Peças");
  const cliente = String(orcamento?.clientes?.nome || "").replace(/[^\w\- ]+/g, "").trim().slice(0, 30);
  XLSX.writeFile(wb, `pecas-pedido-${orcamento?.numero_unidade || ""}${cliente ? "-" + cliente : ""}.xlsx`);
}

// Deliveries da Base Peças (lotes_pecas) — chave: Part Number ENVIADO
// ("Peças enviadas" da Base Peças) + nº da Delivery, na unidade ativa (ASC).
// PN em maiúsculas e Delivery sem espaços, como gravado pelo processamento.

export function normalizarPN(codigo) {
  return String(codigo || "").trim().toUpperCase();
}

export function normalizarDelivery(valor) {
  return String(valor || "").replace(/\s+/g, "");
}

export async function buscarLoteDelivery(supabase, { codigo, entrega, ascCod }) {
  const pn = normalizarPN(codigo);
  const nr = normalizarDelivery(entrega);
  if (!pn || !nr) return null;
  const { data } = await supabase
    .from("lotes_pecas").select("*")
    .eq("codigo", pn).eq("no_entrega", nr).eq("asc_cod_origem", ascCod)
    .maybeSingle();
  return data || null;
}

export async function listarDeliveriesDoPN(supabase, { codigo, ascCod }) {
  const pn = normalizarPN(codigo);
  if (!pn) return [];
  const { data } = await supabase
    .from("lotes_pecas").select("no_entrega, valor_unitario, qtd, data_nf, criado_em")
    .eq("asc_cod_origem", ascCod).eq("codigo", pn);
  return data || [];
}

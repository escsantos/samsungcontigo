// INTEGRAÇÃO COM O SISTEMA DE INVENTÁRIO (Smart J.Macedo) — 08/12/2026
// Só LEITURA. O Inventário (tela Custos › Custo Consolidado) consulta o CUSTO DAS PEÇAS dos pedidos ENTREGUES,
// com a mesma conta da tela Relatórios › Resumo daqui: soma de (custo_real × qtd) dos itens, pela data de entrega.
//   GET /api/integracao/custo-pecas?de=aaaa-mm-dd&ate=aaaa-mm-dd[&asc=3197760]
//   cabeçalho: x-chave-integracao: <INTEGRACAO_INVENTARIO_CHAVE>   (variável na Vercel deste projeto)
//   → { unidades: [{ asc, nome }], pedidos: [{ asc, pedido, entregue_em, custo, itens, pago_fabricante }] }
// Não grava nada, não mexe em nenhuma tela nem regra deste sistema.
import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { timingSafeEqual } from "crypto";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

const SEM_CACHE = { "Cache-Control": "no-store, max-age=0" };
const resp = (obj, status = 200) => NextResponse.json(obj, { status, headers: SEM_CACHE });

// limite por IP: 30 chamadas por minuto
const chamadas = new Map();
function excedeu(ip) {
  const agora = Date.now();
  const l = (chamadas.get(ip) || []).filter((t) => agora - t < 60000);
  l.push(agora); chamadas.set(ip, l);
  if (chamadas.size > 5000) chamadas.clear();
  return l.length > 30;
}
function chaveOk(recebida) {
  const certa = process.env.INTEGRACAO_INVENTARIO_CHAVE || "";
  if (certa.length < 24 || !recebida) return false;
  const a = Buffer.from(String(recebida)), b = Buffer.from(certa);
  return a.length === b.length && timingSafeEqual(a, b);
}
const dataOk = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ""));
const r2 = (v) => Math.round(v * 100) / 100;

export async function GET(request) {
  const ip = (request.headers.get("x-forwarded-for") || "").split(",")[0].trim() || "local";
  if (excedeu(ip)) return resp({ erro: "Muitas chamadas. Aguarde 1 minuto." }, 429);
  if (!process.env.INTEGRACAO_INVENTARIO_CHAVE) return resp({ erro: "Integração desligada (falta INTEGRACAO_INVENTARIO_CHAVE na Vercel)." }, 503);
  if (!chaveOk(request.headers.get("x-chave-integracao"))) return resp({ erro: "Chave inválida." }, 401);

  const url = new URL(request.url);
  const de = url.searchParams.get("de"), ate = url.searchParams.get("ate");
  const asc = String(url.searchParams.get("asc") || "").replace(/\D/g, "").replace(/^0+/, "");
  if (!dataOk(de) || !dataOk(ate) || de > ate) return resp({ erro: "Informe de=aaaa-mm-dd e ate=aaaa-mm-dd." }, 400);
  if ((Date.parse(ate) - Date.parse(de)) / 86400000 > 800) return resp({ erro: "Período máximo: 800 dias." }, 400);

  const admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });

  const { data: unids, error: eU } = await admin.from("unidades").select("id, nome, asc_cod");
  if (eU) return resp({ erro: eU.message }, 500);
  const alvo = (unids || []).filter((u) => !asc || String(u.asc_cod || "").replace(/^0+/, "") === asc);
  if (!alvo.length) return resp({ unidades: [], pedidos: [] });
  const porId = new Map(alvo.map((u) => [u.id, u]));

  // pedidos entregues no período (data de entrega no horário de Brasília)
  const pedidos = [];
  for (let ini = 0; ; ini += 1000) {
    const { data, error } = await admin.from("orcamentos")
      .select("id, unidade_id, numero_unidade, entregue_em")
      .in("unidade_id", [...porId.keys()])
      .eq("entregue", true)
      .gte("entregue_em", `${de}T00:00:00-03:00`)
      .lte("entregue_em", `${ate}T23:59:59.999-03:00`)
      .order("id", { ascending: true })
      .range(ini, ini + 999);
    if (error) return resp({ erro: error.message }, 500);
    pedidos.push(...(data || []));
    if (!data || data.length < 1000) break;
  }

  // itens: custo das peças = custo_real × qtd (igual ao Relatórios › Resumo)
  const custo = new Map();
  const ids = pedidos.map((p) => p.id);
  for (let i = 0; i < ids.length; i += 200) {
    const lote = ids.slice(i, i + 200);
    for (let ini = 0; ; ini += 1000) {
      const { data, error } = await admin.from("orcamento_itens")
        .select("orcamento_id, qtd, custo_real, custo_pago_fabricante")
        .in("orcamento_id", lote)
        .order("orcamento_id", { ascending: true })
        .range(ini, ini + 999);
      if (error) return resp({ erro: error.message }, 500);
      for (const it of data || []) {
        const c = custo.get(it.orcamento_id) || { custo: 0, itens: 0, pago: false };
        c.custo += Number(it.custo_real || 0) * Number(it.qtd || 0);
        c.itens += 1;
        if (it.custo_pago_fabricante) c.pago = true;
        custo.set(it.orcamento_id, c);
      }
      if (!data || data.length < 1000) break;
    }
  }

  return resp({
    unidades: alvo.map((u) => ({ asc: String(u.asc_cod || "").replace(/^0+/, ""), nome: u.nome })),
    pedidos: pedidos.map((p) => {
      const u = porId.get(p.unidade_id); const c = custo.get(p.id) || { custo: 0, itens: 0, pago: false };
      return { asc: String(u?.asc_cod || "").replace(/^0+/, ""), pedido: p.numero_unidade ?? p.id, entregue_em: p.entregue_em, custo: r2(c.custo), itens: c.itens, pago_fabricante: c.pago };
    })
  });
}

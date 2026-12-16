-- ================================================================
-- CORREÇÃO: TOTAL DO PEDIDO PAI INFLADO NA LIBERAÇÃO PARCIAL (15/12/2026)
-- Nos pedidos #219, #236, #278 e #294 (MSC Cidade Dutra, JM3) uma peça foi
-- dividida em 2 Deliveries (com o valor duplicado — erro já corrigido) e,
-- minutos depois, veio a liberação parcial, que gravou o total do pai
-- somando as peças com o valor duplicado.
-- Conferência: total original do orçamento − total do filho = soma das
-- peças do pai em todos os 4 (ex.: #219: 8.413,91 − 43,26 = 8.370,65).
-- Rode este bloco inteiro no SQL Editor do Supabase
-- ================================================================

update orcamentos o
set valor_total = x.soma
from (
  select i.orcamento_id, sum(i.venda_total - coalesce(i.desconto_item, 0)) as soma
  from orcamento_itens i
  where i.orcamento_id in (314, 348, 400, 429)
  group by i.orcamento_id
) x
where o.id = x.orcamento_id
  and o.id in (314, 348, 400, 429)
  and o.valor_total > x.soma
returning o.id, o.numero_unidade as pedido, o.valor_total as total_corrigido;

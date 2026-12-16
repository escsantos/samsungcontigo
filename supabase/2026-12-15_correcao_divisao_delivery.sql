-- ================================================================
-- CORREÇÃO: VALOR DE VENDA DUPLICADO AO DIVIDIR DELIVERIES (15/12/2026)
-- Ao dividir uma peça em Deliveries diferentes, a 1ª linha mantinha o valor
-- de venda da quantidade inteira e as linhas novas somavam por cima
-- (ex.: pedido #366 — 3 peças R$ 899,42 viraram 899,42 + 599,62).
-- O valor total do pedido (o que o cliente pagou) não foi afetado; só os
-- valores das linhas de peça. Este bloco corrige as linhas já divididas:
-- tira da 1ª linha o valor que foi para as linhas criadas na mesma divisão
-- (mesmo pedido, mesmo valor unitário, mesmo horário de liberação).
-- Rode este bloco inteiro no SQL Editor do Supabase
-- ================================================================

-- 1) Conferência antes: linhas que vão ser corrigidas
with alvo as (
  select i.id, i.orcamento_id, i.codigo, i.qtd, i.venda_unitario, i.venda_total,
    (select coalesce(sum(s.venda_total), 0)
       from orcamento_itens s
      where s.orcamento_id = i.orcamento_id
        and s.id > i.id
        and s.liberado_em = i.liberado_em
        and s.venda_unitario is not distinct from i.venda_unitario
        and s.custo_unitario is not distinct from i.custo_unitario) as soma_irmas
  from orcamento_itens i
  where i.liberado
    and i.venda_unitario is not null
    and i.venda_total > round(i.venda_unitario * i.qtd, 2) + 0.05
)
select o.numero_unidade as pedido, u.nome as unidade, a.codigo, a.qtd,
       a.venda_total as valor_errado, a.venda_total - a.soma_irmas as valor_correto
from alvo a
join orcamentos o on o.id = a.orcamento_id
left join unidades u on u.id = o.unidade_id
where a.soma_irmas > 0
  and abs((a.venda_total - a.soma_irmas) - a.venda_unitario * a.qtd) < 0.05
order by u.nome, o.numero_unidade;

-- 2) Correção
with alvo as (
  select i.id, i.qtd, i.venda_unitario, i.venda_total,
    (select coalesce(sum(s.venda_total), 0)
       from orcamento_itens s
      where s.orcamento_id = i.orcamento_id
        and s.id > i.id
        and s.liberado_em = i.liberado_em
        and s.venda_unitario is not distinct from i.venda_unitario
        and s.custo_unitario is not distinct from i.custo_unitario) as soma_irmas
  from orcamento_itens i
  where i.liberado
    and i.venda_unitario is not null
    and i.venda_total > round(i.venda_unitario * i.qtd, 2) + 0.05
)
update orcamento_itens oi
set venda_total = a.venda_total - a.soma_irmas
from alvo a
where oi.id = a.id
  and a.soma_irmas > 0
  and abs((a.venda_total - a.soma_irmas) - a.venda_unitario * a.qtd) < 0.05;

-- 3) Conferência depois: pedido #366 da MSC Cidade Dutra (soma das peças deve dar 899,42)
select o.numero_unidade, o.valor_total, sum(i.venda_total) as soma_pecas
from orcamentos o
join orcamento_itens i on i.orcamento_id = o.id
join unidades u on u.id = o.unidade_id
where o.numero_unidade = 366 and u.nome ilike '%cidade dutra%'
group by o.numero_unidade, o.valor_total;

-- ================================================================
-- CORREÇÃO v2: VALOR DE VENDA DUPLICADO AO DIVIDIR DELIVERIES (15/12/2026)
-- A v1 exigia o mesmo horário de liberação entre as linhas divididas e não
-- pegou o pedido #366 (a Delivery foi editada depois, mudando o horário).
-- Esta versão compara só pedido + valor unitário + custo unitário, com a
-- trava de segurança: só corrige se o valor resultante bater com
-- valor unitário x quantidade da linha.
-- Rode este bloco inteiro no SQL Editor do Supabase
-- ================================================================

with alvo as (
  select i.id, i.qtd, i.venda_unitario, i.venda_total,
    (select coalesce(sum(s.venda_total), 0)
       from orcamento_itens s
      where s.orcamento_id = i.orcamento_id
        and s.id > i.id
        and s.venda_unitario is not distinct from i.venda_unitario
        and s.custo_unitario is not distinct from i.custo_unitario) as soma_irmas
  from orcamento_itens i
  where i.venda_unitario is not null
    and i.venda_total > round(i.venda_unitario * i.qtd, 2) + 0.05
)
update orcamento_itens oi
set venda_total = a.venda_total - a.soma_irmas
from alvo a
where oi.id = a.id
  and a.soma_irmas > 0
  and abs((a.venda_total - a.soma_irmas) - a.venda_unitario * a.qtd) < 0.05
returning oi.id, oi.orcamento_id, oi.codigo, oi.qtd, a.venda_total as valor_antes, oi.venda_total as valor_depois;

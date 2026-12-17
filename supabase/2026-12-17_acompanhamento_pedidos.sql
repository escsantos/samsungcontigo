-- ================================================================
-- ACOMPANHAMENTO DE PEDIDOS (17/12/2026)
-- Guarda quando o pedido entrou no status atual (status_alterado_em), para
-- o alerta de "pedido parado" da tela Vendas > Acompanhamento de Pedidos.
-- Pedidos antigos: usa a última mudança de status registrada na Auditoria
-- (ou a data de criação, se não houver).
-- Rode este bloco inteiro no SQL Editor do Supabase
-- ================================================================

alter table orcamentos add column if not exists status_alterado_em timestamptz;

update orcamentos o
set status_alterado_em = coalesce(
  (select max(a.criado_em) from auditoria_logs a
    where a.entidade = 'orcamentos' and a.tipo_evento = 'status' and a.entidade_id = o.id::text),
  o.criado_em)
where o.status_alterado_em is null;

create or replace function marcar_status_alterado_em()
returns trigger language plpgsql as $$
begin
  if new.status is distinct from old.status or new.entregue is distinct from old.entregue then
    new.status_alterado_em := now();
  end if;
  return new;
end;
$$;

drop trigger if exists trg_marcar_status_alterado_em on orcamentos;
create trigger trg_marcar_status_alterado_em
  before update of status, entregue on orcamentos
  for each row execute function marcar_status_alterado_em();

alter table orcamentos alter column status_alterado_em set default now();

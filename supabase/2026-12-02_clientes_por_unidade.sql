-- ================================================================
-- CLIENTES POR UNIDADE + TRANSFERÊNCIA DE CLIENTES (02/12/2026)
-- O cliente passa a pertencer a uma unidade (clientes.unidade_id). A tela
-- Clientes, a busca de cliente na Consulta de Peças e o Dashboard mostram
-- só os clientes da unidade ativa. O vendedor atende os clientes das
-- unidades a que tem acesso (Sistema > Usuários > unidades).
-- Transferência: Administrador, Diretor e Gerente passam clientes de um
-- vendedor para outro; o vendedor de destino precisa ter acesso à unidade
-- do cliente. Pedidos e comissões já feitos continuam com o vendedor antigo.
-- Rode este bloco inteiro no SQL Editor do Supabase
-- ================================================================

alter table clientes add column if not exists unidade_id bigint references unidades(id);
create index if not exists idx_clientes_unidade on clientes (unidade_id);

-- 1) Clientes atuais: Renato -> MSC CIDADE DUTRA; Luiz -> ESC SANTOS
update clientes c set unidade_id = (select id from unidades where nome ilike '%cidade dutra%' order by id limit 1)
where c.unidade_id is null
  and c.vendedor_id in (select id from perfis where nome ilike 'renato marques%');

update clientes c set unidade_id = (select id from unidades where nome ilike '%santos%' order by id limit 1)
where c.unidade_id is null
  and c.vendedor_id in (select id from perfis where nome ilike 'luiz gustavo%');

-- 2) Demais: vendedor com acesso a uma unidade só -> essa unidade
update clientes c set unidade_id = x.unidade_id
from (
  select perfil_id, min(unidade_id) as unidade_id
  from perfis_unidades group by perfil_id having count(*) = 1
) x
where c.unidade_id is null and c.vendedor_id = x.perfil_id;

-- 3) Ainda sem unidade: a unidade onde o cliente tem mais pedidos
update clientes c set unidade_id = x.unidade_id
from (
  select distinct on (cliente_id) cliente_id, unidade_id
  from orcamentos
  where cliente_id is not null and unidade_id is not null
  group by cliente_id, unidade_id
  order by cliente_id, count(*) desc
) x
where c.unidade_id is null and c.id = x.cliente_id;

-- 4) Histórico de transferências
create table if not exists clientes_transferencias (
  id bigint generated always as identity primary key,
  cliente_id bigint not null references clientes(id) on delete cascade,
  unidade_id bigint references unidades(id),
  vendedor_origem_id uuid references perfis(id),
  vendedor_destino_id uuid not null references perfis(id),
  motivo text,
  transferido_por uuid references perfis(id) default auth.uid(),
  transferido_em timestamptz default now()
);
create index if not exists idx_clientes_transf_cliente on clientes_transferencias (cliente_id);
alter table clientes_transferencias enable row level security;

drop policy if exists "gestores leem transferencias de clientes" on clientes_transferencias;
create policy "gestores leem transferencias de clientes"
  on clientes_transferencias for select
  using (pode_gerenciar_clientes());

-- 5) Quem enxerga/edita cliente: quem tem acesso à unidade do cliente
--    (cliente ainda sem unidade: regra antiga, pela unidade do vendedor)
drop policy if exists "gestores de clientes leem" on clientes;
create policy "gestores de clientes leem"
  on clientes for select
  using (
    pode_gerenciar_clientes()
    and (
      vendedor_id = auth.uid()
      or (unidade_id is not null and exists (
        select 1 from perfis_unidades pu where pu.unidade_id = clientes.unidade_id and pu.perfil_id = auth.uid()
      ))
      or (unidade_id is null and (
        vendedor_id is null
        or exists (
          select 1 from perfis_unidades pu1
          join perfis_unidades pu2 on pu1.unidade_id = pu2.unidade_id
          where pu1.perfil_id = clientes.vendedor_id and pu2.perfil_id = auth.uid()
        )
      ))
    )
  );

drop policy if exists "gestores de clientes gerenciam" on clientes;
create policy "gestores de clientes gerenciam"
  on clientes for all
  using (
    pode_gerenciar_clientes()
    and (
      vendedor_id = auth.uid()
      or (unidade_id is not null and exists (
        select 1 from perfis_unidades pu where pu.unidade_id = clientes.unidade_id and pu.perfil_id = auth.uid()
      ))
      or (unidade_id is null and (
        vendedor_id is null
        or exists (
          select 1 from perfis_unidades pu1
          join perfis_unidades pu2 on pu1.unidade_id = pu2.unidade_id
          where pu1.perfil_id = clientes.vendedor_id and pu2.perfil_id = auth.uid()
        )
      ))
    )
  )
  with check (
    pode_gerenciar_clientes()
    and (
      unidade_id is null
      or exists (
        select 1 from perfis_unidades pu where pu.unidade_id = clientes.unidade_id and pu.perfil_id = auth.uid()
      )
    )
  );

-- 6) Transferir clientes de vendedor
create or replace function transferir_clientes(
  p_clientes bigint[],
  p_destino uuid,
  p_motivo text default null
)
returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_cargo text;
  v_destino perfis%rowtype;
  v_cli record;
  v_total integer := 0;
begin
  select cargo into v_cargo from perfis where id = auth.uid();
  if v_cargo is null or v_cargo not in ('Administrador','Diretor','Gerente') then
    raise exception 'Somente Administrador, Diretor ou Gerente podem transferir clientes.';
  end if;

  select * into v_destino from perfis where id = p_destino;
  if v_destino.id is null or v_destino.cargo <> 'Vendedor' then
    raise exception 'Escolha um vendedor de destino válido.';
  end if;

  for v_cli in
    select c.id, c.nome, c.unidade_id, c.vendedor_id, u.nome as unidade_nome
    from clientes c left join unidades u on u.id = c.unidade_id
    where c.id = any(p_clientes)
  loop
    if v_cli.unidade_id is null then
      raise exception 'O cliente % está sem unidade. Defina a unidade dele antes de transferir.', v_cli.nome;
    end if;
    if not exists (select 1 from perfis_unidades where perfil_id = auth.uid() and unidade_id = v_cli.unidade_id) then
      raise exception 'Você não tem acesso à unidade % (cliente %).', v_cli.unidade_nome, v_cli.nome;
    end if;
    if not exists (select 1 from perfis_unidades where perfil_id = p_destino and unidade_id = v_cli.unidade_id) then
      raise exception '% não tem acesso à unidade %. Libere em Sistema > Usuários antes de transferir.', v_destino.nome, v_cli.unidade_nome;
    end if;
    if v_cli.vendedor_id is distinct from p_destino then
      insert into clientes_transferencias (cliente_id, unidade_id, vendedor_origem_id, vendedor_destino_id, motivo)
      values (v_cli.id, v_cli.unidade_id, v_cli.vendedor_id, p_destino, nullif(trim(coalesce(p_motivo, '')), ''));
      update clientes set vendedor_id = p_destino where id = v_cli.id;
      v_total := v_total + 1;
    end if;
  end loop;
  return v_total;
end;
$$;
grant execute on function transferir_clientes(bigint[], uuid, text) to authenticated;

-- 7) Conferência: quantos clientes ficaram em cada unidade (e quantos sem unidade)
select coalesce(u.nome, '(sem unidade)') as unidade, count(*) as clientes
from clientes c left join unidades u on u.id = c.unidade_id
group by 1 order by 1;

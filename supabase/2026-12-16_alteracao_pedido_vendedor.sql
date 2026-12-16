-- ================================================================
-- ALTERAÇÃO DO PEDIDO PELO VENDEDOR ATÉ "AGUARDANDO SEPARAÇÃO/COMPRA" (16/12/2026)
-- Depois de aprovado, o Vendedor (e Adm/Diretor/Gerente/Supervisor) ainda
-- pode alterar o pedido enquanto ele está em "Aguardando Separação/Compra",
-- SEM nº do pedido de compra Samsung registrado e sem Delivery confirmada:
-- quantidade, incluir/remover peça, trocar peça (Part Number), valor e
-- desconto. Justificativa obrigatória.
-- O pedido fica marcado "Alterado pelo vendedor" (selo animado no Estoque,
-- nos Orçamentos e no pedido) até o Estoque clicar em "Ciente".
-- O Estoque/Supervisor recebe aviso no sininho.
-- Rode este bloco inteiro no SQL Editor do Supabase
-- ================================================================

alter table orcamentos add column if not exists alterado_vendedor_em timestamptz;
alter table orcamentos add column if not exists alterado_vendedor_por uuid references perfis(id);
alter table orcamentos add column if not exists alterado_vendedor_por_nome text;
alter table orcamentos add column if not exists alterado_vendedor_cargo text;
alter table orcamentos add column if not exists alterado_vendedor_ciente_em timestamptz;
alter table orcamentos add column if not exists alterado_vendedor_ciente_por_nome text;

create index if not exists idx_orcamentos_alterado_pendente
  on orcamentos (unidade_id) where alterado_vendedor_em is not null and alterado_vendedor_ciente_em is null;

-- aviso no sininho para o Estoque
alter table notificacoes drop constraint if exists notificacoes_tipo_check;
alter table notificacoes add constraint notificacoes_tipo_check
  check (tipo in ('esqueci_senha', 'pedido_pendente_pronto', 'pedido_sem_pagamento', 'movimentacao_pedido', 'alteracao_vendedor'));

drop policy if exists "estoque le avisos de alteracao do vendedor" on notificacoes;
create policy "estoque le avisos de alteracao do vendedor"
  on notificacoes for select
  using (
    publico = 'estoque'
    and pode_gerenciar_estoque()
    and exists (
      select 1 from orcamentos o
      join perfis_unidades pu on pu.unidade_id = o.unidade_id and pu.perfil_id = auth.uid()
      where o.id = notificacoes.orcamento_id
    )
  );

drop policy if exists "estoque marca aviso de alteracao como lido" on notificacoes;
create policy "estoque marca aviso de alteracao como lido"
  on notificacoes for update
  using (publico = 'estoque' and pode_gerenciar_estoque())
  with check (publico = 'estoque' and pode_gerenciar_estoque());

-- p_itens: lista final de peças do pedido, cada uma
--   { "id": <id da linha existente ou null p/ nova>, "peca_id", "modelo", "categoria", "codigo",
--     "descricao_resumida", "descricao_peca", "qtd", "custo_unitario", "venda_total", "desconto_item" }
-- linhas existentes que não vierem na lista são removidas.
create or replace function vendedor_alterar_pedido(
  p_orcamento_id bigint,
  p_itens jsonb,
  p_justificativa text
)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_orc orcamentos%rowtype;
  v_cargo text;
  v_nome text;
  v_antes numeric;
  v_depois numeric;
  v_subtotal numeric;
  v_desconto numeric;
  v_pago numeric;
  v_el jsonb;
  v_id bigint;
  v_old orcamento_itens%rowtype;
  v_qtd integer;
  v_venda numeric;
  v_desc_item numeric;
  v_custo numeric;
  v_codigo text;
  v_mudancas text[] := '{}';
  v_ids_mantidos bigint[] := '{}';
begin
  select cargo, nome into v_cargo, v_nome from perfis where id = auth.uid();
  if v_cargo is null or v_cargo not in ('Administrador','Diretor','Gerente','Supervisor','Vendedor') then
    raise exception 'Sem permissão para alterar o pedido.';
  end if;

  select * into v_orc from orcamentos where id = p_orcamento_id for update;
  if not found then raise exception 'Pedido não encontrado.'; end if;
  if v_cargo = 'Vendedor' and v_orc.vendedor_id is distinct from auth.uid() and v_orc.criado_por is distinct from auth.uid() then
    raise exception 'Você só pode alterar os seus pedidos.';
  end if;
  if not exists (select 1 from perfis_unidades pu where pu.unidade_id = v_orc.unidade_id and pu.perfil_id = auth.uid()) then
    raise exception 'Pedido fora da sua unidade.';
  end if;
  if v_orc.status <> 'Aguardando Separação/Compra' then
    raise exception 'O pedido só pode ser alterado até "Aguardando Separação/Compra" (status atual: %).', v_orc.status;
  end if;
  if nullif(trim(coalesce(v_orc.numero_pedido_compra, '')), '') is not null then
    raise exception 'O pedido de compra Samsung já foi registrado (%). Peça ao Estoque para ajustar.', v_orc.numero_pedido_compra;
  end if;
  if exists (select 1 from orcamento_itens where orcamento_id = p_orcamento_id and coalesce(liberado, false)) then
    raise exception 'Já existe peça com Delivery confirmada neste pedido. Peça ao Estoque para ajustar.';
  end if;
  if length(trim(coalesce(p_justificativa, ''))) < 5 then
    raise exception 'Escreva a justificativa da alteração.';
  end if;
  if p_itens is null or jsonb_typeof(p_itens) <> 'array' or jsonb_array_length(p_itens) = 0 then
    raise exception 'O pedido precisa ter pelo menos 1 peça. Para desistir do pedido inteiro, use "Cancelar pedido".';
  end if;

  v_antes := coalesce(v_orc.valor_total, 0);

  for v_el in select * from jsonb_array_elements(p_itens) loop
    v_qtd := greatest(1, coalesce((v_el->>'qtd')::integer, 1));
    v_venda := round(greatest(0, coalesce((v_el->>'venda_total')::numeric, 0)), 2);
    v_desc_item := round(least(greatest(0, coalesce((v_el->>'desconto_item')::numeric, 0)), v_venda), 2);
    v_custo := nullif(v_el->>'custo_unitario', '')::numeric;
    v_codigo := upper(trim(coalesce(v_el->>'codigo', '')));
    if v_codigo = '' then raise exception 'Peça sem Part Number na lista.'; end if;
    v_id := nullif(v_el->>'id', '')::bigint;

    if v_id is not null then
      select * into v_old from orcamento_itens where id = v_id and orcamento_id = p_orcamento_id;
      if not found then raise exception 'Peça % não pertence a este pedido.', v_codigo; end if;
      v_ids_mantidos := v_ids_mantidos || v_id;
      if upper(coalesce(v_old.codigo, '')) <> v_codigo then
        v_mudancas := v_mudancas || format('Peça trocada: %s → %s', v_old.codigo, v_codigo);
      end if;
      if v_old.qtd <> v_qtd then
        v_mudancas := v_mudancas || format('Qtd de %s: %s → %s', v_codigo, v_old.qtd, v_qtd);
      end if;
      if round(coalesce(v_old.venda_total, 0), 2) <> v_venda or round(coalesce(v_old.desconto_item, 0), 2) <> v_desc_item then
        v_mudancas := v_mudancas || format('Valor de %s: %s → %s', v_codigo,
          to_char(coalesce(v_old.venda_total, 0) - coalesce(v_old.desconto_item, 0), 'FM999G999G990D00'),
          to_char(v_venda - v_desc_item, 'FM999G999G990D00'));
      end if;
      update orcamento_itens set
        peca_id = case when coalesce((v_el->>'peca_id')::bigint, 0) > 0 then (v_el->>'peca_id')::bigint else null end,
        modelo = v_el->>'modelo',
        categoria = v_el->>'categoria',
        codigo = v_codigo,
        descricao_resumida = v_el->>'descricao_resumida',
        descricao_peca = v_el->>'descricao_peca',
        qtd = v_qtd,
        custo_unitario = coalesce(v_custo, custo_unitario),
        venda_unitario = round(v_venda / v_qtd, 2),
        venda_total = v_venda,
        desconto_item = v_desc_item
      where id = v_id;
    else
      insert into orcamento_itens (
        orcamento_id, peca_id, modelo, categoria, codigo, descricao_resumida, descricao_peca,
        qtd, custo_unitario, venda_unitario, venda_total, desconto_item
      ) values (
        p_orcamento_id,
        case when coalesce((v_el->>'peca_id')::bigint, 0) > 0 then (v_el->>'peca_id')::bigint else null end,
        v_el->>'modelo', v_el->>'categoria', v_codigo, v_el->>'descricao_resumida', v_el->>'descricao_peca',
        v_qtd, v_custo, round(v_venda / v_qtd, 2), v_venda, v_desc_item
      ) returning id into v_id;
      v_ids_mantidos := v_ids_mantidos || v_id;
      v_mudancas := v_mudancas || format('Peça incluída: %s (%s un.)', v_codigo, v_qtd);
    end if;
  end loop;

  -- removidas
  for v_old in select * from orcamento_itens where orcamento_id = p_orcamento_id and not (id = any(v_ids_mantidos)) loop
    v_mudancas := v_mudancas || format('Peça removida: %s (%s un.)', v_old.codigo, v_old.qtd);
  end loop;
  delete from orcamento_itens where orcamento_id = p_orcamento_id and not (id = any(v_ids_mantidos));

  select coalesce(sum(venda_total), 0), coalesce(sum(desconto_item), 0)
    into v_subtotal, v_desconto
  from orcamento_itens where orcamento_id = p_orcamento_id;
  v_desconto := least(v_desconto, v_subtotal);
  v_depois := round(v_subtotal - v_desconto, 2);

  if array_length(v_mudancas, 1) is null and v_depois = round(v_antes, 2) then
    raise exception 'Nenhuma alteração para salvar.';
  end if;

  update orcamentos set
    valor_total = v_depois,
    desconto = v_desconto,
    alterado_vendedor_em = now(),
    alterado_vendedor_por = auth.uid(),
    alterado_vendedor_por_nome = v_nome,
    alterado_vendedor_cargo = v_cargo,
    alterado_vendedor_ciente_em = null,
    alterado_vendedor_ciente_por_nome = null
  where id = p_orcamento_id;

  select coalesce(sum(valor), 0) + coalesce(v_orc.valor_herdado_pai, 0) into v_pago
  from pagamentos_orcamento where orcamento_id = p_orcamento_id;

  insert into orcamento_ajustes (orcamento_id, acao, descricao, motivo, valor_antes, valor_depois, total_pago, pago_a_mais, criado_por_nome)
  values (p_orcamento_id, 'vendedor',
          coalesce(nullif(array_to_string(v_mudancas, '; '), ''), 'Valores ajustados'),
          trim(p_justificativa), v_antes, v_depois, v_pago,
          greatest(0, round(v_pago - v_depois, 2)), v_nome);

  insert into notificacoes (tipo, mensagem, publico, orcamento_id)
  values ('alteracao_vendedor',
          format('Pedido #%s alterado por %s: %s', v_orc.numero_unidade, v_nome, left(coalesce(nullif(array_to_string(v_mudancas, '; '), ''), 'valores ajustados'), 180)),
          'estoque', p_orcamento_id);

  return jsonb_build_object('valor_antes', v_antes, 'valor_depois', v_depois, 'total_pago', v_pago,
                            'mudancas', to_jsonb(v_mudancas));
end;
$$;
grant execute on function vendedor_alterar_pedido(bigint, jsonb, text) to authenticated;

-- Estoque dá "Ciente" na alteração: o selo animado some (fica na linha do tempo)
create or replace function ciente_alteracao_vendedor(p_orcamento_id bigint)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_orc orcamentos%rowtype;
  v_nome text;
begin
  if not pode_gerenciar_estoque() then
    raise exception 'Só o Estoque (ou Adm/Diretor/Gerente/Supervisor) dá ciente na alteração.';
  end if;
  select * into v_orc from orcamentos where id = p_orcamento_id for update;
  if not found then raise exception 'Pedido não encontrado.'; end if;
  if not exists (select 1 from perfis_unidades pu where pu.unidade_id = v_orc.unidade_id and pu.perfil_id = auth.uid()) then
    raise exception 'Pedido fora da sua unidade.';
  end if;
  if v_orc.alterado_vendedor_em is null or v_orc.alterado_vendedor_ciente_em is not null then
    return;
  end if;
  select nome into v_nome from perfis where id = auth.uid();
  update orcamentos set alterado_vendedor_ciente_em = now(), alterado_vendedor_ciente_por_nome = v_nome
  where id = p_orcamento_id;
  insert into orcamento_ajustes (orcamento_id, acao, descricao, valor_antes, valor_depois, criado_por_nome)
  values (p_orcamento_id, 'ciente', 'Estoque ciente da alteração do vendedor', v_orc.valor_total, v_orc.valor_total, v_nome);
  update notificacoes set lida = true
  where orcamento_id = p_orcamento_id and tipo = 'alteracao_vendedor' and not coalesce(lida, false);
end;
$$;
grant execute on function ciente_alteracao_vendedor(bigint) to authenticated;

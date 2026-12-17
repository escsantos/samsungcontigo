-- ============================================================
-- SISTEMA CONSULTA DE PEÇAS — GRUPO J.MACEDO
-- Schema completo: perfis de usuário, controle de acesso e
-- tabela de peças processadas.
-- Rode este arquivo inteiro no SQL Editor do Supabase (New query)
-- ============================================================

-- 1. Perfis de usuário (espelha auth.users, guarda nome/cargo)
create table if not exists perfis (
  id uuid primary key references auth.users(id) on delete cascade,
  login text unique not null,
  nome text not null,
  cargo text not null check (cargo in ('Administrador','Diretor','Gerente','Vendedor','Estoque','Financeiro','Cliente')),
  cor_accent text default '#4A90D9',
  bloqueado boolean default false,
  senha_temporaria boolean default true,
  visto_em timestamptz,
  email text,
  telefone text,
  foto_url text,
  criado_em timestamptz default now()
);

alter table perfis enable row level security;

-- Funções de permissão (SECURITY DEFINER, evita recursão de RLS)
create or replace function is_administrador()
returns boolean language sql security definer set search_path = public stable as $$
  select exists (select 1 from perfis where id = auth.uid() and cargo = 'Administrador');
$$;

create or replace function pode_gerenciar_usuarios()
returns boolean language sql security definer set search_path = public stable as $$
  select exists (
    select 1 from perfis
    where id = auth.uid() and cargo in ('Administrador','Diretor','Gerente')
  );
$$;

create policy "usuario le seu proprio perfil"
  on perfis for select
  using (auth.uid() = id);

create policy "gerentes leem todos os perfis"
  on perfis for select
  using (pode_gerenciar_usuarios());

create policy "gerentes atualizam perfis"
  on perfis for update
  using (pode_gerenciar_usuarios())
  with check (pode_gerenciar_usuarios());

create policy "gerentes excluem perfis"
  on perfis for delete
  using (pode_gerenciar_usuarios());

create policy "usuario atualiza seu proprio perfil"
  on perfis for update
  using (auth.uid() = id)
  with check (auth.uid() = id);

-- Trava: usuário comum não pode alterar o próprio cargo/bloqueio
-- (só quem já é gestor pode mudar cargo/bloqueio de qualquer um)
create or replace function bloquear_autopromocao()
returns trigger language plpgsql security definer as $$
begin
  if not pode_gerenciar_usuarios() then
    if new.cargo is distinct from old.cargo then
      raise exception 'Você não tem permissão para alterar seu próprio cargo.';
    end if;
    if new.bloqueado is distinct from old.bloqueado then
      raise exception 'Você não tem permissão para alterar seu próprio bloqueio.';
    end if;
  end if;
  return new;
end;
$$;

create trigger trg_bloquear_autopromocao
  before update on perfis
  for each row execute function bloquear_autopromocao();

-- Bucket de avatares (público para leitura, cada usuário só mexe na própria foto)
insert into storage.buckets (id, name, public)
values ('avatars', 'avatars', true)
on conflict (id) do nothing;

create policy "avatars leitura publica"
  on storage.objects for select
  using (bucket_id = 'avatars');

create policy "usuario sobe sua propria foto"
  on storage.objects for insert
  with check (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);

create policy "usuario atualiza sua propria foto"
  on storage.objects for update
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);

create policy "usuario remove sua propria foto"
  on storage.objects for delete
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);

-- 3. Notificações
create table if not exists notificacoes (
  id bigint generated always as identity primary key,
  tipo text not null check (tipo in ('esqueci_senha')),
  usuario_login text,
  mensagem text not null,
  lida boolean default false,
  criado_em timestamptz default now()
);

alter table notificacoes enable row level security;

create policy "gestores leem notificacoes"
  on notificacoes for select
  using (pode_gerenciar_usuarios());

create policy "gestores atualizam notificacoes"
  on notificacoes for update
  using (pode_gerenciar_usuarios())
  with check (pode_gerenciar_usuarios());

create policy "qualquer um solicita esqueci senha"
  on notificacoes for insert
  with check (tipo = 'esqueci_senha');

-- 4. Função de presença online (expõe só nome/foto, nada sensível)
create or replace function usuarios_online()
returns table(id uuid, nome text, foto_url text)
language sql security definer set search_path = public stable as $$
  select id, nome, foto_url from perfis
  where visto_em > now() - interval '2 minutes'
    and coalesce(bloqueado, false) = false
  order by nome;
$$;

-- 2. Tabela de peças (resultado do cruzamento Base Peças x Base GSPN)
create table if not exists pecas (
  id bigint generated always as identity primary key,
  modelo text not null,
  categoria text not null,
  codigo text not null,
  descricao_resumida text,
  descricao_peca text,
  valor_unitario numeric(12,2),
  data_referencia text,
  atualizado_em timestamptz default now(),
  unique (modelo, codigo)
);

create index if not exists idx_pecas_codigo on pecas (codigo);
create index if not exists idx_pecas_modelo on pecas (modelo);
create index if not exists idx_pecas_categoria on pecas (categoria);
create index if not exists idx_pecas_busca on pecas
  using gin (to_tsvector('simple', coalesce(modelo,'') || ' ' || coalesce(codigo,'') || ' ' || coalesce(descricao_resumida,'') || ' ' || coalesce(descricao_peca,'')));

alter table pecas enable row level security;

-- qualquer usuário autenticado pode consultar
create policy "usuarios logados consultam pecas"
  on pecas for select
  using (auth.role() = 'authenticated');

-- só Administrador pode inserir/alterar/excluir (recarregar bases)
create policy "administrador gerencia pecas"
  on pecas for all
  using (is_administrador())
  with check (is_administrador());

-- 3. Log de processamento de bases (auditoria de cada upload)
create table if not exists pecas_processamentos (
  id bigint generated always as identity primary key,
  usuario_id uuid references perfis(id),
  arquivo_pecas text,
  arquivo_gspn text,
  total_registros int,
  duplicados_removidos int,
  nao_classificados int,
  sem_custo int,
  processado_em timestamptz default now()
);

alter table pecas_processamentos enable row level security;

create policy "usuarios logados leem log de processamento"
  on pecas_processamentos for select
  using (auth.role() = 'authenticated');

create policy "administrador insere log de processamento"
  on pecas_processamentos for insert
  with check (is_administrador());

-- 4. Impostos (usados no cálculo Custo / Imposto / Lucro Líquido / Venda Sugerida)
create table if not exists impostos (
  id bigint generated always as identity primary key,
  nome text not null,
  percentual numeric(5,2) not null check (percentual >= 0 and percentual <= 100),
  ativo boolean default true,
  criado_em timestamptz default now()
);

alter table impostos enable row level security;

create policy "usuarios logados leem impostos"
  on impostos for select
  using (auth.role() = 'authenticated');

create policy "administrador gerencia impostos"
  on impostos for all
  using (is_administrador())
  with check (is_administrador());

insert into impostos (nome, percentual, ativo) values ('ICMS Peças', 8.45, true);

-- 5. Clientes
create table if not exists clientes (
  id bigint generated always as identity primary key,
  tipo_pessoa text not null check (tipo_pessoa in ('fisica','juridica')),
  nome text not null,
  nome_fantasia text,
  cpf text,
  rg text,
  data_nascimento date,
  cnpj text,
  inscricao_estadual text,
  ie_isento boolean default false,
  inscricao_municipal text,
  contato_responsavel text,
  email text,
  email_secundario text,
  telefone_fixo text,
  celular text,
  cep text,
  logradouro text,
  numero text,
  complemento text,
  bairro text,
  cidade text,
  estado text,
  referencia text,
  vendedor_id uuid references perfis(id) on delete set null,
  categoria text check (categoria in ('Revenda','Assistência Técnica','Consumidor Final','Atacado')),
  condicao_pagamento text,
  status text not null default 'Ativo' check (status in ('Ativo','Inativo','Bloqueado')),
  observacoes text,
  origem text,
  criado_por uuid references perfis(id) on delete set null,
  criado_em timestamptz default now()
);

create unique index if not exists idx_clientes_cpf on clientes (cpf) where cpf is not null and cpf <> '';
create unique index if not exists idx_clientes_cnpj on clientes (cnpj) where cnpj is not null and cnpj <> '';
create index if not exists idx_clientes_busca on clientes
  using gin (to_tsvector('simple', coalesce(nome,'') || ' ' || coalesce(nome_fantasia,'') || ' ' || coalesce(cpf,'') || ' ' || coalesce(cnpj,'')));

alter table clientes enable row level security;

create or replace function pode_gerenciar_clientes()
returns boolean language sql security definer set search_path = public stable as $$
  select exists (
    select 1 from perfis
    where id = auth.uid() and cargo in ('Administrador','Diretor','Gerente','Vendedor')
  );
$$;

create policy "gestores de clientes leem"
  on clientes for select
  using (pode_gerenciar_clientes());

create policy "gestores de clientes gerenciam"
  on clientes for all
  using (pode_gerenciar_clientes())
  with check (pode_gerenciar_clientes());

-- 6. Vínculo login <-> cadastro de cliente, e módulo de Orçamentos
alter table perfis add column if not exists cliente_id bigint references clientes(id) on delete set null;

create or replace function meu_cliente_id()
returns bigint language sql security definer set search_path = public stable as $$
  select cliente_id from perfis where id = auth.uid();
$$;

create or replace function pode_ver_todos_orcamentos()
returns boolean language sql security definer set search_path = public stable as $$
  select exists (select 1 from perfis where id = auth.uid() and cargo in ('Administrador','Diretor','Gerente'));
$$;

create or replace function pode_gerenciar_estoque()
returns boolean language sql security definer set search_path = public stable as $$
  select exists (select 1 from perfis where id = auth.uid() and cargo in ('Administrador','Diretor','Gerente','Estoque'));
$$;

create table if not exists orcamentos (
  id bigint generated always as identity primary key,
  cliente_id bigint not null references clientes(id),
  vendedor_id uuid references perfis(id),
  criado_por uuid references perfis(id),
  status text not null default 'Pendente' check (status in ('Pendente','Aprovado','Rejeitado')),
  motivo_rejeicao text,
  valor_total numeric(12,2),
  margem numeric(5,2),
  imposto_total numeric(5,2),
  revisado_por uuid references perfis(id),
  revisado_em timestamptz,
  criado_em timestamptz default now()
);

alter table orcamentos enable row level security;

create policy "ver orcamentos"
  on orcamentos for select
  using (cliente_id = meu_cliente_id() or vendedor_id = auth.uid() or pode_ver_todos_orcamentos());

create policy "criar orcamentos"
  on orcamentos for insert
  with check (criado_por = auth.uid() and (cliente_id = meu_cliente_id() or pode_gerenciar_clientes() or pode_gerenciar_estoque()));

create policy "revisar orcamentos"
  on orcamentos for update
  using (vendedor_id = auth.uid() or pode_ver_todos_orcamentos())
  with check (vendedor_id = auth.uid() or pode_ver_todos_orcamentos());

create table if not exists orcamento_itens (
  id bigint generated always as identity primary key,
  orcamento_id bigint not null references orcamentos(id) on delete cascade,
  peca_id bigint references pecas(id) on delete set null,
  modelo text,
  categoria text,
  codigo text,
  descricao_resumida text,
  descricao_peca text,
  qtd integer not null default 1,
  custo_unitario numeric(12,2),
  venda_unitario numeric(12,2),
  venda_total numeric(12,2)
);

alter table orcamento_itens enable row level security;

create policy "ver itens de orcamento"
  on orcamento_itens for select
  using (exists (select 1 from orcamentos o where o.id = orcamento_id and (o.cliente_id = meu_cliente_id() or o.vendedor_id = auth.uid() or pode_ver_todos_orcamentos())));

create policy "criar itens de orcamento"
  on orcamento_itens for insert
  with check (exists (select 1 from orcamentos o where o.id = orcamento_id and o.criado_por = auth.uid()));

create policy "editar itens de orcamento"
  on orcamento_itens for update
  using (exists (select 1 from orcamentos o where o.id = orcamento_id and (o.vendedor_id = auth.uid() or pode_ver_todos_orcamentos())));

create policy "excluir itens de orcamento"
  on orcamento_itens for delete
  using (exists (select 1 from orcamentos o where o.id = orcamento_id and (o.vendedor_id = auth.uid() or pode_ver_todos_orcamentos())));

-- 7. Estoque: lotes de compra por Delivery (custo exato) e fluxo de status
create table if not exists lotes_pecas (
  id bigint generated always as identity primary key,
  codigo text not null,
  no_entrega text not null,
  valor_unitario numeric(12,2),
  qtd numeric(12,2),
  data_nf text,
  criado_em timestamptz default now(),
  unique (codigo, no_entrega)
);

create index if not exists idx_lotes_codigo on lotes_pecas (codigo);

alter table lotes_pecas enable row level security;

create policy "estoque le lotes"
  on lotes_pecas for select
  using (pode_gerenciar_estoque());

create policy "administrador gerencia lotes"
  on lotes_pecas for all
  using (is_administrador())
  with check (is_administrador());

alter table orcamentos drop constraint if exists orcamentos_status_check;
alter table orcamentos add constraint orcamentos_status_check
  check (status in (
    'Pendente de Análise','Validado pelo Vendedor','Rejeitado',
    'Aguardando Separação/Compra','Peças Compradas - Aguardando Chegada',
    'Em Estoque - Aguardando Faturamento','Faturamento Efetuado','Liberado para Retirada/Entrega',
    'Cancelado'
  ));
alter table orcamentos alter column status set default 'Pendente de Análise';

drop policy if exists "revisar orcamentos" on orcamentos;
create policy "revisar orcamentos"
  on orcamentos for update
  using (vendedor_id = auth.uid() or pode_ver_todos_orcamentos() or pode_gerenciar_estoque())
  with check (vendedor_id = auth.uid() or pode_ver_todos_orcamentos() or pode_gerenciar_estoque());

alter table orcamento_itens add column if not exists no_entrega text;
alter table orcamento_itens add column if not exists custo_real numeric(12,2);
alter table orcamento_itens add column if not exists liberado boolean default false;
alter table orcamento_itens add column if not exists liberado_por uuid references perfis(id);
alter table orcamento_itens add column if not exists liberado_em timestamptz;

drop policy if exists "editar itens de orcamento" on orcamento_itens;
create policy "editar itens de orcamento"
  on orcamento_itens for update
  using (exists (select 1 from orcamentos o where o.id = orcamento_id and (o.vendedor_id = auth.uid() or pode_ver_todos_orcamentos() or pode_gerenciar_estoque())));

-- 8. Fluxo operacional completo (compra, faturamento, separação, entrega)
alter table orcamentos add column if not exists numero_pedido_compra text;
alter table orcamentos add column if not exists no_entrega text;
alter table orcamentos add column if not exists valor_pago numeric(12,2);
alter table orcamentos add column if not exists data_pagamento date;
alter table orcamentos add column if not exists anexo_pagamento_url text;
alter table orcamentos add column if not exists pagamento_validado_por uuid references perfis(id);
alter table orcamentos add column if not exists pagamento_validado_em timestamptz;
alter table orcamentos add column if not exists separado_por uuid references perfis(id);
alter table orcamentos add column if not exists separado_em timestamptz;
alter table orcamentos add column if not exists entregue boolean default false;
alter table orcamentos add column if not exists entregue_por uuid references perfis(id);
alter table orcamentos add column if not exists entregue_em timestamptz;

insert into storage.buckets (id, name, public) values ('comprovantes', 'comprovantes', false)
on conflict (id) do nothing;

create policy "estoque le comprovantes"
  on storage.objects for select
  using (bucket_id = 'comprovantes' and pode_gerenciar_estoque());

create policy "estoque sobe comprovantes"
  on storage.objects for insert
  with check (bucket_id = 'comprovantes' and pode_gerenciar_estoque());

drop policy if exists "criar itens de orcamento" on orcamento_itens;
create policy "criar itens de orcamento"
  on orcamento_itens for insert
  with check (
    exists (
      select 1 from orcamentos o where o.id = orcamento_id
      and (o.criado_por = auth.uid() or o.vendedor_id = auth.uid() or pode_ver_todos_orcamentos() or pode_gerenciar_estoque())
    )
  );

-- 9. Pagamentos do faturamento (múltiplas formas, pagamento parcial)
create table if not exists pagamentos_orcamento (
  id bigint generated always as identity primary key,
  orcamento_id bigint not null references orcamentos(id) on delete cascade,
  forma_pagamento text not null,
  valor numeric(12,2) not null check (valor <> 0),
  data_pagamento date not null,
  anexo_url text,
  registrado_por uuid references perfis(id),
  registrado_em timestamptz default now()
);

alter table pagamentos_orcamento enable row level security;

create policy "ver pagamentos"
  on pagamentos_orcamento for select
  using (exists (select 1 from orcamentos o where o.id = orcamento_id and (o.cliente_id = meu_cliente_id() or o.vendedor_id = auth.uid() or pode_ver_todos_orcamentos() or pode_gerenciar_estoque())));

create policy "criar pagamentos"
  on pagamentos_orcamento for insert
  with check (exists (select 1 from orcamentos o where o.id = orcamento_id and pode_gerenciar_estoque()));

create policy "excluir pagamentos"
  on pagamentos_orcamento for delete
  using (exists (select 1 from orcamentos o where o.id = orcamento_id and pode_gerenciar_estoque()));

-- 10. Liberação parcial (pedido "filho" pra peça pendente)
alter table orcamentos add column if not exists pedido_pai_id bigint references orcamentos(id);
alter table orcamentos add column if not exists parcial boolean default false;

alter table notificacoes drop constraint if exists notificacoes_tipo_check;
alter table notificacoes add constraint notificacoes_tipo_check
  check (tipo in ('esqueci_senha', 'pedido_pendente_pronto'));

create policy "estoque cria notificacao de pendencia"
  on notificacoes for insert
  with check (tipo = 'pedido_pendente_pronto' and pode_gerenciar_estoque());

-- 11. Desconto no orçamento
alter table orcamentos add column if not exists desconto numeric(12,2) default 0;

-- 12. Pagamento na revisão do vendedor + marca "sem pagamento"
alter table orcamentos add column if not exists sem_pagamento boolean default false;

alter table notificacoes drop constraint if exists notificacoes_tipo_check;
alter table notificacoes add constraint notificacoes_tipo_check
  check (tipo in ('esqueci_senha', 'pedido_pendente_pronto', 'pedido_sem_pagamento'));

create policy "vendedor avisa pedido sem pagamento"
  on notificacoes for insert
  with check (tipo = 'pedido_sem_pagamento' and pode_gerenciar_clientes());

-- 13. Ajustes de permissão: Vendedor gerencia pagamento, tela de Pagamentos vê qualquer pedido
drop policy if exists "criar pagamentos" on pagamentos_orcamento;
create policy "criar pagamentos"
  on pagamentos_orcamento for insert
  with check (exists (select 1 from orcamentos o where o.id = orcamento_id and (pode_gerenciar_clientes() or pode_gerenciar_estoque())));

create policy "editar pagamentos"
  on pagamentos_orcamento for update
  using (exists (select 1 from orcamentos o where o.id = orcamento_id and (pode_gerenciar_clientes() or pode_gerenciar_estoque())));

drop policy if exists "excluir pagamentos" on pagamentos_orcamento;
create policy "excluir pagamentos"
  on pagamentos_orcamento for delete
  using (exists (select 1 from orcamentos o where o.id = orcamento_id and (pode_gerenciar_clientes() or pode_gerenciar_estoque())));

drop policy if exists "ver orcamentos" on orcamentos;
create policy "ver orcamentos"
  on orcamentos for select
  using (cliente_id = meu_cliente_id() or vendedor_id = auth.uid() or pode_ver_todos_orcamentos() or pode_gerenciar_estoque());

drop policy if exists "ver itens de orcamento" on orcamento_itens;
create policy "ver itens de orcamento"
  on orcamento_itens for select
  using (exists (select 1 from orcamentos o where o.id = orcamento_id and (o.cliente_id = meu_cliente_id() or o.vendedor_id = auth.uid() or pode_ver_todos_orcamentos() or pode_gerenciar_estoque())));

drop policy if exists "ver pagamentos" on pagamentos_orcamento;
create policy "ver pagamentos"
  on pagamentos_orcamento for select
  using (exists (select 1 from orcamentos o where o.id = orcamento_id and (o.cliente_id = meu_cliente_id() or o.vendedor_id = auth.uid() or pode_ver_todos_orcamentos() or pode_gerenciar_estoque())));

-- Busca pontual por número exato pra tela de Pagamentos — não abre listagem geral
create or replace function buscar_orcamento_pagamento(pid bigint)
returns setof orcamentos
language sql security definer set search_path = public stable as $$
  select * from orcamentos where id = pid and (pode_gerenciar_clientes() or pode_gerenciar_estoque());
$$;

create or replace function buscar_itens_pagamento(pid bigint)
returns setof orcamento_itens
language sql security definer set search_path = public stable as $$
  select oi.* from orcamento_itens oi
  where oi.orcamento_id = pid
  and exists (select 1 from orcamentos o where o.id = pid and (pode_gerenciar_clientes() or pode_gerenciar_estoque()));
$$;

create or replace function buscar_pagamentos_pagamento(pid bigint)
returns setof pagamentos_orcamento
language sql security definer set search_path = public stable as $$
  select po.* from pagamentos_orcamento po
  where po.orcamento_id = pid
  and exists (select 1 from orcamentos o where o.id = pid and (pode_gerenciar_clientes() or pode_gerenciar_estoque()))
  order by po.registrado_em;
$$;

-- 14. Módulo Financeiro
create or replace function eh_financeiro()
returns boolean language sql security definer set search_path = public stable as $$
  select exists (select 1 from perfis where id = auth.uid() and cargo in ('Administrador','Financeiro'));
$$;

alter table orcamentos add column if not exists recebimento_confirmado boolean default false;
alter table orcamentos add column if not exists recebimento_confirmado_por uuid references perfis(id);
alter table orcamentos add column if not exists recebimento_confirmado_em timestamptz;

create policy "financeiro confirma recebimento"
  on orcamentos for update
  using (eh_financeiro())
  with check (eh_financeiro());

alter table orcamento_itens add column if not exists custo_pago_fabricante boolean default false;
alter table orcamento_itens add column if not exists custo_pago_fabricante_por uuid references perfis(id);
alter table orcamento_itens add column if not exists custo_pago_fabricante_em timestamptz;

create policy "financeiro confirma pagamento fabricante"
  on orcamento_itens for update
  using (eh_financeiro())
  with check (eh_financeiro());

create policy "financeiro le orcamentos"
  on orcamentos for select
  using (eh_financeiro());

create policy "financeiro le itens"
  on orcamento_itens for select
  using (eh_financeiro());

create policy "financeiro le pagamentos"
  on pagamentos_orcamento for select
  using (eh_financeiro());

create policy "financeiro le clientes"
  on clientes for select
  using (eh_financeiro());

-- 15. Pagamento herdado do pedido pai (liberação parcial)
alter table orcamentos add column if not exists valor_herdado_pai numeric(12,2) default 0;

-- 16. Multi-unidade — Fase 1: cadastro de unidades e vínculo com usuários
create table if not exists unidades (
  id bigint generated always as identity primary key,
  nome text not null,
  asc_cod text not null unique check (asc_cod ~ '^[0-9]{7}$'),
  proximo_numero_pedido integer not null default 1,
  ativo boolean not null default true,
  criado_em timestamptz default now()
);

create table if not exists perfis_unidades (
  id bigint generated always as identity primary key,
  perfil_id uuid not null references perfis(id) on delete cascade,
  unidade_id bigint not null references unidades(id) on delete cascade,
  criado_em timestamptz default now(),
  unique (perfil_id, unidade_id)
);

alter table unidades enable row level security;
alter table perfis_unidades enable row level security;

create policy "ve unidades vinculadas ou gestor"
  on unidades for select
  using (pode_gerenciar_usuarios() or exists (select 1 from perfis_unidades pu where pu.unidade_id = unidades.id and pu.perfil_id = auth.uid()));

create policy "admin gerencia unidades"
  on unidades for all
  using (is_administrador())
  with check (is_administrador());

create policy "ve proprios vinculos ou gestor"
  on perfis_unidades for select
  using (perfil_id = auth.uid() or pode_gerenciar_usuarios());

create policy "gestor gerencia vinculos"
  on perfis_unidades for all
  using (pode_gerenciar_usuarios())
  with check (pode_gerenciar_usuarios());
-- ================================================================
-- MULTI-UNIDADE — FASE 3: Catálogo compartilhado + preço por unidade
-- Rode este arquivo inteiro no SQL Editor do Supabase
-- ================================================================

-- 1. Renomeia "pecas" -> "pecas_catalogo" (preserva todos os ids e a
--    referência que orcamento_itens.peca_id já tem pra essa tabela)
alter table pecas rename to pecas_catalogo;

-- 2. Nova tabela de preços — isolada por unidade
create table if not exists pecas_precos (
  id bigint generated always as identity primary key,
  unidade_id bigint not null references unidades(id),
  codigo text not null,
  valor_unitario numeric(12,2),
  data_referencia text,
  atualizado_em timestamptz default now(),
  unique (unidade_id, codigo)
);
create index if not exists idx_pecas_precos_codigo on pecas_precos (codigo);
create index if not exists idx_pecas_precos_unidade on pecas_precos (unidade_id);

-- 3. Migra os preços que já existem hoje pra ESC Santos
insert into pecas_precos (unidade_id, codigo, valor_unitario, data_referencia, atualizado_em)
select distinct on (pc.codigo)
  (select id from unidades where asc_cod = '3197760'),
  pc.codigo, pc.valor_unitario, pc.data_referencia, pc.atualizado_em
from pecas_catalogo pc
where pc.valor_unitario is not null
order by pc.codigo, pc.atualizado_em desc nulls last
on conflict (unidade_id, codigo) do nothing;

-- 4. Remove as colunas de preço do catálogo (agora vivem em pecas_precos)
alter table pecas_catalogo drop column if exists valor_unitario;
alter table pecas_catalogo drop column if exists data_referencia;

-- 5. lotes_pecas ganha unidade_id (delivery/lote é sempre de uma unidade específica)
alter table lotes_pecas add column if not exists unidade_id bigint references unidades(id);
update lotes_pecas set unidade_id = (select id from unidades where asc_cod = '3197760') where unidade_id is null;
alter table lotes_pecas alter column unidade_id set not null;
alter table lotes_pecas drop constraint if exists lotes_pecas_codigo_no_entrega_key;
alter table lotes_pecas add constraint lotes_pecas_unidade_codigo_entrega_key unique (unidade_id, codigo, no_entrega);

-- 6. pecas_processamentos ganha unidade_id (rastreia quem subiu o quê, de qual unidade)
alter table pecas_processamentos add column if not exists unidade_id bigint references unidades(id);
update pecas_processamentos set unidade_id = (select id from unidades where asc_cod = '3197760') where unidade_id is null;

-- 7. RLS de pecas_precos — só vê/gerencia preço de unidade que tem vínculo
alter table pecas_precos enable row level security;

create policy "ve precos da propria unidade"
  on pecas_precos for select
  using (exists (select 1 from perfis_unidades pu where pu.unidade_id = pecas_precos.unidade_id and pu.perfil_id = auth.uid()));

create policy "admin grava precos da propria unidade"
  on pecas_precos for insert
  with check (is_administrador() and exists (select 1 from perfis_unidades pu where pu.unidade_id = pecas_precos.unidade_id and pu.perfil_id = auth.uid()));

create policy "admin atualiza precos da propria unidade"
  on pecas_precos for update
  using (is_administrador() and exists (select 1 from perfis_unidades pu where pu.unidade_id = pecas_precos.unidade_id and pu.perfil_id = auth.uid()))
  with check (is_administrador() and exists (select 1 from perfis_unidades pu where pu.unidade_id = pecas_precos.unidade_id and pu.perfil_id = auth.uid()));

-- 8. RLS de lotes_pecas — mesma regra, agora por unidade
drop policy if exists "estoque le lotes" on lotes_pecas;
create policy "estoque le lotes"
  on lotes_pecas for select
  using (pode_gerenciar_estoque() and exists (select 1 from perfis_unidades pu where pu.unidade_id = lotes_pecas.unidade_id and pu.perfil_id = auth.uid()));

drop policy if exists "administrador gerencia lotes" on lotes_pecas;
create policy "administrador gerencia lotes"
  on lotes_pecas for all
  using (is_administrador() and exists (select 1 from perfis_unidades pu where pu.unidade_id = lotes_pecas.unidade_id and pu.perfil_id = auth.uid()))
  with check (is_administrador() and exists (select 1 from perfis_unidades pu where pu.unidade_id = lotes_pecas.unidade_id and pu.perfil_id = auth.uid()));

-- 9. Função que junta catálogo (compartilhado) + preço (da unidade pedida)
--    substitui a antiga consulta direta em "pecas" nas telas do sistema
create or replace function buscar_pecas(p_unidade_id bigint)
returns table (
  id bigint,
  modelo text,
  categoria text,
  codigo text,
  descricao_resumida text,
  descricao_peca text,
  valor_unitario numeric,
  data_referencia text
)
language sql stable as $$
  select c.id, c.modelo, c.categoria, c.codigo, c.descricao_resumida, c.descricao_peca,
         p.valor_unitario, p.data_referencia
  from pecas_catalogo c
  left join pecas_precos p on p.codigo = c.codigo and p.unidade_id = p_unidade_id;
$$;
-- 17. Multi-unidade — Fase 3 (ver fase3_catalogo_precos.sql, já incluído acima)
-- ================================================================
-- MULTI-UNIDADE — FASE 4: Isolar dados operacionais por unidade
-- Rode este arquivo inteiro no SQL Editor do Supabase
-- ================================================================

-- 1. orcamentos ganha unidade_id (tudo que já existe hoje vira ESC Santos)
alter table orcamentos add column if not exists unidade_id bigint references unidades(id);
update orcamentos set unidade_id = (select id from unidades where asc_cod = '3197760') where unidade_id is null;
alter table orcamentos alter column unidade_id set not null;

-- 2. Ver orçamentos: cliente sempre vê os seus (compartilhado entre unidades);
--    equipe só vê se tiver vínculo com a unidade DAQUELE pedido específico
drop policy if exists "ver orcamentos" on orcamentos;
create policy "ver orcamentos"
  on orcamentos for select
  using (
    cliente_id = meu_cliente_id()
    or (
      exists (select 1 from perfis_unidades pu where pu.unidade_id = orcamentos.unidade_id and pu.perfil_id = auth.uid())
      and (vendedor_id = auth.uid() or pode_ver_todos_orcamentos() or pode_gerenciar_estoque())
    )
  );

drop policy if exists "financeiro le orcamentos" on orcamentos;
create policy "financeiro le orcamentos"
  on orcamentos for select
  using (eh_financeiro() and exists (select 1 from perfis_unidades pu where pu.unidade_id = orcamentos.unidade_id and pu.perfil_id = auth.uid()));

-- 3. Criar orçamento: precisa ter vínculo com a unidade que está sendo gravada
drop policy if exists "criar orcamentos" on orcamentos;
create policy "criar orcamentos"
  on orcamentos for insert
  with check (
    criado_por = auth.uid()
    and exists (select 1 from perfis_unidades pu where pu.unidade_id = orcamentos.unidade_id and pu.perfil_id = auth.uid())
    and (cliente_id = meu_cliente_id() or pode_gerenciar_clientes() or pode_gerenciar_estoque())
  );

-- 4. Revisar/editar orçamento (Aprovar/Rejeitar/Ajustar/avançar status): mesma regra de vínculo
drop policy if exists "revisar orcamentos" on orcamentos;
create policy "revisar orcamentos"
  on orcamentos for update
  using (
    exists (select 1 from perfis_unidades pu where pu.unidade_id = orcamentos.unidade_id and pu.perfil_id = auth.uid())
    and (vendedor_id = auth.uid() or pode_ver_todos_orcamentos() or pode_gerenciar_estoque())
  );

drop policy if exists "financeiro confirma recebimento" on orcamentos;
create policy "financeiro confirma recebimento"
  on orcamentos for update
  using (eh_financeiro() and exists (select 1 from perfis_unidades pu where pu.unidade_id = orcamentos.unidade_id and pu.perfil_id = auth.uid()))
  with check (eh_financeiro() and exists (select 1 from perfis_unidades pu where pu.unidade_id = orcamentos.unidade_id and pu.perfil_id = auth.uid()));

-- 5. Itens do orçamento: herdam a regra do pedido
drop policy if exists "ver itens de orcamento" on orcamento_itens;
create policy "ver itens de orcamento"
  on orcamento_itens for select
  using (
    exists (
      select 1 from orcamentos o where o.id = orcamento_id
      and (
        o.cliente_id = meu_cliente_id()
        or (
          exists (select 1 from perfis_unidades pu where pu.unidade_id = o.unidade_id and pu.perfil_id = auth.uid())
          and (o.vendedor_id = auth.uid() or pode_ver_todos_orcamentos() or pode_gerenciar_estoque())
        )
      )
    )
  );

drop policy if exists "financeiro le itens" on orcamento_itens;
create policy "financeiro le itens"
  on orcamento_itens for select
  using (
    eh_financeiro() and exists (
      select 1 from orcamentos o where o.id = orcamento_id
      and exists (select 1 from perfis_unidades pu where pu.unidade_id = o.unidade_id and pu.perfil_id = auth.uid())
    )
  );

drop policy if exists "financeiro confirma pagamento fabricante" on orcamento_itens;
create policy "financeiro confirma pagamento fabricante"
  on orcamento_itens for update
  using (
    eh_financeiro() and exists (
      select 1 from orcamentos o where o.id = orcamento_id
      and exists (select 1 from perfis_unidades pu where pu.unidade_id = o.unidade_id and pu.perfil_id = auth.uid())
    )
  )
  with check (
    eh_financeiro() and exists (
      select 1 from orcamentos o where o.id = orcamento_id
      and exists (select 1 from perfis_unidades pu where pu.unidade_id = o.unidade_id and pu.perfil_id = auth.uid())
    )
  );

drop policy if exists "criar itens de orcamento" on orcamento_itens;
create policy "criar itens de orcamento"
  on orcamento_itens for insert
  with check (
    exists (
      select 1 from orcamentos o where o.id = orcamento_id
      and exists (select 1 from perfis_unidades pu where pu.unidade_id = o.unidade_id and pu.perfil_id = auth.uid())
      and (o.criado_por = auth.uid() or o.vendedor_id = auth.uid() or pode_ver_todos_orcamentos() or pode_gerenciar_estoque())
    )
  );

-- 6. Pagamentos: mesma regra de vínculo por unidade
drop policy if exists "ver pagamentos" on pagamentos_orcamento;
create policy "ver pagamentos"
  on pagamentos_orcamento for select
  using (
    exists (
      select 1 from orcamentos o where o.id = orcamento_id
      and (
        o.cliente_id = meu_cliente_id()
        or (
          exists (select 1 from perfis_unidades pu where pu.unidade_id = o.unidade_id and pu.perfil_id = auth.uid())
          and (o.vendedor_id = auth.uid() or pode_ver_todos_orcamentos() or pode_gerenciar_estoque())
        )
      )
    )
  );

drop policy if exists "financeiro le pagamentos" on pagamentos_orcamento;
create policy "financeiro le pagamentos"
  on pagamentos_orcamento for select
  using (
    eh_financeiro() and exists (
      select 1 from orcamentos o where o.id = orcamento_id
      and exists (select 1 from perfis_unidades pu where pu.unidade_id = o.unidade_id and pu.perfil_id = auth.uid())
    )
  );

drop policy if exists "criar pagamentos" on pagamentos_orcamento;
create policy "criar pagamentos"
  on pagamentos_orcamento for insert
  with check (
    exists (
      select 1 from orcamentos o where o.id = orcamento_id
      and exists (select 1 from perfis_unidades pu where pu.unidade_id = o.unidade_id and pu.perfil_id = auth.uid())
      and (pode_gerenciar_clientes() or pode_gerenciar_estoque())
    )
  );

drop policy if exists "editar pagamentos" on pagamentos_orcamento;
create policy "editar pagamentos"
  on pagamentos_orcamento for update
  using (
    exists (
      select 1 from orcamentos o where o.id = orcamento_id
      and exists (select 1 from perfis_unidades pu where pu.unidade_id = o.unidade_id and pu.perfil_id = auth.uid())
      and (pode_gerenciar_clientes() or pode_gerenciar_estoque())
    )
  );

drop policy if exists "excluir pagamentos" on pagamentos_orcamento;
create policy "excluir pagamentos"
  on pagamentos_orcamento for delete
  using (
    exists (
      select 1 from orcamentos o where o.id = orcamento_id
      and exists (select 1 from perfis_unidades pu where pu.unidade_id = o.unidade_id and pu.perfil_id = auth.uid())
      and (pode_gerenciar_clientes() or pode_gerenciar_estoque())
    )
  );

-- 7. Função de busca pontual da tela Pagamentos — agora também confere a unidade
drop function if exists buscar_orcamento_pagamento(bigint);
create or replace function buscar_orcamento_pagamento(pid bigint)
returns setof orcamentos
language sql security definer set search_path = public stable as $$
  select o.* from orcamentos o
  where o.id = pid
  and (pode_gerenciar_clientes() or pode_gerenciar_estoque())
  and exists (select 1 from perfis_unidades pu where pu.unidade_id = o.unidade_id and pu.perfil_id = auth.uid());
$$;

drop function if exists buscar_itens_pagamento(bigint);
create or replace function buscar_itens_pagamento(pid bigint)
returns setof orcamento_itens
language sql security definer set search_path = public stable as $$
  select oi.* from orcamento_itens oi
  where oi.orcamento_id = pid
  and exists (
    select 1 from orcamentos o where o.id = pid
    and (pode_gerenciar_clientes() or pode_gerenciar_estoque())
    and exists (select 1 from perfis_unidades pu where pu.unidade_id = o.unidade_id and pu.perfil_id = auth.uid())
  );
$$;

drop function if exists buscar_pagamentos_pagamento(bigint);
create or replace function buscar_pagamentos_pagamento(pid bigint)
returns setof pagamentos_orcamento
language sql security definer set search_path = public stable as $$
  select po.* from pagamentos_orcamento po
  where po.orcamento_id = pid
  and exists (
    select 1 from orcamentos o where o.id = pid
    and (pode_gerenciar_clientes() or pode_gerenciar_estoque())
    and exists (select 1 from perfis_unidades pu where pu.unidade_id = o.unidade_id and pu.perfil_id = auth.uid())
  )
  order by po.registrado_em;
$$;
-- ================================================================
-- MULTI-UNIDADE — FASE 4b: Numeração própria de pedido por unidade
-- Rode este arquivo inteiro no SQL Editor do Supabase
-- ================================================================

-- 1. Coluna do número exibido (por unidade)
alter table orcamentos add column if not exists numero_unidade integer;

-- 2. Pedidos que já existem hoje (todos ESC Santos) mantêm o número que já tinham,
--    preservando a numeração que você já está acostumado a ver
update orcamentos set numero_unidade = id where numero_unidade is null;
alter table orcamentos alter column numero_unidade set not null;

-- 3. O contador de cada unidade continua de onde os pedidos existentes pararam
update unidades u
set proximo_numero_pedido = coalesce((select max(o.numero_unidade) + 1 from orcamentos o where o.unidade_id = u.id), 1);

-- 4. Função que reserva o próximo número de forma atômica (evita dois pedidos com o mesmo número)
create or replace function proximo_numero_pedido(p_unidade_id bigint)
returns integer
language plpgsql security definer set search_path = public as $$
declare
  numero integer;
begin
  if not exists (select 1 from perfis_unidades pu where pu.unidade_id = p_unidade_id and pu.perfil_id = auth.uid()) then
    raise exception 'Sem acesso a essa unidade';
  end if;
  update unidades set proximo_numero_pedido = proximo_numero_pedido + 1
  where id = p_unidade_id
  returning proximo_numero_pedido - 1 into numero;
  return numero;
end;
$$;

-- 5. Índice pra busca rápida por número dentro da unidade
create unique index if not exists idx_orcamentos_unidade_numero on orcamentos (unidade_id, numero_unidade);

-- 6. Busca da tela Pagamentos agora é por número da unidade + a unidade ativa (não mais pelo id interno)
drop function if exists buscar_orcamento_pagamento(bigint);
create or replace function buscar_orcamento_pagamento(p_numero integer, p_unidade_id bigint)
returns setof orcamentos
language sql security definer set search_path = public stable as $$
  select o.* from orcamentos o
  where o.numero_unidade = p_numero
  and o.unidade_id = p_unidade_id
  and (pode_gerenciar_clientes() or pode_gerenciar_estoque())
  and exists (select 1 from perfis_unidades pu where pu.unidade_id = o.unidade_id and pu.perfil_id = auth.uid());
$$;
-- ================================================================
-- CORREÇÃO — Clientes visíveis conforme a unidade do vendedor vinculado
-- Rode este arquivo inteiro no SQL Editor do Supabase
-- ================================================================

drop policy if exists "gestores de clientes leem" on clientes;
create policy "gestores de clientes leem"
  on clientes for select
  using (
    pode_gerenciar_clientes()
    and (
      vendedor_id is null
      or vendedor_id = auth.uid()
      or exists (
        select 1 from perfis_unidades pu1
        join perfis_unidades pu2 on pu1.unidade_id = pu2.unidade_id
        where pu1.perfil_id = clientes.vendedor_id and pu2.perfil_id = auth.uid()
      )
    )
  );

drop policy if exists "gestores de clientes gerenciam" on clientes;
create policy "gestores de clientes gerenciam"
  on clientes for all
  using (
    pode_gerenciar_clientes()
    and (
      vendedor_id is null
      or vendedor_id = auth.uid()
      or exists (
        select 1 from perfis_unidades pu1
        join perfis_unidades pu2 on pu1.unidade_id = pu2.unidade_id
        where pu1.perfil_id = clientes.vendedor_id and pu2.perfil_id = auth.uid()
      )
    )
  )
  with check (
    pode_gerenciar_clientes()
    and (
      vendedor_id is null
      or vendedor_id = auth.uid()
      or exists (
        select 1 from perfis_unidades pu1
        join perfis_unidades pu2 on pu1.unidade_id = pu2.unidade_id
        where pu1.perfil_id = clientes.vendedor_id and pu2.perfil_id = auth.uid()
      )
    )
  );
-- ================================================================
-- MANUTENÇÃO DO BANCO — logs de auditoria + permissão de exclusão
-- Rode este arquivo inteiro no SQL Editor do Supabase
-- ================================================================

-- Log de toda ação de manutenção (auditoria — quem fez, quando, o quê)
create table if not exists manutencao_logs (
  id bigint generated always as identity primary key,
  acao text not null,
  unidade_id bigint references unidades(id),
  executado_por uuid references perfis(id),
  detalhes jsonb,
  executado_em timestamptz default now()
);

alter table manutencao_logs enable row level security;

create policy "admin ve logs de manutencao"
  on manutencao_logs for select
  using (is_administrador());

create policy "admin cria logs de manutencao"
  on manutencao_logs for insert
  with check (is_administrador());

-- Exclusão de orçamentos: só Administrador, só da(s) unidade(s) que tem vínculo.
-- orcamento_itens e pagamentos_orcamento já têm "on delete cascade" configurado,
-- então excluir aqui já limpa tudo que depende do pedido automaticamente.
drop policy if exists "admin exclui orcamentos" on orcamentos;
create policy "admin exclui orcamentos"
  on orcamentos for delete
  using (
    is_administrador()
    and exists (select 1 from perfis_unidades pu where pu.unidade_id = orcamentos.unidade_id and pu.perfil_id = auth.uid())
  );
-- ================================================================
-- CORREÇÃO — Origem do preço na Consulta de Peças (fallback entre unidades)
-- Rode este arquivo inteiro no SQL Editor do Supabase
-- ================================================================

drop function if exists buscar_pecas(bigint);
create or replace function buscar_pecas(p_unidade_id bigint)
returns table (
  id bigint,
  modelo text,
  categoria text,
  codigo text,
  descricao_resumida text,
  descricao_peca text,
  valor_unitario numeric,
  data_referencia text,
  unidade_origem_id bigint,
  unidade_origem_nome text
)
language sql stable as $$
  select
    c.id, c.modelo, c.categoria, c.codigo, c.descricao_resumida, c.descricao_peca,
    coalesce(p_local.valor_unitario, p_fallback.valor_unitario) as valor_unitario,
    coalesce(p_local.data_referencia, p_fallback.data_referencia) as data_referencia,
    coalesce(p_local.unidade_id, p_fallback.unidade_id) as unidade_origem_id,
    coalesce(u_local.nome, u_fallback.nome) as unidade_origem_nome
  from pecas_catalogo c
  left join pecas_precos p_local
    on p_local.codigo = c.codigo and p_local.unidade_id = p_unidade_id and p_local.valor_unitario is not null
  left join unidades u_local on u_local.id = p_local.unidade_id
  left join lateral (
    select pp.unidade_id, pp.valor_unitario, pp.data_referencia
    from pecas_precos pp
    where pp.codigo = c.codigo and pp.unidade_id <> p_unidade_id and pp.valor_unitario is not null
    order by pp.atualizado_em desc
    limit 1
  ) p_fallback on p_local.valor_unitario is null
  left join unidades u_fallback on u_fallback.id = p_fallback.unidade_id;
$$;
-- ================================================================
-- CORREÇÃO — Atribuição de preço/lote pela coluna T (unidade real da compra)
-- Rode este arquivo inteiro no SQL Editor do Supabase
-- ================================================================

-- 1. pecas_precos: guarda sempre o código bruto da coluna T (asc_cod_origem).
--    unidade_id fica opcional — só é preenchido quando o código bate com uma
--    unidade já cadastrada no sistema.
alter table pecas_precos add column if not exists asc_cod_origem text;
update pecas_precos set asc_cod_origem = (select u.asc_cod from unidades u where u.id = pecas_precos.unidade_id) where asc_cod_origem is null;
alter table pecas_precos alter column unidade_id drop not null;
alter table pecas_precos drop constraint if exists pecas_precos_unidade_id_codigo_key;
alter table pecas_precos add constraint pecas_precos_asccod_codigo_key unique (asc_cod_origem, codigo);

-- 2. lotes_pecas: mesmo tratamento
alter table lotes_pecas add column if not exists asc_cod_origem text;
update lotes_pecas set asc_cod_origem = (select u.asc_cod from unidades u where u.id = lotes_pecas.unidade_id) where asc_cod_origem is null;
alter table lotes_pecas alter column unidade_id drop not null;
alter table lotes_pecas drop constraint if exists lotes_pecas_unidade_codigo_entrega_key;
alter table lotes_pecas add constraint lotes_pecas_asccod_codigo_entrega_key unique (asc_cod_origem, codigo, no_entrega);

-- 3. RLS — permite ver/gravar registros de unidade ainda não cadastrada (informativo)
drop policy if exists "ve precos da propria unidade" on pecas_precos;
create policy "ve precos da propria unidade"
  on pecas_precos for select
  using (
    unidade_id is null
    or exists (select 1 from perfis_unidades pu where pu.unidade_id = pecas_precos.unidade_id and pu.perfil_id = auth.uid())
  );

drop policy if exists "admin grava precos da propria unidade" on pecas_precos;
create policy "admin grava precos da propria unidade"
  on pecas_precos for insert
  with check (is_administrador());

drop policy if exists "admin atualiza precos da propria unidade" on pecas_precos;
create policy "admin atualiza precos da propria unidade"
  on pecas_precos for update
  using (is_administrador())
  with check (is_administrador());

drop policy if exists "estoque le lotes" on lotes_pecas;
create policy "estoque le lotes"
  on lotes_pecas for select
  using (
    pode_gerenciar_estoque()
    and (
      unidade_id is null
      or exists (select 1 from perfis_unidades pu where pu.unidade_id = lotes_pecas.unidade_id and pu.perfil_id = auth.uid())
    )
  );

drop policy if exists "administrador gerencia lotes" on lotes_pecas;
create policy "administrador gerencia lotes"
  on lotes_pecas for all
  using (is_administrador())
  with check (is_administrador());

-- 4. buscar_pecas: casa "preço local" pelo ASC COD da unidade ativa (não mais unidade_id
--    de sessão), com fallback pra outra unidade quando não achar, trazendo o código bruto
--    também pra exibir mesmo quando a unidade de origem ainda não está cadastrada.
drop function if exists buscar_pecas(bigint);
create or replace function buscar_pecas(p_unidade_id bigint)
returns table (
  id bigint,
  modelo text,
  categoria text,
  codigo text,
  descricao_resumida text,
  descricao_peca text,
  valor_unitario numeric,
  data_referencia text,
  unidade_origem_id bigint,
  unidade_origem_nome text,
  asc_cod_origem text
)
language sql stable as $$
  with unidade_atual as (select asc_cod from unidades where id = p_unidade_id)
  select
    c.id, c.modelo, c.categoria, c.codigo, c.descricao_resumida, c.descricao_peca,
    coalesce(p_local.valor_unitario, p_fallback.valor_unitario) as valor_unitario,
    coalesce(p_local.data_referencia, p_fallback.data_referencia) as data_referencia,
    coalesce(p_local.unidade_id, p_fallback.unidade_id) as unidade_origem_id,
    coalesce(u_local.nome, u_fallback.nome) as unidade_origem_nome,
    coalesce(p_local.asc_cod_origem, p_fallback.asc_cod_origem) as asc_cod_origem
  from pecas_catalogo c
  left join pecas_precos p_local
    on p_local.codigo = c.codigo
    and p_local.asc_cod_origem = (select asc_cod from unidade_atual)
    and p_local.valor_unitario is not null
  left join unidades u_local on u_local.id = p_local.unidade_id
  left join lateral (
    select pp.unidade_id, pp.valor_unitario, pp.data_referencia, pp.asc_cod_origem
    from pecas_precos pp
    where pp.codigo = c.codigo
      and pp.asc_cod_origem is distinct from (select asc_cod from unidade_atual)
      and pp.valor_unitario is not null
    order by pp.atualizado_em desc
    limit 1
  ) p_fallback on p_local.valor_unitario is null
  left join unidades u_fallback on u_fallback.id = p_fallback.unidade_id;
$$;
-- ================================================================
-- MANUTENÇÃO — permissão pra limpar catálogo/preços/lotes de peças
-- Rode este arquivo inteiro no SQL Editor do Supabase
-- ================================================================

drop policy if exists "admin exclui precos" on pecas_precos;
create policy "admin exclui precos"
  on pecas_precos for delete
  using (is_administrador());

drop policy if exists "admin exclui processamentos" on pecas_processamentos;
create policy "admin exclui processamentos"
  on pecas_processamentos for delete
  using (is_administrador());
-- ================================================================
-- IMPOSTOS POR UNIDADE
-- Rode este arquivo inteiro no SQL Editor do Supabase
-- ================================================================

alter table impostos add column if not exists unidade_id bigint references unidades(id);
update impostos set unidade_id = (select id from unidades where asc_cod = '3197760') where unidade_id is null;
alter table impostos alter column unidade_id set not null;

drop policy if exists "usuarios logados leem impostos" on impostos;
create policy "ve impostos da propria unidade"
  on impostos for select
  using (exists (select 1 from perfis_unidades pu where pu.unidade_id = impostos.unidade_id and pu.perfil_id = auth.uid()));

drop policy if exists "administrador gerencia impostos" on impostos;
create policy "admin gerencia impostos da propria unidade"
  on impostos for all
  using (is_administrador() and exists (select 1 from perfis_unidades pu where pu.unidade_id = impostos.unidade_id and pu.perfil_id = auth.uid()))
  with check (is_administrador() and exists (select 1 from perfis_unidades pu where pu.unidade_id = impostos.unidade_id and pu.perfil_id = auth.uid()));
-- ================================================================
-- ITEM 4 — trava no banco: nenhum pagamento pode ultrapassar o valor do pedido
-- ================================================================
create or replace function validar_limite_pagamento()
returns trigger
language plpgsql as $$
declare
  valor_pedido numeric;
  herdado numeric;
  total_outros numeric;
begin
  select valor_total, coalesce(valor_herdado_pai, 0) into valor_pedido, herdado
  from orcamentos where id = new.orcamento_id;

  select coalesce(sum(valor), 0) into total_outros
  from pagamentos_orcamento
  where orcamento_id = new.orcamento_id and id <> coalesce(new.id, -1);

  if new.valor > 0 and (total_outros + herdado + new.valor) > (valor_pedido + 0.01) then
    raise exception 'O total de pagamentos (R$ %) não pode ultrapassar o valor do pedido (R$ %).',
      round(total_outros + herdado + new.valor, 2), valor_pedido;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_validar_limite_pagamento on pagamentos_orcamento;
create trigger trg_validar_limite_pagamento
before insert or update on pagamentos_orcamento
for each row execute function validar_limite_pagamento();

-- ================================================================
-- ITEM 5 — Cancelamento / desistência de pedido, com estorno pro Financeiro
-- ================================================================

alter table orcamentos add column if not exists motivo_cancelamento text;
alter table orcamentos add column if not exists cancelado_por uuid references perfis(id);
alter table orcamentos add column if not exists cancelado_em timestamptz;

-- Estorno lança um pagamento NEGATIVO em pagamentos_orcamento (ver concluir_estorno abaixo),
-- então a constraint de valor precisa aceitar valores negativos, só não zero.
alter table pagamentos_orcamento drop constraint if exists pagamentos_orcamento_valor_check;
alter table pagamentos_orcamento add constraint pagamentos_orcamento_valor_check check (valor <> 0);

create table if not exists estornos (
  id bigint generated always as identity primary key,
  orcamento_id bigint not null references orcamentos(id),
  unidade_id bigint references unidades(id),
  valor numeric(12,2) not null,
  motivo text,
  status text not null default 'Pendente' check (status in ('Pendente', 'Concluído')),
  solicitado_por uuid references perfis(id),
  solicitado_em timestamptz default now(),
  processado_por uuid references perfis(id),
  processado_em timestamptz,
  observacao text
);

alter table estornos enable row level security;

create policy "ve estornos da propria unidade"
  on estornos for select
  using (
    eh_financeiro()
    or pode_gerenciar_clientes()
    or pode_gerenciar_estoque()
  );

create policy "cria estorno ao cancelar pedido"
  on estornos for insert
  with check (
    solicitado_por = auth.uid()
    and exists (
      select 1 from orcamentos o
      where o.id = orcamento_id
      and exists (select 1 from perfis_unidades pu where pu.unidade_id = o.unidade_id and pu.perfil_id = auth.uid())
      and (o.vendedor_id = auth.uid() or pode_ver_todos_orcamentos() or pode_gerenciar_estoque())
    )
  );

-- Financeiro conclui o estorno através dessa função — atualiza o pedido de estorno e
-- lança um pagamento negativo (baixa) no pedido, refletindo automaticamente em todos
-- os relatórios que já somam pagamentos_orcamento.
create or replace function concluir_estorno(p_estorno_id bigint, p_observacao text default null)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_estorno record;
begin
  if not eh_financeiro() then
    raise exception 'Sem permissão pra concluir estornos.';
  end if;

  select * into v_estorno from estornos where id = p_estorno_id and status = 'Pendente';
  if not found then
    raise exception 'Estorno não encontrado ou já processado.';
  end if;

  update estornos
  set status = 'Concluído', processado_por = auth.uid(), processado_em = now(), observacao = p_observacao
  where id = p_estorno_id;

  insert into pagamentos_orcamento (orcamento_id, forma_pagamento, valor, data_pagamento, registrado_por)
  values (v_estorno.orcamento_id, 'Estorno (baixa financeira)', -v_estorno.valor, current_date, auth.uid());
end;
$$;
-- ================================================================
-- AUDITORIA — log de login/logout, alterações de usuário e movimentações
-- Rode este arquivo inteiro no SQL Editor do Supabase
-- ================================================================

create table if not exists auditoria_logs (
  id bigint generated always as identity primary key,
  tipo_evento text not null,   -- login, logout, criacao, edicao, exclusao, status, bloqueio, desbloqueio, senha, pagamento
  entidade text not null,      -- perfis, orcamentos, clientes, pagamentos_orcamento, estoque, financeiro, base
  entidade_id text,
  usuario_id uuid references perfis(id),
  unidade_id bigint references unidades(id),
  descricao text not null,
  dados_antes jsonb,
  dados_depois jsonb,
  criado_em timestamptz default now()
);

create index if not exists idx_auditoria_criado_em on auditoria_logs (criado_em desc);
create index if not exists idx_auditoria_usuario on auditoria_logs (usuario_id);
create index if not exists idx_auditoria_unidade on auditoria_logs (unidade_id);
create index if not exists idx_auditoria_entidade on auditoria_logs (entidade);
create index if not exists idx_auditoria_tipo on auditoria_logs (tipo_evento);

alter table auditoria_logs enable row level security;

-- qualquer usuário autenticado registra o próprio evento (login/logout precisam
-- funcionar mesmo antes do perfil terminar de carregar)
create policy "usuario registra proprio log"
  on auditoria_logs for insert
  with check (usuario_id = auth.uid() or usuario_id is null);

-- Administrador vê tudo; Diretor/Gerente veem eventos gerais (sem unidade) +
-- eventos das unidades onde têm vínculo
create policy "gestor le auditoria"
  on auditoria_logs for select
  using (
    is_administrador()
    or (
      pode_gerenciar_usuarios()
      and (
        auditoria_logs.unidade_id is null
        or exists (select 1 from perfis_unidades pu where pu.unidade_id = auditoria_logs.unidade_id and pu.perfil_id = auth.uid())
      )
    )
  );
-- ================================================================
-- MÓDULO FISCAL — Nota Fiscal por pedido + obrigatoriedade por unidade
-- Rode este arquivo inteiro no SQL Editor do Supabase
-- ================================================================

-- 1. Unidade: se ela é obrigada a emitir Nota Fiscal de venda.
--    Default true (obrigatória) — o cadastro de unidade pede essa resposta
--    explicitamente na hora de criar/editar.
alter table unidades add column if not exists obriga_nota_fiscal boolean not null default true;

-- 2. Pedido: dado da Nota Fiscal emitida, ou marcação de "emitir depois".
--    A emissão é liberada a partir do status "Faturamento Efetuado" (não
--    bloqueia nenhuma etapa — é só registro/controle).
alter table orcamentos add column if not exists nota_fiscal_numero text;
alter table orcamentos add column if not exists nota_fiscal_emitida_por uuid references perfis(id);
alter table orcamentos add column if not exists nota_fiscal_emitida_em timestamptz;
alter table orcamentos add column if not exists nota_fiscal_emitir_depois boolean not null default false;
alter table orcamentos add column if not exists nota_fiscal_marcada_depois_por uuid references perfis(id);
alter table orcamentos add column if not exists nota_fiscal_marcada_depois_em timestamptz;
alter table orcamentos add column if not exists nota_fiscal_observacao text;

-- 3. Quem pode gerenciar a Nota Fiscal do pedido (tela de Estoque e o novo
--    menu Fiscal): Administrador, Diretor, Gerente, Estoque e Financeiro.
--    A policy "revisar orcamentos" já existente não inclui Financeiro, então
--    criamos uma policy de update dedicada (mesmo padrão usado em "financeiro
--    confirma recebimento").
create or replace function pode_gerenciar_fiscal()
returns boolean language sql security definer set search_path = public stable as $$
  select exists (select 1 from perfis where id = auth.uid() and cargo in ('Administrador','Diretor','Gerente','Estoque','Financeiro'));
$$;

drop policy if exists "gerencia nota fiscal do pedido" on orcamentos;
create policy "gerencia nota fiscal do pedido"
  on orcamentos for update
  using (pode_gerenciar_fiscal() and exists (select 1 from perfis_unidades pu where pu.unidade_id = orcamentos.unidade_id and pu.perfil_id = auth.uid()))
  with check (pode_gerenciar_fiscal() and exists (select 1 from perfis_unidades pu where pu.unidade_id = orcamentos.unidade_id and pu.perfil_id = auth.uid()));

-- 4. Índice pra acelerar o dashboard Fiscal (pedidos liberados sem NF, por unidade).
create index if not exists idx_orcamentos_nf_pendente on orcamentos (unidade_id, status) where nota_fiscal_numero is null;

-- 5. Evita registrar o mesmo número de NF duas vezes na mesma unidade
--    (cada unidade tem sua própria numeração fiscal).
create unique index if not exists idx_orcamentos_nf_numero_unico on orcamentos (unidade_id, nota_fiscal_numero) where nota_fiscal_numero is not null;

-- ================================================================
-- CARREGAR BASES — data da solicitação da Base GSPN (coluna Q)
-- Rode este arquivo inteiro no SQL Editor do Supabase
-- ================================================================

-- Guarda a data de solicitação mais recente encontrada na Base GSPN de cada
-- processamento — identifica até quando aquele arquivo veio atualizado.
alter table pecas_processamentos add column if not exists gspn_data_solicitacao_max text;

-- ================================================================
-- MÓDULO RELATÓRIOS — Resumo (margem/comissão por pedido entregue)
-- Rode este arquivo inteiro no SQL Editor do Supabase
-- ================================================================

-- Percentual de comissão de cada vendedor sobre o valor pago do pedido.
-- Fica em branco (null) até alguém cadastrar — o relatório trata null como 0%.
alter table perfis add column if not exists comissao_percentual numeric(5,2);

-- ================================================================
-- CARGO SUPERVISOR — mesmas permissões de Gerente, por enquanto
-- Rode este arquivo inteiro no SQL Editor do Supabase
-- ================================================================

alter table perfis drop constraint if exists perfis_cargo_check;
alter table perfis add constraint perfis_cargo_check
  check (cargo in ('Administrador','Diretor','Gerente','Supervisor','Vendedor','Estoque','Financeiro','Cliente'));

create or replace function pode_gerenciar_usuarios()
returns boolean language sql security definer set search_path = public stable as $$
  select exists (
    select 1 from perfis
    where id = auth.uid() and cargo in ('Administrador','Diretor','Gerente','Supervisor')
  );
$$;

create or replace function pode_gerenciar_clientes()
returns boolean language sql security definer set search_path = public stable as $$
  select exists (
    select 1 from perfis
    where id = auth.uid() and cargo in ('Administrador','Diretor','Gerente','Supervisor','Vendedor')
  );
$$;

create or replace function pode_ver_todos_orcamentos()
returns boolean language sql security definer set search_path = public stable as $$
  select exists (select 1 from perfis where id = auth.uid() and cargo in ('Administrador','Diretor','Gerente','Supervisor'));
$$;

create or replace function pode_gerenciar_estoque()
returns boolean language sql security definer set search_path = public stable as $$
  select exists (select 1 from perfis where id = auth.uid() and cargo in ('Administrador','Diretor','Gerente','Supervisor','Estoque'));
$$;

create or replace function pode_gerenciar_fiscal()
returns boolean language sql security definer set search_path = public stable as $$
  select exists (select 1 from perfis where id = auth.uid() and cargo in ('Administrador','Diretor','Gerente','Supervisor','Estoque','Financeiro'));
$$;

-- ================================================================
-- MÓDULO ESTOQUE — liberar pedido pro faturamento sem pagamento total
-- Rode este arquivo inteiro no SQL Editor do Supabase
-- ================================================================

-- Quem liberou, quando e por quê. sem_pagamento (já existente) continua
-- marcando o pedido como pendência de pagamento nas telas que já usam esse
-- selo (Orçamentos, Estoque, Financeiro).
alter table orcamentos add column if not exists liberado_sem_pagamento_por uuid references perfis(id);
alter table orcamentos add column if not exists liberado_sem_pagamento_em timestamptz;
alter table orcamentos add column if not exists liberado_sem_pagamento_motivo text;

-- ================================================================
-- FINANCEIRO — registrar pagamento direto pelo Contas a Receber
-- O Financeiro já podia ver pedidos/pagamentos; agora também pode
-- registrar/editar pagamento e subir comprovante, pra quitar a pendência
-- sem precisar de outro cargo.
-- ================================================================

drop policy if exists "financeiro registra pagamento" on pagamentos_orcamento;
create policy "financeiro registra pagamento"
  on pagamentos_orcamento for insert
  with check (
    eh_financeiro() and exists (
      select 1 from orcamentos o where o.id = orcamento_id
      and exists (select 1 from perfis_unidades pu where pu.unidade_id = o.unidade_id and pu.perfil_id = auth.uid())
    )
  );

drop policy if exists "financeiro edita pagamento" on pagamentos_orcamento;
create policy "financeiro edita pagamento"
  on pagamentos_orcamento for update
  using (
    eh_financeiro() and exists (
      select 1 from orcamentos o where o.id = orcamento_id
      and exists (select 1 from perfis_unidades pu where pu.unidade_id = o.unidade_id and pu.perfil_id = auth.uid())
    )
  )
  with check (
    eh_financeiro() and exists (
      select 1 from orcamentos o where o.id = orcamento_id
      and exists (select 1 from perfis_unidades pu where pu.unidade_id = o.unidade_id and pu.perfil_id = auth.uid())
    )
  );

drop policy if exists "financeiro exclui pagamento" on pagamentos_orcamento;
create policy "financeiro exclui pagamento"
  on pagamentos_orcamento for delete
  using (
    eh_financeiro() and exists (
      select 1 from orcamentos o where o.id = orcamento_id
      and exists (select 1 from perfis_unidades pu where pu.unidade_id = o.unidade_id and pu.perfil_id = auth.uid())
    )
  );

drop policy if exists "financeiro le comprovantes" on storage.objects;
create policy "financeiro le comprovantes"
  on storage.objects for select
  using (bucket_id = 'comprovantes' and eh_financeiro());

drop policy if exists "financeiro sobe comprovantes" on storage.objects;
create policy "financeiro sobe comprovantes"
  on storage.objects for insert
  with check (bucket_id = 'comprovantes' and eh_financeiro());

-- ================================================================
-- CORREÇÃO — Cliente (login próprio) precisa ler seu próprio cadastro
-- em "clientes" para que o vendedor_id seja herdado no orçamento
-- criado no autoatendimento (carrinho). Sem isso, o RLS bloqueia a
-- leitura (só gestores/financeiro liam a tabela) e o pedido do
-- cliente ficava sem vendedor.
-- ================================================================
drop policy if exists "cliente le seu proprio cadastro" on clientes;
create policy "cliente le seu proprio cadastro"
  on clientes for select
  using (id = meu_cliente_id());

-- ================================================================
-- OS Interna + status "Produto Entregue" + aviso de retirada pro cliente
-- ================================================================

-- OS Interna: nº da ordem de serviço do sistema interno da loja, acompanha
-- o pedido até a finalização e serve de referência pro chamado da NF.
alter table orcamentos add column if not exists os_interna text;

-- Marca se o cliente já viu o pop-up "pedido pronto pra retirada".
alter table orcamentos add column if not exists aviso_retirada_visto boolean not null default false;

drop policy if exists "cliente marca aviso de retirada visto" on orcamentos;
create policy "cliente marca aviso de retirada visto"
  on orcamentos for update
  using (cliente_id = meu_cliente_id())
  with check (cliente_id = meu_cliente_id());

-- Novo status "Produto Entregue": passa a ser um status real do pedido
-- (antes só existia o boolean "entregue" em cima de "Liberado para Retirada/Entrega").
alter table orcamentos drop constraint if exists orcamentos_status_check;
alter table orcamentos add constraint orcamentos_status_check
  check (status in (
    'Pendente de Análise','Validado pelo Vendedor','Rejeitado',
    'Aguardando Separação/Compra','Peças Compradas - Aguardando Chegada',
    'Em Estoque - Aguardando Faturamento','Faturamento Efetuado','Liberado para Retirada/Entrega',
    'Produto Entregue',
    'Cancelado'
  ));

-- Migra os pedidos já entregues no passado pro novo status.
update orcamentos set status = 'Produto Entregue' where status = 'Liberado para Retirada/Entrega' and entregue = true;

-- ================================================================
-- Indicador online mostra login + data/hora do login, balões de novo
-- pedido / pendência no estoque em tempo real
-- ================================================================

-- Data/hora do login (diferente de visto_em, que é o "last seen" do heartbeat).
alter table perfis add column if not exists ultimo_login_em timestamptz;

drop function if exists usuarios_online();
create or replace function usuarios_online()
returns table(id uuid, nome text, foto_url text, login text, ultimo_login_em timestamptz)
language sql security definer set search_path = public stable as $$
  select id, nome, foto_url, login, ultimo_login_em from perfis
  where visto_em > now() - interval '2 minutes'
    and coalesce(bloqueado, false) = false
  order by nome;
$$;

-- Realtime: precisa da tabela na publicação e do registro antigo completo
-- (senão o "old" do evento UPDATE só vem com o id, e não dá pra comparar status).
alter table orcamentos replica identity full;

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'orcamentos'
  ) then
    alter publication supabase_realtime add table orcamentos;
  end if;
end $$;

-- ================================================================
-- Carregar Bases: além do Administrador, quem "gerencia estoque" também
-- pode carregar/reprocessar as bases (Diretor, Gerente, Supervisor, Estoque).
-- ================================================================

drop policy if exists "administrador gerencia pecas" on pecas_catalogo;
create policy "administrador gerencia pecas"
  on pecas_catalogo for all
  using (pode_gerenciar_estoque())
  with check (pode_gerenciar_estoque());

drop policy if exists "administrador insere log de processamento" on pecas_processamentos;
create policy "administrador insere log de processamento"
  on pecas_processamentos for insert
  with check (pode_gerenciar_estoque());

drop policy if exists "admin grava precos da propria unidade" on pecas_precos;
create policy "admin grava precos da propria unidade"
  on pecas_precos for insert
  with check (pode_gerenciar_estoque());

drop policy if exists "admin atualiza precos da propria unidade" on pecas_precos;
create policy "admin atualiza precos da propria unidade"
  on pecas_precos for update
  using (pode_gerenciar_estoque())
  with check (pode_gerenciar_estoque());

drop policy if exists "admin exclui precos" on pecas_precos;
create policy "admin exclui precos"
  on pecas_precos for delete
  using (pode_gerenciar_estoque());

drop policy if exists "administrador gerencia lotes" on lotes_pecas;
create policy "administrador gerencia lotes"
  on lotes_pecas for all
  using (pode_gerenciar_estoque())
  with check (pode_gerenciar_estoque());

drop policy if exists "admin exclui processamentos" on pecas_processamentos;
create policy "admin exclui processamentos"
  on pecas_processamentos for delete
  using (pode_gerenciar_estoque());

-- ================================================================
-- VISÃO 360º — feed de atividade ao vivo (Realtime em cima de auditoria_logs)
-- Rode este arquivo inteiro no SQL Editor do Supabase
-- ================================================================
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'auditoria_logs'
  ) then
    alter publication supabase_realtime add table auditoria_logs;
  end if;
end $$;

-- ================================================================
-- TEMAS VISUAIS — Retrô DOS/Clipper, Mês das Crianças, Natal
-- Rode este arquivo inteiro no SQL Editor do Supabase
-- ================================================================
alter table perfis add column if not exists tema_visual text not null default 'original';

alter table perfis drop constraint if exists perfis_tema_visual_check;
alter table perfis add constraint perfis_tema_visual_check
  check (tema_visual in ('original','dos','criancas','natal'));

-- ================================================================
-- PAGAMENTOS — busca por cliente/empresa e por OS Interna (mesma linha de
-- busca de Orçamentos). Mesma checagem de permissão das outras funções da
-- tela de Pagamentos (buscar_orcamento_pagamento etc.) — devolve uma lista
-- leve pra alimentar as sugestões, sem depender do RLS direto de orcamentos
-- (que não libera Estoque/Vendedor pra ver pedidos de outra pessoa).
-- Rode este arquivo inteiro no SQL Editor do Supabase
-- ================================================================
drop function if exists buscar_orcamentos_pagamento_lista(bigint);
create or replace function buscar_orcamentos_pagamento_lista(p_unidade_id bigint)
returns table(
  id bigint,
  numero_unidade integer,
  cliente_id bigint,
  cliente_nome text,
  cliente_nome_fantasia text,
  os_interna text,
  valor_total numeric,
  status text,
  entregue boolean
)
language sql security definer set search_path = public stable as $$
  select o.id, o.numero_unidade, o.cliente_id, c.nome, c.nome_fantasia, o.os_interna, o.valor_total, o.status, o.entregue
  from orcamentos o
  join clientes c on c.id = o.cliente_id
  where o.unidade_id = p_unidade_id
    and (pode_gerenciar_clientes() or pode_gerenciar_estoque())
    and exists (select 1 from perfis_unidades pu where pu.unidade_id = o.unidade_id and pu.perfil_id = auth.uid())
  order by o.criado_em desc;
$$;

-- ================================================================
-- FIX — Limpar unidade (Manutenção) falhava com "violates foreign key
-- constraint estornos_orcamento_id_fkey" ao excluir um orçamento que tem
-- estorno vinculado. As outras tabelas filhas de orcamentos (orcamento_itens,
-- pagamentos_orcamento) já excluem em cascata; estornos ficou de fora na
-- criação da tabela. Rode este arquivo inteiro no SQL Editor do Supabase
-- ================================================================
alter table estornos drop constraint if exists estornos_orcamento_id_fkey;
alter table estornos add constraint estornos_orcamento_id_fkey
  foreign key (orcamento_id) references orcamentos(id) on delete cascade;

-- A tabela estornos nunca teve policy de "delete" — sem isso, o RLS barra a
-- exclusão em cascata mesmo já com "on delete cascade" acima (a cascata roda
-- com a permissão de quem disparou o delete, não ignora RLS). A tela de
-- Manutenção que faz essa limpeza já é restrita a Administrador.
drop policy if exists "administrador exclui estornos" on estornos;
create policy "administrador exclui estornos"
  on estornos for delete
  using (is_administrador());

-- ================================================================
-- PEÇAS SEM CLASSIFICAÇÃO GSPN — vendáveis e consultáveis usando o custo
-- mais recente da Base Peças (lotes_pecas), mesmo sem nunca ter aparecido
-- na Base GSPN. Antes, buscar_pecas() só listava o que já estava em
-- pecas_catalogo (que só é populado a partir da Base GSPN) — um código
-- comprado mas nunca classificado ficava invisível na Consulta de Peças e
-- na busca de itens do Orçamento, mesmo já tendo custo conhecido.
-- Rode este arquivo inteiro no SQL Editor do Supabase
-- ================================================================

-- buscar_pecas precisa virar SECURITY DEFINER: lotes_pecas só é legível via
-- RLS por quem tem pode_gerenciar_estoque() (Administrador/Diretor/Gerente/
-- Estoque) — sem isso, Vendedor e Cliente não veriam nada dessas peças
-- "Não Classificado" ao chamar essa função (só custo/código são expostos,
-- nunca o nº da Delivery, então não abre nada sensível a mais do que
-- pecas_precos já expõe hoje pra esses papéis).
drop function if exists buscar_pecas(bigint);
create or replace function buscar_pecas(p_unidade_id bigint)
returns table (
  id bigint,
  modelo text,
  categoria text,
  codigo text,
  descricao_resumida text,
  descricao_peca text,
  valor_unitario numeric,
  data_referencia text,
  unidade_origem_id bigint,
  unidade_origem_nome text,
  asc_cod_origem text
)
language sql security definer set search_path = public stable as $$
  with unidade_atual as (select asc_cod from unidades where id = p_unidade_id),
  catalogadas as (
    select
      c.id, c.modelo, c.categoria, c.codigo, c.descricao_resumida, c.descricao_peca,
      coalesce(p_local.valor_unitario, p_fallback.valor_unitario) as valor_unitario,
      coalesce(p_local.data_referencia, p_fallback.data_referencia) as data_referencia,
      coalesce(p_local.unidade_id, p_fallback.unidade_id) as unidade_origem_id,
      coalesce(u_local.nome, u_fallback.nome) as unidade_origem_nome,
      coalesce(p_local.asc_cod_origem, p_fallback.asc_cod_origem) as asc_cod_origem
    from pecas_catalogo c
    left join pecas_precos p_local
      on p_local.codigo = c.codigo
      and p_local.asc_cod_origem = (select asc_cod from unidade_atual)
      and p_local.valor_unitario is not null
    left join unidades u_local on u_local.id = p_local.unidade_id
    left join lateral (
      select pp.unidade_id, pp.valor_unitario, pp.data_referencia, pp.asc_cod_origem
      from pecas_precos pp
      where pp.codigo = c.codigo
        and pp.asc_cod_origem is distinct from (select asc_cod from unidade_atual)
        and pp.valor_unitario is not null
      order by pp.atualizado_em desc
      limit 1
    ) p_fallback on p_local.valor_unitario is null
    left join unidades u_fallback on u_fallback.id = p_fallback.unidade_id
  ),
  -- códigos que só existem em lotes_pecas (vieram da Base Peças, nunca
  -- apareceram na Base GSPN) — mesmo sem modelo/descrição, já dá pra vender
  -- e consultar usando o custo da Delivery mais recente daquele código
  -- (preferindo a unidade ativa; sem isso, cai pra Delivery mais recente de
  -- outra unidade).
  nao_classificadas as (
    select distinct on (l.codigo)
      -l.id as id,
      ''::text as modelo,
      'Não Classificado'::text as categoria,
      l.codigo,
      'Sem classificação (Base GSPN) — custo da Base Peças'::text as descricao_resumida,
      ''::text as descricao_peca,
      l.valor_unitario,
      l.data_nf as data_referencia,
      l.unidade_id as unidade_origem_id,
      u.nome as unidade_origem_nome,
      l.asc_cod_origem
    from lotes_pecas l
    left join unidades u on u.id = l.unidade_id
    where l.valor_unitario is not null
      and not exists (select 1 from pecas_catalogo c where c.codigo = l.codigo)
    order by l.codigo,
      case when l.asc_cod_origem = (select asc_cod from unidade_atual) then 0 else 1 end,
      l.criado_em desc
  )
  select * from catalogadas
  union all
  select * from nao_classificadas;
$$;
-- ================================================================
-- CORREÇÃO — Cliente (e outros papéis sem pode_gerenciar_usuarios()) não
-- conseguiam ver o NOME do vendedor em orçamentos/clientes que já podiam
-- ver: a RLS de "perfis" só liberava o próprio perfil, então o join
-- perfis!orcamentos_vendedor_id_fkey(nome) voltava null mesmo com o
-- vendedor_id gravado certo. Libera o nome (e demais colunas) de um
-- perfil quando ele é o vendedor de um orçamento ou cliente que o usuário
-- já enxerga — as subconsultas abaixo continuam respeitando a RLS de
-- orcamentos/clientes, então não abre visibilidade nova.
-- Rode este arquivo inteiro no SQL Editor do Supabase
-- ================================================================
drop policy if exists "ve nome do vendedor de pedidos e clientes visiveis" on perfis;
create policy "ve nome do vendedor de pedidos e clientes visiveis"
  on perfis for select
  using (
    exists (select 1 from orcamentos o where o.vendedor_id = perfis.id)
    or exists (select 1 from clientes c where c.vendedor_id = perfis.id)
  );
-- ================================================================
-- CORREÇÃO — Timeout ao carregar Base Peças pra quem não é Administrador
-- ("Falha ao ler lotes existentes: canceling statement due to statement
-- timeout"). A RLS de lotes_pecas ("estoque le lotes") checa, linha a
-- linha, se o usuário tem vínculo com a unidade daquele lote — sem índice
-- por unidade/asc_cod_origem, isso varre a tabela inteira e estoura o
-- tempo limite quando ela cresce (só o Administrador escapa, porque tem
-- uma policy própria sem essa checagem). O app/configuracoes/carregar-bases
-- passou a filtrar essas leituras pela unidade ativa (nunca precisava de
-- outra unidade mesmo); estes índices tornam esse filtro — e a própria
-- checagem da RLS — rápidos independente do tamanho da tabela.
-- Rode este arquivo inteiro no SQL Editor do Supabase
-- ================================================================
create index if not exists idx_lotes_pecas_asc_cod_origem on lotes_pecas (asc_cod_origem);
create index if not exists idx_lotes_pecas_unidade_id on lotes_pecas (unidade_id);
create index if not exists idx_pecas_precos_asc_cod_origem on pecas_precos (asc_cod_origem);
-- ================================================================
-- Novo cargo "JM3 Cliente": mesmas atribuições de Gerente (vê e gerencia
-- clientes, orçamentos de todas as unidades vinculadas e estoque), mas o
-- menu (components/AppShell.js) e as páginas só liberam pra esse cargo os
-- módulos Consulta de Peças, Vendas e Estoque — Financeiro, Fiscal,
-- Relatórios e Sistema continuam fora do alcance dele.
-- Rode este arquivo inteiro no SQL Editor do Supabase
-- ================================================================
alter table perfis drop constraint if exists perfis_cargo_check;
alter table perfis add constraint perfis_cargo_check
  check (cargo in ('Administrador','Diretor','Gerente','Supervisor','JM3 Cliente','Vendedor','Estoque','Financeiro','Cliente'));

create or replace function pode_gerenciar_clientes()
returns boolean language sql security definer set search_path = public stable as $$
  select exists (
    select 1 from perfis
    where id = auth.uid() and cargo in ('Administrador','Diretor','Gerente','Supervisor','JM3 Cliente','Vendedor')
  );
$$;

create or replace function pode_ver_todos_orcamentos()
returns boolean language sql security definer set search_path = public stable as $$
  select exists (select 1 from perfis where id = auth.uid() and cargo in ('Administrador','Diretor','Gerente','Supervisor','JM3 Cliente'));
$$;

create or replace function pode_gerenciar_estoque()
returns boolean language sql security definer set search_path = public stable as $$
  select exists (select 1 from perfis where id = auth.uid() and cargo in ('Administrador','Diretor','Gerente','Supervisor','JM3 Cliente','Estoque'));
$$;

-- Pagamento em Cartão de Crédito: registra bandeira e número de parcelas
-- (1x a 10x) junto com o pagamento. Colunas nulas para as demais formas de
-- pagamento.
alter table pagamentos_orcamento add column if not exists bandeira_cartao text;
alter table pagamentos_orcamento add column if not exists parcelas integer;

-- ================================================================
-- CORREÇÃO — a versão anterior deste bloco (commit e7b480d) tinha
-- interpretado errado o pedido: reduziu o JM3 Cliente a um papel bem
-- limitado (só cria/acompanha pedido, sem aprovar/rejeitar, sem OS Interna,
-- sem custo/margem, sem liberar sem pagamento, sem trocar Part Number, sem
-- módulo Clientes/Relatório de Custo). O pedido real era outro: JM3 Cliente
-- deve ter nível de gerente (todas essas ações), só que restrito ao cliente
-- J MACEDO ELETRONICA LTDA (CNPJ 01.405.991/0003-17) — nunca enxerga nem
-- mexe em pedido/cliente de mais ninguém. Esse bloco SUBSTITUI o anterior
-- (nunca foi rodado em produção). Mesmo mecanismo já usado pro cargo
-- "Cliente" (perfis.cliente_id + meu_cliente_id()), só que fixo pra esse
-- cliente em vez de um por usuário.
--
-- Estratégia: 1) tira "JM3 Cliente" das funções de bypass "nível Gerente"
-- (pode_gerenciar_clientes/pode_ver_todos_orcamentos/pode_gerenciar_estoque)
-- — incluir ele lá de novo abriria acesso a TODOS os clientes, não só J
-- Macedo. 2) em vez de reescrever cada policy existente (arriscado, muitas
-- já têm lógica fina de unidade), cria uma policy ADICIONAL pra cada ação
-- de gerente que faltava — o Postgres combina múltiplas policies
-- permissivas da mesma tabela/comando com OR, então isso só soma
-- permissão, nunca tira nada de mais ninguém.
--
-- Ficam de fora (decisão de negócio, não limitação técnica):
-- - Editar o cadastro do cliente (só leitura — já funciona hoje via a
--   policy "cliente le seu proprio cadastro", sem precisar de nada novo).
-- - "Registrar pedido de compra" / gerenciar lotes de estoque — reposição
--   interna, não tem a ver com pedido de cliente.
-- - Financeiro e Fiscal continuam fora (o menu já não libera esses módulos
--   pra esse cargo).
--
-- Testado numa instância Postgres local antes de entregar: pedido do
-- próprio cliente pode ser aprovado/editado/cancelado/pago normalmente;
-- pedido de OUTRO cliente continua inacessível em todas as operações
-- (select/insert/update/delete, RPCs da tela Pagamentos e comprovantes no
-- Storage); cadastro do cliente continua só leitura; Vendedor/Gerente/
-- Estoque comuns não perdem nada.
--
-- Rode este arquivo inteiro no SQL Editor do Supabase.
-- ================================================================

-- 1. Tira "JM3 Cliente" das funções de bypass "nível Gerente" — volta a ser
--    só Administrador/Diretor/Gerente/Supervisor(/Vendedor/Estoque).
create or replace function pode_gerenciar_clientes()
returns boolean language sql security definer set search_path = public stable as $$
  select exists (
    select 1 from perfis
    where id = auth.uid() and cargo in ('Administrador','Diretor','Gerente','Supervisor','Vendedor')
  );
$$;

create or replace function pode_ver_todos_orcamentos()
returns boolean language sql security definer set search_path = public stable as $$
  select exists (select 1 from perfis where id = auth.uid() and cargo in ('Administrador','Diretor','Gerente','Supervisor'));
$$;

create or replace function pode_gerenciar_estoque()
returns boolean language sql security definer set search_path = public stable as $$
  select exists (select 1 from perfis where id = auth.uid() and cargo in ('Administrador','Diretor','Gerente','Supervisor','Estoque'));
$$;

-- 2. Helper pra identificar especificamente o cargo JM3 Cliente
create or replace function eh_jm3_cliente()
returns boolean language sql security definer set search_path = public stable as $$
  select exists (select 1 from perfis where id = auth.uid() and cargo = 'JM3 Cliente');
$$;

-- 3. orcamentos: aprovar/rejeitar/ajustar preço, editar OS Interna, liberar
--    sem pagamento, avançar status no Estoque — é tudo UPDATE em
--    orcamentos, uma única policy cobre o fluxo inteiro.
drop policy if exists "jm3 cliente gerencia proprio pedido" on orcamentos;
create policy "jm3 cliente gerencia proprio pedido"
  on orcamentos for update
  using (eh_jm3_cliente() and cliente_id = meu_cliente_id())
  with check (eh_jm3_cliente() and cliente_id = meu_cliente_id());

-- 4. orcamento_itens: ajustar itens do pedido e fluxo de liberação parcial
--    (mover peça pendente pra um pedido novo).
drop policy if exists "jm3 cliente insere itens do proprio pedido" on orcamento_itens;
create policy "jm3 cliente insere itens do proprio pedido"
  on orcamento_itens for insert
  with check (exists (select 1 from orcamentos o where o.id = orcamento_id and eh_jm3_cliente() and o.cliente_id = meu_cliente_id()));

drop policy if exists "jm3 cliente edita itens do proprio pedido" on orcamento_itens;
create policy "jm3 cliente edita itens do proprio pedido"
  on orcamento_itens for update
  using (exists (select 1 from orcamentos o where o.id = orcamento_id and eh_jm3_cliente() and o.cliente_id = meu_cliente_id()))
  with check (exists (select 1 from orcamentos o where o.id = orcamento_id and eh_jm3_cliente() and o.cliente_id = meu_cliente_id()));

drop policy if exists "jm3 cliente exclui itens do proprio pedido" on orcamento_itens;
create policy "jm3 cliente exclui itens do proprio pedido"
  on orcamento_itens for delete
  using (exists (select 1 from orcamentos o where o.id = orcamento_id and eh_jm3_cliente() and o.cliente_id = meu_cliente_id()));

-- 5. pagamentos_orcamento: registrar/editar/excluir pagamento do próprio
--    pedido (a tela de Pagamentos já cobria "criar" numa correção anterior;
--    esta troca isso por uma policy própria e soma editar/excluir).
drop policy if exists "criar pagamentos" on pagamentos_orcamento;
create policy "criar pagamentos"
  on pagamentos_orcamento for insert
  with check (
    exists (
      select 1 from orcamentos o where o.id = orcamento_id
      and exists (select 1 from perfis_unidades pu where pu.unidade_id = o.unidade_id and pu.perfil_id = auth.uid())
      and (pode_gerenciar_clientes() or pode_gerenciar_estoque())
    )
  );

drop policy if exists "jm3 cliente registra pagamento do proprio pedido" on pagamentos_orcamento;
create policy "jm3 cliente registra pagamento do proprio pedido"
  on pagamentos_orcamento for insert
  with check (exists (select 1 from orcamentos o where o.id = orcamento_id and eh_jm3_cliente() and o.cliente_id = meu_cliente_id()));

drop policy if exists "jm3 cliente edita pagamento do proprio pedido" on pagamentos_orcamento;
create policy "jm3 cliente edita pagamento do proprio pedido"
  on pagamentos_orcamento for update
  using (exists (select 1 from orcamentos o where o.id = orcamento_id and eh_jm3_cliente() and o.cliente_id = meu_cliente_id()))
  with check (exists (select 1 from orcamentos o where o.id = orcamento_id and eh_jm3_cliente() and o.cliente_id = meu_cliente_id()));

drop policy if exists "jm3 cliente exclui pagamento do proprio pedido" on pagamentos_orcamento;
create policy "jm3 cliente exclui pagamento do proprio pedido"
  on pagamentos_orcamento for delete
  using (exists (select 1 from orcamentos o where o.id = orcamento_id and eh_jm3_cliente() and o.cliente_id = meu_cliente_id()));

-- 6. estornos: cancelar pedido / registrar desistência, e ver o status do
--    estorno já solicitado.
drop policy if exists "jm3 cliente cria estorno ao cancelar proprio pedido" on estornos;
create policy "jm3 cliente cria estorno ao cancelar proprio pedido"
  on estornos for insert
  with check (
    solicitado_por = auth.uid()
    and exists (select 1 from orcamentos o where o.id = orcamento_id and eh_jm3_cliente() and o.cliente_id = meu_cliente_id())
  );

drop policy if exists "jm3 cliente ve estornos do proprio pedido" on estornos;
create policy "jm3 cliente ve estornos do proprio pedido"
  on estornos for select
  using (exists (select 1 from orcamentos o where o.id = orcamento_id and eh_jm3_cliente() and o.cliente_id = meu_cliente_id()));

-- 7. lotes_pecas: leitura pra achar/atribuir Delivery aos itens do próprio
--    pedido. Não é dado de um cliente específico — é o custo/lote da peça
--    em si, igual todo Gerente já enxerga. Gerenciar lotes (registrar
--    pedido de compra) continua de fora — é operação interna de reposição.
drop policy if exists "jm3 cliente le lotes pra informar delivery" on lotes_pecas;
create policy "jm3 cliente le lotes pra informar delivery"
  on lotes_pecas for select
  using (
    eh_jm3_cliente()
    and (unidade_id is null or exists (select 1 from perfis_unidades pu where pu.unidade_id = lotes_pecas.unidade_id and pu.perfil_id = auth.uid()))
  );

-- 8. notificacoes: os dois avisos automáticos que a revisão/avanço de
--    status do próprio pedido pode disparar (pendência resolvida / pedido
--    aprovado com pagamento abaixo de 30%).
drop policy if exists "jm3 cliente cria notificacao do proprio fluxo" on notificacoes;
create policy "jm3 cliente cria notificacao do proprio fluxo"
  on notificacoes for insert
  with check (eh_jm3_cliente() and tipo in ('pedido_pendente_pronto', 'pedido_sem_pagamento'));

-- 9. storage.objects (bucket comprovantes): ler/subir o comprovante do
--    próprio pedido. O nome do arquivo é sempre "<orcamento_id>/...", então
--    dá pra achar o pedido pelo primeiro pedaço do caminho e confirmar que
--    é do cliente certo (o CASE evita erro de conversão se algum dia
--    aparecer um caminho fora desse padrão nesse bucket).
drop policy if exists "jm3 cliente le comprovante do proprio pedido" on storage.objects;
create policy "jm3 cliente le comprovante do proprio pedido"
  on storage.objects for select
  using (
    bucket_id = 'comprovantes'
    and eh_jm3_cliente()
    and exists (
      select 1 from orcamentos o
      where o.id = (case when (storage.foldername(name))[1] ~ '^[0-9]+$' then ((storage.foldername(name))[1])::bigint else null end)
      and o.cliente_id = meu_cliente_id()
    )
  );

drop policy if exists "jm3 cliente sobe comprovante do proprio pedido" on storage.objects;
create policy "jm3 cliente sobe comprovante do proprio pedido"
  on storage.objects for insert
  with check (
    bucket_id = 'comprovantes'
    and eh_jm3_cliente()
    and exists (
      select 1 from orcamentos o
      where o.id = (case when (storage.foldername(name))[1] ~ '^[0-9]+$' then ((storage.foldername(name))[1])::bigint else null end)
      and o.cliente_id = meu_cliente_id()
    )
  );

-- 10. As 3 RPCs SECURITY DEFINER da tela Pagamentos bypassam a RLS das
--     tabelas e checavam só pode_gerenciar_clientes()/pode_gerenciar_estoque()
--     (sem fallback por cliente_id) — sem o ajuste, a tela ficaria vazia
--     pro JM3 Cliente mesmo com as policies acima já liberando.
drop function if exists buscar_orcamento_pagamento(integer, bigint);
create or replace function buscar_orcamento_pagamento(p_numero integer, p_unidade_id bigint)
returns setof orcamentos
language sql security definer set search_path = public stable as $$
  select o.* from orcamentos o
  where o.numero_unidade = p_numero
  and o.unidade_id = p_unidade_id
  and (pode_gerenciar_clientes() or pode_gerenciar_estoque() or o.cliente_id = meu_cliente_id())
  and exists (select 1 from perfis_unidades pu where pu.unidade_id = o.unidade_id and pu.perfil_id = auth.uid());
$$;

drop function if exists buscar_pagamentos_pagamento(bigint);
create or replace function buscar_pagamentos_pagamento(pid bigint)
returns setof pagamentos_orcamento
language sql security definer set search_path = public stable as $$
  select po.* from pagamentos_orcamento po
  where po.orcamento_id = pid
  and exists (
    select 1 from orcamentos o where o.id = pid
    and (pode_gerenciar_clientes() or pode_gerenciar_estoque() or o.cliente_id = meu_cliente_id())
    and exists (select 1 from perfis_unidades pu where pu.unidade_id = o.unidade_id and pu.perfil_id = auth.uid())
  )
  order by po.registrado_em;
$$;

drop function if exists buscar_orcamentos_pagamento_lista(bigint);
create or replace function buscar_orcamentos_pagamento_lista(p_unidade_id bigint)
returns table(
  id bigint,
  numero_unidade integer,
  cliente_id bigint,
  cliente_nome text,
  cliente_nome_fantasia text,
  os_interna text,
  valor_total numeric,
  status text,
  entregue boolean
)
language sql security definer set search_path = public stable as $$
  select o.id, o.numero_unidade, o.cliente_id, c.nome, c.nome_fantasia, o.os_interna, o.valor_total, o.status, o.entregue
  from orcamentos o
  join clientes c on c.id = o.cliente_id
  where o.unidade_id = p_unidade_id
    and (pode_gerenciar_clientes() or pode_gerenciar_estoque() or o.cliente_id = meu_cliente_id())
    and exists (select 1 from perfis_unidades pu where pu.unidade_id = o.unidade_id and pu.perfil_id = auth.uid())
  order by o.criado_em desc;
$$;

-- 11. Vincula todo usuário já cadastrado com cargo JM3 Cliente ao cadastro
--     do cliente J MACEDO ELETRONICA LTDA (acha pelo CNPJ, ignorando
--     pontuação). Se o cadastro desse cliente ainda não existir em
--     "clientes", isso deixa cliente_id nulo (o usuário fica sem acesso a
--     nada até o cadastro existir e este UPDATE rodar de novo) — falha
--     fechada, não abre acesso indevido.
update perfis
set cliente_id = (
  select id from clientes
  where regexp_replace(coalesce(cnpj, ''), '[^0-9]', '', 'g') = '01405991000317'
  limit 1
)
where cargo = 'JM3 Cliente';

-- 12. Trava no banco (não só na UI): sempre que um perfil for salvo com
--     cargo JM3 Cliente, cliente_id é forçado pro cliente fixo (J MACEDO
--     ELETRONICA LTDA), não importa o que a tela mande. Cobre tanto a
--     criação de usuário (que hoje não manda cliente_id nenhum) quanto uma
--     futura tentativa de vincular esse cargo a outro cliente.
create or replace function fixar_cliente_jm3()
returns trigger language plpgsql as $$
begin
  if new.cargo = 'JM3 Cliente' then
    new.cliente_id := (
      select id from clientes
      where regexp_replace(coalesce(cnpj, ''), '[^0-9]', '', 'g') = '01405991000317'
      limit 1
    );
  end if;
  return new;
end;
$$;

drop trigger if exists trg_fixar_cliente_jm3 on perfis;
create trigger trg_fixar_cliente_jm3
  before insert or update of cargo on perfis
  for each row execute function fixar_cliente_jm3();

-- ================================================================
-- CORREÇÃO — JM3 Cliente deixa de ter "nível de gerente": agora é só
-- leitura em tudo, com exceção de Consulta de Peças e do fluxo de criar o
-- próprio pedido (Carrinho). Tira as policies de UPDATE/INSERT/DELETE
-- criadas antes pra aprovar/rejeitar/ajustar orçamento, editar OS Interna,
-- cancelar pedido, liberar entrega sem pagamento, registrar/editar/excluir
-- pagamento e criar notificação — tudo isso volta a ser tarefa exclusiva da
-- equipe (Administrador/Diretor/Gerente/Supervisor/Vendedor/Estoque). As
-- policies de SELECT (ver o próprio pedido, itens, estornos, lotes,
-- comprovante) continuam de pé — ele ainda acompanha tudo, só não age mais.
-- Rode este arquivo inteiro no SQL Editor do Supabase.
-- ================================================================

drop policy if exists "jm3 cliente gerencia proprio pedido" on orcamentos;

drop policy if exists "jm3 cliente insere itens do proprio pedido" on orcamento_itens;
drop policy if exists "jm3 cliente edita itens do proprio pedido" on orcamento_itens;
drop policy if exists "jm3 cliente exclui itens do proprio pedido" on orcamento_itens;

drop policy if exists "jm3 cliente registra pagamento do proprio pedido" on pagamentos_orcamento;
drop policy if exists "jm3 cliente edita pagamento do proprio pedido" on pagamentos_orcamento;
drop policy if exists "jm3 cliente exclui pagamento do proprio pedido" on pagamentos_orcamento;

-- cancelar pedido criava um estorno — sem poder mais cancelar, esse insert
-- não é mais usado; a leitura dos estornos do próprio pedido continua liberada.
drop policy if exists "jm3 cliente cria estorno ao cancelar proprio pedido" on estornos;

-- os dois avisos automáticos (pendência resolvida / aprovado sem
-- pagamento) só disparavam a partir de ações que o JM3 Cliente não faz mais.
drop policy if exists "jm3 cliente cria notificacao do proprio fluxo" on notificacoes;

-- upload de comprovante fazia parte de registrar pagamento; a leitura de um
-- comprovante já existente continua liberada.
drop policy if exists "jm3 cliente sobe comprovante do proprio pedido" on storage.objects;

-- ================================================================
-- CORREÇÃO — Só cargo "Vendedor" pode ter comissão. Trocar o cargo de
-- alguém que já foi Vendedor (ex: pra JM3 Cliente) pela tela de Usuários
-- salvava a comissão antiga escondida (o campo some da tela, mas o valor
-- ficava na memória do componente e ia junto no save) — foi assim que um
-- login JM3 Cliente acabou com comissão cadastrada e os relatórios
-- (Resumo, Comissões, Financeiro, Visão 360) passaram a calcular em cima
-- dele. Corrigido também na tela (app/configuracoes/usuarios/[id]/page.js).
-- Aqui é o reforço no banco: zera comissao_percentual pra qualquer cargo
-- que não seja Vendedor, tanto pra já existente quanto daqui pra frente.
-- Rode este arquivo inteiro no SQL Editor do Supabase.
-- ================================================================

update perfis set comissao_percentual = null where cargo <> 'Vendedor' and comissao_percentual is not null;

create or replace function fixar_cliente_jm3()
returns trigger language plpgsql as $$
begin
  if new.cargo = 'JM3 Cliente' then
    new.cliente_id := (
      select id from clientes
      where regexp_replace(coalesce(cnpj, ''), '[^0-9]', '', 'g') = '01405991000317'
      limit 1
    );
  end if;
  if new.cargo <> 'Vendedor' then
    new.comissao_percentual := null;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_fixar_cliente_jm3 on perfis;
create trigger trg_fixar_cliente_jm3
  before insert or update of cargo, comissao_percentual on perfis
  for each row execute function fixar_cliente_jm3();

-- ================================================================
-- CORREÇÃO — Linha do tempo (Rastreabilidade) agora mostra o login que
-- fez cada alteração (criou, revisou/enviou, faturou, liberou sem
-- pagamento, separou, entregou, confirmou recebimento, registrou
-- pagamento, liberou peça). Sem essa política, os joins
-- perfis!orcamentos_..._fkey usados pela tela voltam null pra quem não é
-- Administrador/Diretor/Gerente, porque a RLS de "perfis" só liberava o
-- próprio perfil ou o vendedor do pedido — as demais colunas de autoria
-- (criado_por, revisado_por, pagamento_validado_por,
-- liberado_sem_pagamento_por, separado_por, entregue_por,
-- recebimento_confirmado_por, registrado_por em pagamentos_orcamento,
-- liberado_por em orcamento_itens) não estavam cobertas. As subconsultas
-- abaixo continuam respeitando a RLS de orcamentos/pagamentos/itens, então
-- não abre visibilidade nova — só libera o NOME de quem já aparece como
-- autor em um pedido que o usuário já enxerga.
-- Rode este arquivo inteiro no SQL Editor do Supabase
-- ================================================================
drop policy if exists "ve nome de quem agiu em pedidos visiveis" on perfis;
create policy "ve nome de quem agiu em pedidos visiveis"
  on perfis for select
  using (
    exists (
      select 1 from orcamentos o
      where o.criado_por = perfis.id
         or o.revisado_por = perfis.id
         or o.pagamento_validado_por = perfis.id
         or o.liberado_sem_pagamento_por = perfis.id
         or o.separado_por = perfis.id
         or o.entregue_por = perfis.id
         or o.recebimento_confirmado_por = perfis.id
    )
    or exists (
      select 1 from pagamentos_orcamento p
      where p.registrado_por = perfis.id
    )
    or exists (
      select 1 from orcamento_itens oi
      where oi.liberado_por = perfis.id
    )
  );

-- ================================================================
-- CORREÇÃO — OS Interna: JM3 Cliente não conseguia gravar (a policy
-- "revisar orcamentos" exige vínculo em perfis_unidades E, mesmo tendo
-- esse vínculo, só libera update se vendedor_id = auth.uid() — o que
-- falha pra qualquer pedido em que o login JM3 Cliente que está editando
-- não é o mesmo que criou/é vendedor daquele pedido específico). Em vez
-- de reabrir a policy de UPDATE de orcamentos pra JM3 Cliente (o que
-- devolveria acesso de escrita a status, valores etc — exatamente o que
-- as correções anteriores fecharam), a gravação passa a ser feita por
-- uma função com permissão própria, que só grava a coluna os_interna e
-- carimba quem/quando (pra aparecer na linha do tempo).
-- Rode este arquivo inteiro no SQL Editor do Supabase
-- ================================================================
alter table orcamentos add column if not exists os_interna_por uuid references perfis(id);
alter table orcamentos add column if not exists os_interna_em timestamptz;

create or replace function salvar_os_interna(p_orcamento_id bigint, p_valor text)
returns void language plpgsql security definer set search_path = public as $$
declare
  pode boolean;
begin
  select exists (
    select 1 from orcamentos o
    where o.id = p_orcamento_id
      and (
        (eh_jm3_cliente() and o.cliente_id = meu_cliente_id())
        or (
          exists (select 1 from perfis_unidades pu where pu.unidade_id = o.unidade_id and pu.perfil_id = auth.uid())
          and (o.vendedor_id = auth.uid() or pode_ver_todos_orcamentos() or pode_gerenciar_estoque())
        )
      )
  ) into pode;

  if not pode then
    raise exception 'Sem permissão para editar a OS Interna deste pedido.';
  end if;

  update orcamentos
  set os_interna = p_valor, os_interna_por = auth.uid(), os_interna_em = now()
  where id = p_orcamento_id;
end;
$$;

grant execute on function salvar_os_interna(bigint, text) to authenticated;

-- E o join perfis!orcamentos_os_interna_por_fkey usado pela linha do
-- tempo também precisa da coluna coberta na policy de nomes:
drop policy if exists "ve nome de quem agiu em pedidos visiveis" on perfis;
create policy "ve nome de quem agiu em pedidos visiveis"
  on perfis for select
  using (
    exists (
      select 1 from orcamentos o
      where o.criado_por = perfis.id
         or o.revisado_por = perfis.id
         or o.pagamento_validado_por = perfis.id
         or o.liberado_sem_pagamento_por = perfis.id
         or o.separado_por = perfis.id
         or o.entregue_por = perfis.id
         or o.recebimento_confirmado_por = perfis.id
         or o.os_interna_por = perfis.id
    )
    or exists (
      select 1 from pagamentos_orcamento p
      where p.registrado_por = perfis.id
    )
    or exists (
      select 1 from orcamento_itens oi
      where oi.liberado_por = perfis.id
    )
  );

-- ================================================================
-- CORREÇÃO — Peça Indisponível Samsung + notificação/balão em tempo real
-- pra equipe JM3 Cliente + cancelamento pela JM3 com justificativa.
-- Rode este arquivo inteiro no SQL Editor do Supabase
-- ================================================================

-- 1. Novo status, entre "Peças Compradas - Aguardando Chegada" e "Em
--    Estoque - Aguardando Faturamento".
alter table orcamentos drop constraint if exists orcamentos_status_check;
alter table orcamentos add constraint orcamentos_status_check
  check (status in (
    'Pendente de Análise','Validado pelo Vendedor','Rejeitado',
    'Aguardando Separação/Compra','Peças Compradas - Aguardando Chegada',
    'Peça Indisponível Samsung',
    'Em Estoque - Aguardando Faturamento','Faturamento Efetuado','Liberado para Retirada/Entrega',
    'Produto Entregue',
    'Cancelado'
  ));

-- 2. Flag de indisponibilidade por PEÇA (linha do pedido) — o Estoque marca,
--    com motivo; a JM3 troca o Part Number (peça alternativa) depois.
alter table orcamento_itens add column if not exists indisponivel boolean not null default false;
alter table orcamento_itens add column if not exists indisponivel_motivo text;
alter table orcamento_itens add column if not exists indisponivel_por uuid references perfis(id);
alter table orcamento_itens add column if not exists indisponivel_em timestamptz;
alter table orcamento_itens add column if not exists pn_alternativo_por uuid references perfis(id);
alter table orcamento_itens add column if not exists pn_alternativo_em timestamptz;

-- E o join perfis!orcamento_itens_indisponivel_por_fkey / pn_alternativo_por_fkey
-- e perfis!orcamentos_cancelado_por_fkey usados pela linha do tempo precisam
-- ficar cobertos na policy de nomes (substitui a versão anterior, que só
-- cobria até os_interna_por):
drop policy if exists "ve nome de quem agiu em pedidos visiveis" on perfis;
create policy "ve nome de quem agiu em pedidos visiveis"
  on perfis for select
  using (
    exists (
      select 1 from orcamentos o
      where o.criado_por = perfis.id
         or o.revisado_por = perfis.id
         or o.pagamento_validado_por = perfis.id
         or o.liberado_sem_pagamento_por = perfis.id
         or o.separado_por = perfis.id
         or o.entregue_por = perfis.id
         or o.recebimento_confirmado_por = perfis.id
         or o.os_interna_por = perfis.id
         or o.cancelado_por = perfis.id
    )
    or exists (
      select 1 from pagamentos_orcamento p
      where p.registrado_por = perfis.id
    )
    or exists (
      select 1 from orcamento_itens oi
      where oi.liberado_por = perfis.id
         or oi.indisponivel_por = perfis.id
         or oi.pn_alternativo_por = perfis.id
    )
  );

-- 3. JM3 Cliente troca o Part Number de uma peça marcada indisponível
--    (peça alternativa) — ela não tem UPDATE direto em orcamento_itens (foi
--    fechado nas correções anteriores), então isso vai por função com
--    permissão própria. Quando essa era a última peça indisponível do
--    pedido, o pedido volta sozinho pro card "Aguardando Separação/Compra".
create or replace function trocar_peca_indisponivel_jm3(
  p_item_id bigint,
  p_peca_id bigint,
  p_modelo text,
  p_categoria text,
  p_codigo text,
  p_descricao_resumida text,
  p_descricao_peca text
)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_orcamento_id bigint;
  v_ainda_tem_indisponivel boolean;
begin
  select oi.orcamento_id into v_orcamento_id
  from orcamento_itens oi
  join orcamentos o on o.id = oi.orcamento_id
  where oi.id = p_item_id
    and oi.indisponivel = true
    and eh_jm3_cliente()
    and o.cliente_id = meu_cliente_id();

  if v_orcamento_id is null then
    raise exception 'Sem permissão para trocar o Part Number desta peça.';
  end if;

  update orcamento_itens
  set peca_id = p_peca_id,
      modelo = p_modelo,
      categoria = p_categoria,
      codigo = p_codigo,
      descricao_resumida = p_descricao_resumida,
      descricao_peca = p_descricao_peca,
      indisponivel = false,
      pn_alternativo_por = auth.uid(),
      pn_alternativo_em = now()
  where id = p_item_id;

  select exists(select 1 from orcamento_itens where orcamento_id = v_orcamento_id and indisponivel = true)
    into v_ainda_tem_indisponivel;

  if not v_ainda_tem_indisponivel then
    update orcamentos set status = 'Aguardando Separação/Compra' where id = v_orcamento_id;
  end if;
end;
$$;

grant execute on function trocar_peca_indisponivel_jm3(bigint, bigint, text, text, text, text, text) to authenticated;

-- 4. JM3 Cliente cancela o pedido com justificativa — só antes do pedido de
--    compra ser feito, ou enquanto o pedido estiver "Peça Indisponível
--    Samsung". Reaproveita a mesma lógica do CancelarPedidoModal (estorno
--    se já tiver valor recebido), mas com permissão própria porque a
--    policy genérica de UPDATE em orcamentos (revisar orcamentos) só cobre
--    o login que é vendedor_id daquele pedido específico — aqui vale pra
--    qualquer login JM3 Cliente do mesmo cliente, igual o resto da tela.
create or replace function cancelar_pedido_jm3(p_orcamento_id bigint, p_motivo text)
returns void language plpgsql security definer set search_path = public as $$
declare
  pode boolean;
  v_unidade_id bigint;
  v_total_pago numeric;
begin
  select
    (eh_jm3_cliente() and cliente_id = meu_cliente_id() and status <> 'Cancelado'
      and (numero_pedido_compra is null or status = 'Peça Indisponível Samsung')),
    unidade_id
  into pode, v_unidade_id
  from orcamentos where id = p_orcamento_id;

  if not pode then
    raise exception 'Sem permissão para cancelar este pedido.';
  end if;

  select coalesce(sum(valor), 0) into v_total_pago from pagamentos_orcamento where orcamento_id = p_orcamento_id;

  update orcamentos
  set status = 'Cancelado', motivo_cancelamento = p_motivo, cancelado_por = auth.uid(), cancelado_em = now()
  where id = p_orcamento_id;

  if v_total_pago > 0.004 then
    insert into estornos (orcamento_id, unidade_id, valor, motivo, solicitado_por)
    values (p_orcamento_id, v_unidade_id, v_total_pago, p_motivo, auth.uid());
  end if;
end;
$$;

grant execute on function cancelar_pedido_jm3(bigint, text) to authenticated;

-- 5. Notificações de movimentação pra equipe JM3 Cliente — alimenta tanto
--    o balão em tempo real (AppShell já tem o mecanismo de toast via
--    Realtime, só faltava JM3 receber o registro persistido) quanto o
--    sininho/central de notificações.
alter table notificacoes drop constraint if exists notificacoes_tipo_check;
alter table notificacoes add constraint notificacoes_tipo_check
  check (tipo in ('esqueci_senha', 'pedido_pendente_pronto', 'pedido_sem_pagamento', 'movimentacao_pedido'));

alter table notificacoes add column if not exists orcamento_id bigint references orcamentos(id) on delete cascade;
alter table notificacoes add column if not exists publico text;

create or replace function notificar_jm3_movimentacao()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  tem_jm3 boolean;
begin
  if old.status is distinct from new.status
     and new.status not in ('Pendente de Análise', 'Produto Entregue') then
    select exists(select 1 from perfis where cargo = 'JM3 Cliente' and cliente_id = new.cliente_id) into tem_jm3;
    if tem_jm3 then
      insert into notificacoes (tipo, mensagem, publico, orcamento_id)
      values ('movimentacao_pedido', 'Pedido #' || new.numero_unidade || ': ' || new.status, 'jm3_cliente', new.id);
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_notificar_jm3_movimentacao on orcamentos;
create trigger trg_notificar_jm3_movimentacao
  after update of status on orcamentos
  for each row execute function notificar_jm3_movimentacao();

drop policy if exists "jm3 cliente le notificacoes do proprio fluxo" on notificacoes;
create policy "jm3 cliente le notificacoes do proprio fluxo"
  on notificacoes for select
  using (
    publico = 'jm3_cliente'
    and eh_jm3_cliente()
    and exists (select 1 from orcamentos o where o.id = notificacoes.orcamento_id and o.cliente_id = meu_cliente_id())
  );

drop policy if exists "jm3 cliente marca notificacao como lida" on notificacoes;
create policy "jm3 cliente marca notificacao como lida"
  on notificacoes for update
  using (
    publico = 'jm3_cliente'
    and eh_jm3_cliente()
    and exists (select 1 from orcamentos o where o.id = notificacoes.orcamento_id and o.cliente_id = meu_cliente_id())
  )
  with check (
    publico = 'jm3_cliente'
    and eh_jm3_cliente()
    and exists (select 1 from orcamentos o where o.id = notificacoes.orcamento_id and o.cliente_id = meu_cliente_id())
  );

-- 6. Habilita Realtime na tabela notificacoes (o balão que já existe em
--    cima de "orcamentos" não precisa de nada novo).
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'notificacoes'
  ) then
    alter publication supabase_realtime add table notificacoes;
  end if;
end $$;

-- 7. Liberação parcial: o pedido "filho" (peça pendente) herda a OS Interna
--    do pedido original — ver app/estoque/[id]/page.js, liberarParcialmente.
--    (a coluna os_interna já existe; nada a alterar aqui além do código)

-- ================================================================
-- CORREÇÃO — login Estoque não via o nome do cliente em nenhuma tela
-- (Painel de Estoque, detalhe do pedido, romaneio etc.). O join
-- "clientes(nome)" volta null nesses casos não porque falte algo no
-- código das telas, mas porque a tabela "clientes" nunca teve uma
-- policy de SELECT que cobrisse o cargo Estoque — só Administrador/
-- Diretor/Gerente/Supervisor/Vendedor (pode_gerenciar_clientes()) e
-- Financeiro. Mesmo pode_gerenciar_estoque() já incluindo "Estoque"
-- há tempos, ele nunca foi usado numa policy da tabela clientes.
-- Rode este arquivo inteiro no SQL Editor do Supabase
-- ================================================================
drop policy if exists "estoque le clientes" on clientes;
create policy "estoque le clientes"
  on clientes for select
  using (pode_gerenciar_estoque());

-- ================================================================
-- Cadastro manual de peça — quando a Consulta de Peças não encontra
-- nada, qualquer cargo (menos "Cliente") pode cadastrar a peça na hora:
-- Part Number, modelo (opcional), categoria, descrições e custo. Fica
-- disponível pra todas as unidades (o catálogo já é compartilhado; o
-- preço usa o mesmo mecanismo de "cai pro preço mais recente de outra
-- unidade" que buscar_pecas já tinha pra qualquer peça sem preço
-- próprio) e fica registrado quem cadastrou e quando.
--
-- Vai por uma função com permissão própria (SECURITY DEFINER) em vez de
-- abrir INSERT direto em pecas_catalogo/pecas_precos pra mais cargos —
-- mesmo padrão já usado em salvar_os_interna, cancelar_pedido_jm3 etc.
-- Rode este arquivo inteiro no SQL Editor do Supabase
-- ================================================================

alter table pecas_catalogo add column if not exists cadastro_manual boolean not null default false;
alter table pecas_catalogo add column if not exists cadastrado_por uuid references perfis(id);
alter table pecas_catalogo add column if not exists cadastrado_em timestamptz;

create or replace function pode_cadastrar_peca()
returns boolean language sql security definer set search_path = public stable as $$
  select exists (select 1 from perfis where id = auth.uid() and cargo <> 'Cliente');
$$;

create or replace function cadastrar_peca_manual(
  p_modelo text,
  p_categoria text,
  p_codigo text,
  p_descricao_resumida text,
  p_descricao_peca text,
  p_custo numeric,
  p_unidade_id bigint
)
returns bigint language plpgsql security definer set search_path = public as $$
declare
  v_modelo text;
  v_codigo text;
  v_asc_cod text;
  v_peca_id bigint;
begin
  if not pode_cadastrar_peca() then
    raise exception 'Sem permissão para cadastrar peça.';
  end if;

  v_codigo := nullif(trim(p_codigo), '');
  if v_codigo is null then
    raise exception 'Informe o Part Number da peça.';
  end if;

  v_modelo := nullif(trim(p_modelo), '');
  if v_modelo is null then
    v_modelo := 'Peça Avulsa';
  end if;

  select asc_cod into v_asc_cod from unidades where id = p_unidade_id;
  if v_asc_cod is null then
    raise exception 'Unidade inválida.';
  end if;

  insert into pecas_catalogo (modelo, categoria, codigo, descricao_resumida, descricao_peca, cadastro_manual, cadastrado_por, cadastrado_em)
  values (
    v_modelo,
    coalesce(nullif(trim(p_categoria), ''), 'Outros'),
    v_codigo,
    nullif(trim(p_descricao_resumida), ''),
    nullif(trim(p_descricao_peca), ''),
    true,
    auth.uid(),
    now()
  )
  on conflict (modelo, codigo) do update
    set categoria = coalesce(excluded.categoria, pecas_catalogo.categoria),
        descricao_resumida = coalesce(excluded.descricao_resumida, pecas_catalogo.descricao_resumida),
        descricao_peca = coalesce(excluded.descricao_peca, pecas_catalogo.descricao_peca)
  returning id into v_peca_id;

  if p_custo is not null then
    insert into pecas_precos (unidade_id, codigo, asc_cod_origem, valor_unitario, data_referencia, atualizado_em)
    values (p_unidade_id, v_codigo, v_asc_cod, p_custo, 'Cadastro manual', now())
    on conflict (asc_cod_origem, codigo) do update
      set valor_unitario = excluded.valor_unitario,
          data_referencia = excluded.data_referencia,
          atualizado_em = now(),
          unidade_id = excluded.unidade_id;
  end if;

  return v_peca_id;
end;
$$;

grant execute on function cadastrar_peca_manual(text, text, text, text, text, numeric, bigint) to authenticated;

-- buscar_pecas passa a informar se a peça foi cadastrada manualmente (e por
-- quem) — o join com perfis roda com o privilégio da própria função (já é
-- security definer), não depende de RLS de "perfis" pro cargo que buscou.
drop function if exists buscar_pecas(bigint);

create function buscar_pecas(p_unidade_id bigint)
returns table (
  id bigint,
  modelo text,
  categoria text,
  codigo text,
  descricao_resumida text,
  descricao_peca text,
  valor_unitario numeric,
  data_referencia text,
  unidade_origem_id bigint,
  unidade_origem_nome text,
  asc_cod_origem text,
  cadastro_manual boolean,
  cadastrado_por_nome text,
  cadastrado_em timestamptz
)
language sql security definer set search_path = public stable as $$
  with unidade_atual as (select asc_cod from unidades where id = p_unidade_id),
  catalogadas as (
    select
      c.id, c.modelo, c.categoria, c.codigo, c.descricao_resumida, c.descricao_peca,
      coalesce(p_local.valor_unitario, p_fallback.valor_unitario) as valor_unitario,
      coalesce(p_local.data_referencia, p_fallback.data_referencia) as data_referencia,
      coalesce(p_local.unidade_id, p_fallback.unidade_id) as unidade_origem_id,
      coalesce(u_local.nome, u_fallback.nome) as unidade_origem_nome,
      coalesce(p_local.asc_cod_origem, p_fallback.asc_cod_origem) as asc_cod_origem,
      c.cadastro_manual,
      cad.nome as cadastrado_por_nome,
      c.cadastrado_em
    from pecas_catalogo c
    left join pecas_precos p_local
      on p_local.codigo = c.codigo
      and p_local.asc_cod_origem = (select asc_cod from unidade_atual)
      and p_local.valor_unitario is not null
    left join unidades u_local on u_local.id = p_local.unidade_id
    left join lateral (
      select pp.unidade_id, pp.valor_unitario, pp.data_referencia, pp.asc_cod_origem
      from pecas_precos pp
      where pp.codigo = c.codigo
        and pp.asc_cod_origem is distinct from (select asc_cod from unidade_atual)
        and pp.valor_unitario is not null
      order by pp.atualizado_em desc
      limit 1
    ) p_fallback on p_local.valor_unitario is null
    left join unidades u_fallback on u_fallback.id = p_fallback.unidade_id
    left join perfis cad on cad.id = c.cadastrado_por
  ),
  -- códigos que só existem em lotes_pecas (vieram da Base Peças, nunca
  -- apareceram na Base GSPN) — mesmo sem modelo/descrição, já dá pra vender
  -- e consultar usando o custo da Delivery mais recente daquele código
  -- (preferindo a unidade ativa; sem isso, cai pra Delivery mais recente de
  -- outra unidade).
  nao_classificadas as (
    select distinct on (l.codigo)
      -l.id as id,
      ''::text as modelo,
      'Não Classificado'::text as categoria,
      l.codigo,
      'Sem classificação (Base GSPN) — custo da Base Peças'::text as descricao_resumida,
      ''::text as descricao_peca,
      l.valor_unitario,
      l.data_nf as data_referencia,
      l.unidade_id as unidade_origem_id,
      u.nome as unidade_origem_nome,
      l.asc_cod_origem,
      false as cadastro_manual,
      null::text as cadastrado_por_nome,
      null::timestamptz as cadastrado_em
    from lotes_pecas l
    left join unidades u on u.id = l.unidade_id
    where l.valor_unitario is not null
      and not exists (select 1 from pecas_catalogo c where c.codigo = l.codigo)
    order by l.codigo,
      case when l.asc_cod_origem = (select asc_cod from unidade_atual) then 0 else 1 end,
      l.criado_em desc
  )
  select * from catalogadas
  union all
  select * from nao_classificadas;
$$;

-- ================================================================
-- PAGAMENTO DE COMISSÃO DO VENDEDOR (13/10/2026)
-- Relatórios > Comissões: clicar na comissão do mês do vendedor abre o
-- pop-up pra marcar como paga (valor, data, forma de pagamento,
-- observação e comprovante/recibo assinado — anexo obrigatório).
-- Pode ter mais de um pagamento no mesmo mês (ex.: complemento, quando
-- entra pedido entregue depois que a comissão já foi paga).
-- Quem paga/desfaz: Administrador, Diretor, Gerente e Financeiro.
-- Quem vê: esses + Supervisor; o Vendedor vê só os dele (só leitura).
-- Anexos no bucket "comprovantes", pasta comissoes/<vendedor_id>/...
-- Rode este bloco inteiro no SQL Editor do Supabase
-- ================================================================

create table if not exists comissoes_pagamentos (
  id bigint generated always as identity primary key,
  unidade_id bigint not null references unidades(id),
  vendedor_id uuid not null references perfis(id),
  competencia date not null,              -- sempre o dia 1º do mês da comissão
  valor numeric(12,2) not null check (valor > 0),
  forma_pagamento text not null,
  data_pagamento date not null,
  observacao text,
  anexo_path text not null,
  registrado_por uuid references perfis(id) default auth.uid(),
  criado_em timestamptz default now()
);

create index if not exists idx_comissoes_pag_unidade_comp on comissoes_pagamentos (unidade_id, competencia);
create index if not exists idx_comissoes_pag_vendedor on comissoes_pagamentos (vendedor_id);

alter table comissoes_pagamentos enable row level security;

create or replace function pode_pagar_comissao()
returns boolean language sql security definer set search_path = public stable as $$
  select exists (select 1 from perfis where id = auth.uid() and cargo in ('Administrador','Diretor','Gerente','Financeiro'));
$$;

create or replace function pode_ver_comissoes_todas()
returns boolean language sql security definer set search_path = public stable as $$
  select exists (select 1 from perfis where id = auth.uid() and cargo in ('Administrador','Diretor','Gerente','Supervisor','Financeiro'));
$$;

drop policy if exists "le pagamentos de comissao" on comissoes_pagamentos;
create policy "le pagamentos de comissao"
  on comissoes_pagamentos for select
  using (
    vendedor_id = auth.uid()
    or (
      pode_ver_comissoes_todas()
      and exists (select 1 from perfis_unidades pu where pu.unidade_id = comissoes_pagamentos.unidade_id and pu.perfil_id = auth.uid())
    )
  );

drop policy if exists "registra pagamento de comissao" on comissoes_pagamentos;
create policy "registra pagamento de comissao"
  on comissoes_pagamentos for insert
  with check (
    pode_pagar_comissao()
    and exists (select 1 from perfis_unidades pu where pu.unidade_id = comissoes_pagamentos.unidade_id and pu.perfil_id = auth.uid())
  );

drop policy if exists "desfaz pagamento de comissao" on comissoes_pagamentos;
create policy "desfaz pagamento de comissao"
  on comissoes_pagamentos for delete
  using (
    pode_pagar_comissao()
    and exists (select 1 from perfis_unidades pu where pu.unidade_id = comissoes_pagamentos.unidade_id and pu.perfil_id = auth.uid())
  );

drop policy if exists "le comprovantes de comissao" on storage.objects;
create policy "le comprovantes de comissao"
  on storage.objects for select
  using (
    bucket_id = 'comprovantes'
    and (storage.foldername(name))[1] = 'comissoes'
    and (pode_ver_comissoes_todas() or (storage.foldername(name))[2] = auth.uid()::text)
  );

drop policy if exists "sobe comprovantes de comissao" on storage.objects;
create policy "sobe comprovantes de comissao"
  on storage.objects for insert
  with check (
    bucket_id = 'comprovantes'
    and (storage.foldername(name))[1] = 'comissoes'
    and pode_pagar_comissao()
  );

-- ================================================================
-- VENDEDOR VÊ COMPROVANTE DOS PRÓPRIOS PEDIDOS (14/10/2026)
-- Relatório Resumo > pop-up do pedido > "Ver comprovante". O caminho do
-- anexo é sempre "<orcamento_id>/...", então pega o pedido pelo primeiro
-- pedaço do caminho e confere se o vendedor do pedido é quem está logado
-- (mesmo padrão da policy do JM3 Cliente). Só leitura.
-- Rode este bloco inteiro no SQL Editor do Supabase
-- ================================================================
drop policy if exists "vendedor le comprovante do proprio pedido" on storage.objects;
create policy "vendedor le comprovante do proprio pedido"
  on storage.objects for select
  using (
    bucket_id = 'comprovantes'
    and exists (
      select 1 from orcamentos o
      where o.id = (case when (storage.foldername(name))[1] ~ '^[0-9]+$' then ((storage.foldername(name))[1])::bigint else null end)
      and o.vendedor_id = auth.uid()
    )
  );

-- ================================================================
-- ANEXOS DE PAGAMENTO — registro da tabela + leitura p/ Financeiro e
-- Vendedor (14/10/2026)
-- A tabela pagamento_anexos (vários comprovantes por pagamento, usada na
-- tela do Estoque) foi criada direto no Supabase e não estava aqui. O
-- "create table if not exists" abaixo só registra a estrutura — não
-- altera nada no banco, que já tem a tabela e as policies
-- "criar/excluir/ver anexos de pagamento".
-- As duas policies novas SOMAM acesso de leitura (não tiram nada):
--   * Financeiro lê os anexos dos pedidos das unidades dele (Recebimentos)
--   * Vendedor lê os anexos dos pedidos em que é o vendedor (Resumo)
-- Rode este bloco inteiro no SQL Editor do Supabase
-- ================================================================
create table if not exists pagamento_anexos (
  id bigint generated always as identity primary key,
  pagamento_id bigint not null references pagamentos_orcamento(id) on delete cascade,
  anexo_url text not null,
  enviado_por uuid references perfis(id),
  criado_em timestamptz default now()
);
alter table pagamento_anexos enable row level security;

drop policy if exists "financeiro le anexos de pagamento" on pagamento_anexos;
create policy "financeiro le anexos de pagamento"
  on pagamento_anexos for select
  using (
    eh_financeiro() and exists (
      select 1 from pagamentos_orcamento p
      join orcamentos o on o.id = p.orcamento_id
      where p.id = pagamento_anexos.pagamento_id
      and exists (select 1 from perfis_unidades pu where pu.unidade_id = o.unidade_id and pu.perfil_id = auth.uid())
    )
  );

drop policy if exists "vendedor le anexos do proprio pedido" on pagamento_anexos;
create policy "vendedor le anexos do proprio pedido"
  on pagamento_anexos for select
  using (
    exists (
      select 1 from pagamentos_orcamento p
      join orcamentos o on o.id = p.orcamento_id
      where p.id = pagamento_anexos.pagamento_id
      and o.vendedor_id = auth.uid()
    )
  );

-- ================================================================
-- PACOTE 16/10/2026 — Recebimentos, validação do gerente e
-- Pagamento ao Fabricante com selo
-- Rode este bloco inteiro no SQL Editor do Supabase
-- ================================================================

-- 1) Data do pagamento: no registro fica só a data de REGISTRO
--    (registrado_em). A data do pagamento passa a ser informada pelo
--    Financeiro ao confirmar o recebimento — por isso pode ficar vazia.
alter table pagamentos_orcamento alter column data_pagamento drop not null;

-- 2) Depois que o Financeiro confirma o recebimento, só Administrador e
--    Financeiro (que têm policies próprias) podem editar/excluir os
--    pagamentos do pedido. Os demais cargos ficam travados.
drop policy if exists "editar pagamentos" on pagamentos_orcamento;
create policy "editar pagamentos"
  on pagamentos_orcamento for update
  using (
    exists (
      select 1 from orcamentos o where o.id = orcamento_id
      and exists (select 1 from perfis_unidades pu where pu.unidade_id = o.unidade_id and pu.perfil_id = auth.uid())
      and (pode_gerenciar_clientes() or pode_gerenciar_estoque())
      and (not coalesce(o.recebimento_confirmado, false) or eh_financeiro())
    )
  );

drop policy if exists "excluir pagamentos" on pagamentos_orcamento;
create policy "excluir pagamentos"
  on pagamentos_orcamento for delete
  using (
    exists (
      select 1 from orcamentos o where o.id = orcamento_id
      and exists (select 1 from perfis_unidades pu where pu.unidade_id = o.unidade_id and pu.perfil_id = auth.uid())
      and (pode_gerenciar_clientes() or pode_gerenciar_estoque())
      and (not coalesce(o.recebimento_confirmado, false) or eh_financeiro())
    )
  );

-- 3) Validação do gerente no Relatório Resumo
alter table orcamentos add column if not exists validacao_gerente text;
alter table orcamentos add column if not exists validacao_gerente_justificativa text;
alter table orcamentos add column if not exists validacao_gerente_por uuid references perfis(id);
alter table orcamentos add column if not exists validacao_gerente_em timestamptz;

alter table orcamentos drop constraint if exists orcamentos_validacao_gerente_check;
alter table orcamentos add constraint orcamentos_validacao_gerente_check
  check (validacao_gerente is null or validacao_gerente in ('validado', 'nao_validado'));

create or replace function pode_validar_resumo()
returns boolean language sql security definer set search_path = public stable as $$
  select exists (select 1 from perfis where id = auth.uid() and cargo in ('Administrador','Diretor','Gerente'));
$$;

create or replace function validar_pedidos_resumo(p_ids bigint[], p_acao text, p_justificativa text default null)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if not pode_validar_resumo() then
    raise exception 'Só Gerente, Diretor ou Administrador validam pedidos.';
  end if;
  if p_acao not in ('validado', 'nao_validado', 'limpar') then
    raise exception 'Ação inválida.';
  end if;
  if p_acao = 'nao_validado' and coalesce(trim(p_justificativa), '') = '' then
    raise exception 'Informe a justificativa para não validar.';
  end if;
  if exists (
    select 1 from orcamentos o
    where o.id = any(p_ids)
    and (not coalesce(o.entregue, false)
         or not exists (select 1 from perfis_unidades pu where pu.unidade_id = o.unidade_id and pu.perfil_id = auth.uid()))
  ) then
    raise exception 'Há pedido fora da sua unidade ou ainda não entregue.';
  end if;
  if exists (select 1 from orcamento_itens i where i.orcamento_id = any(p_ids) and i.custo_pago_fabricante) then
    raise exception 'Há pedido de semana já paga ao fabricante — a validação não pode mais ser alterada.';
  end if;

  update orcamentos set
    validacao_gerente = case when p_acao = 'limpar' then null else p_acao end,
    validacao_gerente_justificativa = case when p_acao = 'nao_validado' then trim(p_justificativa) else null end,
    validacao_gerente_por = case when p_acao = 'limpar' then null else auth.uid() end,
    validacao_gerente_em = case when p_acao = 'limpar' then null else now() end
  where id = any(p_ids);
end;
$$;

grant execute on function validar_pedidos_resumo(bigint[], text, text) to authenticated;

-- Pedidos entregues cujas peças JÁ foram todas pagas ao fabricante antes
-- desta regra: marca como validados (senão travariam semanas antigas).
update orcamentos o set
  validacao_gerente = 'validado',
  validacao_gerente_em = now()
where coalesce(o.entregue, false)
  and o.validacao_gerente is null
  and exists (select 1 from orcamento_itens i where i.orcamento_id = o.id and i.custo_pago_fabricante)
  and not exists (select 1 from orcamento_itens i where i.orcamento_id = o.id and coalesce(i.liberado, false) and not coalesce(i.custo_pago_fabricante, false));

-- 4) Pagamento ao fabricante com selo (nome, login, data e hora)
create table if not exists fabricante_pagamentos (
  id bigint generated always as identity primary key,
  unidade_id bigint not null references unidades(id),
  semana_inicio date not null,
  semana_fim date not null,
  semana_rotulo text not null,
  data_pagamento date not null,
  valor_total numeric(14,2) not null,
  qtd_pecas integer not null,
  qtd_pedidos integer not null,
  observacao text,
  confirmado_por uuid not null references perfis(id),
  confirmado_por_nome text not null,
  confirmado_por_login text not null,
  confirmado_em timestamptz not null default now()
);
create index if not exists idx_fabricante_pag_unidade on fabricante_pagamentos (unidade_id, semana_inicio desc);

alter table orcamento_itens add column if not exists fabricante_pagamento_id bigint references fabricante_pagamentos(id);

alter table fabricante_pagamentos enable row level security;

drop policy if exists "financeiro le pagamentos ao fabricante" on fabricante_pagamentos;
create policy "financeiro le pagamentos ao fabricante"
  on fabricante_pagamentos for select
  using (
    (eh_financeiro() or pode_validar_resumo())
    and exists (select 1 from perfis_unidades pu where pu.unidade_id = fabricante_pagamentos.unidade_id and pu.perfil_id = auth.uid())
  );
-- (sem insert/update/delete direto: só pela função abaixo)

create or replace function confirmar_pagamento_fabricante(
  p_unidade_id bigint,
  p_semana_inicio date,
  p_semana_rotulo text,
  p_data_pagamento date,
  p_observacao text,
  p_item_ids bigint[]
)
returns bigint
language plpgsql security definer set search_path = public as $$
declare
  v_fim date := p_semana_inicio + 6;
  v_id bigint;
  v_nome text;
  v_login text;
  v_total numeric;
  v_pecas integer;
  v_pedidos integer;
  v_qtd_itens integer;
begin
  if not eh_financeiro() then
    raise exception 'Só o Financeiro (ou Administrador) confirma pagamento ao fabricante.';
  end if;
  if not exists (select 1 from perfis_unidades where unidade_id = p_unidade_id and perfil_id = auth.uid()) then
    raise exception 'Você não tem acesso a esta unidade.';
  end if;
  if p_data_pagamento is null then
    raise exception 'Informe a data do pagamento ao fabricante.';
  end if;
  if extract(dow from p_semana_inicio) <> 0 then
    raise exception 'A semana precisa começar no domingo.';
  end if;
  if coalesce(array_length(p_item_ids, 1), 0) = 0 then
    raise exception 'Nenhuma peça para confirmar.';
  end if;

  -- a semana precisa estar fechada (todos os pedidos decididos pelo gerente)
  if exists (
    select 1 from orcamentos o
    where o.unidade_id = p_unidade_id
      and coalesce(o.entregue, false)
      and o.validacao_gerente is null
      and (o.entregue_em at time zone 'America/Sao_Paulo')::date between p_semana_inicio and v_fim
  ) then
    raise exception 'A semana ainda tem pedido sem validação do gerente.';
  end if;

  select count(*), coalesce(sum(coalesce(i.custo_real, 0) * i.qtd), 0), coalesce(sum(i.qtd), 0), count(distinct i.orcamento_id)
    into v_qtd_itens, v_total, v_pecas, v_pedidos
  from orcamento_itens i
  join orcamentos o on o.id = i.orcamento_id
  where i.id = any(p_item_ids)
    and coalesce(i.liberado, false)
    and not coalesce(i.custo_pago_fabricante, false)
    and o.unidade_id = p_unidade_id
    and coalesce(o.entregue, false)
    and o.validacao_gerente = 'validado'
    and (o.entregue_em at time zone 'America/Sao_Paulo')::date between p_semana_inicio and v_fim;

  if v_qtd_itens <> array_length(p_item_ids, 1) then
    raise exception 'Algumas peças mudaram desde que a tela foi aberta — clique em Atualizar e tente de novo.';
  end if;

  select nome into v_nome from perfis where id = auth.uid();
  select split_part(email, '@', 1) into v_login from auth.users where id = auth.uid();

  insert into fabricante_pagamentos (
    unidade_id, semana_inicio, semana_fim, semana_rotulo, data_pagamento,
    valor_total, qtd_pecas, qtd_pedidos, observacao,
    confirmado_por, confirmado_por_nome, confirmado_por_login
  ) values (
    p_unidade_id, p_semana_inicio, v_fim, coalesce(p_semana_rotulo, ''), p_data_pagamento,
    v_total, v_pecas, v_pedidos, nullif(trim(coalesce(p_observacao, '')), ''),
    auth.uid(), coalesce(v_nome, ''), coalesce(v_login, '')
  ) returning id into v_id;

  update orcamento_itens set
    custo_pago_fabricante = true,
    custo_pago_fabricante_por = auth.uid(),
    custo_pago_fabricante_em = now(),
    fabricante_pagamento_id = v_id
  where id = any(p_item_ids);

  return v_id;
end;
$$;

grant execute on function confirmar_pagamento_fabricante(bigint, date, text, date, text, bigint[]) to authenticated;

-- ================================================================
-- CORREÇÃO 26/10/2026 — Vendedor não conseguia subir o comprovante
-- ("new row violates row-level security policy" ao anexar na tela
-- Pagamentos). O bucket "comprovantes" só aceitava upload de cargos do
-- Estoque/gestão, Financeiro e JM3. Esta policy libera o upload para
-- quem pode registrar pagamento (pode_gerenciar_clientes: Adm, Diretor,
-- Gerente, Supervisor e Vendedor), só em pedidos da unidade do usuário.
-- O caminho do arquivo é sempre "<orcamento_id>/...".
-- Rode este bloco inteiro no SQL Editor do Supabase
-- ================================================================
drop policy if exists "vendas sobe comprovante de pedido da unidade" on storage.objects;
create policy "vendas sobe comprovante de pedido da unidade"
  on storage.objects for insert
  with check (
    bucket_id = 'comprovantes'
    and pode_gerenciar_clientes()
    and exists (
      select 1 from orcamentos o
      where o.id = (case when (storage.foldername(name))[1] ~ '^[0-9]+$' then ((storage.foldername(name))[1])::bigint else null end)
      and exists (select 1 from perfis_unidades pu where pu.unidade_id = o.unidade_id and pu.perfil_id = auth.uid())
    )
  );

-- ================================================================
-- AJUSTE DO PEDIDO PELO ESTOQUE (03/11/2026)
-- Antes de confirmar a Delivery, o Estoque (e Adm/Diretor/Gerente/
-- Supervisor) pode: mudar a QUANTIDADE de uma peça, REMOVER uma peça ou
-- INCLUIR uma peça nova. O valor de venda é recalculado (preço unitário
-- mantido; desconto da peça proporcional; peça nova com a margem/imposto
-- do próprio pedido) e o total do pedido é atualizado.
-- Cada ajuste fica registrado em orcamento_ajustes (aparece na linha do
-- tempo do pedido), inclusive quando o cliente já pagou mais que o novo
-- total — para o Financeiro tratar a diferença.
-- Rode este bloco inteiro no SQL Editor do Supabase
-- ================================================================

-- desconto por peça (já usado pelas telas; garante que a coluna existe)
alter table orcamento_itens add column if not exists desconto_item numeric(12,2) default 0;

create table if not exists orcamento_ajustes (
  id bigint generated always as identity primary key,
  orcamento_id bigint not null references orcamentos(id) on delete cascade,
  acao text not null,                  -- qtd | remover | incluir
  descricao text not null,
  motivo text,
  valor_antes numeric(12,2),
  valor_depois numeric(12,2),
  total_pago numeric(12,2),
  pago_a_mais numeric(12,2) default 0,
  criado_por uuid references perfis(id) default auth.uid(),
  criado_por_nome text,
  criado_em timestamptz default now()
);
create index if not exists idx_orcamento_ajustes_orc on orcamento_ajustes (orcamento_id);

alter table orcamento_ajustes enable row level security;

drop policy if exists "ver ajustes do pedido" on orcamento_ajustes;
create policy "ver ajustes do pedido"
  on orcamento_ajustes for select
  using (exists (
    select 1 from orcamentos o where o.id = orcamento_id
    and (o.cliente_id = meu_cliente_id() or o.vendedor_id = auth.uid() or pode_ver_todos_orcamentos() or pode_gerenciar_estoque() or eh_financeiro())
  ));
-- (sem insert/update/delete direto: só pela função abaixo)

create or replace function ajustar_item_pedido(
  p_orcamento_id bigint,
  p_acao text,             -- 'qtd' | 'remover' | 'incluir'
  p_item_id bigint default null,
  p_qtd integer default null,
  p_peca jsonb default null, -- para 'incluir': {peca_id, modelo, categoria, codigo, descricao_resumida, descricao_peca, valor_unitario}
  p_motivo text default null
)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_orc orcamentos%rowtype;
  v_item orcamento_itens%rowtype;
  v_antes numeric;
  v_depois numeric;
  v_pago numeric;
  v_desc_itens_antes numeric;
  v_desc_itens_depois numeric;
  v_subtotal numeric;
  v_desconto numeric;
  v_venda_unit numeric;
  v_custo numeric;
  v_divisor numeric;
  v_descricao text;
  v_nome text;
begin
  if not exists (select 1 from perfis where id = auth.uid() and cargo in ('Administrador','Diretor','Gerente','Supervisor','Estoque')) then
    raise exception 'Sem permissão para ajustar o pedido.';
  end if;

  select * into v_orc from orcamentos where id = p_orcamento_id for update;
  if not found then raise exception 'Pedido não encontrado.'; end if;
  if not exists (select 1 from perfis_unidades pu where pu.unidade_id = v_orc.unidade_id and pu.perfil_id = auth.uid()) then
    raise exception 'Pedido fora da sua unidade.';
  end if;
  if v_orc.status not in ('Aguardando Separação/Compra', 'Peças Compradas - Aguardando Chegada', 'Peça Indisponível Samsung') then
    raise exception 'O pedido só pode ser ajustado antes de confirmar as Deliveries (status atual: %).', v_orc.status;
  end if;
  if p_acao not in ('qtd', 'remover', 'incluir') then
    raise exception 'Ação inválida.';
  end if;

  v_antes := coalesce(v_orc.valor_total, 0);
  select coalesce(sum(desconto_item), 0) into v_desc_itens_antes from orcamento_itens where orcamento_id = p_orcamento_id;

  if p_acao in ('qtd', 'remover') then
    select * into v_item from orcamento_itens where id = p_item_id and orcamento_id = p_orcamento_id for update;
    if not found then raise exception 'Peça não encontrada neste pedido.'; end if;
    if coalesce(v_item.liberado, false) then
      raise exception 'A peça % já tem Delivery confirmada — não pode mais ser alterada.', v_item.codigo;
    end if;
  end if;

  if p_acao = 'qtd' then
    if p_qtd is null or p_qtd < 1 then raise exception 'Quantidade inválida (mínimo 1).'; end if;
    if p_qtd = v_item.qtd then raise exception 'A quantidade é a mesma.'; end if;
    v_venda_unit := coalesce(v_item.venda_unitario, case when coalesce(v_item.qtd, 0) > 0 then v_item.venda_total / v_item.qtd else 0 end, 0);
    update orcamento_itens set
      qtd = p_qtd,
      venda_total = round(v_venda_unit * p_qtd, 2),
      desconto_item = case when coalesce(v_item.qtd, 0) > 0 then round(coalesce(desconto_item, 0) * p_qtd / v_item.qtd, 2) else 0 end
    where id = v_item.id;
    v_descricao := format('Quantidade de %s alterada: %s → %s', v_item.codigo, v_item.qtd, p_qtd);

  elsif p_acao = 'remover' then
    if (select count(*) from orcamento_itens where orcamento_id = p_orcamento_id) <= 1 then
      raise exception 'O pedido precisa ter pelo menos 1 peça. Para desistir do pedido inteiro, use "Cancelar pedido".';
    end if;
    delete from orcamento_itens where id = v_item.id;
    v_descricao := format('Peça removida: %s (%s un.)', v_item.codigo, v_item.qtd);

  else -- incluir
    if p_qtd is null or p_qtd < 1 then raise exception 'Quantidade inválida (mínimo 1).'; end if;
    if p_peca is null or coalesce(p_peca->>'codigo', '') = '' then raise exception 'Escolha a peça.'; end if;
    v_custo := nullif(p_peca->>'valor_unitario', '')::numeric;
    if v_custo is null then raise exception 'A peça % não tem custo cadastrado.', p_peca->>'codigo'; end if;
    v_divisor := 1 - coalesce(v_orc.margem, 0) / 100 - coalesce(v_orc.imposto_total, 0) / 100;
    if v_divisor <= 0 then raise exception 'Margem + imposto do pedido inválidos.'; end if;
    v_venda_unit := round(v_custo / v_divisor, 2);
    insert into orcamento_itens (
      orcamento_id, peca_id, modelo, categoria, codigo, descricao_resumida, descricao_peca,
      qtd, custo_unitario, venda_unitario, venda_total, desconto_item
    ) values (
      p_orcamento_id,
      case when coalesce((p_peca->>'peca_id')::bigint, 0) > 0 then (p_peca->>'peca_id')::bigint else null end,
      p_peca->>'modelo', p_peca->>'categoria', p_peca->>'codigo', p_peca->>'descricao_resumida', p_peca->>'descricao_peca',
      p_qtd, v_custo, v_venda_unit, round(v_venda_unit * p_qtd, 2), 0
    );
    v_descricao := format('Peça incluída: %s (%s un. × %s)', p_peca->>'codigo', p_qtd, to_char(v_venda_unit, 'FM999G999G990D00'));
  end if;

  -- recalcula o total do pedido
  select coalesce(sum(venda_total), 0), coalesce(sum(desconto_item), 0)
    into v_subtotal, v_desc_itens_depois
  from orcamento_itens where orcamento_id = p_orcamento_id;
  v_desconto := greatest(0, coalesce(v_orc.desconto, 0) + (v_desc_itens_depois - v_desc_itens_antes));
  v_desconto := least(v_desconto, v_subtotal);
  v_depois := round(v_subtotal - v_desconto, 2);
  update orcamentos set valor_total = v_depois, desconto = v_desconto where id = p_orcamento_id;

  select coalesce(sum(valor), 0) + coalesce(v_orc.valor_herdado_pai, 0) into v_pago
  from pagamentos_orcamento where orcamento_id = p_orcamento_id;

  select nome into v_nome from perfis where id = auth.uid();
  insert into orcamento_ajustes (orcamento_id, acao, descricao, motivo, valor_antes, valor_depois, total_pago, pago_a_mais, criado_por_nome)
  values (p_orcamento_id, p_acao, v_descricao, nullif(trim(coalesce(p_motivo, '')), ''), v_antes, v_depois, v_pago,
          greatest(0, round(v_pago - v_depois, 2)), v_nome);

  return jsonb_build_object('valor_antes', v_antes, 'valor_depois', v_depois, 'total_pago', v_pago, 'descricao', v_descricao);
end;
$$;

grant execute on function ajustar_item_pedido(bigint, text, bigint, integer, jsonb, text) to authenticated;

-- ================================================================
-- ATUALIZAÇÃO AUTOMÁTICA DAS BASES (03/11/2026)
-- O robô do PC (C:\SSG-CONTIGO\robo-bases) confere a cada 2 minutos as
-- pastas do Robô GSPN no OneDrive (PEÇAS\base_pecas.xlsx e
-- BASE DE DADOS\base_ordens_servico.xlsx). Quando o arquivo consolidado
-- muda — ou alguém clica em "Forçar atualização" — ele processa e grava
-- catálogo, preços e Deliveries, e registra aqui o status.
-- Rode este bloco inteiro no SQL Editor do Supabase
-- ================================================================

-- histórico de processamentos: de onde veio (manual/robô) e quando o
-- arquivo consolidado foi salvo pelo Robô GSPN
alter table pecas_processamentos add column if not exists origem text default 'manual';
alter table pecas_processamentos add column if not exists arquivo_pecas_salvo_em timestamptz;
alter table pecas_processamentos add column if not exists arquivo_gspn_salvo_em timestamptz;

create table if not exists bases_robo_status (
  unidade_id bigint primary key references unidades(id),
  ultima_verificacao timestamptz,          -- "batimento" do robô (a cada 2 min)
  pecas_versao text,
  pecas_salvo_em timestamptz,              -- quando o Robô GSPN salvou a base_pecas
  pecas_processado_em timestamptz,         -- quando o sistema atualizou com ela
  pecas_total integer,
  gspn_versao text,
  gspn_salvo_em timestamptz,
  gspn_processado_em timestamptz,
  gspn_total integer,
  em_processamento boolean default false,
  processamento_inicio timestamptz,
  ultimo_erro text,
  ultimo_erro_em timestamptz,
  forcar_pedido_em timestamptz,            -- botão "Forçar atualização"
  forcar_pedido_por_nome text,
  forcar_atendido_em timestamptz,
  atualizado_em timestamptz default now()
);

alter table bases_robo_status enable row level security;

create or replace function pode_carregar_bases()
returns boolean language sql security definer set search_path = public stable as $$
  select exists (select 1 from perfis where id = auth.uid() and cargo in ('Administrador','Diretor','Gerente','Supervisor','Estoque'));
$$;

drop policy if exists "ve status do robo de bases" on bases_robo_status;
create policy "ve status do robo de bases"
  on bases_robo_status for select
  using (
    pode_carregar_bases()
    and exists (select 1 from perfis_unidades pu where pu.unidade_id = bases_robo_status.unidade_id and pu.perfil_id = auth.uid())
  );
-- (o robô grava com a chave de serviço; a tela só pede atualização pela função abaixo)

create or replace function solicitar_atualizacao_bases(p_unidade_id bigint)
returns void
language plpgsql security definer set search_path = public as $$
declare v_nome text;
begin
  if not pode_carregar_bases() then
    raise exception 'Sem permissão para forçar a atualização das bases.';
  end if;
  if not exists (select 1 from perfis_unidades pu where pu.unidade_id = p_unidade_id and pu.perfil_id = auth.uid()) then
    raise exception 'Unidade inválida.';
  end if;
  select nome into v_nome from perfis where id = auth.uid();
  insert into bases_robo_status (unidade_id, forcar_pedido_em, forcar_pedido_por_nome)
  values (p_unidade_id, now(), v_nome)
  on conflict (unidade_id) do update set forcar_pedido_em = now(), forcar_pedido_por_nome = v_nome, atualizado_em = now();
end;
$$;

grant execute on function solicitar_atualizacao_bases(bigint) to authenticated;

-- ================================================================
-- NOVA UNIDADE CSP CAMPINAS + CIDADE NOS CARDS DE UNIDADE (10/11/2026)
-- 1) unidades ganha a coluna "cidade" (aparece no card da tela
--    "Selecione a unidade" e em Configurações > Unidades)
-- 2) cria a CSP CAMPINAS (ASC 7123002), Nota Fiscal NÃO obrigatória,
--    numeração de pedidos começando em 1
-- 3) dá acesso a ela para todos os Administradores e Diretores
-- (os impostos da unidade são cadastrados depois em Sistema > Impostos)
-- Rode este bloco inteiro no SQL Editor do Supabase
-- ================================================================

alter table unidades add column if not exists cidade text;

insert into unidades (nome, asc_cod, cidade, obriga_nota_fiscal)
values ('CSP CAMPINAS', '7123002', 'Campinas - SP', false)
on conflict (asc_cod) do update set cidade = excluded.cidade, obriga_nota_fiscal = excluded.obriga_nota_fiscal, ativo = true;

update unidades set cidade = 'São Paulo - SP' where asc_cod = '3495086' and cidade is null;
update unidades set cidade = 'São Paulo - SP' where asc_cod = '7076735' and cidade is null;
update unidades set cidade = 'Santos - SP' where asc_cod = '3197760' and cidade is null;
update unidades set cidade = 'Taboão da Serra - SP' where asc_cod = '3197757' and cidade is null;

insert into perfis_unidades (perfil_id, unidade_id)
select p.id, u.id
from perfis p
cross join unidades u
where u.asc_cod = '7123002'
  and p.cargo in ('Administrador', 'Diretor')
  and not exists (select 1 from perfis_unidades pu where pu.perfil_id = p.id and pu.unidade_id = u.id);

-- conferência: deve listar a CSP CAMPINAS e quem tem acesso
select u.nome, u.asc_cod, u.cidade, u.obriga_nota_fiscal, p.nome as usuario, p.cargo
from unidades u
left join perfis_unidades pu on pu.unidade_id = u.id
left join perfis p on p.id = pu.perfil_id
where u.asc_cod = '7123002'
order by p.nome;

-- ================================================================
-- ALTERAR A DATA DA ENTREGA/RETIRADA (12/11/2026)
-- Supervisor, Gerente, Diretor e Administrador podem corrigir a data em
-- que o "Produto Entregue" foi registrado, com justificativa obrigatória.
-- A data de entrega define a semana (Resumo, Comissões, Fabricante...),
-- então tudo recalcula sozinho. Regras:
--   * bloqueado se o pedido já foi pago ao fabricante;
--   * se mudar de semana, a validação do gerente volta para pendente;
--   * não aceita data futura; mantém o horário original da entrega;
--   * cada alteração fica no histórico (linha do tempo + Auditoria).
-- Rode este bloco inteiro no SQL Editor do Supabase
-- ================================================================

create table if not exists orcamento_entrega_alteracoes (
  id bigint generated always as identity primary key,
  orcamento_id bigint not null references orcamentos(id) on delete cascade,
  data_antes timestamptz,
  data_depois timestamptz,
  justificativa text not null,
  validacao_resetada boolean default false,
  alterado_por uuid references perfis(id) default auth.uid(),
  alterado_por_nome text,
  criado_em timestamptz default now()
);
create index if not exists idx_entrega_alteracoes_orc on orcamento_entrega_alteracoes (orcamento_id);

alter table orcamento_entrega_alteracoes enable row level security;

drop policy if exists "ver alteracoes de entrega" on orcamento_entrega_alteracoes;
create policy "ver alteracoes de entrega"
  on orcamento_entrega_alteracoes for select
  using (exists (
    select 1 from orcamentos o where o.id = orcamento_id
    and (o.cliente_id = meu_cliente_id() or o.vendedor_id = auth.uid() or pode_ver_todos_orcamentos() or pode_gerenciar_estoque() or eh_financeiro())
  ));
-- (sem insert/update/delete direto: só pela função abaixo)

create or replace function alterar_data_entrega(p_orcamento_id bigint, p_nova_data date, p_justificativa text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_orc orcamentos%rowtype;
  v_dia_antes date;
  v_hora time;
  v_novo timestamptz;
  v_semana_antes date;
  v_semana_depois date;
  v_reset boolean := false;
  v_nome text;
begin
  if not exists (select 1 from perfis where id = auth.uid() and cargo in ('Administrador','Diretor','Gerente','Supervisor')) then
    raise exception 'Só Supervisor, Gerente, Diretor ou Administrador podem alterar a data da entrega.';
  end if;
  if coalesce(trim(p_justificativa), '') = '' then
    raise exception 'Informe a justificativa.';
  end if;
  if p_nova_data is null then
    raise exception 'Informe a nova data.';
  end if;

  select * into v_orc from orcamentos where id = p_orcamento_id for update;
  if not found then raise exception 'Pedido não encontrado.'; end if;
  if not exists (select 1 from perfis_unidades pu where pu.unidade_id = v_orc.unidade_id and pu.perfil_id = auth.uid()) then
    raise exception 'Pedido fora da sua unidade.';
  end if;
  if not coalesce(v_orc.entregue, false) or v_orc.entregue_em is null then
    raise exception 'O pedido ainda não foi entregue.';
  end if;
  if p_nova_data > (now() at time zone 'America/Sao_Paulo')::date then
    raise exception 'A data da entrega não pode ser no futuro.';
  end if;
  if exists (select 1 from orcamento_itens i where i.orcamento_id = p_orcamento_id and coalesce(i.custo_pago_fabricante, false)) then
    raise exception 'Este pedido já foi pago ao fabricante — a data da entrega não pode mais ser alterada.';
  end if;

  v_dia_antes := (v_orc.entregue_em at time zone 'America/Sao_Paulo')::date;
  if p_nova_data = v_dia_antes then
    raise exception 'A nova data é igual à atual.';
  end if;
  v_hora := (v_orc.entregue_em at time zone 'America/Sao_Paulo')::time;
  v_novo := (p_nova_data + v_hora) at time zone 'America/Sao_Paulo';

  -- semana domingo a sábado (igual ao Resumo e ao Fabricante)
  v_semana_antes := v_dia_antes - extract(dow from v_dia_antes)::int;
  v_semana_depois := p_nova_data - extract(dow from p_nova_data)::int;
  if v_semana_antes <> v_semana_depois and v_orc.validacao_gerente is not null then
    v_reset := true;
  end if;

  update orcamentos set
    entregue_em = v_novo,
    validacao_gerente = case when v_reset then null else validacao_gerente end,
    validacao_gerente_justificativa = case when v_reset then null else validacao_gerente_justificativa end,
    validacao_gerente_por = case when v_reset then null else validacao_gerente_por end,
    validacao_gerente_em = case when v_reset then null else validacao_gerente_em end
  where id = p_orcamento_id;

  select nome into v_nome from perfis where id = auth.uid();
  insert into orcamento_entrega_alteracoes (orcamento_id, data_antes, data_depois, justificativa, validacao_resetada, alterado_por_nome)
  values (p_orcamento_id, v_orc.entregue_em, v_novo, trim(p_justificativa), v_reset, v_nome);

  return jsonb_build_object('data_antes', v_orc.entregue_em, 'data_depois', v_novo, 'mudou_semana', v_semana_antes <> v_semana_depois, 'validacao_resetada', v_reset);
end;
$$;

grant execute on function alterar_data_entrega(bigint, date, text) to authenticated;

-- ================================================================
-- DESEMPENHO (13/11/2026) — sem mudar nenhum dado nem regra
-- 1) Índices nas colunas usadas o tempo todo em filtros e junções
--    (itens/pagamentos de cada pedido, pedidos por unidade/data,
--    vínculos de usuário x unidade, preços e Deliveries por código).
-- 2) Índices de "busca por pedaço de texto" (pg_trgm) para a Consulta
--    de Peças (ilike '%termo%' em modelo/código/descrição).
-- 3) buscar_pecas_filtro: mesma busca da buscar_pecas, mas filtra ANTES
--    de calcular preço/Delivery (a antiga montava TODO o catálogo e
--    TODAS as Deliveries a cada tecla digitada — com o robô carregando
--    as bases de 5 unidades, isso ficou pesado). A antiga continua
--    existindo (as telas usam a nova e caem na antiga se precisar).
-- 4) contar_categorias_catalogo: contagem por categoria direto no banco
--    (a Consulta baixava o catálogo inteiro só para contar).
-- Rode este bloco inteiro no SQL Editor do Supabase (pode levar 1 a 2 min)
-- ================================================================

create extension if not exists pg_trgm;

-- pedidos e o que pendura neles
create index if not exists idx_orcamento_itens_orcamento on orcamento_itens (orcamento_id);
create index if not exists idx_orcamento_itens_pago_fab on orcamento_itens (orcamento_id) where custo_pago_fabricante;
create index if not exists idx_pagamentos_orcamento_orc on pagamentos_orcamento (orcamento_id);
create index if not exists idx_pagamento_anexos_pag on pagamento_anexos (pagamento_id);
create index if not exists idx_orcamentos_unidade_criado on orcamentos (unidade_id, criado_em desc);
create index if not exists idx_orcamentos_unidade_entregue on orcamentos (unidade_id, entregue_em) where entregue;
create index if not exists idx_orcamentos_vendedor on orcamentos (vendedor_id);
create index if not exists idx_orcamentos_cliente on orcamentos (cliente_id);
create index if not exists idx_orcamentos_pai on orcamentos (pedido_pai_id) where pedido_pai_id is not null;
create index if not exists idx_perfis_unidades_unidade on perfis_unidades (unidade_id, perfil_id);
create index if not exists idx_notificacoes_criado on notificacoes (criado_em desc);
create index if not exists idx_pecas_processamentos_unid on pecas_processamentos (unidade_id, processado_em desc);

-- preços e Deliveries por código (usados pela Consulta de Peças)
create index if not exists idx_pecas_precos_codigo_asc on pecas_precos (codigo, asc_cod_origem);
create index if not exists idx_pecas_precos_codigo_recente on pecas_precos (codigo, atualizado_em desc) where valor_unitario is not null;
create index if not exists idx_lotes_codigo_recente on lotes_pecas (codigo, criado_em desc) where valor_unitario is not null;
create index if not exists idx_pecas_catalogo_codigo on pecas_catalogo (codigo);
create index if not exists idx_pecas_catalogo_categoria on pecas_catalogo (categoria);

-- busca por pedaço de texto
create index if not exists idx_trgm_catalogo_modelo on pecas_catalogo using gin (modelo gin_trgm_ops);
create index if not exists idx_trgm_catalogo_codigo on pecas_catalogo using gin (codigo gin_trgm_ops);
create index if not exists idx_trgm_catalogo_desc_res on pecas_catalogo using gin (descricao_resumida gin_trgm_ops);
create index if not exists idx_trgm_catalogo_desc_peca on pecas_catalogo using gin (descricao_peca gin_trgm_ops);
create index if not exists idx_trgm_lotes_codigo on lotes_pecas using gin (codigo gin_trgm_ops);

-- busca de peças com o filtro aplicado antes do cálculo
-- p_termos: cada termo precisa aparecer em modelo, código ou descrição (igual à tela)
create or replace function buscar_pecas_filtro(
  p_unidade_id bigint,
  p_termos text[] default '{}',
  p_categoria text default null,
  p_limite integer default 300
)
returns table (
  id bigint,
  modelo text,
  categoria text,
  codigo text,
  descricao_resumida text,
  descricao_peca text,
  valor_unitario numeric,
  data_referencia text,
  unidade_origem_id bigint,
  unidade_origem_nome text,
  asc_cod_origem text,
  cadastro_manual boolean,
  cadastrado_por_nome text,
  cadastrado_em timestamptz
)
language sql security definer set search_path = public stable as $$
  with unidade_atual as (select asc_cod from unidades where id = p_unidade_id),
  termos as (select coalesce(array_remove(p_termos, ''), '{}') as t),
  cat_filtrado as (
    select c.*
    from pecas_catalogo c
    where (p_categoria is null or c.categoria = p_categoria)
      and not exists (
        select 1 from unnest((select t from termos)) as x(termo)
        where not (
          c.modelo ilike '%' || x.termo || '%'
          or c.codigo ilike '%' || x.termo || '%'
          or c.descricao_resumida ilike '%' || x.termo || '%'
          or c.descricao_peca ilike '%' || x.termo || '%'
        )
      )
    order by c.modelo
    limit p_limite
  ),
  catalogadas as (
    select
      c.id, c.modelo, c.categoria, c.codigo, c.descricao_resumida, c.descricao_peca,
      coalesce(p_local.valor_unitario, p_fallback.valor_unitario) as valor_unitario,
      coalesce(p_local.data_referencia, p_fallback.data_referencia) as data_referencia,
      coalesce(p_local.unidade_id, p_fallback.unidade_id) as unidade_origem_id,
      coalesce(u_local.nome, u_fallback.nome) as unidade_origem_nome,
      coalesce(p_local.asc_cod_origem, p_fallback.asc_cod_origem) as asc_cod_origem,
      c.cadastro_manual,
      cad.nome as cadastrado_por_nome,
      c.cadastrado_em
    from cat_filtrado c
    left join pecas_precos p_local
      on p_local.codigo = c.codigo
      and p_local.asc_cod_origem = (select asc_cod from unidade_atual)
      and p_local.valor_unitario is not null
    left join unidades u_local on u_local.id = p_local.unidade_id
    left join lateral (
      select pp.unidade_id, pp.valor_unitario, pp.data_referencia, pp.asc_cod_origem
      from pecas_precos pp
      where pp.codigo = c.codigo
        and pp.asc_cod_origem is distinct from (select asc_cod from unidade_atual)
        and pp.valor_unitario is not null
      order by pp.atualizado_em desc
      limit 1
    ) p_fallback on p_local.valor_unitario is null
    left join unidades u_fallback on u_fallback.id = p_fallback.unidade_id
    left join perfis cad on cad.id = c.cadastrado_por
  ),
  -- códigos que só existem nas Deliveries (sem modelo no GSPN) — "Não Classificado"
  lotes_filtrados as (
    select l.*
    from lotes_pecas l
    where (p_categoria is null or p_categoria = 'Não Classificado')
      and l.valor_unitario is not null
      and not exists (
        select 1 from unnest((select t from termos)) as x(termo)
        where not (
          l.codigo ilike '%' || x.termo || '%'
          or 'Sem classificação (Base GSPN) — custo da Base Peças' ilike '%' || x.termo || '%'
        )
      )
      and not exists (select 1 from pecas_catalogo c where c.codigo = l.codigo)
  ),
  nao_classificadas as (
    select distinct on (l.codigo)
      -l.id as id,
      ''::text as modelo,
      'Não Classificado'::text as categoria,
      l.codigo,
      'Sem classificação (Base GSPN) — custo da Base Peças'::text as descricao_resumida,
      ''::text as descricao_peca,
      l.valor_unitario,
      l.data_nf as data_referencia,
      l.unidade_id as unidade_origem_id,
      u.nome as unidade_origem_nome,
      l.asc_cod_origem,
      false as cadastro_manual,
      null::text as cadastrado_por_nome,
      null::timestamptz as cadastrado_em
    from lotes_filtrados l
    left join unidades u on u.id = l.unidade_id
    order by l.codigo,
      case when l.asc_cod_origem = (select asc_cod from unidade_atual) then 0 else 1 end,
      l.criado_em desc
  )
  select * from (
    select * from catalogadas
    union all
    (select * from nao_classificadas limit p_limite)
  ) r
  order by r.modelo
  limit p_limite;
$$;

grant execute on function buscar_pecas_filtro(bigint, text[], text, integer) to authenticated;

-- contagem por categoria (filtros da Consulta de Peças)
create or replace function contar_categorias_catalogo()
returns table (categoria text, total bigint)
language sql security definer set search_path = public stable as $$
  select categoria, count(*) from pecas_catalogo group by categoria order by categoria;
$$;
grant execute on function contar_categorias_catalogo() to authenticated;

-- atualiza as estatísticas para o banco escolher bem os índices novos
analyze orcamentos;
analyze orcamento_itens;
analyze pagamentos_orcamento;
analyze pecas_catalogo;
analyze pecas_precos;
analyze lotes_pecas;

-- ================================================================
-- CORREÇÃO DA BUSCA DE PEÇAS (19/11/2026)
-- Peças com descrição/modelo vazio (ex.: cadastro manual) apareciam em
-- qualquer pesquisa: campo vazio (NULL) fazia o filtro "não decidir" e a
-- peça passava. Agora campo vazio conta como texto vazio.
-- Rode este bloco inteiro no SQL Editor do Supabase
-- ================================================================

create or replace function buscar_pecas_filtro(
  p_unidade_id bigint,
  p_termos text[] default '{}',
  p_categoria text default null,
  p_limite integer default 300
)
returns table (
  id bigint,
  modelo text,
  categoria text,
  codigo text,
  descricao_resumida text,
  descricao_peca text,
  valor_unitario numeric,
  data_referencia text,
  unidade_origem_id bigint,
  unidade_origem_nome text,
  asc_cod_origem text,
  cadastro_manual boolean,
  cadastrado_por_nome text,
  cadastrado_em timestamptz
)
language sql security definer set search_path = public stable as $$
  with unidade_atual as (select asc_cod from unidades where id = p_unidade_id),
  termos as (select coalesce(array_remove(p_termos, ''), '{}') as t),
  cat_filtrado as (
    select c.*
    from pecas_catalogo c
    where (p_categoria is null or c.categoria = p_categoria)
      and not exists (
        select 1 from unnest((select t from termos)) as x(termo)
        where not (
          coalesce(c.modelo, '') ilike '%' || x.termo || '%'
          or coalesce(c.codigo, '') ilike '%' || x.termo || '%'
          or coalesce(c.descricao_resumida, '') ilike '%' || x.termo || '%'
          or coalesce(c.descricao_peca, '') ilike '%' || x.termo || '%'
        )
      )
    order by c.modelo
    limit p_limite
  ),
  catalogadas as (
    select
      c.id, c.modelo, c.categoria, c.codigo, c.descricao_resumida, c.descricao_peca,
      coalesce(p_local.valor_unitario, p_fallback.valor_unitario) as valor_unitario,
      coalesce(p_local.data_referencia, p_fallback.data_referencia) as data_referencia,
      coalesce(p_local.unidade_id, p_fallback.unidade_id) as unidade_origem_id,
      coalesce(u_local.nome, u_fallback.nome) as unidade_origem_nome,
      coalesce(p_local.asc_cod_origem, p_fallback.asc_cod_origem) as asc_cod_origem,
      c.cadastro_manual,
      cad.nome as cadastrado_por_nome,
      c.cadastrado_em
    from cat_filtrado c
    left join pecas_precos p_local
      on p_local.codigo = c.codigo
      and p_local.asc_cod_origem = (select asc_cod from unidade_atual)
      and p_local.valor_unitario is not null
    left join unidades u_local on u_local.id = p_local.unidade_id
    left join lateral (
      select pp.unidade_id, pp.valor_unitario, pp.data_referencia, pp.asc_cod_origem
      from pecas_precos pp
      where pp.codigo = c.codigo
        and pp.asc_cod_origem is distinct from (select asc_cod from unidade_atual)
        and pp.valor_unitario is not null
      order by pp.atualizado_em desc
      limit 1
    ) p_fallback on p_local.valor_unitario is null
    left join unidades u_fallback on u_fallback.id = p_fallback.unidade_id
    left join perfis cad on cad.id = c.cadastrado_por
  ),
  -- códigos que só existem nas Deliveries (sem modelo no GSPN) — "Não Classificado"
  lotes_filtrados as (
    select l.*
    from lotes_pecas l
    where (p_categoria is null or p_categoria = 'Não Classificado')
      and l.valor_unitario is not null
      and not exists (
        select 1 from unnest((select t from termos)) as x(termo)
        where not (
          coalesce(l.codigo, '') ilike '%' || x.termo || '%'
          or 'Sem classificação (Base GSPN) — custo da Base Peças' ilike '%' || x.termo || '%'
        )
      )
      and not exists (select 1 from pecas_catalogo c where c.codigo = l.codigo)
  ),
  nao_classificadas as (
    select distinct on (l.codigo)
      -l.id as id,
      ''::text as modelo,
      'Não Classificado'::text as categoria,
      l.codigo,
      'Sem classificação (Base GSPN) — custo da Base Peças'::text as descricao_resumida,
      ''::text as descricao_peca,
      l.valor_unitario,
      l.data_nf as data_referencia,
      l.unidade_id as unidade_origem_id,
      u.nome as unidade_origem_nome,
      l.asc_cod_origem,
      false as cadastro_manual,
      null::text as cadastrado_por_nome,
      null::timestamptz as cadastrado_em
    from lotes_filtrados l
    left join unidades u on u.id = l.unidade_id
    order by l.codigo,
      case when l.asc_cod_origem = (select asc_cod from unidade_atual) then 0 else 1 end,
      l.criado_em desc
  )
  select * from (
    select * from catalogadas
    union all
    (select * from nao_classificadas limit p_limite)
  ) r
  order by r.modelo
  limit p_limite;
$$;

grant execute on function buscar_pecas_filtro(bigint, text[], text, integer) to authenticated;

-- ================================================================
-- DELIVERIES DISPONÍVEIS MAIS RÁPIDO (23/11/2026)
-- O robô lê as Deliveries já gravadas da unidade (por ASC, em ordem de id)
-- para gravar só as novas; sem índice, em São Miguel essa leitura chegou a
-- estourar o tempo ("statement timeout") e a atualização falhava.
-- Rode este bloco inteiro no SQL Editor do Supabase
-- ================================================================

create index if not exists idx_lotes_asc_id on lotes_pecas (asc_cod_origem, id);
create index if not exists idx_lotes_asc_codigo_entrega on lotes_pecas (asc_cod_origem, codigo, no_entrega);

analyze lotes_pecas;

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

import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { SEMENTE } from '../../src/infra/banco/semente/dados.js';
import { executarTransacao, TenantInvalidoError } from '../../src/infra/banco/transacao.js';
import { codigoDoErro, naLoja } from '../apoio/banco.js';

// Item 1 da seção 5: estrutura (RLS, políticas, privilégios) e comportamento entre as lojas A e B.
const A = SEMENTE.lojas.aurora.id;
const B = SEMENTE.lojas.brisa.id;
const SEM_PERMISSAO = '42501';

const PAPEIS_APLICACAO = [
  'app',
  'plataforma',
  'sistema',
  'login_lojista',
  'resolvedor_acesso',
  'varredor_pedidos',
] as const;
const PRIVILEGIOS = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'];

/**
 * Matriz esperada de privilégios de tabela (nível de tabela; colunas à parte). Tabela nova sem
 * entrada aqui faz o teste falhar: quem cria a tabela decide e registra o acesso de cada papel.
 */
const MATRIZ: Record<string, Partial<Record<(typeof PAPEIS_APLICACAO)[number], string[]>>> = {
  tenants: { app: ['SELECT'], plataforma: ['SELECT', 'INSERT', 'UPDATE'] },
  usuarios_equipe: { plataforma: ['SELECT', 'INSERT', 'UPDATE'] },
  usuarios_lojista: { plataforma: ['SELECT', 'INSERT', 'UPDATE'] },
  membros_loja: {
    app: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
    plataforma: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  },
  auditoria_loja: { app: ['SELECT', 'INSERT'], plataforma: ['SELECT', 'INSERT'] },
  auditoria_plataforma: { plataforma: ['SELECT', 'INSERT'] },
  outbox_eventos: {
    app: ['SELECT', 'INSERT'],
    plataforma: ['SELECT', 'INSERT'],
    sistema: ['SELECT'],
  },
  // Só privilégios de coluna (plataforma: usuario_id; resolvedor: usuario_id e hash_senha).
  credenciais_lojista: {},
  convites_lojista: { plataforma: ['SELECT', 'INSERT'] },
  // Links de redefinição (etapa 6, fatia 3b): só o resolvedor, por coluna.
  redefinicoes_senha: {},
  credenciais_equipe: { plataforma: ['SELECT', 'INSERT', 'UPDATE'] },
  codigos_recuperacao_equipe: { plataforma: ['SELECT', 'INSERT', 'DELETE'] },
  // Links de acesso da equipe (etapa 7, fatia 3a): UPDATE só de usado_em e revogado_em.
  links_acesso_equipe: { plataforma: ['SELECT', 'INSERT'] },
  // Acesso assistido (etapa 7, fatia 5a): só o Master, com a loja definida; UPDATE só do fim.
  acessos_assistidos: { plataforma: ['SELECT', 'INSERT'] },
  // Catálogo (decisão 0004): exclusão lógica em produtos, variações e imagens (sem DELETE);
  // movimentações imutáveis; plataforma sem acesso até existir rota do Master.
  produtos: { app: ['SELECT', 'INSERT', 'UPDATE'] },
  variacoes: { app: ['SELECT', 'INSERT', 'UPDATE'] },
  imagens_produto: { app: ['SELECT', 'INSERT', 'UPDATE'] },
  estoque_saldos: { app: ['SELECT', 'INSERT', 'UPDATE'] },
  opcoes: { app: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'] },
  opcao_valores: { app: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'] },
  categorias: { app: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'] },
  variacao_valores: { app: ['SELECT', 'INSERT'] },
  estoque_movimentacoes: { app: ['SELECT', 'INSERT'] },
  produto_categorias: { app: ['SELECT', 'INSERT', 'DELETE'] },
  slug_redirecionamentos: { app: ['SELECT', 'INSERT', 'DELETE'] },
  // Aparência (tema fase 1): histórico imutável; imagens com exclusão lógica; sem plataforma.
  temas_loja: { app: ['SELECT', 'INSERT', 'UPDATE'] },
  temas_loja_versoes: { app: ['SELECT', 'INSERT'] },
  imagens_loja: { app: ['SELECT', 'INSERT', 'UPDATE'] },
  // Pedidos (decisão 0006): UPDATE só de coluna (teste abaixo), nada é apagado; itens e webhooks
  // imutáveis; sem plataforma nem sistema (os consumidores do worker usam o app com a loja do job).
  pedidos_numeracao: { app: ['SELECT', 'INSERT'] },
  pedidos: { app: ['SELECT', 'INSERT'] },
  pedido_itens: { app: ['SELECT', 'INSERT'] },
  reservas_estoque: { app: ['SELECT', 'INSERT'] },
  pagamentos: { app: ['SELECT', 'INSERT'] },
  webhooks_recebidos: { app: ['SELECT', 'INSERT'] },
  // Provedor de pagamento falso (fatia 4a): só o app, UPDATE só de status e pago_em.
  cobrancas_falsas: { app: ['SELECT', 'INSERT'] },
  // Integrações por loja (etapa 5, decisão 0008): só o app, sem DELETE, UPDATE só de coluna.
  integracoes_loja: { app: ['SELECT', 'INSERT'] },
  // Dados de envio (etapa 5, decisão 0009): só o app, sem DELETE, UPDATE só de coluna.
  frete_loja: { app: ['SELECT', 'INSERT'] },
  // Etiqueta (etapa 5, fatia 8d): só o app, sem DELETE, UPDATE só de coluna.
  envios: { app: ['SELECT', 'INSERT'] },
  envio_etiquetas: { app: ['SELECT', 'INSERT'] },
  // E-mails do pedido (etapa 6, fatia 1): só o app, sem DELETE, UPDATE só de coluna.
  emails_pedido: { app: ['SELECT', 'INSERT'] },
  // Contato da loja (etapa 6, fatia 2b): só o app, sem DELETE, UPDATE só do e-mail.
  contato_loja: { app: ['SELECT', 'INSERT'] },
};

/** Tabelas de loja do catálogo e da aparência: com a loja A, nada da B aparece; sem loja, nada aparece. */
const TABELAS_CATALOGO = [
  'produtos',
  'variacoes',
  'opcoes',
  'opcao_valores',
  'variacao_valores',
  'categorias',
  'produto_categorias',
  'imagens_produto',
  'estoque_saldos',
  'estoque_movimentacoes',
  'slug_redirecionamentos',
  'temas_loja',
  'temas_loja_versoes',
  'imagens_loja',
  'pedidos_numeracao',
  'pedidos',
  'pedido_itens',
  'reservas_estoque',
  'pagamentos',
  'webhooks_recebidos',
  'cobrancas_falsas',
  'integracoes_loja',
  'frete_loja',
  'envios',
  'envio_etiquetas',
  'emails_pedido',
  'contato_loja',
];

/** Tabela de controle das migrações (do migrador): sem RLS de propósito e sem acesso dos outros papéis. */
const TABELAS_DE_CONTROLE = ['__migracoes'];

let poolApp: pg.Pool;
let poolPlataforma: pg.Pool;
let poolSistema: pg.Pool;

beforeAll(() => {
  const banco = inject('bancoE2E');
  poolApp = new pg.Pool({ connectionString: banco.urlApp, max: 3 });
  poolPlataforma = new pg.Pool({ connectionString: banco.urlPlataforma, max: 2 });
  poolSistema = new pg.Pool({ connectionString: banco.urlSistema, max: 2 });
});

afterAll(async () => {
  await Promise.all([poolApp.end(), poolPlataforma.end(), poolSistema.end()]);
});

describe('isolamento: estrutura do banco', () => {
  it('toda tabela e partição do public tem RLS ativo e forçado', async () => {
    const { rows } = await poolApp.query<{ relname: string; ativo: boolean; forcado: boolean }>(`
      select c.relname, c.relrowsecurity as ativo, c.relforcerowsecurity as forcado
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind in ('r', 'p')`);
    const semRls = rows
      .filter((t) => !TABELAS_DE_CONTROLE.includes(t.relname))
      .filter((t) => !t.ativo || !t.forcado)
      .map((t) => t.relname);
    expect(semRls).toEqual([]);
    expect(rows.length).toBeGreaterThan(TABELAS_DE_CONTROLE.length);
  });

  it('toda tabela com tenant_id tem política de loja, e nenhuma política vale para PUBLIC', async () => {
    const { rows: comTenant } = await poolApp.query<{ tabela: string }>(`
      select c.relname as tabela
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      join pg_attribute a on a.attrelid = c.oid and a.attname = 'tenant_id' and not a.attisdropped
      where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relispartition`);
    const { rows: politicas } = await poolApp.query<{
      tablename: string;
      roles: string[];
      qual: string | null;
      with_check: string | null;
    }>(
      `select tablename, roles::text[] as roles, qual, with_check from pg_policies where schemaname = 'public'`,
    );

    for (const { tabela } of comTenant) {
      const daTabela = politicas.filter((p) => p.tablename === tabela);
      const deLoja = daTabela.filter(
        (p) =>
          (p.roles.includes('app') || p.roles.includes('plataforma')) &&
          `${p.qual ?? ''}${p.with_check ?? ''}`.includes('app.tenant_id'),
      );
      expect(deLoja.length, `política de loja em ${tabela}`).toBeGreaterThan(0);
    }
    expect(politicas.filter((p) => p.roles.includes('public'))).toEqual([]);
  });

  it('USING (true) só existe para plataforma em tabelas sem loja e para sistema/resolvedor', async () => {
    const { rows } = await poolApp.query<{ tablename: string; roles: string[] }>(`
      select tablename, roles::text[] as roles from pg_policies
      where schemaname = 'public' and (qual = 'true' or with_check = 'true')`);
    expect(rows.filter((p) => p.roles.includes('app'))).toEqual([]);
    const plataformaEmLoja = rows.filter(
      (p) =>
        p.roles.includes('plataforma') &&
        ![
          'tenants',
          'usuarios_equipe',
          'usuarios_lojista',
          'auditoria_plataforma',
          'credenciais_lojista',
          'credenciais_equipe',
          'codigos_recuperacao_equipe',
          'links_acesso_equipe',
        ].includes(p.tablename),
    );
    expect(plataformaEmLoja).toEqual([]);
  });

  it('no link de acesso da equipe, a plataforma só altera o uso e a revogação', async () => {
    const { rows } = await poolApp.query<{ coluna: string }>(`
      select attname as coluna from pg_attribute
      where attrelid = 'public.links_acesso_equipe'::regclass and attnum > 0 and not attisdropped
        and has_column_privilege('plataforma', attrelid, attname, 'UPDATE')
      order by attname`);
    expect(rows.map((r) => r.coluna)).toEqual(['revogado_em', 'usado_em']);
  });

  it('privilégios de cada papel batem com a matriz esperada', async () => {
    const { rows: tabelas } = await poolApp.query<{ relname: string }>(`
      select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relispartition`);
    const obtida: Record<string, Record<string, string[]>> = {};
    for (const { relname } of tabelas) {
      if (TABELAS_DE_CONTROLE.includes(relname)) continue;
      obtida[relname] = {};
      expect(
        MATRIZ[relname],
        `tabela ${relname} sem entrada na matriz de privilégios`,
      ).toBeDefined();
      for (const papel of PAPEIS_APLICACAO) {
        const { rows } = await poolApp.query<{ p: string; tem: boolean }>(
          `select p, has_table_privilege($1, format('public.%I', $2::text), p) as tem
           from unnest($3::text[]) p`,
          [papel, relname, PRIVILEGIOS],
        );
        const lista = rows.filter((r) => r.tem).map((r) => r.p);
        if (lista.length > 0) (obtida[relname] ??= {})[papel] = lista;
      }
    }
    expect(obtida).toEqual(MATRIZ);
  });

  it('privilégios de coluna: sistema só altera publicado_em; resolvedor só lê o necessário', async () => {
    const { rows } = await poolApp.query<{ coluna: string; pode: boolean }>(`
      select attname as coluna, has_column_privilege('sistema', 'public.outbox_eventos', attname, 'UPDATE') as pode
      from pg_attribute where attrelid = 'public.outbox_eventos'::regclass and attnum > 0 and not attisdropped`);
    expect(rows.filter((r) => r.pode).map((r) => r.coluna)).toEqual(['publicado_em']);

    const { rows: resolvedor } = await poolApp.query<{ coluna: string }>(`
      select attname as coluna from pg_attribute
      where attrelid = 'public.usuarios_lojista'::regclass and attnum > 0 and not attisdropped
        and has_column_privilege('resolvedor_acesso', 'public.usuarios_lojista', attname, 'SELECT')
      order by attname`);
    expect(resolvedor.map((r) => r.coluna)).toEqual(['email', 'id', 'nome']);

    const { rows: senha } = await poolApp.query<{ acesso: string }>(`
      select c.relname || ':' || p.privilegio || ':' || string_agg(a.attname, ',' order by a.attname) as acesso
      from pg_class c
      join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
      cross join unnest(array['SELECT', 'INSERT', 'UPDATE']) p(privilegio)
      where c.oid in ('public.credenciais_lojista'::regclass, 'public.redefinicoes_senha'::regclass,
                      'public.outbox_eventos'::regclass)
        and has_column_privilege('resolvedor_acesso', c.oid, a.attnum, p.privilegio)
      group by c.relname, p.privilegio order by 1`);
    expect(senha.map((r) => r.acesso)).toEqual([
      'credenciais_lojista:INSERT:hash_senha,usuario_id',
      'credenciais_lojista:SELECT:hash_senha,updated_at,usuario_id',
      'credenciais_lojista:UPDATE:hash_senha',
      'outbox_eventos:INSERT:agregado_id,chave_idempotencia,dados,tenant_id,tipo',
      'redefinicoes_senha:INSERT:expira_em,id,token_hash,usuario_id',
      'redefinicoes_senha:SELECT:criado_em,expira_em,id,revogado_em,token_hash,usado_em,usuario_id',
      'redefinicoes_senha:UPDATE:revogado_em,usado_em',
    ]);
    // No outbox, a política só deixa passar os dois eventos de senha.
    const { rows: politicas } = await poolApp.query<{ cmd: string; with_check: string }>(
      `select cmd, with_check from pg_policies
       where tablename = 'outbox_eventos' and 'resolvedor_acesso' = any(roles)`,
    );
    expect(politicas).toHaveLength(1);
    expect(politicas[0]!.cmd).toBe('INSERT');
    expect(politicas[0]!.with_check.match(/'[^']+'/g)).toEqual([
      "'senha.redefinicao_solicitada'",
      "'senha.alterada'",
    ]);
  });

  it('privilégios de coluna: o varredor só lê ids, status e prazos de pedidos e pagamentos', async () => {
    const esperado: Record<string, string[]> = {
      // Nunca as credenciais, nem cifradas.
      // Etiqueta (fatia 8d): nunca documento, chave da NF-e ou volumes.
      envios: [
        'cancelamento_solicitado_em',
        'estado',
        'id',
        'rastreado_em',
        'solicitado_em',
        'tenant_id',
      ],
      integracoes_loja: ['credencial_expira_em', 'erro_codigo', 'id', 'tenant_id'],
      pedidos: ['encerrado_em', 'expira_em', 'id', 'status', 'tenant_id'],
      pagamentos: [
        'created_at',
        'estorno_estado',
        'estorno_solicitado_em',
        'id',
        'id_externo',
        'pedido_id',
        'provedor',
        'status',
        'tenant_id',
      ],
    };
    const { rows } = await poolApp.query<{ tabela: string; coluna: string; privilegio: string }>(`
      select c.relname as tabela, a.attname as coluna, p.privilegio
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
      cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'REFERENCES']) p(privilegio)
      where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relispartition
        and has_column_privilege('varredor_pedidos', c.oid, a.attnum, p.privilegio)
      order by c.relname, a.attname`);
    expect(rows.filter((r) => r.privilegio !== 'SELECT')).toEqual([]);
    const obtido: Record<string, string[]> = {};
    for (const r of rows) (obtido[r.tabela] ??= []).push(r.coluna);
    expect(obtido).toEqual(esperado);
  });

  it('privilégios de coluna: nos pedidos, o app só altera status e marcas de encerramento', async () => {
    const esperado: Record<string, string[]> = {
      pedidos_numeracao: ['ultimo_numero'],
      pedidos: ['encerrado_em', 'pago_em', 'status'],
      reservas_estoque: ['encerrada_em', 'status'],
      pagamentos: [
        'contestacao',
        'contestacao_em',
        'contestacao_encerrada_em',
        'divergencia',
        'divergente_em',
        'estornado_fora_em',
        'estorno_erro_codigo',
        'estorno_estado',
        'estorno_solicitado_em',
        'expira_em',
        'id_externo',
        'pix_copia_cola',
        'status',
        'url_pagamento',
        'valor_recebido_centavos',
      ],
      pedido_itens: [],
      webhooks_recebidos: [],
      cobrancas_falsas: ['pago_em', 'status'],
      integracoes_loja: [
        'ambiente',
        'ativa',
        'credenciais_cifradas',
        'credencial_dica',
        'credencial_expira_em',
        'erro_codigo',
        'metodos',
        'status_conexao',
        'testada_em',
      ],
      frete_loja: [
        'contingencia_centavos',
        'contingencia_prazo_dias',
        'endereco',
        'inscricao_estadual',
        'postagem_dias',
        'remetente_documento',
        'remetente_email',
        'remetente_nome',
        'remetente_telefone',
      ],
      // Serviço, volumes e documento não mudam depois de criados (a troca cria um envio novo).
      envios: [
        'cancelamento_solicitado_em',
        'entregue_em',
        'erro_codigo',
        'estado',
        'postado_em',
        'rastreado_em',
        'solicitado_em',
      ],
      envio_etiquetas: ['estado', 'id_externo', 'protocolo', 'rastreio'],
      emails_pedido: [
        'entrega',
        'entrega_em',
        'enviado_em',
        'erro_codigo',
        'estado',
        'id_externo',
        'provedor',
      ],
      contato_loja: ['email'],
    };
    for (const [tabela, colunas] of Object.entries(esperado)) {
      const { rows } = await poolApp.query<{ coluna: string }>(
        `select attname as coluna from pg_attribute
         where attrelid = $1::regclass and attnum > 0 and not attisdropped
           and has_column_privilege('app', $1::regclass, attname, 'UPDATE')
         order by attname`,
        [`public.${tabela}`],
      );
      expect(
        rows.map((r) => r.coluna),
        tabela,
      ).toEqual(colunas);
    }
  });

  it('nenhuma partição concede privilégio aos papéis da aplicação (acesso só pela tabela mãe)', async () => {
    const { rows } = await poolApp.query<{ particao: string; papel: string }>(`
      select c.relname as particao, r.papel
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      cross join unnest(array['app', 'plataforma', 'sistema', 'resolvedor_acesso', 'varredor_pedidos']) r(papel)
      where n.nspname = 'public' and c.relispartition
        and (has_table_privilege(r.papel, c.oid, 'SELECT') or has_table_privilege(r.papel, c.oid, 'INSERT')
          or has_table_privilege(r.papel, c.oid, 'UPDATE') or has_table_privilege(r.papel, c.oid, 'DELETE'))`);
    expect(rows).toEqual([]);
  });

  it('papéis sem superusuário, BYPASSRLS, criação de papéis ou bancos, nem CREATE no schema', async () => {
    const { rows } = await poolApp.query(
      `select rolname, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb,
              has_schema_privilege(rolname, 'public', 'CREATE') as cria_no_schema
       from pg_roles where rolname = any($1) order by rolname`,
      [[...PAPEIS_APLICACAO]],
    );
    expect(rows).toHaveLength(PAPEIS_APLICACAO.length);
    for (const papel of rows) {
      expect(papel).toMatchObject({
        rolsuper: false,
        rolbypassrls: false,
        rolcreaterole: false,
        rolcreatedb: false,
        cria_no_schema: false,
      });
    }
  });

  it('app, plataforma e sistema não são membros de nenhum papel nem têm membros', async () => {
    const { rows } = await poolApp.query(`
      select m.roleid::regrole::text as papel, m.member::regrole::text as membro
      from pg_auth_members m
      where m.roleid::regrole::text in ('app', 'plataforma', 'sistema', 'login_lojista')
         or m.member::regrole::text in ('app', 'plataforma', 'sistema', 'login_lojista')`);
    expect(rows).toEqual([]);
  });

  it('nenhum papel da aplicação é dono de tabela', async () => {
    const { rows } = await poolApp.query(`
      select tablename, tableowner from pg_tables
      where schemaname = 'public' and tableowner in ('app', 'plataforma', 'sistema', 'login_lojista')`);
    expect(rows).toEqual([]);
  });

  it('funções do public não são executáveis por PUBLIC; as de acesso, só pelo app e as de credencial, só pelo login_lojista', async () => {
    const { rows } = await poolApp.query<{ funcao: string; papel: string; pode: boolean }>(`
      select p.proname as funcao, r.papel, has_function_privilege(r.papel, p.oid, 'EXECUTE') as pode
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      cross join unnest(array['app', 'plataforma', 'sistema', 'login_lojista']) r(papel)
      where n.nspname = 'public'
      union all
      select p.proname, 'PUBLIC', coalesce(aclcontains(p.proacl, makeaclitem(0, p.proowner, 'EXECUTE', false)), true)
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public'`);
    const executaveis = rows
      .filter((r) => r.pode)
      .map((r) => `${r.funcao}:${r.papel}`)
      .sort();
    expect(executaveis).toEqual([
      'cobrancas_a_reconsultar:app',
      'convite_para_envio:sistema',
      'credencial_lojista_para_login:login_lojista',
      'definir_senha_por_convite:login_lojista',
      'envios_a_rastrear:app',
      'envios_a_reconsultar:app',
      'estornos_a_reconsultar:app',
      'f_unaccent:app',
      'integracoes_a_renovar:app',
      'loja_por_subdominio:app',
      'lojas_a_conciliar:app',
      'lojas_do_usuario:app',
      'lojista_por_email:app',
      'lojista_por_id:login_lojista',
      'membro_para_aviso:sistema',
      'painel_lojas_do_usuario:login_lojista',
      'pedidos_a_expirar:app',
      'pessoas_da_loja:app',
      'redefinicao_para_envio:sistema',
      'redefinir_senha_por_link:login_lojista',
      'registrar_auth_lojista:login_lojista',
      'registrar_negacao_lojista:app',
      'senha_alterada_para_envio:sistema',
      'solicitar_redefinicao_senha:login_lojista',
      'trocar_senha_lojista:login_lojista',
    ]);
  });
});

describe('isolamento: dados entre as lojas A e B (papel app)', () => {
  it('sem loja definida, nada aparece', async () => {
    const contagens = await naLoja(poolApp, null, async (c) => {
      const tabelas = [
        'tenants',
        'membros_loja',
        'auditoria_loja',
        'outbox_eventos',
        ...TABELAS_CATALOGO,
      ];
      const contagens: number[] = [];
      for (const t of tabelas) {
        contagens.push(
          (await c.query<{ n: number }>(`select count(*)::int as n from ${t}`)).rows[0]!.n,
        );
      }
      return contagens;
    });
    expect(contagens).toEqual(new Array(4 + TABELAS_CATALOGO.length).fill(0));
  });

  it('com a loja A, só a loja A aparece', async () => {
    const lojas = await naLoja(
      poolApp,
      A,
      async (c) => (await c.query<{ id: string }>('select id from tenants')).rows,
    );
    expect(lojas).toEqual([{ id: A }]);
    const membros = await naLoja(
      poolApp,
      A,
      async (c) =>
        (await c.query<{ tenant_id: string }>('select distinct tenant_id from membros_loja')).rows,
    );
    expect(membros).toEqual([{ tenant_id: A }]);
  });

  it('com a loja A, ler, alterar e apagar linhas da B afeta zero linhas', async () => {
    const resultado = await naLoja(poolApp, A, async (c) => ({
      lidas: (await c.query('select * from membros_loja where tenant_id = $1', [B])).rowCount,
      alteradas: (
        await c.query("update membros_loja set papel = 'gerente' where tenant_id = $1", [B])
      ).rowCount,
      apagadas: (await c.query('delete from membros_loja where tenant_id = $1', [B])).rowCount,
      auditoria: (await c.query('select * from auditoria_loja where tenant_id = $1', [B])).rowCount,
      outbox: (await c.query('select * from outbox_eventos where tenant_id = $1', [B])).rowCount,
    }));
    expect(resultado).toEqual({ lidas: 0, alteradas: 0, apagadas: 0, auditoria: 0, outbox: 0 });
  });

  it('com a loja A, gravar com tenant_id da B é rejeitado', async () => {
    const usuarioA = SEMENTE.lojistas.operadorAurora.id;
    expect(
      await codigoDoErro(
        naLoja(poolApp, A, (c) =>
          c.query(
            "insert into membros_loja (tenant_id, usuario_id, papel) values ($1, $2, 'dono')",
            [B, usuarioA],
          ),
        ),
      ),
    ).toBe(SEM_PERMISSAO);
    expect(
      await codigoDoErro(
        naLoja(poolApp, A, (c) =>
          c.query(
            "insert into auditoria_loja (tenant_id, ator_tipo, acao) values ($1, 'sistema', 'x')",
            [B],
          ),
        ),
      ),
    ).toBe(SEM_PERMISSAO);
    expect(
      await codigoDoErro(
        naLoja(poolApp, A, (c) =>
          c.query(
            `insert into outbox_eventos (tenant_id, tipo, agregado_id, dados, chave_idempotencia)
             values ($1, 'x', $1, '{}', 'teste-cruzado')`,
            [B],
          ),
        ),
      ),
    ).toBe(SEM_PERMISSAO);
  });

  it('com a loja A, mover uma linha da A para a B é rejeitado (WITH CHECK)', async () => {
    expect(
      await codigoDoErro(
        naLoja(poolApp, A, (c) => c.query('update membros_loja set tenant_id = $1', [B])),
      ),
    ).toBe(SEM_PERMISSAO);
  });

  it('app não altera nem apaga auditoria, nem lê tabelas globais', async () => {
    for (const sql of [
      "update auditoria_loja set acao = 'x'",
      'delete from auditoria_loja',
      'select * from usuarios_equipe',
      'select * from usuarios_lojista',
      'select * from auditoria_plataforma',
      'select * from auditoria_loja_padrao',
    ]) {
      expect(await codigoDoErro(naLoja(poolApp, A, (c) => c.query(sql))), sql).toBe(SEM_PERMISSAO);
    }
  });

  it('identificador de loja inválido é recusado antes do banco, e o banco também recusa', async () => {
    await expect(
      executarTransacao(poolApp, 'nao-e-uuid', () => Promise.resolve()),
    ).rejects.toBeInstanceOf(TenantInvalidoError);
    expect(
      await codigoDoErro(naLoja(poolApp, 'nao-e-uuid', (c) => c.query('select * from tenants'))),
    ).toBe('22P02');
  });

  it('a função lojas_do_usuario devolve só os vínculos do usuário pedido', async () => {
    const { rows } = await poolApp.query(
      'select tenant_id, papel, status from lojas_do_usuario($1)',
      [SEMENTE.lojistas.donoAurora.id],
    );
    expect(rows).toEqual([{ tenant_id: A, papel: 'dono', status: 'ativa' }]);
  });

  it('loja_por_subdominio devolve só id e status, e nada para subdomínio desconhecido', async () => {
    const { rows, fields } = await poolApp.query('select * from loja_por_subdominio($1)', [
      SEMENTE.lojas.brisa.subdominio,
    ]);
    expect(fields.map((f) => f.name)).toEqual(['tenant_id', 'status']);
    expect(rows).toEqual([{ tenant_id: B, status: 'ativa' }]);
    expect(
      (await poolApp.query('select * from loja_por_subdominio($1)', ['nao-existe'])).rows,
    ).toEqual([]);
  });

  it('registrar_negacao_lojista grava só a negação, com motivo fixo, e o app continua sem ler a tabela', async () => {
    const requestId = `banco-${randomUUID()}`;
    await poolApp.query(
      "select registrar_negacao_lojista($1, 'sem_vinculo', 'GET /x', $2, $3, null)",
      [SEMENTE.lojistas.donoAurora.id, B, requestId],
    );
    const { rows } = await naLoja(poolPlataforma, null, (c) =>
      c.query('select ator_tipo, acao, dados from auditoria_plataforma where request_id = $1', [
        requestId,
      ]),
    );
    expect(rows).toEqual([
      {
        ator_tipo: 'lojista',
        acao: 'acesso.negado',
        dados: { motivo: 'sem_vinculo', loja_pedida: B },
      },
    ]);

    for (const motivo of ['qualquer', null]) {
      expect(
        await codigoDoErro(
          poolApp.query("select registrar_negacao_lojista($1, $2, 'GET /x', $3, null, null)", [
            SEMENTE.lojistas.donoAurora.id,
            motivo,
            B,
          ]),
        ),
        String(motivo),
      ).toBe('22023');
    }
    expect(await codigoDoErro(poolApp.query('select * from auditoria_plataforma'))).toBe(
      SEM_PERMISSAO,
    );
  });
});

describe('isolamento: catálogo entre as lojas A e B (papel app)', () => {
  /** Cria na loja indicada um produto com uma variação, saldo e uma movimentação. */
  async function criarProduto(loja: string) {
    return naLoja(poolApp, loja, async (c) => {
      const sufixo = randomUUID().slice(0, 8);
      const produto = (
        await c.query<{ id: string }>(
          "insert into produtos (tenant_id, nome, slug) values ($1, 'Calça Teste', $2) returning id",
          [loja, `calca-${sufixo}`],
        )
      ).rows[0]!.id;
      const variacao = (
        await c.query<{ id: string }>(
          "insert into variacoes (tenant_id, produto_id, sku, assinatura) values ($1, $2, $3, '') returning id",
          [loja, produto, `SKU-${sufixo}`],
        )
      ).rows[0]!.id;
      await c.query(
        'insert into estoque_saldos (tenant_id, variacao_id, disponivel) values ($1, $2, 5)',
        [loja, variacao],
      );
      await c.query(
        `insert into estoque_movimentacoes (tenant_id, variacao_id, tipo, quantidade, saldo_apos, origem, ator_tipo)
         values ($1, $2, 'entrada', 5, 5, 'cadastro', 'sistema')`,
        [loja, variacao],
      );
      const categoria = (
        await c.query<{ id: string }>(
          "insert into categorias (tenant_id, nome, slug) values ($1, 'Teste', $2) returning id",
          [loja, `teste-${sufixo}`],
        )
      ).rows[0]!.id;
      return { produto, variacao, categoria };
    });
  }

  it('com a loja A, ler, alterar e apagar o catálogo da B afeta zero linhas', async () => {
    const b = await criarProduto(B);
    const resultado = await naLoja(poolApp, A, async (c) => ({
      lidas: (await c.query('select * from produtos where id = $1', [b.produto])).rowCount,
      alteradas: (await c.query("update variacoes set sku = 'X' where id = $1", [b.variacao]))
        .rowCount,
      saldo: (
        await c.query('update estoque_saldos set disponivel = 0 where variacao_id = $1', [
          b.variacao,
        ])
      ).rowCount,
      movimentacoes: (
        await c.query('select * from estoque_movimentacoes where variacao_id = $1', [b.variacao])
      ).rowCount,
      apagadas: (await c.query('delete from categorias where id = $1', [b.categoria])).rowCount,
    }));
    expect(resultado).toEqual({ lidas: 0, alteradas: 0, saldo: 0, movimentacoes: 0, apagadas: 0 });
  });

  it('com a loja A, ligar algo a um id da B é recusado pela FK composta (não só pelo RLS)', async () => {
    const a = await criarProduto(A);
    const b = await criarProduto(B);
    const FK = '23503';
    for (const [sql, params] of [
      [
        'insert into produto_categorias (tenant_id, produto_id, categoria_id) values ($1, $2, $3)',
        [A, a.produto, b.categoria],
      ],
      [
        "insert into variacoes (tenant_id, produto_id, sku, assinatura) values ($1, $2, 'CRUZADO', 'x')",
        [A, b.produto],
      ],
      ['insert into estoque_saldos (tenant_id, variacao_id) values ($1, $2)', [A, b.variacao]],
      [
        "insert into categorias (tenant_id, nome, slug, categoria_pai_id) values ($1, 'Filha', 'filha-cruzada', $2)",
        [A, b.categoria],
      ],
    ] as const) {
      expect(await codigoDoErro(naLoja(poolApp, A, (c) => c.query(sql, [...params]))), sql).toBe(
        FK,
      );
    }
  });

  it('movimentações são imutáveis e produtos, variações e imagens não são apagados fisicamente', async () => {
    const a = await criarProduto(A);
    for (const sql of [
      'update estoque_movimentacoes set quantidade = 99',
      'delete from estoque_movimentacoes',
      'truncate estoque_movimentacoes',
      'select * from estoque_movimentacoes_padrao',
      `delete from variacoes where id = '${a.variacao}'`,
      `delete from produtos where id = '${a.produto}'`,
      'delete from imagens_produto',
      'delete from estoque_saldos',
    ]) {
      expect(await codigoDoErro(naLoja(poolApp, A, (c) => c.query(sql))), sql).toBe(SEM_PERMISSAO);
    }
  });

  it('o saldo nunca fica negativo, nem por UPDATE direto', async () => {
    const a = await criarProduto(A);
    expect(
      await codigoDoErro(
        naLoja(poolApp, A, (c) =>
          c.query('update estoque_saldos set disponivel = disponivel - 6 where variacao_id = $1', [
            a.variacao,
          ]),
        ),
      ),
    ).toBe('23514');
  });

  it('busca sem acento usa a coluna normalizada', async () => {
    const a = await criarProduto(A);
    const achados = await naLoja(
      poolApp,
      A,
      async (c) =>
        (
          await c.query<{ id: string }>(
            "select id from produtos where busca_texto like '%' || lower(f_unaccent($1)) || '%' and id = $2",
            ['CALCA', a.produto],
          )
        ).rows,
    );
    expect(achados).toEqual([{ id: a.produto }]);
  });
});

describe('isolamento: aparência entre as lojas A e B (papel app)', () => {
  async function imagemDaLoja(tenantId: string): Promise<string> {
    return naLoja(poolApp, tenantId, async (c) => {
      const { rows } = await c.query<{ id: string }>(
        `insert into imagens_loja (tenant_id, tipo_original, tamanho_bytes)
         values ($1, 'image/png', 10) returning id`,
        [tenantId],
      );
      return rows[0]!.id;
    });
  }

  it('com a loja A, ler e alterar tema e imagens da B afeta zero linhas', async () => {
    const imagemB = await imagemDaLoja(B);
    const resultado = await naLoja(poolApp, A, async (c) => ({
      temaLido: (await c.query('select 1 from temas_loja where tenant_id = $1', [B])).rowCount,
      temaAlterado: (
        await c.query('update temas_loja set revisao = revisao + 1 where tenant_id = $1', [B])
      ).rowCount,
      versoesLidas: (await c.query('select 1 from temas_loja_versoes where tenant_id = $1', [B]))
        .rowCount,
      imagemLida: (await c.query('select 1 from imagens_loja where id = $1', [imagemB])).rowCount,
      imagemAlterada: (
        await c.query('update imagens_loja set excluido_em = now() where id = $1', [imagemB])
      ).rowCount,
    }));
    expect(resultado).toEqual({
      temaLido: 0,
      temaAlterado: 0,
      versoesLidas: 0,
      imagemLida: 0,
      imagemAlterada: 0,
    });
  });

  it('com a loja A, gravar com tenant_id da B ou mover linha para a B é rejeitado', async () => {
    await imagemDaLoja(A);
    for (const sql of [
      `insert into temas_loja (tenant_id, rascunho) values ('${B}', '{}')`,
      `insert into temas_loja_versoes (tenant_id, versao, tema) values ('${B}', 9999, '{}')`,
      `insert into imagens_loja (tenant_id, tipo_original, tamanho_bytes) values ('${B}', 'image/png', 10)`,
      `update temas_loja set tenant_id = '${B}'`,
      `update imagens_loja set tenant_id = '${B}'`,
    ]) {
      expect(await codigoDoErro(naLoja(poolApp, A, (c) => c.query(sql))), sql).toBe(SEM_PERMISSAO);
    }
  });

  it('histórico imutável e sem DELETE no tema e nas imagens', async () => {
    for (const sql of [
      "update temas_loja_versoes set tema = '{}'",
      'delete from temas_loja_versoes',
      'delete from temas_loja',
      'delete from imagens_loja',
    ]) {
      expect(await codigoDoErro(naLoja(poolApp, A, (c) => c.query(sql))), sql).toBe(SEM_PERMISSAO);
    }
  });
});

describe('isolamento: provedor de pagamento falso entre as lojas A e B (papel app)', () => {
  async function cobrancaDaLoja(tenantId: string): Promise<string> {
    return naLoja(poolApp, tenantId, async (c) => {
      const { rows } = await c.query<{ id: string }>(
        `insert into cobrancas_falsas (tenant_id, id_externo, chave_idempotencia, valor_centavos, pix_copia_cola)
         values ($1, $2, $3, 100, 'TESTE') returning id`,
        [tenantId, `falso_${randomUUID()}`, randomUUID()],
      );
      return rows[0]!.id;
    });
  }

  it('com a loja A, ler e alterar a cobrança da B afeta zero linhas', async () => {
    const cobrancaB = await cobrancaDaLoja(B);
    const resultado = await naLoja(poolApp, A, async (c) => ({
      lida: (await c.query('select 1 from cobrancas_falsas where id = $1', [cobrancaB])).rowCount,
      alterada: (
        await c.query(
          "update cobrancas_falsas set status = 'pago', pago_em = now() where id = $1",
          [cobrancaB],
        )
      ).rowCount,
    }));
    expect(resultado).toEqual({ lida: 0, alterada: 0 });
  });

  it('com a loja A, gravar com tenant_id da B, mudar o valor ou apagar é rejeitado', async () => {
    await cobrancaDaLoja(A);
    for (const sql of [
      `insert into cobrancas_falsas (tenant_id, id_externo, chave_idempotencia, valor_centavos, pix_copia_cola)
       values ('${B}', 'falso_x', '${randomUUID()}', 100, 'TESTE')`,
      `update cobrancas_falsas set tenant_id = '${B}'`,
      'update cobrancas_falsas set valor_centavos = 1',
      'delete from cobrancas_falsas',
    ]) {
      expect(await codigoDoErro(naLoja(poolApp, A, (c) => c.query(sql))), sql).toBe(SEM_PERMISSAO);
    }
  });
});

describe('isolamento: integrações por loja entre as lojas A e B (papel app)', () => {
  async function integracaoDaLoja(tenantId: string): Promise<string> {
    return naLoja(poolApp, tenantId, async (c) => {
      // Um provedor por loja e categoria: reaproveita a linha se a semente ou outro teste gravou.
      const { rows } = await c.query<{ id: string }>(
        `insert into integracoes_loja (tenant_id, categoria, provedor, ambiente)
         values ($1, 'pagamento', 'falso', 'sandbox')
         on conflict (tenant_id, categoria, provedor) do update set ambiente = excluded.ambiente
         returning id`,
        [tenantId],
      );
      return rows[0]!.id;
    });
  }

  it('com a loja A, ler e alterar a integração da B afeta zero linhas', async () => {
    const integracaoB = await integracaoDaLoja(B);
    const resultado = await naLoja(poolApp, A, async (c) => ({
      lida: (await c.query('select 1 from integracoes_loja where id = $1', [integracaoB])).rowCount,
      alterada: (
        await c.query("update integracoes_loja set credencial_dica = 'x' where id = $1", [
          integracaoB,
        ])
      ).rowCount,
    }));
    expect(resultado).toEqual({ lida: 0, alterada: 0 });
  });

  it('com a loja A, gravar com tenant_id da B, trocar o provedor ou apagar é rejeitado', async () => {
    await integracaoDaLoja(A);
    for (const sql of [
      `insert into integracoes_loja (tenant_id, categoria, provedor, ambiente)
       values ('${B}', 'pagamento', 'falso', 'sandbox')`,
      `update integracoes_loja set tenant_id = '${B}'`,
      "update integracoes_loja set provedor = 'falso'",
      'delete from integracoes_loja',
    ]) {
      expect(await codigoDoErro(naLoja(poolApp, A, (c) => c.query(sql))), sql).toBe(SEM_PERMISSAO);
    }
  });
});

describe('isolamento: dados de envio da loja', () => {
  const INSERIR = `insert into frete_loja (tenant_id, remetente_nome, remetente_documento,
      remetente_telefone, remetente_email, endereco)
    values ($1, 'Remetente', '11222333000181', '11987654321', 'r@teste.local', '{}')
    on conflict (tenant_id) do update set remetente_nome = excluded.remetente_nome`;

  it('com a loja A, ler e alterar os dados da B afeta zero linhas; gravar na B é rejeitado', async () => {
    await naLoja(poolApp, B, (c) => c.query(INSERIR, [B]));
    const resultado = await naLoja(poolApp, A, async (c) => ({
      lida: (await c.query('select 1 from frete_loja where tenant_id = $1', [B])).rowCount,
      alterada: (
        await c.query("update frete_loja set remetente_nome = 'x' where tenant_id = $1", [B])
      ).rowCount,
    }));
    expect(resultado).toEqual({ lida: 0, alterada: 0 });
    expect(await codigoDoErro(naLoja(poolApp, A, (c) => c.query(INSERIR, [B])))).toBe(
      SEM_PERMISSAO,
    );
    for (const sql of [`update frete_loja set tenant_id = '${B}'`, 'delete from frete_loja']) {
      expect(await codigoDoErro(naLoja(poolApp, A, (c) => c.query(sql))), sql).toBe(SEM_PERMISSAO);
    }
  });

  it('contingência é valor e prazo, ou nada; postagem de 0 a 30 dias; o provedor tem que ser da categoria', async () => {
    await naLoja(poolApp, A, (c) => c.query(INSERIR, [A]));
    const VIOLA_CHECK = '23514';
    for (const sql of [
      'update frete_loja set contingencia_centavos = 100',
      'update frete_loja set contingencia_centavos = -1, contingencia_prazo_dias = 1',
      'update frete_loja set postagem_dias = 31',
      'update frete_loja set postagem_dias = -1',
      `insert into integracoes_loja (tenant_id, categoria, provedor, ambiente)
       values ('${A}', 'frete', 'asaas', 'sandbox')`,
      `insert into integracoes_loja (tenant_id, categoria, provedor, ambiente)
       values ('${A}', 'pagamento', 'melhor_envio', 'sandbox')`,
    ]) {
      expect(await codigoDoErro(naLoja(poolApp, A, (c) => c.query(sql))), sql).toBe(VIOLA_CHECK);
    }
  });
});

describe('isolamento: contato da loja', () => {
  const INSERIR = `insert into contato_loja (tenant_id, email) values ($1, $2)
    on conflict (tenant_id) do update set email = excluded.email`;

  it('com a loja A, ler e alterar o contato da B afeta zero linhas; gravar na B é rejeitado', async () => {
    await naLoja(poolApp, B, (c) => c.query(INSERIR, [B, 'contato@brisa.exemplo']));
    const resultado = await naLoja(poolApp, A, async (c) => ({
      lida: (await c.query('select 1 from contato_loja where tenant_id = $1', [B])).rowCount,
      alterada: (await c.query("update contato_loja set email = 'x@y.z' where tenant_id = $1", [B]))
        .rowCount,
    }));
    expect(resultado).toEqual({ lida: 0, alterada: 0 });
    expect(await codigoDoErro(naLoja(poolApp, A, (c) => c.query(INSERIR, [B, 'x@y.z'])))).toBe(
      SEM_PERMISSAO,
    );
    for (const sql of [`update contato_loja set tenant_id = '${B}'`, 'delete from contato_loja']) {
      expect(await codigoDoErro(naLoja(poolApp, A, (c) => c.query(sql))), sql).toBe(SEM_PERMISSAO);
    }
  });

  it.each([
    '',
    'sem-arroba',
    '@x.com',
    'a b@x.com',
    'a@x.com\r\nBcc: b@x.com',
    'a'.repeat(255) + '@x',
  ])('o banco recusa o e-mail %j', async (email) => {
    const gravar = naLoja(poolApp, A, (c) => c.query(INSERIR, [A, email]));
    expect(await codigoDoErro(gravar)).toBe('23514');
  });
});

describe('isolamento: etiquetas de envio entre as lojas A e B (papel app)', () => {
  /** Pedido pago mínimo da loja com um envio e uma etiqueta; devolve os ids. */
  async function envioDaLoja(tenantId: string): Promise<{ envio: string; etiqueta: string }> {
    return naLoja(poolApp, tenantId, async (c) => {
      const numero = Math.floor(Math.random() * 1_000_000_000) + 1;
      const { rows: pedido } = await c.query<{ id: string }>(
        `insert into pedidos (tenant_id, numero, status, metodo_pagamento, subtotal_centavos,
           frete_centavos, total_centavos, cliente_email, cliente_nome, cliente_cpf, cliente_telefone,
           endereco_entrega, chave_idempotencia, hash_corpo, carrinho_resumo, expira_em, pago_em)
         values ($1, $2, 'pago', 'pix', 100, 0, 100, 'a@b.c', 'Ana', '52998224725', '11987654321',
           '{}', gen_random_uuid(), repeat('a', 64), repeat('b', 64), now(), now())
         returning id`,
        [tenantId, numero],
      );
      const { rows: envio } = await c.query<{ id: string }>(
        `insert into envios (tenant_id, pedido_id, provedor, servico_id, nome, volumes,
           documento_tipo, solicitado_em)
         values ($1, $2, 'melhor_envio', '1', 'PAC', '[]', 'declaracao', now()) returning id`,
        [tenantId, pedido[0]!.id],
      );
      const { rows: etiqueta } = await c.query<{ id: string }>(
        `insert into envio_etiquetas (tenant_id, envio_id, volume) values ($1, $2, 0) returning id`,
        [tenantId, envio[0]!.id],
      );
      return { envio: envio[0]!.id, etiqueta: etiqueta[0]!.id };
    });
  }

  it('com a loja A, ler e alterar o envio e a etiqueta da B afeta zero linhas', async () => {
    const b = await envioDaLoja(B);
    const resultado = await naLoja(poolApp, A, async (c) => ({
      envio: (await c.query('select 1 from envios where id = $1', [b.envio])).rowCount,
      etiqueta: (await c.query('select 1 from envio_etiquetas where id = $1', [b.etiqueta]))
        .rowCount,
      alterado: (await c.query("update envios set estado = 'falhou' where id = $1", [b.envio]))
        .rowCount,
      alterada: (
        await c.query("update envio_etiquetas set rastreio = 'x' where id = $1", [b.etiqueta])
      ).rowCount,
    }));
    expect(resultado).toEqual({ envio: 0, etiqueta: 0, alterado: 0, alterada: 0 });
  });

  it('com a loja A, gravar na B, trocar loja, pedido ou volume, ou apagar é rejeitado', async () => {
    const a = await envioDaLoja(A);
    const b = await envioDaLoja(B);
    expect(
      await codigoDoErro(
        naLoja(poolApp, A, (c) =>
          c.query('insert into envio_etiquetas (tenant_id, envio_id, volume) values ($1, $2, 1)', [
            B,
            b.envio,
          ]),
        ),
      ),
    ).toBe(SEM_PERMISSAO);
    for (const sql of [
      `update envios set tenant_id = '${B}' where id = '${a.envio}'`,
      `update envios set pedido_id = gen_random_uuid() where id = '${a.envio}'`,
      `update envio_etiquetas set volume = 3 where id = '${a.etiqueta}'`,
      'delete from envios',
      'delete from envio_etiquetas',
    ]) {
      expect(await codigoDoErro(naLoja(poolApp, A, (c) => c.query(sql))), sql).toBe(SEM_PERMISSAO);
    }
  });

  it('um envio vigente por pedido; chave da NF-e coerente com o documento', async () => {
    const a = await envioDaLoja(A);
    const pedido = (
      await naLoja(poolApp, A, (c) =>
        c.query<{ pedido_id: string }>('select pedido_id from envios where id = $1', [a.envio]),
      )
    ).rows[0]!.pedido_id;
    const inserir = (extra: string) =>
      naLoja(poolApp, A, (c) =>
        c.query(
          `insert into envios (tenant_id, pedido_id, provedor, servico_id, nome, volumes,
             documento_tipo, nfe_chave, solicitado_em)
           values ($1, $2, 'melhor_envio', '1', 'PAC', '[]', ${extra}, now())`,
          [A, pedido],
        ),
      );
    expect(await codigoDoErro(inserir("'declaracao', null"))).toBe('23505');
    expect(await codigoDoErro(inserir("'nfe', null"))).toBe('23514');
    expect(await codigoDoErro(inserir(`'declaracao', '${'1'.repeat(44)}'`))).toBe('23514');
  });
});

describe('isolamento: e-mails do pedido entre as lojas A e B (papel app)', () => {
  /** Pedido mínimo da loja com a linha do e-mail; devolve os ids. */
  async function emailDaLoja(tenantId: string): Promise<{ pedido: string; email: string }> {
    return naLoja(poolApp, tenantId, async (c) => {
      const { rows: pedido } = await c.query<{ id: string }>(
        `insert into pedidos (tenant_id, numero, status, metodo_pagamento, subtotal_centavos,
           frete_centavos, total_centavos, cliente_email, cliente_nome, cliente_cpf, cliente_telefone,
           endereco_entrega, chave_idempotencia, hash_corpo, carrinho_resumo, expira_em, pago_em)
         values ($1, $2, 'pago', 'pix', 100, 0, 100, 'a@b.c', 'Ana', '52998224725', '11987654321',
           '{}', gen_random_uuid(), repeat('a', 64), repeat('b', 64), now(), now())
         returning id`,
        [tenantId, Math.floor(Math.random() * 1_000_000_000) + 1],
      );
      const { rows: email } = await c.query<{ id: string }>(
        `insert into emails_pedido (tenant_id, pedido_id, tipo) values ($1, $2, 'pedido_pago')
         returning id`,
        [tenantId, pedido[0]!.id],
      );
      return { pedido: pedido[0]!.id, email: email[0]!.id };
    });
  }

  it('com a loja A, ler e alterar o e-mail da B afeta zero linhas; sem loja, nada aparece', async () => {
    const b = await emailDaLoja(B);
    const lidos = await naLoja(poolApp, A, async (c) => ({
      lido: (await c.query('select 1 from emails_pedido where id = $1', [b.email])).rowCount,
      alterado: (
        await c.query("update emails_pedido set erro_codigo = 'x' where id = $1", [b.email])
      ).rowCount,
      avisado: (
        await c.query(
          "update emails_pedido set entrega = 'devolvido', entrega_em = now() where id = $1",
          [b.email],
        )
      ).rowCount,
    }));
    expect(lidos).toEqual({ lido: 0, alterado: 0, avisado: 0 });
    const semLoja = await naLoja(poolApp, null, (c) => c.query('select 1 from emails_pedido'));
    expect(semLoja.rowCount).toBe(0);
  });

  it('com a loja A, gravar na B, usar o pedido da B, trocar as chaves ou apagar é rejeitado', async () => {
    const a = await emailDaLoja(A);
    const b = await emailDaLoja(B);
    const inserir = (tenant: string, pedido: string) =>
      naLoja(poolApp, A, (c) =>
        c.query(
          "insert into emails_pedido (tenant_id, pedido_id, tipo) values ($1, $2, 'pedido_recebido')",
          [tenant, pedido],
        ),
      );
    expect(await codigoDoErro(inserir(B, b.pedido))).toBe(SEM_PERMISSAO);
    // A FK composta não acha o pedido da B na loja A.
    expect(await codigoDoErro(inserir(A, b.pedido))).toBe('23503');
    for (const sql of [
      `update emails_pedido set tenant_id = '${B}' where id = '${a.email}'`,
      `update emails_pedido set pedido_id = '${b.pedido}' where id = '${a.email}'`,
      `update emails_pedido set tipo = 'pedido_recebido' where id = '${a.email}'`,
      'delete from emails_pedido',
    ]) {
      expect(await codigoDoErro(naLoja(poolApp, A, (c) => c.query(sql))), sql).toBe(SEM_PERMISSAO);
    }
  });

  it('um e-mail por pedido e tipo; estado coerente com a data e o código', async () => {
    const a = await emailDaLoja(A);
    const executar = (sql: string) =>
      codigoDoErro(naLoja(poolApp, A, (c) => c.query(sql, [a.pedido])));
    expect(
      await executar(
        `insert into emails_pedido (tenant_id, pedido_id, tipo) values ('${A}', $1, 'pedido_pago')`,
      ),
    ).toBe('23505');
    for (const valores of [
      "estado = 'enviado'",
      'enviado_em = now()',
      "estado = 'falhou'",
      "estado = 'ignorado'",
      "erro_codigo = 'com espaço'",
      "id_externo = 'a b'",
      "entrega = 'outro', entrega_em = now()",
      "entrega = 'devolvido'",
      'entrega_em = now()',
    ]) {
      expect(
        await executar(`update emails_pedido set ${valores} where pedido_id = $1`),
        valores,
      ).toBe('23514');
    }
  });
});

describe('isolamento: papéis plataforma e sistema', () => {
  it('plataforma sem loja definida não vê membros nem auditoria de nenhuma loja', async () => {
    const resultado = await naLoja(poolPlataforma, null, async (c) => ({
      membros: (await c.query('select * from membros_loja')).rowCount,
      auditoria: (await c.query('select * from auditoria_loja')).rowCount,
      outbox: (await c.query('select * from outbox_eventos')).rowCount,
    }));
    expect(resultado).toEqual({ membros: 0, auditoria: 0, outbox: 0 });
  });

  it('plataforma na loja A só vê a A, mas vê todas as lojas em tenants', async () => {
    const resultado = await naLoja(poolPlataforma, A, async (c) => ({
      membros: (await c.query<{ tenant_id: string }>('select distinct tenant_id from membros_loja'))
        .rows,
      lojas: (await c.query('select id from tenants where id = any($1)', [[A, B]])).rowCount,
    }));
    expect(resultado).toEqual({ membros: [{ tenant_id: A }], lojas: 2 });
  });

  it('acesso assistido: com a loja A, o da B não aparece, não muda e não é gravado; só o fim muda', async () => {
    const inserir = (loja: string | null, tenantId: string) =>
      naLoja(poolPlataforma, loja, (c) =>
        c.query<{ id: string }>(
          `insert into acessos_assistidos (tenant_id, usuario_id, motivo, expira_em)
           values ($1, $2, 'outro', now() + interval '1 hour') returning id`,
          [tenantId, SEMENTE.equipe.suporte.id],
        ),
      );
    const id = (await inserir(B, B)).rows[0]!.id;
    const naA = (sql: string) => naLoja(poolPlataforma, A, (c) => c.query(sql, [id]));
    const ler = 'select 1 from acessos_assistidos where id = $1';
    const encerrar = 'update acessos_assistidos set encerrado_em = now() where id = $1';
    expect((await naA(ler)).rowCount).toBe(0);
    expect((await naA(encerrar)).rowCount).toBe(0);
    expect((await naLoja(poolPlataforma, null, (c) => c.query(ler, [id]))).rowCount).toBe(0);
    expect(await codigoDoErro(inserir(A, B))).toBe(SEM_PERMISSAO);
    // Um aberto por pessoa e loja.
    expect(await codigoDoErro(inserir(B, B))).toBe('23505');

    const naB = (sql: string) => naLoja(poolPlataforma, B, (c) => c.query(sql, [id]));
    for (const sql of [
      `update acessos_assistidos set expira_em = now() + interval '9 hours' where id = $1`,
      'delete from acessos_assistidos where id = $1',
    ]) {
      expect(await codigoDoErro(naB(sql))).toBe(SEM_PERMISSAO);
    }
    expect((await naB(encerrar)).rowCount).toBe(1);
    expect(await codigoDoErro(naLoja(poolApp, B, (c) => c.query(ler, [id])))).toBe(SEM_PERMISSAO);
  });

  it('plataforma não apaga lojas nem altera auditoria', async () => {
    for (const sql of [
      'delete from tenants',
      "update auditoria_plataforma set acao = 'x'",
      'delete from auditoria_plataforma',
    ]) {
      expect(await codigoDoErro(naLoja(poolPlataforma, null, (c) => c.query(sql))), sql).toBe(
        SEM_PERMISSAO,
      );
    }
  });

  it('sistema só lê o destinatário do convite aberto, com a loja e o hash certos', async () => {
    const hash = randomUUID().replaceAll('-', '').repeat(2);
    // Usuário próprio: os da semente já têm senha, e o convite aberto fica para trás.
    const { convite, email } = await naLoja(poolPlataforma, A, async (c) => {
      const email = `convite-${randomUUID()}@isolamento.exemplo`;
      const { rows } = await c.query<{ id: string }>(
        `with u as (insert into usuarios_lojista (nome, email) values ('Dona', $2) returning id)
         insert into convites_lojista (tenant_id, usuario_id, token_hash, expira_em)
         select $1, id, $3, now() + interval '1 hour' from u returning id`,
        [A, email, hash],
      );
      return { convite: rows[0]!.id, email };
    });
    const ler = (loja: string, id: string, h: string) =>
      naLoja(poolSistema, null, async (c) => {
        const sql = 'select email from convite_para_envio($1, $2, $3)';
        return (await c.query<{ email: string }>(sql, [loja, id, h])).rows;
      });
    expect(await ler(A, convite, hash)).toEqual([{ email }]);
    expect(await ler(B, convite, hash)).toEqual([]);
    expect(await ler(A, convite, 'f'.repeat(64))).toEqual([]);
    expect(await ler(A, randomUUID(), hash)).toEqual([]);

    const mudar = (sql: string) => naLoja(poolPlataforma, A, (c) => c.query(sql, [convite]));
    await mudar('update convites_lojista set revogado_em = now() where id = $1');
    expect(await ler(A, convite, hash)).toEqual([]);

    // Direto nas tabelas, nada: só pela função.
    for (const tabela of ['convites_lojista', 'usuarios_lojista', 'credenciais_lojista']) {
      expect(
        await codigoDoErro(naLoja(poolSistema, null, (c) => c.query(`select * from ${tabela}`))),
        tabela,
      ).toBe(SEM_PERMISSAO);
    }
  });

  it('sistema só lê o destinatário dos e-mails de senha com a loja e o hash certos', async () => {
    const { donoAurora } = SEMENTE.lojistas;
    const poolLogin = new pg.Pool({ connectionString: inject('bancoE2E').urlLogin, max: 1 });
    try {
      const hash = randomUUID().replaceAll('-', '').repeat(2);
      const id = randomUUID();
      await poolLogin.query('select solicitar_redefinicao_senha($1, $2, $3, null, null)', [
        donoAurora.email,
        id,
        hash,
      ]);
      const ler = async (loja: string, redefinicao: string, h: string) =>
        (
          await poolSistema.query<{ email: string }>(
            'select email from redefinicao_para_envio($1, $2, $3)',
            [loja, redefinicao, h],
          )
        ).rows;
      expect(await ler(A, id, hash)).toEqual([{ email: donoAurora.email }]);
      expect(await ler(B, id, hash)).toEqual([]);
      expect(await ler(A, id, 'f'.repeat(64))).toEqual([]);
      expect(await ler(A, randomUUID(), hash)).toEqual([]);

      const alterada = async (loja: string) =>
        (
          await poolSistema.query<{ email: string }>(
            'select email from senha_alterada_para_envio($1, $2)',
            [loja, donoAurora.id],
          )
        ).rows;
      expect(await alterada(A)).toEqual([{ email: donoAurora.email }]);
      expect(await alterada(B)).toEqual([]);

      // Direto, nada: nem as tabelas nem a função interna das trocas.
      for (const pool of [poolSistema, poolLogin, poolApp, poolPlataforma]) {
        for (const sql of [
          'select * from redefinicoes_senha',
          "select aplicar_troca_senha(gen_random_uuid(), 'x', 'link', null, null)",
        ]) {
          expect(await codigoDoErro(pool.query(sql)), sql).toBe(SEM_PERMISSAO);
        }
      }
    } finally {
      await poolLogin.end();
    }
  });

  it('sistema só lê o destinatário do aviso com a loja certa e a senha já criada', async () => {
    const { donoAurora } = SEMENTE.lojistas;
    const ler = async (loja: string, usuario: string) =>
      (
        await poolSistema.query<{ email: string; papel: string }>(
          'select email, papel from membro_para_aviso($1, $2)',
          [loja, usuario],
        )
      ).rows;
    expect(await ler(A, donoAurora.id)).toEqual([{ email: donoAurora.email, papel: 'dono' }]);
    expect(await ler(B, donoAurora.id)).toEqual([]);

    const semSenha = await naLoja(poolPlataforma, A, async (c) => {
      const { rows } = await c.query<{ usuario_id: string }>(
        `with u as (insert into usuarios_lojista (nome, email) values ('Dona', $2) returning id)
         insert into membros_loja (tenant_id, usuario_id, papel)
         select $1, id, 'dono' from u returning usuario_id`,
        [A, `aviso-${randomUUID()}@isolamento.exemplo`],
      );
      return rows[0]!.usuario_id;
    });
    const visto = await ler(A, semSenha);
    await naLoja(poolPlataforma, A, (c) =>
      c.query('delete from membros_loja where usuario_id = $1', [semSenha]),
    );
    expect(visto).toEqual([]);
  });

  it('pessoas_da_loja só devolve a loja da transação, e só o app a executa', async () => {
    const consulta = 'select id, nome from pessoas_da_loja()';
    const { donoAurora, operadorAurora, donoBrisa } = SEMENTE.lojistas;
    const ler = async (loja: string | null) =>
      (
        await naLoja(poolApp, loja, (c) => c.query<{ id: string; nome: string }>(consulta))
      ).rows.map((p) => p.id);
    // Uma pessoa nas duas lojas: aparece em cada uma, sem trazer as colegas da outra.
    const comum = randomUUID();
    await poolPlataforma.query(
      `insert into usuarios_lojista (id, nome, email) values ($1, 'Nas Duas', $2)`,
      [comum, `${comum}@isolamento.exemplo`],
    );
    const vinculo = (loja: string, sql: string, valores: string[]) =>
      naLoja(poolPlataforma, loja, (c) => c.query(sql, valores));
    for (const loja of [A, B]) {
      await vinculo(
        loja,
        `insert into membros_loja (tenant_id, usuario_id, papel) values ($1, $2, 'operador')`,
        [loja, comum],
      );
    }
    try {
      const [daA, daB] = [await ler(A), await ler(B)];
      expect(daA).toEqual(expect.arrayContaining([donoAurora.id, operadorAurora.id, comum]));
      expect(daA).not.toContain(donoBrisa.id);
      expect(daB).toEqual(expect.arrayContaining([donoBrisa.id, comum]));
      expect(daB).not.toContain(donoAurora.id);
      expect(await ler(null)).toEqual([]);
    } finally {
      for (const loja of [A, B]) {
        await vinculo(loja, 'delete from membros_loja where usuario_id = $1', [comum]);
      }
    }
    for (const pool of [poolSistema, poolPlataforma]) {
      expect(await codigoDoErro(naLoja(pool, A, (c) => c.query(consulta)))).toBe(SEM_PERMISSAO);
    }
  });

  it('sistema lê o outbox de todas as lojas e só altera publicado_em', async () => {
    await naLoja(poolSistema, null, async (c) => {
      await c.query('select id, tenant_id from outbox_eventos for update skip locked limit 10');
      await c.query('update outbox_eventos set publicado_em = publicado_em where false');
    });
    for (const sql of [
      "update outbox_eventos set tipo = 'x'",
      'delete from outbox_eventos',
      "insert into outbox_eventos (tenant_id, tipo, agregado_id, dados, chave_idempotencia) values (gen_random_uuid(), 'x', gen_random_uuid(), '{}', 'x')",
      'select * from tenants',
      'select * from membros_loja',
    ]) {
      expect(await codigoDoErro(naLoja(poolSistema, null, (c) => c.query(sql))), sql).toBe(
        SEM_PERMISSAO,
      );
    }
  });
});

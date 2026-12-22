import { describe, expect, it } from 'vitest';
import {
  cancelamentoConflitoSchema,
  estornoConflitoSchema,
  listarPedidosConsultaSchema,
  mascararCpf,
  pagamentoPainelSchema,
  pedidoDetalhePainelSchema,
} from './painel.js';

describe('mascararCpf', () => {
  it('mostra só o meio do CPF', () => {
    expect(mascararCpf('12345678909')).toBe('***.456.789-**');
  });

  it('qualquer outro valor vira ***', () => {
    expect(mascararCpf('')).toBe('***');
    expect(mascararCpf('123.456.789-09')).toBe('***');
    expect(mascararCpf('1234567890')).toBe('***');
  });
});

describe('listarPedidosConsultaSchema', () => {
  it('aplica a paginação padrão e converte o número', () => {
    expect(listarPedidosConsultaSchema.parse({ numero: '12' })).toEqual({
      pagina: 1,
      porPagina: 20,
      numero: 12,
    });
  });

  it('aceita período em dias e recusa data inválida ou invertida', () => {
    expect(
      listarPedidosConsultaSchema.safeParse({ de: '2026-12-01', ate: '2026-12-01' }).success,
    ).toBe(true);
    expect(listarPedidosConsultaSchema.safeParse({ de: '2026-12-01T00:00:00Z' }).success).toBe(
      false,
    );
    expect(listarPedidosConsultaSchema.safeParse({ de: '2026-13-01' }).success).toBe(false);
    expect(
      listarPedidosConsultaSchema.safeParse({ de: '2026-12-02', ate: '2026-12-01' }).success,
    ).toBe(false);
  });

  it('recusa status desconhecido, número não positivo e página grande demais', () => {
    expect(listarPedidosConsultaSchema.safeParse({ status: 'enviado' }).success).toBe(false);
    expect(listarPedidosConsultaSchema.safeParse({ numero: '0' }).success).toBe(false);
    expect(listarPedidosConsultaSchema.safeParse({ porPagina: '101' }).success).toBe(false);
  });
});

describe('pedidoDetalhePainelSchema', () => {
  it('não tem campo para o CPF completo, o código Pix ou o id externo', () => {
    const chaves = [
      ...Object.keys(pedidoDetalhePainelSchema.shape),
      ...Object.keys(pedidoDetalhePainelSchema.shape.cliente.shape),
      ...Object.keys(pedidoDetalhePainelSchema.shape.pagamentos.element.shape),
    ];
    expect(chaves).not.toContain('cpf');
    expect(chaves).not.toContain('pixCopiaCola');
    expect(chaves).not.toContain('idExterno');
  });
});

describe('clientePedidoPainelSchema', () => {
  it('só aceita o CPF mascarado', () => {
    const cliente = { nome: 'Ana', email: 'a@b.c', telefone: '11987654321' };
    const schema = pedidoDetalhePainelSchema.shape.cliente;
    expect(schema.safeParse({ ...cliente, cpfMascarado: '***.456.789-**' }).success).toBe(true);
    expect(schema.safeParse({ ...cliente, cpfMascarado: '***' }).success).toBe(true);
    expect(schema.safeParse({ ...cliente, cpfMascarado: '12345678909' }).success).toBe(false);
    expect(schema.safeParse({ ...cliente, cpfMascarado: '123.456.789-09' }).success).toBe(false);
  });

  it('o problema do e-mail é opcional (API antiga) e só aceita os três valores', () => {
    const cliente = { nome: 'Ana', email: 'a@b.c', telefone: '11987654321', cpfMascarado: '***' };
    const schema = pedidoDetalhePainelSchema.shape.cliente;
    expect(schema.parse(cliente).emailProblema).toBeNull();
    for (const emailProblema of ['devolvido', 'reclamado', 'bloqueado', null]) {
      expect(schema.parse({ ...cliente, emailProblema }).emailProblema).toBe(emailProblema);
    }
    expect(schema.safeParse({ ...cliente, emailProblema: 'outro' }).success).toBe(false);
  });
});

describe('cancelamento do pedido pago', () => {
  it('sem o campo (API antiga), não é permitido', () => {
    const { cancelamento } = pedidoDetalhePainelSchema.shape;
    expect(cancelamento.parse(undefined)).toEqual({ permitido: false, motivo: null });
    expect(cancelamento.safeParse({ permitido: false, motivo: 'outro' }).success).toBe(false);
  });

  it('conflito: só os motivos do contrato', () => {
    for (const motivo of [
      'nao_pago',
      'etiqueta_ativa',
      'ja_enviado',
      'contestacao_aberta',
      'pagamento_indisponivel',
    ]) {
      expect(cancelamentoConflitoSchema.safeParse({ mensagem: 'x', motivo }).success).toBe(true);
    }
    expect(cancelamentoConflitoSchema.safeParse({ mensagem: 'x', motivo: 'outro' }).success).toBe(
      false,
    );
  });
});

describe('estorno de divergentes', () => {
  const pagamento = {
    id: '00000000-0000-4000-8000-000000000001',
    status: 'aprovado',
    metodo: 'pix',
    valorCentavos: 7000,
    expiraEm: null,
    atualizadoEm: '2026-12-18T12:00:00.000Z',
    divergencia: 'sem_saldo',
    valorRecebidoCentavos: 7000,
    estorno: null,
    estornavel: true,
    estornadoForaEm: null,
    contestacao: null,
    contestacaoEm: null,
  };

  it('contestação e estorno feito no provedor (fatia 6a)', () => {
    const em = pagamento.atualizadoEm;
    expect(
      pagamentoPainelSchema.safeParse({ ...pagamento, contestacao: 'aberta', contestacaoEm: em })
        .success,
    ).toBe(true);
    expect(
      pagamentoPainelSchema.safeParse({ ...pagamento, status: 'estornado', estornadoForaEm: em })
        .success,
    ).toBe(true);
    expect(pagamentoPainelSchema.safeParse({ ...pagamento, contestacao: 'outra' }).success).toBe(
      false,
    );
    expect(
      pagamentoPainelSchema.safeParse({ ...pagamento, estornadoForaEm: 'ontem' }).success,
    ).toBe(false);
  });

  it('o filtro aDevolver só aceita true ou false', () => {
    expect(listarPedidosConsultaSchema.parse({ aDevolver: 'true' }).aDevolver).toBe(true);
    expect(listarPedidosConsultaSchema.parse({ aDevolver: 'false' }).aDevolver).toBe(false);
    expect(listarPedidosConsultaSchema.parse({}).aDevolver).toBeUndefined();
    expect(listarPedidosConsultaSchema.safeParse({ aDevolver: '1' }).success).toBe(false);
  });

  it('o filtro aEnviar só aceita true ou false', () => {
    expect(listarPedidosConsultaSchema.parse({ aEnviar: 'true' }).aEnviar).toBe(true);
    expect(listarPedidosConsultaSchema.parse({ aEnviar: 'false' }).aEnviar).toBe(false);
    expect(listarPedidosConsultaSchema.parse({}).aEnviar).toBeUndefined();
    expect(listarPedidosConsultaSchema.safeParse({ aEnviar: '1' }).success).toBe(false);
  });

  it('os filtros de conciliação só aceitam true ou false', () => {
    const c = listarPedidosConsultaSchema.parse({
      problemaPagamento: 'true',
      contestacaoAberta: 'false',
    });
    expect(c.problemaPagamento).toBe(true);
    expect(c.contestacaoAberta).toBe(false);
    expect(listarPedidosConsultaSchema.parse({}).problemaPagamento).toBeUndefined();
    expect(listarPedidosConsultaSchema.safeParse({ problemaPagamento: 'sim' }).success).toBe(false);
    expect(listarPedidosConsultaSchema.safeParse({ contestacaoAberta: '1' }).success).toBe(false);
  });

  it('o resumo exige as flags de conciliação', () => {
    const chaves = Object.keys(pedidoDetalhePainelSchema.shape);
    expect(chaves).toContain('contestacaoAberta');
    expect(chaves).toContain('estornadoFora');
    expect(pedidoDetalhePainelSchema.shape.contestacaoAberta.safeParse('true').success).toBe(false);
  });

  it('pagamento divergente com e sem estorno', () => {
    expect(pagamentoPainelSchema.safeParse(pagamento).success).toBe(true);
    const falhou = {
      ...pagamento,
      estorno: {
        estado: 'falhou',
        solicitadoEm: pagamento.atualizadoEm,
        erroCodigo: 'estorno_recusado',
      },
    };
    expect(pagamentoPainelSchema.safeParse(falhou).success).toBe(true);
    expect(pagamentoPainelSchema.safeParse({ ...pagamento, divergencia: 'outro' }).success).toBe(
      false,
    );
  });

  it('valor recebido: inteiro não negativo ou nulo', () => {
    const comRecebido = (valorRecebidoCentavos: unknown) =>
      pagamentoPainelSchema.safeParse({ ...pagamento, valorRecebidoCentavos }).success;
    expect(comRecebido(6500)).toBe(true);
    expect(comRecebido(null)).toBe(true);
    expect(comRecebido(-1)).toBe(false);
    expect(comRecebido(10.5)).toBe(false);
  });

  it('o código do erro é normalizado, nunca texto do provedor', () => {
    const comErro = (erroCodigo: string) =>
      pagamentoPainelSchema.safeParse({
        ...pagamento,
        estorno: { estado: 'falhou', solicitadoEm: pagamento.atualizadoEm, erroCodigo },
      }).success;
    expect(comErro('saldo_insuficiente')).toBe(true);
    expect(comErro('Saldo insuficiente na conta')).toBe(false);
    expect(comErro('a'.repeat(65))).toBe(false);
  });

  it('conflito do estorno: só os dois motivos', () => {
    expect(
      estornoConflitoSchema.safeParse({ mensagem: 'x', motivo: 'nao_estornavel' }).success,
    ).toBe(true);
    expect(
      estornoConflitoSchema.safeParse({ mensagem: 'x', motivo: 'estorno_em_andamento' }).success,
    ).toBe(true);
    expect(estornoConflitoSchema.safeParse({ mensagem: 'x', motivo: 'outro' }).success).toBe(false);
  });
});

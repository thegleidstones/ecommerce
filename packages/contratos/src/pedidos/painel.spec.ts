import { describe, expect, it } from 'vitest';
import { listarPedidosConsultaSchema, mascararCpf, pedidoDetalhePainelSchema } from './painel.js';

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
});

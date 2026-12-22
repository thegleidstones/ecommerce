import { describe, expect, it } from 'vitest';
import { avisoDoEvento } from '../email-aviso.consumidor.js';

describe('avisoDoEvento', () => {
  it.each([
    ['pedido.pago', {}, 'pedido_pago'],
    ['pagamento.divergente', {}, 'pagamento_divergente'],
    ['pagamento.contestado', {}, 'contestacao_aberta'],
    ['pagamento.contestacao_encerrada', {}, 'contestacao_encerrada'],
    ['pagamento.estornado', { origem: 'provedor' }, 'estornado_fora'],
    // O dono pediu o estorno pelo painel: não precisa de aviso.
    ['pagamento.estornado', { origem: 'painel' }, null],
    ['pagamento.estornado', {}, null],
    ['pagamento.estorno_falhou', {}, 'estorno_falhou'],
    ['envio.falhou', {}, 'etiqueta_falhou'],
    ['envio.nao_entregue', {}, 'nao_entregue'],
    ['integracao.reautorizar', {}, 'frete_desconectado'],
    ['envio.postado', {}, null],
    ['pagamento.aprovado', {}, null],
  ])('%s %o: %s', (tipo, dados, esperado) => {
    expect(avisoDoEvento({ tipo, dados })).toBe(esperado);
  });
});

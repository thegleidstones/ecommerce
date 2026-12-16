import {
  CABECALHOS_VITRINE,
  RESUMO_CORPO_VAZIO,
  VALIDADE_ASSINATURA_VITRINE_MS,
} from '@ecommerce/contratos';
import { describe, expect, it } from 'vitest';
import { assinarVitrine, conferirAssinaturaVitrine, resumoCorpo } from '../assinatura-vitrine.js';
import { subdominioDoHost } from '../host.js';

const DOMINIO = 'lojas.exemplo.com.br';

describe('subdominioDoHost', () => {
  it.each([
    ['aurora.lojas.exemplo.com.br', 'aurora'],
    ['AURORA.Lojas.Exemplo.com.br', 'aurora'],
    ['aurora.lojas.exemplo.com.br:8080', 'aurora'],
    ['aurora.lojas.exemplo.com.br.', 'aurora'],
    ['moda-praia.lojas.exemplo.com.br', 'moda-praia'],
  ])('%s → %s', (host, esperado) => {
    expect(subdominioDoHost(host, DOMINIO)).toBe(esperado);
  });

  it.each([
    'lojas.exemplo.com.br',
    'exemplo.com.br',
    'aurora.outro.com.br',
    'aurora.lojas.exemplo.com.br.evil.com',
    'x.aurora.lojas.exemplo.com.br',
    'aurora-lojas.exemplo.com.br',
    'api.lojas.exemplo.com.br',
    'www.lojas.exemplo.com.br',
    'painel.lojas.exemplo.com.br',
    'ab.lojas.exemplo.com.br',
    '-aurora.lojas.exemplo.com.br',
    'a--b.lojas.exemplo.com.br',
    '[::1]:3000',
    '',
  ])('recusa %s', (host) => {
    expect(subdominioDoHost(host, DOMINIO)).toBeNull();
  });
});

describe('assinatura da vitrine', () => {
  const chave = Buffer.alloc(32, 7);
  const agora = 1_797_400_000_000;
  const base = {
    momento: String(agora),
    metodo: 'GET',
    caminho: '/vitrine/loja',
    host: 'aurora.lojas.exemplo.com.br',
    ip: '203.0.113.7',
    corpo: RESUMO_CORPO_VAZIO,
    carrinho: '',
  };

  it('confere o vetor fixo que a loja também testa (apps/loja/src/lib/assinatura.spec.ts)', () => {
    const chaveDev = Buffer.from('ZGVzZW52b2x2aW1lbnRvLWNoYXZlLXZpdHJpbmUtMzI=', 'base64');
    const partes = {
      momento: '1797400000000',
      metodo: 'GET',
      caminho: '/vitrine/produtos?categoria=vestidos&ordem=menor_preco',
      host: 'aurora.lojas.teste',
      ip: '0.0.0.0',
      corpo: RESUMO_CORPO_VAZIO,
      carrinho: '',
    };
    expect(assinarVitrine(chaveDev, partes)).toBe(
      'd3cf6cd96b3bb955631c86e722c836a5b8f83d1198d86f9ab2d3688f51ce6a1b',
    );
  });

  function cabecalhos(partes = base, assinatura = assinarVitrine(chave, partes)) {
    const c: Record<string, string> = {
      [CABECALHOS_VITRINE.host]: partes.host,
      [CABECALHOS_VITRINE.ip]: partes.ip,
      [CABECALHOS_VITRINE.momento]: partes.momento,
      [CABECALHOS_VITRINE.assinatura]: assinatura,
    };
    if (partes.carrinho) c[CABECALHOS_VITRINE.carrinho] = partes.carrinho;
    return c;
  }

  const conferir = (
    c: Record<string, string>,
    caminho = base.caminho,
    metodo = 'GET',
    em = agora,
    corpo?: Buffer,
  ) => conferirAssinaturaVitrine(chave, c, { metodo, caminho, corpo }, em);

  it('aceita a assinatura certa e devolve Host e IP', () => {
    expect(conferir(cabecalhos())).toEqual({ host: base.host, ip: base.ip, carrinho: null });
  });

  it('confere o corpo exato e o token do carrinho', () => {
    const corpo = Buffer.from('{"variacaoId":"x","quantidade":1}');
    const token = 'a'.repeat(43);
    const partes = { ...base, metodo: 'POST', corpo: resumoCorpo(corpo), carrinho: token };
    const c = cabecalhos(partes);
    expect(conferir(c, base.caminho, 'POST', agora, corpo)).toEqual({
      host: base.host,
      ip: base.ip,
      carrinho: token,
    });
    // Corpo trocado, sem corpo, ou outro carrinho: recusado.
    const outroCorpo = Buffer.from('{"variacaoId":"x","quantidade":9}');
    expect(conferir(c, base.caminho, 'POST', agora, outroCorpo)).toBeNull();
    expect(conferir(c, base.caminho, 'POST', agora)).toBeNull();
    expect(
      conferir(
        { ...c, [CABECALHOS_VITRINE.carrinho]: 'b'.repeat(43) },
        base.caminho,
        'POST',
        agora,
        corpo,
      ),
    ).toBeNull();
    const semCarrinho = { ...c };
    delete semCarrinho[CABECALHOS_VITRINE.carrinho];
    expect(conferir(semCarrinho, base.caminho, 'POST', agora, corpo)).toBeNull();
  });

  it('recusa token de carrinho fora do formato, mesmo assinado', () => {
    expect(conferir(cabecalhos({ ...base, carrinho: 'curto' }))).toBeNull();
  });

  it('recusa Host, IP, caminho ou método trocados depois de assinar', () => {
    const assinatura = assinarVitrine(chave, base);
    expect(
      conferir({ ...cabecalhos(), [CABECALHOS_VITRINE.host]: 'brisa.lojas.exemplo.com.br' }),
    ).toBeNull();
    expect(conferir({ ...cabecalhos(), [CABECALHOS_VITRINE.ip]: '198.51.100.1' })).toBeNull();
    expect(conferir(cabecalhos(base, assinatura), '/vitrine/loja?x=1')).toBeNull();
    expect(conferir(cabecalhos(base, assinatura), base.caminho, 'POST')).toBeNull();
  });

  it('recusa outra chave, assinatura malformada e cabeçalho ausente', () => {
    const outra = assinarVitrine(Buffer.alloc(32, 8), base);
    expect(conferir(cabecalhos(base, outra))).toBeNull();
    expect(conferir(cabecalhos(base, 'zz'))).toBeNull();
    const semIp: Record<string, string> = cabecalhos();
    delete semIp[CABECALHOS_VITRINE.ip];
    expect(conferir(semIp)).toBeNull();
  });

  it('recusa momento fora da validade (repetição de chamada antiga)', () => {
    const c = cabecalhos();
    expect(conferir(c, base.caminho, 'GET', agora + VALIDADE_ASSINATURA_VITRINE_MS)).not.toBeNull();
    expect(conferir(c, base.caminho, 'GET', agora + VALIDADE_ASSINATURA_VITRINE_MS + 1)).toBeNull();
    expect(conferir(c, base.caminho, 'GET', agora - VALIDADE_ASSINATURA_VITRINE_MS - 1)).toBeNull();
  });

  it('recusa IP inválido mesmo com assinatura certa', () => {
    const partes = { ...base, ip: 'não-é-ip' };
    expect(conferir(cabecalhos(partes))).toBeNull();
  });
});

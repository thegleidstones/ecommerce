import { describe, expect, it, vi } from 'vitest';
import { criarClienteApi } from '@ecommerce/ui/painel';
import { ErroApi } from './api';
import {
  agruparSegredo,
  confirmarCadastro,
  depoisDoErro,
  enviarSegundoFator,
  enviarSenha,
  type EtapaTela,
  FORMULARIO_CODIGO,
  problemaDoCodigo,
} from './entrada';

const CREDENCIAIS = { email: 'ana@equipe.teste', senha: 'qualquer' };
const CADASTRO = { uriOtpauth: 'otpauth://totp/Master:ana?secret=ABCDEFGH', segredo: 'ABCDEFGH' };

/** Cliente de verdade com respostas em fila; devolve também os caminhos chamados. */
function cliente(...respostas: { corpo: unknown; status?: number }[]) {
  const caminhos: string[] = [];
  const aoNaoAutenticado = vi.fn();
  const api = criarClienteApi({
    baseUrl: 'http://api.teste',
    aoNaoAutenticado,
    buscar: ((url: URL) => {
      caminhos.push(url.pathname);
      const { corpo, status = 200 } = respostas.shift()!;
      return Promise.resolve(Response.json(corpo, { status }));
    }) as typeof fetch,
  });
  return { api, caminhos, aoNaoAutenticado };
}

const http = (status: number, message?: string) => new ErroApi('http', status, { message });

describe('passagem entre as etapas', () => {
  it('quem já tem segundo fator vai para o código, sem pedir segredo', async () => {
    const { api, caminhos } = cliente({ corpo: { etapa: 'segundo_fator' } });
    expect(await enviarSenha(api, CREDENCIAIS)).toEqual({ tipo: 'segundo_fator' });
    expect(caminhos).toEqual(['/master/auth/entrar']);
  });

  it('quem não tem recebe o segredo uma vez só, junto com a senha', async () => {
    const { api, caminhos } = cliente(
      { corpo: { etapa: 'cadastrar_segundo_fator' } },
      { corpo: CADASTRO },
    );
    expect(await enviarSenha(api, CREDENCIAIS)).toEqual({ tipo: 'cadastro', dados: CADASTRO });
    expect(caminhos).toEqual(['/master/auth/entrar', '/master/auth/segundo-fator/cadastro']);
  });

  it('código certo conclui; cadastro confirmado mostra os códigos de recuperação', async () => {
    const codigos = Array.from({ length: 10 }, (_, i) => `abcd${i}-efgh${i}`);
    const { api } = cliente({ corpo: { etapa: 'concluido' } }, { corpo: { codigos } });
    expect(await enviarSegundoFator(api, '123456')).toEqual({ tipo: 'concluida' });
    expect(await confirmarCadastro(api, '123456')).toEqual({ tipo: 'codigos', codigos });
  });

  it('401 não recarrega a tela de entrada', async () => {
    const { api, aoNaoAutenticado } = cliente({
      corpo: { message: 'Código incorreto.' },
      status: 401,
    });
    await expect(enviarSegundoFator(api, '123456')).rejects.toMatchObject({ status: 401 });
    expect(aoNaoAutenticado).not.toHaveBeenCalled();
  });
});

describe('depois de um erro', () => {
  const codigo: EtapaTela = { tipo: 'segundo_fator' };
  const cadastro: EtapaTela = { tipo: 'cadastro', dados: CADASTRO };

  it.each([
    ['código incorreto', http(401, 'Código incorreto.')],
    ['limite de tentativas', http(429, 'Muitas tentativas. Aguarde alguns minutos.')],
    ['falha de rede', new ErroApi('rede', 0, undefined, 'Sem conexão.')],
    ['erro do servidor', http(500)],
  ])('%s fica na etapa', (_nome, erro) => {
    expect(depoisDoErro(codigo, erro)).toEqual({ etapa: codigo, mensagem: erro.message });
    expect(depoisDoErro(cadastro, erro).etapa).toBe(cadastro);
  });

  it.each([
    ['verificação expirada', http(401, 'A verificação expirou. Entre de novo.')],
    ['tentativas demais', http(401, 'Muitas tentativas. Entre de novo.')],
    ['acesso não liberado', http(403, 'Seu acesso precisa ser liberado por um administrador.')],
  ])('%s volta à senha com a mensagem da API', (_nome, erro) => {
    expect(depoisDoErro(cadastro, erro)).toEqual({
      etapa: { tipo: 'senha' },
      mensagem: erro.message,
    });
  });
});

describe('código recusado numa confirmação', () => {
  const recusado = (status: number, campo: string, mensagem: string) =>
    new ErroApi('http', status, { mensagem: 'Dados inválidos.', problemas: [{ campo, mensagem }] });

  it('explica que o código já usado não vale de novo', () => {
    const texto = problemaDoCodigo(recusado(400, 'codigo', 'Código incorreto.'));
    expect(texto).toContain('já usado');
    expect(texto).toContain('próximo');
  });

  it('outra mensagem no campo passa como veio', () => {
    expect(problemaDoCodigo(recusado(400, 'codigo', 'Informe os 6 dígitos.'))).toBe(
      'Informe os 6 dígitos.',
    );
  });

  it('erro de outro campo ou de outro tipo não é do código', () => {
    expect(problemaDoCodigo(recusado(400, 'email', 'Inválido.'))).toBeNull();
    expect(problemaDoCodigo(http(429))).toBeNull();
    expect(problemaDoCodigo(http(400, 'Link inválido ou vencido.'))).toBeNull();
    expect(problemaDoCodigo(new Error('x'))).toBeNull();
  });
});

describe('código digitado', () => {
  it('tira os espaços', () => {
    expect(FORMULARIO_CODIGO.aplicativo.parse({ codigo: ' 123 456 ' }).codigo).toBe('123456');
    expect(FORMULARIO_CODIGO.recuperacao.parse({ codigo: 'K3M9P -X2C7Q' }).codigo).toBe(
      'k3m9p-x2c7q',
    );
  });

  it('cada modo tem a própria mensagem', () => {
    const mensagem = (modo: keyof typeof FORMULARIO_CODIGO) =>
      FORMULARIO_CODIGO[modo].safeParse({ codigo: '12' }).error?.issues[0]?.message;
    expect(mensagem('aplicativo')).toBe('Informe os 6 dígitos do aplicativo.');
    expect(mensagem('recuperacao')).toBe('Código de recuperação inválido.');
  });

  it('segredo em grupos de 4', () => {
    expect(agruparSegredo('ABCDEFGHIJ')).toBe('ABCD EFGH IJ');
  });
});

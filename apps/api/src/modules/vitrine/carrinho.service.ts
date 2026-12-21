import { createHash } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  CARRINHO_VAZIO,
  carrinhoVitrineSchema,
  MAX_LINHAS_CARRINHO,
  MAX_UNIDADES_LINHA,
  precoEfetivo,
  VALIDADE_CARRINHO_S,
  type AvisoItemCarrinho,
  type CarrinhoVitrine,
  type ItemCarrinho,
  type ValorDaVariacao,
} from '@ecommerce/contratos';
import { sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { CONFIGURACAO, type Configuracao } from '../../config/configuracao.js';
import { versoesPublicas } from '../../infra/armazenamento/caminhos.js';
import { LimitesService } from '../../infra/auth/limites.service.js';
import { BancoLoja, type Transacao } from '../../infra/banco/banco-loja.service.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import { chaveRedisDaLoja } from '../../infra/redis/chaves.js';
import { REDIS } from '../../infra/redis/redis.module.js';
import type { ItemCotacao } from '../frete/provedor-frete.js';
import { ipDesconhecido, redeDoIp } from './rede-ip.js';

const VALIDADE_MS = VALIDADE_CARRINHO_S * 1000;
/**
 * Carrinho recém-criado vale 24 h; a primeira leitura (a página do carrinho, logo depois de
 * adicionar) estende para 7 dias. Robô que adiciona sem nunca ler não ocupa o Redis por 7 dias.
 */
const VALIDADE_NOVO_MS = 24 * 60 * 60 * 1000;
/** Tetos na janela dos limites (15 min). IP sempre junto com a loja (CGNAT: não somar lojas). */
const MAX_ESCRITAS_POR_IP = 120;
const MAX_ESCRITAS_POR_CARRINHO = 60;
const MAX_CARRINHOS_NOVOS_POR_IP = 20;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Linha guardada no Redis: "quantidade|preçoVisto|adicionadoEm". O preço visto serve só para o
 * aviso de preço alterado; o preço que vale é sempre o do banco.
 */
interface LinhaGuardada {
  variacaoId: string;
  quantidade: number;
  precoVistoCentavos: number;
  adicionadoEm: number;
}

function lerLinha(variacaoId: string, valor: string): LinhaGuardada | null {
  // Campo que não é UUID (só por escrita direta no Redis) quebraria a consulta: sai da lista.
  if (!UUID.test(variacaoId)) return null;
  const [quantidade, preco, adicionadoEm] = valor.split('|').map(Number);
  if (
    !Number.isInteger(quantidade) ||
    quantidade! < 1 ||
    !Number.isInteger(preco) ||
    !Number.isFinite(adicionadoEm)
  ) {
    return null;
  }
  return {
    variacaoId,
    quantidade: Math.min(quantidade!, MAX_UNIDADES_LINHA),
    precoVistoCentavos: preco!,
    adicionadoEm: adicionadoEm!,
  };
}

/**
 * Soma à linha (ou cria), com os tetos de linhas e de unidades e a validade, num passo só: seguro
 * com várias réplicas. Devolve a quantidade final, ou -1 se o carrinho já tem linhas demais.
 * ARGV: variação, quantidade, preço visto, agora, máx. linhas, máx. unidades, validade (ms) e
 * validade de um carrinho que nasce agora (ms).
 */
const SCRIPT_ADICIONAR = `
local existia = redis.call('EXISTS', KEYS[1]) == 1
local atual = redis.call('HGET', KEYS[1], ARGV[1])
local quantidade = tonumber(ARGV[2])
local adicionado = ARGV[4]
if atual then
  local p1 = string.find(atual, '|', 1, true)
  local p2 = p1 and string.find(atual, '|', p1 + 1, true)
  quantidade = quantidade + (tonumber(string.sub(atual, 1, (p1 or 1) - 1)) or 0)
  if p2 then adicionado = string.sub(atual, p2 + 1) end
elseif redis.call('HLEN', KEYS[1]) >= tonumber(ARGV[5]) then
  return -1
end
if quantidade > tonumber(ARGV[6]) then quantidade = tonumber(ARGV[6]) end
redis.call('HSET', KEYS[1], ARGV[1], quantidade .. '|' .. ARGV[3] .. '|' .. adicionado)
if existia then
  redis.call('PEXPIRE', KEYS[1], ARGV[7])
else
  redis.call('PEXPIRE', KEYS[1], ARGV[8])
end
return quantidade
`;

/**
 * Tira só o que foi comprado: a linha que mudou de quantidade (ou nasceu) durante o checkout fica.
 * ARGV: pares variação, quantidade.
 */
const SCRIPT_REMOVER_COMPRADAS = `
for i = 1, #ARGV, 2 do
  local atual = redis.call('HGET', KEYS[1], ARGV[i])
  if atual then
    local p = string.find(atual, '|', 1, true)
    if p and tonumber(string.sub(atual, 1, p - 1)) == tonumber(ARGV[i + 1]) then
      redis.call('HDEL', KEYS[1], ARGV[i])
    end
  end
end
return 0
`;

/** Troca a quantidade de uma linha que existe (mantém preço visto e ordem). -1 se não existe. */
const SCRIPT_ALTERAR = `
local atual = redis.call('HGET', KEYS[1], ARGV[1])
if not atual then return -1 end
local p1 = string.find(atual, '|', 1, true)
if not p1 then return -1 end
redis.call('HSET', KEYS[1], ARGV[1], ARGV[2] .. string.sub(atual, p1))
redis.call('PEXPIRE', KEYS[1], ARGV[3])
return tonumber(ARGV[2])
`;

interface LinhaVariacao {
  variacao_id: string;
  tenant_id: string;
  produto_id: string;
  produto_nome: string;
  produto_slug: string;
  sku: string | null;
  preco_centavos: number;
  preco_promocional_centavos: number | null;
  /** Produto ativo e não excluído; variação ativa e não excluída. */
  vendavel: boolean;
  disponivel: number;
  valores: ValorDaVariacao[];
  imagem_id: string | null;
  imagem_versao: number | null;
  imagem_larguras: number[] | null;
  imagem_ordem: number | null;
  imagem_texto: string | null;
  imagem_valor_id: string | null;
  peso_g: number | null;
  altura_mm: number | null;
  largura_mm: number | null;
  comprimento_mm: number | null;
  [coluna: string]: unknown;
}

/** Linha do carrinho para frete e checkout: só o que o comprador escolheu. */
export interface LinhaCarrinho {
  variacaoId: string;
  quantidade: number;
  /** Quando a linha entrou no carrinho (ms). Uma linha removida e posta de novo é outra linha. */
  adicionadoEm: number;
}

/** Linha do carrinho relida do banco. `disponivel` falso: o pedido não pode ser criado. */
export type ItemCheckout =
  | { variacaoId: string; disponivel: false }
  | {
      variacaoId: string;
      disponivel: true;
      produtoNome: string;
      variacaoDescricao: string;
      sku: string | null;
      precoUnitarioCentavos: number;
      quantidade: number;
    };

/**
 * Carrinho da vitrine (etapa 4a, fatia 5) no Redis da API: `tenant:{loja}:carrinho:{resumo}`, com
 * o resumo SHA-256 do token (um dump do Redis não entrega tokens usáveis). Um campo por variação.
 * A loja vem do Host (contexto); o token sozinho não abre o carrinho em outra loja, porque a chave
 * leva a loja. Sem reserva de estoque: ela acontece no checkout (4b).
 */
@Injectable()
export class CarrinhoService {
  private readonly logger = new Logger(CarrinhoService.name);

  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(CONFIGURACAO) private readonly config: Configuracao,
    private readonly banco: BancoLoja,
    private readonly contexto: ContextoRequisicao,
    private readonly limites: LimitesService,
  ) {}

  private chave(token: string): string {
    const resumo = createHash('sha256').update(token).digest('hex');
    return chaveRedisDaLoja(this.contexto.tenantIdObrigatorio(), 'carrinho', resumo);
  }

  private exigirToken(token: string | null): string {
    if (!token) throw new BadRequestException('Carrinho não informado.');
    return token;
  }

  /**
   * Limites de escrita: por carrinho, por IP do cliente nesta loja e, para carrinho que ainda não
   * existe, um teto menor de carrinhos novos por IP (contra robô que cria um carrinho por
   * chamada). Sem o IP do cliente (loja sem proxy confiável), só o teto por carrinho vale: um
   * balde único para todos travaria a loja inteira. O aviso vai para o log uma vez por janela.
   */
  private async antesDeEscrever(token: string, chave: string): Promise<void> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    const tetos = this.limites.daLoja(tenantId);
    await tetos.porValor('vitrine-carrinho-token', token, MAX_ESCRITAS_POR_CARRINHO);
    const ip = this.contexto.atual()?.ip ?? null;
    if (ipDesconhecido(ip)) {
      if ((await tetos.contarPorIp('vitrine-carrinho-sem-ip', null)) <= 1) {
        // A loja vai no log pelo contexto (tenant_id).
        this.logger.warn('escrita no carrinho sem o IP do cliente (confira SALTOS_PROXY na loja)');
      }
      return;
    }
    // IPv6 pela rede /64: trocar de endereço dentro dela não dá carrinhos novos.
    const rede = redeDoIp(ip);
    await tetos.porIp('vitrine-carrinho', rede, MAX_ESCRITAS_POR_IP);
    if ((await this.redis.exists(chave)) === 0) {
      await tetos.porIp('vitrine-carrinho-novo', rede, MAX_CARRINHOS_NOVOS_POR_IP);
    }
  }

  /**
   * Carrinho relido do banco. `renovar`: a leitura pela loja (página do carrinho) estende a
   * validade para 7 dias; a resposta das escritas não renova (carrinho novo fica com 24 h).
   */
  async ler(token: string | null, renovar = true): Promise<CarrinhoVitrine> {
    if (!token) return CARRINHO_VAZIO;
    const chave = this.chave(token);
    const campos = await this.redis.hgetall(chave);
    if (renovar && Object.keys(campos).length > 0) await this.redis.pexpire(chave, VALIDADE_MS);

    const linhas: LinhaGuardada[] = [];
    const descartar: string[] = [];
    for (const [variacaoId, valor] of Object.entries(campos)) {
      const linha = lerLinha(variacaoId, valor);
      if (linha) linhas.push(linha);
      else descartar.push(variacaoId);
    }
    if (linhas.length === 0) {
      if (descartar.length > 0) await this.redis.hdel(chave, ...descartar);
      return CARRINHO_VAZIO;
    }

    const variacoes = await this.variacoes(linhas.map((l) => l.variacaoId));
    const itens: ItemCarrinho[] = [];
    for (const linha of linhas.sort((a, b) => a.adicionadoEm - b.adicionadoEm)) {
      const v = variacoes.get(linha.variacaoId);
      // Variação que não existe mais nesta loja: a linha sai do carrinho.
      if (!v) {
        descartar.push(linha.variacaoId);
        continue;
      }
      const preco = precoEfetivo({
        precoCentavos: v.preco_centavos,
        precoPromocionalCentavos: v.preco_promocional_centavos,
      });
      const disponivel = v.vendavel && v.disponivel >= linha.quantidade;
      const avisos: AvisoItemCarrinho[] = [];
      if (!disponivel) avisos.push('indisponivel');
      if (preco !== linha.precoVistoCentavos) avisos.push('preco_alterado');
      itens.push({
        variacaoId: v.variacao_id,
        produto: { id: v.produto_id, nome: v.produto_nome, slug: v.produto_slug },
        precoCentavos: v.preco_centavos,
        precoPromocionalCentavos: v.preco_promocional_centavos,
        valores: v.valores,
        imagem: this.imagem(v),
        quantidade: linha.quantidade,
        disponivel,
        avisos,
      });
    }
    if (descartar.length > 0) await this.redis.hdel(chave, ...descartar);

    return carrinhoVitrineSchema.parse({
      itens,
      subtotalCentavos: itens
        .filter((i) => i.disponivel)
        .reduce((total, i) => total + precoEfetivo(i) * i.quantidade, 0),
      totalUnidades: itens.reduce((total, i) => total + i.quantidade, 0),
    });
  }

  async adicionar(
    token: string | null,
    entrada: { variacaoId: string; quantidade: number },
  ): Promise<CarrinhoVitrine> {
    const valido = this.exigirToken(token);
    const chave = this.chave(valido);
    await this.antesDeEscrever(valido, chave);
    const v = (await this.variacoes([entrada.variacaoId])).get(entrada.variacaoId);
    // De outra loja, inexistente, inativa ou de produto fora da vitrine: o mesmo 404.
    if (!v?.vendavel) throw new NotFoundException('Produto não encontrado.');
    if (v.disponivel < 1) throw new ConflictException('Produto esgotado.');
    const preco = precoEfetivo({
      precoCentavos: v.preco_centavos,
      precoPromocionalCentavos: v.preco_promocional_centavos,
    });
    const resultado = (await this.redis.eval(
      SCRIPT_ADICIONAR,
      1,
      chave,
      entrada.variacaoId,
      String(entrada.quantidade),
      String(preco),
      String(Date.now()),
      String(MAX_LINHAS_CARRINHO),
      String(MAX_UNIDADES_LINHA),
      String(VALIDADE_MS),
      String(VALIDADE_NOVO_MS),
    )) as number;
    if (resultado === -1) {
      throw new ConflictException(`O carrinho aceita até ${MAX_LINHAS_CARRINHO} produtos.`);
    }
    return this.ler(token, false);
  }

  async alterar(
    token: string | null,
    variacaoId: string,
    quantidade: number,
  ): Promise<CarrinhoVitrine> {
    const valido = this.exigirToken(token);
    const chave = this.chave(valido);
    await this.antesDeEscrever(valido, chave);
    const resultado = (await this.redis.eval(
      SCRIPT_ALTERAR,
      1,
      chave,
      variacaoId,
      String(quantidade),
      String(VALIDADE_MS),
    )) as number;
    if (resultado === -1) throw new NotFoundException('Item não está no carrinho.');
    return this.ler(token, false);
  }

  async remover(token: string | null, variacaoId: string): Promise<CarrinhoVitrine> {
    const valido = this.exigirToken(token);
    const chave = this.chave(valido);
    await this.antesDeEscrever(valido, chave);
    await this.redis.hdel(chave, variacaoId);
    return this.ler(token, false);
  }

  /** Linhas guardadas no Redis (as inválidas ficam de fora). */
  async linhas(token: string): Promise<LinhaCarrinho[]> {
    const campos = await this.redis.hgetall(this.chave(token));
    return Object.entries(campos).flatMap(([variacaoId, valor]) => {
      const linha = lerLinha(variacaoId, valor);
      return linha
        ? [{ variacaoId, quantidade: linha.quantidade, adicionadoEm: linha.adicionadoEm }]
        : [];
    });
  }

  /** Relê as linhas na transação do checkout: preço, nome e situação vêm do banco. */
  async itensParaCheckout(tx: Transacao, linhas: LinhaCarrinho[]): Promise<ItemCheckout[]> {
    const variacoes = await this.consultarVariacoes(
      tx,
      linhas.map((l) => l.variacaoId),
    );
    return linhas.map(({ variacaoId, quantidade }) => {
      const v = variacoes.get(variacaoId);
      if (!v?.vendavel || v.disponivel < quantidade) return { variacaoId, disponivel: false };
      return {
        variacaoId,
        disponivel: true,
        produtoNome: v.produto_nome,
        variacaoDescricao: v.valores.map((valor) => valor.valor).join(' / '),
        sku: v.sku,
        precoUnitarioCentavos: precoEfetivo({
          precoCentavos: v.preco_centavos,
          precoPromocionalCentavos: v.preco_promocional_centavos,
        }),
        quantidade,
      };
    });
  }

  /**
   * Itens para a cotação do frete (fatia 8c), na transação da loja: só os vendáveis, com medidas e
   * o preço efetivo (valor declarado).
   */
  async itensParaFrete(tx: Transacao, linhas: LinhaCarrinho[]): Promise<ItemCotacao[]> {
    const variacoes = await this.consultarVariacoes(
      tx,
      linhas.map((l) => l.variacaoId),
    );
    return linhas.flatMap(({ variacaoId, quantidade }) => {
      const v = variacoes.get(variacaoId);
      if (!v?.vendavel) return [];
      return [
        {
          variacaoId,
          quantidade,
          pesoG: v.peso_g,
          alturaMm: v.altura_mm,
          larguraMm: v.largura_mm,
          comprimentoMm: v.comprimento_mm,
          precoUnitarioCentavos: precoEfetivo({
            precoCentavos: v.preco_centavos,
            precoPromocionalCentavos: v.preco_promocional_centavos,
          }),
        },
      ];
    });
  }

  /** Depois do pedido criado. */
  async removerCompradas(token: string, linhas: LinhaCarrinho[]): Promise<void> {
    await this.redis.eval(
      SCRIPT_REMOVER_COMPRADAS,
      1,
      this.chave(token),
      ...linhas.flatMap((l) => [l.variacaoId, String(l.quantidade)]),
    );
  }

  /**
   * Variações pedidas, só da loja do contexto (RLS e filtro explícito), com produto, valores da
   * grade, saldo e a imagem pronta (de preferência a do valor da variação, como a cor).
   */
  private variacoes(ids: string[]): Promise<Map<string, LinhaVariacao>> {
    return this.banco.transacao((tx) => this.consultarVariacoes(tx, ids));
  }

  private async consultarVariacoes(
    tx: Transacao,
    ids: string[],
  ): Promise<Map<string, LinhaVariacao>> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    const resultado = await tx.execute<LinhaVariacao>(sql`
        select v.id as variacao_id, v.tenant_id, p.id as produto_id, p.nome as produto_nome,
               p.slug as produto_slug, v.sku, v.preco_centavos::int as preco_centavos,
               v.preco_promocional_centavos::int as preco_promocional_centavos,
               (v.ativa and v.excluido_em is null and p.status = 'ativo'
                 and p.excluido_em is null) as vendavel,
               coalesce(s.disponivel, 0)::int as disponivel,
               v.peso_g, v.altura_mm, v.largura_mm, v.comprimento_mm,
               coalesce((
                 select json_agg(json_build_object('opcaoId', o.id, 'opcao', o.nome,
                                                   'valorId', ov.id, 'valor', ov.valor)
                                 order by o.ordem, o.nome)
                   from variacao_valores vv
                   join opcoes o on o.tenant_id = vv.tenant_id and o.id = vv.opcao_id
                   join opcao_valores ov on ov.tenant_id = vv.tenant_id and ov.id = vv.opcao_valor_id
                  where vv.tenant_id = v.tenant_id and vv.variacao_id = v.id
               ), '[]'::json) as valores,
               img.id as imagem_id, img.versao as imagem_versao, img.larguras as imagem_larguras,
               img.ordem as imagem_ordem, img.texto_alternativo as imagem_texto,
               img.opcao_valor_id as imagem_valor_id
          from variacoes v
          join produtos p on p.tenant_id = v.tenant_id and p.id = v.produto_id
          left join estoque_saldos s on s.tenant_id = v.tenant_id and s.variacao_id = v.id
          left join lateral (
            select i.id, i.versao, i.larguras, i.ordem, i.texto_alternativo, i.opcao_valor_id
              from imagens_produto i
             where i.tenant_id = p.tenant_id and i.produto_id = p.id
               and i.status = 'pronta' and i.excluido_em is null
             order by exists (
                        select 1 from variacao_valores vv
                         where vv.tenant_id = v.tenant_id and vv.variacao_id = v.id
                           and vv.opcao_valor_id = i.opcao_valor_id
                      ) desc, i.ordem, i.created_at
             limit 1
          ) img on true
         where v.tenant_id = ${tenantId}
           and v.id in (${sql.join(
             ids.map((id) => sql`${id}`),
             sql`, `,
           )})`);
    return new Map(resultado.rows.map((l) => [l.variacao_id, l]));
  }

  private imagem(l: LinhaVariacao): ItemCarrinho['imagem'] {
    if (!l.imagem_id || !l.imagem_versao) return null;
    return {
      id: l.imagem_id,
      ordem: l.imagem_ordem ?? 0,
      textoAlternativo: l.imagem_texto,
      opcaoValorId: l.imagem_valor_id,
      versoes: versoesPublicas(
        this.config.IMAGENS_URL_PUBLICA,
        {
          tenantId: l.tenant_id,
          produtoId: l.produto_id,
          imagemId: l.imagem_id,
          versao: l.imagem_versao,
        },
        l.imagem_larguras ?? [],
      ),
    };
  }
}

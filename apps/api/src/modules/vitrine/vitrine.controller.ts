import { Controller, Get, Header, Param, Query } from '@nestjs/common';
import {
  listarProdutosVitrineConsultaSchema,
  slugSchema,
  type ListaCategoriasVitrineResposta,
  type ListaProdutosVitrineResposta,
  type ListarProdutosVitrineConsulta,
  type LojaVitrine,
  type ProdutoVitrineResposta,
} from '@ecommerce/contratos';
import { ValidacaoZod } from '../../infra/validacao/zod.pipe.js';
import { AcessoVitrine } from './acesso-vitrine.js';
import { VitrineCatalogoService } from './vitrine-catalogo.service.js';
import { VitrineService } from './vitrine.service.js';

/**
 * Rotas da vitrine, chamadas só pelo servidor da loja (BFF). O cache das páginas fica na loja
 * (por loja); a API responde sem cache compartilhado.
 */
@Controller('vitrine')
@AcessoVitrine()
export class VitrineController {
  constructor(
    private readonly vitrine: VitrineService,
    private readonly catalogo: VitrineCatalogoService,
  ) {}

  @Get('loja')
  @Header('Cache-Control', 'no-store')
  loja(): Promise<LojaVitrine> {
    return this.vitrine.loja();
  }

  @Get('produtos')
  @Header('Cache-Control', 'no-store')
  produtos(
    @Query(new ValidacaoZod(listarProdutosVitrineConsultaSchema))
    consulta: ListarProdutosVitrineConsulta,
  ): Promise<ListaProdutosVitrineResposta> {
    return this.catalogo.listarProdutos(consulta);
  }

  @Get('produtos/:slug')
  @Header('Cache-Control', 'no-store')
  produto(
    @Param('slug', new ValidacaoZod(slugSchema)) slug: string,
  ): Promise<ProdutoVitrineResposta> {
    return this.catalogo.produto(slug);
  }

  @Get('categorias')
  @Header('Cache-Control', 'no-store')
  categorias(): Promise<ListaCategoriasVitrineResposta> {
    return this.catalogo.categorias();
  }
}

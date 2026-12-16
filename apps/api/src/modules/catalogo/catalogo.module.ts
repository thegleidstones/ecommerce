import { Module } from '@nestjs/common';
import { CategoriasService } from './categorias.service.js';
import { EstoqueController } from './estoque.controller.js';
import { EstoqueService } from './estoque.service.js';
import { ImagensController } from './imagens.controller.js';
import { ImagensService } from './imagens.service.js';
import { CategoriasController, OpcoesController } from './opcoes-categorias.controller.js';
import { OpcoesService } from './opcoes.service.js';
import { ProdutosController } from './produtos.controller.js';
import { ProdutosService } from './produtos.service.js';

/** Catálogo (docs/modulos/produtos.md): produtos, variações, opções, categorias, estoque e imagens. */
@Module({
  controllers: [
    ProdutosController,
    OpcoesController,
    CategoriasController,
    EstoqueController,
    ImagensController,
  ],
  providers: [ProdutosService, OpcoesService, CategoriasService, EstoqueService, ImagensService],
  exports: [ProdutosService, EstoqueService],
})
export class CatalogoModule {}

import { Module } from '@nestjs/common';
import { CategoriasService } from './categorias.service.js';
import { EstoqueController } from './estoque.controller.js';
import { EstoqueService } from './estoque.service.js';
import { CategoriasController, OpcoesController } from './opcoes-categorias.controller.js';
import { OpcoesService } from './opcoes.service.js';
import { ProdutosController } from './produtos.controller.js';
import { ProdutosService } from './produtos.service.js';

/** Catálogo (docs/modulos/produtos.md): produtos, variações, opções, categorias e estoque. */
@Module({
  controllers: [ProdutosController, OpcoesController, CategoriasController, EstoqueController],
  providers: [ProdutosService, OpcoesService, CategoriasService, EstoqueService],
  exports: [ProdutosService, EstoqueService],
})
export class CatalogoModule {}

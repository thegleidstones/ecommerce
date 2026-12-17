import type { ImagemAparenciaResposta, Tema, temaSchema } from '@ecommerce/contratos';
import type { UseFieldArrayReturn, UseFormReturn } from 'react-hook-form';
import type { z } from 'zod';

/** Valores do formulário: a entrada do temaSchema (o envio já sai validado como Tema). */
export type ValoresTema = z.input<typeof temaSchema>;

export type FormularioTema = UseFormReturn<ValoresTema, unknown, Tema>;

export type BannersTema = UseFieldArrayReturn<ValoresTema, 'banners'>;

export type MapaImagens = ReadonlyMap<string, ImagemAparenciaResposta>;

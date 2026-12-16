import { timestamp } from 'drizzle-orm/pg-core';

/** created_at e updated_at (o trigger set_updated_at atualiza o segundo). */
export const marcasDeTempo = {
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
};

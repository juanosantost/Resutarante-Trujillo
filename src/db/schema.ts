import {
  boolean,
  index,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

/**
 * Usuarios del sistema (vinculados a Firebase Auth UID y acceso por correo/cédula).
 */
export const users = pgTable(
  'users',
  {
    id: text('id').primaryKey(),
    uid: text('uid').notNull().unique(),
    email: text('email').notNull(),
    fullName: text('full_name').notNull().default('Usuario'),
    documentNumber: text('document_number').notNull().default(''),
    role: text('role').notNull().default('asesor'),
    isActive: boolean('is_active').notNull().default(true),
    isDeleted: boolean('is_deleted').notNull().default(false),
    data: jsonb('data').$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('users_email_idx').on(table.email),
    index('users_document_idx').on(table.documentNumber),
  ]
);

/**
 * Sucursales del restaurante.
 */
export const branches = pgTable('branches', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  nit: text('nit').notNull().default(''),
  city: text('city').notNull().default(''),
  isActive: boolean('is_active').notNull().default(true),
  data: jsonb('data').$type<Record<string, unknown>>().notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

/**
 * Almacén relacional indexado por colección, sucursal y estado para todos los módulos del POS
 * (orders, comandas, tables, cashShifts, cashClosures, payments, products, modifierGroups,
 * inventoryItems, purchases, expenses, customers, separados, cartera, abonos, auditLogs, etc.).
 */
export const appDocuments = pgTable(
  'app_documents',
  {
    collection: text('collection').notNull(),
    id: text('id').notNull(),
    branchId: text('branch_id'),
    status: text('status'),
    data: jsonb('data').$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.collection, table.id] }),
    index('app_documents_col_branch_idx').on(table.collection, table.branchId),
    index('app_documents_col_branch_status_idx').on(
      table.collection,
      table.branchId,
      table.status
    ),
  ]
);

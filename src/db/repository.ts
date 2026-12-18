import { and, eq, inArray, SQL } from 'drizzle-orm';
import { db } from './index.ts';
import { appDocuments, branches, users } from './schema.ts';
import {
  deleteUserById,
  getUserById,
  listAllUsers,
  upsertUserDocument,
} from './users.ts';
import {
  isAllowedCollection,
  matchesQueryFilters,
  mergeDocumentData,
  QueryFilter,
  QueryOrderBy,
  sanitizePayload,
  sortDocuments,
  StoredDocument,
} from '../utils/realtimeHub.ts';

export interface BatchOperation {
  type: 'set' | 'update' | 'delete';
  collection: string;
  id: string;
  data?: Record<string, unknown>;
  merge?: boolean;
}

export interface AppliedMutationEvent {
  type: 'upsert' | 'delete';
  collection: string;
  id: string;
  doc?: StoredDocument;
}

function assertCollectionAllowed(collectionName: string): void {
  if (!isAllowedCollection(collectionName)) {
    throw new Error(`Unsupported collection: ${collectionName}`);
  }
}

function rowToBranch(row: typeof branches.$inferSelect): StoredDocument {
  const raw = (row.data || {}) as Record<string, unknown>;
  return {
    ...raw,
    id: row.id,
    name: String(raw.name || row.name),
    nit: String(raw.nit ?? row.nit ?? ''),
    city: String(raw.city ?? row.city ?? ''),
    isActive: typeof raw.isActive === 'boolean' ? raw.isActive : row.isActive,
  };
}

function rowToAppDoc(row: typeof appDocuments.$inferSelect): StoredDocument {
  const raw = (row.data || {}) as Record<string, unknown>;
  return {
    ...raw,
    id: row.id,
  };
}

export async function queryCollectionDocs(params: {
  collection: string;
  filters?: QueryFilter[];
  orderBys?: QueryOrderBy[];
  limit?: number;
}): Promise<StoredDocument[]> {
  const { collection: colName, filters = [], orderBys = [], limit } = params;
  assertCollectionAllowed(colName);

  try {
    let docs: StoredDocument[] = [];

    if (colName === 'users') {
      const allUsers = await listAllUsers();
      docs = allUsers.filter((u) => matchesQueryFilters(u, filters));
    } else if (colName === 'branches') {
      const rows = await db.select().from(branches);
      docs = rows.map(rowToBranch).filter((b) => matchesQueryFilters(b, filters));
    } else {
      // Aprovechar índices SQL nativos (collection, branch_id, status) antes del filtro fino en memoria
      const sqlConditions: SQL[] = [eq(appDocuments.collection, colName)];
      for (const f of filters) {
        if (f.field === 'branchId' && f.op === '==' && typeof f.value === 'string') {
          sqlConditions.push(eq(appDocuments.branchId, f.value));
        } else if (f.field === 'status' && f.op === '==' && typeof f.value === 'string') {
          sqlConditions.push(eq(appDocuments.status, f.value));
        } else if (
          f.field === 'status' &&
          f.op === 'in' &&
          Array.isArray(f.value) &&
          f.value.length > 0 &&
          f.value.every((v) => typeof v === 'string')
        ) {
          sqlConditions.push(inArray(appDocuments.status, f.value as string[]));
        }
      }

      const rows = await db
        .select()
        .from(appDocuments)
        .where(and(...sqlConditions));

      docs = rows.map(rowToAppDoc).filter((d) => matchesQueryFilters(d, filters));
    }

    const sorted = orderBys.length > 0 ? sortDocuments(docs, orderBys) : docs;
    if (typeof limit === 'number' && limit > 0) {
      return sorted.slice(0, limit);
    }
    return sorted;
  } catch (error) {
    console.error(`Database error querying collection ${colName}:`, error);
    throw new Error('Failed to query records', { cause: error });
  }
}

export async function getDocumentById(
  collectionName: string,
  id: string
): Promise<StoredDocument | null> {
  assertCollectionAllowed(collectionName);
  try {
    if (collectionName === 'users') {
      return await getUserById(id);
    }
    if (collectionName === 'branches') {
      const rows = await db.select().from(branches).where(eq(branches.id, id)).limit(1);
      return rows[0] ? rowToBranch(rows[0]) : null;
    }
    const rows = await db
      .select()
      .from(appDocuments)
      .where(and(eq(appDocuments.collection, collectionName), eq(appDocuments.id, id)))
      .limit(1);
    return rows[0] ? rowToAppDoc(rows[0]) : null;
  } catch (error) {
    console.error(`Database error getting doc ${collectionName}/${id}:`, error);
    throw new Error('Failed to load record', { cause: error });
  }
}

export async function upsertDocument(
  collectionName: string,
  id: string,
  patch: Record<string, unknown>,
  merge = false
): Promise<StoredDocument> {
  assertCollectionAllowed(collectionName);
  try {
    if (collectionName === 'users') {
      return await upsertUserDocument(id, patch, merge);
    }

    if (collectionName === 'branches') {
      const existing = await getDocumentById('branches', id);
      const merged = mergeDocumentData(existing, patch, merge);
      const payload = (sanitizePayload({ ...merged, id }) || { id }) as Record<string, unknown>;
      const name = String(payload.name || existing?.name || 'Sucursal');
      const nit = String(payload.nit ?? existing?.nit ?? '');
      const city = String(payload.city ?? existing?.city ?? '');
      const isActive =
        typeof payload.isActive === 'boolean'
          ? payload.isActive
          : typeof existing?.isActive === 'boolean'
          ? existing.isActive
          : true;

      const [saved] = await db
        .insert(branches)
        .values({
          id,
          name,
          nit,
          city,
          isActive,
          data: payload,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: branches.id,
          set: {
            name,
            nit,
            city,
            isActive,
            data: payload,
            updatedAt: new Date(),
          },
        })
        .returning();

      return rowToBranch(saved);
    }

    const existing = merge ? await getDocumentById(collectionName, id) : null;
    const merged = mergeDocumentData(existing, patch, merge);
    const payload = (sanitizePayload({ ...merged, id }) || { id }) as Record<string, unknown>;
    const branchId = typeof payload.branchId === 'string' ? payload.branchId : null;
    const status = typeof payload.status === 'string' ? payload.status : null;

    const [saved] = await db
      .insert(appDocuments)
      .values({
        collection: collectionName,
        id,
        branchId,
        status,
        data: payload,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [appDocuments.collection, appDocuments.id],
        set: {
          branchId,
          status,
          data: payload,
          updatedAt: new Date(),
        },
      })
      .returning();

    return rowToAppDoc(saved);
  } catch (error) {
    console.error(`Database error saving doc ${collectionName}/${id}:`, error);
    throw new Error('Failed to save record', { cause: error });
  }
}

export async function deleteDocumentById(collectionName: string, id: string): Promise<boolean> {
  assertCollectionAllowed(collectionName);
  try {
    if (collectionName === 'users') {
      return await deleteUserById(id);
    }
    if (collectionName === 'branches') {
      const deleted = await db
        .delete(branches)
        .where(eq(branches.id, id))
        .returning({ id: branches.id });
      return deleted.length > 0;
    }
    const deleted = await db
      .delete(appDocuments)
      .where(and(eq(appDocuments.collection, collectionName), eq(appDocuments.id, id)))
      .returning({ id: appDocuments.id });
    return deleted.length > 0;
  } catch (error) {
    console.error(`Database error deleting doc ${collectionName}/${id}:`, error);
    throw new Error('Failed to delete record', { cause: error });
  }
}

export async function executeBatchOperations(
  operations: BatchOperation[]
): Promise<AppliedMutationEvent[]> {
  for (const op of operations) {
    assertCollectionAllowed(op.collection);
  }

  try {
    const events: AppliedMutationEvent[] = [];

    await db.transaction(async (tx) => {
      for (const op of operations) {
        if (op.type === 'delete') {
          if (op.collection === 'users') {
            await tx.delete(users).where(eq(users.id, op.id));
          } else if (op.collection === 'branches') {
            await tx.delete(branches).where(eq(branches.id, op.id));
          } else {
            await tx
              .delete(appDocuments)
              .where(and(eq(appDocuments.collection, op.collection), eq(appDocuments.id, op.id)));
          }
          events.push({ type: 'delete', collection: op.collection, id: op.id });
          continue;
        }

        const merge = op.type === 'update' ? true : Boolean(op.merge);
        const patch = op.data || {};

        if (op.collection === 'users') {
          const existingRows = await tx.select().from(users).where(eq(users.id, op.id)).limit(1);
          const existing = existingRows[0]?.data as Record<string, unknown> | undefined;
          const merged = mergeDocumentData(existing || null, patch, merge);
          const payload = (sanitizePayload({ ...merged, id: op.id }) || { id: op.id }) as Record<
            string,
            unknown
          >;
          const uid = String(payload.firebaseUid || existingRows[0]?.uid || op.id);
          const email = String(payload.email || existingRows[0]?.email || '').toLowerCase();
          const fullName = String(payload.fullName || existingRows[0]?.fullName || 'Usuario');
          const documentNumber = String(
            payload.documentNumber ?? existingRows[0]?.documentNumber ?? ''
          );
          const role = String(payload.role || existingRows[0]?.role || 'asesor');
          const isActive =
            typeof payload.isActive === 'boolean'
              ? payload.isActive
              : (existingRows[0]?.isActive ?? true);
          const isDeleted =
            typeof payload.isDeleted === 'boolean'
              ? payload.isDeleted
              : (existingRows[0]?.isDeleted ?? false);

          await tx
            .insert(users)
            .values({
              id: op.id,
              uid,
              email,
              fullName,
              documentNumber,
              role,
              isActive,
              isDeleted,
              data: payload,
              updatedAt: new Date(),
            })
            .onConflictDoUpdate({
              target: users.id,
              set: {
                uid,
                email,
                fullName,
                documentNumber,
                role,
                isActive,
                isDeleted,
                data: payload,
                updatedAt: new Date(),
              },
            });

          events.push({
            type: 'upsert',
            collection: 'users',
            id: op.id,
            doc: { ...payload, id: op.id },
          });
        } else if (op.collection === 'branches') {
          const existingRows = await tx
            .select()
            .from(branches)
            .where(eq(branches.id, op.id))
            .limit(1);
          const existing = existingRows[0]?.data as Record<string, unknown> | undefined;
          const merged = mergeDocumentData(existing || null, patch, merge);
          const payload = (sanitizePayload({ ...merged, id: op.id }) || { id: op.id }) as Record<
            string,
            unknown
          >;
          const name = String(payload.name || existingRows[0]?.name || 'Sucursal');
          const nit = String(payload.nit ?? existingRows[0]?.nit ?? '');
          const city = String(payload.city ?? existingRows[0]?.city ?? '');
          const isActive =
            typeof payload.isActive === 'boolean'
              ? payload.isActive
              : (existingRows[0]?.isActive ?? true);

          await tx
            .insert(branches)
            .values({
              id: op.id,
              name,
              nit,
              city,
              isActive,
              data: payload,
              updatedAt: new Date(),
            })
            .onConflictDoUpdate({
              target: branches.id,
              set: {
                name,
                nit,
                city,
                isActive,
                data: payload,
                updatedAt: new Date(),
              },
            });

          events.push({
            type: 'upsert',
            collection: 'branches',
            id: op.id,
            doc: { ...payload, id: op.id },
          });
        } else {
          let existing: Record<string, unknown> | null = null;
          if (merge) {
            const existingRows = await tx
              .select()
              .from(appDocuments)
              .where(and(eq(appDocuments.collection, op.collection), eq(appDocuments.id, op.id)))
              .limit(1);
            existing = (existingRows[0]?.data as Record<string, unknown>) || null;
          }
          const merged = mergeDocumentData(existing, patch, merge);
          const payload = (sanitizePayload({ ...merged, id: op.id }) || { id: op.id }) as Record<
            string,
            unknown
          >;
          const branchId = typeof payload.branchId === 'string' ? payload.branchId : null;
          const status = typeof payload.status === 'string' ? payload.status : null;

          await tx
            .insert(appDocuments)
            .values({
              collection: op.collection,
              id: op.id,
              branchId,
              status,
              data: payload,
              updatedAt: new Date(),
            })
            .onConflictDoUpdate({
              target: [appDocuments.collection, appDocuments.id],
              set: {
                branchId,
                status,
                data: payload,
                updatedAt: new Date(),
              },
            });

          events.push({
            type: 'upsert',
            collection: op.collection,
            id: op.id,
            doc: { ...payload, id: op.id },
          });
        }
      }
    });

    return events;
  } catch (error) {
    console.error('Database error executing batch:', error);
    throw new Error('Failed to execute batch operation', { cause: error });
  }
}

export async function purgeDemoSeedDocs(
  demoIdsByCollection: Record<string, readonly string[]>
): Promise<number> {
  try {
    let deletedCount = 0;
    await db.transaction(async (tx) => {
      for (const [colName, ids] of Object.entries(demoIdsByCollection)) {
        if (!isAllowedCollection(colName) || ids.length === 0) continue;
        if (colName === 'users' || colName === 'branches') continue;
        const deleted = await tx
          .delete(appDocuments)
          .where(and(eq(appDocuments.collection, colName), inArray(appDocuments.id, [...ids])))
          .returning({ id: appDocuments.id });
        deletedCount += deleted.length;
      }
    });
    return deletedCount;
  } catch (error) {
    console.error('Database error purging demo seed docs:', error);
    throw new Error('Failed to purge demo seed records', { cause: error });
  }
}

export async function bulkImportCollectionDocs(
  collectionName: string,
  docs: Array<{ id: string; data: Record<string, unknown> }>,
  options?: { replaceCollection?: boolean }
): Promise<number> {
  assertCollectionAllowed(collectionName);
  if (docs.length === 0) return 0;

  // Si se solicita reemplazo limpio (p. ej. al importar datos reales sobre una BD recién sembrada),
  // limpiar la colección primero (nunca borrar usuarios para no perder acceso de administrador)
  if (options?.replaceCollection && collectionName !== 'users' && collectionName !== 'system_settings') {
    try {
      if (collectionName === 'branches') {
        await db.delete(branches);
      } else {
        await db.delete(appDocuments).where(eq(appDocuments.collection, collectionName));
      }
    } catch (error) {
      console.error(`Database error clearing collection ${collectionName} before import:`, error);
      throw new Error('Failed to prepare collection for import', { cause: error });
    }
  }

  let imported = 0;
  // Procesar en lotes de 50 documentos para mantener transacciones rápidas y seguras
  const chunkSize = 50;
  for (let i = 0; i < docs.length; i += chunkSize) {
    const chunk = docs.slice(i, i + chunkSize);
    const ops: BatchOperation[] = chunk.map((item) => ({
      type: 'set',
      collection: collectionName,
      id: item.id,
      data: item.data,
      merge: collectionName === 'users' || collectionName === 'system_settings',
    }));
    await executeBatchOperations(ops);
    imported += chunk.length;
  }
  return imported;
}

export async function listPublicBranches(): Promise<StoredDocument[]> {
  try {
    const rows = await db.select().from(branches);
    return rows.map(rowToBranch);
  } catch (error) {
    console.error('Database error loading public branches:', error);
    throw new Error('Failed to load branches', { cause: error });
  }
}

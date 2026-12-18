import { eq, sql } from 'drizzle-orm';
import { db } from './index.ts';
import { users } from './schema.ts';
import { mergeDocumentData, sanitizePayload } from '../utils/realtimeHub.ts';

export interface StoredUserRecord {
  id: string;
  firebaseUid: string;
  fullName: string;
  documentNumber: string;
  email: string;
  role: string;
  authorizedBranchIds: string[];
  isActive: boolean;
  isDeleted?: boolean;
  phone?: string;
  createdAt: string;
  lastLoginAt?: string;
  updatedAt?: string;
  deletedAt?: string | null;
  deletedBy?: string | null;
  deleteReason?: string | null;
  [key: string]: unknown;
}

export const OWNER_EMAIL = 'juan.santos.ieci@gmail.com';

export function buildDefaultAdminUser(branchIds: string[] = ['sede-buga']): StoredUserRecord {
  const now = new Date().toISOString();
  return {
    id: 'usr-admin-principal',
    firebaseUid: 'admin-seed-uid',
    fullName: 'Juan David Santos Tamayo',
    documentNumber: '1115069269',
    email: OWNER_EMAIL,
    role: 'administrador',
    authorizedBranchIds: branchIds.length > 0 ? branchIds : ['sede-buga'],
    isActive: true,
    isDeleted: false,
    createdAt: now,
    lastLoginAt: now,
    phone: '31546040990',
  };
}

function rowToUser(row: typeof users.$inferSelect): StoredUserRecord {
  const raw = (row.data || {}) as Record<string, unknown>;
  return {
    ...raw,
    id: row.id,
    firebaseUid: String(raw.firebaseUid || row.uid || row.id),
    email: String(raw.email || row.email || '').toLowerCase(),
    fullName: String(raw.fullName || row.fullName || 'Usuario'),
    documentNumber: String(raw.documentNumber ?? row.documentNumber ?? ''),
    role: String(raw.role || row.role || 'asesor'),
    authorizedBranchIds: Array.isArray(raw.authorizedBranchIds)
      ? (raw.authorizedBranchIds as string[])
      : ['sede-buga'],
    isActive: typeof raw.isActive === 'boolean' ? raw.isActive : row.isActive,
    isDeleted: typeof raw.isDeleted === 'boolean' ? raw.isDeleted : row.isDeleted,
    createdAt: String(raw.createdAt || row.createdAt.toISOString()),
  };
}

export async function listAllUsers(): Promise<StoredUserRecord[]> {
  try {
    const rows = await db.select().from(users);
    return rows.map(rowToUser);
  } catch (error) {
    console.error('Database error listing users:', error);
    throw new Error('Failed to load users', { cause: error });
  }
}

export async function getUserById(id: string): Promise<StoredUserRecord | null> {
  try {
    const rows = await db.select().from(users).where(eq(users.id, id)).limit(1);
    return rows[0] ? rowToUser(rows[0]) : null;
  } catch (error) {
    console.error('Database error getting user by id:', error);
    throw new Error('Failed to load user', { cause: error });
  }
}

export async function getUserByUid(uid: string): Promise<StoredUserRecord | null> {
  try {
    const rows = await db.select().from(users).where(eq(users.uid, uid)).limit(1);
    return rows[0] ? rowToUser(rows[0]) : null;
  } catch (error) {
    console.error('Database error getting user by uid:', error);
    throw new Error('Failed to load user', { cause: error });
  }
}

export async function findUserByIdentifier(identifier: string): Promise<StoredUserRecord | null> {
  const term = identifier.toLowerCase().trim();
  if (!term) return null;
  try {
    const all = await listAllUsers();
    const exactEmailOrDoc = all.find(
      (u) =>
        u.email.toLowerCase() === term ||
        (u.documentNumber && u.documentNumber.toLowerCase().trim() === term)
    );
    if (exactEmailOrDoc) return exactEmailOrDoc;

    const byName = all.find((u) => u.fullName.toLowerCase().includes(term));
    return byName || null;
  } catch (error) {
    console.error('Database error finding user by identifier:', error);
    throw new Error('Failed to find user', { cause: error });
  }
}

export async function upsertUserDocument(
  id: string,
  patch: Record<string, unknown>,
  merge = false
): Promise<StoredUserRecord> {
  try {
    const existing = await getUserById(id);
    const merged = mergeDocumentData(existing, patch, merge);
    const email = String(merged.email || existing?.email || '').toLowerCase().trim();
    const uid = String(merged.firebaseUid || existing?.firebaseUid || id).trim() || id;
    const fullName = String(merged.fullName || existing?.fullName || 'Usuario');
    const documentNumber = String(merged.documentNumber ?? existing?.documentNumber ?? '');
    const role = String(merged.role || existing?.role || 'asesor');
    const isActive =
      typeof merged.isActive === 'boolean' ? merged.isActive : (existing?.isActive ?? true);
    const isDeleted =
      typeof merged.isDeleted === 'boolean' ? merged.isDeleted : (existing?.isDeleted ?? false);

    const payload = (sanitizePayload({
      ...merged,
      id,
      firebaseUid: uid,
      email,
      fullName,
      documentNumber,
      role,
      isActive,
      isDeleted,
      createdAt: String(merged.createdAt || existing?.createdAt || new Date().toISOString()),
    }) || {}) as Record<string, unknown>;

    const [saved] = await db
      .insert(users)
      .values({
        id,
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
      })
      .returning();

    return rowToUser(saved);
  } catch (error) {
    console.error('Database error upserting user:', error);
    throw new Error('Failed to save user', { cause: error });
  }
}

/**
 * Sincroniza de forma atómica un usuario autenticado con Firebase Google Auth usando uid único.
 */
export async function reconcileGoogleUser(params: {
  uid: string;
  email: string;
  displayName?: string;
  branchIds?: string[];
}): Promise<StoredUserRecord | null> {
  const emailLower = params.email.toLowerCase().trim();
  const isOwner = emailLower === OWNER_EMAIL;
  const now = new Date().toISOString();

  try {
    // 1. Buscar por uid o id
    const byUid = await getUserByUid(params.uid);
    if (byUid) {
      if ((!byUid.isActive || byUid.isDeleted) && !isOwner) return null;
      return await upsertUserDocument(byUid.id, { lastLoginAt: now }, true);
    }

    const byId = await getUserById(params.uid);
    if (byId) {
      if ((!byId.isActive || byId.isDeleted) && !isOwner) return null;
      return await upsertUserDocument(byId.id, { firebaseUid: params.uid, lastLoginAt: now }, true);
    }

    // 2. Buscar por email normalizado en la tabla de usuarios
    const rows = await db
      .select()
      .from(users)
      .where(sql`lower(trim(${users.email})) = ${emailLower}`)
      .limit(1);

    if (rows[0]) {
      const existing = rowToUser(rows[0]);
      if ((!existing.isActive || existing.isDeleted) && !isOwner) return null;
      try {
        return await upsertUserDocument(
          existing.id,
          { firebaseUid: params.uid, lastLoginAt: now },
          true
        );
      } catch (conflictErr) {
        // Si dos solicitudes simultáneas ya actualizaron el uid, devolver el registro actualizado
        const refreshed = await getUserById(existing.id);
        if (refreshed) return refreshed;
        throw conflictErr;
      }
    }

    // 3. Si no está registrado y no es el dueño principal, denegar acceso
    if (!isOwner) {
      return null;
    }

    // 4. Crear o actualizar atómicamente el registro del propietario por uid
    const defaultAdmin = buildDefaultAdminUser(params.branchIds);
    const ownerPayload: Record<string, unknown> = {
      ...defaultAdmin,
      id: params.uid,
      firebaseUid: params.uid,
      fullName: params.displayName || defaultAdmin.fullName,
      email: emailLower,
      createdAt: now,
      lastLoginAt: now,
    };

    const [created] = await db
      .insert(users)
      .values({
        id: params.uid,
        uid: params.uid,
        email: emailLower,
        fullName: String(ownerPayload.fullName),
        documentNumber: String(ownerPayload.documentNumber),
        role: 'administrador',
        isActive: true,
        isDeleted: false,
        data: ownerPayload,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: users.uid,
        set: {
          email: emailLower,
          fullName: String(ownerPayload.fullName),
          data: ownerPayload,
          updatedAt: new Date(),
        },
      })
      .returning();

    return rowToUser(created);
  } catch (error) {
    console.error('Database error reconciling Google user:', error);
    throw new Error('Failed to authenticate user', { cause: error });
  }
}

export async function deleteUserById(id: string): Promise<boolean> {
  try {
    const deleted = await db.delete(users).where(eq(users.id, id)).returning({ id: users.id });
    return deleted.length > 0;
  } catch (error) {
    console.error('Database error deleting user:', error);
    throw new Error('Failed to delete user', { cause: error });
  }
}

export async function ensureInitialOwnerIfUsersEmpty(branchIds: string[] = ['sede-buga']): Promise<StoredUserRecord | null> {
  try {
    const existing = await db.select({ id: users.id }).from(users).limit(1);
    if (existing.length > 0) return null;
    const admin = buildDefaultAdminUser(branchIds);
    return await upsertUserDocument(admin.id, admin, false);
  } catch (error) {
    console.error('Database error bootstrapping initial owner:', error);
    throw new Error('Failed to bootstrap initial admin', { cause: error });
  }
}

export interface LookupUserCandidate {
  id: string;
  firebaseUid?: string;
  email?: string;
  documentNumber?: string;
  fullName?: string;
  phone?: string;
  isActive?: boolean;
  isDeleted?: boolean;
}

/**
 * Normaliza un correo electrónico eliminando espacios accidentales y pasándolo a minúsculas.
 */
export function normalizeEmailIdentifier(value: unknown): string {
  return String(value ?? '')
    .toLowerCase()
    .replace(/\s+/g, '')
    .trim();
}

/**
 * Normaliza un número de documento / cédula dejando solo caracteres alfanuméricos
 * (y sin prefijos comunes como C.C., CC, NIT, TI, CE).
 * Ej: "C.C. 1.115.069.269" -> "1115069269", "7.700.068" -> "7700068"
 */
export function normalizeDocumentIdentifier(value: unknown): string {
  const raw = String(value ?? '')
    .toLowerCase()
    .trim()
    .replace(/^(c\.?\s*c\.?|nit|t\.?\s*i\.?|c\.?\s*e\.?)\s*[:#-]?\s*/i, '');
  return raw.replace(/[^a-z0-9]/g, '');
}

/**
 * Normaliza un número telefónico dejando solo dígitos y removiendo el prefijo país +57 si viene con 12 dígitos.
 */
export function normalizePhoneDigits(value: unknown): string {
  const digits = String(value ?? '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('57')) {
    return digits.slice(2);
  }
  return digits;
}

/**
 * Normaliza texto para comparación tolerante a tildes, mayúsculas y espacios repetidos.
 */
export function normalizeSearchText(value: unknown): string {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function prioritizeCandidates<T extends LookupUserCandidate>(candidates: T[]): T[] {
  return [...candidates].sort((a, b) => {
    const score = (u: LookupUserCandidate) => {
      if (!u.isDeleted && u.isActive !== false) return 0;
      if (!u.isDeleted) return 1;
      return 2;
    };
    return score(a) - score(b);
  });
}

/**
 * Busca un usuario registrado por correo electrónico, número de cédula (con o sin puntos/espacios),
 * teléfono o nombre completo (tolerante a tildes). Prioriza siempre cuentas activas no eliminadas.
 */
export function matchUserByIdentifier<T extends LookupUserCandidate>(
  allUsers: T[],
  identifier: string
): T | null {
  const rawTerm = String(identifier ?? '').trim();
  if (!rawTerm) return null;

  const prioritized = prioritizeCandidates(allUsers);
  const emailTerm = normalizeEmailIdentifier(rawTerm);
  const docTerm = normalizeDocumentIdentifier(rawTerm);
  const phoneTerm = normalizePhoneDigits(rawTerm);
  const textTerm = normalizeSearchText(rawTerm);

  // 1. Coincidencia exacta por correo electrónico
  const byEmail = prioritized.find(
    (u) => emailTerm.length > 0 && normalizeEmailIdentifier(u.email) === emailTerm
  );
  if (byEmail) return byEmail;

  // 2. Coincidencia exacta por número de cédula / documento (ignorando puntos, guiones, espacios y prefijo C.C.)
  if (docTerm.length >= 4) {
    const byDoc = prioritized.find((u) => {
      const candidateDoc = normalizeDocumentIdentifier(u.documentNumber);
      return candidateDoc.length > 0 && candidateDoc === docTerm;
    });
    if (byDoc) return byDoc;
  }

  // 3. Coincidencia exacta por teléfono registrado (solo si se ingresan al menos 7 dígitos y no es correo)
  if (!rawTerm.includes('@') && phoneTerm.length >= 7 && /^\+?[\d\s()-]+$/.test(rawTerm)) {
    const byPhone = prioritized.find((u) => {
      const candidatePhone = normalizePhoneDigits(u.phone);
      return candidatePhone.length >= 7 && candidatePhone === phoneTerm;
    });
    if (byPhone) return byPhone;
  }

  // 4. Coincidencia por nombre completo (tolerante a tildes y espacios)
  if (textTerm.length >= 3) {
    const exactName = prioritized.find((u) => normalizeSearchText(u.fullName) === textTerm);
    if (exactName) return exactName;

    const partialName = prioritized.find((u) =>
      normalizeSearchText(u.fullName).includes(textTerm)
    );
    if (partialName) return partialName;
  }

  return null;
}

/**
 * Busca un usuario registrado a partir de una cuenta Google autenticada (uid o correo).
 * Prioriza cuentas activas no eliminadas.
 */
export function matchUserByGoogleIdentity<T extends LookupUserCandidate>(
  allUsers: T[],
  params: { uid: string; email: string }
): T | null {
  const prioritized = prioritizeCandidates(allUsers);
  const uid = String(params.uid ?? '').trim();
  const emailNorm = normalizeEmailIdentifier(params.email);

  if (uid) {
    const byUidOrId = prioritized.find((u) => u.firebaseUid === uid || u.id === uid);
    if (byUidOrId) return byUidOrId;
  }

  if (emailNorm) {
    const byEmail = prioritized.find((u) => normalizeEmailIdentifier(u.email) === emailNorm);
    if (byEmail) return byEmail;
  }

  return null;
}

import React, { createContext, useContext, useEffect, useState, useCallback, useRef } from 'react';
import {
  onAuthStateChanged,
  User as FirebaseUser,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  GoogleAuthProvider,
  signOut,
} from 'firebase/auth';
import { auth } from '../services/firebase';
import {
  collection,
  db,
  deleteDoc,
  doc,
  getStoredSessionToken,
  onSnapshot,
  setDoc,
  setStoredSessionToken,
  updateDoc,
} from '../services/sqlRealtimeClient';
import {
  ColmenaUser,
  UserRole,
  Branch,
  ReceiptConfig,
  DEFAULT_BRANCH_PRINT_CONFIG,
} from '../types';
import { canUserAccessBranch, canUserAccessModule, normalizeUserRole } from '../utils/auth';
import { estimateDataUrlSizeBytes } from '../utils/imageUtils';
import {
  preserveBranchDocumentFromFirestore,
  reconcileSessionUserWithFirestore,
} from '../utils/dataPreservationUtils';

interface AuthContextType {
  firebaseUser: FirebaseUser | null;
  currentUser: ColmenaUser | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  branches: Branch[];
  currentBranch: Branch | null;
  authorizedBranches: Branch[];
  setCurrentBranchId: (branchId: string) => void;
  allUsers: ColmenaUser[];
  loginGoogle: () => Promise<void>;
  loginWithIdentifier: (identifier: string, password?: string) => Promise<void>;
  loginAsStaffProfile: (user: ColmenaUser) => void;
  logout: () => Promise<void>;
  bootstrapFirstAdmin: (params: {
    fullName: string;
    documentNumber: string;
    email: string;
  }) => Promise<void>;
  createNewUser: (data: {
    fullName: string;
    documentNumber: string;
    email: string;
    role: UserRole;
    authorizedBranchIds: string[];
    phone?: string;
  }) => Promise<void>;
  updateUserData: (
    userId: string,
    data: Partial<Pick<ColmenaUser, 'fullName' | 'documentNumber' | 'role' | 'authorizedBranchIds' | 'phone'>>
  ) => Promise<void>;
  toggleUserActiveStatus: (userId: string, currentStatus: boolean) => Promise<void>;
  softDeleteUser: (userId: string, reason?: string) => Promise<void>;
  restoreUser: (userId: string) => Promise<void>;
  permanentDeleteUser: (userId: string) => Promise<void>;
  createNewBranch: (branchData: Omit<Branch, 'id'>) => Promise<string>;
  updateBranchData: (branchId: string, branchData: Partial<Branch>) => Promise<void>;
  canAccess: (moduleName: string) => boolean;
}

const AuthContext = createContext<AuthContextType | null>(null);

export const DEFAULT_RECEIPT_CONFIG: ReceiptConfig = {
  headerText: 'SISTEMA COLMENA RESTAURANTE',
  footerText: '¡Gracias por su visita! Restrepo (Valle). Propina voluntaria según Ley 1935 de 2018.',
  resolutionDian: 'Resolución DIAN No. 18764000129 de 2026',
  resolutionDate: '2026-01-15',
  prefix: 'RES-',
  currentNumber: 101,
  showTax: true,
  showTip: true,
};

export const INITIAL_BRANCHES: Branch[] = [
  {
    id: 'sede-buga',
    name: 'Sede Principal — Restrepo (Valle)',
    nit: '901.458.920-4',
    address: 'Restrepo, Valle del Cauca, Colombia',
    phone: '+57 (602) 237-4589',
    city: 'Restrepo (Valle)',
    taxRate: 0.08,
    isActive: true,
    status: 'activa',
    notes: 'Sede principal restaurante y barra con atención de mesas y domicilios en Restrepo.',
    receiptConfig: {
      ...DEFAULT_RECEIPT_CONFIG,
      prefix: 'RES-',
    },
    printConfig: DEFAULT_BRANCH_PRINT_CONFIG,
    createdAt: new Date().toISOString(),
  },
];

export const DEFAULT_ADMIN_USER: ColmenaUser = {
  id: 'usr-admin-principal',
  firebaseUid: 'admin-seed-uid',
  fullName: 'Juan David Santos Tamayo',
  documentNumber: '1115069269',
  email: 'juan.santos.ieci@gmail.com',
  role: 'administrador',
  authorizedBranchIds: ['sede-buga'],
  isActive: true,
  createdAt: new Date().toISOString(),
  lastLoginAt: new Date().toISOString(),
  phone: '31546040990',
};

function mapBranchesFromRaw(rawList: Array<Record<string, unknown>>): Branch[] {
  return rawList.map((raw) =>
    preserveBranchDocumentFromFirestore(raw, String(raw.id || 'sede-buga'), {
      receiptConfig: {
        ...DEFAULT_RECEIPT_CONFIG,
        prefix: 'RES-',
      },
      printConfig: DEFAULT_BRANCH_PRINT_CONFIG,
    })
  );
}

async function parseAuthApiResponse<T>(
  res: Response,
  fallback404Or403Message: string
): Promise<T> {
  const contentType = res.headers.get('content-type') || '';
  const isJson = contentType.toLowerCase().includes('application/json');

  if (!isJson) {
    throw new Error(
      'No se pudo conectar con el servidor de Cloud SQL desde esta dirección. Verifica que estés abriendo la versión publicada actualizada o recarga la página.'
    );
  }

  const body = (await res.json().catch(() => null)) as (Record<string, unknown> & T) | null;
  if (!res.ok) {
    if (res.status >= 500) {
      throw new Error(
        (typeof body?.error === 'string' && body.error) ||
          'Error temporal conectando con Cloud SQL. Intenta nuevamente en unos segundos.'
      );
    }
    throw new Error(
      (typeof body?.error === 'string' && body.error) || fallback404Or403Message
    );
  }

  if (!body) {
    throw new Error('Respuesta vacía del servidor al iniciar sesión. Intenta nuevamente.');
  }

  return body as T;
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [firebaseUser, setFirebaseUser] = useState<FirebaseUser | null>(null);
  const [currentUser, setCurrentUser] = useState<ColmenaUser | null>(() => {
    try {
      const saved = localStorage.getItem('colmena_logged_user');
      return saved ? JSON.parse(saved) : null;
    } catch {
      return null;
    }
  });
  const [hasSessionToken, setHasSessionToken] = useState<boolean>(() => Boolean(getStoredSessionToken()));
  const [branches, setBranches] = useState<Branch[]>(INITIAL_BRANCHES);
  const [currentBranchId, setCurrentBranchId] = useState<string>('sede-buga');
  const [allUsers, setAllUsers] = useState<ColmenaUser[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const googleExchangeInFlightRef = useRef<Promise<{ user: ColmenaUser; sessionToken: string }> | null>(null);

  const saveUserSession = useCallback((user: ColmenaUser, sessionToken?: string) => {
    if (sessionToken) {
      setStoredSessionToken(sessionToken);
      setHasSessionToken(true);
    }
    setCurrentUser(user);
    try {
      localStorage.setItem('colmena_logged_user', JSON.stringify(user));
    } catch (e) {
      console.warn('Could not save user session', e);
    }
  }, []);

  const clearUserSession = useCallback(() => {
    setStoredSessionToken(null);
    setHasSessionToken(false);
    setCurrentUser(null);
    try {
      localStorage.removeItem('colmena_logged_user');
    } catch (e) {
      console.warn('Could not remove user session', e);
    }
  }, []);

  // 1. Validar / restaurar sesión en Cloud SQL al iniciar
  useEffect(() => {
    let active = true;
    const safetyTimer = setTimeout(() => {
      if (active) setIsLoading(false);
    }, 1500);

    async function restoreSession() {
      try {
        // Cargar metadatos públicos de sucursales para la pantalla de login
        const metaRes = await fetch('/api/public/login-meta');
        if (active && metaRes.ok) {
          const meta = (await metaRes.json()) as { branches?: Array<Record<string, unknown>> };
          if (Array.isArray(meta.branches) && meta.branches.length > 0) {
            setBranches(mapBranchesFromRaw(meta.branches));
          }
        }
      } catch {
        // Ignorar si red aún está inicializando
      }

      const existingToken = getStoredSessionToken();
      if (existingToken) {
        try {
          const res = await fetch('/api/auth/session', {
            headers: { Authorization: `Bearer ${existingToken}` },
          });
          if (active && res.ok) {
            const data = (await res.json()) as { user: ColmenaUser };
            if (data?.user) {
              saveUserSession(data.user, existingToken);
            }
          } else if (active && res.status === 401) {
            clearUserSession();
          }
        } catch {
          // Mantener sesión en caso de corte temporal
        }
      } else {
        // Migración transparente: si el terminal tenía un usuario guardado antes de Cloud SQL,
        // renovar automáticamente su token de sesión en PostgreSQL
        try {
          const savedRaw = localStorage.getItem('colmena_logged_user');
          if (savedRaw) {
            const parsed = JSON.parse(savedRaw) as ColmenaUser;
            const identifier = parsed?.email || parsed?.documentNumber;
            if (identifier) {
              const res = await fetch('/api/auth/login-identifier', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ identifier }),
              });
              if (active && res.ok) {
                const data = (await res.json()) as { user: ColmenaUser; sessionToken: string };
                saveUserSession(data.user, data.sessionToken);
              } else if (active) {
                clearUserSession();
              }
            }
          }
        } catch {
          // ignore
        }
      }

      if (active) setIsLoading(false);
    }

    void restoreSession();

    const exchangeFirebaseUser = async (fbUser: FirebaseUser) => {
      if (googleExchangeInFlightRef.current) {
        return await googleExchangeInFlightRef.current;
      }
      const task = (async () => {
        const idToken = await fbUser.getIdToken(true);
        const res = await fetch('/api/auth/google', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
        });
        if (!res.ok && res.status === 403) {
          await signOut(auth).catch(() => {});
          clearUserSession();
        }
        return await parseAuthApiResponse<{ user: ColmenaUser; sessionToken: string }>(
          res,
          'Acceso no autorizado. Este correo electrónico no está autorizado en Sistema Colmena.'
        );
      })();

      googleExchangeInFlightRef.current = task;
      try {
        return await task;
      } finally {
        if (googleExchangeInFlightRef.current === task) {
          googleExchangeInFlightRef.current = null;
        }
      }
    };

    // Procesar resultado si regresó de un signInWithRedirect (navegadores con bloqueo de popups)
    void getRedirectResult(auth)
      .then(async (redirectRes) => {
        if (!active || !redirectRes?.user || getStoredSessionToken()) return;
        const data = await exchangeFirebaseUser(redirectRes.user);
        if (active) {
          saveUserSession(data.user, data.sessionToken);
        }
      })
      .catch((err) => {
        console.warn('Google redirect result note:', err);
      });

    // Escuchar sesión Google de Firebase Auth si está activa
    const unsubscribeAuth = onAuthStateChanged(
      auth,
      async (fbUser) => {
        if (!active) return;
        setFirebaseUser(fbUser);
        if (fbUser && !getStoredSessionToken() && !googleExchangeInFlightRef.current) {
          try {
            const data = await exchangeFirebaseUser(fbUser);
            if (active) {
              saveUserSession(data.user, data.sessionToken);
            }
          } catch (err) {
            console.warn('Google session sync warning:', err);
          }
        }
      },
      (error) => {
        console.warn('Firebase auth state listener warning:', error);
      }
    );

    return () => {
      active = false;
      clearTimeout(safetyTimer);
      unsubscribeAuth();
    };
  }, [clearUserSession, saveUserSession]);

  // 2. Suscripción en tiempo real (WebSocket + Cloud SQL) a Sucursales y Usuarios una vez autenticado
  useEffect(() => {
    if (!currentUser || !hasSessionToken) return;

    const unsubBranches = onSnapshot(
      collection(db, 'branches'),
      (snap) => {
        const rawList: Array<Record<string, unknown>> = [];
        snap.forEach((d) => rawList.push({ ...d.data(), id: d.id }));
        if (rawList.length > 0) {
          setBranches(mapBranchesFromRaw(rawList));
        }
      },
      (error) => console.warn('Aviso sincronizando sucursales:', error)
    );

    const unsubUsers = onSnapshot(
      collection(db, 'users'),
      (snap) => {
        const list: ColmenaUser[] = [];
        snap.forEach((d) => list.push({ ...d.data(), id: d.id } as ColmenaUser));
        if (list.length > 0) {
          const sorted = list.sort((a, b) => (a.fullName || '').localeCompare(b.fullName || ''));
          setAllUsers(sorted);
          setCurrentUser((prev) => {
            if (!prev) return prev;
            const reconciled = reconcileSessionUserWithFirestore(prev, sorted);
            if (reconciled && JSON.stringify(reconciled) !== JSON.stringify(prev)) {
              try {
                localStorage.setItem('colmena_logged_user', JSON.stringify(reconciled));
              } catch {
                // ignore storage errors
              }
            }
            return reconciled;
          });
        }
      },
      (error) => console.warn('Aviso sincronizando usuarios:', error)
    );

    return () => {
      unsubBranches();
      unsubUsers();
    };
  }, [currentUser?.id, hasSessionToken]);

  // Determinar sucursal actual y sucursales autorizadas
  const authorizedBranches = branches.filter((b) => {
    if (!currentUser) return true;
    return canUserAccessBranch(currentUser, b.id);
  });

  const currentBranch =
    branches.find((b) => b.id === currentBranchId) ||
    authorizedBranches[0] ||
    branches[0] ||
    null;

  const handleSetCurrentBranchId = (branchId: string) => {
    if (!currentUser || canUserAccessBranch(currentUser, branchId)) {
      setCurrentBranchId(branchId);
    } else {
      throw new Error('No tienes permisos autorizados para acceder a esta sucursal.');
    }
  };

  // Iniciar sesión con Google (verificado en backend via firebase-admin + PostgreSQL)
  const loginGoogle = async () => {
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });

    let fbUser: FirebaseUser;
    try {
      const result = await signInWithPopup(auth, provider);
      fbUser = result.user;
    } catch (popupErr: any) {
      const code = String(popupErr?.code || '');
      if (code === 'auth/popup-blocked') {
        const isStandalone = typeof window !== 'undefined' && window.self === window.top;
        if (isStandalone) {
          await signInWithRedirect(auth, provider);
          return;
        }
        throw new Error(
          'El navegador bloqueó la ventana emergente de Google. Permite ventanas emergentes o ingresa con tu correo/cédula arriba.'
        );
      }
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        throw new Error('Se cerró la ventana de Google antes de completar el inicio de sesión.');
      }
      if (code === 'auth/unauthorized-domain') {
        throw new Error(
          'Este dominio no permite ventana de Google Auth; ingresa directamente con tu correo registrado o número de cédula en el campo superior.'
        );
      }
      throw new Error(
        popupErr?.message ||
          'No se pudo iniciar sesión con Google. Puedes ingresar directamente con tu correo o cédula arriba.'
      );
    }

    const exchangeTask = (async () => {
      const idToken = await fbUser.getIdToken(true);
      const res = await fetch('/api/auth/google', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
      });

      if (!res.ok) {
        await signOut(auth).catch(() => {});
      }

      return await parseAuthApiResponse<{ user: ColmenaUser; sessionToken: string }>(
        res,
        'Acceso no autorizado. Este correo electrónico no está autorizado en Sistema Colmena.'
      );
    })();

    googleExchangeInFlightRef.current = exchangeTask;
    let data: { user: ColmenaUser; sessionToken: string };
    try {
      data = await exchangeTask;
    } finally {
      if (googleExchangeInFlightRef.current === exchangeTask) {
        googleExchangeInFlightRef.current = null;
      }
    }

    saveUserSession(data.user, data.sessionToken);
    if (
      data.user.authorizedBranchIds &&
      data.user.authorizedBranchIds.length > 0 &&
      !data.user.authorizedBranchIds.includes(currentBranchId)
    ) {
      setCurrentBranchId(data.user.authorizedBranchIds[0]);
    }
  };

  // Iniciar sesión con Correo o Número de Cédula (validado en Cloud SQL PostgreSQL)
  const loginWithIdentifier = async (identifier: string): Promise<void> => {
    const term = identifier.trim();
    if (!term) throw new Error('Ingresa un correo electrónico o número de cédula.');

    const res = await fetch('/api/auth/login-identifier', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: term }),
    });

    const data = await parseAuthApiResponse<{ user: ColmenaUser; sessionToken: string }>(
      res,
      'Usuario no registrado en el sistema. Debe estar registrado en el módulo de usuarios por un administrador.'
    );
    saveUserSession(data.user, data.sessionToken);
    if (
      data.user.authorizedBranchIds &&
      data.user.authorizedBranchIds.length > 0 &&
      !data.user.authorizedBranchIds.includes(currentBranchId)
    ) {
      setCurrentBranchId(data.user.authorizedBranchIds[0]);
    }
  };

  // Cambio rápido de perfil del equipo (emite token de sesión válido para el perfil)
  const loginAsStaffProfile = (user: ColmenaUser) => {
    const identifier = user.email || user.documentNumber || user.fullName;
    void loginWithIdentifier(identifier).catch(() => {
      saveUserSession(user);
      if (user.authorizedBranchIds.length > 0 && !user.authorizedBranchIds.includes(currentBranchId)) {
        setCurrentBranchId(user.authorizedBranchIds[0]);
      }
    });
  };

  // Cerrar sesión
  const logout = async () => {
    try {
      await signOut(auth);
    } catch (e) {
      console.warn('Signout note:', e);
    }
    setFirebaseUser(null);
    clearUserSession();
  };

  // Registrar el Primer Administrador si la base está vacía
  const bootstrapFirstAdmin = async ({
    fullName,
    documentNumber,
    email,
  }: {
    fullName: string;
    documentNumber: string;
    email: string;
  }) => {
    const res = await fetch('/api/auth/bootstrap-admin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fullName, documentNumber, email }),
    });

    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody?.error || 'No se pudo registrar el administrador inicial.');
    }

    const data = (await res.json()) as { user: ColmenaUser; sessionToken: string };
    saveUserSession(data.user, data.sessionToken);
    setAllUsers((prev) =>
      [...prev.filter((u) => u.id !== data.user.id), data.user].sort((a, b) =>
        (a.fullName || '').localeCompare(b.fullName || '')
      )
    );
  };

  // Crear nuevo usuario (Administrador)
  const createNewUser = async (data: {
    fullName: string;
    documentNumber: string;
    email: string;
    role: UserRole;
    authorizedBranchIds: string[];
    phone?: string;
  }) => {
    const newId = `usr-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
    const userDoc: ColmenaUser = {
      id: newId,
      firebaseUid: `pending-auth-${newId}`,
      fullName: data.fullName.trim(),
      documentNumber: data.documentNumber.trim(),
      email: data.email.toLowerCase().trim(),
      role: data.role,
      authorizedBranchIds: data.authorizedBranchIds,
      isActive: true,
      createdAt: new Date().toISOString(),
      phone: data.phone?.trim() || '',
    };

    await setDoc(doc(db, 'users', newId), userDoc as unknown as Record<string, unknown>);
    setAllUsers((prev) =>
      [...prev.filter((u) => u.id !== newId), userDoc].sort((a, b) =>
        (a.fullName || '').localeCompare(b.fullName || '')
      )
    );
  };

  // Actualizar datos de usuario
  const updateUserData = async (
    userId: string,
    data: Partial<Pick<ColmenaUser, 'fullName' | 'documentNumber' | 'role' | 'authorizedBranchIds' | 'phone'>>
  ) => {
    await updateDoc(doc(db, 'users', userId), {
      ...data,
      updatedAt: new Date().toISOString(),
    });

    setAllUsers((prev) =>
      prev
        .map((u) => (u.id === userId ? { ...u, ...data } : u))
        .sort((a, b) => (a.fullName || '').localeCompare(b.fullName || ''))
    );

    if (currentUser && currentUser.id === userId) {
      setCurrentUser((prev) => {
        if (!prev) return null;
        const updated = { ...prev, ...data };
        try {
          localStorage.setItem('colmena_logged_user', JSON.stringify(updated));
        } catch {
          // ignore storage errors
        }
        return updated;
      });
    }
  };

  // Activar o desactivar usuario
  const toggleUserActiveStatus = async (userId: string, currentStatus: boolean) => {
    await updateDoc(doc(db, 'users', userId), {
      isActive: !currentStatus,
      updatedAt: new Date().toISOString(),
    });

    setAllUsers((prev) =>
      prev.map((u) => (u.id === userId ? { ...u, isActive: !currentStatus } : u))
    );

    if (currentUser && currentUser.id === userId) {
      setCurrentUser((prev) => (prev ? { ...prev, isActive: !currentStatus } : null));
    }
  };

  // Mover usuario a la papelera
  const softDeleteUser = async (userId: string, reason: string = 'Eliminado por error o retiro') => {
    const userToDelete = allUsers.find((u) => u.id === userId);
    if (!userToDelete) throw new Error('Usuario no encontrado.');

    if (currentUser && currentUser.id === userId) {
      throw new Error('No puedes eliminar tu propio usuario en sesión activa.');
    }

    if (normalizeUserRole(userToDelete.role) === 'administrador') {
      const activeAdmins = allUsers.filter(
        (u) => normalizeUserRole(u.role) === 'administrador' && !u.isDeleted && u.isActive
      );
      if (activeAdmins.length <= 1) {
        throw new Error('No puedes eliminar al único Administrador activo del sistema.');
      }
    }

    const now = new Date().toISOString();
    await updateDoc(doc(db, 'users', userId), {
      isDeleted: true,
      deletedAt: now,
      deletedBy: currentUser?.fullName || 'Administrador',
      deleteReason: reason.trim() || 'Eliminado desde administración',
      isActive: false,
      updatedAt: now,
    });

    setAllUsers((prev) =>
      prev.map((u) =>
        u.id === userId
          ? {
              ...u,
              isDeleted: true,
              deletedAt: now,
              deletedBy: currentUser?.fullName || 'Administrador',
              deleteReason: reason.trim() || 'Eliminado desde administración',
              isActive: false,
            }
          : u
      )
    );
  };

  // Restablecer usuario eliminado desde la papelera
  const restoreUser = async (userId: string) => {
    const userToRestore = allUsers.find((u) => u.id === userId);
    if (!userToRestore) throw new Error('Usuario no encontrado.');

    const now = new Date().toISOString();
    await updateDoc(doc(db, 'users', userId), {
      isDeleted: false,
      deletedAt: null,
      deletedBy: null,
      deleteReason: null,
      isActive: true,
      updatedAt: now,
    });

    setAllUsers((prev) =>
      prev.map((u) =>
        u.id === userId
          ? {
              ...u,
              isDeleted: false,
              deletedAt: undefined,
              deletedBy: undefined,
              deleteReason: undefined,
              isActive: true,
            }
          : u
      )
    );
  };

  // Eliminación definitiva en Cloud SQL
  const permanentDeleteUser = async (userId: string) => {
    const userToDelete = allUsers.find((u) => u.id === userId);
    if (!userToDelete) throw new Error('Usuario no encontrado.');

    if (currentUser && currentUser.id === userId) {
      throw new Error('No puedes eliminar tu propio usuario en sesión activa.');
    }

    if (normalizeUserRole(userToDelete.role) === 'administrador') {
      const activeAdmins = allUsers.filter(
        (u) => normalizeUserRole(u.role) === 'administrador' && !u.isDeleted && u.isActive
      );
      if (activeAdmins.length <= 1) {
        throw new Error('No puedes eliminar al único Administrador del sistema.');
      }
    }

    await deleteDoc(doc(db, 'users', userId));
    setAllUsers((prev) => prev.filter((u) => u.id !== userId));
  };

  // Crear nueva sucursal
  const createNewBranch = async (branchData: Omit<Branch, 'id'>): Promise<string> => {
    const slug = (branchData.name || 'sucursal')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]/g, '-')
      .replace(/-+/g, '-')
      .slice(0, 18);
    const branchId = `sede-${slug}-${Date.now().toString().slice(-5)}`;

    if (branchData.logoUrl && estimateDataUrlSizeBytes(branchData.logoUrl) > 350_000) {
      throw new Error(
        'El archivo del logotipo es demasiado pesado para la base de datos (límite 350 KB). Por favor carga una imagen más ligera o deja que el sistema la comprima automáticamente.'
      );
    }

    const newBranch: Branch = {
      name: branchData.name.trim(),
      nit: branchData.nit.trim(),
      address: branchData.address.trim(),
      phone: branchData.phone.trim(),
      city: branchData.city?.trim() || 'Restrepo (Valle)',
      taxRate:
        typeof branchData.taxRate === 'number'
          ? branchData.taxRate
          : branchData.receiptConfig?.showTax === false
          ? 0
          : 0.08,
      isActive: branchData.isActive ?? true,
      status: (branchData.isActive ?? true) ? 'activa' : 'inactiva',
      logoUrl: branchData.logoUrl || '',
      notes: branchData.notes?.trim() || '',
      receiptConfig: branchData.receiptConfig || DEFAULT_RECEIPT_CONFIG,
      printConfig: branchData.printConfig || DEFAULT_BRANCH_PRINT_CONFIG,
      id: branchId,
      createdAt: new Date().toISOString(),
    };

    const cleanDoc: Record<string, unknown> = {};
    Object.entries(newBranch).forEach(([key, val]) => {
      if (val !== undefined) cleanDoc[key] = val;
    });

    await setDoc(doc(db, 'branches', branchId), cleanDoc, { merge: true });
    setBranches((prev) => [...prev.filter((b) => b.id !== branchId), newBranch]);
    return branchId;
  };

  // Actualizar sucursal
  const updateBranchData = async (branchId: string, branchData: Partial<Branch>) => {
    const { id: _ignoreId, createdAt: _ignoreCreatedAt, ...allowedUpdates } = branchData;

    if (allowedUpdates.logoUrl && estimateDataUrlSizeBytes(allowedUpdates.logoUrl) > 350_000) {
      throw new Error(
        'El archivo del logotipo es demasiado pesado para la base de datos (límite 350 KB). Por favor carga una imagen más ligera o deja que el sistema la comprima automáticamente.'
      );
    }

    const payload: Record<string, unknown> = {
      ...allowedUpdates,
      updatedAt: new Date().toISOString(),
    };

    if ('isActive' in allowedUpdates) {
      payload.status = allowedUpdates.isActive ? 'activa' : 'inactiva';
    }

    const cleanPayload: Record<string, unknown> = {};
    Object.entries(payload).forEach(([key, val]) => {
      if (val !== undefined) cleanPayload[key] = val;
    });

    await setDoc(doc(db, 'branches', branchId), cleanPayload, { merge: true });
    setBranches((prev) =>
      prev.map((b) => (b.id === branchId ? { ...b, ...cleanPayload } : b))
    );
  };

  const canAccess = useCallback(
    (moduleName: string): boolean => {
      if (!currentUser) return false;
      return canUserAccessModule(currentUser.role, moduleName);
    },
    [currentUser]
  );

  return (
    <AuthContext.Provider
      value={{
        firebaseUser,
        currentUser,
        isAuthenticated: Boolean(currentUser && hasSessionToken),
        isLoading,
        branches,
        currentBranch,
        authorizedBranches,
        setCurrentBranchId: handleSetCurrentBranchId,
        allUsers,
        loginGoogle,
        loginWithIdentifier,
        loginAsStaffProfile,
        logout,
        bootstrapFirstAdmin,
        createNewUser,
        updateUserData,
        toggleUserActiveStatus,
        softDeleteUser,
        restoreUser,
        permanentDeleteUser,
        createNewBranch,
        updateBranchData,
        canAccess,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth debe usarse dentro de un AuthProvider');
  }
  return context;
};

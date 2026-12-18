import 'dotenv/config';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { WebSocketServer, WebSocket } from 'ws';
import { createServer as createViteServer } from 'vite';
import { adminAuth } from './src/lib/firebase-admin.ts';
import {
  AuthenticatedRequest,
  requireAuth,
  signSessionToken,
  verifyBearerOrSessionToken,
} from './src/middleware/auth.ts';
import {
  ensureInitialOwnerIfUsersEmpty,
  findUserByIdentifier,
  getUserById,
  listAllUsers,
  reconcileGoogleUser,
  upsertUserDocument,
} from './src/db/users.ts';
import {
  BatchOperation,
  bulkImportCollectionDocs,
  deleteDocumentById,
  executeBatchOperations,
  getDocumentById,
  listPublicBranches,
  purgeDemoSeedDocs,
  queryCollectionDocs,
  upsertDocument,
} from './src/db/repository.ts';
import {
  isAllowedCollection,
  QueryFilter,
  QueryOrderBy,
  RealtimeEvent,
} from './src/utils/realtimeHub.ts';
import { KNOWN_DEMO_SEED_IDS } from './src/utils/firestoreImportUtils.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env['PORT'] || 3000);
const IS_PROD = process.env['NODE_ENV'] === 'production';

interface AliveWebSocket extends WebSocket {
  isAlive?: boolean;
  userId?: string;
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '6mb' }));
  app.use((_req, res, next) => {
    // Permite que el popup de Google Sign-In cierre y devuelva el token en todos los navegadores
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
    next();
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws' });

  function broadcastRealtimeEvent(event: RealtimeEvent) {
    const payload = JSON.stringify({ ...event, timestamp: Date.now() });
    wss.clients.forEach((client) => {
      if (client.readyState === WebSocket.OPEN) {
        try {
          client.send(payload);
        } catch {
          // Ignorar clientes en proceso de cierre
        }
      }
    });
  }

  wss.on('connection', async (rawSocket, req) => {
    const ws = rawSocket as AliveWebSocket;
    try {
      const url = new URL(req.url || '/ws', `http://${req.headers.host || 'localhost'}`);
      const token = url.searchParams.get('token') || '';
      const authUser = await verifyBearerOrSessionToken(token);
      if (!authUser) {
        ws.close(4001, 'Unauthorized');
        return;
      }
      ws.isAlive = true;
      ws.userId = authUser.userId;

      ws.on('pong', () => {
        ws.isAlive = true;
      });

      ws.on('message', (data) => {
        try {
          const msg = JSON.parse(String(data));
          if (msg?.type === 'ping') {
            ws.send(JSON.stringify({ type: 'pong', timestamp: Date.now() }));
          }
        } catch {
          // Ignorar tramas no JSON
        }
      });

      ws.send(JSON.stringify({ type: 'connected', timestamp: Date.now() }));
    } catch {
      ws.close(4001, 'Unauthorized');
    }
  });

  const heartbeatInterval = setInterval(() => {
    wss.clients.forEach((rawClient) => {
      const client = rawClient as AliveWebSocket;
      if (client.isAlive === false) {
        client.terminate();
        return;
      }
      client.isAlive = false;
      try {
        client.ping();
      } catch {
        client.terminate();
      }
    });
  }, 30000);

  wss.on('close', () => {
    clearInterval(heartbeatInterval);
  });

  // =========================================================================
  // Salud del servicio
  // =========================================================================
  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', engine: 'cloudsql-postgresql' });
  });

  // =========================================================================
  // Metadatos públicos para la pantalla de inicio de sesión (sin datos sensibles)
  // =========================================================================
  app.get('/api/public/login-meta', async (_req, res) => {
    try {
      const [branchList, allUsers] = await Promise.all([listPublicBranches(), listAllUsers()]);
      const activeUsers = allUsers.filter((u) => !u.isDeleted);
      res.json({
        branches: branchList,
        hasUsers: activeUsers.length > 0,
      });
    } catch (error) {
      console.error('Error loading public login metadata:', error);
      res.status(500).json({ error: 'No se pudo cargar la información inicial.' });
    }
  });

  // =========================================================================
  // Autenticación Google (Firebase ID Token verificado con firebase-admin)
  // =========================================================================
  app.post('/api/auth/google', async (req, res) => {
    try {
      const authHeader = req.headers.authorization;
      if (!authHeader || !authHeader.startsWith('Bearer ')) {
        res.status(401).json({ error: 'Token de Google requerido.' });
        return;
      }

      const idToken = authHeader.slice('Bearer '.length);
      let decoded;
      try {
        decoded = await adminAuth.verifyIdToken(idToken);
      } catch (verifyErr: any) {
        console.error(
          'Google verifyIdToken failed:',
          verifyErr?.code || 'unknown',
          verifyErr?.message || verifyErr
        );
        res.status(401).json({
          error:
            'No se pudo validar tu sesión de Google. Intenta nuevamente o ingresa con tu correo/cédula.',
        });
        return;
      }

      const branchList = await listPublicBranches().catch(() => []);
      const branchIds = branchList.map((b) => b.id);

      const user = await reconcileGoogleUser({
        uid: decoded.uid,
        email: decoded.email || '',
        displayName: decoded.name || undefined,
        branchIds,
      });

      if (!user) {
        res.status(403).json({
          error:
            'Acceso no autorizado. Este correo electrónico no está activo o registrado en Sistema Colmena.',
        });
        return;
      }

      const sessionToken = signSessionToken({
        userId: user.id,
        uid: user.firebaseUid,
        email: user.email,
        role: user.role,
      });

      broadcastRealtimeEvent({
        type: 'upsert',
        collection: 'users',
        id: user.id,
        doc: user,
      });

      res.json({ user, sessionToken });
    } catch (error) {
      console.error('Google auth endpoint error:', error);
      res.status(500).json({ error: 'Error interno al autenticar con Google.' });
    }
  });

  // =========================================================================
  // Autenticación por correo o cédula (operación POS)
  // =========================================================================
  app.post('/api/auth/login-identifier', async (req, res) => {
    try {
      const identifier = typeof req.body?.identifier === 'string' ? req.body.identifier.trim() : '';
      if (!identifier) {
        res.status(400).json({ error: 'Ingresa un correo electrónico o número de cédula.' });
        return;
      }

      // Si la base PostgreSQL está completamente nueva (0 usuarios), crear administrador inicial
      const branchList = await listPublicBranches().catch(() => []);
      const seededAdmin = await ensureInitialOwnerIfUsersEmpty(branchList.map((b) => b.id));
      if (seededAdmin) {
        broadcastRealtimeEvent({
          type: 'upsert',
          collection: 'users',
          id: seededAdmin.id,
          doc: seededAdmin,
        });
      }

      const matched = await findUserByIdentifier(identifier);
      if (!matched) {
        res.status(404).json({
          error:
            'Usuario no registrado en el sistema. Debe estar registrado en el módulo de usuarios por un administrador.',
        });
        return;
      }

      if (matched.isDeleted) {
        res.status(403).json({
          error:
            'Este usuario se encuentra en la papelera de usuarios eliminados. Un administrador debe restablecerlo.',
        });
        return;
      }

      if (!matched.isActive) {
        res.status(403).json({ error: 'Este usuario se encuentra inactivo en el sistema.' });
        return;
      }

      const updatedUser = await upsertUserDocument(
        matched.id,
        { lastLoginAt: new Date().toISOString() },
        true
      );

      const sessionToken = signSessionToken({
        userId: updatedUser.id,
        uid: updatedUser.firebaseUid,
        email: updatedUser.email,
        role: updatedUser.role,
      });

      res.json({ user: updatedUser, sessionToken });
    } catch (error) {
      console.error('Identifier auth endpoint error:', error);
      res.status(500).json({ error: 'Error interno al validar el usuario.' });
    }
  });

  // =========================================================================
  // Registro del primer administrador (solo si no existe ningún administrador activo)
  // =========================================================================
  app.post('/api/auth/bootstrap-admin', async (req, res) => {
    try {
      const fullName = typeof req.body?.fullName === 'string' ? req.body.fullName.trim() : '';
      const documentNumber =
        typeof req.body?.documentNumber === 'string' ? req.body.documentNumber.trim() : '';
      const email =
        typeof req.body?.email === 'string' ? req.body.email.toLowerCase().trim() : '';

      if (!fullName || !email) {
        res.status(400).json({ error: 'Nombre completo y correo electrónico son obligatorios.' });
        return;
      }

      const existingUsers = await listAllUsers();
      const hasActiveAdmin = existingUsers.some(
        (u) => !u.isDeleted && u.isActive && u.role === 'administrador'
      );
      if (hasActiveAdmin) {
        res.status(409).json({
          error: 'Ya existe un administrador activo registrado en el sistema.',
        });
        return;
      }

      const branchList = await listPublicBranches().catch(() => []);
      const branchIds = branchList.length > 0 ? branchList.map((b) => b.id) : ['sede-buga'];
      const adminId = `admin-${Date.now()}`;
      const now = new Date().toISOString();

      const newAdmin = await upsertUserDocument(
        adminId,
        {
          id: adminId,
          firebaseUid: `bootstrap-${adminId}`,
          fullName,
          documentNumber,
          email,
          role: 'administrador',
          authorizedBranchIds: branchIds,
          isActive: true,
          isDeleted: false,
          createdAt: now,
          lastLoginAt: now,
        },
        false
      );

      const sessionToken = signSessionToken({
        userId: newAdmin.id,
        uid: newAdmin.firebaseUid,
        email: newAdmin.email,
        role: newAdmin.role,
      });

      broadcastRealtimeEvent({
        type: 'upsert',
        collection: 'users',
        id: newAdmin.id,
        doc: newAdmin,
      });

      res.json({ user: newAdmin, sessionToken });
    } catch (error) {
      console.error('Bootstrap admin endpoint error:', error);
      res.status(500).json({ error: 'Error al registrar el administrador inicial.' });
    }
  });

  // =========================================================================
  // Validación de sesión activa
  // =========================================================================
  app.get('/api/auth/session', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const authUser = req.authUser!;
      let user = await getUserById(authUser.userId);
      if (!user && authUser.email) {
        user = await findUserByIdentifier(authUser.email);
      }
      if (!user || user.isDeleted || !user.isActive) {
        res.status(401).json({ error: 'Sesión no válida o usuario inactivo.' });
        return;
      }
      res.json({ user });
    } catch (error) {
      console.error('Session validation error:', error);
      res.status(500).json({ error: 'Error al verificar sesión.' });
    }
  });

  // =========================================================================
  // Rutas protegidas de base de datos PostgreSQL + Broadcast WebSocket
  // =========================================================================
  app.post('/api/db/query', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const collection = String(req.body?.collection || '');
      if (!isAllowedCollection(collection)) {
        res.status(400).json({ error: 'Colección no permitida.' });
        return;
      }

      const filters = Array.isArray(req.body?.filters) ? (req.body.filters as QueryFilter[]) : [];
      const orderBys = Array.isArray(req.body?.orderBys)
        ? (req.body.orderBys as QueryOrderBy[])
        : [];
      const limit = typeof req.body?.limit === 'number' ? req.body.limit : undefined;

      const docs = await queryCollectionDocs({
        collection,
        filters,
        orderBys,
        limit,
      });

      res.json({ docs });
    } catch (error) {
      console.error('Query API error:', error);
      res.status(500).json({ error: 'Error consultando registros.' });
    }
  });

  app.get('/api/db/doc/:collection/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const collection = String(req.params.collection || '');
      const id = String(req.params.id || '');
      if (!isAllowedCollection(collection) || !id) {
        res.status(400).json({ error: 'Solicitud de documento inválida.' });
        return;
      }

      const doc = await getDocumentById(collection, id);
      res.json({ exists: Boolean(doc), doc });
    } catch (error) {
      console.error('Get doc API error:', error);
      res.status(500).json({ error: 'Error cargando registro.' });
    }
  });

  app.put('/api/db/doc/:collection/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const collection = String(req.params.collection || '');
      const id = String(req.params.id || '');
      if (!isAllowedCollection(collection) || !id) {
        res.status(400).json({ error: 'Solicitud de escritura inválida.' });
        return;
      }

      const data =
        req.body?.data && typeof req.body.data === 'object'
          ? (req.body.data as Record<string, unknown>)
          : {};
      const merge = Boolean(req.body?.merge);

      const saved = await upsertDocument(collection, id, data, merge);
      broadcastRealtimeEvent({
        type: 'upsert',
        collection,
        id: saved.id,
        doc: saved,
      });

      res.json({ doc: saved });
    } catch (error) {
      console.error('Upsert doc API error:', error);
      res.status(500).json({ error: 'Error guardando registro.' });
    }
  });

  app.delete('/api/db/doc/:collection/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const collection = String(req.params.collection || '');
      const id = String(req.params.id || '');
      if (!isAllowedCollection(collection) || !id) {
        res.status(400).json({ error: 'Solicitud de eliminación inválida.' });
        return;
      }

      await deleteDocumentById(collection, id);
      broadcastRealtimeEvent({
        type: 'delete',
        collection,
        id,
      });

      res.json({ deleted: true });
    } catch (error) {
      console.error('Delete doc API error:', error);
      res.status(500).json({ error: 'Error eliminando registro.' });
    }
  });

  app.post('/api/db/batch', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const operations = Array.isArray(req.body?.operations)
        ? (req.body.operations as BatchOperation[])
        : [];
      if (operations.length === 0) {
        res.json({ count: 0 });
        return;
      }
      if (operations.length > 500) {
        res.status(400).json({ error: 'Máximo 500 operaciones por lote.' });
        return;
      }

      const appliedEvents = await executeBatchOperations(operations);
      broadcastRealtimeEvent({
        type: 'batch',
        events: appliedEvents.map((ev) =>
          ev.type === 'delete'
            ? { type: 'delete', collection: ev.collection, id: ev.id }
            : { type: 'upsert', collection: ev.collection, id: ev.id, doc: ev.doc! }
        ),
      });

      res.json({ count: appliedEvents.length });
    } catch (error) {
      console.error('Batch API error:', error);
      res.status(500).json({ error: 'Error ejecutando operación por lote.' });
    }
  });

  // =========================================================================
  // Limpieza segura de registros semilla demo antes de importar datos reales (solo Admin)
  // =========================================================================
  app.post('/api/db/purge-demo-seed', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const authUser = req.authUser!;
      const dbUser =
        (await getUserById(authUser.userId)) ||
        (authUser.email ? await findUserByIdentifier(authUser.email) : null);

      const normalizedRole = String(dbUser?.role || authUser.role || '').toLowerCase();
      const isAdmin =
        normalizedRole === 'administrador' ||
        normalizedRole === 'admin' ||
        dbUser?.email === 'juan.santos.ieci@gmail.com';

      if (!isAdmin) {
        res.status(403).json({ error: 'Solo un administrador puede ejecutar esta operación.' });
        return;
      }

      const purged = await purgeDemoSeedDocs(KNOWN_DEMO_SEED_IDS);
      if (purged > 0) {
        Object.keys(KNOWN_DEMO_SEED_IDS).forEach((col) => {
          broadcastRealtimeEvent({ type: 'refresh', collection: col });
        });
      }
      res.json({ purged });
    } catch (error) {
      console.error('Purge demo seed API error:', error);
      res.status(500).json({ error: 'Error limpiando registros iniciales de demostración.' });
    }
  });

  // =========================================================================
  // Importador masivo desde respaldo Firestore (solo Administradores)
  // =========================================================================
  app.post('/api/db/import', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const authUser = req.authUser!;
      const dbUser =
        (await getUserById(authUser.userId)) ||
        (authUser.email ? await findUserByIdentifier(authUser.email) : null);

      const normalizedRole = String(dbUser?.role || authUser.role || '').toLowerCase();
      const isAdmin =
        normalizedRole === 'administrador' ||
        normalizedRole === 'admin' ||
        dbUser?.email === 'juan.santos.ieci@gmail.com';

      if (!isAdmin) {
        res.status(403).json({ error: 'Solo un administrador puede importar respaldos.' });
        return;
      }

      const collection = String(req.body?.collection || '');
      const docs = Array.isArray(req.body?.docs)
        ? (req.body.docs as Array<{ id: string; data: Record<string, unknown> }>)
        : [];
      const replaceCollection = Boolean(req.body?.replaceCollection);

      if (!isAllowedCollection(collection)) {
        res.status(400).json({ error: 'Colección de importación inválida.' });
        return;
      }

      const imported = await bulkImportCollectionDocs(collection, docs, { replaceCollection });
      if (imported > 0) {
        broadcastRealtimeEvent({
          type: 'refresh',
          collection,
        });
      }

      res.json({ imported });
    } catch (error) {
      console.error('Import API error:', error);
      res.status(500).json({ error: 'Error importando colección en Cloud SQL.' });
    }
  });

  // =========================================================================
  // Frontend Vite Dev Middleware o Estáticos de Producción
  // =========================================================================
  if (!IS_PROD) {
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Sistema Colmena server listening on http://0.0.0.0:${PORT} (Cloud SQL + WebSocket)`);
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});

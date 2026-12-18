import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { adminAuth } from '../lib/firebase-admin.ts';
import firebaseConfig from '../../firebase-applet-config.json';

export interface AuthSessionPayload {
  userId: string;
  uid: string;
  email: string;
  role: string;
  exp: number;
}

export interface AuthenticatedRequest extends Request {
  authUser?: AuthSessionPayload;
}

function getSigningSecret(): string {
  const configured = process.env['SESSION_SECRET'];
  if (configured && configured.length >= 16) return configured;
  const seed = `${process.env['SQL_PASSWORD'] || 'colmena-local'}:${firebaseConfig.projectId}:colmena-pos-v2`;
  return crypto.createHash('sha256').update(seed).digest('hex');
}

export function signSessionToken(payload: Omit<AuthSessionPayload, 'exp'>): string {
  const fullPayload: AuthSessionPayload = {
    ...payload,
    exp: Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 14, // 14 días para terminales POS
  };
  const encoded = Buffer.from(JSON.stringify(fullPayload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSigningSecret())
    .update(encoded)
    .digest('base64url');
  return `cs1.${encoded}.${sig}`;
}

export function verifySessionToken(token: string): AuthSessionPayload | null {
  if (!token.startsWith('cs1.')) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [, encoded, providedSig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', getSigningSecret())
    .update(encoded)
    .digest('base64url');

  const a = Buffer.from(providedSig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as AuthSessionPayload;
    if (!parsed || typeof parsed.exp !== 'number' || parsed.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    if (!parsed.userId || !parsed.email) return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function verifyBearerOrSessionToken(token: string): Promise<AuthSessionPayload | null> {
  const trimmed = token.trim();
  if (!trimmed) return null;

  // 1. Verificar token de sesión HMAC-SHA256 emitido por nuestro servidor
  if (trimmed.startsWith('cs1.')) {
    return verifySessionToken(trimmed);
  }

  // 2. Verificar ID Token de Firebase Auth (Google Sign-In)
  try {
    const decoded = await adminAuth.verifyIdToken(trimmed);
    return {
      userId: decoded.uid,
      uid: decoded.uid,
      email: (decoded.email || '').toLowerCase(),
      role: 'usuario',
      exp: decoded.exp,
    };
  } catch {
    return null;
  }
}

export async function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Unauthorized: missing authentication token' });
    return;
  }

  const token = authHeader.slice('Bearer '.length);
  const verified = await verifyBearerOrSessionToken(token);
  if (!verified) {
    res.status(401).json({ error: 'Unauthorized: invalid or expired token' });
    return;
  }

  req.authUser = verified;
  next();
}

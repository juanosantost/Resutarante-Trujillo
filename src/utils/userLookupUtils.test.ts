import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  matchUserByGoogleIdentity,
  matchUserByIdentifier,
  normalizeDocumentIdentifier,
  normalizeEmailIdentifier,
  normalizeSearchText,
} from './userLookupUtils.ts';

const SAMPLE_USERS = [
  {
    id: 'usr-admin-principal',
    firebaseUid: 'admin-seed-uid',
    fullName: 'Juan David Santos Tamayo',
    documentNumber: '1115069269',
    email: 'juan.santos.ieci@gmail.com',
    phone: '31546040990',
    isActive: true,
    isDeleted: false,
  },
  {
    id: 'usr-jhonny',
    firebaseUid: 'pending-auth-jhonny',
    fullName: 'Jhonny',
    documentNumber: '7700068',
    email: 'jhonnycali909@gmail.com',
    phone: '3174164622',
    isActive: true,
    isDeleted: false,
  },
  {
    id: 'usr-jimena',
    firebaseUid: 'pending-auth-jimena',
    fullName: 'Jimena Bolaños',
    documentNumber: '1115062901',
    email: 'jimenabolanosgarcia@gmail.com',
    phone: '3225355699',
    isActive: true,
    isDeleted: false,
  },
  {
    id: 'usr-deleted-dup',
    firebaseUid: 'old-deleted-uid',
    fullName: 'Jimena Bolaños',
    documentNumber: '1115062901',
    email: 'jimenabolanosgarcia@gmail.com',
    phone: '3225355699',
    isActive: false,
    isDeleted: true,
  },
];

describe('userLookupUtils', () => {
  it('normalizes emails, documents with Colombian dots/prefixes, and accented text', () => {
    assert.equal(normalizeEmailIdentifier('  Juan.Santos.Ieci @Gmail.com '), 'juan.santos.ieci@gmail.com');
    assert.equal(normalizeDocumentIdentifier('C.C. 1.115.069.269'), '1115069269');
    assert.equal(normalizeDocumentIdentifier('7.700.068'), '7700068');
    assert.equal(normalizeSearchText('  Jimena   Bolaños '), 'jimena bolanos');
  });

  it('matches cédulas entered with dots, spaces, or C.C. prefix', () => {
    assert.equal(matchUserByIdentifier(SAMPLE_USERS, '1.115.069.269')?.id, 'usr-admin-principal');
    assert.equal(matchUserByIdentifier(SAMPLE_USERS, 'CC 7.700.068')?.id, 'usr-jhonny');
    assert.equal(matchUserByIdentifier(SAMPLE_USERS, '1115 062 901')?.id, 'usr-jimena');
  });

  it('matches emails with uppercase or accidental whitespace', () => {
    assert.equal(
      matchUserByIdentifier(SAMPLE_USERS, '  JHONNYCALI909@GMAIL.COM  ')?.id,
      'usr-jhonny'
    );
    assert.equal(
      matchUserByIdentifier(SAMPLE_USERS, 'juan.santos.ieci @gmail.com')?.id,
      'usr-admin-principal'
    );
  });

  it('matches names without accents and prefers active non-deleted records over deleted duplicates', () => {
    const reversed = [...SAMPLE_USERS].reverse();
    assert.equal(matchUserByIdentifier(reversed, 'Jimena Bolanos')?.id, 'usr-jimena');
    assert.equal(matchUserByIdentifier(reversed, 'jimenabolanosgarcia@gmail.com')?.id, 'usr-jimena');
  });

  it('matches phone number with or without +57 prefix', () => {
    assert.equal(matchUserByIdentifier(SAMPLE_USERS, '317 416 4622')?.id, 'usr-jhonny');
    assert.equal(matchUserByIdentifier(SAMPLE_USERS, '+57 322-535-5699')?.id, 'usr-jimena');
  });

  it('matches Google identity by uid or normalized email while prioritizing active account', () => {
    const reversed = [...SAMPLE_USERS].reverse();
    assert.equal(
      matchUserByGoogleIdentity(reversed, {
        uid: 'new-google-uid',
        email: '  JimenaBolanosGarcia@gmail.com ',
      })?.id,
      'usr-jimena'
    );
    assert.equal(
      matchUserByGoogleIdentity(SAMPLE_USERS, {
        uid: 'admin-seed-uid',
        email: 'other@gmail.com',
      })?.id,
      'usr-admin-principal'
    );
  });
});

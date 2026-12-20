'use client';

import { getBackend } from '@/utils/api/backend-interface';
import { clearDecryptedBackend } from '@/utils/api/decrypted-backend';
import {
  computeApiUserPin,
  decryptJsonWithWrappedDek,
  encryptJsonForRecipients,
  getStoredCryptKey,
  ownKekPublicKey,
  rewrapDekForRecipient,
  verifyApiUserPin,
} from '@/utils/cryptography/encryption';
import type { ApiUser, WrappedDekPayload } from '@/utils/api/types';

/**
 * Picks up a just-created/deleted api user in this tab immediately: the
 * decrypted-backend singleton snapshots the recipients map (who to wrap
 * new/edited records for) once at construction, and the stored session's
 * `linkedPrincipals` is what that snapshot is built from.
 */
async function syncLinkedPrincipalsAfterChange(): Promise<void> {
  const backend = getBackend();
  await backend.auth.refreshLinkedPrincipals?.();
  clearDecryptedBackend();
}

export interface ApiUserWithLabel extends ApiUser {
  label: string;
  /** Whether you pinned this api user's key; only then are records encrypted for it. */
  verified: boolean;
}

function readStoredSession(): {
  currentPrincipal: { id: string };
  linkedPrincipals: { id: string; latestKekPublicKey: string }[];
} | null {
  try {
    const raw = localStorage.getItem('auth_session');
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

/** The owner's id and own key, derived from the crypt key rather than taken from the server. */
async function ownerRecipient(cryptKey: Uint8Array): Promise<{ userId: string; kekPublicKey: string }> {
  const session = readStoredSession();
  if (!session) {
    throw new Error('Not signed in.');
  }
  return { userId: session.currentPrincipal.id, kekPublicKey: await ownKekPublicKey(cryptKey) };
}

export async function listApiUsers(): Promise<ApiUserWithLabel[]> {
  const backend = getBackend();
  const cryptKey = getStoredCryptKey();
  if (!backend.apiUsers || !cryptKey) {
    throw new Error('Not signed in.');
  }

  const response = await backend.apiUsers.list();
  const apiUsers = response.data ?? [];

  return Promise.all(
    apiUsers.map(async (apiUser) => {
      let label = '(unlabeled)';
      try {
        label = await decryptJsonWithWrappedDek<string>(apiUser.encryptedLabel, apiUser.encryptedLabelDek, cryptKey);
      } catch {
        // Leave the placeholder label if this principal's wrap is somehow missing/invalid.
      }
      const verified = await verifyApiUserPin(cryptKey, apiUser.id, apiUser.latestKekPublicKey, apiUser.kekPinHex);
      return { ...apiUser, label, verified };
    }),
  );
}

/** Creates a new API user with a freshly-generated token (returned once, for the caller to display and copy). */
export async function createApiUser(label: string): Promise<{ apiUser: ApiUser; tokenHex: string }> {
  const backend = getBackend();
  if (!backend.apiUsers) {
    throw new Error('This backend does not support API users.');
  }

  const cryptKey = getStoredCryptKey();
  if (!cryptKey) {
    throw new Error('Not signed in.');
  }
  const owner = await ownerRecipient(cryptKey);
  const apiUserId = crypto.randomUUID();
  const tokenHex = await backend.apiUsers.createApiToken();
  const credentials = await backend.apiUsers.deriveApiTokenCredentials(tokenHex);
  // Pinned right away: this key was made here, so it is known to be the api user's.
  const kekPinHex = await computeApiUserPin(cryptKey, apiUserId, credentials.kekKeyPair.kekPublicKey);

  const encryptedLabel = await encryptJsonForRecipients(label, {
    [owner.userId]: owner.kekPublicKey,
    [apiUserId]: credentials.kekKeyPair.kekPublicKey,
  });

  const response = await backend.apiUsers.create({
    apiUserId,
    authKey: credentials.authKey,
    kekPublicKey: credentials.kekKeyPair.kekPublicKey,
    encryptedLabel: {
      algorithm: encryptedLabel.algorithm,
      ciphertext_hex: encryptedLabel.ciphertext_hex,
      nonce_hex: encryptedLabel.nonce_hex,
      version: encryptedLabel.version,
    },
    encryptedLabelDeks: encryptedLabel.wrapped_deks,
    kekPinHex,
  });

  if (!response.data) {
    throw new Error(response.error ?? 'Failed to create api user');
  }

  await syncLinkedPrincipalsAfterChange();

  return { apiUser: response.data, tokenHex };
}

export async function deleteApiUser(id: string): Promise<void> {
  const backend = getBackend();
  if (!backend.apiUsers) {
    throw new Error('This backend does not support API users.');
  }
  const { error } = await backend.apiUsers.delete(id);
  if (error) {
    throw new Error(error);
  }

  await syncLinkedPrincipalsAfterChange();
}

/**
 * Grants an api user access to every resource the owner currently has —
 * rewraps each resource's DEK for the api user's KEK and uploads the new
 * wraps. Existing resources the api user already has a wrap for are
 * re-uploaded harmlessly (upsert).
 */
export async function provisionApiUserAccess(apiUser: ApiUser): Promise<{ provisioned: number }> {
  const backend = getBackend();
  const cryptKey = getStoredCryptKey();
  if (!backend.apiUsers || !cryptKey) {
    throw new Error('Not signed in.');
  }

  // Never hand keys to an api user whose key the server could have swapped.
  if (!(await verifyApiUserPin(cryptKey, apiUser.id, apiUser.latestKekPublicKey, apiUser.kekPinHex))) {
    throw new Error('This api user is not trusted on this account yet. Trust it first, or create a new one.');
  }

  const resourceLists = await Promise.all([
    backend.canDoList.getAll(),
    backend.projects.getAll({ all: true }),
    backend.calendars.getAll(),
    backend.calendarEvents.getAll(),
    backend.countdowns.getAll(),
  ]);

  const deks: { resource_id: string; wrapped_dek: WrappedDekPayload }[] = [];

  for (const list of resourceLists) {
    for (const record of list.data) {
      if (!record.wrapped_dek) continue;
      try {
        const wrapped = await rewrapDekForRecipient(
          record,
          record.wrapped_dek,
          cryptKey,
          apiUser.id,
          apiUser.latestKekPublicKey,
        );
        deks.push({ resource_id: record.id, wrapped_dek: wrapped });
      } catch {
        // Skip records this principal can't itself decrypt.
      }
    }
  }

  // User settings is a singleton keyed by the owner's own user id.
  const settings = await backend.userSettings.get();
  if (settings.data?.wrapped_dek) {
    const session = readStoredSession();
    if (session) {
      try {
        const wrapped = await rewrapDekForRecipient(
          settings.data,
          settings.data.wrapped_dek,
          cryptKey,
          apiUser.id,
          apiUser.latestKekPublicKey,
        );
        deks.push({ resource_id: session.currentPrincipal.id, wrapped_dek: wrapped });
      } catch {
        // Skip if this principal can't decrypt its own settings DEK for some reason.
      }
    }
  }

  if (deks.length === 0) {
    return { provisioned: 0 };
  }

  const response = await backend.apiUsers.provisionDeks(apiUser.id, deks);
  if (!response.data) {
    throw new Error(response.error ?? 'Failed to provision api user access');
  }

  return { provisioned: deks.length };
}

/**
 * Pins the key the server currently reports for an api user, so records get
 * encrypted for it again. Only for api users you created yourself: the pin
 * vouches that this key is theirs. Api users made before keys were pinned,
 * and those that lost their pin in a password change, need this once.
 */
export async function trustApiUser(apiUser: ApiUser): Promise<void> {
  const backend = getBackend();
  const cryptKey = getStoredCryptKey();
  if (!backend.apiUsers || !cryptKey) {
    throw new Error('Not signed in.');
  }
  const kekPinHex = await computeApiUserPin(cryptKey, apiUser.id, apiUser.latestKekPublicKey);
  const response = await backend.apiUsers.setPin(apiUser.id, kekPinHex);
  if (!response.data) {
    throw new Error(response.error ?? 'Failed to trust api user');
  }

  await syncLinkedPrincipalsAfterChange();
}

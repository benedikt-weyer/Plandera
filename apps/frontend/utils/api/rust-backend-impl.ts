/**
 * Implementation of BackendInterface that communicates with the Rust backend
 * using both HTTP requests and WebSocket connections
 */

import { BackendInterface } from './backend-interface';
import { ApiError, NETWORK_ERROR_MESSAGE, formatApiErrorMessage } from './api-error';
import {
  createApiToken,
  createPasswordSalt,
  deriveApiTokenCredentials,
  deriveKekKeyPair,
  getStoredCryptKey,
  storeCryptKey,
  clearStoredCryptKey,
  computeApiUserPin,
  cryptKeyToHex,
  ownKekPublicKey,
  rewrapWrappedDek,
  verifyApiUserPin,
  type CryptKey,
} from '../cryptography/encryption';
import { WRONG_PASSWORD } from '../auth/password';
import { deriveAccountCredentials, LATEST_KDF_VERSION } from '../cryptography/kdf';
import {
  deriveRecoveryAuthKey,
  openSealedCryptKey,
  openSealedRecoveryKey,
  sealForRecovery,
  type RecoveryKeyMaterial,
} from '../cryptography/recovery';
import {
  AuthUser,
  AuthSession,
  AuthResponse,
  ApiUser,
  KekMetadata,
  LinkedPrincipal,
  Entitlement,
  PrincipalSummary,
  WrappedDekPayload,
  SignUpRequest,
  SignInRequest,
  RecoverAccountRequest,
  RecoverAccountResponse,
  RecoveryStatus,
  UpdatePasswordRequest,
  CanDoItemEncrypted,
  CreateCanDoItemRequest,
  UpdateCanDoItemRequest,
  ProjectEncrypted,
  CreateProjectRequest,
  UpdateProjectRequest,
  CalendarEncrypted,
  CreateCalendarRequest,
  UpdateCalendarRequest,
  CalendarEventEncrypted,
  CreateCalendarEventRequest,
  UpdateCalendarEventRequest,
  CountdownEncrypted,
  CreateCountdownRequest,
  UpdateCountdownRequest,
  UserSettingsEncrypted,
  UpdateUserSettingsRequest,
  RealtimeMessage,
  RealtimeSubscription,
  ApiResponse,
  PaginatedResponse,
  QueryOptions
} from './types';

interface AuthSessionApiShape {
  currentPrincipal: PrincipalSummary;
  kekMetadatas: KekMetadata[];
  linkedPrincipals: LinkedPrincipal[];
  token: string;
  refreshToken: string;
  userId: string;
  email: string;
}

interface WebSocketMessage {
  type?: 'subscription' | 'auth_change' | 'error' | 'auth_success' | 'auth_error';
  table?: string;
  eventType?: 'INSERT' | 'UPDATE' | 'DELETE';
  schema?: string;
  commit_timestamp?: string;
  new?: any;
  old?: any;
  error?: string;
  event?: string;
  session?: AuthSession | null;
  // Backend message format
  event_type?: string;
  user_id?: string;
  record_id?: string;
  data?: any;
  message?: string;
}

class RustBackendImpl implements BackendInterface {
  private baseUrl: string;
  private wsUrl: string;
  private runtimeConfigPromise: Promise<void> = Promise.resolve();
  private ws: WebSocket | null = null;
  private authToken: string | null = null;
  private refreshToken: string | null = null;
  /** Whom this tab is signed in as; another tab may have stored someone else's session since. */
  private principalId: string | null = null;
  private connectionId: string | null = null;
  private subscriptions: Map<string, (payload: RealtimeMessage<any>) => void> = new Map();
  private authStateCallbacks: Set<(event: string, session: AuthSession | null) => void> = new Set();
  private wsReconnectAttempts = 0;
  private wsAuthFailed = false;
  private wsAuthRefreshAttempted = false;
  private maxReconnectAttempts = 5;
  private reconnectDelay = 1000;

  constructor(baseUrl: string, wsUrl: string) {
    this.baseUrl = baseUrl;
    this.wsUrl = wsUrl;
    
    // Only initialize on client side
    if (typeof window !== 'undefined') {
      this.restoreAuthToken();
      this.principalId = this.readStoredSession()?.currentPrincipal.id ?? null;
      // Remove the async timeout - let components handle their own auth checks
    }
  }

  updateUrls(httpUrl: string, wsUrl: string): void {
    this.baseUrl = httpUrl;
    this.wsUrl = wsUrl;
  }

  setRuntimeConfigPromise(promise: Promise<void>): void {
    this.runtimeConfigPromise = promise;
  }

  private async ensureRuntimeConfigReady(): Promise<void> {
    await this.runtimeConfigPromise;
  }

  private restoreAuthToken(): void {
    // Every sign-in stores the crypt key cookie alongside the tokens, but the
    // cookie expires (30 days) while the tokens in localStorage do not. A
    // session without its crypt key cannot decrypt anything, so drop it and
    // let the user sign in again instead of restoring a half-dead session.
    try {
      if (!getStoredCryptKey()) {
        const hasStoredToken =
          !!localStorage.getItem('auth_token') || /auth_token=([^;]+)/.test(document.cookie);
        if (hasStoredToken) {
          console.warn('[RustBackend] Crypt key missing for stored session, clearing it');
          this.clearAuthToken();
          document.cookie = 'auth_token=;path=/;max-age=0';
        }
        return;
      }
    } catch (e) {
      // localStorage/document might not be available in SSR
    }

    // Try localStorage first
    try {
      const token = localStorage.getItem('auth_token');
      if (token) {
        console.log('[RustBackend] Auth token restored from localStorage');
        this.authToken = token;
        this.refreshToken = localStorage.getItem('refresh_token');
        // Initialize WebSocket connection now that we have a token
        if (!this.ws && typeof window !== 'undefined') {
          console.log('[RustBackend] Initializing WebSocket after token restore');
          this.initWebSocket();
        }
        return;
      }
    } catch (e) {
      // localStorage might not be available in SSR
      console.warn('[RustBackend] localStorage not available:', e);
    }

    // Try cookies as fallback
    try {
      const match = document.cookie.match(/auth_token=([^;]+)/);
      if (match) {
        console.log('[RustBackend] Auth token restored from cookies');
        this.authToken = match[1];
        // Initialize WebSocket connection now that we have a token
        if (!this.ws && typeof window !== 'undefined') {
          console.log('[RustBackend] Initializing WebSocket after token restore from cookies');
          this.initWebSocket();
        }
      }
    } catch (e) {
      // document might not be available in SSR
      console.warn('[RustBackend] Cookies not available:', e);
    }
    
    if (!this.authToken) {
      console.log('[RustBackend] No auth token found in storage');
    }
  }

  private storeAuthToken(token: string, refreshToken?: string): void {
    this.authToken = token;
    if (refreshToken) {
      this.refreshToken = refreshToken;
    }

    try {
      localStorage.setItem('auth_token', token);
      if (refreshToken) {
        localStorage.setItem('refresh_token', refreshToken);
      }
    } catch (e) {
      // Fallback to cookies if localStorage fails
      document.cookie = `auth_token=${token};path=/;max-age=${60 * 60 * 24 * 30};SameSite=Strict`;
    }

    // Initialize WebSocket connection now that we have a token
    if (!this.ws && typeof window !== 'undefined') {
      this.initWebSocket();
    }
  }

  private storeSession(session: AuthSession): void {
    this.principalId = session.currentPrincipal.id;
    try {
      localStorage.setItem('auth_session', JSON.stringify(session));
    } catch (e) {
      // Ignore persistence failures — the session still lives in memory.
    }
  }

  private readStoredSession(): AuthSession | null {
    try {
      const raw = localStorage.getItem('auth_session');
      return raw ? (JSON.parse(raw) as AuthSession) : null;
    } catch (e) {
      return null;
    }
  }

  private clearAuthToken(): void {
    this.authToken = null;
    this.refreshToken = null;
    this.connectionId = null;

    try {
      localStorage.removeItem('auth_token');
      localStorage.removeItem('refresh_token');
      localStorage.removeItem('auth_session');
    } catch (e) {
      // Clear cookie as fallback
      document.cookie = 'auth_token=;path=/;max-age=0';
    }
    clearStoredCryptKey();

    // Close WebSocket connection when token is cleared
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }

  private refreshPromise: Promise<boolean> | null = null;

  private async makeRequest<T>(
    endpoint: string,
    options: RequestInit = {},
    isRetry = false
  ): Promise<T> {
    await this.ensureRuntimeConfigReady();

    const url = `${this.baseUrl}${endpoint}`;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(options.headers as Record<string, string> || {}),
    };

    if (this.authToken) {
      headers['Authorization'] = `Bearer ${this.authToken}`;
    }

    // Include connection ID to prevent receiving our own updates via WebSocket
    if (this.connectionId) {
      headers['X-Connection-Id'] = this.connectionId;
    }

    let response: Response;
    try {
      response = await fetch(url, {
        ...options,
        headers,
      });
    } catch (error) {
      // fetch() rejects with a TypeError when the server is unreachable
      // (backend down, offline, CORS, ...). Browsers word it differently
      // ("Failed to fetch", "NetworkError when attempting to fetch resource.").
      if (error instanceof TypeError) {
        throw new ApiError(NETWORK_ERROR_MESSAGE, null);
      }
      throw error;
    }

    // The 15-minute access token expired mid-session — use the refresh
    // token to get a new one and retry, exactly once, before giving up.
    if (
      response.status === 401 &&
      !isRetry &&
      this.refreshToken &&
      endpoint !== '/api/auth/refresh'
    ) {
      const refreshed = await this.refreshAccessToken();
      if (refreshed) {
        return this.makeRequest<T>(endpoint, options, true);
      }
    }

    if (!response.ok) {
      const errorText = await response.text();
      throw new ApiError(formatApiErrorMessage(response.status, errorText), response.status);
    }

    return response.json();
  }

  /**
   * Takes over the newer session another tab stored for the same account. After
   * a password change there, this tab's tokens are revoked; signing out would
   * delete the shared session and sign out the other tab too.
   */
  private adoptStoredSession(): boolean {
    const session = this.readStoredSession();
    if (
      !session?.refresh_token ||
      session.refresh_token === this.refreshToken ||
      session.currentPrincipal.id !== this.principalId
    ) {
      return false;
    }
    this.authToken = session.access_token;
    this.refreshToken = session.refresh_token;
    this.authStateCallbacks.forEach((callback) => callback('SIGNED_IN', session));
    return true;
  }

  /** Coalesces concurrent 401s into a single refresh call. */
  private async refreshAccessToken(): Promise<boolean> {
    if (!this.refreshToken) {
      return false;
    }

    if (!this.refreshPromise) {
      this.refreshPromise = (async () => {
        try {
          if (this.adoptStoredSession()) {
            return true;
          }
          const response = await fetch(`${this.baseUrl}/api/auth/refresh`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ refreshToken: this.refreshToken }),
          });

          if (!response.ok) {
            if (this.adoptStoredSession()) {
              return true;
            }
            this.clearAuthToken();
            this.authStateCallbacks.forEach((callback) => callback('SIGNED_OUT', null));
            return false;
          }

          const body: { data: AuthSessionApiShape } = await response.json();
          const session = this.buildSession(body.data);
          this.storeAuthToken(session.access_token, session.refresh_token);
          this.storeSession(session);
          return true;
        } catch {
          return false;
        } finally {
          this.refreshPromise = null;
        }
      })();
    }

    return this.refreshPromise;
  }

  private async initWebSocket(): Promise<void> {
    if (typeof window === 'undefined') {
      console.log('[RustBackend] Skipping WebSocket in SSR');
      return;
    }

    // The constructor already starts this (restoring a stored session),
    // before init.ts has handed over the runtime-config promise; one tick
    // later it is in place, so the socket uses the configured URL and not
    // the built-in default.
    await Promise.resolve();
    await this.ensureRuntimeConfigReady();

    // Don't connect if we don't have an auth token
    if (!this.authToken) {
      console.log('[RustBackend] No auth token available, skipping WebSocket connection');
      return;
    }

    // Don't create multiple connections
    if (this.ws && this.ws.readyState === WebSocket.CONNECTING) {
      console.log('[RustBackend] WebSocket already connecting, skipping');
      return;
    }
    
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      console.log('[RustBackend] WebSocket already connected, skipping');
      return;
    }

    try {
      const wsUrl = `${this.wsUrl}/ws`;
      console.log('[RustBackend] Attempting to connect to WebSocket:', wsUrl);
      this.ws = new WebSocket(wsUrl);

      this.ws.onopen = () => {
        console.log('[RustBackend] WebSocket connected, sending auth token');
        this.wsReconnectAttempts = 0;
        
        // Send auth token immediately (required by backend)
        if (this.authToken) {
          this.ws?.send(JSON.stringify({
            token: this.authToken
          }));
        } else {
          console.warn('[RustBackend] No auth token available for WebSocket auth');
          this.ws?.close();
        }
      };

      this.ws.onmessage = (event) => {
        try {
          const message = JSON.parse(event.data);
          console.log('[RustBackend] Received WebSocket message:', message);
          
          // Handle auth responses
          if (message.type === 'auth_success') {
            console.log('[RustBackend] WebSocket authentication successful');
            this.wsAuthRefreshAttempted = false;
          } else if (message.type === 'auth_error') {
            console.error('[RustBackend] WebSocket authentication failed:', message.message);
            this.wsAuthFailed = true;
            this.ws?.close();
            return;
          }
          
          this.handleWebSocketMessage(message);
        } catch (error) {
          console.error('[RustBackend] Failed to parse WebSocket message:', error, 'Raw data:', event.data);
        }
      };

      this.ws.onclose = () => {
        console.log('[RustBackend] WebSocket disconnected');
        this.ws = null;
        if (this.wsAuthFailed) {
          this.wsAuthFailed = false;
          void this.reconnectAfterAuthError();
          return;
        }
        this.scheduleReconnect();
      };

      this.ws.onerror = (error) => {
        console.error('[RustBackend] WebSocket error:', error);
      };
    } catch (error) {
      console.error('[RustBackend] Failed to initialize WebSocket:', error);
      this.scheduleReconnect();
    }
  }

  /**
   * Retrying with a rejected (expired or revoked) token can never succeed, so
   * refresh it first; a failed refresh signs the user out (see
   * refreshAccessToken), which leaves no token and so no reconnect.
   */
  private async reconnectAfterAuthError(): Promise<void> {
    if (this.wsAuthRefreshAttempted) {
      console.error('[RustBackend] WebSocket still rejected after token refresh, giving up');
      return;
    }
    this.wsAuthRefreshAttempted = true;

    const refreshed = await this.refreshAccessToken();
    if (refreshed && !this.ws) {
      console.log('[RustBackend] Token refreshed, reconnecting WebSocket');
      this.initWebSocket();
    }
  }

  /** Reconnects the realtime WebSocket after it gave up, e.g. once the network is back. */
  reconnectRealtime(): void {
    this.wsReconnectAttempts = 0;
    if (!this.ws) {
      void this.initWebSocket();
    }
  }

  private scheduleReconnect(): void {
    if (this.wsReconnectAttempts >= this.maxReconnectAttempts) {
      console.error('[RustBackend] Max WebSocket reconnection attempts reached');
      return;
    }

    this.wsReconnectAttempts++;
    const delay = this.reconnectDelay * Math.pow(2, this.wsReconnectAttempts - 1);
    
    setTimeout(() => {
      console.log(`[RustBackend] Attempting WebSocket reconnection (${this.wsReconnectAttempts}/${this.maxReconnectAttempts})`);
      this.initWebSocket();
    }, delay);
  }

  private handleWebSocketMessage(message: WebSocketMessage): void {
    // Handle auth responses first
    if (message.type === 'auth_success') {
      console.log('[RustBackend] WebSocket authentication successful');
      // Store connection ID to exclude self from broadcasts
      if ((message as any).connection_id) {
        this.connectionId = (message as any).connection_id;
        console.log('[RustBackend] Connection ID stored:', this.connectionId);
      }
      return;
    } else if (message.type === 'auth_error') {
      console.error('[RustBackend] WebSocket authentication failed:', message.message);
      this.ws?.close();
      return;
    }

    // Handle backend message format (data change notifications)
    if (message.event_type && message.table) {
      console.log(`[RustBackend] Processing ${message.event_type} event for table ${message.table}`);
      const callback = this.subscriptions.get(message.table);
      if (callback) {
        console.log(`[RustBackend] Found subscription callback for table ${message.table}`);
        const realtimeMessage: RealtimeMessage = {
          eventType: message.event_type as 'INSERT' | 'UPDATE' | 'DELETE',
          schema: 'public',
          table: message.table,
          commit_timestamp: new Date().toISOString(),
          new: message.event_type === 'DELETE' ? undefined : message.data,
          // The backend sends no data with a DELETE, only the record id.
          old: message.event_type === 'DELETE' ? (message.data ?? (message.record_id ? { id: message.record_id } : undefined)) : undefined,
        };
        console.log(`[RustBackend] Calling subscription callback with:`, realtimeMessage);
        callback(realtimeMessage);
      } else {
        console.warn(`[RustBackend] No subscription callback found for table ${message.table}`);
        console.log(`[RustBackend] Available subscriptions:`, Array.from(this.subscriptions.keys()));
      }
      return;
    }

    // Handle legacy message format
    switch (message.type) {
      case 'subscription':
        if (message.table && message.eventType) {
          const callback = this.subscriptions.get(message.table);
          if (callback) {
            const realtimeMessage: RealtimeMessage = {
              eventType: message.eventType,
              schema: message.schema || 'public',
              table: message.table,
              commit_timestamp: message.commit_timestamp || new Date().toISOString(),
              new: message.new,
              old: message.old,
            };
            callback(realtimeMessage);
          }
        }
        break;
        
      case 'auth_change':
        if (message.event) {
          this.authStateCallbacks.forEach(callback => {
            callback(message.event!, message.session || null);
          });
        }
        break;
        
      case 'error':
        console.error('[RustBackend] WebSocket error:', message.error);
        break;
    }
  }

  private subscribe(table: string, callback: (payload: RealtimeMessage<any>) => void): RealtimeSubscription {
    const id = `${table}_${Date.now()}_${Math.random()}`;
    this.subscriptions.set(table, callback);
    
    // Send subscription message to WebSocket
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({
        type: 'subscribe',
        table: table
      }));
    }

    return {
      id,
      unsubscribe: () => {
        this.subscriptions.delete(table);
        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
          this.ws.send(JSON.stringify({
            type: 'unsubscribe',
            table: table
          }));
        }
      }
    };
  }


  // Authentication methods
  auth = {
    signUp: async (request: SignUpRequest): Promise<AuthResponse> => {
      try {
        const saltHex = await createPasswordSalt();
        const credentials = await deriveAccountCredentials(request.email, request.password, saltHex, LATEST_KDF_VERSION);
        const kekKeyPair = await deriveKekKeyPair(credentials.cryptKey);

        const response = await this.makeRequest<{ data: AuthSessionApiShape }>('/api/auth/register', {
          method: 'POST',
          body: JSON.stringify({
            email: credentials.email,
            authKey: credentials.authKey,
            kekPublicKey: kekKeyPair.kekPublicKey,
            saltHex,
            kdfVersion: LATEST_KDF_VERSION,
          }),
        });

        const session = this.buildSession(response.data);
        this.storeAuthToken(session.access_token, session.refresh_token);
        storeCryptKey(credentials.cryptKey);
        this.storeSession(session);

        // Registering also signs the new account in.
        this.authStateCallbacks.forEach((callback) => callback('SIGNED_IN', session));

        return { session, user: session.user, error: null };
      } catch (error) {
        return {
          session: null,
          user: null,
          error: error instanceof Error ? error.message : 'Sign up failed',
        };
      }
    },

    signIn: async (request: SignInRequest): Promise<AuthResponse> => {
      try {
        const salt = await this.fetchSalt(request.email);
        const credentials = await deriveAccountCredentials(request.email, request.password, salt.saltHex, salt.kdfVersion);

        const response = await this.makeRequest<{ data: AuthSessionApiShape }>('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({
            email: credentials.email,
            authKey: credentials.authKey,
          }),
        });

        const session = this.buildSession(response.data);
        this.storeAuthToken(session.access_token, session.refresh_token);
        storeCryptKey(credentials.cryptKey);
        this.storeSession(session);

        this.authStateCallbacks.forEach((callback) => callback('SIGNED_IN', session));

        return { session, user: session.user, error: null };
      } catch (error) {
        return {
          session: null,
          user: null,
          error: error instanceof Error ? error.message : 'Sign in failed',
        };
      }
    },

    getEntitlement: async (): Promise<Entitlement> => {
      const response = await this.makeRequest<{ data: Entitlement }>('/api/account/entitlement');
      return response.data;
    },

    createHandover: async (encryptedPayload?: string): Promise<{ code: string }> => {
      const response = await this.makeRequest<{ data: { code: string } }>('/api/auth/handover', {
        method: 'POST',
        body: JSON.stringify({ encryptedPayload: encryptedPayload ?? null }),
      });
      return { code: response.data.code };
    },

    signInWithHandover: async (
      code: string,
      unsealCryptKey: (encryptedPayload: string) => Promise<CryptKey>,
      confirmAccount?: (email: string) => Promise<boolean>,
    ): Promise<AuthResponse> => {
      try {
        await this.ensureRuntimeConfigReady();
        // Plain fetch, not makeRequest: a stale token of an earlier session
        // must not be attached or refreshed for this public endpoint.
        let response: Response;
        try {
          response = await fetch(`${this.baseUrl}/api/auth/handover/redeem`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ code }),
          });
        } catch (error) {
          if (error instanceof TypeError) {
            throw new ApiError(NETWORK_ERROR_MESSAGE, null);
          }
          throw error;
        }
        if (!response.ok) {
          throw new Error('This sign-in link has expired or was already used. Please sign in again.');
        }
        const body: { data: { session: AuthSessionApiShape; encryptedPayload: string | null } } =
          await response.json();
        if (!body.data.encryptedPayload) {
          throw new Error('The sign-in link did not include the key to your data. Please sign in with your password.');
        }
        const cryptKey = await unsealCryptKey(body.data.encryptedPayload);

        const session = this.buildSession(body.data.session);
        // Anyone can make a sign-in link for their own account and send it
        // around; whoever opens it would then work in that account, and its
        // owner could read everything they enter. So unless this browser is
        // already signed in to the same account, ask first, showing which
        // account it is. Nothing is stored before that.
        const signedInEmail = this.readStoredSession()?.user.email?.toLowerCase();
        if (confirmAccount && signedInEmail !== session.user.email.toLowerCase()) {
          if (!(await confirmAccount(session.user.email))) {
            return { session: null, user: null, error: 'cancelled' };
          }
        }
        this.storeAuthToken(session.access_token, session.refresh_token);
        storeCryptKey(cryptKey);
        this.storeSession(session);
        this.authStateCallbacks.forEach((callback) => callback('SIGNED_IN', session));

        return { session, user: session.user, error: null };
      } catch (error) {
        return {
          session: null,
          user: null,
          error: error instanceof Error ? error.message : 'Sign in failed',
        };
      }
    },

    signOut: async (): Promise<{ error: string | null }> => {
      this.clearAuthToken();
      this.authStateCallbacks.forEach((callback) => callback('SIGNED_OUT', null));
      return { error: null };
    },

    deleteAccount: async (): Promise<{ error: string | null }> => {
      try {
        await this.makeRequest('/api/auth/account', { method: 'DELETE' });
      } catch (error) {
        return { error: error instanceof Error ? error.message : 'Deleting the account failed' };
      }
      return this.auth.signOut();
    },

    getSession: async (): Promise<{ data: { session: AuthSession | null }, error: string | null }> => {
      if (!this.authToken) {
        return { data: { session: null }, error: null };
      }
      const session = this.readStoredSession();
      return { data: { session }, error: null };
    },

    getUser: async (): Promise<{ data: { user: AuthUser | null }, error: string | null }> => {
      const { data } = await this.auth.getSession();
      return { data: { user: data.session?.user ?? null }, error: null };
    },

    /**
     * Changes the password in one server transaction (`/api/auth/rotate-password`):
     * every key of the account is rewrapped for the new password first and
     * sent along, and the server switches only if that covers all of them.
     * A failure at any point leaves the old password and every record as
     * they were. Other devices are signed out.
     */
    updatePassword: async (request: UpdatePasswordRequest): Promise<{ error: string | null }> => {
      if (!request.currentPassword) {
        return { error: 'Enter your current password.' };
      }
      return this.changeCredentials(request.currentPassword, request.password);
    },

    /**
     * Moves an account still on older password settings (KDF version) to the
     * latest ones, keeping the password: the same atomic rewrap as a password
     * change. Run right after a password sign-in, before the app loads. Other
     * devices of the account are signed out, as with a password change: their
     * keys stop working.
     */
    upgradeKdf: async (password: string): Promise<{ upgraded: boolean; error: string | null }> => {
      const session = this.readStoredSession();
      if (!session || session.currentPrincipal.kind !== 'user') {
        return { upgraded: false, error: null };
      }
      const { kdfVersion } = await this.fetchSalt(session.user.email);
      if (kdfVersion >= LATEST_KDF_VERSION) {
        return { upgraded: false, error: null };
      }
      const { error } = await this.changeCredentials(password, password);
      return { upgraded: !error, error };
    },

    getRecoveryStatus: async (): Promise<RecoveryStatus | null> => this.fetchRecovery(),

    setRecoveryKey: async (password: string, recoveryKey: Uint8Array): Promise<{ error: string | null }> => {
      try {
        const current = await this.checkCurrentPassword(password);
        await this.makeRequest('/api/auth/recovery', {
          method: 'PUT',
          body: JSON.stringify({
            currentAuthKey: current.authKey,
            ...(await sealForRecovery(recoveryKey, current.cryptKey)),
          }),
        });
        return { error: null };
      } catch (error) {
        return { error: error instanceof Error ? error.message : 'Saving the recovery phrase failed' };
      }
    },

    revealRecoveryKey: async (password: string): Promise<{ recoveryKey: Uint8Array | null; error: string | null }> => {
      try {
        const current = await this.checkCurrentPassword(password);
        const recovery = await this.fetchRecovery();
        return {
          recoveryKey: recovery && (await openSealedRecoveryKey(recovery.sealedRecoveryKey, current.cryptKey)),
          error: null,
        };
      } catch (error) {
        return { recoveryKey: null, error: error instanceof Error ? error.message : 'Reading the recovery phrase failed' };
      }
    },

    removeRecoveryKey: async (password: string): Promise<{ error: string | null }> => {
      try {
        const current = await this.checkCurrentPassword(password);
        await this.makeRequest('/api/auth/recovery/remove', {
          method: 'POST',
          body: JSON.stringify({ currentAuthKey: current.authKey }),
        });
        return { error: null };
      } catch (error) {
        return { error: error instanceof Error ? error.message : 'Removing the recovery phrase failed' };
      }
    },

    /**
     * The phrase opens the account's crypt key; from there it is a normal
     * password change, so all data stays readable. The phrase keeps working
     * afterwards. If the change fails, this browser is signed out again: the
     * user does not know the password that is still valid.
     */
    recoverAccount: async (request: RecoverAccountRequest): Promise<RecoverAccountResponse> => {
      let opened: { session: AuthSessionApiShape; sealedCryptKey: string };
      try {
        const response = await this.makeRequest<{ data: typeof opened }>('/api/auth/recovery/open', {
          method: 'POST',
          body: JSON.stringify({
            email: request.email.trim(),
            authKey: await deriveRecoveryAuthKey(request.recoveryKey),
          }),
        });
        opened = response.data;
      } catch (error) {
        return {
          error: error instanceof Error ? error.message : 'Recovering the account failed',
          notRecognized: error instanceof ApiError && error.status === 401,
        };
      }

      try {
        const cryptKey = await openSealedCryptKey(opened.sealedCryptKey, request.recoveryKey);
        const session = this.buildSession(opened.session);
        this.storeAuthToken(session.access_token, session.refresh_token);
        storeCryptKey(cryptKey);
        this.storeSession(session);
        await request.beforePasswordChange?.();

        const { authKey } = await deriveApiTokenCredentials(cryptKeyToHex(cryptKey));
        const { error } = await this.rotateCredentials({ authKey, cryptKey }, request.newPassword);
        if (error) {
          this.clearAuthToken();
        }
        return { error };
      } catch (error) {
        this.clearAuthToken();
        return { error: error instanceof Error ? error.message : 'Recovering the account failed' };
      }
    },

    onAuthStateChange: (callback: (event: string, session: AuthSession | null) => void) => {
      this.authStateCallbacks.add(callback);

      return {
        data: {
          subscription: {
            unsubscribe: () => {
              this.authStateCallbacks.delete(callback);
            }
          }
        }
      };
    },

    /**
     * Re-fetches this account's linked principals (owner + every api user)
     * and updates the stored session in place — needed after creating or
     * deleting an api user, so this tab's `recipients` map (who new/edited
     * records get wrapped for) picks up the change without a full re-login.
     */
    refreshLinkedPrincipals: async (): Promise<LinkedPrincipal[]> => {
      const response = await this.makeRequest<{ data: LinkedPrincipal[] }>('/api/auth/linked-principals');
      const session = this.readStoredSession();
      if (session) {
        this.storeSession({ ...session, linkedPrincipals: response.data });
      }
      return response.data;
    },
  };

  /**
   * Changes the account's password (or, with the same one, its password
   * settings) in one server transaction (`/api/auth/rotate-password`): every
   * key of the account is rewrapped for the new key first and sent along,
   * and the server switches only if that covers all of them. A failure at
   * any point leaves the old password and every record as they were. Other
   * devices are signed out.
   */
  private async rotateCredentials(
    current: { authKey: string; cryptKey: CryptKey },
    newPassword: string,
  ): Promise<{ error: string | null }> {
    try {
      const session = this.readStoredSession();
      if (!session || session.currentPrincipal.kind !== 'user') {
        return { error: 'Not signed in' };
      }
      const { saltHex } = await this.fetchSalt(session.user.email);
      // The new keys always use the latest password settings.
      const next = await deriveAccountCredentials(session.user.email, newPassword, saltHex, LATEST_KDF_VERSION);
      const nextKekPublicKey = await ownKekPublicKey(next.cryptKey);
      const ownerId = session.currentPrincipal.id;

      // Api users stay pinned only if they were pinned (trusted) before.
      const apiUsers = (await this.apiUsers.list()).data ?? [];
      const apiUserPins: { apiUserId: string; kekPinHex: string }[] = [];
      for (const apiUser of apiUsers) {
        if (await verifyApiUserPin(current.cryptKey, apiUser.id, apiUser.latestKekPublicKey, apiUser.kekPinHex)) {
          apiUserPins.push({
            apiUserId: apiUser.id,
            kekPinHex: await computeApiUserPin(next.cryptKey, apiUser.id, apiUser.latestKekPublicKey),
          });
        }
      }

      let response: { data: AuthSessionApiShape } | null = null;
      for (let attempt = 1; !response; attempt += 1) {
        const rewrappedDeks = await this.rewrapOwnerDeks(current.cryptKey, ownerId, nextKekPublicKey, null);
        const recovery = await this.resealRecovery(current.cryptKey, next.cryptKey);
        try {
          response = await this.makeRequest<{ data: AuthSessionApiShape }>('/api/auth/rotate-password', {
            method: 'POST',
            body: JSON.stringify({
              currentAuthKey: current.authKey,
              newAuthKey: next.authKey,
              newKdfVersion: LATEST_KDF_VERSION,
              kekPublicKey: nextKekPublicKey,
              rewrappedDeks,
              apiUserPins,
              recovery,
            }),
          });
        } catch (error) {
          // 409: a record or the recovery phrase changed while we rewrapped; fetch the keys again.
          if (error instanceof ApiError && error.status === 409 && attempt < 3) continue;
          throw error;
        }
      }

      const newSession = this.buildSession(response.data);
      this.storeAuthToken(newSession.access_token, newSession.refresh_token);
      storeCryptKey(next.cryptKey);
      this.storeSession(newSession);

      // A record another device wrote in the moment of the switch may still
      // be wrapped for the old key, which we hold only now: move it over.
      try {
        const leftovers = await this.rewrapOwnerDeks(current.cryptKey, ownerId, nextKekPublicKey, nextKekPublicKey);
        if (leftovers.length > 0) {
          await this.makeRequest('/api/auth/owner-deks', {
            method: 'POST',
            body: JSON.stringify({ rewrappedDeks: leftovers }),
          });
        }
      } catch (error) {
        console.error('[RustBackend] Could not move leftover keys to the new password:', error);
      }

      this.authStateCallbacks.forEach((callback) => callback('SIGNED_IN', newSession));
      return { error: null };
    } catch (error) {
      return { error: error instanceof Error ? error.message : 'Failed to update password' };
    }
  }

  private async changeCredentials(currentPassword: string, newPassword: string): Promise<{ error: string | null }> {
    try {
      return await this.rotateCredentials(await this.checkCurrentPassword(currentPassword), newPassword);
    } catch (error) {
      return { error: error instanceof Error ? error.message : 'Failed to update password' };
    }
  }

  /**
   * The signed-in user's keys from the password just entered. Compared with
   * the stored key, so a wrong password stops here; throws then.
   */
  private async checkCurrentPassword(password: string): Promise<{ authKey: string; cryptKey: CryptKey }> {
    const session = this.readStoredSession();
    if (!session || session.currentPrincipal.kind !== 'user') {
      throw new Error('Not signed in');
    }
    const { saltHex, kdfVersion } = await this.fetchSalt(session.user.email);
    const current = await deriveAccountCredentials(session.user.email, password, saltHex, kdfVersion);
    const storedCryptKey = getStoredCryptKey();
    if (!storedCryptKey || cryptKeyToHex(storedCryptKey) !== cryptKeyToHex(current.cryptKey)) {
      throw new Error(WRONG_PASSWORD);
    }
    return current;
  }

  /** The account's recovery phrase, or null without one. */
  private async fetchRecovery(): Promise<(RecoveryStatus & { sealedRecoveryKey: string }) | null> {
    const response = await this.makeRequest<{ data: (RecoveryStatus & { sealedRecoveryKey: string }) | null }>(
      '/api/auth/recovery',
    );
    return response.data;
  }

  /** The recovery phrase's seals for the next crypt key, so that the same phrase opens it. */
  private async resealRecovery(cryptKey: CryptKey, nextCryptKey: CryptKey): Promise<RecoveryKeyMaterial | null> {
    const recovery = await this.fetchRecovery().catch((error: unknown) => {
      // A server from before recovery phrases existed.
      if (error instanceof ApiError && error.status === 404) return null;
      throw error;
    });
    return recovery && sealForRecovery(await openSealedRecoveryKey(recovery.sealedRecoveryKey, cryptKey), nextCryptKey);
  }

  /** The account's salt and password settings version (1 from servers without versions). */
  private async fetchSalt(email: string): Promise<{ saltHex: string; kdfVersion: number }> {
    const response = await this.makeRequest<{ data: { saltHex: string; kdfVersion?: number } }>('/api/auth/salt', {
      method: 'POST',
      body: JSON.stringify({ email }),
    });
    return { saltHex: response.data.saltHex, kdfVersion: response.data.kdfVersion ?? 1 };
  }

  /**
   * Every wrapped DEK of the owner, rewrapped from `oldCryptKey` for
   * `newKekPublicKey`; with `skipKek`, wraps already on that KEK are left out.
   */
  private async rewrapOwnerDeks(
    oldCryptKey: CryptKey,
    ownerId: string,
    newKekPublicKey: string,
    skipKek: string | null,
  ): Promise<{ resourceId: string; wrappedDek: WrappedDekPayload }[]> {
    const response = await this.makeRequest<{ data: { resourceId: string; wrappedDek: WrappedDekPayload }[] }>(
      '/api/auth/owner-deks',
    );
    const pending = response.data.filter(
      (entry) => !skipKek || entry.wrappedDek.kek_public_key.toLowerCase() !== skipKek,
    );
    return Promise.all(
      pending.map(async (entry) => ({
        resourceId: entry.resourceId,
        wrappedDek: await rewrapWrappedDek(entry.wrappedDek, oldCryptKey, ownerId, newKekPublicKey),
      })),
    );
  }

  private buildSession(data: AuthSessionApiShape): AuthSession {
    return {
      user: { id: data.userId, email: data.email, created_at: new Date().toISOString() },
      access_token: data.token,
      refresh_token: data.refreshToken,
      expires_at: Date.now() + 15 * 60 * 1000,
      currentPrincipal: data.currentPrincipal,
      kekMetadatas: data.kekMetadatas,
      linkedPrincipals: data.linkedPrincipals,
    };
  }

  // API user (scoped access principal) methods
  apiUsers = {
    list: async (): Promise<ApiResponse<ApiUser[]>> => {
      return this.makeRequest<ApiResponse<ApiUser[]>>('/api/auth/api-users');
    },

    create: async (request: {
      apiUserId: string;
      authKey: string;
      kekPublicKey: string;
      encryptedLabel: { algorithm: string; ciphertext_hex: string; nonce_hex: string; version: number };
      encryptedLabelDeks: WrappedDekPayload[];
      kekPinHex: string;
    }): Promise<ApiResponse<ApiUser>> => {
      return this.makeRequest<ApiResponse<ApiUser>>('/api/auth/api-users', {
        method: 'POST',
        body: JSON.stringify(request),
      });
    },

    delete: async (id: string): Promise<{ error: string | null; status?: number | null }> => {
      try {
        await this.makeRequest(`/api/auth/api-users/${id}`, { method: 'DELETE' });
        return { error: null };
      } catch (error) {
        return { status: error instanceof ApiError ? error.status : undefined, error: error instanceof Error ? error.message : 'Failed to delete api user' };
      }
    },

    /** Stores the owner's pin of an api user's key (see computeApiUserPin). */
    setPin: async (apiUserId: string, kekPinHex: string): Promise<ApiResponse<ApiUser>> => {
      return this.makeRequest<ApiResponse<ApiUser>>(`/api/auth/api-users/${apiUserId}/pin`, {
        method: 'PUT',
        body: JSON.stringify({ kekPinHex }),
      });
    },

    provisionDeks: async (
      apiUserId: string,
      deks: { resource_id: string; wrapped_dek: WrappedDekPayload }[],
    ): Promise<ApiResponse<ApiUser>> => {
      return this.makeRequest<ApiResponse<ApiUser>>(`/api/auth/api-users/${apiUserId}/deks`, {
        method: 'POST',
        // The backend's ProvisionApiUserDekEntry is camelCase.
        body: JSON.stringify({
          deks: deks.map((entry) => ({ resourceId: entry.resource_id, wrappedDek: entry.wrapped_dek })),
        }),
      });
    },

    createApiToken,
    deriveApiTokenCredentials,
  };

  // Can-do list methods
  canDoList = {
    getAll: async (options?: QueryOptions): Promise<PaginatedResponse<CanDoItemEncrypted>> => {
      const params = new URLSearchParams();
      if (options?.limit) params.append('limit', options.limit.toString());
      if (options?.offset) params.append('offset', options.offset.toString());
      
      return this.makeRequest<PaginatedResponse<CanDoItemEncrypted>>(`/api/can-do-list?${params}`);
    },

    // Alias for getAll to match the expected interface
    list: async (options?: QueryOptions): Promise<PaginatedResponse<CanDoItemEncrypted>> => {
      return this.canDoList.getAll(options);
    },

    getById: async (id: string): Promise<ApiResponse<CanDoItemEncrypted>> => {
      return this.makeRequest<ApiResponse<CanDoItemEncrypted>>(`/api/can-do-list/${id}`);
    },

    create: async (request: CreateCanDoItemRequest): Promise<ApiResponse<CanDoItemEncrypted>> => {
      return this.makeRequest<ApiResponse<CanDoItemEncrypted>>('/api/can-do-list', {
        method: 'POST',
        body: JSON.stringify(request),
      });
    },

    update: async (request: UpdateCanDoItemRequest): Promise<ApiResponse<CanDoItemEncrypted>> => {
      return this.makeRequest<ApiResponse<CanDoItemEncrypted>>(`/api/can-do-list/${request.id}`, {
        method: 'PUT',
        body: JSON.stringify(request),
      });
    },

    delete: async (id: string): Promise<{ error: string | null; status?: number | null }> => {
      try {
        await this.makeRequest(`/api/can-do-list/${id}`, {
          method: 'DELETE',
        });
        return { error: null };
      } catch (error) {
        return { status: error instanceof ApiError ? error.status : undefined, error: error instanceof Error ? error.message : 'Failed to delete item' };
      }
    },

    subscribe: (callback: (payload: RealtimeMessage<CanDoItemEncrypted>) => void): RealtimeSubscription => {
      return this.subscribe('can_do_list', callback);
    }
  };

  // Project methods
  projects = {
    getAll: async (options?: QueryOptions): Promise<PaginatedResponse<ProjectEncrypted>> => {
      const params = new URLSearchParams();
      if (options?.limit) params.append('limit', options.limit.toString());
      if (options?.offset) params.append('offset', options.offset.toString());
      if (options?.all) params.append('all', 'true');
      
      return this.makeRequest<PaginatedResponse<ProjectEncrypted>>(`/api/projects?${params}`);
    },

    // Alias for getAll to match the expected interface
    list: async (options?: QueryOptions): Promise<PaginatedResponse<ProjectEncrypted>> => {
      return this.projects.getAll(options);
    },

    getById: async (id: string): Promise<ApiResponse<ProjectEncrypted>> => {
      return this.makeRequest<ApiResponse<ProjectEncrypted>>(`/api/projects/${id}`);
    },

    create: async (request: CreateProjectRequest): Promise<ApiResponse<ProjectEncrypted>> => {
      return this.makeRequest<ApiResponse<ProjectEncrypted>>('/api/projects', {
        method: 'POST',
        body: JSON.stringify(request),
      });
    },

    update: async (request: UpdateProjectRequest): Promise<ApiResponse<ProjectEncrypted>> => {
      return this.makeRequest<ApiResponse<ProjectEncrypted>>(`/api/projects/${request.id}`, {
        method: 'PUT',
        body: JSON.stringify(request),
      });
    },

    delete: async (id: string, options?: { recursive?: boolean }): Promise<{ error: string | null; status?: number | null }> => {
      try {
        const query = options?.recursive ? '?recursive=true' : '';
        await this.makeRequest(`/api/projects/${id}${query}`, {
          method: 'DELETE',
        });
        return { error: null };
      } catch (error) {
        return { status: error instanceof ApiError ? error.status : undefined, error: error instanceof Error ? error.message : 'Failed to delete project' };
      }
    },

    subscribe: (callback: (payload: RealtimeMessage<ProjectEncrypted>) => void): RealtimeSubscription => {
      return this.subscribe('projects', callback);
    }
  };

  // Calendar methods
  calendars = {
    getAll: async (options?: QueryOptions): Promise<PaginatedResponse<CalendarEncrypted>> => {
      const params = new URLSearchParams();
      if (options?.limit) params.append('limit', options.limit.toString());
      if (options?.offset) params.append('offset', options.offset.toString());
      
      return this.makeRequest<PaginatedResponse<CalendarEncrypted>>(`/api/calendars?${params}`);
    },

    // Alias for getAll to match the expected interface
    list: async (options?: QueryOptions): Promise<PaginatedResponse<CalendarEncrypted>> => {
      return this.calendars.getAll(options);
    },

    getById: async (id: string): Promise<ApiResponse<CalendarEncrypted>> => {
      return this.makeRequest<ApiResponse<CalendarEncrypted>>(`/api/calendars/${id}`);
    },

    create: async (request: CreateCalendarRequest): Promise<ApiResponse<CalendarEncrypted>> => {
      return this.makeRequest<ApiResponse<CalendarEncrypted>>('/api/calendars', {
        method: 'POST',
        body: JSON.stringify(request),
      });
    },

    update: async (request: UpdateCalendarRequest): Promise<ApiResponse<CalendarEncrypted>> => {
      return this.makeRequest<ApiResponse<CalendarEncrypted>>(`/api/calendars/${request.id}`, {
        method: 'PUT',
        body: JSON.stringify(request),
      });
    },

    delete: async (id: string): Promise<{ error: string | null; status?: number | null }> => {
      try {
        await this.makeRequest(`/api/calendars/${id}`, {
          method: 'DELETE',
        });
        return { error: null };
      } catch (error) {
        return { status: error instanceof ApiError ? error.status : undefined, error: error instanceof Error ? error.message : 'Failed to delete calendar' };
      }
    },

    subscribe: (callback: (payload: RealtimeMessage<CalendarEncrypted>) => void): RealtimeSubscription => {
      return this.subscribe('calendars', callback);
    }
  };

  // Calendar event methods
  calendarEvents = {
    getAll: async (options?: QueryOptions): Promise<PaginatedResponse<CalendarEventEncrypted>> => {
      const params = new URLSearchParams();
      if (options?.limit) params.append('limit', options.limit.toString());
      if (options?.offset) params.append('offset', options.offset.toString());
      
      return this.makeRequest<PaginatedResponse<CalendarEventEncrypted>>(`/api/calendar-events?${params}`);
    },

    // Alias for getAll to match the expected interface
    list: async (options?: QueryOptions): Promise<PaginatedResponse<CalendarEventEncrypted>> => {
      return this.calendarEvents.getAll(options);
    },

    getByDateRange: async (
      startDate: string,
      endDate: string,
      calendarIds?: string[]
    ): Promise<PaginatedResponse<CalendarEventEncrypted>> => {
      const params = new URLSearchParams();
      params.append('start_date', startDate);
      params.append('end_date', endDate);
      if (calendarIds?.length) {
        params.append('calendar_ids', calendarIds.join(','));
      }
      
      return this.makeRequest<PaginatedResponse<CalendarEventEncrypted>>(`/api/calendar-events/range?${params}`);
    },

    getById: async (id: string): Promise<ApiResponse<CalendarEventEncrypted>> => {
      return this.makeRequest<ApiResponse<CalendarEventEncrypted>>(`/api/calendar-events/${id}`);
    },

    create: async (request: CreateCalendarEventRequest): Promise<ApiResponse<CalendarEventEncrypted>> => {
      return this.makeRequest<ApiResponse<CalendarEventEncrypted>>('/api/calendar-events', {
        method: 'POST',
        body: JSON.stringify(request),
      });
    },

    update: async (request: UpdateCalendarEventRequest): Promise<ApiResponse<CalendarEventEncrypted>> => {
      return this.makeRequest<ApiResponse<CalendarEventEncrypted>>(`/api/calendar-events/${request.id}`, {
        method: 'PUT',
        body: JSON.stringify(request),
      });
    },

    delete: async (id: string): Promise<{ error: string | null; status?: number | null }> => {
      try {
        await this.makeRequest(`/api/calendar-events/${id}`, {
          method: 'DELETE',
        });
        return { error: null };
      } catch (error) {
        return { status: error instanceof ApiError ? error.status : undefined, error: error instanceof Error ? error.message : 'Failed to delete event' };
      }
    },

    subscribe: (callback: (payload: RealtimeMessage<CalendarEventEncrypted>) => void): RealtimeSubscription => {
      return this.subscribe('calendar_events', callback);
    }
  };

  countdowns = {
    getAll: async (options?: QueryOptions): Promise<PaginatedResponse<CountdownEncrypted>> => {
      const params = new URLSearchParams();
      if (options?.limit) params.append('limit', options.limit.toString());
      if (options?.offset) params.append('offset', options.offset.toString());

      return this.makeRequest<PaginatedResponse<CountdownEncrypted>>(`/api/countdowns?${params}`);
    },

    getById: async (id: string): Promise<ApiResponse<CountdownEncrypted>> => {
      return this.makeRequest<ApiResponse<CountdownEncrypted>>(`/api/countdowns/${id}`);
    },

    create: async (request: CreateCountdownRequest): Promise<ApiResponse<CountdownEncrypted>> => {
      return this.makeRequest<ApiResponse<CountdownEncrypted>>('/api/countdowns', {
        method: 'POST',
        body: JSON.stringify(request),
      });
    },

    update: async (request: UpdateCountdownRequest): Promise<ApiResponse<CountdownEncrypted>> => {
      return this.makeRequest<ApiResponse<CountdownEncrypted>>(`/api/countdowns/${request.id}`, {
        method: 'PUT',
        body: JSON.stringify(request),
      });
    },

    delete: async (id: string): Promise<{ error: string | null; status?: number | null }> => {
      try {
        await this.makeRequest(`/api/countdowns/${id}`, {
          method: 'DELETE',
        });
        return { error: null };
      } catch (error) {
        return { status: error instanceof ApiError ? error.status : undefined, error: error instanceof Error ? error.message : 'Failed to delete countdown' };
      }
    },

    subscribe: (callback: (payload: RealtimeMessage<CountdownEncrypted>) => void): RealtimeSubscription => {
      return this.subscribe('countdowns', callback);
    },
  };

  // User Settings methods
  userSettings = {
    get: async (): Promise<ApiResponse<UserSettingsEncrypted>> => {
      return this.makeRequest<ApiResponse<UserSettingsEncrypted>>('/api/user-settings');
    },

    update: async (request: UpdateUserSettingsRequest): Promise<ApiResponse<UserSettingsEncrypted>> => {
      return this.makeRequest<ApiResponse<UserSettingsEncrypted>>('/api/user-settings', {
        method: 'PUT',
        body: JSON.stringify(request),
      });
    },
  };
}

export default RustBackendImpl;

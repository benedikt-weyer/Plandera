import type { ReminderChoice, ReminderSettings } from '@/utils/reminders/reminders';

/**
 * Type definitions for backend API interactions
 */

// A record's DEK, wrapped for one principal's ML-KEM-768 KEK. Field names
// match the Rust `WrappedDekPayload` struct's wire format exactly — it is
// never camelCase-renamed, even when nested inside a camelCase auth request.
export interface WrappedDekPayload {
  user_id: string;
  kek_public_key: string;
  algorithm: string;
  kem_ciphertext_hex: string;
  wrapped_dek_hex: string;
  nonce_hex: string;
  version: number;
}

export interface KekMetadata {
  kekEpochVersion: number;
  kekPublicKey: string;
}

export type PrincipalKind = 'user' | 'api_user';

export interface PrincipalSummary {
  id: string;
  kind: PrincipalKind;
  email?: string;
  username?: string;
}

export interface LinkedPrincipal {
  id: string;
  kind: PrincipalKind;
  email?: string;
  username?: string;
  latestKekEpochVersion: number;
  latestKekPublicKey: string;
  /** The owner's pin of an api user's key; null when not pinned (and for the owner). */
  kekPinHex?: string | null;
}

// Authentication types
export interface AuthUser {
  id: string;
  email: string;
  created_at: string;
  updated_at?: string;
}

export interface AuthSession {
  user: AuthUser;
  access_token: string;
  refresh_token: string;
  expires_at: number;
  currentPrincipal: PrincipalSummary;
  kekMetadatas: KekMetadata[];
  linkedPrincipals: LinkedPrincipal[];
}

export interface AuthResponse {
  session: AuthSession | null;
  user: AuthUser | null;
  error: string | null;
}

export interface SignUpRequest {
  email: string;
  password: string;
  emailRedirectTo?: string;
}

export interface SignInRequest {
  email: string;
  password: string;
}

/** The account's recovery phrase, as the server knows it. */
export interface RecoveryStatus {
  createdAt: string;
}

export interface RecoverAccountRequest {
  email: string;
  /** From the recovery phrase (see utils/cryptography/recovery-phrase.ts). */
  recoveryKey: Uint8Array;
  newPassword: string;
  /** Runs once signed in, while the account still has its old key. */
  beforePasswordChange?: () => Promise<void>;
}

export interface RecoverAccountResponse {
  error: string | null;
  /** The email address or the phrase is wrong (the server does not say which). */
  notRecognized?: boolean;
}

export interface UpdatePasswordRequest {
  /** The current password: proves the change is wanted and unlocks the keys to rewrap. */
  currentPassword: string;
  password: string;
}

export interface ApiUser {
  id: string;
  username: string;
  createdAt: string;
  updatedAt: string;
  latestKekEpochVersion: number;
  latestKekPublicKey: string;
  kekPinHex?: string | null;
  encryptedLabel: { algorithm: string; ciphertext_hex: string; nonce_hex: string; version: number };
  encryptedLabelDek: WrappedDekPayload;
}

// Can-do list types
export interface CanDoItemEncrypted {
  id: string;
  user_id: string;
  project_id?: string;
  display_order: number;
  created_at: string;
  updated_at: string;
  algorithm: string;
  ciphertext_hex: string;
  nonce_hex: string;
  version: number;
  wrapped_dek?: WrappedDekPayload;
}

export interface CanDoItemDecrypted {
  id: string;
  user_id: string;
  project_id?: string;
  display_order: number;
  created_at: string;
  updated_at: string;
  content: string;
  description?: string; // Longer free-text details about the task
  completed: boolean;
  due_date?: string;
  impact?: number; // 0-10 scale
  urgency?: number; // 0-10 scale
  tags?: string[];
  duration_minutes?: number;
  blocked_by?: string;
  my_day?: boolean;
  parent_task_id?: string; // For subtasks - references parent task ID
  // Execution constraints (all optional; absent/empty = no restriction)
  allowed_from_date?: string; // "YYYY-MM-DD" - first day on which the task can be done
  allowed_weekdays?: number[]; // 0 = Sunday ... 6 = Saturday (JS Date#getDay)
  allowed_time_start?: string; // "HH:mm" - earliest time of day the task can be done
  allowed_time_end?: string; // "HH:mm" - latest time of day the task can be done
  /** Where an imported entry came from (its id in the other calendar), so a second import skips it. */
  import_uid?: string;
}



export interface CreateCanDoItemRequest {
  /** Client-chosen id (see OfflineBackendImpl); the server generates one when absent. */
  id?: string;
  project_id?: string;
  algorithm: string;
  ciphertext_hex: string;
  nonce_hex: string;
  version: number;
  wrapped_deks: WrappedDekPayload[];
  display_order?: number;
}

export interface UpdateCanDoItemRequest {
  id: string;
  project_id?: string | null; // null: no project
  algorithm?: string;
  ciphertext_hex?: string;
  nonce_hex?: string;
  version?: number;
  wrapped_deks?: WrappedDekPayload[];
  display_order?: number;
}

export interface CreateCanDoItemDecryptedRequest {
  project_id?: string;
  content: string;
  description?: string;
  completed?: boolean;
  due_date?: string;
  impact?: number; // 0-10 scale
  urgency?: number; // 0-10 scale
  tags?: string[];
  duration_minutes?: number;
  display_order?: number;
  blocked_by?: string;
  my_day?: boolean;
  parent_task_id?: string; // For subtasks
  allowed_from_date?: string;
  allowed_weekdays?: number[];
  allowed_time_start?: string;
  allowed_time_end?: string;
  import_uid?: string;
}

/** What to change on a to-do: fields left out stay as they are, null clears one. */
export interface TaskChanges {
  project_id?: string | null;
  content?: string;
  description?: string;
  completed?: boolean;
  due_date?: string | null;
  impact?: number | null; // 0-10 scale
  urgency?: number | null; // 0-10 scale
  tags?: string[];
  duration_minutes?: number | null;
  display_order?: number;
  blocked_by?: string | null;
  my_day?: boolean;
  parent_task_id?: string | null; // For subtasks
  allowed_from_date?: string | null;
  allowed_weekdays?: number[] | null;
  allowed_time_start?: string | null;
  allowed_time_end?: string | null;
}

export interface UpdateCanDoItemDecryptedRequest extends TaskChanges {
  id: string;
}

// Project types
export interface ProjectEncrypted {
  id: string;
  created_at: string;
  updated_at: string;
  user_id: string;
  parent_id?: string;
  display_order: number;
  is_collapsed: boolean;
  algorithm: string;
  ciphertext_hex: string;
  nonce_hex: string;
  version: number;
  wrapped_dek?: WrappedDekPayload;
}

export interface ProjectDecrypted {
  id: string;
  name: string;
  description?: string;
  color?: string;
  created_at: string;
  updated_at: string;
  user_id: string;
  parent_id?: string;
  order: number;
  collapsed: boolean;
}



export interface CreateProjectRequest {
  /** Client-chosen id (see OfflineBackendImpl); the server generates one when absent. */
  id?: string;
  display_order: number;
  is_collapsed?: boolean;
  parent_id?: string;
  algorithm: string;
  ciphertext_hex: string;
  nonce_hex: string;
  version: number;
  wrapped_deks: WrappedDekPayload[];
}

export interface UpdateProjectRequest {
  id: string;
  /** undefined = leave unchanged, null = move to top level */
  parent_id?: string | null;
  display_order?: number;
  is_collapsed?: boolean;
  algorithm?: string;
  ciphertext_hex?: string;
  nonce_hex?: string;
  version?: number;
  wrapped_deks?: WrappedDekPayload[];
}

export interface CreateProjectDecryptedRequest {
  name: string;
  description?: string;
  color?: string;
  parent_id?: string;
  order?: number;
  collapsed?: boolean;
}

export interface UpdateProjectDecryptedRequest {
  id: string;
  name?: string;
  description?: string;
  color?: string;
  /** undefined = leave unchanged, null = move to top level */
  parent_id?: string | null;
  order?: number;
  collapsed?: boolean;
}

// Calendar types
export interface CalendarEncrypted {
  id: string;
  is_default?: boolean;
  created_at: string;
  updated_at: string;
  user_id: string;
  algorithm: string;
  ciphertext_hex: string;
  nonce_hex: string;
  version: number;
  wrapped_dek?: WrappedDekPayload;
}

export interface CalendarDecrypted {
  id: string;
  name: string;
  color?: string;
  is_visible: boolean;
  is_default?: boolean;
  created_at: string;
  updated_at: string;
  user_id: string;
  type?: 'regular' | 'ics';
  ics_url?: string;
  last_sync?: string;
}



export interface CreateCalendarRequest {
  /** Client-chosen id (see OfflineBackendImpl); the server generates one when absent. */
  id?: string;
  algorithm: string;
  ciphertext_hex: string;
  nonce_hex: string;
  version: number;
  wrapped_deks: WrappedDekPayload[];
  is_default?: boolean;
}

export interface UpdateCalendarRequest {
  id: string;
  algorithm?: string;
  ciphertext_hex?: string;
  nonce_hex?: string;
  version?: number;
  wrapped_deks?: WrappedDekPayload[];
  is_default?: boolean;
}

export interface CreateCalendarDecryptedRequest {
  name: string;
  color?: string;
  is_visible?: boolean;
  is_default?: boolean;
  type?: 'regular' | 'ics';
  ics_url?: string;
  last_sync?: string;
}

export interface UpdateCalendarDecryptedRequest {
  id: string;
  name?: string;
  color?: string;
  is_visible?: boolean;
  is_default?: boolean;
  type?: 'regular' | 'ics';
  ics_url?: string;
  last_sync?: string;
}

export interface CalendarEventEncrypted {
  id: string;
  created_at: string;
  updated_at: string;
  user_id: string;
  algorithm: string;
  ciphertext_hex: string;
  nonce_hex: string;
  version: number;
  wrapped_dek?: WrappedDekPayload;
}

export interface CalendarEventDecrypted {
  id: string;
  title: string;
  description?: string;
  location?: string;
  start_time: string;
  end_time: string;
  all_day: boolean;
  calendar_id: string;
  recurrence_rule?: string;
  recurrence_exception?: string[];
  is_group_event?: boolean;
  is_task_reservation_space?: boolean;
  parent_group_event_id?: string;
  task_id?: string; // Link to a can-do list task
  /** Where an imported entry came from (its id in the other calendar), so a second import skips it. */
  import_uid?: string;
  created_at: string;
  updated_at: string;
  user_id: string;
  /** Its own reminder; without one, the choice in the settings applies. */
  reminder?: ReminderChoice;
}



export interface CreateCalendarEventRequest {
  /** Client-chosen id (see OfflineBackendImpl); the server generates one when absent. */
  id?: string;
  algorithm: string;
  ciphertext_hex: string;
  nonce_hex: string;
  version: number;
  wrapped_deks: WrappedDekPayload[];
}

export interface UpdateCalendarEventRequest {
  id: string;
  algorithm?: string;
  ciphertext_hex?: string;
  nonce_hex?: string;
  version?: number;
  wrapped_deks?: WrappedDekPayload[];
}

export interface CreateCalendarEventDecryptedRequest {
  title: string;
  description?: string;
  location?: string;
  start_time: string;
  end_time: string;
  all_day?: boolean;
  calendar_id: string;
  recurrence_rule?: string;
  recurrence_exception?: string[];
  is_group_event?: boolean;
  is_task_reservation_space?: boolean;
  parent_group_event_id?: string;
  task_id?: string;
  import_uid?: string;
  reminder?: ReminderChoice;
}

export interface UpdateCalendarEventDecryptedRequest {
  id: string;
  title?: string;
  description?: string;
  location?: string;
  start_time?: string;
  end_time?: string;
  all_day?: boolean;
  calendar_id?: string;
  recurrence_rule?: string;
  recurrence_exception?: string[];
  is_group_event?: boolean;
  is_task_reservation_space?: boolean;
  parent_group_event_id?: string;
  task_id?: string;
  /** Present but undefined: back to the choice in the settings. */
  reminder?: ReminderChoice;
}

export interface CountdownEncrypted {
  id: string;
  user_id: string;
  event_id: string;
  created_at: string;
  updated_at: string;
  algorithm: string;
  ciphertext_hex: string;
  nonce_hex: string;
  version: number;
  wrapped_dek?: WrappedDekPayload;
}

export interface CountdownDecrypted {
  id: string;
  user_id: string;
  event_id: string;
  target: 'start' | 'end';
  task_id?: string;
  created_at: string;
  updated_at: string;
}

export interface CreateCountdownRequest {
  /** Client-chosen id (see OfflineBackendImpl); the server generates one when absent. */
  id?: string;
  event_id: string;
  algorithm: string;
  ciphertext_hex: string;
  nonce_hex: string;
  version: number;
  wrapped_deks: WrappedDekPayload[];
}

export interface UpdateCountdownRequest {
  id: string;
  event_id?: string;
  algorithm?: string;
  ciphertext_hex?: string;
  nonce_hex?: string;
  version?: number;
  wrapped_deks?: WrappedDekPayload[];
}

export interface CreateCountdownDecryptedRequest {
  event_id: string;
  target: 'start' | 'end';
  task_id?: string;
}

export interface UpdateCountdownDecryptedRequest {
  id: string;
  event_id?: string;
  target?: 'start' | 'end';
  task_id?: string;
}

// Real-time subscription types
export interface RealtimeMessage<T = any> {
  eventType: 'INSERT' | 'UPDATE' | 'DELETE';
  schema: string;
  table: string;
  commit_timestamp: string;
  new?: T;
  old?: T;
}

export interface RealtimeSubscription {
  id: string;
  unsubscribe: () => void;
}

// API Response types
export interface ApiResponse<T = any> {
  data: T | null;
  error: string | null;
  status: number;
}

export interface PaginatedResponse<T = any> {
  data: T[];
  error: string | null;
  count: number | null;
  page?: number;
  limit?: number;
  hasMore?: boolean;
}

// User Settings types
export interface UserSettingsEncrypted {
  algorithm: string;
  ciphertext_hex: string;
  nonce_hex: string;
  version: number;
  wrapped_dek?: WrappedDekPayload;
}

export type TaskClickBehavior = 'edit' | 'complete';
export type WeekStartDay = 0 | 1; // 0 = Sunday, 1 = Monday
export type Language = 'en' | 'de' | 'es';

export interface UserSettingsDecrypted {
  taskClickBehavior?: TaskClickBehavior;
  weekStartsOn?: WeekStartDay;
  language?: Language;
  reminders?: Partial<ReminderSettings>;
}

export interface UpdateUserSettingsRequest {
  algorithm: string;
  ciphertext_hex: string;
  nonce_hex: string;
  version: number;
  wrapped_deks: WrappedDekPayload[];
}

// Query filter types
export interface QueryFilter {
  column: string;
  operator: 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'like' | 'ilike' | 'in' | 'is' | 'not';
  value: any;
}

export interface QueryOptions {
  filters?: QueryFilter[];
  orderBy?: {
    column: string;
    ascending?: boolean;
  }[];
  limit?: number;
  offset?: number;
  select?: string[];
  all?: boolean; // For fetching all items regardless of hierarchy
}

/** GET /api/account/entitlement */
export interface Entitlement {
  plan: string;
  status: string;
  /** The plan is paid and running. */
  active: boolean;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  /** "read_only": records can be viewed, exported and deleted, not created or changed. */
  access: 'full' | 'read_only';
  /** False on self-hosted installs and in local development. */
  planRequired: boolean;
  trialEndsAt: string | null;
}

/**
 * ApplyEase Cloud Sync Layer
 * All Supabase read/write logic lives here. The reactive store calls these
 * functions opportunistically: when Supabase is configured, every mutation is
 * written through to the cloud and remote changes are pulled back in realtime.
 * Reads and writes require an authenticated Supabase session when configured.
 */

import {
  UserProfile,
  ApplicationType,
  Application,
  SignatureAsset,
  StampAsset,
  AuditLog,
  NotificationItem
} from '../types';
import {
  INITIAL_APPLICATION_TYPES,
} from './constants';
import { getSupabase, isCloudConfigured } from './supabase';

export interface CloudData {
  users: UserProfile[];
  applicationTypes: ApplicationType[];
  applications: Application[];
  signatures: SignatureAsset[];
  stamps: StampAsset[];
  auditLogs: AuditLog[];
  notifications: NotificationItem[];
}

/** Tables that make up the ApplyEase schema, in display order. */
export const CLOUD_TABLES = [
  { table: 'profiles', label: 'User accounts' },
  { table: 'application_types', label: 'Application types & templates' },
  { table: 'applications', label: 'Applications' },
  { table: 'signature_assets', label: 'Signature assets' },
  { table: 'stamp_assets', label: 'Official seals' },
  { table: 'audit_logs', label: 'Audit trail' },
  { table: 'notifications', label: 'Notifications' }
] as const;

export interface TableStat {
  table: string;
  label: string;
  count: number | null;
  error?: string;
}

/**
 * Resolve the active client, or throw a message the UI can display.
 * Keeping this in one place means connecting/disconnecting at runtime is
 * picked up by every write path automatically.
 */
function db() {
  const client = getSupabase();
  if (!client) {
    throw new Error('Supabase is not configured.');
  }
  return client;
}

let onCloudError: ((message: string) => void) | null = null;
export function setCloudErrorHandler(handler: (message: string) => void) {
  onCloudError = handler;
}

let onCloudSuccess: (() => void) | null = null;
export function setCloudSuccessHandler(handler: () => void) {
  onCloudSuccess = handler;
}

const confirmedProfileIds = new Set<string>();
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const AUDIT_ACTOR_FOREIGN_KEY = 'audit_logs_actor_id_fkey';

function isUuid(value: unknown): value is string {
  return typeof value === 'string' &&
    (confirmedProfileIds.has(value.toLowerCase()) || UUID_PATTERN.test(value));
}

function rememberConfirmedProfileId(id: unknown) {
  if (!isUuid(id)) return;
  confirmedProfileIds.add(id.toLowerCase());
}

function reportError(context: string, error: { message?: string } | null) {
  const message = `${context}${error?.message ? `: ${error.message}` : ''}`;
  console.warn(`[ApplyEase Cloud] ${message}`);
  onCloudError?.(message);
}

/* ------------------------------------------------------------------ */
/* Row mappers (app camelCase <-> database snake_case)                 */
/* ------------------------------------------------------------------ */

type Row = Record<string, any>;

const mapProfile = {
  fromRow: (r: Row): UserProfile => ({
    id: r.id,
    name: r.name,
    email: r.email,
    role: r.role,
    avatarUrl: r.avatar_url ?? undefined,
    registrationNumber: r.registration_number ?? undefined,
    department: r.department,
    designation: r.designation ?? undefined,
    phone: r.phone,
    semester: r.semester ?? undefined,
    hostelRoom: r.hostel_room ?? undefined,
    active: r.active
  })
};

const mapApplicationType = {
  toRow: (t: ApplicationType): Row => ({
    id: t.id,
    key: t.key,
    title: t.title,
    description: t.description,
    category: t.category,
    icon: t.icon,
    estimated_duration_days: t.estimatedDurationDays,
    active: t.active,
    published_version: t.publishedVersion,
    form_config: t.formConfig,
    document_template: t.documentTemplate,
    workflow_definition: t.workflowDefinition,
    draft_form_config: t.draftFormConfig ?? null,
    has_unpublished_draft: t.hasUnpublishedDraft ?? false,
    updated_at: new Date().toISOString()
  }),
  fromRow: (r: Row): ApplicationType => ({
    id: r.id,
    key: r.key,
    title: r.title,
    description: r.description,
    category: r.category,
    icon: r.icon,
    estimatedDurationDays: r.estimated_duration_days,
    active: r.active,
    publishedVersion: r.published_version,
    formConfig: r.form_config,
    documentTemplate: r.document_template,
    workflowDefinition: r.workflow_definition,
    draftFormConfig: r.draft_form_config ?? undefined,
    hasUnpublishedDraft: r.has_unpublished_draft ?? false
  })
};

const mapApplication = {
  toRow: (a: Application): Row => ({
    id: a.id,
    reference_number: a.referenceNumber,
    application_type_id: a.applicationTypeId,
    application_type_title: a.applicationTypeTitle,
    template_version: a.templateVersion,
    student_id: a.studentId,
    student_snapshot: a.studentSnapshot,
    status: a.status,
    current_stage_id: a.currentStageId,
    current_stage_index: a.currentStageIndex,
    form_data: a.formData,
    uploaded_documents: a.uploadedDocuments,
    payment_record: a.paymentRecord ?? null,
    stage_instances: a.stageInstances,
    timeline: a.timeline,
    issued_document: a.issuedDocument ?? null,
    correction_request_note: a.correctionRequestNote ?? null,
    created_at: a.createdAt,
    updated_at: a.updatedAt,
    submission_date: a.submissionDate ?? null,
    estimated_completion_date: a.estimatedCompletionDate ?? null,
    target_deadline: a.targetDeadline ?? null
  }),
  fromRow: (r: Row): Application => ({
    id: r.id,
    referenceNumber: r.reference_number,
    applicationTypeId: r.application_type_id,
    applicationTypeTitle: r.application_type_title,
    templateVersion: r.template_version,
    studentId: r.student_id,
    studentSnapshot: r.student_snapshot,
    status: r.status,
    currentStageId: r.current_stage_id,
    currentStageIndex: r.current_stage_index,
    formData: r.form_data ?? {},
    uploadedDocuments: r.uploaded_documents ?? [],
    paymentRecord: r.payment_record ?? undefined,
    stageInstances: r.stage_instances ?? [],
    timeline: r.timeline ?? [],
    issuedDocument: r.issued_document ?? undefined,
    correctionRequestNote: r.correction_request_note ?? undefined,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    submissionDate: r.submission_date ?? undefined,
    estimatedCompletionDate: r.estimated_completion_date ?? undefined,
    targetDeadline: r.target_deadline ?? undefined
  })
};

const mapSignature = {
  toRow: (s: SignatureAsset): Row => ({
    id: s.id,
    name: s.name,
    image_url: s.imageUrl,
    original_image_url: s.originalImageUrl,
    owner_name: s.ownerName,
    owner_role: s.ownerRole,
    department: s.department,
    is_transparent: s.isTransparent,
    opacity: s.opacity,
    active: s.active,
    created_at: s.createdAt,
    audit_hash: s.auditHash
  }),
  fromRow: (r: Row): SignatureAsset => ({
    id: r.id,
    name: r.name,
    type: 'signature',
    imageUrl: r.image_url,
    originalImageUrl: r.original_image_url,
    ownerName: r.owner_name,
    ownerRole: r.owner_role,
    department: r.department,
    isTransparent: r.is_transparent,
    opacity: r.opacity,
    active: r.active,
    createdAt: r.created_at,
    auditHash: r.audit_hash
  })
};

const mapStamp = {
  toRow: (s: StampAsset): Row => ({
    id: s.id,
    name: s.name,
    image_url: s.imageUrl,
    original_image_url: s.originalImageUrl,
    department: s.department,
    is_transparent: s.isTransparent,
    opacity: s.opacity,
    active: s.active,
    created_at: s.createdAt,
    audit_hash: s.auditHash
  }),
  fromRow: (r: Row): StampAsset => ({
    id: r.id,
    name: r.name,
    type: 'stamp',
    imageUrl: r.image_url,
    originalImageUrl: r.original_image_url,
    department: r.department,
    isTransparent: r.is_transparent,
    opacity: r.opacity,
    active: r.active,
    createdAt: r.created_at,
    auditHash: r.audit_hash
  })
};

const mapAuditLog = {
  toRow: (l: AuditLog): Row => ({
    id: l.id,
    timestamp: l.timestamp,
    actor_id: l.actorId === 'system' || !isUuid(l.actorId) ? null : l.actorId,
    actor_name: l.actorName,
    actor_role: l.actorRole,
    action: l.action,
    details: l.details,
    application_ref: l.applicationRef ?? null,
    ip_address: l.ipAddress ?? null
  }),
  fromRow: (r: Row): AuditLog => ({
    id: r.id,
    timestamp: r.timestamp,
    actorId: r.actor_id ?? 'system',
    actorName: r.actor_name,
    actorRole: r.actor_role,
    action: r.action,
    details: r.details,
    applicationRef: r.application_ref ?? undefined,
    ipAddress: r.ip_address ?? undefined
  })
};

const mapNotification = {
  toRow: (n: NotificationItem): Row => ({
    id: n.id,
    user_id: n.userId,
    title: n.title,
    message: n.message,
    type: n.type,
    read: n.read,
    created_at: n.createdAt,
    application_ref: n.applicationRef ?? null
  }),
  fromRow: (r: Row): NotificationItem => ({
    id: r.id,
    userId: r.user_id,
    title: r.title,
    message: r.message,
    type: r.type,
    read: r.read,
    createdAt: r.created_at,
    applicationRef: r.application_ref ?? undefined
  })
};

/* ------------------------------------------------------------------ */
/* Reads                                                               */
/* ------------------------------------------------------------------ */

async function fetchTable<T>(
  table: string,
  orderBy: string,
  ascending: boolean,
  map: (r: Row) => T,
  columns = '*'
): Promise<T[]> {
  const { data, error } = await db().from(table).select(columns).order(orderBy, { ascending });
  if (error) throw error;
  return (data ?? []).map(map);
}

/**
 * Pull the entire dataset from Supabase. Throws when unreachable so callers
 * can decide to keep their local state.
 */
export async function pullAll(): Promise<CloudData> {
  const [users, applicationTypes, applications, signatures, stamps, auditLogs, notifications] =
    await Promise.all([
      fetchTable(
        'profiles',
        'created_at',
        true,
        mapProfile.fromRow,
        'id,name,email,role,avatar_url,registration_number,department,designation,phone,semester,hostel_room,active,deleted_at,created_at'
      ),
      fetchTable('application_types', 'title', true, mapApplicationType.fromRow),
      fetchTable('applications', 'created_at', false, mapApplication.fromRow),
      fetchTable('signature_assets', 'created_at', false, mapSignature.fromRow),
      fetchTable('stamp_assets', 'created_at', false, mapStamp.fromRow),
      fetchTable('audit_logs', 'timestamp', false, mapAuditLog.fromRow),
      fetchTable('notifications', 'created_at', false, mapNotification.fromRow)
    ]);
  users.forEach(user => rememberConfirmedProfileId(user.id));
  return { users, applicationTypes, applications, signatures, stamps, auditLogs, notifications };
}

/** Look up one issued document for the public QR/code verifier. */
export async function lookupIssuedApplication(verificationCode: string): Promise<Application | null> {
  if (!verificationCode.trim() || !isCloudConfigured()) return null;
  const query = verificationCode.trim().toUpperCase();
  const { data, error } = await db().rpc('applyease_lookup_document', { p_code: query });
  if (error) throw error;
  return data ? mapApplication.fromRow(data) : null;
}

/**
 * First-run convenience: when the cloud catalog is empty, upload only the
 * built-in application types. Auth users and demo records are never seeded.
 */
export async function seedIfEmpty(): Promise<boolean> {
  const typesRes = await db().from('application_types').select('id', { count: 'exact', head: true });
  if (typesRes.error) throw typesRes.error;
  if ((typesRes.count ?? 0) !== 0) return false;
  return upsertMany('application_types', INITIAL_APPLICATION_TYPES.map(mapApplicationType.toRow));
}

/* ------------------------------------------------------------------ */
/* Writes (write-through upserts / deletes with success status)        */
/* ------------------------------------------------------------------ */

async function upsertMany(table: string, rows: Row[]): Promise<boolean> {
  if (rows.length === 0) return true;
  try {
    const { error } = await db().from(table).upsert(rows, { onConflict: 'id' });
    if (error) {
      reportError(`Failed to sync ${table}`, error);
      return false;
    }
    onCloudSuccess?.();
    return true;
  } catch (err: any) {
    reportError(`Failed to sync ${table}`, { message: err?.message || 'Network error' });
    return false;
  }
}

async function requestUserAdminApi(payload: Record<string, unknown>): Promise<Row> {
  const { data, error } = await db().auth.getSession();
  if (error) throw error;
  const token = data.session?.access_token;
  if (!token) throw new Error('Your sign-in session has expired. Sign in again to manage accounts.');

  const response = await fetch('/api/users', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(payload)
  });
  let body: Row = {};
  try {
    body = await response.json() as Row;
  } catch {
    throw new Error(`Account service returned an invalid response (${response.status}).`);
  }
  if (!response.ok) {
    throw new Error(typeof body.error === 'string' ? body.error : `Account service failed (${response.status}).`);
  }
  return body;
}

async function updateProfilesThroughAdminApi(
  users: UserProfile[]
): Promise<boolean> {
  const results = await Promise.all(users.map(async (profile) => {
    try {
      const result = await requestUserAdminApi({ action: 'update', id: profile.id, profile });
      if (
        isUuid(profile.id) &&
        isUuid(result.profile?.id) &&
        result.profile.id.toLowerCase() === profile.id.toLowerCase()
      ) {
        rememberConfirmedProfileId(result.profile.id);
      }
      return true;
    } catch (error: any) {
      reportError('Failed to sync profile', { message: error?.message || 'Account service failed' });
      return false;
    }
  }));
  if (results.every(Boolean)) onCloudSuccess?.();
  return results.every(Boolean);
}

function isExactAuditActorForeignKeyError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as {
    constraint?: unknown;
    constraint_name?: unknown;
    message?: unknown;
    details?: unknown;
  };
  if (
    candidate.constraint === AUDIT_ACTOR_FOREIGN_KEY ||
    candidate.constraint_name === AUDIT_ACTOR_FOREIGN_KEY
  ) {
    return true;
  }
  const exactName = new RegExp(`(^|[^A-Za-z0-9_])${AUDIT_ACTOR_FOREIGN_KEY}([^A-Za-z0-9_]|$)`, 'i');
  return [candidate.message, candidate.details].some(
    value => typeof value === 'string' && exactName.test(value)
  );
}

async function upsertAuditLog(log: AuditLog): Promise<boolean> {
  const actorId = log.actorId;
  const row = mapAuditLog.toRow(log);
  try {
    const { error } = await db().from('audit_logs').upsert([row], { onConflict: 'id' });
    if (error) {
      if (isUuid(actorId) && isExactAuditActorForeignKeyError(error)) {
        const retry = await db()
          .from('audit_logs')
          .upsert([{ ...row, actor_id: null }], { onConflict: 'id' });
        if (retry.error) {
          reportError('Failed to sync audit_logs', retry.error);
          return false;
        }
        console.warn('[ApplyEase Cloud] Saved an audit log without its actor after the exact actor foreign-key constraint failed.');
        onCloudSuccess?.();
        return true;
      }
      reportError('Failed to sync audit_logs', error);
      return false;
    }
    onCloudSuccess?.();
    return true;
  } catch (error: any) {
    reportError('Failed to sync audit_logs', { message: error?.message || 'Network error' });
    return false;
  }
}

async function upsertAuditLogs(logs: AuditLog[]): Promise<boolean> {
  const results = await Promise.all(logs.map(log => upsertAuditLog(log)));
  return results.every(Boolean);
}

async function deleteRow(table: string, id: string): Promise<boolean> {
  try {
    const { error } = await db().from(table).delete().eq('id', id);
    if (error) {
      reportError(`Failed to delete from ${table}`, error);
      return false;
    }
    onCloudSuccess?.();
    return true;
  } catch (err: any) {
    reportError(`Failed to delete from ${table}`, { message: err?.message || 'Network error' });
    return false;
  }
}

export async function pushAll(data: CloudData): Promise<boolean> {
  const profilesOk = await updateProfilesThroughAdminApi(data.users);
  const results = await Promise.all([
    upsertMany('application_types', data.applicationTypes.map(mapApplicationType.toRow)),
    upsertMany('applications', data.applications.map(mapApplication.toRow)),
    upsertMany('signature_assets', data.signatures.map(mapSignature.toRow)),
    upsertMany('stamp_assets', data.stamps.map(mapStamp.toRow)),
    upsertAuditLogs(data.auditLogs),
    upsertMany('notifications', data.notifications.map(mapNotification.toRow))
  ]);
  return profilesOk && results.every(Boolean);
}

/**
 * Remove workflow and catalog rows for the administrator reset action.
 * Auth users and profiles are intentionally preserved.
 */
export async function wipeCloud(): Promise<boolean> {
  const tables = [
    'notifications',
    'audit_logs',
    'applications',
    'application_types',
    'signature_assets',
    'stamp_assets'
  ];
  let allOk = true;
  for (const table of tables) {
    const { error } = await db().from(table).delete().neq('id', '___impossible___');
    if (error) {
      reportError(`Failed to clear ${table}`, error);
      allOk = false;
    }
  }
  return allOk;
}

export const cloud = {
  /** Read live: runtime connect/disconnect is reflected immediately. */
  get enabled() {
    return isCloudConfigured();
  },

  pushUsers: (users: UserProfile[]) => updateProfilesThroughAdminApi(users),
  async updateUser(profile: UserProfile, password?: string): Promise<boolean> {
    try {
      await requestUserAdminApi({
        action: 'update',
        id: profile.id,
        profile,
        ...(password ? { password } : {})
      });
      onCloudSuccess?.();
      return true;
    } catch (error: any) {
      reportError('Failed to update account', { message: error?.message || 'Account service failed' });
      return false;
    }
  },
  async currentUserProfile(): Promise<UserProfile | null> {
    const { data: sessionData, error: sessionError } = await db().auth.getSession();
    if (sessionError) throw sessionError;
    if (!sessionData.session?.user.id) return null;
    const { data, error } = await db().rpc('applyease_current_profile');
    if (error) throw error;
    if (
      !data ||
      !isUuid(data.id) ||
      !isUuid(sessionData.session.user.id) ||
      data.id.toLowerCase() !== sessionData.session.user.id.toLowerCase() ||
      data.active === false ||
      data.deleted_at
    ) return null;
    rememberConfirmedProfileId(data.id);
    return mapProfile.fromRow(data);
  },
  async signOut(): Promise<void> {
    const { error } = await db().auth.signOut();
    if (error) throw error;
  },
  async createUser(profile: UserProfile, password: string): Promise<UserProfile> {
    const result = await requestUserAdminApi({ action: 'create', profile, password });
    if (!result.profile) throw new Error('Account service did not return the created profile.');
    return mapProfile.fromRow(result.profile);
  },
  async deleteUser(id: string): Promise<boolean> {
    try {
      await requestUserAdminApi({ action: 'delete', id });
      onCloudSuccess?.();
      return true;
    } catch (error: any) {
      reportError('Failed to remove account', { message: error?.message || 'Account service failed' });
      return false;
    }
  },

  pushApplication: (app: Application) => upsertMany('applications', [mapApplication.toRow(app)]),

  pushApplicationType: (type: ApplicationType) =>
    upsertMany('application_types', [mapApplicationType.toRow(type)]),
  deleteApplicationType: (id: string) => deleteRow('application_types', id),

  pushSignature: (sig: SignatureAsset) => upsertMany('signature_assets', [mapSignature.toRow(sig)]),
  deleteSignature: (id: string) => deleteRow('signature_assets', id),
  pushStamp: (stamp: StampAsset) => upsertMany('stamp_assets', [mapStamp.toRow(stamp)]),
  deleteStamp: (id: string) => deleteRow('stamp_assets', id),

  pushAuditLog: (log: AuditLog) => upsertAuditLog(log),

  pushNotification: (n: NotificationItem) => upsertMany('notifications', [mapNotification.toRow(n)]),
  pushNotifications: (items: NotificationItem[]) =>
    upsertMany('notifications', items.map(mapNotification.toRow)),

  pushApplications: (apps: Application[]) => upsertMany('applications', apps.map(mapApplication.toRow)),

  /** Authenticate with Supabase Auth, then load the matching ApplyEase profile. */
  async authenticateDetailed(
    email: string,
    password: string
  ): Promise<
    | { status: 'ok'; user: UserProfile }
    | { status: 'not_found' }
    | { status: 'inactive' }
    | { status: 'invalid_password' }
  > {
    const { data: authData, error: authError } = await db().auth.signInWithPassword({
      email: email.trim().toLowerCase(),
      password
    });
    if (authError) {
      if (authError.status === 400 || authError.status === 401 || authError.code === 'invalid_credentials') {
        return { status: 'invalid_password' };
      }
      throw authError;
    }
    if (!authData.user) return { status: 'invalid_password' };

    const { data: row, error } = await db().rpc('applyease_current_profile');
    if (error) {
      await db().auth.signOut();
      throw error;
    }
    if (!row || row.active === false || row.deleted_at) {
      await db().auth.signOut();
      return { status: row ? 'inactive' : 'not_found' };
    }
    if (
      !isUuid(row.id) ||
      !isUuid(authData.user.id) ||
      row.id.toLowerCase() !== authData.user.id.toLowerCase()
    ) {
      await db().auth.signOut();
      return { status: 'not_found' };
    }
    rememberConfirmedProfileId(row.id);
    return { status: 'ok', user: mapProfile.fromRow(row) };
  },

  async authenticate(email: string, password: string): Promise<UserProfile | null> {
    const res = await this.authenticateDetailed(email, password);
    return res.status === 'ok' ? res.user : null;
  }
};

/**
 * Row counts for every ApplyEase table, plus per-table errors so the admin
 * cloud page can point at the exact table that still needs the schema.
 */
export async function inspectTables(): Promise<TableStat[]> {
  const client = getSupabase();
  if (!client) {
    return CLOUD_TABLES.map(t => ({ ...t, count: null, error: 'Not connected' }));
  }

  const results = await Promise.all(
    CLOUD_TABLES.map(async ({ table, label }) => {
      try {
        // GET (not HEAD): a HEAD response has no body, so PostgREST's 404 for a
        // missing table would be swallowed and displayed as "0 rows".
        const { count, error } = await client.from(table).select('id', { count: 'exact' }).limit(1);
        if (error) return { table, label, count: null, error: error.message };
        return { table, label, count: count ?? 0 };
      } catch (error: any) {
        return { table, label, count: null, error: error?.message || 'Request failed' };
      }
    })
  );
  return results;
}

export { db as getCloudClient };

/* ------------------------------------------------------------------ */
/* Realtime                                                            */
/* ------------------------------------------------------------------ */

/**
 * Subscribe to live changes on the hot tables. The callback is debounced so a
 * burst of remote writes triggers a single re-pull.
 *
 * Supabase caches channels by topic and refuses new `postgres_changes`
 * callbacks once a topic has been subscribed — so every subscription gets a
 * unique topic, stale ApplyEase channels are dropped first, and any realtime
 * failure is swallowed (a live-sync problem must never block sign-in).
 */
export function subscribeToChanges(onChange: () => void): (() => void) | null {
  const client = getSupabase();
  if (!client) return null;

  try {
    // Drop channels left behind by an earlier connection attempt.
    client
      .getChannels()
      .filter(channel => channel.topic.startsWith('realtime:applyease-'))
      .forEach(channel => {
        void client.removeChannel(channel);
      });

    let timer: ReturnType<typeof setTimeout> | null = null;
    const debounced = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(onChange, 700);
    };

    const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const makeChannel = (name: string, table: string) =>
      client
        .channel(`applyease-${name}-${suffix}`)
        .on('postgres_changes', { event: '*', schema: 'public', table }, debounced);

    const channels = [
      makeChannel('applications', 'applications'),
      makeChannel('application-types', 'application_types'),
      makeChannel('signatures', 'signature_assets'),
      makeChannel('stamps', 'stamp_assets'),
      makeChannel('notifications', 'notifications'),
      makeChannel('profiles', 'profiles'),
      makeChannel('audit-logs', 'audit_logs')
    ];

    channels.forEach(channel => {
      try {
        channel.subscribe();
      } catch (error) {
        console.warn('[ApplyEase Cloud] Realtime subscribe failed:', error);
      }
    });

    return () => {
      if (timer) clearTimeout(timer);
      channels.forEach(channel => {
        try {
          void client.removeChannel(channel);
        } catch {
          /* already gone */
        }
      });
    };
  } catch (error) {
    console.warn('[ApplyEase Cloud] Could not start realtime sync:', error);
    return null;
  }
}

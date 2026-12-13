/**
 * ApplyEase Central State Store & Persistence Layer
 * Provides reactive persistence across sessions, strict role-based state transitions,
 * audit logging, document issuance pipeline, and notification dispatch.
 */

import { useState, useEffect } from 'react';
import {
  UserProfile,
  ApplicationType,
  Application,
  SignatureAsset,
  StampAsset,
  AuditLog,
  NotificationItem,
  UploadedDocument,
  OfficialDocumentTemplate,
  FormTemplate,
  WorkflowDefinition,
  WorkflowStageDefinition,
  IssuedDocument
} from '../types';
import {
  INITIAL_USERS,
  INITIAL_APPLICATION_TYPES,
  INITIAL_APPLICATIONS,
  INITIAL_SIGNATURES,
  INITIAL_STAMPS,
  INITIAL_AUDIT_LOGS,
  INITIAL_NOTIFICATIONS
} from './constants';
import { addBusinessHours, runSLASchedulerCheck } from './slaEngine';
import { mergeCloudApplications } from './applicationSync';
import { calculateDocumentHash } from './pdfGenerator';
import { buildIssuedDocumentPdf } from './issuedDocument';
import { PDF_RENDER_VERSION } from './officialPdf';
import {
  CUSTOM_APPLICATION_ID_PREFIX,
  customDocumentTemplate,
  isCustomApplication
} from './customApplication';
import { canApplySignature, canSignStage, sameText } from './access';
import {
  cloud,
  pullAll,
  seedIfEmpty,
  pushAll,
  subscribeToChanges,
  setCloudErrorHandler,
  setCloudSuccessHandler,
  wipeCloud,
  CloudData
} from './cloud';
import {
  isCloudConfigured as isCloudConfiguredNow,
  saveCloudConfig,
  clearCloudConfig,
  probeConnection
} from './supabase';
import { toast } from './toast';

export type CloudStatus = 'local' | 'connecting' | 'online' | 'offline';

// Re-exported for components that need to know whether cloud mode is on.
// A function (not a constant) so runtime connections are reflected immediately.
export function isCloudConfigured(): boolean {
  return isCloudConfiguredNow();
}

const STORAGE_KEYS = {
  IS_AUTHENTICATED: 'applyease_is_authenticated',
  CURRENT_USER: 'applyease_current_user',
  USERS: 'applyease_users',
  APPLICATION_TYPES: 'applyease_app_types',
  APPLICATIONS: 'applyease_applications',
  SIGNATURES: 'applyease_signatures',
  STAMPS: 'applyease_stamps',
  AUDIT_LOGS: 'applyease_audit_logs',
  NOTIFICATIONS: 'applyease_notifications',
  PENDING_CLOUD_OPS: 'applyease_pending_cloud_ops'
};

const SESSION_KEYS = {
  IS_AUTHENTICATED: 'applyease_session_authenticated',
  CURRENT_USER: 'applyease_session_user',
  ACTIVE_TAB: 'applyease_session_tab'
};

function safeLoad<T>(key: string, defaultValue: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return defaultValue;
    return JSON.parse(raw);
  } catch (e) {
    console.warn(`Error loading ${key} from storage:`, e);
    return defaultValue;
  }
}

function withoutLegacyPassword(user: UserProfile): UserProfile {
  const clean = { ...user } as UserProfile & { password?: string };
  delete clean.password;
  return clean;
}

function safeSave(key: string, value: any): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (e) {
    if (key === STORAGE_KEYS.APPLICATIONS && Array.isArray(value)) {
      try {
        const compacted = (value as Application[]).map(app =>
          app.issuedDocument?.pdfDataUrl
            ? { ...app, issuedDocument: { ...app.issuedDocument, pdfDataUrl: undefined } }
            : app
        );
        localStorage.setItem(key, JSON.stringify(compacted));
        return;
      } catch {
        /* fall through to warning */
      }
    }
    console.error(`Error saving ${key} to storage:`, e);
    toast('warning', 'Local browser storage full', 'Large uploaded files exceeded local browser storage limits. Try deleting unused assets.');
  }
}

function safeSessionLoad<T>(key: string, defaultValue: T): T {
  try {
    if (typeof sessionStorage === 'undefined') return defaultValue;
    const raw = sessionStorage.getItem(key);
    if (!raw) return defaultValue;
    return JSON.parse(raw);
  } catch {
    return defaultValue;
  }
}

function safeSessionSave(key: string, value: any): void {
  try {
    if (typeof sessionStorage === 'undefined') return;
    sessionStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* ignore session storage quota issues */
  }
}

function clearSessionAuth(): void {
  try {
    if (typeof sessionStorage === 'undefined') return;
    sessionStorage.removeItem(SESSION_KEYS.IS_AUTHENTICATED);
    sessionStorage.removeItem(SESSION_KEYS.CURRENT_USER);
    sessionStorage.removeItem(SESSION_KEYS.ACTIVE_TAB);
  } catch {
    /* ignore */
  }
}

// Remove legacy localStorage auth keys so opening the app fresh always shows the login page.
try {
  if (typeof localStorage !== 'undefined') {
    localStorage.removeItem(STORAGE_KEYS.IS_AUTHENTICATED);
    localStorage.removeItem(STORAGE_KEYS.CURRENT_USER);
  }
} catch {
  /* ignore */
}

// Global subscribers for multi-component reactivity
type Listener = () => void;
const listeners = new Set<Listener>();
function notifyListeners() {
  listeners.forEach(fn => fn());
}

const restoredUsers = safeLoad<UserProfile[]>(STORAGE_KEYS.USERS, INITIAL_USERS).map(withoutLegacyPassword);
const sessionAuthenticated = safeSessionLoad<boolean>(SESSION_KEYS.IS_AUTHENTICATED, false);
const storedSessionUser = safeSessionLoad<UserProfile | null>(SESSION_KEYS.CURRENT_USER, null);
const sessionUser = storedSessionUser ? withoutLegacyPassword(storedSessionUser) : null;
safeSave(STORAGE_KEYS.USERS, restoredUsers);
if (sessionUser) safeSessionSave(SESSION_KEYS.CURRENT_USER, sessionUser);
const restoredAccount = sessionUser ? restoredUsers.find(user => user.id === sessionUser.id) : undefined;
const activeSessionUser = restoredAccount ?? sessionUser ?? INITIAL_USERS[0];
const canRestoreSession = Boolean(
  sessionAuthenticated &&
    sessionUser &&
    (restoredAccount ? restoredAccount.active !== false : sessionUser.active !== false)
);

// State container
let state = {
  // Stay signed in across page refreshes (sessionStorage), while a fresh open always starts at Login.
  isAuthenticated: canRestoreSession,
  currentUser: activeSessionUser,
  users: restoredUsers,
  applicationTypes: safeLoad<ApplicationType[]>(STORAGE_KEYS.APPLICATION_TYPES, INITIAL_APPLICATION_TYPES),
  applications: safeLoad<Application[]>(STORAGE_KEYS.APPLICATIONS, INITIAL_APPLICATIONS),
  signatures: safeLoad<SignatureAsset[]>(STORAGE_KEYS.SIGNATURES, INITIAL_SIGNATURES),
  stamps: safeLoad<StampAsset[]>(STORAGE_KEYS.STAMPS, INITIAL_STAMPS),
  auditLogs: safeLoad<AuditLog[]>(STORAGE_KEYS.AUDIT_LOGS, INITIAL_AUDIT_LOGS),
  notifications: safeLoad<NotificationItem[]>(STORAGE_KEYS.NOTIFICATIONS, INITIAL_NOTIFICATIONS),
  cloudStatus: 'local' as CloudStatus,
  /** Why the cloud is offline, so the UI can distinguish setup from network. */
  cloudIssue: 'none' as 'none' | 'schema' | 'network',
  /** True while the first cloud hydration runs, so the UI can show progress. */
  isHydrating: false
};

// Backfill live user IDs/names on open application stages in case local storage
// contains records saved before staff ID reconciliation or without assignedStaffName.
state.applications = state.applications.map((app) => {
  if (['completed', 'rejected', 'cancelled', 'draft'].includes(app.status)) return app;
  let changed = false;
  const nextStages = app.stageInstances.map((stg) => {
    if (stg.status === 'completed' || stg.status === 'rejected') return stg;
    if (!stg.assignedStaffId && !stg.assignedStaffName) return stg;
    const byId = stg.assignedStaffId ? state.users.find(u => u.id === stg.assignedStaffId && u.role !== 'student') : undefined;
    const seeded = stg.assignedStaffId ? INITIAL_USERS.find(u => u.id === stg.assignedStaffId && u.role !== 'student') : undefined;
    const bySeed = seeded
      ? state.users.find(u => u.role !== 'student' && (u.email.toLowerCase() === seeded.email.toLowerCase() || sameText(u.name, seeded.name)))
      : undefined;
    const byName = stg.assignedStaffName ? state.users.find(u => u.role !== 'student' && sameText(u.name, stg.assignedStaffName)) : undefined;
    const resolved = byId ?? bySeed ?? byName;
    if (!resolved) return stg;
    if (stg.assignedStaffId === resolved.id && stg.assignedStaffName === resolved.name) return stg;
    changed = true;
    return { ...stg, assignedStaffId: resolved.id, assignedStaffName: resolved.name };
  });
  return changed ? { ...app, stageInstances: nextStages } : app;
});

// Keep open browser tabs in sync immediately when another tab modifies localStorage
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (!event.key || !event.newValue) return;
    try {
      const parsed = JSON.parse(event.newValue);
      switch (event.key) {
        case STORAGE_KEYS.USERS:
          state.users = parsed;
          {
            const fresh = state.users.find(u => u.id === state.currentUser.id);
            if (fresh) state.currentUser = fresh;
          }
          notifyListeners();
          break;
        case STORAGE_KEYS.APPLICATION_TYPES:
          state.applicationTypes = parsed;
          notifyListeners();
          break;
        case STORAGE_KEYS.APPLICATIONS:
          state.applications = parsed;
          notifyListeners();
          break;
        case STORAGE_KEYS.SIGNATURES:
          state.signatures = parsed;
          notifyListeners();
          break;
        case STORAGE_KEYS.STAMPS:
          state.stamps = parsed;
          notifyListeners();
          break;
        case STORAGE_KEYS.AUDIT_LOGS:
          state.auditLogs = parsed;
          notifyListeners();
          break;
        case STORAGE_KEYS.NOTIFICATIONS:
          state.notifications = parsed;
          notifyListeners();
          break;
      }
    } catch {
      /* ignore malformed storage event */
    }
  });
}

/* ------------------------------------------------------------------ */
/* Cloud synchronization engine                                        */
/* ------------------------------------------------------------------ */

let cloudSyncStarted = false;
let isPulling = false;
let lastSelfPushAt = 0;
let lastHydrateAttemptAt = 0;
let cloudRefreshQueued = false;
let cloudRefreshTimer: ReturnType<typeof setTimeout> | null = null;
let warnedMissingConfig = false;
let unsubscribeRealtime: (() => void) | null = null;

// Surface cloud write failures once (throttled) instead of spamming toasts.
let lastCloudErrorAt = 0;
setCloudErrorHandler((message) => {
  const now = Date.now();
  state.cloudStatus = 'offline';
  if (now - lastCloudErrorAt > 15000) {
    lastCloudErrorAt = now;
    toast('warning', 'Cloud sync issue', `${message} Changes are saved locally and will retry.`);
  }
  notifyListeners();
});

setCloudSuccessHandler(() => {
  if (state.cloudStatus !== 'online' || state.cloudIssue !== 'none') {
    state.cloudStatus = 'online';
    state.cloudIssue = 'none';
    notifyListeners();
  }
});

type CloudTableName =
  | 'profiles'
  | 'application_types'
  | 'applications'
  | 'signature_assets'
  | 'stamp_assets'
  | 'audit_logs'
  | 'notifications';

interface PendingCloudOp {
  table: CloudTableName;
  id: string;
  op: 'upsert' | 'delete';
}

let pendingCloudOps: PendingCloudOp[] = safeLoad<PendingCloudOp[]>(STORAGE_KEYS.PENDING_CLOUD_OPS, []);

function savePendingCloudOps() {
  safeSave(STORAGE_KEYS.PENDING_CLOUD_OPS, pendingCloudOps);
}

function recordPendingOps(table: CloudTableName, ids: string[], op: 'upsert' | 'delete') {
  if (!ids.length) return;
  const idSet = new Set(ids);
  pendingCloudOps = [
    ...pendingCloudOps.filter((item) => !(item.table === table && idSet.has(item.id))),
    ...ids.map((id) => ({ table, id, op }))
  ];
  savePendingCloudOps();
}

function clearPendingOps(table: CloudTableName, ids: string[]) {
  if (!ids.length) return;
  const idSet = new Set(ids);
  const next = pendingCloudOps.filter((item) => !(item.table === table && idSet.has(item.id)));
  if (next.length !== pendingCloudOps.length) {
    pendingCloudOps = next;
    savePendingCloudOps();
  }
}

function trackCloudWrite(table: CloudTableName, ids: string[], writePromise: Promise<boolean>) {
  recordPendingOps(table, ids, 'upsert');
  void writePromise.then((ok) => {
    if (ok) clearPendingOps(table, ids);
  });
}

function trackCloudDelete(table: CloudTableName, id: string, deletePromise: Promise<boolean>) {
  recordPendingOps(table, [id], 'delete');
  void deletePromise.then((ok) => {
    if (ok) clearPendingOps(table, [id]);
  });
}

async function flushPendingCloudOps(deferAuditLogs = false): Promise<void> {
  if (!cloud.enabled || pendingCloudOps.length === 0) return;
  const snapshot = [...pendingCloudOps];

  for (const item of snapshot) {
    if (deferAuditLogs && item.table === 'audit_logs') continue;
    let ok = true;
    if (item.op === 'delete') {
      if (item.table === 'profiles') ok = await cloud.deleteUser(item.id);
      else if (item.table === 'application_types') ok = await cloud.deleteApplicationType(item.id);
      else if (item.table === 'signature_assets') ok = await cloud.deleteSignature(item.id);
      else if (item.table === 'stamp_assets') ok = await cloud.deleteStamp(item.id);
    } else {
      if (item.table === 'profiles') {
        const u = state.users.find((x) => x.id === item.id);
        if (u) ok = await cloud.pushUsers([u]);
      } else if (item.table === 'application_types') {
        const t = state.applicationTypes.find((x) => x.id === item.id);
        if (t) ok = await cloud.pushApplicationType(t);
      } else if (item.table === 'applications') {
        const a = state.applications.find((x) => x.id === item.id);
        if (a) ok = await cloud.pushApplication(a);
      } else if (item.table === 'signature_assets') {
        const s = state.signatures.find((x) => x.id === item.id);
        if (s) ok = await cloud.pushSignature(s);
      } else if (item.table === 'stamp_assets') {
        const st = state.stamps.find((x) => x.id === item.id);
        if (st) ok = await cloud.pushStamp(st);
      } else if (item.table === 'audit_logs') {
        const l = state.auditLogs.find((x) => x.id === item.id);
        ok = l ? await cloud.pushAuditLog(l) : false;
      } else if (item.table === 'notifications') {
        const n = state.notifications.find((x) => x.id === item.id);
        if (n) ok = await cloud.pushNotification(n);
      }
    }
    if (ok) {
      clearPendingOps(item.table, [item.id]);
    }
  }
}

function mergeWithPendingOps<T extends { id: string }>(
  table: CloudTableName,
  cloudItems: T[],
  localItems: T[],
  prependNew = false
): T[] {
  const pendingUpserts = new Set(
    pendingCloudOps.filter((op) => op.table === table && op.op === 'upsert').map((op) => op.id)
  );
  const pendingDeletes = new Set(
    pendingCloudOps.filter((op) => op.table === table && op.op === 'delete').map((op) => op.id)
  );
  const localById = new Map(localItems.map((item) => [item.id, item]));
  const merged = cloudItems
    .filter((item) => !pendingDeletes.has(item.id))
    .map((item) => (pendingUpserts.has(item.id) && localById.has(item.id) ? localById.get(item.id)! : item));
  const mergedIds = new Set(merged.map((item) => item.id));
  const extraLocal = localItems.filter(
    (item) => pendingUpserts.has(item.id) && !mergedIds.has(item.id)
  );
  return prependNew ? [...extraLocal, ...merged] : [...merged, ...extraLocal];
}

function markSelfPush() {
  lastSelfPushAt = Date.now();
}

function cloudWritable() {
  return cloud.enabled;
}

function drainQueuedCloudRefresh() {
  if (!cloudRefreshQueued || isPulling || cloudRefreshTimer) return;
  const waitMs = Math.max(0, lastSelfPushAt + 1500 - Date.now());
  cloudRefreshTimer = setTimeout(() => {
    cloudRefreshTimer = null;
    if (!cloudRefreshQueued) return;
    if (isPulling) return;
    if (Date.now() - lastSelfPushAt < 1500) {
      drainQueuedCloudRefresh();
      return;
    }
    cloudRefreshQueued = false;
    void hydrateFromCloud(true).then(() => drainQueuedCloudRefresh());
  }, waitMs);
}

function requestCloudRefresh() {
  if (isPulling || Date.now() - lastSelfPushAt < 1500) {
    cloudRefreshQueued = true;
    drainQueuedCloudRefresh();
    return;
  }
  void hydrateFromCloud(true).then(() => drainQueuedCloudRefresh());
}

function resolveStaffMember(staffId?: string, staffName?: string): UserProfile | undefined {
  if (staffId) {
    const byId = state.users.find(u => u.id === staffId && u.role !== 'student');
    if (byId) return byId;
    const seeded = INITIAL_USERS.find(u => u.id === staffId && u.role !== 'student');
    if (seeded) {
      const bySeedEmail = state.users.find(
        u => u.role !== 'student' && u.email.toLowerCase() === seeded.email.toLowerCase()
      );
      if (bySeedEmail) return bySeedEmail;
      const bySeedName = state.users.find(u => u.role !== 'student' && sameText(u.name, seeded.name));
      if (bySeedName) return bySeedName;
    }
  }
  if (staffName) {
    const byName = state.users.find(u => u.role !== 'student' && sameText(u.name, staffName));
    if (byName) return byName;
  }
  return undefined;
}

function upsertLocalUserRecord(user: UserProfile) {
  const emailLower = user.email.toLowerCase();
  const exists = state.users.some(u => u.id === user.id || u.email.toLowerCase() === emailLower);
  state.users = exists
    ? state.users.map(u => (u.id === user.id || u.email.toLowerCase() === emailLower ? user : u))
    : [...state.users, user];
  safeSave(STORAGE_KEYS.USERS, state.users);
}

function applyCloudData(data: CloudData) {
  // Merge cloud users while preserving unsynced local changes & avatars.
  const localUserMap = new Map(state.users.map(u => [u.id, u]));
  const localUserByEmail = new Map(state.users.map(u => [u.email.toLowerCase(), u]));
  const mergedUsers = data.users.map(cloudUser => {
    const local = localUserMap.get(cloudUser.id) || localUserByEmail.get(cloudUser.email.toLowerCase());
    if (local?.avatarUrl && !cloudUser.avatarUrl) {
      return { ...cloudUser, avatarUrl: local.avatarUrl };
    }
    return cloudUser;
  });
  state.users = mergeWithPendingOps('profiles', mergedUsers, state.users);
  state.applicationTypes = mergeWithPendingOps('application_types', data.applicationTypes, state.applicationTypes);
  const mergedAppsRaw = mergeWithPendingOps('applications', data.applications, state.applications, true);
  state.applications = mergedAppsRaw.map((app) => {
    if (['completed', 'rejected', 'cancelled', 'draft'].includes(app.status)) return app;
    let changed = false;
    const nextStages = app.stageInstances.map((stg) => {
      if (stg.status === 'completed' || stg.status === 'rejected') return stg;
      if (!stg.assignedStaffId && !stg.assignedStaffName) return stg;
      const resolved = resolveStaffMember(stg.assignedStaffId, stg.assignedStaffName);
      if (!resolved) return stg;
      if (stg.assignedStaffId === resolved.id && stg.assignedStaffName === resolved.name) return stg;
      changed = true;
      return { ...stg, assignedStaffId: resolved.id, assignedStaffName: resolved.name };
    });
    return changed ? { ...app, stageInstances: nextStages } : app;
  });
  state.signatures = mergeWithPendingOps('signature_assets', data.signatures, state.signatures, true);
  state.stamps = mergeWithPendingOps('stamp_assets', data.stamps, state.stamps, true);
  state.auditLogs = mergeWithPendingOps('audit_logs', data.auditLogs, state.auditLogs, true);
  // A cloud pull can race an in-flight read-status upsert. Read is monotonic
  // for a notification, so retain a locally saved "read" state if the cloud
  // response still has the older unread value.
  const localNotificationsById = new Map(state.notifications.map(n => [n.id, n]));
  const mergedNotifications = data.notifications.map(notification =>
    localNotificationsById.get(notification.id)?.read && !notification.read
      ? { ...notification, read: true }
      : notification
  );
  state.notifications = mergeWithPendingOps('notifications', mergedNotifications, state.notifications, true);

  // Keep the signed-in session, but refresh the profile from cloud truth
  const freshProfile =
    state.users.find(u => u.id === state.currentUser.id) ||
    state.users.find(u => u.email.toLowerCase() === state.currentUser.email.toLowerCase());
  if (freshProfile) {
    state.currentUser = freshProfile;
    if (freshProfile.active === false) {
      state.isAuthenticated = false;
      clearSessionAuth();
    } else if (state.isAuthenticated) {
      safeSessionSave(SESSION_KEYS.CURRENT_USER, freshProfile);
    }
  }

  safeSave(STORAGE_KEYS.USERS, state.users);
  safeSave(STORAGE_KEYS.APPLICATION_TYPES, state.applicationTypes);
  safeSave(STORAGE_KEYS.APPLICATIONS, state.applications);
  safeSave(STORAGE_KEYS.SIGNATURES, state.signatures);
  safeSave(STORAGE_KEYS.STAMPS, state.stamps);
  safeSave(STORAGE_KEYS.AUDIT_LOGS, state.auditLogs);
  safeSave(STORAGE_KEYS.NOTIFICATIONS, state.notifications);
}

/**
 * Pull the full dataset from Supabase and replace local state.
 * On a brand-new database the built-in seed data is uploaded first.
 */
async function hydrateFromCloud(silent = false): Promise<boolean> {
  if (!cloud.enabled || isPulling) return false;
  isPulling = true;
  if (!silent) {
    state.cloudStatus = 'connecting';
    notifyListeners();
  }
  try {
    const seeded = await seedIfEmpty();
    await flushPendingCloudOps(true);
    const data = await pullAll();
    // Existing Supabase projects can have profiles but an empty or partially
    // populated applications table. Preserve locally cached records in that
    // case so an already-routed task is not silently removed from staff queues.
    const remoteProfileIds = new Set(data.users.map(user => user.id));
    const eligibleLocalApplications = state.applications.filter(app =>
      remoteProfileIds.has(app.studentId) ||
      (
        state.currentUser.role === 'staff' &&
        app.stageInstances.some(stage =>
          stage.assignedStaffId === state.currentUser.id ||
          (
            !['completed', 'rejected', 'cancelled'].includes(app.status) &&
            sameText(stage.assignedDepartment, state.currentUser.department)
          )
        )
      )
    );
    const mergedApplications = mergeCloudApplications(data.applications, eligibleLocalApplications);
    const localOnlyApplications = mergedApplications.localOnlyApplications;
    if (localOnlyApplications.length) {
      data.applications = mergedApplications.applications;
      markSelfPush();
      const pushed = await cloud.pushApplications(localOnlyApplications);
      if (!pushed) {
        recordPendingOps('applications', localOnlyApplications.map((a) => a.id), 'upsert');
      }
    }
    applyCloudData(data);
    await flushPendingCloudOps();
    state.cloudStatus = 'online';
    state.cloudIssue = 'none';
    isPulling = false;
    notifyListeners();
    drainQueuedCloudRefresh();
    if (seeded) {
      toast('success', 'Supabase connected', 'Your cloud database was empty — initial platform data has been uploaded.');
    }
    return true;
  } catch (e: any) {
    console.warn('[ApplyEase Cloud] Falling back to local data:', e?.message);
    state.cloudStatus = 'offline';
    isPulling = false;
    notifyListeners();
    drainQueuedCloudRefresh();
    const message = String(e?.message || '');
    const schemaMissing = /could not find the table|does not exist|schema cache/i.test(message);
    state.cloudIssue = schemaMissing ? 'schema' : 'network';
    if (!silent) {
      // Operators get the technical cause in the console; users get a plain
      // status message — the backend is not their concern.
      toast(
        'warning',
        'Working offline',
        'Your changes are saved on this device and will sync automatically when the connection returns.'
      );
    }
    return false;
  }
}

/**
 * Establish cloud sync exactly once per session: hydrate, then subscribe to
 * realtime changes so updates from other devices appear live.
 */
async function ensureCloudSync(): Promise<boolean> {
  if (!cloud.enabled) {
    // Operators only: users never see backend configuration, so surface a
    // clear hint in the console when a deployment ships without credentials.
    if (!warnedMissingConfig) {
      warnedMissingConfig = true;
      console.warn(
        '[ApplyEase Cloud] No backend configured — secure sign-in is unavailable. Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY (or their VITE_ equivalents).'
      );
    }
    return false;
  }
  if (cloudSyncStarted) return state.cloudStatus === 'online';
  let profile: UserProfile | null;
  try {
    profile = await cloud.currentUserProfile();
  } catch (error: any) {
    state.cloudStatus = 'offline';
    const message = String(error?.message || '');
    state.cloudIssue = /could not find the table|does not exist|schema cache/i.test(message) ? 'schema' : 'network';
    console.warn('[ApplyEase Cloud] Could not verify the signed-in profile:', message);
    notifyListeners();
    return false;
  }
  if (!profile) {
    try {
      await cloud.signOut();
    } catch (error: any) {
      console.warn('[ApplyEase Auth] Could not clear an unlinked Supabase session:', error?.message || 'request failed');
    }
    state.isAuthenticated = false;
    clearSessionAuth();
    state.cloudStatus = 'local';
    notifyListeners();
    toast('error', 'Account unavailable', 'This account is inactive or is not linked to an ApplyEase profile.');
    return false;
  }
  state.currentUser = profile;
  upsertLocalUserRecord(profile);
  safeSessionSave(SESSION_KEYS.CURRENT_USER, profile);
  // Guard against repeated boot/login triggers hammering an unreachable project.
  if (Date.now() - lastHydrateAttemptAt < 3000) return false;
  lastHydrateAttemptAt = Date.now();
  cloudSyncStarted = true;
  state.isHydrating = true;
  notifyListeners();
  const ok = await hydrateFromCloud();
  state.isHydrating = false;
  if (ok) {
    unsubscribeRealtime?.();
    try {
      unsubscribeRealtime = subscribeToChanges(() => {
        // Coalesce nearby row events, but never lose an update arriving during
        // a pull or while a local write is still settling.
        requestCloudRefresh();
      });
    } catch (error) {
      // Realtime is a convenience; never let it fail a sign-in.
      console.warn('[ApplyEase Cloud] Realtime unavailable:', error);
      unsubscribeRealtime = null;
    }
  } else {
    cloudSyncStarted = false; // allow retry on the next login / boot
  }
  return ok;
}

/** Write-through helper: push a single application to the cloud. */
async function syncApplication(appId: string): Promise<void> {
  if (!cloudWritable()) return;
  const app = state.applications.find(a => a.id === appId);
  if (app) {
    markSelfPush();
    recordPendingOps('applications', [app.id], 'upsert');
    const ok = await cloud.pushApplication(app);
    if (ok) clearPendingOps('applications', [app.id]);
  }
}

/** Write-through helper: push a single application type to the cloud. */
function syncApplicationType(typeId: string) {
  if (!cloudWritable()) return;
  const type = state.applicationTypes.find(t => t.id === typeId);
  if (type) {
    markSelfPush();
    trackCloudWrite('application_types', [type.id], cloud.pushApplicationType(type));
  }
}

export const ApplyEaseStore = {
  getState() {
    return state;
  },

  /** Authenticate using Supabase Auth and load the linked ApplyEase profile. */
  async authenticate(email: string, password: string): Promise<{ ok: boolean; error?: string }> {
    if (!cloud.enabled) {
      return { ok: false, error: 'Secure sign-in is unavailable until Supabase is configured.' };
    }
    try {
      const authResult = await cloud.authenticateDetailed(email, password);
      if (authResult.status === 'ok') {
        upsertLocalUserRecord(authResult.user);
        this.login(authResult.user);
        return { ok: true };
      }
      if (authResult.status === 'inactive') {
        return { ok: false, error: 'This account has been deactivated. Please contact the administrator.' };
      }
      if (authResult.status === 'not_found') {
        return { ok: false, error: 'This account is inactive or is not linked to an ApplyEase profile. Contact the administrator.' };
      }
      return { ok: false, error: 'Incorrect email or password. Please check your credentials and try again.' };
    } catch (error: any) {
      console.warn('[ApplyEase Auth] Sign-in failed:', error?.message || 'Supabase Auth request failed');
      return { ok: false, error: 'Could not reach secure sign-in. Check your connection and try again.' };
    }
  },

  initCloudSync: ensureCloudSync,

  /**
   * Connect this browser to a Supabase project without a rebuild.
   * Credentials are probed first so a typo can never knock a working local
   * session out of offline mode.
   */
  async connectCloud(url: string, anonKey: string): Promise<{ ok: boolean; error?: string }> {
    const probe = await probeConnection(url, anonKey);
    if (!probe.ok) {
      return { ok: false, error: probe.message };
    }

    const saved = saveCloudConfig(url, anonKey);
    if (!saved.ok) {
      return { ok: false, error: saved.error };
    }

    unsubscribeRealtime?.();
    unsubscribeRealtime = null;
    cloudSyncStarted = false;
    state.cloudStatus = 'connecting';
    notifyListeners();

    const ok = await ensureCloudSync();
    if (!ok) {
      return {
        ok: false,
        error: 'Credentials worked, but the ApplyEase data could not be loaded. Confirm supabase/schema.sql has been run in the SQL Editor.'
      };
    }

    this.addAuditLog('CLOUD_CONNECTED', 'Administrator connected this deployment to the Supabase project.');
    toast('success', 'Supabase connected', 'Every change now syncs to your cloud database in realtime.');
    return { ok: true };
  },

  /** Return this browser to standalone local mode. */
  disconnectCloud(): { ok: boolean } {
    clearCloudConfig();
    unsubscribeRealtime?.();
    unsubscribeRealtime = null;
    cloudSyncStarted = false;
    state.cloudStatus = 'local';
    state.isHydrating = false;
    state.cloudIssue = 'none';
    this.addAuditLog('CLOUD_DISCONNECTED', 'Administrator disconnected the Supabase project; this browser is running on local data.');
    toast('info', 'Local mode restored', 'Cloud sync is off for this browser. Existing cloud data is untouched.');
    notifyListeners();
    return { ok: true };
  },

  /** Force a full pull from Supabase. */
  async resyncCloud(): Promise<{ ok: boolean; error?: string }> {
    if (!cloud.enabled) {
      return { ok: false, error: 'Supabase is not connected.' };
    }
    state.cloudStatus = 'connecting';
    notifyListeners();
    const ok = await hydrateFromCloud(false);
    if (ok) {
      toast('success', 'Re-synced', 'Loaded the latest data from Supabase.');
      return { ok: true };
    }
    return { ok: false, error: 'Could not reach Supabase. Check the project URL, anon key and network connection.' };
  },

  /** Upload the current local dataset to the connected project. */
  async pushLocalToCloud(): Promise<{ ok: boolean; error?: string }> {
    if (!cloud.enabled) {
      return { ok: false, error: 'Supabase is not connected.' };
    }
    try {
      const ok = await pushAll({
        users: state.users,
        applicationTypes: state.applicationTypes,
        applications: state.applications,
        signatures: state.signatures,
        stamps: state.stamps,
        auditLogs: state.auditLogs,
        notifications: state.notifications
      });
      if (!ok) {
        return {
          ok: false,
          error: 'Some records could not be uploaded to Supabase. Please verify your table schema and permissions.'
        };
      }
      markSelfPush();
      this.addAuditLog('CLOUD_PUSHED', 'Administrator pushed the local dataset to Supabase.');
      toast('success', 'Uploaded to Supabase', 'All local records now exist in your cloud database.');
      return { ok: true };
    } catch (error: any) {
      return { ok: false, error: error?.message || 'Upload failed.' };
    }
  },

  login(user: UserProfile) {
    state.currentUser = user;
    state.isAuthenticated = true;
    safeSessionSave(SESSION_KEYS.CURRENT_USER, user);
    safeSessionSave(SESSION_KEYS.IS_AUTHENTICATED, true);
    this.addAuditLog('USER_LOGIN', `User ${user.name} (${user.role}) authenticated successfully`);
    notifyListeners();
    if (cloud.enabled) {
      if (cloudSyncStarted) {
        void hydrateFromCloud(true);
      } else {
        void ensureCloudSync();
      }
    }
  },

  logout() {
    const user = state.currentUser;
    state.isAuthenticated = false;
    clearSessionAuth();
    this.addAuditLog('USER_LOGOUT', `User ${user.name} signed out`);
    if (cloud.enabled) {
      void cloud.signOut().catch((error: any) => {
        console.warn('[ApplyEase Auth] Supabase sign-out failed:', error?.message || 'request failed');
        toast('warning', 'Sign-out issue', 'Your local session ended, but Supabase may still have an active session in this browser.');
      });
    }
    notifyListeners();
  },

  setCurrentUser(user: UserProfile) {
    state.currentUser = user;
    if (state.isAuthenticated) {
      safeSessionSave(SESSION_KEYS.CURRENT_USER, user);
    }
    notifyListeners();
  },

  async addUser(newUser: UserProfile, password: string): Promise<UserProfile> {
    if (!cloud.enabled) throw new Error('Connect to Supabase before provisioning an account.');
    const createdUser = await cloud.createUser(withoutLegacyPassword(newUser), password);
    state.users = [...state.users, createdUser];
    safeSave(STORAGE_KEYS.USERS, state.users);
    this.addAuditLog('USER_CREATED', `Administrator created new account for ${createdUser.name} (${createdUser.email}, role: ${createdUser.role})`);
    notifyListeners();
    return createdUser;
  },

  async deleteUser(userId: string): Promise<boolean> {
    if (!cloud.enabled) throw new Error('Connect to Supabase before removing an account.');
    const deleted = await cloud.deleteUser(userId);
    if (!deleted) return false;
    state.users = state.users.filter(u => u.id !== userId);
    safeSave(STORAGE_KEYS.USERS, state.users);
    this.addAuditLog('USER_DELETED', `Administrator removed user ID: ${userId}`);
    notifyListeners();
    return true;
  },

  /** Update an existing user's profile fields and keep linked assets/assignments synced. */
  async updateUser(userId: string, changes: Partial<UserProfile>, newPassword?: string): Promise<void> {
    if (newPassword && !cloud.enabled) {
      throw new Error('Connect to Supabase to reset an account password.');
    }
    const previousUser = state.users.find(u => u.id === userId);
    state.users = state.users.map(u => u.id === userId ? { ...u, ...changes } : u);
    const updated = state.users.find(u => u.id === userId);
    safeSave(STORAGE_KEYS.USERS, state.users);

    // Keep the signed-in session fresh if this is the current user.
    if (state.currentUser.id === userId) {
      state.currentUser = { ...state.currentUser, ...changes };
      if (state.isAuthenticated) {
        safeSessionSave(SESSION_KEYS.CURRENT_USER, state.currentUser);
      }
    }

    // Keep linked signature assets aligned if a staff officer's name, department, or designation changed.
    const updatedSignatures: SignatureAsset[] = [];
    if (
      previousUser &&
      updated &&
      previousUser.role === 'staff' &&
      (!sameText(previousUser.name, updated.name) ||
        !sameText(previousUser.department, updated.department) ||
        (previousUser.designation || '') !== (updated.designation || ''))
    ) {
      state.signatures = state.signatures.map((sig) => {
        if (
          sameText(sig.ownerName, previousUser.name) &&
          sameText(sig.department, previousUser.department)
        ) {
          const nextSig: SignatureAsset = {
            ...sig,
            ownerName: updated.name,
            department: updated.department,
            ownerRole:
              updated.designation && (!sig.ownerRole || sig.ownerRole === previousUser.designation)
                ? updated.designation
                : sig.ownerRole
          };
          updatedSignatures.push(nextSig);
          return nextSig;
        }
        return sig;
      });
      if (updatedSignatures.length > 0) {
        safeSave(STORAGE_KEYS.SIGNATURES, state.signatures);
      }
    }

    // Keep assignedStaffName synced on open uncompleted stages if user's name changed.
    const updatedApps: Application[] = [];
    if (previousUser && updated && previousUser.name !== updated.name) {
      state.applications = state.applications.map((app) => {
        if (['completed', 'rejected', 'cancelled', 'draft'].includes(app.status)) return app;
        let touched = false;
        const nextStages = app.stageInstances.map((stg) => {
          if (
            stg.status !== 'completed' &&
            stg.status !== 'rejected' &&
            stg.assignedStaffId === userId &&
            stg.assignedStaffName !== updated.name
          ) {
            touched = true;
            return { ...stg, assignedStaffName: updated.name };
          }
          return stg;
        });
        if (!touched) return app;
        const nextApp = { ...app, stageInstances: nextStages };
        updatedApps.push(nextApp);
        return nextApp;
      });
      if (updatedApps.length > 0) {
        safeSave(STORAGE_KEYS.APPLICATIONS, state.applications);
      }
    }

    // Always try to push to cloud (avatar or profile edits may have been set while offline).
    let profileUpdate: Promise<boolean> | null = null;
    if (cloud.enabled && updated) {
      markSelfPush();
      profileUpdate = cloud.updateUser(withoutLegacyPassword(updated), newPassword);
      if (!newPassword) {
        trackCloudWrite('profiles', [updated.id], profileUpdate);
      }
      if (updatedSignatures.length > 0) {
        trackCloudWrite(
          'signature_assets',
          updatedSignatures.map((s) => s.id),
          Promise.all(updatedSignatures.map((s) => cloud.pushSignature(s))).then((res) =>
            res.every(Boolean)
          )
        );
      }
      if (updatedApps.length > 0) {
        trackCloudWrite(
          'applications',
          updatedApps.map((a) => a.id),
          cloud.pushApplications(updatedApps)
        );
      }
    }

    this.addAuditLog('USER_UPDATED', `Administrator updated profile for user ID: ${userId}`);
    notifyListeners();
    if (newPassword && profileUpdate && !(await profileUpdate)) {
      throw new Error('The profile was updated locally, but Supabase could not save the new password.');
    }
  },

  addAuditLog(action: string, details: string, applicationRef?: string) {
    const newLog: AuditLog = {
      id: `audit-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      timestamp: new Date().toISOString(),
      actorId: state.currentUser.id,
      actorName: state.currentUser.name,
      actorRole: state.currentUser.role,
      action,
      details,
      applicationRef,
      ipAddress: '127.0.0.1 (Authenticated Session)'
    };
    state.auditLogs = [newLog, ...state.auditLogs];
    safeSave(STORAGE_KEYS.AUDIT_LOGS, state.auditLogs);
    if (cloudWritable() && state.isAuthenticated) {
      markSelfPush();
      trackCloudWrite('audit_logs', [newLog.id], cloud.pushAuditLog(newLog));
    }
    notifyListeners();
  },

  addNotification(notif: Omit<NotificationItem, 'id' | 'createdAt'>) {
    // Collapse identical unread alerts instead of stacking duplicates on every
    // repeated action (the same task advancing four times produced four alerts).
    const alreadyQueued = state.notifications.some(
      existing =>
        !existing.read &&
        existing.userId === notif.userId &&
        existing.title === notif.title &&
        existing.message === notif.message &&
        (existing.applicationRef || '') === (notif.applicationRef || '')
    );
    if (alreadyQueued) return;

    const newNotif: NotificationItem = {
      ...notif,
      id: `notif-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      createdAt: new Date().toISOString()
    };
    state.notifications = [newNotif, ...state.notifications];
    safeSave(STORAGE_KEYS.NOTIFICATIONS, state.notifications);
    if (cloudWritable()) {
      markSelfPush();
      trackCloudWrite('notifications', [newNotif.id], cloud.pushNotification(newNotif));
    }
    notifyListeners();
  },

  markNotificationAsRead(id: string) {
    state.notifications = state.notifications.map(n => n.id === id ? { ...n, read: true } : n);
    safeSave(STORAGE_KEYS.NOTIFICATIONS, state.notifications);
    const updated = state.notifications.filter(n => n.id === id);
    if (cloudWritable() && updated.length) {
      markSelfPush();
      trackCloudWrite('notifications', updated.map(n => n.id), cloud.pushNotifications(updated));
    }
    notifyListeners();
  },

  markAllNotificationsAsRead(userId: string) {
    state.notifications = state.notifications.map(n => n.userId === userId ? { ...n, read: true } : n);
    safeSave(STORAGE_KEYS.NOTIFICATIONS, state.notifications);
    const updated = state.notifications.filter(n => n.userId === userId);
    if (cloudWritable() && updated.length) {
      markSelfPush();
      trackCloudWrite('notifications', updated.map(n => n.id), cloud.pushNotifications(updated));
    }
    notifyListeners();
  },

  /**
   * Creates a new application from submitted form data
   */
  async createApplication(params: {
    applicationTypeId: string;
    formData: Record<string, any>;
    uploadedDocuments: UploadedDocument[];
    paymentReceiptUrl?: string;
    /** Student-composed application: no catalog entry, explicit routing. */
    custom?: {
      title: string;
      key: string;
      stages: WorkflowStageDefinition[];
    };
  }): Promise<Application> {
    const catalogType = state.applicationTypes.find(t => t.id === params.applicationTypeId);
    if (!catalogType && !params.custom) {
      throw new Error('Application type not found');
    }

    // A student-composed application has no catalog entry, so build an
    // ephemeral definition; everything downstream then works unchanged.
    const appType: ApplicationType = catalogType ?? {
      id: `${CUSTOM_APPLICATION_ID_PREFIX}${Date.now()}`,
      key: params.custom!.key,
      title: params.custom!.title,
      description: 'Student-composed application',
      category: 'administrative',
      icon: 'file-text',
      estimatedDurationDays: Math.max(
        1,
        Math.ceil(params.custom!.stages.reduce((total, stage) => total + stage.slaHours, 0) / 8)
      ),
      active: true,
      publishedVersion: 1,
      formConfig: {
        version: 1,
        title: params.custom!.title,
        description: '',
        instructions: '',
        fields: [],
        requiredDocuments: [],
        declarations: [],
        feeRules: { required: false, amount: 0 }
      },
      documentTemplate: customDocumentTemplate(params.custom!.title),
      workflowDefinition: { id: `custom-wf-${Date.now()}`, version: 1, stages: params.custom!.stages }
    };

    const now = new Date();
    const nowIso = now.toISOString();

    // Generate unique reference number e.g. APP-2026-LV-3921
    const categoryCode = appType.key.substring(0, 2).toUpperCase();
    const randomSuffix = Math.floor(1000 + Math.random() * 9000);
    const referenceNumber = `APP-2026-${categoryCode}-${randomSuffix}`;

    // Initialize workflow stages
    const workflowStages = appType.workflowDefinition.stages;
    const stageInstances = workflowStages.map((stg, idx) => {
      const isFirst = idx === 0;
      const startedAt = isFirst ? nowIso : undefined;
      const deadline = isFirst ? addBusinessHours(now, stg.slaHours).toISOString() : undefined;
      const resolvedStaff = resolveStaffMember(stg.assignedStaffId);

      return {
        stageId: stg.id,
        name: stg.name,
        assignedDepartment: stg.assignedDepartment,
        assignedRole: stg.assignedRole,
        assignedStaffId: resolvedStaff?.id ?? stg.assignedStaffId,
        assignedStaffName: resolvedStaff?.name,
        status: isFirst ? ('in_progress' as const) : ('pending' as const),
        startedAt,
        deadline,
        warningCount: 0,
        slaHours: stg.slaHours,
        requiresSignature: stg.requiresSignature,
        requiresStamp: stg.requiresStamp
      };
    });

    const targetDeadline = addBusinessHours(now, appType.estimatedDurationDays * 8).toISOString();

    const newApp: Application = {
      id: `app-${Date.now()}-${randomSuffix}`,
      referenceNumber,
      applicationTypeId: appType.id,
      applicationTypeTitle: appType.title,
      templateVersion: appType.publishedVersion,
      studentId: state.currentUser.id,
      studentSnapshot: {
        name: state.currentUser.name,
        registrationNumber: state.currentUser.registrationNumber || '2024-REG-000',
        email: state.currentUser.email,
        department: state.currentUser.department,
        phone: state.currentUser.phone
      },
      status: stageInstances[0]?.requiresSignature ? 'pending_signature' : 'under_verification',
      currentStageId: stageInstances[0].stageId,
      currentStageIndex: 0,
      formData: params.formData,
      uploadedDocuments: params.uploadedDocuments,
      paymentRecord: appType.formConfig.feeRules.required
        ? {
            required: true,
            amount: appType.formConfig.feeRules.amount,
            receiptUrl: params.paymentReceiptUrl,
            status: params.paymentReceiptUrl ? 'receipt_submitted' : 'pending'
          }
        : undefined,
      stageInstances,
      timeline: [
        {
          id: `tl-init-${Date.now()}`,
          timestamp: nowIso,
          stageName: 'Student Submission',
          title: 'Application Formally Submitted',
          description: `Application submitted by ${state.currentUser.name}. Unique Reference Number ${referenceNumber} assigned.`,
          actorName: state.currentUser.name,
          actorRole: 'student',
          type: 'submission'
        },
        {
          id: `tl-route-${Date.now()}`,
          timestamp: nowIso,
          stageName: stageInstances[0].name,
          title: `Assigned to ${stageInstances[0].name}`,
          description: `Initial review assigned to ${stageInstances[0].assignedRole} (${stageInstances[0].assignedDepartment}).`,
          actorName: 'Workflow Engine',
          actorRole: 'system',
          type: 'verification'
        }
      ],
      createdAt: nowIso,
      updatedAt: nowIso,
      submissionDate: nowIso,
      estimatedCompletionDate: targetDeadline,
      targetDeadline
    };

    state.applications = [newApp, ...state.applications];
    safeSave(STORAGE_KEYS.APPLICATIONS, state.applications);
    await syncApplication(newApp.id);

    // Audit log
    this.addAuditLog(
      'APPLICATION_SUBMISSION',
      `Student ${state.currentUser.name} submitted application ${referenceNumber} (${appType.title})`,
      referenceNumber
    );

    // Notify student
    this.addNotification({
      userId: state.currentUser.id,
      title: `Application Submitted: ${referenceNumber}`,
      message: `Your ${appType.title} has been assigned reference number ${referenceNumber} and forwarded to ${stageInstances[0].name}.`,
      type: 'info',
      read: false,
      applicationRef: referenceNumber
    });

    // Notify assigned staff
    if (stageInstances[0].assignedStaffId) {
      this.addNotification({
        userId: stageInstances[0].assignedStaffId,
        title: `New Task Assignment: ${referenceNumber}`,
        message: `${state.currentUser.name} submitted a new ${appType.title} requiring your review.`,
        type: 'info',
        read: false,
        applicationRef: referenceNumber
      });
    }

    notifyListeners();
    return newApp;
  },

  /**
   * Review / verify uploaded document
   */
  reviewDocument(params: {
    applicationId: string;
    documentId: string;
    status: 'verified' | 'rejected';
    rejectionReason?: string;
  }) {
    const app = state.applications.find(a => a.id === params.applicationId);
    if (!app) return;

    const existingDoc = app.uploadedDocuments.find(d => d.id === params.documentId);
    if (!existingDoc) return;
    // Re-clicking "Verify" on an already-verified document used to append a new
    // timeline event, audit entry and notification every time.
    if (
      existingDoc.status === params.status &&
      (params.status === 'verified' || (existingDoc.rejectionReason || '') === (params.rejectionReason || ''))
    ) {
      return;
    }

    const nowIso = new Date().toISOString();
    const updatedDocs = app.uploadedDocuments.map(doc => {
      if (doc.id === params.documentId) {
        return {
          ...doc,
          status: params.status,
          rejectionReason: params.rejectionReason,
          verifiedBy: state.currentUser.name,
          verifiedAt: nowIso
        };
      }
      return doc;
    });

    const targetDoc = app.uploadedDocuments.find(d => d.id === params.documentId);
    const docName = targetDoc ? targetDoc.requirementName : 'Supporting Document';

    const timelineEvent = {
      id: `tl-doc-${Date.now()}`,
      timestamp: nowIso,
      stageName: app.stageInstances[app.currentStageIndex]?.name || 'Verification',
      title: params.status === 'verified' ? `Document Verified: ${docName}` : `Document Rejected: ${docName}`,
      description: params.status === 'verified'
        ? `Verified by ${state.currentUser.name} (${state.currentUser.designation || state.currentUser.role}).`
        : `Rejected with reason: "${params.rejectionReason}". Student notification sent.`,
      actorName: state.currentUser.name,
      actorRole: state.currentUser.role,
      type: (params.status === 'verified' ? 'verification' : 'rejection') as any
    };

    const updatedApp: Application = {
      ...app,
      uploadedDocuments: updatedDocs,
      timeline: [...app.timeline, timelineEvent],
      updatedAt: nowIso
    };

    state.applications = state.applications.map(a => a.id === params.applicationId ? updatedApp : a);
    safeSave(STORAGE_KEYS.APPLICATIONS, state.applications);
    syncApplication(params.applicationId);

    this.addAuditLog(
      params.status === 'verified' ? 'DOCUMENT_VERIFIED' : 'DOCUMENT_REJECTED',
      `${state.currentUser.name} ${params.status} document "${docName}" for application ${app.referenceNumber}`,
      app.referenceNumber
    );

    notifyListeners();
  },

  /**
   * Process a stage decision (Approve, Reject, Request Correction)
   */
  async processStageDecision(params: {
    applicationId: string;
    action: 'approve' | 'reject' | 'request_correction';
    decisionNotes: string;
    signatureAssetId?: string;
    stampAssetId?: string;
  }): Promise<Application> {
    const app = state.applications.find(a => a.id === params.applicationId);
    if (!app) throw new Error('Application not found');

    const appType = state.applicationTypes.find(t => t.id === app.applicationTypeId);

    const now = new Date();
    const nowIso = now.toISOString();

    const currentStage = { ...app.stageInstances[app.currentStageIndex] };

    // Authority checks: students never decide, and signature/seal stages belong
    // to the head of the stage's department — never the administrator.
    if (state.currentUser.role === 'student') {
      throw new Error('Students cannot record workflow decisions.');
    }
    const stageNeedsSeal = Boolean(currentStage.requiresSignature || currentStage.requiresStamp);
    if (params.action === 'approve' && stageNeedsSeal) {
      if (!canSignStage(state.currentUser, currentStage)) {
        throw new Error(
          `Stage "${currentStage.name}" requires the signature and seal of the Head of ${currentStage.assignedDepartment}.`
        );
      }
      if (currentStage.requiresSignature && !params.signatureAssetId) {
        throw new Error('An electronic signature asset is required to approve this stage.');
      }
      if (currentStage.requiresStamp && !params.stampAssetId) {
        throw new Error('The official department seal is required to approve this stage.');
      }
      const signatureAsset = state.signatures.find(s => s.id === params.signatureAssetId);
      if (
        params.signatureAssetId &&
        signatureAsset &&
        !sameText(signatureAsset.department, currentStage.assignedDepartment) &&
        !sameText(signatureAsset.department, state.currentUser.department)
      ) {
        throw new Error('The selected signature belongs to another department.');
      }
    }
    const updatedStages = [...app.stageInstances];
    const updatedTimeline = [...app.timeline];

    // Find applied signature and stamp assets if requested
    let appliedSignature = state.signatures.find(s => s.id === params.signatureAssetId);
    let appliedStamp = state.stamps.find(s => s.id === params.stampAssetId);

    if (params.action === 'approve') {
      currentStage.status = 'completed';
      currentStage.completedAt = nowIso;
      currentStage.decisionNotes = params.decisionNotes;
      currentStage.actionTakenBy = state.currentUser.name;

      if (appliedSignature) {
        currentStage.signatureApplied = true;
        currentStage.signatureAssetUrl = appliedSignature.imageUrl;
      }
      if (appliedStamp) {
        currentStage.stampApplied = true;
        currentStage.stampAssetUrl = appliedStamp.imageUrl;
      }

      updatedStages[app.currentStageIndex] = currentStage;

      // Add timeline event
      updatedTimeline.push({
        id: `tl-appr-${Date.now()}`,
        timestamp: nowIso,
        stageName: currentStage.name,
        title: `Stage Approved: ${currentStage.name}`,
        description: `Approved by ${state.currentUser.name}. Notes: "${params.decisionNotes || 'Approved without caveat'}".${appliedSignature ? ' [Electronic Signature Applied]' : ''}${appliedStamp ? ' [Official Seal Affixed]' : ''}`,
        actorName: state.currentUser.name,
        actorRole: state.currentUser.designation || state.currentUser.role,
        type: appliedSignature ? 'signature' : 'approval'
      });

      const nextStageIndex = app.currentStageIndex + 1;
      const isFinalStage = nextStageIndex >= updatedStages.length;

      if (!isFinalStage) {
        // Advance to next stage
        const nextStage = { ...updatedStages[nextStageIndex] };
        nextStage.status = 'in_progress';
        nextStage.startedAt = nowIso;
        nextStage.deadline = addBusinessHours(now, nextStage.slaHours).toISOString();
        updatedStages[nextStageIndex] = nextStage;

        const nextStatus = nextStage.requiresSignature
          ? 'pending_signature'
          : 'pending_approval';

        const updatedApp: Application = {
          ...app,
          status: nextStatus,
          currentStageId: nextStage.stageId,
          currentStageIndex: nextStageIndex,
          stageInstances: updatedStages,
          timeline: updatedTimeline,
          updatedAt: nowIso
        };

        state.applications = state.applications.map(a => a.id === app.id ? updatedApp : a);
        safeSave(STORAGE_KEYS.APPLICATIONS, state.applications);
        await syncApplication(app.id);

        this.addAuditLog(
          'STAGE_APPROVED',
          `${state.currentUser.name} approved stage "${currentStage.name}" for ${app.referenceNumber}. Advanced to "${nextStage.name}".`,
          app.referenceNumber
        );

        // Notify next assignee
        if (nextStage.assignedStaffId) {
          this.addNotification({
            userId: nextStage.assignedStaffId,
            title: `Task Awaiting Your Approval: ${app.referenceNumber}`,
            message: `Application ${app.referenceNumber} has advanced to stage "${nextStage.name}".`,
            type: 'info',
            read: false,
            applicationRef: app.referenceNumber
          });
        }

        notifyListeners();
        return updatedApp;
      } else {
        // FINAL STAGE COMPLETE: Generate official issued document!
        const docTemplate = appType?.documentTemplate ?? customDocumentTemplate(app.applicationTypeTitle);
        const verificationCode = `ASU-VRF-${Math.floor(100000 + Math.random() * 900000)}-${app.referenceNumber.split('-')[2]}`;
        const documentNumber = `SANCTION-2026-${app.studentSnapshot.department.substring(0, 3).toUpperCase()}-${app.referenceNumber.split('-')[3]}`;
        const rawContentToHash = `${app.referenceNumber}-${documentNumber}-${verificationCode}-${nowIso}-${state.currentUser.id}`;
        const documentHash = await calculateDocumentHash(rawContentToHash);

        // Aggregate all applied signatures and stamps from stages
        const appliedSignatures = updatedStages
          .filter(s => s.signatureApplied && s.signatureAssetUrl)
          .map(s => ({
            slotId: s.stageId,
            staffName: s.actionTakenBy || 'Authorized Officer',
            roleTitle: s.assignedRole,
            timestamp: s.completedAt || nowIso,
            signatureUrl: s.signatureAssetUrl!
          }));

        // If the current stage had a signature selected, ensure it's recorded
        if (appliedSignature && !appliedSignatures.some(sig => sig.signatureUrl === appliedSignature!.imageUrl)) {
          appliedSignatures.push({
            slotId: 'final-sig',
            staffName: state.currentUser.name,
            roleTitle: state.currentUser.designation || currentStage.assignedRole,
            timestamp: nowIso,
            signatureUrl: appliedSignature.imageUrl
          });
        }

        const appliedStamps = updatedStages
          .filter(s => s.stampApplied && s.stampAssetUrl)
          .map(s => ({
            slotId: s.stageId,
            stampName: s.name + ' Official Seal',
            timestamp: s.completedAt || nowIso,
            stampUrl: s.stampAssetUrl!
          }));

        if (appliedStamp && !appliedStamps.some(st => st.stampUrl === appliedStamp!.imageUrl)) {
          appliedStamps.push({
            slotId: 'final-stamp',
            stampName: appliedStamp.name,
            timestamp: nowIso,
            stampUrl: appliedStamp.imageUrl
          });
        }

        const issuedDoc: IssuedDocument = {
          id: `doc-${Date.now()}`,
          documentNumber,
          referenceNumber: app.referenceNumber,
          generatedAt: nowIso,
          verificationCode,
          documentHash,
          appliedSignatures,
          appliedStamps
        };

        // Pre-render the exact PDF once, so every authorised party downloads
        // the same sealed file rather than re-rendering HTML per device.
        const issuedType = state.applicationTypes.find(t => t.id === app.applicationTypeId);
        const issuedPdf = await buildIssuedDocumentPdf(
          { ...app, issuedDocument: issuedDoc },
          issuedType?.documentTemplate ??
            (isCustomApplication(app) ? customDocumentTemplate(app.applicationTypeTitle) : undefined)
        );
        if (issuedPdf) {
          issuedDoc.pdfDataUrl = issuedPdf;
          issuedDoc.pdfVersion = PDF_RENDER_VERSION;
        }

        updatedTimeline.push({
          id: `tl-iss-${Date.now()}`,
          timestamp: nowIso,
          stageName: 'Official Document Issuance',
          title: 'Document Approved & Formally Issued',
          description: `All workflow approval requirements satisfied. Official Certificate #${documentNumber} generated with cryptographic verification hash.`,
          actorName: 'Issuance Engine',
          actorRole: 'system',
          type: 'issuance'
        });

        const completedApp: Application = {
          ...app,
          status: 'completed',
          stageInstances: updatedStages,
          timeline: updatedTimeline,
          issuedDocument: issuedDoc,
          updatedAt: nowIso
        };

        state.applications = state.applications.map(a => a.id === app.id ? completedApp : a);
        safeSave(STORAGE_KEYS.APPLICATIONS, state.applications);
        await syncApplication(app.id);

        this.addAuditLog(
          'DOCUMENT_ISSUANCE',
          `Final clearance issued for ${app.referenceNumber}. Document Number: ${documentNumber}. Hash: ${documentHash.substring(0, 16)}...`,
          app.referenceNumber
        );

        // Notify Student
        this.addNotification({
          userId: app.studentId,
          title: `Application Completed & Document Ready: ${app.referenceNumber}`,
          message: `Your ${app.applicationTypeTitle} has concluded successfully. You may now download your authentic official signed document.`,
          type: 'success',
          read: false,
          applicationRef: app.referenceNumber
        });

        notifyListeners();
        return completedApp;
      }
    } else if (params.action === 'request_correction') {
      currentStage.decisionNotes = params.decisionNotes;
      updatedStages[app.currentStageIndex] = currentStage;

      updatedTimeline.push({
        id: `tl-corr-${Date.now()}`,
        timestamp: nowIso,
        stageName: currentStage.name,
        title: 'Correction Requested from Student',
        description: `Officer note: "${params.decisionNotes}". Application paused awaiting student revision.`,
        actorName: state.currentUser.name,
        actorRole: state.currentUser.designation || state.currentUser.role,
        type: 'correction_request'
      });

      const pausedApp: Application = {
        ...app,
        status: 'awaiting_student_action',
        correctionRequestNote: params.decisionNotes,
        stageInstances: updatedStages,
        timeline: updatedTimeline,
        updatedAt: nowIso
      };

      state.applications = state.applications.map(a => a.id === app.id ? pausedApp : a);
      safeSave(STORAGE_KEYS.APPLICATIONS, state.applications);
      await syncApplication(app.id);

      this.addAuditLog(
        'CORRECTION_REQUESTED',
        `${state.currentUser.name} requested correction on ${app.referenceNumber}: "${params.decisionNotes}"`,
        app.referenceNumber
      );

      this.addNotification({
        userId: app.studentId,
        title: `Action Required on Application: ${app.referenceNumber}`,
        message: `A reviewer requested clarification/correction: "${params.decisionNotes}". Please open the application to update your response.`,
        type: 'warning',
        read: false,
        applicationRef: app.referenceNumber
      });

      notifyListeners();
      return pausedApp;
    } else {
      // Rejection
      currentStage.status = 'rejected';
      currentStage.completedAt = nowIso;
      currentStage.decisionNotes = params.decisionNotes;
      currentStage.actionTakenBy = state.currentUser.name;
      updatedStages[app.currentStageIndex] = currentStage;

      updatedTimeline.push({
        id: `tl-rej-${Date.now()}`,
        timestamp: nowIso,
        stageName: currentStage.name,
        title: 'Application Formally Rejected',
        description: `Decision by ${state.currentUser.name}. Mandatory explanation: "${params.decisionNotes}".`,
        actorName: state.currentUser.name,
        actorRole: state.currentUser.designation || state.currentUser.role,
        type: 'rejection'
      });

      const rejectedApp: Application = {
        ...app,
        status: 'rejected',
        stageInstances: updatedStages,
        timeline: updatedTimeline,
        updatedAt: nowIso
      };

      state.applications = state.applications.map(a => a.id === app.id ? rejectedApp : a);
      safeSave(STORAGE_KEYS.APPLICATIONS, state.applications);
      await syncApplication(app.id);

      this.addAuditLog(
        'APPLICATION_REJECTED',
        `${state.currentUser.name} rejected ${app.referenceNumber} in stage "${currentStage.name}": "${params.decisionNotes}"`,
        app.referenceNumber
      );

      this.addNotification({
        userId: app.studentId,
        title: `Application Not Approved: ${app.referenceNumber}`,
        message: `Your ${app.applicationTypeTitle} was not approved by ${currentStage.name}. Reason: "${params.decisionNotes}".`,
        type: 'alert',
        read: false,
        applicationRef: app.referenceNumber
      });

      notifyListeners();
      return rejectedApp;
    }
  },

  /**
   * Resubmit application after addressing a correction request
   */
  resubmitCorrection(params: {
    applicationId: string;
    updatedFormData: Record<string, any>;
    replacementDocuments?: UploadedDocument[];
  }) {
    const app = state.applications.find(a => a.id === params.applicationId);
    if (!app) return;

    const nowIso = new Date().toISOString();
    const currentStage = app.stageInstances[app.currentStageIndex];

    const timelineEvent = {
      id: `tl-resub-${Date.now()}`,
      timestamp: nowIso,
      stageName: currentStage?.name || 'Review',
      title: 'Correction Submitted by Student',
      description: 'Student updated form details and provided required supplementary clarification.',
      actorName: state.currentUser.name,
      actorRole: 'student',
      type: 'submission' as const
    };

    const updatedApp: Application = {
      ...app,
      status: currentStage?.requiresSignature ? 'pending_signature' : 'under_verification',
      formData: { ...app.formData, ...params.updatedFormData },
      uploadedDocuments: params.replacementDocuments || app.uploadedDocuments,
      correctionRequestNote: undefined,
      timeline: [...app.timeline, timelineEvent],
      updatedAt: nowIso
    };

    state.applications = state.applications.map(a => a.id === params.applicationId ? updatedApp : a);
    safeSave(STORAGE_KEYS.APPLICATIONS, state.applications);
    syncApplication(params.applicationId);

    this.addAuditLog(
      'CORRECTION_RESUBMITTED',
      `Student ${state.currentUser.name} resubmitted corrected information on ${app.referenceNumber}`,
      app.referenceNumber
    );

    if (currentStage?.assignedStaffId) {
      this.addNotification({
        userId: currentStage.assignedStaffId,
        title: `Correction Received: ${app.referenceNumber}`,
        message: `${state.currentUser.name} has provided updated details for ${app.referenceNumber}. Stage review resumed.`,
        type: 'info',
        read: false,
        applicationRef: app.referenceNumber
      });
    }

    notifyListeners();
  },

  /**
   * Administrator Form Builder: Save draft configuration
   */
  saveFormTemplateDraft(typeId: string, draftConfig: FormTemplate) {
    state.applicationTypes = state.applicationTypes.map(t => {
      if (t.id === typeId) {
        return {
          ...t,
          draftFormConfig: draftConfig,
          hasUnpublishedDraft: true
        };
      }
      return t;
    });
    safeSave(STORAGE_KEYS.APPLICATION_TYPES, state.applicationTypes);
    syncApplicationType(typeId);
    this.addAuditLog('FORM_TEMPLATE_DRAFT_SAVED', `Administrator updated draft form definition for ${typeId}`);
    notifyListeners();
  },

  /**
   * Administrator Form Builder: Publish new version
   * Preserves historical version number so past applications stay on their submitted version!
   */
  publishFormTemplate(typeId: string, newConfig: FormTemplate) {
    state.applicationTypes = state.applicationTypes.map(t => {
      if (t.id === typeId) {
        const nextVersion = t.publishedVersion + 1;
        return {
          ...t,
          publishedVersion: nextVersion,
          formConfig: { ...newConfig, version: nextVersion },
          draftFormConfig: undefined,
          hasUnpublishedDraft: false
        };
      }
      return t;
    });
    safeSave(STORAGE_KEYS.APPLICATION_TYPES, state.applicationTypes);
    syncApplicationType(typeId);
    this.addAuditLog('FORM_TEMPLATE_PUBLISHED', `Published new Version for Application Type ${typeId}`);
    notifyListeners();
  },

  /**
   * Administrator Document Designer: Update Official Document Template
   */
  saveDocumentTemplate(typeId: string, template: OfficialDocumentTemplate) {
    state.applicationTypes = state.applicationTypes.map(t => {
      if (t.id === typeId) {
        return {
          ...t,
          documentTemplate: { ...template, version: t.documentTemplate.version + 1 }
        };
      }
      return t;
    });
    safeSave(STORAGE_KEYS.APPLICATION_TYPES, state.applicationTypes);
    syncApplicationType(typeId);
    this.addAuditLog('DOCUMENT_TEMPLATE_UPDATED', `Updated official document layout & signature coordinates for ${typeId}`);
    notifyListeners();
  },

  /**
   * Administrator Workflow Builder: Update workflow definition
   */
  saveWorkflowDefinition(typeId: string, workflow: WorkflowDefinition) {
    state.applicationTypes = state.applicationTypes.map(t => {
      if (t.id === typeId) {
        return {
          ...t,
          workflowDefinition: { ...workflow, version: t.workflowDefinition.version + 1 }
        };
      }
      return t;
    });
    safeSave(STORAGE_KEYS.APPLICATION_TYPES, state.applicationTypes);
    syncApplicationType(typeId);

    // Propagate updated stage routing / assignees / order to uncompleted stages of open
    // applications of this type so newly assigned officers (e.g. a Faculty Advisor or Warden)
    // immediately receive pending/in-progress stages without altering completed history.
    const now = new Date();
    const nowIso = now.toISOString();
    const updatedOpenApps: Application[] = [];
    const newlyNotified: Array<{ userId: string; appRef: string; title: string; stageName: string }> = [];

    state.applications = state.applications.map(app => {
      if (app.applicationTypeId !== typeId) return app;
      if (['completed', 'rejected', 'cancelled', 'draft'].includes(app.status)) return app;

      const lockedStages = app.stageInstances.filter(
        inst => inst.status === 'completed' || inst.status === 'rejected'
      );
      const lockedIds = new Set(lockedStages.map(inst => inst.stageId));
      const existingOpenById = new Map(
        app.stageInstances
          .filter(inst => inst.status !== 'completed' && inst.status !== 'rejected')
          .map(inst => [inst.stageId, inst])
      );
      const prevActiveStage = app.stageInstances[app.currentStageIndex];

      const openWfStages = workflow.stages.filter(wfStage => !lockedIds.has(wfStage.id));
      if (openWfStages.length === 0) return app;

      const rebuiltOpenStages = openWfStages.map((wfStage, openIdx) => {
        const prevInst = existingOpenById.get(wfStage.id);
        const resolvedStaff = resolveStaffMember(wfStage.assignedStaffId, prevInst?.assignedStaffName);
        const nextStaffId = resolvedStaff?.id ?? wfStage.assignedStaffId;
        const nextStaffName = resolvedStaff?.name;
        const isCurrentActive = openIdx === 0;

        return {
          stageId: wfStage.id,
          name: wfStage.name,
          assignedDepartment: wfStage.assignedDepartment,
          assignedRole: wfStage.assignedRole,
          assignedStaffId: nextStaffId,
          assignedStaffName: nextStaffName,
          status: isCurrentActive
            ? (prevInst?.status === 'escalated' ? ('escalated' as const) : ('in_progress' as const))
            : ('pending' as const),
          startedAt: isCurrentActive ? (prevInst?.startedAt ?? nowIso) : undefined,
          deadline: isCurrentActive
            ? (prevInst?.deadline ?? addBusinessHours(now, wfStage.slaHours).toISOString())
            : undefined,
          warningCount: isCurrentActive ? (prevInst?.warningCount ?? 0) : 0,
          decisionNotes: prevInst?.decisionNotes,
          actionTakenBy: prevInst?.actionTakenBy,
          signatureApplied: prevInst?.signatureApplied,
          signatureAssetUrl: prevInst?.signatureAssetUrl,
          stampApplied: prevInst?.stampApplied,
          stampAssetUrl: prevInst?.stampAssetUrl,
          slaHours: wfStage.slaHours,
          requiresSignature: wfStage.requiresSignature,
          requiresStamp: wfStage.requiresStamp
        };
      });

      const nextStageInstances = [...lockedStages, ...rebuiltOpenStages];
      const nextCurrentStageIndex = lockedStages.length;
      const activeStage = nextStageInstances[nextCurrentStageIndex];
      const nextStatus =
        app.status === 'awaiting_student_action' || app.status === 'awaiting_payment' || app.status === 'overdue'
          ? app.status
          : activeStage?.requiresSignature
            ? 'pending_signature'
            : app.status === 'under_verification'
              ? 'under_verification'
              : 'pending_approval';

      const changed =
        nextCurrentStageIndex !== app.currentStageIndex ||
        app.currentStageId !== activeStage?.stageId ||
        app.status !== nextStatus ||
        JSON.stringify(nextStageInstances) !== JSON.stringify(app.stageInstances);

      if (!changed) return app;

      if (
        activeStage?.assignedStaffId &&
        (activeStage.assignedStaffId !== prevActiveStage?.assignedStaffId ||
          activeStage.stageId !== prevActiveStage?.stageId)
      ) {
        newlyNotified.push({
          userId: activeStage.assignedStaffId,
          appRef: app.referenceNumber,
          title: app.applicationTypeTitle,
          stageName: activeStage.name
        });
      }

      const updatedApp: Application = {
        ...app,
        status: nextStatus,
        currentStageId: activeStage?.stageId ?? app.currentStageId,
        currentStageIndex: nextCurrentStageIndex,
        stageInstances: nextStageInstances,
        updatedAt: nowIso
      };
      updatedOpenApps.push(updatedApp);
      return updatedApp;
    });

    if (updatedOpenApps.length > 0) {
      safeSave(STORAGE_KEYS.APPLICATIONS, state.applications);
      if (cloudWritable()) {
        markSelfPush();
        trackCloudWrite('applications', updatedOpenApps.map(a => a.id), cloud.pushApplications(updatedOpenApps));
      }
      newlyNotified.forEach(item => {
        this.addNotification({
          userId: item.userId,
          title: `Task Assigned: ${item.appRef}`,
          message: `${item.title} (${item.stageName}) is now assigned to your queue.`,
          type: 'info',
          read: false,
          applicationRef: item.appRef
        });
      });
    }

    this.addAuditLog('WORKFLOW_DEFINITION_UPDATED', `Configured workflow stages & SLA escalation policies for ${typeId}`);
    notifyListeners();
  },

  /**
   * Administrator: Create a new custom application type
   */
  createApplicationType(newType: ApplicationType) {
    state.applicationTypes = [...state.applicationTypes, newType];
    safeSave(STORAGE_KEYS.APPLICATION_TYPES, state.applicationTypes);
    if (cloudWritable()) {
      markSelfPush();
      trackCloudWrite('application_types', [newType.id], cloud.pushApplicationType(newType));
    }
    this.addAuditLog('APPLICATION_TYPE_CREATED', `Administrator created new application category: "${newType.title}"`);
    notifyListeners();
  },

  /**
   * Administrator: Delete an application type / service and its workflow definition
   */
  deleteApplicationType(typeId: string) {
    const target = state.applicationTypes.find(t => t.id === typeId);
    if (!target) return;
    state.applicationTypes = state.applicationTypes.filter(t => t.id !== typeId);
    safeSave(STORAGE_KEYS.APPLICATION_TYPES, state.applicationTypes);
    if (cloudWritable()) {
      markSelfPush();
      trackCloudDelete('application_types', typeId, cloud.deleteApplicationType(typeId));
    }
    this.addAuditLog(
      'APPLICATION_TYPE_DELETED',
      `Administrator deleted service & workflow "${target.title}" (${target.id})`
    );
    notifyListeners();
  },

  /**
   * Save an authorized transparent signature asset
   */
  addSignatureAsset(asset: SignatureAsset) {
    state.signatures = [asset, ...state.signatures];
    safeSave(STORAGE_KEYS.SIGNATURES, state.signatures);
    if (cloudWritable()) {
      markSelfPush();
      trackCloudWrite('signature_assets', [asset.id], cloud.pushSignature(asset));
    }
    this.addAuditLog('SIGNATURE_ASSET_REGISTERED', `Registered authorized transparent signature for ${asset.ownerName} (${asset.ownerRole})`);
    notifyListeners();
  },

  /** Replace an existing signature asset in-place (admin edit). */
  updateSignatureAsset(id: string, changes: Partial<SignatureAsset>) {
    state.signatures = state.signatures.map(s => s.id === id ? { ...s, ...changes } : s);
    safeSave(STORAGE_KEYS.SIGNATURES, state.signatures);
    if (cloudWritable()) {
      const updated = state.signatures.find(s => s.id === id);
      if (updated) {
        markSelfPush();
        trackCloudWrite('signature_assets', [updated.id], cloud.pushSignature(updated));
      }
    }
    this.addAuditLog('SIGNATURE_ASSET_UPDATED', `Administrator updated signature asset ${id}`);
    notifyListeners();
  },

  /** Permanently delete a signature asset. */
  deleteSignatureAsset(id: string) {
    state.signatures = state.signatures.filter(s => s.id !== id);
    safeSave(STORAGE_KEYS.SIGNATURES, state.signatures);
    if (cloudWritable()) {
      markSelfPush();
      trackCloudDelete('signature_assets', id, cloud.deleteSignature(id));
    }
    this.addAuditLog('SIGNATURE_ASSET_DELETED', `Administrator deleted signature asset ${id}`);
    notifyListeners();
  },

  /**
   * Save an authorized transparent official stamp asset
   */
  addStampAsset(asset: StampAsset) {
    state.stamps = [asset, ...state.stamps];
    safeSave(STORAGE_KEYS.STAMPS, state.stamps);
    if (cloudWritable()) {
      markSelfPush();
      trackCloudWrite('stamp_assets', [asset.id], cloud.pushStamp(asset));
    }
    this.addAuditLog('STAMP_ASSET_REGISTERED', `Registered official seal asset "${asset.name}" (${asset.department})`);
    notifyListeners();
  },

  /** Replace an existing stamp asset in-place (admin edit). */
  updateStampAsset(id: string, changes: Partial<StampAsset>) {
    state.stamps = state.stamps.map(s => s.id === id ? { ...s, ...changes } : s);
    safeSave(STORAGE_KEYS.STAMPS, state.stamps);
    if (cloudWritable()) {
      const updated = state.stamps.find(s => s.id === id);
      if (updated) {
        markSelfPush();
        trackCloudWrite('stamp_assets', [updated.id], cloud.pushStamp(updated));
      }
    }
    this.addAuditLog('STAMP_ASSET_UPDATED', `Administrator updated stamp asset ${id}`);
    notifyListeners();
  },

  /** Permanently delete a stamp asset. */
  deleteStampAsset(id: string) {
    state.stamps = state.stamps.filter(s => s.id !== id);
    safeSave(STORAGE_KEYS.STAMPS, state.stamps);
    if (cloudWritable()) {
      markSelfPush();
      trackCloudDelete('stamp_assets', id, cloud.deleteStamp(id));
    }
    this.addAuditLog('STAMP_ASSET_DELETED', `Administrator deleted stamp asset ${id}`);
    notifyListeners();
  },

  /**
   * Toggle activation/revocation of signature or stamp without deleting history
   */
  toggleAssetActive(id: string, type: 'signature' | 'stamp', active: boolean) {
    if (type === 'signature') {
      state.signatures = state.signatures.map(s => s.id === id ? { ...s, active } : s);
      safeSave(STORAGE_KEYS.SIGNATURES, state.signatures);
      if (cloudWritable()) {
        const updated = state.signatures.find(s => s.id === id);
        if (updated) {
          markSelfPush();
          trackCloudWrite('signature_assets', [updated.id], cloud.pushSignature(updated));
        }
      }
    } else {
      state.stamps = state.stamps.map(s => s.id === id ? { ...s, active } : s);
      safeSave(STORAGE_KEYS.STAMPS, state.stamps);
      if (cloudWritable()) {
        const updated = state.stamps.find(s => s.id === id);
        if (updated) {
          markSelfPush();
          trackCloudWrite('stamp_assets', [updated.id], cloud.pushStamp(updated));
        }
      }
    }
    this.addAuditLog(
      active ? 'ASSET_ACTIVATED' : 'ASSET_REVOKED',
      `${type.toUpperCase()} asset ${id} status set to ${active ? 'ACTIVE' : 'REVOKED'}`
    );
    notifyListeners();
  },

  /**
   * Trigger SLA engine scheduler pass
   */
  triggerSLACheck() {
    const result = runSLASchedulerCheck(
      state.applications,
      (updatedApp) => {
        state.applications = state.applications.map(a => a.id === updatedApp.id ? updatedApp : a);
        safeSave(STORAGE_KEYS.APPLICATIONS, state.applications);
        syncApplication(updatedApp.id);
      },
      (notif) => {
        this.addNotification(notif);
      }
    );
    notifyListeners();
    return result;
  },

  /**
   * Reset demo/workflow data without deleting Auth accounts or profiles.
   */
  resetToDefaults() {
    const retainedUsers = state.users.map(withoutLegacyPassword);
    const retainedCurrentUser = withoutLegacyPassword(state.currentUser);
    Object.entries(STORAGE_KEYS).forEach(([name, key]) => {
      if (name === 'USERS') return;
      try {
        localStorage.removeItem(key);
      } catch {
        /* ignore */
      }
    });
    pendingCloudOps = [];
    state = {
      isAuthenticated: false,
      currentUser: retainedCurrentUser,
      users: retainedUsers,
      applicationTypes: INITIAL_APPLICATION_TYPES,
      applications: [],
      signatures: INITIAL_SIGNATURES,
      stamps: INITIAL_STAMPS,
      auditLogs: [],
      notifications: [],
      cloudStatus: state.cloudStatus,
      cloudIssue: state.cloudIssue,
      isHydrating: false
    };
    clearSessionAuth();
    if (cloud.enabled) {
      void cloud.signOut().catch((error: any) => {
        console.warn('[ApplyEase Auth] Could not clear session during reset:', error?.message || 'request failed');
      });
    }
    safeSave(STORAGE_KEYS.USERS, state.users);
    safeSave(STORAGE_KEYS.APPLICATION_TYPES, state.applicationTypes);
    safeSave(STORAGE_KEYS.APPLICATIONS, state.applications);
    safeSave(STORAGE_KEYS.SIGNATURES, state.signatures);
    safeSave(STORAGE_KEYS.STAMPS, state.stamps);
    safeSave(STORAGE_KEYS.AUDIT_LOGS, state.auditLogs);
    safeSave(STORAGE_KEYS.NOTIFICATIONS, state.notifications);
    notifyListeners();

    // Keep profile/Auth records; only reset app workflows and catalog data.
    if (cloudWritable()) {
      void (async () => {
        try {
          const wiped = await wipeCloud();
          if (!wiped) throw new Error('Some cloud records could not be cleared.');
          const pushed = await pushAll({
            users: [],
            applicationTypes: INITIAL_APPLICATION_TYPES,
            applications: [],
            signatures: INITIAL_SIGNATURES,
            stamps: INITIAL_STAMPS,
            auditLogs: [],
            notifications: []
          });
          if (!pushed) throw new Error('Some default records could not be restored.');
          markSelfPush();
          toast('info', 'Cloud data reset', 'Workflow and catalog data were reset. User accounts and profiles were preserved.');
        } catch (error: any) {
          console.warn('[ApplyEase Cloud] Reset did not fully complete:', error?.message || 'request failed');
          toast('warning', 'Cloud reset failed', 'Local data was reset, but some cloud records could not be changed.');
        }
      })();
    }
  }
};

/**
 * Store actions, bound once at module load.
 * Components receive stable references, so effects that depend on an action
 * (e.g. the boot-time cloud sync) cannot re-fire on every render.
 */
const boundActions = {
  login: ApplyEaseStore.login.bind(ApplyEaseStore),
  logout: ApplyEaseStore.logout.bind(ApplyEaseStore),
  authenticate: ApplyEaseStore.authenticate.bind(ApplyEaseStore),
  initCloudSync: ApplyEaseStore.initCloudSync.bind(ApplyEaseStore),
  connectCloud: ApplyEaseStore.connectCloud.bind(ApplyEaseStore),
  disconnectCloud: ApplyEaseStore.disconnectCloud.bind(ApplyEaseStore),
  resyncCloud: ApplyEaseStore.resyncCloud.bind(ApplyEaseStore),
  pushLocalToCloud: ApplyEaseStore.pushLocalToCloud.bind(ApplyEaseStore),
  setCurrentUser: ApplyEaseStore.setCurrentUser.bind(ApplyEaseStore),
  createApplication: ApplyEaseStore.createApplication.bind(ApplyEaseStore),
  reviewDocument: ApplyEaseStore.reviewDocument.bind(ApplyEaseStore),
  processStageDecision: ApplyEaseStore.processStageDecision.bind(ApplyEaseStore),
  resubmitCorrection: ApplyEaseStore.resubmitCorrection.bind(ApplyEaseStore),
  saveFormTemplateDraft: ApplyEaseStore.saveFormTemplateDraft.bind(ApplyEaseStore),
  publishFormTemplate: ApplyEaseStore.publishFormTemplate.bind(ApplyEaseStore),
  saveDocumentTemplate: ApplyEaseStore.saveDocumentTemplate.bind(ApplyEaseStore),
  saveWorkflowDefinition: ApplyEaseStore.saveWorkflowDefinition.bind(ApplyEaseStore),
  createApplicationType: ApplyEaseStore.createApplicationType.bind(ApplyEaseStore),
  deleteApplicationType: ApplyEaseStore.deleteApplicationType.bind(ApplyEaseStore),
  addSignatureAsset: ApplyEaseStore.addSignatureAsset.bind(ApplyEaseStore),
  updateSignatureAsset: ApplyEaseStore.updateSignatureAsset.bind(ApplyEaseStore),
  deleteSignatureAsset: ApplyEaseStore.deleteSignatureAsset.bind(ApplyEaseStore),
  addStampAsset: ApplyEaseStore.addStampAsset.bind(ApplyEaseStore),
  updateStampAsset: ApplyEaseStore.updateStampAsset.bind(ApplyEaseStore),
  deleteStampAsset: ApplyEaseStore.deleteStampAsset.bind(ApplyEaseStore),
  toggleAssetActive: ApplyEaseStore.toggleAssetActive.bind(ApplyEaseStore),
  triggerSLACheck: ApplyEaseStore.triggerSLACheck.bind(ApplyEaseStore),
  markNotificationAsRead: ApplyEaseStore.markNotificationAsRead.bind(ApplyEaseStore),
  markAllNotificationsAsRead: ApplyEaseStore.markAllNotificationsAsRead.bind(ApplyEaseStore),
  addNotification: ApplyEaseStore.addNotification.bind(ApplyEaseStore),
  addAuditLog: ApplyEaseStore.addAuditLog.bind(ApplyEaseStore),
  addUser: ApplyEaseStore.addUser.bind(ApplyEaseStore),
  deleteUser: ApplyEaseStore.deleteUser.bind(ApplyEaseStore),
  updateUser: ApplyEaseStore.updateUser.bind(ApplyEaseStore),
  resetToDefaults: ApplyEaseStore.resetToDefaults.bind(ApplyEaseStore)
};

/**
 * React Hook to subscribe to ApplyEase store updates
 */
export function useApplyEaseStore() {
  const [, setTick] = useState(0);

  useEffect(() => {
    const handler = () => setTick(t => t + 1);
    listeners.add(handler);
    return () => {
      listeners.delete(handler);
    };
  }, []);

  return { ...state, ...boundActions };
}

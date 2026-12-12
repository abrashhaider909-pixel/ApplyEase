/**
 * ApplyEase Access Rules
 * ---------------------------------------------------------------------------
 * The workflow model has three kinds of authority:
 *
 *   Administrator   provisions services, accounts and assets; never signs.
 *   Head of Department (or officer-in-charge of a department) applies the
 *   electronic signature and official seal for their own department only.
 *   Faculty/other staff review and forward, but do not sign, and lose access to
 *   finished student records.
 *
 * These helpers are the single source of truth for those rules; both the UI and
 * the store call them, so the rules cannot drift apart.
 */

import { Application, SignatureAsset, StampAsset, UserProfile } from '../types';

/** Titles that carry signing authority for their department. */
const SIGNING_TITLES = /head of department|department head|(?:chief\s+)?(?:hostel\s+)?warden|university registrar|^registrar$|senior accounts officer|dean of|director of/i;

export function sameText(a?: string, b?: string): boolean {
  return (a || '').replace(/\s+/g, ' ').trim().toLowerCase() === (b || '').replace(/\s+/g, ' ').trim().toLowerCase();
}

/** Does this designation carry signature/seal authority? */
export function isSigningTitle(title?: string): boolean {
  return SIGNING_TITLES.test(title || '');
}

/** True when the account may apply a signature or seal for its department. */
export function isSigningOfficer(user?: UserProfile | null): boolean {
  if (!user || user.role !== 'staff') return false;
  return isSigningTitle(user.designation);
}

/**
 * Completed/rejected records are held by the registrar (admin) and by the head
 * of the student's own department. Everyone else loses access once the file is
 * closed, even if they handled a stage earlier.
 */
export function canReviewRecord(user: UserProfile | null | undefined, application: Application): boolean {
  if (!user) return false;
  if (user.role === 'admin') return true;
  if (!isSigningOfficer(user)) return false;

  const studentDepartment = application.studentSnapshot?.department;
  if (studentDepartment && sameText(studentDepartment, user.department)) return true;

  // A record signed by this officer's department stays visible to that office.
  return application.stageInstances.some(
    stage => stage.signatureApplied && sameText(stage.assignedDepartment, user.department)
  );
}

/** Signature/seal authority is strictly departmental and never the admin. */
export function canApplySignature(user: UserProfile | null | undefined, department: string): boolean {
  if (!user || !department) return false;
  if (user.role === 'admin') return false;
  return isSigningOfficer(user) && sameText(user.department, department);
}

/**
 * Authority for one concrete workflow stage.
 *
 * A department head / warden may always sign their own department's stage.
 * Additionally, any staff officer explicitly assigned to the stage by the
 * administrator (`assignedStaffId === user.id`) may act on and sign it.
 */
export function canSignStage(
  user: UserProfile | null | undefined,
  stage: { assignedDepartment?: string; assignedStaffId?: string; assignedStaffName?: string } | null | undefined
): boolean {
  if (!user || !stage) return false;
  if (user.role === 'admin') return false;
  if (canApplySignature(user, stage.assignedDepartment || '')) return true;
  if (user.role !== 'staff') return false;
  if (stage.assignedStaffId && stage.assignedStaffId === user.id) return true;
  return Boolean(stage.assignedStaffName && sameText(stage.assignedStaffName, user.name));
}

/**
 * Signature assets usable by this officer: active, matching their name, and
 * scoped to their department or the explicitly assigned stage department.
 */
export function availableSignatures(
  user: UserProfile | null | undefined,
  assets: SignatureAsset[],
  stage?: { assignedDepartment?: string; assignedStaffId?: string; assignedStaffName?: string } | null
): SignatureAsset[] {
  if (!user || user.role !== 'staff') return [];
  const allowed = stage ? canSignStage(user, stage) : canApplySignature(user, user.department);
  if (!allowed) return [];
  return assets.filter(
    asset =>
      asset.active &&
      sameText(asset.ownerName, user.name) &&
      (sameText(asset.department, user.department) ||
        (Boolean(stage?.assignedDepartment) && sameText(asset.department, stage?.assignedDepartment)))
  );
}

/** Department seals usable by this officer. */
export function availableStamps(
  user: UserProfile | null | undefined,
  stamps: StampAsset[],
  stage?: { assignedDepartment?: string; assignedStaffId?: string; assignedStaffName?: string } | null
): StampAsset[] {
  if (!user || user.role !== 'staff') return [];
  const allowed = stage ? canSignStage(user, stage) : canApplySignature(user, user.department);
  if (!allowed) return [];
  return stamps.filter(
    stamp =>
      stamp.active &&
      (sameText(stamp.department, user.department) ||
        (Boolean(stage?.assignedDepartment) && sameText(stamp.department, stage?.assignedDepartment)))
  );
}

/** Who may act on a live stage: the assignee, or their department's officers. */
export function canWorkStage(user: UserProfile | null | undefined, application: Application): boolean {
  if (!user) return false;
  if (user.role === 'admin') return true;
  const stage = application.stageInstances[application.currentStageIndex];
  if (!stage) return false;
  if (stage.assignedStaffId && stage.assignedStaffId === user.id) return true;
  if (user.role === 'staff' && stage.assignedStaffName && sameText(stage.assignedStaffName, user.name)) return true;
  return sameText(stage.assignedDepartment, user.department);
}

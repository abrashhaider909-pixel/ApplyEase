import React, { useEffect, useMemo, useState } from 'react';
import { useApplyEaseStore } from '../../lib/store';
import { toast } from '../../lib/toast';
import { isSigningTitle, sameText } from '../../lib/access';
import { INITIAL_USERS } from '../../lib/constants';
import { ConfirmDialog } from '../common/ConfirmDialog';
import {
  ApplicationType,
  WorkflowDefinition,
  WorkflowStageDefinition,
  FormTemplate,
  OfficialDocumentTemplate
} from '../../types';
import {
  Plus,
  ArrowUp,
  ArrowDown,
  Trash2,
  Save,
  Layers,
  Users,
  PenTool,
  Stamp,
  Clock,
  ChevronRight,
  FileText,
  X,
  Building2,
  GitBranch
} from 'lucide-react';

interface ServiceWorkflowDesignerProps {
  onNavigateTab: (tab: string) => void;
}

const CATEGORIES = [
  { value: 'academic', label: 'Academic' },
  { value: 'hostel', label: 'Hostel & Residential' },
  { value: 'administrative', label: 'Administrative & Records' },
  { value: 'financial', label: 'Finance & Accounts' }
] as const;

function makeStage(overrides: Partial<WorkflowStageDefinition> = {}): WorkflowStageDefinition {
  return {
    id: `stage-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    order: 0,
    name: 'New Review Stage',
    assignedDepartment: '',
    assignedRole: 'Faculty Advisor',
    assignedStaffId: undefined,
    allowedActions: ['verify', 'approve', 'reject', 'request_correction'],
    requiresSignature: false,
    requiresStamp: false,
    slaHours: 24,
    escalationPolicy: { warning1Hours: 12, warning2Hours: 24, warning3Hours: 36, escalateToAdmin: true },
    ...overrides
  };
}

/**
 * Administrator workspace for the two structural levers of the platform:
 * creating a service, and defining the route an application takes through
 * departments — who reviews it, who signs it, and how long each stage may take.
 */
export const ServiceWorkflowDesigner: React.FC<ServiceWorkflowDesignerProps> = ({ onNavigateTab }) => {
  const { applicationTypes, applications, users, saveWorkflowDefinition, createApplicationType, deleteApplicationType } = useApplyEaseStore();

  const [selectedTypeId, setSelectedTypeId] = useState<string>(applicationTypes[0]?.id || '');
  const selectedType = applicationTypes.find(t => t.id === selectedTypeId) || applicationTypes[0];
  const [stages, setStages] = useState<WorkflowStageDefinition[]>(
    () => JSON.parse(JSON.stringify(selectedType?.workflowDefinition.stages || []))
  );
  const [dirty, setDirty] = useState(false);
  const [showCreate, setShowCreate] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ApplicationType | null>(null);
  const [pendingSwitchTypeId, setPendingSwitchTypeId] = useState<string | null>(null);

  useEffect(() => {
    if (applicationTypes.length === 0) {
      setSelectedTypeId('');
      setStages([]);
      setDirty(false);
      return;
    }
    const target = applicationTypes.find((t) => t.id === selectedTypeId);
    if (!target) {
      const first = applicationTypes[0];
      setSelectedTypeId(first.id);
      setStages(JSON.parse(JSON.stringify(first.workflowDefinition.stages || [])));
      setDirty(false);
    } else if (!dirty) {
      setStages(JSON.parse(JSON.stringify(target.workflowDefinition.stages || [])));
    }
  }, [applicationTypes, selectedTypeId, dirty]);

  // New service form
  const [draft, setDraft] = useState({
    title: '',
    key: '',
    category: 'academic' as ApplicationType['category'],
    description: '',
    durationDays: 5,
    firstDepartment: 'Computer Science & Engineering',
    firstRole: 'Faculty Advisor'
  });
  const [createError, setCreateError] = useState<string | null>(null);

  const departments = useMemo(() => {
    const set = new Set<string>();
    users.forEach(u => u.department && set.add(u.department));
    applicationTypes.forEach(t =>
      t.workflowDefinition.stages.forEach(s => s.assignedDepartment && set.add(s.assignedDepartment))
    );
    return [...set].sort();
  }, [users, applicationTypes]);

  const staff = users.filter(u => u.role === 'staff');

  const applyTypeSelection = (typeId: string) => {
    setSelectedTypeId(typeId);
    const target = applicationTypes.find(t => t.id === typeId);
    setStages(JSON.parse(JSON.stringify(target?.workflowDefinition.stages || [])));
    setDirty(false);
  };

  const selectType = (typeId: string) => {
    if (typeId === selectedTypeId) return;
    if (dirty) {
      setPendingSwitchTypeId(typeId);
      return;
    }
    applyTypeSelection(typeId);
  };

  const updateStage = (index: number, patch: Partial<WorkflowStageDefinition>) => {
    setStages(prev => prev.map((stage, i) => (i === index ? { ...stage, ...patch } : stage)));
    setDirty(true);
  };

  const moveStage = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= stages.length) return;
    setStages(prev => {
      const copy = [...prev];
      [copy[index], copy[target]] = [copy[target], copy[index]];
      return copy;
    });
    setDirty(true);
  };

  const removeStage = (index: number) => {
    setStages(prev => prev.filter((_, i) => i !== index));
    setDirty(true);
  };

  const addStage = () => {
    setStages(prev => [...prev, makeStage({ order: prev.length, assignedDepartment: departments[0] || '' })]);
    setDirty(true);
  };

  const saveWorkflow = () => {
    if (!selectedType) return;
    const invalid = stages.find(stage => !stage.name.trim() || !stage.assignedDepartment.trim());
    if (invalid) {
      toast('error', 'Incomplete stage', 'Every stage needs a name and a department.');
      return;
    }
    if (stages.length === 0) {
      toast('error', 'No stages', 'A workflow needs at least one stage.');
      return;
    }
    const workflow: WorkflowDefinition = {
      ...selectedType.workflowDefinition,
      stages: stages.map((stage, index) => ({ ...stage, order: index }))
    };
    saveWorkflowDefinition(selectedType.id, workflow);
    setDirty(false);
    toast('success', 'Workflow published', `Version ${selectedType.workflowDefinition.version + 1} is live for new and open applications.`);
  };

  const submitNewService = () => {
    setCreateError(null);
    const title = draft.title.trim();
    const key = (draft.key.trim() || title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '')).toLowerCase();

    if (!title) return setCreateError('Give the service a title.');
    if (!key) return setCreateError('A service key is required.');
    if (applicationTypes.some(t => t.key === key)) return setCreateError('That service key is already in use.');

    const id = `app-type-${Date.now().toString(36)}`;
    const stage = makeStage({
      name: `${draft.firstDepartment.split('&')[0].trim()} Review`,
      assignedDepartment: draft.firstDepartment,
      assignedRole: draft.firstRole,
      order: 0
    });

    const formConfig: FormTemplate = {
      version: 1,
      title,
      description: draft.description || `${title} request`,
      instructions: 'Complete every required field and attach the requested documents.',
      fields: [],
      requiredDocuments: [],
      declarations: ['I confirm that the information provided is accurate and complete.'],
      feeRules: { required: false, amount: 0 }
    };

    const documentTemplate: OfficialDocumentTemplate = {
      id: `doc-${id}`,
      version: 1,
      title: `${title.toUpperCase()} — OFFICIAL ORDER`,
      subtitle: 'MCS',
      orientation: 'portrait',
      headerNotice: 'MCS · OFFICE OF THE REGISTRAR',
      bodyParagraphs: [
        `This is to certify that {{student_name}} ({{registration_number}}) has been granted the ${title.toLowerCase()} recorded under reference {{application_ref}}.`,
        'This order is issued electronically and may be verified against the university registry using the code printed below.'
      ],
      signatureSlots: [],
      stampSlots: [],
      footerNotice: 'Issued by the Office of the Registrar · MCS',
      includeVerificationQR: true
    };

    const newType: ApplicationType = {
      id,
      key,
      title,
      description: draft.description || `${title} request`,
      category: draft.category,
      icon: 'FileText',
      estimatedDurationDays: Number(draft.durationDays) || 5,
      active: true,
      publishedVersion: 1,
      formConfig,
      documentTemplate,
      workflowDefinition: { id: `wf-${id}`, version: 1, stages: [stage] }
    };

    createApplicationType(newType);
    setSelectedTypeId(id);
    setStages([stage]);
    setDirty(false);
    setShowCreate(false);
    setDraft({
      title: '',
      key: '',
      category: 'academic',
      description: '',
      durationDays: 5,
      firstDepartment: departments[0] || 'Computer Science & Engineering',
      firstRole: 'Faculty Advisor'
    });
    toast('success', 'Service created', 'Now add form fields, then finish the workflow.');
  };

  const confirmDeleteService = () => {
    if (!deleteTarget) return;
    const deletedId = deleteTarget.id;
    const deletedTitle = deleteTarget.title;
    const remaining = applicationTypes.filter(t => t.id !== deletedId);

    deleteApplicationType(deletedId);

    if (selectedType?.id === deletedId) {
      const next = remaining[0];
      setSelectedTypeId(next?.id || '');
      setStages(next ? JSON.parse(JSON.stringify(next.workflowDefinition.stages)) : []);
      setDirty(false);
    }

    setDeleteTarget(null);
    toast('success', 'Service deleted', `"${deletedTitle}" and its workflow have been removed.`);
  };

  const activeAppsForDeleteTarget = deleteTarget
    ? applications.filter(
        a =>
          a.applicationTypeId === deleteTarget.id &&
          !['completed', 'rejected', 'cancelled'].includes(a.status)
      ).length
    : 0;

  return (
    <div className="space-y-4 sm:space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs font-medium text-slate-500 mb-1">
            <span>Administration</span>
            <span aria-hidden="true">·</span>
            <span>Services</span>
          </div>
          <h1 className="text-lg sm:text-2xl font-bold text-slate-900 tracking-tight">Services & Workflows</h1>
          <p className="text-xs text-slate-500 mt-1">
            Create a service, then define every stage it passes through: the department, the officer,
            the deadline, and whether it carries a signature and seal.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => onNavigateTab('admin-form-builder')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg"
          >
            <FileText className="w-3.5 h-3.5" />
            <span>Form fields</span>
          </button>
          <button
            onClick={() => setShowCreate(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-[#dc2626] hover:bg-[#b91c1c] rounded-lg shadow-xs"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New service</span>
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-6 items-start">
        {/* Service list */}
        <aside className="lg:col-span-4 bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between">
            <h2 className="text-xs font-bold uppercase tracking-wider text-slate-500">Services</h2>
            <span className="text-[11px] font-mono text-slate-400">{applicationTypes.length}</span>
          </div>
          <div className="divide-y divide-slate-100 max-h-[65vh] overflow-y-auto">
            {applicationTypes.map(type => {
              const active = type.id === selectedType?.id;
              return (
                <div
                  key={type.id}
                  onClick={() => selectType(type.id)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={e => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      selectType(type.id);
                    }
                  }}
                  className={`group w-full text-left px-4 py-3 transition-colors cursor-pointer ${
                    active ? 'bg-slate-50' : 'hover:bg-slate-50/70'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className={`text-xs font-semibold ${active ? 'text-[#b91c1c]' : 'text-slate-800'}`}>
                      {type.title}
                    </span>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={e => {
                          e.stopPropagation();
                          setDeleteTarget(type);
                        }}
                        className="p-1 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded opacity-70 group-hover:opacity-100 transition-opacity"
                        title={`Delete ${type.title}`}
                        aria-label={`Delete ${type.title}`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                      <ChevronRight className={`w-3.5 h-3.5 shrink-0 ${active ? 'text-[#dc2626]' : 'text-slate-300'}`} />
                    </div>
                  </div>
                  <div className="flex items-center gap-2 mt-1 text-[10px] text-slate-500">
                    <span className="inline-flex items-center gap-1">
                      <GitBranch className="w-3 h-3" />
                      {type.workflowDefinition.stages.length} stages
                    </span>
                    <span>·</span>
                    <span className="capitalize">{type.category}</span>
                    {type.hasUnpublishedDraft && (
                      <span className="text-amber-700 bg-amber-50 border border-amber-200 rounded px-1">draft</span>
                    )}
                  </div>
                </div>
              );
            })}
            {applicationTypes.length === 0 && (
              <div className="px-4 py-8 text-center text-xs text-slate-500">
                No services configured yet.
              </div>
            )}
          </div>
        </aside>

        {/* Workflow editor */}
        <section className="lg:col-span-8 space-y-4">
          {!selectedType ? (
            <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center text-sm text-slate-500">
              Create a service to define its workflow.
            </div>
          ) : (
            <>
              <div className="bg-white rounded-2xl border border-slate-200 shadow-xs p-4 sm:p-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-bold text-slate-900">{selectedType.title}</h2>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      Workflow version {selectedType.workflowDefinition.version} · {stages.length} stage
                      {stages.length === 1 ? '' : 's'} · updates new and open applications
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      onClick={() => setDeleteTarget(selectedType)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-rose-700 bg-rose-50 border border-rose-200 hover:bg-rose-100 rounded-lg"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Delete service
                    </button>
                    <button
                      onClick={addStage}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-[#b91c1c] bg-slate-50 border border-slate-300 hover:bg-slate-100 rounded-lg"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Add stage
                    </button>
                    <button
                      onClick={saveWorkflow}
                      disabled={!dirty}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-[#b91c1c] hover:bg-[#991b1b] disabled:bg-slate-300 rounded-lg"
                    >
                      <Save className="w-3.5 h-3.5" />
                      Publish workflow
                    </button>
                  </div>
                </div>
              </div>

              {stages.some(stage => stage.requiresSignature || stage.requiresStamp) && (
                <div className="bg-amber-50 border border-amber-200 text-[11px] text-amber-900 rounded-xl px-4 py-2.5 leading-relaxed">
                  <strong>Signature &amp; seal required on:</strong>{' '}
                  {stages
                    .filter(stage => stage.requiresSignature || stage.requiresStamp)
                    .map(stage => `${stage.name} (${stage.assignedDepartment || 'no department'})`)
                    .join(' · ')}
                </div>
              )}

              <div className="space-y-3">
                {stages.map((stage, index) => {
                  const deptStaff = staff.filter(u => sameText(u.department, stage.assignedDepartment));
                  const otherStaff = staff.filter(u => !sameText(u.department, stage.assignedDepartment));
                  const directOfficer = stage.assignedStaffId ? staff.find(u => u.id === stage.assignedStaffId) : undefined;
                  const seededOfficer = !directOfficer && stage.assignedStaffId
                    ? INITIAL_USERS.find(u => u.id === stage.assignedStaffId && u.role === 'staff')
                    : undefined;
                  const assignedOfficer = directOfficer ?? (seededOfficer
                    ? staff.find(u => u.email.toLowerCase() === seededOfficer.email.toLowerCase() || sameText(u.name, seededOfficer.name))
                    : undefined);
                  const effectiveStaffId = assignedOfficer?.id ?? stage.assignedStaffId ?? '';
                  const hasSigningOfficer =
                    Boolean(assignedOfficer && assignedOfficer.active !== false) ||
                    deptStaff.some(person => isSigningTitle(person.designation));
                  const signingStage = stage.requiresSignature || stage.requiresStamp;
                  return (
                    <div key={stage.id} className="bg-white rounded-2xl border border-slate-200 shadow-xs p-4">
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-center gap-2">
                          <span className="w-6 h-6 rounded-full bg-[#b91c1c] text-white text-[11px] font-bold flex items-center justify-center shrink-0">
                            {index + 1}
                          </span>
                          <span className="text-[10px] uppercase tracking-wide text-slate-400 font-semibold">
                            {signingStage ? 'Signature & seal stage' : 'Review stage'}
                          </span>
                        </div>
                        <div className="flex items-center gap-1">
                          <button
                            onClick={() => moveStage(index, -1)}
                            disabled={index === 0}
                            className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded disabled:opacity-30"
                            aria-label="Move stage up"
                          >
                            <ArrowUp className="w-3.5 h-3.5" />
                          </button>
                          <button
                            onClick={() => moveStage(index, 1)}
                            disabled={index === stages.length - 1}
                            className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded disabled:opacity-30"
                            aria-label="Move stage down"
                          >
                            <ArrowDown className="w-3.5 h-3.5" />
                          </button>
                          <button
                            onClick={() => removeStage(index)}
                            className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded"
                            aria-label="Remove stage"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-3">
                        <label className="space-y-1">
                          <span className="text-[11px] font-semibold text-slate-600">Stage name</span>
                          <input
                            value={stage.name}
                            onChange={e => updateStage(index, { name: e.target.value })}
                            className="w-full px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-1 focus:ring-[#b91c1c] focus:bg-white"
                          />
                        </label>

                        <label className="space-y-1">
                          <span className="text-[11px] font-semibold text-slate-600">Department</span>
                          <input
                            list="applyease-departments"
                            value={stage.assignedDepartment}
                            onChange={e => {
                              const nextDept = e.target.value;
                              const currentAssignee = staff.find(u => u.id === stage.assignedStaffId);
                              const keepAssignee = currentAssignee && sameText(currentAssignee.department, nextDept);
                              updateStage(index, {
                                assignedDepartment: nextDept,
                                assignedStaffId: keepAssignee ? stage.assignedStaffId : undefined
                              });
                            }}
                            className="w-full px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-1 focus:ring-[#b91c1c] focus:bg-white"
                          />
                        </label>

                        <label className="space-y-1">
                          <span className="text-[11px] font-semibold text-slate-600">Role expected to act</span>
                          <input
                            value={stage.assignedRole}
                            onChange={e => updateStage(index, { assignedRole: e.target.value })}
                            className="w-full px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-1 focus:ring-[#b91c1c] focus:bg-white"
                          />
                        </label>

                        <label className="space-y-1">
                          <span className="text-[11px] font-semibold text-slate-600 flex items-center gap-1">
                            <Users className="w-3 h-3" /> Assign faculty
                          </span>
                          <select
                            value={effectiveStaffId}
                            onChange={e => updateStage(index, { assignedStaffId: e.target.value || undefined })}
                            className="w-full px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-1 focus:ring-[#b91c1c] focus:bg-white"
                          >
                            <option value="">
                              {deptStaff.length > 0
                                ? `Unassigned — any of the ${deptStaff.length} officers below`
                                : 'Unassigned — any officer in the department'}
                            </option>

                            {deptStaff.length > 0 && (
                              <optgroup label={`${stage.assignedDepartment} (${deptStaff.length})`}>
                                {deptStaff.map(person => (
                                  <option key={person.id} value={person.id}>
                                    {person.name} — {person.designation || person.role}
                                  </option>
                                ))}
                              </optgroup>
                            )}

                            {otherStaff.length > 0 && (
                              <optgroup
                                label={
                                  deptStaff.length > 0
                                    ? 'Other departments'
                                    : 'No staff in this department — assign from another'
                                }
                              >
                                {otherStaff.map(person => (
                                  <option key={person.id} value={person.id}>
                                    {person.name} — {person.department}
                                  </option>
                                ))}
                              </optgroup>
                            )}
                          </select>
                          <span className="block text-[10px] text-slate-500">
                            {deptStaff.length > 0
                              ? `${deptStaff.length} staff in ${stage.assignedDepartment}: ${deptStaff.map(p => p.name).join(', ')}`
                              : stage.assignedDepartment
                                ? `No staff registered in ${stage.assignedDepartment} — provision one in Users, or assign from another department.`
                                : 'Choose a department to see its staff.'}
                          </span>
                        </label>

                        <label className="space-y-1">
                          <span className="text-[11px] font-semibold text-slate-600 flex items-center gap-1">
                            <Clock className="w-3 h-3" /> SLA (business hours)
                          </span>
                          <input
                            type="number"
                            min={1}
                            value={stage.slaHours}
                            onChange={e => updateStage(index, { slaHours: Math.max(1, Number(e.target.value) || 1) })}
                            className="w-full px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-1 focus:ring-[#b91c1c] focus:bg-white"
                          />
                        </label>

                        <div className="space-y-2 sm:pt-5">
                          <label className="flex items-center gap-2 text-[11px] font-semibold text-slate-700">
                            <input
                              type="checkbox"
                              checked={stage.requiresSignature}
                              onChange={e => updateStage(index, { requiresSignature: e.target.checked })}
                              className="w-3.5 h-3.5 rounded border-slate-300 text-[#b91c1c]"
                            />
                            <PenTool className="w-3 h-3" /> Requires HOD signature
                          </label>
                          <label className="flex items-center gap-2 text-[11px] font-semibold text-slate-700">
                            <input
                              type="checkbox"
                              checked={stage.requiresStamp}
                              onChange={e => updateStage(index, { requiresStamp: e.target.checked })}
                              className="w-3.5 h-3.5 rounded border-slate-300 text-[#b91c1c]"
                            />
                            <Stamp className="w-3 h-3" /> Requires department seal
                          </label>
                        </div>
                      </div>

                      {signingStage && (
                        hasSigningOfficer ? (
                          <p className="mt-3 text-[10px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5">
                            {assignedOfficer
                              ? `Applied by ${assignedOfficer.name} (or the head of ${stage.assignedDepartment || 'this department'}).`
                              : `Applied only by the head of ${stage.assignedDepartment || 'this department'}. The administrator and other faculty cannot sign on that department's behalf.`}
                          </p>
                        ) : (
                          <p className="mt-3 text-[10px] text-rose-800 bg-rose-50 border border-rose-200 rounded-lg px-2.5 py-1.5">
                            No signing officer is registered in {stage.assignedDepartment || 'this department'} —
                            assign a faculty officer above, add a Head of Department in <strong>Users</strong>,
                            or turn off the signature/seal requirement here.
                          </p>
                        )
                      )}
                    </div>
                  );
                })}

                {stages.length === 0 && (
                  <div className="bg-white rounded-2xl border border-dashed border-slate-300 p-10 text-center">
                    <Layers className="w-7 h-7 text-slate-300 mx-auto" />
                    <p className="text-sm font-semibold text-slate-700 mt-2">No stages yet</p>
                    <p className="text-xs text-slate-500 mt-1">Add the first review stage to build the route.</p>
                  </div>
                )}
              </div>
            </>
          )}
        </section>
      </div>

      <datalist id="applyease-departments">
        {departments.map(dept => (
          <option key={dept} value={dept} />
        ))}
      </datalist>

      {/* New service modal */}
      {showCreate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4" role="dialog" aria-modal="true">
          <div className="absolute inset-0 bg-slate-900/50 backdrop-blur-sm animate-[overlay-in_120ms_ease-out]" onClick={() => setShowCreate(false)} />
          <div className="relative w-full max-w-lg bg-white rounded-2xl shadow-2xl border border-slate-200 animate-[palette-in_140ms_ease-out] max-h-[90dvh] flex flex-col">
            <div className="flex items-center justify-between px-4 sm:px-5 py-3.5 border-b border-slate-200 shrink-0">
              <h2 className="text-sm font-bold text-slate-900">Create a new service</h2>
              <button onClick={() => setShowCreate(false)} className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 sm:p-5 space-y-3 overflow-y-auto flex-1 min-h-0">
              <label className="block space-y-1">
                <span className="text-[11px] font-semibold text-slate-600">Service title</span>
                <input
                  value={draft.title}
                  onChange={e => setDraft(d => ({ ...d, title: e.target.value }))}
                  placeholder="e.g. Transcript Request"
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-1 focus:ring-[#b91c1c] focus:bg-white"
                />
              </label>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="text-[11px] font-semibold text-slate-600">Key (URL-safe)</span>
                  <input
                    value={draft.key}
                    onChange={e => setDraft(d => ({ ...d, key: e.target.value }))}
                    placeholder="transcript-request"
                    className="w-full px-3 py-2 text-xs font-mono bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-1 focus:ring-[#b91c1c] focus:bg-white"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-[11px] font-semibold text-slate-600">Category</span>
                  <select
                    value={draft.category}
                    onChange={e => setDraft(d => ({ ...d, category: e.target.value as ApplicationType['category'] }))}
                    className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-1 focus:ring-[#b91c1c] focus:bg-white"
                  >
                    {CATEGORIES.map(c => (
                      <option key={c.value} value={c.value}>{c.label}</option>
                    ))}
                  </select>
                </label>
              </div>

              <label className="block space-y-1">
                <span className="text-[11px] font-semibold text-slate-600">Description</span>
                <textarea
                  rows={2}
                  value={draft.description}
                  onChange={e => setDraft(d => ({ ...d, description: e.target.value }))}
                  placeholder="What the student is requesting"
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-1 focus:ring-[#b91c1c] focus:bg-white"
                />
              </label>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <label className="block space-y-1 sm:col-span-1">
                  <span className="text-[11px] font-semibold text-slate-600">Days</span>
                  <input
                    type="number"
                    min={1}
                    value={draft.durationDays}
                    onChange={e => setDraft(d => ({ ...d, durationDays: Number(e.target.value) || 1 }))}
                    className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-1 focus:ring-[#b91c1c] focus:bg-white"
                  />
                </label>
                <label className="block space-y-1 sm:col-span-2">
                  <span className="text-[11px] font-semibold text-slate-600">First department</span>
                  <input
                    list="applyease-departments"
                    value={draft.firstDepartment}
                    onChange={e => setDraft(d => ({ ...d, firstDepartment: e.target.value }))}
                    className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-1 focus:ring-[#b91c1c] focus:bg-white"
                  />
                </label>
              </div>

              {createError && (
                <p className="text-[11px] text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">{createError}</p>
              )}
            </div>

            <div className="px-5 py-3 bg-slate-50 border-t border-slate-100 rounded-b-2xl flex items-center justify-end gap-2">
              <button
                onClick={() => setShowCreate(false)}
                className="px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg"
              >
                Cancel
              </button>
              <button
                onClick={submitNewService}
                className="px-3.5 py-2 text-xs font-bold text-white bg-[#b91c1c] hover:bg-[#991b1b] rounded-lg"
              >
                Create service
              </button>
            </div>
          </div>
        </div>
      )}
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title={`Delete "${deleteTarget?.title || ''}"?`}
        description={
          activeAppsForDeleteTarget > 0
            ? `This removes the service and its workflow from the catalog. ${activeAppsForDeleteTarget} in-progress application(s) will continue using their existing stage snapshot.`
            : 'This permanently removes the service, its form configuration, and its workflow from the catalog.'
        }
        confirmLabel="Delete service"
        tone="danger"
        onConfirm={confirmDeleteService}
        onCancel={() => setDeleteTarget(null)}
      />

      <ConfirmDialog
        open={Boolean(pendingSwitchTypeId)}
        title="Discard unsaved workflow changes?"
        description="You have unpublished edits on the current service workflow. Switching to another service will discard those unsaved changes."
        confirmLabel="Discard & Switch"
        tone="danger"
        onConfirm={() => {
          if (pendingSwitchTypeId) {
            applyTypeSelection(pendingSwitchTypeId);
          }
          setPendingSwitchTypeId(null);
        }}
        onCancel={() => setPendingSwitchTypeId(null)}
      />
    </div>
  );
};

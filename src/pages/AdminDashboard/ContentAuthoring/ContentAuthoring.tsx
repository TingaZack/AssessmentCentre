// src/pages/AdminDashboard/ContentAuthoring/ContentAuthoring.tsx

import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
    collection, query, where, onSnapshot,
    doc, setDoc, serverTimestamp,
    updateDoc, writeBatch
} from 'firebase/firestore';
import { db } from '../../../lib/firebase';
import { useStore } from '../../../store/useStore';
import { useToast } from '../../../components/common/Toast/Toast';
import { createPortal } from 'react-dom';
import {
    Video, FileText, Code,
    PlayCircle, Bot, Sparkles,
    Bug, Search, BookOpen, Clock, Layers, Zap, GraduationCap,
    ChevronDown, FolderOpen, Bookmark, Briefcase, Award, Building2, FolderPlus, BarChart3, Trash2, X,
    Calendar, Package, Share2, Copy, Users, Lock, Globe, Eye, UserPlus, AlertCircle, History, User as UserIcon
} from 'lucide-react';
import type { LearningUnit, ContentContainer, CohortRun, AccreditationConfig, TimeBoundConfig, AccreditationBody } from '../../../types/content.types';
import type { ProgrammeTemplate } from '../../../types';
import { ContentBuilderModal } from './ContentBuilderModal';
import { LaunchCohortModal } from './LaunchCohortModal';
import { CohortRunsDrawer } from './CohortRunsDrawer';
import { saveLearningUnit, deleteLearningUnit } from '../../../services/contentService';

import '../../../components/admin/ProgrammeFormModal/ProgrammeFormModal.css';
import './ContentAuthoring.css';
import { StatusModal, type StatusType } from '../../../components/common/StatusModal/StatusModal';
import { CourseIllustrationGraphic } from '../../LearnerPortal/LearnerContentHub/types';
import { CurriculumAnalyticsDashboard } from './LessonAnalyticsModal';
import type { FacilitatorInfo } from '../../../components/common/CourseMetadataSettingsPanel/CourseMetadataSettingsPanel';

/* ============================================================
   TYPES (exported — other modules import these)
   ============================================================ */

export interface ExtendedLearningUnit extends LearningUnit {
    containerName?: string;
    referenceId?: string;
    linkedAssessmentId?: string | null;
    assessmentId?: string | null;
    formalAssessmentId?: string | null;
    unlinkedPolicy?: 'soft_gate' | 'hard_gate';
    _isDraft?: boolean;
    _expanded?: boolean;
    _isSaving?: boolean;
}

export type CollaboratorRole = 'co_author' | 'editor' | 'viewer';

export interface PackageCollaborator {
    uid: string;
    fullName: string;
    email?: string;
    role: CollaboratorRole;
    status?: 'active' | 'pending_approval' | 'pending_acceptance';
    addedAt: string;
    approvedAt?: string;
    acceptedAt?: string;
}

export interface EnrichedContentContainer extends Omit<ContentContainer, 'accreditationBody'> {
    createdBy?: string;
    createdByName?: string;
    visibility?: 'private' | 'shared' | 'org';
    collaboratorIds?: string[];
    collaborators?: Record<string, PackageCollaborator>;
    currentVersion?: string;
    versionNumber?: number;
    lastVersionNote?: string;
    defaultAccreditation?: AccreditationConfig;
    accreditationBody?: AccreditationBody | string;
    courseworkHours?: number;
    contentHours?: number;
    estimatedTotalHours?: number;
    defaultTimeBoundConfig?: TimeBoundConfig;
    timeBoundConfig?: TimeBoundConfig;
    illustrationType?: string;
    themeColor?: string;
    description?: string;
    level?: string;
    prerequisites?: string[];
    learningOutcomes?: string[];
    targetAudience?: string[];
    isCertificateAwarded?: boolean;
    tags?: string[];
    instructors?: FacilitatorInfo[];
    materialIncludes?: string[];
    previewVideoUrl?: string;
    checkpointScope?: 'per_lesson' | 'per_day' | 'per_sprint';
    checkpointMetadata?: {
        secamStructure?: Array<{ title?: string;[key: string]: unknown }>;
        [key: string]: unknown;
    };
}

/* Tree shapes: group (type / sprint) → module / day → bucket (topic / '_units') → units */
type UnitBuckets = Record<string, ExtendedLearningUnit[]>;
type ModuleMap = Record<string, UnitBuckets>;
type GroupMap = Record<string, ModuleMap>;

/* ============================================================
   HELPERS
   ============================================================ */

const generateReferenceId = (
    title: string,
    framework: 'qcto' | 'secam',
    existingContainers: EnrichedContentContainer[] = []
): string => {
    const year = new Date().getFullYear();
    const prefix = framework === 'qcto' ? 'REF-QCTO' : 'REF-SECAM';

    const stopWords = new Set(['and', 'the', 'for', 'of', 'in', 'to', 'a', 'an']);
    const words = title
        .replace(/[^a-zA-Z0-9\s]/g, ' ')
        .trim()
        .split(/\s+/)
        .filter((w) => w && !stopWords.has(w.toLowerCase()));

    let slug = '';
    if (words.length >= 2) {
        slug = words.map((w) => w[0]).join('').toUpperCase().slice(0, 4);
    } else if (words.length === 1) {
        slug = words[0].toUpperCase().slice(0, 4);
    } else {
        slug = 'PKG';
    }

    const existingIds = new Set(
        existingContainers.map((c) => (c.referenceId || '').toUpperCase())
    );

    let candidate = '';
    let attempts = 0;
    do {
        const suffix = String(Math.floor(100 + Math.random() * 900));
        candidate = `${prefix}-${slug}-${year}-${suffix}`;
        attempts++;
    } while (existingIds.has(candidate) && attempts < 25);

    return candidate;
};

const staffHasContentAccess = (member: any): boolean => {
    if (!member) return false;
    const role = String(member.role || '').toLowerCase();
    if (member.isSuperAdmin === true || role === 'admin' || role === 'super_admin') return true;
    if (['facilitator', 'assistant_facilitator', 'support_facilitator'].includes(role)) return true;
    if (Array.isArray(member.secondaryRoles) && member.secondaryRoles.includes('facilitator')) return true;
    if (member.privileges?.content === true) return true;
    return false;
};

const naturalCompare = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
const byOrder = (a: ExtendedLearningUnit, b: ExtendedLearningUnit) => (Number(a.orderIndex) || 0) - (Number(b.orderIndex) || 0);
const initialsOf = (name: string) =>
    name.split(/\s+/).filter(Boolean).slice(0, 2).map(s => s[0]?.toUpperCase() || '').join('') || '?';

/* ============================================================
   SMALL UI PIECES
   ============================================================ */

const Skel: React.FC<{ w?: number | string; h?: number | string; dark?: boolean; style?: React.CSSProperties }> = ({ w = '100%', h = 12, dark, style }) => (
    <div className={dark ? 'skeleton-box-dark' : 'skeleton-box'} style={{ width: w, height: h, ...style }} />
);

const Kpi: React.FC<{
    icon: React.ReactNode;
    label: string;
    value: React.ReactNode;
    hint: string;
    tone?: 'blue' | 'green' | 'dark' | 'amber';
    loading?: boolean;
    active?: boolean;
    onClick?: () => void;
}> = ({ icon, label, value, hint, tone = 'blue', loading, active, onClick }) => {
    const Tag: any = onClick ? 'button' : 'div';
    return (
        <Tag
            type={onClick ? 'button' : undefined}
            onClick={onClick}
            className={`ca-kpi ${tone !== 'blue' ? `ca-kpi--${tone}` : ''} ${active ? 'is-active' : ''}`}
        >
            <span className="ca-kpi__icon">{icon}</span>
            <span style={{ minWidth: 0, flex: 1 }}>
                <span className="ca-kpi__label" style={{ display: 'block' }}>{label}</span>
                {loading ? (
                    <Skel w={56} h={24} style={{ margin: '4px 0' }} />
                ) : (
                    <span className="ca-kpi__value" style={{ display: 'block' }}>{value}</span>
                )}
                <span className="ca-kpi__hint">{hint}</span>
            </span>
        </Tag>
    );
};

const CheckBadges: React.FC<{ unit: ExtendedLearningUnit }> = ({ unit }) => {
    const ic = unit.interactiveCheck;
    const hasExam = Boolean(unit.linkedAssessmentId || unit.assessmentId || unit.formalAssessmentId);
    const none = (!ic || ic.checkType === 'none') && !hasExam;
    return (
        <div className="ca-checks">
            {ic?.checkType === 'socratic_dialogue' && <span className="ca-check ca-check--socratic"><Bot size={11} /> Socratic AI Chat</span>}
            {ic?.checkType === 'oral_defense' && <span className="ca-check ca-check--oral"><Sparkles size={11} /> AI Oral Defense</span>}
            {ic?.checkType === 'spot_the_bug' && <span className="ca-check ca-check--bug"><Bug size={11} /> Spot-the-Bug</span>}
            {hasExam && <span className="ca-check ca-check--exam"><Award size={11} /> Exam Linked</span>}
            {none && <span className="ca-none">None</span>}
        </div>
    );
};

const FormatChip: React.FC<{ type: string }> = ({ type }) => (
    <span className="ca-format">
        {type === 'video' && <Video size={12} />}
        {type === 'reading' && <FileText size={12} />}
        {type === 'interactive_code' && <Code size={12} />}
        {String(type || '').replace(/_/g, ' ')}
    </span>
);

const UnitRow: React.FC<{
    unit: ExtendedLearningUnit;
    depth: number;
    topicLabel: string;
    canEdit: boolean;
    isDeleting: boolean;
    onAnalytics: (u: ExtendedLearningUnit) => void;
    onDelete: (id: string) => void;
}> = ({ unit, depth, topicLabel, canEdit, isDeleting, onAnalytics, onDelete }) => (
    <tr className={`ca-unit ${isDeleting ? 'is-leaving' : 'is-entering'}`}>
        <td style={{ paddingLeft: 20 + depth * 24 }}><span className="ca-order">#{unit.orderIndex}</span></td>
        <td>
            <div className="ca-unit__title">
                <strong>{unit.title}</strong>
                <span className="ca-unit__meta">
                    <Clock size={11} /> ~{unit.estimatedMinutes ?? 0} mins
                    {unit.isRequired && <em className="ca-req">• Mandatory</em>}
                </span>
            </div>
        </td>
        <td><span className="ca-unit__topic">{topicLabel}</span></td>
        <td><FormatChip type={unit.unitType as string} /></td>
        <td><CheckBadges unit={unit} /></td>
        <td className="ca-actions-cell">
            <div style={{ display: 'inline-flex', gap: 6 }}>
                <button type="button" className="lfm-btn lfm-btn--ghost" title="Inspect unit submissions and completion stats."
                    onClick={(e) => { e.stopPropagation(); onAnalytics(unit); }}>
                    <BarChart3 size={12} /> Analytics
                </button>
                {canEdit && (
                    <button type="button" className="ca-btn-danger" title="Delete this single lesson unit." onClick={() => onDelete(unit.id)}>
                        <Trash2 size={12} />
                    </button>
                )}
            </div>
        </td>
    </tr>
);

const GroupRow: React.FC<{
    level: 1 | 2 | 3;
    tone?: 'knowledge' | 'practical' | 'workplace' | 'sprint' | 'neutral';
    icon: React.ReactNode;
    label: string;
    chips?: React.ReactNode;
    expanded: boolean;
    onToggle: () => void;
    actions?: React.ReactNode;
}> = ({ level, tone = 'neutral', icon, label, chips, expanded, onToggle, actions }) => (
    <tr className={`ca-group ca-group--l${level} ca-group--${tone}`} onClick={onToggle} role="button" aria-expanded={expanded}>
        <td colSpan={6}>
            <div className="ca-group__inner">
                <span className="ca-group__left">
                    <ChevronDown size={level === 1 ? 17 : 15} className={`ca-chev ${expanded ? 'is-open' : ''}`} />
                    <span className="ca-group__icon">{icon}</span>
                    <strong className="ca-group__label">{label}</strong>
                    {chips}
                </span>
                {actions && <span className="ca-group__actions" onClick={e => e.stopPropagation()}>{actions}</span>}
            </div>
        </td>
    </tr>
);

const EmptyState: React.FC<{ icon: React.ReactNode; title: string; text?: string; actions?: React.ReactNode }> = ({ icon, title, text, actions }) => (
    <div className="ca-empty">
        <div className="ca-empty__icon">{icon}</div>
        <h3>{title}</h3>
        {text && <p>{text}</p>}
        {actions && <div className="ca-empty__actions">{actions}</div>}
    </div>
);

/* ============================================================
   MAIN COMPONENT
   ============================================================ */

export const ContentAuthoring: React.FC = () => {
    const toast = useToast();

    const user = useStore((s: any) => s.user);
    const staff = useStore((s: any) => s.staff) || [];
    const programmes = useStore((s: any) => s.programmes) || [];
    const cohorts = useStore((s: any) => s.cohorts) || [];
    const fetchProgrammes = useStore((s: any) => s.fetchProgrammes);
    const fetchCohorts = useStore((s: any) => s.fetchCohorts);
    const fetchStaff = useStore((s: any) => s.fetchStaff);

    const isSuperOrAdmin = useMemo(() => {
        const r = String(user?.role || '').toLowerCase();
        return Boolean(user?.isSuperAdmin || r === 'admin' || r === 'super_admin' || r === 'assistant_admin');
    }, [user]);

    const [containers, setContainers] = useState<EnrichedContentContainer[]>([]);
    const [selectedContainerId, setSelectedContainerId] = useState<string>('all');
    const [units, setUnits] = useState<ExtendedLearningUnit[]>([]);
    const [loadingContainers, setLoadingContainers] = useState(true);
    const [loadingUnits, setLoadingUnits] = useState(false);
    const [searchTerm, setSearchTerm] = useState('');

    const [deletingUnitIds, setDeletingUnitIds] = useState<Set<string>>(new Set());
    const [activeFramework, setActiveFramework] = useState<'qcto' | 'secam'>('secam');
    const [packageScope, setPackageScope] = useState<'mine' | 'shared' | 'org'>('mine');

    const [showShareModal, setShowShareModal] = useState(false);
    const [shareSearch, setShareSearch] = useState('');
    const [selectedStaffUid, setSelectedStaffUid] = useState('');
    const [selectedCollabRole, setSelectedCollabRole] = useState<CollaboratorRole>('editor');
    const [isSharing, setIsSharing] = useState(false);
    const [isCloningPackage, setIsCloningPackage] = useState(false);

    const [collapsedTypes, setCollapsedTypes] = useState<Set<string>>(new Set());
    const [collapsedModules, setCollapsedModules] = useState<Set<string>>(new Set());
    const [collapsedTopics, setCollapsedTopics] = useState<Set<string>>(new Set());

    const [showRootModal, setShowRootModal] = useState(false);
    const [rootTitle, setRootTitle] = useState('');
    const [rootRefId, setRootRefId] = useState('');
    const [isRefIdManuallyEdited, setIsRefIdManuallyEdited] = useState(false);
    const [rootFramework, setRootFramework] = useState<'qcto' | 'secam'>('secam');
    const [rootTemplateId, setRootTemplateId] = useState('');

    const [showBuilder, setShowBuilder] = useState(false);
    const [showLaunchCohortModal, setShowLaunchCohortModal] = useState(false);
    const [launchModalRun, setLaunchModalRun] = useState<CohortRun | null>(null);
    const [showRunsDrawer, setShowRunsDrawer] = useState(false);

    const [showPackageAnalytics, setShowPackageAnalytics] = useState(false);
    const [analyticsUnit, setAnalyticsUnit] = useState<ExtendedLearningUnit | null>(null);
    const [selectedAnalyticsCohortId, setSelectedAnalyticsCohortId] = useState<string | null>(null);

    const [statusModal, setStatusModal] = useState<{
        isOpen: boolean;
        type: StatusType;
        title: string;
        message: string;
        onConfirm?: () => void;
        confirmText?: string;
        cancelText?: string;
    }>({ isOpen: false, type: 'info', title: '', message: '' });

    /* ── URL sync (restore on mount) ── */
    useEffect(() => {
        const searchParams = new URLSearchParams(window.location.search);
        const fwParam = searchParams.get('framework') as 'qcto' | 'secam' | null;
        const scopeParam = searchParams.get('scope') as 'mine' | 'shared' | 'org' | null;
        const containerParam = searchParams.get('containerId');
        const modalParam = searchParams.get('modal');

        if (fwParam === 'qcto' || fwParam === 'secam') setActiveFramework(fwParam);
        if (scopeParam === 'mine' || scopeParam === 'shared' || scopeParam === 'org') setPackageScope(scopeParam);
        if (containerParam) setSelectedContainerId(containerParam);
        if (modalParam === 'builder') setShowBuilder(true);
        else if (modalParam === 'launch') setShowLaunchCohortModal(true);
        else if (modalParam === 'package_analytics') setShowPackageAnalytics(true);
        else if (modalParam === 'root') setShowRootModal(true);
    }, []);

    /* ── URL sync (persist) ── */
    useEffect(() => {
        const searchParams = new URLSearchParams(window.location.search);
        if (activeFramework) searchParams.set('framework', activeFramework);
        if (packageScope) searchParams.set('scope', packageScope);
        if (selectedContainerId) searchParams.set('containerId', selectedContainerId);

        if (showBuilder) searchParams.set('modal', 'builder');
        else if (showLaunchCohortModal || launchModalRun) searchParams.set('modal', 'launch');
        else if (showPackageAnalytics) searchParams.set('modal', 'package_analytics');
        else if (analyticsUnit) {
            searchParams.set('modal', 'analytics');
            searchParams.set('unitId', analyticsUnit.id);
        } else if (showRootModal) searchParams.set('modal', 'root');
        else {
            searchParams.delete('modal');
            searchParams.delete('unitId');
        }

        const newRelativePathQuery = window.location.pathname + '?' + searchParams.toString();
        window.history.replaceState(null, '', newRelativePathQuery);
    }, [activeFramework, packageScope, selectedContainerId, showBuilder, showLaunchCohortModal, launchModalRun, showPackageAnalytics, analyticsUnit, showRootModal]);

    /* ── one-time store fetches ── */
    const hasFetchedStoreRef = useRef(false);
    useEffect(() => {
        if (!hasFetchedStoreRef.current) {
            hasFetchedStoreRef.current = true;
            if (fetchProgrammes) fetchProgrammes();
            if (fetchCohorts) fetchCohorts();
            if (fetchStaff) fetchStaff();
        }
    }, [fetchProgrammes, fetchCohorts, fetchStaff]);

    /* ── live containers ── */
    useEffect(() => {
        setLoadingContainers(true);
        const unsub = onSnapshot(collection(db, 'content_containers'), (snap) => {
            const fetched = snap.docs.map(d => ({ id: d.id, ...d.data() } as EnrichedContentContainer));
            setContainers(fetched);
            setLoadingContainers(false);
        }, (err) => {
            console.error("Firestore content_containers error:", err);
            setLoadingContainers(false);
        });
        return () => unsub();
    }, []);

    const frameworkContainers = useMemo(() => {
        return containers.filter(c => (c.framework || '').toLowerCase() === activeFramework.toLowerCase());
    }, [containers, activeFramework]);

    const scopeCounts = useMemo(() => {
        const uid = user?.uid || '';
        let mine = 0;
        let shared = 0;
        let org = 0;

        frameworkContainers.forEach(c => {
            const isLegacyUnowned = !c.createdBy;
            const isOwner = Boolean(uid && c.createdBy === uid) || (isLegacyUnowned && isSuperOrAdmin);
            const isSharedWithMe = Boolean(
                uid &&
                c.createdBy !== uid &&
                Array.isArray(c.collaboratorIds) &&
                c.collaboratorIds.includes(uid) &&
                c.collaborators?.[uid]?.status !== 'pending_approval'
            );
            const isOrg = c.visibility === 'org' || isLegacyUnowned;

            if (isOwner) mine++;
            if (isSharedWithMe) shared++;
            if (isOrg) org++;
        });

        return { mine, shared, org };
    }, [frameworkContainers, user?.uid, isSuperOrAdmin]);

    const filteredContainers = useMemo(() => {
        const uid = user?.uid || '';
        return frameworkContainers.filter(c => {
            const isLegacyUnowned = !c.createdBy;
            const isOwner = Boolean(uid && c.createdBy === uid) || (isLegacyUnowned && isSuperOrAdmin);
            const isSharedWithMe = Boolean(
                uid &&
                c.createdBy !== uid &&
                Array.isArray(c.collaboratorIds) &&
                c.collaboratorIds.includes(uid) &&
                c.collaborators?.[uid]?.status !== 'pending_approval'
            );
            const isOrg = c.visibility === 'org' || isLegacyUnowned;

            if (packageScope === 'mine') return isOwner;
            if (packageScope === 'shared') return isSharedWithMe;
            return isOrg;
        });
    }, [frameworkContainers, packageScope, user?.uid, isSuperOrAdmin]);

    const activeContainer = useMemo<EnrichedContentContainer | null>(() => {
        if (selectedContainerId === 'all') {
            if (filteredContainers.length === 0) return null;
            const scopeLabel = packageScope === 'mine' ? 'My' : packageScope === 'shared' ? 'Shared' : 'Org Catalog';
            return {
                id: 'all',
                title: `${scopeLabel} ${activeFramework.toUpperCase()} Content Packages`,
                referenceId: 'GLOBAL-FRAMEWORK-VIEW',
                framework: activeFramework,
                createdAt: ''
            } as EnrichedContentContainer;
        }
        return filteredContainers.find(c => c.id === selectedContainerId) || filteredContainers[0] || null;
    }, [filteredContainers, selectedContainerId, activeFramework, packageScope]);

    const canEditActiveContainer = useMemo(() => {
        if (!activeContainer || activeContainer.id === 'all') return false;
        if (isSuperOrAdmin) return true;
        const uid = user?.uid || '';
        if (!uid) return false;
        if (activeContainer.createdBy === uid) return true;
        const collab = activeContainer.collaborators?.[uid];
        return (collab?.role === 'editor' || collab?.role === 'co_author') && collab?.status !== 'pending_approval';
    }, [activeContainer, isSuperOrAdmin, user?.uid]);

    const isOwnerOrAdmin = useMemo(() => {
        if (!activeContainer || activeContainer.id === 'all') return false;
        if (isSuperOrAdmin) return true;
        const uid = user?.uid || '';
        if (!uid) return false;
        if (activeContainer.createdBy === uid) return true;
        const collab = activeContainer.collaborators?.[uid];
        return collab?.role === 'co_author' && collab?.status !== 'pending_approval';
    }, [activeContainer, isSuperOrAdmin, user?.uid]);

    /* ── auto-accept invite on open ── */
    useEffect(() => {
        const uid = user?.uid;
        if (!uid || !activeContainer || activeContainer.id === 'all') return;
        const myCollab = activeContainer.collaborators?.[uid];
        if (myCollab && myCollab.status === 'pending_acceptance') {
            updateDoc(doc(db, 'content_containers', activeContainer.id), {
                [`collaborators.${uid}.status`]: 'active',
                [`collaborators.${uid}.acceptedAt`]: new Date().toISOString(),
                updatedAt: serverTimestamp()
            }).catch((err) => console.warn('Failed to mark share accepted:', err));
        }
    }, [activeContainer, user?.uid]);

    const linkedTemplate = useMemo(() => {
        if (activeFramework !== 'qcto' || !activeContainer?.programmeTemplateId) return null;
        return programmes.find((t: ProgrammeTemplate) => t.id === activeContainer.programmeTemplateId) || null;
    }, [activeFramework, activeContainer, programmes]);

    /* ── units (per framework, filtered in memory) ── */
    useEffect(() => {
        let isMounted = true;
        setLoadingUnits(true);

        const q = query(
            collection(db, 'learning_units'),
            where('framework', '==', activeFramework)
        );

        const unsub = onSnapshot(q, (snap) => {
            if (!isMounted) return;
            const fetched = snap.docs.map(d => {
                const data = d.data();
                const resolvedAssessmentId = data.linkedAssessmentId ||
                    data.assessmentId ||
                    data.formalAssessmentId ||
                    (typeof data.linkedAssessment === 'string' ? data.linkedAssessment : null) ||
                    null;

                return {
                    id: d.id,
                    ...data,
                    linkedAssessmentId: resolvedAssessmentId,
                    unlinkedPolicy: data.unlinkedPolicy || 'soft_gate',
                } as ExtendedLearningUnit;
            });

            setUnits(fetched);
            setLoadingUnits(false);
        }, (err) => {
            if (!isMounted) return;
            console.error("Firestore learning_units error:", err);
            setLoadingUnits(false);
        });

        return () => {
            isMounted = false;
            unsub();
        };
    }, [activeFramework]);

    const handleFrameworkChange = (framework: 'qcto' | 'secam') => {
        setActiveFramework(framework);
        setSelectedContainerId('all');
    };

    const handleScopeChange = (scope: 'mine' | 'shared' | 'org') => {
        setPackageScope(scope);
        setSelectedContainerId('all');
    };

    const handleOpenRootModal = () => {
        setRootTitle('');
        setIsRefIdManuallyEdited(false);
        setRootRefId(generateReferenceId('', activeFramework, containers));
        setRootFramework(activeFramework);
        setRootTemplateId('');
        setShowRootModal(true);
    };

    const handleSaveRootContainer = async (e: React.FormEvent) => {
        e.preventDefault();
        const finalRefId = rootRefId.trim() || generateReferenceId(rootTitle, rootFramework, containers);
        if (!rootTitle.trim() || !finalRefId) {
            toast.warning("Root Container Name and Reference ID are required.");
            return;
        }

        try {
            const newRef = doc(collection(db, 'content_containers'));
            const payload: EnrichedContentContainer = {
                id: newRef.id,
                title: rootTitle.trim(),
                referenceId: finalRefId,
                framework: rootFramework,
                accreditationBody: (rootFramework === 'qcto' ? 'qcto' : 'secam') as AccreditationBody,
                ...(rootFramework === 'qcto' && rootTemplateId ? { programmeTemplateId: rootTemplateId } : {}),
                createdBy: user?.uid || '',
                createdByName: user?.fullName || user?.email || 'Facilitator',
                visibility: 'private',
                collaboratorIds: [],
                collaborators: {},
                currentVersion: 'v1',
                versionNumber: 1,
                createdAt: new Date().toISOString()
            };

            await setDoc(newRef, payload);
            setActiveFramework(rootFramework);
            setPackageScope('mine');
            setSelectedContainerId(newRef.id);
            toast.success(`Root Content "${rootTitle}" created in My Packages!`);
        } catch (err) {
            console.error("Error creating root container:", err);
            toast.error("Failed to create root content container.");
        } finally {
            setShowRootModal(false);
            setRootTitle('');
            setRootRefId('');
            setRootTemplateId('');
        }
    };

    const selectedStaffMember = useMemo(() => {
        if (!selectedStaffUid) return null;
        return staff.find((s: any) => (s.authUid || s.id) === selectedStaffUid || s.id === selectedStaffUid) || null;
    }, [staff, selectedStaffUid]);

    const selectedStaffLacksContentAccess = useMemo(() => {
        if (!selectedStaffMember) return false;
        return !staffHasContentAccess(selectedStaffMember);
    }, [selectedStaffMember]);

    const handleAddCollaborator = async () => {
        if (!activeContainer || activeContainer.id === 'all' || !selectedStaffUid) return;
        const member = selectedStaffMember;
        const targetUid = member?.authUid || member?.id || selectedStaffUid;
        const ownerUid = activeContainer.createdBy || user?.uid || '';
        if (!targetUid || targetUid === ownerUid || member?.id === ownerUid || member?.authUid === ownerUid) {
            toast.warning('Cannot add the package owner as a collaborator.');
            return;
        }

        const recipientHasAccess = staffHasContentAccess(member);
        const requiresAdminApproval = !recipientHasAccess && !isSuperOrAdmin;
        const hasActivatedAccount = Boolean(member?.authUid && member?.status !== 'pending' && member?.authStatus !== 'pending');

        const initialCollabStatus: PackageCollaborator['status'] = requiresAdminApproval
            ? 'pending_approval'
            : hasActivatedAccount
                ? 'active'
                : 'pending_acceptance';

        const nextCollaborators: Record<string, PackageCollaborator> = {
            ...(activeContainer.collaborators || {}),
            [targetUid]: {
                uid: targetUid,
                fullName: member?.fullName || 'Staff Member',
                email: member?.email || '',
                role: selectedCollabRole,
                status: initialCollabStatus,
                addedAt: new Date().toISOString()
            }
        };

        const activeCollabIds = Object.values(nextCollaborators)
            .filter((c) => c.status !== 'pending_approval')
            .map((c) => c.uid);

        const nextVisibility = activeContainer.visibility === 'org'
            ? 'org'
            : (activeCollabIds.length > 0 ? 'shared' : (activeContainer.visibility || 'private'));

        setIsSharing(true);
        try {
            const batch = writeBatch(db);

            batch.update(doc(db, 'content_containers', activeContainer.id), {
                collaborators: nextCollaborators,
                collaboratorIds: activeCollabIds,
                visibility: nextVisibility,
                lastSharedBy: user?.uid || null,
                ...(activeContainer.createdBy ? {} : {
                    createdBy: user?.uid || '',
                    createdByName: user?.fullName || user?.email || 'Administrator'
                }),
                updatedAt: serverTimestamp()
            });

            if (requiresAdminApproval) {
                const reqRef = doc(collection(db, 'permission_requests'));
                batch.set(reqRef, {
                    type: 'module_access_and_share',
                    requestedModule: 'content',
                    targetUserUid: targetUid,
                    targetUserId: targetUid,
                    targetUserName: member?.fullName || 'Staff Member',
                    targetUserEmail: member?.email || '',
                    targetUserRole: member?.role || '',
                    resourceType: 'content_container',
                    containerId: activeContainer.id,
                    containerTitle: activeContainer.title,
                    resourceId: activeContainer.id,
                    resourceTitle: activeContainer.title,
                    requestedRole: selectedCollabRole,
                    requestedAccessRole: selectedCollabRole,
                    requestedByUid: user?.uid || '',
                    requestedBy: user?.uid || '',
                    requestedByName: user?.fullName || user?.email || 'Facilitator',
                    requestedByEmail: user?.email || '',
                    status: 'pending',
                    createdAt: serverTimestamp()
                });

                const pendingNotifRef = doc(collection(db, 'notifications'));
                batch.set(pendingNotifRef, {
                    recipientId: targetUid,
                    userId: targetUid,
                    senderId: user?.uid || 'system',
                    type: 'warning',
                    title: 'Content Studio Invite — Awaiting Admin Approval',
                    message: `${user?.fullName || 'A colleague'} invited you to "${activeContainer.title}" (${selectedCollabRole}). An Administrator must approve your Content Studio access before the Content Studio tab becomes available.`,
                    read: false,
                    createdAt: serverTimestamp()
                });
            } else {
                if (!recipientHasAccess && isSuperOrAdmin) {
                    batch.set(doc(db, 'users', targetUid), {
                        uid: targetUid,
                        fullName: member?.fullName || 'Staff Member',
                        email: member?.email || '',
                        role: member?.role || 'facilitator',
                        privileges: { content: true },
                        updatedAt: serverTimestamp()
                    }, { merge: true });
                }

                const notifRef = doc(collection(db, 'notifications'));
                batch.set(notifRef, {
                    recipientId: targetUid,
                    userId: targetUid,
                    senderId: user?.uid || 'system',
                    type: 'collaboration',
                    title: 'Content Package Shared With You',
                    message: `${user?.fullName || 'A colleague'} shared "${activeContainer.title}" with you (${selectedCollabRole}).`,
                    link: `/admin?tab=content&scope=shared&containerId=${activeContainer.id}`,
                    read: false,
                    createdAt: serverTimestamp()
                });
            }

            await batch.commit();
            setSelectedStaffUid('');

            if (requiresAdminApproval) {
                toast.info(`Access request sent to Admin for ${member?.fullName || 'collaborator'}. Share will activate once approved.`);
            } else {
                toast.success(`Shared with ${member?.fullName || 'collaborator'} (${selectedCollabRole}).`);
            }
        } catch (err) {
            console.error('Failed to add collaborator:', err);
            toast.error('Failed to update collaborators.');
        } finally {
            setIsSharing(false);
        }
    };

    const handleRemoveCollaborator = async (targetUid: string) => {
        if (!activeContainer || activeContainer.id === 'all') return;
        const nextCollaborators = { ...(activeContainer.collaborators || {}) };
        delete nextCollaborators[targetUid];
        const nextIds = Object.values(nextCollaborators)
            .filter((c) => c.status !== 'pending_approval')
            .map((c) => c.uid);
        const nextVisibility = activeContainer.visibility === 'org'
            ? 'org'
            : (nextIds.length > 0 ? 'shared' : 'private');

        try {
            await updateDoc(doc(db, 'content_containers', activeContainer.id), {
                collaborators: nextCollaborators,
                collaboratorIds: nextIds,
                visibility: nextVisibility,
                updatedAt: serverTimestamp()
            });
            toast.success('Collaborator removed.');
        } catch (err) {
            console.error('Failed to remove collaborator:', err);
            toast.error('Failed to remove collaborator.');
        }
    };

    const handleToggleOrgCatalog = async (publishToOrg: boolean) => {
        if (!activeContainer || activeContainer.id === 'all') return;
        const hasCollabs = (activeContainer.collaboratorIds || []).length > 0;
        const nextVisibility = publishToOrg ? 'org' : (hasCollabs ? 'shared' : 'private');

        try {
            await updateDoc(doc(db, 'content_containers', activeContainer.id), {
                visibility: nextVisibility,
                ...(activeContainer.createdBy ? {} : {
                    createdBy: user?.uid || '',
                    createdByName: user?.fullName || user?.email || 'Administrator'
                }),
                updatedAt: serverTimestamp()
            });
            toast.success(publishToOrg ? 'Published to Organization Catalog.' : 'Unpublished from Organization Catalog.');
        } catch (err) {
            console.error('Failed to update visibility:', err);
            toast.error('Failed to update package visibility.');
        }
    };

    const handleClonePackage = async () => {
        if (!activeContainer || activeContainer.id === 'all' || !user?.uid) return;
        setIsCloningPackage(true);
        try {
            const batch = writeBatch(db);
            const newContainerRef = doc(collection(db, 'content_containers'));
            const clonedTitle = `${activeContainer.title} (Copy)`;
            const clonedRefId = generateReferenceId(clonedTitle, activeFramework, containers);

            const {
                id: _oldId,
                createdAt: _oldCreated,
                updatedAt: _oldUpdated,
                collaborators: _oldCollabs,
                collaboratorIds: _oldCollabIds,
                ...restContainer
            } = activeContainer as any;

            batch.set(newContainerRef, {
                ...restContainer,
                id: newContainerRef.id,
                title: clonedTitle,
                referenceId: clonedRefId,
                createdBy: user.uid,
                createdByName: user.fullName || user.email || 'Facilitator',
                visibility: 'private',
                collaboratorIds: [],
                collaborators: {},
                currentVersion: 'v1',
                versionNumber: 1,
                clonedFromId: activeContainer.id,
                createdAt: new Date().toISOString()
            });

            const unitsToClone = units.filter(u => u.containerId === activeContainer.id);
            unitsToClone.forEach((u) => {
                const newUnitRef = doc(collection(db, 'learning_units'));
                const { id: _uId, _isDraft, _expanded, _isSaving, ...restUnit } = u;
                batch.set(newUnitRef, {
                    ...restUnit,
                    id: newUnitRef.id,
                    containerId: newContainerRef.id,
                    createdAt: new Date().toISOString(),
                    updatedAt: new Date().toISOString()
                });
            });

            await batch.commit();
            setPackageScope('mine');
            setSelectedContainerId(newContainerRef.id);
            toast.success(`Cloned "${activeContainer.title}" (${unitsToClone.length} units) into My Packages!`);
        } catch (err) {
            console.error('Failed to clone package:', err);
            toast.error('Failed to duplicate content package.');
        } finally {
            setIsCloningPackage(false);
        }
    };

    const handleDeleteUnit = (unitId: string) => {
        if (!canEditActiveContainer) {
            toast.warning('View-only package. Duplicate it to My Packages to edit or delete units.');
            return;
        }
        setStatusModal({
            isOpen: true,
            type: 'warning',
            title: 'Delete Learning Unit',
            message: 'Are you sure you want to delete this learning unit? This action cannot be undone.',
            confirmText: 'Yes, Delete',
            cancelText: 'Cancel',
            onConfirm: () => {
                setStatusModal(prev => ({ ...prev, isOpen: false }));
                setDeletingUnitIds(prev => new Set(prev).add(unitId));

                setTimeout(async () => {
                    try {
                        await deleteLearningUnit(unitId);
                        setUnits(prev => prev.filter(u => u.id !== unitId));
                        toast.success("Learning unit deleted.");
                    } catch (err) {
                        toast.error("Failed to delete unit.");
                    } finally {
                        setDeletingUnitIds(prev => {
                            const next = new Set(prev);
                            next.delete(unitId);
                            return next;
                        });
                    }
                }, 320);
            }
        });
    };

    const handleDeleteSprintGroup = (sprintName: string) => {
        if (!canEditActiveContainer) {
            toast.warning('View-only package. Duplicate it to My Packages to edit or delete sprints.');
            return;
        }
        setStatusModal({
            isOpen: true,
            type: 'warning',
            title: `Delete Sprint: ${sprintName}`,
            message: `Are you sure you want to delete "${sprintName}" and all of its contained lessons? This action cannot be undone.`,
            confirmText: 'Yes, Delete Sprint',
            cancelText: 'Cancel',
            onConfirm: () => {
                setStatusModal(prev => ({ ...prev, isOpen: false }));
                const unitsToDelete = units.filter(u =>
                    (selectedContainerId === 'all' || u.containerId === selectedContainerId) && u.sprintTitle === sprintName
                );

                setDeletingUnitIds(prev => {
                    const next = new Set(prev);
                    unitsToDelete.forEach(u => next.add(u.id));
                    return next;
                });

                setTimeout(async () => {
                    try {
                        for (const u of unitsToDelete) {
                            await deleteLearningUnit(u.id);
                        }

                        if (activeContainer?.id && activeContainer.id !== 'all') {
                            const currentMeta = activeContainer.checkpointMetadata || {};
                            const currentSecamStructure = currentMeta.secamStructure || [];
                            const updatedSecamStructure = currentSecamStructure.filter(s => s.title !== sprintName);

                            const containerRef = doc(db, 'content_containers', activeContainer.id);
                            await updateDoc(containerRef, {
                                'checkpointMetadata.secamStructure': updatedSecamStructure,
                                updatedAt: serverTimestamp()
                            }).catch(async () => {
                                await setDoc(containerRef, { checkpointMetadata: { ...currentMeta, secamStructure: updatedSecamStructure }, updatedAt: new Date().toISOString() }, { merge: true });
                            });
                        }

                        setUnits(prev => prev.filter(u => !unitsToDelete.some(del => del.id === u.id)));
                        toast.success(`Deleted "${sprintName}" and all its lessons.`);
                    } catch (err) {
                        console.error("Error deleting sprint group:", err);
                        toast.error(`Failed to delete "${sprintName}".`);
                    } finally {
                        setDeletingUnitIds(prev => {
                            const next = new Set(prev);
                            unitsToDelete.forEach(u => next.delete(u.id));
                            return next;
                        });
                    }
                }, 320);
            }
        });
    };

    const handleDeleteModuleGroup = (moduleCode: string) => {
        if (!canEditActiveContainer) {
            toast.warning('View-only package. Duplicate it to My Packages to edit or delete modules.');
            return;
        }
        setStatusModal({
            isOpen: true,
            type: 'warning',
            title: `Delete Module: ${moduleCode}`,
            message: `Are you sure you want to delete module "${moduleCode}" and all of its contained lessons? This action cannot be undone.`,
            confirmText: 'Yes, Delete Module',
            cancelText: 'Cancel',
            onConfirm: () => {
                setStatusModal(prev => ({ ...prev, isOpen: false }));
                const unitsToDelete = units.filter(u =>
                    (selectedContainerId === 'all' || u.containerId === selectedContainerId) && u.moduleCode === moduleCode
                );

                setDeletingUnitIds(prev => {
                    const next = new Set(prev);
                    unitsToDelete.forEach(u => next.add(u.id));
                    return next;
                });

                setTimeout(async () => {
                    try {
                        for (const u of unitsToDelete) {
                            await deleteLearningUnit(u.id);
                        }
                        setUnits(prev => prev.filter(u => !unitsToDelete.some(del => del.id === u.id)));
                        toast.success(`Deleted module "${moduleCode}" and its lessons.`);
                    } catch (err) {
                        console.error("Error deleting module group:", err);
                        toast.error(`Failed to delete module "${moduleCode}".`);
                    } finally {
                        setDeletingUnitIds(prev => {
                            const next = new Set(prev);
                            unitsToDelete.forEach(u => next.delete(u.id));
                            return next;
                        });
                    }
                }, 320);
            }
        });
    };

    const makeToggler = (setter: React.Dispatch<React.SetStateAction<Set<string>>>) => (key: string) =>
        setter(prev => {
            const next = new Set(prev);
            if (next.has(key)) next.delete(key); else next.add(key);
            return next;
        });
    const toggleType = useCallback(makeToggler(setCollapsedTypes), []);
    const toggleModule = useCallback(makeToggler(setCollapsedModules), []);
    const toggleTopic = useCallback(makeToggler(setCollapsedTopics), []);

    const calculateTimeLabel = useCallback((unitList: ExtendedLearningUnit[]) => {
        const totalMins = unitList.reduce((acc, u) => acc + (Number(u.estimatedMinutes) || 0), 0);
        if (totalMins >= 60) {
            const hrs = Math.round((totalMins / 60) * 10) / 10;
            return `${hrs}h (${totalMins} mins)`;
        }
        return `${totalMins} mins`;
    }, []);

    const activeUnits = useMemo(() => {
        const validScopeIds = new Set(filteredContainers.map(c => c.id));
        if (selectedContainerId === 'all') {
            return units.filter(u => validScopeIds.has(u.containerId));
        }
        const targetId = activeContainer?.id || selectedContainerId;
        return units.filter(u => u.containerId === targetId);
    }, [units, selectedContainerId, filteredContainers, activeContainer?.id]);

    const catalogStats = useMemo(() => {
        const totalPackages = containers.length;
        const secamPackages = containers.filter(c => (c.framework || '').toLowerCase() === 'secam').length;
        const qctoPackages = containers.filter(c => (c.framework || '').toLowerCase() === 'qcto').length;
        const totalUnitsCount = activeUnits.length;
        const totalNotionalMins = activeUnits.reduce((acc, u) => acc + (Number(u.estimatedMinutes) || 0), 0);
        const totalNotionalHours = Math.round((totalNotionalMins / 60) * 10) / 10;

        return { totalPackages, secamPackages, qctoPackages, totalUnitsCount, totalNotionalHours };
    }, [containers, activeUnits]);

    const contentTree = useMemo(() => {
        const term = searchTerm.trim().toLowerCase();
        const searched = term
            ? activeUnits.filter(u =>
                u.title.toLowerCase().includes(term) ||
                (u.moduleCode && u.moduleCode.toLowerCase().includes(term)) ||
                (u.sprintTitle && u.sprintTitle.toLowerCase().includes(term)) ||
                (u.containerName && u.containerName.toLowerCase().includes(term))
            )
            : activeUnits;

        if (!activeContainer) return {};

        const targetPackages: EnrichedContentContainer[] =
            selectedContainerId === 'all' ? filteredContainers : [activeContainer];

        const tree: Record<string, { container: EnrichedContentContainer; subMap: GroupMap }> = {};

        targetPackages.forEach((pkg) => {
            const pkgUnits = searched.filter((u) => u.containerId === pkg.id);
            if (selectedContainerId === 'all' && term && pkgUnits.length === 0) return;

            const subMap: GroupMap = {};
            const push = (group: string, mod: string, bucket: string, unit: ExtendedLearningUnit) => {
                ((subMap[group] ??= {})[mod] ??= {})[bucket] ??= [];
                subMap[group][mod][bucket].push(unit);
            };

            pkgUnits.forEach((unit) => {
                if (activeFramework === 'qcto') {
                    let typeKey = 'Knowledge Modules (KM)';
                    if (unit.moduleType === 'practical') typeKey = 'Practical Skill Modules (PM)';
                    else if (unit.moduleType === 'workplace') typeKey = 'Work Experience Modules (WM)';
                    push(typeKey, unit.moduleCode || 'Unassigned Module', unit.topicId || 'General Logbook Topics', unit);
                } else {
                    push(unit.sprintTitle || 'Unassigned Sprint', unit.dayOrLessonTitle || 'General Lessons', '_units', unit);
                }
            });

            tree[pkg.id] = { container: pkg, subMap };
        });

        return tree;
    }, [activeUnits, activeContainer, selectedContainerId, filteredContainers, activeFramework, searchTerm]);

    const filteredStaffForShare = useMemo(() => {
        const q = shareSearch.trim().toLowerCase();
        const ownerUid = activeContainer?.createdBy || user?.uid || '';
        const currentUserEmail = String(user?.email || '').trim().toLowerCase();

        return staff.filter((s: any) => {
            const targetUid = s.authUid || s.id;
            if (!targetUid || s.status === 'archived') return false;
            if (ownerUid && (targetUid === ownerUid || s.id === ownerUid || s.authUid === ownerUid)) return false;
            if (!activeContainer?.createdBy && currentUserEmail && String(s.email || '').trim().toLowerCase() === currentUserEmail) {
                return false;
            }
            if (!q) return true;
            return (
                String(s.fullName || '').toLowerCase().includes(q) ||
                String(s.email || '').toLowerCase().includes(q) ||
                String(s.role || '').toLowerCase().includes(q)
            );
        });
    }, [staff, shareSearch, activeContainer?.createdBy, user?.uid, user?.email]);

    const isLoading = loadingContainers || loadingUnits;
    const scopeNoun = packageScope === 'mine' ? 'My' : packageScope === 'shared' ? 'Shared' : 'Org Catalog';

    if ((showPackageAnalytics || analyticsUnit) && activeContainer) {
        return (
            <CurriculumAnalyticsDashboard
                container={activeContainer as ContentContainer}
                units={activeUnits}
                initialLesson={analyticsUnit}
                initialCohortId={selectedAnalyticsCohortId}
                onClose={() => {
                    setShowPackageAnalytics(false);
                    setAnalyticsUnit(null);
                    setSelectedAnalyticsCohortId(null);
                }}
                onSelectLesson={(u) => setAnalyticsUnit(u)}
            />
        );
    }

    /* ============================================================
       TABLE RENDERERS
       ============================================================ */

    const timeChip = (list: ExtendedLearningUnit[], noun = 'lessons') => (
        <span className="ca-chip ca-chip--blue"><Clock size={11} /> {calculateTimeLabel(list)} • {list.length} {noun}</span>
    );

    const deleteBtn = (label: string, title: string, onClick: () => void) => (
        <button type="button" className="ca-btn-danger" title={title} onClick={onClick}><Trash2 size={12} /> {label}</button>
    );

    const renderQcto = (pkgId: string, subMap: GroupMap) =>
        Object.entries(subMap).map(([typeLabel, modulesMap]) => {
            const typeKey = `${pkgId}::${typeLabel}`;
            const typeOpen = !collapsedTypes.has(typeKey);
            const tone = typeLabel.includes('Practical') ? 'practical' : typeLabel.includes('Work') ? 'workplace' : 'knowledge';
            const typeIcon = tone === 'workplace' ? <Briefcase size={16} /> : tone === 'practical' ? <Award size={16} /> : <BookOpen size={16} />;
            const typeUnits = Object.values(modulesMap).flatMap(b => Object.values(b).flat());

            return (
                <React.Fragment key={typeKey}>
                    <GroupRow level={1} tone={tone} icon={typeIcon} label={typeLabel} expanded={typeOpen}
                        onToggle={() => toggleType(typeKey)}
                        chips={<span className="ca-chip ca-chip--ghost" style={{ background: 'rgba(255,255,255,0.7)', color: 'inherit' }}>{typeUnits.length} lessons</span>} />

                    {typeOpen && Object.entries(modulesMap)
                        .sort(([a], [b]) => naturalCompare(a, b))
                        .map(([modName, topicsMap]) => {
                            const modKey = `${typeKey}::${modName}`;
                            const modOpen = !collapsedModules.has(modKey);
                            const moduleUnits = Object.values(topicsMap).flat();

                            return (
                                <React.Fragment key={modKey}>
                                    <GroupRow level={2} icon={<FolderOpen size={15} />} label={modName} expanded={modOpen}
                                        onToggle={() => toggleModule(modKey)} chips={timeChip(moduleUnits)}
                                        actions={canEditActiveContainer ? deleteBtn('Delete Module', 'Delete this module group and all its units.', () => handleDeleteModuleGroup(modName)) : undefined} />

                                    {modOpen && Object.entries(topicsMap)
                                        .sort(([a], [b]) => naturalCompare(a, b))
                                        .map(([topName, topicUnits]) => {
                                            const topKey = `${modKey}::${topName}`;
                                            const topOpen = !collapsedTopics.has(topKey);
                                            return (
                                                <React.Fragment key={topKey}>
                                                    <GroupRow level={3} icon={<Bookmark size={13} />} label={topName} expanded={topOpen}
                                                        onToggle={() => toggleTopic(topKey)}
                                                        chips={<span className="ca-chip">{topicUnits.length} lessons</span>} />
                                                    {topOpen && topicUnits.slice().sort(byOrder).map(unit => (
                                                        <UnitRow key={unit.id} unit={unit} depth={3} topicLabel={unit.topicId}
                                                            canEdit={canEditActiveContainer} isDeleting={deletingUnitIds.has(unit.id)}
                                                            onAnalytics={setAnalyticsUnit} onDelete={handleDeleteUnit} />
                                                    ))}
                                                </React.Fragment>
                                            );
                                        })}
                                </React.Fragment>
                            );
                        })}
                </React.Fragment>
            );
        });

    const renderSecam = (pkgId: string, subMap: GroupMap) =>
        Object.entries(subMap)
            .sort(([a], [b]) => naturalCompare(a, b))
            .map(([sprintName, daysMap]) => {
                const sprintKey = `${pkgId}::${sprintName}`;
                const sprintOpen = !collapsedModules.has(sprintKey);
                const sprintUnits = Object.values(daysMap).flatMap(b => b._units || []);

                return (
                    <React.Fragment key={sprintKey}>
                        <GroupRow level={1} tone="sprint" icon={<Zap size={16} />} label={sprintName} expanded={sprintOpen}
                            onToggle={() => toggleModule(sprintKey)} chips={timeChip(sprintUnits)}
                            actions={canEditActiveContainer ? deleteBtn('Delete Sprint', 'Delete this entire sprint and all contained lessons.', () => handleDeleteSprintGroup(sprintName)) : undefined} />

                        {sprintOpen && Object.entries(daysMap)
                            .sort(([a], [b]) => naturalCompare(a, b))
                            .map(([dayName, buckets]) => {
                                const dayKey = `${sprintKey}::${dayName}`;
                                const dayOpen = !collapsedTopics.has(dayKey);
                                const dayUnits = buckets._units || [];
                                return (
                                    <React.Fragment key={dayKey}>
                                        <GroupRow level={2} icon={<Bookmark size={14} />} label={dayName} expanded={dayOpen}
                                            onToggle={() => toggleTopic(dayKey)} chips={timeChip(dayUnits)} />
                                        {dayOpen && dayUnits.slice().sort(byOrder).map(unit => (
                                            <UnitRow key={unit.id} unit={unit} depth={2} topicLabel={unit.dayOrLessonTitle}
                                                canEdit={canEditActiveContainer} isDeleting={deletingUnitIds.has(unit.id)}
                                                onAnalytics={setAnalyticsUnit} onDelete={handleDeleteUnit} />
                                        ))}
                                    </React.Fragment>
                                );
                            })}
                    </React.Fragment>
                );
            });

    const renderTableBody = () => {
        if (isLoading) {
            return Array.from({ length: 7 }).map((_, i) => (
                <tr key={i} className="ca-unit">
                    <td style={{ paddingLeft: 24 }}><Skel w={34} h={20} /></td>
                    <td><Skel w={`${55 + (i % 3) * 12}%`} h={14} /><Skel w="30%" h={9} style={{ marginTop: 6 }} /></td>
                    <td><Skel w="70%" h={12} /></td>
                    <td><Skel w={80} h={12} /></td>
                    <td><Skel w={110} h={20} /></td>
                    <td style={{ textAlign: 'right' }}><Skel w={90} h={26} style={{ marginLeft: 'auto' }} /></td>
                </tr>
            ));
        }

        if (!activeContainer) {
            return (
                <tr><td colSpan={6}>
                    <EmptyState
                        icon={<FolderPlus size={32} />}
                        title={packageScope === 'mine'
                            ? `No personal ${activeFramework.toUpperCase()} packages yet`
                            : packageScope === 'shared'
                                ? `No ${activeFramework.toUpperCase()} packages shared with you`
                                : `No ${activeFramework.toUpperCase()} packages in the org catalog`}
                        text={packageScope === 'mine' ? 'Create your first root package to start authoring learning units.' : 'Packages will appear here as soon as colleagues share or publish them.'}
                        actions={packageScope === 'mine' ? (
                            <button className="lfm-btn lfm-btn--green" onClick={handleOpenRootModal}>
                                <FolderPlus size={14} /> Provision First {activeFramework.toUpperCase()} Package
                            </button>
                        ) : undefined}
                    />
                </td></tr>
            );
        }

        if (Object.keys(contentTree).length === 0 || activeUnits.length === 0) {
            return (
                <tr><td colSpan={6}>
                    <EmptyState
                        icon={<BookOpen size={32} />}
                        title={searchTerm.trim() ? 'No lessons match your search' : 'No learning units authored yet'}
                        text={searchTerm.trim() ? `Nothing in "${activeContainer.title}" matches “${searchTerm.trim()}”.` : `"${activeContainer.title}" doesn't have any lessons yet.`}
                        actions={
                            <>
                                {searchTerm.trim() && <button className="lfm-btn lfm-btn--ghost" onClick={() => setSearchTerm('')}><X size={14} /> Clear search</button>}
                                {!searchTerm.trim() && activeContainer.id !== 'all' && canEditActiveContainer && (
                                    <button className="lfm-btn lfm-btn--green" onClick={() => setShowBuilder(true)}><Layers size={14} /> Author Learning Units</button>
                                )}
                                {!searchTerm.trim() && activeContainer.id !== 'all' && isOwnerOrAdmin && (
                                    <button className="lfm-btn lfm-btn--ghost" onClick={() => setShowShareModal(true)}><Share2 size={14} /> Share / Publish</button>
                                )}
                            </>
                        }
                    />
                </td></tr>
            );
        }

        return Object.entries(contentTree).map(([pkgId, { container: pkg, subMap }]) => {
            const uid = user?.uid || '';
            const pkgCollab = uid ? pkg.collaborators?.[uid] : undefined;
            const canEditPkg = Boolean(
                isSuperOrAdmin ||
                (uid && pkg.createdBy === uid) ||
                ((pkgCollab?.role === 'editor' || pkgCollab?.role === 'co_author') && pkgCollab?.status !== 'pending_approval')
            );
            const isPkgOwnerOrAdmin = Boolean(
                isSuperOrAdmin ||
                (uid && pkg.createdBy === uid) ||
                (pkgCollab?.role === 'co_author' && pkgCollab?.status !== 'pending_approval')
            );
            const pkgUnitCount = activeUnits.filter((u) => u.containerId === pkg.id).length;
            const select = () => setSelectedContainerId(pkg.id);

            return (
                <React.Fragment key={pkgId}>
                    <tr>
                        <th colSpan={6} className="ca-pkg-cell">
                            <div className="ca-pkg">
                                <div className="ca-pkg__left">
                                    <div className="ca-pkg__art">
                                        <CourseIllustrationGraphic type={pkg.illustrationType || 'code'} themeColor={pkg.themeColor} framework={activeFramework} size={22} />
                                    </div>
                                    <div style={{ minWidth: 0 }}>
                                        <span className="ca-pkg__title">{pkg.title}</span>
                                        <span className="ca-pkg__ref">Ref ID: {pkg.referenceId}</span>
                                        <div className="ca-pkg__tags">
                                            <span className="ca-chip ca-chip--glass">{pkg.currentVersion || 'v1'} • {pkgUnitCount} units</span>
                                            {!canEditPkg && <span className="ca-chip ca-chip--ghost"><Eye size={11} /> View only</span>}
                                        </div>
                                    </div>
                                </div>

                                <div className="ca-pkg__actions">
                                    {canEditPkg ? (
                                        <button type="button" className="lfm-btn lfm-btn--green" onClick={(e) => { e.stopPropagation(); select(); setShowBuilder(true); }}>
                                            <Layers size={13} /> Edit Curriculum
                                        </button>
                                    ) : (
                                        <button type="button" className="lfm-btn ca-btn-glass" onClick={(e) => { e.stopPropagation(); select(); setShowBuilder(true); }}>
                                            <Eye size={13} /> Inspect Curriculum
                                        </button>
                                    )}
                                    {isPkgOwnerOrAdmin && (
                                        <button type="button" className="lfm-btn ca-btn-glass" onClick={(e) => { e.stopPropagation(); select(); setShowShareModal(true); }}>
                                            <Share2 size={13} /> Share ({Object.keys(pkg.collaborators || {}).length})
                                        </button>
                                    )}
                                    <button type="button" className="lfm-btn ca-btn-glass" disabled={isCloningPackage}
                                        onClick={(e) => { e.stopPropagation(); select(); handleClonePackage(); }}>
                                        <Copy size={13} /> {isCloningPackage ? 'Cloning…' : 'Duplicate'}
                                    </button>
                                    <button type="button" className="lfm-btn ca-btn-glass" onClick={(e) => { e.stopPropagation(); select(); setShowRunsDrawer(true); }}>
                                        <Calendar size={13} /> Timelines
                                    </button>
                                    <button type="button" className="lfm-btn lfm-btn--ghost" onClick={(e) => { e.stopPropagation(); select(); setShowPackageAnalytics(true); }}>
                                        <BarChart3 size={13} /> Analytics
                                    </button>
                                </div>
                            </div>
                        </th>
                    </tr>
                    {activeFramework === 'qcto' ? renderQcto(pkgId, subMap) : renderSecam(pkgId, subMap)}
                </React.Fragment>
            );
        });
    };

    /* ============================================================
       RENDER
       ============================================================ */

    const showContext = activeContainer && activeContainer.id !== 'all';
    const accreditation = showContext
        ? (activeContainer!.defaultAccreditation?.body || activeContainer!.accreditationBody || 'qcto').toString().toUpperCase().replace('_', ' ')
        : '';
    const tb = showContext ? (activeContainer!.defaultTimeBoundConfig || activeContainer!.timeBoundConfig) : undefined;
    const unitHours = Math.round(activeUnits.reduce((acc, u) => acc + (u.estimatedMinutes || 0), 0) / 60);

    return (
        <div className="ca-page mlab-staff">

            {statusModal.isOpen && createPortal(
                <StatusModal
                    type={statusModal.type}
                    title={statusModal.title}
                    message={statusModal.message}
                    confirmText={statusModal.confirmText}
                    cancelText={statusModal.cancelText}
                    onClose={() => {
                        if (statusModal.onConfirm) statusModal.onConfirm();
                        else setStatusModal(prev => ({ ...prev, isOpen: false }));
                    }}
                    onCancel={() => setStatusModal(prev => ({ ...prev, isOpen: false }))}
                />,
                document.body
            )}

            {/* ── HERO ── */}
            <header className="ca-hero">
                <div className="ca-hero__left">
                    <div className="ca-hero__icon"><PlayCircle size={26} /></div>
                    <div>
                        <h1 className="ca-hero__title">Content Authoring Studio</h1>
                        <p className="ca-hero__sub">Build, share and launch curriculum packages for QCTO qualifications and SECAM bootcamps.</p>
                    </div>
                </div>
                <div className="ca-hero__actions">
                    <button type="button" className="lfm-btn lfm-btn--green" onClick={handleOpenRootModal}
                        title="Create a new root content container to group units and modules.">
                        <FolderPlus size={15} /> New Root Package
                    </button>
                </div>
            </header>

            {/* ── TOOLBAR ── */}
            <section className="ca-toolbar">
                <div className="ca-toolbar__row">
                    <div className="ca-field">
                        <label>Library</label>
                        <div className="ca-seg" role="tablist" aria-label="Package scope">
                            {([
                                { k: 'mine', label: 'My Packages', icon: <Lock size={12} />, n: scopeCounts.mine },
                                { k: 'shared', label: 'Shared', icon: <Users size={12} />, n: scopeCounts.shared },
                                { k: 'org', label: 'Org Catalog', icon: <Globe size={12} />, n: scopeCounts.org },
                            ] as const).map(t => (
                                <button key={t.k} type="button" role="tab" aria-selected={packageScope === t.k}
                                    className={`ca-seg__btn ${packageScope === t.k ? 'is-active' : ''}`} onClick={() => handleScopeChange(t.k)}>
                                    {t.icon} {t.label} <span className="ca-seg__count">{loadingContainers ? '–' : t.n}</span>
                                </button>
                            ))}
                        </div>
                    </div>

                    <div className="ca-field">
                        <label>Framework</label>
                        <div className="ca-seg" role="tablist" aria-label="Framework">
                            <button type="button" role="tab" aria-selected={activeFramework === 'qcto'} title="Switch to QCTO occupational qualifications."
                                className={`ca-seg__btn ${activeFramework === 'qcto' ? 'is-active' : ''}`} onClick={() => handleFrameworkChange('qcto')}>
                                <GraduationCap size={14} /> QCTO Packages
                            </button>
                            <button type="button" role="tab" aria-selected={activeFramework === 'secam'} title="Switch to SECAM Agile bootcamp tracks."
                                className={`ca-seg__btn ${activeFramework === 'secam' ? 'is-active' : ''}`} onClick={() => handleFrameworkChange('secam')}>
                                <Zap size={14} /> SECAM Bootcamp
                            </button>
                        </div>
                    </div>
                </div>

                <div className="ca-toolbar__row" style={{ alignItems: 'flex-end' }}>
                    <div className="ca-field">
                        <label htmlFor="ca-package-select">Package</label>
                        <select id="ca-package-select" className="lfm-input lfm-select ca-select" value={selectedContainerId}
                            onChange={e => setSelectedContainerId(e.target.value)}
                            disabled={loadingContainers || filteredContainers.length === 0}>
                            <option value="all">All {scopeNoun} {activeFramework.toUpperCase()} Packages</option>
                            {filteredContainers.map((c: EnrichedContentContainer) => (
                                <option key={c.id} value={c.id}>{c.title} [{c.referenceId}]</option>
                            ))}
                        </select>
                    </div>

                    <div className="ca-field" style={{ flex: 1, minWidth: 240 }}>
                        <label htmlFor="ca-search">Search lessons</label>
                        <div className="ca-search">
                            <Search size={15} className="ca-search__icon" />
                            <input id="ca-search" type="text" className="lfm-input"
                                placeholder={`Search ${activeFramework.toUpperCase()} units by lesson, sprint or module…`}
                                value={searchTerm} onChange={e => setSearchTerm(e.target.value)} />
                            {searchTerm && (
                                <button type="button" className="ca-search__clear" onClick={() => setSearchTerm('')} aria-label="Clear search"><X size={14} /></button>
                            )}
                        </div>
                    </div>
                </div>
            </section>

            {/* ── PACKAGE CONTEXT ── */}
            {loadingContainers ? (
                <div className="ca-context" aria-hidden>
                    {[0, 1, 2, 3].map(i => (
                        <div key={i} className="ca-context__item"><div style={{ flex: 1 }}><Skel w="50%" h={9} /><Skel w="80%" h={14} style={{ marginTop: 8 }} /></div></div>
                    ))}
                </div>
            ) : showContext && (
                <section className="ca-context">
                    <div className="ca-context__item">
                        <History size={16} className="ca-context__icon" />
                        <div>
                            <span className="ca-context__label">Version</span>
                            <span className="ca-context__value">{activeContainer!.currentVersion || 'v1'}</span>
                            {activeContainer!.lastVersionNote && <span className="ca-context__sub">{activeContainer!.lastVersionNote}</span>}
                        </div>
                    </div>
                    <div className="ca-context__item">
                        <Award size={16} className="ca-context__icon" />
                        <div>
                            <span className="ca-context__label">Accreditation</span>
                            <span className="ca-context__value">{accreditation}</span>
                            <span className="ca-context__sub">
                                {[activeContainer!.defaultAccreditation?.saqaId && `SAQA ${activeContainer!.defaultAccreditation.saqaId}`,
                                activeContainer!.defaultAccreditation?.nqfLevel && `NQF ${activeContainer!.defaultAccreditation.nqfLevel}`].filter(Boolean).join(' • ') || 'No SAQA details'}
                            </span>
                        </div>
                    </div>
                    <div className="ca-context__item">
                        <Clock size={16} className="ca-context__icon" />
                        <div>
                            <span className="ca-context__label">Workload</span>
                            <span className="ca-context__value">
                                {activeContainer!.courseworkHours && activeContainer!.courseworkHours > 0
                                    ? `${activeContainer!.estimatedTotalHours || 0}h total`
                                    : `${activeContainer!.estimatedTotalHours || unitHours} hours total`}
                            </span>
                            {activeContainer!.courseworkHours && activeContainer!.courseworkHours > 0 ? (
                                <span className="ca-context__sub">{activeContainer!.contentHours || unitHours}h lessons + {activeContainer!.courseworkHours}h projects</span>
                            ) : null}
                        </div>
                    </div>
                    <div className="ca-context__item">
                        <Calendar size={16} className="ca-context__icon" />
                        <div>
                            <span className="ca-context__label">Schedule</span>
                            {tb?.isTimeBound ? (
                                <>
                                    <span className="ca-context__value">{tb.startDate || 'Start TBD'} → {tb.endDate || 'End TBD'}</span>
                                    <span className="ca-context__sub">Default window</span>
                                </>
                            ) : (
                                <span className="ca-context__value">Self-paced / flexible</span>
                            )}
                        </div>
                    </div>
                    {activeContainer!.createdByName && (
                        <div className="ca-context__item">
                            <UserIcon size={16} className="ca-context__icon" />
                            <div>
                                <span className="ca-context__label">Author</span>
                                <span className="ca-context__value">{activeContainer!.createdByName}</span>
                            </div>
                        </div>
                    )}
                </section>
            )}

            {showContext && !canEditActiveContainer && !loadingContainers && (
                <div className="ca-banner" role="status">
                    <Eye size={16} />
                    <span><strong>View-only package.</strong> Duplicate it into My Packages if you want to edit or delete its lessons.</span>
                    <button type="button" className="lfm-btn lfm-btn--primary" onClick={handleClonePackage} disabled={isCloningPackage}>
                        <Copy size={13} /> {isCloningPackage ? 'Cloning…' : 'Duplicate to My Packages'}
                    </button>
                </div>
            )}

            {/* ── KPIs ── */}
            <section className="ca-kpis">
                <Kpi icon={<Package size={20} />} label="Root Packages" value={catalogStats.totalPackages} hint="Across all frameworks" loading={loadingContainers} />
                <Kpi icon={<Zap size={20} />} tone="green" label="SECAM Bootcamps" value={catalogStats.secamPackages} hint="Agile sprint programmes"
                    loading={loadingContainers} active={activeFramework === 'secam'} onClick={() => handleFrameworkChange('secam')} />
                <Kpi icon={<GraduationCap size={20} />} tone="dark" label="QCTO Qualifications" value={catalogStats.qctoPackages} hint="Structured SETA curricula"
                    loading={loadingContainers} active={activeFramework === 'qcto'} onClick={() => handleFrameworkChange('qcto')} />
                <Kpi icon={<Layers size={20} />} tone="green" label="Authored Units" value={catalogStats.totalUnitsCount} hint="In the current view" loading={isLoading} />
                <Kpi icon={<Clock size={20} />} tone="amber" label="Curriculum Hours" value={`${catalogStats.totalNotionalHours}h`} hint="Estimated learning content" loading={isLoading} />
            </section>

            {/* ── CONTENT TABLE ── */}
            <section className="ca-card">
                <div className="ca-card__hdr">
                    <h2 className="ca-card__title"><Layers size={16} /> {activeContainer?.title || 'Package Hierarchy'} [{activeFramework.toUpperCase()}]</h2>
                    <span className="ca-card__count">{isLoading ? '…' : activeUnits.length} UNITS</span>
                </div>

                <div className="ca-table-wrap">
                    <table className="ca-table">
                        <thead>
                            <tr>
                                <th style={{ width: 90 }}>Order</th>
                                <th>Lesson</th>
                                <th>{activeFramework === 'qcto' ? 'Topic' : 'Day / Lesson group'}</th>
                                <th>Format</th>
                                <th>Verification</th>
                                <th style={{ textAlign: 'right' }}>Actions</th>
                            </tr>
                        </thead>
                        <tbody>{renderTableBody()}</tbody>
                    </table>
                </div>
            </section>

            {/* ── MODAL: NEW ROOT PACKAGE ── */}
            {showRootModal && createPortal(
                <div className="lfm-overlay" style={{ zIndex: 9999 }}>
                    <div className="lfm-modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 640 }}>
                        <div className="lfm-header">
                            <h2 className="lfm-header__title"><FolderPlus size={18} /> Provision New Root Content Package</h2>
                            <button type="button" className="lfm-close-btn" onClick={() => setShowRootModal(false)} aria-label="Close"><X size={20} /></button>
                        </div>

                        <form onSubmit={handleSaveRootContainer} noValidate style={{ display: 'flex', flexDirection: 'column', flex: '1 1 auto', minHeight: 0, overflow: 'hidden' }}>
                            <div className="lfm-body">
                                <div>
                                    <div className="lfm-section-hdr"><Building2 size={13} /> Framework Target</div>
                                    <div className="ca-choice-grid">
                                        {([
                                            { k: 'secam', label: 'SECAM Bootcamp', sub: 'CodeTribe sprint-based programme', icon: <Zap size={16} color="var(--mlab-green-dark)" /> },
                                            { k: 'qcto', label: 'QCTO Qualification', sub: 'Modules, topics & logbooks', icon: <GraduationCap size={16} color="var(--mlab-green-dark)" /> },
                                        ] as const).map(o => (
                                            <label key={o.k} className={`ca-choice ${rootFramework === o.k ? 'is-checked' : ''}`}>
                                                <input type="radio" name="rootFramework" value={o.k} checked={rootFramework === o.k}
                                                    onChange={() => {
                                                        setRootFramework(o.k);
                                                        if (!isRefIdManuallyEdited) setRootRefId(generateReferenceId(rootTitle, o.k, containers));
                                                    }} />
                                                <div><strong>{o.icon} {o.label}</strong><span>{o.sub}</span></div>
                                            </label>
                                        ))}
                                    </div>
                                </div>

                                <div>
                                    <div className="lfm-section-hdr"><Package size={13} /> Package Details</div>
                                    <div className="lfm-grid">
                                        <div className="lfm-fg lfm-fg--full">
                                            <label>Root Content Package Name *</label>
                                            <input className="lfm-input" required autoFocus value={rootTitle}
                                                onChange={e => {
                                                    const nextTitle = e.target.value;
                                                    setRootTitle(nextTitle);
                                                    if (!isRefIdManuallyEdited) setRootRefId(generateReferenceId(nextTitle, rootFramework, containers));
                                                }}
                                                placeholder={rootFramework === 'secam' ? 'e.g. CodeTribe Academy' : 'e.g. MICT SETA 12-Month Internship (2026/2027)'} />
                                        </div>
                                        <div className="lfm-fg lfm-fg--full">
                                            <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                                <span>Reference ID * (auto-generated)</span>
                                                <button type="button" className="ca-link-btn"
                                                    onClick={() => { setIsRefIdManuallyEdited(false); setRootRefId(generateReferenceId(rootTitle, rootFramework, containers)); }}>
                                                    ↻ Regenerate
                                                </button>
                                            </label>
                                            <input className="lfm-input ca-mono" required value={rootRefId}
                                                onChange={e => { setIsRefIdManuallyEdited(true); setRootRefId(e.target.value.toUpperCase()); }}
                                                placeholder={rootFramework === 'secam' ? 'e.g. REF-SECAM-CTA-2026-412' : 'e.g. REF-QCTO-MS1I-2026-809'} />
                                        </div>

                                        {rootFramework === 'qcto' && (
                                            <div className="lfm-fg lfm-fg--full">
                                                <label>Guide Blueprint Template (optional)</label>
                                                <select className="lfm-input lfm-select" value={rootTemplateId} onChange={e => setRootTemplateId(e.target.value)}>
                                                    <option value="">-- No Structural Template --</option>
                                                    {programmes.map((t: ProgrammeTemplate) => (
                                                        <option key={t.id} value={t.id}>{t.name} [{t.saqaId || (t as { code?: string }).code || t.id}]</option>
                                                    ))}
                                                </select>
                                            </div>
                                        )}
                                    </div>
                                </div>
                            </div>

                            <div className="lfm-footer">
                                <button type="button" className="lfm-btn lfm-btn--ghost" onClick={() => setShowRootModal(false)}>Cancel</button>
                                <button type="submit" className="lfm-btn lfm-btn--primary"><FolderPlus size={13} /> Create Content Package</button>
                            </div>
                        </form>
                    </div>
                </div>,
                document.body
            )}

            {/* ── MODAL: CONTENT BUILDER ── */}
            {showBuilder && activeContainer && createPortal(
                <ContentBuilderModal
                    activeContainer={activeContainer}
                    activeFramework={activeFramework}
                    linkedTemplate={linkedTemplate}
                    initialUnits={activeUnits}
                    readOnly={!canEditActiveContainer}
                    onClose={() => setShowBuilder(false)}
                    isMockMode={false}
                    onSaveBatch={async (drafts, toDeleteIds, checkpointMetadata) => {
                        try {
                            for (const idToDelete of toDeleteIds) {
                                if (!idToDelete.startsWith('draft_')) {
                                    await deleteLearningUnit(idToDelete);
                                }
                            }

                            const savedUnits: ExtendedLearningUnit[] = [];
                            for (const d of drafts) {
                                const isDraft = d.id.startsWith('draft_');
                                const targetId = isDraft ? undefined : d.id;

                                const { _isDraft, _expanded, _isSaving, id, ...cleanUnit } = d;

                                const resolvedAssessmentId = cleanUnit.linkedAssessmentId ||
                                    (cleanUnit as any).assessmentId ||
                                    (cleanUnit as any).formalAssessmentId ||
                                    (typeof (cleanUnit as any).linkedAssessment === 'string' ? (cleanUnit as any).linkedAssessment : null) ||
                                    null;

                                const unitPayload: Omit<LearningUnit, 'id'> = {
                                    ...cleanUnit,
                                    title: cleanUnit.title || 'Untitled Unit',
                                    linkedAssessmentId: resolvedAssessmentId,
                                    unlinkedPolicy: cleanUnit.unlinkedPolicy || 'soft_gate',
                                };

                                const savedId = await saveLearningUnit(unitPayload, targetId);
                                savedUnits.push({
                                    ...d,
                                    id: savedId,
                                    linkedAssessmentId: resolvedAssessmentId,
                                    unlinkedPolicy: cleanUnit.unlinkedPolicy || 'soft_gate',
                                    _isDraft: false
                                });
                            }
                            setUnits(savedUnits);

                            if (activeContainer?.id && activeContainer.id !== 'all') {
                                const containerRef = doc(db, 'content_containers', activeContainer.id);
                                const ownershipPatch = !activeContainer.createdBy && user?.uid
                                    ? {
                                        createdBy: user.uid,
                                        createdByName: user.fullName || user.email || 'Administrator',
                                        visibility: activeContainer.visibility || 'org'
                                    }
                                    : {};

                                await updateDoc(containerRef, {
                                    ...(checkpointMetadata ? { checkpointMetadata } : {}),
                                    ...ownershipPatch,
                                    updatedAt: serverTimestamp()
                                }).catch(async () => {
                                    await setDoc(containerRef, {
                                        ...(checkpointMetadata ? { checkpointMetadata } : {}),
                                        ...ownershipPatch,
                                        updatedAt: new Date().toISOString()
                                    }, { merge: true });
                                });
                            }

                            toast.success("Curriculum Structure Saved to Firestore!");
                            setShowBuilder(false);
                        } catch (err) {
                            console.error("Failed to save curriculum batch:", err);
                            toast.error("Failed to save curriculum structure.");
                        }
                    }}
                />,
                document.body
            )}

            {/* ── MODAL: LAUNCH COHORT RUN ── */}
            {showLaunchCohortModal && launchModalRun && activeContainer && createPortal(
                <LaunchCohortModal
                    containerData={activeContainer}
                    isOpen={showLaunchCohortModal}
                    run={launchModalRun}
                    containerTitle={activeContainer.title}
                    containerDefaultAccreditation={activeContainer.defaultAccreditation}
                    units={activeUnits}
                    cohorts={cohorts}
                    onClose={() => {
                        setShowLaunchCohortModal(false);
                        setLaunchModalRun(null);
                    }}
                    onLaunched={() => { }}
                />,
                document.body
            )}

            {/* ── MODAL: SHARE & COLLABORATE ── */}
            {showShareModal && activeContainer && activeContainer.id !== 'all' && createPortal(
                <div className="lfm-overlay" onClick={() => setShowShareModal(false)} style={{ zIndex: 9999 }}>
                    <div className="lfm-modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 620 }}>
                        <div className="lfm-header">
                            <h2 className="lfm-header__title"><Share2 size={18} /> Share &amp; Collaborate</h2>
                            <button type="button" className="lfm-close-btn" onClick={() => setShowShareModal(false)} aria-label="Close"><X size={20} /></button>
                        </div>

                        <div className="lfm-body">
                            <div style={{ fontFamily: 'var(--font-heading)', fontSize: '1rem', letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--mlab-blue)' }}>
                                {activeContainer.title}
                            </div>

                            <div className="ca-panel">
                                <div>
                                    <strong><Globe size={15} color="var(--mlab-green-dark)" /> Publish to Organization Catalog</strong>
                                    <span className="ca-panel__sub">All facilitators can view, duplicate to their workspace, or launch cohort runs (read-only).</span>
                                </div>
                                <label className="ca-switch" aria-label="Publish to organization catalog">
                                    <input type="checkbox" checked={activeContainer.visibility === 'org' || !activeContainer.createdBy}
                                        onChange={(e) => handleToggleOrgCatalog(e.target.checked)} />
                                    <span className="ca-switch__track" />
                                </label>
                            </div>

                            <div>
                                <div className="lfm-section-hdr"><UserPlus size={13} /> Invite Staff Collaborator</div>
                                <div className="lfm-fg" style={{ gap: 8 }}>
                                    <input type="text" className="lfm-input" placeholder="Filter staff by name, email or role…"
                                        value={shareSearch} onChange={(e) => setShareSearch(e.target.value)} />
                                    <div className="ca-invite">
                                        <select className="lfm-input lfm-select" value={selectedStaffUid} onChange={(e) => setSelectedStaffUid(e.target.value)}>
                                            <option value="">-- Select Facilitator / Assessor --</option>
                                            {filteredStaffForShare.map((s: any) => (
                                                <option key={s.id} value={s.authUid || s.id}>
                                                    {s.fullName} ({s.role}){!staffHasContentAccess(s) ? ' — Requires Admin Approval' : ''}
                                                </option>
                                            ))}
                                        </select>
                                        <select className="lfm-input lfm-select" value={selectedCollabRole} onChange={(e) => setSelectedCollabRole(e.target.value as CollaboratorRole)}>
                                            <option value="co_author">Co-Author</option>
                                            <option value="editor">Editor</option>
                                            <option value="viewer">Viewer</option>
                                        </select>
                                        <button type="button" className="lfm-btn lfm-btn--primary" onClick={handleAddCollaborator} disabled={!selectedStaffUid || isSharing}>
                                            <UserPlus size={14} /> {isSharing ? 'Saving…' : 'Add'}
                                        </button>
                                    </div>
                                </div>

                                {selectedStaffMember && selectedStaffLacksContentAccess && (
                                    <div className="ca-notice">
                                        <AlertCircle size={15} style={{ flexShrink: 0, marginTop: 1 }} />
                                        <span>
                                            {isSuperOrAdmin
                                                ? <><strong>{selectedStaffMember.fullName}</strong> doesn't have Content Studio privileges yet. Adding them will automatically enable access for their account.</>
                                                : <><strong>{selectedStaffMember.fullName}</strong> doesn't have Content Studio privileges. Adding them will submit an <strong>access request to Admin</strong>; the share activates once approved.</>}
                                        </span>
                                    </div>
                                )}
                            </div>

                            <div>
                                <div className="lfm-section-hdr"><Users size={13} /> People With Access</div>
                                <div className="ca-people">
                                    <div className="ca-person ca-person--owner">
                                        <div className="ca-person__main">
                                            <span className="ca-avatar">{initialsOf(activeContainer.createdByName || 'Owner')}</span>
                                            <div>
                                                <div className="ca-person__name">{activeContainer.createdByName || 'Package Owner'}</div>
                                                <div className="ca-person__email">Creator</div>
                                            </div>
                                        </div>
                                        <span className="ca-chip ca-chip--green">Owner</span>
                                    </div>

                                    {Object.values(activeContainer.collaborators || {}).map((c) => {
                                        const pendingApproval = c.status === 'pending_approval';
                                        const pendingAcceptance = c.status === 'pending_acceptance';
                                        return (
                                            <div key={c.uid} className={`ca-person ${pendingApproval || pendingAcceptance ? 'ca-person--pending' : ''}`}>
                                                <div className="ca-person__main">
                                                    <span className="ca-avatar">{initialsOf(c.fullName)}</span>
                                                    <div style={{ minWidth: 0 }}>
                                                        <div className="ca-person__name">{c.fullName}</div>
                                                        {c.email && <div className="ca-person__email">{c.email}</div>}
                                                        <div style={{ marginTop: 4 }}>
                                                            {pendingApproval ? <span className="ca-chip" style={{ background: '#fef3c7', color: '#b45309', borderColor: '#fcd34d' }}>Pending admin approval</span>
                                                                : pendingAcceptance ? <span className="ca-chip" style={{ background: '#fef3c7', color: '#b45309', borderColor: '#fcd34d' }}>Pending — not yet accessed</span>
                                                                    : <span className="ca-chip ca-chip--green">Active</span>}
                                                        </div>
                                                    </div>
                                                </div>
                                                <div className="ca-person__side">
                                                    <span className={`ca-chip ${c.role === 'viewer' ? '' : 'ca-chip--blue'}`}>{c.role === 'co_author' ? 'Co-Author' : c.role}</span>
                                                    <button type="button" className="ca-iconbtn" onClick={() => handleRemoveCollaborator(c.uid)} title="Remove access" aria-label={`Remove ${c.fullName}`}>
                                                        <Trash2 size={15} />
                                                    </button>
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>
                        </div>

                        <div className="lfm-footer">
                            <button type="button" className="lfm-btn lfm-btn--primary" onClick={() => setShowShareModal(false)}>Done</button>
                        </div>
                    </div>
                </div>,
                document.body
            )}

            {/* ── DRAWER: MANAGE TIMELINES ── */}
            {showRunsDrawer && activeContainer && createPortal(
                <CohortRunsDrawer
                    isOpen={showRunsDrawer}
                    onClose={() => setShowRunsDrawer(false)}
                    containerId={selectedContainerId}
                    containerName={activeContainer.title || 'Unknown Package'}
                    containerData={activeContainer}
                    canEdit={canEditActiveContainer}
                    cohorts={cohorts}
                    onLaunchNew={(run: CohortRun) => {
                        setLaunchModalRun(run);
                        setShowLaunchCohortModal(true);
                    }}
                    onAnalyticsClick={(runId) => {
                        setSelectedAnalyticsCohortId(runId);
                        setShowPackageAnalytics(true);
                        setShowRunsDrawer(false);
                    }}
                />,
                document.body
            )}
        </div>
    );
};
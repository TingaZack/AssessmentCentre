// src/pages/FacilitatorDashboard/ModeratorDashboard/ModeratorDashboard.tsx

import React, { useEffect, useState, useMemo, useCallback } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { signOut } from 'firebase/auth';
import { collection, query, where, getDocs, doc, writeBatch } from 'firebase/firestore';
import {
    ArrowRight, ShieldCheck,
    CheckCircle2, FileText,
    Layers, Info, Award, Clock, Activity,
    Scale, AlertTriangle, ShieldAlert,
    LayoutDashboard, UserCircle, Users, Search,
    MessagesSquare, Shuffle, CheckSquare, Square,
    RotateCcw, Loader2, Eye, Lock,
    ChevronLeft, ChevronRight, ArrowUpRight, Save, Target, Sliders
} from 'lucide-react';
import { Sidebar } from '../../../components/dashboard/Sidebar/Sidebar';
import { useStore } from '../../../store/useStore';
import { auth, db } from '../../../lib/firebase';
import { NotificationBell } from '../../../components/common/NotificationBell/NotificationBell';
import { ToastContainer, useToast } from '../../../components/common/Toast/Toast';

import { ModeratorProfileView } from '../ModeratorProfileView/ModeratorProfileView';
import { CommunityHub } from '../../Portfolio/CommunityHub';
import { CohortCard } from '../../../components/views/CohortsView/CohortsView';

type SamplingMode = 'system' | 'manual';
type Tone = 'ok' | 'info' | 'warn' | 'crit' | 'neutral' | 'violet';

interface CohortSamplingConfig {
    mode: SamplingMode;
    targetPercent: number;
    selectedLearnerIds: string[];
    updatedAt?: string;
    updatedBy?: string;
}

interface PendingQATask {
    id: string;
    learnerId: string;
    learnerName: string;
    cohortId: string;
    cohortName: string;
    assessmentId: string;
    title: string;
    status: string;
    gradedAt: string;
    assessorName: string;
    assessorTimeSpent?: number;
    assessorStartedAt?: string;
    appeal?: { status?: string; reason?: string; date?: string };
}

interface VerifiedQATask extends PendingQATask {
    moderatedAt: string;
    moderatorName: string;
    moderationOutcome: string;
}

interface LearnerStat {
    id: string;
    enrollmentId: string;
    fullName: string;
    idNumber: string;
    cohortName: string;
    cohortId: string;
    completedQA: number;
    totalAssessments: number;
    needsQA: number;
    hasAppeal: boolean;
    hasNYC: boolean;
}

const DEFAULT_SAMPLE_PERCENT = 25;
const SAMPLE_SIZE_OPTIONS = [10, 15, 20, 25, 30, 40, 50, 75, 100] as const;
const DEFAULT_PAGE_SIZE = 15;
const SEGMENTS = 24;

const pctOf = (value: number, total: number) =>
    total > 0 ? Math.min(100, Math.round((value / total) * 100)) : 0;

/* ── DESIGN-SYSTEM UI PRIMITIVES ── */

const Skel: React.FC<{ w?: number | string; h?: number | string }> = ({ w = '100%', h = 12 }) => (
    <span className="do-skel" style={{ width: w, height: h }} />
);

const SegmentedMeter: React.FC<{ pct: number; value: number; loading?: boolean }> = ({ pct, value, loading }) => {
    const filled = loading ? 0 : value > 0 ? Math.max(1, Math.round((pct / 100) * SEGMENTS)) : 0;
    return (
        <div className="do-meter" role="img" aria-label={`${pct} percent`}>
            {Array.from({ length: SEGMENTS }).map((_, i) => (
                <span key={i} className={`do-meter__seg ${i < filled ? 'is-on' : ''}`} style={{ ['--i' as any]: i }} />
            ))}
        </div>
    );
};

const ModeratorStatCard: React.FC<{
    index?: number;
    tone: Tone;
    icon: React.ReactNode;
    label: string;
    status: string;
    live?: boolean;
    value: number;
    of?: number;
    ofLabel?: string;
    display?: 'count' | 'percent';
    hint: string;
    loading?: boolean;
    onClick?: () => void;
}> = ({ index = 0, tone, icon, label, status, live, value, of, ofLabel = '', display = 'count', hint, loading, onClick }) => {
    const Tag: any = onClick ? 'button' : 'div';
    const pct = of !== undefined ? pctOf(value, of) : 0;
    const big = display === 'percent' ? `${pct}%` : value.toLocaleString();
    const small = of === undefined
        ? null
        : display === 'percent'
            ? `${value.toLocaleString()} of ${of.toLocaleString()} ${ofLabel}`
            : `of ${of.toLocaleString()} ${ofLabel}`;

    return (
        <Tag
            type={onClick ? 'button' : undefined}
            onClick={onClick}
            className={`do-card do-t-${tone} ${onClick ? 'is-link' : ''}`}
            style={{ ['--i' as any]: index, borderRadius: 0 }}
        >
            <span className="do-card__top">
                <span className="do-card__icon">{icon}</span>
                <span className="do-card__label">{label}</span>
                <span className="do-status">{live && <i className="do-dot" />}{status}</span>
            </span>

            <span className="do-card__figure">
                {loading ? <Skel w={86} h={40} /> : <span className="do-card__value">{big}</span>}
                {small && !loading && <span className="do-card__of">{small}</span>}
            </span>

            <SegmentedMeter pct={pct} value={value} loading={loading} />

            <span className="do-card__foot">
                <span>{loading ? 'Checking…' : hint}</span>
                {onClick && <span className="do-card__go">Filter <ArrowUpRight size={13} /></span>}
            </span>
        </Tag>
    );
};

export const ModeratorDashboard: React.FC = () => {
    const navigate = useNavigate();
    const location = useLocation();
    const store = useStore();
    const toast = useToast();

    const [currentNav, setCurrentNav] = useState<'dashboard' | 'appeals' | 'history' | 'cohorts' | 'profile' | 'community'>(
        (location.state as any)?.activeTab ||
        (new URLSearchParams(location.search).get('tab') as any) ||
        'dashboard'
    );
    const [showDiagnostics, setShowDiagnostics] = useState(false);
    const [pendingTasks, setPendingTasks] = useState<PendingQATask[]>([]);
    const [moderatedTasks, setModeratedTasks] = useState<VerifiedQATask[]>([]);
    const [historySearchTerm, setHistorySearchTerm] = useState('');
    const [totalGradedPool, setTotalGradedPool] = useState(0);
    const [totalModeratedPool, setTotalModeratedPool] = useState(0);
    const [submissionRefsByLearner, setSubmissionRefsByLearner] = useState<Record<string, string[]>>({});
    const [learnerStats, setLearnerStats] = useState<LearnerStat[]>([]);
    const [loadingTasks, setLoadingTasks] = useState(true);
    const [savingSample, setSavingSample] = useState(false);

    // Saved vs Draft QA Sampling state (commits on explicit "Save Focus Sample" click)
    const [savedSamplingByCohort, setSavedSamplingByCohort] = useState<Record<string, CohortSamplingConfig>>({});
    const [draftSamplingByCohort, setDraftSamplingByCohort] = useState<Record<string, CohortSamplingConfig>>({});

    // Registry & Queue Filters
    const [selectedCohortFilter, setSelectedCohortFilter] = useState<string>('all');
    const [searchTerm, setSearchTerm] = useState('');
    const [registryFilter, setRegistryFilter] = useState<'all' | 'selected' | 'unselected'>('all');
    const [currentPage, setCurrentPage] = useState(1);

    const [queueSearchTerm, setQueueSearchTerm] = useState('');
    const [filterAppealsOnly, setFilterAppealsOnly] = useState(false);

    // Sync URL ?tab= when arriving from deep links
    useEffect(() => {
        const tabParam = new URLSearchParams(location.search).get('tab');
        if (
            tabParam &&
            ['dashboard', 'appeals', 'history', 'cohorts', 'profile', 'community'].includes(tabParam)
        ) {
            setCurrentNav(tabParam as any);
        }
    }, [location.search]);

    // ── 1. Initial data sync ─────────────────────────────────────────────────
    useEffect(() => {
        store.fetchCohorts();
        store.fetchStaff();
        store.fetchLearners();
    }, []);

    // ── 2. ID bridge & Role logic ────────────────────────────────────────────
    const isAdmin = store.user?.role === 'admin' || (store.user as any)?.isSuperAdmin;

    const myStaffProfile = store.staff.find(s =>
        s.authUid === store.user?.uid ||
        s.email === store.user?.email ||
        s.id === store.user?.uid
    );

    const myCohorts = useMemo(
        () =>
            store.cohorts.filter(c =>
                isAdmin
                    ? !c.isArchived
                    : c.moderatorId === store.user?.uid ||
                    c.moderatorId === myStaffProfile?.id ||
                    (c as any).moderatorEmail === store.user?.email
            ),
        [store.cohorts, isAdmin, store.user?.uid, store.user?.email, myStaffProfile?.id]
    );

    const myCohortIds = useMemo(() => myCohorts.map(c => c.id), [myCohorts]);
    const hasMultipleCohorts = myCohorts.length > 1;

    // Hydrate saved & draft sampling configurations from cohort documents
    useEffect(() => {
        if (myCohorts.length === 0) return;

        setSavedSamplingByCohort(prev => {
            const next = { ...prev };
            myCohorts.forEach((c: any) => {
                if (!next[c.id]) {
                    next[c.id] = {
                        mode: c.moderationMode === 'manual' ? 'manual' : 'system',
                        targetPercent:
                            typeof c.moderationSamplePercent === 'number' && c.moderationSamplePercent > 0
                                ? c.moderationSamplePercent
                                : DEFAULT_SAMPLE_PERCENT,
                        selectedLearnerIds: Array.isArray(c.moderatedSampleLearnerIds)
                            ? c.moderatedSampleLearnerIds
                            : [],
                        updatedAt: c.moderationSampleUpdatedAt,
                        updatedBy: c.moderationSampleUpdatedBy,
                    };
                }
            });
            return next;
        });

        setDraftSamplingByCohort(prev => {
            const next = { ...prev };
            myCohorts.forEach((c: any) => {
                if (!next[c.id]) {
                    next[c.id] = {
                        mode: c.moderationMode === 'manual' ? 'manual' : 'system',
                        targetPercent:
                            typeof c.moderationSamplePercent === 'number' && c.moderationSamplePercent > 0
                                ? c.moderationSamplePercent
                                : DEFAULT_SAMPLE_PERCENT,
                        selectedLearnerIds: Array.isArray(c.moderatedSampleLearnerIds)
                            ? [...c.moderatedSampleLearnerIds]
                            : [],
                        updatedAt: c.moderationSampleUpdatedAt,
                        updatedBy: c.moderationSampleUpdatedBy,
                    };
                }
            });
            return next;
        });
    }, [myCohorts]);

    // ── 3. QA Queue & Stats (Fetches graded, appealed, and moderated) ────────
    useEffect(() => {
        const fetchTasksAndStats = async () => {
            if (!store.user?.uid) return;
            if (store.cohorts.length === 0) return;

            if (!isAdmin && myCohortIds.length === 0) {
                setLoadingTasks(false);
                return;
            }

            try {
                const snap = await getDocs(
                    query(
                        collection(db, 'learner_submissions'),
                        where('status', 'in', ['graded', 'appealed', 'moderated'])
                    )
                );

                const tasks: PendingQATask[] = [];
                const verifiedHistory: VerifiedQATask[] = [];
                const lStatsMap: Record<string, LearnerStat> = {};
                const lookupMap: Record<string, string> = {};
                const subRefsMap: Record<string, string[]> = {};
                let totalPool = 0;
                let moderatedPool = 0;

                store.learners.forEach(l => {
                    if (isAdmin || (l.cohortId && myCohortIds.includes(l.cohortId))) {
                        const cName = store.cohorts.find(c => c.id === l.cohortId)?.name || 'Unknown Class';
                        lStatsMap[l.id] = {
                            id: l.id,
                            enrollmentId: l.enrollmentId || l.id,
                            fullName: l.fullName,
                            idNumber: l.idNumber || 'N/A',
                            cohortName: cName,
                            cohortId: l.cohortId || 'Unassigned',
                            completedQA: 0,
                            totalAssessments: 0,
                            needsQA: 0,
                            hasAppeal: false,
                            hasNYC: false,
                        };

                        lookupMap[l.id] = l.id;
                        if (l.idNumber) lookupMap[l.idNumber] = l.id;
                        if (l.enrollmentId) lookupMap[l.enrollmentId] = l.id;
                        if (l.authUid) lookupMap[l.authUid] = l.id;
                        if (l.uid) lookupMap[l.uid] = l.id;
                        if (l.id.includes('_')) {
                            const splitPart = l.id.split('_').pop();
                            if (splitPart) lookupMap[splitPart] = l.id;
                        }
                    }
                });

                snap.docs.forEach(docSnap => {
                    const data = docSnap.data();
                    const subCohortId = data.cohortId;

                    const submissionLearnerId = data.learnerId || data.authUid || data.uid;
                    let actualLearnerId = lookupMap[submissionLearnerId];

                    if (!actualLearnerId && (isAdmin || (subCohortId && myCohortIds.includes(subCohortId)))) {
                        actualLearnerId = submissionLearnerId;
                        lookupMap[actualLearnerId] = actualLearnerId;

                        const tempName =
                            data.learnerDeclaration?.learnerName ||
                            data.learnerName ||
                            data.fullName ||
                            'Unknown Learner';
                        lStatsMap[actualLearnerId] = {
                            id: actualLearnerId,
                            enrollmentId: data.enrollmentId || actualLearnerId,
                            fullName: tempName,
                            idNumber: 'N/A',
                            cohortName: store.cohorts.find(c => c.id === subCohortId)?.name || 'Unknown Class',
                            cohortId: subCohortId || 'Unassigned',
                            completedQA: 0,
                            totalAssessments: 0,
                            needsQA: 0,
                            hasAppeal: false,
                            hasNYC: false,
                        };
                    }

                    if (!actualLearnerId || !lStatsMap[actualLearnerId]) return;

                    const currentStatus = String(data.status || '').toLowerCase();
                    const compStr = String(data.competency || '').toUpperCase();

                    if (isAdmin || (subCohortId && myCohortIds.includes(subCohortId))) {
                        totalPool += 1;
                        if (!subRefsMap[actualLearnerId]) subRefsMap[actualLearnerId] = [];
                        subRefsMap[actualLearnerId].push(docSnap.id);

                        lStatsMap[actualLearnerId].totalAssessments += 1;
                        if (currentStatus === 'moderated') {
                            moderatedPool += 1;
                            lStatsMap[actualLearnerId].completedQA += 1;

                            const learnerName =
                                store.learners.find(l => l.id === actualLearnerId)?.fullName ||
                                data.learnerDeclaration?.learnerName ||
                                data.learnerName ||
                                'Unknown Learner';
                            const cName =
                                store.cohorts.find(c => c.id === (subCohortId || lStatsMap[actualLearnerId].cohortId))
                                    ?.name || 'Unknown Class';

                            verifiedHistory.push({
                                id: docSnap.id,
                                learnerId: actualLearnerId,
                                learnerName,
                                cohortId: subCohortId || lStatsMap[actualLearnerId].cohortId,
                                cohortName: cName,
                                assessmentId: data.assessmentId,
                                title: data.title || 'Untitled Assessment',
                                status: currentStatus,
                                gradedAt: data.grading?.gradedAt || data.updatedAt || new Date().toISOString(),
                                assessorName: data.grading?.assessorName || 'Unknown Assessor',
                                moderatedAt: data.moderation?.moderatedAt || data.updatedAt || new Date().toISOString(),
                                moderatorName: data.moderation?.moderatorName || store.user?.fullName || 'Moderator',
                                moderationOutcome:
                                    data.moderation?.decision || data.moderation?.outcome || 'Upheld / Verified',
                            });
                        }
                        if (['graded', 'appealed'].includes(currentStatus)) {
                            lStatsMap[actualLearnerId].needsQA += 1;
                        }
                        if (currentStatus === 'appealed' || data.appeal?.status === 'pending') {
                            lStatsMap[actualLearnerId].hasAppeal = true;
                        }
                        if (['NYC', 'DEV', '1', '2'].includes(compStr)) {
                            lStatsMap[actualLearnerId].hasNYC = true;
                        }

                        if (['graded', 'appealed'].includes(currentStatus)) {
                            const learnerName =
                                store.learners.find(l => l.id === actualLearnerId)?.fullName ||
                                data.learnerDeclaration?.learnerName ||
                                data.learnerName ||
                                'Unknown Learner';
                            const cName =
                                store.cohorts.find(c => c.id === (subCohortId || lStatsMap[actualLearnerId].cohortId))
                                    ?.name || 'Unknown Class';

                            tasks.push({
                                id: docSnap.id,
                                learnerId: actualLearnerId,
                                learnerName,
                                cohortId: subCohortId || lStatsMap[actualLearnerId].cohortId,
                                cohortName: cName,
                                assessmentId: data.assessmentId,
                                title: data.title || 'Untitled Assessment',
                                status: currentStatus,
                                gradedAt: data.grading?.gradedAt || data.updatedAt || new Date().toISOString(),
                                assessorName: data.grading?.assessorName || 'Unknown Assessor',
                                assessorTimeSpent: data.grading?.assessorTimeSpent,
                                assessorStartedAt: data.grading?.assessorStartedAt,
                                appeal: data.appeal,
                            });
                        }
                    }
                });

                tasks.sort((a, b) => new Date(a.gradedAt).getTime() - new Date(b.gradedAt).getTime());
                verifiedHistory.sort((a, b) => new Date(b.moderatedAt).getTime() - new Date(a.moderatedAt).getTime());

                setPendingTasks(tasks);
                setModeratedTasks(verifiedHistory);
                setTotalGradedPool(totalPool);
                setTotalModeratedPool(moderatedPool);
                setSubmissionRefsByLearner(subRefsMap);
                setLearnerStats(
                    Object.values(lStatsMap).sort(
                        (a, b) => b.needsQA - a.needsQA || a.fullName.localeCompare(b.fullName)
                    )
                );
            } catch (err) {
                console.error('Error fetching QA queue:', err);
            } finally {
                setLoadingTasks(false);
            }
        };

        fetchTasksAndStats();
    }, [store.user?.uid, store.user?.fullName, myCohortIds.length, store.cohorts.length, store.learners.length, isAdmin]);

    // ── 4. Draft vs Saved Sampling Sets, Threshold Caps & Dirty Check ────────
    const savedSelectedIdSet = useMemo(() => {
        const set = new Set<string>();
        Object.values(savedSamplingByCohort).forEach(cfg => {
            (cfg.selectedLearnerIds || []).forEach(id => set.add(id));
        });
        return set;
    }, [savedSamplingByCohort]);

    const draftSelectedIdSet = useMemo(() => {
        const set = new Set<string>();
        Object.values(draftSamplingByCohort).forEach(cfg => {
            (cfg.selectedLearnerIds || []).forEach(id => set.add(id));
        });
        return set;
    }, [draftSamplingByCohort]);

    const cohortThresholdMap = useMemo(() => {
        const map: Record<
            string,
            { total: number; selected: number; targetCount: number; targetPercent: number; isFull: boolean }
        > = {};

        myCohorts.forEach(c => {
            const cohortLearners = learnerStats.filter(l => l.cohortId === c.id);
            const total = cohortLearners.length;
            const cfg = draftSamplingByCohort[c.id];
            const targetPercent = cfg?.targetPercent || DEFAULT_SAMPLE_PERCENT;
            const targetCount = total > 0 ? Math.max(1, Math.ceil((total * targetPercent) / 100)) : 0;
            const validIds = new Set(cohortLearners.map(l => l.id));
            const selected = (cfg?.selectedLearnerIds || []).filter(id => validIds.has(id)).length;

            map[c.id] = {
                total,
                selected,
                targetCount,
                targetPercent,
                isFull: total > 0 && selected >= targetCount,
            };
        });

        return map;
    }, [myCohorts, learnerStats, draftSamplingByCohort]);

    const hasUnsavedChanges = useMemo(() => {
        const cohortKeys = new Set([
            ...Object.keys(savedSamplingByCohort),
            ...Object.keys(draftSamplingByCohort),
        ]);
        for (const cid of cohortKeys) {
            const savedCfg = savedSamplingByCohort[cid];
            const draftCfg = draftSamplingByCohort[cid];
            if (
                (savedCfg?.targetPercent || DEFAULT_SAMPLE_PERCENT) !==
                (draftCfg?.targetPercent || DEFAULT_SAMPLE_PERCENT)
            ) {
                return true;
            }
            const savedIds = [...(savedCfg?.selectedLearnerIds || [])].sort();
            const draftIds = [...(draftCfg?.selectedLearnerIds || [])].sort();
            if (savedIds.length !== draftIds.length) return true;
            for (let i = 0; i < savedIds.length; i++) {
                if (savedIds[i] !== draftIds[i]) return true;
            }
        }
        return false;
    }, [savedSamplingByCohort, draftSamplingByCohort]);

    const computeSystemSampleForCohort = useCallback(
        (cohortId: string, targetPercent: number): string[] => {
            const cohortLearners = learnerStats.filter(l => l.cohortId === cohortId);
            if (cohortLearners.length === 0) return [];

            const targetCount = Math.max(1, Math.ceil((cohortLearners.length * targetPercent) / 100));

            const mandatory = cohortLearners.filter(l => l.hasAppeal || l.completedQA > 0);
            const selected = new Set<string>(mandatory.slice(0, targetCount).map(l => l.id));

            const shuffle = <T,>(arr: T[]): T[] => {
                const copy = [...arr];
                for (let i = copy.length - 1; i > 0; i--) {
                    const j = Math.floor(Math.random() * (i + 1));
                    [copy[i], copy[j]] = [copy[j], copy[i]];
                }
                return copy;
            };

            const withGradedWork = shuffle(
                cohortLearners.filter(l => !selected.has(l.id) && l.totalAssessments > 0)
            );
            const withoutGradedWork = shuffle(
                cohortLearners.filter(l => !selected.has(l.id) && l.totalAssessments === 0)
            );

            for (const candidate of [...withGradedWork, ...withoutGradedWork]) {
                if (selected.size >= targetCount) break;
                selected.add(candidate.id);
            }

            return Array.from(selected);
        },
        [learnerStats]
    );

    const activeTargetPercent = useMemo(() => {
        if (selectedCohortFilter !== 'all') {
            return draftSamplingByCohort[selectedCohortFilter]?.targetPercent || DEFAULT_SAMPLE_PERCENT;
        }
        const firstCohortId = myCohorts[0]?.id;
        return (firstCohortId && draftSamplingByCohort[firstCohortId]?.targetPercent) || DEFAULT_SAMPLE_PERCENT;
    }, [selectedCohortFilter, draftSamplingByCohort, myCohorts]);

    const handleChangeSamplePercent = (newPercent: number) => {
        const targetCohorts =
            selectedCohortFilter === 'all'
                ? myCohorts
                : myCohorts.filter(c => c.id === selectedCohortFilter);

        setDraftSamplingByCohort(prev => {
            const next = { ...prev };
            targetCohorts.forEach(c => {
                const existing = next[c.id] || {
                    mode: 'manual',
                    targetPercent: DEFAULT_SAMPLE_PERCENT,
                    selectedLearnerIds: [],
                };
                next[c.id] = {
                    ...existing,
                    targetPercent: newPercent,
                };
            });
            return next;
        });
    };

    const handleAutoSelectDraft = () => {
        const targetCohorts =
            selectedCohortFilter === 'all'
                ? myCohorts
                : myCohorts.filter(c => c.id === selectedCohortFilter);

        if (targetCohorts.length === 0) {
            toast.warning('No assigned cohorts available to sample.');
            return;
        }

        let totalPicked = 0;
        setDraftSamplingByCohort(prev => {
            const next = { ...prev };
            targetCohorts.forEach(c => {
                const pct = next[c.id]?.targetPercent || DEFAULT_SAMPLE_PERCENT;
                const pickedIds = computeSystemSampleForCohort(c.id, pct);
                totalPicked += pickedIds.length;
                next[c.id] = {
                    mode: 'system',
                    targetPercent: pct,
                    selectedLearnerIds: pickedIds,
                };
            });
            return next;
        });

        toast.info(
            `Selected ${totalPicked} learner${totalPicked === 1 ? '' : 's'} (${activeTargetPercent}%). Click "Save Focus Sample" to lock in.`
        );
    };

    const handleToggleDraftLearner = (learner: LearnerStat) => {
        const cid = learner.cohortId;
        const thresholdInfo = cohortThresholdMap[cid];
        const isAlreadySelected = draftSelectedIdSet.has(learner.id);

        if (!isAlreadySelected && thresholdInfo?.isFull) {
            toast.warning(
                `Sample threshold reached (${thresholdInfo.selected}/${thresholdInfo.targetCount} learners at ${thresholdInfo.targetPercent}%). Deselect a learner or increase Sample Size.`
            );
            return;
        }

        setDraftSamplingByCohort(prev => {
            const existing = prev[cid] || {
                mode: 'manual',
                targetPercent: activeTargetPercent,
                selectedLearnerIds: [],
            };
            const currentSet = new Set(existing.selectedLearnerIds);
            if (currentSet.has(learner.id)) {
                currentSet.delete(learner.id);
            } else {
                currentSet.add(learner.id);
            }
            return {
                ...prev,
                [cid]: {
                    ...existing,
                    mode: 'manual',
                    selectedLearnerIds: Array.from(currentSet),
                },
            };
        });
    };

    const handleClearDraftSelection = () => {
        const targetCohorts =
            selectedCohortFilter === 'all'
                ? myCohorts
                : myCohorts.filter(c => c.id === selectedCohortFilter);

        setDraftSamplingByCohort(prev => {
            const next = { ...prev };
            targetCohorts.forEach(c => {
                const existing = next[c.id] || {
                    mode: 'manual',
                    targetPercent: activeTargetPercent,
                    selectedLearnerIds: [],
                };
                next[c.id] = {
                    ...existing,
                    mode: 'manual',
                    selectedLearnerIds: [],
                };
            });
            return next;
        });
    };

    const handleSaveFocusSample = async () => {
        if (savingSample) return;
        setSavingSample(true);

        const nowIso = new Date().toISOString();
        const moderatorLabel = store.user?.fullName || store.user?.email || 'Moderator';

        try {
            const batch = writeBatch(db);
            const committedSnapshot: Record<string, CohortSamplingConfig> = {};

            Object.entries(draftSamplingByCohort).forEach(([cohortId, cfg]) => {
                const enriched: CohortSamplingConfig = {
                    ...cfg,
                    updatedAt: nowIso,
                    updatedBy: moderatorLabel,
                };
                committedSnapshot[cohortId] = enriched;

                if (cohortId && cohortId !== 'Unassigned') {
                    batch.update(doc(db, 'cohorts', cohortId), {
                        moderationMode: cfg.mode,
                        moderationSamplePercent: cfg.targetPercent,
                        moderatedSampleLearnerIds: cfg.selectedLearnerIds,
                        moderationSampleUpdatedAt: nowIso,
                        moderationSampleUpdatedBy: moderatorLabel,
                    });
                }

                const cohortLearners = learnerStats.filter(l => l.cohortId === cohortId);
                const selectedSet = new Set(cfg.selectedLearnerIds);

                cohortLearners.forEach(l => {
                    const isSampled = selectedSet.has(l.id);
                    const subIds = submissionRefsByLearner[l.id] || [];
                    subIds.forEach(subId => {
                        batch.update(doc(db, 'learner_submissions', subId), {
                            selectedForModeration: isSampled,
                            moderationSampleMode: cfg.mode,
                        });
                    });
                });
            });

            await batch.commit();
            setSavedSamplingByCohort(committedSnapshot);

            const totalSaved = Object.values(committedSnapshot).reduce(
                (sum, cfg) => sum + (cfg.selectedLearnerIds?.length || 0),
                0
            );
            toast.success(
                totalSaved > 0
                    ? `Focus sample saved (${totalSaved} learner${totalSaved === 1 ? '' : 's'}) — showing selected learners only.`
                    : 'Focus sample cleared.'
            );
        } catch (err: any) {
            console.error('Failed to save QA moderation sample:', err);
            toast.error(`Could not save QA sample: ${err?.message || 'Permission or network error'}`);
        } finally {
            setSavingSample(false);
        }
    };

    // Scoped learners & metrics
    const scopedLearners = useMemo(() => {
        if (selectedCohortFilter === 'all') return learnerStats;
        return learnerStats.filter(l => l.cohortId === selectedCohortFilter);
    }, [learnerStats, selectedCohortFilter]);

    const draftSelectedCount = useMemo(
        () => scopedLearners.filter(l => draftSelectedIdSet.has(l.id)).length,
        [scopedLearners, draftSelectedIdSet]
    );

    const savedSelectedCount = useMemo(
        () => scopedLearners.filter(l => savedSelectedIdSet.has(l.id)).length,
        [scopedLearners, savedSelectedIdSet]
    );

    const draftSamplePercent =
        scopedLearners.length > 0 ? Math.round((draftSelectedCount / scopedLearners.length) * 100) : 0;

    const targetLearnerCount = useMemo(() => {
        if (selectedCohortFilter !== 'all') {
            return cohortThresholdMap[selectedCohortFilter]?.targetCount || 0;
        }
        return myCohorts.reduce((sum, c) => sum + (cohortThresholdMap[c.id]?.targetCount || 0), 0);
    }, [selectedCohortFilter, cohortThresholdMap, myCohorts]);

    const isDraftTargetMet = scopedLearners.length > 0 && draftSelectedCount >= targetLearnerCount;
    const isOverTarget = scopedLearners.length > 0 && draftSelectedCount > targetLearnerCount;

    const handleLogout = async () => {
        try {
            await signOut(auth);
            navigate('/login');
        } catch (err) {
            console.error('Logout failed', err);
        }
    };

    const getStaffName = (id: string) =>
        store.staff.find(s => s.id === id)?.fullName || 'Unassigned';

    const formatTimeSpent = (seconds?: number) => {
        if (seconds === undefined || seconds === null) return '—';
        const m = Math.floor(seconds / 60);
        if (m === 0) return '< 1m';
        const h = Math.floor(m / 60);
        if (h > 0) {
            const remM = m % 60;
            return `${h}h ${remM}m`;
        }
        return `${m}m`;
    };

    const formatCalendarSpread = (startStr?: string, endStr?: string) => {
        if (!startStr || !endStr) return null;
        const start = new Date(startStr).getTime();
        const end = new Date(endStr).getTime();
        const diffHours = (end - start) / (1000 * 60 * 60);

        if (diffHours < 24) {
            if (diffHours < 1) return '< 1 hr';
            return `${Math.floor(diffHours)} hrs`;
        }
        return `${Math.floor(diffHours / 24)} days`;
    };

    // All open appeals across assigned cohorts (for sidebar alert badge & Appeals tab)
    const allOpenAppeals = useMemo(
        () =>
            pendingTasks.filter(
                t =>
                    (selectedCohortFilter === 'all' || t.cohortId === selectedCohortFilter) &&
                    (t.status === 'appealed' || t.appeal?.status === 'pending')
            ),
        [pendingTasks, selectedCohortFilter]
    );

    // Focus-scoped appeals count (for KPI card on QA Queue tab)
    const appealedTasksCount = useMemo(
        () => allOpenAppeals.filter(t => savedSelectedIdSet.has(t.learnerId)).length,
        [allOpenAppeals, savedSelectedIdSet]
    );

    // Derived Queue Items — Strictly ONLY learners in savedSelectedIdSet; hide everything else
    const displayedTasks = useMemo(() => {
        if (savedSelectedIdSet.size === 0) return [];

        const q = queueSearchTerm.trim().toLowerCase();
        return pendingTasks.filter(t => {
            if (!savedSelectedIdSet.has(t.learnerId)) {
                return false;
            }
            if (selectedCohortFilter !== 'all' && t.cohortId !== selectedCohortFilter) {
                return false;
            }
            const isAppeal = t.status === 'appealed' || t.appeal?.status === 'pending';
            if (filterAppealsOnly && !isAppeal) {
                return false;
            }
            if (q) {
                const hit =
                    t.learnerName.toLowerCase().includes(q) ||
                    t.title.toLowerCase().includes(q) ||
                    t.assessorName.toLowerCase().includes(q) ||
                    t.cohortName.toLowerCase().includes(q);
                if (!hit) return false;
            }
            return true;
        });
    }, [pendingTasks, savedSelectedIdSet, selectedCohortFilter, filterAppealsOnly, queueSearchTerm]);

    // Filtered & Paginated Learners for Registry Table
    const filteredLearners = useMemo(() => {
        let list = scopedLearners;
        if (registryFilter === 'selected') {
            list = list.filter(l => draftSelectedIdSet.has(l.id));
        } else if (registryFilter === 'unselected') {
            list = list.filter(l => !draftSelectedIdSet.has(l.id));
        }
        if (searchTerm.trim()) {
            const term = searchTerm.toLowerCase();
            list = list.filter(
                l =>
                    l.fullName.toLowerCase().includes(term) ||
                    l.idNumber.toLowerCase().includes(term) ||
                    l.cohortName.toLowerCase().includes(term)
            );
        }
        return list;
    }, [scopedLearners, registryFilter, draftSelectedIdSet, searchTerm]);

    useEffect(() => {
        setCurrentPage(1);
    }, [selectedCohortFilter, registryFilter, searchTerm]);

    const totalPages = Math.max(1, Math.ceil(filteredLearners.length / DEFAULT_PAGE_SIZE));
    const safePage = Math.min(currentPage, totalPages);
    const paginatedLearners = useMemo(() => {
        const start = (safePage - 1) * DEFAULT_PAGE_SIZE;
        return filteredLearners.slice(start, start + DEFAULT_PAGE_SIZE);
    }, [filteredLearners, safePage]);

    const rangeStart = filteredLearners.length === 0 ? 0 : (safePage - 1) * DEFAULT_PAGE_SIZE + 1;
    const rangeEnd = Math.min(safePage * DEFAULT_PAGE_SIZE, filteredLearners.length);

    const pageTitle: Record<string, string> = {
        dashboard: isAdmin ? 'Global QA & Appeals Centre' : 'Internal QA Moderation',
        appeals: 'Appeals & Dispute Resolution',
        history: 'Moderation Audit Log',
        cohorts: 'My Assigned QA Classes',
        profile: 'Compliance Profile',
        community: 'Cohort Community Hub',
    };
    const PageIcon =
        currentNav === 'dashboard'
            ? LayoutDashboard
            : currentNav === 'appeals'
                ? Scale
                : currentNav === 'history'
                    ? ShieldCheck
                    : currentNav === 'cohorts'
                        ? Layers
                        : currentNav === 'community'
                            ? MessagesSquare
                            : UserCircle;

    const dateLabel = useMemo(
        () => new Date().toLocaleDateString('en-ZA', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }),
        []
    );

    return (
        <div
            className="admin-layout"
            style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, display: 'flex' }}
        >
            <ToastContainer toasts={toast.toasts} onClose={toast.closeToast} />

            <Sidebar
                role={store.user?.role}
                currentNav={currentNav}
                setCurrentNav={setCurrentNav as any}
                onLogout={handleLogout}
                alerts={{ appeals: allOpenAppeals.length }}
            />

            <main
                className="main-wrapper"
                style={{
                    flex: 1,
                    minWidth: 0,
                    height: '100vh',
                    display: 'flex',
                    flexDirection: 'column',
                    overflowY: currentNav === 'community' ? 'hidden' : 'auto',
                    background: 'var(--do-canvas, var(--mlab-bg))',
                }}
            >
                <div
                    className="do-page do-dir-page"
                    style={{
                        padding: 0,
                        flex: 1,
                        minHeight: currentNav === 'community' ? 0 : '100%',
                        height: currentNav === 'community' ? '100%' : undefined,
                        display: 'flex',
                        flexDirection: 'column',
                    }}
                >
                    {/* ── LAYER 1 · HERO (Hidden on Community tab since CommunityHub renders its own hero) ── */}
                    {currentNav !== 'community' && (
                        <header className="do-hero">
                            <div className="do-hero__left">
                                <div className="do-hero__icon">
                                    <PageIcon size={28} />
                                </div>
                                <div>
                                    <span className="do-hero__eyebrow">
                                        {isAdmin ? 'Quality Assurance · Admin Bypass' : 'Quality Assurance · Moderator'}
                                    </span>
                                    <h1 className="do-hero__title">{pageTitle[currentNav]}</h1>
                                    <p className="do-hero__sub">
                                        Practitioner: {store.user?.fullName || 'Unknown User'} — Choose your sample size, select learners up to the threshold, and save your focus.
                                    </p>
                                </div>
                            </div>

                            <div className="do-hero__right">
                                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                                    <span className="do-hero__date">{dateLabel}</span>
                                    <NotificationBell />
                                </div>
                                <span className={`do-pill ${loadingTasks ? '' : allOpenAppeals.length > 0 ? 'is-warn' : 'is-ok'}`}>
                                    {loadingTasks ? (
                                        <>
                                            <Activity size={13} /> Checking QA queues…
                                        </>
                                    ) : allOpenAppeals.length > 0 ? (
                                        <>
                                            <AlertTriangle size={13} /> {allOpenAppeals.length} active appeal{allOpenAppeals.length !== 1 ? 's' : ''} require review
                                        </>
                                    ) : savedSelectedIdSet.size > 0 ? (
                                        <>
                                            <Target size={13} /> Focus locked: {savedSelectedCount} learner{savedSelectedCount !== 1 ? 's' : ''}
                                        </>
                                    ) : (
                                        <>
                                            <Target size={13} /> Select & save sample to begin
                                        </>
                                    )}
                                </span>
                            </div>
                        </header>
                    )}

                    {/* ── LAYER 2 · FLOATING KPI CARDS ── */}
                    {currentNav === 'dashboard' && (
                        <section className="do-actions" aria-label="Quality Assurance Key Metrics">
                            <ModeratorStatCard
                                index={0}
                                tone={isOverTarget ? 'warn' : isDraftTargetMet ? 'ok' : draftSelectedCount > 0 ? 'info' : 'warn'}
                                icon={<CheckSquare size={18} />}
                                label={`${activeTargetPercent}% QA Sample`}
                                status={
                                    isOverTarget
                                        ? `Over cap (${targetLearnerCount})`
                                        : isDraftTargetMet
                                            ? 'Threshold reached'
                                            : `Target ${targetLearnerCount}`
                                }
                                value={draftSelectedCount}
                                of={scopedLearners.length}
                                ofLabel="learners"
                                display="percent"
                                hint={
                                    hasUnsavedChanges
                                        ? 'Unsaved selection — click Save Focus Sample'
                                        : savedSelectedCount > 0
                                            ? 'Saved focus sample active'
                                            : 'Select learners below to set focus'
                                }
                                loading={loadingTasks}
                            />
                            <ModeratorStatCard
                                index={1}
                                tone={displayedTasks.length > 0 ? 'info' : 'ok'}
                                icon={<ShieldCheck size={18} />}
                                label="My Focus Queue"
                                status={
                                    savedSelectedIdSet.size === 0
                                        ? 'No focus saved'
                                        : displayedTasks.length > 0
                                            ? 'Awaiting QA'
                                            : 'All clear'
                                }
                                live={displayedTasks.length > 0}
                                value={displayedTasks.length}
                                of={totalGradedPool}
                                ofLabel="graded scripts"
                                hint={`${totalModeratedPool} verified across ${myCohorts.length} cohort${myCohorts.length !== 1 ? 's' : ''}`}
                                loading={loadingTasks}
                            />
                            <ModeratorStatCard
                                index={2}
                                tone={appealedTasksCount > 0 ? 'crit' : 'ok'}
                                icon={<Scale size={18} />}
                                label="Focus Appeals"
                                status={appealedTasksCount > 0 ? 'Needs review' : 'None open'}
                                value={appealedTasksCount}
                                of={displayedTasks.length}
                                ofLabel="focus scripts"
                                hint={
                                    filterAppealsOnly
                                        ? 'Showing appeals only (click to reset)'
                                        : 'Appeals within your saved focus sample'
                                }
                                loading={loadingTasks}
                                onClick={() => setFilterAppealsOnly(prev => !prev)}
                            />
                        </section>
                    )}

                    {/* ── LAYER 3 · MAIN WORKSPACE BODY ── */}
                    {currentNav === 'community' ? (
                        <div className="animate-fade-in md-community-fullheight">
                            <style>{`
                                .md-community-fullheight {
                                    flex: 1;
                                    min-height: 0;
                                    height: 100%;
                                    display: flex;
                                    flex-direction: column;
                                }
                                .md-community-fullheight > * {
                                    flex: 1 1 auto !important;
                                    height: 100% !important;
                                    max-height: 100% !important;
                                    min-height: 0 !important;
                                }
                            `}</style>
                            <CommunityHub
                                cohortId={myCohorts[0]?.id || ''}
                                user={{
                                    uid: store.user?.uid || '',
                                    fullName: store.user?.fullName || 'Moderator',
                                    role: store.user?.role || 'moderator',
                                }}
                                cohorts={myCohorts}
                            />
                        </div>
                    ) : (
                        <div
                            style={{
                                padding: currentNav === 'dashboard' ? '0 1.5rem 2.5rem' : '1.75rem 1.5rem 2.5rem',
                                display: 'flex',
                                flexDirection: 'column',
                                gap: '2.25rem',
                            }}
                        >
                            {/* ── Diagnostic console ── */}
                            {showDiagnostics && (
                                <div className="do-panel do-t-info" style={{ borderLeft: '4px solid var(--do-ink)' }}>
                                    <div className="do-panel__head">
                                        <h3>
                                            <Info size={16} /> System Identity Bridge
                                        </h3>
                                        <button
                                            type="button"
                                            className="do-btn do-btn--outline do-btn--xs"
                                            onClick={() => setShowDiagnostics(false)}
                                        >
                                            Close
                                        </button>
                                    </div>
                                    <div className="do-panel__body" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '12px' }}>
                                        <div className="do-modal__subject">
                                            <span>Auth UID</span>
                                            <strong style={{ fontFamily: 'monospace', fontSize: '0.8rem' }}>{store.user?.uid}</strong>
                                        </div>
                                        <div className="do-modal__subject">
                                            <span>Staff ID</span>
                                            <strong style={{ fontFamily: 'monospace', fontSize: '0.8rem' }}>{myStaffProfile?.id || 'Not Linked'}</strong>
                                        </div>
                                        <div className="do-modal__subject">
                                            <span>Assigned QA Cohort IDs</span>
                                            <strong style={{ fontFamily: 'monospace', fontSize: '0.8rem' }}>
                                                {myCohortIds.length > 0 ? myCohortIds.join(', ') : 'None'}
                                            </strong>
                                        </div>
                                    </div>
                                </div>
                            )}

                            {/* ════════════════════════════════════════
                                TAB 1 — SAMPLE REGISTRY ON TOP + STRICT FOCUS QUEUE BELOW
                            ════════════════════════════════════════ */}
                            {currentNav === 'dashboard' && (
                                <>
                                    {/* ── 1. COHORT LEARNER SAMPLE REGISTRY (TOP) ── */}
                                    <section className="do-section" style={{ marginBottom: 0 }}>
                                        <header className="do-section__head">
                                            <h2>Cohort Learner Sample Registry</h2>
                                            <p>Select your sample size percentage, pick learners up to the threshold, and save to lock your focus.</p>
                                        </header>

                                        <div className="do-panel">
                                            <div className="do-panel__head" style={{ flexWrap: 'wrap' }}>
                                                <h3>
                                                    <Users size={16} /> Cohort Learner Sample Registry
                                                </h3>
                                                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                                                    <span
                                                        className={`do-status ${isOverTarget
                                                            ? 'do-t-crit'
                                                            : isDraftTargetMet
                                                                ? 'do-t-ok'
                                                                : 'do-t-warn'
                                                            }`}
                                                    >
                                                        {isDraftTargetMet && <i className="do-dot" />}
                                                        {draftSelectedCount} / {targetLearnerCount} Cap ({draftSamplePercent}% of {scopedLearners.length})
                                                    </span>
                                                    {hasUnsavedChanges ? (
                                                        <span className="do-status do-t-warn">Unsaved Changes</span>
                                                    ) : savedSelectedCount > 0 ? (
                                                        <span className="do-status do-t-ok">Focus Saved</span>
                                                    ) : null}
                                                </div>
                                            </div>

                                            {/* Toolbar with Sample Size Dropdown */}
                                            <div
                                                className="do-toolbar"
                                                style={{
                                                    margin: 0,
                                                    borderTop: 'none',
                                                    borderLeft: 'none',
                                                    borderRight: 'none',
                                                }}
                                            >
                                                <div className="do-toolbar__left" style={{ flex: 1 }}>
                                                    {hasMultipleCohorts && (
                                                        <div className="do-field">
                                                            <Layers size={13} />
                                                            <span>Cohort:</span>
                                                            <select
                                                                value={selectedCohortFilter}
                                                                onChange={e => setSelectedCohortFilter(e.target.value)}
                                                            >
                                                                <option value="all">
                                                                    All Cohorts ({myCohorts.length})
                                                                </option>
                                                                {myCohorts.map(c => (
                                                                    <option key={c.id} value={c.id}>
                                                                        {c.name}
                                                                    </option>
                                                                ))}
                                                            </select>
                                                        </div>
                                                    )}

                                                    <div className="do-field">
                                                        <Sliders size={13} />
                                                        <span>Sample Size:</span>
                                                        <select
                                                            value={activeTargetPercent}
                                                            onChange={e => handleChangeSamplePercent(Number(e.target.value))}
                                                            aria-label="Select QA sample size percentage"
                                                        >
                                                            {SAMPLE_SIZE_OPTIONS.map(pct => (
                                                                <option key={pct} value={pct}>
                                                                    {pct}% {pct === 25 ? '(QCTO Std)' : ''}
                                                                </option>
                                                            ))}
                                                        </select>
                                                    </div>

                                                    <div className="do-field" style={{ flex: 1, minWidth: 200, maxWidth: 300 }}>
                                                        <Search size={14} />
                                                        <input
                                                            type="text"
                                                            placeholder="Search learner or ID…"
                                                            value={searchTerm}
                                                            onChange={e => setSearchTerm(e.target.value)}
                                                            style={{ width: '100%' }}
                                                        />
                                                        {searchTerm && (
                                                            <button
                                                                type="button"
                                                                onClick={() => setSearchTerm('')}
                                                                aria-label="Clear search"
                                                                style={{ background: 'none', border: 'none', cursor: 'pointer', display: 'flex', padding: 0 }}
                                                            >
                                                                <RotateCcw size={12} color="var(--do-muted)" />
                                                            </button>
                                                        )}
                                                    </div>

                                                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                                                        {([
                                                            { id: 'all', label: `All (${scopedLearners.length})` },
                                                            { id: 'selected', label: `Selected (${draftSelectedCount})` },
                                                            { id: 'unselected', label: 'Not Selected' },
                                                        ] as const).map(tab => {
                                                            const active = registryFilter === tab.id;
                                                            return (
                                                                <button
                                                                    key={tab.id}
                                                                    type="button"
                                                                    className="do-btn do-btn--outline do-btn--xs"
                                                                    onClick={() => setRegistryFilter(tab.id)}
                                                                    style={
                                                                        active
                                                                            ? {
                                                                                background: 'var(--do-ink)',
                                                                                borderColor: 'var(--do-ink)',
                                                                                color: 'var(--do-surface)',
                                                                            }
                                                                            : undefined
                                                                    }
                                                                >
                                                                    {tab.label}
                                                                </button>
                                                            );
                                                        })}
                                                    </div>
                                                </div>

                                                <div className="do-toolbar__right">
                                                    <button
                                                        type="button"
                                                        className="do-btn do-btn--outline do-btn--xs"
                                                        disabled={savingSample || scopedLearners.length === 0}
                                                        onClick={handleAutoSelectDraft}
                                                        title={`Automatically pick a ${activeTargetPercent}% stratified sample of learners`}
                                                    >
                                                        <Shuffle size={12} /> Auto-Select {activeTargetPercent}%
                                                    </button>

                                                    {draftSelectedCount > 0 && (
                                                        <button
                                                            type="button"
                                                            className="do-btn do-btn--crit do-btn--xs"
                                                            disabled={savingSample}
                                                            onClick={handleClearDraftSelection}
                                                        >
                                                            <RotateCcw size={12} /> Clear
                                                        </button>
                                                    )}

                                                    <button
                                                        type="button"
                                                        className="do-btn do-btn--outline do-btn--xs"
                                                        disabled={savingSample || (!hasUnsavedChanges && savedSelectedCount > 0)}
                                                        onClick={handleSaveFocusSample}
                                                        style={{
                                                            background:
                                                                hasUnsavedChanges || savedSelectedCount === 0
                                                                    ? 'var(--do-accent)'
                                                                    : 'var(--do-ink)',
                                                            borderColor:
                                                                hasUnsavedChanges || savedSelectedCount === 0
                                                                    ? 'var(--do-accent)'
                                                                    : 'var(--do-ink)',
                                                            color:
                                                                hasUnsavedChanges || savedSelectedCount === 0
                                                                    ? 'var(--do-ink-deep)'
                                                                    : 'var(--do-surface)',
                                                        }}
                                                    >
                                                        {savingSample ? (
                                                            <Loader2 size={12} className="scm-spin" />
                                                        ) : (
                                                            <Save size={12} />
                                                        )}
                                                        {savingSample ? 'Saving…' : 'Save Focus Sample'}
                                                    </button>
                                                </div>
                                            </div>

                                            {/* Threshold Lock Notice Banner */}
                                            {isDraftTargetMet && (
                                                <div
                                                    style={{
                                                        padding: '0.55rem 1.25rem',
                                                        background: isOverTarget ? '#fef2f2' : 'var(--do-accent-bg)',
                                                        borderBottom: '1px solid var(--do-line)',
                                                        display: 'flex',
                                                        alignItems: 'center',
                                                        justifyContent: 'space-between',
                                                        flexWrap: 'wrap',
                                                        gap: '8px',
                                                        fontSize: '0.76rem',
                                                        color: isOverTarget ? '#b91c1c' : 'var(--do-accent-deep)',
                                                        fontWeight: 600,
                                                    }}
                                                >
                                                    <span>
                                                        {isOverTarget
                                                            ? `Selection (${draftSelectedCount}) exceeds the ${activeTargetPercent}% sample cap (${targetLearnerCount}). Deselect ${draftSelectedCount - targetLearnerCount} learner${draftSelectedCount - targetLearnerCount === 1 ? '' : 's'} or increase Sample Size.`
                                                            : `${activeTargetPercent}% sample threshold reached (${draftSelectedCount}/${targetLearnerCount} learners). Unselected learners are greyed out and their PoEs are locked—deselect one or increase Sample Size to swap.`}
                                                    </span>
                                                </div>
                                            )}

                                            {/* Learner Table — PoE Strictly Locked for Greyed-Out / Unselected Learners */}
                                            <div className="do-table-scroll">
                                                <table className="mlab-table">
                                                    <thead>
                                                        <tr>
                                                            <th style={{ width: '125px' }}>Focus Sample</th>
                                                            <th>Learner</th>
                                                            {hasMultipleCohorts && <th>Cohort</th>}
                                                            <th>QA Progress</th>
                                                            <th style={{ textAlign: 'right' }}>Portfolio</th>
                                                        </tr>
                                                    </thead>
                                                    <tbody>
                                                        {paginatedLearners.length === 0 ? (
                                                            <tr>
                                                                <td colSpan={hasMultipleCohorts ? 5 : 4}>
                                                                    <div className="do-empty">
                                                                        No learners match your current filter.
                                                                    </div>
                                                                </td>
                                                            </tr>
                                                        ) : (
                                                            paginatedLearners.map(l => {
                                                                const pct =
                                                                    l.totalAssessments > 0
                                                                        ? Math.round((l.completedQA / l.totalAssessments) * 100)
                                                                        : 0;
                                                                const isDone =
                                                                    l.completedQA === l.totalAssessments &&
                                                                    l.totalAssessments > 0;
                                                                const isSelected = draftSelectedIdSet.has(l.id);
                                                                const cohortCap = cohortThresholdMap[l.cohortId];
                                                                const isLockedOut = !isSelected && Boolean(cohortCap?.isFull);
                                                                const isPoeLocked = !isSelected;

                                                                const rowTone = l.hasAppeal
                                                                    ? 'do-t-crit'
                                                                    : isSelected
                                                                        ? 'do-t-ok'
                                                                        : 'do-t-neutral';

                                                                return (
                                                                    <tr
                                                                        key={l.id}
                                                                        className={`do-reg-row ${rowTone}`}
                                                                        onClick={() => {
                                                                            if (!isLockedOut) handleToggleDraftLearner(l);
                                                                        }}
                                                                        title={
                                                                            isLockedOut
                                                                                ? `Sample threshold reached (${cohortCap?.selected}/${cohortCap?.targetCount}). Deselect a learner or increase Sample Size.`
                                                                                : undefined
                                                                        }
                                                                        style={{
                                                                            cursor: isLockedOut ? 'not-allowed' : 'pointer',
                                                                            opacity: isLockedOut ? 0.45 : 1,
                                                                            background: isSelected
                                                                                ? 'var(--do-accent-bg)'
                                                                                : isLockedOut
                                                                                    ? '#f8fafc'
                                                                                    : undefined,
                                                                            transition: 'opacity 0.15s ease, background-color 0.15s ease',
                                                                        }}
                                                                    >
                                                                        {/* Focus Checkbox Button */}
                                                                        <td>
                                                                            <button
                                                                                type="button"
                                                                                disabled={isLockedOut}
                                                                                className="do-btn do-btn--outline do-btn--xs"
                                                                                onClick={e => {
                                                                                    e.stopPropagation();
                                                                                    handleToggleDraftLearner(l);
                                                                                }}
                                                                                style={
                                                                                    isSelected
                                                                                        ? {
                                                                                            background: 'var(--do-ink)',
                                                                                            borderColor: 'var(--do-ink)',
                                                                                            color: 'var(--do-accent)',
                                                                                        }
                                                                                        : isLockedOut
                                                                                            ? {
                                                                                                cursor: 'not-allowed',
                                                                                                color: 'var(--do-muted)',
                                                                                            }
                                                                                            : undefined
                                                                                }
                                                                            >
                                                                                {isSelected ? (
                                                                                    <CheckSquare size={13} />
                                                                                ) : (
                                                                                    <Square size={13} />
                                                                                )}
                                                                                {isSelected
                                                                                    ? 'Selected'
                                                                                    : isLockedOut
                                                                                        ? 'Cap Reached'
                                                                                        : 'Select'}
                                                                            </button>
                                                                        </td>

                                                                        {/* Learner Identity */}
                                                                        <td>
                                                                            <div className="do-reg-learner">
                                                                                <span className="do-reg-avatar">
                                                                                    {l.fullName.charAt(0)}
                                                                                </span>
                                                                                <div className="do-reg-learner__meta">
                                                                                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                                                                                        <strong>{l.fullName}</strong>
                                                                                        {l.needsQA > 0 && (
                                                                                            <span className="do-status do-t-warn">
                                                                                                {l.needsQA} To QA
                                                                                            </span>
                                                                                        )}
                                                                                        {l.hasAppeal && (
                                                                                            <span className="do-status do-t-crit">
                                                                                                <i className="do-dot" /> Appeal
                                                                                            </span>
                                                                                        )}
                                                                                    </div>
                                                                                    <span style={{ fontFamily: 'monospace' }}>
                                                                                        ID: {l.idNumber}
                                                                                    </span>
                                                                                </div>
                                                                            </div>
                                                                        </td>

                                                                        {/* Cohort (only when moderator manages multiple cohorts) */}
                                                                        {hasMultipleCohorts && (
                                                                            <td>
                                                                                <span className="do-chip">{l.cohortName}</span>
                                                                            </td>
                                                                        )}

                                                                        {/* Moderation Progress */}
                                                                        <td>
                                                                            <div className="do-cell-stack" style={{ maxWidth: '210px' }}>
                                                                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '8px' }}>
                                                                                    <span className="do-cell-stack__main">
                                                                                        {l.completedQA} / {l.totalAssessments} verified
                                                                                    </span>
                                                                                    <span className="do-cell-stack__sub">{pct}%</span>
                                                                                </div>
                                                                                <div className="do-bar">
                                                                                    <span
                                                                                        style={{
                                                                                            width: `${pct}%`,
                                                                                            background: isDone
                                                                                                ? 'var(--do-accent)'
                                                                                                : 'var(--do-ink)',
                                                                                        }}
                                                                                    />
                                                                                </div>
                                                                            </div>
                                                                        </td>

                                                                        {/* Actions — Enabled ONLY for Selected Learners */}
                                                                        <td style={{ textAlign: 'right' }}>
                                                                            {isPoeLocked ? (
                                                                                <button
                                                                                    type="button"
                                                                                    disabled
                                                                                    className="do-btn do-btn--outline do-btn--xs"
                                                                                    style={{
                                                                                        cursor: 'not-allowed',
                                                                                        opacity: 0.55,
                                                                                        color: 'var(--do-muted)',
                                                                                    }}
                                                                                    title="Select this learner into your focus sample to view their PoE"
                                                                                >
                                                                                    <Lock size={11} /> Locked
                                                                                </button>
                                                                            ) : (
                                                                                <button
                                                                                    type="button"
                                                                                    className="do-btn do-btn--outline do-btn--xs"
                                                                                    onClick={e => {
                                                                                        e.stopPropagation();
                                                                                        navigate(`/portfolio/${l.enrollmentId}`);
                                                                                    }}
                                                                                >
                                                                                    <Eye size={12} /> View PoE
                                                                                </button>
                                                                            )}
                                                                        </td>
                                                                    </tr>
                                                                );
                                                            })
                                                        )}
                                                    </tbody>
                                                </table>
                                            </div>

                                            {/* Pagination Footer (only shown when > 1 page) */}
                                            {filteredLearners.length > DEFAULT_PAGE_SIZE && (
                                                <div className="do-pagination">
                                                    <span>
                                                        Showing <strong>{rangeStart}</strong>–<strong>{rangeEnd}</strong> of{' '}
                                                        <strong>{filteredLearners.length.toLocaleString()}</strong> learners
                                                    </span>

                                                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                                        <button
                                                            type="button"
                                                            className="do-btn do-btn--outline do-btn--xs"
                                                            onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                                                            disabled={safePage <= 1}
                                                        >
                                                            <ChevronLeft size={14} /> Prev
                                                        </button>

                                                        <span
                                                            style={{
                                                                fontFamily: 'var(--font-heading)',
                                                                fontSize: '0.78rem',
                                                                fontWeight: 700,
                                                                padding: '0 6px',
                                                                color: 'var(--do-ink)',
                                                            }}
                                                        >
                                                            Page {safePage} of {totalPages}
                                                        </span>

                                                        <button
                                                            type="button"
                                                            className="do-btn do-btn--outline do-btn--xs"
                                                            onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                                                            disabled={safePage >= totalPages}
                                                        >
                                                            Next <ChevronRight size={14} />
                                                        </button>
                                                    </div>
                                                </div>
                                            )}
                                        </div>
                                    </section>

                                    {/* ── 2. MY FOCUS VERIFICATION SCRIPTS (STRICTLY SELECTED LEARNERS ONLY) ── */}
                                    <section className="do-section" style={{ marginBottom: 0 }}>
                                        <header className="do-section__head">
                                            <h2>{isAdmin ? 'Global Escalations & QA Queue' : 'Moderation & Appeals Queue'}</h2>
                                            <p>Showing verification scripts strictly for your saved focus sample learners; all others are hidden.</p>
                                        </header>

                                        <div className="do-panel">
                                            <div className="do-panel__head" style={{ flexWrap: 'wrap' }}>
                                                <h3>
                                                    {isAdmin ? <ShieldAlert size={16} /> : <ShieldCheck size={16} />}
                                                    My Focus Verification Scripts
                                                </h3>
                                                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                                                    {savedSelectedIdSet.size > 0 && (
                                                        <span className="do-status do-t-ok">
                                                            <i className="do-dot" />
                                                            Focus Only ({savedSelectedCount} Learner{savedSelectedCount !== 1 ? 's' : ''})
                                                        </span>
                                                    )}
                                                    <span className="do-chip">
                                                        {displayedTasks.length} item{displayedTasks.length !== 1 ? 's' : ''}
                                                    </span>
                                                </div>
                                            </div>

                                            {/* Queue Toolbar */}
                                            <div
                                                className="do-toolbar"
                                                style={{
                                                    margin: 0,
                                                    borderTop: 'none',
                                                    borderLeft: 'none',
                                                    borderRight: 'none',
                                                }}
                                            >
                                                <div className="do-toolbar__left" style={{ flex: 1 }}>
                                                    <div className="do-field" style={{ flex: 1, minWidth: 220, maxWidth: 360 }}>
                                                        <Search size={14} />
                                                        <input
                                                            type="text"
                                                            placeholder="Search scripts by learner, assessment or assessor…"
                                                            value={queueSearchTerm}
                                                            onChange={e => setQueueSearchTerm(e.target.value)}
                                                            style={{ width: '100%' }}
                                                        />
                                                        {queueSearchTerm && (
                                                            <button
                                                                type="button"
                                                                onClick={() => setQueueSearchTerm('')}
                                                                aria-label="Clear search"
                                                                style={{ background: 'none', border: 'none', cursor: 'pointer', display: 'flex', padding: 0 }}
                                                            >
                                                                <RotateCcw size={12} color="var(--do-muted)" />
                                                            </button>
                                                        )}
                                                    </div>

                                                    {(appealedTasksCount > 0 || filterAppealsOnly) && (
                                                        <button
                                                            type="button"
                                                            className={`do-btn do-btn--xs ${filterAppealsOnly ? 'do-btn--crit' : 'do-btn--outline'}`}
                                                            onClick={() => setFilterAppealsOnly(!filterAppealsOnly)}
                                                        >
                                                            <Scale size={12} />
                                                            {filterAppealsOnly ? 'Appeals Only (On)' : `Appeals (${appealedTasksCount})`}
                                                        </button>
                                                    )}
                                                </div>
                                            </div>

                                            {loadingTasks ? (
                                                <div className="do-empty scm-loading-cell">
                                                    <Loader2 size={24} className="scm-spin" color="var(--do-ink)" />
                                                    <span>Loading QA Queue…</span>
                                                </div>
                                            ) : displayedTasks.length === 0 ? (
                                                <div className="do-empty" style={{ flexDirection: 'column', gap: '8px', padding: '2.5rem 1rem' }}>
                                                    <CheckCircle2 size={32} color="var(--do-accent-deep)" />
                                                    <strong style={{ fontStyle: 'normal', color: 'var(--do-ink)', fontFamily: 'var(--font-heading)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                                                        {savedSelectedIdSet.size === 0
                                                            ? 'No Focus Sample Saved'
                                                            : filterAppealsOnly
                                                                ? 'No Active Appeals in Focus Sample'
                                                                : 'Focus Sample Queue Clear'}
                                                    </strong>
                                                    <span>
                                                        {savedSelectedIdSet.size === 0
                                                            ? 'Select your focus learners in the Cohort Learner Sample Registry above and click "Save Focus Sample" to view their scripts.'
                                                            : filterAppealsOnly
                                                                ? 'There are currently no formal learner appeals within your saved focus sample.'
                                                                : 'All graded submissions for your saved focus sample learners have been verified.'}
                                                    </span>
                                                    {!isAdmin && myCohortIds.length === 0 && (
                                                        <span style={{ color: '#b91c1c', fontStyle: 'normal', fontWeight: 700 }}>
                                                            You are not assigned to any cohorts as a Moderator. Contact an administrator.
                                                        </span>
                                                    )}
                                                </div>
                                            ) : (
                                                <div className="do-table-scroll" style={{ maxHeight: '440px' }}>
                                                    <table className="mlab-table">
                                                        <thead>
                                                            <tr>
                                                                <th>Learner</th>
                                                                <th>Assessment Instrument</th>
                                                                <th>Grading Telemetry</th>
                                                                <th>Status</th>
                                                                <th style={{ textAlign: 'right' }}>Actions</th>
                                                            </tr>
                                                        </thead>
                                                        <tbody>
                                                            {displayedTasks.map(task => {
                                                                const isAppeal = task.status === 'appealed';
                                                                const rowTone = isAppeal ? 'do-t-crit' : 'do-t-ok';

                                                                return (
                                                                    <tr
                                                                        key={task.id}
                                                                        className={`do-reg-row ${rowTone}`}
                                                                        style={isAppeal ? { background: '#fef2f2' } : undefined}
                                                                    >
                                                                        {/* Learner */}
                                                                        <td>
                                                                            <div className="do-reg-learner">
                                                                                <span className="do-reg-avatar">
                                                                                    {task.learnerName.charAt(0)}
                                                                                </span>
                                                                                <div className="do-reg-learner__meta">
                                                                                    <strong>{task.learnerName}</strong>
                                                                                    <span>{task.cohortName}</span>
                                                                                </div>
                                                                            </div>
                                                                        </td>

                                                                        {/* Assessment Instrument */}
                                                                        <td>
                                                                            <div className="do-cell-stack">
                                                                                <span className="do-cell-stack__main" style={{ whiteSpace: 'normal' }}>
                                                                                    <FileText size={12} color="var(--do-ink)" />
                                                                                    {task.title}
                                                                                </span>
                                                                                <span className="do-cell-stack__sub">
                                                                                    <Award size={11} color="#dc2626" />
                                                                                    Graded by <strong>{task.assessorName}</strong>
                                                                                </span>
                                                                            </div>
                                                                        </td>

                                                                        {/* Grading Telemetry */}
                                                                        <td>
                                                                            <div className="do-cell-stack">
                                                                                <span className="do-cell-stack__main">
                                                                                    <Clock size={12} color="var(--do-muted)" />
                                                                                    {new Date(task.gradedAt).toLocaleDateString('en-ZA', {
                                                                                        day: '2-digit',
                                                                                        month: 'short',
                                                                                        year: 'numeric',
                                                                                    })}
                                                                                </span>
                                                                                {isAppeal && task.appeal?.date ? (
                                                                                    <span className="do-cell-stack__sub" style={{ color: '#b91c1c', fontWeight: 700 }}>
                                                                                        <Scale size={11} />
                                                                                        Lodged: {new Date(task.appeal.date).toLocaleDateString('en-ZA')}
                                                                                    </span>
                                                                                ) : task.assessorTimeSpent !== undefined ? (
                                                                                    <span className="do-cell-stack__sub">
                                                                                        <Activity size={11} />
                                                                                        {formatTimeSpent(task.assessorTimeSpent)} active
                                                                                        {task.assessorStartedAt &&
                                                                                            ` (${formatCalendarSpread(task.assessorStartedAt, task.gradedAt)} spread)`}
                                                                                    </span>
                                                                                ) : (
                                                                                    <span className="do-cell-stack__sub">Standard review</span>
                                                                                )}
                                                                            </div>
                                                                        </td>

                                                                        {/* Status */}
                                                                        <td>
                                                                            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: '4px' }}>
                                                                                {isAppeal ? (
                                                                                    <span className="do-status do-t-crit">
                                                                                        <i className="do-dot" /> Appeal Pending
                                                                                    </span>
                                                                                ) : (
                                                                                    <span className="do-status do-t-warn">
                                                                                        Pending QA
                                                                                    </span>
                                                                                )}
                                                                                <span className="do-status do-t-ok">
                                                                                    <Target size={10} /> Focus Sample
                                                                                </span>
                                                                            </div>
                                                                        </td>

                                                                        {/* Actions */}
                                                                        <td style={{ textAlign: 'right' }}>
                                                                            <div className="do-act-row">
                                                                                <button
                                                                                    type="button"
                                                                                    className="do-btn do-btn--outline do-btn--xs"
                                                                                    onClick={() => navigate(`/portfolio/${task.learnerId}`)}
                                                                                    title="View Full Portfolio"
                                                                                >
                                                                                    <Eye size={12} /> PoE
                                                                                </button>
                                                                                <button
                                                                                    type="button"
                                                                                    className={`do-btn do-btn--xs ${isAppeal ? 'do-btn--crit' : 'do-btn--outline'}`}
                                                                                    style={
                                                                                        !isAppeal
                                                                                            ? {
                                                                                                background: 'var(--do-ink)',
                                                                                                borderColor: 'var(--do-ink)',
                                                                                                color: 'var(--do-surface)',
                                                                                            }
                                                                                            : undefined
                                                                                    }
                                                                                    onClick={() => navigate(`/portfolio/submission/${task.id}`)}
                                                                                >
                                                                                    {isAppeal ? (
                                                                                        <>
                                                                                            <Scale size={12} /> Resolve Appeal
                                                                                        </>
                                                                                    ) : (
                                                                                        <>
                                                                                            <ShieldCheck size={12} /> Perform QA
                                                                                        </>
                                                                                    )}
                                                                                </button>
                                                                            </div>
                                                                        </td>
                                                                    </tr>
                                                                );
                                                            })}
                                                        </tbody>
                                                    </table>
                                                </div>
                                            )}
                                        </div>
                                    </section>
                                </>
                            )}

                            {/* ════════════════════════════════════════
                                TAB: APPEALS & DISPUTES
                            ════════════════════════════════════════ */}
                            {currentNav === 'appeals' && (
                                <section className="do-section" style={{ marginBottom: 0 }}>
                                    <header className="do-section__head">
                                        <h2>Formal Learner Appeals & Escalations</h2>
                                        <p>Review contested assessment outcomes and issue binding moderation rulings.</p>
                                    </header>

                                    <div className="do-panel">
                                        <div className="do-panel__head">
                                            <h3>
                                                <Scale size={16} /> Open Appeals Registry
                                            </h3>
                                            <span className={`do-status ${allOpenAppeals.length > 0 ? 'do-t-crit' : 'do-t-ok'}`}>
                                                {allOpenAppeals.length > 0 && <i className="do-dot" />}
                                                {allOpenAppeals.length} Open Appeal{allOpenAppeals.length !== 1 ? 's' : ''}
                                            </span>
                                        </div>

                                        {allOpenAppeals.length === 0 ? (
                                            <div className="do-empty" style={{ flexDirection: 'column', gap: '8px', padding: '2.5rem 1rem' }}>
                                                <CheckCircle2 size={32} color="var(--do-accent-deep)" />
                                                <strong style={{ fontStyle: 'normal', color: 'var(--do-ink)', fontFamily: 'var(--font-heading)', textTransform: 'uppercase' }}>
                                                    Zero Open Appeals
                                                </strong>
                                                <span>No learners currently have contested grades awaiting moderation review.</span>
                                            </div>
                                        ) : (
                                            <div className="do-table-scroll">
                                                <table className="mlab-table">
                                                    <thead>
                                                        <tr>
                                                            <th>Learner & Cohort</th>
                                                            <th>Assessment & Assessor</th>
                                                            <th>Appeal Reason</th>
                                                            <th>Lodged Date</th>
                                                            <th style={{ textAlign: 'right' }}>Action</th>
                                                        </tr>
                                                    </thead>
                                                    <tbody>
                                                        {allOpenAppeals.map(task => (
                                                            <tr key={task.id} className="do-reg-row do-t-crit" style={{ background: '#fef2f2' }}>
                                                                <td>
                                                                    <div className="do-reg-learner">
                                                                        <span className="do-reg-avatar">{task.learnerName.charAt(0)}</span>
                                                                        <div className="do-reg-learner__meta">
                                                                            <strong>{task.learnerName}</strong>
                                                                            <span>{task.cohortName}</span>
                                                                        </div>
                                                                    </div>
                                                                </td>
                                                                <td>
                                                                    <div className="do-cell-stack">
                                                                        <span className="do-cell-stack__main">{task.title}</span>
                                                                        <span className="do-cell-stack__sub">Graded by {task.assessorName}</span>
                                                                    </div>
                                                                </td>
                                                                <td>
                                                                    <span style={{ fontSize: '0.78rem', color: '#991b1b' }}>
                                                                        {task.appeal?.reason || 'Formal grade dispute submitted'}
                                                                    </span>
                                                                </td>
                                                                <td>
                                                                    <span style={{ fontSize: '0.78rem', fontWeight: 700, color: '#b91c1c' }}>
                                                                        {task.appeal?.date
                                                                            ? new Date(task.appeal.date).toLocaleDateString('en-ZA')
                                                                            : new Date(task.gradedAt).toLocaleDateString('en-ZA')}
                                                                    </span>
                                                                </td>
                                                                <td style={{ textAlign: 'right' }}>
                                                                    <button
                                                                        type="button"
                                                                        className="do-btn do-btn--crit do-btn--xs"
                                                                        onClick={() => navigate(`/portfolio/submission/${task.id}`)}
                                                                    >
                                                                        <Scale size={12} /> Resolve Appeal
                                                                    </button>
                                                                </td>
                                                            </tr>
                                                        ))}
                                                    </tbody>
                                                </table>
                                            </div>
                                        )}
                                    </div>
                                </section>
                            )}

                            {/* ════════════════════════════════════════
                                TAB: MODERATION AUDIT LOG
                            ════════════════════════════════════════ */}
                            {currentNav === 'history' && (
                                <section className="do-section" style={{ marginBottom: 0 }}>
                                    <header className="do-section__head">
                                        <h2>Moderation Audit Log</h2>
                                        <p>Completed QCTO/SETA moderation verifications across your assigned cohorts.</p>
                                    </header>

                                    <div className="do-panel">
                                        <div className="do-panel__head" style={{ flexWrap: 'wrap' }}>
                                            <h3>
                                                <ShieldCheck size={16} /> Verified & Signed-Off Scripts
                                            </h3>
                                            <span className="do-chip">
                                                {moderatedTasks.length} Verified Record{moderatedTasks.length !== 1 ? 's' : ''}
                                            </span>
                                        </div>

                                        <div className="do-toolbar" style={{ margin: 0, borderTop: 'none', borderLeft: 'none', borderRight: 'none' }}>
                                            <div className="do-toolbar__left" style={{ flex: 1 }}>
                                                <div className="do-field" style={{ flex: 1, minWidth: 240, maxWidth: 380 }}>
                                                    <Search size={14} />
                                                    <input
                                                        type="text"
                                                        placeholder="Search verified scripts by learner, assessment or assessor…"
                                                        value={historySearchTerm}
                                                        onChange={e => setHistorySearchTerm(e.target.value)}
                                                        style={{ width: '100%' }}
                                                    />
                                                    {historySearchTerm && (
                                                        <button
                                                            type="button"
                                                            onClick={() => setHistorySearchTerm('')}
                                                            aria-label="Clear search"
                                                            style={{ background: 'none', border: 'none', cursor: 'pointer', display: 'flex', padding: 0 }}
                                                        >
                                                            <RotateCcw size={12} color="var(--do-muted)" />
                                                        </button>
                                                    )}
                                                </div>
                                            </div>
                                        </div>

                                        {moderatedTasks.length === 0 ? (
                                            <div className="do-empty" style={{ flexDirection: 'column', gap: '8px', padding: '2.5rem 1rem' }}>
                                                <ShieldCheck size={32} color="var(--do-muted)" />
                                                <strong style={{ fontStyle: 'normal', color: 'var(--do-ink)', fontFamily: 'var(--font-heading)', textTransform: 'uppercase' }}>
                                                    No Verified Scripts Yet
                                                </strong>
                                                <span>Completed moderation sign-offs will appear here for QCTO/SETA audit trails.</span>
                                            </div>
                                        ) : (
                                            <div className="do-table-scroll">
                                                <table className="mlab-table">
                                                    <thead>
                                                        <tr>
                                                            <th>Learner & Cohort</th>
                                                            <th>Assessment Instrument</th>
                                                            <th>Assessor</th>
                                                            <th>Verified Date</th>
                                                            <th>Outcome</th>
                                                            <th style={{ textAlign: 'right' }}>Record</th>
                                                        </tr>
                                                    </thead>
                                                    <tbody>
                                                        {moderatedTasks
                                                            .filter(item => {
                                                                if (selectedCohortFilter !== 'all' && item.cohortId !== selectedCohortFilter) {
                                                                    return false;
                                                                }
                                                                if (!historySearchTerm.trim()) return true;
                                                                const q = historySearchTerm.toLowerCase();
                                                                return (
                                                                    item.learnerName.toLowerCase().includes(q) ||
                                                                    item.title.toLowerCase().includes(q) ||
                                                                    item.assessorName.toLowerCase().includes(q) ||
                                                                    item.cohortName.toLowerCase().includes(q)
                                                                );
                                                            })
                                                            .map(item => (
                                                                <tr key={item.id} className="do-reg-row do-t-ok">
                                                                    <td>
                                                                        <div className="do-reg-learner">
                                                                            <span className="do-reg-avatar">{item.learnerName.charAt(0)}</span>
                                                                            <div className="do-reg-learner__meta">
                                                                                <strong>{item.learnerName}</strong>
                                                                                <span>{item.cohortName}</span>
                                                                            </div>
                                                                        </div>
                                                                    </td>
                                                                    <td>
                                                                        <span style={{ fontWeight: 700, fontSize: '0.82rem', color: 'var(--do-ink)' }}>
                                                                            {item.title}
                                                                        </span>
                                                                    </td>
                                                                    <td>
                                                                        <span style={{ fontSize: '0.8rem', color: 'var(--do-muted)' }}>
                                                                            {item.assessorName}
                                                                        </span>
                                                                    </td>
                                                                    <td>
                                                                        <span style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--do-ink)' }}>
                                                                            {new Date(item.moderatedAt).toLocaleDateString('en-ZA', {
                                                                                day: '2-digit',
                                                                                month: 'short',
                                                                                year: 'numeric',
                                                                            })}
                                                                        </span>
                                                                    </td>
                                                                    <td>
                                                                        <span className="do-status do-t-ok">
                                                                            <CheckCircle2 size={10} /> {item.moderationOutcome}
                                                                        </span>
                                                                    </td>
                                                                    <td style={{ textAlign: 'right' }}>
                                                                        <button
                                                                            type="button"
                                                                            className="do-btn do-btn--outline do-btn--xs"
                                                                            onClick={() => navigate(`/portfolio/submission/${item.id}`)}
                                                                        >
                                                                            <Eye size={12} /> Inspect
                                                                        </button>
                                                                    </td>
                                                                </tr>
                                                            ))}
                                                    </tbody>
                                                </table>
                                            </div>
                                        )}
                                    </div>
                                </section>
                            )}

                            {/* ════════════════════════════════════════
                                TAB: MY COHORTS (Reuses CohortCard from CohortsView)
                            ════════════════════════════════════════ */}
                            {currentNav === 'cohorts' && (
                                <section className="do-section" style={{ marginBottom: 0 }}>
                                    <header className="do-section__head">
                                        <h2>Assigned QA Cohorts</h2>
                                        <p>Inspect cohort moderation coverage, assessor assignments, and learner portfolios.</p>
                                    </header>

                                    {myCohorts.length > 0 ? (
                                        <div className="do-cohort-grid">
                                            {myCohorts.map(cohort => {
                                                const cohortCfg = savedSamplingByCohort[cohort.id];
                                                const cohortTargetPct = cohortCfg?.targetPercent || DEFAULT_SAMPLE_PERCENT;
                                                const cohortLearnerCount = learnerStats.filter(
                                                    l => l.cohortId === cohort.id
                                                ).length;
                                                const cohortSampleCount = cohortCfg?.selectedLearnerIds?.length || 0;
                                                const cohortSamplePct = pctOf(cohortSampleCount, cohortLearnerCount);
                                                const cohortMet =
                                                    cohortLearnerCount > 0 && cohortSamplePct >= cohortTargetPct;
                                                const campusName =
                                                    store.settings?.campuses?.find((c: any) => c.id === cohort.campusId)?.name ||
                                                    'Online / Hybrid';

                                                return (
                                                    <CohortCard
                                                        key={cohort.id}
                                                        cohort={cohort}
                                                        facilitatorName={getStaffName(cohort.facilitatorId)}
                                                        assessorName={getStaffName(cohort.assessorId)}
                                                        moderatorName={getStaffName(cohort.moderatorId)}
                                                        campusName={campusName}
                                                        statusBadge={
                                                            <span className={`do-status ${cohortMet ? 'do-t-ok' : 'do-t-info'}`}>
                                                                <i className="do-dot" />
                                                                {cohortCfg?.mode === 'manual' ? 'Manual' : `Auto ${cohortTargetPct}%`}
                                                            </span>
                                                        }
                                                        extraContent={
                                                            <div className="do-cell-stack">
                                                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
                                                                    <span className="do-cell-stack__main">
                                                                        Saved Focus Sample: {cohortSampleCount} / {cohortLearnerCount} learners
                                                                    </span>
                                                                    <span className="do-cell-stack__sub">{cohortSamplePct}%</span>
                                                                </div>
                                                                <div className="do-bar">
                                                                    <span
                                                                        style={{
                                                                            width: `${cohortSamplePct}%`,
                                                                            background: cohortMet ? 'var(--do-accent)' : 'var(--do-ink)',
                                                                        }}
                                                                    />
                                                                </div>
                                                            </div>
                                                        }
                                                        footerActions={
                                                            <>
                                                                <button
                                                                    type="button"
                                                                    className="do-btn do-btn--outline"
                                                                    style={{ flex: 1, justifyContent: 'center' }}
                                                                    onClick={() => {
                                                                        setSelectedCohortFilter(cohort.id);
                                                                        setCurrentNav('dashboard');
                                                                    }}
                                                                >
                                                                    <Target size={13} /> Edit Sample
                                                                </button>
                                                                <button
                                                                    type="button"
                                                                    className="do-btn do-btn--ink"
                                                                    style={{ flex: 1, justifyContent: 'center' }}
                                                                    onClick={() => navigate(`/cohorts/${cohort.id}`)}
                                                                >
                                                                    Portfolios <ArrowRight size={13} />
                                                                </button>
                                                            </>
                                                        }
                                                    />
                                                );
                                            })}
                                        </div>
                                    ) : (
                                        <div className="do-panel">
                                            <div className="do-empty" style={{ flexDirection: 'column', gap: '10px', padding: '2.5rem' }}>
                                                <Layers size={36} color="var(--do-muted)" />
                                                <strong style={{ fontStyle: 'normal', color: 'var(--do-ink)' }}>
                                                    No Cohorts Assigned
                                                </strong>
                                                <span>No cohorts were found linked to your QA account.</span>
                                                <button
                                                    type="button"
                                                    className="do-btn do-btn--outline do-btn--xs"
                                                    onClick={() => setShowDiagnostics(true)}
                                                >
                                                    Run ID Diagnostics
                                                </button>
                                            </div>
                                        </div>
                                    )}
                                </section>
                            )}

                            {/* ════════════════════════════════════════
                                TAB: PROFILE
                            ════════════════════════════════════════ */}
                            {currentNav === 'profile' && (
                                <ModeratorProfileView
                                    user={store.user}
                                    onUpdate={store.updateStaffProfile}
                                />
                            )}
                        </div>
                    )}
                </div>
            </main>
        </div>
    );
};
// src/pages/LearnersPage/views/LearnersView.tsx

import React, { useState, useMemo, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
    Plus, Upload, Download, Search, Edit, Trash2,
    Calendar, RotateCcw, ClipboardCheck, AlertTriangle,
    Eye, Archive as ArchiveIcon, Mail,
    Share2, GraduationCap, Users, History,
    ShieldCheck, X, AlertCircle, CheckCircle,
    Loader2, MapPin, Award, FileSpreadsheet, FileText, Layers, Filter, CheckSquare,
    UserCheck, MonitorOff, UserMinus, ChevronLeft, ChevronRight, CheckCircle2
} from 'lucide-react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { doc, deleteDoc, writeBatch, collection, deleteField } from 'firebase/firestore';
import { db } from '../../../lib/firebase';
import type { DashboardLearner, Cohort } from '../../../types';
import { useStore } from '../../../store/useStore';
import { StatusModal } from '../../common/StatusModal/StatusModal';
import { BulkResultsImportModal } from '../../admin/BulkResultsImportModal/BulkResultsImportModal';
import '../../../components/views/DashboardOverview/DashboardOverview.css';
import './LearnersView.css';

interface LearnersViewProps {
    learners: DashboardLearner[];
    stagingLearners?: DashboardLearner[];
    cohorts?: Cohort[];
    onAdd: () => void;
    onUpload: () => void;
    onEdit: (learner: DashboardLearner) => void;
    onArchive: (learner: DashboardLearner) => void;
    onRestore: (learner: DashboardLearner) => void;
    onDiscard: (learner: DashboardLearner) => void;
    onInvite: (learner: DashboardLearner) => void;
    onArchiveCohort: (year: string) => void;
    onDeletePermanent?: (learner: DashboardLearner, audit: { reason: string; adminId: string; adminName: string }) => Promise<void>;
    onBulkRestore?: (learners: DashboardLearner[]) => void;
    onBulkArchive?: (learners: DashboardLearner[]) => void;
    onBulkApprove?: (learners: DashboardLearner[], mode: 'standard' | 'shadow' | 'offline') => void;
    onBulkDiscard?: (learners: DashboardLearner[]) => void;
}

const PAGE_SIZE_OPTIONS = [15, 25, 50, 100] as const;
const DEFAULT_PAGE_SIZE = 15;

type Tone = 'ok' | 'info' | 'warn' | 'crit' | 'neutral' | 'violet';

const SEGMENTS = 24;

const SegmentedMeter: React.FC<{ pct: number; value: number }> = ({ pct, value }) => {
    const clamped = Math.max(0, Math.min(100, pct));
    const filled = value > 0 ? Math.max(1, Math.round((clamped / 100) * SEGMENTS)) : 0;
    return (
        <div className="do-meter" role="img" aria-label={`${clamped} percent`}>
            {Array.from({ length: SEGMENTS }).map((_, i) => (
                <span key={i} className={`do-meter__seg ${i < filled ? 'is-on' : ''}`} style={{ ['--i' as any]: i }} />
            ))}
        </div>
    );
};

const EnrollmentStatCard: React.FC<{
    index?: number;
    tone: Tone;
    icon: React.ReactNode;
    label: string;
    status: string;
    value: number | string;
    pct: number;
    ofText?: string;
    hint: string;
    onClick?: () => void;
}> = ({ index = 0, tone, icon, label, status, value, pct, ofText, hint, onClick }) => {
    const Tag: any = onClick ? 'button' : 'div';
    const numericVal = typeof value === 'number' ? value : pct;

    return (
        <Tag
            type={onClick ? 'button' : undefined}
            onClick={onClick}
            className={`do-card do-t-${tone} ${onClick ? 'is-link' : ''}`}
            style={{ ['--i' as any]: index }}
        >
            <span className="do-card__top">
                <span className="do-card__icon">{icon}</span>
                <span className="do-card__label">{label}</span>
                <span className="do-status">{status}</span>
            </span>

            <span className="do-card__figure">
                <span className="do-card__value">{typeof value === 'number' ? value.toLocaleString() : value}</span>
                {ofText && <span className="do-card__of">{ofText}</span>}
            </span>

            <SegmentedMeter pct={pct} value={numericVal} />

            <span className="do-card__foot">
                <span>{hint}</span>
            </span>
        </Tag>
    );
};

export const LearnersView: React.FC<LearnersViewProps> = ({
    learners,
    stagingLearners = [],
    cohorts = [],
    onAdd, onUpload, onEdit,
    onArchive, onRestore, onDiscard, onInvite,
    onBulkRestore, onBulkArchive, onBulkApprove, onBulkDiscard,
    onDeletePermanent
}) => {
    const navigate = useNavigate();
    const [searchParams, setSearchParams] = useSearchParams();

    const {
        user: currentUser, settings, programmes,
        fetchLearners, fetchProgrammes, fetchCohorts,
        cohorts: storeCohorts
    } = useStore();

    const activeCohorts = (cohorts && cohorts.length > 0) ? cohorts : (storeCohorts || []);

    const hasFetchedRef = useRef(false);

    useEffect(() => {
        if (hasFetchedRef.current) return;
        hasFetchedRef.current = true;

        if (!programmes?.length && fetchProgrammes) {
            fetchProgrammes();
        }
        if (!activeCohorts?.length && fetchCohorts) {
            fetchCohorts();
        }
    }, []);

    // ─── URL-BOUND VIEW & FILTER PARAMETERS ───
    const viewMode = (searchParams.get('view') as 'active' | 'bootcamp' | 'offline' | 'staging') || 'active';
    const urlSearchTerm = searchParams.get('q') || '';
    const filterStatus = searchParams.get('status') || 'all';
    const selectedYear = searchParams.get('year') || 'all';
    const selectedQualification = searchParams.get('qual') || 'all';
    const selectedCampus = searchParams.get('campus') || 'all';
    const showArchived = searchParams.get('archived') === 'true';
    const web3Status = (searchParams.get('web3') as 'all' | 'minted' | 'pending') || 'all';

    const rawLimit = parseInt(searchParams.get('limit') || String(DEFAULT_PAGE_SIZE), 10);
    const itemsPerPage = PAGE_SIZE_OPTIONS.includes(rawLimit as any) ? rawLimit : DEFAULT_PAGE_SIZE;

    const rawPage = parseInt(searchParams.get('page') || '1', 10);
    const currentPage = Number.isFinite(rawPage) && rawPage >= 1 ? rawPage : 1;

    const [localSearch, setLocalSearch] = useState(urlSearchTerm);

    useEffect(() => {
        if (localSearch !== urlSearchTerm) {
            setLocalSearch(urlSearchTerm);
        }
    }, [urlSearchTerm]);

    useEffect(() => {
        const timer = setTimeout(() => {
            if (localSearch !== searchParams.get('q') && !(localSearch === '' && !searchParams.get('q'))) {
                updateUrlParam('q', localSearch);
            }
        }, 300);
        return () => clearTimeout(timer);
    }, [localSearch]);

    const hasActiveFilters = urlSearchTerm !== '' || filterStatus !== 'all' || selectedYear !== 'all' || selectedQualification !== 'all' || selectedCampus !== 'all' || showArchived !== false || web3Status !== 'all';

    const updateUrlParam = (key: string, value: string | boolean | number) => {
        const nextParams = new URLSearchParams(searchParams);

        const currentVal = nextParams.get(key);
        const isDefaultLimit = key === 'limit' && Number(value) === DEFAULT_PAGE_SIZE;
        const newVal = (!value || value === 'all' || value === 'false' || isDefaultLimit) ? null : String(value);
        if (currentVal === newVal || (!currentVal && !newVal)) return;

        if (!newVal) {
            nextParams.delete(key);
        } else {
            nextParams.set(key, String(value));
        }
        if (key !== 'page') {
            nextParams.delete('page');
        }
        setSearchParams(nextParams, { replace: true });
    };

    const handleClearFilters = () => {
        const nextParams = new URLSearchParams(searchParams);
        ['q', 'status', 'year', 'qual', 'campus', 'archived', 'web3', 'page'].forEach(k => nextParams.delete(k));
        setLocalSearch('');
        setSearchParams(nextParams, { replace: true });
    };

    const handleViewModeChange = (newView: string) => {
        const nextParams = new URLSearchParams(searchParams);
        nextParams.set('view', newView);
        nextParams.delete('archived');
        nextParams.delete('page');

        if (newView === 'bootcamp' || newView === 'staging') {
            nextParams.delete('web3');
            nextParams.delete('status');
        }
        if (newView === 'offline') {
            nextParams.delete('status');
        }

        setSelectedIds(new Set());
        setSearchParams(nextParams, { replace: true });
    };

    // ─── LOCAL STATE STORAGE ───
    const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
    const [copiedId, setCopiedId] = useState<string | null>(null);
    const [hiddenDraftIds, setHiddenDraftIds] = useState<Set<string>>(new Set());

    const [deletingLearner, setDeletingLearner] = useState<DashboardLearner | null>(null);
    const [deleteReason, setDeleteReason] = useState('');
    const [isDeleting, setIsDeleting] = useState(false);

    const [discardingLearner, setDiscardingLearner] = useState<DashboardLearner | null>(null);
    const [isDiscarding, setIsDiscarding] = useState(false);

    const [approvingLearners, setApprovingLearners] = useState<DashboardLearner[] | null>(null);
    const [isApproving, setIsApproving] = useState(false);

    const [promotingLearners, setPromotingLearners] = useState<DashboardLearner[] | null>(null);
    const [promoteCohortId, setPromoteCohortId] = useState<string>('');
    const [isPromoting, setIsPromoting] = useState(false);

    const [approvalMode, setApprovalMode] = useState<'standard' | 'shadow' | 'offline'>('standard');
    const [showBulkResultsImporter, setShowBulkResultsImporter] = useState(false);

    const [statusModal, setStatusModal] = useState<{
        isOpen: boolean;
        type: 'info' | 'success' | 'error' | 'warning';
        title: string;
        message: string;
        confirmText?: string;
        cancelText?: string;
        onConfirm: () => void;
        onCancel?: () => void;
    } | null>(null);

    const cohortDict = useMemo(() => {
        const dict: Record<string, Cohort> = {};
        activeCohorts.forEach(c => { if (c.id) dict[c.id] = c; });
        return dict;
    }, [activeCohorts]);

    const progDict = useMemo(() => {
        const dict: Record<string, any> = {};
        programmes?.forEach(p => { if (p.id) dict[p.id] = p; });
        return dict;
    }, [programmes]);

    const campusDict = useMemo(() => {
        const dict: Record<string, any> = {};
        settings?.campuses?.forEach(c => { if (c.id) dict[c.id] = c; });
        return dict;
    }, [settings?.campuses]);

    const filteredLearners = useMemo(() => {
        let sourceData: DashboardLearner[] = [];

        if (viewMode === 'staging') sourceData = stagingLearners;
        else if (viewMode === 'bootcamp') sourceData = learners.filter(l => l.isBootcamp === true);
        else if (viewMode === 'offline') sourceData = learners.filter(l => l.isOffline === true && !l.isBootcamp);
        else sourceData = learners.filter(l => !l.isOffline && !l.isBootcamp);

        const s = urlSearchTerm.toLowerCase();

        return sourceData.filter(learner => {
            if (hiddenDraftIds.has(learner.id)) return false;

            const isArchived = learner.isArchived === true;
            const isDormant = !learner.enrollmentId;

            if (viewMode !== 'staging') {
                if (showArchived && !isArchived) return false;
                if (!showArchived && isArchived) return false;
            }

            if (s && !(
                learner.fullName?.toLowerCase().includes(s) ||
                learner.idNumber?.includes(s) ||
                learner.email?.toLowerCase().includes(s)
            )) return false;

            if (viewMode !== 'staging' && selectedYear !== 'all') {
                if (isDormant) return false;
                const y = learner.trainingStartDate ? learner.trainingStartDate.substring(0, 4) : 'Unknown';
                if (y !== selectedYear) return false;
            }

            if (selectedQualification !== 'all') {
                const activeProgId = isDormant ? null : ((learner as any).programmeId || (learner as any).qualificationId || cohortDict[learner.cohortId || '']?.programmeId || cohortDict[learner.cohortId || '']?.qualificationId);
                const progObj = activeProgId ? progDict[activeProgId] : null;
                const qualName = progObj ? progObj.name : learner.qualification?.name;
                if (qualName !== selectedQualification) return false;
            }

            if (viewMode === 'active' && filterStatus !== 'all') {
                if (filterStatus === 'pending_setup') {
                    if (learner.profileCompleted) return false;
                } else if (filterStatus === 'active') {
                    if (learner.status !== 'active' || !learner.profileCompleted) return false;
                } else {
                    if (learner.status !== filterStatus) return false;
                }
            }

            if ((viewMode === 'active' || viewMode === 'offline') && web3Status !== 'all') {
                if (web3Status === 'minted' && !learner.isBlockchainVerified) return false;
                if (web3Status === 'pending' && learner.isBlockchainVerified) return false;
            }

            if (selectedCampus !== 'all') {
                if (isDormant) return false;
                const learnerCohort = cohortDict[learner.cohortId || ''];
                const activeCampusId = learner.campusId || learnerCohort?.campusId;
                if (activeCampusId !== selectedCampus) return false;
            }

            return true;
        });
    }, [learners, stagingLearners, viewMode, urlSearchTerm, filterStatus, selectedYear, selectedQualification, selectedCampus, showArchived, web3Status, hiddenDraftIds, cohortDict, progDict]);

    // ─── PAGINATION ───
    const totalPages = Math.max(1, Math.ceil(filteredLearners.length / itemsPerPage));
    const safePage = Math.min(currentPage, totalPages);

    useEffect(() => {
        if (currentPage > totalPages && filteredLearners.length > 0) {
            updateUrlParam('page', totalPages);
        }
    }, [currentPage, totalPages, filteredLearners.length]);

    const paginatedLearners = useMemo(() => {
        const startIdx = (safePage - 1) * itemsPerPage;
        return filteredLearners.slice(startIdx, startIdx + itemsPerPage);
    }, [filteredLearners, safePage, itemsPerPage]);

    const rangeStart = filteredLearners.length === 0 ? 0 : (safePage - 1) * itemsPerPage + 1;
    const rangeEnd = Math.min(safePage * itemsPerPage, filteredLearners.length);

    const availableYears = useMemo(() => {
        const years = new Set<string>();
        for (let i = 0; i < learners.length; i++) {
            const l = learners[i];
            if (l.trainingStartDate && l.enrollmentId) years.add(l.trainingStartDate.substring(0, 4));
        }
        return Array.from(years).sort().reverse();
    }, [learners]);

    const availableQualifications = useMemo(() => {
        const quals = new Set<string>();
        programmes?.forEach(p => { if (p.name) quals.add(p.name); });
        for (let i = 0; i < learners.length; i++) {
            if (learners[i].qualification?.name) quals.add(learners[i].qualification.name);
        }
        for (let i = 0; i < stagingLearners.length; i++) {
            if (stagingLearners[i].qualification?.name) quals.add(stagingLearners[i].qualification.name);
        }
        return Array.from(quals).sort();
    }, [learners, stagingLearners, programmes]);

    const activeCount = learners.filter(l => !l.isArchived && !l.isOffline && !l.isBootcamp).length;
    const bootcampCount = learners.filter(l => !l.isArchived && l.isBootcamp).length;
    const offlineCount = learners.filter(l => !l.isArchived && l.isOffline && !l.isBootcamp).length;
    const stagingCount = stagingLearners.filter(l => !hiddenDraftIds.has(l.id)).length;
    const totalPipeline = activeCount + bootcampCount + offlineCount + stagingCount;

    const archivedCount = viewMode === 'offline'
        ? learners.filter(l => l.isArchived && l.isOffline && !l.isBootcamp).length
        : viewMode === 'bootcamp'
            ? learners.filter(l => l.isArchived && l.isBootcamp).length
            : learners.filter(l => l.isArchived && !l.isOffline && !l.isBootcamp).length;

    const handleSelectAll = (e: React.ChangeEvent<HTMLInputElement>) => {
        if (e.target.checked) {
            const validIds = paginatedLearners
                .filter(l => viewMode !== 'staging' || (l.idNumber && l.idNumber.trim() !== "" && !/E\+/i.test(l.idNumber)))
                .map(l => l.id);
            setSelectedIds(new Set(validIds));
        } else {
            setSelectedIds(new Set());
        }
    };

    const handleSelectOne = (learner: DashboardLearner) => {
        const isScientificNotation = /E\+/i.test(learner.idNumber || "");
        if (viewMode === 'staging' && (!learner.idNumber || learner.idNumber.trim() === "" || isScientificNotation)) {
            setStatusModal({
                isOpen: true,
                type: 'error',
                title: 'Action Blocked',
                message: `This profile data is corrupt due to a missing ID or Excel float serialization (${learner.idNumber}). You must edit the field layout before approving.`,
                onConfirm: () => setStatusModal(null)
            });
            return;
        }
        const next = new Set(selectedIds);
        next.has(learner.id) ? next.delete(learner.id) : next.add(learner.id);
        setSelectedIds(next);
    };

    const executeBulkAction = (action: 'approve' | 'restore' | 'archive' | 'discard' | 'promote') => {
        const sourceList = viewMode === 'staging' ? stagingLearners : learners;
        const selected = sourceList.filter(l => selectedIds.has(l.id));

        if (action === 'approve') {
            setApprovalMode('standard');
            setApprovingLearners(selected);
        } else if (action === 'restore') {
            onBulkRestore?.(selected);
        } else if (action === 'archive') {
            setStatusModal({
                isOpen: true,
                type: 'warning',
                title: 'Bulk Archive',
                message: `Are you sure you want to archive ${selected.length} selected enrollment(s)?`,
                confirmText: 'Yes, Archive All',
                cancelText: 'Cancel',
                onCancel: () => setStatusModal(null),
                onConfirm: () => {
                    setStatusModal(null);
                    onBulkArchive?.(selected);
                }
            });
            return;
        } else if (action === 'promote') {
            setPromotingLearners(selected);
        } else if (action === 'discard') {
            setStatusModal({
                isOpen: true,
                type: 'error',
                title: 'Bulk Discard Drafts',
                message: `Are you sure you want to discard ${selected.length} selected staging draft(s)? This action cannot be undone.`,
                confirmText: 'Yes, Discard All',
                cancelText: 'Cancel',
                onCancel: () => setStatusModal(null),
                onConfirm: () => {
                    setStatusModal(null);
                    onBulkDiscard?.(selected);
                }
            });
            return;
        }
        setSelectedIds(new Set());
    };

    const handleCopyLink = (learnerId: string, idNumber: string) => {
        const link = `${window.location.origin}/sor/${learnerId}`;
        navigator.clipboard.writeText(link).then(() => {
            setCopiedId(idNumber);
            setTimeout(() => setCopiedId(null), 2000);
        });
    };

    const executeForceActive = async (learner: DashboardLearner) => {
        setStatusModal(null);
        try {
            const batch = writeBatch(db);
            const timestamp = new Date().toISOString();

            const learnerRef = doc(db, "learners", learner.learnerId || learner.id);
            batch.set(learnerRef, {
                authStatus: "active",
                profileCompleted: true,
                status: "active",
                updatedAt: timestamp
            }, { merge: true });

            if (learner.enrollmentId) {
                const enrollmentRef = doc(db, "enrollments", learner.enrollmentId);
                batch.set(enrollmentRef, {
                    status: "active",
                    updatedAt: timestamp
                }, { merge: true });
            }

            await batch.commit();
            if (fetchLearners) await fetchLearners(true);

            setStatusModal({
                isOpen: true,
                type: 'success',
                title: 'Status Updated',
                message: `${learner.fullName} has been forced Active.`,
                onConfirm: () => setStatusModal(null)
            });

        } catch (error) {
            console.error("Failed to force active:", error);
            setStatusModal({
                isOpen: true,
                type: 'error',
                title: 'Update Failed',
                message: 'Failed to force active status.',
                onConfirm: () => setStatusModal(null)
            });
        }
    };

    const handleForceActive = (learner: DashboardLearner) => {
        setStatusModal({
            isOpen: true,
            type: 'warning',
            title: 'Force Active Status',
            message: `Force ${learner.fullName} to Active status? This overrides the email invite requirement.`,
            confirmText: 'Yes, Force Active',
            cancelText: 'Cancel',
            onCancel: () => setStatusModal(null),
            onConfirm: () => executeForceActive(learner)
        });
    };

    const handleDownloadTemplate = (type: 'enrollment' | 'results', format: 'csv' | 'xlsx') => {
        const basePath = '/templates';
        const filePrefix = type === 'enrollment' ? '/learners/Learner_Enrolment_Template' : '/results/Statement_Of_Results _Template';
        const link = document.createElement("a");
        link.href = `${basePath}/${filePrefix}.${format}`;
        link.download = `${filePrefix}.${format}`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
    };

    const handleExport = () => {
        const csvContent = "data:text/csv;charset=utf-8," +
            ["Full Name,ID Number,Class / Cohort,Campus,Qualification,Enrollment Status,Account Setup,Start Date,Auth Status,Web3 Verified"].concat(
                filteredLearners.map(l => {
                    const isDormant = !l.enrollmentId;
                    const cohortObj = isDormant ? null : cohortDict[l.cohortId || ''];
                    const cohortName = cohortObj?.name || 'Unassigned';

                    const activeCampusId = isDormant ? null : (l.campusId || cohortObj?.campusId);
                    const campusName = activeCampusId && campusDict[activeCampusId] ? campusDict[activeCampusId].name : 'Unassigned';

                    const activeProgId = isDormant ? null : ((l as any).programmeId || (l as any).qualificationId || cohortObj?.programmeId || cohortObj?.qualificationId);
                    const progObj = activeProgId ? progDict[activeProgId] : null;
                    const qualName = progObj ? progObj.name : (l.qualification?.name || 'N/A');

                    const accountStatus = (l.profileCompleted || l.isOffline || l.isBootcamp) ? 'Active' : 'Pending Setup';

                    return `"${l.fullName}","${l.idNumber}","${cohortName}","${campusName}","${qualName}","${l.status}","${accountStatus}","${l.trainingStartDate}","${l.profileCompleted ? 'Registered' : 'Pending'}","${l.isBlockchainVerified ? 'Yes' : 'No'}"`;
                })
            ).join("\n");
        const link = document.createElement("a");
        link.setAttribute("href", encodeURI(csvContent));
        link.setAttribute("download", `learners_enrollments_${viewMode}_${new Date().toISOString().split('T')[0]}.csv`);
        document.body.appendChild(link);
        link.click();
    };

    const handleSaveBulkResults = async (parsedLearners: any[]) => {
        try {
            const batch = writeBatch(db);
            const timestamp = new Date().toISOString();

            parsedLearners.forEach(learner => {
                const targetCohortId = learner.cohortId || "";

                if (learner.isUpdate && learner.existingId) {
                    const targetEnrollmentId = learner.enrollmentId || learner.existingId;
                    const ref = doc(db, "enrollments", targetEnrollmentId);

                    batch.set(ref, {
                        knowledgeModules: learner.knowledgeModules,
                        practicalModules: learner.practicalModules,
                        workExperienceModules: learner.workExperienceModules,
                        qualification: learner.qualification,
                        updatedAt: timestamp
                    }, { merge: true });
                } else {
                    const profileId = learner.idNumber || doc(collection(db, "learners")).id;

                    const learnerRef = doc(db, "learners", profileId);
                    batch.set(learnerRef, {
                        ...learner,
                        id: profileId,
                        learnerId: profileId,
                        authUid: profileId,
                        cohortId: targetCohortId || deleteField(),
                        status: "active",
                        authStatus: "pending",
                        isDraft: false,
                        isOffline: true,
                        isBootcamp: false,
                        createdAt: timestamp,
                        createdBy: currentUser?.uid || "admin"
                    }, { merge: true });

                    const enrollmentId = targetCohortId ? `${targetCohortId}_${profileId}` : `RPL_${profileId}`;
                    const enrollmentRef = doc(db, "enrollments", enrollmentId);

                    batch.set(enrollmentRef, {
                        id: enrollmentId,
                        learnerId: profileId,
                        cohortId: targetCohortId || deleteField(),
                        status: "active",
                        isOffline: true,
                        qualification: learner.qualification || {},
                        knowledgeModules: learner.knowledgeModules || [],
                        practicalModules: learner.practicalModules || [],
                        workExperienceModules: learner.workExperienceModules || [],
                        enrolledAt: timestamp,
                        updatedAt: timestamp,
                        assignedBy: currentUser?.uid || "admin"
                    }, { merge: true });
                }
            });

            await batch.commit();
            if (fetchLearners) await fetchLearners(true);
            setShowBulkResultsImporter(false);
        } catch (error) {
            console.error("Batch Save Error", error);
            throw error;
        }
    };

    const handleConfirmApprove = async () => {
        if (!approvingLearners || approvingLearners.length === 0) return;
        setIsApproving(true);
        try {
            if (onBulkApprove) await onBulkApprove(approvingLearners, approvalMode);
            setApprovingLearners(null);
        } catch (err) {
            console.error("Approval failed", err);
            setStatusModal({
                isOpen: true,
                type: 'error',
                title: 'Approval Failed',
                message: 'Failed to approve staged learners. Please check the logs and try again.',
                onConfirm: () => setStatusModal(null)
            });
        } finally {
            setIsApproving(false);
        }
    };

    const handleConfirmPromote = async () => {
        if (!promotingLearners || promotingLearners.length === 0) return;

        setIsPromoting(true);
        try {
            const batch = writeBatch(db);
            const timestamp = new Date().toISOString();

            const targetCohortId = promoteCohortId || "";

            promotingLearners.forEach(learner => {
                const trueLearnerId = learner.idNumber || learner.learnerId || (learner.id?.includes('_') ? learner.id.substring(learner.id.indexOf('_') + 1) : learner.id);

                const learnerRef = doc(db, "learners", trueLearnerId);
                const newEnrollmentId = targetCohortId ? `${targetCohortId}_${trueLearnerId}` : `GENERAL_${trueLearnerId}`;
                const enrollmentRef = doc(db, "enrollments", newEnrollmentId);

                batch.set(learnerRef, {
                    isBootcamp: false,
                    cohortId: targetCohortId || deleteField(),
                    enrollmentId: newEnrollmentId,
                    authStatus: "pending",
                    status: "active",
                    updatedAt: timestamp
                }, { merge: true });

                batch.set(enrollmentRef, {
                    id: newEnrollmentId,
                    learnerId: trueLearnerId,
                    cohortId: targetCohortId || deleteField(),
                    status: "active",
                    isBootcamp: false,
                    enrolledAt: timestamp,
                    updatedAt: timestamp,
                    assignedBy: currentUser?.uid || "admin"
                }, { merge: true });

                const oldEnrollmentId = learner.enrollmentId || (learner.id?.includes('_') ? learner.id : null);
                if (oldEnrollmentId && oldEnrollmentId !== newEnrollmentId) {
                    batch.set(doc(db, "enrollments", oldEnrollmentId), {
                        status: "transferred",
                        isBootcamp: false,
                        transferredTo: targetCohortId || deleteField(),
                        updatedAt: timestamp
                    }, { merge: true });
                }
            });

            await batch.commit();
            if (fetchLearners) await fetchLearners(true);

            const promotedCount = promotingLearners.length;
            setPromotingLearners(null);
            setPromoteCohortId('');
            setSelectedIds(new Set());

            setStatusModal({
                isOpen: true,
                type: 'success',
                title: 'Promotion Successful',
                message: `Successfully promoted ${promotedCount} learner(s) to active enrollment! They are now ready for manual email invites.`,
                onConfirm: () => setStatusModal(null)
            });

        } catch (error) {
            console.error("Promotion failed", error);
            setStatusModal({
                isOpen: true,
                type: 'error',
                title: 'Promotion Failed',
                message: 'Failed to promote learners to active status. Check console for details.',
                onConfirm: () => setStatusModal(null)
            });
        } finally {
            setIsPromoting(false);
        }
    };

    const handleConfirmDiscard = async () => {
        if (!discardingLearner) return;
        setIsDiscarding(true);
        try {
            await deleteDoc(doc(db, "staging_learners", discardingLearner.id));
            setHiddenDraftIds(prev => { const next = new Set(prev); next.add(discardingLearner.id); return next; });
            setDiscardingLearner(null);
        } catch (err) {
            console.error("Failed to discard draft", err);
            setStatusModal({
                isOpen: true,
                type: 'error',
                title: 'Discard Failed',
                message: 'Failed to discard staged record. Check console for details.',
                onConfirm: () => setStatusModal(null)
            });
        } finally {
            setIsDiscarding(false);
        }
    };

    const handleConfirmDelete = async () => {
        if (!deletingLearner || !deleteReason.trim()) return;
        setIsDeleting(true);
        try {
            if (onDeletePermanent) {
                await onDeletePermanent(deletingLearner, {
                    reason: deleteReason,
                    adminId: currentUser?.uid || 'unknown',
                    adminName: currentUser?.fullName || 'Anonymous Admin'
                });
            }
            setDeletingLearner(null);
            setDeleteReason('');
        } catch (err) {
            console.error("Delete failed", err);
            setStatusModal({
                isOpen: true,
                type: 'error',
                title: 'Delete Failed',
                message: 'Failed to permanently delete learner. Check console for details.',
                onConfirm: () => setStatusModal(null)
            });
        } finally {
            setIsDeleting(false);
        }
    };

    const dateLabel = useMemo(
        () => new Date().toLocaleDateString('en-ZA', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }),
        []
    );

    const selectableOnPage = paginatedLearners.filter(l =>
        viewMode !== 'staging' || (l.idNumber && l.idNumber.trim() !== "" && !/E\+/i.test(l.idNumber))
    );

    return (
        <div className="do-page do-dir-page" style={{ padding: 0 }}>

            {/* ── LAYER 1 · HERO (Matches DashboardOverview) ── */}
            <header className="do-hero">
                <div className="do-hero__left">
                    <div className="do-hero__icon"><GraduationCap size={28} /></div>
                    <div>
                        <span className="do-hero__eyebrow">People & Cohorts · Enrolments</span>
                        <h1 className="do-hero__title">Learner Enrollments</h1>
                        <p className="do-hero__sub">
                            Manage active QCTO & Bootcamp students, staging import drafts, and offline RPL credentials.
                        </p>
                    </div>
                </div>

                <div className="do-hero__right">
                    <span className="do-hero__date">{dateLabel}</span>
                    <span className={`do-pill ${stagingCount > 0 ? 'is-warn' : 'is-ok'}`}>
                        {stagingCount > 0
                            ? <><AlertTriangle size={13} /> {stagingCount} draft{stagingCount !== 1 ? 's' : ''} in staging</>
                            : <><CheckCircle2 size={13} /> {activeCount + bootcampCount} active enrolments</>}
                    </span>
                </div>
            </header>

            {/* ── LAYER 2 · FLOATING KPI CARDS (Overlapping Hero Edge) ── */}
            <section className="do-actions" aria-label="Enrollment Metrics">
                <EnrollmentStatCard
                    index={0}
                    tone="ok"
                    icon={<GraduationCap size={18} />}
                    label="Active Enrollments"
                    status="QCTO / Full"
                    value={activeCount}
                    pct={totalPipeline > 0 ? Math.round((activeCount / totalPipeline) * 100) : 0}
                    ofText={`of ${totalPipeline} pipeline`}
                    hint="Active qualification enrolments"
                    onClick={() => handleViewModeChange('active')}
                />
                <EnrollmentStatCard
                    index={1}
                    tone="info"
                    icon={<Users size={18} />}
                    label="Bootcamp Cohort"
                    status="Pre-selection"
                    value={bootcampCount}
                    pct={totalPipeline > 0 ? Math.round((bootcampCount / totalPipeline) * 100) : 0}
                    ofText="bootcamp learners"
                    hint="Active pre-selection & bootcamp applicants"
                    onClick={() => handleViewModeChange('bootcamp')}
                />
                <EnrollmentStatCard
                    index={2}
                    tone={stagingCount > 0 ? 'warn' : 'violet'}
                    icon={<Layers size={18} />}
                    label={stagingCount > 0 ? 'Staging Queue' : 'Offline / RPL'}
                    status={stagingCount > 0 ? 'Needs review' : 'Legacy ledger'}
                    value={stagingCount > 0 ? stagingCount : offlineCount}
                    pct={totalPipeline > 0 ? Math.round(((stagingCount > 0 ? stagingCount : offlineCount) / totalPipeline) * 100) : 0}
                    ofText={stagingCount > 0 ? 'staged drafts' : `${offlineCount} offline records`}
                    hint={stagingCount > 0 ? `${offlineCount} offline RPL · ${stagingCount} pending approval` : 'Imported Statement of Results records'}
                    onClick={() => handleViewModeChange(stagingCount > 0 ? 'staging' : 'offline')}
                />
            </section>

            {/* ── NAVIGATION TABS ── */}
            <div className="do-att-tabs" role="tablist">
                <button
                    type="button"
                    role="tab"
                    aria-selected={viewMode === 'active'}
                    className={`do-att-tab ${viewMode === 'active' ? 'is-active' : ''}`}
                    onClick={() => handleViewModeChange('active')}
                >
                    Enrollments (Active) <span className="do-chip">{activeCount}</span>
                </button>
                <button
                    type="button"
                    role="tab"
                    aria-selected={viewMode === 'bootcamp'}
                    className={`do-att-tab ${viewMode === 'bootcamp' ? 'is-active' : ''}`}
                    onClick={() => handleViewModeChange('bootcamp')}
                >
                    Bootcamp / Pre-selection <span className="do-chip">{bootcampCount}</span>
                </button>
                <button
                    type="button"
                    role="tab"
                    aria-selected={viewMode === 'offline'}
                    className={`do-att-tab ${viewMode === 'offline' ? 'is-active' : ''}`}
                    onClick={() => handleViewModeChange('offline')}
                >
                    Offline / RPL <span className="do-chip">{offlineCount}</span>
                </button>
                <button
                    type="button"
                    role="tab"
                    aria-selected={viewMode === 'staging'}
                    className={`do-att-tab ${viewMode === 'staging' ? 'is-active' : ''}`}
                    onClick={() => handleViewModeChange('staging')}
                >
                    Staging Area {stagingCount > 0 && <span className="do-att-badge">{stagingCount}</span>}
                </button>
            </div>

            {/* ── FILTER TOOLBAR ── */}
            <div className="do-toolbar">
                <div className="do-toolbar__left" style={{ flex: 1 }}>
                    <div className="do-field" style={{ flex: '1 1 220px', maxWidth: 320 }}>
                        <Search size={14} />
                        <input
                            type="text"
                            placeholder="Search by name, ID or email…"
                            value={localSearch}
                            onChange={e => setLocalSearch(e.target.value)}
                            style={{ width: '100%' }}
                        />
                        {localSearch && (
                            <button
                                type="button"
                                onClick={() => updateUrlParam('q', '')}
                                aria-label="Clear search"
                                style={{ background: 'none', border: 'none', cursor: 'pointer', display: 'flex', padding: 0 }}
                            >
                                <X size={13} color="var(--do-muted)" />
                            </button>
                        )}
                    </div>

                    <div className="do-field">
                        <GraduationCap size={13} />
                        <select value={selectedQualification} onChange={e => updateUrlParam('qual', e.target.value)}>
                            <option value="all">All Qualifications</option>
                            {availableQualifications.map(qual => <option key={qual} value={qual}>{qual}</option>)}
                        </select>
                    </div>

                    <div className="do-field">
                        <MapPin size={13} />
                        <select value={selectedCampus} onChange={e => updateUrlParam('campus', e.target.value)}>
                            <option value="all">All Locations</option>
                            {settings?.campuses?.map(campus => <option key={campus.id} value={campus.id}>{campus.name}</option>)}
                        </select>
                    </div>

                    {(viewMode === 'active' || viewMode === 'offline') && (
                        <>
                            <div className="do-field">
                                <Calendar size={13} />
                                <select value={selectedYear} onChange={e => updateUrlParam('year', e.target.value)}>
                                    <option value="all">All Years</option>
                                    {availableYears.map(year => <option key={year} value={year}>{year} Cohort</option>)}
                                </select>
                            </div>

                            <div className="do-field">
                                <ShieldCheck size={13} />
                                <select value={web3Status} onChange={e => updateUrlParam('web3', e.target.value)}>
                                    <option value="all">All Web3 Status</option>
                                    <option value="minted">Minted (Secured)</option>
                                    <option value="pending">Pending Issuance</option>
                                </select>
                            </div>

                            {viewMode === 'active' && (
                                <div className="do-field">
                                    <Filter size={13} />
                                    <select value={filterStatus} onChange={e => updateUrlParam('status', e.target.value)}>
                                        <option value="all">All Account Statuses</option>
                                        <option value="active">Active (Registered)</option>
                                        <option value="pending_setup">Pending Setup</option>
                                        <option value="dropped">Dropped / Withdrawn</option>
                                    </select>
                                </div>
                            )}

                            <label className="do-field" style={{ cursor: 'pointer', background: showArchived ? '#fffbeb' : 'var(--do-canvas)', borderColor: showArchived ? '#fde68a' : 'var(--do-line)' }}>
                                <input
                                    type="checkbox"
                                    checked={showArchived}
                                    onChange={e => updateUrlParam('archived', e.target.checked)}
                                    style={{ margin: 0 }}
                                />
                                <span>Archived ({archivedCount})</span>
                            </label>
                        </>
                    )}
                </div>

                <div className="do-toolbar__right">
                    {hasActiveFilters && (
                        <button type="button" className="do-btn do-btn--crit" onClick={handleClearFilters}>
                            <X size={13} /> Clear Filters
                        </button>
                    )}

                    <div className="do-field">
                        <span>Rows:</span>
                        <select
                            value={itemsPerPage}
                            onChange={e => updateUrlParam('limit', Number(e.target.value))}
                            aria-label="Rows per page"
                        >
                            {PAGE_SIZE_OPTIONS.map(opt => (
                                <option key={opt} value={opt}>{opt} / page</option>
                            ))}
                        </select>
                    </div>
                </div>
            </div>

            {/* ── ACTION / BULK RIBBON ── */}
            {selectedIds.size > 0 ? (
                <div className="do-toolbar" style={{ background: 'var(--do-ink)', color: 'var(--do-surface)', borderTopColor: 'var(--do-accent)' }}>
                    <div className="do-toolbar__left">
                        <span style={{ fontFamily: 'var(--font-heading)', fontSize: '0.78rem', fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase' }}>
                            {selectedIds.size} Enrollment{selectedIds.size !== 1 ? 's' : ''} Selected
                        </span>
                    </div>
                    <div className="do-toolbar__right">
                        {viewMode === 'staging' && (
                            <>
                                <button type="button" className="do-btn do-btn--accent" onClick={() => executeBulkAction('approve')}>
                                    <ClipboardCheck size={14} /> Approve Selected
                                </button>
                                <button type="button" className="do-btn do-btn--crit" onClick={() => executeBulkAction('discard')}>
                                    <Trash2 size={14} /> Discard Drafts
                                </button>
                            </>
                        )}
                        {viewMode === 'bootcamp' && !showArchived && (
                            <button type="button" className="do-btn do-btn--accent" onClick={() => executeBulkAction('promote')}>
                                <UserCheck size={14} /> Promote to Active
                            </button>
                        )}
                        {viewMode !== 'staging' && (
                            showArchived ? (
                                <button type="button" className="do-btn do-btn--accent" onClick={() => executeBulkAction('restore')}>
                                    <RotateCcw size={14} /> Restore
                                </button>
                            ) : (
                                <button type="button" className="do-btn do-btn--warn" onClick={() => executeBulkAction('archive')}>
                                    <ArchiveIcon size={14} /> Archive
                                </button>
                            )
                        )}
                    </div>
                </div>
            ) : (
                <div className="do-toolbar" style={{ borderTop: '1px solid var(--do-line)' }}>
                    <div className="do-toolbar__left">
                        {viewMode !== 'active' && viewMode !== 'bootcamp' && (
                            <>
                                <div className="do-field">
                                    <span>Profiles:</span>
                                    <button type="button" className="do-btn do-btn--outline do-btn--xs" onClick={() => handleDownloadTemplate('enrollment', 'xlsx')} title="Download Excel Profile Template">
                                        <FileSpreadsheet size={12} /> .XLSX
                                    </button>
                                    <button type="button" className="do-btn do-btn--outline do-btn--xs" onClick={() => handleDownloadTemplate('enrollment', 'csv')} title="Download CSV Profile Template">
                                        <FileText size={12} /> .CSV
                                    </button>
                                    <button type="button" className="do-btn do-btn--ink do-btn--xs" onClick={onUpload}>
                                        <Upload size={12} /> Import
                                    </button>
                                    <button type="button" className="do-btn do-btn--outline do-btn--xs" onClick={handleExport}>
                                        <Download size={12} /> Export
                                    </button>
                                </div>

                                <div className="do-field">
                                    <span>Results:</span>
                                    <button type="button" className="do-btn do-btn--outline do-btn--xs" onClick={() => handleDownloadTemplate('results', 'xlsx')}>
                                        <FileSpreadsheet size={12} /> Template
                                    </button>
                                    <button type="button" className="do-btn do-btn--accent do-btn--xs" onClick={() => setShowBulkResultsImporter(true)}>
                                        <Layers size={12} /> Bulk Import Results
                                    </button>
                                </div>
                            </>
                        )}

                        {viewMode === 'bootcamp' && (
                            <div className="do-field">
                                <span>Bootcamp:</span>
                                <button type="button" className="do-btn do-btn--ink do-btn--xs" onClick={onUpload}>
                                    <Upload size={12} /> Import Applicants
                                </button>
                                <button type="button" className="do-btn do-btn--outline do-btn--xs" onClick={handleExport}>
                                    <Download size={12} /> Export List
                                </button>
                            </div>
                        )}
                    </div>

                    <div className="do-toolbar__right">
                        <button type="button" className="do-btn do-btn--ink" onClick={onAdd}>
                            <Plus size={14} /> Add Single
                        </button>
                    </div>
                </div>
            )}

            {/* ── ENROLLMENTS LEDGER PANEL ── */}
            <div className="do-panel">
                <div className="do-panel__head">
                    <h3>
                        <GraduationCap size={16} />
                        {viewMode === 'active'
                            ? 'Active Enrollments Ledger'
                            : viewMode === 'bootcamp'
                                ? 'Bootcamp & Pre-selection Ledger'
                                : viewMode === 'offline'
                                    ? 'Offline / RPL Records'
                                    : 'Staging Import Queue'}
                    </h3>
                    <span className="do-chip">
                        Showing {rangeStart}–{rangeEnd} of {filteredLearners.length.toLocaleString()}
                    </span>
                </div>

                <div className="mlab-table-wrap" style={{ border: 'none', borderRadius: 0 }}>
                    <table className="mlab-table">
                        <thead>
                            <tr>
                                <th style={{ width: '40px', textAlign: 'center' }}>
                                    <input
                                        type="checkbox"
                                        onChange={handleSelectAll}
                                        checked={selectableOnPage.length > 0 && selectedIds.size === selectableOnPage.length}
                                    />
                                </th>
                                <th>Learner</th>
                                <th>Location / Cohort</th>
                                <th>Qualification</th>
                                <th>Status</th>
                                <th>Web3 Status</th>
                                <th style={{ textAlign: 'right' }}>Actions</th>
                            </tr>
                        </thead>
                        <tbody>
                            {paginatedLearners.map(learner => {
                                const isSelected = selectedIds.has(learner.id);
                                const isStagingBroken = viewMode === 'staging' && (!learner.idNumber || learner.idNumber.trim() === "" || /E\+/i.test(learner.idNumber));

                                const isDormant = !learner.enrollmentId;
                                const cohortObj = isDormant ? null : cohortDict[learner.cohortId || ''];
                                const cohortName = cohortObj ? cohortObj.name : 'Unassigned';

                                const activeCampusId = isDormant ? null : (learner.campusId || cohortObj?.campusId);
                                const campusName = activeCampusId && campusDict[activeCampusId] ? campusDict[activeCampusId].name : 'Location Pending';

                                const activeProgId = isDormant ? null : ((learner as any).programmeId || (learner as any).qualificationId || cohortDict[learner.cohortId || '']?.programmeId || cohortDict[learner.cohortId || '']?.qualificationId);
                                const progObj = activeProgId ? progDict[activeProgId] : null;

                                const qualName = progObj ? progObj.name : (learner.qualification?.name || 'No Qualification');
                                const saqaId = progObj ? progObj.saqaId : (learner.qualification?.saqaId || '');

                                const isPendingSetup = !learner.profileCompleted && !learner.isOffline && !learner.isBootcamp && viewMode !== 'staging';

                                const otherEnrollments = learner.idNumber ? learners.filter(l => l.idNumber === learner.idNumber && l.id !== learner.id) : [];
                                const isReturning = otherEnrollments.length > 0;
                                const multiCohortNames = otherEnrollments.map(l => {
                                    const c = cohortDict[l.cohortId || ''];
                                    return c ? c.name : (l.isBootcamp ? 'Bootcamp' : 'Unassigned Record');
                                }).filter(Boolean).join(' | ');

                                const rowTone = isStagingBroken
                                    ? 'do-t-crit'
                                    : learner.isArchived || learner.status === 'dropped'
                                        ? 'do-t-neutral'
                                        : isPendingSetup || viewMode === 'staging'
                                            ? 'do-t-warn'
                                            : 'do-t-ok';

                                return (
                                    <tr
                                        key={learner.id}
                                        className={`do-reg-row ${rowTone}`}
                                        style={isStagingBroken ? { background: '#fef2f2' } : isSelected ? { background: 'var(--do-tint)' } : undefined}
                                    >
                                        <td style={{ textAlign: 'center' }}>
                                            <input type="checkbox" checked={isSelected} onChange={() => handleSelectOne(learner)} disabled={isStagingBroken} />
                                        </td>

                                        <td>
                                            <div className="do-reg-learner">
                                                <span className="do-reg-avatar">
                                                    {(learner.fullName || '?').charAt(0)}
                                                </span>
                                                <div className="do-reg-learner__meta">
                                                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                                        <strong>{learner.fullName}</strong>
                                                        {learner.isArchived && <span className="do-status do-t-neutral">Archived</span>}
                                                        {isReturning && (
                                                            <span className="do-status do-t-info" title={`Also enrolled in: ${multiCohortNames}`}>
                                                                <History size={10} /> Multi-Course ({otherEnrollments.length + 1})
                                                            </span>
                                                        )}
                                                        {viewMode === 'staging' && (learner as any).isExistingUser && (
                                                            <span className="do-status do-t-info">
                                                                <UserCheck size={10} /> Existing Profile
                                                            </span>
                                                        )}
                                                    </div>

                                                    <span>
                                                        {isStagingBroken ? (
                                                            /E\+/i.test(learner.idNumber || "") ? (
                                                                <strong style={{ color: '#b91c1c', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                                                    <AlertTriangle size={11} /> Corrupted Key: Scientific Notation Truncation Error
                                                                </strong>
                                                            ) : (
                                                                <strong style={{ color: '#b91c1c', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                                                    <AlertTriangle size={11} /> Missing ID Anchor — Cannot Import
                                                                </strong>
                                                            )
                                                        ) : (
                                                            `${learner.idNumber} · ${learner.trainingStartDate?.substring(0, 4) || 'No Year'}`
                                                        )}
                                                    </span>
                                                </div>
                                            </div>
                                        </td>

                                        <td>
                                            <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: '0.8rem', fontWeight: 700, color: isDormant ? 'var(--do-muted)' : 'var(--do-ink)' }}>
                                                    <MapPin size={12} color={isDormant ? 'var(--do-muted)' : 'var(--do-accent-deep)'} />
                                                    {campusName}
                                                </span>
                                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: '0.75rem', color: isDormant ? '#dc2626' : 'var(--do-muted)' }}>
                                                    <Users size={11} />
                                                    {cohortName}
                                                </span>
                                            </div>
                                        </td>

                                        <td>
                                            <div style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--do-ink)' }} title={qualName}>{qualName}</div>
                                            <div style={{ fontSize: '0.72rem', fontFamily: 'monospace', color: 'var(--do-muted)' }}>{saqaId}</div>
                                        </td>

                                        <td>
                                            {learner.isArchived ? <span className="do-status do-t-neutral">Archived</span>
                                                : viewMode === 'staging' ? (
                                                    isStagingBroken
                                                        ? <span className="do-status do-t-crit">Corrupted</span>
                                                        : <span className="do-status do-t-warn">Draft</span>
                                                )
                                                    : learner.isBootcamp ? <span className="do-status do-t-ok">Applicant</span>
                                                        : learner.isOffline ? <span className="do-status do-t-violet">Offline / RPL</span>
                                                            : isPendingSetup ? <span className="do-status do-t-warn">Pending Setup</span>
                                                                : learner.status === 'dropped' ? <span className="do-status do-t-crit">Dropped</span>
                                                                    : isDormant ? <span className="do-status do-t-neutral">Unassigned</span>
                                                                        : <span className="do-status do-t-ok">Active</span>
                                            }
                                        </td>

                                        <td>
                                            {viewMode === 'staging'
                                                ? <span className="do-status do-t-neutral">Awaiting Approval</span>
                                                : learner.isBlockchainVerified
                                                    ? <span className="do-status do-t-ok"><i className="do-dot" /> Secured</span>
                                                    : <span className="do-status do-t-warn">Pending Mint</span>
                                            }
                                        </td>

                                        <td style={{ textAlign: 'right' }}>
                                            <div className="mlab-icon-btn-group" style={{ justifyContent: 'flex-end' }}>
                                                {viewMode === 'staging' && (
                                                    <button
                                                        type="button"
                                                        className="mlab-icon-btn mlab-icon-btn--green"
                                                        style={isStagingBroken ? { opacity: 0.4, cursor: 'not-allowed', background: '#cbd5e1', color: '#94a3b8', border: 'none' } : {}}
                                                        onClick={() => { if (!isStagingBroken) { setApprovalMode('standard'); setApprovingLearners([learner]); } }}
                                                        disabled={isStagingBroken}
                                                        title={isStagingBroken ? "Approval Blocked: Structural validation failed" : "Approve & Import"}
                                                    >
                                                        <ClipboardCheck size={14} />
                                                    </button>
                                                )}
                                                {viewMode === 'bootcamp' && !learner.isArchived && (
                                                    <button type="button" className="mlab-icon-btn mlab-icon-btn--green" onClick={() => setPromotingLearners([learner])} title="Promote to Active Enrollment">
                                                        <UserCheck size={14} />
                                                    </button>
                                                )}
                                                <button type="button" className="mlab-icon-btn mlab-icon-btn--blue" onClick={() => onEdit(learner)} title="Edit Details"><Edit size={14} /></button>
                                                {viewMode !== 'staging' && !learner.isArchived && !showArchived && (
                                                    <>
                                                        <button
                                                            type="button"
                                                            className="mlab-icon-btn mlab-icon-btn--emerald"
                                                            onClick={(e) => {
                                                                e.preventDefault();
                                                                e.stopPropagation();
                                                                navigate('/admin?tab=studio', { state: { learner } });
                                                            }}
                                                            title="Issue Certificate in Studio"
                                                        >
                                                            <Award size={14} />
                                                        </button>
                                                        <button type="button" className="mlab-icon-btn mlab-icon-btn--blue" onClick={() => navigate(`/sor/${learner.id}`)} title="View Results"><Eye size={14} /></button>
                                                        <button type="button" className="mlab-icon-btn mlab-icon-btn--blue" style={{ color: copiedId === learner.idNumber ? 'var(--mlab-emerald)' : '' }} onClick={() => handleCopyLink(learner.id, learner.idNumber)} title="Copy Public Verifier Link">{copiedId === learner.idNumber ? <ClipboardCheck size={14} /> : <Share2 size={14} />}</button>
                                                        {viewMode === 'active' && isPendingSetup && <button type="button" className="mlab-icon-btn" style={{ color: '#d97706', background: '#fef3c7', border: '1px solid #fde68a' }} onClick={() => handleForceActive(learner)} title="Force Active Status"><CheckSquare size={14} /></button>}
                                                        {viewMode === 'active' && <button type="button" className={`mlab-icon-btn ${learner.profileCompleted ? '' : 'mlab-icon-btn--green'}`} style={learner.profileCompleted ? { background: '#f8fafc', color: '#cbd5e1', cursor: 'not-allowed', border: '1px solid #e2e8f0' } : {}} onClick={() => !learner.profileCompleted && onInvite(learner)} disabled={learner.profileCompleted} title={learner.profileCompleted ? 'Learner registered' : 'Send Invite'}>{learner.profileCompleted ? <UserCheck size={14} /> : <Mail size={14} />}</button>}
                                                        <button type="button" className="mlab-icon-btn mlab-icon-btn--amber" onClick={() => onArchive(learner)} title="Archive Record"><ArchiveIcon size={14} /></button>
                                                    </>
                                                )}
                                                {(viewMode === 'offline' || viewMode === 'bootcamp' || learner.isArchived) && <button type="button" className="mlab-icon-btn mlab-icon-btn--red" onClick={() => setDeletingLearner(learner)} title="Delete Permanently"><Trash2 size={14} /></button>}
                                                {viewMode !== 'staging' && learner.isArchived && <button type="button" className="mlab-icon-btn mlab-icon-btn--emerald" onClick={() => onRestore(learner)} title="Restore"><RotateCcw size={14} /></button>}
                                                {viewMode === 'staging' && <button type="button" className="mlab-icon-btn mlab-icon-btn--red" onClick={() => setDiscardingLearner(learner)} title="Discard Draft"><X size={14} /></button>}
                                            </div>
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>

                    {/* ── EMPTY STATE ── */}
                    {filteredLearners.length === 0 && (
                        <div className="do-empty">
                            {viewMode === 'active'
                                ? (showArchived ? "No archived records found." : "No active learners found matching your criteria.")
                                : viewMode === 'bootcamp'
                                    ? (showArchived ? "No archived bootcamp records found." : "No bootcamp applicants found.")
                                    : viewMode === 'offline'
                                        ? (showArchived ? "No archived offline records found." : "No offline learners found. Upload an SoR CSV to import one.")
                                        : "Staging area is empty. Import a CSV to get started."}
                        </div>
                    )}
                </div>

                {/* ── PAGINATION PANEL CONTROLS ── */}
                {filteredLearners.length > 0 && (
                    <div className="do-pagination">
                        <span>
                            Showing <strong>{rangeStart}</strong>–<strong>{rangeEnd}</strong> of <strong>{filteredLearners.length.toLocaleString()}</strong> records
                        </span>

                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                            <div className="do-field" style={{ height: 32 }}>
                                <span>Per page:</span>
                                <select
                                    value={itemsPerPage}
                                    onChange={e => updateUrlParam('limit', Number(e.target.value))}
                                    aria-label="Select items per page"
                                >
                                    {PAGE_SIZE_OPTIONS.map(opt => (
                                        <option key={opt} value={opt}>{opt}</option>
                                    ))}
                                </select>
                            </div>

                            <button
                                type="button"
                                className="do-btn do-btn--outline"
                                onClick={() => updateUrlParam('page', safePage - 1)}
                                disabled={safePage <= 1}
                            >
                                <ChevronLeft size={14} /> Prev
                            </button>

                            <span style={{ fontFamily: 'var(--font-heading)', fontSize: '0.78rem', fontWeight: 700, padding: '0 6px', color: 'var(--do-ink)' }}>
                                Page {safePage} of {totalPages}
                            </span>

                            <button
                                type="button"
                                className="do-btn do-btn--outline"
                                onClick={() => updateUrlParam('page', safePage + 1)}
                                disabled={safePage >= totalPages}
                            >
                                Next <ChevronRight size={14} />
                            </button>
                        </div>
                    </div>
                )}
            </div>

            {showBulkResultsImporter && createPortal(
                <BulkResultsImportModal
                    existingLearners={learners}
                    cohorts={activeCohorts || []}
                    programmes={programmes || []}
                    onClose={() => setShowBulkResultsImporter(false)}
                    onSaveAll={handleSaveBulkResults}
                />,
                document.body
            )}

            {/* APPROVE MODAL */}
            {approvingLearners && approvingLearners.length > 0 && createPortal(
                <div className="do-page do-modal-overlay" onClick={() => setApprovingLearners(null)}>
                    <div className="do-modal do-t-info" onClick={e => e.stopPropagation()} style={{ maxWidth: 580 }}>
                        <div className="do-modal__head">
                            <div className="do-card__icon"><CheckSquare size={18} /></div>
                            <div className="do-modal__titles">
                                <h2>Approve {approvingLearners.length} Enrollment{approvingLearners.length > 1 ? 's' : ''}</h2>
                                <p>Select how these profiles should be activated in the system.</p>
                            </div>
                            <button type="button" className="do-modal__close" onClick={() => setApprovingLearners(null)} disabled={isApproving}>
                                <X size={16} />
                            </button>
                        </div>

                        <div className="do-modal__body">
                            <label
                                className="do-modal__subject"
                                style={{
                                    cursor: 'pointer',
                                    borderLeftColor: approvalMode === 'standard' ? 'var(--do-accent-deep)' : 'var(--do-line)',
                                    background: approvalMode === 'standard' ? 'var(--do-accent-bg)' : 'var(--do-canvas)'
                                }}
                            >
                                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
                                    <input
                                        type="radio"
                                        name="approval_mode"
                                        value="standard"
                                        checked={approvalMode === 'standard'}
                                        onChange={() => setApprovalMode('standard')}
                                        style={{ marginTop: 3 }}
                                    />
                                    <div>
                                        <strong style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                            <Mail size={14} /> Standard Activation
                                        </strong>
                                        <p style={{ margin: '4px 0 0', fontSize: '0.8rem', color: 'var(--do-muted)', lineHeight: 1.45 }}>
                                            Creates live Firebase Auth accounts. Learners receive an email invitation to set up their password and access the platform.
                                        </p>
                                    </div>
                                </div>
                            </label>

                            <label
                                className="do-modal__subject"
                                style={{
                                    cursor: 'pointer',
                                    borderLeftColor: approvalMode === 'shadow' ? '#0284c7' : 'var(--do-line)',
                                    background: approvalMode === 'shadow' ? '#f0f9ff' : 'var(--do-canvas)'
                                }}
                            >
                                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
                                    <input
                                        type="radio"
                                        name="approval_mode"
                                        value="shadow"
                                        checked={approvalMode === 'shadow'}
                                        onChange={() => setApprovalMode('shadow')}
                                        style={{ marginTop: 3 }}
                                    />
                                    <div>
                                        <strong style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                            <MonitorOff size={14} /> Shadow Profiles (Bootcamp)
                                        </strong>
                                        <p style={{ margin: '4px 0 0', fontSize: '0.8rem', color: 'var(--do-muted)', lineHeight: 1.45 }}>
                                            Enrolls them in the active cohort for attendance tracking <strong>without</strong> creating a login account or sending emails.
                                        </p>
                                    </div>
                                </div>
                            </label>

                            <label
                                className="do-modal__subject"
                                style={{
                                    cursor: 'pointer',
                                    borderLeftColor: approvalMode === 'offline' ? '#7c3aed' : 'var(--do-line)',
                                    background: approvalMode === 'offline' ? '#f5f3ff' : 'var(--do-canvas)'
                                }}
                            >
                                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
                                    <input
                                        type="radio"
                                        name="approval_mode"
                                        value="offline"
                                        checked={approvalMode === 'offline'}
                                        onChange={() => setApprovalMode('offline')}
                                        style={{ marginTop: 3 }}
                                    />
                                    <div>
                                        <strong style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                            <UserMinus size={14} /> Offline / RPL
                                        </strong>
                                        <p style={{ margin: '4px 0 0', fontSize: '0.8rem', color: 'var(--do-muted)', lineHeight: 1.45 }}>
                                            Flags records as purely offline. Skips authentication completely and maps them to the Offline / RPL ledger view.
                                        </p>
                                    </div>
                                </div>
                            </label>
                        </div>

                        <div className="do-modal__foot">
                            <button type="button" className="do-btn do-btn--outline" onClick={() => setApprovingLearners(null)} disabled={isApproving}>
                                Cancel
                            </button>
                            <button type="button" className="do-btn do-btn--accent" onClick={handleConfirmApprove} disabled={isApproving}>
                                {isApproving ? <><Loader2 className="spin" size={14} /> Processing…</> : <><CheckCircle size={14} /> Confirm Import</>}
                            </button>
                        </div>
                    </div>
                </div>,
                document.body
            )}

            {discardingLearner && createPortal(
                <StatusModal
                    type="error"
                    title="Discard Staged Record"
                    message={`Are you sure you want to discard the draft for ${discardingLearner.fullName}? This action will permanently remove them from the Staging Area.`}
                    confirmText={isDiscarding ? "Discarding..." : "Yes, Discard It"}
                    onClose={handleConfirmDiscard}
                    onCancel={() => setDiscardingLearner(null)}
                />,
                document.body
            )}

            {/* PERMANENT DELETION MODAL */}
            {deletingLearner && createPortal(
                <div className="do-page do-modal-overlay" onClick={() => setDeletingLearner(null)}>
                    <div className="do-modal do-t-crit" onClick={e => e.stopPropagation()} style={{ maxWidth: 480 }}>
                        <div className="do-modal__head">
                            <div className="do-card__icon"><AlertCircle size={18} /></div>
                            <div className="do-modal__titles">
                                <h2>Permanent Deletion</h2>
                                <p>Audit-logged irreversible action.</p>
                            </div>
                            <button type="button" className="do-modal__close" onClick={() => setDeletingLearner(null)}>
                                <X size={16} />
                            </button>
                        </div>

                        <div className="do-modal__body">
                            <div className="do-modal__subject" style={{ borderLeftColor: '#dc2626', background: '#fef2f2' }}>
                                <span style={{ color: '#b91c1c' }}>Target Profile</span>
                                <strong>{deletingLearner.fullName}</strong>
                            </div>

                            <div className="do-modal__field">
                                <label>Reason for Deletion <em>*</em></label>
                                <textarea
                                    placeholder="e.g., Duplicate entry, incorrect SAQA mapping, learner withdrew..."
                                    value={deleteReason}
                                    onChange={e => setDeleteReason(e.target.value)}
                                    rows={3}
                                />
                            </div>

                            <span className="do-modal__hint">
                                Logged Action: Admin <strong>{currentUser?.fullName || 'User'}</strong> is performing this delete.
                            </span>
                        </div>

                        <div className="do-modal__foot">
                            <button type="button" className="do-btn do-btn--outline" onClick={() => setDeletingLearner(null)}>
                                Cancel
                            </button>
                            <button type="button" className="do-btn do-btn--crit" disabled={!deleteReason.trim() || isDeleting} onClick={handleConfirmDelete}>
                                {isDeleting ? <Loader2 className="spin" size={14} /> : 'Confirm Delete'}
                            </button>
                        </div>
                    </div>
                </div>,
                document.body
            )}

            {/* PROMOTION MODAL */}
            {promotingLearners && promotingLearners.length > 0 && createPortal(
                <div className="do-page do-modal-overlay" onClick={() => setPromotingLearners(null)}>
                    <div className="do-modal do-t-ok" onClick={e => e.stopPropagation()} style={{ maxWidth: 500 }}>
                        <div className="do-modal__head">
                            <div className="do-card__icon"><UserCheck size={18} /></div>
                            <div className="do-modal__titles">
                                <h2>Promote {promotingLearners.length} Applicant{promotingLearners.length > 1 ? 's' : ''}</h2>
                                <p>Move selected bootcamp learners into an active class.</p>
                            </div>
                            <button type="button" className="do-modal__close" onClick={() => setPromotingLearners(null)} disabled={isPromoting}>
                                <X size={16} />
                            </button>
                        </div>

                        <div className="do-modal__body">
                            <div className="do-modal__subject" style={{ borderLeftColor: '#0284c7', background: '#f0f9ff' }}>
                                <span style={{ color: '#0369a1' }}>Historical Preservation</span>
                                <p style={{ margin: '4px 0 0', fontSize: '0.8rem', color: '#0369a1', lineHeight: 1.45 }}>
                                    These learners will be enrolled into the Active pipeline while keeping their Bootcamp roster and attendance permanently intact. They will be marked as <strong>Pending Setup</strong> for manual email invites.
                                </p>
                            </div>

                            <div className="do-modal__field">
                                <label>Assign to Class / Cohort (Optional)</label>
                                <select
                                    value={promoteCohortId}
                                    onChange={e => setPromoteCohortId(e.target.value)}
                                    disabled={isPromoting}
                                >
                                    <option value="">-- General Pool (Unassigned) --</option>
                                    {activeCohorts.filter(c => !c.isArchived).map(c => (
                                        <option key={c.id} value={c.id}>{c.name}</option>
                                    ))}
                                </select>
                            </div>
                        </div>

                        <div className="do-modal__foot">
                            <button type="button" className="do-btn do-btn--outline" onClick={() => setPromotingLearners(null)} disabled={isPromoting}>
                                Cancel
                            </button>
                            <button type="button" className="do-btn do-btn--accent" onClick={handleConfirmPromote} disabled={isPromoting}>
                                {isPromoting ? <><Loader2 className="spin" size={14} /> Promoting…</> : <><UserCheck size={14} /> Confirm Promotion</>}
                            </button>
                        </div>
                    </div>
                </div>,
                document.body
            )}

            {/* UNIFIED STATUS MODAL RENDERER */}
            {statusModal?.isOpen && createPortal(
                <StatusModal
                    type={statusModal.type}
                    title={statusModal.title}
                    message={statusModal.message}
                    confirmText={statusModal.confirmText}
                    cancelText={statusModal.cancelText}
                    onClose={statusModal.onConfirm}
                    onCancel={statusModal.onCancel}
                />,
                document.body
            )}
        </div>
    );
};
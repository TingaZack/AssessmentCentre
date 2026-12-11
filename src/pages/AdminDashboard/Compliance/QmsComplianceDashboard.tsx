// src/pages/AdminDashboard/Compliance/QmsComplianceDashboard.tsx

import React, { useState, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import {
    ShieldCheck, Download, Users, FileText, AlertCircle,
    FileCheck, Scale, FileSignature, BarChart3, Search,
    CheckCircle2, AlertTriangle, FileArchive, SearchX, Loader2,
    ChevronLeft, ChevronRight, Layers, UserX, X, RefreshCw, Lock, Filter
} from 'lucide-react';
import { collection, addDoc, serverTimestamp } from 'firebase/firestore';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { db } from '../../../lib/firebase';
import { useToast, ToastContainer } from '../../../components/common/Toast/Toast';
import { useStore } from '../../../store/useStore';
import { useStickyDockOffset } from '../../../hooks/useStickyDockOffset';
import Loader from '../../../components/common/Loader/Loader';
import { StatusModal, type StatusType } from '../../../components/common/StatusModal/StatusModal';

import '../../../components/views/DashboardOverview/DashboardOverview.css';

type TabOption = 'mis_overview' | 'poe_vault' | 'grievances' | 'policies';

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

const QmsStatCard: React.FC<{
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

interface LearnerRecord {
    id: string;
    userId: string;
    name: string;
    idNumber: string;
    cohortId: string;
    cohortName: string;
    programmeName: string;
    overallProgress: number;
    formatives: { completed: number; total: number };
    summatives: { completed: number; total: number };
    practicals: { completed: number; total: number };
    workplaces: { completed: number; total: number };
    sorStatus: 'issued' | 'pending' | 'not_ready';
    status: string;
    isOffline?: boolean;
    isBootcamp?: boolean;
    saqaId?: string;
}

interface ExportProgressState {
    status: 'idle' | 'generating' | 'downloading';
    percent: number;
}

interface ReportCache {
    downloadUrl: string;
    generatedAt: string;
    totalRecords?: number;
}

const INFORMAL_TYPES = ['practice', 'mock', 'informal', 'quiz', 'developmental activity', 'developmental'];
const DROPPED_KEYWORDS = ['dropped', 'dropped_out', 'withdrawn', 'terminated', 'archived', 'inactive', 'cancelled', 'discontinued', 'suspended'];

const normalizeId = (idVal: any): string => {
    if (!idVal) return '';
    const str = String(idVal).trim();
    return str.replace(/^0+/, '').toLowerCase();
};

const downloadFileWithProgress = (
    url: string,
    filename: string,
    onProgress: (percent: number) => void
): Promise<void> => {
    return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('GET', url, true);
        xhr.responseType = 'blob';

        xhr.onprogress = (event) => {
            if (event.lengthComputable && event.total > 0) {
                const percent = Math.round((event.loaded / event.total) * 100);
                onProgress(percent);
            } else if (event.loaded > 0) {
                const estimatedTotal = event.loaded + 50000;
                const percent = Math.min(99, Math.round((event.loaded / estimatedTotal) * 100));
                onProgress(percent);
            }
        };

        xhr.onload = () => {
            if (xhr.status === 200) {
                const blob = xhr.response;
                const blobUrl = window.URL.createObjectURL(blob);
                const link = document.createElement('a');
                link.href = blobUrl;
                link.download = filename;
                document.body.appendChild(link);
                link.click();
                document.body.removeChild(link);
                window.URL.revokeObjectURL(blobUrl);
                onProgress(100);
                resolve();
            } else {
                reject(new Error(`Failed to download file: HTTP ${xhr.status}`));
            }
        };

        xhr.onerror = () => reject(new Error('Network error during file download.'));
        xhr.send();
    });
};

export const QmsComplianceDashboard: React.FC = () => {
    const navigate = useNavigate();
    const toast = useToast();
    const { dockRef } = useStickyDockOffset();

    // Local UI States
    const [activeTab, setActiveTab] = useState<TabOption>('poe_vault');
    const [searchTerm, setSearchTerm] = useState('');
    const [statusFilter, setStatusFilter] = useState<string>('ALL');
    const [isQctoAuditMode, setIsQctoAuditMode] = useState(false);
    const [offlineModalLearner, setOfflineModalLearner] = useState<LearnerRecord | null>(null);

    const [statusModal, setStatusModal] = useState<{
        isOpen: boolean;
        type: StatusType;
        title: string;
        message: string;
    }>({
        isOpen: false,
        type: 'error',
        title: '',
        message: ''
    });

    const [nlrdProgress, setNlrdProgress] = useState<ExportProgressState>({ status: 'idle', percent: 0 });
    const [matrixProgress, setMatrixProgress] = useState<ExportProgressState>({ status: 'idle', percent: 0 });
    const [lastNlrdExport, setLastNlrdExport] = useState<ReportCache | null>(null);
    const [lastMatrixExport, setLastMatrixExport] = useState<ReportCache | null>(null);

    const [currentPage, setCurrentPage] = useState(1);
    const [itemsPerPage, setItemsPerPage] = useState(15);
    const [selectedCohortId, setSelectedCohortId] = useState<string>('ALL');

    // Store Context
    const {
        user: currentUser,
        learners: storeLearners,
        cohorts: storeCohorts,
        programmes: storeProgrammes,
        rawEnrollments,
        rawGrievances,
        rawSubmissions,
        policySignerIds,
        activeExports,
        isComplianceLoading,
        fetchProgrammes,
        fetchCohorts,
        fetchLearners,
        subscribeComplianceData,
        subscribePoeExports
    } = useStore() as any;

    useEffect(() => {
        if (!storeProgrammes || storeProgrammes.length === 0) fetchProgrammes();
        if (!storeCohorts || storeCohorts.length === 0) fetchCohorts();
        if (!storeLearners || storeLearners.length === 0) fetchLearners();
    }, []);

    useEffect(() => {
        const unsubCompliance = subscribeComplianceData ? subscribeComplianceData(selectedCohortId) : () => { };
        return () => unsubCompliance();
    }, [selectedCohortId, subscribeComplianceData]);

    useEffect(() => {
        const unsubExports = subscribePoeExports ? subscribePoeExports() : () => { };
        return () => unsubExports();
    }, [subscribePoeExports]);

    useEffect(() => {
        setCurrentPage(1);
    }, [searchTerm, selectedCohortId, statusFilter, itemsPerPage, activeTab, isQctoAuditMode]);

    useEffect(() => {
        setLastNlrdExport(null);
        setLastMatrixExport(null);
    }, [selectedCohortId]);

    // UNIFIED COMPREHENSIVE LEARNER POOL CALCULATION
    const enrichedLearners = useMemo(() => {
        const learnersMap = new Map<string, LearnerRecord>();

        const checkIsDropped = (statusStr: string, isArchived?: boolean) => {
            if (isArchived === true) return true;
            if (!statusStr) return false;
            const lower = String(statusStr).toLowerCase().trim();
            return DROPPED_KEYWORDS.some(dk => lower.includes(dk));
        };

        (rawEnrollments || []).forEach((data: any) => {
            const actualUserId = String(data.userId || data.learnerId || data.idNumber || '').trim();
            const rawIdNumber = String(data.idNumber || '').trim();
            const rawName = String(data.userName || data.learnerName || data.fullName || data.name || '').trim().toLowerCase();

            const normUserId = normalizeId(actualUserId);
            const normIdNum = normalizeId(rawIdNumber);

            const storeLearner = storeLearners?.find((l: any) => {
                const lId = normalizeId(l.id);
                const lIdNum = normalizeId(l.idNumber);
                const lLearnerId = normalizeId(l.learnerId);
                const lAuthUid = normalizeId(l.authUid);
                const lName = String(l.fullName || l.name || '').trim().toLowerCase();

                const isIdMatched = (
                    (normUserId && (lId === normUserId || lIdNum === normUserId || lLearnerId === normUserId || lAuthUid === normUserId)) ||
                    (normIdNum && (lId === normIdNum || lIdNum === normIdNum || lLearnerId === normIdNum))
                );

                if (isIdMatched) return true;
                if (rawName && lName && rawName === lName) return true;

                return false;
            });

            const activeCohortId = data.cohortId || data.cohortRunId || storeLearner?.cohortId || 'unassigned';
            const storeCohort = storeCohorts?.find((c: any) => c.id === activeCohortId);

            let storeProgramme = storeProgrammes?.find((p: any) =>
                p.id === storeCohort?.programmeId ||
                p.id === storeCohort?.qualificationId ||
                p.id === data.programmeId
            );

            if (!storeProgramme && data.qualification?.saqaId) {
                storeProgramme = storeProgrammes?.find((p: any) => String(p.saqaId || '') === String(data.qualification.saqaId));
            }
            if (!storeProgramme && data.saqaId) {
                storeProgramme = storeProgrammes?.find((p: any) => String(p.saqaId || '') === String(data.saqaId));
            }

            const mappedName = data.userName || data.learnerName || data.fullName || data.name || storeLearner?.fullName || storeLearner?.name || 'Unknown Learner';
            const mappedId = data.idNumber || storeLearner?.idNumber || actualUserId || 'N/A';
            const mappedCohort = data.cohortName || storeCohort?.name || activeCohortId || 'Unassigned Cohort';
            const mappedProgramme = storeProgramme?.name || 'Generic Framework';

            const isOffline = !!(data.isOffline || storeLearner?.isOffline);
            const isBootcamp = !!(data.isBootcamp || storeCohort?.isBootcamp || storeProgramme?.isBootcamp || (storeProgramme && !storeProgramme.saqaId));
            const saqaId = storeProgramme?.saqaId || data.qualification?.saqaId || data.saqaId || '';

            let totalBlueprintKM = 0, totalBlueprintPM = 0, totalBlueprintWM = 0;

            if (storeProgramme) {
                if (Array.isArray(storeProgramme.knowledgeModules)) totalBlueprintKM = storeProgramme.knowledgeModules.length;
                if (Array.isArray(storeProgramme.practicalModules)) totalBlueprintPM = storeProgramme.practicalModules.length;
                if (Array.isArray(storeProgramme.workExperienceModules)) totalBlueprintWM = storeProgramme.workExperienceModules.length;

                if (totalBlueprintKM === 0 && totalBlueprintPM === 0 && totalBlueprintWM === 0 && Array.isArray(storeProgramme.modules)) {
                    const flat = storeProgramme.modules;
                    totalBlueprintKM = flat.filter((m: any) => m.type === 'knowledge' || (m.moduleCode && m.moduleCode.includes('KM'))).length;
                    totalBlueprintPM = flat.filter((m: any) => m.type === 'practical' || (m.moduleCode && m.moduleCode.includes('PM'))).length;
                    totalBlueprintWM = flat.filter((m: any) => m.type === 'workplace' || (m.moduleCode && m.moduleCode.includes('WM'))).length;
                }
            }

            let calculatedFA = 0, calculatedSA = 0, calculatedPM = 0, calculatedWM = 0;
            let totalAssignedFA = 0, totalAssignedSA = 0, totalAssignedPM = 0, totalAssignedWM = 0;

            const normTargetUserId = normalizeId(actualUserId);
            const normTargetEnrollmentId = normalizeId(data.id);

            const learnerSubs = (rawSubmissions || []).filter((s: any) => {
                const sLearnerId = normalizeId(s.learnerId);
                const sAuthUid = normalizeId(s.authUid);
                const sEnrollmentId = normalizeId(s.enrollmentId);

                return (
                    (normTargetUserId && (sLearnerId === normTargetUserId || sAuthUid === normTargetUserId)) ||
                    (normTargetEnrollmentId && sEnrollmentId === normTargetEnrollmentId)
                );
            });

            learnerSubs.forEach((s: any) => {
                const type = String(s.type || 'formative').toLowerCase();
                const moduleType = String(s.moduleType || '').toLowerCase();
                const subStatus = String(s.status || 'not_started').toLowerCase();

                if (INFORMAL_TYPES.some(it => type.includes(it))) return;

                const isDone = ['submitted', 'facilitator_reviewed', 'graded', 'moderated', 'appealed'].includes(subStatus);

                const isKnowledge = moduleType === 'knowledge' || moduleType === '';
                const isPractical = moduleType === 'practical' || type.includes('observation') || type.includes('pm');
                const isWorkplace = moduleType === 'workplace' || type.includes('logbook') || type.includes('wm');

                if (isKnowledge) {
                    if (type.includes('formative') || type.includes('fa')) {
                        totalAssignedFA++;
                        if (isDone) calculatedFA++;
                    } else if (type.includes('summative') || type.includes('sa')) {
                        totalAssignedSA++;
                        if (isDone) calculatedSA++;
                    }
                } else if (isPractical) {
                    totalAssignedPM++;
                    if (isDone) calculatedPM++;
                } else if (isWorkplace) {
                    totalAssignedWM++;
                    if (isDone) calculatedWM++;
                }
            });

            const ceilingFA = Math.max(totalBlueprintKM, totalAssignedFA);
            const ceilingSA = Math.max(totalBlueprintKM, totalAssignedSA);
            const ceilingPM = Math.max(totalBlueprintPM, totalAssignedPM);
            const ceilingWM = Math.max(totalBlueprintWM, totalAssignedWM);

            const totalRequiredTasks = ceilingFA + ceilingSA + ceilingPM + ceilingWM;
            const totalCompletedTasks = calculatedFA + calculatedSA + calculatedPM + calculatedWM;

            const dynamicProgress = totalRequiredTasks > 0 ? Math.round((totalCompletedTasks / totalRequiredTasks) * 100) : 0;

            const enrollmentStatus = String(data.status || '').trim();
            const profileStatus = String(storeLearner?.status || '').trim();

            const isEnrollmentDropped = checkIsDropped(enrollmentStatus, data.isArchived);
            const isProfileDropped = checkIsDropped(profileStatus, storeLearner?.isArchived);

            const isDropped = isEnrollmentDropped || isProfileDropped;

            let resolvedStatus = 'Active';
            if (isDropped) {
                const matchStatus = [profileStatus, enrollmentStatus].find(s => checkIsDropped(s, false));
                if (matchStatus) {
                    const lower = matchStatus.toLowerCase();
                    if (lower.includes('withdrawn')) resolvedStatus = 'Withdrawn';
                    else if (lower.includes('terminated')) resolvedStatus = 'Terminated';
                    else if (lower.includes('archived')) resolvedStatus = 'Archived';
                    else resolvedStatus = 'Dropped';
                } else {
                    resolvedStatus = 'Dropped';
                }
            } else {
                resolvedStatus = data.status || storeLearner?.status || 'Active';
            }

            const mapKey = data.id || actualUserId || mappedId;

            learnersMap.set(mapKey, {
                id: data.id,
                userId: actualUserId,
                name: mappedName,
                idNumber: mappedId,
                cohortId: activeCohortId,
                cohortName: mappedCohort,
                programmeName: mappedProgramme,
                overallProgress: dynamicProgress,
                formatives: { completed: calculatedFA, total: ceilingFA },
                summatives: { completed: calculatedSA, total: ceilingSA },
                practicals: { completed: calculatedPM, total: ceilingPM },
                workplaces: { completed: calculatedWM, total: ceilingWM },
                sorStatus: data.sorStatus || 'pending',
                status: resolvedStatus,
                isOffline,
                isBootcamp,
                saqaId
            });
        });

        (storeLearners || []).forEach((sl: any) => {
            const slId = String(sl.id || sl.idNumber || sl.learnerId || '').trim();
            const normSlId = normalizeId(slId);
            const normSlName = String(sl.fullName || sl.name || '').trim().toLowerCase();

            const isAlreadyMapped = Array.from(learnersMap.values()).some(l => {
                const normLUserId = normalizeId(l.userId);
                const normLIdNum = normalizeId(l.idNumber);
                const normLId = normalizeId(l.id);
                const normLName = String(l.name || '').trim().toLowerCase();

                return (
                    (normSlId && (normLUserId === normSlId || normLIdNum === normSlId || normLId === normSlId)) ||
                    (normSlName && normLName && normSlName === normLName)
                );
            });

            const isDropped = checkIsDropped(sl.status || '', sl.isArchived);

            if (!isAlreadyMapped && (isDropped || sl.cohortId)) {
                const activeCohortId = sl.cohortId || sl.previousCohortId || 'unassigned';
                const storeCohort = storeCohorts?.find((c: any) => c.id === activeCohortId);
                const storeProgramme = storeProgrammes?.find((p: any) => p.id === storeCohort?.programmeId || p.id === sl.programmeId);

                const resolvedStatus = isDropped
                    ? (String(sl.status).toLowerCase().includes('withdrawn') ? 'Withdrawn' :
                        String(sl.status).toLowerCase().includes('terminated') ? 'Terminated' :
                            String(sl.status).toLowerCase().includes('archived') ? 'Archived' : 'Dropped')
                    : (sl.status || 'Active');

                learnersMap.set(sl.id, {
                    id: sl.id,
                    userId: sl.id || sl.authUid || sl.idNumber,
                    name: sl.fullName || sl.name || 'Unknown Learner',
                    idNumber: sl.idNumber || sl.id || 'N/A',
                    cohortId: activeCohortId,
                    cohortName: storeCohort?.name || sl.cohortName || 'Unassigned Cohort',
                    programmeName: storeProgramme?.name || 'Generic Framework',
                    overallProgress: sl.overallProgress || sl.progress || 0,
                    formatives: { completed: 0, total: 0 },
                    summatives: { completed: 0, total: 0 },
                    practicals: { completed: 0, total: 0 },
                    workplaces: { completed: 0, total: 0 },
                    sorStatus: sl.sorStatus || 'pending',
                    status: resolvedStatus,
                    isOffline: !!sl.isOffline,
                    isBootcamp: false,
                    saqaId: storeProgramme?.saqaId || ''
                });
            }
        });

        return Array.from(learnersMap.values());
    }, [rawEnrollments, rawSubmissions, storeLearners, storeCohorts, storeProgrammes]);

    const cohortFilteredLearners = useMemo(() => {
        let list = selectedCohortId === 'ALL'
            ? enrichedLearners
            : enrichedLearners.filter(l => l.cohortId === selectedCohortId);

        if (isQctoAuditMode) {
            list = list.filter(l => !l.isBootcamp && l.saqaId && l.saqaId !== 'N/A');
        }

        if (statusFilter !== 'ALL') {
            if (statusFilter === 'dropped') {
                list = list.filter(l => ['dropped', 'withdrawn', 'terminated', 'archived', 'inactive'].includes((l.status || '').toLowerCase()));
            } else if (statusFilter === 'active') {
                list = list.filter(l => (l.status || '').toLowerCase() === 'active');
            }
        }

        return list;
    }, [enrichedLearners, selectedCohortId, isQctoAuditMode, statusFilter]);

    const cohortFilteredGrievances = useMemo(() => {
        if (selectedCohortId === 'ALL') return rawGrievances || [];
        return (rawGrievances || []).filter((g: any) => g.cohortId === selectedCohortId);
    }, [rawGrievances, selectedCohortId]);

    const searchedLearners = useMemo(() => {
        if (!searchTerm.trim()) return cohortFilteredLearners;
        const lowerSearch = searchTerm.toLowerCase();
        return cohortFilteredLearners.filter(l =>
            (l.name && l.name.toLowerCase().includes(lowerSearch)) ||
            (l.idNumber && l.idNumber.toLowerCase().includes(lowerSearch)) ||
            (l.cohortName && l.cohortName.toLowerCase().includes(lowerSearch))
        );
    }, [cohortFilteredLearners, searchTerm]);

    const displayStats = useMemo(() => {
        let active = 0;
        let grad = 0;
        let drop = 0;
        let codeOfConductSignedCount = 0;
        let popiaConsentCount = 0;

        cohortFilteredLearners.forEach(l => {
            const status = (l.status || '').toLowerCase();
            if (status === 'active') active++;
            else if (status === 'graduated' || status === 'competent') grad++;
            else if (['dropped', 'archived', 'withdrawn', 'terminated', 'inactive'].includes(status)) drop++;

            const normLUserId = normalizeId(l.userId);
            const normLIdNum = normalizeId(l.idNumber);
            const normLName = String(l.name || '').trim().toLowerCase();

            const storeLearner = storeLearners?.find((sl: any) => {
                const slId = normalizeId(sl.id);
                const slIdNum = normalizeId(sl.idNumber);
                const slName = String(sl.fullName || sl.name || '').trim().toLowerCase();

                return (
                    (normLUserId && (slId === normLUserId || slIdNum === normLUserId)) ||
                    (normLIdNum && (slId === normLIdNum || slIdNum === normLIdNum)) ||
                    (normLName && slName && normLName === slName)
                );
            });

            const rawEnrol = rawEnrollments?.find((re: any) => re.id === l.id || re.userId === l.userId);

            const isPolicySigned = Array.isArray(policySignerIds)
                ? (l.userId && policySignerIds.includes(l.userId))
                : (l.userId && policySignerIds?.has?.(l.userId));

            if (isPolicySigned) {
                codeOfConductSignedCount++;
            }

            const hasPopia =
                storeLearner?.popiaConsent === true ||
                rawEnrol?.popiaConsent === true ||
                storeLearner?.demographics?.popiaConsent === true ||
                rawEnrol?.demographics?.popiaConsent === true ||
                storeLearner?.demographics?.popiActAgree === 'Y' ||
                rawEnrol?.demographics?.popiActAgree === 'Y';

            if (hasPopia) {
                popiaConsentCount++;
            }
        });

        const total = cohortFilteredLearners.length;
        const retentionRate = total > 0 ? Math.round(((total - drop) / total) * 100) : 0;
        const denominator = total > 0 ? total : 1;

        const policySignedPct = Math.min(100, Math.round((codeOfConductSignedCount / denominator) * 100));
        const popiaConsentPct = Math.min(100, Math.round((popiaConsentCount / denominator) * 100));
        const appealsSignedPct = policySignedPct;

        const activeGrievances = cohortFilteredGrievances.filter((g: any) => g.status === 'open' || g.status === 'under_review').length;

        return {
            totalEnrolled: total,
            activeTraining: active,
            graduated: grad,
            droppedOut: drop,
            retentionRate,
            activeGrievances,
            policySignedPct,
            appealsSignedPct,
            popiaConsentPct
        };
    }, [cohortFilteredLearners, cohortFilteredGrievances, policySignerIds, storeLearners, rawEnrollments]);

    const totalPagesLearners = Math.max(1, Math.ceil(searchedLearners.length / itemsPerPage));
    const safePageLearners = Math.min(currentPage, totalPagesLearners);
    const paginatedLearners = searchedLearners.slice((safePageLearners - 1) * itemsPerPage, safePageLearners * itemsPerPage);

    const totalPagesGrievances = Math.max(1, Math.ceil(cohortFilteredGrievances.length / itemsPerPage));
    const safePageGrievances = Math.min(currentPage, totalPagesGrievances);
    const paginatedGrievances = cohortFilteredGrievances.slice((safePageGrievances - 1) * itemsPerPage, safePageGrievances * itemsPerPage);

    const handleExportNLRD = async () => {
        if (nlrdProgress.status !== 'idle') return;
        setNlrdProgress({ status: 'generating', percent: 15 });
        toast.info(`Requesting NLRD Pipe-Delimited Batch for ${selectedCohortId === 'ALL' ? 'All Cohorts' : 'selected cohort'}...`);

        const timer = setInterval(() => {
            setNlrdProgress(prev => {
                if (prev.status !== 'generating') return prev;
                if (prev.percent >= 80) return prev;
                return { ...prev, percent: prev.percent + 5 };
            });
        }, 300);

        try {
            const functions = getFunctions();
            const generateNlrdFn = httpsCallable(functions, 'generateNlrdExport');
            const response: any = await generateNlrdFn({ cohortId: selectedCohortId });

            clearInterval(timer);

            if (response.data?.downloadUrl) {
                setNlrdProgress({ status: 'downloading', percent: 80 });
                const filename = `NLRD_SAQA_Export_${selectedCohortId}_${Date.now()}.csv`;

                await downloadFileWithProgress(
                    response.data.downloadUrl,
                    filename,
                    (bytePercent) => {
                        const scaled = Math.min(100, 80 + Math.round((bytePercent / 100) * 20));
                        setNlrdProgress({ status: 'downloading', percent: scaled });
                    }
                );

                setLastNlrdExport({
                    downloadUrl: response.data.downloadUrl,
                    generatedAt: new Date().toLocaleTimeString('en-ZA', { hour: '2-digit', minute: '2-digit' }),
                    totalRecords: response.data.totalRecords
                });

                toast.success(`NLRD Export completed! Downloaded ${response.data.totalRecords} records.`);
            }
        } catch (error: any) {
            clearInterval(timer);
            console.error('NLRD Export Failed:', error);
            setStatusModal({
                isOpen: true,
                type: 'error',
                title: 'NLRD Export Failed',
                message: error.message || 'An error occurred while attempting to compile the NLRD export batch.'
            });
        } finally {
            setNlrdProgress({ status: 'idle', percent: 0 });
        }
    };

    const handleExportThroughputMatrix = async () => {
        if (matrixProgress.status !== 'idle') return;
        setMatrixProgress({ status: 'generating', percent: 15 });
        toast.info('Compiling Learner Throughput & Compliance Matrix...');

        const timer = setInterval(() => {
            setMatrixProgress(prev => {
                if (prev.status !== 'generating') return prev;
                if (prev.percent >= 80) return prev;
                return { ...prev, percent: prev.percent + 5 };
            });
        }, 300);

        try {
            const functions = getFunctions();
            const generateMatrixFn = httpsCallable(functions, 'generateThroughputReport');
            const response: any = await generateMatrixFn({ cohortId: selectedCohortId });

            clearInterval(timer);

            if (response.data?.downloadUrl) {
                setMatrixProgress({ status: 'downloading', percent: 80 });
                const filename = `Throughput_Matrix_${selectedCohortId}_${Date.now()}.csv`;

                await downloadFileWithProgress(
                    response.data.downloadUrl,
                    filename,
                    (bytePercent) => {
                        const scaled = Math.min(100, 80 + Math.round((bytePercent / 100) * 20));
                        setMatrixProgress({ status: 'downloading', percent: scaled });
                    }
                );

                setLastMatrixExport({
                    downloadUrl: response.data.downloadUrl,
                    generatedAt: new Date().toLocaleTimeString('en-ZA', { hour: '2-digit', minute: '2-digit' }),
                    totalRecords: response.data.totalLearners
                });

                toast.success(`Throughput Matrix downloaded for ${response.data.totalLearners} learners!`);
            }
        } catch (error: any) {
            clearInterval(timer);
            console.error('Throughput Report Failed:', error);
            setStatusModal({
                isOpen: true,
                type: 'error',
                title: 'Report Generation Failed',
                message: error.message || 'Server error encountered while building the throughput matrix report.'
            });
        } finally {
            setMatrixProgress({ status: 'idle', percent: 0 });
        }
    };

    const handleGeneratePoE = async (learner: LearnerRecord, forceRegenerate: boolean = false) => {
        const targetLearnerId = learner.userId || learner.id;
        const currentExport = (activeExports || {})[learner.id] || (activeExports || {})[targetLearnerId];

        if (currentExport?.status === 'processing' || currentExport?.status === 'pending') {
            toast.info(`An export for ${learner.name} is already in progress (${currentExport.progress}%).`);
            return;
        }

        if (!forceRegenerate && currentExport?.status === 'completed' && currentExport?.downloadUrl) {
            window.open(currentExport.downloadUrl, '_blank');
            return;
        }

        try {
            toast.info(`${forceRegenerate ? 'Re-compiling' : 'Initiating'} Master PoE for ${learner.name}...`);

            await addDoc(collection(db, 'poe_export_requests'), {
                learnerId: targetLearnerId,
                requestedBy: currentUser?.uid || currentUser?.id || 'admin',
                status: 'pending',
                progress: 0,
                progressMessage: 'Initializing compliance engine...',
                createdAt: serverTimestamp()
            });
        } catch (error: any) {
            console.error('Error requesting PoE export:', error);
            setStatusModal({
                isOpen: true,
                type: 'error',
                title: 'Export Initialization Failed',
                message: error.message || `Failed to trigger PoE compilation for ${learner.name}.`
            });
        }
    };

    if (isComplianceLoading && (!rawEnrollments || rawEnrollments.length === 0)) {
        return (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '60vh', color: 'var(--do-ink)' }}>
                <Loader message="Syncing Compliance Ledger..." />
            </div>
        );
    }

    const graduatedPct = displayStats.totalEnrolled > 0
        ? Math.round((displayStats.graduated / displayStats.totalEnrolled) * 100)
        : 0;

    return (
        <div className="do-page do-reg-page" style={{ padding: 0 }}>
            <ToastContainer toasts={toast.toasts} onClose={toast.closeToast} />

            {/* ── LAYER 1 · HERO ── */}
            <header className="do-hero">
                <div className="do-hero__left">
                    <div className="do-hero__icon"><ShieldCheck size={28} /></div>
                    <div>
                        <span className="do-hero__eyebrow">Quality Management System · QMS</span>
                        <h1 className="do-hero__title">SETA & QCTO Compliance Dashboard</h1>
                        <p className="do-hero__sub">
                            Manage MIS reporting, compile learner Portfolios of Evidence (PoE), and oversee institutional governance policies.
                        </p>
                    </div>
                </div>

                <div className="do-hero__right">
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                        <button
                            type="button"
                            onClick={() => setIsQctoAuditMode(!isQctoAuditMode)}
                            className={`do-btn ${isQctoAuditMode ? 'do-btn--accent' : 'do-btn--hero-ghost'}`}
                        >
                            <ShieldCheck size={13} />
                            QCTO Audit: {isQctoAuditMode ? 'ACTIVE' : 'OFF'}
                        </button>

                        <div
                            className="do-field"
                            style={{
                                background: 'rgba(255,255,255,0.1)',
                                borderColor: 'rgba(255,255,255,0.22)',
                                color: 'var(--do-surface)',
                                height: 34
                            }}
                        >
                            <Layers size={13} color="var(--do-accent)" />
                            <select
                                value={selectedCohortId}
                                onChange={(e) => setSelectedCohortId(e.target.value)}
                                style={{ color: 'var(--do-surface)', maxWidth: 230 }}
                            >
                                <option value="ALL" style={{ color: '#0f172a' }}>All Cohorts (Global View)</option>
                                {storeCohorts?.map((c: any) => (
                                    <option key={c.id} value={c.id} style={{ color: '#0f172a' }}>
                                        {c.name}
                                    </option>
                                ))}
                            </select>
                        </div>

                        {lastNlrdExport ? (
                            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                                <button
                                    type="button"
                                    onClick={() => window.open(lastNlrdExport.downloadUrl, '_blank')}
                                    className="do-btn do-btn--accent"
                                >
                                    <Download size={13} /> Download Batch
                                </button>
                                <button
                                    type="button"
                                    onClick={handleExportNLRD}
                                    disabled={nlrdProgress.status !== 'idle'}
                                    className="do-btn do-btn--hero-ghost"
                                    title="Regenerate NLRD Batch"
                                >
                                    <RefreshCw size={13} className={nlrdProgress.status !== 'idle' ? 'spin' : ''} />
                                </button>
                            </div>
                        ) : (
                            <button
                                type="button"
                                onClick={handleExportNLRD}
                                disabled={nlrdProgress.status !== 'idle'}
                                className="do-btn do-btn--accent"
                            >
                                {nlrdProgress.status !== 'idle' ? <Loader2 size={13} className="spin" /> : <Download size={13} />}
                                {nlrdProgress.status === 'generating' && `Compiling (${nlrdProgress.percent}%)…`}
                                {nlrdProgress.status === 'downloading' && `Downloading (${nlrdProgress.percent}%)…`}
                                {nlrdProgress.status === 'idle' && 'Export NLRD Batch'}
                            </button>
                        )}
                    </div>
                </div>
            </header>

            {/* ── LAYER 2 · FLOATING KPI CARDS ── */}
            <section className="do-actions" aria-label="QMS Compliance Metrics">
                <QmsStatCard
                    index={0}
                    tone="ok"
                    icon={<Users size={18} />}
                    label="Retention & Policy"
                    status={`${displayStats.policySignedPct}% signed`}
                    value={`${displayStats.retentionRate}%`}
                    pct={displayStats.retentionRate}
                    ofText={`(${displayStats.totalEnrolled.toLocaleString()} enrolled)`}
                    hint={`${displayStats.activeTraining} active · ${displayStats.droppedOut} dropped · ${displayStats.policySignedPct}% Code of Conduct signed`}
                    onClick={() => setActiveTab('policies')}
                />
                <QmsStatCard
                    index={1}
                    tone="info"
                    icon={<FileCheck size={18} />}
                    label="Graduated Learners"
                    status={`${graduatedPct}% completed`}
                    value={displayStats.graduated}
                    pct={graduatedPct}
                    ofText={`of ${displayStats.totalEnrolled.toLocaleString()}`}
                    hint="Competent records & Statements of Results"
                    onClick={() => setActiveTab('poe_vault')}
                />
                <QmsStatCard
                    index={2}
                    tone={displayStats.activeGrievances > 0 ? 'warn' : 'ok'}
                    icon={<Scale size={18} />}
                    label="Grievances & Appeals"
                    status={displayStats.activeGrievances > 0 ? 'Requires attention' : 'All clear'}
                    value={displayStats.activeGrievances}
                    pct={displayStats.activeGrievances > 0 ? 100 : 0}
                    ofText="open cases"
                    hint="Click to inspect appeals & grievance register"
                    onClick={() => setActiveTab('grievances')}
                />
            </section>

            {/* ── LAYER 3 · STICKY CONTROL DOCK (Tabs + Contextual Toolbar) ── */}
            <div ref={dockRef} className="do-sticky-dock">
                <div className="do-att-tabs" role="tablist">
                    {[
                        { id: 'poe_vault', label: 'Learner PoE Vault', icon: FileArchive, count: searchedLearners.length },
                        { id: 'mis_overview', label: 'MIS Reporting Overview', icon: BarChart3 },
                        { id: 'grievances', label: 'Appeals & Grievances', icon: Scale, count: cohortFilteredGrievances.length, alert: displayStats.activeGrievances > 0 },
                        { id: 'policies', label: 'Learner Policies', icon: FileSignature }
                    ].map(tab => {
                        const Icon = tab.icon;
                        const isActive = activeTab === tab.id;
                        return (
                            <button
                                key={tab.id}
                                type="button"
                                className={`do-att-tab ${isActive ? 'is-active' : ''}`}
                                onClick={() => setActiveTab(tab.id as TabOption)}
                            >
                                <Icon size={14} />
                                <span>{tab.label}</span>
                                {tab.count !== undefined && (
                                    tab.alert ? (
                                        <span className="do-att-badge">{displayStats.activeGrievances}</span>
                                    ) : (
                                        <span className="do-chip">{tab.count}</span>
                                    )
                                )}
                            </button>
                        );
                    })}
                </div>

                {activeTab === 'poe_vault' && (
                    <div className="do-toolbar">
                        <div className="do-toolbar__left" style={{ flex: 1 }}>
                            <div className="do-field" style={{ flex: '1 1 240px', maxWidth: 340 }}>
                                <Search size={14} />
                                <input
                                    type="text"
                                    placeholder="Search ID number, name or cohort…"
                                    value={searchTerm}
                                    onChange={e => setSearchTerm(e.target.value)}
                                    style={{ width: '100%' }}
                                />
                                {searchTerm && (
                                    <button
                                        type="button"
                                        onClick={() => setSearchTerm('')}
                                        style={{ background: 'none', border: 'none', cursor: 'pointer', display: 'flex', padding: 0 }}
                                    >
                                        <X size={13} color="var(--do-muted)" />
                                    </button>
                                )}
                            </div>

                            <div className="do-field">
                                <Filter size={13} />
                                <span>Status:</span>
                                <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
                                    <option value="ALL">All Statuses</option>
                                    <option value="active">Active Only</option>
                                    <option value="dropped">Dropped / Withdrawn ({displayStats.droppedOut})</option>
                                </select>
                            </div>
                        </div>

                        <div className="do-toolbar__right">
                            {(searchTerm !== '' || statusFilter !== 'ALL' || isQctoAuditMode) && (
                                <button
                                    type="button"
                                    className="do-btn do-btn--crit"
                                    onClick={() => {
                                        setSearchTerm('');
                                        setStatusFilter('ALL');
                                        setIsQctoAuditMode(false);
                                    }}
                                >
                                    <X size={13} /> Clear
                                </button>
                            )}
                            <span className="do-chip">{searchedLearners.length} Record{searchedLearners.length !== 1 ? 's' : ''}</span>
                        </div>
                    </div>
                )}
            </div>

            {/* ── TAB 1: MIS OVERVIEW ── */}
            {activeTab === 'mis_overview' && (
                <div style={{ marginTop: '1.25rem', display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: '1.25rem' }}>
                        <div className="do-panel" style={{ borderTop: '3px solid var(--do-ink)' }}>
                            <div className="do-panel__head">
                                <h3><BarChart3 size={15} /> Throughput Matrix (YTD)</h3>
                                <span className="do-chip">DHET / SETA</span>
                            </div>
                            <div className="do-panel__body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                                <div className="do-modal__subject" style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                                    <span>Total Enrolled</span>
                                    <strong>{displayStats.totalEnrolled.toLocaleString()}</strong>
                                </div>
                                <div className="do-modal__subject" style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', borderLeftColor: '#0284c7' }}>
                                    <span>Active in Training</span>
                                    <strong style={{ color: '#0284c7' }}>{displayStats.activeTraining.toLocaleString()}</strong>
                                </div>
                                <div className="do-modal__subject" style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', borderLeftColor: 'var(--do-accent-deep)' }}>
                                    <span>Graduated / Competent</span>
                                    <strong style={{ color: 'var(--do-accent-deep)' }}>{displayStats.graduated.toLocaleString()}</strong>
                                </div>
                                <div className="do-modal__subject" style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', borderLeftColor: '#dc2626' }}>
                                    <span>Dropped Out</span>
                                    <strong style={{ color: '#dc2626' }}>{displayStats.droppedOut.toLocaleString()}</strong>
                                </div>
                            </div>
                        </div>

                        <div className="do-panel" style={{ borderTop: '3px solid var(--do-accent-deep)' }}>
                            <div className="do-panel__head">
                                <h3><FileText size={15} /> Audit Report Generation</h3>
                                <span className="do-status do-t-ok">NLRD Ready</span>
                            </div>
                            <div className="do-panel__body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                                <p style={{ margin: 0, fontSize: '0.8rem', color: 'var(--do-muted)', lineHeight: 1.5 }}>
                                    Generate strictly formatted documentation for external SETA and QCTO accreditation auditors.
                                </p>

                                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                                    {lastNlrdExport ? (
                                        <div style={{ display: 'flex', gap: 8 }}>
                                            <button
                                                type="button"
                                                onClick={() => window.open(lastNlrdExport.downloadUrl, '_blank')}
                                                className="do-btn do-btn--accent"
                                                style={{ flex: 1, justifyContent: 'center' }}
                                            >
                                                <Download size={13} /> Download NLRD Batch ({lastNlrdExport.generatedAt})
                                            </button>
                                            <button
                                                type="button"
                                                onClick={handleExportNLRD}
                                                disabled={nlrdProgress.status !== 'idle'}
                                                className="do-btn do-btn--outline"
                                                title="Regenerate NLRD Batch"
                                            >
                                                <RefreshCw size={13} className={nlrdProgress.status !== 'idle' ? 'spin' : ''} /> Regenerate
                                            </button>
                                        </div>
                                    ) : (
                                        <button
                                            type="button"
                                            onClick={handleExportNLRD}
                                            disabled={nlrdProgress.status !== 'idle'}
                                            className="do-btn do-btn--ink"
                                            style={{ justifyContent: 'flex-start' }}
                                        >
                                            {nlrdProgress.status !== 'idle' ? <Loader2 size={13} className="spin" /> : <FileText size={13} />}
                                            {nlrdProgress.status === 'generating' && `Compiling SAQA NLRD Batch (${nlrdProgress.percent}%)…`}
                                            {nlrdProgress.status === 'downloading' && `Downloading NLRD File (${nlrdProgress.percent}%)…`}
                                            {nlrdProgress.status === 'idle' && 'Download SAQA NLRD Report (Pipe-Delimited)'}
                                        </button>
                                    )}

                                    {lastMatrixExport ? (
                                        <div style={{ display: 'flex', gap: 8 }}>
                                            <button
                                                type="button"
                                                onClick={() => window.open(lastMatrixExport.downloadUrl, '_blank')}
                                                className="do-btn do-btn--accent"
                                                style={{ flex: 1, justifyContent: 'center' }}
                                            >
                                                <Download size={13} /> Download Throughput Matrix ({lastMatrixExport.generatedAt})
                                            </button>
                                            <button
                                                type="button"
                                                onClick={handleExportThroughputMatrix}
                                                disabled={matrixProgress.status !== 'idle'}
                                                className="do-btn do-btn--outline"
                                                title="Regenerate Throughput Matrix"
                                            >
                                                <RefreshCw size={13} className={matrixProgress.status !== 'idle' ? 'spin' : ''} /> Regenerate
                                            </button>
                                        </div>
                                    ) : (
                                        <button
                                            type="button"
                                            onClick={handleExportThroughputMatrix}
                                            disabled={matrixProgress.status !== 'idle'}
                                            className="do-btn do-btn--outline"
                                            style={{ justifyContent: 'flex-start' }}
                                        >
                                            {matrixProgress.status !== 'idle' ? <Loader2 size={13} className="spin" /> : <BarChart3 size={13} />}
                                            {matrixProgress.status === 'generating' && `Compiling Throughput Matrix (${matrixProgress.percent}%)…`}
                                            {matrixProgress.status === 'downloading' && `Downloading Throughput Matrix (${matrixProgress.percent}%)…`}
                                            {matrixProgress.status === 'idle' && 'Download Learner Details & Throughput Ratio (CSV)'}
                                        </button>
                                    )}
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* ── TAB 2: POE VAULT ── */}
            {activeTab === 'poe_vault' && (
                <div className="do-panel do-panel--sticky-table">
                    <div className="do-panel__head">
                        <h3>
                            <FileArchive size={16} /> Learner Records & Evidence Vault ({searchedLearners.length})
                            {isQctoAuditMode && (
                                <span className="do-status do-t-ok" style={{ marginLeft: 8 }}>QCTO Filter Active</span>
                            )}
                        </h3>
                        <span className="do-chip">
                            Page {safePageLearners} of {totalPagesLearners}
                        </span>
                    </div>

                    <div className="do-table-scroll">
                        {paginatedLearners.length === 0 ? (
                            <div className="do-empty" style={{ flexDirection: 'column', gap: '0.65rem', padding: '3.5rem' }}>
                                <SearchX size={36} color="var(--do-ink)" />
                                <strong style={{ fontFamily: 'var(--font-heading)', fontSize: '0.92rem', textTransform: 'uppercase', letterSpacing: '0.08em', color: 'var(--do-ink)', fontStyle: 'normal' }}>
                                    No Learner Records Match
                                </strong>
                                <span>Adjust your search, cohort filter, or status toggle to find evidence vaults.</span>
                            </div>
                        ) : (
                            <table className="mlab-table do-table--fixed">
                                <colgroup>
                                    <col style={{ width: '19%' }} />
                                    <col style={{ width: '11%' }} />
                                    <col style={{ width: '18%' }} />
                                    <col style={{ width: '19%' }} />
                                    <col style={{ width: '11%' }} />
                                    <col style={{ width: '10%' }} />
                                    <col style={{ width: '12%' }} />
                                </colgroup>
                                <thead>
                                    <tr>
                                        <th>Learner Details</th>
                                        <th>Status</th>
                                        <th>Cohort & Qualification</th>
                                        <th>Curriculum Matrix</th>
                                        <th>Progress</th>
                                        <th>SoR</th>
                                        <th style={{ textAlign: 'right' }}>Audit Action</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {paginatedLearners.map(l => {
                                        const isDropped = ['dropped', 'withdrawn', 'terminated', 'archived', 'inactive'].includes((l.status || '').toLowerCase());
                                        const exportState = (activeExports || {})[l.id] || (activeExports || {})[l.userId];
                                        const rowTone: Tone = isDropped ? 'crit' : l.overallProgress >= 100 ? 'ok' : 'info';

                                        return (
                                            <tr
                                                key={l.id}
                                                className={`do-reg-row do-t-${rowTone}`}
                                                style={{ background: isDropped ? '#fef2f2' : undefined }}
                                            >
                                                <td>
                                                    <div className="do-reg-learner">
                                                        <span className="do-reg-avatar">
                                                            {(l.name || 'L').charAt(0).toUpperCase()}
                                                        </span>
                                                        <div className="do-reg-learner__meta">
                                                            <strong title={l.name} style={{ color: isDropped ? '#991b1b' : undefined }}>{l.name}</strong>
                                                            <span style={{ fontFamily: 'monospace' }}>ID: {l.idNumber}</span>
                                                        </div>
                                                    </div>
                                                </td>

                                                <td>
                                                    {isDropped ? (
                                                        <span className="do-status do-t-crit">
                                                            <UserX size={10} /> {l.status}
                                                        </span>
                                                    ) : (
                                                        <span className="do-status do-t-ok">
                                                            <CheckCircle2 size={10} /> Active
                                                        </span>
                                                    )}
                                                </td>

                                                <td>
                                                    <div className="do-cell-stack">
                                                        <span className="do-cell-stack__main" title={l.cohortName} style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                                            {l.cohortName}
                                                        </span>
                                                        <span className="do-cell-stack__sub" title={l.programmeName} style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                                            {l.programmeName}
                                                        </span>
                                                    </div>
                                                </td>

                                                <td>
                                                    <div style={{ fontSize: '0.7rem', color: 'var(--do-ink)', display: 'flex', flexDirection: 'column', gap: 2 }}>
                                                        <div><strong>KM:</strong> FA {l.formatives.completed}/{l.formatives.total} · SA {l.summatives.completed}/{l.summatives.total}</div>
                                                        <div><strong>PM:</strong> {l.practicals.completed}/{l.practicals.total} Obs · <strong>WM:</strong> {l.workplaces.completed}/{l.workplaces.total} Logs</div>
                                                    </div>
                                                </td>

                                                <td>
                                                    <div className="do-cell-stack">
                                                        <span style={{ fontSize: '0.76rem', fontWeight: 700, color: isDropped ? '#dc2626' : 'var(--do-ink)' }}>
                                                            {Math.round(l.overallProgress)}%
                                                        </span>
                                                        <div className="do-bar">
                                                            <span style={{ width: `${l.overallProgress}%`, background: isDropped ? '#dc2626' : l.overallProgress >= 100 ? 'var(--do-accent)' : 'var(--do-ink)' }} />
                                                        </div>
                                                    </div>
                                                </td>

                                                <td>
                                                    {l.sorStatus === 'issued' && <span className="do-status do-t-ok">Issued</span>}
                                                    {l.sorStatus === 'pending' && <span className="do-status do-t-warn">Pending</span>}
                                                    {l.sorStatus === 'not_ready' && <span className="do-status do-t-neutral">Not Ready</span>}
                                                </td>

                                                <td style={{ textAlign: 'right' }}>
                                                    <div className="do-act-row">
                                                        <button
                                                            type="button"
                                                            onClick={() => navigate(`/sor/${l.id}`)}
                                                            className="do-btn do-btn--outline do-btn--xs"
                                                            title="View Statement of Results"
                                                        >
                                                            <FileText size={11} /> SoR
                                                        </button>

                                                        {(() => {
                                                            if (l.isOffline) {
                                                                return (
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => setOfflineModalLearner(l)}
                                                                        className="do-btn do-btn--warn do-btn--xs"
                                                                    >
                                                                        <FileArchive size={11} /> Physical
                                                                    </button>
                                                                );
                                                            }
                                                            if (exportState?.status === 'pending' || exportState?.status === 'processing') {
                                                                return (
                                                                    <button type="button" disabled className="do-btn do-btn--warn do-btn--xs">
                                                                        <Loader2 size={11} className="spin" /> {exportState.progress}%
                                                                    </button>
                                                                );
                                                            }
                                                            if (exportState?.status === 'completed' && exportState?.downloadUrl) {
                                                                return (
                                                                    <>
                                                                        <button
                                                                            type="button"
                                                                            onClick={() => window.open(exportState.downloadUrl, '_blank')}
                                                                            className="do-btn do-btn--accent do-btn--xs"
                                                                            title="Download existing PoE"
                                                                        >
                                                                            <Download size={11} /> PoE
                                                                        </button>
                                                                        <button
                                                                            type="button"
                                                                            onClick={() => handleGeneratePoE(l, true)}
                                                                            className="do-btn do-btn--outline do-btn--xs"
                                                                            style={{ padding: '0 5px' }}
                                                                            title="Regenerate PoE"
                                                                        >
                                                                            <RefreshCw size={11} />
                                                                        </button>
                                                                    </>
                                                                );
                                                            }
                                                            if (exportState?.status === 'error') {
                                                                return (
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => handleGeneratePoE(l, true)}
                                                                        className="do-btn do-btn--crit do-btn--xs"
                                                                    >
                                                                        <AlertCircle size={11} /> Retry
                                                                    </button>
                                                                );
                                                            }
                                                            return (
                                                                <button
                                                                    type="button"
                                                                    onClick={() => handleGeneratePoE(l)}
                                                                    className="do-btn do-btn--ink do-btn--xs"
                                                                >
                                                                    <FileArchive size={11} /> PoE
                                                                </button>
                                                            );
                                                        })()}
                                                    </div>
                                                </td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        )}
                    </div>

                    {paginatedLearners.length > 0 && (
                        <div className="do-pagination">
                            <span>
                                Showing <strong>{(safePageLearners - 1) * itemsPerPage + 1}</strong>–<strong>{Math.min(safePageLearners * itemsPerPage, searchedLearners.length)}</strong> of <strong>{searchedLearners.length}</strong> records
                            </span>

                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                <div className="do-field" style={{ height: 32 }}>
                                    <span>Per page:</span>
                                    <select value={itemsPerPage} onChange={(e) => setItemsPerPage(Number(e.target.value))}>
                                        <option value={10}>10</option>
                                        <option value={15}>15</option>
                                        <option value={25}>25</option>
                                        <option value={50}>50</option>
                                    </select>
                                </div>

                                <button
                                    type="button"
                                    className="do-btn do-btn--outline"
                                    onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                                    disabled={safePageLearners === 1}
                                >
                                    <ChevronLeft size={14} /> Prev
                                </button>

                                <span style={{ fontFamily: 'var(--font-heading)', fontSize: '0.78rem', fontWeight: 700, padding: '0 6px', color: 'var(--do-ink)' }}>
                                    Page {safePageLearners} of {totalPagesLearners}
                                </span>

                                <button
                                    type="button"
                                    className="do-btn do-btn--outline"
                                    onClick={() => setCurrentPage(p => Math.min(totalPagesLearners, p + 1))}
                                    disabled={safePageLearners >= totalPagesLearners}
                                >
                                    Next <ChevronRight size={14} />
                                </button>
                            </div>
                        </div>
                    )}
                </div>
            )}

            {/* ── TAB 3: GRIEVANCES ── */}
            {activeTab === 'grievances' && (
                <div className="do-panel do-panel--sticky-table">
                    <div className="do-panel__head">
                        <h3><Scale size={16} /> Appeals & Grievance Register ({cohortFilteredGrievances.length})</h3>
                        <span className="do-chip">
                            {displayStats.activeGrievances} Active
                        </span>
                    </div>

                    <div className="do-table-scroll">
                        {paginatedGrievances.length === 0 ? (
                            <div className="do-empty" style={{ flexDirection: 'column', gap: '0.65rem', padding: '3.5rem' }}>
                                <CheckCircle2 size={36} color="var(--do-accent-deep)" />
                                <strong style={{ fontFamily: 'var(--font-heading)', fontSize: '0.92rem', textTransform: 'uppercase', letterSpacing: '0.08em', color: 'var(--do-ink)', fontStyle: 'normal' }}>
                                    No Active Grievances
                                </strong>
                                <span>There are no appeals or complaints lodged for this cohort.</span>
                            </div>
                        ) : (
                            <table className="mlab-table do-table--fixed">
                                <colgroup>
                                    <col style={{ width: '14%' }} />
                                    <col style={{ width: '20%' }} />
                                    <col style={{ width: '12%' }} />
                                    <col style={{ width: '14%' }} />
                                    <col style={{ width: '26%' }} />
                                    <col style={{ width: '14%' }} />
                                </colgroup>
                                <thead>
                                    <tr>
                                        <th>Ref ID</th>
                                        <th>Learner</th>
                                        <th>Type</th>
                                        <th>Date Logged</th>
                                        <th>Description</th>
                                        <th style={{ textAlign: 'right' }}>Status</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {paginatedGrievances.map((g: any) => {
                                        const gTone: Tone = g.status === 'open' ? 'crit' : g.status === 'under_review' ? 'warn' : 'ok';
                                        return (
                                            <tr key={g.id} className={`do-reg-row do-t-${gTone}`}>
                                                <td style={{ fontFamily: 'monospace', fontWeight: 700 }}>{g.id}</td>
                                                <td><strong>{g.learnerName}</strong></td>
                                                <td><span className="do-chip">{g.type}</span></td>
                                                <td><span className="do-cell-stack__sub">{g.dateLogged}</span></td>
                                                <td>
                                                    <span className="do-cell-stack__sub" title={g.description} style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                                        {g.description}
                                                    </span>
                                                </td>
                                                <td style={{ textAlign: 'right' }}>
                                                    {g.status === 'open' && <span className="do-status do-t-crit"><AlertCircle size={10} /> Open</span>}
                                                    {g.status === 'under_review' && <span className="do-status do-t-warn"><AlertTriangle size={10} /> Reviewing</span>}
                                                    {g.status === 'resolved' && <span className="do-status do-t-ok"><CheckCircle2 size={10} /> Resolved</span>}
                                                </td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        )}
                    </div>

                    {paginatedGrievances.length > 0 && (
                        <div className="do-pagination">
                            <span>
                                Showing <strong>{(safePageGrievances - 1) * itemsPerPage + 1}</strong>–<strong>{Math.min(safePageGrievances * itemsPerPage, cohortFilteredGrievances.length)}</strong> of <strong>{cohortFilteredGrievances.length}</strong> records
                            </span>

                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                <button
                                    type="button"
                                    className="do-btn do-btn--outline"
                                    onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                                    disabled={safePageGrievances === 1}
                                >
                                    <ChevronLeft size={14} /> Prev
                                </button>
                                <span style={{ fontFamily: 'var(--font-heading)', fontSize: '0.78rem', fontWeight: 700, padding: '0 6px', color: 'var(--do-ink)' }}>
                                    Page {safePageGrievances} of {totalPagesGrievances}
                                </span>
                                <button
                                    type="button"
                                    className="do-btn do-btn--outline"
                                    onClick={() => setCurrentPage(p => Math.min(totalPagesGrievances, p + 1))}
                                    disabled={safePageGrievances >= totalPagesGrievances}
                                >
                                    Next <ChevronRight size={14} />
                                </button>
                            </div>
                        </div>
                    )}
                </div>
            )}

            {/* ── TAB 4: LEARNER POLICIES ── */}
            {activeTab === 'policies' && (
                <div style={{ marginTop: '1.25rem', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: '1.25rem' }}>
                    <div className="do-panel do-t-ok" style={{ borderTop: '3px solid var(--t)' }}>
                        <div className="do-panel__head">
                            <h3><FileSignature size={15} /> Learner Code of Conduct</h3>
                            <span className="do-status do-t-ok">{displayStats.policySignedPct}% Signed</span>
                        </div>
                        <div className="do-panel__body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                            <p style={{ margin: 0, fontSize: '0.8rem', color: 'var(--do-muted)', lineHeight: 1.5 }}>
                                Digital acknowledgment of institutional attendance, academic integrity, and workplace conduct standards.
                            </p>
                            <div className="do-bar">
                                <span style={{ width: `${displayStats.policySignedPct}%`, background: 'var(--do-accent)' }} />
                            </div>
                        </div>
                    </div>

                    <div className="do-panel do-t-warn" style={{ borderTop: '3px solid var(--t)' }}>
                        <div className="do-panel__head">
                            <h3><AlertCircle size={15} /> Appeals & Assessment Policy</h3>
                            <span className="do-status do-t-warn">{displayStats.appealsSignedPct}% Signed</span>
                        </div>
                        <div className="do-panel__body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                            <p style={{ margin: 0, fontSize: '0.8rem', color: 'var(--do-muted)', lineHeight: 1.5 }}>
                                Learner acknowledgment of formative/summative remediation procedures, moderation rights, and appeal windows.
                            </p>
                            <div className="do-bar">
                                <span style={{ width: `${displayStats.appealsSignedPct}%`, background: 'var(--do-accent)' }} />
                            </div>
                        </div>
                    </div>

                    <div className="do-panel do-t-info" style={{ borderTop: '3px solid var(--t)' }}>
                        <div className="do-panel__head">
                            <h3><Lock size={15} /> PoPIA & Data Protection</h3>
                            <span className="do-status do-t-info">{displayStats.popiaConsentPct}% Consented</span>
                        </div>
                        <div className="do-panel__body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                            <p style={{ margin: 0, fontSize: '0.8rem', color: 'var(--do-muted)', lineHeight: 1.5 }}>
                                Explicit learner consent for processing personal demographic data for SETA, QCTO, and NLRD submissions.
                            </p>
                            <div className="do-bar">
                                <span style={{ width: `${displayStats.popiaConsentPct}%`, background: 'var(--do-ink)' }} />
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* PHYSICAL POE RECORD NOTICE MODAL */}
            {offlineModalLearner && createPortal(
                <div className="do-page do-modal-overlay" onClick={() => setOfflineModalLearner(null)}>
                    <div className="do-modal do-t-warn" onClick={e => e.stopPropagation()} style={{ maxWidth: 500 }}>
                        <div className="do-modal__head">
                            <div className="do-card__icon"><FileArchive size={18} /></div>
                            <div className="do-modal__titles">
                                <h2>Physical PoE Record Notice</h2>
                                <p>Offline Lever Arch Portfolio on File</p>
                            </div>
                            <button type="button" className="do-modal__close" onClick={() => setOfflineModalLearner(null)}>
                                <X size={16} />
                            </button>
                        </div>

                        <div className="do-modal__body">
                            <div className="do-modal__subject" style={{ borderLeftColor: '#f59e0b', background: '#fffbeb' }}>
                                <span style={{ color: '#b45309' }}>Offline Candidate Portfolio</span>
                                <strong>{offlineModalLearner.name} (ID: {offlineModalLearner.idNumber})</strong>
                            </div>

                            <p style={{ margin: 0, fontSize: '0.84rem', color: 'var(--do-ink)', lineHeight: 1.55 }}>
                                A digital Master PoE compilation is currently unavailable for this candidate. For QCTO / SETA audit verification, please consult the physical academic archive at the local training campus.
                            </p>
                            <p style={{ margin: 0, fontSize: '0.78rem', color: 'var(--do-muted)', fontStyle: 'italic' }}>
                                Assessment results and Statements of Results (SoR) remain available digitally on the ledger.
                            </p>
                        </div>

                        <div className="do-modal__foot">
                            <button type="button" onClick={() => setOfflineModalLearner(null)} className="do-btn do-btn--outline">
                                Close Notice
                            </button>
                            <button
                                type="button"
                                onClick={() => {
                                    const targetId = offlineModalLearner.id;
                                    setOfflineModalLearner(null);
                                    navigate(`/sor/${targetId}`);
                                }}
                                className="do-btn do-btn--ink"
                            >
                                <FileText size={13} /> View Digital SoR
                            </button>
                        </div>
                    </div>
                </div>,
                document.body
            )}

            {statusModal.isOpen && (
                <StatusModal
                    type={statusModal.type}
                    title={statusModal.title}
                    message={statusModal.message}
                    confirmText="Acknowledge"
                    onClose={() => setStatusModal(prev => ({ ...prev, isOpen: false }))}
                />
            )}
        </div>
    );
};
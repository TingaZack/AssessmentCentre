// src/pages/FacilitatorDashboard/AssessmentManager/AssessmentManager.tsx

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
    Plus, Calendar, FileText, Trash2, Edit, AlertCircle,
    Search, Filter, Copy, Clock, Video, GraduationCap, Users, RefreshCw,
    ArrowUpDown, X, ShieldAlert, ChevronLeft, ChevronRight, CheckCircle2, Layers,
    ChevronDown, ChevronUp, FolderKanban
} from 'lucide-react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { createPortal } from 'react-dom';
import { useStore } from '../../../store/useStore';
import { ToastContainer, useToast } from '../../../components/common/Toast/Toast';
import { StatusModal } from '../../../components/common/StatusModal/StatusModal';
import Loader from '../../../components/common/Loader/Loader';
import { useStickyDockOffset } from '../../../hooks/useStickyDockOffset';

const PAGE_SIZE_OPTIONS = [10, 25, 50, 100] as const;
const DEFAULT_PAGE_SIZE = 25;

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

const AssessmentStatCard: React.FC<{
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
            style={{ ['--i' as any]: index, borderRadius: 0 }}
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

export const AssessmentManager: React.FC = () => {
    const {
        user,
        assessments,
        cohorts = [],
        staff = [],
        isFetchingAssessments,
        fetchAssessments,
        fetchCohorts,
        fetchStaff,
        duplicateAssessment,
        deleteAssessment
    } = useStore() as any;

    const navigate = useNavigate();
    const [searchParams, setSearchParams] = useSearchParams();
    const toast = useToast();
    const { dockRef } = useStickyDockOffset();

    // ─── URL-BOUND FILTER, GROUP, SORT & PAGINATION STATES ───
    const urlSearch = searchParams.get('q') || '';
    const filterType = searchParams.get('type') || 'all';
    const filterStatus = searchParams.get('status') || 'all';
    const filterProgramme = searchParams.get('prog') || 'all';
    const filterCohort = searchParams.get('cohort') || 'all';
    const groupBy = (searchParams.get('group') as 'none' | 'cohort') || 'none';
    const sortBy = (searchParams.get('sort') as 'date' | 'title' | 'author' | 'status' | 'type') || 'date';
    const sortOrder = (searchParams.get('order') as 'asc' | 'desc') || 'desc';

    const rawLimit = parseInt(searchParams.get('limit') || String(DEFAULT_PAGE_SIZE), 10);
    const itemsPerPage = PAGE_SIZE_OPTIONS.includes(rawLimit as any) ? rawLimit : DEFAULT_PAGE_SIZE;
    const rawPage = parseInt(searchParams.get('page') || '1', 10);
    const currentPage = Number.isFinite(rawPage) && rawPage >= 1 ? rawPage : 1;

    const [localSearch, setLocalSearch] = useState(urlSearch);
    const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set());

    const toggleGroupCollapse = (groupId: string) => {
        setCollapsedGroups(prev => {
            const next = new Set(prev);
            next.has(groupId) ? next.delete(groupId) : next.add(groupId);
            return next;
        });
    };

    const hasActiveFilters =
        urlSearch !== '' ||
        filterType !== 'all' ||
        filterStatus !== 'all' ||
        filterProgramme !== 'all' ||
        filterCohort !== 'all' ||
        groupBy !== 'none' ||
        sortBy !== 'date' ||
        sortOrder !== 'desc';

    const updateUrlParam = (key: string, value: string | number | null) => {
        const nextParams = new URLSearchParams(searchParams);
        const isDefaultLimit = key === 'limit' && Number(value) === DEFAULT_PAGE_SIZE;
        const isDefaultPage = key === 'page' && Number(value) <= 1;
        const isDefaultGroup = key === 'group' && value === 'none';
        const isDefaultSort = (key === 'sort' && value === 'date') || (key === 'order' && value === 'desc');

        if (!value || value === 'all' || isDefaultLimit || isDefaultPage || isDefaultGroup || isDefaultSort) {
            nextParams.delete(key);
        } else {
            nextParams.set(key, String(value));
        }

        if (key !== 'page') {
            nextParams.delete('page');
        }

        setSearchParams(nextParams, { replace: true });
    };

    useEffect(() => {
        setLocalSearch(urlSearch);
    }, [urlSearch]);

    useEffect(() => {
        const timer = setTimeout(() => {
            if (localSearch !== urlSearch) {
                updateUrlParam('q', localSearch || null);
            }
        }, 300);
        return () => clearTimeout(timer);
    }, [localSearch, urlSearch]);

    const handleClearFilters = () => {
        const nextParams = new URLSearchParams(searchParams);
        ['q', 'type', 'status', 'prog', 'cohort', 'group', 'sort', 'order', 'page'].forEach(k => nextParams.delete(k));
        setLocalSearch('');
        setCollapsedGroups(new Set());
        setSearchParams(nextParams, { replace: true });
    };

    // ─── MODAL STATES ───
    const [assessmentToDelete, setAssessmentToDelete] = useState<any | null>(null);
    const [isProcessing, setIsProcessing] = useState(false);

    useEffect(() => {
        if (user?.uid) {
            fetchAssessments();
        }
        if (staff.length === 0 && typeof fetchStaff === 'function') {
            fetchStaff();
        }
        if (cohorts.length === 0 && typeof fetchCohorts === 'function') {
            fetchCohorts();
        }
    }, [user?.uid, fetchAssessments, staff.length, cohorts.length, fetchStaff, fetchCohorts]);

    // ─── STAFF & AUTHOR RESOLUTION ───
    const staffLookup = useMemo(() => {
        const map = new Map<string, any>();
        (staff || []).forEach((s: any) => {
            if (s.id) map.set(String(s.id), s);
            if (s.authUid) map.set(String(s.authUid), s);
            if (s.uid) map.set(String(s.uid), s);
            if (s.email) map.set(String(s.email).toLowerCase(), s);
        });
        return map;
    }, [staff]);

    const myStaffIds = useMemo(() => {
        const ids = new Set<string>();
        if (user?.uid) ids.add(String(user.uid));
        if (user?.email) {
            const match = staffLookup.get(String(user.email).toLowerCase());
            if (match?.id) ids.add(String(match.id));
        }
        if (user?.uid) {
            const matchByUid = staffLookup.get(String(user.uid));
            if (matchByUid?.id) ids.add(String(matchByUid.id));
        }
        return ids;
    }, [user?.uid, user?.email, staffLookup]);

    const isCreatorOf = useCallback(
        (test: any) => {
            const candidates = [test.createdBy, test.authorId, test.facilitatorId].filter(Boolean).map(String);
            return candidates.some(id => myStaffIds.has(id));
        },
        [myStaffIds]
    );

    const resolveAuthor = useCallback(
        (test: any): { name: string; roleLabel: string; isYou: boolean; coAuthorCount: number } => {
            const isYou = isCreatorOf(test);
            const authorId = test.createdBy || test.authorId || test.facilitatorId;
            const authorEmail = test.createdByEmail || test.authorEmail;

            const matchedStaff =
                (authorId && staffLookup.get(String(authorId))) ||
                (authorEmail && staffLookup.get(String(authorEmail).toLowerCase()));

            const explicitName =
                test.createdByName ||
                test.authorName ||
                test.creatorName ||
                test.facilitatorName;

            const resolvedName =
                matchedStaff?.fullName ||
                (matchedStaff?.firstName || matchedStaff?.lastName
                    ? `${matchedStaff.firstName || ''} ${matchedStaff.lastName || ''}`.trim()
                    : '') ||
                explicitName ||
                (isYou ? user?.fullName || user?.email || 'Current User' : 'System / Legacy');

            const rawRole = matchedStaff?.role || test.createdByRole || '';
            const roleLabel = rawRole
                ? String(rawRole).replace(/_/g, ' ')
                : matchedStaff
                    ? 'Faculty'
                    : explicitName
                        ? 'Author'
                        : 'Archived Meta';

            const collaborators = Array.isArray(test.collaboratorIds)
                ? test.collaboratorIds.filter((id: string) => id && id !== authorId)
                : [];

            return {
                name: resolvedName,
                roleLabel,
                isYou,
                coAuthorCount: collaborators.length,
            };
        },
        [isCreatorOf, staffLookup, user?.fullName, user?.email]
    );

    // ─── COHORT LOOKUP HELPER (Handles multi-cohort arrays + legacy single cohortId) ───
    const cohortMap = useMemo(() => {
        const map = new Map<string, any>();
        (cohorts || []).forEach((c: any) => map.set(c.id, c));
        return map;
    }, [cohorts]);

    const getAssessmentCohortIds = (test: any): string[] => {
        const ids = new Set<string>();
        if (Array.isArray(test.cohortIds)) {
            test.cohortIds.filter(Boolean).forEach((id: string) => ids.add(id));
        }
        if (test.cohortId) {
            ids.add(test.cohortId);
        }
        return Array.from(ids);
    };

    // ─── ACTION HANDLERS ───
    const initiateDelete = (assessment: any) => {
        if (!isCreatorOf(assessment) && user?.role !== 'admin' && !(user as any)?.isSuperAdmin) {
            toast.error("Access Denied: Only the original creator or an Admin can delete this workbook.");
            return;
        }
        setAssessmentToDelete(assessment);
    };

    const executeDelete = async () => {
        if (!assessmentToDelete) return;
        setIsProcessing(true);
        try {
            await deleteAssessment(assessmentToDelete.id);
            toast.success("Assessment deleted successfully.");
        } catch {
            toast.error('Failed to delete assessment.');
        } finally {
            setIsProcessing(false);
            setAssessmentToDelete(null);
        }
    };

    const handleDuplicate = async (id: string) => {
        setIsProcessing(true);
        try {
            toast.info("Cloning assessment...");
            const newId = await duplicateAssessment(id);
            toast.success('Assessment duplicated successfully!');
            navigate(`/facilitator/assessments/builder/${newId}`);
        } catch (error: any) {
            console.error("Duplicate Error:", error);
            toast.error(error.message || "Failed to duplicate assessment.");
        } finally {
            setIsProcessing(false);
        }
    };

    const uniqueProgrammes = useMemo(() => {
        const progs = new Set<string>();
        assessments.forEach((a: any) => {
            if (a.moduleInfo?.qualificationTitle) {
                progs.add(a.moduleInfo.qualificationTitle);
            }
        });
        return Array.from(progs).sort();
    }, [assessments]);

    const assessmentMetrics = useMemo(() => {
        const total = assessments.length;
        let activeCount = 0;
        let proctoredCount = 0;
        let pendingMarkingTotal = 0;
        let draftCount = 0;

        assessments.forEach((a: any) => {
            if (a.status === 'active') activeCount++;
            if (a.status === 'draft') draftCount++;
            if (a.requiresInvigilation || a.isProctored) proctoredCount++;
            if (typeof a.pendingMarkingCount === 'number' && a.pendingMarkingCount > 0) {
                pendingMarkingTotal += a.pendingMarkingCount;
            }
        });

        return {
            total,
            activeCount,
            draftCount,
            proctoredCount,
            pendingMarkingTotal,
            activePct: total > 0 ? Math.round((activeCount / total) * 100) : 0,
            proctoredPct: total > 0 ? Math.round((proctoredCount / total) * 100) : 0,
        };
    }, [assessments]);

    const filteredAssessments = useMemo(() => {
        const filtered = assessments.filter((test: any) => {
            const searchLower = urlSearch.toLowerCase();
            const assignedIds = getAssessmentCohortIds(test);
            const assignedCohortNames = assignedIds
                .map(id => cohortMap.get(id)?.name || '')
                .join(' ')
                .toLowerCase();
            const authorNameLower = resolveAuthor(test).name.toLowerCase();

            const matchesSearch =
                (test.title || '').toLowerCase().includes(searchLower) ||
                test.moduleInfo?.qualificationTitle?.toLowerCase().includes(searchLower) ||
                test.moduleInfo?.moduleNumber?.toLowerCase().includes(searchLower) ||
                assignedCohortNames.includes(searchLower) ||
                authorNameLower.includes(searchLower);

            const matchesType = filterType === 'all' || test.type === filterType;
            const matchesStatus = filterStatus === 'all' || test.status === filterStatus;
            const testProgramme = test.moduleInfo?.qualificationTitle || 'Unmapped';
            const matchesProgramme = filterProgramme === 'all' || testProgramme === filterProgramme;

            const matchesCohort =
                filterCohort === 'all' ||
                (filterCohort === 'unassigned' ? assignedIds.length === 0 : assignedIds.includes(filterCohort));

            return matchesSearch && matchesType && matchesStatus && matchesProgramme && matchesCohort;
        });

        filtered.sort((a: any, b: any) => {
            let comparison = 0;
            switch (sortBy) {
                case 'title':
                    comparison = (a.title || '').localeCompare(b.title || '');
                    break;
                case 'author':
                    comparison = resolveAuthor(a).name.localeCompare(resolveAuthor(b).name);
                    break;
                case 'date': {
                    const dateA = new Date(a.lastUpdated || a.createdAt || 0).getTime();
                    const dateB = new Date(b.lastUpdated || b.createdAt || 0).getTime();
                    comparison = dateA - dateB;
                    break;
                }
                case 'status':
                    comparison = (a.status || '').localeCompare(b.status || '');
                    break;
                case 'type':
                    comparison = (a.type || '').localeCompare(b.type || '');
                    break;
            }
            return sortOrder === 'asc' ? comparison : comparison * -1;
        });

        return filtered;
    }, [assessments, urlSearch, filterType, filterStatus, filterProgramme, filterCohort, sortBy, sortOrder, cohortMap, resolveAuthor]);

    // ─── COHORT GROUPING ENGINE (Handles Multi-Cohort Expansion) ───
    const cohortGroups = useMemo(() => {
        if (groupBy !== 'cohort') return [];

        const groupMap = new Map<string, { id: string; name: string; isArchived?: boolean; items: any[] }>();

        filteredAssessments.forEach((test: any) => {
            const cIds = getAssessmentCohortIds(test);
            if (cIds.length === 0) {
                if (!groupMap.has('unassigned')) {
                    groupMap.set('unassigned', { id: 'unassigned', name: 'Unassigned / Template Pool', items: [] });
                }
                groupMap.get('unassigned')!.items.push(test);
            } else {
                cIds.forEach(cId => {
                    if (filterCohort !== 'all' && filterCohort !== cId) return;
                    const cObj = cohortMap.get(cId);
                    const cName = cObj?.name || `Cohort (${cId.slice(0, 6)}…)`;
                    if (!groupMap.has(cId)) {
                        groupMap.set(cId, { id: cId, name: cName, isArchived: cObj?.isArchived, items: [] });
                    }
                    groupMap.get(cId)!.items.push(test);
                });
            }
        });

        return Array.from(groupMap.values()).sort((a, b) => {
            if (a.id === 'unassigned') return 1;
            if (b.id === 'unassigned') return -1;
            return a.name.localeCompare(b.name);
        });
    }, [filteredAssessments, groupBy, cohortMap, filterCohort]);

    // ─── PAGINATION (Used when Ungrouped) ───
    const totalPages = Math.max(1, Math.ceil(filteredAssessments.length / itemsPerPage));
    const safePage = Math.min(currentPage, totalPages);

    useEffect(() => {
        if (currentPage > totalPages && filteredAssessments.length > 0) {
            updateUrlParam('page', totalPages);
        }
    }, [currentPage, totalPages, filteredAssessments.length]);

    const paginatedAssessments = useMemo(() => {
        const startIdx = (safePage - 1) * itemsPerPage;
        return filteredAssessments.slice(startIdx, startIdx + itemsPerPage);
    }, [filteredAssessments, safePage, itemsPerPage]);

    const rangeStart = filteredAssessments.length === 0 ? 0 : (safePage - 1) * itemsPerPage + 1;
    const rangeEnd = Math.min(safePage * itemsPerPage, filteredAssessments.length);

    if (isFetchingAssessments && assessments.length === 0) return (
        <div className="animate-fade-in" style={{ padding: '4rem 0', display: 'flex', justifyContent: 'center', width: '100%' }}>
            <Loader message="Loading Assessments..." />
        </div>
    );

    const isAdminUser = user?.role === 'admin' || (user as any)?.isSuperAdmin === true;

    // ─── REUSABLE ROW RENDERER (Used in both Flat & Cohort-Grouped Views) ───
    const renderAssessmentRow = (test: any, rowKey: string) => {
        const lastUpdateStr = test.lastUpdated || test.createdAt;
        const formattedLastUpdate = lastUpdateStr
            ? new Date(lastUpdateStr).toLocaleString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
            : '—';

        const creatorOwned = isCreatorOf(test);
        const canDelete = isAdminUser || creatorOwned;
        const isCollaborator = Array.isArray(test.collaboratorIds) && Array.from(myStaffIds).some(id => test.collaboratorIds.includes(id));
        const isProctoredAssessment = test.requiresInvigilation || test.isProctored;
        const assignedIds = getAssessmentCohortIds(test);
        const primaryCohortName = assignedIds.length > 0 ? (cohortMap.get(assignedIds[0])?.name || 'Assigned Cohort') : null;
        const author = resolveAuthor(test);

        const rowTone =
            test.status === 'active'
                ? 'do-t-ok'
                : test.status === 'draft'
                    ? 'do-t-neutral'
                    : test.status === 'upcoming'
                        ? 'do-t-warn'
                        : 'do-t-info';

        const subtitleText = `${test.blocks?.length || test.questionCount || 0} Blocks${test.moduleInfo?.qualificationTitle ? ` · ${test.moduleInfo.qualificationTitle}` : ''}`;

        return (
            <tr key={rowKey} className={`do-reg-row ${rowTone}`}>
                {/* 1. Title & Assigned Cohorts */}
                <td>
                    <div className="do-reg-learner">
                        <span className="do-reg-avatar">
                            {(test.title || 'A').charAt(0)}
                        </span>
                        <div className="do-reg-learner__meta">
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                                <strong title={test.title}>{test.title}</strong>
                                {isCollaborator && !isAdminUser && (
                                    <span className="do-status do-t-info" style={{ flexShrink: 0 }}>
                                        <Users size={10} /> Shared
                                    </span>
                                )}
                            </div>
                            <span title={subtitleText}>{subtitleText}</span>
                            {assignedIds.length > 0 && (
                                <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 3 }}>
                                    <span className="do-chip" style={{ padding: '1px 6px', fontSize: '0.58rem' }}>
                                        {primaryCohortName}
                                    </span>
                                    {assignedIds.length > 1 && (
                                        <span
                                            className="do-status do-t-violet"
                                            style={{ padding: '1px 6px', fontSize: '0.58rem' }}
                                            title={assignedIds.map(id => cohortMap.get(id)?.name || id).join(', ')}
                                        >
                                            +{assignedIds.length - 1} more cohort{assignedIds.length - 1 > 1 ? 's' : ''}
                                        </span>
                                    )}
                                </div>
                            )}
                        </div>
                    </div>
                </td>

                {/* 2. Author */}
                <td>
                    <div className="do-cell-stack">
                        <span className="do-cell-stack__main" title={author.name}>
                            {author.name}
                            {author.isYou && (
                                <span
                                    className="do-status do-t-ok"
                                    style={{ padding: '1px 5px', fontSize: '0.56rem', marginLeft: 4 }}
                                >
                                    You
                                </span>
                            )}
                        </span>
                        <span className="do-cell-stack__sub" style={{ textTransform: 'capitalize' }}>
                            {author.roleLabel}
                            {author.coAuthorCount > 0 && ` · +${author.coAuthorCount} co-author${author.coAuthorCount > 1 ? 's' : ''}`}
                        </span>
                    </div>
                </td>

                {/* 3. Type & Proctoring */}
                <td>
                    <div className="do-cell-stack" style={{ alignItems: 'flex-start' }}>
                        <span className={`do-status ${test.type === 'formative' ? 'do-t-info' : 'do-t-ok'}`}>
                            {test.type}
                        </span>
                        {isProctoredAssessment && (
                            <span className="do-status do-t-warn">
                                <Video size={10} /> Proctored
                            </span>
                        )}
                    </div>
                </td>

                {/* 4. Status & Pending Marking */}
                <td>
                    <div className="do-cell-stack" style={{ alignItems: 'flex-start' }}>
                        <span className={`do-status ${rowTone}`}>
                            {test.status === 'upcoming' ? 'Coming Soon' : test.status}
                        </span>
                        {test.pendingMarkingCount !== undefined && test.pendingMarkingCount > 0 && (
                            <span className="do-status do-t-crit">
                                <AlertCircle size={10} /> {test.pendingMarkingCount} Awaiting
                            </span>
                        )}
                    </div>
                </td>

                {/* 5. Schedule & Last Updated */}
                <td>
                    <div className="do-cell-stack">
                        {test.scheduledDate ? (
                            <span className="do-cell-stack__main">
                                <Calendar size={11} color="var(--do-accent-deep)" />
                                {new Date(test.scheduledDate).toLocaleDateString('en-ZA', {
                                    day: 'numeric', month: 'short', year: 'numeric',
                                    hour: '2-digit', minute: '2-digit'
                                })}
                            </span>
                        ) : (
                            <span className="do-cell-stack__sub" style={{ fontStyle: 'italic' }}>Not scheduled</span>
                        )}
                        <span className="do-cell-stack__sub">
                            <Clock size={11} /> Updated {formattedLastUpdate}
                        </span>
                    </div>
                </td>

                {/* 6. Uniform Single-Row Actions */}
                <td style={{ textAlign: 'right' }}>
                    <div className="do-act-row">
                        <button
                            type="button"
                            className="do-btn do-btn--ink"
                            onClick={() => navigate(`/facilitator/assessments/builder/${test.id}`)}
                            title={isCollaborator && !creatorOwned ? "Edit Shared Assessment" : "Open in Assessment Builder"}
                            disabled={isProcessing}
                        >
                            <Edit size={12} /> Builder
                        </button>

                        <button
                            type="button"
                            className="do-btn do-btn--outline"
                            onClick={() => handleDuplicate(test.id)}
                            title="Duplicate Assessment"
                            disabled={isProcessing}
                        >
                            <Copy size={12} />
                        </button>

                        {isProctoredAssessment && test.status !== 'draft' && (
                            <button
                                type="button"
                                className="do-btn do-btn--accent"
                                onClick={() => {
                                    const path = user?.role === 'admin'
                                        ? `/admin/invigilate/${test.id}`
                                        : `/facilitator/assessment/invigilate/${test.id}`;
                                    navigate(path);
                                }}
                                title="Open Live Invigilator Dashboard"
                                disabled={isProcessing}
                            >
                                <ShieldAlert size={12} /> Live
                            </button>
                        )}

                        <button
                            type="button"
                            className="do-btn do-btn--crit"
                            onClick={() => initiateDelete(test)}
                            title={!canDelete ? "Access Denied: Only the creator or an Admin can delete this." : "Delete Assessment"}
                            disabled={isProcessing || !canDelete}
                            style={!canDelete ? { opacity: 0.4, cursor: 'not-allowed' } : undefined}
                        >
                            <Trash2 size={12} />
                        </button>
                    </div>
                </td>
            </tr>
        );
    };

    return (
        <div className="do-page do-reg-page" style={{ padding: isAdminUser ? 0 : '1.5rem 2rem 3rem' }}>
            <ToastContainer toasts={toast.toasts} onClose={toast.closeToast} />

            {/* ── LAYER 1 · HERO ── */}
            <header className="do-hero">
                <div className="do-hero__left">
                    <div className="do-hero__icon"><FileText size={28} /></div>
                    <div>
                        <span className="do-hero__eyebrow">Curriculum &amp; Grading · Workbooks</span>
                        <h1 className="do-hero__title">Assessments</h1>
                        <p className="do-hero__sub">
                            Create, schedule, and invigilate formative and summative QCTO curriculum assessments.
                        </p>
                    </div>
                </div>

                <div className="do-hero__right">
                    <span className={`do-pill ${assessmentMetrics.pendingMarkingTotal > 0 ? 'is-warn' : 'is-ok'}`}>
                        {assessmentMetrics.pendingMarkingTotal > 0
                            ? <><AlertCircle size={12} /> {assessmentMetrics.pendingMarkingTotal} submission{assessmentMetrics.pendingMarkingTotal !== 1 ? 's' : ''} awaiting marking</>
                            : <><CheckCircle2 size={12} /> {assessmentMetrics.total} Assessment Workbook{assessmentMetrics.total !== 1 ? 's' : ''}</>}
                    </span>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                        <button
                            type="button"
                            className="do-btn do-btn--hero-ghost"
                            onClick={() => fetchAssessments(true)}
                            disabled={isFetchingAssessments}
                            title="Refresh Data"
                        >
                            <RefreshCw size={14} className={isFetchingAssessments ? 'spin' : ''} /> Refresh
                        </button>
                        <button
                            type="button"
                            className="do-btn do-btn--accent"
                            onClick={() => navigate('/facilitator/assessments/builder')}
                        >
                            <Plus size={14} /> Create Assessment
                        </button>
                    </div>
                </div>
            </header>

            {/* ── LAYER 2 · FLOATING KPI CARDS ── */}
            <section className="do-actions" aria-label="Assessment Metrics">
                <AssessmentStatCard
                    index={0}
                    tone="info"
                    icon={<FileText size={18} />}
                    label="Total Workbooks"
                    status={`${assessmentMetrics.draftCount} drafts`}
                    value={assessmentMetrics.total}
                    pct={100}
                    ofText="assessments built"
                    hint={`Across ${uniqueProgrammes.length} mapped programme${uniqueProgrammes.length !== 1 ? 's' : ''}`}
                    onClick={() => updateUrlParam('status', 'all')}
                />
                <AssessmentStatCard
                    index={1}
                    tone="ok"
                    icon={<CheckCircle2 size={18} />}
                    label="Active / Live"
                    status={`${assessmentMetrics.activePct}% published`}
                    value={assessmentMetrics.activeCount}
                    pct={assessmentMetrics.activePct}
                    ofText={`of ${assessmentMetrics.total} workbooks`}
                    hint="Available to assigned learner cohorts"
                    onClick={() => updateUrlParam('status', filterStatus === 'active' ? 'all' : 'active')}
                />
                <AssessmentStatCard
                    index={2}
                    tone={assessmentMetrics.proctoredCount > 0 ? 'warn' : 'neutral'}
                    icon={<Video size={18} />}
                    label="Proctored Sessions"
                    status={`${assessmentMetrics.proctoredPct}% invigilated`}
                    value={assessmentMetrics.proctoredCount}
                    pct={assessmentMetrics.proctoredPct}
                    ofText="monitored exams"
                    hint={assessmentMetrics.pendingMarkingTotal > 0 ? `${assessmentMetrics.pendingMarkingTotal} submissions pending grading` : 'Live invigilation enabled'}
                />
            </section>

            {/* ── LAYER 3 · STICKY CONTROL DOCK (Includes Cohort Grouping Toggle) ── */}
            <div ref={dockRef} className="do-sticky-dock">
                <div className="do-toolbar">
                    <div className="do-toolbar__left" style={{ flex: 1 }}>
                        <div className="do-field" style={{ flex: '1 1 200px', maxWidth: 280 }}>
                            <Search size={14} />
                            <input
                                type="text"
                                placeholder="Search title, author, module or cohort…"
                                value={localSearch}
                                onChange={e => setLocalSearch(e.target.value)}
                                style={{ width: '100%' }}
                            />
                            {localSearch && (
                                <button
                                    type="button"
                                    onClick={() => updateUrlParam('q', null)}
                                    aria-label="Clear search"
                                    style={{ background: 'none', border: 'none', cursor: 'pointer', display: 'flex', padding: 0 }}
                                >
                                    <X size={13} color="var(--do-muted)" />
                                </button>
                            )}
                        </div>

                        <div className="do-field">
                            <Users size={13} />
                            <select value={filterCohort} onChange={e => updateUrlParam('cohort', e.target.value)}>
                                <option value="all">All Cohorts</option>
                                {cohorts.map((c: any) => (
                                    <option key={c.id} value={c.id}>
                                        {c.name.length > 30 ? c.name.substring(0, 30) + '…' : c.name}
                                    </option>
                                ))}
                                <option value="unassigned">Unassigned Only</option>
                            </select>
                        </div>

                        <div className="do-field">
                            <Filter size={13} />
                            <select value={filterType} onChange={e => updateUrlParam('type', e.target.value)}>
                                <option value="all">All Types</option>
                                <option value="formative">Formative</option>
                                <option value="summative">Summative</option>
                            </select>
                        </div>

                        <div className="do-field">
                            <Filter size={13} />
                            <select value={filterStatus} onChange={e => updateUrlParam('status', e.target.value)}>
                                <option value="all">All Statuses</option>
                                <option value="draft">Draft</option>
                                <option value="upcoming">Coming Soon</option>
                                <option value="scheduled">Scheduled</option>
                                <option value="active">Active</option>
                                <option value="completed">Completed</option>
                            </select>
                        </div>

                        {uniqueProgrammes.length > 0 && (
                            <div className="do-field">
                                <GraduationCap size={13} />
                                <select value={filterProgramme} onChange={e => updateUrlParam('prog', e.target.value)}>
                                    <option value="all">All Programmes</option>
                                    {uniqueProgrammes.map(prog => (
                                        <option key={prog} value={prog}>
                                            {prog.length > 32 ? prog.substring(0, 32) + '…' : prog}
                                        </option>
                                    ))}
                                </select>
                            </div>
                        )}

                        <div className="do-field">
                            <ArrowUpDown size={13} />
                            <select value={sortBy} onChange={e => updateUrlParam('sort', e.target.value)}>
                                <option value="date">Date Updated</option>
                                <option value="title">Title</option>
                                <option value="author">Author</option>
                                <option value="status">Status</option>
                                <option value="type">Type</option>
                            </select>
                            <button
                                type="button"
                                className="do-btn do-btn--outline do-btn--xs"
                                onClick={() => updateUrlParam('order', sortOrder === 'asc' ? 'desc' : 'asc')}
                                title={sortOrder === 'asc' ? 'Sort Ascending' : 'Sort Descending'}
                                style={{ marginLeft: 4 }}
                            >
                                {sortOrder === 'asc' ? '↑' : '↓'}
                            </button>
                        </div>
                    </div>

                    <div className="do-toolbar__right">
                        {/* GROUP / UNGROUP BY COHORT TOGGLE */}
                        <button
                            type="button"
                            className={`do-btn ${groupBy === 'cohort' ? 'do-btn--ink' : 'do-btn--outline'}`}
                            onClick={() => updateUrlParam('group', groupBy === 'cohort' ? 'none' : 'cohort')}
                            title={groupBy === 'cohort' ? 'Switch to ungrouped flat list' : 'Group assessments by assigned cohort'}
                        >
                            <FolderKanban size={13} />
                            {groupBy === 'cohort' ? 'Ungroup Cohorts' : 'Group by Cohort'}
                        </button>

                        {hasActiveFilters && (
                            <button type="button" className="do-btn do-btn--crit" onClick={handleClearFilters}>
                                <X size={13} /> Clear
                            </button>
                        )}

                        {groupBy === 'none' && (
                            <div className="do-field">
                                <span>Per page:</span>
                                <select
                                    value={itemsPerPage}
                                    onChange={e => updateUrlParam('limit', Number(e.target.value))}
                                    aria-label="Assessments per page"
                                >
                                    {PAGE_SIZE_OPTIONS.map(opt => (
                                        <option key={opt} value={opt}>{opt}</option>
                                    ))}
                                </select>
                            </div>
                        )}

                        <span className="do-chip">
                            {groupBy === 'cohort'
                                ? `${cohortGroups.length} Cohort Group${cohortGroups.length !== 1 ? 's' : ''}`
                                : `${filteredAssessments.length} workbook${filteredAssessments.length !== 1 ? 's' : ''}`}
                        </span>
                    </div>
                </div>
            </div>

            {/* ── LAYER 4A · GROUPED BY COHORT VIEW ── */}
            {groupBy === 'cohort' ? (
                <div style={{ marginTop: '1rem', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                    {cohortGroups.length === 0 ? (
                        <div className="do-panel">
                            <div className="do-empty">No assessment workbooks match your current filters.</div>
                        </div>
                    ) : (
                        cohortGroups.map(group => {
                            const isCollapsed = collapsedGroups.has(group.id);
                            const activeInGroup = group.items.filter((i: any) => i.status === 'active').length;

                            return (
                                <div
                                    key={group.id}
                                    className={`do-acc-panel ${group.id === 'unassigned' ? 'do-t-neutral' : 'do-t-info'}`}
                                >
                                    <button
                                        type="button"
                                        className="do-acc-trigger"
                                        aria-expanded={!isCollapsed}
                                        onClick={() => toggleGroupCollapse(group.id)}
                                    >
                                        <div className="do-acc-trigger__left">
                                            <span className="do-card__icon">
                                                <Users size={16} />
                                            </span>
                                            <div>
                                                <h3 className="do-acc-trigger__title">{group.name}</h3>
                                                <span className="do-acc-trigger__sub">
                                                    {group.items.length} assigned assessment{group.items.length !== 1 ? 's' : ''} · {activeInGroup} active
                                                </span>
                                            </div>
                                        </div>

                                        <div className="do-acc-trigger__right">
                                            <span className="do-chip">{group.items.length} Workbook{group.items.length !== 1 ? 's' : ''}</span>
                                            <span className="do-acc-cue">
                                                {isCollapsed ? <>Expand <ChevronDown size={13} /></> : <>Collapse <ChevronUp size={13} /></>}
                                            </span>
                                        </div>
                                    </button>

                                    {!isCollapsed && (
                                        <div className="do-table-scroll" style={{ maxHeight: 420 }}>
                                            <table className="mlab-table do-table--fixed">
                                                <colgroup>
                                                    <col style={{ width: '31%' }} />
                                                    <col style={{ width: '16%' }} />
                                                    <col style={{ width: '13%' }} />
                                                    <col style={{ width: '10%' }} />
                                                    <col style={{ width: '15%' }} />
                                                    <col style={{ width: '15%' }} />
                                                </colgroup>
                                                <thead>
                                                    <tr>
                                                        <th>Assessment Title</th>
                                                        <th>Author</th>
                                                        <th>Type &amp; Mode</th>
                                                        <th>Status</th>
                                                        <th>Schedule &amp; Updated</th>
                                                        <th style={{ textAlign: 'right' }}>Actions</th>
                                                    </tr>
                                                </thead>
                                                <tbody>
                                                    {group.items.map((test: any) => renderAssessmentRow(test, `${group.id}_${test.id}`))}
                                                </tbody>
                                            </table>
                                        </div>
                                    )}
                                </div>
                            );
                        })
                    )}
                </div>
            ) : (
                /* ── LAYER 4B · UNGROUPED FLAT ROSTER PANEL ── */
                <div className="do-panel do-panel--sticky-table">
                    <div className="do-panel__head">
                        <h3><Layers size={16} /> Assessment Workbooks</h3>
                        <span className="do-chip">
                            Showing {rangeStart}–{rangeEnd} of {filteredAssessments.length}
                        </span>
                    </div>

                    <div className="do-table-scroll">
                        <table className="mlab-table do-table--fixed">
                            <colgroup>
                                <col style={{ width: '31%' }} />
                                <col style={{ width: '16%' }} />
                                <col style={{ width: '13%' }} />
                                <col style={{ width: '10%' }} />
                                <col style={{ width: '15%' }} />
                                <col style={{ width: '15%' }} />
                            </colgroup>
                            <thead>
                                <tr>
                                    <th>Assessment Title</th>
                                    <th>Author</th>
                                    <th>Type &amp; Mode</th>
                                    <th>Status</th>
                                    <th>Schedule &amp; Updated</th>
                                    <th style={{ textAlign: 'right' }}>Actions</th>
                                </tr>
                            </thead>
                            <tbody>
                                {paginatedAssessments.length > 0 ? (
                                    paginatedAssessments.map((test: any) => renderAssessmentRow(test, test.id))
                                ) : (
                                    <tr>
                                        <td colSpan={6}>
                                            <div className="do-empty" style={{ flexDirection: 'column', gap: '0.75rem', padding: '2.5rem 1rem' }}>
                                                {assessments.length === 0 ? (
                                                    <>
                                                        <span>No assessments created yet. Create your first assessment to get started.</span>
                                                        <button
                                                            type="button"
                                                            className="do-btn do-btn--accent"
                                                            onClick={() => navigate('/facilitator/assessments/builder')}
                                                        >
                                                            <Plus size={14} /> New Assessment
                                                        </button>
                                                    </>
                                                ) : (
                                                    <>
                                                        <span>No assessment workbooks match your current filters or search term.</span>
                                                        <button
                                                            type="button"
                                                            className="do-btn do-btn--outline"
                                                            onClick={handleClearFilters}
                                                        >
                                                            Clear Filters
                                                        </button>
                                                    </>
                                                )}
                                            </div>
                                        </td>
                                    </tr>
                                )}
                            </tbody>
                        </table>
                    </div>

                    {/* ── PAGINATION FOOTER ── */}
                    {filteredAssessments.length > 0 && (
                        <div className="do-pagination">
                            <span>
                                Showing <strong>{rangeStart}</strong>–<strong>{rangeEnd}</strong> of <strong>{filteredAssessments.length}</strong> assessment{filteredAssessments.length !== 1 ? 's' : ''}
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
            )}

            {/* ── DELETE MODAL ── */}
            {assessmentToDelete && createPortal(
                <StatusModal
                    type="error"
                    title="Delete Assessment"
                    message={`Are you sure you want to permanently delete the workbook ${assessmentToDelete.title}? This will instantly remove it from the system, and any associated learner data may be lost.`}
                    confirmText={isProcessing ? "Deleting..." : "Delete Permanently"}
                    onClose={executeDelete}
                    onCancel={() => !isProcessing && setAssessmentToDelete(null)}
                />,
                document.body
            )}
        </div>
    );
};

export default AssessmentManager;
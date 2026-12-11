// src/pages/mentor/MentorDashboard/MentorDashboard.tsx

import React, { useEffect, useState, useMemo, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
    CheckCircle,
    Clock,
    Search,
    FileText,
    ChevronRight,
    ChevronLeft,
    Users,
    CheckCircle2,
    Filter,
    RotateCcw,
    RefreshCw,
    XCircle,
    Briefcase,
    Calendar,
    UserCheck,
    X
} from 'lucide-react';
import moment from 'moment';
import { collection, query, where, onSnapshot, limit } from 'firebase/firestore';
import { db } from '../../../lib/firebase';
import { ToastContainer, useToast } from '../../../components/common/Toast/Toast';
import { useStore } from '../../../store/useStore';
import Loader from '../../../components/common/Loader/Loader';
import { useStickyDockOffset } from '../../../hooks/useStickyDockOffset';
import '../../../components/views/DashboardOverview/DashboardOverview.css';

const PAGE_SIZE_OPTIONS = [10, 25, 50, 100] as const;
const DEFAULT_PAGE_SIZE = 25;

// Module-level caches so returning from /mentor-verify/:tokenId renders instantaneously
const mentorLogsCache = new Map<string, any[]>();
const attemptedMentorFetches = new Set<string>();
let mentorHydratedOnce = false;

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

const MentorStatCard: React.FC<{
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

export const MentorDashboard: React.FC = () => {
    const navigate = useNavigate();
    const toast = useToast();
    const [searchParams, setSearchParams] = useSearchParams();
    const { dockRef } = useStickyDockOffset();

    const {
        user,
        learners = [],
        enrollments = [],
        cohorts = [],
        employers = [],
        staff = [],
        placements = [],
        fetchLearners,
        fetchEnrollments,
        fetchCohorts,
        fetchEmployers,
        fetchStaff,
        fetchPlacements
    } = useStore() as any;

    const userRole = (user?.role || '').toLowerCase();
    const isSuperAdmin = (user as any)?.isSuperAdmin === true || userRole.includes('super');
    const isAdminOrStaff = ['admin', 'assistant_admin', 'super_admin', 'superadmin', 'facilitator', 'assessor', 'moderator'].includes(userRole) || isSuperAdmin;

    const cacheKey = `${user?.uid || 'anon'}_${isAdminOrStaff ? 'global' : 'mentor'}`;
    const hasCachedStoreData =
        mentorHydratedOnce ||
        (learners.length > 0 && cohorts.length > 0 && staff.length > 0);

    const [loading, setLoading] = useState(!hasCachedStoreData && !mentorLogsCache.has(cacheKey));
    const [localLogs, setLocalLogs] = useState<any[]>(() => mentorLogsCache.get(cacheKey) || []);
    const didInitHydrateRef = useRef(false);

    // ─── URL-SYNCED TAB, FILTER & PAGINATION STATES ───
    const activeTab = (searchParams.get('mtab') === 'completed' ? 'completed' : 'pending') as 'pending' | 'completed';
    const urlSearch = searchParams.get('mq') || '';
    const selectedCohort = searchParams.get('mcohort') || 'ALL';
    const selectedEmployer = searchParams.get('memp') || 'ALL';
    const selectedMentor = searchParams.get('mmentor') || 'ALL';
    const selectedMonth = searchParams.get('mmonth') || 'ALL';
    const resubmissionOnly = searchParams.get('mrev') === '1';

    const rawLimit = parseInt(searchParams.get('mlimit') || String(DEFAULT_PAGE_SIZE), 10);
    const itemsPerPage = PAGE_SIZE_OPTIONS.includes(rawLimit as any) ? rawLimit : DEFAULT_PAGE_SIZE;
    const rawPage = parseInt(searchParams.get('mpage') || '1', 10);
    const currentPage = Number.isFinite(rawPage) && rawPage >= 1 ? rawPage : 1;

    const [localSearch, setLocalSearch] = useState(urlSearch);

    const updateUrlParam = (key: string, value: string | number | null) => {
        const nextParams = new URLSearchParams(searchParams);
        const isDefaultLimit = key === 'mlimit' && Number(value) === DEFAULT_PAGE_SIZE;
        const isDefaultPage = key === 'mpage' && Number(value) <= 1;
        const isDefaultTab = key === 'mtab' && value === 'pending';

        if (!value || value === 'ALL' || isDefaultLimit || isDefaultPage || isDefaultTab) {
            nextParams.delete(key);
        } else {
            nextParams.set(key, String(value));
        }

        if (key !== 'mpage') {
            nextParams.delete('mpage');
        }

        setSearchParams(nextParams, { replace: true });
    };

    useEffect(() => {
        setLocalSearch(urlSearch);
    }, [urlSearch]);

    useEffect(() => {
        const timer = setTimeout(() => {
            if (localSearch !== urlSearch) {
                updateUrlParam('mq', localSearch || null);
            }
        }, 250);
        return () => clearTimeout(timer);
    }, [localSearch, urlSearch]);

    const handleResetFilters = () => {
        const nextParams = new URLSearchParams(searchParams);
        ['mq', 'mcohort', 'memp', 'mmentor', 'mmonth', 'mrev', 'mpage'].forEach(k => nextParams.delete(k));
        setLocalSearch('');
        setSearchParams(nextParams, { replace: true });
    };

    // CACHE-FIRST STORE HYDRATION: Runs once per collection per session
    useEffect(() => {
        if (!user?.uid || didInitHydrateRef.current) return;
        didInitHydrateRef.current = true;

        const queueFetch = (key: string, arr: any[], fn?: Function): Promise<any> | null => {
            if (!fn || (arr && arr.length > 0) || attemptedMentorFetches.has(key)) return null;
            attemptedMentorFetches.add(key);
            return fn();
        };

        const missingTasks = [
            queueFetch('learners', learners, fetchLearners),
            queueFetch('enrollments', enrollments, fetchEnrollments),
            queueFetch('cohorts', cohorts, fetchCohorts),
            queueFetch('employers', employers, fetchEmployers),
            queueFetch('staff', staff, fetchStaff),
            queueFetch('placements', placements, fetchPlacements),
        ].filter(Boolean) as Promise<any>[];

        if (missingTasks.length === 0) {
            mentorHydratedOnce = true;
            setLoading(false);
            return;
        }

        const loadDashboardData = async () => {
            if (!mentorHydratedOnce && !mentorLogsCache.has(cacheKey)) {
                setLoading(true);
            }
            try {
                await Promise.all(missingTasks);
                mentorHydratedOnce = true;
            } catch (error) {
                console.error("Mentor Dashboard Load Error:", error);
                toast.error("Failed to sync ecosystem data.");
            } finally {
                setLoading(false);
            }
        };

        loadDashboardData();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [user?.uid]);

    // REAL-TIME WORKPLACE LOGS LISTENER (BOUNDED + CACHED)
    useEffect(() => {
        if (!user?.uid) return;

        const logsMap = new Map<string, any>();

        const updateState = () => {
            const list = Array.from(logsMap.values());
            mentorLogsCache.set(cacheKey, list);
            setLocalLogs(list);
            setLoading(false);
        };

        if (isAdminOrStaff) {
            const qGlobal = query(collection(db, 'workplace_logs'), limit(300));
            const unsubGlobal = onSnapshot(qGlobal, (snap) => {
                logsMap.clear();
                snap.docs.forEach(d => logsMap.set(d.id, { id: d.id, ...d.data() }));
                updateState();
            }, (err) => {
                console.warn("Global workplace logs query error:", err.message);
                setLoading(false);
            });

            return () => unsubGlobal();
        } else {
            const qPrimary = query(collection(db, 'workplace_logs'), where('mentorId', '==', user.uid), limit(250));
            const unsubPrimary = onSnapshot(qPrimary, (snap) => {
                snap.docs.forEach(d => logsMap.set(d.id, { id: d.id, ...d.data() }));
                updateState();
            }, (err) => {
                console.warn("Primary mentor logs query error:", err.message);
                setLoading(false);
            });

            const qSecondary = query(collection(db, 'workplace_logs'), where('secondaryMentorIds', 'array-contains', user.uid), limit(250));
            const unsubSecondary = onSnapshot(qSecondary, (snap) => {
                snap.docs.forEach(d => logsMap.set(d.id, { id: d.id, ...d.data() }));
                updateState();
            }, (err) => {
                console.warn("Secondary mentor logs query error:", err.message);
                setLoading(false);
            });

            return () => {
                unsubPrimary();
                unsubSecondary();
            };
        }
    }, [user?.uid, isAdminOrStaff, cacheKey]);

    // ─── O(1) LOOKUP MAPS ───
    const learnerById = useMemo(() => {
        const map = new Map<string, any>();
        learners.forEach((l: any) => {
            if (l.id) map.set(l.id, l);
            if (l.learnerId) map.set(l.learnerId, l);
            if (l.idNumber) map.set(l.idNumber, l);
        });
        return map;
    }, [learners]);

    const staffById = useMemo(() => {
        const map = new Map<string, any>();
        staff.forEach((s: any) => {
            if (s.id) map.set(s.id, s);
            if (s.authUid) map.set(s.authUid, s);
            if (s.uid) map.set(s.uid, s);
        });
        return map;
    }, [staff]);

    const cohortById = useMemo(() => {
        const map = new Map<string, any>();
        cohorts.forEach((c: any) => {
            if (c.id) map.set(c.id, c);
        });
        return map;
    }, [cohorts]);

    const employerById = useMemo(() => {
        const map = new Map<string, any>();
        employers.forEach((e: any) => {
            if (e.id) map.set(e.id, e);
        });
        return map;
    }, [employers]);

    const myLogs = useMemo(() => {
        return localLogs.filter((log: any) => log.status !== 'Draft');
    }, [localLogs]);

    // DYNAMIC FILTER OPTIONS
    const cohortOptions = useMemo(() => {
        const setMap = new Map<string, string>();
        myLogs.forEach((log: any) => {
            if (log.cohortId) {
                const match = cohortById.get(log.cohortId);
                setMap.set(log.cohortId, match?.name || log.cohortName || 'Unnamed Cohort');
            }
        });
        return Array.from(setMap.entries()).map(([id, name]) => ({ id, name }));
    }, [myLogs, cohortById]);

    const employerOptions = useMemo(() => {
        const setMap = new Map<string, string>();
        myLogs.forEach((log: any) => {
            const empId = log.employerId;
            if (empId) {
                const match = employerById.get(empId);
                setMap.set(empId, match?.name || 'Partner Host Company');
            }
        });
        return Array.from(setMap.entries()).map(([id, name]) => ({ id, name }));
    }, [myLogs, employerById]);

    const mentorOptions = useMemo(() => {
        const setMap = new Map<string, string>();
        myLogs.forEach((log: any) => {
            const mId = log.mentorId;
            if (mId) {
                const matchStaff = staffById.get(mId);
                setMap.set(mId, matchStaff?.fullName || matchStaff?.name || log.mentorName || 'Assigned Mentor');
            }
        });
        return Array.from(setMap.entries()).map(([id, name]) => ({ id, name }));
    }, [myLogs, staffById]);

    const monthOptions = useMemo(() => {
        const months = new Set<string>();
        myLogs.forEach((log: any) => {
            if (log.dateString) {
                months.add(moment(log.dateString).format('YYYY-MM'));
            }
        });
        return Array.from(months).sort((a, b) => b.localeCompare(a));
    }, [myLogs]);

    // DATA TAB SPLIT
    const mentorData = useMemo(() => {
        const pending: any[] = [];
        const completed: any[] = [];

        myLogs.forEach((log: any) => {
            if (selectedCohort !== 'ALL' && log.cohortId !== selectedCohort) return;
            if (selectedEmployer !== 'ALL' && log.employerId !== selectedEmployer) return;
            if (selectedMentor !== 'ALL' && log.mentorId !== selectedMentor) return;

            if (selectedMonth !== 'ALL' && log.dateString) {
                if (moment(log.dateString).format('YYYY-MM') !== selectedMonth) return;
            }

            const isResubmission = log.rejectionReason || (Array.isArray(log.history) && log.history.length > 0);
            if (resubmissionOnly && !isResubmission) return;

            const status = String(log.status || '').toLowerCase();
            if (status !== 'pending_mentor_approval' && status !== 'pending' && status !== 'approved' && status !== 'rejected') {
                return;
            }

            const learnerInfo = learnerById.get(log.learnerId);
            const mentorInfo = staffById.get(log.mentorId);

            const logExtended = {
                ...log,
                learner: learnerInfo || { fullName: log.learnerName || 'Unknown Learner' },
                assignedMentorName: mentorInfo?.fullName || mentorInfo?.name || log.mentorName || 'Assigned Mentor'
            };

            if (status === 'pending_mentor_approval' || status === 'pending') {
                pending.push(logExtended);
            } else {
                completed.push(logExtended);
            }
        });

        return {
            pending: pending.sort((a, b) => new Date(b.dateString || 0).getTime() - new Date(a.dateString || 0).getTime()),
            completed: completed.sort((a, b) => new Date(b.updatedAt || 0).getTime() - new Date(a.updatedAt || 0).getTime())
        };
    }, [myLogs, learnerById, staffById, selectedCohort, selectedEmployer, selectedMentor, selectedMonth, resubmissionOnly]);

    // Search Filter
    const filteredList = useMemo(() => {
        if (!urlSearch.trim()) return mentorData[activeTab] || [];
        const term = urlSearch.toLowerCase().trim();
        return (mentorData[activeTab] || []).filter((item: any) => (
            item.learner?.fullName?.toLowerCase().includes(term) ||
            item.assignedMentorName?.toLowerCase().includes(term) ||
            item.moduleName?.toLowerCase().includes(term) ||
            item.topicTitle?.toLowerCase().includes(term) ||
            item.workActivityCode?.toLowerCase().includes(term)
        ));
    }, [mentorData, activeTab, urlSearch]);

    // PAGINATION
    const totalPages = Math.max(1, Math.ceil(filteredList.length / itemsPerPage));
    const safePage = Math.min(currentPage, totalPages);

    useEffect(() => {
        if (currentPage > totalPages && filteredList.length > 0) {
            updateUrlParam('mpage', totalPages);
        }
    }, [currentPage, totalPages, filteredList.length]);

    const paginatedList = useMemo(() => {
        const startIndex = (safePage - 1) * itemsPerPage;
        return filteredList.slice(startIndex, startIndex + itemsPerPage);
    }, [filteredList, safePage, itemsPerPage]);

    // ACTIVE PLACED INTERNS METRIC
    const totalAssignedLearners = useMemo(() => {
        const activeLearnerIds = new Set<string>();

        if (isAdminOrStaff) {
            (placements || []).forEach((p: any) => {
                const statusLower = String(p.status || '').toLowerCase();
                const isLive = statusLower.includes('active') || statusLower.includes('pending') || statusLower.includes('interview');
                if (isLive && p.learnerId) {
                    activeLearnerIds.add(p.learnerId);
                }
            });

            localLogs.forEach((log: any) => {
                if (log.learnerId) {
                    activeLearnerIds.add(log.learnerId);
                }
            });

            return activeLearnerIds.size;
        }

        const myUid = user?.uid || user?.id;

        (enrollments || []).forEach((e: any) => {
            if (e.mentorId === myUid || (Array.isArray(e.secondaryMentorIds) && e.secondaryMentorIds.includes(myUid))) {
                if (e.learnerId) activeLearnerIds.add(e.learnerId);
            }
        });

        (placements || []).forEach((p: any) => {
            if (p.mentorId === myUid || p.assignedMentorName === user?.fullName || (Array.isArray(p.secondaryMentorIds) && p.secondaryMentorIds.includes(myUid))) {
                if (p.learnerId) activeLearnerIds.add(p.learnerId);
            }
        });

        localLogs.forEach((log: any) => {
            if (log.mentorId === myUid || (Array.isArray(log.secondaryMentorIds) && log.secondaryMentorIds.includes(myUid))) {
                if (log.learnerId) activeLearnerIds.add(log.learnerId);
            }
        });

        return activeLearnerIds.size;
    }, [isAdminOrStaff, placements, localLogs, enrollments, user]);

    const approvedCount = useMemo(
        () => myLogs.filter((l: any) => String(l.status || '').toLowerCase() === 'approved').length,
        [myLogs]
    );

    const totalSubmittedLogs = mentorData.pending.length + mentorData.completed.length;
    const pendingPct = totalSubmittedLogs > 0 ? Math.round((mentorData.pending.length / totalSubmittedLogs) * 100) : 0;
    const verifiedPct = totalSubmittedLogs > 0 ? Math.round((approvedCount / totalSubmittedLogs) * 100) : 0;

    const hasActiveFilters =
        selectedCohort !== 'ALL' ||
        selectedEmployer !== 'ALL' ||
        selectedMentor !== 'ALL' ||
        selectedMonth !== 'ALL' ||
        resubmissionOnly ||
        urlSearch !== '';

    if (loading && localLogs.length === 0) {
        return (
            <div style={{ padding: '4rem', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', background: 'var(--do-canvas)', minHeight: '400px' }}>
                <Loader message="Loading Workplace Logbook Data..." />
            </div>
        );
    }

    const startIndex = filteredList.length === 0 ? 0 : (safePage - 1) * itemsPerPage + 1;
    const endIndex = Math.min(safePage * itemsPerPage, filteredList.length);

    return (
        <div
            className="do-page do-reg-page"
            style={{
                width: '100%',
                maxWidth: '100%',
                minHeight: '100vh',
                boxSizing: 'border-box',
                padding: '1.5rem 2rem 3rem'
            }}
        >
            <ToastContainer toasts={toast.toasts} onClose={toast.closeToast} />

            {/* ── LAYER 1 · HERO ── */}
            <header className="do-hero">
                <div className="do-hero__left">
                    <div className="do-hero__icon"><Briefcase size={28} /></div>
                    <div>
                        <span className="do-hero__eyebrow">
                            {isAdminOrStaff ? 'Workplace & Support · Institutional Governance' : 'Workplace Verification · Mentor Portal'}
                        </span>
                        <h1 className="do-hero__title">
                            {isAdminOrStaff ? 'Institutional Logbook Governance Hub' : 'Workplace Verification Hub'}
                        </h1>
                        <p className="do-hero__sub">
                            {isAdminOrStaff
                                ? 'Global institutional oversight: Inspect, audit, and approve workplace logbook submissions across all host employers and mentors.'
                                : user?.companyName
                                    ? `Assigned Host Employer: ${user.companyName} · Inspect, verify, and digitally sign learner logbook submissions.`
                                    : 'Inspect, verify, and digitally sign learner logbook submissions.'}
                        </p>
                    </div>
                </div>

                <div className="do-hero__right">
                    <span className={`do-pill ${mentorData.pending.length > 0 ? 'is-warn' : 'is-ok'}`}>
                        {mentorData.pending.length > 0
                            ? <><Clock size={12} /> {mentorData.pending.length} Awaiting Sign-off</>
                            : <><CheckCircle size={12} /> All Logbooks Verified</>}
                    </span>
                    <span className="do-pill">
                        {totalAssignedLearners} {isAdminOrStaff ? 'Active Placed Interns' : 'Assigned Learners'} · {approvedCount} Signed
                    </span>
                </div>
            </header>

            {/* ── LAYER 2 · FLOATING KPI CARDS ── */}
            <section className="do-actions" aria-label="Logbook Verification Metrics">
                <MentorStatCard
                    index={0}
                    tone={mentorData.pending.length > 0 ? 'warn' : 'ok'}
                    icon={<Clock size={18} />}
                    label="Awaiting Verification"
                    status={`${pendingPct}% of queue`}
                    value={mentorData.pending.length}
                    pct={pendingPct}
                    ofText="submissions"
                    hint={isAdminOrStaff ? 'Institution-wide logbooks pending review' : 'Logbooks requiring mentor sign-off'}
                    onClick={() => updateUrlParam('mtab', 'pending')}
                />
                <MentorStatCard
                    index={1}
                    tone="ok"
                    icon={<CheckCircle size={18} />}
                    label="Verified & Signed"
                    status={`${verifiedPct}% approved`}
                    value={approvedCount}
                    pct={verifiedPct}
                    ofText={`of ${totalSubmittedLogs} logs`}
                    hint="Digitally signed workplace records"
                    onClick={() => updateUrlParam('mtab', 'completed')}
                />
                <MentorStatCard
                    index={2}
                    tone="info"
                    icon={<Users size={18} />}
                    label={isAdminOrStaff ? 'Active Placed Interns' : 'Assigned Learners'}
                    status="Active roster"
                    value={totalAssignedLearners}
                    pct={totalAssignedLearners > 0 ? 100 : 0}
                    ofText={isAdminOrStaff ? 'across host SMEs' : 'allocations'}
                    hint={isAdminOrStaff ? 'Enrolled active interns across all employers' : 'Active intern allocations'}
                />
            </section>

            {/* ── LAYER 3 · STICKY CONTROL DOCK (Tabs + Search & Filters) ── */}
            <div ref={dockRef} className="do-sticky-dock">
                <div className="do-att-tabs" role="tablist">
                    <button
                        type="button"
                        className={`do-att-tab ${activeTab === 'pending' ? 'is-active' : ''}`}
                        onClick={() => updateUrlParam('mtab', 'pending')}
                    >
                        <Clock size={14} /> Pending Sign-off
                        {mentorData.pending.length > 0 ? (
                            <span className="do-att-badge">{mentorData.pending.length}</span>
                        ) : (
                            <span className="do-chip">0</span>
                        )}
                    </button>

                    <button
                        type="button"
                        className={`do-att-tab ${activeTab === 'completed' ? 'is-active' : ''}`}
                        onClick={() => updateUrlParam('mtab', 'completed')}
                    >
                        <CheckCircle size={14} /> Verification History <span className="do-chip">{mentorData.completed.length}</span>
                    </button>
                </div>

                <div className="do-toolbar">
                    <div className="do-toolbar__left" style={{ flex: 1 }}>
                        <div className="do-field" style={{ flex: '1 1 220px', maxWidth: 320 }}>
                            <Search size={14} />
                            <input
                                type="text"
                                value={localSearch}
                                onChange={e => setLocalSearch(e.target.value)}
                                placeholder="Search learner, mentor or task…"
                                style={{ width: '100%' }}
                            />
                            {localSearch && (
                                <button
                                    type="button"
                                    onClick={() => updateUrlParam('mq', null)}
                                    aria-label="Clear search"
                                    style={{ background: 'none', border: 'none', cursor: 'pointer', display: 'flex', padding: 0 }}
                                >
                                    <X size={13} color="var(--do-muted)" />
                                </button>
                            )}
                        </div>

                        {mentorOptions.length > 0 && (
                            <div className="do-field">
                                <UserCheck size={13} />
                                <select value={selectedMentor} onChange={e => updateUrlParam('mmentor', e.target.value)}>
                                    <option value="ALL">All Mentors ({mentorOptions.length})</option>
                                    {mentorOptions.map(m => (
                                        <option key={m.id} value={m.id}>{m.name}</option>
                                    ))}
                                </select>
                            </div>
                        )}

                        {cohortOptions.length > 0 && (
                            <div className="do-field">
                                <Filter size={13} />
                                <select value={selectedCohort} onChange={e => updateUrlParam('mcohort', e.target.value)}>
                                    <option value="ALL">All Cohorts ({cohortOptions.length})</option>
                                    {cohortOptions.map(c => (
                                        <option key={c.id} value={c.id}>{c.name}</option>
                                    ))}
                                </select>
                            </div>
                        )}

                        {employerOptions.length > 0 && (
                            <div className="do-field">
                                <Briefcase size={13} />
                                <select value={selectedEmployer} onChange={e => updateUrlParam('memp', e.target.value)}>
                                    <option value="ALL">All Host Employers ({employerOptions.length})</option>
                                    {employerOptions.map(e => (
                                        <option key={e.id} value={e.id}>{e.name}</option>
                                    ))}
                                </select>
                            </div>
                        )}

                        {monthOptions.length > 0 && (
                            <div className="do-field">
                                <Calendar size={13} />
                                <select value={selectedMonth} onChange={e => updateUrlParam('mmonth', e.target.value)}>
                                    <option value="ALL">All Months ({monthOptions.length})</option>
                                    {monthOptions.map(m => (
                                        <option key={m} value={m}>{moment(m, 'YYYY-MM').format('MMMM YYYY')}</option>
                                    ))}
                                </select>
                            </div>
                        )}

                        <label
                            className="do-field"
                            style={{
                                cursor: 'pointer',
                                userSelect: 'none',
                                borderColor: resubmissionOnly ? '#fdba74' : 'var(--do-line)',
                                background: resubmissionOnly ? '#fff7ed' : 'var(--do-canvas)',
                                color: resubmissionOnly ? '#c2410c' : 'var(--do-ink)'
                            }}
                        >
                            <input
                                type="checkbox"
                                checked={resubmissionOnly}
                                onChange={e => updateUrlParam('mrev', e.target.checked ? '1' : null)}
                                style={{ accentColor: '#c2410c', cursor: 'pointer' }}
                            />
                            <RefreshCw size={12} color={resubmissionOnly ? '#c2410c' : 'var(--do-muted)'} />
                            <span>Revisions Only</span>
                        </label>
                    </div>

                    <div className="do-toolbar__right">
                        {hasActiveFilters && (
                            <button type="button" className="do-btn do-btn--crit" onClick={handleResetFilters}>
                                <RotateCcw size={12} /> Clear Filters
                            </button>
                        )}

                        <div className="do-field">
                            <span>Per page:</span>
                            <select
                                value={itemsPerPage}
                                onChange={e => updateUrlParam('mlimit', Number(e.target.value))}
                                aria-label="Entries per page"
                            >
                                {PAGE_SIZE_OPTIONS.map(opt => (
                                    <option key={opt} value={opt}>{opt}</option>
                                ))}
                            </select>
                        </div>

                        <span className="do-chip">
                            {filteredList.length} entr{filteredList.length !== 1 ? 'ies' : 'y'}
                        </span>
                    </div>
                </div>
            </div>

            {/* ── LAYER 4 · LOGBOOK SUBMISSIONS TABLE PANEL ── */}
            <div className="do-panel do-panel--sticky-table">
                <div className="do-panel__head">
                    <h3>
                        <FileText size={16} />
                        {activeTab === 'pending'
                            ? `Pending Logbook Queue (${filteredList.length})`
                            : `Verified Submissions History (${filteredList.length})`}
                    </h3>
                    <span className="do-chip">
                        Showing {startIndex}–{endIndex} of {filteredList.length}
                    </span>
                </div>

                <div className="do-table-scroll">
                    {filteredList.length === 0 ? (
                        <div className="do-empty" style={{ flexDirection: 'column', gap: '0.65rem', padding: '3.5rem 1.5rem' }}>
                            <strong style={{ fontFamily: 'var(--font-heading)', fontSize: '0.92rem', letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--do-ink)', fontStyle: 'normal' }}>
                                No Logbook Submissions Found
                            </strong>
                            <span>
                                {hasActiveFilters
                                    ? 'No logbooks match the active filter criteria. Try clearing filters.'
                                    : activeTab === 'pending'
                                        ? 'There are currently no workplace logbooks awaiting verification.'
                                        : 'No verified logbooks match your search criteria.'}
                            </span>
                            {hasActiveFilters && (
                                <button type="button" className="do-btn do-btn--outline" onClick={handleResetFilters}>
                                    <RotateCcw size={12} /> Clear Filters
                                </button>
                            )}
                        </div>
                    ) : (
                        <table className="mlab-table do-table--fixed">
                            <colgroup>
                                <col style={{ width: isAdminOrStaff ? '23%' : '26%' }} />
                                {isAdminOrStaff && <col style={{ width: '16%' }} />}
                                <col style={{ width: '17%' }} />
                                <col style={{ width: isAdminOrStaff ? '22%' : '31%' }} />
                                <col style={{ width: '12%' }} />
                                <col style={{ width: '10%' }} />
                            </colgroup>
                            <thead>
                                <tr>
                                    <th>Learner Details</th>
                                    {isAdminOrStaff && <th>Assigned Mentor</th>}
                                    <th>Log Date & Time</th>
                                    <th>Workplace Task / Module</th>
                                    <th>Status</th>
                                    <th style={{ textAlign: 'right' }}>Action</th>
                                </tr>
                            </thead>
                            <tbody>
                                {paginatedList.map((log: any) => {
                                    const isResubmission = !!log.rejectionReason || (Array.isArray(log.history) && log.history.length > 0);
                                    const statusLower = String(log.status || '').toLowerCase();

                                    const rowTone =
                                        statusLower === 'approved'
                                            ? 'do-t-ok'
                                            : statusLower === 'rejected'
                                                ? 'do-t-crit'
                                                : 'do-t-warn';

                                    const moduleTitle = log.moduleName || 'General Workplace Duties';
                                    const activitySub = log.isQctoAligned ? (log.topicTitle || 'QCTO Aligned Activity') : 'Custom Task Logging';

                                    return (
                                        <tr key={log.id} className={`do-reg-row ${rowTone}`}>
                                            <td>
                                                <div className="do-reg-learner">
                                                    <span className="do-reg-avatar">
                                                        {log.learner?.fullName?.charAt(0) || 'L'}
                                                    </span>
                                                    <div className="do-reg-learner__meta">
                                                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                                                            <strong title={log.learner?.fullName || 'Unknown Learner'}>
                                                                {log.learner?.fullName || 'Unknown Learner'}
                                                            </strong>
                                                            {isResubmission && (
                                                                <span className="do-status do-t-info" style={{ flexShrink: 0, padding: '1px 5px', fontSize: '0.56rem' }}>
                                                                    Resubmitted
                                                                </span>
                                                            )}
                                                        </div>
                                                        <span style={{ fontFamily: 'monospace' }}>ID: {log.learner?.idNumber || 'N/A'}</span>
                                                    </div>
                                                </div>
                                            </td>

                                            {isAdminOrStaff && (
                                                <td>
                                                    <span className="do-cell-stack__main" title={log.assignedMentorName}>
                                                        <UserCheck size={12} color="var(--do-accent-deep)" />
                                                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                                            {log.assignedMentorName}
                                                        </span>
                                                    </span>
                                                </td>
                                            )}

                                            <td>
                                                <div className="do-cell-stack">
                                                    <span className="do-cell-stack__main">
                                                        <Calendar size={11} color="var(--do-accent-deep)" />
                                                        {moment(log.dateString).format('DD MMM YYYY')}
                                                    </span>
                                                    <span className="do-cell-stack__sub">
                                                        <Clock size={11} /> {log.startTime} – {log.endTime}
                                                        <strong style={{ color: '#b45309', marginLeft: 3 }}>({log.totalHours}h)</strong>
                                                    </span>
                                                </div>
                                            </td>

                                            <td>
                                                <div className="do-cell-stack">
                                                    <span className="do-cell-stack__main" title={moduleTitle} style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                                        {moduleTitle}
                                                    </span>
                                                    <span className="do-cell-stack__sub" title={activitySub} style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                                        {activitySub}
                                                    </span>
                                                </div>
                                            </td>

                                            <td>
                                                {statusLower === 'approved' && (
                                                    <span className="do-status do-t-ok">
                                                        <CheckCircle2 size={11} /> Verified
                                                    </span>
                                                )}
                                                {statusLower === 'rejected' && (
                                                    <span className="do-status do-t-crit">
                                                        <XCircle size={11} /> Revisions
                                                    </span>
                                                )}
                                                {(statusLower === 'pending_mentor_approval' || statusLower === 'pending') && (
                                                    <span className="do-status do-t-warn">
                                                        <Clock size={11} /> Pending
                                                    </span>
                                                )}
                                            </td>

                                            <td style={{ textAlign: 'right' }}>
                                                <div className="do-act-row">
                                                    <button
                                                        type="button"
                                                        onClick={() =>
                                                            navigate(`/mentor-verify/${log.id}${activeTab === 'completed' ? '?readOnly=true' : ''}`, {
                                                                state: { prefetchedLog: log }
                                                            })
                                                        }
                                                        className={`do-btn ${activeTab === 'pending' ? 'do-btn--ink' : 'do-btn--outline'}`}
                                                    >
                                                        {activeTab === 'pending' ? 'Review' : 'View'} <ChevronRight size={12} />
                                                    </button>
                                                </div>
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    )}
                </div>

                {/* ── PAGINATION BAR ── */}
                {filteredList.length > 0 && (
                    <div className="do-pagination">
                        <span>
                            Showing <strong>{startIndex}</strong>–<strong>{endIndex}</strong> of <strong>{filteredList.length}</strong> logbook entr{filteredList.length !== 1 ? 'ies' : 'y'}
                        </span>

                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                            <div className="do-field" style={{ height: 32 }}>
                                <span>Per page:</span>
                                <select
                                    value={itemsPerPage}
                                    onChange={e => updateUrlParam('mlimit', Number(e.target.value))}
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
                                onClick={() => updateUrlParam('mpage', safePage - 1)}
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
                                onClick={() => updateUrlParam('mpage', safePage + 1)}
                                disabled={safePage >= totalPages}
                            >
                                Next <ChevronRight size={14} />
                            </button>
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
};
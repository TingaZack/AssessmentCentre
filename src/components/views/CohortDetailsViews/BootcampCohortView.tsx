// src/pages/CohortDetailsPage/views/BootcampCohortView.tsx

import React, { useMemo, useState, useEffect, useCallback } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { createPortal } from 'react-dom';
import {
    Users, Calendar, ChevronLeft, Mail, Phone, DownloadCloud, UploadCloud,
    FolderOpen, UserCheck, Clock, CheckCircle2, AlertCircle, XCircle,
    Search, X, Info, BarChart2, UserMinus, Edit2, Loader2, Video, History,
    ChevronDown, ChevronUp, MapPin, Filter, ChevronRight, Globe,
    Timer, PenTool, BookOpen, Award, ShieldCheck,
    FileText, Briefcase, AlertTriangle, ClipboardList, HelpCircle, Star, Eye, Link as LinkIcon, Trash2, MinusCircle,
    MessagesSquare, Activity, Zap
} from 'lucide-react';
import * as XLSX from 'xlsx';
import { collection, query, where, onSnapshot, doc, updateDoc, writeBatch, increment, getDoc, deleteDoc, getDocs, limit } from 'firebase/firestore';
import moment from 'moment';

import { db } from '../../../lib/firebase';
import { useStore } from '../../../store/useStore';
import { Sidebar } from '../../../components/dashboard/Sidebar/Sidebar';
import { useToast, ToastContainer } from '../../../components/common/Toast/Toast';
import { NotificationBell } from '../../../components/common/NotificationBell/NotificationBell';
import type { DashboardLearner } from '../../../types';
import { useStickyDockOffset } from '../../../hooks/useStickyDockOffset';

import { LearnerDropoutModal } from './LearnerDropoutModal';
import Loader from '../../common/Loader/Loader';
import { WorkplacePlacementModal } from '../../../components/admin/WorkplacePlacementModal/WorkplacePlacementModal';
import { SessionAudienceModal } from '../attendance/SessionAudienceModal';
import { ZoomAttendanceDropZone } from '../attendance/ZoomAttendanceDropZone';
import { CohortGeoMap, getLocationString, extractGeoLevels } from '../../../components/common/CohortMap/CohortGeoMap';
import { AdvancedMapFilters, type AdvancedMapFilterState } from '../../../components/common/CohortMap/AdvancedMapFilters';
import { ExportAnalyticsModal } from '../../../components/common/ExportModal/ExportAnalyticsModal';
import { StipendExportModal } from '../../../components/common/StipendExportModal/StipendExportModal';
import { CommunityHub } from '../../../pages/Portfolio/CommunityHub';

import '../../../components/views/DashboardOverview/DashboardOverview.css';
import '../../../components/views/LearnersView/LearnersView.css';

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

const BootcampStatCard: React.FC<{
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

const TablePaginationBar: React.FC<{
    totalItems: number;
    currentPage: number;
    itemsPerPage: number;
    onPageChange: (page: number) => void;
    onPageSizeChange: (size: number) => void;
    itemLabel?: string;
}> = ({ totalItems, currentPage, itemsPerPage, onPageChange, onPageSizeChange, itemLabel = 'records' }) => {
    if (totalItems === 0) return null;

    const totalPages = Math.max(1, Math.ceil(totalItems / itemsPerPage));
    const safePage = Math.min(Math.max(1, currentPage), totalPages);
    const rangeStart = (safePage - 1) * itemsPerPage + 1;
    const rangeEnd = Math.min(safePage * itemsPerPage, totalItems);

    return (
        <div className="do-pagination">
            <span>
                Showing <strong>{rangeStart}</strong>–<strong>{rangeEnd}</strong> of <strong>{totalItems.toLocaleString()}</strong> {itemLabel}
            </span>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <div className="do-field" style={{ height: 32 }}>
                    <span>Per page:</span>
                    <select
                        value={itemsPerPage}
                        onChange={e => onPageSizeChange(Number(e.target.value))}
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
                    onClick={() => onPageChange(safePage - 1)}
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
                    onClick={() => onPageChange(safePage + 1)}
                    disabled={safePage >= totalPages}
                >
                    Next <ChevronRight size={14} />
                </button>
            </div>
        </div>
    );
};

// ─── UTILS ─────────────────────────────────────────────────────────

const checkIsDropped = (statusVal: any): boolean => {
    if (typeof statusVal === 'object' && statusVal !== null) {
        statusVal = statusVal.value || statusVal.label || JSON.stringify(statusVal);
    }
    const s = String(statusVal || '').toLowerCase().trim();
    return s.includes('drop') || s.includes('withdrawn') || s.includes('inactive') || s.includes('exit');
};

const getTimestampMs = (val: any): number => {
    if (!val) return 0;
    if (typeof val?.toDate === 'function') return val.toDate().getTime();
    if (val?.seconds) return val.seconds * 1000;
    const t = new Date(val).getTime();
    return isNaN(t) ? 0 : t;
};

const formatLastLogin = (lastLoginAt: any): string => {
    const ms = getTimestampMs(lastLoginAt);
    if (!ms) return 'Never';

    const date = new Date(ms);
    return date.toLocaleString('en-ZA', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
    });
};

const getAgeFromId = (idNumber: string): number | null => {
    if (!idNumber || idNumber.length < 6) return null;
    const yearStr = idNumber.substring(0, 2);
    const monthStr = idNumber.substring(2, 4);
    const dayStr = idNumber.substring(4, 6);
    const currentYear = new Date().getFullYear();
    let year = parseInt(yearStr, 10);
    year += (year > currentYear % 100) ? 1900 : 2000;
    const birthDate = new Date(year, parseInt(monthStr, 10) - 1, parseInt(dayStr, 10));
    if (isNaN(birthDate.getTime())) return null;
    const ageDiffMs = Date.now() - birthDate.getTime();
    const ageDate = new Date(ageDiffMs);
    return Math.abs(ageDate.getUTCFullYear() - 1970);
};

const renderWithdrawalEmailBadge = (learner: any) => {
    if (!checkIsDropped(learner.status)) {
        return <span style={{ color: 'var(--do-muted)' }}>—</span>;
    }

    const emailStatus = learner.withdrawalEmailStatus;
    const targetEmail = learner.email || learner.demographics?.learnerEmailAddress;
    const hasEmail = Boolean(targetEmail?.trim());

    if (!hasEmail) {
        return (
            <span title="No email address found on profile" className="do-status do-t-crit">
                <AlertTriangle size={10} /> No Email
            </span>
        );
    }

    if (emailStatus?.sent === true) {
        return (
            <span title={`Successfully delivered to ${emailStatus.recipient || targetEmail}`} className="do-status do-t-ok">
                <CheckCircle2 size={10} /> Email Sent
            </span>
        );
    }

    if (emailStatus?.error) {
        return (
            <span title={`Delivery Error: ${emailStatus.error}`} className="do-status do-t-crit">
                <AlertTriangle size={10} /> Failed
            </span>
        );
    }

    return (
        <span title="Exit survey email has not been sent yet" className="do-status do-t-neutral">
            <Mail size={10} /> Unsent
        </span>
    );
};

// IN-MEMORY CACHE FOR BOOTCAMP COHORT DATA
const bootcampDataCache = new Map<string, any>();

// ─── MAIN COMPONENT ─────────────────────────────────────────────────────────
export const BootcampCohortView: React.FC<{ cohort: any }> = ({ cohort }) => {
    const navigate = useNavigate();
    const [searchParams, setSearchParams] = useSearchParams();
    const toast = useToast();
    const { dockRef } = useStickyDockOffset();

    const { user, learners, fetchLearners } = useStore();

    useEffect(() => {
        if (fetchLearners) {
            fetchLearners(true);
        }
    }, [fetchLearners]);

    // UI & TAB STATES
    const activeTab = (searchParams.get('view') as 'learners' | 'calendar' | 'attendance' | 'surveys' | 'community') || 'learners';

    // PERSIST UI STATES TO SESSION STORAGE
    const [isMatrixExpanded, setIsMatrixExpanded] = useState(() => {
        const val = sessionStorage.getItem(`bc_matrix_${cohort?.id}`);
        return val ? JSON.parse(val) : true;
    });
    const [isAssessmentsExpanded, setIsAssessmentsExpanded] = useState(() => {
        const val = sessionStorage.getItem(`bc_assess_${cohort?.id}`);
        return val ? JSON.parse(val) : false;
    });
    const [showKPIs, setShowKPIs] = useState(() => {
        const val = sessionStorage.getItem(`bc_kpis_${cohort?.id}`);
        return val ? JSON.parse(val) : true;
    });

    useEffect(() => { if (cohort?.id) sessionStorage.setItem(`bc_matrix_${cohort.id}`, JSON.stringify(isMatrixExpanded)); }, [isMatrixExpanded, cohort?.id]);
    useEffect(() => { if (cohort?.id) sessionStorage.setItem(`bc_assess_${cohort.id}`, JSON.stringify(isAssessmentsExpanded)); }, [isAssessmentsExpanded, cohort?.id]);
    useEffect(() => { if (cohort?.id) sessionStorage.setItem(`bc_kpis_${cohort.id}`, JSON.stringify(showKPIs)); }, [showKPIs, cohort?.id]);

    const [showZoomUploadModal, setShowZoomUploadModal] = useState(false);
    const [isMapFullscreen, setIsMapFullscreen] = useState(false);
    const [showExportAnalyticsModal, setShowExportAnalyticsModal] = useState(false);
    const [isStipendModalOpen, setIsStipendModalOpen] = useState(false);

    // URL-SYNCED FILTER & PAGINATION PARAMETERS
    const urlSearchTerm = searchParams.get('search') || '';
    const statusFilter = (searchParams.get('status') as 'all' | 'active' | 'dropped') || 'all';
    const attendanceFilter = searchParams.get('attendance') || 'all';
    const activationFilter = (searchParams.get('activation') as 'all' | 'activated' | 'never') || 'all';
    const locationFilter = searchParams.get('location') || 'all';
    const customMinPct = searchParams.get('minPct') !== null ? Number(searchParams.get('minPct')) : '';
    const customMaxPct = searchParams.get('maxPct') !== null ? Number(searchParams.get('maxPct')) : '';
    const exitEmailFilter = searchParams.get('exitEmail') || 'all';

    const rawLimit = parseInt(searchParams.get('limit') || String(DEFAULT_PAGE_SIZE), 10);
    const itemsPerPage = PAGE_SIZE_OPTIONS.includes(rawLimit as any) ? rawLimit : DEFAULT_PAGE_SIZE;
    const rawPage = parseInt(searchParams.get('page') || '1', 10);
    const currentPage = Number.isFinite(rawPage) && rawPage >= 1 ? rawPage : 1;

    const [localSearchTerm, setLocalSearchTerm] = useState(urlSearchTerm);
    const [selectedMapLocation, setSelectedMapLocation] = useState<string | null>(locationFilter === 'all' ? null : locationFilter);

    useEffect(() => {
        setSelectedMapLocation(locationFilter === 'all' ? null : locationFilter);
    }, [locationFilter]);

    useEffect(() => {
        setLocalSearchTerm(urlSearchTerm);
    }, [urlSearchTerm]);

    const updateUrlParams = useCallback((updates: Record<string, string | number | null>) => {
        setSearchParams(prev => {
            const newParams = new URLSearchParams(prev);
            let resetPage = false;

            Object.entries(updates).forEach(([key, value]) => {
                if (key !== 'page') resetPage = true;
                const isDefaultLimit = key === 'limit' && Number(value) === DEFAULT_PAGE_SIZE;
                const isDefaultPage = key === 'page' && Number(value) <= 1;

                if (value === null || value === '' || value === 'all' || isDefaultLimit || isDefaultPage) {
                    newParams.delete(key);
                } else {
                    newParams.set(key, String(value));
                }
            });

            if (resetPage && !('page' in updates)) {
                newParams.delete('page');
            }

            return newParams;
        }, { replace: true });
    }, [setSearchParams]);

    useEffect(() => {
        const handler = setTimeout(() => {
            if (localSearchTerm !== urlSearchTerm) {
                updateUrlParams({ search: localSearchTerm || null });
            }
        }, 350);
        return () => clearTimeout(handler);
    }, [localSearchTerm, urlSearchTerm, updateUrlParams]);

    const setActiveTab = (view: 'learners' | 'calendar' | 'attendance' | 'surveys' | 'community') => updateUrlParams({ view, page: 1 });
    const handleMapLocationSelect = (loc: string | null) => updateUrlParams({ location: loc, view: 'learners', page: 1 });

    // MODAL & ACTION STATES
    const [selectedSessionForAudience, setSelectedSessionForAudience] = useState<any | null>(null);
    const [learnerToDrop, setLearnerToDrop] = useState<DashboardLearner | null>(null);
    const [learnerToPlace, setLearnerToPlace] = useState<DashboardLearner | null>(null);

    const [editingLog, setEditingLog] = useState<any | null>(null);
    const [editLogTitle, setEditLogTitle] = useState('');
    const [editLogDesc, setEditLogDesc] = useState('');
    const [editLogZoomLink, setEditLogZoomLink] = useState('');
    const [isSavingLog, setIsSavingLog] = useState(false);

    const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
    const [promotingLearners, setPromotingLearners] = useState<any[] | null>(null);
    const [promoteCohortId, setPromoteCohortId] = useState('');
    const [isPromoting, setIsPromoting] = useState(false);
    const [autoSendInvite, setAutoSendInvite] = useState(true);

    const [calendarMonth, setCalendarMonth] = useState(moment());
    const handlePrevMonth = () => setCalendarMonth(prev => prev.clone().subtract(1, 'month'));
    const handleNextMonth = () => setCalendarMonth(prev => prev.clone().add(1, 'month'));

    // INITIALIZE STATES FROM IN-MEMORY CACHE
    const cached = bootcampDataCache.get(cohort?.id) || {};

    const [liveEnrollments, setLiveEnrollments] = useState<any[]>(cached.liveEnrollments || []);
    const [rawAttendance, setRawAttendance] = useState<any[]>(cached.rawAttendance || []);
    const [rawAttendanceLogs, setRawAttendanceLogs] = useState<any[]>(cached.rawAttendanceLogs || []);
    const [rawAttendanceRecords, setRawAttendanceRecords] = useState<any[]>(cached.rawAttendanceRecords || []);
    const [enrolledLearners, setEnrolledLearners] = useState<DashboardLearner[]>(cached.enrolledLearners || []);
    const [cohortAnalytics, setCohortAnalytics] = useState<any>(cached.cohortAnalytics || null);
    const [ledgerDates, setLedgerDates] = useState<string[]>([]);
    const [submissions, setSubmissions] = useState<any[]>(cached.submissions || []);
    const [isGrantingTime, setIsGrantingTime] = useState(false);

    // SURVEY STATES
    const [rawAllSurveyResponses, setRawAllSurveyResponses] = useState<any[]>([]);
    const [cohortSurveyResponses, setCohortSurveyResponses] = useState<any[]>([]);
    const [surveyTemplates, setSurveyTemplates] = useState<any[]>([]);
    const [viewingSurveyResponse, setViewingSurveyResponse] = useState<any | null>(null);
    const [surveySearchQuery, setSurveySearchQuery] = useState('');

    // UNREAD COMMUNITY MESSAGES STATE & REAL-TIME LISTENER
    const [unreadCommunityCount, setUnreadCommunityCount] = useState(0);

    useEffect(() => {
        if (!cohort?.id || !user?.uid) return;

        const q = query(
            collection(db, 'community_messages'),
            where('cohortId', '==', cohort.id),
            limit(100)
        );

        const unsub = onSnapshot(q, (snap) => {
            let count = 0;
            const getStoredTimestamp = (channelId: string) => {
                try {
                    const raw = localStorage.getItem(`mlab_last_read_${user.uid}`);
                    if (raw) return JSON.parse(raw)[channelId] || 0;
                } catch { }
                return 0;
            };

            snap.docs.forEach((docSnap) => {
                const data = docSnap.data();
                if (data.senderId === user.uid) return;

                const msgTime = data.createdAt?.seconds
                    ? data.createdAt.seconds * 1000
                    : (data.createdAt?.toDate ? data.createdAt.toDate().getTime() : 0);
                const channelId = data.channelId;
                if (!channelId) return;

                const lastRead = getStoredTimestamp(channelId);
                if (msgTime > lastRead) {
                    count++;
                }
            });

            setUnreadCommunityCount(count);
        }, (err) => {
            console.warn("Bootcamp view community unread listener error:", err);
        });

        return () => unsub();
    }, [cohort?.id, user?.uid]);

    const [attendanceBands] = useState([
        { id: 'pct_0', min: 0, max: 0, label: 'No Attendance / Not Started (0%)', color: '#94a3b8' },
        { id: 'pct_1_49', min: 1, max: 49, label: 'Critical Risk (1% - 49%)', color: '#ef4444' },
        { id: 'pct_50_59', min: 50, max: 59, label: 'Low Engagement (50% - 59%)', color: '#f97316' },
        { id: 'pct_60_69', min: 60, max: 69, label: 'Moderate Engagement (60% - 69%)', color: '#facc15' },
        { id: 'pct_70_79', min: 70, max: 79, label: 'Satisfactory (70% - 79%)', color: '#3b82f6' },
        { id: 'pct_80_89', min: 80, max: 89, label: 'High Compliance (80% - 89%)', color: '#22c55e' },
        { id: 'pct_90_100', min: 90, max: 100, label: 'Exceptional (90%+)', color: '#15803d' }
    ]);

    const isAdmin = user?.role === 'admin' || (user as any)?.isSuperAdmin === true;
    const storeCohorts = (useStore(s => (s as any).cohorts) || []) as any[];
    const activeCohorts = storeCohorts.filter(c => !c.isArchived);

    // ─── DATA FETCHING EFFECTS ───

    useEffect(() => {
        if (!cohort?.id) return;
        const updateCache = (key: string, data: any) => {
            const current = bootcampDataCache.get(cohort.id) || {};
            bootcampDataCache.set(cohort.id, { ...current, [key]: data });
        };

        const unsub1 = onSnapshot(query(collection(db, 'attendance'), where('cohortId', '==', cohort.id)), snap => {
            const list = snap.docs.map(d => ({ id: d.id, ...d.data() }));
            setRawAttendance(list);
            updateCache('rawAttendance', list);
        });

        const unsub2 = onSnapshot(query(collection(db, 'attendance_logs'), where('cohortId', '==', cohort.id)), snap => {
            const list = snap.docs.map(d => ({ id: d.id, ...d.data() }));
            setRawAttendanceLogs(list);
            updateCache('rawAttendanceLogs', list);
        });

        const unsub3 = onSnapshot(query(collection(db, 'attendance_records'), where('cohortId', '==', cohort.id)), snap => {
            const list = snap.docs.map(d => ({ id: d.id, ...d.data() }));
            setRawAttendanceRecords(list);
            updateCache('rawAttendanceRecords', list);
        });

        return () => { unsub1(); unsub2(); unsub3(); };
    }, [cohort?.id]);

    useEffect(() => {
        if (!cohort?.id) return;
        const qEnrollments = query(collection(db, 'enrollments'), where('cohortId', '==', cohort.id));
        const unsubscribe = onSnapshot(qEnrollments, (snapshot) => {
            setLiveEnrollments(snapshot.docs.map(d => ({ id: d.id, ...d.data() })));
        });
        return () => unsubscribe();
    }, [cohort?.id]);

    useEffect(() => {
        if (!cohort?.id) return;
        const q = query(collection(db, 'learner_submissions'), where('cohortId', '==', cohort.id));
        const unsubscribe = onSnapshot(q, (snapshot) => {
            setSubmissions(snapshot.docs.map(d => ({ id: d.id, ...d.data() })));
        }, (error) => {
            console.error('Error fetching submissions:', error);
        });
        return () => unsubscribe();
    }, [cohort?.id]);

    useEffect(() => {
        const unsubResponses = onSnapshot(collection(db, 'survey_responses'), (snap) => {
            setRawAllSurveyResponses(snap.docs.map(d => ({ id: d.id, ...d.data() })));
        });
        const unsubSurveys = onSnapshot(collection(db, 'surveys'), (snap) => {
            setSurveyTemplates(snap.docs.map(d => ({ id: d.id, ...d.data() })));
        });
        return () => {
            unsubResponses();
            unsubSurveys();
        };
    }, []);

    // ─── DERIVED DATA & ROSTER RECONCILIATION ───
    useEffect(() => {
        if (!cohort?.id) return;

        const uniqueMap = new Map<string, DashboardLearner>();

        liveEnrollments.forEach(enrollment => {
            const targetId = enrollment.learnerId || enrollment.id;
            const profile = learners.find(l =>
                l.id === targetId ||
                l.learnerId === targetId ||
                l.idNumber === targetId ||
                (l as any).enrollmentId === enrollment.id
            );

            const isEnrollmentDropped = checkIsDropped(enrollment.status);
            const isProfileDropped = checkIsDropped(profile?.status);
            const isDroppedLearner = isEnrollmentDropped || isProfileDropped;

            const resolvedStatus = isDroppedLearner
                ? (isEnrollmentDropped ? enrollment.status : profile?.status || 'dropped')
                : (enrollment.status || profile?.status || 'active');

            if (profile) {
                const key = profile.idNumber || profile.id;
                uniqueMap.set(key, {
                    ...profile,
                    ...enrollment,
                    id: profile.id,
                    demographics: { ...profile.demographics, ...(enrollment.demographics || {}) },
                    enrollmentId: enrollment.id,
                    learnerId: profile.id,
                    status: resolvedStatus
                } as DashboardLearner);
            } else {
                const key = enrollment.idNumber || enrollment.learnerId || enrollment.id;
                uniqueMap.set(key, {
                    ...enrollment,
                    id: enrollment.learnerId || enrollment.id,
                    fullName: enrollment.fullName || enrollment.learnerName || 'Withdrawn Learner',
                    idNumber: enrollment.idNumber || enrollment.learnerId || '',
                    status: resolvedStatus
                } as DashboardLearner);
            }
        });

        learners.forEach(profile => {
            const key = profile.idNumber || profile.id;
            if (profile.cohortId === cohort.id && !uniqueMap.has(key)) {
                uniqueMap.set(key, {
                    ...profile,
                    enrollmentId: profile.id,
                    learnerId: profile.id
                } as DashboardLearner);
            }
        });

        const historicalIds = new Set<string>();
        rawAttendanceRecords.forEach(r => r.learnerId && historicalIds.add(r.learnerId));
        rawAttendance.forEach(r => {
            if (r.learnerId) historicalIds.add(r.learnerId);
            if (r.presentLearners) r.presentLearners.forEach((id: string) => historicalIds.add(id));
            if (r.absentLearners) r.absentLearners.forEach((id: string) => historicalIds.add(id));
            if (r.partialLearners) r.partialLearners.forEach((id: string) => historicalIds.add(id));
        });
        submissions.forEach(s => s.learnerId && historicalIds.add(s.learnerId));

        historicalIds.forEach(hId => {
            const profile = learners.find(l => l.id === hId || l.idNumber === hId || l.learnerId === hId);
            if (profile) {
                const key = profile.idNumber || profile.id;
                if (!uniqueMap.has(key)) {
                    uniqueMap.set(key, {
                        ...profile,
                        enrollmentId: profile.enrollmentId || `${cohort.id}_${profile.id}`,
                        learnerId: profile.id,
                        status: checkIsDropped(profile.status) ? profile.status : 'dropped'
                    } as DashboardLearner);
                }
            }
        });

        const compiledRoster = Array.from(uniqueMap.values()).sort((a, b) => String(a.fullName || '').localeCompare(String(b.fullName || '')));
        setEnrolledLearners(compiledRoster);
    }, [learners, liveEnrollments, cohort?.id, rawAttendanceRecords, rawAttendance, submissions]);

    // Match Responses specifically to THIS cohort's roster
    useEffect(() => {
        if (!cohort?.id || enrolledLearners.length === 0) return;

        const cohortLearnerIds = new Set(enrolledLearners.map(l => l.learnerId || l.id));
        const cohortLearnerEmails = new Set(
            enrolledLearners.map(l => String(l.email || l.demographics?.learnerEmailAddress || '').toLowerCase()).filter(e => e)
        );

        const matchedResponses = rawAllSurveyResponses.filter(r => {
            if (r.cohortId === cohort.id) return true;
            if (r.learnerId && cohortLearnerIds.has(r.learnerId)) return true;
            if (r.learnerEmail && cohortLearnerEmails.has(String(r.learnerEmail).toLowerCase())) return true;
            return false;
        });

        matchedResponses.sort((a, b) => new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime());
        setCohortSurveyResponses(matchedResponses);
    }, [rawAllSurveyResponses, cohort?.id, enrolledLearners]);

    const activeCount = useMemo(() => cohortAnalytics?.systemActiveCount || enrolledLearners.filter(l => !checkIsDropped(l.status)).length, [cohortAnalytics, enrolledLearners]);

    const calendarGrid = useMemo(() => {
        const startDay = calendarMonth.clone().startOf('month').startOf('week');
        const endDay = calendarMonth.clone().endOf('month').endOf('week');
        const day = startDay.clone().subtract(1, 'day');
        const grid = [];
        while (day.isBefore(endDay, 'day')) grid.push(day.add(1, 'day').clone());
        return grid;
    }, [calendarMonth]);

    // MERGE AND GROUP ALL ATTENDANCE STRUCTURES INTO A UNIFIED ARRAY
    const processedAttendanceLogs = useMemo(() => {
        const unrolled: any[] = [];

        rawAttendanceLogs.forEach((log) => {
            if (Array.isArray(log.sessions) && log.sessions.length > 0) {
                log.sessions.forEach((sub: any, subIdx: number) => {
                    unrolled.push({
                        ...log, ...sub,
                        id: sub.id || `${log.id}_sub_${subIdx}`,
                        parentLogId: log.id,
                        subIndex: subIdx,
                        sessionDate: sub.sessionDate || sub.startTime || log.sessionDate,
                        startTime: sub.startTime || sub.sessionTime || log.sessionDate,
                    });
                });
            } else {
                unrolled.push(log);
            }
        });

        const ecoGroupMap = new Map<string, any>();

        rawAttendance.forEach(record => {
            if (record.presentLearners || record.absentLearners) {
                unrolled.push({
                    id: record.id,
                    sessionDate: record.date || 'Unknown',
                    expectedDuration: record.expectedDuration || 0,
                    sessionTitle: record.sessionTitle || 'Legacy Session',
                    totalEnrolled: record.totalEnrolled || 0,
                    totalPresent: (record.presentLearners || []).length,
                    totalAbsent: (record.absentLearners || []).length,
                    totalPartial: (record.partialLearners || []).length,
                    totalExempt: (record.exemptLearners || []).length,
                });
                return;
            }

            if (record.learnerId && record.date) {
                const dateKey = `eco_${record.date}`;
                if (!ecoGroupMap.has(dateKey)) {
                    ecoGroupMap.set(dateKey, {
                        id: dateKey,
                        sessionDate: record.date,
                        startTime: record.date,
                        expectedDuration: record.hoursCredited ? record.hoursCredited * 60 : 480,
                        sessionTitle: record.eventDetails?.title || record.notes || 'Ecosystem Event',
                        isEcosystem: true,
                        totalPresent: 0,
                        totalAbsent: 0,
                        totalPartial: 0,
                        totalExempt: 0,
                        virtualLearnerMap: new Map()
                    });
                }
                const entry = ecoGroupMap.get(dateKey);
                const status = String(record.status).toLowerCase();

                if (status.includes('present')) entry.totalPresent++;
                else if (status.includes('absent')) entry.totalAbsent++;
                else if (status.includes('partial')) entry.totalPartial++;
                else entry.totalExempt++;

                entry.virtualLearnerMap.set(record.learnerId, {
                    status: record.status,
                    actualDuration: record.hoursCredited ? record.hoursCredited * 60 : 480
                });
            }
        });

        ecoGroupMap.forEach(group => {
            unrolled.push(group);
        });

        const dayMap = new Map<string, any[]>();
        unrolled.forEach(item => {
            const dateKey = item.sessionDate ? String(item.sessionDate).split('T')[0] : 'unknown';
            if (!dayMap.has(dateKey)) dayMap.set(dateKey, []);
            dayMap.get(dateKey)!.push(item);
        });

        dayMap.forEach((daySessions) => {
            daySessions.sort((a, b) => {
                const tA = new Date(a.startTime || a.sessionDate || a.createdAt || 0).getTime();
                const tB = new Date(b.startTime || b.sessionDate || b.createdAt || 0).getTime();
                if (tA !== tB) return tA - tB;
                return (a.subIndex ?? 0) - (b.subIndex ?? 0);
            });
            const totalForDay = daySessions.length;
            daySessions.forEach((session, idx) => {
                session.sessionNumber = idx + 1;
                session.totalDaySessions = totalForDay;
            });
        });

        unrolled.sort((a, b) => {
            const dateA = a.sessionDate ? a.sessionDate.split('T')[0] : '';
            const dateB = b.sessionDate ? b.sessionDate.split('T')[0] : '';
            if (dateA !== dateB) return dateB.localeCompare(dateA);
            return (a.sessionNumber || 0) - (b.sessionNumber || 0);
        });

        return unrolled;
    }, [rawAttendanceLogs, rawAttendance]);

    const logsByDate = useMemo(() => {
        const map = new Map<string, any[]>();
        processedAttendanceLogs.forEach(log => {
            if (!log.sessionDate) return;
            const d = log.sessionDate.split('T')[0];
            if (!map.has(d)) map.set(d, []);
            map.get(d)!.push(log);
        });
        return map;
    }, [processedAttendanceLogs]);

    useEffect(() => {
        if (enrolledLearners.length === 0) return;

        const idToPrimaryKey = new Map<string, string>();
        enrolledLearners.forEach(l => {
            const pk = l.idNumber || l.id;
            if (l.id) idToPrimaryKey.set(l.id, pk);
            if (l.idNumber) idToPrimaryKey.set(l.idNumber, pk);
            if (l.enrollmentId) idToPrimaryKey.set(l.enrollmentId, pk);
            if (l.email) idToPrimaryKey.set(String(l.email).toLowerCase(), pk);
            if (l.idNumber) idToPrimaryKey.set(String(l.idNumber).toLowerCase(), pk);
        });

        const totalSessions = processedAttendanceLogs.length;
        const aggregatedStats = new Map<string, { attended: number; totalValid: number; exempt: number; pct: number; totalMinutes: number }>();

        enrolledLearners.forEach(l => {
            const pk = l.idNumber || l.id;
            aggregatedStats.set(pk, { attended: 0, totalValid: totalSessions, exempt: 0, pct: 0, totalMinutes: 0 });
        });

        rawAttendanceRecords.forEach(rec => {
            if (!rec.learnerId) return;
            const pk = idToPrimaryKey.get(rec.learnerId) || idToPrimaryKey.get(String(rec.learnerId).toLowerCase());
            if (!pk || !aggregatedStats.has(pk)) return;

            const entry = aggregatedStats.get(pk)!;

            if (rec.status === 'Exempt' || rec.isExempt === true) {
                entry.exempt += 1;
            } else {
                if (rec.status === 'Present' || rec.status === 'Partial') {
                    entry.attended += 1;
                }
                entry.totalMinutes += (rec.actualDuration || rec.durationRecorded || 0);
            }
        });

        processedAttendanceLogs.forEach(log => {
            if (log.isEcosystem && log.virtualLearnerMap) {
                log.virtualLearnerMap.forEach((recData: any, learnerId: string) => {
                    const pk = idToPrimaryKey.get(learnerId) || idToPrimaryKey.get(String(learnerId).toLowerCase());
                    if (!pk || !aggregatedStats.has(pk)) return;
                    const entry = aggregatedStats.get(pk)!;
                    const status = String(recData.status).toLowerCase();

                    if (status.includes('exempt')) {
                        entry.exempt += 1;
                    } else {
                        if (status.includes('present') || status.includes('partial')) {
                            entry.attended += 1;
                        }
                        entry.totalMinutes += (recData.actualDuration || 0);
                    }
                });
            }
        });

        rawAttendance.forEach(record => {
            if (record.presentLearners || record.absentLearners) {
                const processList = (list: string[], isPresent: boolean) => {
                    (list || []).forEach(identifier => {
                        const pk = idToPrimaryKey.get(identifier) || idToPrimaryKey.get(String(identifier).toLowerCase());
                        if (!pk || !aggregatedStats.has(pk)) return;
                        const entry = aggregatedStats.get(pk)!;
                        if (isPresent) {
                            entry.attended += 1;
                            entry.totalMinutes += (record.expectedDuration || 0);
                        }
                    });
                };

                processList(record.presentLearners, true);
                processList(record.partialLearners, true);
                processList(record.absentLearners, false);

                (record.exemptLearners || []).forEach((identifier: string) => {
                    const pk = idToPrimaryKey.get(identifier) || idToPrimaryKey.get(String(identifier).toLowerCase());
                    if (!pk || !aggregatedStats.has(pk)) return;
                    aggregatedStats.get(pk)!.exempt += 1;
                });
            }
        });

        aggregatedStats.forEach((value) => {
            const validDenominator = Math.max(1, totalSessions - value.exempt);
            value.totalValid = validDenominator;
            value.pct = Math.min(100, Math.round((value.attended / validDenominator) * 100));
        });

        let totalCohortHours = 0, sumActiveAttendancePct = 0, highPerformers = 0, atRisk = 0, ghosting = 0;
        let totalMaleCount = 0, totalFemaleCount = 0, activeMaleCount = 0, activeFemaleCount = 0, totalActivatedLearners = 0;

        const bandResults = attendanceBands.map(b => ({ ...b, total: 0, male: 0, female: 0 }));
        const totalExpectedMinutes = processedAttendanceLogs.reduce((acc, log) => acc + (log.expectedDuration || 120), 0);

        enrolledLearners.forEach(l => {
            const stats = aggregatedStats.get(l.idNumber || l.id);
            const pct = stats ? stats.pct : 0;
            const totalMins = stats ? stats.totalMinutes : 0;

            const rawGender = String(l.demographics?.genderCode || (l.demographics as any)?.gender || (l as any).gender || '').trim().toLowerCase();
            const isMale = rawGender === 'm' || (rawGender.includes('male') && rawGender !== 'female');
            const isFemale = rawGender === 'f' || rawGender.includes('female');

            if (isMale) totalMaleCount++;
            if (isFemale) totalFemaleCount++;

            const isActivated = totalMins > 0;
            const isDropped = checkIsDropped(l.status);

            if (isActivated && !isDropped) {
                totalActivatedLearners++;
                totalCohortHours += (totalMins / 60);
                sumActiveAttendancePct += pct;

                if (pct >= 80) highPerformers++;
                if (pct < 50 && processedAttendanceLogs.length > 0) atRisk++;

                if (totalExpectedMinutes > 200 && totalMins < 200) ghosting++;

                if (isMale) activeMaleCount++;
                if (isFemale) activeFemaleCount++;
            }

            let bandIndex = 0;
            if (pct === 0) bandIndex = 0;
            else if (pct < 50) bandIndex = 1;
            else if (pct < 60) bandIndex = 2;
            else if (pct < 70) bandIndex = 3;
            else if (pct < 80) bandIndex = 4;
            else if (pct < 90) bandIndex = 5;
            else bandIndex = 6;

            bandResults[bandIndex].total++;
            if (isMale) bandResults[bandIndex].male++;
            if (isFemale) bandResults[bandIndex].female++;
        });

        const systemActiveCount = enrolledLearners.filter(l => !checkIsDropped(l.status)).length;
        const droppedCount = enrolledLearners.filter(l => checkIsDropped(l.status)).length;
        const totalCount = systemActiveCount + droppedCount;

        const avgAttendance = totalActivatedLearners > 0 ? Math.round(sumActiveAttendancePct / totalActivatedLearners) : 0;
        const avgHoursPerLearner = totalActivatedLearners > 0 ? (totalCohortHours / totalActivatedLearners).toFixed(1) : "0.0";
        const activeFemalePct = totalActivatedLearners > 0 ? Math.round((activeFemaleCount / totalActivatedLearners) * 100) : 0;
        const activeMalePct = totalActivatedLearners > 0 ? Math.round((activeMaleCount / totalActivatedLearners) * 100) : 0;
        const totalFemalePct = totalCount > 0 ? Math.round((totalFemaleCount / totalCount) * 100) : 0;
        const totalMalePct = totalCount > 0 ? Math.round((totalMaleCount / totalCount) * 100) : 0;
        const activationRate = totalCount > 0 ? Math.round((totalActivatedLearners / totalCount) * 100) : 0;
        const globalRetention = totalCount > 0 ? Math.round((systemActiveCount / totalCount) * 100) : 0;

        setCohortAnalytics({
            rosterAttendanceMap: aggregatedStats, totalCohortHours: Math.round(totalCohortHours), avgAttendance, highPerformers, atRisk, ghosting, avgHoursPerLearner,
            totalMaleCount, totalFemaleCount, activeMaleCount, activeFemaleCount, activeFemalePct, activeMalePct, totalFemalePct, totalMalePct, totalActivatedLearners, activationRate,
            systemActiveCount, droppedCount, totalCount, globalRetention, bandResults, baseLength: enrolledLearners.length
        });
    }, [enrolledLearners, rawAttendanceRecords, rawAttendance, processedAttendanceLogs, attendanceBands]);

    const dynamicLocations = useMemo(() => extractGeoLevels(enrolledLearners), [enrolledLearners]);

    const learnersForMap = useMemo(() => {
        if (!cohortAnalytics) return [];

        return enrolledLearners.filter(learner => {
            const searchLower = urlSearchTerm.toLowerCase().trim();
            const dbEmail = (learner.email || learner.demographics?.learnerEmailAddress || '').toLowerCase();
            const locationString = getLocationString(learner);

            const matchesSearch = !searchLower ||
                learner.fullName.toLowerCase().includes(searchLower) ||
                learner.idNumber.includes(searchLower) ||
                dbEmail.includes(searchLower) ||
                locationString.toLowerCase().includes(searchLower);

            const isDropped = checkIsDropped(learner.status);

            const matchesStatus = statusFilter === 'all' ||
                (statusFilter === 'active' && !isDropped) ||
                (statusFilter === 'dropped' && isDropped);

            const matchesExitEmail = exitEmailFilter === 'all' || (() => {
                if (!isDropped) return false;
                const emailStatus = (learner as any).withdrawalEmailStatus;
                const targetEmail = learner.email || learner.demographics?.learnerEmailAddress;
                const hasEmail = Boolean(targetEmail?.trim());

                if (exitEmailFilter === 'no_email') return !hasEmail;
                if (!hasEmail) return false;
                if (exitEmailFilter === 'sent') return emailStatus?.sent === true;
                if (exitEmailFilter === 'failed') return Boolean(emailStatus?.error);
                if (exitEmailFilter === 'unsent') return !emailStatus?.sent && !emailStatus?.error;
                return true;
            })();

            if (!matchesSearch || !matchesStatus || !matchesExitEmail) return false;

            const stats = cohortAnalytics.rosterAttendanceMap.get(learner.idNumber || learner.id);
            const pct = stats ? Math.round(stats.pct) : 0;
            const hasStarted = stats ? stats.totalMinutes > 0 : false;

            let matchesActivation = true;
            if (activationFilter === 'activated') matchesActivation = hasStarted;
            if (activationFilter === 'never') matchesActivation = !hasStarted;
            if (!matchesActivation) return false;

            let matchesAttendance = true;
            if (attendanceFilter === 'custom') {
                const min = customMinPct === '' ? 0 : Number(customMinPct);
                const max = customMaxPct === '' ? 100 : Number(customMaxPct);
                matchesAttendance = pct >= min && pct <= max;
            } else if (attendanceFilter !== 'all') {
                if (attendanceFilter === 'pct_0') matchesAttendance = pct === 0;
                else if (attendanceFilter === 'pct_1_49') matchesAttendance = pct > 0 && pct < 50;
                else if (attendanceFilter === 'pct_50_59') matchesAttendance = pct >= 50 && pct < 60;
                else if (attendanceFilter === 'pct_60_69') matchesAttendance = pct >= 60 && pct < 70;
                else if (attendanceFilter === 'pct_70_79') matchesAttendance = pct >= 70 && pct < 80;
                else if (attendanceFilter === 'pct_80_89') matchesAttendance = pct >= 80 && pct < 90;
                else if (attendanceFilter === 'pct_90_100') matchesAttendance = pct >= 90;
                else matchesAttendance = false;
            }

            return matchesAttendance;
        });
    }, [enrolledLearners, urlSearchTerm, statusFilter, activationFilter, exitEmailFilter, customMinPct, customMaxPct, attendanceFilter, cohortAnalytics]);

    // ADVANCED MAP FILTER STATE
    const [mapFilters, setMapFilters] = useState<AdvancedMapFilterState>({
        statuses: [],
        genders: [],
        equityGroups: [],
        performance: [],
        minAge: 16,
        maxAge: 65,
        geoLevels: ['province', 'district', 'municipality', 'city']
    });

    const advancedFilteredLearners = useMemo(() => {
        return learnersForMap.filter(l => {
            const demos = l.demographics || (l as any);

            if (mapFilters.genders.length > 0) {
                const rawGender = String(demos.genderCode || demos.gender || (l as any).gender || '').toUpperCase().trim();
                const gender = rawGender.startsWith('F') ? 'F' : rawGender.startsWith('M') ? 'M' : 'U';
                if (!mapFilters.genders.includes(gender)) return false;
            }

            if (mapFilters.equityGroups.length > 0) {
                const equity = String(demos.equityCode || '');
                if (!mapFilters.equityGroups.includes(equity)) return false;
            }

            const age = getAgeFromId(l.idNumber);
            if (age !== null) {
                if (age < mapFilters.minAge || age > mapFilters.maxAge) return false;
            }

            if (mapFilters.surveyId) {
                const learnerEmail = String(l.email || demos.learnerEmailAddress || '').toLowerCase().trim();
                const learnerId = l.learnerId || l.id;

                const learnerResponses = cohortSurveyResponses.filter(r => {
                    if (r.surveyId !== mapFilters.surveyId) return false;
                    const rEmail = String(r.learnerEmail || '').toLowerCase().trim();
                    const idMatch = Boolean(r.learnerId && r.learnerId === learnerId);
                    const emailMatch = Boolean(rEmail && learnerEmail && rEmail === learnerEmail);
                    return idMatch || emailMatch;
                });

                const hasCompleted = learnerResponses.length > 0;

                if (mapFilters.surveyStatus === 'completed' && !hasCompleted) return false;
                if (mapFilters.surveyStatus === 'pending' && hasCompleted) return false;

                if (hasCompleted && mapFilters.surveyQuestionId && mapFilters.surveyAnswerValues && mapFilters.surveyAnswerValues.length > 0) {
                    const filterValuesLower = mapFilters.surveyAnswerValues.map(v => String(v).trim().toLowerCase());
                    const hasMatchingAnswer = learnerResponses.some(response => {
                        const rawAnswer = response.answers?.[mapFilters.surveyQuestionId as string];
                        if (rawAnswer === undefined || rawAnswer === null || rawAnswer === '') return false;
                        if (Array.isArray(rawAnswer)) {
                            return rawAnswer.some(val => filterValuesLower.includes(String(val).trim().toLowerCase()));
                        }
                        const stringAnswer = String(rawAnswer).trim().toLowerCase();
                        return filterValuesLower.includes(stringAnswer);
                    });
                    if (!hasMatchingAnswer) return false;
                }
            }

            return true;
        });
    }, [learnersForMap, mapFilters, cohortSurveyResponses]);

    const fullyFilteredLearners = useMemo(() => {
        return advancedFilteredLearners.filter(learner => {
            if (locationFilter === 'all') return true;

            const demos = learner.demographics || (learner as any);
            const provName = String(demos.provinceName || demos.province || '').trim();
            const district = String(demos.districtOrMetro || demos.districtMunicipality || demos.district || '').trim();
            const muni = String(demos.localMunicipality || demos.municipality || '').trim();
            const town = String(demos.learnerHomeAddress2 || demos.city || demos.town || '').trim();

            if (locationFilter === 'Not specified') {
                return !provName && !district && !muni && !town;
            }

            const filterLower = locationFilter.toLowerCase().trim();

            if (provName && provName.toLowerCase() === filterLower) return true;
            if (district && district.toLowerCase() === filterLower) return true;
            if (muni && muni.toLowerCase() === filterLower) return true;
            if (town && town.toLowerCase() === filterLower) return true;

            const allGeoParts = [provName, district, muni, town].filter(Boolean).join(', ').toLowerCase();
            if (allGeoParts.includes(filterLower)) return true;

            return false;
        });
    }, [advancedFilteredLearners, locationFilter]);

    const geoTree = useMemo(() => {
        const tree: Record<string, any> = {};

        advancedFilteredLearners.forEach(l => {
            const demos = l.demographics || (l as any);
            const prov = String(demos.provinceName || demos.province || 'Unspecified').trim();
            const dist = String(demos.districtOrMetro || demos.districtMunicipality || demos.district || 'Unspecified').trim();
            const muni = String(demos.localMunicipality || demos.municipality || 'Unspecified').trim();

            if (!tree[prov]) tree[prov] = { count: 0, districts: {} };
            tree[prov].count++;

            if (!tree[prov].districts[dist]) tree[prov].districts[dist] = { count: 0, municipalities: {} };
            tree[prov].districts[dist].count++;

            if (!tree[prov].districts[dist].municipalities[muni]) tree[prov].districts[dist].municipalities[muni] = 0;
            tree[prov].districts[dist].municipalities[muni]++;
        });

        return tree;
    }, [advancedFilteredLearners]);

    const activeLocationsCount = useMemo(() => {
        const uniqueGroups = new Set<string>();
        fullyFilteredLearners.forEach(l => {
            const demos = l.demographics || (l as any);
            let groupName = 'Not specified';
            if (mapFilters.geoLevels.includes('city')) {
                const city = String(demos.learnerHomeAddress2 || demos.city || demos.town || '').trim();
                if (city) groupName = city;
            }
            if (groupName === 'Not specified' && mapFilters.geoLevels.includes('municipality')) {
                const muni = String(demos.localMunicipality || demos.municipality || '').trim();
                if (muni) groupName = muni;
            }
            if (groupName === 'Not specified' && mapFilters.geoLevels.includes('district')) {
                const district = String(demos.districtOrMetro || demos.districtMunicipality || demos.district || '').trim();
                if (district) groupName = district;
            }
            if (groupName === 'Not specified' && mapFilters.geoLevels.includes('province')) {
                const provName = String(demos.provinceName || demos.province || '').trim();
                if (provName) groupName = provName;
            }
            uniqueGroups.add(groupName);
        });
        return uniqueGroups.size;
    }, [fullyFilteredLearners, mapFilters.geoLevels]);

    const filteredAttendanceLogs = useMemo(() => {
        if (ledgerDates.length === 0) return processedAttendanceLogs;
        return processedAttendanceLogs.filter(log => {
            const logDate = log.sessionDate ? log.sessionDate.split('T')[0] : '';
            return ledgerDates.includes(logDate);
        });
    }, [processedAttendanceLogs, ledgerDates]);

    const handleAddLedgerDate = (e: React.ChangeEvent<HTMLInputElement>) => {
        const date = e.target.value;
        if (date && !ledgerDates.includes(date)) {
            setLedgerDates([...ledgerDates, date]);
            updateUrlParams({ page: 1 });
        }
    };
    const removeLedgerDate = (dateToRemove: string) => {
        setLedgerDates(ledgerDates.filter(d => d !== dateToRemove));
        updateUrlParams({ page: 1 });
    };

    const assessmentStatsMap = useMemo(() => {
        const map = new Map<string, { assessmentId: string, title: string, writing: any[], pending: any[], graded: any[], learnerNamesWriting: string[] }>();
        submissions.forEach(s => {
            if (!['in_progress', 'submitted', 'graded', 'moderated'].includes(s.status)) return;
            if (!map.has(s.assessmentId)) map.set(s.assessmentId, { assessmentId: s.assessmentId, title: s.title || 'Unknown Assessment', writing: [], pending: [], graded: [], learnerNamesWriting: [] });
            const entry = map.get(s.assessmentId)!;
            if (s.status === 'in_progress') {
                entry.writing.push(s);
                const matchedLearner = enrolledLearners.find(l => l.learnerId === s.learnerId || l.id === s.learnerId || l.enrollmentId === s.enrollmentId);
                if (matchedLearner) entry.learnerNamesWriting.push(matchedLearner.fullName);
            } else if (s.status === 'submitted') entry.pending.push(s);
            else if (s.status === 'graded' || s.status === 'moderated') entry.graded.push(s);
        });
        return Array.from(map.values()).filter(e => e.writing.length > 0 || e.pending.length > 0);
    }, [submissions, enrolledLearners]);

    const [assessmentFilter, setAssessmentFilter] = useState<'all' | 'writing' | 'pending'>('all');
    const [assessmentSearch, setAssessmentSearch] = useState('');
    const [expandedAssessments, setExpandedAssessments] = useState<Set<string>>(new Set());

    const toggleAssessmentAccordion = (id: string) => {
        setExpandedAssessments(prev => {
            const next = new Set(prev);
            next.has(id) ? next.delete(id) : next.add(id);
            return next;
        });
    };

    const filteredAssessments = useMemo(() => {
        if (assessmentFilter === 'writing') return assessmentStatsMap.filter(a => a.writing.length > 0);
        if (assessmentFilter === 'pending') return assessmentStatsMap.filter(a => a.pending.length > 0);
        return assessmentStatsMap;
    }, [assessmentStatsMap, assessmentFilter]);

    const totalWriting = assessmentStatsMap.reduce((acc, curr) => acc + curr.writing.length, 0);
    const totalPending = assessmentStatsMap.reduce((acc, curr) => acc + curr.pending.length, 0);

    const cohortTargetedSurveys = useMemo(() => {
        const cohortAssessmentIds = new Set(submissions.map(s => s.assessmentId).filter(Boolean));
        const cohortSubmissionSurveyIds = new Set(submissions.map(s => s.surveyId).filter(Boolean));
        const cohortResponseSurveyIds = new Set(cohortSurveyResponses.map(r => r.surveyId).filter(Boolean));

        return surveyTemplates.filter(s => {
            if (s.isActive === false) return false;
            const cIds = s.cohortIds || [];
            return (
                cIds.includes('ALL') ||
                cIds.includes(cohort.id) ||
                s.cohortId === cohort.id ||
                s.cohortId === 'ALL' ||
                (s.assessmentId && cohortAssessmentIds.has(s.assessmentId)) ||
                cohortSubmissionSurveyIds.has(s.id) ||
                cohortResponseSurveyIds.has(s.id)
            );
        });
    }, [surveyTemplates, cohort?.id, submissions, cohortSurveyResponses]);

    const filteredSurveyResponses = useMemo(() => {
        if (!surveySearchQuery.trim()) return cohortSurveyResponses;
        const lower = surveySearchQuery.toLowerCase().trim();
        return cohortSurveyResponses.filter(r =>
            (r.learnerName || '').toLowerCase().includes(lower) ||
            (r.learnerEmail || '').toLowerCase().includes(lower)
        );
    }, [cohortSurveyResponses, surveySearchQuery]);

    // PAGINATED SLICES FOR ALL 3 TABLES
    const paginatedLearners = useMemo(() => {
        const totalPages = Math.max(1, Math.ceil(fullyFilteredLearners.length / itemsPerPage));
        const safePage = Math.min(currentPage, totalPages);
        const start = (safePage - 1) * itemsPerPage;
        return fullyFilteredLearners.slice(start, start + itemsPerPage);
    }, [fullyFilteredLearners, currentPage, itemsPerPage]);

    const paginatedAttendanceLogs = useMemo(() => {
        const totalPages = Math.max(1, Math.ceil(filteredAttendanceLogs.length / itemsPerPage));
        const safePage = Math.min(currentPage, totalPages);
        const start = (safePage - 1) * itemsPerPage;
        return filteredAttendanceLogs.slice(start, start + itemsPerPage);
    }, [filteredAttendanceLogs, currentPage, itemsPerPage]);

    const paginatedSurveyResponses = useMemo(() => {
        const totalPages = Math.max(1, Math.ceil(filteredSurveyResponses.length / itemsPerPage));
        const safePage = Math.min(currentPage, totalPages);
        const start = (safePage - 1) * itemsPerPage;
        return filteredSurveyResponses.slice(start, start + itemsPerPage);
    }, [filteredSurveyResponses, currentPage, itemsPerPage]);

    const cohortSurveyMetrics = useMemo(() => {
        const totalSubmissions = cohortSurveyResponses.length;
        const completionRate = activeCount > 0 ? Math.round((totalSubmissions / activeCount) * 100) : 0;
        let starRatingSum = 0;
        let starRatingCount = 0;

        cohortSurveyResponses.forEach(r => {
            Object.values(r.answers || {}).forEach((val: any) => {
                if (typeof val === 'number' && val <= 5) {
                    starRatingSum += val;
                    starRatingCount++;
                }
            });
        });
        const avgScore = starRatingCount > 0 ? (starRatingSum / starRatingCount).toFixed(1) : 'N/A';
        return { totalSubmissions, completionRate, avgScore };
    }, [cohortSurveyResponses, activeCount]);

    // ─── ACTION HANDLERS ───
    const handleBack = () => {
        if (isAdmin) {
            navigate('/admin?tab=cohorts');
        } else {
            navigate(`/${user?.role}?tab=cohorts`);
        }
    };

    const handleSelectAll = (e: React.ChangeEvent<HTMLInputElement>) => {
        setSelectedIds(prev => {
            const next = new Set(prev);
            const validPageLearners = paginatedLearners.filter((l: any) => !checkIsDropped(l.status));
            if (e.target.checked) validPageLearners.forEach((l: any) => next.add(l.id));
            else validPageLearners.forEach((l: any) => next.delete(l.id));
            return next;
        });
    };

    const handleSelectOne = (id: string) => {
        const next = new Set(selectedIds);
        next.has(id) ? next.delete(id) : next.add(id);
        setSelectedIds(next);
    };

    const handleConfirmPromote = async () => {
        if (!promotingLearners || promotingLearners.length === 0 || !promoteCohortId) return;
        setIsPromoting(true);
        try {
            const batch = writeBatch(db);
            const timestamp = new Date().toISOString();

            promotingLearners.forEach(learner => {
                const trueLearnerId = learner.learnerId || (learner.id?.includes('_') ? learner.id.substring(learner.id.indexOf('_') + 1) : learner.id);
                const learnerRef = doc(db, "learners", trueLearnerId);
                const newEnrollmentId = `${promoteCohortId}_${trueLearnerId}`;
                const enrollmentRef = doc(db, "enrollments", newEnrollmentId);

                batch.set(learnerRef, {
                    isBootcamp: false,
                    cohortId: promoteCohortId,
                    enrollmentId: newEnrollmentId,
                    authStatus: autoSendInvite ? "invite_pending" : "pending",
                    status: "active",
                    updatedAt: timestamp,
                    ...(autoSendInvite ? { inviteRequestedAt: timestamp } : {})
                }, { merge: true });

                batch.set(enrollmentRef, {
                    id: newEnrollmentId,
                    learnerId: trueLearnerId,
                    cohortId: promoteCohortId,
                    status: "active",
                    enrolledAt: timestamp,
                    updatedAt: timestamp,
                    assignedBy: user?.uid || "admin"
                }, { merge: true });

                const oldEnrollmentId = learner.enrollmentId || (learner.id?.includes('_') ? learner.id : null);
                if (oldEnrollmentId && oldEnrollmentId !== newEnrollmentId) {
                    batch.set(doc(db, "enrollments", oldEnrollmentId), {
                        status: "transferred",
                        transferredTo: promoteCohortId,
                        updatedAt: timestamp
                    }, { merge: true });
                }
            });

            await batch.commit();
            if (fetchLearners) fetchLearners(true);
            setPromotingLearners(null);
            setPromoteCohortId('');
            setSelectedIds(new Set());

            toast.success(
                autoSendInvite
                    ? `Promoted ${promotingLearners.length} learner(s) and triggered welcome emails!`
                    : `Promoted ${promotingLearners.length} learner(s) to active enrollment!`
            );
        } catch (error) {
            console.error("Promotion failed", error);
            toast.error("Failed to promote learners.");
        } finally {
            setIsPromoting(false);
        }
    };

    const grantExtraTimeToExam = async (subsToUpdate: any[], minutes: number, examTitle: string) => {
        if (subsToUpdate.length === 0) return;
        if (!window.confirm(`Add ${minutes} minutes to the clock for ${subsToUpdate.length} learner(s) taking ${examTitle}?`)) return;

        setIsGrantingTime(true);
        try {
            const batch = writeBatch(db);
            subsToUpdate.forEach(sub => {
                batch.update(doc(db, 'learner_submissions', sub.id), {
                    extraTimeGranted: increment(minutes),
                    lastStaffEditAt: new Date().toISOString()
                });
            });
            await batch.commit();
            toast.success(`Successfully granted +${minutes} minutes to ${examTitle}!`);
        } catch {
            toast.error("Failed to grant extra time.");
        } finally {
            setIsGrantingTime(false);
        }
    };

    const handleConfirmDrop = async (data: { date: string, reason: string, notes: string, evidenceUrl: string, resignationUrl: string }) => {
        if (!learnerToDrop) return;
        const humanId = learnerToDrop.learnerId || learnerToDrop.idNumber || learnerToDrop.id;

        try {
            const batch = writeBatch(db);
            const routingId = learnerToDrop.enrollmentId || learnerToDrop.id;
            const enrollRef = doc(db, 'enrollments', routingId);

            batch.set(enrollRef, {
                status: 'dropped',
                exitDate: data.date,
                exitReasonCategory: data.reason,
                exitNotes: data.notes,
                exitEvidenceUrl: data.evidenceUrl,
                resignationLetterUrl: data.resignationUrl,
                updatedAt: new Date().toISOString()
            }, { merge: true });

            if (!learnerToDrop.learnerId && learnerToDrop.idNumber) {
                const learnersQ = query(collection(db, 'learners'), where("idNumber", "==", learnerToDrop.idNumber));
                const snap = await getDocs(learnersQ);
                if (!snap.empty) {
                    batch.set(doc(db, 'learners', snap.docs[0].id), {
                        status: 'dropped',
                        updatedAt: new Date().toISOString()
                    }, { merge: true });
                }
            } else {
                batch.set(doc(db, 'learners', humanId), {
                    status: 'dropped',
                    updatedAt: new Date().toISOString()
                }, { merge: true });
            }

            await batch.commit();
            toast.success(`${learnerToDrop.fullName} has been officially withdrawn.`);
            if (fetchLearners) fetchLearners(true);
            setLearnerToDrop(null);
        } catch (err: any) {
            console.error("Error in handleConfirmDrop:", err);
            toast.error(err.message || 'Failed to complete withdrawal process.');
        }
    };

    const handleCopySurveyLink = (surveyId: string) => {
        const publicUrl = `${window.location.origin}/survey/${surveyId}`;
        navigator.clipboard.writeText(publicUrl);
        toast.success("Public survey link copied to clipboard!");
    };

    const handleDeleteCohortResponse = async (id: string) => {
        if (!window.confirm("Delete this survey response permanently?")) return;
        try {
            await deleteDoc(doc(db, 'survey_responses', id));
            toast.success("Response deleted successfully.");
        } catch {
            toast.error("Failed to delete response.");
        }
    };

    const exportCohortSurveyExcel = () => {
        if (cohortSurveyResponses.length === 0) return toast.warning("No survey responses available to export.");

        const rows = cohortSurveyResponses.map(r => {
            const template = surveyTemplates.find(s => s.id === r.surveyId);
            const questionMap = new Map<string, string>();
            template?.questions?.forEach((q: any) => questionMap.set(q.id, q.label));

            const flattenedAnswers: Record<string, any> = {};
            Object.entries(r.answers || {}).forEach(([qId, val]) => {
                const label = questionMap.get(qId) || qId;
                if (val && typeof val === 'object' && 'formattedAddress' in val) {
                    flattenedAnswers[`${label} - Address`] = val.formattedAddress || '';
                    flattenedAnswers[`${label} - City`] = (val as any).city || '';
                } else {
                    flattenedAnswers[label] = val;
                }
            });

            return {
                "Response ID": r.id,
                "Participant": r.learnerName || 'Anonymous',
                "Email": r.learnerEmail || 'N/A',
                "Survey Title": template?.title || r.surveyId,
                "Submitted At": new Date(r.submittedAt).toLocaleString('en-ZA'),
                ...flattenedAnswers
            };
        });

        const ws = XLSX.utils.json_to_sheet(rows);
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, "Cohort Feedback");
        XLSX.writeFile(wb, `Cohort_Feedback_${cohort.name.replace(/[^a-zA-Z0-9]/g, '_')}.xlsx`);
        toast.success("Cohort feedback exported!");
    };

    const openEditModal = (log: any) => {
        setEditingLog(log);
        setEditLogTitle(log.sessionTitle || '');
        setEditLogDesc(log.sessionDescription || '');
        setEditLogZoomLink(log.sessionZoomLink || '');
    };

    const handleSaveLogDetails = async () => {
        if (!editingLog) return;
        const wordCount = editLogDesc.trim().split(/\s+/).filter(w => w.length > 0).length;
        if (wordCount > 250) {
            toast.error(`Description is too long (${wordCount} words). Maximum is 250 words.`);
            return;
        }

        setIsSavingLog(true);
        try {
            const targetDocId = editingLog.parentLogId || editingLog.id;

            if (editingLog.parentLogId && editingLog.subIndex !== undefined) {
                const parentSnap = await getDoc(doc(db, 'attendance_logs', targetDocId));
                if (parentSnap.exists()) {
                    const parentData = parentSnap.data();
                    const sessions = parentData.sessions || [];
                    if (sessions[editingLog.subIndex]) {
                        sessions[editingLog.subIndex] = {
                            ...sessions[editingLog.subIndex],
                            sessionTitle: editLogTitle.trim(),
                            sessionDescription: editLogDesc.trim(),
                            sessionZoomLink: editLogZoomLink.trim()
                        };
                        await updateDoc(doc(db, 'attendance_logs', targetDocId), {
                            sessions,
                            lastEditedBy: user?.uid,
                            lastEditedAt: new Date().toISOString()
                        });
                    }
                }
            } else {
                await updateDoc(doc(db, 'attendance_logs', targetDocId), {
                    sessionTitle: editLogTitle.trim(),
                    sessionDescription: editLogDesc.trim(),
                    sessionZoomLink: editLogZoomLink.trim(),
                    lastEditedBy: user?.uid,
                    lastEditedAt: new Date().toISOString()
                });
            }

            toast.success("Session details updated successfully.");
            setEditingLog(null);
        } catch (err) {
            console.error("Save log error:", err);
            toast.error("Failed to update session details.");
        } finally {
            setIsSavingLog(false);
        }
    };

    const getStaffName = async (id: string) => {
        const cachedStaff = useStore.getState().staff;
        const match = cachedStaff.find(s => s.id === id);
        if (match) return match.fullName;
        try {
            const userSnap = await getDoc(doc(db, 'users', id));
            if (userSnap.exists()) return userSnap.data().fullName;
        } catch { }
        return 'Unassigned';
    };

    const [facName, setFacName] = useState('Loading...');
    const [assName, setAssName] = useState('Loading...');
    const [modName, setModName] = useState('Loading...');

    useEffect(() => {
        if (!cohort) return;
        getStaffName(cohort.facilitatorId).then(setFacName);
        getStaffName(cohort.assessorId).then(setAssName);
        getStaffName(cohort.moderatorId).then(setModName);
    }, [cohort]);

    if (!cohort) return null;

    if (!cohortAnalytics) return (
        <div className="cdp-layout">
            <Sidebar role={user?.role} currentNav="cohorts" setCurrentNav={nav => navigate(isAdmin ? `/admin?tab=${nav}` : `/${user?.role}`)} onLogout={() => navigate('/login')} />
            <main className="cdp-main" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <Loader message='Loading Deep Analytics..' />
            </main>
        </div>
    );

    const riskCount = cohortAnalytics.atRisk + cohortAnalytics.ghosting;
    const riskPct = cohortAnalytics.totalActivatedLearners > 0
        ? Math.min(100, Math.round((riskCount / cohortAnalytics.totalActivatedLearners) * 100))
        : 0;

    return (
        <div className="cdp-layout">
            <ToastContainer toasts={toast.toasts} onClose={toast.closeToast} />

            <ZoomAttendanceDropZone cohort={cohort} enrolledLearners={enrolledLearners} isOpen={showZoomUploadModal} onClose={() => setShowZoomUploadModal(false)} />

            {selectedSessionForAudience && (
                <SessionAudienceModal
                    cohort={cohort}
                    session={selectedSessionForAudience}
                    enrolledLearners={enrolledLearners}
                    isOpen={!!selectedSessionForAudience}
                    onClose={() => setSelectedSessionForAudience(null)}
                    onSuccess={() => { if (fetchLearners) fetchLearners(true); }}
                />
            )}

            {learnerToDrop && (
                <LearnerDropoutModal learner={learnerToDrop} onClose={() => setLearnerToDrop(null)} onConfirm={handleConfirmDrop} />
            )}

            {learnerToPlace && createPortal(
                <WorkplacePlacementModal
                    learner={learnerToPlace}
                    // @ts-ignore
                    cohort={cohort}
                    onClose={() => setLearnerToPlace(null)}
                />,
                document.body
            )}

            <StipendExportModal
                isOpen={isStipendModalOpen}
                onClose={() => setIsStipendModalOpen(false)}
                cohortId={cohort?.id || ''}
                cohortName={cohort?.name || 'Cohort'}
                learners={enrolledLearners}
                attendanceMode="bootcamp"
                initialMonth={calendarMonth.format('YYYY-MM')}
            />

            {/* EDIT SESSION MODAL */}
            {editingLog && createPortal(
                <div className="do-page do-modal-overlay" onClick={() => setEditingLog(null)}>
                    <div className="do-modal do-t-info" onClick={e => e.stopPropagation()} style={{ maxWidth: 500 }}>
                        <div className="do-modal__head">
                            <div className="do-card__icon"><Edit2 size={18} /></div>
                            <div className="do-modal__titles">
                                <h2>Edit Session Details</h2>
                                <p>
                                    {new Date(editingLog?.sessionDate?.split('T')[0] || '').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}
                                </p>
                            </div>
                            <button type="button" className="do-modal__close" onClick={() => setEditingLog(null)}>
                                <X size={16} />
                            </button>
                        </div>
                        <div className="do-modal__body">
                            <div className="do-modal__field">
                                <label>Session Title</label>
                                <input
                                    type="text"
                                    placeholder="e.g. Intro to MS Word"
                                    value={editLogTitle}
                                    onChange={e => setEditLogTitle(e.target.value)}
                                    maxLength={100}
                                    style={{ padding: '8px 10px', border: '1px solid var(--do-line)' }}
                                />
                            </div>
                            <div className="do-modal__field">
                                <label>Session / Recording Link (Optional)</label>
                                <input
                                    type="url"
                                    placeholder="https://zoom.us/rec/share/..."
                                    value={editLogZoomLink}
                                    onChange={e => setEditLogZoomLink(e.target.value)}
                                    style={{ padding: '8px 10px', border: '1px solid var(--do-line)' }}
                                />
                            </div>
                            <div className="do-modal__field">
                                <label style={{ display: 'flex', justifyContent: 'space-between' }}>
                                    <span>Session Description</span>
                                    <span style={{ color: editLogDesc.trim().split(/\s+/).filter(w => w.length > 0).length > 250 ? '#dc2626' : 'var(--do-muted)' }}>
                                        {editLogDesc.trim().split(/\s+/).filter(w => w.length > 0).length} / 250 words
                                    </span>
                                </label>
                                <textarea
                                    placeholder="e.g. Covered creating documents, basic formatting, and introduction to Mail Merge..."
                                    rows={5}
                                    value={editLogDesc}
                                    onChange={e => setEditLogDesc(e.target.value)}
                                />
                            </div>
                        </div>
                        <div className="do-modal__foot">
                            <button type="button" className="do-btn do-btn--outline" onClick={() => setEditingLog(null)} disabled={isSavingLog}>Cancel</button>
                            <button type="button" className="do-btn do-btn--accent" onClick={handleSaveLogDetails} disabled={isSavingLog}>
                                {isSavingLog ? <><Loader2 size={14} className="spin" /> Saving…</> : 'Save Details'}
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
                                <p>Transfer bootcamp learners into an official active class.</p>
                            </div>
                            <button type="button" className="do-modal__close" onClick={() => setPromotingLearners(null)} disabled={isPromoting}>
                                <X size={16} />
                            </button>
                        </div>
                        <div className="do-modal__body">
                            <div className="do-modal__subject" style={{ borderLeftColor: '#0284c7', background: '#f0f9ff' }}>
                                <span style={{ color: '#0369a1' }}>Historical Preservation</span>
                                <p style={{ margin: '4px 0 0', fontSize: '0.8rem', color: '#0369a1', lineHeight: 1.45 }}>
                                    These learners will be enrolled into the Active pipeline while keeping their Bootcamp roster and attendance permanently visible here. They will be marked as <strong>Pending Setup</strong> for login invitations.
                                </p>
                            </div>
                            <div className="do-modal__field">
                                <label>Assign to Class / Cohort <em>*</em></label>
                                <select
                                    value={promoteCohortId}
                                    onChange={e => setPromoteCohortId(e.target.value)}
                                    disabled={isPromoting}
                                >
                                    <option value="">-- Select Destination Cohort --</option>
                                    {activeCohorts.map(c => (
                                        <option key={c.id} value={c.id}>{c.name}</option>
                                    ))}
                                </select>
                            </div>
                            <label
                                className="do-modal__subject"
                                style={{
                                    cursor: isPromoting ? 'not-allowed' : 'pointer',
                                    borderLeftColor: autoSendInvite ? 'var(--do-accent-deep)' : 'var(--do-line)',
                                    background: autoSendInvite ? 'var(--do-accent-bg)' : 'var(--do-canvas)'
                                }}
                            >
                                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
                                    <input
                                        type="checkbox"
                                        checked={autoSendInvite}
                                        onChange={(e) => setAutoSendInvite(e.target.checked)}
                                        style={{ marginTop: 3 }}
                                        disabled={isPromoting}
                                    />
                                    <div>
                                        <strong>Automatically send registration emails</strong>
                                        <p style={{ margin: '3px 0 0', fontSize: '0.76rem', color: 'var(--do-muted)' }}>
                                            Learners immediately receive an invitation link to set their password.
                                        </p>
                                    </div>
                                </div>
                            </label>
                        </div>
                        <div className="do-modal__foot">
                            <button type="button" className="do-btn do-btn--outline" onClick={() => setPromotingLearners(null)} disabled={isPromoting}>Cancel</button>
                            <button type="button" className="do-btn do-btn--accent" onClick={handleConfirmPromote} disabled={isPromoting || !promoteCohortId}>
                                {isPromoting ? <><Loader2 className="spin" size={14} /> Promoting…</> : <><UserCheck size={14} /> Confirm Promotion</>}
                            </button>
                        </div>
                    </div>
                </div>,
                document.body
            )}

            {/* VIEW SURVEY RESPONSE MODAL */}
            {viewingSurveyResponse && createPortal(
                <div className="do-page do-modal-overlay" onClick={() => setViewingSurveyResponse(null)}>
                    <div className="do-modal do-t-info" onClick={e => e.stopPropagation()} style={{ maxWidth: 600 }}>
                        <div className="do-modal__head">
                            <div className="do-card__icon"><HelpCircle size={18} /></div>
                            <div className="do-modal__titles">
                                <h2>Participant Feedback</h2>
                                <p>{viewingSurveyResponse.template?.title || viewingSurveyResponse.response.surveyId}</p>
                            </div>
                            <button type="button" className="do-modal__close" onClick={() => setViewingSurveyResponse(null)}>
                                <X size={16} />
                            </button>
                        </div>

                        <div className="do-modal__body" style={{ maxHeight: '72vh', overflowY: 'auto' }}>
                            <div className="do-modal__subject">
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                    <span>Respondent</span>
                                    {viewingSurveyResponse.response.isVerifiedRespondent
                                        ? <span className="do-status do-t-ok"><CheckCircle2 size={11} /> Verified Contact</span>
                                        : <span className="do-status do-t-neutral">Unverified</span>}
                                </div>
                                <strong>{viewingSurveyResponse.response.learnerName || 'Anonymous'}</strong>
                                <span style={{ textTransform: 'none', letterSpacing: 0, fontFamily: 'var(--font-body)', fontSize: '0.78rem' }}>
                                    Submitted {new Date(viewingSurveyResponse.response.submittedAt).toLocaleString('en-ZA')}
                                    {viewingSurveyResponse.response.learnerEmail ? ` · ${viewingSurveyResponse.response.learnerEmail}` : ''}
                                </span>
                            </div>

                            {viewingSurveyResponse.template?.questions?.map((q: any, idx: number) => {
                                const answer = viewingSurveyResponse.response.answers?.[q.id];

                                return (
                                    <div key={q.id} className="do-modal__subject">
                                        <span style={{ textTransform: 'none', letterSpacing: 0, fontFamily: 'var(--font-body)', fontSize: '0.82rem', color: 'var(--do-ink)' }}>
                                            {idx + 1}. {q.label}
                                        </span>

                                        <div style={{ fontSize: '0.86rem', color: 'var(--do-ink)', marginTop: 4 }}>
                                            {answer === undefined || answer === '' ? (
                                                <span style={{ color: 'var(--do-muted)', fontStyle: 'italic' }}>Skipped / No Answer</span>
                                            ) : q.type === 'rating' ? (
                                                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                                    <Star size={15} color="#f59e0b" fill="#f59e0b" />
                                                    <strong>{answer}</strong> / {q.maxStars || 5}
                                                </div>
                                            ) : q.type === 'address' ? (
                                                <div>
                                                    <div style={{ fontWeight: 700, display: 'flex', alignItems: 'center', gap: 4 }}>
                                                        <MapPin size={12} /> {answer.formattedAddress}
                                                    </div>
                                                    {answer.localMunicipality && <div style={{ color: 'var(--do-muted)', fontSize: '0.78rem' }}>Municipality: {answer.localMunicipality}</div>}
                                                    {answer.districtOrMetro && <div style={{ color: 'var(--do-muted)', fontSize: '0.78rem' }}>District: {answer.districtOrMetro}</div>}
                                                    {answer.province && <div style={{ color: 'var(--do-muted)', fontSize: '0.78rem' }}>Province: {answer.province}</div>}
                                                </div>
                                            ) : (
                                                <span style={{ whiteSpace: 'pre-wrap' }}>{String(answer)}</span>
                                            )}
                                        </div>
                                    </div>
                                );
                            })}
                        </div>

                        <div className="do-modal__foot">
                            <button type="button" className="do-btn do-btn--outline" onClick={() => setViewingSurveyResponse(null)}>Close View</button>
                        </div>
                    </div>
                </div>,
                document.body
            )}

            {/* FULLSCREEN MAP WITH ADVANCED FILTER SIDEBAR */}
            {isMapFullscreen && createPortal(
                <div
                    className="do-page"
                    style={{
                        position: 'fixed',
                        inset: 0,
                        zIndex: 999999,
                        padding: 0,
                        margin: 0,
                        width: '100vw',
                        height: '100vh',
                        backgroundColor: 'var(--do-surface)',
                        display: 'flex',
                        flexDirection: 'row',
                        overflow: 'hidden'
                    }}
                >
                    <AdvancedMapFilters
                        filters={mapFilters}
                        setFilters={setMapFilters}
                        activeFemaleCount={cohortAnalytics.activeFemaleCount}
                        activeMaleCount={cohortAnalytics.activeMaleCount}
                        totalActive={cohortAnalytics.totalActivatedLearners}
                        availableSurveys={cohortTargetedSurveys}
                        cohortSurveyResponses={cohortSurveyResponses}
                        filteredCount={fullyFilteredLearners.length}
                        locationCount={activeLocationsCount}
                        geoTree={geoTree}
                        selectedLocation={selectedMapLocation}
                        onSelectLocation={handleMapLocationSelect}
                        onClose={() => setIsMapFullscreen(false)}
                    />
                    <div style={{ flex: 1, minWidth: 0, height: '100%', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                        <CohortGeoMap
                            learners={fullyFilteredLearners}
                            allLearners={advancedFilteredLearners}
                            selectedLocation={selectedMapLocation}
                            onSelectLocation={handleMapLocationSelect}
                            isFullscreen={true}
                            onToggleFullscreen={() => setIsMapFullscreen(false)}
                            visibleGeoLevels={mapFilters.geoLevels}
                            onExport={() => setShowExportAnalyticsModal(true)}
                        />
                    </div>
                </div>,
                document.body
            )}

            {/* EXPORT ANALYTICS MODAL */}
            <ExportAnalyticsModal
                isOpen={showExportAnalyticsModal}
                onClose={() => setShowExportAnalyticsModal(false)}
                allLearners={enrolledLearners}
                filteredLearners={fullyFilteredLearners}
                cohortAnalytics={cohortAnalytics}
                cohortName={cohort.name}
                surveyTemplates={cohortTargetedSurveys}
                cohortSurveyResponses={cohortSurveyResponses}
            />

            <Sidebar role={user?.role} currentNav="cohorts" setCurrentNav={nav => navigate(isAdmin ? `/admin?tab=${nav}` : `/${user?.role}`)} onLogout={() => navigate('/login')} />

            <main className="cdp-main" style={{ background: 'var(--do-canvas)' }}>
                <div className="do-page do-reg-page" style={{ padding: '1.5rem 2rem 3rem' }}>

                    {/* ── LAYER 1 · HERO ── */}
                    <header className="do-hero">
                        <div className="do-hero__left">
                            <div className="do-hero__icon"><Zap size={28} /></div>
                            <div>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 4 }}>
                                    <button type="button" onClick={handleBack} className="do-hero__back">
                                        <ChevronLeft size={13} /> {isAdmin ? 'Back to Dashboard' : 'Back'}
                                    </button>
                                    <span className="do-hero__eyebrow" style={{ margin: 0 }}>Bootcamp Analytics &amp; Funnel</span>
                                </div>
                                <h1 className="do-hero__title">{cohort.name}</h1>
                                <p className="do-hero__sub">
                                    {cohort.startDate} — {cohort.endDate} · {cohortAnalytics.totalCohortHours.toLocaleString()} total training hours logged ({cohortAnalytics.avgHoursPerLearner} hrs / learner).
                                </p>
                            </div>
                        </div>

                        <div className="do-hero__right">
                            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                                <button type="button" className="do-btn do-btn--accent" onClick={() => setShowExportAnalyticsModal(true)}>
                                    <DownloadCloud size={13} /> Export Analytics
                                </button>
                                <NotificationBell />
                            </div>
                            <span className="do-pill is-ok">
                                <CheckCircle2 size={12} /> Bootcamp Active ({activeCount} Learners)
                            </span>
                        </div>
                    </header>

                    {/* ── TOGGLE PERFORMANCE INSIGHTS ── */}
                    <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '-1rem', marginBottom: showKPIs ? '0.75rem' : '1.25rem', position: 'relative', zIndex: 4 }}>
                        <button
                            type="button"
                            className="do-btn do-btn--outline do-btn--xs"
                            onClick={() => setShowKPIs(!showKPIs)}
                        >
                            {showKPIs ? <><ChevronUp size={13} /> Hide Analytics &amp; Map</> : <><ChevronDown size={13} /> Show Analytics &amp; Map</>}
                        </button>
                    </div>

                    {/* ── LAYER 2 · KPI CARDS + GEO & COMPLIANCE MATRIX ── */}
                    {showKPIs && cohortAnalytics && (
                        <>
                            <section className="do-actions" style={{ marginTop: 0 }} aria-label="Bootcamp Funnel Metrics">
                                <BootcampStatCard
                                    index={0}
                                    tone="ok"
                                    icon={<Users size={18} />}
                                    label="Global Retention"
                                    status={`${cohortAnalytics.globalRetention}% retained`}
                                    value={cohortAnalytics.systemActiveCount}
                                    pct={cohortAnalytics.globalRetention}
                                    ofText={`of ${cohortAnalytics.totalCount} total`}
                                    hint={`${cohortAnalytics.droppedCount} withdrawn · ${cohortAnalytics.activeFemalePct}% F / ${cohortAnalytics.activeMalePct}% M`}
                                    onClick={() => updateUrlParams({ status: statusFilter === 'active' ? 'all' : 'active', view: 'learners' })}
                                />
                                <BootcampStatCard
                                    index={1}
                                    tone="info"
                                    icon={<Activity size={18} />}
                                    label="Pipeline Activation"
                                    status={`${cohortAnalytics.activationRate}% started`}
                                    value={cohortAnalytics.totalActivatedLearners}
                                    pct={cohortAnalytics.activationRate}
                                    ofText={`of ${cohortAnalytics.totalCount} learners`}
                                    hint={`${Math.max(0, cohortAnalytics.totalCount - cohortAnalytics.totalActivatedLearners)} never attended`}
                                    onClick={() => updateUrlParams({ activation: activationFilter === 'activated' ? 'all' : 'activated', view: 'learners' })}
                                />
                                <BootcampStatCard
                                    index={2}
                                    tone={cohortAnalytics.avgAttendance >= 80 ? 'ok' : cohortAnalytics.avgAttendance >= 50 ? 'warn' : 'crit'}
                                    icon={<BarChart2 size={18} />}
                                    label="Active Attendance"
                                    status={`${cohortAnalytics.highPerformers} high (≥80%)`}
                                    value={`${cohortAnalytics.avgAttendance}%`}
                                    pct={cohortAnalytics.avgAttendance}
                                    ofText="cohort average"
                                    hint={`${riskCount} at-risk / ghosting (${riskPct}% of active)`}
                                />
                            </section>

                            <div className="do-geo" style={{ marginBottom: '1.25rem' }}>
                                <div className="do-panel do-panel--map">
                                    {!isMapFullscreen && (
                                        <CohortGeoMap
                                            learners={fullyFilteredLearners}
                                            allLearners={advancedFilteredLearners}
                                            selectedLocation={selectedMapLocation}
                                            onSelectLocation={handleMapLocationSelect}
                                            isFullscreen={false}
                                            onToggleFullscreen={() => setIsMapFullscreen(true)}
                                            visibleGeoLevels={mapFilters.geoLevels}
                                        />
                                    )}
                                </div>

                                <div className="do-panel" style={{ height: 440, overflow: 'hidden' }}>
                                    <div className="do-panel__head" style={{ cursor: 'pointer' }} onClick={() => setIsMatrixExpanded(!isMatrixExpanded)}>
                                        <h3><BarChart2 size={16} /> Compliance Matrix</h3>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                            <span className="do-chip">Click band to filter</span>
                                            {isMatrixExpanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                                        </div>
                                    </div>

                                    {isMatrixExpanded && (
                                        <div className="do-panel__body" style={{ overflowY: 'auto', flex: 1, display: 'flex', flexDirection: 'column', gap: 8 }}>
                                            {cohortAnalytics.bandResults.filter((b: any) => b.total > 0).map((band: any) => {
                                                const totalPct = cohortAnalytics.baseLength > 0 ? Math.round((band.total / cohortAnalytics.baseLength) * 100) : 0;
                                                const malePct = band.total > 0 ? Math.round((band.male / band.total) * 100) : 0;
                                                const femalePct = band.total > 0 ? Math.round((band.female / band.total) * 100) : 0;
                                                const isActive = attendanceFilter === band.id;

                                                return (
                                                    <div
                                                        key={band.id}
                                                        onClick={() => updateUrlParams({ attendance: isActive ? 'all' : band.id, view: 'learners' })}
                                                        style={{
                                                            display: 'grid',
                                                            gap: 6,
                                                            padding: '9px 12px',
                                                            cursor: 'pointer',
                                                            background: isActive ? `${band.color}15` : 'var(--do-canvas)',
                                                            border: '1px solid',
                                                            borderLeft: `4px solid ${band.color}`,
                                                            borderColor: isActive ? `${band.color}60` : 'var(--do-line)'
                                                        }}
                                                    >
                                                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                                            <span style={{ fontSize: '0.78rem', fontWeight: 700, color: isActive ? band.color : 'var(--do-ink)' }}>{band.label}</span>
                                                            <span style={{ fontFamily: 'var(--font-heading)', fontSize: '0.74rem', fontWeight: 700, color: 'var(--do-muted)' }}>{band.total} ({totalPct}%)</span>
                                                        </div>
                                                        <div style={{ width: '100%', background: 'var(--do-track)', height: 5 }}>
                                                            <div style={{ width: `${totalPct}%`, background: band.color, height: '100%' }} />
                                                        </div>
                                                        <div style={{ display: 'flex', gap: 14, fontSize: '0.7rem', color: 'var(--do-muted)' }}>
                                                            <span style={{ color: '#0284c7' }}>M: <strong>{band.male}</strong> ({malePct}%)</span>
                                                            <span style={{ color: '#ec4899' }}>F: <strong>{band.female}</strong> ({femalePct}%)</span>
                                                        </div>
                                                    </div>
                                                );
                                            })}
                                            {cohortAnalytics.bandResults.filter((b: any) => b.total > 0).length === 0 && (
                                                <div className="do-empty">No learners match the current search or status filter.</div>
                                            )}
                                        </div>
                                    )}
                                </div>
                            </div>
                        </>
                    )}

                    {/* ── DELIVERY TEAM & TIMELINE STRIP ── */}
                    <div className="do-strip" style={{ marginBottom: '1.25rem' }}>
                        <div className="do-cell do-t-info">
                            <span className="do-cell__icon"><Calendar size={18} /></span>
                            <span className="do-cell__body">
                                <span className="do-cell__label">Duration</span>
                                <span className="do-cell__figure"><span className="do-cell__value" style={{ fontSize: '0.95rem' }}>{cohort.startDate}</span></span>
                                <span className="do-cell__hint">Ends {cohort.endDate}</span>
                            </span>
                        </div>
                        <div className="do-cell do-t-ok">
                            <span className="do-cell__icon"><Users size={18} /></span>
                            <span className="do-cell__body">
                                <span className="do-cell__label">Facilitator</span>
                                <span className="do-cell__figure"><span className="do-cell__value" style={{ fontSize: '0.95rem' }}>{facName}</span></span>
                                <span className="do-cell__hint">Primary Delivery</span>
                            </span>
                        </div>
                        <div className="do-cell do-t-warn">
                            <span className="do-cell__icon"><Award size={18} /></span>
                            <span className="do-cell__body">
                                <span className="do-cell__label">Assessor</span>
                                <span className="do-cell__figure"><span className="do-cell__value" style={{ fontSize: '0.95rem' }}>{assName}</span></span>
                                <span className="do-cell__hint">Grading &amp; Evaluation</span>
                            </span>
                        </div>
                        <div className="do-cell do-t-violet">
                            <span className="do-cell__icon"><ShieldCheck size={18} /></span>
                            <span className="do-cell__body">
                                <span className="do-cell__label">Moderator</span>
                                <span className="do-cell__figure"><span className="do-cell__value" style={{ fontSize: '0.95rem' }}>{modName}</span></span>
                                <span className="do-cell__hint">Quality Assurance</span>
                            </span>
                        </div>
                    </div>

                    {/* ── ASSESSMENT OPERATIONS COMMAND DOCK ── */}
                    {assessmentStatsMap.length > 0 && (() => {
                        const liveExams = assessmentStatsMap.filter(a => a.writing.length > 0);
                        const pendingExams = assessmentStatsMap.filter(a => a.pending.length > 0);
                        const displayedExams = filteredAssessments.filter(a =>
                            !assessmentSearch.trim() ||
                            a.title.toLowerCase().includes(assessmentSearch.toLowerCase().trim())
                        );

                        return (
                            <div
                                className={`do-acc-panel ${totalWriting > 0 ? 'do-t-crit' : 'do-t-warn'}`}
                                style={{ marginBottom: '1.25rem' }}
                            >
                                <button
                                    type="button"
                                    className="do-acc-trigger"
                                    aria-expanded={isAssessmentsExpanded}
                                    onClick={() => setIsAssessmentsExpanded(!isAssessmentsExpanded)}
                                >
                                    <div className="do-acc-trigger__left">
                                        <span className="do-card__icon"><BookOpen size={17} /></span>
                                        <div>
                                            <h3 className="do-acc-trigger__title">Assessment Operations Center</h3>
                                            <span className="do-acc-trigger__sub">
                                                Real-time exam invigilation, clock extensions &amp; marking queue
                                            </span>
                                        </div>
                                    </div>

                                    <div className="do-acc-trigger__right">
                                        <span className="do-chip">{assessmentStatsMap.length} Active</span>
                                        <span className="do-acc-cue">
                                            {isAssessmentsExpanded ? <>Close Panel <ChevronUp size={13} /></> : <>Open Command Queue <ChevronDown size={13} /></>}
                                        </span>
                                    </div>
                                </button>

                                <div className="do-ops-grid">
                                    <button
                                        type="button"
                                        className={`do-ops-tile ${totalWriting > 0 ? 'do-t-crit' : 'do-t-neutral'}`}
                                        onClick={() => { setAssessmentFilter('writing'); setIsAssessmentsExpanded(true); }}
                                    >
                                        <div className="do-ops-tile__top">
                                            <span className="do-ops-tile__label">
                                                {totalWriting > 0 && <i className="do-dot" style={{ background: '#dc2626' }} />}
                                                Live Invigilation
                                            </span>
                                            <span className={`do-status ${totalWriting > 0 ? 'do-t-crit' : 'do-t-neutral'}`}>
                                                {liveExams.length} Session{liveExams.length !== 1 ? 's' : ''}
                                            </span>
                                        </div>
                                        <div className="do-ops-tile__main">
                                            <span className="do-ops-tile__num">{totalWriting} Writing</span>
                                            <span className="do-ops-tile__cta">Extend Clocks →</span>
                                        </div>
                                        <span className="do-ops-tile__sub">
                                            {liveExams.length > 0
                                                ? `${liveExams[0].title}${liveExams.length > 1 ? ` +${liveExams.length - 1} more` : ''}`
                                                : 'No learners currently writing'}
                                        </span>
                                    </button>

                                    <button
                                        type="button"
                                        className={`do-ops-tile ${totalPending > 0 ? 'do-t-warn' : 'do-t-ok'}`}
                                        onClick={() => { setAssessmentFilter('pending'); setIsAssessmentsExpanded(true); }}
                                    >
                                        <div className="do-ops-tile__top">
                                            <span className="do-ops-tile__label"><Clock size={12} /> Grading Queue</span>
                                            <span className={`do-status ${totalPending > 0 ? 'do-t-warn' : 'do-t-ok'}`}>
                                                {pendingExams.length} Module{pendingExams.length !== 1 ? 's' : ''}
                                            </span>
                                        </div>
                                        <div className="do-ops-tile__main">
                                            <span className="do-ops-tile__num">{totalPending} Pending</span>
                                            <span className="do-ops-tile__cta">Review &amp; Grade →</span>
                                        </div>
                                        <span className="do-ops-tile__sub">
                                            {pendingExams.length > 0
                                                ? `${pendingExams[0].title}${pendingExams.length > 1 ? ` +${pendingExams.length - 1} more` : ''}`
                                                : 'All submissions graded'}
                                        </span>
                                    </button>

                                    <button
                                        type="button"
                                        className="do-ops-tile do-t-info"
                                        onClick={() => { setAssessmentFilter('all'); setIsAssessmentsExpanded(!isAssessmentsExpanded); }}
                                    >
                                        <div className="do-ops-tile__top">
                                            <span className="do-ops-tile__label"><BarChart2 size={12} /> Full Assessment Roster</span>
                                            <span className="do-status do-t-info">Active</span>
                                        </div>
                                        <div className="do-ops-tile__main">
                                            <span className="do-ops-tile__num">{assessmentStatsMap.length} Modules</span>
                                            <span className="do-ops-tile__cta">{isAssessmentsExpanded ? 'Collapse ↑' : 'Inspect All ↓'}</span>
                                        </div>
                                        <span className="do-ops-tile__sub">Click any tile above to jump directly to filtered queue</span>
                                    </button>
                                </div>

                                {isAssessmentsExpanded && (
                                    <div className="do-panel__body">
                                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: '1rem' }}>
                                            <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                                                <button type="button" onClick={() => setAssessmentFilter('all')} className={`do-btn do-btn--xs ${assessmentFilter === 'all' ? 'do-btn--ink' : 'do-btn--outline'}`}>
                                                    All ({assessmentStatsMap.length})
                                                </button>
                                                <button type="button" onClick={() => setAssessmentFilter('writing')} className={`do-btn do-btn--xs ${assessmentFilter === 'writing' ? 'do-btn--crit' : 'do-btn--outline'}`}>
                                                    Live Writing ({liveExams.length})
                                                </button>
                                                <button type="button" onClick={() => setAssessmentFilter('pending')} className={`do-btn do-btn--xs ${assessmentFilter === 'pending' ? 'do-btn--warn' : 'do-btn--outline'}`}>
                                                    Awaiting Marking ({pendingExams.length})
                                                </button>
                                            </div>

                                            <div className="do-field" style={{ minWidth: 220, height: 30 }}>
                                                <Search size={12} />
                                                <input
                                                    type="text"
                                                    placeholder="Filter assessment title…"
                                                    value={assessmentSearch}
                                                    onChange={e => setAssessmentSearch(e.target.value)}
                                                />
                                                {assessmentSearch && (
                                                    <button type="button" onClick={() => setAssessmentSearch('')} style={{ background: 'none', border: 'none', cursor: 'pointer', display: 'flex', padding: 0 }}>
                                                        <X size={12} />
                                                    </button>
                                                )}
                                            </div>
                                        </div>

                                        {displayedExams.length === 0 ? (
                                            <div className="do-empty">No assessments match this filter.</div>
                                        ) : (
                                            <div className="do-ops-list">
                                                {displayedExams.map(exam => {
                                                    const isExpanded = expandedAssessments.has(exam.assessmentId);
                                                    const isLive = exam.writing.length > 0;
                                                    const hasPending = exam.pending.length > 0;

                                                    return (
                                                        <div key={exam.assessmentId} className={`do-acc-panel ${isLive ? 'do-t-crit' : hasPending ? 'do-t-warn' : 'do-t-info'}`}>
                                                            <button
                                                                type="button"
                                                                className="do-acc-trigger"
                                                                aria-expanded={isExpanded}
                                                                onClick={() => toggleAssessmentAccordion(exam.assessmentId)}
                                                            >
                                                                <div className="do-acc-trigger__left">
                                                                    <BookOpen size={15} color="var(--do-ink)" />
                                                                    <h3 className="do-acc-trigger__title">{exam.title}</h3>
                                                                </div>

                                                                <div className="do-acc-trigger__right">
                                                                    {isLive && <span className="do-status do-t-crit"><i className="do-dot" /> {exam.writing.length} Writing</span>}
                                                                    {hasPending && <span className="do-status do-t-warn"><Clock size={10} /> {exam.pending.length} Awaiting Marking</span>}
                                                                    {exam.graded.length > 0 && <span className="do-status do-t-ok"><CheckCircle2 size={10} /> {exam.graded.length} Graded</span>}
                                                                    <span className="do-acc-cue">
                                                                        {isExpanded ? <>Hide <ChevronUp size={12} /></> : <>Manage <ChevronDown size={12} /></>}
                                                                    </span>
                                                                </div>
                                                            </button>

                                                            {isExpanded && (
                                                                <div className="do-panel__body" style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
                                                                    {isLive && (
                                                                        <div className="do-modal__subject" style={{ borderLeftColor: '#dc2626', background: '#fef2f2', flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
                                                                            <div>
                                                                                <span style={{ color: '#b91c1c' }}>Currently Live ({exam.writing.length})</span>
                                                                                <strong style={{ fontSize: '0.85rem', color: '#7f1d1d' }}>{exam.learnerNamesWriting.join(', ')}</strong>
                                                                            </div>
                                                                            <div style={{ display: 'flex', gap: 8 }}>
                                                                                <button type="button" className="do-btn do-btn--outline do-btn--xs" onClick={() => grantExtraTimeToExam(exam.writing, 15, exam.title)} disabled={isGrantingTime}>
                                                                                    {isGrantingTime ? <Loader2 size={12} className="spin" /> : <Timer size={12} />} +15 Mins
                                                                                </button>
                                                                                <button type="button" className="do-btn do-btn--crit do-btn--xs" onClick={() => grantExtraTimeToExam(exam.writing, 30, exam.title)} disabled={isGrantingTime}>
                                                                                    {isGrantingTime ? <Loader2 size={12} className="spin" /> : <Timer size={12} />} +30 Mins
                                                                                </button>
                                                                            </div>
                                                                        </div>
                                                                    )}

                                                                    {hasPending && (
                                                                        <div className="do-modal__subject" style={{ borderLeftColor: '#f59e0b', background: '#fffbeb', flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
                                                                            <div>
                                                                                <span style={{ color: '#b45309' }}>Action Required</span>
                                                                                <strong style={{ fontSize: '0.85rem', color: '#78350f' }}>
                                                                                    {exam.pending.length} submission{exam.pending.length !== 1 ? 's' : ''} awaiting grading.
                                                                                </strong>
                                                                            </div>
                                                                            <button type="button" className="do-btn do-btn--warn do-btn--xs" onClick={() => navigate(isAdmin ? '/admin?tab=submissions' : `/${user?.role}?tab=submissions`)}>
                                                                                <PenTool size={12} /> Go to Grading Queue
                                                                            </button>
                                                                        </div>
                                                                    )}
                                                                </div>
                                                            )}
                                                        </div>
                                                    );
                                                })}
                                            </div>
                                        )}
                                    </div>
                                )}
                            </div>
                        );
                    })()}

                    {/* ── LAYER 3 · STICKY CONTROL DOCK (Tabs + Filter Toolbar + Bulk Promotion Bar) ── */}
                    <div ref={dockRef} className="do-sticky-dock">
                        <div className="do-att-tabs" role="tablist">
                            <button type="button" className={`do-att-tab ${activeTab === 'learners' ? 'is-active' : ''}`} onClick={() => setActiveTab('learners')}>
                                <Users size={14} /> Roster <span className="do-chip">{fullyFilteredLearners.length}</span>
                            </button>
                            <button type="button" className={`do-att-tab ${activeTab === 'calendar' ? 'is-active' : ''}`} onClick={() => setActiveTab('calendar')}>
                                <Calendar size={14} /> Calendar
                            </button>
                            <button type="button" className={`do-att-tab ${activeTab === 'attendance' ? 'is-active' : ''}`} onClick={() => setActiveTab('attendance')}>
                                <UserCheck size={14} /> Attendance
                            </button>
                            <button type="button" className={`do-att-tab ${activeTab === 'surveys' ? 'is-active' : ''}`} onClick={() => setActiveTab('surveys')}>
                                <ClipboardList size={14} /> Surveys <span className="do-chip">{cohortSurveyResponses.length}</span>
                            </button>
                            <button type="button" className={`do-att-tab ${activeTab === 'community' ? 'is-active' : ''}`} onClick={() => setActiveTab('community')}>
                                <MessagesSquare size={14} /> Cohort Community
                                {unreadCommunityCount > 0 && (
                                    <span className="do-att-badge">{unreadCommunityCount > 99 ? '99+' : unreadCommunityCount}</span>
                                )}
                            </button>
                        </div>

                        {activeTab === 'learners' && (
                            <>
                                <div className="do-toolbar">
                                    <div className="do-toolbar__left" style={{ flex: 1 }}>
                                        <div className="do-field" style={{ flex: '1 1 200px', maxWidth: 280 }}>
                                            <Search size={14} />
                                            <input
                                                type="text"
                                                placeholder="Search name, ID or email…"
                                                value={localSearchTerm}
                                                onChange={(e) => setLocalSearchTerm(e.target.value)}
                                                style={{ width: '100%' }}
                                            />
                                            {localSearchTerm && (
                                                <button type="button" onClick={() => { setLocalSearchTerm(''); updateUrlParams({ search: null }); }} style={{ background: 'none', border: 'none', cursor: 'pointer', display: 'flex', padding: 0 }}>
                                                    <X size={13} color="var(--do-muted)" />
                                                </button>
                                            )}
                                        </div>

                                        <div className="do-field">
                                            <Filter size={13} />
                                            <select value={statusFilter} onChange={(e) => updateUrlParams({ status: e.target.value })}>
                                                <option value="all">All Statuses</option>
                                                <option value="active">Active Only</option>
                                                <option value="dropped">Withdrawn Only</option>
                                            </select>
                                        </div>

                                        <div className="do-field">
                                            <MapPin size={13} />
                                            <select value={locationFilter} onChange={(e) => updateUrlParams({ location: e.target.value })}>
                                                <option value="all">All Locations</option>
                                                {dynamicLocations.provinces.length > 0 && (
                                                    <optgroup label="Provinces">
                                                        {dynamicLocations.provinces.map(loc => <option key={loc} value={loc}>{loc}</option>)}
                                                    </optgroup>
                                                )}
                                                {dynamicLocations.districts.length > 0 && (
                                                    <optgroup label="Districts & Metros">
                                                        {dynamicLocations.districts.map(loc => <option key={loc} value={loc}>{loc}</option>)}
                                                    </optgroup>
                                                )}
                                                {dynamicLocations.municipalities.length > 0 && (
                                                    <optgroup label="Local Municipalities">
                                                        {dynamicLocations.municipalities.map(loc => <option key={loc} value={loc}>{loc}</option>)}
                                                    </optgroup>
                                                )}
                                                {dynamicLocations.cities.length > 0 && (
                                                    <optgroup label="Cities & Towns">
                                                        {dynamicLocations.cities.map(loc => <option key={loc} value={loc}>{loc}</option>)}
                                                    </optgroup>
                                                )}
                                                {dynamicLocations.hasUnspecified && <option value="Not specified">Not specified</option>}
                                            </select>
                                        </div>

                                        <div className="do-field">
                                            <Activity size={13} />
                                            <select value={activationFilter} onChange={(e) => updateUrlParams({ activation: e.target.value })}>
                                                <option value="all">All Activation</option>
                                                <option value="activated">Started Program</option>
                                                <option value="never">Never Attended</option>
                                            </select>
                                        </div>

                                        <div className="do-field">
                                            <UserCheck size={13} />
                                            <select value={attendanceFilter} onChange={(e) => updateUrlParams({ attendance: e.target.value })}>
                                                <option value="all">All Attendance</option>
                                                {attendanceBands.map(b => <option key={b.id} value={b.id}>{b.label}</option>)}
                                                <option value="custom">Custom Range…</option>
                                            </select>
                                            {attendanceFilter === 'custom' && (
                                                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, marginLeft: 4 }}>
                                                    <input type="number" min="0" max="100" placeholder="Min" value={customMinPct} onChange={e => updateUrlParams({ minPct: e.target.value })} style={{ width: 52 }} />
                                                    <span>-</span>
                                                    <input type="number" min="0" max="100" placeholder="Max" value={customMaxPct} onChange={e => updateUrlParams({ maxPct: e.target.value })} style={{ width: 52 }} />
                                                </div>
                                            )}
                                        </div>

                                        <div className="do-field">
                                            <Mail size={13} />
                                            <select value={exitEmailFilter} onChange={(e) => updateUrlParams({ exitEmail: e.target.value })}>
                                                <option value="all">All Exit Emails</option>
                                                <option value="sent">Email Sent</option>
                                                <option value="failed">Delivery Failed</option>
                                                <option value="unsent">Not Sent Yet</option>
                                                <option value="no_email">No Email</option>
                                            </select>
                                        </div>
                                    </div>

                                    <div className="do-toolbar__right">
                                        <span className="do-chip">{fullyFilteredLearners.length} Learners</span>
                                    </div>
                                </div>

                                {selectedIds.size > 0 && (
                                    <div className="do-bulk-dock">
                                        <span style={{ fontFamily: 'var(--font-heading)', fontSize: '0.78rem', fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase' }}>
                                            {selectedIds.size} Applicant{selectedIds.size !== 1 ? 's' : ''} Selected
                                        </span>
                                        <button
                                            type="button"
                                            className="do-btn do-btn--accent"
                                            onClick={() => {
                                                const selected = fullyFilteredLearners.filter((l: any) => selectedIds.has(l.id));
                                                setPromotingLearners(selected);
                                            }}
                                        >
                                            <UserCheck size={14} /> Promote to Active Enrollment
                                        </button>
                                    </div>
                                )}
                            </>
                        )}
                    </div>

                    {/* ─── TAB 1: LEARNER ROSTER (7 Scannable Columns + 2x2 Action Grid + Internal Scroll) ─── */}
                    {activeTab === 'learners' && (
                        <div className="do-panel do-panel--sticky-table">
                            <div className="do-panel__head">
                                <h3><Users size={16} /> Enrolled Learners</h3>
                                <span className="do-chip">{fullyFilteredLearners.length} record{fullyFilteredLearners.length !== 1 ? 's' : ''}</span>
                            </div>

                            <div className="do-table-scroll">
                                <table className="mlab-table">
                                    <thead>
                                        <tr>
                                            <th style={{ width: '38px', textAlign: 'center' }}>
                                                <input
                                                    type="checkbox"
                                                    onChange={handleSelectAll}
                                                    checked={
                                                        paginatedLearners.length > 0 &&
                                                        paginatedLearners.filter((l: any) => !checkIsDropped(l.status)).length > 0 &&
                                                        paginatedLearners.filter((l: any) => !checkIsDropped(l.status)).every((l: any) => selectedIds.has(l.id))
                                                    }
                                                />
                                            </th>
                                            <th>Learner</th>
                                            <th>Contact</th>
                                            <th>Location &amp; Activity</th>
                                            <th>Status</th>
                                            <th>Attendance &amp; Time</th>
                                            <th style={{ textAlign: 'right', width: '216px' }}>Actions</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {paginatedLearners.length === 0 ? (
                                            <tr>
                                                <td colSpan={7}>
                                                    <div className="do-empty">
                                                        No applicants match your current query parameter thresholds.
                                                    </div>
                                                </td>
                                            </tr>
                                        ) : (
                                            paginatedLearners.map((learner: any, index: number) => {
                                                const isDropped = checkIsDropped(learner.status);
                                                const routingId = learner.enrollmentId || learner.id;
                                                const stats = cohortAnalytics.rosterAttendanceMap.get(learner.idNumber || learner.id);
                                                const learnerLogin = learner.lastLoginAt || null;
                                                const pct = stats ? Math.round(stats.pct) : 0;
                                                const totalMinutes = stats ? stats.totalMinutes : 0;
                                                const attended = stats ? stats.attended : 0;
                                                const total = stats ? stats.totalValid : processedAttendanceLogs.length;
                                                const isPlaced = !!learner.employerId;
                                                const isActivated = totalMinutes > 0;
                                                const locationStr = getLocationString(learner);

                                                const rowTone = isDropped
                                                    ? 'do-t-neutral'
                                                    : isActivated
                                                        ? 'do-t-ok'
                                                        : 'do-t-crit';

                                                return (
                                                    <tr
                                                        key={learner.idNumber || learner.id || index}
                                                        className={`do-reg-row ${rowTone}`}
                                                        style={{ opacity: isDropped ? 0.65 : 1 }}
                                                    >
                                                        <td style={{ textAlign: 'center' }}>
                                                            <input
                                                                type="checkbox"
                                                                checked={selectedIds.has(learner.id)}
                                                                onChange={() => handleSelectOne(learner.id)}
                                                                disabled={isDropped}
                                                            />
                                                        </td>

                                                        {/* 1. Learner Identity */}
                                                        <td>
                                                            <div className="do-reg-learner">
                                                                <span className="do-reg-avatar">
                                                                    {learner.fullName.charAt(0)}
                                                                </span>
                                                                <div className="do-reg-learner__meta">
                                                                    <strong>{learner.fullName}</strong>
                                                                    <span style={{ fontFamily: 'monospace' }}>{learner.idNumber}</span>
                                                                </div>
                                                            </div>
                                                        </td>

                                                        {/* 2. Contact */}
                                                        <td>
                                                            <div className="do-cell-stack">
                                                                <span className="do-cell-stack__main" style={{ fontWeight: 500, maxWidth: 205, overflow: 'hidden', textOverflow: 'ellipsis' }} title={learner.email}>
                                                                    <Mail size={11} color="var(--do-muted)" style={{ flexShrink: 0 }} /> {learner.email || 'No Email'}
                                                                </span>
                                                                <span className="do-cell-stack__sub">
                                                                    <Phone size={11} /> {learner.phone || learner.mobile || 'No Phone'}
                                                                </span>
                                                            </div>
                                                        </td>

                                                        {/* 3. Location & Last Active */}
                                                        <td>
                                                            <div className="do-cell-stack">
                                                                <span className="do-cell-stack__main">
                                                                    <MapPin size={11} color="var(--do-accent-deep)" /> {locationStr}
                                                                </span>
                                                                <span className="do-cell-stack__sub">
                                                                    <Clock size={11} /> {formatLastLogin(learnerLogin)}
                                                                </span>
                                                            </div>
                                                        </td>

                                                        {/* 4. Status + Exit Email Badge */}
                                                        <td>
                                                            <div className="do-cell-stack" style={{ alignItems: 'flex-start' }}>
                                                                {isDropped ? (
                                                                    <>
                                                                        <span className="do-status do-t-neutral">Withdrawn</span>
                                                                        {renderWithdrawalEmailBadge(learner)}
                                                                    </>
                                                                ) : isActivated ? (
                                                                    <span className="do-status do-t-ok">Active</span>
                                                                ) : (
                                                                    <span className="do-status do-t-crit">Not Started</span>
                                                                )}
                                                            </div>
                                                        </td>

                                                        {/* 5. Attendance % + Total Time */}
                                                        <td>
                                                            <div className="do-cell-stack">
                                                                <div className="do-cell-stack__main">
                                                                    <span className={`do-status ${pct === 0 ? 'do-t-neutral' : pct >= 80 ? 'do-t-ok' : pct >= 50 ? 'do-t-warn' : 'do-t-crit'}`}>
                                                                        {pct}%
                                                                    </span>
                                                                    <span>
                                                                        {attended}/{total}
                                                                        {stats && stats.exempt > 0 && <span style={{ color: '#7c3aed', marginLeft: 3 }}>({stats.exempt} ex)</span>}
                                                                    </span>
                                                                </div>
                                                                <span className="do-cell-stack__sub">
                                                                    {totalMinutes.toLocaleString()} mins ({(totalMinutes / 60).toFixed(1)} hrs)
                                                                </span>
                                                            </div>
                                                        </td>

                                                        {/* 6. Uniform 2x2 Action Grid */}
                                                        <td style={{ textAlign: 'right' }}>
                                                            {!isDropped ? (
                                                                <div className="do-act-grid">
                                                                    {isAdmin ? (
                                                                        <button type="button" className="do-btn do-btn--accent" onClick={() => setPromotingLearners([learner])} title="Promote to Active Class">
                                                                            <UserCheck size={11} /> Promote
                                                                        </button>
                                                                    ) : <span />}
                                                                    {isAdmin ? (
                                                                        <button type="button" className={`do-btn ${isPlaced ? 'do-btn--outline' : 'do-btn--ink'}`} onClick={() => setLearnerToPlace(learner)}>
                                                                            <Briefcase size={11} /> {isPlaced ? 'Reassign' : 'Place'}
                                                                        </button>
                                                                    ) : <span />}
                                                                    <button type="button" className="do-btn do-btn--outline" onClick={() => navigate(`/portfolio/${routingId}`, { state: { cohortId: cohort.id } })}>
                                                                        <FolderOpen size={11} /> Portfolio
                                                                    </button>
                                                                    <button type="button" className="do-btn do-btn--crit" onClick={() => setLearnerToDrop(learner)} title="Process Withdrawal / Dropout">
                                                                        <UserMinus size={11} /> Withdraw
                                                                    </button>
                                                                </div>
                                                            ) : (
                                                                <div className="do-act-row">
                                                                    <button type="button" className="do-btn do-btn--outline" onClick={() => navigate(`/portfolio/${routingId}`, { state: { cohortId: cohort.id } })}>
                                                                        <FolderOpen size={11} /> Portfolio
                                                                    </button>
                                                                    <button type="button" className="do-btn do-btn--outline" onClick={() => setLearnerToDrop(learner)} title="View Withdrawal Details">
                                                                        <FileText size={11} /> View Exit
                                                                    </button>
                                                                </div>
                                                            )}
                                                        </td>
                                                    </tr>
                                                );
                                            })
                                        )}
                                    </tbody>
                                </table>
                            </div>

                            <TablePaginationBar
                                totalItems={fullyFilteredLearners.length}
                                currentPage={currentPage}
                                itemsPerPage={itemsPerPage}
                                onPageChange={(p) => updateUrlParams({ page: p })}
                                onPageSizeChange={(sz) => updateUrlParams({ limit: sz, page: 1 })}
                                itemLabel="applicants"
                            />
                        </div>
                    )}

                    {/* ─── TAB 2: CALENDAR VIEW ─── */}
                    {activeTab === 'calendar' && (
                        <div className="do-panel" style={{ marginTop: '1rem' }}>
                            <div className="do-panel__head">
                                <h3><Calendar size={16} /> Cohort Session Calendar</h3>

                                <div className="do-toolbar__right">
                                    {cohort?.id && (
                                        <button type="button" className="do-btn do-btn--accent" onClick={() => setIsStipendModalOpen(true)}>
                                            <DownloadCloud size={14} /> Export {calendarMonth.format('MMM')} Stipends
                                        </button>
                                    )}

                                    <div className="do-month-nav">
                                        <button type="button" onClick={handlePrevMonth} aria-label="Previous month"><ChevronLeft size={15} /></button>
                                        <span>{calendarMonth.format('MMMM YYYY')}</span>
                                        <button type="button" onClick={handleNextMonth} aria-label="Next month"><ChevronRight size={15} /></button>
                                    </div>
                                </div>
                            </div>

                            <div className="do-panel__body" style={{ background: 'var(--do-canvas)' }}>
                                <div className="do-cal-weekdays">
                                    {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(d => (
                                        <div key={d}>{d}</div>
                                    ))}
                                </div>

                                <div className="do-cal-grid">
                                    {calendarGrid.map((day, idx) => {
                                        const dateStr = day.format('YYYY-MM-DD');
                                        const isCurrentMonth = day.month() === calendarMonth.month();
                                        const isToday = dateStr === moment().format('YYYY-MM-DD');
                                        const dayLogs = logsByDate.get(dateStr) || [];

                                        return (
                                            <div
                                                key={`${dateStr}-${idx}`}
                                                className={`do-cal-cell ${isToday ? 'is-today' : ''} ${!isCurrentMonth ? 'is-outside' : ''}`}
                                                style={{ height: 145, display: 'flex', flexDirection: 'column' }}
                                            >
                                                <div className="do-cal-cell__head">
                                                    <span className={`do-cal-day ${isToday ? 'is-today' : ''}`}>{day.format('D')}</span>
                                                    {dayLogs.length > 0 && (
                                                        <span className="do-chip" style={{ padding: '1px 6px', fontSize: '0.6rem' }}>
                                                            {dayLogs.length} Session{dayLogs.length !== 1 && 's'}
                                                        </span>
                                                    )}
                                                </div>

                                                <div style={{ display: 'flex', flexDirection: 'column', gap: 5, flex: 1, overflowY: 'auto', marginTop: 6 }}>
                                                    {dayLogs.map((log: any) => (
                                                        <div
                                                            key={log.id}
                                                            onClick={() => navigate(`/facilitator/attendance/${cohort.id}?date=${dateStr}`)}
                                                            style={{
                                                                background: 'var(--do-canvas)',
                                                                border: '1px solid var(--do-line)',
                                                                borderLeft: '3px solid var(--do-accent-deep)',
                                                                padding: '6px 8px',
                                                                fontSize: '0.7rem',
                                                                cursor: 'pointer',
                                                                display: 'flex',
                                                                flexDirection: 'column',
                                                                gap: 4
                                                            }}
                                                            title={log.sessionDescription}
                                                        >
                                                            <strong style={{ fontFamily: 'var(--font-heading)', letterSpacing: '0.04em', color: 'var(--do-ink)', textTransform: 'uppercase', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                                                {log.sessionTitle || `Session ${log.sessionNumber || 1}`}
                                                            </strong>
                                                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
                                                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, color: 'var(--do-muted)', fontWeight: 600 }}>
                                                                    <Clock size={10} /> {log.expectedDuration || 0} mins
                                                                </span>
                                                                {log.sessionZoomLink && (
                                                                    <a
                                                                        href={log.sessionZoomLink}
                                                                        target="_blank"
                                                                        rel="noopener noreferrer"
                                                                        onClick={(e) => e.stopPropagation()}
                                                                        className="do-status do-t-info"
                                                                        style={{ padding: '1px 5px', fontSize: '0.6rem', textDecoration: 'none' }}
                                                                    >
                                                                        <Video size={9} /> Video
                                                                    </a>
                                                                )}
                                                            </div>
                                                        </div>
                                                    ))}
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>
                        </div>
                    )}

                    {/* ─── TAB 3: ATTENDANCE TRACKER (Internal Table Scroll + Pagination) ─── */}
                    {activeTab === 'attendance' && (
                        <div className="do-panel do-panel--sticky-table">
                            <div className="do-panel__head">
                                <h3><History size={16} /> Historical Session Ledger</h3>

                                <div className="do-toolbar__right">
                                    <button type="button" className="do-btn do-btn--accent" onClick={() => setShowZoomUploadModal(true)}>
                                        <UploadCloud size={14} /> Upload Zoom Attendance
                                    </button>
                                    <div className="do-field">
                                        <Calendar size={13} />
                                        <span>Filter Dates:</span>
                                        <input
                                            type="date"
                                            max={new Date().toISOString().split('T')[0]}
                                            onChange={handleAddLedgerDate}
                                        />
                                    </div>
                                </div>
                            </div>

                            {ledgerDates.length > 0 && (
                                <div style={{ padding: '0.65rem 1.25rem', background: 'var(--do-canvas)', borderBottom: '1px solid var(--do-line)', display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                                    <span className="do-chip">Showing:</span>
                                    {ledgerDates.map(date => (
                                        <span key={date} className="do-status do-t-info" style={{ gap: 6 }}>
                                            {new Date(date).toLocaleDateString('en-ZA', { month: 'short', day: 'numeric', year: 'numeric' })}
                                            <X size={11} style={{ cursor: 'pointer' }} onClick={() => removeLedgerDate(date)} />
                                        </span>
                                    ))}
                                    <button type="button" className="do-btn do-btn--crit do-btn--xs" onClick={() => { setLedgerDates([]); updateUrlParams({ page: 1 }); }}>
                                        <XCircle size={11} /> Clear All
                                    </button>
                                </div>
                            )}

                            <div className="do-table-scroll">
                                {filteredAttendanceLogs.length === 0 ? (
                                    <div className="do-empty">
                                        {ledgerDates.length > 0
                                            ? 'No attendance records match the selected dates.'
                                            : 'No attendance records have been logged for this cohort yet.'}
                                    </div>
                                ) : (
                                    <table className="mlab-table">
                                        <thead>
                                            <tr>
                                                <th>Session Details</th>
                                                <th><span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>Duration <span title="Calculated based on maximum session duration"><Info size={13} /></span></span></th>
                                                <th>Captured</th>
                                                <th>Present (80%+)</th>
                                                <th>Short Hours</th>
                                                <th>Absent</th>
                                                <th>Exempt</th>
                                                <th style={{ textAlign: 'right' }}>Actions</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {paginatedAttendanceLogs.map((log) => (
                                                <tr key={log.id}>
                                                    <td>
                                                        <div className="do-cell-stack">
                                                            <strong style={{ color: 'var(--do-ink)' }}>
                                                                {new Date(log.sessionDate.split('T')[0]).toLocaleDateString('en-ZA', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}
                                                            </strong>
                                                            <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                                                                {log.totalDaySessions > 1 && (
                                                                    <span className="do-status do-t-info"><Clock size={10} /> Session {log.sessionNumber || 1} of {log.totalDaySessions}</span>
                                                                )}
                                                                {log.sessionScope === 'targeted' && (
                                                                    <span className="do-status do-t-violet"><UserCheck size={10} /> Targeted ({log.invitedLearnerIds?.length || 0} Invited)</span>
                                                                )}
                                                                {log.importVersion > 1 && (
                                                                    <span className="do-status do-t-warn"><History size={10} /> v{log.importVersion}</span>
                                                                )}
                                                                {log.isEcosystem && (
                                                                    <span className="do-status do-t-violet"><Globe size={10} /> Ecosystem Event</span>
                                                                )}
                                                            </div>
                                                            {log.sessionTitle && <span style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--do-ink)' }}>{log.sessionTitle}</span>}
                                                            {log.sessionDescription && (
                                                                <span style={{ fontSize: '0.75rem', color: 'var(--do-muted)', maxWidth: 250, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={log.sessionDescription}>
                                                                    {log.sessionDescription}
                                                                </span>
                                                            )}
                                                            {log.sessionZoomLink && (
                                                                <a href={log.sessionZoomLink} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()} className="do-reg-proof">
                                                                    <Video size={11} /> View Recording / Link
                                                                </a>
                                                            )}
                                                        </div>
                                                    </td>
                                                    <td>
                                                        <span className="do-cell-stack__sub">
                                                            <Clock size={13} /> {log.expectedDuration || 0} mins
                                                        </span>
                                                    </td>
                                                    <td style={{ fontWeight: 700, whiteSpace: 'nowrap' }}>{log.totalEnrolled || enrolledLearners.length} Learners</td>
                                                    <td><span className="do-status do-t-ok"><CheckCircle2 size={11} /> {log.totalPresent || 0}</span></td>
                                                    <td><span className="do-status do-t-warn"><AlertCircle size={11} /> {log.totalPartial || 0}</span></td>
                                                    <td><span className="do-status do-t-crit"><XCircle size={11} /> {log.totalAbsent || 0}</span></td>
                                                    <td><span className="do-status do-t-neutral"><MinusCircle size={11} /> {log.totalExempt || 0}</span></td>
                                                    <td style={{ textAlign: 'right' }}>
                                                        <div className="do-act-row">
                                                            <button type="button" className="do-btn do-btn--outline" onClick={() => setSelectedSessionForAudience(log)} title="Manage Invited Audience">
                                                                <Users size={12} /> Audience
                                                            </button>
                                                            <button type="button" className="do-btn do-btn--outline" onClick={() => openEditModal(log)} title="Edit Session Details">
                                                                <Edit2 size={12} />
                                                            </button>
                                                            <button
                                                                type="button"
                                                                className="do-btn do-btn--ink"
                                                                onClick={() => {
                                                                    const cleanDate = log.sessionDate.split('T')[0];
                                                                    navigate(`/facilitator/attendance/${cohort.id}?date=${cleanDate}${log.id ? `&sessionId=${log.id}` : ''}`);
                                                                }}
                                                            >
                                                                <FolderOpen size={11} /> Register
                                                            </button>
                                                        </div>
                                                    </td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                )}
                            </div>

                            <TablePaginationBar
                                totalItems={filteredAttendanceLogs.length}
                                currentPage={currentPage}
                                itemsPerPage={itemsPerPage}
                                onPageChange={(p) => updateUrlParams({ page: p })}
                                onPageSizeChange={(sz) => updateUrlParams({ limit: sz, page: 1 })}
                                itemLabel="sessions"
                            />
                        </div>
                    )}

                    {/* ─── TAB 4: SURVEYS & FEEDBACK (Internal Table Scroll + Pagination) ─── */}
                    {activeTab === 'surveys' && (
                        <div style={{ marginTop: '1rem', display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
                            <div className="do-strip">
                                <div className="do-cell do-t-warn">
                                    <span className="do-cell__icon"><Star size={18} /></span>
                                    <span className="do-cell__body">
                                        <span className="do-cell__label">Average Rating</span>
                                        <span className="do-cell__figure">
                                            <span className="do-cell__value">{cohortSurveyMetrics.avgScore}</span>
                                            <span className="do-cell__of">/ 5.0</span>
                                        </span>
                                        <span className="do-cell__hint">Across rated survey items</span>
                                    </span>
                                </div>
                                <div className="do-cell do-t-ok">
                                    <span className="do-cell__icon"><Users size={18} /></span>
                                    <span className="do-cell__body">
                                        <span className="do-cell__label">Participation Rate</span>
                                        <span className="do-cell__figure">
                                            <span className="do-cell__value">{cohortSurveyMetrics.completionRate}%</span>
                                            <span className="do-cell__of">({cohortSurveyMetrics.totalSubmissions} / {activeCount})</span>
                                        </span>
                                        <span className="do-cell__hint">Cohort response coverage</span>
                                    </span>
                                </div>
                                <div className="do-cell do-t-info">
                                    <span className="do-cell__icon"><HelpCircle size={18} /></span>
                                    <span className="do-cell__body">
                                        <span className="do-cell__label">Feedback Submissions</span>
                                        <span className="do-cell__figure">
                                            <span className="do-cell__value">{cohortSurveyMetrics.totalSubmissions}</span>
                                            <span className="do-cell__of">log entries</span>
                                        </span>
                                        <span className="do-cell__hint">{cohortTargetedSurveys.length} active survey form(s)</span>
                                    </span>
                                </div>
                            </div>

                            <div className="do-panel">
                                <div className="do-panel__head">
                                    <h3><HelpCircle size={16} /> Assigned Surveys ({cohortTargetedSurveys.length})</h3>
                                </div>
                                <div className="do-panel__body">
                                    {cohortTargetedSurveys.length === 0 ? (
                                        <div className="do-empty">No native survey forms published for this cohort.</div>
                                    ) : (
                                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '1rem' }}>
                                            {cohortTargetedSurveys.map(survey => {
                                                const subCount = cohortSurveyResponses.filter(r => r.surveyId === survey.id).length;
                                                const isGlobal = !survey.cohortIds || survey.cohortIds.includes('ALL');

                                                return (
                                                    <div key={survey.id} className="do-panel" style={{ borderTop: '3px solid var(--do-accent-deep)', display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
                                                        <div className="do-panel__body">
                                                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8, marginBottom: 6 }}>
                                                                <strong style={{ fontFamily: 'var(--font-heading)', fontSize: '0.9rem', color: 'var(--do-ink)', textTransform: 'uppercase' }}>{survey.title}</strong>
                                                                <span className={`do-status ${isGlobal ? 'do-t-info' : 'do-t-ok'}`}>
                                                                    {isGlobal ? 'All Cohorts' : 'Specific Cohort'}
                                                                </span>
                                                            </div>
                                                            {survey.description && (
                                                                <p style={{ fontSize: '0.8rem', color: 'var(--do-muted)', margin: '0 0 8px', lineHeight: 1.45 }}>
                                                                    {survey.description}
                                                                </p>
                                                            )}
                                                            <span className="do-chip">
                                                                {survey.questions?.length || 0} Questions · {subCount} / {activeCount} Responded
                                                            </span>
                                                        </div>

                                                        <div style={{ display: 'flex', gap: 8, padding: '0.75rem 1.25rem', borderTop: '1px solid var(--do-line)', background: 'var(--do-canvas)' }}>
                                                            <button type="button" onClick={() => handleCopySurveyLink(survey.id)} className="do-btn do-btn--outline do-btn--xs" style={{ flex: 1, justifyContent: 'center' }}>
                                                                <LinkIcon size={12} /> Share Link
                                                            </button>
                                                            <button type="button" onClick={() => window.open(`/survey/${survey.id}`, '_blank')} className="do-btn do-btn--ink do-btn--xs" style={{ flex: 1, justifyContent: 'center' }}>
                                                                <Eye size={12} /> Preview Form
                                                            </button>
                                                        </div>
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    )}
                                </div>
                            </div>

                            <div className="do-panel do-panel--sticky-table">
                                <div className="do-panel__head">
                                    <h3><HelpCircle size={16} /> Cohort Survey Submissions ({filteredSurveyResponses.length})</h3>

                                    <div className="do-toolbar__right">
                                        <div className="do-field">
                                            <Search size={13} />
                                            <input
                                                type="text"
                                                value={surveySearchQuery}
                                                onChange={e => {
                                                    setSurveySearchQuery(e.target.value);
                                                    updateUrlParams({ page: 1 });
                                                }}
                                                placeholder="Search participant…"
                                            />
                                        </div>

                                        <button type="button" className="do-btn do-btn--accent" onClick={exportCohortSurveyExcel}>
                                            <DownloadCloud size={14} /> Export Feedback
                                        </button>
                                    </div>
                                </div>

                                <div className="do-table-scroll">
                                    {filteredSurveyResponses.length === 0 ? (
                                        <div className="do-empty">No survey feedback logs found for this cohort.</div>
                                    ) : (
                                        <table className="mlab-table">
                                            <thead>
                                                <tr>
                                                    <th>Date Submitted</th>
                                                    <th>Participant</th>
                                                    <th>Survey Template</th>
                                                    <th>Contact Status</th>
                                                    <th style={{ textAlign: 'right' }}>Actions</th>
                                                </tr>
                                            </thead>
                                            <tbody>
                                                {paginatedSurveyResponses.map(resp => {
                                                    const template = surveyTemplates.find(s => s.id === resp.surveyId);

                                                    return (
                                                        <tr key={resp.id}>
                                                            <td style={{ whiteSpace: 'nowrap' }}>
                                                                {new Date(resp.submittedAt).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}
                                                            </td>
                                                            <td>
                                                                <div className="do-cell-stack">
                                                                    <span className="do-cell-stack__main">{resp.learnerName || 'Anonymous Participant'}</span>
                                                                    <span className="do-cell-stack__sub">{resp.learnerEmail || resp.learnerPhone || 'N/A'}</span>
                                                                </div>
                                                            </td>
                                                            <td style={{ fontWeight: 600 }}>{template?.title || resp.surveyId}</td>
                                                            <td>
                                                                {resp.isVerifiedRespondent
                                                                    ? <span className="do-status do-t-ok"><CheckCircle2 size={11} /> Verified</span>
                                                                    : <span className="do-status do-t-neutral">Unverified</span>}
                                                            </td>
                                                            <td style={{ textAlign: 'right' }}>
                                                                <div className="do-act-row">
                                                                    <button type="button" className="do-btn do-btn--outline" onClick={() => setViewingSurveyResponse({ response: resp, template })} title="View Submission Details">
                                                                        <Eye size={12} /> View
                                                                    </button>
                                                                    <button type="button" className="do-btn do-btn--crit" onClick={() => handleDeleteCohortResponse(resp.id)} title="Delete Response">
                                                                        <Trash2 size={12} />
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

                                <TablePaginationBar
                                    totalItems={filteredSurveyResponses.length}
                                    currentPage={currentPage}
                                    itemsPerPage={itemsPerPage}
                                    onPageChange={(p) => updateUrlParams({ page: p })}
                                    onPageSizeChange={(sz) => updateUrlParams({ limit: sz, page: 1 })}
                                    itemLabel="responses"
                                />
                            </div>
                        </div>
                    )}

                    {/* ─── TAB 5: COHORT COMMUNITY ─── */}
                    {activeTab === 'community' && (
                        <div style={{ marginTop: '1rem', height: 'calc(100vh - 250px)' }}>
                            <CommunityHub
                                cohortId={cohort.id}
                                user={{
                                    uid: user?.uid || '',
                                    fullName: user?.fullName || 'Staff Member',
                                    role: user?.role || 'staff'
                                }}
                                cohorts={[cohort]}
                            />
                        </div>
                    )}
                </div>
            </main>
        </div>
    );
};
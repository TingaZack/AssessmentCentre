// src/components/views/CohortsView/QCTOCohortView.tsx

import React, { useMemo, useState, useEffect } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { createPortal } from 'react-dom';
import {
    Users, Calendar, ChevronLeft, DownloadCloud,
    FolderOpen, Clock, CheckCircle2, AlertCircle, XCircle,
    UploadCloud, Search, Briefcase, UserMinus, Timer, LayoutList, CheckSquare,
    Layers, ChevronUp, ChevronDown, Sparkles,
    Edit3, X, PenTool, FileText, CheckCircle,
    Loader2, RefreshCcw, BookOpen, Filter,
    ChevronRight, History, Award, ShieldCheck,
    HelpCircle, Star, Eye, MapPin, Link as LinkIcon,
    Trash2, UserCheck, MessagesSquare
} from 'lucide-react';
import * as XLSX from 'xlsx';
import { collection, query, where, onSnapshot, doc, getDocs, writeBatch, increment, getDoc, deleteDoc, limit } from 'firebase/firestore';
import moment from 'moment';
import { db } from '../../../lib/firebase';
import { useStore } from '../../../store/useStore';
import { Sidebar } from '../../../components/dashboard/Sidebar/Sidebar';
import { ToastContainer, useToast } from '../../../components/common/Toast/Toast';
import { StatusModal, type StatusType } from '../../../components/common/StatusModal/StatusModal';
import { WorkplacePlacementModal } from '../../../components/admin/WorkplacePlacementModal/WorkplacePlacementModal';
import { NotificationBell } from '../../../components/common/NotificationBell/NotificationBell';
import { CurriculumTraceabilityCard } from '../../../components/admin/facilitator/CurriculumTraceabilityCard';
import type { DashboardLearner } from '../../../types';
import { useStickyDockOffset } from '../../../hooks/useStickyDockOffset';

import { LearnerDropoutModal } from './LearnerDropoutModal';
import { AILessonPlanModal } from './AILessonPlanModal';
import { StipendExportModal } from '../../common/StipendExportModal/StipendExportModal';
import { ZoomAttendanceDropZone } from '../attendance/ZoomAttendanceDropZone';
import { CommunityHub } from '../../../pages/Portfolio/CommunityHub';

import '../DashboardOverview/DashboardOverview.css';
import '../LearnersView/LearnersView.css';

const PAGE_SIZE_OPTIONS = [10, 25, 50, 100] as const;
const DEFAULT_PAGE_SIZE = 10;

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

const CohortStatCard: React.FC<{
    index?: number;
    tone: Tone;
    icon: React.ReactNode;
    label: string;
    status: string;
    value: number | string;
    pct: number;
    ofText?: string;
    hint: string;
}> = ({ index = 0, tone, icon, label, status, value, pct, ofText, hint }) => {
    const numericVal = typeof value === 'number' ? value : pct;

    return (
        <div className={`do-card do-t-${tone}`} style={{ ['--i' as any]: index }}>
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
        </div>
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

const formatQCTODate = (d?: string) => {
    if (!d) return '';
    const dt = new Date(d);
    if (isNaN(dt.getTime())) return '';
    return `${dt.getFullYear()}${String(dt.getMonth() + 1).padStart(2, '0')}${String(dt.getDate()).padStart(2, '0')}`;
};

const getDOBFromID = (id: string) => {
    const clean = String(id || '').replace(/\s/g, '');
    if (clean.length !== 13) return '';
    try {
        let y = parseInt(clean.substring(0, 2), 10);
        const m = clean.substring(2, 4), d2 = clean.substring(4, 6);
        y += y <= new Date().getFullYear() % 100 ? 2000 : 1900;
        return `${y}${m}${d2}`;
    } catch { return ''; }
};

const createTextCell = (val: any) => ({ t: 's', v: String(val ?? ''), z: '@' });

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

export const ModuleChip: React.FC<{ label: string, count: number, variant: 'k' | 'p' | 'w' }> = ({ label, count, variant }) => {
    const tone = variant === 'k' ? 'do-t-ok' : variant === 'p' ? 'do-t-info' : 'do-t-warn';
    return <span className={`do-status ${tone}`}>{label}: {count}</span>;
};

// IN-MEMORY CACHE TO KEEP DATA INSTANTLY VISIBLE WHEN NAVIGATING BACK
const qctoDataCache = new Map<string, any>();

export const QCTOCohortView: React.FC<{ cohort: any }> = ({ cohort }) => {
    const navigate = useNavigate();
    const [searchParams, setSearchParams] = useSearchParams();
    const toast = useToast();
    const { dockRef } = useStickyDockOffset();

    const { user, learners, programmes, settings, employers } = useStore();

    // SYNC TABS SAFELY USING 'VIEW' PARAMETER
    const urlView = searchParams.get('view');
    const activeTab = (urlView === 'curriculum' || urlView === 'calendar' || urlView === 'tracker' || urlView === 'surveys' || urlView === 'community')
        ? urlView
        : 'learners';

    // URL-SYNCED PAGINATION PARAMETERS
    const rawLimit = parseInt(searchParams.get('limit') || String(DEFAULT_PAGE_SIZE), 10);
    const itemsPerPage = PAGE_SIZE_OPTIONS.includes(rawLimit as any) ? rawLimit : DEFAULT_PAGE_SIZE;
    const rawPage = parseInt(searchParams.get('page') || '1', 10);
    const currentPage = Number.isFinite(rawPage) && rawPage >= 1 ? rawPage : 1;

    const updatePaginationParams = (nextPage: number, nextLimit = itemsPerPage) => {
        setSearchParams((prev) => {
            const next = new URLSearchParams(prev);
            if (nextPage <= 1) next.delete('page');
            else next.set('page', String(nextPage));

            if (nextLimit === DEFAULT_PAGE_SIZE) next.delete('limit');
            else next.set('limit', String(nextLimit));
            return next;
        }, { replace: true });
    };

    const setActiveTab = (view: 'learners' | 'curriculum' | 'calendar' | 'tracker' | 'surveys' | 'community') => {
        setSearchParams((prev) => {
            const next = new URLSearchParams(prev);
            next.set('view', view);
            next.delete('expanded');
            next.delete('page');
            return next;
        }, { replace: true });
    };

    // PERSIST UI STATES & SCROLL POSITION TO SESSION STORAGE
    const [curriculumViewMode, setCurriculumViewMode] = useState<'blueprint' | 'history'>(() => (sessionStorage.getItem(`qcto_curr_${cohort?.id}`) as any) || 'blueprint');

    const [isSyncing, setIsSyncing] = useState(false);
    const [isExporting, setIsExporting] = useState(false);
    const [isGrantingTime, setIsGrantingTime] = useState(false);
    const [isLogging, setIsLogging] = useState(false);
    const [showAIModal, setShowAIModal] = useState(false);
    const [isDropZoneOpen, setIsDropZoneOpen] = useState(false);

    const [showKPIs, setShowKPIs] = useState(() => {
        const val = sessionStorage.getItem(`qcto_kpis_${cohort?.id}`);
        return val ? JSON.parse(val) : true;
    });

    const [searchTerm, setSearchTerm] = useState(() => sessionStorage.getItem(`qcto_search_${cohort?.id}`) || '');
    const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'dropped'>(() => (sessionStorage.getItem(`qcto_status_${cohort?.id}`) as any) || 'all');
    const [attendanceFilter, setAttendanceFilter] = useState<'all' | 'high' | 'mid' | 'low'>(() => (sessionStorage.getItem(`qcto_att_${cohort?.id}`) as any) || 'all');

    useEffect(() => { if (cohort?.id) sessionStorage.setItem(`qcto_curr_${cohort.id}`, curriculumViewMode); }, [curriculumViewMode, cohort?.id]);
    useEffect(() => { if (cohort?.id) sessionStorage.setItem(`qcto_kpis_${cohort.id}`, JSON.stringify(showKPIs)); }, [showKPIs, cohort?.id]);
    useEffect(() => { if (cohort?.id) sessionStorage.setItem(`qcto_search_${cohort.id}`, searchTerm); }, [searchTerm, cohort?.id]);
    useEffect(() => { if (cohort?.id) sessionStorage.setItem(`qcto_status_${cohort.id}`, statusFilter); }, [statusFilter, cohort?.id]);
    useEffect(() => { if (cohort?.id) sessionStorage.setItem(`qcto_att_${cohort.id}`, attendanceFilter); }, [attendanceFilter, cohort?.id]);

    const [ledgerDates, setLedgerDates] = useState<string[]>([]);

    // INITIALIZE STATES FROM IN-MEMORY CACHE
    const cached = qctoDataCache.get(cohort?.id) || {};

    const [submissions, setSubmissions] = useState<any[]>(cached.submissions || []);
    const [curriculumLogs, setCurriculumLogs] = useState<any[]>(cached.curriculumLogs || []);
    const [sessionReports, setSessionReports] = useState<any[]>(cached.sessionReports || []);
    const [editingReport, setEditingReport] = useState<any | null>(null);

    // UNIFIED ATTENDANCE ENGINE STATES
    const [rawAttendance, setRawAttendance] = useState<any[]>(cached.rawAttendance || []);
    const [rawAttendanceLogs, setRawAttendanceLogs] = useState<any[]>(cached.rawAttendanceLogs || []);
    const [rawAttendanceRecords, setRawAttendanceRecords] = useState<any[]>(cached.rawAttendanceRecords || []);

    // COHORT SURVEY & FEEDBACK STATES
    const [cohortSurveyResponses, setCohortSurveyResponses] = useState<any[]>(cached.cohortSurveyResponses || []);
    const [surveyTemplates, setSurveyTemplates] = useState<any[]>(cached.surveyTemplates || []);
    const [viewingSurveyResponse, setViewingSurveyResponse] = useState<any | null>(null);
    const [surveySearchQuery, setSurveySearchQuery] = useState(() => sessionStorage.getItem(`qcto_survey_search_${cohort?.id}`) || '');
    useEffect(() => { if (cohort?.id) sessionStorage.setItem(`qcto_survey_search_${cohort.id}`, surveySearchQuery); }, [surveySearchQuery, cohort?.id]);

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
            console.warn("Cohort view community unread listener error:", err);
        });

        return () => unsub();
    }, [cohort?.id, user?.uid]);

    const urlExpanded = searchParams.get('expanded');
    const expandedModules = useMemo(() => new Set(urlExpanded ? urlExpanded.split(',') : []), [urlExpanded]);

    const toggleModuleAccordion = (moduleCode: string) => {
        setSearchParams((prev) => {
            const current = new Set(prev.get('expanded') ? prev.get('expanded')!.split(',') : []);
            if (current.has(moduleCode)) current.delete(moduleCode);
            else current.add(moduleCode);

            if (current.size > 0) prev.set('expanded', Array.from(current).join(','));
            else prev.delete('expanded');

            return prev;
        }, { replace: true });
    };

    const [selectedTopics, setSelectedTopics] = useState<Record<string, string>>({});
    const [globalCoveredDate, setGlobalCoveredDate] = useState<string>(new Date().toISOString().split('T')[0]);
    const [expandedHistoryModules, setExpandedHistoryModules] = useState<Set<string>>(() => {
        const saved = sessionStorage.getItem(`qcto_exp_hist_${cohort?.id}`);
        if (saved) {
            try { return new Set(JSON.parse(saved)); } catch { return new Set(); }
        }
        return new Set();
    });
    useEffect(() => { if (cohort?.id) sessionStorage.setItem(`qcto_exp_hist_${cohort.id}`, JSON.stringify(Array.from(expandedHistoryModules))); }, [expandedHistoryModules, cohort?.id]);

    const [liveEnrollments, setLiveEnrollments] = useState<any[]>(cached.liveEnrollments || []);

    const [isStipendModalOpen, setIsStipendModalOpen] = useState(false);
    const [calendarMonth, setCalendarMonth] = useState(() => {
        const saved = sessionStorage.getItem(`qcto_cal_${cohort?.id}`);
        if (saved) {
            const m = moment(saved, 'YYYY-MM');
            if (m.isValid()) return m.startOf('month');
        }
        return moment().startOf('month');
    });
    const handlePrevMonth = () => setCalendarMonth(prev => prev.clone().subtract(1, 'month'));
    const handleNextMonth = () => setCalendarMonth(prev => prev.clone().add(1, 'month'));
    useEffect(() => { if (cohort?.id) sessionStorage.setItem(`qcto_cal_${cohort.id}`, calendarMonth.format('YYYY-MM')); }, [calendarMonth, cohort?.id]);

    const [holidays, setHolidays] = useState<string[]>([]);
    const [cohortLeaves, setCohortLeaves] = useState<any[]>(cached.cohortLeaves || []);

    useEffect(() => {
        const fetchHolidays = async () => {
            const currentYear = new Date().getFullYear();
            const cacheKey = `holidays_za_${currentYear}`;
            const cached = localStorage.getItem(cacheKey);

            if (cached) {
                setHolidays(JSON.parse(cached));
            } else {
                try {
                    const res = await fetch(`https://date.nager.at/api/v3/PublicHolidays/${currentYear}/ZA`);
                    if (res.ok) {
                        const data = await res.json();
                        const dateList = data.map((h: any) => h.date);
                        setHolidays(dateList);
                        localStorage.setItem(cacheKey, JSON.stringify(dateList));
                    }
                } catch {
                    console.warn("Holiday API unreachable for analytics.");
                }
            }
        };
        fetchHolidays();
    }, []);

    useEffect(() => {
        if (!cohort?.id) return;
        const q = query(collection(db, 'leave_requests'), where('cohortId', '==', cohort.id));
        const unsub = onSnapshot(q, snap => {
            const list = snap.docs.map(d => ({ id: d.id, ...d.data() }));
            setCohortLeaves(list);
            const cur = qctoDataCache.get(cohort.id) || {};
            qctoDataCache.set(cohort.id, { ...cur, cohortLeaves: list });
        });
        return () => unsub();
    }, [cohort?.id]);

    useEffect(() => {
        if (!cohort?.id) return;
        const q = query(collection(db, 'enrollments'), where('cohortId', '==', cohort.id));
        const unsubscribe = onSnapshot(q, (snapshot) => {
            const results = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
            setLiveEnrollments(results);
            const cur = qctoDataCache.get(cohort.id) || {};
            qctoDataCache.set(cohort.id, { ...cur, liveEnrollments: results });
        });
        return () => unsubscribe();
    }, [cohort.id]);

    // LISTEN TO COHORT SURVEY RESPONSES & ALL SURVEY TEMPLATES
    useEffect(() => {
        if (!cohort?.id) return;

        const qResponses = query(collection(db, 'survey_responses'), where('cohortId', '==', cohort.id));
        const unsubResponses = onSnapshot(qResponses, (snap) => {
            const list = snap.docs.map(d => ({ id: d.id, ...d.data() }));
            list.sort((a: any, b: any) => new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime());
            setCohortSurveyResponses(list);
            const cur = qctoDataCache.get(cohort.id) || {};
            qctoDataCache.set(cohort.id, { ...cur, cohortSurveyResponses: list });
        });

        const unsubSurveys = onSnapshot(collection(db, 'surveys'), (snap) => {
            const list = snap.docs.map(d => ({ id: d.id, ...d.data() }));
            setSurveyTemplates(list);
            const cur = qctoDataCache.get(cohort.id) || {};
            qctoDataCache.set(cohort.id, { ...cur, surveyTemplates: list });
        });

        return () => {
            unsubResponses();
            unsubSurveys();
        };
    }, [cohort?.id]);

    const cohortTargetedSurveys = useMemo(() => {
        return surveyTemplates.filter(s => {
            if (s.isActive === false) return false;
            const cIds = s.cohortIds || [];
            return cIds.length === 0 || cIds.includes('ALL') || cIds.includes(cohort.id);
        });
    }, [surveyTemplates, cohort?.id]);

    const [isAssessmentsExpanded, setIsAssessmentsExpanded] = useState<boolean>(() => {
        const v = sessionStorage.getItem(`qcto_assess_exp_${cohort?.id}`);
        return v ? JSON.parse(v) : false;
    });
    useEffect(() => { if (cohort?.id) sessionStorage.setItem(`qcto_assess_exp_${cohort.id}`, JSON.stringify(isAssessmentsExpanded)); }, [isAssessmentsExpanded, cohort?.id]);
    const [assessmentFilter, setAssessmentFilter] = useState<'all' | 'writing' | 'pending'>('all');
    const [assessmentSearch, setAssessmentSearch] = useState('');
    const [expandedAssessments, setExpandedAssessments] = useState<Set<string>>(() => {
        const saved = sessionStorage.getItem(`qcto_exp_assess_${cohort?.id}`);
        if (saved) {
            try { return new Set(JSON.parse(saved)); } catch { return new Set(); }
        }
        return new Set();
    });
    useEffect(() => { if (cohort?.id) sessionStorage.setItem(`qcto_exp_assess_${cohort.id}`, JSON.stringify(Array.from(expandedAssessments))); }, [expandedAssessments, cohort?.id]);

    const toggleAssessmentAccordion = (id: string) => {
        setExpandedAssessments(prev => {
            const next = new Set(prev);
            next.has(id) ? next.delete(id) : next.add(id);
            return next;
        });
    };

    const [modalConfig, setModalConfig] = useState<{ isOpen: boolean; type: StatusType; title: string; message: string }>({ isOpen: false, type: 'info', title: '', message: '' });
    const [learnerToPlace, setLearnerToPlace] = useState<DashboardLearner | null>(null);
    const [learnerToDrop, setLearnerToDrop] = useState<DashboardLearner | null>(null);

    const showStatusPopup = (type: StatusType, title: string, message: string) => { setModalConfig({ isOpen: true, type, title, message }); };

    const isAdmin = user?.role === 'admin' || (user as any)?.isSuperAdmin === true;
    const isFacilitator = user?.role === 'facilitator';

    const handleBack = () => {
        if (isAdmin) {
            navigate('/admin?tab=cohorts');
        } else {
            navigate(`/${user?.role}?tab=cohorts`);
        }
    };

    const activeProgramme = useMemo(() => {
        if (!cohort || !programmes.length) return null;
        const templateId = String(cohort.programmeId || cohort.qualificationId || '').trim();
        if (!templateId) return null;
        return programmes.find(p => p.id === templateId || (p as any).saqaId === templateId || (p as any).curriculumCode === templateId) || null;
    }, [cohort, programmes]);

    const groupedCurriculum = useMemo(() => {
        if (!activeProgramme) return {};
        const groups: Record<string, { moduleName: string, moduleType: string, items: any[] }> = {};
        const extractItems = (modules: any[], type: string) => {
            (modules || []).forEach(mod => {
                const subElements = mod.topics || mod.practicalSkills || mod.workActivities || [];
                const modCode = mod.code || 'General';
                if (!groups[modCode]) groups[modCode] = { moduleName: mod.name || 'Unnamed Module', moduleType: type, items: [] };
                subElements.forEach((sub: any) => groups[modCode].items.push({ id: sub.id || sub.code || Math.random().toString(36).substring(7), code: sub.code || '', title: sub.title || sub.name || sub.description || 'Unnamed Item', moduleCode: modCode, moduleName: mod.name || '', moduleType: type, weight: sub.weight || sub.percentage || '' }));
            });
        };
        extractItems(activeProgramme.knowledgeModules, 'Knowledge');
        extractItems(activeProgramme.practicalModules, 'Practical');
        extractItems(activeProgramme.workExperienceModules, 'Workplace');
        return groups;
    }, [activeProgramme]);

    const curriculumItems = useMemo(() => Object.values(groupedCurriculum).flatMap(g => g.items), [groupedCurriculum]);

    const groupedHistoryLogs = useMemo(() => {
        const groups: Record<string, any[]> = {};
        curriculumLogs.forEach(log => {
            const modCode = log.moduleCode || 'Uncategorized';
            if (!groups[modCode]) groups[modCode] = [];
            groups[modCode].push(log);
        });
        return groups;
    }, [curriculumLogs]);

    const moduleProgress = useMemo(() => {
        const stats = { Knowledge: { total: 0, logged: 0 }, Practical: { total: 0, logged: 0 }, Workplace: { total: 0, logged: 0 } };
        Object.values(groupedCurriculum).forEach(group => {
            const type = group.moduleType as 'Knowledge' | 'Practical' | 'Workplace';
            if (stats[type]) {
                stats[type].total += group.items.length;
                stats[type].logged += group.items.filter(i => curriculumLogs.some(l => l.topicId === i.id)).length;
            }
        });
        return stats;
    }, [groupedCurriculum, curriculumLogs]);

    // RESOLVED MERGE LOGIC: Ensures case-insensitive 'dropped' or 'withdrawn' status takes precedence
    const enrolledLearners = useMemo(() => {
        const merged: DashboardLearner[] = [];

        liveEnrollments.forEach(enrollment => {
            const profile = learners.find(l => l.id === enrollment.learnerId || l.learnerId === enrollment.learnerId);
            if (profile?.fullName && profile?.idNumber) {
                const profileStat = String(profile.status || '').toLowerCase();
                const enrollStat = String(enrollment.status || '').toLowerCase();
                const isDroppedStatus = ['dropped', 'withdrawn'].includes(profileStat) || ['dropped', 'withdrawn'].includes(enrollStat);

                merged.push({
                    ...profile,
                    ...enrollment,
                    status: isDroppedStatus
                        ? (profileStat === 'dropped' || profileStat === 'withdrawn' ? profile.status : enrollment.status || 'dropped')
                        : (enrollment.status || profile.status || 'active'),
                    enrollmentId: enrollment.id,
                    learnerId: profile.id
                } as DashboardLearner);
            }
        });

        learners.forEach(profile => {
            if (profile.cohortId === cohort.id && !merged.some(m => m.learnerId === profile.id) && profile.fullName && profile.idNumber) {
                merged.push({ ...profile, enrollmentId: profile.id, learnerId: profile.id } as DashboardLearner);
            }
        });
        return merged.sort((a, b) => String(a.fullName || '').localeCompare(String(b.fullName || '')));
    }, [learners, liveEnrollments, cohort.id]);

    const activeCount = enrolledLearners.filter(l => {
        const st = String(l.status || '').toLowerCase();
        return st !== 'dropped' && st !== 'withdrawn' && !l.isArchived;
    }).length;

    // UNIVERSAL ATTENDANCE ENGINE
    useEffect(() => {
        if (!cohort?.id) return;
        const updateCache = (key: string, data: any[]) => {
            const current = qctoDataCache.get(cohort.id) || {};
            qctoDataCache.set(cohort.id, { ...current, [key]: data });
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

    const dailyRegisters = useMemo(() => {
        const unifiedMap = new Map<string, any>();

        rawAttendance.forEach(record => {
            if (record.presentLearners || record.absentLearners) {
                unifiedMap.set(record.id, {
                    id: record.id,
                    date: record.date || 'Unknown',
                    expectedDuration: record.expectedDuration || 0,
                    presentLearners: record.presentLearners || [],
                    absentLearners: record.absentLearners || [],
                    partialLearners: record.partialLearners || []
                });
            } else if (record.learnerId && record.date) {
                const dateKey = `eco_${record.date}`;
                if (!unifiedMap.has(dateKey)) {
                    unifiedMap.set(dateKey, {
                        id: dateKey,
                        date: record.date,
                        expectedDuration: record.hoursCredited ? record.hoursCredited * 60 : 480,
                        presentLearners: [],
                        absentLearners: [],
                        partialLearners: []
                    });
                }
                const entry = unifiedMap.get(dateKey);
                const status = String(record.status).toLowerCase();

                if (status.includes('present')) entry.presentLearners.push(record.learnerId);
                else if (status.includes('absent')) entry.absentLearners.push(record.learnerId);
                else if (status.includes('partial')) entry.partialLearners.push(record.learnerId);
            }
        });

        rawAttendanceLogs.forEach(log => {
            const dateStr = log.sessionDate ? log.sessionDate.split('T')[0] : log.createdAt?.split('T')[0] || 'Unknown';
            const recordsForLog = rawAttendanceRecords.filter(r => r.sessionId === log.id || r.date === dateStr);

            const present: string[] = [];
            const absent: string[] = [];
            const partial: string[] = [];

            recordsForLog.forEach(r => {
                const status = String(r.status).toLowerCase();
                if (status.includes('present')) present.push(r.learnerId);
                else if (status.includes('absent')) absent.push(r.learnerId);
                else if (status.includes('partial')) partial.push(r.learnerId);
            });

            unifiedMap.set(log.id, {
                id: log.id,
                date: dateStr,
                expectedDuration: log.expectedDuration || 0,
                presentLearners: present,
                absentLearners: absent,
                partialLearners: partial,
                sessionTitle: log.sessionTitle,
                sessionZoomLink: log.sessionZoomLink
            });
        });

        const unifiedArray = Array.from(unifiedMap.values());
        unifiedArray.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

        return unifiedArray;
    }, [rawAttendance, rawAttendanceLogs, rawAttendanceRecords]);

    const rosterAttendanceMap = useMemo(() => {
        const map = new Map<string, { attended: number; total: number; pct: number }>();
        const totalSessions = dailyRegisters.length;

        enrolledLearners.forEach(l => {
            if (l.id) map.set(l.id, { attended: 0, total: totalSessions, pct: 0 });
            if (l.idNumber) map.set(l.idNumber, { attended: 0, total: totalSessions, pct: 0 });
        });

        dailyRegisters.forEach(reg => {
            const present = reg.presentLearners || [];
            present.forEach((identifier: string) => {
                if (map.has(identifier)) {
                    map.get(identifier)!.attended += 1;
                }
            });
        });

        const finalMap = new Map<string, { attended: number; total: number; pct: number }>();
        enrolledLearners.forEach(l => {
            const byId = map.get(l.id)?.attended || 0;
            const byIdNum = l.idNumber ? (map.get(l.idNumber)?.attended || 0) : 0;
            const bestAtt = Math.max(byId, byIdNum);

            finalMap.set(l.idNumber || l.id, {
                attended: bestAtt,
                total: totalSessions,
                pct: totalSessions > 0 ? Math.round((bestAtt / totalSessions) * 100) : 0
            });
        });

        return finalMap;
    }, [dailyRegisters, enrolledLearners]);

    const cohortDemographics = useMemo(() => {
        let blackCount = 0, colouredCount = 0, indianCount = 0, whiteCount = 0, otherCount = 0;
        let youthCount = 0;

        enrolledLearners.forEach(l => {
            const eq = ((l as any).equityGroup || l.demographics?.equityCode || '').trim().toLowerCase();
            if (eq.includes('african') || eq === 'black' || eq === 'ba') blackCount++;
            else if (eq.includes('coloured') || eq === 'bc') colouredCount++;
            else if (eq.includes('indian') || eq === 'bi') indianCount++;
            else if (eq.includes('white') || eq === 'wh') whiteCount++;
            else otherCount++;

            let isYouth = true;
            if (l.idNumber && l.idNumber.length >= 6) {
                const yearNum = parseInt(l.idNumber.substring(0, 2), 10);
                const birthYear = yearNum > 30 ? 1900 + yearNum : 2000 + yearNum;
                const age = new Date().getFullYear() - birthYear;
                if (age > 35) isYouth = false;
            } else if ((l.demographics as any)?.youthStatus === 'N') {
                isYouth = false;
            }
            if (isYouth) youthCount++;
        });

        return { blackCount, colouredCount, indianCount, whiteCount, otherCount, youthCount, total: enrolledLearners.length };
    }, [enrolledLearners]);

    const attendanceHealth = useMemo(() => {
        let high = 0, mid = 0, low = 0;
        enrolledLearners.forEach(l => {
            const stats = rosterAttendanceMap.get(l.idNumber || l.id);
            const pct = stats ? stats.pct : 0;
            if (pct >= 75) high++;
            else if (pct >= 40) mid++;
            else low++;
        });
        return { high, mid, low, total: enrolledLearners.length };
    }, [enrolledLearners, rosterAttendanceMap]);

    // RESOLVED CASE-INSENSITIVE STATUS FILTERING
    const filteredLearners = useMemo(() => {
        return enrolledLearners.filter(learner => {
            const searchLower = searchTerm.toLowerCase().trim();
            const dbEmail = (learner.email || learner.demographics?.learnerEmailAddress || '').toLowerCase();
            const matchesSearch = !searchLower ||
                learner.fullName.toLowerCase().includes(searchLower) ||
                learner.idNumber.includes(searchLower) ||
                dbEmail.includes(searchLower);

            const statLower = String(learner.status || '').toLowerCase();
            const isDropped = statLower === 'dropped' || statLower === 'withdrawn';

            const matchesStatus = statusFilter === 'all' ||
                (statusFilter === 'active' && !isDropped) ||
                (statusFilter === 'dropped' && isDropped);

            const stats = rosterAttendanceMap.get(learner.idNumber || learner.id) || { attended: 0, total: dailyRegisters.length, pct: 0 };
            let matchesAttendance = true;
            if (attendanceFilter === 'high') matchesAttendance = stats.pct >= 75;
            else if (attendanceFilter === 'mid') matchesAttendance = stats.pct >= 40 && stats.pct < 75;
            else if (attendanceFilter === 'low') matchesAttendance = stats.pct < 40;

            return matchesSearch && matchesStatus && matchesAttendance;
        });
    }, [enrolledLearners, searchTerm, statusFilter, attendanceFilter, rosterAttendanceMap, dailyRegisters.length]);

    const filteredDailyRegisters = useMemo(() => {
        if (ledgerDates.length === 0) return dailyRegisters;
        return dailyRegisters.filter(reg => ledgerDates.includes(reg.date));
    }, [dailyRegisters, ledgerDates]);

    const handleAddLedgerDate = (e: React.ChangeEvent<HTMLInputElement>) => {
        const date = e.target.value;
        if (date && !ledgerDates.includes(date)) {
            setLedgerDates([...ledgerDates, date]);
            updatePaginationParams(1);
        }
    };

    const removeLedgerDate = (dateToRemove: string) => {
        setLedgerDates(ledgerDates.filter(d => d !== dateToRemove));
        updatePaginationParams(1);
    };

    const fetchSubmissions = async () => {
        try {
            const snap = await getDocs(query(collection(db, 'learner_submissions'), where('cohortId', '==', cohort.id)));
            const list = snap.docs.map(d => ({ id: d.id, ...d.data() }));
            setSubmissions(list);
            const cur = qctoDataCache.get(cohort.id) || {};
            qctoDataCache.set(cohort.id, { ...cur, submissions: list });
        } catch (e) { console.error('Error fetching submissions:', e); }
    };

    useEffect(() => {
        fetchSubmissions();
        const logsQ = query(collection(db, 'curriculum_logs'), where('cohortId', '==', cohort.id));
        const unsubLogs = onSnapshot(logsQ, (snap) => {
            const list = snap.docs.map(d => ({ id: d.id, ...d.data() }));
            setCurriculumLogs(list);
            const cur = qctoDataCache.get(cohort.id) || {};
            qctoDataCache.set(cohort.id, { ...cur, curriculumLogs: list });
        });
        const reportsQ = query(collection(db, 'session_reports'), where('cohortId', '==', cohort.id));
        const unsubReports = onSnapshot(reportsQ, (snap) => {
            const reps = snap.docs.map(d => ({ id: d.id, ...d.data() } as any));
            reps.sort((a, b) => new Date(b.dateLogged).getTime() - new Date(a.dateLogged).getTime());
            setSessionReports(reps);
            const cur = qctoDataCache.get(cohort.id) || {};
            qctoDataCache.set(cohort.id, { ...cur, sessionReports: reps });
        });
        return () => { unsubLogs(); unsubReports(); };
    }, [cohort.id]);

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
        const totalPages = Math.max(1, Math.ceil(filteredLearners.length / itemsPerPage));
        const safePage = Math.min(currentPage, totalPages);
        const start = (safePage - 1) * itemsPerPage;
        return filteredLearners.slice(start, start + itemsPerPage);
    }, [filteredLearners, currentPage, itemsPerPage]);

    const paginatedDailyRegisters = useMemo(() => {
        const totalPages = Math.max(1, Math.ceil(filteredDailyRegisters.length / itemsPerPage));
        const safePage = Math.min(currentPage, totalPages);
        const start = (safePage - 1) * itemsPerPage;
        return filteredDailyRegisters.slice(start, start + itemsPerPage);
    }, [filteredDailyRegisters, currentPage, itemsPerPage]);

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

    const handleDeleteCohortResponse = async (id: string) => {
        if (!window.confirm("Delete this survey response permanently?")) return;
        try {
            await deleteDoc(doc(db, 'survey_responses', id));
            toast.success("Response deleted successfully.");
        } catch {
            toast.error("Failed to delete response.");
        }
    };

    const handleCopySurveyLink = (surveyId: string) => {
        const publicUrl = `${window.location.origin}/survey/${surveyId}`;
        navigator.clipboard.writeText(publicUrl);
        toast.success("Public survey link copied to clipboard!");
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

    const toggleHistoryAccordion = (moduleCode: string) => { setExpandedHistoryModules(prev => { const next = new Set(prev); next.has(moduleCode) ? next.delete(moduleCode) : next.add(moduleCode); return next; }); };
    const toggleTopicSelection = (topicId: string) => { setSelectedTopics(prev => { const next = { ...prev }; next[topicId] ? delete next[topicId] : next[topicId] = globalCoveredDate; return next; }); };
    const handleIndividualDateChange = (topicId: string, newDate: string) => { setSelectedTopics(prev => ({ ...prev, [topicId]: newDate })); };
    const handleGlobalDateChange = (e: React.ChangeEvent<HTMLInputElement>) => { const newDate = e.target.value; setGlobalCoveredDate(newDate); setSelectedTopics(prev => { const next = { ...prev }; Object.keys(next).forEach(key => { next[key] = newDate; }); return next; }); };

    const handleSaveReport = async (planHtml: string, evidenceLinks: any[], isEdit: boolean, reportId?: string, sessionDateStr?: string) => {
        const finalDate = sessionDateStr || new Date().toISOString().split('T')[0];
        const finalTimestamp = `${finalDate}T12:00:00.000Z`;

        if (isEdit && reportId) {
            setIsLogging(true);
            try {
                const batch = writeBatch(db);

                batch.update(doc(db, 'session_reports', reportId), {
                    reportHtml: planHtml,
                    evidenceLinks,
                    dateLogged: finalTimestamp,
                    sessionDate: finalDate,
                    lastEditedAt: new Date().toISOString(),
                    lastEditedBy: user?.uid
                });

                const logsQ = query(collection(db, 'curriculum_logs'), where('sessionReportId', '==', reportId));
                const logsSnap = await getDocs(logsQ);
                logsSnap.forEach(logDoc => {
                    batch.update(logDoc.ref, {
                        coveredAt: finalDate
                    });
                });

                await batch.commit();
                toast.success("Session report updated successfully.");
                setShowAIModal(false);
                setEditingReport(null);
            } catch {
                toast.error("Failed to update report.");
            } finally {
                setIsLogging(false);
            }
        } else {
            const selectedTopicIds = Object.keys(selectedTopics);
            if (selectedTopicIds.length === 0) return;
            setShowAIModal(false);
            setIsLogging(true);
            try {
                const batch = writeBatch(db);
                const now = new Date();
                const reportRef = doc(collection(db, 'session_reports'));

                batch.set(reportRef, {
                    cohortId: cohort.id,
                    facilitatorId: user?.uid,
                    facilitatorName: user?.fullName,
                    facilitatorSignatureUrl: user?.signatureUrl || null,
                    dateLogged: finalTimestamp,
                    sessionDate: finalDate,
                    reportHtml: planHtml,
                    evidenceLinks,
                    topicsCovered: selectedTopicIds
                });

                selectedTopicIds.forEach(topicId => {
                    const itemDef = curriculumItems.find(i => i.id === topicId);
                    if (!itemDef) return;
                    const coveredDateStr = selectedTopics[topicId] || finalDate;

                    batch.set(doc(collection(db, 'curriculum_logs')), {
                        cohortId: cohort.id,
                        topicId: itemDef.id,
                        topicCode: itemDef.code,
                        topicTitle: itemDef.title,
                        moduleCode: itemDef.moduleCode,
                        moduleName: itemDef.moduleName,
                        moduleType: itemDef.moduleType,
                        coveredAt: coveredDateStr,
                        loggedAt: now.toISOString(),
                        deadlineAt: new Date(now.getTime() + (48 * 60 * 60 * 1000)).toISOString(),
                        loggedBy: user?.uid,
                        loggedByName: user?.fullName,
                        sessionReportId: reportRef.id,
                        acknowledgedBy: [],
                        penalizeLearners: []
                    });
                });

                await batch.commit();
                setSelectedTopics({});
                showStatusPopup('success', 'Topics Logged & Published', `Session Report saved and ${selectedTopicIds.length} topics published to Learners.`);
            } catch {
                showStatusPopup('error', 'Publish Failed', 'Failed to publish topics. Please check your connection and try again.');
            } finally {
                setIsLogging(false);
            }
        }
    };

    const assessmentStatsMap = useMemo(() => {
        const map = new Map<string, {
            assessmentId: string,
            title: string,
            writing: any[],
            pending: any[],
            graded: any[],
            learnerNamesWriting: string[]
        }>();

        submissions.forEach(s => {
            if (!['in_progress', 'submitted', 'graded', 'moderated'].includes(s.status)) return;

            if (!map.has(s.assessmentId)) {
                map.set(s.assessmentId, {
                    assessmentId: s.assessmentId,
                    title: s.title || 'Unknown Assessment',
                    writing: [], pending: [], graded: [], learnerNamesWriting: []
                });
            }

            const entry = map.get(s.assessmentId)!;

            if (s.status === 'in_progress') {
                entry.writing.push(s);
                const matchedLearner = enrolledLearners.find(l => l.learnerId === s.learnerId || l.id === s.learnerId || l.enrollmentId === s.enrollmentId);
                if (matchedLearner) entry.learnerNamesWriting.push(matchedLearner.fullName);
            } else if (s.status === 'submitted') {
                entry.pending.push(s);
            } else if (s.status === 'graded' || s.status === 'moderated') {
                entry.graded.push(s);
            }
        });

        return Array.from(map.values()).filter(e => e.writing.length > 0 || e.pending.length > 0);
    }, [submissions, enrolledLearners]);

    const filteredAssessments = useMemo(() => {
        if (assessmentFilter === 'writing') return assessmentStatsMap.filter(a => a.writing.length > 0);
        if (assessmentFilter === 'pending') return assessmentStatsMap.filter(a => a.pending.length > 0);
        return assessmentStatsMap;
    }, [assessmentStatsMap, assessmentFilter]);

    const totalWriting = assessmentStatsMap.reduce((acc, curr) => acc + curr.writing.length, 0);
    const totalPending = assessmentStatsMap.reduce((acc, curr) => acc + curr.pending.length, 0);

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
            await fetchSubmissions();
        } catch {
            toast.error("Failed to grant extra time.");
        } finally {
            setIsGrantingTime(false);
        }
    };

    const handleQCTOExport = async () => {
        if (!cohort || enrolledLearners.length === 0) { toast.error('Cannot export an empty cohort.'); return; }
        setIsExporting(true);
        try {
            const activeCampus = settings?.campuses?.find((c: any) => c.id === cohort.campusId) || settings?.campuses?.find((c: any) => c.isDefault) || settings?.campuses?.[0];
            const mainInstitutionName = settings?.institutionName || 'mLab_Southern_Africa';
            const rawSdpCode = activeCampus?.siteAccreditationNumber?.trim() || 'SDP_PENDING';
            const targetProgId = (cohort as any).programmeId || (cohort as any).qualificationId;
            const qualObj = programmes.find(p => p.id === targetProgId || (p as any).saqaId === targetProgId || (p as any).curriculumCode === targetProgId);
            const saqaId = String((qualObj as any)?.saqaId || targetProgId || '000000');
            const todayQCTO = formatQCTODate(new Date().toISOString());

            const headers = ["SDP Code", "Qualification Id", "National Id", "Learner Alternate ID", "Alternative Id Type", "Equity Code", "Nationality Code", "Home Language Code", "Gender Code", "Citizen Resident Status Code", "Socioeconomic Status Code", "Disability Status Code", "Disability Rating", "Immigrant Status", "Learner Last Name", "Learner First Name", "Learner Middle Name", "Learner Title", "Learner Birth Date", "Learner Home Address 1", "Learner Home Address 2", "Learner Home Address 3", "Learner Postal Address 1", "Learner Postal Address 2", "Learner Postal Address 3", "Learner Home Address Postal Code", "Learner Postal Address Post Code", "Learner Phone Number", "Learner Cell Phone Number", "Learner Fax Number", "Learner Email Address", "Province Code", "STATSSA Area Code", "POPI Act Agree", "POPI Act Date", "Expected Training Completion Date", "Statement of Results Status", "Statement of Results Issue Date", "Assessment Centre Code", "Learner Readiness for EISA Type Id", "FLC", "FLC Statement of result number", "Date Stamp"];

            const dataRows = [headers.map(createTextCell)];
            enrolledLearners.forEach(learner => {
                const d = learner.demographics || {};
                const names = (learner.fullName || '').trim().split(' ');
                const cleanDate = (v?: string) => { if (!v) return ''; const p = v.split('-'); if (p.length === 3) { if (p[0].length === 4) return `${p[0]}${p[1]}${p[2]}`; if (p[2].length === 4) return `${p[2]}${p[1]}${p[0]}`; } return v.replace(/-/g, ''); };
                dataRows.push([rawSdpCode, saqaId, learner.idNumber, d.learnerAlternateId || '', d.alternativeIdType || '533', d.equityCode || '', d.nationalityCode || (d.citizenResidentStatusCode === 'SA' ? 'SA' : 'O'), d.homeLanguageCode || '', d.genderCode || '', d.citizenResidentStatusCode || 'SA', d.socioeconomicStatusCode || '01', d.disabilityStatusCode || 'N', d.disabilityRating || '', d.immigrantStatus || '03', names.length > 1 ? names.pop() : '', names.join(' '), d.learnerMiddleName || '', d.learnerTitle || (d.genderCode === 'F' ? 'Ms' : 'Mr'), getDOBFromID(learner.idNumber), d.learnerHomeAddress1 || '', d.learnerHomeAddress2 || '', d.learnerHomeAddress3 || '', d.learnerPostalAddress1 || d.learnerHomeAddress1 || '', d.learnerPostalAddress2 || d.learnerHomeAddress2 || '', d.learnerPostalAddress3 || '', d.learnerHomeAddressPostalCode || '', d.learnerPostalAddressPostCode || d.learnerHomeAddressPostalCode || '', d.learnerPhoneNumber || learner.phone || '', d.learnerPhoneNumber || learner.phone || '', d.learnerFaxNumber || '', d.learnerEmailAddress || learner.email || '', d.provinceCode || '', d.statsaaAreaCode || (d as any).statssaAreaCode || '', d.popiActAgree === 'No' ? 'N' : 'Y', cleanDate(d.popiActDate) || todayQCTO, cleanDate(d.expectedTrainingCompletionDate) || formatQCTODate(cohort.endDate), d.statementOfResultsStatus || '02', (d.statementOfResultsStatus === '01') ? cleanDate(d.statementOfResultsIssueDate) : '', d.assessmentCentreCode || '', d.learnerReadinessForEISATypeId || '1', d.flc || '06', String(d.flcStatementOfResultNumber || ''), d.dateStamp || todayQCTO].map(createTextCell));
            });

            const wb = XLSX.utils.book_new();
            const wsI = XLSX.utils.aoa_to_sheet([["DETAILS: (COMPULSORY INFORMATION)"], ["Compiler:", user?.fullName || ''], ["Institution:", mainInstitutionName], ["Qualification:", String(qualObj?.name || 'Qualification Name Missing')], ["SAQA ID:", saqaId], ["SDP Code:", rawSdpCode], ["Total Learners:", enrolledLearners.length], ["Export Date:", new Date().toLocaleDateString()]].map(r => r.map(createTextCell)));
            XLSX.utils.book_append_sheet(wb, wsI, 'Instructions');
            XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(dataRows), 'Learner Enrolment and EISA');
            const fileName = `LEISA${todayQCTO}-${mainInstitutionName.replace(/[^a-zA-Z0-9]/g, '_')}.xlsx`;
            XLSX.writeFile(wb, fileName);
            toast.success(`Export successful: ${fileName}`);
        } catch { toast.error('Export failed. Check console for details.'); } finally { setIsExporting(false); }
    };

    const syncLearnerWorkbooks = async () => {
        setIsSyncing(true);
        try {
            const batch = writeBatch(db);
            const aRef = collection(db, 'assessments');
            const [snapA, snapS] = await Promise.all([
                getDocs(query(aRef, where('cohortIds', 'array-contains', cohort.id), where('status', 'in', ['active', 'scheduled']))),
                getDocs(query(aRef, where('cohortId', '==', cohort.id), where('status', 'in', ['active', 'scheduled']))),
            ]);
            const allAssessments = new Map<string, any>();
            snapA.docs.forEach(d => allAssessments.set(d.id, d));
            snapS.docs.forEach(d => allAssessments.set(d.id, d));

            if (allAssessments.size === 0) { setIsSyncing(false); return toast.info('No active assessments found to sync.'); }

            const activeLearnersToSync = enrolledLearners.filter(l => {
                const st = String(l.status || '').toLowerCase();
                return st !== 'dropped' && st !== 'withdrawn' && !l.isArchived;
            });

            let count = 0;
            for (const learner of activeLearnersToSync) {
                const enrolId = learner.enrollmentId || learner.id;
                const humanId = learner.learnerId || learner.id;
                for (const [astId, astDoc] of allAssessments.entries()) {
                    const exists = submissions.some(s => s.assessmentId === astId && s.cohortId === cohort.id && (s.learnerId === humanId));
                    if (!exists) {
                        const data = astDoc.data();
                        batch.set(doc(db, 'learner_submissions', `${cohort.id}_${humanId}_${astId}`), { learnerId: humanId, enrollmentId: enrolId, authUid: learner.authUid || learner.idNumber || humanId, qualificationName: learner.qualification?.name || '', assessmentId: astId, cohortId: cohort.id, title: data.title, type: data.type || 'formative', moduleNumber: data.moduleInfo?.moduleNumber || '', moduleType: data.moduleType || 'knowledge', status: 'not_started', answers: {}, assignedAt: new Date().toISOString(), totalMarks: data.totalMarks || 0, marks: 0, createdAt: new Date().toISOString() });
                        count++;
                    }
                }
            }
            if (count > 0) { await batch.commit(); await fetchSubmissions(); toast.success(`Generated ${count} missing workbook(s).`); }
            else toast.success('All active learners are synced.');
        } catch { toast.error('Sync failed.'); } finally { setIsSyncing(false); }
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

    const [facName, setFacName] = useState(cached.facName || 'Loading...');
    const [assName, setAssName] = useState(cached.assName || 'Loading...');
    const [modName, setModName] = useState(cached.modName || 'Loading...');

    useEffect(() => {
        if (!cohort) return;
        getStaffName(cohort.facilitatorId).then((name) => {
            setFacName(name);
            const cur = qctoDataCache.get(cohort.id) || {};
            qctoDataCache.set(cohort.id, { ...cur, facName: name });
        });
        getStaffName(cohort.assessorId).then((name) => {
            setAssName(name);
            const cur = qctoDataCache.get(cohort.id) || {};
            qctoDataCache.set(cohort.id, { ...cur, assName: name });
        });
        getStaffName(cohort.moderatorId).then((name) => {
            setModName(name);
            const cur = qctoDataCache.get(cohort.id) || {};
            qctoDataCache.set(cohort.id, { ...cur, modName: name });
        });
    }, [cohort]);

    const handleConfirmDrop = async (data: { date: string, reason: string, notes: string, evidenceUrl: string, resignationUrl: string }) => {
        if (!learnerToDrop) return;
        try {
            const batch = writeBatch(db);

            const routingId = learnerToDrop.enrollmentId || learnerToDrop.id;
            const enrollRef = doc(db, 'enrollments', routingId);

            batch.update(enrollRef, {
                status: 'dropped',
                exitDate: data.date,
                exitReasonCategory: data.reason,
                exitNotes: data.notes,
                exitEvidenceUrl: data.evidenceUrl,
                resignationLetterUrl: data.resignationUrl,
                updatedAt: new Date().toISOString()
            });

            const learnersRef = collection(db, 'learners');
            const q = query(learnersRef, where("idNumber", "==", learnerToDrop.idNumber));
            const snapshot = await getDocs(q);

            if (!snapshot.empty) {
                const actualLearnerDoc = snapshot.docs[0];
                const learnerRef = doc(db, 'learners', actualLearnerDoc.id);

                batch.update(learnerRef, {
                    status: 'dropped',
                    updatedAt: new Date().toISOString()
                });
            } else {
                console.warn(`Could not find base learner document for ID: ${learnerToDrop.idNumber}. Continuing with enrollment update.`);
            }

            await batch.commit();

            toast.success(`${learnerToDrop.fullName} has been officially withdrawn.`);

            if (useStore.getState().fetchLearners) {
                useStore.getState().fetchLearners(true);
            }

            setLearnerToDrop(null);
        } catch (err: any) {
            console.error("Error in handleConfirmDrop:", err);
            toast.error(err.message || 'Failed to complete withdrawal process.');
            throw err;
        }
    };

    const placedCount = enrolledLearners.filter(l => l.employerId && employers.find(e => e.id === l.employerId)).length;
    const pendingTotal = submissions.filter(s => s.status === 'submitted').length;
    const selectedTopicCount = Object.keys(selectedTopics).length;

    const activeRetentionPct = cohortDemographics.total > 0 ? Math.round((activeCount / cohortDemographics.total) * 100) : 0;
    const highAttendancePct = attendanceHealth.total > 0 ? Math.round((attendanceHealth.high / attendanceHealth.total) * 100) : 0;
    const youthPct = cohortDemographics.total > 0 ? Math.round((cohortDemographics.youthCount / cohortDemographics.total) * 100) : 0;
    const placementPct = activeCount > 0 ? Math.round((placedCount / activeCount) * 100) : 0;
    const aciCount = cohortDemographics.blackCount + cohortDemographics.colouredCount + cohortDemographics.indianCount;
    const aciPct = cohortDemographics.total > 0 ? Math.round((aciCount / cohortDemographics.total) * 100) : 0;

    // CALENDAR GENERATOR LOGIC
    const calendarGrid = useMemo(() => {
        const startDay = calendarMonth.day();
        const diff = startDay === 0 ? 6 : startDay - 1;
        const startGrid = calendarMonth.clone().subtract(diff, 'days');

        const endOfMonth = calendarMonth.clone().endOf('month');
        const endDay = endOfMonth.day();
        const endDiff = endDay === 0 ? 0 : 7 - endDay;
        const endGrid = endOfMonth.clone().add(endDiff, 'days');

        const grid = [];
        let curr = startGrid.clone();
        while (curr.isSameOrBefore(endGrid)) {
            grid.push(curr.clone());
            curr.add(1, 'day');
        }
        return grid;
    }, [calendarMonth]);

    const calendarDataMap = useMemo(() => {
        const map = new Map();

        holidays.forEach(h => map.set(h, { isHoliday: true }));

        if (cohort?.recessPeriods) {
            cohort.recessPeriods.forEach((p: any) => {
                let curr = moment(p.start);
                const end = moment(p.end);
                if (!curr.isValid() || !end.isValid()) return;
                let failsafe = 0;
                while (curr.isSameOrBefore(end) && failsafe < 60) {
                    const dStr = curr.format('YYYY-MM-DD');
                    map.set(dStr, { ...(map.get(dStr) || {}), isRecess: true, label: p.reason || 'Recess' });
                    curr.add(1, 'day');
                    failsafe++;
                }
            });
        }

        dailyRegisters.forEach(h => {
            if (!h.date) return;
            const dStr = moment(h.date).format('YYYY-MM-DD');
            const existing = map.get(dStr) || {};
            existing.hasRegister = true;
            existing.present = (existing.present || 0) + (h.presentLearners?.length || 0);
            existing.absent = (existing.absent || 0) + (h.absentLearners?.length || 0);
            map.set(dStr, existing);
        });

        cohortLeaves.forEach(l => {
            if (!l.startDate && !l.dateAffected) return;
            let curr = moment(l.startDate || l.dateAffected);
            const end = moment(l.endDate || l.dateAffected);
            if (!curr.isValid() || !end.isValid()) return;
            let failsafe = 0;
            while (curr.isSameOrBefore(end) && failsafe < 60) {
                const dStr = curr.format('YYYY-MM-DD');
                const existing = map.get(dStr) || {};
                existing.leaves = (existing.leaves || 0) + 1;
                if (l.status === 'Pending') existing.pendingLeaves = (existing.pendingLeaves || 0) + 1;
                map.set(dStr, existing);
                curr.add(1, 'day');
                failsafe++;
            }
        });

        return map;
    }, [dailyRegisters, holidays, cohort, cohortLeaves]);

    return (
        <div className="cdp-layout">
            <ToastContainer toasts={toast.toasts} onClose={toast.closeToast} />

            {modalConfig.isOpen && createPortal(
                <div style={{ position: 'relative', zIndex: 999999 }}>
                    <StatusModal type={modalConfig.type} title={modalConfig.title} message={modalConfig.message} onClose={() => setModalConfig(p => ({ ...p, isOpen: false }))} />
                </div>,
                document.body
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

            {learnerToDrop && (
                <LearnerDropoutModal
                    learner={learnerToDrop}
                    onClose={() => setLearnerToDrop(null)}
                    onConfirm={handleConfirmDrop}
                />
            )}

            <AILessonPlanModal
                isOpen={showAIModal || !!editingReport}
                onClose={() => { setShowAIModal(false); setEditingReport(null); }}
                onSave={handleSaveReport}
                onShowStatus={showStatusPopup}
                selectedTopics={selectedTopics}
                curriculumItems={activeProgramme ? curriculumItems : []}
                activeProgramme={activeProgramme}
                cohort={cohort}
                user={user}
                existingReport={editingReport}
            />

            <StipendExportModal
                isOpen={isStipendModalOpen}
                onClose={() => setIsStipendModalOpen(false)}
                cohortId={cohort?.id || ''}
                cohortName={cohort?.name || 'Cohort'}
                learners={enrolledLearners.filter(l => {
                    const st = String(l.status || '').toLowerCase();
                    return st !== 'dropped' && st !== 'withdrawn';
                })}
                attendanceMode="qcto"
                initialMonth={calendarMonth.format('YYYY-MM')}
            />

            <ZoomAttendanceDropZone
                isOpen={isDropZoneOpen}
                onClose={() => setIsDropZoneOpen(false)}
                cohort={cohort}
                enrolledLearners={enrolledLearners}
            />

            <Sidebar role={user?.role} currentNav="cohorts" setCurrentNav={nav => navigate(isAdmin ? `/admin?tab=${nav}` : `/${user?.role}`)} onLogout={() => navigate('/login')} />

            <main className="cdp-main" style={{ background: 'var(--do-canvas)' }}>
                <div className="do-page do-reg-page" style={{ padding: '1.5rem 2rem 3rem' }}>

                    {/* ── LAYER 1 · HERO ── */}
                    <header className="do-hero">
                        <div className="do-hero__left">
                            <div className="do-hero__icon"><Users size={28} /></div>
                            <div>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 4 }}>
                                    <button type="button" onClick={handleBack} className="do-hero__back">
                                        <ChevronLeft size={13} /> {isAdmin ? 'Back to Dashboard' : 'Back'}
                                    </button>
                                    <span className="do-hero__eyebrow" style={{ margin: 0 }}>Cohort Overview · QCTO</span>
                                </div>
                                <h1 className="do-hero__title">{cohort.name}</h1>
                                <p className="do-hero__sub">
                                    {cohort.startDate} — {cohort.endDate} · {activeProgramme?.name || 'Accredited QCTO Qualification'}
                                </p>
                            </div>
                        </div>

                        <div className="do-hero__right">
                            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                                {(isAdmin || isFacilitator) && (
                                    <>
                                        <button type="button" className="do-btn do-btn--hero-ghost" onClick={handleQCTOExport} disabled={isExporting}>
                                            {isExporting ? <Loader2 size={13} className="spin" /> : <DownloadCloud size={13} />} Export LEISA
                                        </button>
                                        <button type="button" className="do-btn do-btn--accent" onClick={syncLearnerWorkbooks} disabled={isSyncing}>
                                            {isSyncing ? <Loader2 size={13} className="spin" /> : <RefreshCcw size={13} />} Sync Workbooks
                                        </button>
                                    </>
                                )}
                                <NotificationBell />
                            </div>
                            <span className={`do-pill ${cohort.isArchived ? '' : 'is-ok'}`}>
                                {cohort.isArchived ? 'Archived' : <><CheckCircle2 size={12} /> Active Class ({activeCount} Learners)</>}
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
                            {showKPIs ? <><ChevronUp size={13} /> Hide Performance Insights</> : <><ChevronDown size={13} /> Show Performance Insights</>}
                        </button>
                    </div>

                    {/* ── LAYER 2 · KPI CARDS ── */}
                    {showKPIs && (
                        <section className="do-actions" style={{ marginTop: 0 }} aria-label="Cohort Performance Insights">
                            <CohortStatCard
                                index={0}
                                tone="ok"
                                icon={<Users size={18} />}
                                label="Active Learners"
                                status={`${activeRetentionPct}% retention`}
                                value={activeCount}
                                pct={activeRetentionPct}
                                ofText={`of ${cohortDemographics.total} enrolled`}
                                hint={`${cohortDemographics.total - activeCount} withdrawn / archived`}
                            />
                            <CohortStatCard
                                index={1}
                                tone={highAttendancePct >= 75 ? 'ok' : highAttendancePct >= 40 ? 'warn' : 'crit'}
                                icon={<UserCheck size={18} />}
                                label="Attendance Health"
                                status={`${highAttendancePct}% high`}
                                value={attendanceHealth.high}
                                pct={highAttendancePct}
                                ofText="learners ≥ 75%"
                                hint={`${attendanceHealth.mid} moderate · ${attendanceHealth.low} critical (<40%)`}
                            />
                            <CohortStatCard
                                index={2}
                                tone="info"
                                icon={<Briefcase size={18} />}
                                label="Workplace Placements"
                                status={`${placementPct}% placed`}
                                value={placedCount}
                                pct={placementPct}
                                ofText={`of ${activeCount} active`}
                                hint={`${aciPct}% ACI · ${youthPct}% Youth (<35 yrs)`}
                            />
                        </section>
                    )}

                    {/* ── DELIVERY TEAM & TIMELINE STRIP ── */}
                    <div className="do-strip" style={{ marginBottom: '1.25rem' }}>
                        <div className="do-cell do-t-info">
                            <span className="do-cell__icon"><Calendar size={18} /></span>
                            <span className="do-cell__body">
                                <span className="do-cell__label">Cohort Timeline</span>
                                <span className="do-cell__figure"><span className="do-cell__value" style={{ fontSize: '0.95rem' }}>{cohort.startDate}</span></span>
                                <span className="do-cell__hint">Ends {cohort.endDate}</span>
                            </span>
                        </div>
                        <div className="do-cell do-t-ok">
                            <span className="do-cell__icon"><Users size={18} /></span>
                            <span className="do-cell__body">
                                <span className="do-cell__label">Facilitator</span>
                                <span className="do-cell__figure"><span className="do-cell__value" style={{ fontSize: '0.95rem' }}>{facName}</span></span>
                                <span className="do-cell__hint">Primary Instructor</span>
                            </span>
                        </div>
                        <div className="do-cell do-t-warn">
                            <span className="do-cell__icon"><Award size={18} /></span>
                            <span className="do-cell__body">
                                <span className="do-cell__label">Assessor</span>
                                <span className="do-cell__figure"><span className="do-cell__value" style={{ fontSize: '0.95rem' }}>{assName}</span></span>
                                <span className="do-cell__hint">Grading & Evaluation · {pendingTotal} pending</span>
                            </span>
                        </div>
                        <div className="do-cell do-t-violet">
                            <span className="do-cell__icon"><ShieldCheck size={18} /></span>
                            <span className="do-cell__body">
                                <span className="do-cell__label">Moderator</span>
                                <span className="do-cell__figure"><span className="do-cell__value" style={{ fontSize: '0.95rem' }}>{modName}</span></span>
                                <span className="do-cell__hint">Internal Quality Assurance</span>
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
                                        <span className="do-card__icon">
                                            <BookOpen size={17} />
                                        </span>
                                        <div>
                                            <h3 className="do-acc-trigger__title">Assessment Operations Center</h3>
                                            <span className="do-acc-trigger__sub">
                                                Real-time exam invigilation, clock extensions & marking queue
                                            </span>
                                        </div>
                                    </div>

                                    <div className="do-acc-trigger__right">
                                        <span className="do-chip">{assessmentStatsMap.length} Active</span>
                                        <span className="do-acc-cue">
                                            {isAssessmentsExpanded ? (
                                                <>Close Panel <ChevronUp size={13} /></>
                                            ) : (
                                                <>Open Command Queue <ChevronDown size={13} /></>
                                            )}
                                        </span>
                                    </div>
                                </button>

                                {/* 3-Tile Interactive Triage Bar */}
                                <div className="do-ops-grid">
                                    <button
                                        type="button"
                                        className={`do-ops-tile ${totalWriting > 0 ? 'do-t-crit' : 'do-t-neutral'}`}
                                        onClick={() => {
                                            setAssessmentFilter('writing');
                                            setIsAssessmentsExpanded(true);
                                        }}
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
                                        onClick={() => {
                                            setAssessmentFilter('pending');
                                            setIsAssessmentsExpanded(true);
                                        }}
                                    >
                                        <div className="do-ops-tile__top">
                                            <span className="do-ops-tile__label">
                                                <Clock size={12} /> Grading Queue
                                            </span>
                                            <span className={`do-status ${totalPending > 0 ? 'do-t-warn' : 'do-t-ok'}`}>
                                                {pendingExams.length} Module{pendingExams.length !== 1 ? 's' : ''}
                                            </span>
                                        </div>
                                        <div className="do-ops-tile__main">
                                            <span className="do-ops-tile__num">{totalPending} Pending</span>
                                            <span className="do-ops-tile__cta">Review & Grade →</span>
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
                                        onClick={() => {
                                            setAssessmentFilter('all');
                                            setIsAssessmentsExpanded(!isAssessmentsExpanded);
                                        }}
                                    >
                                        <div className="do-ops-tile__top">
                                            <span className="do-ops-tile__label">
                                                <Layers size={12} /> Full Assessment Roster
                                            </span>
                                            <span className="do-status do-t-info">Active</span>
                                        </div>
                                        <div className="do-ops-tile__main">
                                            <span className="do-ops-tile__num">{assessmentStatsMap.length} Modules</span>
                                            <span className="do-ops-tile__cta">
                                                {isAssessmentsExpanded ? 'Collapse ↑' : 'Inspect All ↓'}
                                            </span>
                                        </div>
                                        <span className="do-ops-tile__sub">
                                            Click any tile above to jump directly to filtered queue
                                        </span>
                                    </button>
                                </div>

                                {/* Expanded Interactive Queue */}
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
                                                    <button
                                                        type="button"
                                                        onClick={() => setAssessmentSearch('')}
                                                        style={{ background: 'none', border: 'none', cursor: 'pointer', display: 'flex', padding: 0 }}
                                                    >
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
                                                        <div
                                                            key={exam.assessmentId}
                                                            className={`do-acc-panel ${isLive ? 'do-t-crit' : hasPending ? 'do-t-warn' : 'do-t-info'}`}
                                                        >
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
                                                                    {isLive && (
                                                                        <span className="do-status do-t-crit">
                                                                            <i className="do-dot" /> {exam.writing.length} Writing
                                                                        </span>
                                                                    )}
                                                                    {hasPending && (
                                                                        <span className="do-status do-t-warn">
                                                                            <Clock size={10} /> {exam.pending.length} Awaiting Marking
                                                                        </span>
                                                                    )}
                                                                    {exam.graded.length > 0 && (
                                                                        <span className="do-status do-t-ok">
                                                                            <CheckCircle2 size={10} /> {exam.graded.length} Graded
                                                                        </span>
                                                                    )}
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

                    {/* ── LAYER 3 · STICKY CONTROL DOCK (Tabs + Active Tab Toolbar) ── */}
                    <div ref={dockRef} className="do-sticky-dock">
                        <div className="do-att-tabs" role="tablist">
                            <button type="button" className={`do-att-tab ${activeTab === 'learners' ? 'is-active' : ''}`} onClick={() => setActiveTab('learners')}>
                                <Users size={14} /> Learner Roster <span className="do-chip">{enrolledLearners.length}</span>
                            </button>
                            <button type="button" className={`do-att-tab ${activeTab === 'curriculum' ? 'is-active' : ''}`} onClick={() => setActiveTab('curriculum')}>
                                <LayoutList size={14} /> Curriculum Tracker
                            </button>
                            <button type="button" className={`do-att-tab ${activeTab === 'calendar' ? 'is-active' : ''}`} onClick={() => setActiveTab('calendar')}>
                                <Calendar size={14} /> Calendar View
                            </button>
                            <button type="button" className={`do-att-tab ${activeTab === 'tracker' ? 'is-active' : ''}`} onClick={() => setActiveTab('tracker')}>
                                <UserCheck size={14} /> Attendance Tracker
                            </button>
                            <button type="button" className={`do-att-tab ${activeTab === 'surveys' ? 'is-active' : ''}`} onClick={() => setActiveTab('surveys')}>
                                <HelpCircle size={14} /> Surveys & Feedback <span className="do-chip">{cohortSurveyResponses.length}</span>
                            </button>
                            <button type="button" className={`do-att-tab ${activeTab === 'community' ? 'is-active' : ''}`} onClick={() => setActiveTab('community')}>
                                <MessagesSquare size={14} /> Cohort Community
                                {unreadCommunityCount > 0 && (
                                    <span className="do-att-badge">{unreadCommunityCount > 99 ? '99+' : unreadCommunityCount}</span>
                                )}
                            </button>
                        </div>

                        {activeTab === 'learners' && (
                            <div className="do-toolbar">
                                <div className="do-toolbar__left" style={{ flex: 1 }}>
                                    <div className="do-field" style={{ flex: 1, minWidth: 220, maxWidth: 360 }}>
                                        <Search size={14} />
                                        <input
                                            type="text"
                                            placeholder="Search name, ID or email…"
                                            value={searchTerm}
                                            onChange={(e) => {
                                                setSearchTerm(e.target.value);
                                                updatePaginationParams(1);
                                            }}
                                            style={{ width: '100%' }}
                                        />
                                    </div>

                                    <div className="do-field">
                                        <Filter size={13} />
                                        <span>Status:</span>
                                        <select
                                            value={statusFilter}
                                            onChange={(e) => {
                                                setStatusFilter(e.target.value as any);
                                                updatePaginationParams(1);
                                            }}
                                        >
                                            <option value="all">All Applicants</option>
                                            <option value="active">Active Only</option>
                                            <option value="dropped">Withdrawn Only</option>
                                        </select>
                                    </div>

                                    <div className="do-field">
                                        <UserCheck size={13} />
                                        <span>Attendance:</span>
                                        <select
                                            value={attendanceFilter}
                                            onChange={(e) => {
                                                setAttendanceFilter(e.target.value as any);
                                                updatePaginationParams(1);
                                            }}
                                        >
                                            <option value="all">All Attendance Bands</option>
                                            <option value="high">High Compliance (75%+)</option>
                                            <option value="mid">Average Compliance (40% - 74%)</option>
                                            <option value="low">Critical Risk ({'< 40%'})</option>
                                        </select>
                                    </div>
                                </div>

                                <div className="do-toolbar__right">
                                    <div className="do-field">
                                        <span>Per page:</span>
                                        <select
                                            value={itemsPerPage}
                                            onChange={e => updatePaginationParams(1, Number(e.target.value))}
                                            aria-label="Learners per page"
                                        >
                                            {PAGE_SIZE_OPTIONS.map(opt => (
                                                <option key={opt} value={opt}>{opt}</option>
                                            ))}
                                        </select>
                                    </div>
                                    <span className="do-chip">{filteredLearners.length} Enrolled</span>
                                </div>
                            </div>
                        )}
                    </div>

                    {/* ─── TAB 1: LEARNER ROSTER (Internal Table Scroll + Pagination) ─── */}
                    {activeTab === 'learners' && (
                        <div className="do-panel do-panel--sticky-table">
                            <div className="do-panel__head">
                                <h3><Users size={16} /> Enrolled Learners</h3>
                                <span className="do-chip">{filteredLearners.length} record{filteredLearners.length !== 1 ? 's' : ''}</span>
                            </div>

                            <div className="do-table-scroll">
                                <table className="mlab-table">
                                    <thead>
                                        <tr>
                                            <th>Learner</th>
                                            <th>Workplace</th>
                                            <th>Module Progress</th>
                                            <th>Attendance</th>
                                            <th>Last Active</th>
                                            <th>Status</th>
                                            <th style={{ textAlign: 'right' }}>Actions</th>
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
                                            paginatedLearners.map(learner => {
                                                const statLower = String(learner.status || '').toLowerCase();
                                                const isDropped = statLower === 'dropped' || statLower === 'withdrawn';
                                                const routingId = learner.enrollmentId || learner.id;
                                                const learnerSubs = submissions.filter(s => s.enrollmentId === routingId || s.learnerId === learner.id);
                                                const pendingCount = learnerSubs.filter(s => s.status === 'submitted').length;
                                                const isPlaced = !!learner.employerId;

                                                const stats = rosterAttendanceMap.get(learner.idNumber || learner.id) || { attended: 0, total: dailyRegisters.length, pct: 0 };
                                                const learnerLogin = learner.lastLoginAt || null;

                                                return (
                                                    <tr
                                                        key={learner.id}
                                                        className={`do-reg-row ${isDropped ? 'do-t-crit' : 'do-t-ok'}`}
                                                        style={{ opacity: isDropped ? 0.65 : 1 }}
                                                    >
                                                        <td>
                                                            <div className="do-reg-learner">
                                                                <span className="do-reg-avatar">
                                                                    {learner.fullName.charAt(0)}
                                                                </span>
                                                                <div className="do-reg-learner__meta">
                                                                    <strong>{learner.fullName}</strong>
                                                                    <span style={{ fontFamily: 'monospace' }}>{learner.idNumber}</span>
                                                                    {!isDropped && pendingCount > 0 && (
                                                                        <span className="do-status do-t-warn" style={{ marginTop: 3, alignSelf: 'flex-start' }}>
                                                                            <Clock size={10} /> {pendingCount} marking pending
                                                                        </span>
                                                                    )}
                                                                </div>
                                                            </div>
                                                        </td>

                                                        <td>
                                                            {isPlaced
                                                                ? <span style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--do-ink)' }}>{employers.find(e => e.id === learner.employerId)?.name}</span>
                                                                : <span className="do-status do-t-neutral"><AlertCircle size={10} /> Pending</span>}
                                                        </td>

                                                        <td>
                                                            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                                                                <ModuleChip label="K" count={learnerSubs.filter(s => s.moduleType === 'knowledge' && s.status !== 'not_started').length} variant="k" />
                                                                <ModuleChip label="P" count={learnerSubs.filter(s => s.moduleType === 'practical' && s.status !== 'not_started').length} variant="p" />
                                                                <ModuleChip label="W" count={learnerSubs.filter(s => s.moduleType === 'workplace' && s.status !== 'not_started').length} variant="w" />
                                                            </div>
                                                        </td>

                                                        <td>
                                                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                                                <span className={`do-status ${stats.pct >= 75 ? 'do-t-ok' : stats.pct >= 40 ? 'do-t-warn' : 'do-t-crit'}`}>
                                                                    {stats.pct}%
                                                                </span>
                                                                <span style={{ fontSize: '0.78rem', color: 'var(--do-muted)', fontWeight: 600 }}>
                                                                    {stats.attended} / {stats.total}
                                                                </span>
                                                            </div>
                                                        </td>

                                                        <td>
                                                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.8rem', color: learnerLogin ? 'var(--do-ink)' : 'var(--do-muted)' }}>
                                                                <Clock size={12} />
                                                                <span style={{ fontWeight: learnerLogin ? 600 : 400 }}>{formatLastLogin(learnerLogin)}</span>
                                                            </div>
                                                        </td>

                                                        <td>
                                                            <span className={`do-status ${isDropped ? 'do-t-crit' : 'do-t-ok'}`}>
                                                                {isDropped ? 'Dropped' : 'Active'}
                                                            </span>
                                                        </td>

                                                        <td style={{ textAlign: 'right' }}>
                                                            <div style={{ display: 'inline-flex', justifyContent: 'flex-end', gap: 6, flexWrap: 'wrap' }}>
                                                                {isAdmin && !isDropped && (
                                                                    <button
                                                                        type="button"
                                                                        className={`do-btn do-btn--xs ${isPlaced ? 'do-btn--outline' : 'do-btn--ink'}`}
                                                                        onClick={() => setLearnerToPlace(learner)}
                                                                    >
                                                                        <Briefcase size={11} /> {isPlaced ? 'Reassign' : 'Place'}
                                                                    </button>
                                                                )}
                                                                <button
                                                                    type="button"
                                                                    className="do-btn do-btn--outline do-btn--xs"
                                                                    onClick={() => navigate(`/portfolio/${routingId}`, { state: { cohortId: cohort.id } })}
                                                                >
                                                                    <FolderOpen size={11} /> Portfolio
                                                                </button>
                                                                {isDropped ? (
                                                                    <button
                                                                        type="button"
                                                                        className="do-btn do-btn--outline do-btn--xs"
                                                                        onClick={() => setLearnerToDrop(learner)}
                                                                        title="View Withdrawal Details"
                                                                    >
                                                                        <FileText size={11} /> View Exit
                                                                    </button>
                                                                ) : (
                                                                    <button
                                                                        type="button"
                                                                        className="do-btn do-btn--crit do-btn--xs"
                                                                        onClick={() => setLearnerToDrop(learner)}
                                                                        title="Process Withdrawal / Dropout"
                                                                    >
                                                                        <UserMinus size={11} /> Withdraw
                                                                    </button>
                                                                )}
                                                            </div>
                                                        </td>
                                                    </tr>
                                                );
                                            })
                                        )}
                                    </tbody>
                                </table>
                            </div>

                            <TablePaginationBar
                                totalItems={filteredLearners.length}
                                currentPage={currentPage}
                                itemsPerPage={itemsPerPage}
                                onPageChange={(p) => updatePaginationParams(p)}
                                onPageSizeChange={(sz) => updatePaginationParams(1, sz)}
                                itemLabel="learners"
                            />
                        </div>
                    )}

                    {/* ─── TAB 2: CURRICULUM TRACKER ─── */}
                    {activeTab === 'curriculum' && (
                        <div style={{ marginTop: '1rem', paddingBottom: selectedTopicCount > 0 ? '80px' : '0' }}>
                            {activeProgramme && (
                                <div className="do-strip" style={{ marginBottom: '1.25rem' }}>
                                    <div className="do-cell do-t-ok">
                                        <span className="do-cell__icon"><BookOpen size={18} /></span>
                                        <span className="do-cell__body">
                                            <span className="do-cell__label">Knowledge Modules</span>
                                            <span className="do-cell__figure">
                                                <span className="do-cell__value">{moduleProgress.Knowledge.logged}</span>
                                                <span className="do-cell__of">/ {moduleProgress.Knowledge.total} topics</span>
                                            </span>
                                            <span className="do-cell__hint">
                                                {moduleProgress.Knowledge.total > 0 ? Math.round((moduleProgress.Knowledge.logged / moduleProgress.Knowledge.total) * 100) : 0}% covered
                                            </span>
                                        </span>
                                    </div>
                                    <div className="do-cell do-t-info">
                                        <span className="do-cell__icon"><Layers size={18} /></span>
                                        <span className="do-cell__body">
                                            <span className="do-cell__label">Practical Modules</span>
                                            <span className="do-cell__figure">
                                                <span className="do-cell__value">{moduleProgress.Practical.logged}</span>
                                                <span className="do-cell__of">/ {moduleProgress.Practical.total} skills</span>
                                            </span>
                                            <span className="do-cell__hint">
                                                {moduleProgress.Practical.total > 0 ? Math.round((moduleProgress.Practical.logged / moduleProgress.Practical.total) * 100) : 0}% covered
                                            </span>
                                        </span>
                                    </div>
                                    <div className="do-cell do-t-warn">
                                        <span className="do-cell__icon"><Briefcase size={18} /></span>
                                        <span className="do-cell__body">
                                            <span className="do-cell__label">Workplace Experience</span>
                                            <span className="do-cell__figure">
                                                <span className="do-cell__value">{moduleProgress.Workplace.logged}</span>
                                                <span className="do-cell__of">/ {moduleProgress.Workplace.total} activities</span>
                                            </span>
                                            <span className="do-cell__hint">
                                                {moduleProgress.Workplace.total > 0 ? Math.round((moduleProgress.Workplace.logged / moduleProgress.Workplace.total) * 100) : 0}% covered
                                            </span>
                                        </span>
                                    </div>
                                </div>
                            )}

                            <div className="do-panel">
                                <div className="do-panel__head">
                                    <h3><BookOpen size={16} /> {curriculumViewMode === 'blueprint' ? 'Curriculum Blueprint Tracker' : 'Past Session Reports & Traceability'}</h3>
                                    <div style={{ display: 'flex', gap: 6 }}>
                                        <button type="button" onClick={() => setCurriculumViewMode('blueprint')} className={`do-btn do-btn--xs ${curriculumViewMode === 'blueprint' ? 'do-btn--ink' : 'do-btn--outline'}`}>
                                            <CheckSquare size={12} /> Log New Topics
                                        </button>
                                        <button type="button" onClick={() => setCurriculumViewMode('history')} className={`do-btn do-btn--xs ${curriculumViewMode === 'history' ? 'do-btn--ink' : 'do-btn--outline'}`}>
                                            <Clock size={12} /> View Past Sessions
                                        </button>
                                    </div>
                                </div>

                                <div className="do-panel__body">
                                    {!activeProgramme ? (
                                        <div className="do-empty">No formal Qualification Blueprint is linked to this cohort.</div>
                                    ) : (
                                        <>
                                            {curriculumViewMode === 'blueprint' && (
                                                <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                                                    {Object.keys(groupedCurriculum).map(modCode => {
                                                        const group = groupedCurriculum[modCode];
                                                        const isOpen = expandedModules.has(modCode);
                                                        const totalItems = group.items.length;
                                                        const loggedItems = group.items.filter(i => curriculumLogs.some(l => l.topicId === i.id)).length;
                                                        const isComplete = loggedItems === totalItems && totalItems > 0;

                                                        return (
                                                            <div key={modCode} className="do-panel" style={{ borderTop: `3px solid ${isComplete ? 'var(--do-accent-deep)' : 'var(--do-ink)'}` }}>
                                                                <div className="do-panel__head" style={{ cursor: 'pointer' }} onClick={() => toggleModuleAccordion(modCode)}>
                                                                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                                                        <Layers size={15} />
                                                                        <h3>{modCode} · {group.moduleName}</h3>
                                                                    </div>
                                                                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                                                        <span className={`do-status ${isComplete ? 'do-t-ok' : 'do-t-info'}`}>
                                                                            {loggedItems} / {totalItems} Covered
                                                                        </span>
                                                                        {isOpen ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                                                                    </div>
                                                                </div>

                                                                {isOpen && (
                                                                    <div className="do-table-scroll">
                                                                        <table className="mlab-table">
                                                                            <thead>
                                                                                <tr>
                                                                                    <th style={{ width: '50px', textAlign: 'center' }}>Log</th>
                                                                                    <th>Topic / Activity</th>
                                                                                    <th style={{ width: '280px' }}>Status / Session Report</th>
                                                                                    <th style={{ width: '180px' }}>Engagement</th>
                                                                                </tr>
                                                                            </thead>
                                                                            <tbody>
                                                                                {group.items.map(item => {
                                                                                    const logRecord = curriculumLogs.find(log => log.topicId === item.id);
                                                                                    const isLogged = !!logRecord;
                                                                                    const isSelected = selectedTopics.hasOwnProperty(item.id);
                                                                                    const ackPct = activeCount > 0 ? Math.round(((logRecord?.acknowledgedBy?.length || 0) / activeCount) * 100) : 0;
                                                                                    const associatedReport = isLogged ? sessionReports.find(r => r.id === logRecord.sessionReportId) : null;

                                                                                    return (
                                                                                        <tr key={item.id} style={{ background: isLogged ? 'var(--do-accent-bg)' : isSelected ? 'var(--do-tint)' : undefined }}>
                                                                                            <td style={{ textAlign: 'center' }}>
                                                                                                {isLogged
                                                                                                    ? <CheckCircle size={17} color="var(--do-accent-deep)" style={{ margin: '0 auto' }} />
                                                                                                    : <input type="checkbox" checked={isSelected} onChange={() => toggleTopicSelection(item.id)} style={{ width: 15, height: 15, cursor: 'pointer' }} />}
                                                                                            </td>
                                                                                            <td>
                                                                                                <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                                                                                                    <strong style={{ fontSize: '0.84rem', color: 'var(--do-ink)' }}>{item.code ? `${item.code}: ` : ''}{item.title}</strong>
                                                                                                    <span style={{ fontFamily: 'var(--font-heading)', fontSize: '0.62rem', fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase', color: 'var(--do-muted)' }}>{item.moduleType}</span>
                                                                                                </div>
                                                                                            </td>
                                                                                            <td>
                                                                                                {isLogged ? (
                                                                                                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                                                                                        <span className="do-status do-t-ok">
                                                                                                            Covered {new Date(logRecord.coveredAt).toLocaleDateString('en-ZA', { month: 'short', day: 'numeric' })}
                                                                                                        </span>
                                                                                                        {associatedReport && (
                                                                                                            <button type="button" className="do-btn do-btn--outline do-btn--xs" onClick={() => setEditingReport(associatedReport)}>
                                                                                                                <Edit3 size={11} /> Edit Report
                                                                                                            </button>
                                                                                                        )}
                                                                                                    </div>
                                                                                                ) : isSelected ? (
                                                                                                    <input
                                                                                                        type="date"
                                                                                                        value={selectedTopics[item.id]}
                                                                                                        max={new Date().toISOString().split('T')[0]}
                                                                                                        onChange={(e) => handleIndividualDateChange(item.id, e.target.value)}
                                                                                                        style={{ padding: '4px 8px', border: '1px solid var(--do-line)', fontSize: '0.78rem' }}
                                                                                                    />
                                                                                                ) : <span className="do-status do-t-neutral">Pending</span>}
                                                                                            </td>
                                                                                            <td>
                                                                                                {isLogged ? (
                                                                                                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                                                                                                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.72rem', fontWeight: 700 }}>
                                                                                                            <span style={{ color: 'var(--do-muted)' }}>{logRecord?.acknowledgedBy?.length || 0} / {activeCount} ACKD</span>
                                                                                                            <span style={{ color: ackPct >= 80 ? 'var(--do-accent-deep)' : ackPct >= 50 ? '#b45309' : '#dc2626' }}>{ackPct}%</span>
                                                                                                        </div>
                                                                                                        <div style={{ height: 4, background: 'var(--do-line)', width: '100%' }}>
                                                                                                            <div style={{ height: '100%', width: `${ackPct}%`, background: ackPct >= 80 ? 'var(--do-accent-deep)' : ackPct >= 50 ? '#f59e0b' : '#dc2626' }} />
                                                                                                        </div>
                                                                                                    </div>
                                                                                                ) : <span style={{ color: 'var(--do-muted)' }}>—</span>}
                                                                                            </td>
                                                                                        </tr>
                                                                                    );
                                                                                })}
                                                                            </tbody>
                                                                        </table>
                                                                    </div>
                                                                )}
                                                            </div>
                                                        );
                                                    })}
                                                </div>
                                            )}

                                            {curriculumViewMode === 'history' && (
                                                <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                                                    {curriculumLogs.length === 0 ? (
                                                        <div className="do-empty">No topics have been logged for this cohort yet.</div>
                                                    ) : (
                                                        Object.keys(groupedHistoryLogs).sort().map(modCode => {
                                                            const logsInModule = groupedHistoryLogs[modCode];
                                                            const isOpen = expandedHistoryModules.has(modCode);
                                                            const moduleName = groupedCurriculum[modCode]?.moduleName || '';

                                                            return (
                                                                <div key={`hist-${modCode}`} className="do-panel">
                                                                    <div className="do-panel__head" style={{ cursor: 'pointer' }} onClick={() => toggleHistoryAccordion(modCode)}>
                                                                        <h3><Layers size={15} /> {modCode} · {moduleName}</h3>
                                                                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                                                            <span className="do-chip">{logsInModule.length} Topic{logsInModule.length !== 1 ? 's' : ''} Logged</span>
                                                                            {isOpen ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                                                                        </div>
                                                                    </div>
                                                                    {isOpen && (
                                                                        <div className="do-panel__body">
                                                                            {logsInModule.map(log => {
                                                                                const mappedLog = { id: log.id, title: log.topicTitle, moduleCode: log.moduleCode, dateLogged: log.coveredAt || log.dateLogged, notes: log.systemNote || "Session details available in full report.", presentLearnerIds: log.presentLearnerIds, absentLearnerIds: log.absentLearnerIds, acknowledgedBy: log.acknowledgedBy };
                                                                                return <CurriculumTraceabilityCard key={log.id} log={mappedLog} roster={enrolledLearners} />;
                                                                            })}
                                                                        </div>
                                                                    )}
                                                                </div>
                                                            );
                                                        })
                                                    )}
                                                </div>
                                            )}
                                        </>
                                    )}
                                </div>
                            </div>

                            {selectedTopicCount > 0 && createPortal(
                                <div style={{ position: 'fixed', bottom: 0, left: 0, right: 0, background: 'var(--do-ink)', borderTop: '3px solid var(--do-accent)', padding: '0.9rem 2rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '1rem', zIndex: 9999, boxShadow: 'var(--do-sh-3)' }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                                        <CheckCircle size={22} color="var(--do-accent)" />
                                        <div>
                                            <div style={{ fontFamily: 'var(--font-heading)', fontSize: '0.95rem', fontWeight: 700, color: 'var(--do-surface)', textTransform: 'uppercase', letterSpacing: '0.08em' }}>
                                                {selectedTopicCount} Topic{selectedTopicCount !== 1 ? 's' : ''} Selected
                                            </div>
                                            <div style={{ fontSize: '0.76rem', color: 'rgba(255,255,255,0.72)' }}>
                                                Learners will have 48 hours to acknowledge.
                                            </div>
                                        </div>
                                    </div>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                                        <div className="do-field">
                                            <span>Batch Date:</span>
                                            <input type="date" value={globalCoveredDate} max={new Date().toISOString().split('T')[0]} onChange={handleGlobalDateChange} />
                                        </div>
                                        <button type="button" className="do-btn do-btn--hero-ghost" onClick={() => setSelectedTopics({})}>Cancel</button>
                                        <button type="button" className="do-btn do-btn--accent" onClick={() => setShowAIModal(true)} disabled={isLogging}>
                                            {isLogging ? <Loader2 size={14} className="spin" /> : <Sparkles size={14} />} Generate Session Report
                                        </button>
                                    </div>
                                </div>,
                                document.body
                            )}
                        </div>
                    )}

                    {/* ─── TAB 3: CALENDAR VIEW WITH STIPEND EXPORT ─── */}
                    {activeTab === 'calendar' && (
                        <div className="do-panel" style={{ marginTop: '1rem' }}>
                            <div className="do-panel__head">
                                <h3><Calendar size={16} /> Cohort Attendance Calendar</h3>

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
                                <div style={{ display: 'flex', gap: 8, marginBottom: '1rem', flexWrap: 'wrap' }}>
                                    <span className="do-chip">{dailyRegisters.length} Total Sessions</span>
                                    <span className="do-status do-t-warn">{cohortLeaves.filter(l => l.status === 'Pending').length} Pending Leaves</span>
                                </div>

                                <div className="do-cal-weekdays">
                                    {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(d => (
                                        <div key={d}>{d}</div>
                                    ))}
                                </div>

                                <div className="do-cal-grid">
                                    {calendarGrid.map((day) => {
                                        const dateStr = day.format('YYYY-MM-DD');
                                        const isCurrentMonth = day.month() === calendarMonth.month();
                                        const isToday = dateStr === moment().format('YYYY-MM-DD');
                                        const data = calendarDataMap.get(dateStr);

                                        return (
                                            <div
                                                key={dateStr}
                                                className={`do-cal-cell ${isToday ? 'is-today' : ''} ${!isCurrentMonth ? 'is-outside' : ''}`}
                                                onClick={() => {
                                                    if (data?.hasRegister && cohort?.id) {
                                                        navigate(`/facilitator/attendance/${cohort.id}?date=${dateStr}`);
                                                    } else {
                                                        setLedgerDates(prev => prev.includes(dateStr) ? prev : [...prev, dateStr]);
                                                        setActiveTab('tracker');
                                                    }
                                                }}
                                            >
                                                <div className="do-cal-cell__head">
                                                    <span className={`do-cal-day ${isToday ? 'is-today' : ''}`}>{day.format('D')}</span>
                                                </div>

                                                {data && (
                                                    <div className="do-cal-tags">
                                                        {data.isHoliday && <span className="do-cal-tag do-t-info">Public Holiday</span>}
                                                        {data.isRecess && <span className="do-cal-tag do-t-violet">{data.label || 'Recess'}</span>}

                                                        {data.hasRegister && (
                                                            <>
                                                                <span className="do-cal-tag do-t-ok">{data.present} Present</span>
                                                                {data.absent > 0 && <span className="do-cal-tag do-t-crit">{data.absent} Absent</span>}
                                                            </>
                                                        )}

                                                        {data.leaves > 0 && (
                                                            <span className={`do-cal-tag ${data.pendingLeaves > 0 ? 'do-t-warn' : 'do-t-neutral'}`}>
                                                                <FileText size={10} /> {data.leaves} Leave{data.leaves !== 1 ? 's' : ''}
                                                            </span>
                                                        )}
                                                    </div>
                                                )}
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>
                        </div>
                    )}

                    {/* ─── TAB 4: ATTENDANCE LEDGER (Internal Table Scroll + Pagination) ─── */}
                    {activeTab === 'tracker' && (
                        <div className="do-panel do-panel--sticky-table">
                            <div className="do-panel__head">
                                <h3><History size={16} /> Historical Session Ledger</h3>

                                <div className="do-toolbar__right">
                                    <div className="do-field">
                                        <Calendar size={13} />
                                        <span>Filter Dates:</span>
                                        <input
                                            type="date"
                                            max={new Date().toISOString().split('T')[0]}
                                            onChange={handleAddLedgerDate}
                                        />
                                    </div>
                                    <button type="button" className="do-btn do-btn--ink" onClick={() => setIsDropZoneOpen(true)}>
                                        <UploadCloud size={14} /> Upload Zoom CSV
                                    </button>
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
                                    <button type="button" className="do-btn do-btn--crit do-btn--xs" onClick={() => { setLedgerDates([]); updatePaginationParams(1); }}>
                                        <XCircle size={11} /> Clear All
                                    </button>
                                </div>
                            )}

                            <div className="do-table-scroll">
                                {filteredDailyRegisters.length === 0 ? (
                                    <div className="do-empty">
                                        {ledgerDates.length > 0
                                            ? 'No attendance records match the selected dates.'
                                            : 'No attendance registers have been finalized for this cohort yet.'}
                                    </div>
                                ) : (
                                    <table className="mlab-table">
                                        <thead>
                                            <tr>
                                                <th>Session Date</th>
                                                <th>Expected Duration</th>
                                                <th>Total Captured</th>
                                                <th>Present (80%+)</th>
                                                <th>Short Hours</th>
                                                <th>Absent</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {paginatedDailyRegisters.map((reg) => {
                                                const presentCount = reg.presentLearners?.length || 0;
                                                const absentCount = reg.absentLearners?.length || 0;
                                                const partialCount = reg.partialLearners?.length || 0;
                                                const totalCaptured = presentCount + absentCount + partialCount;

                                                return (
                                                    <tr
                                                        key={reg.id}
                                                        onClick={() => navigate(`/facilitator/attendance/${cohort.id}?date=${reg.date}`)}
                                                        style={{ cursor: 'pointer' }}
                                                    >
                                                        <td style={{ fontWeight: 700, color: 'var(--do-ink)' }}>
                                                            {reg.date ? new Date(reg.date).toLocaleDateString('en-ZA', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }) : 'Unknown'}
                                                        </td>
                                                        <td>
                                                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: 'var(--do-muted)' }}>
                                                                <Clock size={13} /> {reg.expectedDuration || 0} mins
                                                            </span>
                                                        </td>
                                                        <td style={{ fontWeight: 700 }}>{totalCaptured} Learners</td>
                                                        <td><span className="do-status do-t-ok"><CheckCircle2 size={11} /> {presentCount}</span></td>
                                                        <td><span className="do-status do-t-warn"><AlertCircle size={11} /> {partialCount}</span></td>
                                                        <td><span className="do-status do-t-crit"><XCircle size={11} /> {absentCount}</span></td>
                                                    </tr>
                                                );
                                            })}
                                        </tbody>
                                    </table>
                                )}
                            </div>

                            <TablePaginationBar
                                totalItems={filteredDailyRegisters.length}
                                currentPage={currentPage}
                                itemsPerPage={itemsPerPage}
                                onPageChange={(p) => updatePaginationParams(p)}
                                onPageSizeChange={(sz) => updatePaginationParams(1, sz)}
                                itemLabel="sessions"
                            />
                        </div>
                    )}

                    {/* ─── TAB 5: SURVEYS & FEEDBACK (Internal Table Scroll + Pagination) ─── */}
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
                                                    updatePaginationParams(1);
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
                                                                <div style={{ fontWeight: 700, color: 'var(--do-ink)' }}>{resp.learnerName || 'Anonymous Participant'}</div>
                                                                <div style={{ fontSize: '0.75rem', color: 'var(--do-muted)' }}>{resp.learnerEmail || resp.learnerPhone || 'N/A'}</div>
                                                            </td>
                                                            <td style={{ fontWeight: 600 }}>{template?.title || resp.surveyId}</td>
                                                            <td>
                                                                {resp.isVerifiedRespondent
                                                                    ? <span className="do-status do-t-ok"><CheckCircle2 size={11} /> Verified</span>
                                                                    : <span className="do-status do-t-neutral">Unverified</span>}
                                                            </td>
                                                            <td style={{ textAlign: 'right' }}>
                                                                <div style={{ display: 'inline-flex', gap: 6 }}>
                                                                    <button type="button" className="do-btn do-btn--outline do-btn--xs" onClick={() => setViewingSurveyResponse({ response: resp, template })} title="View Submission Details">
                                                                        <Eye size={12} /> View
                                                                    </button>
                                                                    <button type="button" className="do-btn do-btn--crit do-btn--xs" onClick={() => handleDeleteCohortResponse(resp.id)} title="Delete Response">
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
                                    onPageChange={(p) => updatePaginationParams(p)}
                                    onPageSizeChange={(sz) => updatePaginationParams(1, sz)}
                                    itemLabel="responses"
                                />
                            </div>
                        </div>
                    )}

                    {/* ─── TAB 6: COHORT COMMUNITY ─── */}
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

            {/* MODAL: VIEW COHORT SURVEY RESPONSE DETAILS */}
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
        </div>
    );
};
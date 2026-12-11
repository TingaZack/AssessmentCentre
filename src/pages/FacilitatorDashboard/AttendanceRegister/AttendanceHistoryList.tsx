// src/components/FacilitatorPortal/AttendanceDashboard/AttendanceDashboard.tsx

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
    collection, query, where, getDocs
} from 'firebase/firestore';
import {
    FileText, Calendar, ArrowRight, AlertTriangle, History,
    Users, Search, Clock, CheckCircle, XCircle, ArrowRightCircle,
    DownloadCloud, Filter, BarChart2, Coffee, Target, MonitorPlay, Layers,
    ChevronLeft, ChevronRight, Plus, CheckCircle2, ClipboardCheck, Radio
} from 'lucide-react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { db } from '../../../lib/firebase';
import Loader from '../../../components/common/Loader/Loader';
import moment from 'moment';
import './AttendanceHistoryList.css';
import { useStore } from '../../../store/useStore';
import { StatusModal, type StatusType } from '../../../components/common/StatusModal/StatusModal';
import { useToast } from '../../../components/common/Toast/Toast';
import { StipendExportModal } from '../../../components/common/StipendExportModal/StipendExportModal';
import { FacilitatorLogLeaveModal } from '../../../components/common/FacilitatorLogLeaveModal/FacilitatorLogLeaveModal';

// ─── HELPER: TIMESTAMP-SAFE DATE EXTRACTOR ──────────────────────────────────
const extractDateString = (val: any): string => {
    if (!val) return '';
    if (typeof val === 'string') return val.split('T')[0];
    if (typeof val === 'object' && typeof val.seconds === 'number') {
        return moment(val.seconds * 1000).format('YYYY-MM-DD');
    }
    if (val instanceof Date) {
        return moment(val).format('YYYY-MM-DD');
    }
    return '';
};

const getLeaveDateMs = (req: any): number => {
    const val = req.startDate || req.dateAffected || req.createdAt;
    if (!val) return 0;
    if (typeof val === 'object' && typeof val.seconds === 'number') {
        return val.seconds * 1000;
    }
    const ms = new Date(val).getTime();
    return isNaN(ms) ? 0 : ms;
};

// ─── DASHBOARD OVERVIEW ARCHITECTURAL STAT CARD ─────────────────────────────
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

const AttendanceStatCard: React.FC<{
    index?: number;
    tone: Tone;
    icon: React.ReactNode;
    label: string;
    status: string;
    live?: boolean;
    value: number | string;
    pct: number;
    ofText?: string;
    hint: string;
    onClick?: () => void;
}> = ({ index = 0, tone, icon, label, status, live, value, pct, ofText, hint, onClick }) => {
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
                <span className="do-status">{live && <i className="do-dot" />}{status}</span>
            </span>

            <span className="do-card__figure">
                <span className="do-card__value">{typeof value === 'number' ? value.toLocaleString() : value}</span>
                {ofText && <span className="do-card__of">{ofText}</span>}
            </span>

            <SegmentedMeter pct={pct} value={numericVal} />

            <span className="do-card__foot">
                <span>{hint}</span>
                {onClick && <span className="do-card__go">View <ArrowRight size={12} /></span>}
            </span>
        </Tag>
    );
};

// ─── MAIN ATTENDANCE HISTORY & LOG LIST ──────────────────────────────────────
let cachedHistory: any[] | null = null;

export const AttendanceHistoryList: React.FC<{ facilitatorId?: string }> = ({ facilitatorId }) => {
    const navigate = useNavigate();
    const toast = useToast();
    const [searchParams, setSearchParams] = useSearchParams();

    const updateParam = (key: string, value: string) => {
        const params = new URLSearchParams(searchParams);
        if (value && value !== 'all') {
            params.set(key, value);
        } else {
            params.delete(key);
        }
        setSearchParams(params, { replace: true });
    };

    const activeTab = (searchParams.get('view') as 'registers' | 'leaves' | 'calendar') || 'registers';

    const selectedCohortId = searchParams.get('cohort') || '';
    const registerSearch = searchParams.get('date') || '';
    const leaveSearch = searchParams.get('leaveSearch') || '';
    const leaveStatusFilter = searchParams.get('leaveStatus') || 'all';
    const leaveTypeFilter = searchParams.get('leaveType') || 'all';

    const setActiveTab = (val: 'registers' | 'leaves' | 'calendar') => updateParam('view', val);

    const setSelectedCohortId = (val: string) => updateParam('cohort', val);
    const setRegisterSearch = (val: string) => updateParam('date', val);
    const setLeaveSearch = (val: string) => updateParam('leaveSearch', val);
    const setLeaveStatusFilter = (val: string) => updateParam('leaveStatus', val);
    const setLeaveTypeFilter = (val: string) => updateParam('leaveType', val);

    const user = useStore(s => s.user);
    const isAdmin = user?.role === 'admin' || (user as any)?.isSuperAdmin;

    const allCohorts = useStore(s => s.cohorts) || [];
    const allLearners = useStore(s => s.learners) || [];
    const fetchCohorts = useStore(s => s.fetchCohorts);

    useEffect(() => {
        if (allCohorts.length === 0 && fetchCohorts) {
            fetchCohorts();
        }
    }, [allCohorts.length, fetchCohorts]);

    const availableCohorts = useMemo(() => {
        if (isAdmin) return allCohorts;
        const targetId = facilitatorId || user?.uid;
        return allCohorts.filter(c =>
            c.facilitatorId === targetId ||
            c.supportFacilitatorId === targetId
        );
    }, [allCohorts, isAdmin, facilitatorId, user?.uid]);

    const [cohortEnrollments, setCohortEnrollments] = useState<any[]>([]);

    useEffect(() => {
        if (!selectedCohortId) {
            setCohortEnrollments([]);
            return;
        }
        let cancelled = false;
        getDocs(query(collection(db, 'enrollments'), where('cohortId', '==', selectedCohortId)))
            .then(snap => {
                if (!cancelled) {
                    setCohortEnrollments(snap.docs.map(d => ({ id: d.id, ...d.data() })));
                }
            })
            .catch(() => {
                if (!cancelled) setCohortEnrollments([]);
            });
        return () => { cancelled = true; };
    }, [selectedCohortId]);

    const activeCohortLearners = useMemo(() => {
        if (!selectedCohortId) return [];

        const isInactive = (stVal: any) => {
            const s = String(stVal || '').toLowerCase().trim();
            return (
                s.includes('drop') ||
                s.includes('withdrawn') ||
                s.includes('archiv') ||
                s === 'transferred' ||
                s === 'exit'
            );
        };

        const learnerByKey = new Map<string, any>();
        allLearners.forEach(l => {
            if (l.id) learnerByKey.set(String(l.id).trim(), l);
            if (l.idNumber) learnerByKey.set(String(l.idNumber).trim(), l);
            if ((l as any).learnerId) learnerByKey.set(String((l as any).learnerId).trim(), l);
            if ((l as any).authUid) learnerByKey.set(String((l as any).authUid).trim(), l);
        });

        const activeEnrols = cohortEnrollments.filter(e => !isInactive(e.status));
        if (activeEnrols.length > 0) {
            const seen = new Set<string>();
            const list: any[] = [];
            activeEnrols.forEach(enrol => {
                const derivedId = String(
                    enrol.learnerId ||
                    enrol.idNumber ||
                    (enrol.id.includes('_') ? enrol.id.split('_').slice(1).join('_') : enrol.id)
                ).trim();
                const matched =
                    learnerByKey.get(derivedId) ||
                    (enrol.idNumber ? learnerByKey.get(String(enrol.idNumber).trim()) : null) ||
                    (enrol.authUid ? learnerByKey.get(String(enrol.authUid).trim()) : null);
                if (matched?.isArchived || isInactive(matched?.status)) return;

                const dedupKey = String(matched?.idNumber || enrol.idNumber || derivedId).trim();
                if (!dedupKey || seen.has(dedupKey)) return;
                seen.add(dedupKey);

                list.push({
                    ...enrol,
                    ...(matched || {}),
                    id: matched?.id || derivedId,
                    idNumber: matched?.idNumber || enrol.idNumber || derivedId,
                    fullName: matched?.fullName || enrol.fullName || enrol.learnerName || enrol.userName || 'Unnamed Learner'
                });
            });
            return list;
        }

        return allLearners.filter(l => {
            if (l.isArchived || isInactive(l.status)) return false;
            return l.cohortId === selectedCohortId;
        });
    }, [allLearners, selectedCohortId, cohortEnrollments]);

    const [reconcileDate, setReconcileDate] = useState<string>('');
    const fetchFacilitatorLeaveRequests = useStore(s => s.fetchFacilitatorLeaveRequests);
    const leaveRequests = useStore(s => s.leaveRequests) || [];
    const isFetchingLeaves = useStore(s => s.isFetchingLeaves);
    const updateLeaveStatus = useStore(s => s.updateLeaveStatus);

    const [history, setHistory] = useState<any[]>(() => cachedHistory || []);
    const [loadingRegisters, setLoadingRegisters] = useState<boolean>(() => cachedHistory === null);
    const [error, setError] = useState<string | null>(null);

    const [liveKioskCount, setLiveKioskCount] = useState(0);
    const [holidays, setHolidays] = useState<string[]>([]);

    const [adminLeaves, setAdminLeaves] = useState<any[]>([]);
    const [loadingAdminLeaves, setLoadingAdminLeaves] = useState(false);
    const hasFetchedLeaves = useRef(false);

    const [calendarMonth, setCalendarMonth] = useState(moment().startOf('month'));
    const [isStipendModalOpen, setIsStipendModalOpen] = useState(false);
    const [isLogLeaveModalOpen, setIsLogLeaveModalOpen] = useState(false);

    const [modalConfig, setModalConfig] = useState<{
        isOpen: boolean;
        type: StatusType;
        title: string;
        message: string;
        confirmText?: string;
        onConfirm?: () => void;
        onCancel?: () => void;
    }>({ isOpen: false, type: 'info', title: '', message: '' });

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
        const fetchData = async () => {
            if (!user) return;

            if (cachedHistory === null) setLoadingRegisters(true);
            setError(null);

            try {
                let qHist;
                let qLogs;
                let qRecs;

                if (isAdmin) {
                    qHist = query(collection(db, 'attendance'));
                    qLogs = query(collection(db, 'attendance_logs'));
                    qRecs = query(collection(db, 'attendance_records'));
                } else {
                    const myCohortIds = availableCohorts.map(c => c.id);
                    if (myCohortIds.length > 0) {
                        const chunk = myCohortIds.slice(0, 10);
                        qHist = query(collection(db, 'attendance'), where('cohortId', 'in', chunk));
                        qLogs = query(collection(db, 'attendance_logs'), where('cohortId', 'in', chunk));
                        qRecs = query(collection(db, 'attendance_records'), where('cohortId', 'in', chunk));
                    } else {
                        qHist = query(collection(db, 'attendance'), where('cohortId', '==', 'NONE'));
                        qLogs = query(collection(db, 'attendance_logs'), where('cohortId', '==', 'NONE'));
                        qRecs = query(collection(db, 'attendance_records'), where('cohortId', '==', 'NONE'));
                    }
                }

                const [snap, logsSnap, recsSnap] = await Promise.all([
                    getDocs(qHist),
                    getDocs(qLogs),
                    getDocs(qRecs)
                ]);

                let fresh = snap.docs.map(d => {
                    const data = d.data();
                    const cleanDate = extractDateString(data.date);
                    return { id: d.id, ...data, date: cleanDate };
                });

                const recordsByCohortDate = new Map<string, { present: string[], partial: string[], excused: string[], absent: string[] }>();

                recsSnap.docs.forEach(d => {
                    const data = d.data();
                    const cleanDate = extractDateString(data.sessionDate || data.date || data.timestamp || data.checkInTime);
                    const targetCohort = data.cohortId || data.cohort_id;
                    if (!cleanDate || !targetCohort) return;

                    const key = `${targetCohort}_${cleanDate}`;
                    if (!recordsByCohortDate.has(key)) {
                        recordsByCohortDate.set(key, { present: [], partial: [], excused: [], absent: [] });
                    }
                    const entry = recordsByCohortDate.get(key)!;
                    const lId = data.learnerId || data.learner_id || data.idNumber;
                    const st = (data.status || '').toLowerCase();

                    if (['present', 'check_in', 'present_onsite'].includes(st)) {
                        if (lId && !entry.present.includes(lId)) entry.present.push(lId);
                    } else if (['partial', 'late'].includes(st)) {
                        if (lId && !entry.partial.includes(lId)) entry.partial.push(lId);
                    } else if (['excused_absent', 'excused'].includes(st)) {
                        if (lId && !entry.excused.includes(lId)) entry.excused.push(lId);
                    } else if (['absent', 'absent_unexcused', 'unexcused_absent'].includes(st)) {
                        if (lId && !entry.absent.includes(lId)) entry.absent.push(lId);
                    }
                });

                const logDocs: any[] = [];
                const logKeys = new Set<string>();

                logsSnap.docs.forEach(d => {
                    const data = d.data();
                    const cleanDate = extractDateString(data.sessionDate || data.date || data.createdAt);
                    const targetCohort = data.cohortId || data.cohort_id;
                    if (!cleanDate || !targetCohort) return;

                    const key = `${targetCohort}_${cleanDate}`;
                    logKeys.add(key);

                    const recData = recordsByCohortDate.get(key);
                    const presentLearners = recData?.present.length ? recData.present : Array(data.totalPresent || data.presentCount || 0).fill('present');
                    const partialLearners = recData?.partial || [];
                    const excusedLearners = recData?.excused || [];
                    const absentLearners = recData?.absent.length ? recData.absent : Array(data.totalAbsent || data.absentCount || 0).fill('absent');

                    logDocs.push({
                        id: d.id,
                        cohortId: targetCohort,
                        date: cleanDate,
                        presentLearners,
                        partialLearners,
                        excusedLearners,
                        absentLearners,
                        isBootcampLog: true,
                        proofs: data.proofs || {},
                        ...data
                    });
                });

                recordsByCohortDate.forEach((recData, key) => {
                    if (!logKeys.has(key)) {
                        const parts = key.split('_');
                        const cDate = parts.pop() || '';
                        const cId = parts.join('_');
                        logDocs.push({
                            id: `virtual_${key}`,
                            cohortId: cId,
                            date: cDate,
                            presentLearners: recData.present,
                            partialLearners: recData.partial,
                            excusedLearners: recData.excused,
                            absentLearners: recData.absent,
                            isBootcampLog: true
                        });
                    }
                });

                const existingKeys = new Set(fresh.map((r: any) => `${r.cohortId}_${r.date}`));
                logDocs.forEach(log => {
                    const key = `${log.cohortId}_${log.date}`;
                    if (!existingKeys.has(key)) {
                        fresh.push(log);
                        existingKeys.add(key);
                    }
                });

                fresh.sort((a: any, b: any) => new Date(b.date || 0).getTime() - new Date(a.date || 0).getTime());

                cachedHistory = fresh;
                setHistory(fresh);

                const todayStr = moment().format('YYYY-MM-DD');
                let qKiosk;
                if (isAdmin) {
                    qKiosk = query(collection(db, 'kiosk_sessions'), where('date', '==', todayStr), where('status', '==', 'active'));
                } else {
                    const myCohortIds = availableCohorts.map(c => c.id);
                    if (myCohortIds.length > 0) {
                        const chunk = myCohortIds.slice(0, 10);
                        qKiosk = query(collection(db, 'kiosk_sessions'), where('cohortId', 'in', chunk), where('date', '==', todayStr), where('status', '==', 'active'));
                    } else {
                        qKiosk = query(collection(db, 'kiosk_sessions'), where('cohortId', '==', 'NONE'));
                    }
                }
                const kioskSnap = await getDocs(qKiosk);
                setLiveKioskCount(kioskSnap.size);

            } catch (err: any) {
                console.error('Firestore Attendance Fetch Error:', err);
                setError(err.message);
            } finally {
                setLoadingRegisters(false);
            }
        };
        fetchData();
    }, [facilitatorId, isAdmin, user, availableCohorts]);

    useEffect(() => {
        if (activeTab === 'leaves' || activeTab === 'calendar') {
            if (isAdmin) {
                if (!hasFetchedLeaves.current) {
                    setLoadingAdminLeaves(true);
                }
                getDocs(collection(db, 'leave_requests')).then(snap => {
                    setAdminLeaves(snap.docs.map(d => ({ id: d.id, ...d.data() })));
                    hasFetchedLeaves.current = true;
                }).finally(() => setLoadingAdminLeaves(false));
            } else {
                const targetId = facilitatorId || user?.uid;
                if (targetId && leaveRequests.length === 0) {
                    fetchFacilitatorLeaveRequests(targetId);
                }
            }
        }
    }, [activeTab]);

    const displayedLeavesData = isAdmin ? adminLeaves : leaveRequests;
    const isLeavesLoading = isAdmin ? loadingAdminLeaves : isFetchingLeaves;

    const { pendingLeaveCount, approvedLeaveCount, declinedLeaveCount } = useMemo(() => {
        let pending = 0, approved = 0, declined = 0;
        displayedLeavesData.forEach(r => {
            if (r.status === 'Pending') pending++;
            else if (r.status === 'Approved') approved++;
            else if (r.status === 'Declined') declined++;
        });
        return { pendingLeaveCount: pending, approvedLeaveCount: approved, declinedLeaveCount: declined };
    }, [displayedLeavesData]);

    const filteredHistory = useMemo(() => {
        let data = history;
        if (selectedCohortId) data = data.filter(r => r.cohortId === selectedCohortId);
        if (registerSearch) data = data.filter(r => r.date === registerSearch);
        return data;
    }, [history, registerSearch, selectedCohortId]);

    const globalStats = useMemo(() => {
        if (history.length === 0) return null;
        let totalExpectedScans = 0, totalPresentScans = 0;

        history.forEach(reg => {
            const present = reg.presentLearners?.length || 0;
            const absent = reg.absentLearners?.length || 0;
            const dailyTotal = present + absent;
            if (dailyTotal > 0) {
                totalExpectedScans += dailyTotal;
                totalPresentScans += present;
            }
        });

        return {
            totalRegisters: history.length,
            globalAttendanceRate: totalExpectedScans > 0 ? Math.round((totalPresentScans / totalExpectedScans) * 100) : 0,
            pendingLeaves: pendingLeaveCount,
            activeKiosks: liveKioskCount
        };
    }, [history, pendingLeaveCount, liveKioskCount]);

    const cohortStats = useMemo(() => {
        if (!selectedCohortId) return null;
        const cohort = availableCohorts.find(c => c.id === selectedCohortId);
        if (!cohort || !cohort.startDate || !cohort.endDate) return null;

        const cohortRegisters = history.filter(r => r.cohortId === selectedCohortId);
        let totalWeekdays = 0, holidaysCount = 0, recessCount = 0;

        const start = moment(cohort.startDate);
        const end = moment(cohort.endDate);
        const current = start.clone();

        while (current.isSameOrBefore(end, 'day')) {
            const dayOfWeek = current.day();
            if (dayOfWeek !== 0 && dayOfWeek !== 6) {
                totalWeekdays++;
                const dateStr = current.format('YYYY-MM-DD');
                if (holidays.includes(dateStr)) holidaysCount++;
                else if ((cohort.recessPeriods || []).some((p: any) => current.isBetween(p.start, p.end, 'day', '[]'))) recessCount++;
            }
            current.add(1, 'day');
        }

        let totalExpectedScans = 0, totalPresentScans = 0;
        cohortRegisters.forEach(reg => {
            const present = reg.presentLearners?.length || 0;
            const absent = reg.absentLearners?.length || 0;
            const dailyTotal = present + absent || (cohort.learnerIds?.length || 0);

            if (dailyTotal > 0) {
                totalExpectedScans += dailyTotal;
                totalPresentScans += present;
            }
        });

        return {
            netExpectedTermDays: totalWeekdays - holidaysCount - recessCount,
            daysCompleted: cohortRegisters.length,
            holidaysCount,
            recessCount,
            avgAttendanceRate: totalExpectedScans > 0 ? Math.round((totalPresentScans / totalExpectedScans) * 100) : 0
        };
    }, [selectedCohortId, availableCohorts, history, holidays]);

    const filteredLeaves = useMemo(() => {
        const list = displayedLeavesData.filter(req => {
            const matchesSearch = (req.learnerName || req.learnerId || '').toLowerCase().includes(leaveSearch.toLowerCase());
            const matchesStatus = leaveStatusFilter === 'all' || req.status === leaveStatusFilter;
            const matchesType = leaveTypeFilter === 'all' || req.type === leaveTypeFilter;
            return matchesSearch && matchesStatus && matchesType;
        });

        return list.sort((a, b) => {
            const timeA = getLeaveDateMs(a);
            const timeB = getLeaveDateMs(b);
            return timeB - timeA;
        });
    }, [displayedLeavesData, leaveSearch, leaveStatusFilter, leaveTypeFilter]);

    const todayString = moment().format('YYYY-MM-DD');
    const isFinalizedToday = selectedCohortId ? history.some(r => r.cohortId === selectedCohortId && r.date === todayString) : false;

    const handleLeaveAction = (id: string, status: 'Approved' | 'Declined') => {
        setModalConfig({
            isOpen: true,
            type: status === 'Approved' ? 'success' : 'warning',
            title: `Confirm ${status}`,
            message: `Are you sure you want to mark this learner's leave request as ${status}?`,
            confirmText: `Yes, ${status}`,
            onCancel: () => setModalConfig(prev => ({ ...prev, isOpen: false })),
            onConfirm: async () => {
                setModalConfig(prev => ({ ...prev, isOpen: false }));
                try {
                    await updateLeaveStatus(id, status, { reviewedBy: user?.uid || 'Unknown', reviewedByName: user?.fullName || 'Unknown Admin' });
                    if (isAdmin) {
                        setAdminLeaves(prev => prev.map(req => req.id === id ? { ...req, status, reviewedBy: user?.uid, reviewedByName: user?.fullName } : req));
                    }
                    toast.success(`Leave request marked as ${status}.`);
                } catch {
                    toast.error('Failed to update the leave status.');
                }
            }
        });
    };

    const handlePrevMonth = () => setCalendarMonth(prev => prev.clone().subtract(1, 'month'));
    const handleNextMonth = () => setCalendarMonth(prev => prev.clone().add(1, 'month'));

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

        if (selectedCohortId) {
            const cohort = availableCohorts.find(c => c.id === selectedCohortId);
            if (cohort?.recessPeriods) {
                cohort.recessPeriods.forEach((p: any) => {
                    let curr = moment(p.start);
                    const end = moment(p.end);
                    while (curr.isSameOrBefore(end)) {
                        const dStr = curr.format('YYYY-MM-DD');
                        map.set(dStr, { ...(map.get(dStr) || {}), isRecess: true, label: p.reason || 'Recess' });
                        curr.add(1, 'day');
                    }
                });
            }
        }

        history.forEach(h => {
            if (!selectedCohortId || h.cohortId === selectedCohortId) {
                const dStr = moment(h.date).format('YYYY-MM-DD');
                const existing = map.get(dStr) || {};
                existing.hasRegister = true;
                existing.present = (existing.present || 0) + (h.presentLearners?.length || 0);
                existing.partial = (existing.partial || 0) + (h.partialLearners?.length || 0);
                existing.excused = (existing.excused || 0) + (h.excusedLearners?.length || 0);
                existing.absent = (existing.absent || 0) + (h.absentLearners?.length || 0);
                map.set(dStr, existing);
            }
        });

        displayedLeavesData.forEach(l => {
            if (!selectedCohortId || l.cohortId === selectedCohortId) {
                let curr = moment(l.startDate || l.dateAffected);
                const end = moment(l.endDate || l.dateAffected);
                while (curr.isSameOrBefore(end)) {
                    const dStr = curr.format('YYYY-MM-DD');
                    const existing = map.get(dStr) || {};
                    existing.leaves = (existing.leaves || 0) + 1;
                    if (l.status === 'Pending') existing.pendingLeaves = (existing.pendingLeaves || 0) + 1;
                    if (l.status === 'Approved') existing.approvedLeaves = (existing.approvedLeaves || 0) + 1;
                    map.set(dStr, existing);
                    curr.add(1, 'day');
                }
            }
        });

        return map;
    }, [holidays, history, displayedLeavesData, selectedCohortId, availableCohorts]);

    const selectedCohort = useMemo(
        () => availableCohorts.find(c => c.id === selectedCohortId),
        [availableCohorts, selectedCohortId]
    );

    const dateLabel = useMemo(
        () => new Date().toLocaleDateString('en-ZA', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }),
        []
    );

    if (loadingRegisters) {
        return <div className="att-loader-wrap"><Loader message="Loading Dashboard…" /></div>;
    }

    return (
        <div className="do-page att-do-page" style={{ padding: 0 }}>

            {modalConfig.isOpen && createPortal(
                <div style={{ position: 'relative', zIndex: 999999 }}>
                    <StatusModal
                        type={modalConfig.type} title={modalConfig.title} message={modalConfig.message} confirmText={modalConfig.confirmText}
                        onClose={() => { if (modalConfig.onConfirm) modalConfig.onConfirm(); else setModalConfig(p => ({ ...p, isOpen: false })); }}
                        onCancel={modalConfig.onCancel}
                    />
                </div>,
                document.body
            )}

            <StipendExportModal
                isOpen={isStipendModalOpen}
                onClose={() => setIsStipendModalOpen(false)}
                cohortId={selectedCohortId || ''}
                cohortName={selectedCohort?.name || 'Cohort'}
                learners={activeCohortLearners}
                attendanceMode={
                    (() => {
                        return ((selectedCohort as any)?.isBootcamp || (selectedCohort as any)?.cohortType === 'bootcamp' || (selectedCohort as any)?.type === 'bootcamp')
                            ? 'bootcamp'
                            : 'qcto';
                    })()
                }
                initialMonth={calendarMonth.format('YYYY-MM')}
            />

            <FacilitatorLogLeaveModal
                isOpen={isLogLeaveModalOpen}
                onClose={() => setIsLogLeaveModalOpen(false)}
                cohortId={selectedCohortId}
                learners={activeCohortLearners.length > 0 ? activeCohortLearners : allLearners}
                facilitatorUser={user}
                onSuccess={() => {
                    if (isAdmin) {
                        getDocs(collection(db, 'leave_requests')).then(snap => {
                            setAdminLeaves(snap.docs.map(d => ({ id: d.id, ...d.data() })));
                        });
                    } else {
                        const targetId = facilitatorId || user?.uid;
                        if (targetId) {
                            fetchFacilitatorLeaveRequests(targetId);
                        }
                    }
                }}
            />

            {/* ── LAYER 1 · HERO (Matches DashboardOverview to the tee) ── */}
            <header className="do-hero">
                <div className="do-hero__left">
                    <div className="do-hero__icon"><ClipboardCheck size={28} /></div>
                    <div>
                        <span className="do-hero__eyebrow">{isAdmin ? 'Operations · Admin' : 'Delivery · Facilitator'}</span>
                        <h1 className="do-hero__title">Attendance & Leave Hub</h1>
                        <p className="do-hero__sub">
                            {selectedCohort
                                ? `Active register telemetry, calendar sessions, and leave approvals for ${selectedCohort.name}.`
                                : 'Real-time register logs, live kiosk check-ins, and learner leave compliance across all cohorts.'}
                        </p>
                    </div>
                </div>

                <div className="do-hero__right">
                    <span className="do-hero__date">{dateLabel}</span>
                    <span className={`do-pill ${pendingLeaveCount > 0 ? 'is-warn' : 'is-ok'}`}>
                        {pendingLeaveCount > 0
                            ? <><AlertTriangle size={13} /> {pendingLeaveCount} leave request{pendingLeaveCount !== 1 ? 's' : ''} pending</>
                            : liveKioskCount > 0
                                ? <><Radio size={13} /> {liveKioskCount} live kiosk{liveKioskCount !== 1 ? 's' : ''} active</>
                                : <><CheckCircle2 size={13} /> All registers synced</>}
                    </span>
                </div>
            </header>

            {/* ── LAYER 2 · FLOATING STAT CARDS (Matches DashboardOverview overlap) ── */}
            {!selectedCohortId && globalStats && (
                <section className="do-actions" aria-label="Global Attendance Metrics">
                    <AttendanceStatCard
                        index={0}
                        tone={globalStats.globalAttendanceRate >= 80 ? 'ok' : globalStats.globalAttendanceRate >= 50 ? 'warn' : 'crit'}
                        icon={<BarChart2 size={18} />}
                        label="Global Attendance"
                        status={globalStats.globalAttendanceRate >= 80 ? 'On target' : 'Monitor'}
                        value={`${globalStats.globalAttendanceRate}%`}
                        pct={globalStats.globalAttendanceRate}
                        ofText="across all cohorts"
                        hint={`${globalStats.globalAttendanceRate}% present vs ${100 - globalStats.globalAttendanceRate}% absent`}
                    />
                    <AttendanceStatCard
                        index={1}
                        tone="info"
                        icon={<Layers size={18} />}
                        label="Total Registers"
                        status="Synced"
                        value={globalStats.totalRegisters}
                        pct={globalStats.totalRegisters > 0 ? 100 : 0}
                        ofText="finalized logs"
                        hint="Historical attendance registers on record"
                        onClick={() => setActiveTab('registers')}
                    />
                    <AttendanceStatCard
                        index={2}
                        tone={pendingLeaveCount > 0 ? 'crit' : liveKioskCount > 0 ? 'info' : 'neutral'}
                        icon={<MonitorPlay size={18} />}
                        label="Action Items"
                        status={pendingLeaveCount > 0 ? 'Needs review' : liveKioskCount > 0 ? 'Live now' : 'All clear'}
                        live={liveKioskCount > 0}
                        value={pendingLeaveCount + liveKioskCount}
                        pct={pendingLeaveCount + liveKioskCount > 0 ? 100 : 0}
                        ofText={`${liveKioskCount} live · ${pendingLeaveCount} leaves`}
                        hint={pendingLeaveCount > 0 ? `${pendingLeaveCount} learner leave request(s) await approval` : 'No pending leave approvals'}
                        onClick={() => setActiveTab('leaves')}
                    />
                </section>
            )}

            {selectedCohortId && cohortStats && (
                <section className="do-actions" aria-label="Cohort Attendance Metrics">
                    <AttendanceStatCard
                        index={0}
                        tone="info"
                        icon={<Target size={18} />}
                        label="Term Progress"
                        status="Active term"
                        value={cohortStats.daysCompleted}
                        pct={cohortStats.netExpectedTermDays > 0 ? Math.round((cohortStats.daysCompleted / cohortStats.netExpectedTermDays) * 100) : 0}
                        ofText={`of ${cohortStats.netExpectedTermDays} expected days`}
                        hint={`${Math.max(0, cohortStats.netExpectedTermDays - cohortStats.daysCompleted)} training days remaining`}
                    />
                    <AttendanceStatCard
                        index={1}
                        tone={cohortStats.avgAttendanceRate >= 80 ? 'ok' : cohortStats.avgAttendanceRate >= 50 ? 'warn' : 'crit'}
                        icon={<BarChart2 size={18} />}
                        label="Average Attendance"
                        status={cohortStats.avgAttendanceRate >= 80 ? 'On track' : 'Needs attention'}
                        value={`${cohortStats.avgAttendanceRate}%`}
                        pct={cohortStats.avgAttendanceRate}
                        ofText="target 80%"
                        hint={`${cohortStats.avgAttendanceRate}% present · ${100 - cohortStats.avgAttendanceRate}% absent`}
                    />
                    <AttendanceStatCard
                        index={2}
                        tone="violet"
                        icon={<Coffee size={18} />}
                        label="Excluded Days"
                        status="Term breaks"
                        value={cohortStats.holidaysCount + cohortStats.recessCount}
                        pct={cohortStats.holidaysCount + cohortStats.recessCount > 0 ? 100 : 0}
                        ofText="off-campus days"
                        hint={`${cohortStats.holidaysCount} public holidays · ${cohortStats.recessCount} recess days`}
                    />
                </section>
            )}

            {/* ── NAVIGATION TABS ── */}
            <div className="do-att-tabs" role="tablist">
                <button
                    role="tab"
                    aria-selected={activeTab === 'registers'}
                    className={`do-att-tab ${activeTab === 'registers' ? 'is-active' : ''}`}
                    onClick={() => setActiveTab('registers')}
                >
                    <History size={14} /> Past Registers
                </button>
                <button
                    role="tab"
                    aria-selected={activeTab === 'calendar'}
                    className={`do-att-tab ${activeTab === 'calendar' ? 'is-active' : ''}`}
                    onClick={() => setActiveTab('calendar')}
                >
                    <Calendar size={14} /> Calendar View
                </button>
                <button
                    role="tab"
                    aria-selected={activeTab === 'leaves'}
                    className={`do-att-tab ${activeTab === 'leaves' ? 'is-active' : ''}`}
                    onClick={() => setActiveTab('leaves')}
                >
                    <FileText size={14} /> Leave Requests
                    {pendingLeaveCount > 0 && <span className="do-att-badge">{pendingLeaveCount} New</span>}
                </button>
            </div>

            {error && (
                <div className="att-error">
                    <div className="att-error__title"><AlertTriangle size={15} /> Database Sync Error</div>
                    <p className="att-error__body">{error}</p>
                </div>
            )}

            {/* ── SHARED FILTER & KIOSK RIBBON ── */}
            {activeTab !== 'leaves' && (
                <div className="do-toolbar">
                    <div className="do-toolbar__left">
                        {activeTab === 'registers' && (
                            <div className="do-field">
                                <Calendar size={14} />
                                <span>Filter Date:</span>
                                <input type="date" value={registerSearch} onChange={e => setRegisterSearch(e.target.value)} />
                                {registerSearch && (
                                    <button type="button" onClick={() => setRegisterSearch('')} aria-label="Clear date">
                                        <XCircle size={14} color="#dc2626" />
                                    </button>
                                )}
                            </div>
                        )}
                    </div>

                    <div className="do-toolbar__right">
                        <select
                            className="do-select"
                            value={selectedCohortId}
                            onChange={(e) => setSelectedCohortId(e.target.value)}
                            aria-label="Filter by cohort"
                        >
                            <option value="">All Cohorts (Global)</option>
                            {availableCohorts.map(c => (
                                <option key={c.id} value={c.id}>
                                    {c.name} {isAdmin && (c as any).campusName ? `(${(c as any).campusName})` : ''}
                                </option>
                            ))}
                        </select>

                        {selectedCohortId && (
                            <div className="do-field">
                                <History size={14} />
                                <span>Time Machine:</span>
                                <input
                                    type="date"
                                    max={moment().subtract(1, 'days').format('YYYY-MM-DD')}
                                    value={reconcileDate}
                                    onChange={e => setReconcileDate(e.target.value)}
                                />
                                <button
                                    type="button"
                                    className="do-btn do-btn--ink"
                                    disabled={!reconcileDate}
                                    onClick={() => navigate(`/facilitator/attendance/${selectedCohortId}?date=${reconcileDate}`)}
                                >
                                    Reconcile
                                </button>
                            </div>
                        )}

                        <button
                            type="button"
                            className="do-btn do-btn--outline"
                            onClick={() => {
                                const encodedAuth = btoa(JSON.stringify({ fid: facilitatorId || user?.uid || 'admin', cid: selectedCohortId }));
                                window.open(`${window.location.origin}/kiosk?auth=${encodedAuth}`, '_blank');
                            }}
                            disabled={!selectedCohortId || isFinalizedToday}
                            title={isFinalizedToday ? "Attendance already closed for today" : !selectedCohortId ? "Select a specific cohort to launch" : ""}
                        >
                            <Calendar size={14} /> Launch TV Kiosk
                        </button>

                        <button
                            type="button"
                            className={`do-btn ${!isFinalizedToday && selectedCohortId ? 'do-btn--accent' : 'do-btn--outline'}`}
                            onClick={() => navigate(`/facilitator/attendance/live?cohort=${selectedCohortId}`)}
                            disabled={!selectedCohortId}
                            title={!selectedCohortId ? "Select a specific cohort to view" : ""}
                        >
                            <Clock size={14} /> {isFinalizedToday ? 'Live Dashboard' : 'View Live Board & Finalize'}
                        </button>
                    </div>
                </div>
            )}

            {/* ── TAB 1: REGISTERS TABLE ── */}
            {activeTab === 'registers' && (
                <div className="do-panel">
                    <div className="do-panel__head">
                        <h3><History size={16} /> Recorded Attendance Registers</h3>
                        <span className="do-chip">{filteredHistory.length} register{filteredHistory.length !== 1 ? 's' : ''}</span>
                    </div>

                    <div className="mlab-table-wrap" style={{ border: 'none', borderRadius: 0 }}>
                        <table className="mlab-table">
                            <thead>
                                <tr>
                                    <th>Date Recorded</th>
                                    {isAdmin && <th>Cohort</th>}
                                    <th>Attendance</th>
                                    <th>Proofs</th>
                                    <th className="att-th--right">Action</th>
                                </tr>
                            </thead>
                            <tbody>
                                {filteredHistory.length > 0 ? filteredHistory.map(record => {
                                    const proofCount = Object.keys(record.proofs || {}).length;
                                    const presentCount = record.presentLearners?.length || 0;
                                    const cohortName = record.cohortName || allCohorts.find(c => c.id === record.cohortId)?.name || 'Unknown Cohort';

                                    return (
                                        <tr key={record.id}>
                                            <td>
                                                <div className="att-date-cell">
                                                    <Calendar size={14} className="att-date-cell__icon" />
                                                    <span className="att-date-cell__label">{moment(record.date).format('DD MMM YYYY')}</span>
                                                </div>
                                            </td>
                                            {isAdmin && <td><span style={{ fontSize: '0.85rem', color: 'var(--do-muted)', fontWeight: 500 }}>{cohortName}</span></td>}
                                            <td><span className="att-badge att-badge--present"><Users size={11} /> {presentCount} Present</span></td>
                                            <td>{proofCount > 0 ? <span className="att-badge att-badge--proof"><FileText size={11} /> {proofCount} Attached</span> : <span className="att-no-data">None</span>}</td>
                                            <td className="att-td--right">
                                                <button
                                                    type="button"
                                                    className="do-btn do-btn--outline"
                                                    onClick={() => navigate(`/facilitator/attendance/${record.cohortId}?date=${record.date}`)}
                                                >
                                                    Open Register <ArrowRight size={13} />
                                                </button>
                                            </td>
                                        </tr>
                                    );
                                }) : (
                                    <tr>
                                        <td colSpan={isAdmin ? 5 : 4} style={{ padding: '3rem', textAlign: 'center' }}>
                                            {history.length === 0 ? (
                                                <div className="mlab-empty" style={{ border: 'none', background: 'transparent' }}>
                                                    <History size={40} color="var(--do-accent)" className="mlab-empty-icon" />
                                                    <p className="mlab-empty__title">No Records Yet</p>
                                                    <p className="mlab-empty__desc">Saved attendance registers will appear here.</p>
                                                </div>
                                            ) : (
                                                <div className="mlab-empty" style={{ border: 'none', background: 'transparent' }}>
                                                    <Search size={40} color="var(--do-accent)" className="mlab-empty-icon" />
                                                    <p className="mlab-empty__title">No matches found</p>
                                                    <p className="mlab-empty__desc">Try adjusting your filters or search term.</p>
                                                    <button type="button" className="do-btn do-btn--outline" onClick={() => setRegisterSearch('')} style={{ marginTop: '1rem' }}>
                                                        Clear Search
                                                    </button>
                                                </div>
                                            )}
                                        </td>
                                    </tr>
                                )}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}

            {/* ── TAB 2: CALENDAR VIEW ── */}
            {activeTab === 'calendar' && (
                <div className="do-panel">
                    <div className="do-panel__head">
                        <h3><Calendar size={16} /> Cohort Attendance Calendar</h3>

                        <div className="do-toolbar__right">
                            {selectedCohortId && (
                                <button
                                    type="button"
                                    className="do-btn do-btn--accent"
                                    onClick={() => setIsStipendModalOpen(true)}
                                >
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
                        {!selectedCohortId && (
                            <div className="do-banner-warn">
                                <AlertTriangle size={16} /> Please select a specific cohort from the dropdown above to view accurate daily attendance metrics.
                            </div>
                        )}

                        <div style={{ display: 'flex', gap: '8px', marginBottom: '1rem', flexWrap: 'wrap' }}>
                            <span className="do-chip">
                                {history.filter(r => !selectedCohortId || r.cohortId === selectedCohortId).length} Total Sessions
                            </span>
                            <span className="do-status do-t-warn">
                                {pendingLeaveCount} Pending Leaves
                            </span>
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
                                            if (data?.hasRegister && selectedCohortId) {
                                                navigate(`/facilitator/attendance/${selectedCohortId}?date=${dateStr}`);
                                            } else if (data?.leaves > 0) {
                                                setLeaveSearch('');
                                                setActiveTab('leaves');
                                            } else if (selectedCohortId) {
                                                setRegisterSearch(dateStr);
                                                setActiveTab('registers');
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
                                                        {data.present > 0 && <span className="do-cal-tag do-t-ok">{data.present} Present</span>}
                                                        {data.partial > 0 && <span className="do-cal-tag do-t-warn">{data.partial} Partial</span>}
                                                        {(data.excused > 0 || data.approvedLeaves > 0) && (
                                                            <span className="do-cal-tag do-t-info">{data.excused || data.approvedLeaves} Reported</span>
                                                        )}
                                                        {data.absent > 0 && <span className="do-cal-tag do-t-crit">{data.absent} Unexcused</span>}
                                                    </>
                                                )}

                                                {!data.hasRegister && data.leaves > 0 && (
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

            {/* ── TAB 3: LEAVES ── */}
            {activeTab === 'leaves' && (
                <>
                    <div className="do-strip" style={{ marginBottom: '1.5rem' }}>
                        <div className="do-cell do-t-info">
                            <span className="do-cell__icon"><FileText size={18} /></span>
                            <span className="do-cell__body">
                                <span className="do-cell__label">Total Requests</span>
                                <span className="do-cell__figure"><span className="do-cell__value">{displayedLeavesData.length}</span></span>
                                <span className="do-cell__hint">All logged submissions</span>
                            </span>
                        </div>
                        <div className="do-cell do-t-warn">
                            <span className="do-cell__icon"><Clock size={18} /></span>
                            <span className="do-cell__body">
                                <span className="do-cell__label">Pending Review</span>
                                <span className="do-cell__figure"><span className="do-cell__value">{pendingLeaveCount}</span></span>
                                <span className="do-cell__hint">Awaiting facilitator action</span>
                            </span>
                        </div>
                        <div className="do-cell do-t-ok">
                            <span className="do-cell__icon"><CheckCircle size={18} /></span>
                            <span className="do-cell__body">
                                <span className="do-cell__label">Approved</span>
                                <span className="do-cell__figure"><span className="do-cell__value">{approvedLeaveCount}</span></span>
                                <span className="do-cell__hint">Excused & stipend-eligible</span>
                            </span>
                        </div>
                        <div className="do-cell do-t-crit">
                            <span className="do-cell__icon"><XCircle size={18} /></span>
                            <span className="do-cell__body">
                                <span className="do-cell__label">Declined</span>
                                <span className="do-cell__figure"><span className="do-cell__value">{declinedLeaveCount}</span></span>
                                <span className="do-cell__hint">Unexcused absences</span>
                            </span>
                        </div>
                    </div>

                    <div className="do-toolbar">
                        <div className="do-toolbar__left">
                            <div className="do-field" style={{ minWidth: '230px' }}>
                                <Search size={14} />
                                <input type="text" placeholder="Search by learner name…" value={leaveSearch} onChange={e => setLeaveSearch(e.target.value)} />
                            </div>
                            <div className="do-field">
                                <Filter size={14} />
                                <select value={leaveStatusFilter} onChange={e => setLeaveStatusFilter(e.target.value)}>
                                    <option value="all">All Statuses</option>
                                    <option value="Pending">Pending</option>
                                    <option value="Approved">Approved</option>
                                    <option value="Declined">Declined</option>
                                </select>
                            </div>
                            <div className="do-field">
                                <Filter size={14} />
                                <select value={leaveTypeFilter} onChange={e => setLeaveTypeFilter(e.target.value)}>
                                    <option value="all">All Reasons</option>
                                    <option value="Sick Leave">Sick Leave</option>
                                    <option value="Personal Emergency">Personal Emergency</option>
                                    <option value="Interview">Interview</option>
                                    <option value="Other">Other</option>
                                </select>
                            </div>
                        </div>

                        <div className="do-toolbar__right">
                            <button
                                type="button"
                                className="do-btn do-btn--ink"
                                onClick={() => setIsLogLeaveModalOpen(true)}
                            >
                                <Plus size={14} /> Log Leave for Learner
                            </button>
                        </div>
                    </div>

                    <div className="do-panel">
                        <div className="do-panel__head">
                            <h3><FileText size={16} /> Learner Leave Ledger</h3>
                            <span className="do-chip">{filteredLeaves.length} request{filteredLeaves.length !== 1 ? 's' : ''}</span>
                        </div>

                        <div className="mlab-table-wrap" style={{ border: 'none', borderRadius: 0 }}>
                            {isLeavesLoading ? (
                                <div className="att-loader-wrap att-loader-wrap--inline"><Loader message="Fetching requests…" /></div>
                            ) : (
                                <table className="mlab-table">
                                    <thead>
                                        <tr>
                                            <th style={{ width: '15%' }}>Learner</th>
                                            <th style={{ width: '15%' }}>Date(s) Affected</th>
                                            <th>Reason</th>
                                            <th>Attachment</th>
                                            <th>Status</th>
                                            <th className="att-th--right">Actions</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {filteredLeaves.length > 0 ? filteredLeaves.map(req => {
                                            const parseDate = (v: any) => !v ? null : v.seconds ? v.toDate() : new Date(v);
                                            const start = parseDate(req.startDate || req.dateAffected);
                                            const end = parseDate(req.endDate || req.dateAffected);
                                            const fmtStart = start ? moment(start).format('DD MMM YYYY') : 'Unknown';
                                            const fmtEnd = end ? moment(end).format('DD MMM YYYY') : 'Unknown';
                                            const isSameDay = start && end ? moment(start).isSame(end, 'day') : true;

                                            return (
                                                <tr key={req.id}>
                                                    <td><span className="mlab-cell-name">{req.learnerName || req.learnerId}</span></td>
                                                    <td>
                                                        <div className="att-dates-cell">
                                                            <div className="att-dates-cell__start"><Calendar size={13} className="att-dates-cell__icon" /><span className="att-dates-cell__label">{fmtStart}</span></div>
                                                            {!isSameDay && <div className="att-dates-cell__end"><ArrowRightCircle size={12} className="att-dates-cell__arrow" /><span className="att-dates-cell__label--end">{fmtEnd}</span></div>}
                                                        </div>
                                                    </td>
                                                    <td><div className="att-reason-cell"><span className="att-reason-cell__type">{req.type}</span><span className="att-reason-cell__quote">"{req.reason}"</span></div></td>
                                                    <td>
                                                        {req.attachmentUrl ? (
                                                            <a href={req.attachmentUrl} target="_blank" rel="noopener noreferrer" className="att-attach-link" title={req.attachmentName || 'Download Document'}>
                                                                <DownloadCloud size={14} /><span className="att-attach-link__text">{req.attachmentName ? (req.attachmentName.length > 15 ? req.attachmentName.substring(0, 15) + '...' : req.attachmentName) : 'View File'}</span>
                                                            </a>
                                                        ) : <span className="att-no-data">No Attachment</span>}
                                                    </td>
                                                    <td>
                                                        {req.status === 'Pending' && <span className="att-badge att-badge--pending"><Clock size={11} /> Pending</span>}
                                                        {req.status === 'Approved' && <span className="att-badge att-badge--approved"><CheckCircle size={11} /> Approved</span>}
                                                        {req.status === 'Declined' && <span className="att-badge att-badge--declined"><XCircle size={11} /> Declined</span>}
                                                    </td>
                                                    <td className="att-td--right">
                                                        {req.status === 'Pending' ? (
                                                            <div className="att-action-btns">
                                                                <button type="button" className="att-btn att-btn--approve" onClick={() => handleLeaveAction(req.id, 'Approved')}><CheckCircle size={12} /> Approve</button>
                                                                <button type="button" className="att-btn att-btn--decline" onClick={() => handleLeaveAction(req.id, 'Declined')}><XCircle size={12} /> Decline</button>
                                                            </div>
                                                        ) : <span className="att-reviewed-label">Reviewed</span>}
                                                    </td>
                                                </tr>
                                            );
                                        }) : (
                                            <tr>
                                                <td colSpan={6} style={{ padding: '3rem', textAlign: 'center' }}>
                                                    {displayedLeavesData.length === 0 ? (
                                                        <div className="mlab-empty" style={{ border: 'none', background: 'transparent' }}>
                                                            <FileText size={40} color="var(--do-accent)" className="mlab-empty-icon" />
                                                            <p className="mlab-empty__title">All Caught Up!</p>
                                                            <p className="mlab-empty__desc">No leave requests are pending review.</p>
                                                        </div>
                                                    ) : (
                                                        <div className="mlab-empty" style={{ border: 'none', background: 'transparent' }}>
                                                            <Search size={40} color="var(--do-accent)" className="mlab-empty-icon" />
                                                            <p className="mlab-empty__title">No matches found</p>
                                                            <p className="mlab-empty__desc">Try adjusting your filters or search term.</p>
                                                            <button type="button" className="do-btn do-btn--outline" onClick={() => { setLeaveSearch(''); setLeaveStatusFilter('all'); setLeaveTypeFilter('all'); }} style={{ marginTop: '1rem' }}>
                                                                Clear Filters
                                                            </button>
                                                        </div>
                                                    )}
                                                </td>
                                            </tr>
                                        )}
                                    </tbody>
                                </table>
                            )}
                        </div>
                    </div>
                </>
            )}
        </div>
    );
};
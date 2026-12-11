// src/pages/FacilitatorDashboard/LiveAttendanceBoard.tsx

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { createPortal } from 'react-dom';
import {
    collection, query, where, onSnapshot, addDoc, serverTimestamp,
    writeBatch, doc, getDocs, increment, updateDoc, getDoc
} from 'firebase/firestore';
import {
    ChevronLeft, Users, UserCheck, Search,
    ShieldAlert, Home, Coffee, AlertTriangle, X, FileSignature, UserX,
    Clock, Edit3, Loader2, Save, Activity, Radio
} from 'lucide-react';
import moment from 'moment';

import { useStore } from '../../../store/useStore';
import { db } from '../../../lib/firebase';
import { useToast } from '../../../components/common/Toast/Toast';
import { NotificationBell } from '../../../components/common/NotificationBell/NotificationBell';
import Loader from '../../../components/common/Loader/Loader';

// import '../../components/views/DashboardOverview/DashboardOverview.css';
// import '../../components/views/LearnersView/LearnersView.css';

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

const LiveStatCard: React.FC<{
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
}> = ({ index = 0, tone, icon, label, status, live, value, pct, ofText, hint }) => {
    const numericVal = typeof value === 'number' ? value : pct;

    return (
        <div className={`do-card do-t-${tone}`} style={{ ['--i' as any]: index }}>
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
            </span>
        </div>
    );
};

const toEpochMs = (val: any): number | null => {
    if (!val) return null;
    if (typeof val === 'number') return val;
    if (typeof val?.toMillis === 'function') return val.toMillis();
    if (typeof val?.toDate === 'function') return val.toDate().getTime();
    if (typeof val?.seconds === 'number') return val.seconds * 1000;
    const parsed = new Date(val).getTime();
    return isNaN(parsed) ? null : parsed;
};

export const LiveAttendanceBoard: React.FC = () => {
    const navigate = useNavigate();
    const location = useLocation();
    const toast = useToast();

    const urlParams = new URLSearchParams(location.search);
    const cohortId = urlParams.get('cohort');

    const { user, cohorts, learners, fetchCohorts, fetchLearners } = useStore();

    const [searchTerm, setSearchTerm] = useState('');
    const [liveScans, setLiveScans] = useState<any[]>([]);
    const [cohortEnrollments, setCohortEnrollments] = useState<any[]>([]);
    const [enrollmentsLoaded, setEnrollmentsLoaded] = useState(false);
    const [isInitializing, setIsInitializing] = useState(true);
    const [isFinalizing, setIsFinalizing] = useState(false);

    // ─── FINALIZED REGISTER FALLBACK STATE ───
    const [finalizedAttendanceDocId, setFinalizedAttendanceDocId] = useState<string | null>(null);
    const [finalizedScansMap, setFinalizedScansMap] = useState<Record<string, any>>({});

    // ─── CAMPUS SETTINGS ───
    const [campusType, setCampusType] = useState<'physical' | 'online'>('physical');
    const [checkoutFallbackTime, setCheckoutFallbackTime] = useState('16:00');

    // ─── MODAL STATES ───
    const [showReviewModal, setShowReviewModal] = useState(false);
    const [earlyClosureReason, setEarlyClosureReason] = useState('');

    const [scanToEdit, setScanToEdit] = useState<any | null>(null);
    const [newTimeInput, setNewTimeInput] = useState<string>('');
    const [lunchOutInput, setLunchOutInput] = useState<string>('');
    const [lunchInInput, setLunchInInput] = useState<string>('');
    const [checkOutInput, setCheckOutInput] = useState<string>('');
    const [isUpdatingTime, setIsUpdatingTime] = useState(false);

    // Closure State Management
    const [holidays, setHolidays] = useState<string[]>([]);
    const [bypassClosure, setBypassClosure] = useState(false);

    const todayString = moment().format('YYYY-MM-DD');
    const currentCohort = cohorts.find(c => c.id === cohortId);

    const isBootcampCohort = Boolean(
        (currentCohort as any)?.isBootcamp ||
        (currentCohort as any)?.cohortType === 'bootcamp' ||
        (currentCohort as any)?.type === 'bootcamp'
    );

    // 1. Load Global Store & Holidays
    useEffect(() => {
        if (cohorts.length === 0) fetchCohorts();
        if (learners.length === 0) fetchLearners();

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
                    console.warn('Holiday API unreachable, bypassing holiday lock.');
                }
            }
        };

        fetchHolidays();
    }, [cohorts.length, learners.length, fetchCohorts, fetchLearners]);

    // Fetch active enrollments for this exact cohort (Source of Truth for Roster)
    useEffect(() => {
        if (!cohortId) return;
        let cancelled = false;

        getDocs(query(collection(db, 'enrollments'), where('cohortId', '==', cohortId)))
            .then(snap => {
                if (cancelled) return;
                setCohortEnrollments(snap.docs.map(d => ({ id: d.id, ...d.data() })));
            })
            .catch(err => console.error('Failed to fetch cohort enrollments:', err))
            .finally(() => {
                if (!cancelled) setEnrollmentsLoaded(true);
            });

        return () => { cancelled = true; };
    }, [cohortId]);

    // Fetch Campus Settings once cohort is resolved
    useEffect(() => {
        if (!currentCohort) return;

        const fetchCampusSettings = async () => {
            try {
                const snap = await getDoc(doc(db, 'system_settings', 'global'));
                if (snap.exists()) {
                    const data = snap.data();
                    const allCampuses = data.campuses || [];
                    const cohortCampusId = currentCohort?.campusId;

                    const myCampus =
                        allCampuses.find((c: any) => c.id === cohortCampusId) ||
                        allCampuses.find((c: any) => c.isDefault) ||
                        allCampuses[0];

                    if (myCampus) {
                        setCampusType(myCampus.type === 'online' ? 'online' : 'physical');
                        if (myCampus.campusTimes?.checkoutStart) {
                            setCheckoutFallbackTime(myCampus.campusTimes.checkoutStart);
                        }
                    } else {
                        setCampusType('physical');
                    }
                }
            } catch {
                setCampusType('physical');
            }
        };

        fetchCampusSettings();
    }, [currentCohort]);

    // 2. Build Jointed, Deduplicated Active Roster (Enrollments + Learners)
    const roster = useMemo(() => {
        if (!currentCohort || !enrollmentsLoaded) return [];

        const learnerByKey = new Map<string, any>();
        learners.forEach(l => {
            if (l.id) learnerByKey.set(String(l.id).trim(), l);
            if (l.idNumber) learnerByKey.set(String(l.idNumber).trim(), l);
            if ((l as any).learnerId) learnerByKey.set(String((l as any).learnerId).trim(), l);
            if ((l as any).authUid) learnerByKey.set(String((l as any).authUid).trim(), l);
            if (l.email) learnerByKey.set(String(l.email).toLowerCase().trim(), l);
        });

        const seenKeys = new Set<string>();
        const hydrated: any[] = [];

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

        const addMember = (rawLearner: any | null, rawEnrol: any | null, fallbackKey: string) => {
            if (rawLearner?.isArchived || isInactive(rawLearner?.status) || isInactive(rawEnrol?.status)) return;

            const resolvedId = String(rawLearner?.id || rawEnrol?.learnerId || fallbackKey).trim();
            const resolvedIdNum = String(
                rawLearner?.idNumber ||
                rawEnrol?.idNumber ||
                (/^\d{10,13}$/.test(resolvedId) ? resolvedId : '')
            ).trim();
            const dedupKey = resolvedIdNum || resolvedId;
            if (!dedupKey || seenKeys.has(dedupKey)) return;
            seenKeys.add(dedupKey);

            const fullName = String(
                rawLearner?.fullName ||
                `${rawLearner?.firstName || ''} ${rawLearner?.lastName || ''}`.trim() ||
                rawEnrol?.fullName ||
                rawEnrol?.learnerName ||
                rawEnrol?.userName ||
                'Unnamed Learner'
            ).trim();

            const candidateIds = Array.from(new Set([
                resolvedId,
                resolvedIdNum,
                rawLearner?.learnerId,
                rawLearner?.authUid,
                rawEnrol?.authUid,
                rawLearner?.email ? String(rawLearner.email).toLowerCase().trim() : '',
                rawEnrol?.email ? String(rawEnrol.email).toLowerCase().trim() : ''
            ].filter(Boolean).map(k => String(k).trim())));

            hydrated.push({
                ...(rawEnrol || {}),
                ...(rawLearner || {}),
                id: resolvedId,
                idNumber: resolvedIdNum || 'N/A',
                fullName,
                candidateIds
            });
        };

        const activeEnrols = cohortEnrollments.filter(e => !isInactive(e.status));

        if (activeEnrols.length > 0) {
            activeEnrols.forEach(enrol => {
                const derivedId = String(
                    enrol.learnerId ||
                    enrol.idNumber ||
                    (enrol.id.includes('_') ? enrol.id.split('_').slice(1).join('_') : enrol.id)
                ).trim();
                const matched =
                    learnerByKey.get(derivedId) ||
                    (enrol.idNumber ? learnerByKey.get(String(enrol.idNumber).trim()) : null) ||
                    (enrol.authUid ? learnerByKey.get(String(enrol.authUid).trim()) : null) ||
                    (enrol.email ? learnerByKey.get(String(enrol.email).toLowerCase().trim()) : null);
                addMember(matched || null, enrol, derivedId);
            });
        } else {
            (currentCohort.learnerIds || []).forEach((rawId: string) => {
                const key = String(rawId).trim();
                addMember(learnerByKey.get(key) || null, null, key);
            });
        }

        return hydrated.sort((a, b) => a.fullName.localeCompare(b.fullName));
    }, [currentCohort, learners, cohortEnrollments, enrollmentsLoaded]);

    // 3. Real-time Firestore Listener for Today's Live Scans + Finalized Register Fallback
    useEffect(() => {
        if (!cohortId) return;

        const q = query(
            collection(db, 'live_attendance_scans'),
            where('cohortId', '==', cohortId),
            where('dateString', '==', todayString)
        );

        const unsubscribe = onSnapshot(q, async (snapshot) => {
            const scans = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));
            setLiveScans(scans);

            // If live_attendance_scans is empty (e.g., already finalized today), load saved scans from `attendance` & `attendance_records`
            if (scans.length === 0) {
                try {
                    const [attSnap, recsSnap] = await Promise.all([
                        getDocs(query(collection(db, 'attendance'), where('cohortId', '==', cohortId))),
                        getDocs(query(collection(db, 'attendance_records'), where('cohortId', '==', cohortId)))
                    ]);

                    const mergedFinalScans: Record<string, any> = {};

                    attSnap.docs.forEach(d => {
                        const data = d.data();
                        const cleanDate = String(data.date || '').split('T')[0];
                        if (cleanDate === todayString) {
                            setFinalizedAttendanceDocId(d.id);
                            if (data.scans && typeof data.scans === 'object') {
                                Object.entries(data.scans).forEach(([k, v]) => {
                                    mergedFinalScans[String(k).trim()] = v;
                                });
                            }
                            (data.presentLearners || []).forEach((id: string) => {
                                const cleanId = String(id).trim();
                                if (!mergedFinalScans[cleanId]) {
                                    mergedFinalScans[cleanId] = {
                                        checkInAt: null,
                                        lunchOutAt: null,
                                        lunchInAt: null,
                                        checkOutAt: null,
                                        _presentOnly: true
                                    };
                                }
                            });
                        }
                    });

                    recsSnap.docs.forEach(d => {
                        const data = d.data();
                        const cleanDate = String(data.sessionDate || data.date || '').split('T')[0];
                        if (cleanDate === todayString) {
                            const k = String(data.learnerId || data.idNumber || '').trim();
                            if (k && (data.scans || ['Present', 'Partial'].includes(data.status))) {
                                mergedFinalScans[k] = data.scans || {
                                    checkInAt: data.checkInAt || data.checkInTime || null,
                                    lunchOutAt: data.lunchOutAt || null,
                                    lunchInAt: data.lunchInAt || null,
                                    checkOutAt: data.checkOutAt || data.checkOutTime || null,
                                    _presentOnly: true
                                };
                            }
                        }
                    });

                    setFinalizedScansMap(mergedFinalScans);
                } catch (err) {
                    console.warn('Could not load finalized fallback scans:', err);
                }
            } else {
                setFinalizedAttendanceDocId(null);
                setFinalizedScansMap({});
            }

            setIsInitializing(false);
        }, (error) => {
            console.error('Real-time listener failed:', error);
            setIsInitializing(false);
        });

        return () => unsubscribe();
    }, [cohortId, todayString]);

    // Unified Timestamp & Tap Resolver (handles single-doc updates, 4 separate tap docs, and finalized `scans` maps)
    const resolveMemberTimestamps = useCallback((member: any) => {
        const learnerTaps = liveScans.filter(s =>
            member.candidateIds.includes(String(s.learnerId || s.idNumber || '').trim())
        );

        if (learnerTaps.length > 0) {
            learnerTaps.sort((a, b) => {
                const tA = toEpochMs(a.checkInAt || a.scannedAt || a.timestamp) || 0;
                const tB = toEpochMs(b.checkInAt || b.scannedAt || b.timestamp) || 0;
                return tA - tB;
            });

            const firstTap = learnerTaps[0];
            const byType = (typeNames: string[]) => {
                const found = learnerTaps.find(t =>
                    typeNames.includes(String(t.type || t.scanType || t.action || '').toLowerCase())
                );
                return found ? toEpochMs(found.checkInAt || found.scannedAt || found.timestamp) : null;
            };

            const checkInMs =
                toEpochMs(firstTap.checkInAt || firstTap.checkIn || firstTap.scannedAt) ||
                byType(['check_in', 'checkin', 'in']) ||
                toEpochMs(firstTap.timestamp);

            const lunchOutMs =
                toEpochMs(firstTap.lunchOutAt || firstTap.lunchOut || firstTap.lunch_out) ||
                byType(['lunch_out', 'lunchout']) ||
                (learnerTaps[1] ? toEpochMs(learnerTaps[1].lunchOutAt || learnerTaps[1].checkInAt || learnerTaps[1].scannedAt || learnerTaps[1].timestamp) : null);

            const lunchInMs =
                toEpochMs(firstTap.lunchInAt || firstTap.lunchIn || firstTap.lunch_in) ||
                byType(['lunch_in', 'lunchin']) ||
                (learnerTaps[2] ? toEpochMs(learnerTaps[2].lunchInAt || learnerTaps[2].checkInAt || learnerTaps[2].scannedAt || learnerTaps[2].timestamp) : null);

            const checkOutMs =
                toEpochMs(firstTap.checkOutAt || firstTap.checkOut || firstTap.check_out) ||
                byType(['check_out', 'checkout', 'out']) ||
                (learnerTaps[3] ? toEpochMs(learnerTaps[3].checkOutAt || learnerTaps[3].checkInAt || learnerTaps[3].scannedAt || learnerTaps[3].timestamp) : null);

            return {
                isPresent: true,
                source: 'live' as const,
                firstTap: {
                    ...firstTap,
                    checkInAt: checkInMs,
                    lunchOutAt: lunchOutMs,
                    lunchInAt: lunchInMs,
                    checkOutAt: checkOutMs
                },
                checkInMs,
                lunchOutMs,
                lunchInMs,
                checkOutMs
            };
        }

        // Fallback: Check today's finalized scans map (`attendance` / `attendance_records`)
        for (const cid of member.candidateIds) {
            const fin = finalizedScansMap[cid];
            if (fin) {
                const checkInMs = toEpochMs(fin.checkInAt || fin.checkIn);
                const lunchOutMs = toEpochMs(fin.lunchOutAt || fin.lunchOut);
                const lunchInMs = toEpochMs(fin.lunchInAt || fin.lunchIn);
                const checkOutMs = toEpochMs(fin.checkOutAt || fin.checkOut);

                return {
                    isPresent: true,
                    source: 'finalized' as const,
                    firstTap: {
                        id: finalizedAttendanceDocId,
                        canonicalKey: cid,
                        checkInAt: checkInMs,
                        lunchOutAt: lunchOutMs,
                        lunchInAt: lunchInMs,
                        checkOutAt: checkOutMs
                    },
                    checkInMs,
                    lunchOutMs,
                    lunchInMs,
                    checkOutMs
                };
            }
        }

        return {
            isPresent: false,
            source: 'none' as const,
            firstTap: null,
            checkInMs: null,
            lunchOutMs: null,
            lunchInMs: null,
            checkOutMs: null
        };
    }, [liveScans, finalizedScansMap, finalizedAttendanceDocId]);

    // Match scans to active roster members across all candidate IDs
    const { checkedInMembers, absentLearnersList } = useMemo(() => {
        const present: any[] = [];
        const absent: any[] = [];

        roster.forEach(member => {
            const info = resolveMemberTimestamps(member);
            if (info.isPresent) present.push(member);
            else absent.push(member);
        });

        return { checkedInMembers: present, absentLearnersList: absent };
    }, [roster, resolveMemberTimestamps]);

    // 4. Manual Check-in Override
    const handleManualCheckIn = async (learner: any) => {
        const learnerIdToUse = learner.idNumber !== 'N/A' ? learner.idNumber : learner.id;
        const info = resolveMemberTimestamps(learner);

        if (info.isPresent) return;

        try {
            await addDoc(collection(db, 'live_attendance_scans'), {
                cohortId: cohortId,
                learnerId: learnerIdToUse,
                learnerName: learner.fullName || 'Unknown Learner',
                dateString: todayString,
                checkInAt: Date.now(),
                timestamp: serverTimestamp(),
                facilitatorId: user?.uid || 'admin',
                method: 'manual_override',
                checkInStatus: 'on-time'
            });
            toast.success(`${learner.fullName} checked in manually.`);
        } catch (error) {
            console.error('Failed to manual check-in:', error);
            toast.error('Failed to manually check in learner.');
        }
    };

    // 5. Adjust Check-In, Lunch & Checkout Times (supports both live & already-finalized registers)
    const handleAdjustTime = async () => {
        if (!scanToEdit) return;
        setIsUpdatingTime(true);

        try {
            let newCheckInMs = scanToEdit.checkInAt;
            if (newTimeInput) {
                const [hours, minutes] = newTimeInput.split(':');
                newCheckInMs = moment().hours(Number(hours)).minutes(Number(minutes)).seconds(0).valueOf();
            }

            let newLunchOutMs = null;
            if (lunchOutInput) {
                const [outH, outM] = lunchOutInput.split(':');
                newLunchOutMs = moment().hours(Number(outH)).minutes(Number(outM)).seconds(0).valueOf();
            }

            let newLunchInMs = null;
            if (lunchInInput) {
                const [inH, inM] = lunchInInput.split(':');
                newLunchInMs = moment().hours(Number(inH)).minutes(Number(inM)).seconds(0).valueOf();
            }

            let newCheckOutMs = null;
            if (checkOutInput) {
                const [outH, outM] = checkOutInput.split(':');
                newCheckOutMs = moment().hours(Number(outH)).minutes(Number(outM)).seconds(0).valueOf();
            }

            if (scanToEdit.canonicalKey && finalizedAttendanceDocId) {
                const updatedScanObj = {
                    checkInAt: newCheckInMs,
                    lunchOutAt: newLunchOutMs,
                    lunchInAt: newLunchInMs,
                    checkOutAt: newCheckOutMs
                };
                await updateDoc(doc(db, 'attendance', finalizedAttendanceDocId), {
                    [`scans.${scanToEdit.canonicalKey}`]: updatedScanObj
                });
                setFinalizedScansMap(prev => ({
                    ...prev,
                    [scanToEdit.canonicalKey]: updatedScanObj
                }));
            } else {
                await updateDoc(doc(db, 'live_attendance_scans', scanToEdit.id), {
                    checkInAt: newCheckInMs,
                    lunchOutAt: newLunchOutMs,
                    lunchInAt: newLunchInMs,
                    checkOutAt: newCheckOutMs,
                    method: 'manual_adjusted',
                    adjustedBy: user?.uid || 'admin'
                });
            }

            toast.success('Time logs updated successfully!');
            setScanToEdit(null);
        } catch (error) {
            console.error('Failed to update time:', error);
            toast.error('Failed to update times.');
        } finally {
            setIsUpdatingTime(false);
        }
    };

    const openAdjustTimeModal = (scan: any, learnerName: string) => {
        setScanToEdit({ ...scan, learnerName });

        const getSafeTime = (field: string) => {
            if (scan?.[field]) return moment(scan[field]).format('HH:mm');
            return '';
        };

        let initialIn = getSafeTime('checkInAt');
        if (!initialIn && scan?.timestamp) {
            const ms = toEpochMs(scan.timestamp);
            if (ms) initialIn = moment(ms).format('HH:mm');
        }

        setNewTimeInput(initialIn);
        setLunchOutInput(getSafeTime('lunchOutAt'));
        setLunchInInput(getSafeTime('lunchInAt'));
        setCheckOutInput(getSafeTime('checkOutAt'));
    };

    // 6. FINALIZE & CLOSE DAY LOGIC (Unified QCTO + Bootcamp + Kiosk Session Closure)
    const executeFinalize = async () => {
        if (!currentCohort || !cohortId) return;

        setIsFinalizing(true);

        try {
            const batch = writeBatch(db);

            const [liveSnap, kioskSnap] = await Promise.all([
                getDocs(query(
                    collection(db, 'live_attendance_scans'),
                    where('cohortId', '==', cohortId),
                    where('dateString', '==', todayString)
                )),
                getDocs(query(
                    collection(db, 'kiosk_sessions'),
                    where('cohortId', '==', cohortId),
                    where('date', '==', todayString),
                    where('status', '==', 'active')
                ))
            ]);

            const [fallbackH, fallbackM] = checkoutFallbackTime.split(':').map(Number);

            const scansMap: Record<string, any> = {};
            const presentCanonicalIds: string[] = [];
            const absentCanonicalIds: string[] = [];

            roster.forEach(member => {
                const canonicalId = member.idNumber !== 'N/A' ? member.idNumber : member.id;
                const tapInfo = resolveMemberTimestamps(member);

                if (!tapInfo.isPresent) {
                    absentCanonicalIds.push(canonicalId);
                    return;
                }

                presentCanonicalIds.push(canonicalId);

                const checkInMs = tapInfo.checkInMs;
                const lunchOutMs = tapInfo.lunchOutMs;
                const lunchInMs = tapInfo.lunchInMs;
                let checkOutMs = tapInfo.checkOutMs;

                if (checkInMs && !checkOutMs) {
                    const outDate = new Date(checkInMs);
                    outDate.setHours(fallbackH || 16, fallbackM || 0, 0, 0);
                    checkOutMs = Math.max(outDate.getTime(), checkInMs);
                }

                scansMap[canonicalId] = {
                    checkInAt: checkInMs,
                    lunchOutAt: lunchOutMs,
                    lunchInAt: lunchInMs,
                    checkOutAt: checkOutMs
                };
            });

            // Save or update finalized register in `attendance`
            const historyRef = finalizedAttendanceDocId
                ? doc(db, 'attendance', finalizedAttendanceDocId)
                : doc(collection(db, 'attendance'));

            batch.set(historyRef, {
                cohortId: cohortId,
                cohortName: currentCohort.name,
                date: todayString,
                facilitatorId: user?.uid || 'admin',
                presentLearners: presentCanonicalIds,
                absentLearners: absentCanonicalIds,
                reasons: {},
                proofs: {},
                scans: scansMap,
                earlyClosureReason: earlyClosureReason.trim() || null,
                finalizedAt: serverTimestamp(),
                method: 'manual_close'
            }, { merge: true });

            // If Bootcamp cohort, also write `attendance_logs` + `attendance_records` with `source: 'kiosk'`
            if (isBootcampCohort) {
                const expectedDuration = 480;
                const logRef = doc(db, 'attendance_logs', `kiosk_${cohortId}_${todayString}`);

                presentCanonicalIds.forEach(cId => {
                    const scan = scansMap[cId];
                    const grossMins = scan?.checkInAt && scan?.checkOutAt
                        ? Math.max(0, Math.round((scan.checkOutAt - scan.checkInAt) / 60000))
                        : expectedDuration;
                    const lunchMins = scan?.lunchOutAt && scan?.lunchInAt
                        ? Math.max(0, Math.round((scan.lunchInAt - scan.lunchOutAt) / 60000))
                        : 0;
                    const actualDuration = Math.max(0, grossMins - lunchMins);

                    batch.set(doc(db, 'attendance_records', `${cohortId}_${todayString}_${cId}`), {
                        attendanceLogId: logRef.id,
                        cohortId,
                        learnerId: cId,
                        sessionDate: todayString,
                        expectedDuration,
                        actualDuration,
                        compliancePct: Math.min(100, Math.round((actualDuration / expectedDuration) * 100)),
                        status: 'Present',
                        stipendWeight: 1.0,
                        scans: scan,
                        source: 'kiosk',
                        finalizedBy: user?.uid || 'admin',
                        updatedAt: new Date().toISOString()
                    }, { merge: true });
                });

                absentCanonicalIds.forEach(cId => {
                    batch.set(doc(db, 'attendance_records', `${cohortId}_${todayString}_${cId}`), {
                        attendanceLogId: logRef.id,
                        cohortId,
                        learnerId: cId,
                        sessionDate: todayString,
                        expectedDuration,
                        actualDuration: 0,
                        compliancePct: 0,
                        status: 'Absent',
                        stipendWeight: 0.0,
                        source: 'kiosk',
                        finalizedBy: user?.uid || 'admin',
                        updatedAt: new Date().toISOString()
                    }, { merge: true });
                });

                batch.set(logRef, {
                    cohortId,
                    cohortName: currentCohort.name,
                    facilitatorId: user?.uid || 'admin',
                    sessionDate: todayString,
                    sessionTitle: 'On-Campus Kiosk Session',
                    expectedDuration,
                    totalEnrolled: roster.length,
                    totalPresent: presentCanonicalIds.length,
                    totalPartial: 0,
                    totalAbsent: absentCanonicalIds.length,
                    totalExempt: 0,
                    status: 'completed',
                    source: 'kiosk',
                    finalizedBy: user?.uid || 'admin',
                    finalizedAt: serverTimestamp()
                }, { merge: true });
            } else if (!finalizedAttendanceDocId) {
                // QCTO Gamification (only apply once on initial finalization)
                presentCanonicalIds.forEach((id: string) => {
                    batch.update(doc(db, 'learners', id), {
                        labHours: increment(8),
                        professionalismStreak: increment(1)
                    });
                });

                absentCanonicalIds.forEach((id: string) => {
                    batch.update(doc(db, 'learners', id), {
                        professionalismStreak: 0,
                        professionalismScore: increment(-5)
                    });
                });
            }

            // Close any active kiosk_sessions for today so TV Kiosk terminates immediately
            kioskSnap.docs.forEach(kDoc => {
                batch.update(kDoc.ref, { status: 'completed', closedAt: serverTimestamp() });
            });

            // Clean up live_attendance_scans buffer
            liveSnap.docs.forEach(d => batch.delete(d.ref));

            await batch.commit();

            toast.success('Register locked and submitted successfully!');
            setShowReviewModal(false);
            navigate('/facilitator/attendance');
        } catch (error) {
            console.error('Finalization failed:', error);
            toast.error('Failed to close register. Please check your connection.');
            setIsFinalizing(false);
        }
    };

    const filteredRoster = roster.filter(l =>
        l.fullName.toLowerCase().includes(searchTerm.toLowerCase()) ||
        l.idNumber.includes(searchTerm)
    );

    const presentCount = checkedInMembers.length;
    const totalCount = roster.length;
    const progressPercent = totalCount === 0 ? 0 : Math.round((presentCount / totalCount) * 100);
    const isViewingFinalizedFallback = liveScans.length === 0 && Boolean(finalizedAttendanceDocId || Object.keys(finalizedScansMap).length > 0);

    if (!cohortId) {
        return (
            <div className="do-page">
                <div className="do-panel" style={{ maxWidth: 680, margin: '3rem auto', padding: '2.5rem', textAlign: 'center' }}>
                    <ShieldAlert size={44} color="#dc2626" style={{ margin: '0 auto 1rem' }} />
                    <h2 style={{ fontFamily: 'var(--font-heading)', textTransform: 'uppercase', margin: '0 0 0.5rem' }}>Missing Cohort ID</h2>
                    <p style={{ color: 'var(--do-muted)', marginBottom: '1.5rem' }}>
                        Please return to the dashboard and select a valid cohort to view live attendance.
                    </p>
                    <button type="button" onClick={() => navigate(-1)} className="do-btn do-btn--ink">
                        <ChevronLeft size={14} /> Return to Directory
                    </button>
                </div>
            </div>
        );
    }

    if (isInitializing || cohorts.length === 0 || !enrollmentsLoaded) {
        return (
            <div className="do-page" style={{ minHeight: '60vh', alignItems: 'center', justifyContent: 'center' }}>
                {/* <Loader2 size={36} className="spin" color="var(--do-ink)" /> */}
                <Loader message="Loading live attendance..." />
            </div>
        );
    }

    if (!currentCohort) {
        return (
            <div className="do-page">
                <div className="do-panel" style={{ maxWidth: 680, margin: '3rem auto', padding: '2.5rem', textAlign: 'center' }}>
                    <ShieldAlert size={44} color="#dc2626" style={{ margin: '0 auto 1rem' }} />
                    <h2 style={{ fontFamily: 'var(--font-heading)', textTransform: 'uppercase', margin: '0 0 0.5rem' }}>Cohort Not Found</h2>
                    <p style={{ color: 'var(--do-muted)', marginBottom: '1.5rem' }}>
                        The cohort you are trying to view no longer exists or you do not have permission to view it.
                    </p>
                    <button type="button" onClick={() => navigate(-1)} className="do-btn do-btn--ink">
                        <ChevronLeft size={14} /> Return
                    </button>
                </div>
            </div>
        );
    }

    const isWeekend = moment().day() === 0 || moment().day() === 6;
    const isHoliday = holidays.includes(todayString);
    const recess = (currentCohort.recessPeriods || []).find((p: any) => moment(todayString).isBetween(p.start, p.end, 'day', '[]'));

    let closureReason = null;
    if (isHoliday) closureReason = 'National Public Holiday';
    else if (isWeekend) closureReason = 'Standard Weekend Closure';
    else if (recess) closureReason = `Scheduled Recess: ${recess.reason}`;

    if (closureReason && !bypassClosure) {
        return (
            <div className="do-page">
                <div className="do-panel" style={{ maxWidth: 680, margin: '3rem auto', padding: '2.5rem', textAlign: 'center' }}>
                    <div className="do-card__icon" style={{ width: 56, height: 56, margin: '0 auto 1rem' }}>
                        {closureReason.includes('Weekend') ? <Home size={28} /> : <Coffee size={28} />}
                    </div>
                    <h2 style={{ fontFamily: 'var(--font-heading)', textTransform: 'uppercase', margin: '0 0 0.5rem' }}>Campus is Closed</h2>
                    <p style={{ color: 'var(--do-muted)', marginBottom: '1.5rem' }}>
                        Attendance tracking is disabled for today.<br />
                        <strong style={{ color: 'var(--do-accent-deep)' }}>Reason: {closureReason}</strong>
                    </p>
                    <div style={{ display: 'flex', gap: 10, justifyContent: 'center' }}>
                        <button type="button" onClick={() => navigate(-1)} className="do-btn do-btn--outline">
                            <ChevronLeft size={14} /> Go Back
                        </button>
                        <button type="button" onClick={() => setBypassClosure(true)} className="do-btn do-btn--crit">
                            <ShieldAlert size={14} /> Override & Open Register
                        </button>
                    </div>
                </div>
            </div>
        );
    }

    const currentHour = moment().hour();
    const isEarlyClosure = currentHour < 16;

    return (
        <div className="do-page do-reg-page">

            {/* EDIT TIME MODAL */}
            {scanToEdit && createPortal(
                <div className="do-page do-modal-overlay" onClick={() => setScanToEdit(null)}>
                    <div className="do-modal do-t-info" onClick={e => e.stopPropagation()}>
                        <div className="do-modal__head">
                            <div className="do-card__icon"><Clock size={18} /></div>
                            <div className="do-modal__titles">
                                <h2>Adjust Scan Timestamps</h2>
                                <p>Manual time override for <strong>{scanToEdit.learnerName}</strong> (logged in audit trail).</p>
                            </div>
                            <button type="button" className="do-modal__close" onClick={() => setScanToEdit(null)}>
                                <X size={16} />
                            </button>
                        </div>

                        <div className="do-modal__body">
                            <div className="do-modal__rate-grid">
                                <div className="do-modal__field">
                                    <label>Campus Arrival Time</label>
                                    <input
                                        type="time"
                                        value={newTimeInput}
                                        onChange={(e) => setNewTimeInput(e.target.value)}
                                        style={{ padding: '8px 10px', border: '1px solid var(--do-line)', fontWeight: 700, color: 'var(--do-ink)' }}
                                    />
                                </div>
                                {campusType !== 'online' && (
                                    <>
                                        <div className="do-modal__field">
                                            <label>Check-Out Time</label>
                                            <input
                                                type="time"
                                                value={checkOutInput}
                                                onChange={(e) => setCheckOutInput(e.target.value)}
                                                style={{ padding: '8px 10px', border: '1px solid var(--do-line)', fontWeight: 700, color: 'var(--do-ink)' }}
                                            />
                                        </div>
                                        <div className="do-modal__field">
                                            <label>Lunch Out</label>
                                            <input
                                                type="time"
                                                value={lunchOutInput}
                                                onChange={(e) => setLunchOutInput(e.target.value)}
                                                style={{ padding: '8px 10px', border: '1px solid var(--do-line)', color: 'var(--do-ink)' }}
                                            />
                                        </div>
                                        <div className="do-modal__field">
                                            <label>Lunch In</label>
                                            <input
                                                type="time"
                                                value={lunchInInput}
                                                onChange={(e) => setLunchInInput(e.target.value)}
                                                style={{ padding: '8px 10px', border: '1px solid var(--do-line)', color: 'var(--do-ink)' }}
                                            />
                                        </div>
                                    </>
                                )}
                            </div>
                        </div>

                        <div className="do-modal__foot">
                            <button type="button" className="do-btn do-btn--outline" onClick={() => setScanToEdit(null)}>
                                Cancel
                            </button>
                            <button type="button" className="do-btn do-btn--accent" onClick={handleAdjustTime} disabled={isUpdatingTime}>
                                {isUpdatingTime ? <Loader2 size={14} className="spin" /> : <Save size={14} />}
                                Save Adjustments
                            </button>
                        </div>
                    </div>
                </div>,
                document.body
            )}

            {/* REVIEW & FINALIZE REGISTER MODAL */}
            {showReviewModal && createPortal(
                <div className="do-page do-modal-overlay" onClick={() => setShowReviewModal(false)}>
                    <div className="do-modal do-t-ok" onClick={e => e.stopPropagation()} style={{ maxWidth: 580 }}>
                        <div className="do-modal__head">
                            <div className="do-card__icon"><FileSignature size={18} /></div>
                            <div className="do-modal__titles">
                                <h2>Review & Finalize Daily Register</h2>
                                <p>Missing checkout times will auto-impute to <strong>{checkoutFallbackTime}</strong>.</p>
                            </div>
                            <button type="button" className="do-modal__close" onClick={() => setShowReviewModal(false)}>
                                <X size={16} />
                            </button>
                        </div>

                        <div className="do-modal__body" style={{ maxHeight: '70vh', overflowY: 'auto' }}>
                            <div className="do-strip" style={{ gridTemplateColumns: '1fr 1fr' }}>
                                <div className="do-cell do-t-ok">
                                    <span className="do-cell__icon"><UserCheck size={18} /></span>
                                    <span className="do-cell__body">
                                        <span className="do-cell__label">Present</span>
                                        <span className="do-cell__figure"><span className="do-cell__value">{presentCount}</span></span>
                                    </span>
                                </div>
                                <div className="do-cell do-t-crit">
                                    <span className="do-cell__icon"><UserX size={18} /></span>
                                    <span className="do-cell__body">
                                        <span className="do-cell__label">Absent</span>
                                        <span className="do-cell__figure"><span className="do-cell__value">{absentLearnersList.length}</span></span>
                                    </span>
                                </div>
                            </div>

                            {absentLearnersList.length > 0 && (
                                <div className="do-modal__subject">
                                    <span style={{ color: '#b91c1c' }}>
                                        <AlertTriangle size={11} style={{ verticalAlign: 'middle', marginRight: 4 }} />
                                        Learners to be Marked Absent ({absentLearnersList.length})
                                    </span>
                                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                                        {absentLearnersList.map(l => (
                                            <span key={l.id} className="do-status do-t-crit">{l.fullName}</span>
                                        ))}
                                    </div>
                                </div>
                            )}

                            {isEarlyClosure && (
                                <div className="do-modal__field" style={{ padding: '0.85rem', background: '#fffbeb', border: '1px solid #fde68a', borderLeft: '3px solid #f59e0b' }}>
                                    <label style={{ color: '#b45309', display: 'flex', alignItems: 'center', gap: 6 }}>
                                        <Clock size={13} /> Early Campus Closure Reason Required <em>*</em>
                                    </label>
                                    <span className="do-modal__hint" style={{ color: '#92400e' }}>
                                        It is currently before 4:00 PM. State a valid reason for dismissing the cohort early.
                                    </span>
                                    <textarea
                                        rows={3}
                                        placeholder="e.g., Loadshedding Stage 6, Water outage, Off-site event..."
                                        value={earlyClosureReason}
                                        onChange={e => setEarlyClosureReason(e.target.value)}
                                    />
                                </div>
                            )}
                        </div>

                        <div className="do-modal__foot">
                            <button type="button" className="do-btn do-btn--outline" onClick={() => setShowReviewModal(false)}>
                                Continue Editing
                            </button>
                            <button
                                type="button"
                                className="do-btn do-btn--ink"
                                disabled={isFinalizing || (isEarlyClosure && earlyClosureReason.trim().length < 5)}
                                onClick={executeFinalize}
                            >
                                {isFinalizing ? <Loader2 size={14} className="spin" /> : <ShieldAlert size={14} />}
                                Lock Register & Submit
                            </button>
                        </div>
                    </div>
                </div>,
                document.body
            )}

            {/* ── LAYER 1 · HERO (Matches DashboardOverview to the tee) ── */}
            <header className="do-hero">
                <div className="do-hero__left">
                    <div className="do-hero__icon"><Radio size={28} /></div>
                    <div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 4 }}>
                            <button type="button" onClick={() => navigate(-1)} className="do-hero__back">
                                <ChevronLeft size={13} /> Back
                            </button>
                            <span className="do-hero__eyebrow" style={{ margin: 0 }}>
                                Live Invigilator Board · {isBootcampCohort ? 'Bootcamp' : 'QCTO'}
                            </span>
                            {bypassClosure && (
                                <span className="do-pill is-warn" style={{ padding: '2px 8px', fontSize: '0.6rem' }}>
                                    Override Active
                                </span>
                            )}
                        </div>
                        <h1 className="do-hero__title">{currentCohort.name}</h1>
                        <p className="do-hero__sub">
                            {moment().format('dddd, D MMMM YYYY')} · Real-time arrival telemetry and manual check-in overrides.
                        </p>
                    </div>
                </div>

                <div className="do-hero__right">
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <button
                            type="button"
                            onClick={() => setShowReviewModal(true)}
                            disabled={isFinalizing}
                            className="do-btn do-btn--accent"
                        >
                            {isFinalizing ? <Loader2 size={14} className="spin" /> : <FileSignature size={14} />}
                            {isViewingFinalizedFallback ? 'Update Finalized Register' : 'Review & Finalize Day'}
                        </button>
                        <NotificationBell />
                    </div>
                    <span className={`do-pill ${isViewingFinalizedFallback ? 'is-warn' : 'is-ok'}`}>
                        <i className="do-dot" style={{ background: isViewingFinalizedFallback ? '#f59e0b' : 'var(--do-accent)' }} />
                        {isViewingFinalizedFallback ? 'Viewing Finalized Day Logs' : 'Tracking Live Arrivals'}
                    </span>
                </div>
            </header>

            {/* ── LAYER 2 · FLOATING STAT CARDS ── */}
            <section className="do-actions" aria-label="Live Attendance Metrics">
                <LiveStatCard
                    index={0}
                    tone="info"
                    icon={<Users size={18} />}
                    label="Active Roster"
                    status="Enrolled"
                    value={totalCount}
                    pct={100}
                    ofText="active learners"
                    hint="Deduplicated active cohort enrollments"
                />
                <LiveStatCard
                    index={1}
                    tone={presentCount > 0 ? 'ok' : 'neutral'}
                    icon={<UserCheck size={18} />}
                    label="Checked In"
                    status={isViewingFinalizedFallback ? 'Finalized' : presentCount > 0 ? 'Live' : 'Awaiting'}
                    live={!isViewingFinalizedFallback && presentCount > 0}
                    value={presentCount}
                    pct={progressPercent}
                    ofText={`of ${totalCount} learners`}
                    hint={`${absentLearnersList.length} learner(s) still pending arrival`}
                />
                <LiveStatCard
                    index={2}
                    tone={progressPercent >= 80 ? 'ok' : progressPercent >= 50 ? 'warn' : 'info'}
                    icon={<Activity size={18} />}
                    label="Arrival Progress"
                    status={progressPercent >= 80 ? 'Target met' : 'In progress'}
                    value={`${progressPercent}%`}
                    pct={progressPercent}
                    ofText="turnout rate"
                    hint={`Auto-checkout fallback set to ${checkoutFallbackTime}`}
                />
            </section>

            {/* ── TOOLBAR ── */}
            <div className="do-toolbar">
                <div className="do-toolbar__left" style={{ flex: 1 }}>
                    <div className="do-field" style={{ flex: 1, minWidth: 260, maxWidth: 420 }}>
                        <Search size={14} />
                        <input
                            type="text"
                            placeholder="Search learners by name or ID to check in / adjust…"
                            value={searchTerm}
                            onChange={(e) => setSearchTerm(e.target.value)}
                            style={{ width: '100%' }}
                        />
                    </div>
                </div>

                <div className="do-toolbar__right">
                    <span className="do-chip">
                        {campusType === 'online' ? 'Online Session Mode' : '4-Tap Campus Mode'}
                    </span>
                </div>
            </div>

            {/* ── LIVE CLASS REGISTER TABLE ── */}
            <div className="do-panel">
                <div className="do-panel__head">
                    <h3><Users size={16} /> Class Register</h3>
                    <span className="do-chip">
                        {presentCount} Present · {absentLearnersList.length} Pending
                    </span>
                </div>

                <div className="mlab-table-wrap" style={{ border: 'none', borderRadius: 0 }}>
                    <table className="mlab-table">
                        <thead>
                            <tr>
                                <th>Learner Details</th>
                                <th>Time Logged</th>
                                <th>Live Status</th>
                                <th style={{ textAlign: 'right' }}>Action</th>
                            </tr>
                        </thead>
                        <tbody>
                            {filteredRoster.map(l => {
                                const tapInfo = resolveMemberTimestamps(l);
                                const isPresent = tapInfo.isPresent;
                                const inTime = tapInfo.checkInMs ? moment(tapInfo.checkInMs).format('HH:mm') : (isPresent ? 'Logged' : '—');
                                const lunchOutTime = tapInfo.lunchOutMs ? moment(tapInfo.lunchOutMs).format('HH:mm') : '--:--';
                                const lunchInTime = tapInfo.lunchInMs ? moment(tapInfo.lunchInMs).format('HH:mm') : '--:--';
                                const outTime = tapInfo.checkOutMs ? moment(tapInfo.checkOutMs).format('HH:mm') : '--:--';

                                return (
                                    <tr key={l.idNumber !== 'N/A' ? l.idNumber : l.id} className={`do-reg-row ${isPresent ? 'do-t-ok' : 'do-t-neutral'}`}>
                                        <td>
                                            <div className="do-reg-learner">
                                                <span className="do-reg-avatar">
                                                    {l.fullName.charAt(0)}
                                                </span>
                                                <div className="do-reg-learner__meta">
                                                    <strong>{l.fullName}</strong>
                                                    <span>{l.idNumber}</span>
                                                </div>
                                            </div>
                                        </td>

                                        <td>
                                            <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                                                <span style={{ fontSize: '0.82rem', fontWeight: 700, color: isPresent ? 'var(--do-ink)' : 'var(--do-muted)' }}>
                                                    <strong style={{ opacity: 0.65, fontSize: '0.68rem' }}>IN:</strong> {inTime}
                                                </span>
                                                {campusType !== 'online' && (
                                                    <>
                                                        <span style={{ fontSize: '0.75rem', color: 'var(--do-muted)' }}>
                                                            <strong style={{ opacity: 0.75, fontSize: '0.65rem' }}>LUNCH:</strong> {lunchOutTime} to {lunchInTime}
                                                        </span>
                                                        <span style={{ fontSize: '0.75rem', color: 'var(--do-muted)' }}>
                                                            <strong style={{ opacity: 0.75, fontSize: '0.65rem' }}>OUT:</strong> {outTime}
                                                        </span>
                                                    </>
                                                )}
                                            </div>
                                        </td>

                                        <td>
                                            <span className={`do-status ${isPresent ? 'do-t-ok' : 'do-t-neutral'}`}>
                                                {isPresent ? 'Present' : 'Pending'}
                                            </span>
                                        </td>

                                        <td style={{ textAlign: 'right' }}>
                                            {isPresent ? (
                                                <button
                                                    type="button"
                                                    className="do-btn do-btn--outline do-btn--xs"
                                                    onClick={() => openAdjustTimeModal(tapInfo.firstTap, l.fullName)}
                                                >
                                                    <Edit3 size={12} /> Adjust Time
                                                </button>
                                            ) : (
                                                <button
                                                    type="button"
                                                    className="do-btn do-btn--ink do-btn--xs"
                                                    onClick={() => handleManualCheckIn(l)}
                                                >
                                                    <UserCheck size={12} /> Check In
                                                </button>
                                            )}
                                        </td>
                                    </tr>
                                );
                            })}

                            {filteredRoster.length === 0 && (
                                <tr>
                                    <td colSpan={4}>
                                        <div className="do-empty">
                                            No learners found matching your search.
                                        </div>
                                    </td>
                                </tr>
                            )}
                        </tbody>
                    </table>
                </div>
            </div>
        </div>
    );
};
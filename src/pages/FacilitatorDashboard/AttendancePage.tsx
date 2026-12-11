// src/pages/FacilitatorDashboard/AttendancePage.tsx

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useParams, useNavigate, useLocation, useSearchParams } from 'react-router-dom';
import { createPortal } from 'react-dom';
import {
    doc, getDoc, getDocs, collection, query, where,
    updateDoc, arrayRemove, arrayUnion, setDoc
} from 'firebase/firestore';
import { ref, uploadBytes, getDownloadURL } from 'firebase/storage';
import {
    ChevronLeft, Save, Edit3, Search,
    DownloadCloud, Calendar, Users, Filter,
    Lock, Clock, ShieldAlert, Activity, ShieldCheck, Target,
    FilterX, MapPin, ChevronRight, Globe,
    Loader2, X, FileText, CheckCircle2, UploadCloud as UploadIcon
} from 'lucide-react';
import { db, storage } from '../../lib/firebase';
import '../../components/views/DashboardOverview/DashboardOverview.css';
import '../../components/views/LearnersView/LearnersView.css';
import Loader from '../../components/common/Loader/Loader';
import { useToast } from '../../components/common/Toast/Toast';
import { StipendExportModal } from '../../components/common/StipendExportModal/StipendExportModal';

// ─── DASHBOARD OVERVIEW ARCHITECTURAL STAT CARD & METER ─────────────────────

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

const RegisterStatCard: React.FC<{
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

// ─── MANDATORY AUDIT & PROOF MODAL (PARTIAL & EXCUSED ABSENCES ONLY) ─────────

interface AttendanceAuditModalProps {
    isOpen: boolean;
    onClose: () => void;
    learner: any;
    targetStatus: 'Partial' | 'Excused_Absent' | null;
    onConfirm: (category: string, notes: string, proofUrl: string, proofName: string, stipendWeight: number) => Promise<void>;
}

const AttendanceAuditModal: React.FC<AttendanceAuditModalProps> = ({
    isOpen,
    onClose,
    learner,
    targetStatus,
    onConfirm
}) => {
    const isExcused = targetStatus === 'Excused_Absent';
    const [category, setCategory] = useState<string>(isExcused ? 'Medical / Sick Note' : 'Transport / Bus Delay');
    const [notes, setNotes] = useState<string>('');
    const [stipendWeight, setStipendWeight] = useState<number>(isExcused ? 1.0 : 0.5);
    const [file, setFile] = useState<File | null>(null);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const toast = useToast();

    useEffect(() => {
        if (targetStatus === 'Excused_Absent') {
            setCategory('Medical / Sick Note');
            setStipendWeight(1.0);
        } else if (targetStatus === 'Partial') {
            setCategory('Transport / Bus Delay');
            setStipendWeight(0.5);
        }
    }, [targetStatus]);

    if (!isOpen || !learner || !targetStatus) return null;

    const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        if (e.target.files && e.target.files[0]) {
            const selectedFile = e.target.files[0];
            if (selectedFile.size > 10 * 1024 * 1024) {
                toast.error("File size must be under 10MB");
                return;
            }
            setFile(selectedFile);
        }
    };

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();

        if (!file) {
            toast.error("Supporting proof (WhatsApp screenshot, sick note, or email) is mandatory.");
            return;
        }

        setIsSubmitting(true);

        try {
            const storagePath = `attendance_evidence/${targetStatus.toLowerCase()}/${learner.idNumber || learner.id}_${Date.now()}_${file.name}`;
            const storageRef = ref(storage, storagePath);
            const uploadSnap = await uploadBytes(storageRef, file);
            const proofUrl = await getDownloadURL(uploadSnap.ref);
            const proofName = file.name;

            await onConfirm(category, notes, proofUrl, proofName, stipendWeight);
            onClose();
        } catch (err: any) {
            console.error("Failed to process audit evidence:", err);
            toast.error(err.message || "Failed to log exception evidence.");
        } finally {
            setIsSubmitting(false);
        }
    };

    const toneClass = isExcused ? 'do-t-info' : 'do-t-warn';

    return createPortal(
        <div className="do-page do-modal-overlay" onClick={onClose}>
            <div className={`do-modal ${toneClass}`} onClick={e => e.stopPropagation()}>
                <div className="do-modal__head">
                    <div className="do-card__icon">
                        <FileText size={18} />
                    </div>
                    <div className="do-modal__titles">
                        <h2>HR Audit · Log {targetStatus.replace('_', ' ')}</h2>
                        <p>
                            {isExcused
                                ? 'Authorize paid absence. Physical absent record is retained for audit integrity.'
                                : 'Authorize short hours. Upload mandatory proof (WhatsApp, email, or doctor note).'}
                        </p>
                    </div>
                    <button type="button" className="do-modal__close" onClick={onClose} aria-label="Close modal">
                        <X size={16} />
                    </button>
                </div>

                <form onSubmit={handleSubmit}>
                    <div className="do-modal__body">
                        <div className="do-modal__subject">
                            <span>Candidate Name</span>
                            <strong>{learner.fullName} ({learner.idNumber || 'No ID'})</strong>
                        </div>

                        <div className="do-modal__field">
                            <label>Authorization Category <em>*</em></label>
                            {isExcused ? (
                                <select value={category} onChange={e => setCategory(e.target.value)} required>
                                    <option value="Medical / Sick Note">Medical / Doctor's Sick Note</option>
                                    <option value="Court Subpoena / Legal">Court Subpoena / Legal Duty</option>
                                    <option value="Bereavement / Funeral">Bereavement / Family Funeral</option>
                                    <option value="Official Interview">Official Job / Workplace Interview</option>
                                    <option value="Transport / Force Majeure">Transport Strike / Force Majeure Waiver</option>
                                    <option value="Other Authorized Absence">Other Authorized HR Exception</option>
                                </select>
                            ) : (
                                <select value={category} onChange={e => setCategory(e.target.value)} required>
                                    <option value="Transport / Bus Delay">Transport / Traffic Delay</option>
                                    <option value="Medical / Clinic Appointment">Medical Appointment (Short Hours)</option>
                                    <option value="Power Outage / Loadshedding">Power / Internet Outage</option>
                                    <option value="Official Early Release">Official Early Release Authorization</option>
                                    <option value="Personal / Family Emergency">Personal Emergency (Partial)</option>
                                    <option value="Other Partial Exception">Other Partial Attendance Reason</option>
                                </select>
                            )}
                        </div>

                        <div className="do-modal__field">
                            <label>Stipend Payout Rate <em>*</em></label>
                            <div className="do-modal__rate-grid">
                                <button
                                    type="button"
                                    onClick={() => setStipendWeight(0.5)}
                                    className={`do-btn ${stipendWeight === 0.5 ? 'do-btn--warn' : 'do-btn--outline'}`}
                                >
                                    0.5 Half Pay Rate
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setStipendWeight(1.0)}
                                    className={`do-btn ${stipendWeight === 1.0 ? 'do-btn--accent' : 'do-btn--outline'}`}
                                >
                                    1.0 Full Pay (Excused)
                                </button>
                            </div>
                        </div>

                        <div className="do-modal__field">
                            <label>Facilitator Audit Notes</label>
                            <textarea
                                rows={3}
                                placeholder={isExcused ? "E.g., Medical certificate received via WhatsApp from Dr. Mokoena..." : "E.g., Taxi breakdown screenshot received via WhatsApp..."}
                                value={notes}
                                onChange={e => setNotes(e.target.value)}
                            />
                        </div>

                        <div className="do-modal__field">
                            <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                <UploadIcon size={13} /> Upload Supporting Evidence / Proof <em>*</em>
                            </label>
                            <input
                                type="file"
                                accept="image/*,.pdf,.doc,.docx"
                                onChange={handleFileChange}
                                required
                            />
                            <span className="do-modal__hint">
                                Accepts sick notes, court orders, or screenshots (WhatsApp / Email / SMS).
                            </span>
                            {file && (
                                <span className="do-modal__file-ok">
                                    Attached: {file.name} ({(file.size / 1024 / 1024).toFixed(2)} MB)
                                </span>
                            )}
                        </div>
                    </div>

                    <div className="do-modal__foot">
                        <button type="button" className="do-btn do-btn--outline" onClick={onClose} disabled={isSubmitting}>
                            Cancel
                        </button>
                        <button
                            type="submit"
                            className="do-btn do-btn--ink"
                            disabled={isSubmitting || !file}
                        >
                            {isSubmitting ? <Loader2 size={14} className="spin" /> : <CheckCircle2 size={14} />}
                            Upload & Save Authorization
                        </button>
                    </div>
                </form>
            </div>
        </div>,
        document.body
    );
};

// ─── MAIN ATTENDANCE REGISTER PAGE ──────────────────────────────────────────

export const AttendancePage: React.FC = () => {
    const { cohortId } = useParams();
    const navigate = useNavigate();
    const location = useLocation();
    const [searchParams, setSearchParams] = useSearchParams();
    const toast = useToast();

    // STRICT DATE NORMALIZATION
    const rawUrlDate = new URLSearchParams(location.search).get('date') || new Date().toISOString();
    const registerDate = rawUrlDate.split('T')[0];

    // ─── DATA STATES ───
    const [attendanceList, setAttendanceList] = useState<any[]>([]);
    const [cohortData, setCohortData] = useState<any>(null);
    const [recordId, setRecordId] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);
    const [attendanceMode, setAttendanceMode] = useState<'qcto' | 'bootcamp'>('qcto');
    const [masterLog, setMasterLog] = useState<any | null>(null);

    const isEcosystemEvent = Boolean(masterLog?.isEcosystem) === true;

    // ─── UI CONTROLS ───
    const [isLocked, setIsLocked] = useState(true);
    const [isSaving, setIsSaving] = useState(false);
    const [isStipendModalOpen, setIsStipendModalOpen] = useState(false);

    // ─── MANDATORY AUDIT MODAL TARGET STATE ───
    const [auditModalConfig, setAuditModalConfig] = useState<{
        learner: any | null;
        targetStatus: 'Partial' | 'Excused_Absent' | null;
    }>({ learner: null, targetStatus: null });

    // ─── PAGINATION STATE ───
    const [currentPage, setCurrentPage] = useState(1);
    const ITEMS_PER_PAGE = 50;

    // ─── URL-BOUND FILTER STATES ───
    const urlSearchTerm = searchParams.get('search') || '';
    const statusFilter = (searchParams.get('status') as 'all' | 'present' | 'partial' | 'excused_absent' | 'absent') || 'all';
    const complianceFilter = (searchParams.get('compliance') as 'all' | 'high' | 'mid' | 'low' | 'zero') || 'all';
    const overrideFilter = (searchParams.get('override') as 'all' | 'system' | 'overridden') || 'all';
    const locationFilter = searchParams.get('location') || 'all';

    const [localSearchTerm, setLocalSearchTerm] = useState(urlSearchTerm);

    const updateUrlParams = useCallback((updates: Record<string, string | null>) => {
        setSearchParams(prev => {
            const newParams = new URLSearchParams(prev);
            Object.entries(updates).forEach(([key, value]) => {
                if (value === null || value === '' || value === 'all') {
                    newParams.delete(key);
                } else {
                    newParams.set(key, String(value));
                }
            });
            if (rawUrlDate) {
                newParams.set('date', rawUrlDate);
            }
            return newParams;
        }, { replace: true });
    }, [setSearchParams, rawUrlDate]);

    useEffect(() => {
        const handler = setTimeout(() => {
            updateUrlParams({ search: localSearchTerm || null });
        }, 400);
        return () => clearTimeout(handler);
    }, [localSearchTerm, updateUrlParams]);

    useEffect(() => {
        setLocalSearchTerm(urlSearchTerm);
    }, [urlSearchTerm]);

    useEffect(() => {
        setCurrentPage(1);
    }, [urlSearchTerm, statusFilter, complianceFilter, overrideFilter, locationFilter]);

    const handleClearFilters = () => {
        setLocalSearchTerm('');
        setSearchParams(new URLSearchParams({ date: rawUrlDate }), { replace: true });
    };

    const hasActiveFilters = Boolean(urlSearchTerm || statusFilter !== 'all' || complianceFilter !== 'all' || overrideFilter !== 'all' || locationFilter !== 'all');

    useEffect(() => {
        const getAttendance = async () => {
            try {
                setMasterLog(null);

                const targetCohortId = cohortId || "vc2Q2VxJHMnWBhgcIITg";

                const searchDates = Array.from(new Set([
                    registerDate,
                    `${registerDate}T00:00:00.000Z`,
                    rawUrlDate
                ]));

                // 1. Fetch Cohort Basics
                const cohortSnap = await getDoc(doc(db, "cohorts", targetCohortId));
                let cohortInfo: any = {};
                let cohortLearnerIds: string[] = [];
                if (cohortSnap.exists()) {
                    cohortInfo = cohortSnap.data();
                    setCohortData(cohortInfo);
                    cohortLearnerIds = cohortInfo.learnerIds || [];
                }

                // 2. Fetch Enrollments for THIS cohort only (Source of Truth for Roster)
                const enrollmentsSnap = await getDocs(query(collection(db, 'enrollments'), where('cohortId', '==', targetCohortId)));
                const activeEnrollments: any[] = [];

                enrollmentsSnap.docs.forEach(d => {
                    const data = { id: d.id, ...d.data() } as any;
                    const enrolSt = String(data.status || 'active').toLowerCase().trim();
                    const isInactiveEnrol =
                        enrolSt.includes('drop') ||
                        enrolSt.includes('withdrawn') ||
                        enrolSt.includes('archiv') ||
                        enrolSt === 'transferred' ||
                        enrolSt === 'exit';

                    if (isInactiveEnrol) return;

                    const derivedId = String(
                        data.learnerId ||
                        data.idNumber ||
                        (d.id.includes('_') ? d.id.split('_').slice(1).join('_') : d.id)
                    ).trim();

                    activeEnrollments.push({ ...data, _derivedId: derivedId });
                });

                const allLearnersSnap = await getDocs(collection(db, "learners"));
                const allLearners = allLearnersSnap.docs.map(d => ({ id: d.id, ...d.data() as any }));

                const learnerByAnyKey = new Map<string, any>();
                allLearners.forEach(l => {
                    learnerByAnyKey.set(String(l.id).trim(), l);
                    if (l.idNumber) learnerByAnyKey.set(String(l.idNumber).trim(), l);
                    if (l.learnerId) learnerByAnyKey.set(String(l.learnerId).trim(), l);
                    if (l.authUid) learnerByAnyKey.set(String(l.authUid).trim(), l);
                    if (l.email) learnerByAnyKey.set(String(l.email).toLowerCase().trim(), l);
                });

                const seenProfileKeys = new Set<string>();
                const enrolledProfiles: any[] = [];

                const addHydratedProfile = (rawLearner: any | null, rawEnrol: any | null, fallbackKey: string) => {
                    const merged = { ...(rawEnrol || {}), ...(rawLearner || {}) };
                    const resolvedId = String(rawLearner?.id || rawEnrol?.learnerId || fallbackKey).trim();
                    const resolvedIdNum = String(
                        rawLearner?.idNumber ||
                        rawEnrol?.idNumber ||
                        (/^\d{10,13}$/.test(resolvedId) ? resolvedId : '')
                    ).trim();
                    const dedupKey = resolvedIdNum || resolvedId;
                    if (!dedupKey || seenProfileKeys.has(dedupKey)) return;

                    const st = String(rawLearner?.status || '').toLowerCase().trim();
                    const enrolSt = String(rawEnrol?.status || '').toLowerCase().trim();
                    const isDropped =
                        st.includes('drop') || st.includes('withdrawn') || st.includes('archiv') ||
                        Boolean(rawLearner?.isArchived) ||
                        enrolSt.includes('drop') || enrolSt.includes('withdrawn') || enrolSt === 'transferred';

                    if (isDropped) return;
                    seenProfileKeys.add(dedupKey);

                    const resolvedFullName = String(
                        rawLearner?.fullName ||
                        `${rawLearner?.firstName || ''} ${rawLearner?.lastName || ''}`.trim() ||
                        rawEnrol?.fullName ||
                        rawEnrol?.learnerName ||
                        rawEnrol?.userName ||
                        `${rawEnrol?.firstName || ''} ${rawEnrol?.lastName || ''}`.trim() ||
                        'Unnamed Learner'
                    ).trim();

                    enrolledProfiles.push({
                        ...merged,
                        id: resolvedId,
                        idNumber: resolvedIdNum,
                        fullName: resolvedFullName,
                        email: rawLearner?.email || rawEnrol?.email || rawEnrol?.demographics?.learnerEmailAddress || '',
                        demographics: { ...(rawEnrol?.demographics || {}), ...(rawLearner?.demographics || {}) }
                    });
                };

                if (activeEnrollments.length > 0) {
                    activeEnrollments.forEach(enrolData => {
                        const matchedLearner =
                            learnerByAnyKey.get(enrolData._derivedId) ||
                            (enrolData.idNumber ? learnerByAnyKey.get(String(enrolData.idNumber).trim()) : null) ||
                            (enrolData.authUid ? learnerByAnyKey.get(String(enrolData.authUid).trim()) : null) ||
                            (enrolData.email ? learnerByAnyKey.get(String(enrolData.email).toLowerCase().trim()) : null);
                        addHydratedProfile(matchedLearner || null, enrolData, enrolData._derivedId);
                    });
                } else {
                    cohortLearnerIds.forEach(rawId => {
                        const key = String(rawId).trim();
                        const matchedLearner = learnerByAnyKey.get(key);
                        addHydratedProfile(matchedLearner || null, null, key);
                    });
                }

                // 3. Fetch Bootcamp Logs & Records + Legacy Scanned Attendance in parallel
                const [logQuerySnap, recordsSnap, attSnaps] = await Promise.all([
                    getDocs(query(collection(db, 'attendance_logs'), where('cohortId', '==', targetCohortId))),
                    getDocs(query(collection(db, 'attendance_records'), where('cohortId', '==', targetCohortId))),
                    getDocs(query(collection(db, 'attendance'), where('cohortId', '==', targetCohortId)))
                ]);

                let exactMatch: any = null;
                let partialMatch: any = null;

                logQuerySnap.docs.forEach(docSnap => {
                    const data = docSnap.data();
                    const cleanSessionDate = data.sessionDate ? String(data.sessionDate).split('T')[0] : '';

                    if (data.sessionDate === rawUrlDate) {
                        exactMatch = data;
                    } else if (searchDates.includes(data.sessionDate) || searchDates.includes(cleanSessionDate)) {
                        partialMatch = data;
                    }
                });

                const logData = exactMatch || partialMatch;

                const recordsMap = new Map<string, any>();
                recordsSnap.docs.forEach(d => {
                    const data = d.data();
                    const cleanRecDate = data.sessionDate ? String(data.sessionDate).split('T')[0] : '';
                    if (searchDates.includes(data.sessionDate) || searchDates.includes(cleanRecDate)) {
                        const key = String(data.learnerId || data.idNumber || '').trim();
                        if (key) recordsMap.set(key, { id: d.id, ...data });
                        if (data.idNumber) recordsMap.set(String(data.idNumber).trim(), { id: d.id, ...data });
                    }
                });

                let qctoData: any = { presentLearners: [], absentLearners: [], partialLearners: [], excusedLearners: [], reasons: {}, proofs: {}, stipendWeights: {} };
                attSnaps.docs.forEach(d => {
                    const data = d.data();
                    const cleanDate = data.date ? String(data.date).split('T')[0] : '';
                    if (searchDates.includes(data.date) || searchDates.includes(cleanDate)) {
                        setRecordId(d.id);
                        qctoData = data;
                    }
                });

                const hasZoomPayload = Boolean(
                    (Array.isArray(logData?.rawZoomData) && logData.rawZoomData.length > 0) ||
                    logData?.source === 'zoom' ||
                    (
                        logData &&
                        logData.source !== 'kiosk' &&
                        !qctoData?.scans &&
                        recordsMap.size > 0 &&
                        Array.from(recordsMap.values()).some((r: any) => r.source !== 'kiosk' && typeof r.actualDuration === 'number' && r.actualDuration > 0)
                    )
                );

                setAttendanceMode(hasZoomPayload ? 'bootcamp' : 'qcto');

                if (logData) setMasterLog(logData);

                let roster: any[] = [];

                if (hasZoomPayload) {
                    const expectedDuration = logData?.expectedDuration || 120;
                    const rawZoomData: any[] = logData?.rawZoomData || [];

                    roster = enrolledProfiles.map(learner => {
                        const learnerEmail = String(learner.email || '').toLowerCase().trim();
                        const learnerName = String(learner.fullName || '').toLowerCase().trim();
                        const candidateKeys = [learner.id, learner.idNumber, learner.authUid, learner.learnerId]
                            .filter(Boolean)
                            .map(k => String(k).trim());

                        const zoomMatch = rawZoomData.find(z =>
                            (learnerEmail && String(z.email || '').toLowerCase().trim() === learnerEmail) ||
                            (learnerName && String(z.name || '').toLowerCase().trim() === learnerName)
                        );

                        let rec: any = null;
                        for (const k of candidateKeys) {
                            if (recordsMap.has(k)) {
                                rec = recordsMap.get(k);
                                break;
                            }
                        }

                        let actualDuration = 0;
                        let finalStatus: 'Present' | 'Partial' | 'Excused_Absent' | 'Absent' = 'Absent';
                        let stipendWeight = 0.0;

                        if (rec) {
                            actualDuration = rec.actualDuration || 0;
                            finalStatus = rec.status || 'Absent';
                            stipendWeight = typeof rec.stipendWeight === 'number'
                                ? rec.stipendWeight
                                : (finalStatus === 'Partial' ? 0.5 : (finalStatus === 'Absent' ? 0.0 : 1.0));
                        } else if (zoomMatch) {
                            actualDuration = zoomMatch.duration || 0;
                            const pct = expectedDuration > 0 ? Math.round((actualDuration / expectedDuration) * 100) : 0;
                            if (pct >= 80) {
                                finalStatus = 'Present';
                                stipendWeight = 1.0;
                            } else if (pct > 20) {
                                finalStatus = 'Partial';
                                stipendWeight = 0.5;
                            }
                        }

                        if (rec?.overridden) {
                            finalStatus = rec.status;
                        }

                        const compliancePct = expectedDuration > 0
                            ? Math.min(100, Math.round((actualDuration / expectedDuration) * 100))
                            : 0;

                        return {
                            ...learner,
                            recordDocId: rec?.id || `${targetCohortId}_${registerDate}_${learner.idNumber || learner.id}`,
                            isPresent: finalStatus === 'Present' || finalStatus === 'Partial' || finalStatus === 'Excused_Absent',
                            status: finalStatus,
                            stipendWeight,
                            actualDuration,
                            expectedDuration,
                            compliancePct,
                            overridden: rec?.overridden || false,
                            reason: rec?.reason || '',
                            evidence: rec?.evidence || (rec?.proofUrl ? { documentUrl: rec.proofUrl, documentName: rec.proofName } : null)
                        };
                    });

                } else {
                    roster = enrolledProfiles.map(learner => {
                        const candidateKeys = [learner.idNumber, learner.id, learner.authUid, learner.learnerId]
                            .filter(Boolean)
                            .map(k => String(k).trim());
                        const primaryKey = learner.idNumber || learner.id;

                        let kioskRec: any = null;
                        for (const k of candidateKeys) {
                            if (recordsMap.has(k)) {
                                kioskRec = recordsMap.get(k);
                                break;
                            }
                        }

                        const isPresent =
                            candidateKeys.some(k => qctoData.presentLearners?.includes(k)) ||
                            kioskRec?.status === 'Present';
                        const isPartial =
                            candidateKeys.some(k => qctoData.partialLearners?.includes(k)) ||
                            kioskRec?.status === 'Partial';
                        const isExcused =
                            candidateKeys.some(k => qctoData.excusedLearners?.includes(k)) ||
                            kioskRec?.status === 'Excused_Absent';

                        let status: 'Present' | 'Partial' | 'Excused_Absent' | 'Absent' = 'Absent';
                        if (isPresent) status = 'Present';
                        else if (isPartial) status = 'Partial';
                        else if (isExcused) status = 'Excused_Absent';

                        const defaultWeight = status === 'Partial'
                            ? (kioskRec?.stipendWeight ?? qctoData.stipendWeights?.[primaryKey] ?? 0.5)
                            : (status === 'Absent' ? 0.0 : 1.0);

                        return {
                            ...learner,
                            recordDocId: kioskRec?.id || `${targetCohortId}_${registerDate}_${primaryKey}`,
                            isPresent: status !== 'Absent',
                            status,
                            stipendWeight: defaultWeight,
                            reason: kioskRec?.reason || qctoData.reasons?.[primaryKey] || '',
                            proof: kioskRec?.proofUrl
                                ? { url: kioskRec.proofUrl, name: kioskRec.proofName }
                                : (qctoData.proofs?.[primaryKey] || null)
                        };
                    });
                }

                roster.sort((a, b) => String(a.fullName || '').localeCompare(String(b.fullName || '')));
                setAttendanceList(roster);
                setLoading(false);

            } catch (error) {
                console.error("Fetch error:", error);
                setLoading(false);
            }
        };

        getAttendance();
    }, [cohortId, registerDate, rawUrlDate]);

    const summaryStats = useMemo(() => {
        let present = 0, partial = 0, excused = 0, absent = 0, ghosts = 0, bounced = 0;
        let attendingMaleCount = 0, attendingFemaleCount = 0;
        let totalWatchMins = 0, expectedDuration = 120;

        attendanceList.forEach(l => {
            if (l.expectedDuration) expectedDuration = l.expectedDuration;
            const actualMins = l.actualDuration || 0;

            if (l.status === 'Present') present++;
            else if (l.status === 'Partial') partial++;
            else if (l.status === 'Excused_Absent') excused++;
            else {
                absent++;
                if (actualMins > 0) bounced++;
                else ghosts++;
            }

            if (l.status === 'Present' || l.status === 'Partial') {
                totalWatchMins += actualMins;
                const rawGender = String(l.demographics?.genderCode || l.gender || '').trim().toLowerCase();
                if (rawGender === 'm' || (rawGender.includes('male') && rawGender !== 'female')) attendingMaleCount++;
                if (rawGender === 'f' || rawGender.includes('female')) attendingFemaleCount++;
            }
        });

        const totalEnrolled = attendanceList.length;
        const totalAttendees = present + partial;
        const turnoutPct = totalEnrolled > 0 ? Math.round((totalAttendees / totalEnrolled) * 100) : 0;
        const femalePct = totalAttendees > 0 ? Math.round((attendingFemaleCount / totalAttendees) * 100) : 0;
        const malePct = totalAttendees > 0 ? Math.round((attendingMaleCount / totalAttendees) * 100) : 0;
        const avgMins = totalAttendees > 0 ? Math.round(totalWatchMins / totalAttendees) : 0;
        const adherencePct = expectedDuration > 0 ? Math.min(100, Math.round((avgMins / expectedDuration) * 100)) : 0;
        const excusedPct = totalEnrolled > 0 ? Math.round((excused / totalEnrolled) * 100) : 0;

        return {
            present, partial, excused, absent, ghosts, bounced,
            totalEnrolled, totalAttendees, turnoutPct,
            attendingFemaleCount, attendingMaleCount, femalePct, malePct,
            avgMins, adherencePct, expectedDuration, excusedPct
        };
    }, [attendanceList]);

    const uniqueLocations = useMemo(() => {
        const locations = new Set<string>();
        attendanceList.forEach(l => {
            const loc = l.demographics?.province || l.demographics?.municipality || l.demographics?.city || l.province || l.city || 'Not specified';
            locations.add(loc);
        });
        return Array.from(locations).sort();
    }, [attendanceList]);

    const handleStatusRotate = (learner: any) => {
        if (isLocked) return;

        let nextStatus: 'Present' | 'Partial' | 'Excused_Absent' | 'Absent' = 'Absent';

        if (learner.status === 'Present') {
            nextStatus = 'Partial';
        } else if (learner.status === 'Partial') {
            nextStatus = 'Excused_Absent';
        } else if (learner.status === 'Excused_Absent') {
            nextStatus = 'Absent';
        } else if (learner.status === 'Absent') {
            nextStatus = 'Partial';
        }

        if (nextStatus === 'Partial' || nextStatus === 'Excused_Absent') {
            setAuditModalConfig({ learner, targetStatus: nextStatus });
            return;
        }

        executeStatusUpdate(learner, nextStatus, 0.0);
    };

    const executeStatusUpdate = async (
        learner: any,
        nextStatus: 'Present' | 'Partial' | 'Excused_Absent' | 'Absent',
        stipendWeight: number,
        reasonNote?: string,
        category?: string,
        proofUrl?: string,
        proofName?: string
    ) => {
        const isBootcampCohort = Boolean(
            cohortData?.isBootcamp ||
            cohortData?.cohortType === 'bootcamp' ||
            cohortData?.type === 'bootcamp' ||
            attendanceMode === 'bootcamp'
        );

        if (isBootcampCohort && !recordId) {
            const attRef = doc(db, "attendance_records", learner.recordDocId);
            try {
                const payload: any = {
                    status: nextStatus,
                    stipendWeight: stipendWeight,
                    overridden: true,
                    cohortId: cohortId || "vc2Q2VxJHMnWBhgcIITg",
                    learnerId: learner.idNumber || learner.id,
                    sessionDate: registerDate,
                    updatedAt: new Date().toISOString()
                };

                if (reasonNote) payload.reason = reasonNote;
                if (category) payload.excuseCategory = category;
                if (proofUrl) {
                    payload.proofUrl = proofUrl;
                    payload.proofName = proofName;
                    payload.evidence = { documentUrl: proofUrl, documentName: proofName, category };
                }

                await setDoc(attRef, payload, { merge: true });

                setAttendanceList(prev => prev.map(l => {
                    if (l.id === learner.id || (learner.idNumber && l.idNumber === learner.idNumber)) {
                        return {
                            ...l,
                            isPresent: nextStatus !== 'Absent',
                            status: nextStatus,
                            stipendWeight: stipendWeight,
                            overridden: true,
                            reason: reasonNote || l.reason,
                            proof: proofUrl ? { url: proofUrl, name: proofName } : l.proof,
                            evidence: proofUrl ? { documentUrl: proofUrl, documentName: proofName } : l.evidence
                        };
                    }
                    return l;
                }));

                toast.success(`Status updated to ${nextStatus.replace('_', ' ')} for ${learner.fullName}`);
            } catch (error) {
                console.error("Firebase update failed:", error);
                toast.error("Failed to update status on server.");
            }
        } else {
            if (!recordId) {
                toast.error("No register found for this date.");
                return;
            }

            const primaryKey = learner.idNumber || learner.id;
            const attRef = doc(db, "attendance", recordId);

            const updates: any = {
                presentLearners: arrayRemove(primaryKey, learner.id),
                partialLearners: arrayRemove(primaryKey, learner.id),
                excusedLearners: arrayRemove(primaryKey, learner.id),
                absentLearners: arrayRemove(primaryKey, learner.id),
                [`stipendWeights.${primaryKey}`]: stipendWeight
            };

            if (reasonNote) updates[`reasons.${primaryKey}`] = reasonNote;
            if (proofUrl) updates[`proofs.${primaryKey}`] = { url: proofUrl, name: proofName };

            if (nextStatus === 'Present') updates.presentLearners = arrayUnion(primaryKey);
            else if (nextStatus === 'Partial') updates.partialLearners = arrayUnion(primaryKey);
            else if (nextStatus === 'Excused_Absent') updates.excusedLearners = arrayUnion(primaryKey);
            else updates.absentLearners = arrayUnion(primaryKey);

            try {
                await updateDoc(attRef, updates);

                setAttendanceList(prev => prev.map(l => {
                    if (l.id === learner.id || (learner.idNumber && l.idNumber === learner.idNumber)) {
                        return {
                            ...l,
                            isPresent: nextStatus !== 'Absent',
                            status: nextStatus,
                            stipendWeight: stipendWeight,
                            reason: reasonNote || l.reason,
                            proof: proofUrl ? { url: proofUrl, name: proofName } : l.proof
                        };
                    }
                    return l;
                }));

                toast.success(`Status updated to ${nextStatus.replace('_', ' ')} for ${learner.fullName}`);
            } catch (error) {
                console.error("Firebase update failed:", error);
                toast.error("Failed to update status on server.");
            }
        }
    };

    const handleConfirmAudit = async (category: string, notes: string, proofUrl: string, proofName: string, stipendWeight: number) => {
        if (!auditModalConfig.learner || !auditModalConfig.targetStatus) return;
        const auditReason = `[${category}] ${notes}`.trim();
        await executeStatusUpdate(
            auditModalConfig.learner,
            auditModalConfig.targetStatus,
            stipendWeight,
            auditReason,
            category,
            proofUrl,
            proofName
        );
    };

    const handleWeightToggle = async (learner: any, newWeight: 0.5 | 1.0) => {
        if (isLocked) return;

        const isBootcampCohort = Boolean(
            cohortData?.isBootcamp ||
            cohortData?.cohortType === 'bootcamp' ||
            cohortData?.type === 'bootcamp' ||
            attendanceMode === 'bootcamp'
        );

        if (isBootcampCohort && !recordId) {
            const attRef = doc(db, "attendance_records", learner.recordDocId);
            try {
                await setDoc(attRef, {
                    stipendWeight: newWeight,
                    overridden: true,
                    cohortId: cohortId || "vc2Q2VxJHMnWBhgcIITg",
                    learnerId: learner.idNumber || learner.id,
                    sessionDate: registerDate,
                    updatedAt: new Date().toISOString()
                }, { merge: true });

                setAttendanceList(prev => prev.map(l => {
                    if (l.id === learner.id || (learner.idNumber && l.idNumber === learner.idNumber)) {
                        return { ...l, stipendWeight: newWeight, overridden: true };
                    }
                    return l;
                }));

                toast.success(`Stipend payout weight updated to ${newWeight * 100}% for ${learner.fullName}.`);
            } catch (error) {
                toast.error("Failed to update stipend weight.");
            }
        } else {
            if (!recordId) {
                toast.error("No register found for this date.");
                return;
            }

            const primaryKey = learner.idNumber || learner.id;
            const attRef = doc(db, "attendance", recordId);

            try {
                await updateDoc(attRef, {
                    [`stipendWeights.${primaryKey}`]: newWeight
                });

                setAttendanceList(prev => prev.map(l => {
                    if (l.id === learner.id || (learner.idNumber && l.idNumber === learner.idNumber)) {
                        return { ...l, stipendWeight: newWeight };
                    }
                    return l;
                }));

                toast.success(`Stipend payout weight updated to ${newWeight * 100}% for ${learner.fullName}.`);
            } catch (error) {
                toast.error("Failed to update stipend weight.");
            }
        }
    };

    const handleSaveUpdates = async () => {
        setIsSaving(true);
        setTimeout(() => {
            setIsLocked(true);
            setIsSaving(false);
            toast.success("Attendance register locked and saved.");
        }, 600);
    };

    const filteredLearners = useMemo(() => {
        return attendanceList.filter(l => {
            const locationStr = String(l.demographics?.province || l.demographics?.municipality || l.demographics?.city || l.province || l.city || 'Not specified');

            const matchesSearch = String(l.fullName || '').toLowerCase().includes(urlSearchTerm.toLowerCase()) ||
                String(l.idNumber || '').includes(urlSearchTerm) ||
                locationStr.toLowerCase().includes(urlSearchTerm.toLowerCase());

            let matchesStatus = true;
            if (statusFilter !== 'all') {
                matchesStatus = String(l.status).toLowerCase() === statusFilter.toLowerCase();
            }

            let matchesLocation = true;
            if (locationFilter !== 'all') {
                matchesLocation = locationStr === locationFilter;
            }

            let matchesCompliance = true;
            if (attendanceMode === 'bootcamp' && complianceFilter !== 'all') {
                if (complianceFilter === 'high') matchesCompliance = l.compliancePct >= 80;
                else if (complianceFilter === 'mid') matchesCompliance = l.compliancePct >= 50 && l.compliancePct < 80;
                else if (complianceFilter === 'low') matchesCompliance = l.compliancePct > 0 && l.compliancePct < 50;
                else if (complianceFilter === 'zero') matchesCompliance = l.compliancePct === 0;
            }

            let matchesOverride = true;
            if (attendanceMode === 'bootcamp' && overrideFilter !== 'all') {
                if (overrideFilter === 'overridden') matchesOverride = l.overridden === true;
                else if (overrideFilter === 'system') matchesOverride = l.overridden === false;
            }

            return matchesSearch && matchesStatus && matchesCompliance && matchesOverride && matchesLocation;
        });
    }, [attendanceList, urlSearchTerm, statusFilter, complianceFilter, overrideFilter, locationFilter, attendanceMode]);

    const totalPages = Math.ceil(filteredLearners.length / ITEMS_PER_PAGE);
    const paginatedLearners = filteredLearners.slice((currentPage - 1) * ITEMS_PER_PAGE, currentPage * ITEMS_PER_PAGE);

    const formattedDate = useMemo(
        () => new Date(registerDate).toLocaleDateString('en-ZA', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }),
        [registerDate]
    );

    if (loading) {
        return (
            <div className="do-page" style={{ minHeight: '100vh', alignItems: 'center', justifyContent: 'center' }}>
                <Loader message="Loading register..." />
            </div>
        );
    }

    return (
        <div className="do-page do-reg-page">
            <StipendExportModal
                isOpen={isStipendModalOpen}
                onClose={() => setIsStipendModalOpen(false)}
                cohortId={cohortId || ''}
                cohortName={cohortData?.name || 'Cohort'}
                learners={attendanceList}
                attendanceMode={attendanceMode}
                initialMonth={registerDate ? registerDate.slice(0, 7) : new Date().toISOString().slice(0, 7)}
            />

            <AttendanceAuditModal
                isOpen={!!auditModalConfig.learner && !!auditModalConfig.targetStatus}
                onClose={() => setAuditModalConfig({ learner: null, targetStatus: null })}
                learner={auditModalConfig.learner}
                targetStatus={auditModalConfig.targetStatus}
                onConfirm={handleConfirmAudit}
            />

            {/* ── LAYER 1 · HERO (Matches DashboardOverview to the tee) ── */}
            <header className="do-hero">
                <div className="do-hero__left">
                    <div className="do-hero__icon"><Calendar size={28} /></div>
                    <div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 4 }}>
                            <button
                                type="button"
                                onClick={() => navigate(-1)}
                                className="do-hero__back"
                            >
                                <ChevronLeft size={13} /> Back
                            </button>
                            <span className="do-hero__eyebrow" style={{ margin: 0 }}>
                                {attendanceMode === 'bootcamp' ? 'Zoom & Online Session Register' : 'Daily Attendance Register'}
                            </span>
                            {isEcosystemEvent && (
                                <span className="do-pill is-ok" style={{ padding: '2px 8px', fontSize: '0.6rem' }}>
                                    <Globe size={11} /> Ecosystem Event
                                </span>
                            )}
                        </div>
                        <h1 className="do-hero__title">{masterLog?.sessionTitle || cohortData?.name || 'Cohort Register'}</h1>
                        <p className="do-hero__sub">{formattedDate}</p>
                    </div>
                </div>

                <div className="do-hero__right">
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <button
                            type="button"
                            className="do-btn do-btn--hero-ghost"
                            onClick={() => setIsStipendModalOpen(true)}
                        >
                            <DownloadCloud size={14} /> Export Stipends
                        </button>

                        {isLocked ? (
                            <button
                                type="button"
                                className="do-btn do-btn--hero-warn"
                                onClick={() => setIsLocked(false)}
                            >
                                <Edit3 size={14} /> Unlock to Edit
                            </button>
                        ) : (
                            <button
                                type="button"
                                className="do-btn do-btn--accent"
                                onClick={handleSaveUpdates}
                                disabled={isSaving}
                            >
                                {isSaving ? 'Saving…' : <><Save size={14} /> Lock & Save Updates</>}
                            </button>
                        )}
                    </div>

                    <span className={`do-pill ${isLocked ? '' : 'is-warn'}`}>
                        {isLocked ? <><Lock size={12} /> Register Locked</> : <><Edit3 size={12} /> Editing Unlocked</>}
                    </span>
                </div>
            </header>

            {/* ── LAYER 2 · FLOATING KPI CARDS (Overlapping Hero Edge) ── */}
            <section
                className="do-actions"
                style={{
                    gridTemplateColumns: attendanceMode === 'bootcamp'
                        ? 'repeat(4, minmax(0, 1fr))'
                        : 'repeat(3, minmax(0, 1fr))'
                }}
                aria-label="Session Metrics"
            >
                <RegisterStatCard
                    index={0}
                    tone={summaryStats.turnoutPct >= 80 ? 'ok' : summaryStats.turnoutPct >= 50 ? 'warn' : 'crit'}
                    icon={<Users size={18} />}
                    label="Session Turnout"
                    status="Total Pitched"
                    value={summaryStats.totalAttendees}
                    pct={summaryStats.turnoutPct}
                    ofText={`of ${summaryStats.totalEnrolled} enrolled (${summaryStats.turnoutPct}%)`}
                    hint={`${summaryStats.present} full present · ${summaryStats.partial} partial`}
                />

                <RegisterStatCard
                    index={1}
                    tone="info"
                    icon={<Target size={18} />}
                    label="Gender Parity"
                    status="Active Ratio"
                    value={`${summaryStats.femalePct}%`}
                    pct={summaryStats.femalePct}
                    ofText="women in class"
                    hint={`${summaryStats.attendingFemaleCount} females · ${summaryStats.attendingMaleCount} males attended`}
                />

                {attendanceMode === 'bootcamp' && (
                    <RegisterStatCard
                        index={2}
                        tone={summaryStats.adherencePct >= 80 ? 'ok' : 'warn'}
                        icon={<Activity size={18} />}
                        label="Session Adherence"
                        status="Engagement"
                        value={`${summaryStats.adherencePct}%`}
                        pct={summaryStats.adherencePct}
                        ofText={`${summaryStats.avgMins} / ${summaryStats.expectedDuration} mins avg`}
                        hint="Average watch duration against session length"
                    />
                )}

                <RegisterStatCard
                    index={attendanceMode === 'bootcamp' ? 3 : 2}
                    tone={summaryStats.absent > 0 ? 'crit' : 'ok'}
                    icon={<FileText size={18} />}
                    label="Absence & Leave"
                    status="HR Audit"
                    value={summaryStats.excused}
                    pct={summaryStats.excusedPct}
                    ofText={`excused · ${summaryStats.absent} unexcused`}
                    hint={`${summaryStats.excused} paid excused · ${summaryStats.absent} AWOL`}
                />
            </section>

            {/* ── FILTER & SEARCH TOOLBAR ── */}
            <div className="do-toolbar">
                <div className="do-toolbar__left" style={{ flex: 1 }}>
                    <div className="do-field" style={{ flex: 1, minWidth: 260, maxWidth: 420 }}>
                        <Search size={14} />
                        <input
                            type="text"
                            placeholder="Search by applicant name, ID, or location…"
                            value={localSearchTerm}
                            onChange={(e) => setLocalSearchTerm(e.target.value)}
                            style={{ width: '100%' }}
                        />
                    </div>

                    <div className="do-field">
                        <Filter size={13} />
                        <span>Daily Status:</span>
                        <select value={statusFilter} onChange={(e) => updateUrlParams({ status: e.target.value })}>
                            <option value="all">All Statuses</option>
                            <option value="present">Present (Full Time)</option>
                            <option value="partial">Partial (Short Hours)</option>
                            <option value="excused_absent">Excused Absence (Paid)</option>
                            <option value="absent">Unexcused Absent (AWOL)</option>
                        </select>
                    </div>

                    {isEcosystemEvent && (
                        <div className="do-field">
                            <MapPin size={13} />
                            <span>Location:</span>
                            <select value={locationFilter} onChange={(e) => updateUrlParams({ location: e.target.value })}>
                                <option value="all">All Locations</option>
                                {uniqueLocations.map(loc => <option key={loc} value={loc}>{loc}</option>)}
                            </select>
                        </div>
                    )}

                    {attendanceMode === 'bootcamp' && (
                        <>
                            <div className="do-field">
                                <Activity size={13} />
                                <span>Compliance:</span>
                                <select value={complianceFilter} onChange={(e) => updateUrlParams({ compliance: e.target.value })}>
                                    <option value="all">All Performance Bands</option>
                                    <option value="high">High Compliance (80%+)</option>
                                    <option value="mid">Moderate Risk (50% - 79%)</option>
                                    <option value="low">Critical Risk (1% - 49%)</option>
                                    <option value="zero">Zero Engagement (0%)</option>
                                </select>
                            </div>

                            <div className="do-field">
                                <ShieldCheck size={13} />
                                <span>Integrity:</span>
                                <select value={overrideFilter} onChange={(e) => updateUrlParams({ override: e.target.value })}>
                                    <option value="all">All Records</option>
                                    <option value="system">System Calculated (Zoom)</option>
                                    <option value="overridden">Manually Overridden</option>
                                </select>
                            </div>
                        </>
                    )}
                </div>

                <div className="do-toolbar__right">
                    {hasActiveFilters && (
                        <button type="button" onClick={handleClearFilters} className="do-btn do-btn--crit">
                            <FilterX size={13} /> Clear Filters
                        </button>
                    )}

                    {isLocked && (
                        <span className="do-chip">
                            <Lock size={11} style={{ marginRight: 5 }} /> Register Locked
                        </span>
                    )}
                </div>
            </div>

            {/* ── REGISTER LEDGER PANEL ── */}
            <div className="do-panel" style={{ opacity: isLocked ? 0.88 : 1, transition: 'opacity 0.25s ease' }}>
                <div className="do-panel__head">
                    <h3><Users size={16} /> Active Cohort Roster</h3>
                    <span className="do-chip">Showing {filteredLearners.length} Active Records</span>
                </div>

                <div className="mlab-table-wrap" style={{ border: 'none', borderRadius: 0 }}>
                    <table className="mlab-table" style={{ tableLayout: 'fixed' }}>
                        <colgroup>
                            <col style={{ width: '24%' }} />
                            {isEcosystemEvent && <col style={{ width: '12%' }} />}
                            <col style={{ width: '15%' }} />
                            <col style={{ width: '13%' }} />
                            <col style={{ width: '22%' }} />
                            <col style={{ width: '16%' }} />
                            <col style={{ width: '10%' }} />
                        </colgroup>
                        <thead>
                            <tr>
                                <th>Learner Identity</th>
                                {isEcosystemEvent && <th>Location</th>}
                                <th>ID Number</th>
                                <th>Current Status</th>
                                <th>{attendanceMode === 'bootcamp' ? 'Duration & Compliance' : 'Evidence / Note'}</th>
                                <th>Stipend Payout Weight</th>
                                <th style={{ textAlign: 'right' }}>Actions</th>
                            </tr>
                        </thead>
                        <tbody>
                            {paginatedLearners.length > 0 ? paginatedLearners.map(learner => {
                                const locationStr = String(learner.demographics?.province || learner.demographics?.municipality || learner.demographics?.city || learner.province || learner.city || 'Not specified');
                                const isPartial = learner.status === 'Partial';
                                const isExcused = learner.status === 'Excused_Absent';
                                const rowTone = isPartial ? 'do-t-warn' : isExcused ? 'do-t-info' : learner.isPresent ? 'do-t-ok' : 'do-t-crit';

                                return (
                                    <tr key={learner.idNumber || learner.id} className={`do-reg-row ${rowTone}`}>
                                        {/* Learner Info */}
                                        <td>
                                            <div className="do-reg-learner">
                                                <span className="do-reg-avatar">
                                                    {(learner.fullName || '?').charAt(0)}
                                                </span>
                                                <div className="do-reg-learner__meta">
                                                    <strong>{learner.fullName}</strong>
                                                    <span>Enrolled Student</span>
                                                </div>
                                            </div>
                                        </td>

                                        {/* Location Column */}
                                        {isEcosystemEvent && (
                                            <td>
                                                <span className="do-reg-loc">
                                                    <MapPin size={12} /> {locationStr}
                                                </span>
                                            </td>
                                        )}

                                        {/* ID Number */}
                                        <td>
                                            <span className="do-reg-id">
                                                {learner.idNumber || 'N/A'}
                                            </span>
                                        </td>

                                        {/* Status Badge */}
                                        <td>
                                            <span className={`do-status ${rowTone}`}>
                                                {learner.status?.replace('_', ' ')}
                                            </span>
                                        </td>

                                        {/* Evidence / Duration Column */}
                                        <td>
                                            {attendanceMode === 'bootcamp' ? (
                                                <div className="do-reg-evidence">
                                                    {isEcosystemEvent ? (
                                                        <div className="do-reg-duration">
                                                            <Globe size={13} />
                                                            <strong>Full-Day Ecosystem Event</strong>
                                                        </div>
                                                    ) : (
                                                        <div className="do-reg-duration">
                                                            <Clock size={13} />
                                                            <strong>{learner.actualDuration} mins</strong>
                                                            <span>/ {learner.expectedDuration} mins expected</span>
                                                        </div>
                                                    )}

                                                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                                        <span className={`do-status ${learner.compliancePct >= 80 ? 'do-t-ok' : learner.compliancePct >= 50 ? 'do-t-warn' : 'do-t-crit'}`}>
                                                            {learner.compliancePct}% Compliance
                                                        </span>

                                                        {learner.overridden && (
                                                            <span className="do-status do-t-warn">
                                                                <ShieldAlert size={10} /> Override
                                                            </span>
                                                        )}
                                                    </div>

                                                    {learner.reason && (
                                                        <span className="do-reg-note">"{learner.reason}"</span>
                                                    )}

                                                    {learner.evidence?.documentUrl && (
                                                        <a href={learner.evidence.documentUrl} target="_blank" rel="noreferrer" className="do-reg-proof">
                                                            <DownloadCloud size={12} /> View Attached Proof
                                                        </a>
                                                    )}
                                                </div>
                                            ) : (
                                                <div className="do-reg-evidence">
                                                    <span className="do-reg-note">
                                                        "{learner.reason || 'No specific reason provided'}"
                                                    </span>
                                                    {(learner.proof || learner.evidence?.documentUrl) && (
                                                        <a href={learner.proof?.url || learner.evidence?.documentUrl} target="_blank" rel="noreferrer" className="do-reg-proof">
                                                            <DownloadCloud size={12} /> View Attached Proof
                                                        </a>
                                                    )}
                                                </div>
                                            )}
                                        </td>

                                        {/* Stipend Weight Discretion Selector */}
                                        <td>
                                            {isPartial ? (
                                                <div style={{ display: 'inline-flex', gap: 4 }}>
                                                    <button
                                                        type="button"
                                                        disabled={isLocked}
                                                        onClick={() => handleWeightToggle(learner, 0.5)}
                                                        className={`do-btn do-btn--xs ${learner.stipendWeight === 0.5 ? 'do-btn--warn' : 'do-btn--outline'}`}
                                                    >
                                                        0.5 Half
                                                    </button>
                                                    <button
                                                        type="button"
                                                        disabled={isLocked}
                                                        onClick={() => handleWeightToggle(learner, 1.0)}
                                                        className={`do-btn do-btn--xs ${learner.stipendWeight === 1.0 ? 'do-btn--accent' : 'do-btn--outline'}`}
                                                    >
                                                        1.0 Full
                                                    </button>
                                                </div>
                                            ) : (
                                                <span className={`do-reg-weight ${learner.status === 'Absent' ? 'is-unpaid' : 'is-paid'}`}>
                                                    {learner.status === 'Absent' ? '0.0 Rate (Unpaid)' : '1.0 Rate (Full Pay)'}
                                                </span>
                                            )}
                                        </td>

                                        {/* Actions */}
                                        <td style={{ textAlign: 'right' }}>
                                            <button
                                                type="button"
                                                disabled={isLocked}
                                                className="do-btn do-btn--outline do-btn--xs"
                                                onClick={() => handleStatusRotate(learner)}
                                            >
                                                Rotate Status
                                            </button>
                                        </td>
                                    </tr>
                                );
                            }) : (
                                <tr>
                                    <td colSpan={7}>
                                        <div className="do-empty">
                                            No active learners match your current filter settings.
                                        </div>
                                    </td>
                                </tr>
                            )}
                        </tbody>
                    </table>
                </div>

                {/* PAGINATION FOOTER */}
                {totalPages > 1 && (
                    <div className="do-pagination">
                        <span>
                            Showing <strong>{(currentPage - 1) * ITEMS_PER_PAGE + 1}</strong> to <strong>{Math.min(currentPage * ITEMS_PER_PAGE, filteredLearners.length)}</strong> of <strong>{filteredLearners.length}</strong> active records
                        </span>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <button
                                type="button"
                                onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                                disabled={currentPage === 1}
                                className="do-btn do-btn--outline"
                            >
                                <ChevronLeft size={14} /> Previous
                            </button>
                            <span style={{ fontFamily: 'var(--font-heading)', fontSize: '0.75rem', fontWeight: 700, padding: '0 6px' }}>
                                Page {currentPage} of {totalPages}
                            </span>
                            <button
                                type="button"
                                onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                                disabled={currentPage === totalPages}
                                className="do-btn do-btn--outline"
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
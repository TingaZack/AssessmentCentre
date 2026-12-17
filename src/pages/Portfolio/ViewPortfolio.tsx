// src/components/views/ViewPortfolio/ViewPortfolio.tsx

import React, { useEffect, useState, useMemo, useCallback } from 'react';
import { useParams, useNavigate, useLocation, useSearchParams } from 'react-router-dom';
import {
    User, Calendar, FileText, CheckCircle, AlertTriangle, AlertCircle, Clock,
    BookOpen, Briefcase, FileBadge, Eye, Edit3,
    ShieldCheck, Award, Loader2, BarChart2,
    RotateCcw, Download, X, Menu, Search,
    Filter, ChevronLeft, ChevronRight,
    ArrowUpDown, CheckSquare, Square, Printer, Layers, ShieldAlert,
    Timer, Lock, ChevronDown, ChevronUp, CheckCircle2, ClipboardList, Sparkles, RefreshCw, Send,
    Play, Info, MessageSquare, Trash2
} from 'lucide-react';
import {
    collection, query, where, getDocs, doc, getDoc, limit,
    setDoc, updateDoc, deleteDoc, deleteField, onSnapshot, addDoc, writeBatch,
    arrayUnion, arrayRemove
} from 'firebase/firestore';
import { signOut } from 'firebase/auth';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { auth, db } from '../../lib/firebase';
import { useStore } from '../../store/useStore';
import { Sidebar } from '../../components/dashboard/Sidebar/Sidebar';
import { ToastContainer, useToast } from '../../components/common/Toast/Toast';
import { StatusModal, type StatusType } from '../../components/common/StatusModal/StatusModal';
import { NotificationBell } from '../../components/common/NotificationBell/NotificationBell';
import { createPortal } from 'react-dom';
import { useStickyDockOffset } from '../../hooks/useStickyDockOffset';

import './ViewPortfolio.css';
import Loader from '../../components/common/Loader/Loader';
import moment from 'moment';
import { WorkplaceLogViewerModal } from '../../components/views/WorkplaceLogViewerModal/WorkplaceLogViewerModal';

import { WorkplaceModuleBulkPrintable } from './WorkplaceModuleBulkPrintable';
import { SurveyEnginePlayer } from '../../components/common/SurveyEnginePlayer/SurveyEnginePlayer';
import { RemediationModal } from '../FacilitatorDashboard/SubmissionReview/SubmissionReview/SubmissionReviewModals';
import { CommunityHub } from './CommunityHub';
import { QCTOPoEDossierManager } from './QCTOPoEDossierManager';

// -----------------------------------------------------------------------------
// Domain Interfaces and Types
// -----------------------------------------------------------------------------

export type SECAMLevel = 1 | 2 | 3 | 4;
export type CompetencyStatus = 'HC' | 'C' | 'DEV' | 'NYC' | '1' | '2' | '3' | '4' | null;
type Tone = 'ok' | 'info' | 'warn' | 'crit' | 'neutral' | 'violet';

interface LearnerSubmission {
    id: string;
    assessmentId: string;
    learnerId: string;
    enrollmentId: string;
    authUid?: string;
    cohortId?: string;
    title: string;
    type: string;
    status: 'not_started' | 'in_progress' | 'submitted' | 'awaiting_learner_signoff' | 'facilitator_reviewed' | 'returned' | 'graded' | 'moderated' | 'appealed' | 'missed' | 'violation' | 'upcoming' | 'scheduled';
    assignedAt: string;
    startedAt?: string;
    marks: number;
    totalMarks: number;
    competency?: CompetencyStatus;
    moduleNumber?: string;
    moduleType?: 'knowledge' | 'practical' | 'workplace' | 'other';
    timeLimit?: number;
    isScheduled?: boolean;
    scheduledDate?: string;
    moderation?: { outcome?: 'Endorsed' | 'Returned' };
    appeal?: { status?: 'pending' | 'upheld' | 'rejected', reason?: string, date?: string };
    qualificationName?: string;
    attemptNumber?: number;
    dueDate?: string;
    facilitatorName?: string;
    assessorName?: string;
    rawLogData?: any;
    surveyId?: string;
    isBootcamp?: boolean;
    framework?: 'secam' | 'qcto';
    remediationNotes?: string;
    latestCoachingLog?: any;
}

type TabId = 'overview' | 'knowledge' | 'practical' | 'workplace' | 'other' | 'community' | 'compliance';

const TABS: { id: TabId; label: string; icon: any }[] = [
    { id: 'overview', label: 'Overview', icon: BarChart2 },
    { id: 'knowledge', label: 'Knowledge', icon: BookOpen },
    { id: 'practical', label: 'Practical', icon: Briefcase },
    { id: 'workplace', label: 'Workplace', icon: Layers },
    { id: 'community', label: 'Community', icon: MessageSquare },
    { id: 'compliance', label: 'Compliance', icon: FileBadge },
];

const INFORMAL_TYPES = ['practice', 'mock', 'informal', 'quiz'];
const SEGMENTS = 24;

const isUnstartedSubmission = (data: any): boolean => {
    const st = String(data?.status || '').toLowerCase();
    const hasAnswers = Boolean(data?.answers && Object.keys(data.answers).length > 0);
    return (
        (st === 'not_started' || st === 'upcoming' || !st) &&
        !hasAnswers &&
        !data?.submittedAt &&
        !data?.grading?.gradedAt
    );
};

const commitInChunks = async (ops: Array<(batch: ReturnType<typeof writeBatch>) => void>) => {
    const CHUNK_SIZE = 400;
    for (let i = 0; i < ops.length; i += CHUNK_SIZE) {
        const batch = writeBatch(db);
        ops.slice(i, i + CHUNK_SIZE).forEach((op) => op(batch));
        await batch.commit();
    }
};

// -----------------------------------------------------------------------------
// Reusable Design-System KPI Card and Meter Components
// -----------------------------------------------------------------------------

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

const PortfolioStatCard: React.FC<{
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

// -----------------------------------------------------------------------------
// Assessment Type and Loading Helpers
// -----------------------------------------------------------------------------

const getTypeBadge = (type: any) => {
    const t = String(type || '').toLowerCase();
    if (t.includes('formative')) return <span className="do-status do-t-ok">Formative</span>;
    if (t.includes('summative')) return <span className="do-status do-t-violet">Summative</span>;
    if (t.includes('capstone') || t.includes('task')) return <span className="do-status do-t-neutral">Task / Capstone</span>;
    if (t.includes('observation')) return <span className="do-status do-t-info">Observation</span>;
    if (t.includes('logbook')) return <span className="do-status do-t-warn">Logbook</span>;
    return <span className="do-status do-t-neutral">{type ? String(type) : 'Task'}</span>;
};

const SkeletonPulse: React.FC<{ className?: string; style?: React.CSSProperties }> = ({ className, style }) => (
    <div className={`vp-skeleton ${className || ''}`} style={style} />
);

const TableSkeleton: React.FC = () => (
    <div style={{ padding: '1.5rem' }}>
        {[...Array(5)].map((_, i) => (
            <div key={i} style={{ display: 'flex', gap: '1rem', marginBottom: '1rem', alignItems: 'center' }}>
                <SkeletonPulse className="vp-skeleton-text" style={{ width: '40%' }} />
                <SkeletonPulse className="vp-skeleton-text" style={{ width: '20%' }} />
                <SkeletonPulse className="vp-skeleton-text" style={{ width: '15%' }} />
                <SkeletonPulse className="vp-skeleton-text" style={{ width: '25%' }} />
            </div>
        ))}
    </div>
);

const ProgressRing: React.FC<{ progress: number; size?: number }> = ({ progress, size = 40 }) => {
    const radius = 16;
    const circumference = 2 * Math.PI * radius;
    const strokeDashoffset = circumference - (progress / 100) * circumference;

    return (
        <svg width={size} height={size} viewBox="0 0 40 40" className="vp-progress-ring">
            <circle cx="20" cy="20" r={radius} stroke="#e2e8f0" strokeWidth="4" fill="none" />
            <circle
                cx="20"
                cy="20"
                r={radius}
                stroke="#94c73d"
                strokeWidth="4"
                fill="none"
                strokeDasharray={circumference}
                strokeDashoffset={strokeDashoffset}
                strokeLinecap="butt"
                style={{ transition: 'stroke-dashoffset 0.5s ease-out', transform: 'rotate(-90deg)', transformOrigin: '50% 50%' }}
            />
        </svg>
    );
};

// -----------------------------------------------------------------------------
// Support and Remediation Session Scheduling Modal
// -----------------------------------------------------------------------------

const ScheduleSessionModal: React.FC<{
    learner: any;
    user: any;
    context?: LearnerSubmission | null;
    staffList: any[];
    cohortsList: any[];
    onClose: () => void;
    toast: any;
}> = ({ learner, user, context, staffList, cohortsList, onClose, toast }) => {
    const isLearner = user?.role === 'learner';
    const isMissedContext = context?.status === 'missed';
    const isNYCContext = context && (context.competency === 'NYC' || context.competency === 'DEV' || context.competency === '1' || context.competency === '2');

    const defaultCategory = isMissedContext
        ? 'Missed Assessment Re-schedule Request'
        : isNYCContext
            ? 'Academic Support & Remediation'
            : 'General Check-in';

    const defaultTopic = context
        ? isMissedContext
            ? `Requesting re-schedule for missed assessment: ${context.moduleNumber || ''} - ${context.title}`
            : isNYCContext
                ? `Remediation Coaching Request for ${context.moduleNumber || 'Module'}: ${context.title}`
                : `Regarding ${context.moduleNumber || 'Assessment'}: ${context.title}`
        : '';

    const [category, setCategory] = useState(defaultCategory);
    const [topic, setTopic] = useState(defaultTopic);
    const [dateTime, setDateTime] = useState('');
    const [isSubmitting, setIsSubmitting] = useState(false);

    const activeCohort = cohortsList?.find(c => c.id === (context?.cohortId || learner.cohortId));
    const facilitator = staffList?.find(s => s.id === activeCohort?.facilitatorId);

    const resolvedStaffId = isLearner ? (facilitator?.id || 'unassigned') : user.uid;
    const resolvedStaffEmail = isLearner ? (facilitator?.email || 'codetribe@mlab.co.za') : user.email;
    const resolvedStaffName = isLearner ? (facilitator?.fullName || context?.facilitatorName || 'Facilitator') : user.fullName;

    const resolvedLearnerId = learner.learnerId || learner.id;
    const resolvedLearnerEmail = learner.email || learner.demographics?.learnerEmailAddress || 'noreply@mlab.co.za';
    const resolvedLearnerName = learner.fullName;

    const handleSubmit = async () => {
        if (!dateTime || !topic) {
            toast.error("Please fill in all fields.");
            return;
        }

        setIsSubmitting(true);
        try {
            const functions = getFunctions();
            const scheduleCoachingSession = httpsCallable(functions, 'scheduleCoachingSession');

            await scheduleCoachingSession({
                learnerId: resolvedLearnerId,
                learnerEmail: resolvedLearnerEmail,
                learnerName: resolvedLearnerName,
                staffId: resolvedStaffId,
                staffEmail: resolvedStaffEmail,
                staffName: resolvedStaffName,
                dateTime,
                topic,
                sessionCategory: category,
                assessmentId: context ? context.assessmentId : null
            });

            if (context?.id && isLearner) {
                await updateDoc(doc(db, 'learner_submissions', context.id), {
                    coachingRequested: true,
                    coachingRequestedAt: new Date().toISOString()
                });
            }

            toast.success(isLearner ? "Re-assessment request submitted to facilitator!" : "Support session scheduled successfully! Invites sent.");
            onClose();
        } catch (error: any) {
            toast.error(error.message || "Failed to schedule session.");
        } finally {
            setIsSubmitting(false);
        }
    };

    return createPortal(
        <div className="do-page do-modal-overlay" onClick={onClose}>
            <div className="do-modal do-t-info" onClick={e => e.stopPropagation()} style={{ maxWidth: 520 }}>
                <div className="do-modal__head">
                    <div className="do-card__icon"><Calendar size={18} /></div>
                    <div className="do-modal__titles">
                        <h2>{isLearner ? 'Apply for Re-assessment / Support' : 'Schedule Support Session'}</h2>
                        <p>
                            {isLearner
                                ? 'Request a remediation session or re-assessment slot with your facilitator.'
                                : `Set up a 1-on-1 Google Meet session with ${learner.fullName}.`}
                        </p>
                    </div>
                    <button type="button" className="do-modal__close" onClick={onClose}>
                        <X size={16} />
                    </button>
                </div>

                <div className="do-modal__body">
                    {context && (
                        <div
                            className="do-modal__subject"
                            style={{
                                borderLeftColor: isMissedContext ? '#dc2626' : 'var(--do-accent-deep)',
                                background: isMissedContext ? '#fef2f2' : 'var(--do-accent-bg)'
                            }}
                        >
                            <span style={{ color: isMissedContext ? '#b91c1c' : 'var(--do-accent-deep)' }}>
                                {isMissedContext ? 'Missed Assessment Linked' : 'Module Context Linked'}: {context.moduleNumber || 'Assessment'}
                            </span>
                            <strong style={{ fontSize: '0.82rem' }}>{context.title}</strong>
                        </div>
                    )}

                    <div className="do-modal__field">
                        <label>Session Category</label>
                        <select value={category} onChange={e => setCategory(e.target.value)}>
                            <option value="Academic Support & Remediation">Academic Support & Remediation</option>
                            <option value="Missed Assessment Re-schedule Request">Missed Assessment Re-schedule Request</option>
                            <option value="Career Guidance & Placement">Career Guidance & Placement</option>
                            <option value="Wellness & Personal Support">Wellness & Personal Support</option>
                            <option value="General Check-in">General Check-in</option>
                        </select>
                    </div>

                    <div className="do-modal__field">
                        <label>Preferred Date & Time</label>
                        <div className="do-field" style={{ width: '100%', height: 38 }}>
                            <input
                                type="datetime-local"
                                style={{ width: '100%' }}
                                value={dateTime}
                                onChange={e => setDateTime(e.target.value)}
                            />
                        </div>
                    </div>

                    <div className="do-modal__field">
                        <label>Reason / Notes</label>
                        <textarea
                            rows={3}
                            placeholder={isLearner ? "Explain why you missed the assessment or what areas you need coaching on..." : "What will this session cover?"}
                            value={topic}
                            onChange={e => setTopic(e.target.value)}
                            style={{ resize: 'vertical' }}
                        />
                    </div>
                </div>

                <div className="do-modal__foot">
                    <button type="button" onClick={onClose} className="do-btn do-btn--outline">Cancel</button>
                    <button type="button" onClick={handleSubmit} disabled={isSubmitting} className="do-btn do-btn--accent">
                        {isSubmitting ? <Loader2 size={14} className="spin" /> : <Send size={13} />}
                        {isLearner ? 'Submit Request' : 'Schedule & Invite'}
                    </button>
                </div>
            </div>
        </div>,
        document.body
    );
};

// -----------------------------------------------------------------------------
// Master Portfolio of Evidence (PoE) Export Generator
// -----------------------------------------------------------------------------

const PoEGenerator: React.FC<{ learnerId: string; requestedByUid: string; cohortId?: string }> = ({
    learnerId,
    requestedByUid,
    cohortId,
}) => {
    const [generating, setGenerating] = useState(false);
    const [progress, setProgress] = useState(0);
    const [progressMsg, setProgressMsg] = useState('');
    const [downloadUrl, setDownloadUrl] = useState<string | null>(null);
    const [errorMsg, setErrorMsg] = useState<string | null>(null);
    const toast = useToast();

    useEffect(() => {
        if (!learnerId || !requestedByUid) return;

        const q = query(
            collection(db, 'poe_export_requests'),
            where('learnerId', '==', learnerId),
            where('requestedBy', '==', requestedByUid)
        );

        const unsubscribe = onSnapshot(q, (snapshot) => {
            if (!snapshot.empty) {
                const allDocs = snapshot.docs.map(d => ({ id: d.id, ...d.data() } as any));
                const scopedDocs = cohortId
                    ? allDocs.filter((d: any) => !d.cohortId || d.cohortId === cohortId)
                    : allDocs;
                const docs = scopedDocs.length > 0 ? scopedDocs : allDocs;
                docs.sort((a, b) => new Date(b.requestedAt).getTime() - new Date(a.requestedAt).getTime());
                const data = docs[0];

                if (data.status === 'processing') {
                    setGenerating(true);
                    setErrorMsg(null);
                    setProgress(data.progress || 0);
                    setProgressMsg(data.progressMessage || 'Initializing...');
                } else if (data.status === 'completed') {
                    setGenerating(false);
                    setProgress(100);
                    setDownloadUrl(data.downloadUrl);
                    if (!downloadUrl && generating) toast.success("Master PoE is ready for download!");
                } else if (data.status === 'error') {
                    setGenerating(false);
                    setErrorMsg(data.errorMessage || "Unknown error occurred.");
                } else if (data.status === 'dismissed') {
                    setErrorMsg(null);
                    setGenerating(false);
                }
            }
        });
        return () => unsubscribe();
    }, [learnerId, requestedByUid, cohortId, downloadUrl, generating, toast]);

    const handleGeneratePoE = async () => {
        setGenerating(true);
        setProgress(0);
        setProgressMsg('Preparing request...');
        setErrorMsg(null);
        try {
            await addDoc(collection(db, 'poe_export_requests'), {
                learnerId,
                cohortId: cohortId || null,
                requestedBy: requestedByUid,
                status: 'processing',
                progress: 0,
                progressMessage: 'Initializing...',
                requestedAt: new Date().toISOString()
            });
        } catch (error: any) {
            setErrorMsg(error.message);
            setGenerating(false);
        }
    };

    const handleDismissError = async () => {
        setErrorMsg(null);
        try {
            const q = query(collection(db, 'poe_export_requests'), where('learnerId', '==', learnerId), where('requestedBy', '==', requestedByUid));
            const snap = await getDocs(q);
            if (!snap.empty) {
                const latest = snap.docs.sort((a, b) => new Date(b.data().requestedAt).getTime() - new Date(a.data().requestedAt).getTime())[0];
                await updateDoc(doc(db, 'poe_export_requests', latest.id), { status: 'dismissed' });
            }
        } catch { }
    };

    return (
        <div className="do-panel" style={{ borderTop: '3px solid var(--do-accent-deep)' }}>
            <div className="do-panel__head">
                <h3><FileText size={15} /> Master Portfolio of Evidence</h3>
                <span className="do-status do-t-ok">QCTO / SECAM Compliant</span>
            </div>

            <div className="do-panel__body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
                    <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--do-muted)' }}>
                        Generate a complete, audit-ready PDF Portfolio of Evidence including the 18-point Assessor PoE Checklist, signed dossier forms, logbooks, assessments, and moderation records.
                    </p>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        {generating ? (
                            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                                <ProgressRing progress={progress} size={40} />
                                <div>
                                    <strong style={{ display: 'block', fontSize: '0.82rem', color: 'var(--do-ink)' }}>{progress}%</strong>
                                    <span style={{ fontSize: '0.72rem', color: 'var(--do-muted)' }}>{progressMsg}</span>
                                </div>
                            </div>
                        ) : downloadUrl ? (
                            <>
                                <a
                                    href={downloadUrl}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="do-btn do-btn--accent"
                                    style={{ textDecoration: 'none' }}
                                >
                                    <Download size={13} /> Download PoE
                                </a>
                                <button type="button" onClick={handleGeneratePoE} className="do-btn do-btn--outline">
                                    <RotateCcw size={13} /> Regenerate
                                </button>
                            </>
                        ) : (
                            <button type="button" onClick={handleGeneratePoE} className="do-btn do-btn--ink">
                                <FileText size={13} /> Generate Master PoE
                            </button>
                        )}
                    </div>
                </div>

                {errorMsg && (
                    <div className="do-modal__subject" style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', borderLeftColor: '#dc2626', background: '#fef2f2' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <AlertTriangle size={16} color="#dc2626" />
                            <div>
                                <strong style={{ color: '#991b1b', fontSize: '0.8rem' }}>Generation Failed</strong>
                                <span style={{ display: 'block', fontSize: '0.75rem', color: '#b91c1c' }}>{errorMsg}</span>
                            </div>
                        </div>
                        <button type="button" onClick={handleDismissError} className="do-btn do-btn--outline do-btn--xs">
                            <X size={13} />
                        </button>
                    </div>
                )}

                <div className="do-modal__subject" style={{ flexDirection: 'row', alignItems: 'center', gap: 8, borderLeftColor: '#f59e0b', background: '#fffbeb' }}>
                    <AlertTriangle size={14} color="#b45309" style={{ flexShrink: 0 }} />
                    <span style={{ fontSize: '0.76rem', color: '#78350f', textTransform: 'none', letterSpacing: 'normal', fontWeight: 500 }}>
                        <strong>Compliance Note:</strong> Ensure all modules are Graded or Moderated and the QCTO PoE Dossier is saved before final export for auditors.
                    </span>
                </div>
            </div>
        </div>
    );
};

// -----------------------------------------------------------------------------
// Batch Assessment Export Modal
// -----------------------------------------------------------------------------

const ExportModal: React.FC<{
    submissions: LearnerSubmission[];
    onClose: () => void;
}> = ({ submissions, onClose }) => {
    const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
    const [format, setFormat] = useState<'pdf' | 'csv'>('pdf');
    const [exporting, setExporting] = useState(false);

    const toggleAll = useCallback(() => {
        if (selectedIds.size === submissions.length) setSelectedIds(new Set());
        else setSelectedIds(new Set(submissions.map(s => s.id)));
    }, [selectedIds, submissions]);

    const toggleOne = useCallback((id: string) => {
        const next = new Set(selectedIds);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        setSelectedIds(next);
    }, [selectedIds]);

    const handleExport = async () => {
        setExporting(true);
        await new Promise(r => setTimeout(r, 1500));
        setExporting(false);
        onClose();
    };

    return createPortal(
        <div className="do-page do-modal-overlay" onClick={onClose}>
            <div className="do-modal do-t-info" onClick={e => e.stopPropagation()} style={{ maxWidth: 560 }}>
                <div className="do-modal__head">
                    <div className="do-card__icon"><Download size={18} /></div>
                    <div className="do-modal__titles">
                        <h2>Export Assessment Data</h2>
                        <p>Select portfolio assessments to bundle into a report.</p>
                    </div>
                    <button type="button" className="do-modal__close" onClick={onClose}><X size={16} /></button>
                </div>

                <div className="do-modal__body" style={{ padding: 0 }}>
                    <div className="do-toolbar" style={{ borderTop: 'none' }}>
                        <div className="do-toolbar__left">
                            <div className="do-field">
                                <span>Format:</span>
                                <select value={format} onChange={e => setFormat(e.target.value as any)}>
                                    <option value="pdf">PDF Report</option>
                                    <option value="csv">CSV Spreadsheet</option>
                                </select>
                            </div>
                        </div>
                        <div className="do-toolbar__right">
                            <button type="button" className="do-btn do-btn--outline do-btn--xs" onClick={toggleAll}>
                                {selectedIds.size === submissions.length ? <CheckSquare size={12} /> : <Square size={12} />}
                                {selectedIds.size === submissions.length ? 'Deselect All' : 'Select All'}
                            </button>
                        </div>
                    </div>

                    <div style={{ maxHeight: 340, overflowY: 'auto' }}>
                        {submissions.map(sub => {
                            const checked = selectedIds.has(sub.id);
                            return (
                                <div
                                    key={sub.id}
                                    onClick={() => toggleOne(sub.id)}
                                    style={{
                                        display: 'flex',
                                        alignItems: 'center',
                                        gap: 12,
                                        padding: '11px 18px',
                                        borderBottom: '1px solid var(--do-line-soft)',
                                        cursor: 'pointer',
                                        background: checked ? 'var(--do-accent-bg)' : 'var(--do-surface)'
                                    }}
                                >
                                    {checked
                                        ? <CheckSquare size={16} color="var(--do-accent-deep)" />
                                        : <Square size={16} color="var(--do-muted)" />}
                                    <div style={{ flex: 1, minWidth: 0 }}>
                                        <strong style={{ display: 'block', color: 'var(--do-ink)', fontSize: '0.84rem' }}>
                                            {sub.title}
                                        </strong>
                                        <div style={{ fontSize: '0.74rem', color: 'var(--do-muted)', display: 'flex', gap: 8, alignItems: 'center', marginTop: 4 }}>
                                            <span>{sub.moduleNumber || 'General'}</span>
                                            {getTypeBadge(sub.type)}
                                            <span>· {String(sub.status || '').replace(/_/g, ' ')}</span>
                                        </div>
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                </div>

                <div className="do-modal__foot">
                    <button type="button" onClick={onClose} className="do-btn do-btn--outline">Cancel</button>
                    <button
                        type="button"
                        onClick={handleExport}
                        disabled={selectedIds.size === 0 || exporting}
                        className="do-btn do-btn--accent"
                    >
                        {exporting ? <Loader2 size={14} className="spin" /> : <Download size={13} />}
                        Export {selectedIds.size > 0 && `(${selectedIds.size})`}
                    </button>
                </div>
            </div>
        </div>,
        document.body
    );
};

// =============================================================================
// Main Learner Portfolio View Component
// =============================================================================

export const ViewPortfolio: React.FC = () => {
    const { id: routeId } = useParams();
    const navigate = useNavigate();
    const location = useLocation();
    const [searchParams, setSearchParams] = useSearchParams();
    const toast = useToast();
    const { dockRef } = useStickyDockOffset();

    // Resolve target cohort ID from query parameters or route navigation state
    const targetCohortId = searchParams.get('cohortId') || (location.state as any)?.cohortId || undefined;

    // Global store bindings
    const {
        user, learners, learnersLoading, programmes, cohorts,
        fetchLearners, fetchProgrammes, fetchCohorts,
        employers, fetchEmployers,
        placements, fetchPlacements,
        staff, fetchStaff
    } = useStore() as any;

    const [submissions, setSubmissions] = useState<LearnerSubmission[]>([]);
    const [loadingSubmissions, setLoadingSubmissions] = useState(true);

    // Post-assessment survey tracking state
    const [assessmentSurveyMap, setAssessmentSurveyMap] = useState(new Map());
    const [completedSurveyIds, setCompletedSurveyIds] = useState<Set<string>>(new Set());
    const [showSurveyPlayerModal, setShowSurveyPlayerModal] = useState<{ surveyId: string; assessmentId: string; cohortId?: string; submissionId?: string } | null>(null);

    // URL-synchronized tab state
    const urlTab = searchParams.get('tab') as TabId | null;
    const validTabs: TabId[] = ['overview', 'knowledge', 'practical', 'workplace', 'other', 'community', 'compliance'];
    const activeTab: TabId = urlTab && validTabs.includes(urlTab) ? urlTab : 'overview';

    const setActiveTab = (tab: TabId) => {
        setSearchParams((prev) => {
            prev.set('tab', tab);
            prev.delete('expanded');
            return prev;
        }, { replace: true });
    };

    // Filtering, sorting, and pagination state
    const [searchTerm, setSearchTerm] = useState('');
    const [statusFilter, setStatusFilter] = useState<string>('all');
    const [sortBy, setSortBy] = useState<'module' | 'date' | 'status' | 'title'>('module');
    const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');

    // Modals and print compilation state
    const [showLogModal, setShowLogModal] = useState(false);
    const [selectedLog, setSelectedLog] = useState<any>(null);

    const [bulkPrintPayload, setBulkPrintPayload] = useState<{
        moduleCode: string;
        moduleTopics: any[];
        logs: any[];
        mentorName: string;
        assessorName: string;
        learnerSig: string;
        mentorSig: string;
        assessorSig: string;
        employerDetails: any;
    } | null>(null);
    const [isCompilingPrint, setIsCompilingPrint] = useState<boolean>(false);

    const [remediationTarget, setRemediationTarget] = useState<LearnerSubmission | null>(null);
    const [existingAssessmentIds, setExistingAssessmentIds] = useState<Set<string> | null>(null);
    const [revokeTarget, setRevokeTarget] = useState<LearnerSubmission | null>(null);
    const [isRevoking, setIsRevoking] = useState(false);
    const [revokeStats, setRevokeStats] = useState<{
        loading: boolean;
        isOrphaned: boolean;
        cohortTotal: number;
        cohortUnstarted: number;
        cohortWithWork: number;
    }>({ loading: false, isOrphaned: false, cohortTotal: 0, cohortUnstarted: 0, cohortWithWork: 0 });
    const [confirmModal, setConfirmModal] = useState<{
        type: StatusType;
        title: string;
        message: string;
        confirmText: string;
        cancelText?: string;
        onConfirm: () => void;
    } | null>(null);
    const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
    const [showExportModal, setShowExportModal] = useState(false);
    const [showScheduleModal, setShowScheduleModal] = useState(false);
    const [scheduleContext, setScheduleContext] = useState<LearnerSubmission | null>(null);
    const [currentPage, setCurrentPage] = useState(1);
    const itemsPerPage = 15;

    // Community channel unread badge counter
    const [globalUnreadCommunityCount, setGlobalUnreadCommunityCount] = useState(0);

    // URL-persisted accordion expansion state for module-grouped tables
    const urlExpanded = searchParams.get('expanded');
    const expandedModules = useMemo(() => new Set(urlExpanded ? urlExpanded.split(',') : []), [urlExpanded]);

    const toggleModuleAccordion = (moduleCode: string) => {
        setSearchParams((prev) => {
            const current = new Set(prev.get('expanded') ? prev.get('expanded')!.split(',') : []);

            if (current.has(moduleCode)) {
                current.delete(moduleCode);
            } else {
                current.add(moduleCode);
            }

            if (current.size > 0) {
                prev.set('expanded', Array.from(current).join(','));
            } else {
                prev.delete('expanded');
            }
            return prev;
        }, { replace: true });
    };

    const [directLearnerRecord, setDirectLearnerRecord] = useState<any>(null);
    const [loadingDirectLearner, setLoadingDirectLearner] = useState<boolean>(false);

    // -------------------------------------------------------------------------
    // Hydrate Core Store Collections & Own Learner Profile (POPIA-Compliant)
    // -------------------------------------------------------------------------
    useEffect(() => {
        const isLearnerRole = user?.role === 'learner';

        if (!programmes || !programmes.length) fetchProgrammes();
        if (!cohorts || !cohorts.length) fetchCohorts();
        if (!staff || !staff.length) fetchStaff();
        if (!employers || !employers.length) {
            if (typeof fetchEmployers === 'function') fetchEmployers();
        }

        if (!isLearnerRole) {
            if (!learners || !learners.length) fetchLearners();
            if (!placements || !placements.length) {
                if (typeof fetchPlacements === 'function') fetchPlacements();
            }
            return;
        }

        // For learner role, query only the authenticated caller's own learner document
        if (!user?.uid) return;
        let cancelled = false;
        setLoadingDirectLearner(true);

        const fetchOwnLearnerDoc = async () => {
            try {
                const qAuth = query(collection(db, 'learners'), where('authUid', '==', user.uid), limit(1));
                const snapAuth = await getDocs(qAuth);
                if (!snapAuth.empty) {
                    if (!cancelled) setDirectLearnerRecord({ id: snapAuth.docs[0].id, ...snapAuth.docs[0].data() });
                    return;
                }

                if (routeId) {
                    const directSnap = await getDoc(doc(db, 'learners', routeId));
                    if (directSnap.exists()) {
                        if (!cancelled) setDirectLearnerRecord({ id: directSnap.id, ...directSnap.data() });
                        return;
                    }
                }

                if (user.email) {
                    const qEmail = query(collection(db, 'learners'), where('email', '==', user.email), limit(1));
                    const snapEmail = await getDocs(qEmail);
                    if (!snapEmail.empty && !cancelled) {
                        setDirectLearnerRecord({ id: snapEmail.docs[0].id, ...snapEmail.docs[0].data() });
                    }
                }
            } catch (err) {
                console.warn('Direct learner lookup notice:', err);
            } finally {
                if (!cancelled) setLoadingDirectLearner(false);
            }
        };

        fetchOwnLearnerDoc();
        return () => { cancelled = true; };
    }, [user?.uid, user?.role, user?.email, routeId]);

    // -------------------------------------------------------------------------
    // Resolve Active Enrollment, Cohort, Assigned Faculty, and Qualification
    // -------------------------------------------------------------------------
    const enrollment = useMemo(() => {
        if (!routeId) return undefined;

        if (user?.role === 'learner' && directLearnerRecord) {
            return targetCohortId
                ? { ...directLearnerRecord, cohortId: targetCohortId, cohortName: undefined }
                : directLearnerRecord;
        }

        const records = (learners || []).filter((l: any) =>
            l.enrollmentId === routeId || l.id === routeId || l.learnerId === routeId || l.idNumber === routeId
        );

        if (!records.length) return undefined;

        const base = targetCohortId ? (records.find((l: any) => l.cohortId === targetCohortId) || records[0]) : records[0];

        return targetCohortId ? {
            ...base,
            cohortId: targetCohortId,
            cohortName: undefined
        } : base;
    }, [learners, routeId, targetCohortId, user?.role, directLearnerRecord]);

    const activeCohort = useMemo(() => {
        return cohorts.find((c: any) => c.id === (targetCohortId || enrollment?.cohortId));
    }, [cohorts, targetCohortId, enrollment]);

    const activeCohortName = activeCohort?.name || (enrollment as any)?.cohortName || "Dormant Profile (Unassigned)";
    const effectiveStartDate = activeCohort?.startDate || enrollment?.trainingStartDate;
    const effectiveEndDate = activeCohort?.endDate || (enrollment as any)?.trainingEndDate;

    // Resolve assigned Facilitator, Assistant Facilitator, Assessor, and Moderator from activeCohort & staff store
    const assignedTeam = useMemo(() => {
        const resolveStaffName = (staffId?: string, fallbackName?: string) => {
            if (staffId && Array.isArray(staff)) {
                const match = staff.find((s: any) => s.id === staffId || s.authUid === staffId);
                if (match?.fullName) return match.fullName;
                if (match?.firstName || match?.lastName) {
                    return `${match.firstName || ''} ${match.lastName || ''}`.trim();
                }
            }
            return fallbackName || 'Unassigned';
        };

        const c = activeCohort as any;
        return {
            facilitator: resolveStaffName(c?.facilitatorId, c?.facilitatorName),
            assistantFacilitator: resolveStaffName(
                c?.assistantFacilitatorId || c?.supportFacilitatorId,
                c?.assistantFacilitatorName || c?.supportFacilitatorName
            ),
            assessor: resolveStaffName(c?.assessorId, c?.assessorName),
            moderator: resolveStaffName(c?.moderatorId, c?.moderatorName)
        };
    }, [activeCohort, staff]);

    const matchingProgramme = useMemo(() => {
        if (!programmes || !programmes.length || !enrollment) return null;
        const activeCohortId = targetCohortId || enrollment.cohortId;
        if (activeCohortId && cohorts.length) {
            const linked = cohorts.find((c: any) => c.id === activeCohortId);
            const templateId = (linked as any)?.programmeId || (linked as any)?.qualificationId;
            const prog = programmes.find((p: any) => p.id === templateId);
            if (prog) return prog;
        }
        return programmes.find((p: any) => String(p.saqaId || '') === String(enrollment.qualification?.saqaId || '')) || null;
    }, [programmes, cohorts, enrollment, targetCohortId]);

    // Fetch completed survey response IDs for this learner
    useEffect(() => {
        if (!enrollment) return;

        const currentUid = auth.currentUser?.uid || user?.uid;
        if (!currentUid) return;

        const targetIds = Array.from(new Set([currentUid, enrollment.learnerId, enrollment.authUid].filter(Boolean)));

        const fetchResponses = async () => {
            try {
                let snap;
                if (user?.role === 'learner') {
                    const q = query(collection(db, 'survey_responses'), where('learnerId', '==', currentUid));
                    snap = await getDocs(q);
                } else {
                    const q = query(collection(db, 'survey_responses'), where('learnerId', 'in', targetIds));
                    snap = await getDocs(q);
                }

                const completedSet = new Set<string>();
                snap.docs.forEach(d => {
                    const data = d.data();
                    if (data.surveyId) completedSet.add(data.surveyId);
                });
                setCompletedSurveyIds(completedSet);
            } catch (err: any) {
                console.warn("Survey responses lookup bypassed:", err.message);
            }
        };

        fetchResponses();
    }, [enrollment, user?.uid, user?.role]);

    // Resolve active host employer placement details for workplace logbooks
    const activeEmployerDetails = useMemo(() => {
        if (!enrollment || !employers || !placements) return null;

        const targetId = enrollment.learnerId || enrollment.id;

        const activePlacement = placements
            .filter((p: any) => p.learnerId === targetId && ['Active Placement', 'Pending Match', 'active'].includes(p.status))
            .sort((a: any, b: any) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime())[0];

        if (activePlacement?.employerId) {
            const matchedEmployer = employers.find((e: any) => e.id === activePlacement.employerId);
            if (matchedEmployer) {
                return {
                    companyName: matchedEmployer.name,
                    address: matchedEmployer.physicalAddress || 'Address missing in system',
                    workTelephone: matchedEmployer.contactPhone || 'Phone unlisted',
                    email: matchedEmployer.contactEmail || 'Email unlisted'
                };
            }
        }
        return null;
    }, [enrollment, employers, placements]);

    // Real-time unread message counter scoped to accessible cohort channels
    useEffect(() => {
        const resolvedCohortId = targetCohortId || enrollment?.cohortId;
        if (!resolvedCohortId || !user?.uid) return;

        let unsubMessages: (() => void) | null = null;

        const channelsQ = query(
            collection(db, 'community_channels'),
            where('cohortId', '==', resolvedCohortId)
        );

        const unsubChannels = onSnapshot(
            channelsQ,
            (channelSnap) => {
                const accessibleChannelIds = channelSnap.docs
                    .filter((d) => {
                        const data = d.data();
                        if (user?.role && user.role !== 'learner') return true;
                        if (data.isDirect === true) {
                            return Array.isArray(data.members) && data.members.includes(user.uid);
                        }
                        return !data.isPrivate || (Array.isArray(data.members) && data.members.includes(user.uid));
                    })
                    .map((d) => d.id)
                    .slice(0, 30);

                if (unsubMessages) {
                    unsubMessages();
                    unsubMessages = null;
                }

                if (accessibleChannelIds.length === 0) {
                    setGlobalUnreadCommunityCount(0);
                    return;
                }

                const messagesQ = query(
                    collection(db, 'community_messages'),
                    where('channelId', 'in', accessibleChannelIds),
                    limit(200)
                );

                unsubMessages = onSnapshot(
                    messagesQ,
                    (snapshot) => {
                        let totalUnread = 0;

                        const getStoredTimestamp = (channelId: string) => {
                            try {
                                const raw = localStorage.getItem(`mlab_last_read_${user?.uid}`);
                                if (raw) return JSON.parse(raw)[channelId] || 0;
                            } catch { }
                            return 0;
                        };

                        snapshot.docs.forEach((docSnap) => {
                            const msg = docSnap.data();
                            if (msg.senderId === user?.uid) return;

                            const msgTime = msg.createdAt?.seconds ? msg.createdAt.seconds * 1000 : 0;
                            const channelId = msg.channelId;
                            if (!channelId) return;

                            if (msgTime > getStoredTimestamp(channelId)) {
                                totalUnread++;
                            }
                        });

                        setGlobalUnreadCommunityCount(totalUnread);
                    },
                    (err) => {
                        console.warn('[ViewPortfolio] Community messages listener notice:', err.message);
                    }
                );
            },
            (err) => {
                console.warn('[ViewPortfolio] Community channels listener notice:', err.message);
            }
        );

        return () => {
            unsubChannels();
            if (unsubMessages) unsubMessages();
        };
    }, [enrollment?.cohortId, targetCohortId, user?.uid, user?.role]);

    // -------------------------------------------------------------------------
    // Cohort-Isolated Submission Hydration & Workplace Log Aggregation
    // -------------------------------------------------------------------------
    useEffect(() => {
        let mounted = true;
        if (!enrollment || !enrollment.idNumber) return;

        const loadSubmissions = async () => {
            setLoadingSubmissions(true);

            try {
                const subRef = collection(db, 'learner_submissions');
                const targetHumanId = enrollment.learnerId || enrollment.id;
                const targetAuthUid = enrollment.authUid || targetHumanId;
                const activeCohortId = targetCohortId || enrollment.cohortId;

                let subs: LearnerSubmission[] = [];

                // 1. Fetch existing submissions scoped by authUid / learnerId and cohortId
                try {
                    const mergedDocs = new Map();

                    if (user?.role === 'learner') {
                        const snap = await getDocs(query(subRef, where('authUid', '==', user.uid)));
                        snap.docs.forEach(d => mergedDocs.set(d.id, d));
                    } else {
                        const [authSnap, idSnap] = await Promise.all([
                            getDocs(query(subRef, where('authUid', '==', targetAuthUid))),
                            getDocs(query(subRef, where('learnerId', '==', targetHumanId)))
                        ]);
                        authSnap.docs.forEach(d => mergedDocs.set(d.id, d));
                        idSnap.docs.forEach(d => mergedDocs.set(d.id, d));
                    }

                    subs = Array.from(mergedDocs.values())
                        .map(d => ({ id: d.id, ...d.data() } as LearnerSubmission))
                        .filter(s => {
                            if (!activeCohortId) return true;
                            return s.cohortId === activeCohortId;
                        });

                    // Deduplicate submissions per cohort + assessment, retaining the most advanced status
                    const deduplicatedMap = new Map<string, LearnerSubmission>();
                    subs.forEach(sub => {
                        const dedupKey = `${sub.cohortId || activeCohortId}_${sub.assessmentId}`;
                        const existing = deduplicatedMap.get(dedupKey);
                        if (!existing) {
                            deduplicatedMap.set(dedupKey, sub);
                        } else {
                            const statusWeights: Record<string, number> = {
                                'not_started': 0,
                                'in_progress': 1,
                                'missed': 2,
                                'violation': 2,
                                'returned': 3,
                                'submitted': 4,
                                'facilitator_reviewed': 5,
                                'graded': 6,
                                'moderated': 7
                            };
                            const currWeight = statusWeights[sub.status] || 0;
                            const existWeight = statusWeights[existing.status] || 0;
                            if (currWeight > existWeight) {
                                deduplicatedMap.set(dedupKey, sub);
                            }
                        }
                    });

                    subs = Array.from(deduplicatedMap.values());
                } catch { }

                // 2. Match cohort assessments and hydrate missing/virtual not_started items
                const activeAssessments = new Map();
                const draftAssessmentIds = new Set();
                const allKnownAssessmentIds = new Set<string>();
                const newSurveyMap = new Map<string, string>();

                try {
                    if (activeCohortId) {
                        const assessmentsSnap = await getDocs(collection(db, 'assessments'));
                        assessmentsSnap.forEach(docSnap => {
                            allKnownAssessmentIds.add(docSnap.id);
                            const assData = docSnap.data();

                            if (assData.surveyId) {
                                newSurveyMap.set(docSnap.id, assData.surveyId);
                            }

                            const isRevokedForLearner =
                                Array.isArray(assData.revokedLearnerIds) &&
                                (assData.revokedLearnerIds.includes(targetHumanId) ||
                                    assData.revokedLearnerIds.includes(targetAuthUid));

                            const belongsToCohort = (assData.cohortIds && Array.isArray(assData.cohortIds) && assData.cohortIds.includes(activeCohortId)) ||
                                (assData.cohortId === activeCohortId);

                            if (belongsToCohort && !isRevokedForLearner) {
                                if (assData.status === 'active' || assData.status === 'scheduled' || assData.status === 'upcoming') {
                                    activeAssessments.set(docSnap.id, assData);
                                } else if (assData.status === 'draft') {
                                    draftAssessmentIds.add(docSnap.id);
                                }
                            }
                        });
                    }
                } catch { }

                if (mounted && allKnownAssessmentIds.size > 0) {
                    setExistingAssessmentIds(allKnownAssessmentIds);
                }
                setAssessmentSurveyMap(newSurveyMap);

                subs = subs.map(sub => {
                    const matchingAss = activeAssessments.get(sub.assessmentId);
                    if (matchingAss) {
                        return {
                            ...sub,
                            isScheduled: matchingAss.isScheduled || matchingAss.status === 'scheduled',
                            scheduledDate: matchingAss.scheduledDate || null,
                            timeLimit: matchingAss.moduleInfo?.timeLimit || sub.timeLimit || 0,
                            surveyId: matchingAss.surveyId || sub.surveyId,
                            isBootcamp: matchingAss.isBootcamp || sub.isBootcamp || false,
                            framework: matchingAss.framework || sub.framework || (matchingAss.isBootcamp ? 'secam' : 'qcto')
                        };
                    }
                    return sub;
                });

                try {
                    if (activeCohortId && activeAssessments.size > 0 && user?.role !== 'learner') {
                        const batch = writeBatch(db);
                        let batchCount = 0;

                        subs = subs.filter(sub => {
                            if (draftAssessmentIds.has(sub.assessmentId) && sub.status === 'not_started') {
                                batch.delete(doc(db, 'learner_submissions', sub.id));
                                batchCount++;
                                return false;
                            }
                            return true;
                        });

                        const existingAssIds = new Set(subs.map(s => s.assessmentId));

                        for (const [astId, assData] of activeAssessments.entries()) {
                            if (!existingAssIds.has(astId)) {
                                const sid = `${activeCohortId}_${targetHumanId}_${astId}`;
                                const newSub = {
                                    learnerId: targetHumanId,
                                    enrollmentId: enrollment.enrollmentId || enrollment.id,
                                    authUid: targetAuthUid,
                                    qualificationName: enrollment.qualification?.name || matchingProgramme?.name || "",
                                    assessmentId: astId,
                                    cohortId: activeCohortId,
                                    title: assData.title,
                                    type: assData.type || 'formative',
                                    moduleType: assData.moduleType || 'knowledge',
                                    status: assData.status === 'upcoming' ? 'upcoming' : 'not_started',
                                    assignedAt: new Date().toISOString(),
                                    marks: 0,
                                    totalMarks: assData.totalMarks || 0,
                                    moduleNumber: assData.moduleInfo?.moduleNumber || "",
                                    timeLimit: assData.moduleInfo?.timeLimit || 0,
                                    isScheduled: assData.isScheduled || assData.status === 'scheduled' || false,
                                    scheduledDate: assData.scheduledDate || null,
                                    surveyId: assData.surveyId || null,
                                    isBootcamp: assData.isBootcamp || false,
                                    framework: assData.framework || (assData.isBootcamp ? 'secam' : 'qcto'),
                                    createdAt: new Date().toISOString(),
                                    createdBy: "System_AutoHydration"
                                };

                                batch.set(doc(db, "learner_submissions", sid), newSub);
                                subs.push({ id: sid, ...newSub } as LearnerSubmission);
                                batchCount++;
                            }
                        }

                        if (batchCount > 0) {
                            await batch.commit();
                        }
                    } else if (activeCohortId && activeAssessments.size > 0 && user?.role === 'learner') {
                        // Learner role: surface virtual not_started entries in memory without mutating Firestore
                        subs = subs.filter(sub => !(draftAssessmentIds.has(sub.assessmentId) && sub.status === 'not_started'));
                        const existingAssIds = new Set(subs.map(s => s.assessmentId));

                        for (const [astId, assData] of activeAssessments.entries()) {
                            if (!existingAssIds.has(astId)) {
                                const sid = `${activeCohortId}_${targetHumanId}_${astId}`;
                                subs.push({
                                    id: sid,
                                    learnerId: targetHumanId,
                                    enrollmentId: enrollment.enrollmentId || enrollment.id,
                                    authUid: targetAuthUid,
                                    qualificationName: enrollment.qualification?.name || matchingProgramme?.name || "",
                                    assessmentId: astId,
                                    cohortId: activeCohortId,
                                    title: assData.title,
                                    type: assData.type || 'formative',
                                    moduleType: assData.moduleType || 'knowledge',
                                    status: assData.status === 'upcoming' ? 'upcoming' : 'not_started',
                                    assignedAt: new Date().toISOString(),
                                    marks: 0,
                                    totalMarks: assData.totalMarks || 0,
                                    moduleNumber: assData.moduleInfo?.moduleNumber || "",
                                    timeLimit: assData.moduleInfo?.timeLimit || 0,
                                    isScheduled: assData.isScheduled || assData.status === 'scheduled' || false,
                                    scheduledDate: assData.scheduledDate || null,
                                    surveyId: assData.surveyId || null,
                                    isBootcamp: assData.isBootcamp || false,
                                    framework: assData.framework || (assData.isBootcamp ? 'secam' : 'qcto')
                                } as LearnerSubmission);
                            }
                        }
                    }
                } catch { }

                // 3. Merge workplace_logs entries into the unified portfolio feed
                try {
                    const logTargetId = enrollment.idNumber || targetHumanId;
                    const logsRef = collection(db, 'workplace_logs');
                    const logsQuery = query(logsRef, where('learnerId', '==', logTargetId));
                    const logsSnap = await getDocs(logsQuery);

                    if (!logsSnap.empty) {
                        let mappedLogs: LearnerSubmission[] = logsSnap.docs.map(docSnap => {
                            const data = docSnap.data();

                            let mappedStatus: LearnerSubmission['status'] = 'submitted';
                            if (data.status === 'Approved') mappedStatus = 'facilitator_reviewed';
                            if (data.status === 'Rejected') mappedStatus = 'returned';
                            if (data.status === 'Draft') mappedStatus = 'in_progress';

                            return {
                                id: docSnap.id,
                                assessmentId: data.workActivityCode || `log-${docSnap.id}`,
                                learnerId: data.learnerId || targetHumanId,
                                enrollmentId: enrollment.enrollmentId || enrollment.id,
                                authUid: targetAuthUid,
                                cohortId: data.cohortId,
                                title: data.topicTitle || data.workActivityLabel || 'Workplace Log Entry',
                                type: 'Logbook',
                                status: mappedStatus,
                                assignedAt: data.createdAt || new Date().toISOString(),
                                marks: data.totalHours || 0,
                                totalMarks: 8,
                                moduleNumber: data.workActivityCode || 'Workplace',
                                moduleType: 'workplace',
                                isScheduled: false,
                                facilitatorName: data.mentorId ? 'Mentor Assigned' : 'Unassigned',
                                rawLogData: { id: docSnap.id, ...data }
                            } as LearnerSubmission & { rawLogData?: any };
                        });

                        if (activeCohortId) {
                            mappedLogs = mappedLogs.filter(log => log.cohortId === activeCohortId);
                        }

                        subs = [...subs, ...mappedLogs];
                    }
                } catch { }

                if (mounted) {
                    setSubmissions(subs.sort((a, b) => new Date(b.assignedAt).getTime() - new Date(a.assignedAt).getTime()));
                    setLoadingSubmissions(false);
                }
            } catch {
                if (mounted) setLoadingSubmissions(false);
            }
        };

        loadSubmissions();

        return () => { mounted = false; };
    }, [enrollment, matchingProgramme, targetCohortId, user?.uid, user?.role]);

    useEffect(() => {
        setCurrentPage(1);
    }, [activeTab, searchTerm, statusFilter]);

    // -------------------------------------------------------------------------
    // Pipeline Progress & Competency Distribution Metrics
    // -------------------------------------------------------------------------
    const pipelineStats = useMemo(() => {
        const total = submissions.length;
        if (total === 0) return { total: 0, submitted: 0, facReviewed: 0, graded: 0, moderated: 0 };
        return {
            total,
            submitted: submissions.filter(s => !['not_started', 'in_progress', 'missed', 'violation'].includes(s.status)).length,
            facReviewed: submissions.filter(s => ['facilitator_reviewed', 'graded', 'moderated', 'appealed', 'returned'].includes(s.status)).length,
            graded: submissions.filter(s => ['graded', 'moderated', 'appealed'].includes(s.status)).length,
            moderated: submissions.filter(s => s.status === 'moderated').length,
        };
    }, [submissions]);

    const competencySummary = useMemo(() => {
        let competent = 0;
        let highlyCompetent = 0;
        let developing = 0;
        let nyc = 0;
        let pendingAss = 0;
        let activeRemediation = 0;

        submissions.forEach(sub => {
            const comp = String(sub.competency || '').toUpperCase();
            const isFinal = ['graded', 'moderated', 'appealed'].includes(sub.status);

            const pct = sub.totalMarks > 0 ? ((sub.marks || 0) / sub.totalMarks) * 100 : 0;
            const isFormativeAutoPass = String(sub.type || '').toLowerCase().includes('formative') && pct >= 80;
            const isFormativeAutoFail = String(sub.type || '').toLowerCase().includes('formative') && pct < 80 && !['C', 'HC', '3', '4'].includes(comp);

            if (isFinal) {
                if (comp === 'HC' || comp === '4') highlyCompetent++;
                else if (comp === 'C' || comp === '3' || isFormativeAutoPass) competent++;
                else if (comp === 'DEV' || comp === '2') developing++;
                else if (comp === 'NYC' || comp === '1' || isFormativeAutoFail) nyc++;
                else competent++;
            } else if (['submitted', 'facilitator_reviewed', 'awaiting_learner_signoff'].includes(sub.status)) {
                pendingAss++;
            }

            if ((sub.attemptNumber || 1) > 1 || sub.latestCoachingLog || sub.status === 'returned') {
                activeRemediation++;
            }
        });

        const totalCompetent = competent + highlyCompetent;
        const totalReassessmentDue = developing + nyc;

        return { competent, highlyCompetent, developing, nyc, totalCompetent, totalReassessmentDue, pendingAss, activeRemediation };
    }, [submissions]);

    // -------------------------------------------------------------------------
    // Filtered, Sorted, and Paginated Submissions
    // -------------------------------------------------------------------------
    const filteredSubmissions = useMemo(() => {
        let filtered = submissions.filter(sub => {
            if (activeTab === 'overview') return true;
            const isPracticeActivity = INFORMAL_TYPES.includes(String(sub.type || '').toLowerCase());
            if (activeTab === 'other') return isPracticeActivity;
            return (sub.moduleType || 'knowledge') === activeTab && !isPracticeActivity;
        });

        if (searchTerm) {
            const term = searchTerm.toLowerCase();
            filtered = filtered.filter(sub =>
                String(sub.title || '').toLowerCase().includes(term) ||
                String(sub.moduleNumber || '').toLowerCase().includes(term) ||
                String(sub.type || '').toLowerCase().includes(term) ||
                String(sub.facilitatorName || '').toLowerCase().includes(term)
            );
        }

        if (statusFilter !== 'all') {
            filtered = filtered.filter(sub => {
                const comp = String(sub.competency || '').toUpperCase();
                const pct = sub.totalMarks > 0 ? ((sub.marks || 0) / sub.totalMarks) * 100 : 0;
                const isFormativeAutoPass = String(sub.type || '').toLowerCase().includes('formative') && pct >= 80;
                const isFormativeAutoFail = String(sub.type || '').toLowerCase().includes('formative') && pct < 80 && !['C', 'HC', '3', '4'].includes(comp);

                if (statusFilter === 'competent') return ['graded', 'moderated', 'appealed'].includes(sub.status) && (['C', 'HC', '3', '4'].includes(comp) || isFormativeAutoPass);
                if (statusFilter === 'reassessment_due') return (['graded', 'moderated', 'appealed'].includes(sub.status) && (['NYC', 'DEV', '1', '2'].includes(comp) || isFormativeAutoFail)) || sub.status === 'returned';
                if (statusFilter === 'nyc') return ['graded', 'moderated', 'appealed'].includes(sub.status) && (['NYC', '1'].includes(comp) || isFormativeAutoFail);
                if (statusFilter === 'pending') return ['submitted', 'facilitator_reviewed', 'graded'].includes(sub.status);
                if (statusFilter === 'active') return ['in_progress', 'not_started'].includes(sub.status);
                if (statusFilter === 'missed') return sub.status === 'missed';
                if (statusFilter === 'violation') return sub.status === 'violation';
                return sub.status === statusFilter;
            });
        }

        filtered.sort((a, b) => {
            let comparison = 0;
            switch (sortBy) {
                case 'module':
                    comparison = String(a.moduleNumber || 'ZZZ').localeCompare(String(b.moduleNumber || 'ZZZ'));
                    break;
                case 'date':
                    comparison = new Date(b.assignedAt).getTime() - new Date(a.assignedAt).getTime();
                    break;
                case 'title':
                    comparison = String(a.title || '').localeCompare(String(b.title || ''));
                    break;
                case 'status': {
                    const statusOrder = ['not_started', 'in_progress', 'submitted', 'facilitator_reviewed', 'graded', 'moderated', 'appealed', 'missed', 'violation'];
                    comparison = statusOrder.indexOf(a.status) - statusOrder.indexOf(b.status);
                    break;
                }
            }
            return sortOrder === 'asc' ? comparison * -1 : comparison;
        });

        return filtered;
    }, [submissions, activeTab, searchTerm, statusFilter, sortBy, sortOrder]);

    const totalPages = useMemo(() => Math.ceil(filteredSubmissions.length / itemsPerPage), [filteredSubmissions.length]);

    const paginatedSubmissions = useMemo(() => {
        return filteredSubmissions.slice(
            (currentPage - 1) * itemsPerPage,
            currentPage * itemsPerPage
        );
    }, [filteredSubmissions, currentPage]);

    // Enforce Moderator Focus-Only lock (must stay above all early return statements)
    const isModeratorRestricted = useMemo(() => {
        if (!enrollment || user?.role !== 'moderator' || (user as any)?.isSuperAdmin) return false;
        const sampleIds: string[] = Array.isArray((activeCohort as any)?.moderatedSampleLearnerIds)
            ? (activeCohort as any).moderatedSampleLearnerIds
            : [];
        if (sampleIds.length === 0) return false;

        const candidateIds = [
            enrollment.id,
            enrollment.learnerId,
            enrollment.enrollmentId,
            enrollment.authUid,
            routeId,
        ]
            .filter(Boolean)
            .map(String);

        return !candidateIds.some(cid => sampleIds.includes(cid));
    }, [user, activeCohort, enrollment, routeId]);

    // -------------------------------------------------------------------------
    // Revoke / Purge Orphaned or Unwanted Assessment Submissions
    // -------------------------------------------------------------------------
    const handleOpenRevokeModal = async (sub: LearnerSubmission) => {
        setRevokeTarget(sub);
        setRevokeStats({ loading: true, isOrphaned: false, cohortTotal: 0, cohortUnstarted: 0, cohortWithWork: 0 });
        try {
            const resolvedCohortId = sub.cohortId || targetCohortId || enrollment?.cohortId;
            const [assSnap, subSnap] = await Promise.all([
                getDoc(doc(db, 'assessments', sub.assessmentId)),
                getDocs(
                    resolvedCohortId
                        ? query(
                            collection(db, 'learner_submissions'),
                            where('assessmentId', '==', sub.assessmentId),
                            where('cohortId', '==', resolvedCohortId)
                        )
                        : query(
                            collection(db, 'learner_submissions'),
                            where('assessmentId', '==', sub.assessmentId)
                        )
                ),
            ]);

            let cohortUnstarted = 0;
            let cohortWithWork = 0;
            subSnap.docs.forEach((d) => {
                if (isUnstartedSubmission(d.data())) cohortUnstarted++;
                else cohortWithWork++;
            });

            setRevokeStats({
                loading: false,
                isOrphaned: !assSnap.exists(),
                cohortTotal: subSnap.size,
                cohortUnstarted,
                cohortWithWork,
            });
        } catch (err: any) {
            console.error('Failed to inspect submission for revocation:', err);
            toast.error('Failed to inspect assessment assignment details.');
            setRevokeTarget(null);
        }
    };

    const executePortfolioRevoke = async (mode: 'single' | 'cohort_unstarted' | 'cohort_force_all') => {
        if (!revokeTarget) return;
        const target = revokeTarget;
        const resolvedCohortId = target.cohortId || targetCohortId || enrollment?.cohortId;
        const targetLearnerKey = target.learnerId || enrollment?.learnerId || enrollment?.id;

        setIsRevoking(true);
        try {
            if (mode === 'single') {
                await deleteDoc(doc(db, 'learner_submissions', target.id));

                // Prevent System_AutoHydration from re-assigning if the parent assessment is still active
                if (!revokeStats.isOrphaned && targetLearnerKey) {
                    try {
                        await updateDoc(doc(db, 'assessments', target.assessmentId), {
                            revokedLearnerIds: arrayUnion(targetLearnerKey),
                            lastUpdated: new Date().toISOString(),
                        });
                    } catch { /* parent already deleted */ }
                }

                setSubmissions((prev) => prev.filter((x) => x.id !== target.id));
                toast.success(`Removed "${target.title}" from ${enrollment?.fullName}'s portfolio.`);
            } else {
                const subSnap = await getDocs(
                    resolvedCohortId
                        ? query(
                            collection(db, 'learner_submissions'),
                            where('assessmentId', '==', target.assessmentId),
                            where('cohortId', '==', resolvedCohortId)
                        )
                        : query(
                            collection(db, 'learner_submissions'),
                            where('assessmentId', '==', target.assessmentId)
                        )
                );

                const ops: Array<(batch: ReturnType<typeof writeBatch>) => void> = [];
                let deletedCount = 0;
                let preservedCount = 0;
                let currentDeleted = false;

                subSnap.docs.forEach((d) => {
                    const unstarted = isUnstartedSubmission(d.data());
                    if (mode === 'cohort_force_all' || unstarted) {
                        ops.push((b) => b.delete(d.ref));
                        deletedCount++;
                        if (d.id === target.id) currentDeleted = true;
                    } else {
                        preservedCount++;
                    }
                });

                if (ops.length > 0) {
                    await commitInChunks(ops);
                }

                // Unassign cohort on parent assessment if it still exists so it doesn't re-hydrate
                if (!revokeStats.isOrphaned && resolvedCohortId) {
                    try {
                        await updateDoc(doc(db, 'assessments', target.assessmentId), {
                            cohortIds: arrayRemove(resolvedCohortId),
                            notifiedCohortIds: arrayRemove(resolvedCohortId),
                            lastUpdated: new Date().toISOString(),
                        });
                    } catch { /* parent already deleted */ }
                }

                if (currentDeleted) {
                    setSubmissions((prev) => prev.filter((x) => x.id !== target.id));
                }

                toast.success(
                    preservedCount > 0
                        ? `Purged ${deletedCount} unstarted assignment(s) in cohort. ${preservedCount} record(s) with learner work preserved.`
                        : `Purged ${deletedCount} assignment(s) for "${target.title}" across the cohort.`
                );
            }

            setRevokeTarget(null);
        } catch (err: any) {
            console.error('Portfolio revoke failed:', err);
            toast.error(`Failed to remove assessment: ${err.message}`);
        } finally {
            setIsRevoking(false);
        }
    };

    // -------------------------------------------------------------------------
    // Remediation Unlock & Bulk Workplace Logbook Print Handlers
    // -------------------------------------------------------------------------
    const executeRemediation = async (date: string, notes: string) => {
        if (!remediationTarget) return;
        const s = remediationTarget;
        setRemediationTarget(null);
        try {
            const timestampIso = new Date().toISOString();

            // 1. Archive current attempt into submission history sub-collection
            const historySnapshot = JSON.parse(JSON.stringify({
                ...s,
                archivedAt: timestampIso,
                snapshotReason: 'Remediation requested after NYC outcome',
                coachingLog: {
                    date: date,
                    notes: notes.trim(),
                    facilitatorId: user?.uid || 'system',
                    facilitatorName: user?.fullName || 'Facilitator',
                    acknowledged: true,
                    acknowledgedAt: timestampIso
                }
            }));

            const historyRef = doc(collection(db, 'learner_submissions', s.id, 'history'));
            await setDoc(historyRef, historySnapshot);

            // 2. Reset submission state and increment attempt number
            await updateDoc(doc(db, 'learner_submissions', s.id), {
                status: 'not_started',
                startedAt: deleteField(),
                competency: deleteField(),
                grading: deleteField(),
                moderation: deleteField(),
                submittedAt: deleteField(),
                learnerDeclaration: deleteField(),
                coachingRequested: deleteField(),
                coachingRequestedAt: deleteField(),
                isTerminated: deleteField(),
                terminatedAt: deleteField(),
                terminationReason: deleteField(),
                invigilationBreached: deleteField(),
                isMissed: deleteField(),
                missedAt: deleteField(),
                timeExpired: deleteField(),
                hasOverride: true,
                overrideUnlock: true,
                attemptNumber: (s.attemptNumber || 1) + 1,
                remediationDate: date,
                remediationNotes: notes,
                remediatedBy: user?.uid,
                remediatedAt: timestampIso,
                latestCoachingLog: {
                    date: date,
                    notes: notes.trim(),
                    facilitatorId: user?.uid || 'system',
                    facilitatorName: user?.fullName || 'Facilitator',
                    acknowledged: false
                }
            });

            // 3. Synchronize linked open coaching session to completed
            try {
                const targetLearnerId = s.learnerId || s.authUid;
                if (targetLearnerId && s.assessmentId) {
                    const sessionQ = query(
                        collection(db, 'coaching_sessions'),
                        where('learnerId', '==', targetLearnerId),
                        where('assessmentId', '==', s.assessmentId)
                    );
                    let sessionSnap = await getDocs(sessionQ);

                    if (sessionSnap.empty && s.authUid) {
                        const sessionQAuth = query(
                            collection(db, 'coaching_sessions'),
                            where('learnerId', '==', s.authUid),
                            where('assessmentId', '==', s.assessmentId)
                        );
                        sessionSnap = await getDocs(sessionQAuth);
                    }

                    for (const sessionDoc of sessionSnap.docs) {
                        const sessionData = sessionDoc.data();
                        if (sessionData.status !== 'completed' && sessionData.status !== 'cancelled') {
                            await updateDoc(doc(db, 'coaching_sessions', sessionDoc.id), {
                                notes: notes.trim(),
                                status: 'completed',
                                completedAt: timestampIso
                            });
                        }
                    }
                }
            } catch (syncErr) {
                console.warn("Coaching session sync handled error:", syncErr);
            }

            // 4. Reflect unlocked status in local state
            setSubmissions(p => p.map(x => x.id === s.id ? {
                ...x,
                status: 'not_started',
                competency: undefined,
                coachingRequested: undefined,
                coachingRequestedAt: undefined,
                attemptNumber: (x.attemptNumber || 1) + 1,
                latestCoachingLog: {
                    date: date,
                    notes: notes.trim(),
                    facilitatorId: user?.uid || 'system',
                    facilitatorName: user?.fullName || 'Facilitator',
                    acknowledged: false
                }
            } : x));

            toast.success("Workbook unlocked for next attempt!");
        } catch (err: any) {
            console.error("Remediation execution failed:", err);
            toast.error("Failed to unlock workbook: " + (err.message || "Unknown error"));
        }
    };

    const handleTriggerCompiledModulePrint = async (moduleCode: string, logsList: any[]) => {
        try {
            setIsCompilingPrint(true);

            const chronologicalLogs = [...logsList].sort((a, b) =>
                new Date(a.dateString || 0).getTime() - new Date(b.dateString || 0).getTime()
            );
            const lastApprovedLog = [...chronologicalLogs].reverse().find(l => l.status === 'Approved');
            const targetLog = lastApprovedLog || chronologicalLogs[chronologicalLogs.length - 1] || {};

            const linkedBlueprintModule = (matchingProgramme?.workExperienceModules || []).find(
                (m: any) => (m.code === moduleCode || m.name === moduleCode)
            );
            const verifiedModuleTopics = linkedBlueprintModule?.topics || [];

            // Resolve learner signature
            let resolvedLearnerSig = targetLog.learnerSignatureUrl || targetLog.signatureUrl || targetLog.learnerSignature || targetLog.signature || '';
            const targetLearnerId = targetLog.learnerId || enrollment?.idNumber;

            if (!resolvedLearnerSig && targetLearnerId) {
                try {
                    const learnerQuery = query(collection(db, 'users'), where('idNumber', '==', String(targetLearnerId).trim()), limit(1));
                    const querySnapshot = await getDocs(learnerQuery);
                    if (!querySnapshot.empty) {
                        resolvedLearnerSig = querySnapshot.docs[0].data().signatureUrl || '';
                    }
                } catch { }
            }

            // Resolve mentor signature and host employer
            let resolvedMentorSig = targetLog.mentorSignatureUrl || '';
            let resolvedMentorName = targetLog.mentorName || 'Assigned Workplace Mentor';
            let resolvedEmployerId = targetLog.employerId || null;

            if (!resolvedMentorSig && (targetLog.mentorEmail || targetLog.processedBy)) {
                const targetEmail = String(targetLog.mentorEmail || targetLog.processedBy || '').toLowerCase().trim();
                if (targetEmail) {
                    try {
                        const sigDoc = await getDoc(doc(db, 'mentor_signatures', targetEmail));
                        if (sigDoc.exists()) resolvedMentorSig = sigDoc.data().signatureUrl || '';
                    } catch { }
                }
            }

            if (targetLog.mentorId) {
                try {
                    const profile = await getDoc(doc(db, 'users', targetLog.mentorId));
                    if (profile.exists()) {
                        const data = profile.data();
                        resolvedMentorName = data.fullName || `${data.firstName || ''} ${data.lastName || ''}`.trim();
                        if (!resolvedMentorSig) {
                            resolvedMentorSig = data.signatureUrl || data.existingSignatureUrl || '';
                        }
                        if (data.employerId) {
                            resolvedEmployerId = data.employerId;
                        }
                    }
                } catch { }
            }

            // Resolve assessor signature
            let resolvedAssessorSig = targetLog.assessorSignatureUrl || '';
            let resolvedAssessorName = targetLog.assessorName || 'Unassigned Assessor';
            const targetAssessorId = targetLog.assessorId || targetLog.reviewerId;

            if (targetAssessorId && !resolvedAssessorSig) {
                try {
                    const profile = await getDoc(doc(db, 'users', targetAssessorId));
                    if (profile.exists()) {
                        const data = profile.data();
                        resolvedAssessorName = data.fullName || `${data.firstName || ''} ${data.lastName || ''}`.trim();
                        resolvedAssessorSig = data.signatureUrl || '';
                    }
                } catch { }
            }

            let finalEmployerDetails = activeEmployerDetails;

            if (resolvedEmployerId) {
                let matchedEmployer = employers?.find((e: any) => e.id === resolvedEmployerId);

                if (!matchedEmployer) {
                    try {
                        const empDoc = await getDoc(doc(db, 'employers', resolvedEmployerId));
                        if (empDoc.exists()) {
                            matchedEmployer = { id: empDoc.id, ...empDoc.data() };
                        }
                    } catch { }
                }

                if (matchedEmployer) {
                    finalEmployerDetails = {
                        companyName: matchedEmployer.name || 'Registered Host Employer',
                        address: matchedEmployer.physicalAddress || 'Address missing in system',
                        workTelephone: matchedEmployer.contactPhone || 'Phone unlisted',
                        email: matchedEmployer.contactEmail || 'Email unlisted'
                    };
                }
            }

            setBulkPrintPayload({
                moduleCode,
                moduleTopics: verifiedModuleTopics,
                logs: logsList,
                mentorName: resolvedMentorName,
                assessorName: resolvedAssessorName,
                learnerSig: resolvedLearnerSig,
                mentorSig: resolvedMentorSig,
                assessorSig: resolvedAssessorSig,
                employerDetails: finalEmployerDetails
            });

            setTimeout(() => {
                window.print();
                setBulkPrintPayload(null);
                setIsCompilingPrint(false);
            }, 1200);
        } catch {
            setIsCompilingPrint(false);
        }
    };

    // -------------------------------------------------------------------------
    // Status Badge, Curriculum Map, and Table Renderers
    // -------------------------------------------------------------------------
    const getStatusBadge = (sub: LearnerSubmission) => {
        if (sub.status === 'appealed' || sub.appeal?.status === 'pending') {
            return <span className="do-status do-t-warn"><AlertTriangle size={11} /> Appeal Pending</span>;
        }

        const role = user?.role || 'learner';
        const isWorkplace = sub.moduleType === 'workplace';
        const comp = String(sub.competency || '').toUpperCase();
        const isAttemptedAgain = (sub.attemptNumber || 1) > 1;

        const pct = sub.totalMarks > 0 ? ((sub.marks || 0) / sub.totalMarks) * 100 : 0;
        const isFormativeAutoPass = String(sub.type || '').toLowerCase().includes('formative') && pct >= 80;
        const isFormativeAutoFail = String(sub.type || '').toLowerCase().includes('formative') && pct < 80 && !['C', 'HC', '3', '4'].includes(comp);

        switch (sub.status) {
            case 'moderated':
            case 'graded':
                if (comp === 'HC' || comp === '4') {
                    return <span className="do-status do-t-ok"><Sparkles size={11} /> L4: Highly Competent</span>;
                }
                if (comp === 'C' || comp === '3' || isFormativeAutoPass || (!sub.competency && sub.status === 'moderated')) {
                    return <span className="do-status do-t-ok"><Award size={11} /> Competent (C)</span>;
                }
                if (comp === 'DEV' || comp === '2') {
                    return <span className="do-status do-t-warn"><RefreshCw size={11} /> L2: Developing (Re-assessment)</span>;
                }
                if (comp === 'NYC' || comp === '1' || isFormativeAutoFail) {
                    return <span className="do-status do-t-crit"><AlertCircle size={11} /> NYC (Re-assessment Due)</span>;
                }
                return <span className="do-status do-t-ok"><Award size={11} /> Competent (C)</span>;

            case 'facilitator_reviewed':
                if (role === 'assessor') return <span className="do-status do-t-crit"><Award size={11} /> Ready for Grading</span>;
                if (role === 'admin' || role === 'moderator') return <span className="do-status do-t-crit"><Clock size={11} /> Awaiting Grading</span>;
                return <span className="do-status do-t-violet"><Eye size={11} /> {isWorkplace ? 'Verified' : 'Pre-Marked'}</span>;

            case 'awaiting_learner_signoff':
                if (role === 'learner') return <span className="do-status do-t-warn"><Edit3 size={11} /> Action Required</span>;
                return <span className="do-status do-t-neutral"><Clock size={11} /> Awaiting Sign-off</span>;

            case 'returned':
                if (role === 'learner') return <span className="do-status do-t-crit"><AlertCircle size={11} /> Revision Required</span>;
                return <span className="do-status do-t-neutral"><RotateCcw size={11} /> Returned for Revision</span>;

            case 'submitted':
                if (role === 'facilitator') return <span className="do-status do-t-info"><Eye size={11} /> Awaiting Pre-Marking</span>;
                if (role === 'mentor') return <span className="do-status do-t-info"><ShieldCheck size={11} /> Awaiting Verification</span>;
                if (role === 'admin' || role === 'assessor') return <span className="do-status do-t-info"><Clock size={11} /> Awaiting Facilitator</span>;
                return <span className="do-status do-t-ok"><CheckCircle size={11} /> Submitted</span>;

            case 'in_progress':
                return (
                    <span className={`do-status ${isAttemptedAgain ? 'do-t-warn' : 'do-t-info'}`}>
                        <Edit3 size={11} /> {isAttemptedAgain ? `Re-assessment Active (Att. #${sub.attemptNumber})` : 'In Progress'}
                    </span>
                );

            case 'not_started':
                if (isAttemptedAgain) {
                    return <span className="do-status do-t-warn"><RefreshCw size={11} /> Re-assessment Unlocked (Att. #{sub.attemptNumber})</span>;
                }
                return <span className="do-status do-t-neutral"><BookOpen size={11} /> Not Started</span>;

            case 'missed':
                return <span className="do-status do-t-crit"><AlertTriangle size={11} /> Missed</span>;

            case 'violation':
                return <span className="do-status do-t-crit"><ShieldAlert size={11} /> Violation</span>;

            default:
                if (sub.status === 'upcoming') {
                    return <span className="do-status do-t-warn"><Lock size={11} /> Coming Soon</span>;
                }
                return <span className="do-status do-t-neutral"><BookOpen size={11} /> Not Started</span>;
        }
    };

    const renderPipelineBar = (label: string, value: number, total: number, color: string) => {
        const pct = total > 0 ? Math.round((value / total) * 100) : 0;
        return (
            <div key={label} style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.78rem' }}>
                    <span style={{ fontWeight: 700, color: 'var(--do-ink)' }}>{label}</span>
                    <span style={{ fontWeight: 700, color: 'var(--do-muted)' }}>{value}/{total} ({pct}%)</span>
                </div>
                <div className="do-bar">
                    <span style={{ width: `${pct}%`, background: color }} />
                </div>
            </div>
        );
    };

    const renderCurriculumGroup = (modules: any[] | undefined, typeLabel: string) => {
        if (!modules || modules.length === 0) {
            return <p style={{ fontSize: '0.8rem', color: 'var(--do-muted)', fontStyle: 'italic', margin: 0 }}>No {typeLabel} modules defined.</p>;
        }
        return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {modules.map((mod, idx) => {
                    const moduleSubs = submissions.filter(s => s.moduleNumber === mod.code || s.moduleNumber === mod.name);

                    let stateKey: 'done' | 'active' | 'pending' = 'pending';
                    if (moduleSubs.length > 0) {
                        const allDone = moduleSubs.every(s => ['graded', 'moderated', 'appealed'].includes(s.status));
                        stateKey = allDone ? 'done' : 'active';
                    }

                    const borderColor = stateKey === 'done' ? 'var(--do-accent-deep)' : stateKey === 'active' ? 'var(--do-ink)' : 'var(--do-line)';

                    return (
                        <div
                            key={idx}
                            style={{
                                border: '1px solid var(--do-line)',
                                borderLeft: `3px solid ${borderColor}`,
                                background: 'var(--do-surface)',
                                padding: '10px 12px',
                                display: 'flex',
                                flexDirection: 'column',
                                gap: 8
                            }}
                        >
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                                    {stateKey === 'done'
                                        ? <CheckCircle size={15} color="var(--do-accent-deep)" />
                                        : stateKey === 'active'
                                            ? <Clock size={15} color="var(--do-ink)" />
                                            : <AlertCircle size={15} color="var(--do-muted)" />}
                                    <div>
                                        <span style={{ fontFamily: 'monospace', fontSize: '0.72rem', fontWeight: 700, color: 'var(--do-accent-deep)', display: 'block' }}>
                                            {mod.code || `M${idx + 1}`}
                                        </span>
                                        <strong style={{ fontSize: '0.82rem', color: 'var(--do-ink)' }}>{mod.name}</strong>
                                    </div>
                                </div>

                                {moduleSubs.length === 0 && (
                                    <span className="do-chip">Not Assigned</span>
                                )}
                            </div>

                            {moduleSubs.length > 0 && (
                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, paddingLeft: 25 }}>
                                    {moduleSubs.map(sub => (
                                        <div key={sub.id} style={{ display: 'flex', alignItems: 'center', gap: 6, background: 'var(--do-canvas)', padding: '4px 8px', border: '1px solid var(--do-line)' }}>
                                            {getTypeBadge(sub.type)}
                                            {getStatusBadge(sub)}
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>
                    );
                })}
            </div>
        );
    };

    const renderTableRow = (sub: LearnerSubmission, isGrouped: boolean) => {
        const comp = String(sub.competency || '').toUpperCase();
        const pct = sub.totalMarks > 0 ? ((sub.marks || 0) / sub.totalMarks) * 100 : 0;
        const isFormativeAutoFail = String(sub.type || '').toLowerCase().includes('formative') && pct < 80 && !['C', 'HC', '3', '4'].includes(comp);
        const isNYC = (sub.status === 'moderated' || sub.status === 'graded') && (['NYC', 'DEV', '1', '2'].includes(comp) || isFormativeAutoFail);
        const isMissed = sub.status === 'missed';
        const isViolation = sub.status === 'violation';
        const hasPendingAppeal = sub.status === 'appealed' || sub.appeal?.status === 'pending';
        const isScheduledForFuture = sub.isScheduled && sub.scheduledDate && new Date(sub.scheduledDate).getTime() > Date.now();

        const linkedSurveyId = sub.surveyId || assessmentSurveyMap.get(sub.assessmentId);
        const isSubmittedOrGraded = ['submitted', 'facilitator_reviewed', 'graded', 'moderated', 'returned', 'appealed'].includes(sub.status);
        const isSurveyPending = Boolean(linkedSurveyId && isSubmittedOrGraded && !completedSurveyIds.has(linkedSurveyId));

        const isWorkplaceLogEntry = Boolean((sub as any).rawLogData);
        const isOrphaned = Boolean(existingAssessmentIds && !isWorkplaceLogEntry && !existingAssessmentIds.has(sub.assessmentId));
        const isStaffAdmin = user?.role === 'admin' || Boolean((user as any)?.isSuperAdmin);
        const isStaffFacilitator = ['assistant_admin', 'facilitator', 'assistant_facilitator'].includes(user?.role || '');
        const canRevokeRow =
            !isWorkplaceLogEntry &&
            (isStaffAdmin || (isStaffFacilitator && (isUnstartedSubmission(sub) || isOrphaned)));

        return (
            <tr key={sub.id} className="do-reg-row do-t-info">
                <td style={isGrouped ? { paddingLeft: '2.25rem' } : {}}>
                    <div className="do-cell-stack">
                        <span className="do-cell-stack__main" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', ...(isGrouped ? { fontSize: '0.84rem' } : {}) }}>
                            {sub.title}
                            {isOrphaned && user?.role !== 'learner' && (
                                <span
                                    className="do-status do-t-crit"
                                    title="Parent assessment no longer exists in the Assessment Builder"
                                >
                                    Orphaned
                                </span>
                            )}
                        </span>

                        {sub.isScheduled && sub.scheduledDate && ['not_started', 'in_progress', 'missed', 'violation', 'upcoming'].includes(sub.status) ? (
                            <span
                                className="do-cell-stack__sub"
                                style={{ color: (sub.status === 'missed' || sub.status === 'violation') ? '#dc2626' : '#0284c7', fontWeight: 700 }}
                            >
                                <Clock size={11} />
                                {isScheduledForFuture
                                    ? `Unlocks: ${moment(sub.scheduledDate).format('DD MMM YYYY [at] HH:mm')}`
                                    : `Scheduled: ${moment(sub.scheduledDate).format('DD MMM YYYY [at] HH:mm')}`}
                            </span>
                        ) : (
                            <span className="do-cell-stack__sub">
                                Assigned: {moment(sub.assignedAt).format('DD MMM YYYY')}
                            </span>
                        )}

                        {(sub.timeLimit && sub.timeLimit > 0) ? (
                            <span className="do-cell-stack__sub">
                                <Timer size={11} /> {sub.timeLimit} Min Limit
                            </span>
                        ) : null}
                    </div>
                </td>
                {!isGrouped && (
                    <td>
                        <span style={{ fontFamily: 'monospace', fontSize: '0.78rem', color: 'var(--do-accent-deep)', fontWeight: 700 }}>
                            {sub.moduleNumber || 'General'}
                        </span>
                    </td>
                )}
                <td>{getTypeBadge(sub.type)}</td>
                <td>{getStatusBadge(sub)}</td>
                <td>
                    <span className="do-chip">#{sub.attemptNumber || 1}</span>
                </td>
                <td style={{ textAlign: 'right' }}>
                    <div className="do-act-row">
                        {isSurveyPending && (
                            <button
                                type="button"
                                className="do-btn do-btn--warn do-btn--xs"
                                title="Post-Assessment Feedback Survey Pending"
                                onClick={(e) => {
                                    e.stopPropagation();
                                    if (user?.role === 'learner') {
                                        setShowSurveyPlayerModal({
                                            surveyId: linkedSurveyId!,
                                            assessmentId: sub.assessmentId,
                                            cohortId: sub.cohortId,
                                            submissionId: sub.id
                                        });
                                    } else {
                                        window.open(`/survey/${linkedSurveyId}`, '_blank');
                                    }
                                }}
                            >
                                <ClipboardList size={11} /> Survey Pending
                            </button>
                        )}

                        {user?.role !== 'learner' && (
                            <button
                                type="button"
                                className="do-btn do-btn--outline do-btn--xs"
                                title="Schedule Support Session for this Module"
                                onClick={(e) => {
                                    e.stopPropagation();
                                    setScheduleContext(sub);
                                    setShowScheduleModal(true);
                                }}
                            >
                                <Calendar size={12} />
                            </button>
                        )}
                        {/* 
                        {canRevokeRow && (
                            <button
                                type="button"
                                className="do-btn do-btn--crit do-btn--xs"
                                title={isOrphaned ? 'Remove orphaned assessment from portfolio' : 'Revoke / remove assessment'}
                                onClick={(e) => {
                                    e.stopPropagation();
                                    handleOpenRevokeModal(sub);
                                }}
                            >
                                <Trash2 size={12} />
                            </button>
                        )} */}

                        {(() => {
                            const handleViewClick = () => {
                                if (sub.moduleType === 'workplace') {
                                    if (!(sub as any).rawLogData) {
                                        setSelectedLog(sub);
                                    } else {
                                        setSelectedLog((sub as any).rawLogData);
                                    }
                                    setShowLogModal(true);
                                } else {
                                    if (user?.role === 'learner') {
                                        navigate(`/learner/assessment/${sub.assessmentId}`);
                                    } else {
                                        navigate(`/portfolio/submission/${sub.id}`);
                                    }
                                }
                            };

                            if (isMissed) {
                                if (user?.role === 'learner') {
                                    return (
                                        <button
                                            type="button"
                                            className="do-btn do-btn--warn do-btn--xs"
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                setScheduleContext(sub);
                                                setShowScheduleModal(true);
                                            }}
                                        >
                                            <AlertTriangle size={11} /> Request Re-schedule
                                        </button>
                                    );
                                }
                                return (
                                    <button type="button" className="do-btn do-btn--crit do-btn--xs" onClick={handleViewClick}>
                                        <ShieldAlert size={11} /> Review Missed
                                    </button>
                                );
                            }

                            if (isNYC && user?.role === 'learner' && !hasPendingAppeal) {
                                if (sub.status === 'in_progress' || sub.status === 'not_started') {
                                    return (
                                        <button type="button" className="do-btn do-btn--accent do-btn--xs" onClick={handleViewClick}>
                                            <Play size={11} /> Resume Re-assessment (Att. #{sub.attemptNumber || 2})
                                        </button>
                                    );
                                }

                                if ((sub as any).coachingRequested) {
                                    return (
                                        <>
                                            <div className="vp-pending-tooltip-wrap">
                                                <button
                                                    type="button"
                                                    className="do-btn do-btn--warn do-btn--xs"
                                                    disabled
                                                    style={{ cursor: 'help' }}
                                                >
                                                    <Clock size={11} /> Request Pending <Info size={11} />
                                                </button>

                                                <div className="vp-pending-popover">
                                                    <strong><ShieldCheck size={13} /> Coaching Session Requested</strong>
                                                    <p>
                                                        Your request for remediation support has been received. Per QCTO compliance, your re-assessment will unlock automatically once your facilitator conducts and logs your 1-on-1 coaching session.
                                                    </p>
                                                    {(sub as any).coachingRequestedAt && (
                                                        <small>
                                                            Requested on: {moment((sub as any).coachingRequestedAt).format('DD MMM YYYY [at] HH:mm')}
                                                        </small>
                                                    )}
                                                </div>
                                            </div>

                                            <button type="button" className="do-btn do-btn--ink do-btn--xs" onClick={handleViewClick}>
                                                <Eye size={11} /> View
                                            </button>
                                        </>
                                    );
                                }

                                return (
                                    <>
                                        <button
                                            type="button"
                                            className="do-btn do-btn--warn do-btn--xs"
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                setScheduleContext(sub);
                                                setShowScheduleModal(true);
                                            }}
                                        >
                                            <Calendar size={11} /> Request Coaching
                                        </button>
                                        <button type="button" className="do-btn do-btn--ink do-btn--xs" onClick={handleViewClick}>
                                            <Eye size={11} /> View
                                        </button>
                                    </>
                                );
                            }

                            if (isNYC && user?.role !== 'learner' && !hasPendingAppeal) {
                                return (
                                    <>
                                        <button
                                            type="button"
                                            className="do-btn do-btn--warn do-btn--xs"
                                            disabled={isDropped}
                                            onClick={() => setRemediationTarget(sub)}
                                        >
                                            <RefreshCw size={11} /> Unlock Att. #{(sub.attemptNumber || 1) + 1}
                                        </button>
                                        <button type="button" className="do-btn do-btn--ink do-btn--xs" onClick={handleViewClick}>
                                            <Eye size={11} /> View
                                        </button>
                                    </>
                                );
                            }

                            if (isViolation && user?.role !== 'learner') {
                                return (
                                    <button type="button" className="do-btn do-btn--crit do-btn--xs" onClick={handleViewClick}>
                                        <ShieldAlert size={11} /> Review Issue
                                    </button>
                                );
                            }

                            return (
                                <button type="button" className="do-btn do-btn--ink do-btn--xs" onClick={handleViewClick}>
                                    <Eye size={11} /> View
                                </button>
                            );
                        })()}
                    </div>
                </td>
            </tr>
        );
    };

    const renderTableBody = () => {
        if (sortBy === 'module') {
            const groups: Record<string, LearnerSubmission[]> = {};
            filteredSubmissions.forEach(sub => {
                const mod = sub.moduleNumber || 'Unlinked Assessments';
                if (!groups[mod]) groups[mod] = [];
                groups[mod].push(sub);
            });

            const sortedKeys = Object.keys(groups).sort((a, b) => sortOrder === 'asc' ? a.localeCompare(b) : b.localeCompare(a));

            return sortedKeys.map(modCode => {
                const actionableLogs = groups[modCode]
                    .filter(s => s.moduleType === 'workplace' && (s as any).rawLogData)
                    .map(s => (s as any).rawLogData);

                const groupSubs = groups[modCode];
                const isExpanded = expandedModules.has(modCode);

                const gradedCount = groupSubs.filter(s => ['graded', 'moderated', 'appealed'].includes(s.status)).length;
                const pendingCount = groupSubs.filter(s => ['submitted', 'facilitator_reviewed', 'returned'].includes(s.status)).length;
                const liveCount = groupSubs.filter(s => s.status === 'in_progress').length;
                const isAllDone = gradedCount === groupSubs.length && groupSubs.length > 0;

                const accentBorder = isAllDone ? 'var(--do-accent-deep)' : liveCount > 0 ? '#dc2626' : pendingCount > 0 ? '#f59e0b' : 'var(--do-ink)';

                return (
                    <React.Fragment key={modCode}>
                        <tr
                            style={{
                                background: isAllDone ? 'var(--do-accent-bg)' : liveCount > 0 ? '#fef2f2' : pendingCount > 0 ? '#fffbeb' : 'var(--do-canvas)',
                                borderLeft: `4px solid ${accentBorder}`,
                                cursor: 'pointer'
                            }}
                            onClick={() => toggleModuleAccordion(modCode)}
                        >
                            <td colSpan={sortBy !== 'module' ? 6 : 5} style={{ padding: '11px 16px', borderBottom: '1px solid var(--do-line)' }}>
                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%', gap: 12 }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                        <Layers size={15} color={accentBorder} />
                                        <span style={{ fontFamily: 'var(--font-heading)', fontWeight: 700, color: 'var(--do-ink)', fontSize: '0.84rem', letterSpacing: '0.06em', textTransform: 'uppercase' }}>
                                            {modCode}
                                        </span>

                                        <span className="do-chip">{groupSubs.length} Items</span>

                                        {isAllDone && (
                                            <span className="do-status do-t-ok">
                                                <CheckCircle2 size={10} /> Complete
                                            </span>
                                        )}
                                        {!isAllDone && liveCount > 0 && (
                                            <span className="do-status do-t-crit">
                                                <span style={{ width: 6, height: 6, background: '#ef4444', borderRadius: '50%', animation: 'live-dot-ping 1.5s infinite' }} />
                                                {liveCount} Live
                                            </span>
                                        )}
                                        {!isAllDone && pendingCount > 0 && (
                                            <span className="do-status do-t-warn">
                                                <Clock size={10} /> {pendingCount} Pending Action
                                            </span>
                                        )}
                                    </div>

                                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                                        {activeTab === 'workplace' && actionableLogs.length > 0 && (
                                            <button
                                                type="button"
                                                onClick={(e) => { e.stopPropagation(); handleTriggerCompiledModulePrint(modCode, actionableLogs); }}
                                                disabled={isCompilingPrint}
                                                className="do-btn do-btn--outline do-btn--xs"
                                            >
                                                {isCompilingPrint ? <Loader2 size={11} className="spin" /> : <Printer size={11} />}
                                                Print Logbook ({actionableLogs.length})
                                            </button>
                                        )}
                                        <span style={{ color: 'var(--do-muted)', display: 'flex' }}>
                                            {isExpanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                                        </span>
                                    </div>
                                </div>
                            </td>
                        </tr>
                        {isExpanded && groups[modCode].map(sub => renderTableRow(sub, true))}
                    </React.Fragment>
                );
            });
        }
        return paginatedSubmissions.map(sub => renderTableRow(sub, false));
    };

    // -------------------------------------------------------------------------
    // Loading and Guard Renders
    // -------------------------------------------------------------------------
    if ((learnersLoading || loadingDirectLearner) && !enrollment) {
        return (
            <div className="admin-layout" style={{ alignItems: 'center', justifyContent: 'center' }}>
                <Loader message='Loading Portfolio...' />
            </div>
        );
    }

    if (!enrollment || !enrollment.idNumber) {
        return (
            <div className="admin-layout">
                <Sidebar role={user?.role} currentNav={user?.role === 'learner' ? 'dashboard' : 'learners'} onLogout={() => signOut(auth).then(() => navigate('/login'))} />
                <main className="main-wrapper" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--do-canvas)' }}>
                    <div className="do-panel do-t-crit" style={{ maxWidth: 440, width: '100%', borderTop: '3px solid var(--t)' }}>
                        <div className="do-panel__body" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', gap: 14, padding: '2rem' }}>
                            <div className="do-card__icon"><AlertTriangle size={24} /></div>
                            <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: '1.1rem', textTransform: 'uppercase', color: 'var(--do-ink)' }}>
                                Invalid Learner Data
                            </h2>
                            <p style={{ margin: 0, fontSize: '0.84rem', color: 'var(--do-muted)', lineHeight: 1.55 }}>
                                This learner profile is incomplete or corrupted (Missing ID or Full Name). Grading tools are disabled to prevent database errors.
                            </p>
                            <button type="button" onClick={() => navigate(-1)} className="do-btn do-btn--ink">
                                <ChevronLeft size={14} /> Return to Directory
                            </button>
                        </div>
                    </div>
                </main>
            </div>
        );
    }

    const sidebarNav =
        user?.role === 'learner'
            ? 'dashboard'
            : user?.role === 'moderator'
                ? 'dashboard'
                : 'learners';

    if (isModeratorRestricted) {
        return (
            <div className="admin-layout">
                <Sidebar
                    role={user?.role}
                    currentNav="dashboard"
                    onLogout={() => signOut(auth).then(() => navigate('/login'))}
                />
                <main
                    className="main-wrapper"
                    style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--do-canvas)', padding: '1.5rem' }}
                >
                    <div className="do-panel do-t-crit" style={{ maxWidth: 480, width: '100%' }}>
                        <div className="do-panel__head">
                            <h3><Lock size={15} /> Outside Focus Sample</h3>
                            <span className="do-status do-t-crit"><i className="do-dot" /> Locked</span>
                        </div>
                        <div className="do-panel__body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                            <p style={{ margin: 0, fontSize: '0.84rem', color: 'var(--do-ink)', lineHeight: 1.55 }}>
                                <strong>{enrollment.fullName}</strong> is not included in your saved moderation focus sample for <strong>{activeCohortName}</strong>.
                            </p>
                            <div style={{ display: 'flex', gap: 8 }}>
                                <button
                                    type="button"
                                    onClick={() => navigate('/moderation')}
                                    className="do-btn do-btn--ink"
                                >
                                    <ChevronLeft size={14} /> Return to QA Sample Registry
                                </button>
                            </div>
                        </div>
                    </div>
                </main>
            </div>
        );
    }

    const isDropped = enrollment.status === 'dropped';
    const submittedPct = pipelineStats.total > 0 ? Math.round((pipelineStats.submitted / pipelineStats.total) * 100) : 0;
    const moderatedPct = pipelineStats.total > 0 ? Math.round((pipelineStats.moderated / pipelineStats.total) * 100) : 0;

    return (
        <div className="admin-layout">
            <ToastContainer toasts={toast.toasts} onClose={toast.closeToast} />

            <style>{`
                @keyframes live-dot-ping {
                    0% { transform: scale(0.8); box-shadow: 0 0 0 0 rgba(239, 68, 68, 0.7); }
                    50% { transform: scale(1.2); box-shadow: 0 0 0 8px rgba(239, 68, 68, 0); }
                    100% { transform: scale(0.8); box-shadow: 0 0 0 0 rgba(239, 68, 68, 0); }
                }

                .vp-pending-tooltip-wrap {
                    position: relative;
                    display: inline-flex;
                }

                .vp-pending-tooltip-wrap:hover .vp-pending-popover {
                    opacity: 1;
                    visibility: visible;
                    transform: translateY(0);
                }

                .vp-pending-popover {
                    position: absolute;
                    bottom: 125%;
                    right: 0;
                    width: 270px;
                    background: var(--do-ink);
                    color: #ffffff;
                    padding: 10px 12px;
                    box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.3);
                    font-size: 0.75rem;
                    line-height: 1.4;
                    z-index: 999;
                    opacity: 0;
                    visibility: hidden;
                    transform: translateY(4px);
                    transition: all 0.2s ease-in-out;
                    pointer-events: none;
                    text-align: left;
                    border: 1px solid rgba(255, 255, 255, 0.16);
                    border-top: 2px solid var(--do-accent);
                }

                .vp-pending-popover strong {
                    display: flex;
                    align-items: center;
                    gap: 5px;
                    color: var(--do-accent);
                    font-size: 0.76rem;
                    text-transform: uppercase;
                    letter-spacing: 0.04em;
                    margin-bottom: 4px;
                }

                .vp-pending-popover p {
                    margin: 0 0 6px 0;
                    color: #e2e8f0;
                }

                .vp-pending-popover small {
                    display: block;
                    color: #94a3b8;
                    font-size: 0.68rem;
                    border-top: 1px solid rgba(255, 255, 255, 0.1);
                    padding-top: 4px;
                    margin-top: 4px;
                }
            `}</style>

            {remediationTarget && (
                <RemediationModal submissionTitle={remediationTarget.title} attemptNumber={remediationTarget.attemptNumber || 1} onClose={() => setRemediationTarget(null)} onSubmit={executeRemediation} />
            )}

            {revokeTarget && createPortal(
                <div className="do-page do-modal-overlay" onClick={() => !isRevoking && setRevokeTarget(null)}>
                    <div className="do-modal do-t-crit" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 520 }}>
                        <div className="do-modal__head">
                            <div className="do-card__icon"><Trash2 size={18} /></div>
                            <div className="do-modal__titles">
                                <h2>{revokeStats.isOrphaned ? 'Remove Orphaned Assessment' : 'Revoke Assigned Assessment'}</h2>
                                <p>{revokeTarget.title}</p>
                            </div>
                            <button type="button" className="do-modal__close" disabled={isRevoking} onClick={() => setRevokeTarget(null)}>
                                <X size={16} />
                            </button>
                        </div>

                        <div className="do-modal__body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                            {revokeStats.loading ? (
                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, padding: '1.5rem' }}>
                                    <Loader2 size={18} className="spin" />
                                    <span style={{ fontSize: '0.84rem', color: 'var(--do-muted)' }}>Checking cohort portfolio records…</span>
                                </div>
                            ) : (
                                <>
                                    {revokeStats.isOrphaned && (
                                        <div className="do-modal__subject" style={{ borderLeftColor: '#dc2626', background: '#fef2f2' }}>
                                            <span style={{ color: '#991b1b' }}>Orphaned Record Detected</span>
                                            <strong style={{ fontSize: '0.78rem', color: '#7f1d1d', fontWeight: 500 }}>
                                                The parent template for this assessment no longer exists in the Assessment Builder. Removing it here will clean up the ghost entry.
                                            </strong>
                                        </div>
                                    )}

                                    <div className="do-modal__subject" style={{ borderLeftColor: 'var(--do-ink)', background: 'var(--do-canvas)' }}>
                                        <span>Cohort Assignment Summary ({revokeStats.cohortTotal} total in cohort)</span>
                                        <div style={{ fontSize: '0.8rem', color: 'var(--do-ink)', display: 'flex', flexDirection: 'column', gap: 3, marginTop: 4 }}>
                                            <span>• <strong>{revokeStats.cohortUnstarted}</strong> Not Started (safe to purge immediately)</span>
                                            <span>• <strong>{revokeStats.cohortWithWork}</strong> In Progress / Submitted / Graded</span>
                                        </div>
                                    </div>

                                    {(isUnstartedSubmission(revokeTarget) || user?.role === 'admin' || (user as any)?.isSuperAdmin) && (
                                        <button
                                            type="button"
                                            className="do-btn do-btn--outline"
                                            disabled={isRevoking}
                                            style={{ width: '100%', justifyContent: 'center' }}
                                            onClick={() =>
                                                setConfirmModal({
                                                    type: isUnstartedSubmission(revokeTarget) ? 'warning' : 'error',
                                                    title: 'Remove for This Learner Only?',
                                                    message: isUnstartedSubmission(revokeTarget)
                                                        ? `Remove "${revokeTarget.title}" from ${enrollment.fullName}'s portfolio only? Other learners in the cohort will not be affected.`
                                                        : `WARNING: ${enrollment.fullName} already has activity (${revokeTarget.status}) on "${revokeTarget.title}". Permanently delete this learner's record?`,
                                                    confirmText: 'Yes, Remove for Learner',
                                                    onConfirm: () => {
                                                        setConfirmModal(null);
                                                        executePortfolioRevoke('single');
                                                    },
                                                })
                                            }
                                        >
                                            <Trash2 size={13} /> Remove for {enrollment.fullName} Only
                                        </button>
                                    )}

                                    {revokeStats.cohortUnstarted > 0 && (
                                        <button
                                            type="button"
                                            className="do-btn do-btn--warn"
                                            disabled={isRevoking}
                                            style={{ width: '100%', justifyContent: 'center' }}
                                            onClick={() =>
                                                setConfirmModal({
                                                    type: 'warning',
                                                    title: 'Purge Across Entire Cohort?',
                                                    message: `This will remove ${revokeStats.cohortUnstarted} unstarted portfolio record(s) for "${revokeTarget.title}" across this cohort.${revokeStats.cohortWithWork > 0 ? ` ${revokeStats.cohortWithWork} learner(s) with existing work will be preserved.` : ''}`,
                                                    confirmText: `Purge ${revokeStats.cohortUnstarted} Unstarted`,
                                                    onConfirm: () => {
                                                        setConfirmModal(null);
                                                        executePortfolioRevoke('cohort_unstarted');
                                                    },
                                                })
                                            }
                                        >
                                            <Trash2 size={13} /> Purge {revokeStats.cohortUnstarted} Unstarted Across Cohort
                                        </button>
                                    )}

                                    {revokeStats.cohortWithWork > 0 && (user?.role === 'admin' || (user as any)?.isSuperAdmin) && (
                                        <button
                                            type="button"
                                            className="do-btn do-btn--crit"
                                            disabled={isRevoking}
                                            style={{ width: '100%', justifyContent: 'center' }}
                                            onClick={() =>
                                                setConfirmModal({
                                                    type: 'error',
                                                    title: 'Admin Force Purge Entire Cohort?',
                                                    message: `PERMANENTLY delete ALL ${revokeStats.cohortTotal} portfolio records for "${revokeTarget.title}" in this cohort—including ${revokeStats.cohortWithWork} learner(s) with existing work? This cannot be undone.`,
                                                    confirmText: 'Yes, Force Purge All',
                                                    onConfirm: () => {
                                                        setConfirmModal(null);
                                                        executePortfolioRevoke('cohort_force_all');
                                                    },
                                                })
                                            }
                                        >
                                            <ShieldAlert size={13} /> Admin Force Purge All ({revokeStats.cohortTotal}) in Cohort
                                        </button>
                                    )}
                                </>
                            )}
                        </div>

                        <div className="do-modal__foot">
                            <button type="button" className="do-btn do-btn--outline" disabled={isRevoking} onClick={() => setRevokeTarget(null)}>
                                Cancel
                            </button>
                        </div>
                    </div>
                </div>,
                document.body
            )}

            {confirmModal && createPortal(
                <StatusModal
                    type={confirmModal.type}
                    title={confirmModal.title}
                    message={confirmModal.message}
                    confirmText={confirmModal.confirmText}
                    cancelText={confirmModal.cancelText || 'Cancel'}
                    onClose={confirmModal.onConfirm}
                    onCancel={() => setConfirmModal(null)}
                />,
                document.body
            )}

            {showExportModal && (
                <ExportModal submissions={filteredSubmissions} onClose={() => setShowExportModal(false)} />
            )}

            {showLogModal && (
                <WorkplaceLogViewerModal log={selectedLog} allowEdit={false} onClose={() => { setShowLogModal(false); setSelectedLog(null); }} />
            )}

            {showScheduleModal && (
                <ScheduleSessionModal
                    learner={enrollment}
                    user={user}
                    context={scheduleContext}
                    staffList={staff || []}
                    cohortsList={cohorts || []}
                    toast={toast}
                    onClose={() => {
                        setShowScheduleModal(false);
                        setScheduleContext(null);
                    }}
                />
            )}

            {bulkPrintPayload && createPortal(
                <WorkplaceModuleBulkPrintable
                    moduleCode={bulkPrintPayload.moduleCode}
                    moduleTopics={bulkPrintPayload.moduleTopics}
                    logs={bulkPrintPayload.logs}
                    learnerName={enrollment?.fullName || 'Candidate Learner'}
                    learnerIdNumber={enrollment?.idNumber || ''}
                    learnerSig={bulkPrintPayload.learnerSig}
                    mentorSig={bulkPrintPayload.mentorSig}
                    assessorSig={bulkPrintPayload.assessorSig}
                    mentorName={bulkPrintPayload.mentorName}
                    assessorName={bulkPrintPayload.assessorName}
                    employerDetails={bulkPrintPayload.employerDetails}
                />,
                document.body
            )}

            <div className="admin-mobile-header">
                <div className="admin-mobile-header-left">
                    <button className="admin-hamburger-btn" onClick={() => setIsMobileMenuOpen(true)}>
                        <Menu size={24} />
                    </button>
                    <div className="admin-mobile-title">Portfolio View</div>
                </div>
                <div className="admin-mobile-header-right">
                    <NotificationBell />
                </div>
            </div>

            {isMobileMenuOpen && (
                <div className="admin-sidebar-overlay" onClick={() => setIsMobileMenuOpen(false)} />
            )}

            <div className={`admin-sidebar-wrapper ${isMobileMenuOpen ? 'open' : ''}`}>
                <button className="admin-close-btn" onClick={() => setIsMobileMenuOpen(false)}>
                    <X size={24} />
                </button>
                <Sidebar role={user?.role} currentNav={sidebarNav} onLogout={() => signOut(auth).then(() => navigate('/login'))} />
            </div>

            <main
                className="main-wrapper"
                style={{
                    padding: activeTab === 'community' ? 0 : 16,
                    height: '100vh',
                    display: 'flex',
                    flexDirection: 'column',
                    background: 'var(--do-canvas)',
                    overflowY: activeTab === 'community' ? 'hidden' : 'auto',
                }}
            >
                <div
                    className="do-page do-reg-page"
                    style={{
                        paddingBottom: activeTab === 'community' ? 0 : '4rem',
                        flex: 1,
                        minHeight: activeTab === 'community' ? 0 : undefined,
                        display: 'flex',
                        flexDirection: 'column',
                    }}
                >
                    {/* ── LAYER 1 · HERO (Hidden on Community tab since CommunityHub renders its own hero) ── */}
                    {activeTab !== 'community' && (
                        <header className="do-hero">
                            <div className="do-hero__left">
                                <div className="do-hero__icon" style={{ overflow: 'hidden', padding: 0 }}>
                                    {(enrollment as any).profilePhotoUrl ? (
                                        <img
                                            src={(enrollment as any).profilePhotoUrl}
                                            alt={enrollment.fullName}
                                            crossOrigin="anonymous"
                                            style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                                        />
                                    ) : (
                                        <User size={28} />
                                    )}
                                </div>
                                <div>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 4 }}>
                                        <button type="button" className="do-hero__back" onClick={() => navigate(-1)}>
                                            <ChevronLeft size={13} /> Back
                                        </button>
                                        <span className="do-hero__eyebrow" style={{ margin: 0 }}>Verified Portfolio · {activeCohortName}</span>
                                    </div>
                                    <h1 className="do-hero__title">{enrollment.fullName}</h1>
                                    <p className="do-hero__sub">
                                        ID: {enrollment.idNumber} · {matchingProgramme?.name || "Qualification Portfolio"}
                                        {effectiveStartDate && ` · ${new Date(effectiveStartDate).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric' })} — ${effectiveEndDate ? new Date(effectiveEndDate).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric' }) : 'Ongoing'}`}
                                    </p>
                                </div>
                            </div>

                            <div className="do-hero__right">
                                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                                    <span className={`do-pill ${isDropped ? 'is-crit' : 'is-ok'}`}>
                                        <ShieldCheck size={12} />
                                        {enrollment.status === 'active' ? 'IN TRAINING' : String(enrollment.status || '').toUpperCase() || 'UNKNOWN'}
                                    </span>
                                    <NotificationBell />
                                </div>

                                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                                    <button
                                        type="button"
                                        onClick={() => { setScheduleContext(null); setShowScheduleModal(true); }}
                                        disabled={isDropped}
                                        className="do-btn do-btn--accent"
                                    >
                                        <Calendar size={13} /> Schedule Session
                                    </button>
                                    <button type="button" onClick={() => setShowExportModal(true)} className="do-btn do-btn--hero-ghost">
                                        <Download size={13} /> Export
                                    </button>
                                </div>
                            </div>
                        </header>
                    )}

                    {/* ── LAYER 2 · FLOATING KPI CARDS ── */}
                    {activeTab !== 'community' && (
                        <section className="do-actions" aria-label="Portfolio Competency Metrics">
                            <PortfolioStatCard
                                index={0}
                                tone="ok"
                                icon={<Award size={18} />}
                                label="Competent (C / HC)"
                                status={`${submittedPct}% submitted`}
                                value={competencySummary.totalCompetent}
                                pct={submittedPct}
                                ofText={`of ${pipelineStats.total} items`}
                                hint={`${pipelineStats.submitted} submitted · ${pipelineStats.moderated} moderated (${moderatedPct}%)`}
                                onClick={() => {
                                    setActiveTab('knowledge');
                                    setStatusFilter('competent');
                                }}
                            />
                            <PortfolioStatCard
                                index={1}
                                tone={competencySummary.totalReassessmentDue > 0 ? 'warn' : 'info'}
                                icon={<RefreshCw size={18} />}
                                label="Re-assessment Due"
                                status={competencySummary.totalReassessmentDue > 0 ? 'NYC / DEV' : 'None due'}
                                value={competencySummary.totalReassessmentDue}
                                pct={pipelineStats.total > 0 ? Math.round((competencySummary.totalReassessmentDue / pipelineStats.total) * 100) : 0}
                                ofText={`(${competencySummary.activeRemediation} remediation)`}
                                hint="Click to view assessments needing re-attempt"
                                onClick={() => {
                                    setActiveTab('knowledge');
                                    setStatusFilter('reassessment_due');
                                }}
                            />
                            <PortfolioStatCard
                                index={2}
                                tone={competencySummary.pendingAss > 0 ? 'info' : 'ok'}
                                icon={<Clock size={18} />}
                                label="Pending Assessment"
                                status={competencySummary.pendingAss > 0 ? 'In review' : 'Up to date'}
                                value={competencySummary.pendingAss}
                                pct={pipelineStats.total > 0 ? Math.round((competencySummary.pendingAss / pipelineStats.total) * 100) : 0}
                                ofText="awaiting grading"
                                hint="Submitted & awaiting facilitator/assessor review"
                                onClick={() => {
                                    setActiveTab('knowledge');
                                    setStatusFilter('pending');
                                }}
                            />
                        </section>
                    )}

                    {/* ── LAYER 3 · STICKY CONTROL DOCK (Navigation Tabs + Assessment Toolbar) ── */}
                    <div ref={dockRef} className="do-sticky-dock">
                        <nav className="do-att-tabs" role="tablist">
                            {TABS.map(tab => {
                                const Icon = tab.icon;
                                const isActive = activeTab === tab.id;
                                const tabCount = (tab.id !== 'overview' && tab.id !== 'compliance' && tab.id !== 'community')
                                    ? submissions.filter(s => {
                                        if (tab.id === 'other') return INFORMAL_TYPES.includes(String(s.type || '').toLowerCase());
                                        return (s.moduleType || 'knowledge') === tab.id && !INFORMAL_TYPES.includes(String(s.type || '').toLowerCase());
                                    }).length
                                    : undefined;

                                return (
                                    <button
                                        key={tab.id}
                                        type="button"
                                        className={`do-att-tab ${isActive ? 'is-active' : ''}`}
                                        onClick={() => setActiveTab(tab.id)}
                                        role="tab"
                                        aria-selected={isActive}
                                    >
                                        <Icon size={14} />
                                        <span>{tab.label}</span>
                                        {tabCount !== undefined && (
                                            <span className="do-chip">{tabCount}</span>
                                        )}
                                        {tab.id === 'community' && globalUnreadCommunityCount > 0 && (
                                            <span className="do-att-badge">{globalUnreadCommunityCount}</span>
                                        )}
                                    </button>
                                );
                            })}
                        </nav>

                        {(activeTab === 'knowledge' || activeTab === 'practical' || activeTab === 'workplace' || activeTab === 'other') && (
                            <div className="do-toolbar">
                                <div className="do-toolbar__left" style={{ flex: 1 }}>
                                    <div className="do-field" style={{ flex: '1 1 220px', maxWidth: 320 }}>
                                        <Search size={14} />
                                        <input
                                            type="text"
                                            placeholder="Search assessments…"
                                            value={searchTerm}
                                            onChange={(e) => setSearchTerm(e.target.value)}
                                            style={{ width: '100%' }}
                                        />
                                        {searchTerm && (
                                            <button type="button" onClick={() => setSearchTerm('')} style={{ background: 'none', border: 'none', cursor: 'pointer', display: 'flex', padding: 0 }}>
                                                <X size={13} color="var(--do-muted)" />
                                            </button>
                                        )}
                                    </div>

                                    <div className="do-field">
                                        <Filter size={13} />
                                        <select value={statusFilter} onChange={e => setStatusFilter(e.target.value)}>
                                            <option value="all">All Statuses</option>
                                            <option value="competent">Competent (C / HC)</option>
                                            <option value="reassessment_due">Re-assessment Due (NYC / DEV)</option>
                                            <option value="pending">Pending Review</option>
                                            <option value="in_progress">In Progress</option>
                                            <option value="not_started">Not Started</option>
                                            <option value="appealed">Appealed</option>
                                            <option value="missed">Missed</option>
                                            <option value="violation">Violation</option>
                                        </select>
                                    </div>

                                    <div className="do-field">
                                        <ArrowUpDown size={13} />
                                        <select value={sortBy} onChange={e => setSortBy(e.target.value as any)}>
                                            <option value="module">Module (Grouped)</option>
                                            <option value="date">Date Assigned</option>
                                            <option value="title">Title</option>
                                            <option value="status">Status</option>
                                        </select>
                                    </div>
                                </div>

                                <div className="do-toolbar__right">
                                    {(searchTerm !== '' || statusFilter !== 'all') && (
                                        <button type="button" className="do-btn do-btn--crit" onClick={() => { setSearchTerm(''); setStatusFilter('all'); }}>
                                            <X size={13} /> Clear
                                        </button>
                                    )}
                                    <button
                                        type="button"
                                        className="do-btn do-btn--outline"
                                        onClick={() => setSortOrder(prev => prev === 'asc' ? 'desc' : 'asc')}
                                        title={sortOrder === 'asc' ? 'Ascending' : 'Descending'}
                                    >
                                        {sortOrder === 'asc' ? '↑ Asc' : '↓ Desc'}
                                    </button>
                                </div>
                            </div>
                        )}
                    </div>

                    {/* ── LAYER 4 · ACTIVE TAB CONTENT ── */}
                    <div
                        className={activeTab === 'community' ? 'vp-community-fullheight' : undefined}
                        style={{
                            marginTop: activeTab === 'community' ? 0 : '1.25rem',
                            flex: activeTab === 'community' ? 1 : undefined,
                            minHeight: activeTab === 'community' ? 0 : undefined,
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '1.25rem',
                        }}
                    >
                        {activeTab === 'community' && (
                            <>
                                <style>{`
                                    .vp-community-fullheight > * {
                                        flex: 1 1 auto !important;
                                        height: 100% !important;
                                        max-height: 100% !important;
                                        min-height: 0 !important;
                                    }
                                `}</style>
                                <CommunityHub
                                    cohortId={targetCohortId || enrollment.cohortId}
                                    user={{
                                        uid: user?.uid || '',
                                        fullName: user?.fullName || '',
                                        role: user?.role || 'learner'
                                    }}
                                />
                            </>
                        )}

                        {activeTab === 'overview' && (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
                                {user?.role !== 'learner' && (
                                    <PoEGenerator
                                        learnerId={enrollment.learnerId || enrollment.id}
                                        requestedByUid={user?.uid || ''}
                                        cohortId={targetCohortId || enrollment.cohortId}
                                    />
                                )}

                                {/* Assigned Cohort Faculty & Quality Assurance Team */}
                                <div className="do-panel" style={{ borderTop: '3px solid var(--do-ink)' }}>
                                    <div className="do-panel__head">
                                        <h3><User size={15} /> Assigned Faculty & Quality Assurance Team</h3>
                                        <span className="do-chip">{activeCohortName}</span>
                                    </div>
                                    <div className="do-panel__body">
                                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 10 }}>
                                            <div className="do-modal__subject" style={{ borderLeftColor: '#0284c7' }}>
                                                <span>Primary Facilitator</span>
                                                <strong>{assignedTeam.facilitator}</strong>
                                            </div>
                                            <div className="do-modal__subject" style={{ borderLeftColor: '#0284c7' }}>
                                                <span>Assistant Facilitator</span>
                                                <strong>{assignedTeam.assistantFacilitator}</strong>
                                            </div>
                                            <div className="do-modal__subject" style={{ borderLeftColor: 'var(--do-accent-deep)' }}>
                                                <span>Registered Assessor</span>
                                                <strong>{assignedTeam.assessor}</strong>
                                            </div>
                                            <div className="do-modal__subject" style={{ borderLeftColor: '#7c3aed' }}>
                                                <span>Internal Moderator</span>
                                                <strong>{assignedTeam.moderator}</strong>
                                            </div>
                                        </div>
                                    </div>
                                </div>

                                {/* Two-Column Pipeline & Curriculum Map */}
                                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))', gap: '1.25rem', alignItems: 'start' }}>
                                    <div className="do-panel" style={{ borderTop: '3px solid var(--do-ink)' }}>
                                        <div className="do-panel__head">
                                            <h3><BarChart2 size={15} /> Assessment Pipeline Progress</h3>
                                            <span className="do-chip">{pipelineStats.total} Total</span>
                                        </div>
                                        <div className="do-panel__body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                                            {renderPipelineBar('Submissions Received', pipelineStats.submitted, pipelineStats.total, '#0284c7')}
                                            {renderPipelineBar('Facilitator Review', pipelineStats.facReviewed, pipelineStats.total, '#7c3aed')}
                                            {renderPipelineBar('Assessor Graded', pipelineStats.graded, pipelineStats.total, '#d97706')}
                                            {renderPipelineBar('Moderated & Endorsed', pipelineStats.moderated, pipelineStats.total, 'var(--do-accent)')}
                                        </div>
                                    </div>

                                    <div className="do-panel" style={{ borderTop: '3px solid var(--do-accent-deep)' }}>
                                        <div className="do-panel__head">
                                            <h3><BookOpen size={15} /> Curriculum Blueprint Map</h3>
                                            {matchingProgramme?.saqaId && <span className="do-chip">SAQA {matchingProgramme.saqaId}</span>}
                                        </div>
                                        <div className="do-panel__body">
                                            {!matchingProgramme ? (
                                                <div className="do-empty" style={{ flexDirection: 'column', gap: 8, minHeight: 120 }}>
                                                    <AlertCircle size={28} color="var(--do-muted)" />
                                                    <span>No Qualification Blueprint Linked</span>
                                                </div>
                                            ) : (
                                                <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
                                                    <div>
                                                        <div style={{ fontFamily: 'var(--font-heading)', fontSize: '0.68rem', fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase', color: 'var(--do-muted)', marginBottom: 8 }}>
                                                            Knowledge Modules
                                                        </div>
                                                        {renderCurriculumGroup(matchingProgramme.knowledgeModules, 'K')}
                                                    </div>
                                                    <div>
                                                        <div style={{ fontFamily: 'var(--font-heading)', fontSize: '0.68rem', fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase', color: 'var(--do-muted)', marginBottom: 8 }}>
                                                            Practical Modules
                                                        </div>
                                                        {renderCurriculumGroup(matchingProgramme.practicalModules, 'P')}
                                                    </div>
                                                    {matchingProgramme.workExperienceModules && (
                                                        <div>
                                                            <div style={{ fontFamily: 'var(--font-heading)', fontSize: '0.68rem', fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase', color: 'var(--do-muted)', marginBottom: 8 }}>
                                                                Workplace Modules
                                                            </div>
                                                            {renderCurriculumGroup(matchingProgramme.workExperienceModules, 'W')}
                                                        </div>
                                                    )}
                                                </div>
                                            )}
                                        </div>
                                    </div>
                                </div>
                            </div>
                        )}

                        {(activeTab === 'knowledge' || activeTab === 'practical' || activeTab === 'workplace' || activeTab === 'other') && (
                            <div className="do-panel do-panel--sticky-table" id={`panel-${activeTab}`}>
                                <div className="do-panel__head">
                                    <h3><BookOpen size={16} /> {TABS.find(t => t.id === activeTab)?.label} Assessments</h3>
                                    <span className="do-chip">{filteredSubmissions.length} Item{filteredSubmissions.length !== 1 ? 's' : ''}</span>
                                </div>

                                {loadingSubmissions ? (
                                    <TableSkeleton />
                                ) : filteredSubmissions.length === 0 ? (
                                    <div className="do-empty" style={{ flexDirection: 'column', gap: '0.65rem', padding: '3rem' }}>
                                        <FileText size={36} color="var(--do-ink)" />
                                        <span>No assessments found matching your criteria</span>
                                        <button type="button" className="do-btn do-btn--outline" onClick={() => { setSearchTerm(''); setStatusFilter('all'); }}>
                                            Clear Filters
                                        </button>
                                    </div>
                                ) : (
                                    <>
                                        <div className="do-table-scroll">
                                            <table className="mlab-table">
                                                <thead>
                                                    <tr>
                                                        <th>Assessment</th>
                                                        {sortBy !== 'module' && <th>Module</th>}
                                                        <th>Type</th>
                                                        <th>Status & Outcome</th>
                                                        <th>Attempt</th>
                                                        <th style={{ textAlign: 'right' }}>Actions</th>
                                                    </tr>
                                                </thead>
                                                <tbody>
                                                    {renderTableBody()}
                                                </tbody>
                                            </table>
                                        </div>

                                        {sortBy !== 'module' && totalPages > 1 && (
                                            <div className="do-pagination">
                                                <span>
                                                    Page <strong>{currentPage}</strong> of <strong>{totalPages}</strong> ({filteredSubmissions.length} items)
                                                </span>
                                                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                                    <button
                                                        type="button"
                                                        className="do-btn do-btn--outline"
                                                        onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                                                        disabled={currentPage === 1}
                                                    >
                                                        <ChevronLeft size={14} /> Prev
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className="do-btn do-btn--outline"
                                                        onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                                                        disabled={currentPage === totalPages}
                                                    >
                                                        Next <ChevronRight size={14} />
                                                    </button>
                                                </div>
                                            </div>
                                        )}
                                    </>
                                )}
                            </div>
                        )}

                        {activeTab === 'compliance' && (
                            <div id="panel-compliance">
                                <QCTOPoEDossierManager
                                    enrollment={enrollment}
                                    activeCohort={activeCohort}
                                    activeCohortName={activeCohortName}
                                    matchingProgramme={matchingProgramme}
                                    submissions={submissions}
                                    assignedTeam={assignedTeam}
                                    activeEmployerDetails={activeEmployerDetails}
                                    staffList={staff || []}
                                    currentUser={user}
                                />
                            </div>
                        )}
                    </div>
                </div>
            </main>

            {showSurveyPlayerModal && (
                <SurveyEnginePlayer
                    surveyId={showSurveyPlayerModal.surveyId}
                    context={{
                        assessmentId: showSurveyPlayerModal.assessmentId,
                        cohortId: showSurveyPlayerModal.cohortId,
                        learnerId: enrollment.learnerId || user?.uid || '',
                        learnerName: enrollment.fullName || user?.fullName || '',
                        submissionId: showSurveyPlayerModal.submissionId
                    }}
                    onComplete={() => {
                        setShowSurveyPlayerModal(null);
                        toast.success("Survey feedback submitted! Thank you.");
                    }}
                    onSkip={() => setShowSurveyPlayerModal(null)}
                />
            )}
        </div>
    );
};

export default ViewPortfolio;



// // src/components/views/ViewPortfolio/ViewPortfolio.tsx

// import React, { useEffect, useState, useMemo, useCallback } from 'react';
// import { useParams, useNavigate, useLocation, useSearchParams } from 'react-router-dom';
// import {
//     User, Calendar, FileText, CheckCircle, AlertTriangle, AlertCircle, Clock,
//     BookOpen, Briefcase, FileBadge, Eye, Edit3,
//     ShieldCheck, Award, Loader2, BarChart2,
//     RotateCcw, Download, X, Menu, Search,
//     Filter, ChevronLeft, ChevronRight,
//     ArrowUpDown, CheckSquare, Square, Printer, Layers, ShieldAlert,
//     Timer, Lock, ChevronDown, ChevronUp, CheckCircle2, ClipboardList, Sparkles, RefreshCw, Send,
//     Play, Info, MessageSquare
// } from 'lucide-react';
// import {
//     collection, query, where, getDocs, doc, getDoc, limit,
//     setDoc, updateDoc, deleteField, onSnapshot, addDoc, writeBatch
// } from 'firebase/firestore';
// import { signOut } from 'firebase/auth';
// import { getFunctions, httpsCallable } from 'firebase/functions';
// import { auth, db } from '../../lib/firebase';
// import { useStore } from '../../store/useStore';
// import { Sidebar } from '../../components/dashboard/Sidebar/Sidebar';
// import { ToastContainer, useToast } from '../../components/common/Toast/Toast';
// import { NotificationBell } from '../../components/common/NotificationBell/NotificationBell';
// import { createPortal } from 'react-dom';
// import { useStickyDockOffset } from '../../hooks/useStickyDockOffset';

// import '../../components/views/DashboardOverview/DashboardOverview.css';
// import './ViewPortfolio.css';
// import Loader from '../../components/common/Loader/Loader';
// import moment from 'moment';
// import { WorkplaceLogViewerModal } from '../../components/views/WorkplaceLogViewerModal/WorkplaceLogViewerModal';

// import { WorkplaceModuleBulkPrintable } from './WorkplaceModuleBulkPrintable';
// import { SurveyEnginePlayer } from '../../components/common/SurveyEnginePlayer/SurveyEnginePlayer';
// import { RemediationModal } from '../FacilitatorDashboard/SubmissionReview/SubmissionReview/SubmissionReviewModals';
// import { CommunityHub } from './CommunityHub';
// import { QCTOPoEDossierManager } from './QCTOPoEDossierManager';

// // -----------------------------------------------------------------------------
// // Domain Interfaces and Types
// // -----------------------------------------------------------------------------

// export type SECAMLevel = 1 | 2 | 3 | 4;
// export type CompetencyStatus = 'HC' | 'C' | 'DEV' | 'NYC' | '1' | '2' | '3' | '4' | null;
// type Tone = 'ok' | 'info' | 'warn' | 'crit' | 'neutral' | 'violet';

// interface LearnerSubmission {
//     id: string;
//     assessmentId: string;
//     learnerId: string;
//     enrollmentId: string;
//     authUid?: string;
//     cohortId?: string;
//     title: string;
//     type: string;
//     status: 'not_started' | 'in_progress' | 'submitted' | 'awaiting_learner_signoff' | 'facilitator_reviewed' | 'returned' | 'graded' | 'moderated' | 'appealed' | 'missed' | 'violation' | 'upcoming' | 'scheduled';
//     assignedAt: string;
//     startedAt?: string;
//     marks: number;
//     totalMarks: number;
//     competency?: CompetencyStatus;
//     moduleNumber?: string;
//     moduleType?: 'knowledge' | 'practical' | 'workplace' | 'other';
//     timeLimit?: number;
//     isScheduled?: boolean;
//     scheduledDate?: string;
//     moderation?: { outcome?: 'Endorsed' | 'Returned' };
//     appeal?: { status?: 'pending' | 'upheld' | 'rejected', reason?: string, date?: string };
//     qualificationName?: string;
//     attemptNumber?: number;
//     dueDate?: string;
//     facilitatorName?: string;
//     assessorName?: string;
//     rawLogData?: any;
//     surveyId?: string;
//     isBootcamp?: boolean;
//     framework?: 'secam' | 'qcto';
//     remediationNotes?: string;
//     latestCoachingLog?: any;
// }

// type TabId = 'overview' | 'knowledge' | 'practical' | 'workplace' | 'other' | 'community' | 'compliance';

// const TABS: { id: TabId; label: string; icon: any }[] = [
//     { id: 'overview', label: 'Overview', icon: BarChart2 },
//     { id: 'knowledge', label: 'Knowledge', icon: BookOpen },
//     { id: 'practical', label: 'Practical', icon: Briefcase },
//     { id: 'workplace', label: 'Workplace', icon: Layers },
//     { id: 'community', label: 'Community', icon: MessageSquare },
//     { id: 'compliance', label: 'Compliance', icon: FileBadge },
// ];

// const INFORMAL_TYPES = ['practice', 'mock', 'informal', 'quiz'];
// const SEGMENTS = 24;

// // -----------------------------------------------------------------------------
// // Reusable Design-System KPI Card and Meter Components
// // -----------------------------------------------------------------------------

// const SegmentedMeter: React.FC<{ pct: number; value: number }> = ({ pct, value }) => {
//     const clamped = Math.max(0, Math.min(100, pct));
//     const filled = value > 0 ? Math.max(1, Math.round((clamped / 100) * SEGMENTS)) : 0;
//     return (
//         <div className="do-meter" role="img" aria-label={`${clamped} percent`}>
//             {Array.from({ length: SEGMENTS }).map((_, i) => (
//                 <span key={i} className={`do-meter__seg ${i < filled ? 'is-on' : ''}`} style={{ ['--i' as any]: i }} />
//             ))}
//         </div>
//     );
// };

// const PortfolioStatCard: React.FC<{
//     index?: number;
//     tone: Tone;
//     icon: React.ReactNode;
//     label: string;
//     status: string;
//     value: number | string;
//     pct: number;
//     ofText?: string;
//     hint: string;
//     onClick?: () => void;
// }> = ({ index = 0, tone, icon, label, status, value, pct, ofText, hint, onClick }) => {
//     const Tag: any = onClick ? 'button' : 'div';
//     const numericVal = typeof value === 'number' ? value : pct;

//     return (
//         <Tag
//             type={onClick ? 'button' : undefined}
//             onClick={onClick}
//             className={`do-card do-t-${tone} ${onClick ? 'is-link' : ''}`}
//             style={{ ['--i' as any]: index, borderRadius: 0 }}
//         >
//             <span className="do-card__top">
//                 <span className="do-card__icon">{icon}</span>
//                 <span className="do-card__label">{label}</span>
//                 <span className="do-status">{status}</span>
//             </span>

//             <span className="do-card__figure">
//                 <span className="do-card__value">{typeof value === 'number' ? value.toLocaleString() : value}</span>
//                 {ofText && <span className="do-card__of">{ofText}</span>}
//             </span>

//             <SegmentedMeter pct={pct} value={numericVal} />

//             <span className="do-card__foot">
//                 <span>{hint}</span>
//             </span>
//         </Tag>
//     );
// };

// // -----------------------------------------------------------------------------
// // Assessment Type and Loading Helpers
// // -----------------------------------------------------------------------------

// const getTypeBadge = (type: any) => {
//     const t = String(type || '').toLowerCase();
//     if (t.includes('formative')) return <span className="do-status do-t-ok">Formative</span>;
//     if (t.includes('summative')) return <span className="do-status do-t-violet">Summative</span>;
//     if (t.includes('capstone') || t.includes('task')) return <span className="do-status do-t-neutral">Task / Capstone</span>;
//     if (t.includes('observation')) return <span className="do-status do-t-info">Observation</span>;
//     if (t.includes('logbook')) return <span className="do-status do-t-warn">Logbook</span>;
//     return <span className="do-status do-t-neutral">{type ? String(type) : 'Task'}</span>;
// };

// const SkeletonPulse: React.FC<{ className?: string; style?: React.CSSProperties }> = ({ className, style }) => (
//     <div className={`vp-skeleton ${className || ''}`} style={style} />
// );

// const TableSkeleton: React.FC = () => (
//     <div style={{ padding: '1.5rem' }}>
//         {[...Array(5)].map((_, i) => (
//             <div key={i} style={{ display: 'flex', gap: '1rem', marginBottom: '1rem', alignItems: 'center' }}>
//                 <SkeletonPulse className="vp-skeleton-text" style={{ width: '40%' }} />
//                 <SkeletonPulse className="vp-skeleton-text" style={{ width: '20%' }} />
//                 <SkeletonPulse className="vp-skeleton-text" style={{ width: '15%' }} />
//                 <SkeletonPulse className="vp-skeleton-text" style={{ width: '25%' }} />
//             </div>
//         ))}
//     </div>
// );

// const ProgressRing: React.FC<{ progress: number; size?: number }> = ({ progress, size = 40 }) => {
//     const radius = 16;
//     const circumference = 2 * Math.PI * radius;
//     const strokeDashoffset = circumference - (progress / 100) * circumference;

//     return (
//         <svg width={size} height={size} viewBox="0 0 40 40" className="vp-progress-ring">
//             <circle cx="20" cy="20" r={radius} stroke="#e2e8f0" strokeWidth="4" fill="none" />
//             <circle
//                 cx="20"
//                 cy="20"
//                 r={radius}
//                 stroke="#94c73d"
//                 strokeWidth="4"
//                 fill="none"
//                 strokeDasharray={circumference}
//                 strokeDashoffset={strokeDashoffset}
//                 strokeLinecap="butt"
//                 style={{ transition: 'stroke-dashoffset 0.5s ease-out', transform: 'rotate(-90deg)', transformOrigin: '50% 50%' }}
//             />
//         </svg>
//     );
// };

// // -----------------------------------------------------------------------------
// // Support and Remediation Session Scheduling Modal
// // -----------------------------------------------------------------------------

// const ScheduleSessionModal: React.FC<{
//     learner: any;
//     user: any;
//     context?: LearnerSubmission | null;
//     staffList: any[];
//     cohortsList: any[];
//     onClose: () => void;
//     toast: any;
// }> = ({ learner, user, context, staffList, cohortsList, onClose, toast }) => {
//     const isLearner = user?.role === 'learner';
//     const isMissedContext = context?.status === 'missed';
//     const isNYCContext = context && (context.competency === 'NYC' || context.competency === 'DEV' || context.competency === '1' || context.competency === '2');

//     const defaultCategory = isMissedContext
//         ? 'Missed Assessment Re-schedule Request'
//         : isNYCContext
//             ? 'Academic Support & Remediation'
//             : 'General Check-in';

//     const defaultTopic = context
//         ? isMissedContext
//             ? `Requesting re-schedule for missed assessment: ${context.moduleNumber || ''} - ${context.title}`
//             : isNYCContext
//                 ? `Remediation Coaching Request for ${context.moduleNumber || 'Module'}: ${context.title}`
//                 : `Regarding ${context.moduleNumber || 'Assessment'}: ${context.title}`
//         : '';

//     const [category, setCategory] = useState(defaultCategory);
//     const [topic, setTopic] = useState(defaultTopic);
//     const [dateTime, setDateTime] = useState('');
//     const [isSubmitting, setIsSubmitting] = useState(false);

//     const activeCohort = cohortsList?.find(c => c.id === (context?.cohortId || learner.cohortId));
//     const facilitator = staffList?.find(s => s.id === activeCohort?.facilitatorId);

//     const resolvedStaffId = isLearner ? (facilitator?.id || 'unassigned') : user.uid;
//     const resolvedStaffEmail = isLearner ? (facilitator?.email || 'codetribe@mlab.co.za') : user.email;
//     const resolvedStaffName = isLearner ? (facilitator?.fullName || context?.facilitatorName || 'Facilitator') : user.fullName;

//     const resolvedLearnerId = learner.learnerId || learner.id;
//     const resolvedLearnerEmail = learner.email || learner.demographics?.learnerEmailAddress || 'noreply@mlab.co.za';
//     const resolvedLearnerName = learner.fullName;

//     const handleSubmit = async () => {
//         if (!dateTime || !topic) {
//             toast.error("Please fill in all fields.");
//             return;
//         }

//         setIsSubmitting(true);
//         try {
//             const functions = getFunctions();
//             const scheduleCoachingSession = httpsCallable(functions, 'scheduleCoachingSession');

//             await scheduleCoachingSession({
//                 learnerId: resolvedLearnerId,
//                 learnerEmail: resolvedLearnerEmail,
//                 learnerName: resolvedLearnerName,
//                 staffId: resolvedStaffId,
//                 staffEmail: resolvedStaffEmail,
//                 staffName: resolvedStaffName,
//                 dateTime,
//                 topic,
//                 sessionCategory: category,
//                 assessmentId: context ? context.assessmentId : null
//             });

//             if (context?.id && isLearner) {
//                 await updateDoc(doc(db, 'learner_submissions', context.id), {
//                     coachingRequested: true,
//                     coachingRequestedAt: new Date().toISOString()
//                 });
//             }

//             toast.success(isLearner ? "Re-assessment request submitted to facilitator!" : "Support session scheduled successfully! Invites sent.");
//             onClose();
//         } catch (error: any) {
//             toast.error(error.message || "Failed to schedule session.");
//         } finally {
//             setIsSubmitting(false);
//         }
//     };

//     return createPortal(
//         <div className="do-page do-modal-overlay" onClick={onClose}>
//             <div className="do-modal do-t-info" onClick={e => e.stopPropagation()} style={{ maxWidth: 520 }}>
//                 <div className="do-modal__head">
//                     <div className="do-card__icon"><Calendar size={18} /></div>
//                     <div className="do-modal__titles">
//                         <h2>{isLearner ? 'Apply for Re-assessment / Support' : 'Schedule Support Session'}</h2>
//                         <p>
//                             {isLearner
//                                 ? 'Request a remediation session or re-assessment slot with your facilitator.'
//                                 : `Set up a 1-on-1 Google Meet session with ${learner.fullName}.`}
//                         </p>
//                     </div>
//                     <button type="button" className="do-modal__close" onClick={onClose}>
//                         <X size={16} />
//                     </button>
//                 </div>

//                 <div className="do-modal__body">
//                     {context && (
//                         <div
//                             className="do-modal__subject"
//                             style={{
//                                 borderLeftColor: isMissedContext ? '#dc2626' : 'var(--do-accent-deep)',
//                                 background: isMissedContext ? '#fef2f2' : 'var(--do-accent-bg)'
//                             }}
//                         >
//                             <span style={{ color: isMissedContext ? '#b91c1c' : 'var(--do-accent-deep)' }}>
//                                 {isMissedContext ? 'Missed Assessment Linked' : 'Module Context Linked'}: {context.moduleNumber || 'Assessment'}
//                             </span>
//                             <strong style={{ fontSize: '0.82rem' }}>{context.title}</strong>
//                         </div>
//                     )}

//                     <div className="do-modal__field">
//                         <label>Session Category</label>
//                         <select value={category} onChange={e => setCategory(e.target.value)}>
//                             <option value="Academic Support & Remediation">Academic Support & Remediation</option>
//                             <option value="Missed Assessment Re-schedule Request">Missed Assessment Re-schedule Request</option>
//                             <option value="Career Guidance & Placement">Career Guidance & Placement</option>
//                             <option value="Wellness & Personal Support">Wellness & Personal Support</option>
//                             <option value="General Check-in">General Check-in</option>
//                         </select>
//                     </div>

//                     <div className="do-modal__field">
//                         <label>Preferred Date & Time</label>
//                         <div className="do-field" style={{ width: '100%', height: 38 }}>
//                             <input
//                                 type="datetime-local"
//                                 style={{ width: '100%' }}
//                                 value={dateTime}
//                                 onChange={e => setDateTime(e.target.value)}
//                             />
//                         </div>
//                     </div>

//                     <div className="do-modal__field">
//                         <label>Reason / Notes</label>
//                         <textarea
//                             rows={3}
//                             placeholder={isLearner ? "Explain why you missed the assessment or what areas you need coaching on..." : "What will this session cover?"}
//                             value={topic}
//                             onChange={e => setTopic(e.target.value)}
//                             style={{ resize: 'vertical' }}
//                         />
//                     </div>
//                 </div>

//                 <div className="do-modal__foot">
//                     <button type="button" onClick={onClose} className="do-btn do-btn--outline">Cancel</button>
//                     <button type="button" onClick={handleSubmit} disabled={isSubmitting} className="do-btn do-btn--accent">
//                         {isSubmitting ? <Loader2 size={14} className="spin" /> : <Send size={13} />}
//                         {isLearner ? 'Submit Request' : 'Schedule & Invite'}
//                     </button>
//                 </div>
//             </div>
//         </div>,
//         document.body
//     );
// };

// // -----------------------------------------------------------------------------
// // Master Portfolio of Evidence (PoE) Export Generator
// // -----------------------------------------------------------------------------

// const PoEGenerator: React.FC<{ learnerId: string; requestedByUid: string; cohortId?: string }> = ({
//     learnerId,
//     requestedByUid,
//     cohortId,
// }) => {
//     const [generating, setGenerating] = useState(false);
//     const [progress, setProgress] = useState(0);
//     const [progressMsg, setProgressMsg] = useState('');
//     const [downloadUrl, setDownloadUrl] = useState<string | null>(null);
//     const [errorMsg, setErrorMsg] = useState<string | null>(null);
//     const toast = useToast();

//     useEffect(() => {
//         if (!learnerId || !requestedByUid) return;

//         const q = query(
//             collection(db, 'poe_export_requests'),
//             where('learnerId', '==', learnerId),
//             where('requestedBy', '==', requestedByUid)
//         );

//         const unsubscribe = onSnapshot(q, (snapshot) => {
//             if (!snapshot.empty) {
//                 const docs = snapshot.docs.map(d => ({ id: d.id, ...d.data() } as any));
//                 docs.sort((a, b) => new Date(b.requestedAt).getTime() - new Date(a.requestedAt).getTime());
//                 const data = docs[0];

//                 if (data.status === 'processing') {
//                     setGenerating(true);
//                     setErrorMsg(null);
//                     setProgress(data.progress || 0);
//                     setProgressMsg(data.progressMessage || 'Initializing...');
//                 } else if (data.status === 'completed') {
//                     setGenerating(false);
//                     setProgress(100);
//                     setDownloadUrl(data.downloadUrl);
//                     if (!downloadUrl && generating) toast.success("Master PoE is ready for download!");
//                 } else if (data.status === 'error') {
//                     setGenerating(false);
//                     setErrorMsg(data.errorMessage || "Unknown error occurred.");
//                 } else if (data.status === 'dismissed') {
//                     setErrorMsg(null);
//                     setGenerating(false);
//                 }
//             }
//         });
//         return () => unsubscribe();
//     }, [learnerId, requestedByUid, downloadUrl, generating, toast]);

//     const handleGeneratePoE = async () => {
//         setGenerating(true);
//         setProgress(0);
//         setProgressMsg('Preparing request...');
//         setErrorMsg(null);
//         try {
//             await addDoc(collection(db, 'poe_export_requests'), {
//                 learnerId,
//                 cohortId: cohortId || null,
//                 requestedBy: requestedByUid,
//                 status: 'processing',
//                 progress: 0,
//                 progressMessage: 'Initializing...',
//                 requestedAt: new Date().toISOString()
//             });
//         } catch (error: any) {
//             setErrorMsg(error.message);
//             setGenerating(false);
//         }
//     };

//     const handleDismissError = async () => {
//         setErrorMsg(null);
//         try {
//             const q = query(collection(db, 'poe_export_requests'), where('learnerId', '==', learnerId), where('requestedBy', '==', requestedByUid));
//             const snap = await getDocs(q);
//             if (!snap.empty) {
//                 const latest = snap.docs.sort((a, b) => new Date(b.data().requestedAt).getTime() - new Date(a.data().requestedAt).getTime())[0];
//                 await updateDoc(doc(db, 'poe_export_requests', latest.id), { status: 'dismissed' });
//             }
//         } catch { }
//     };

//     return (
//         <div className="do-panel" style={{ borderTop: '3px solid var(--do-accent-deep)' }}>
//             <div className="do-panel__head">
//                 <h3><FileText size={15} /> Master Portfolio of Evidence</h3>
//                 <span className="do-status do-t-ok">QCTO / SECAM Compliant</span>
//             </div>

//             <div className="do-panel__body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
//                 <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
//                     <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--do-muted)' }}>
//                         Generate a complete, audit-ready PDF Portfolio of Evidence including signed logbooks, assessments, and moderation records.
//                     </p>

//                     <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
//                         {generating ? (
//                             <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
//                                 <ProgressRing progress={progress} size={40} />
//                                 <div>
//                                     <strong style={{ display: 'block', fontSize: '0.82rem', color: 'var(--do-ink)' }}>{progress}%</strong>
//                                     <span style={{ fontSize: '0.72rem', color: 'var(--do-muted)' }}>{progressMsg}</span>
//                                 </div>
//                             </div>
//                         ) : downloadUrl ? (
//                             <>
//                                 <a
//                                     href={downloadUrl}
//                                     target="_blank"
//                                     rel="noreferrer"
//                                     className="do-btn do-btn--accent"
//                                     style={{ textDecoration: 'none' }}
//                                 >
//                                     <Download size={13} /> Download PoE
//                                 </a>
//                                 <button type="button" onClick={handleGeneratePoE} className="do-btn do-btn--outline">
//                                     <RotateCcw size={13} /> Regenerate
//                                 </button>
//                             </>
//                         ) : (
//                             <button type="button" onClick={handleGeneratePoE} className="do-btn do-btn--ink">
//                                 <FileText size={13} /> Generate Master PoE
//                             </button>
//                         )}
//                     </div>
//                 </div>

//                 {errorMsg && (
//                     <div className="do-modal__subject" style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', borderLeftColor: '#dc2626', background: '#fef2f2' }}>
//                         <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
//                             <AlertTriangle size={16} color="#dc2626" />
//                             <div>
//                                 <strong style={{ color: '#991b1b', fontSize: '0.8rem' }}>Generation Failed</strong>
//                                 <span style={{ display: 'block', fontSize: '0.75rem', color: '#b91c1c' }}>{errorMsg}</span>
//                             </div>
//                         </div>
//                         <button type="button" onClick={handleDismissError} className="do-btn do-btn--outline do-btn--xs">
//                             <X size={13} />
//                         </button>
//                     </div>
//                 )}

//                 <div className="do-modal__subject" style={{ flexDirection: 'row', alignItems: 'center', gap: 8, borderLeftColor: '#f59e0b', background: '#fffbeb' }}>
//                     <AlertTriangle size={14} color="#b45309" style={{ flexShrink: 0 }} />
//                     <span style={{ fontSize: '0.76rem', color: '#78350f', textTransform: 'none', letterSpacing: 'normal', fontWeight: 500 }}>
//                         <strong>Compliance Note:</strong> Ensure all modules are Graded or Moderated before final export for auditors.
//                     </span>
//                 </div>
//             </div>
//         </div>
//     );
// };

// // -----------------------------------------------------------------------------
// // Batch Assessment Export Modal
// // -----------------------------------------------------------------------------

// const ExportModal: React.FC<{
//     submissions: LearnerSubmission[];
//     onClose: () => void;
// }> = ({ submissions, onClose }) => {
//     const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
//     const [format, setFormat] = useState<'pdf' | 'csv'>('pdf');
//     const [exporting, setExporting] = useState(false);

//     const toggleAll = useCallback(() => {
//         if (selectedIds.size === submissions.length) setSelectedIds(new Set());
//         else setSelectedIds(new Set(submissions.map(s => s.id)));
//     }, [selectedIds, submissions]);

//     const toggleOne = useCallback((id: string) => {
//         const next = new Set(selectedIds);
//         if (next.has(id)) next.delete(id);
//         else next.add(id);
//         setSelectedIds(next);
//     }, [selectedIds]);

//     const handleExport = async () => {
//         setExporting(true);
//         await new Promise(r => setTimeout(r, 1500));
//         setExporting(false);
//         onClose();
//     };

//     return createPortal(
//         <div className="do-page do-modal-overlay" onClick={onClose}>
//             <div className="do-modal do-t-info" onClick={e => e.stopPropagation()} style={{ maxWidth: 560 }}>
//                 <div className="do-modal__head">
//                     <div className="do-card__icon"><Download size={18} /></div>
//                     <div className="do-modal__titles">
//                         <h2>Export Assessment Data</h2>
//                         <p>Select portfolio assessments to bundle into a report.</p>
//                     </div>
//                     <button type="button" className="do-modal__close" onClick={onClose}><X size={16} /></button>
//                 </div>

//                 <div className="do-modal__body" style={{ padding: 0 }}>
//                     <div className="do-toolbar" style={{ borderTop: 'none' }}>
//                         <div className="do-toolbar__left">
//                             <div className="do-field">
//                                 <span>Format:</span>
//                                 <select value={format} onChange={e => setFormat(e.target.value as any)}>
//                                     <option value="pdf">PDF Report</option>
//                                     <option value="csv">CSV Spreadsheet</option>
//                                 </select>
//                             </div>
//                         </div>
//                         <div className="do-toolbar__right">
//                             <button type="button" className="do-btn do-btn--outline do-btn--xs" onClick={toggleAll}>
//                                 {selectedIds.size === submissions.length ? <CheckSquare size={12} /> : <Square size={12} />}
//                                 {selectedIds.size === submissions.length ? 'Deselect All' : 'Select All'}
//                             </button>
//                         </div>
//                     </div>

//                     <div style={{ maxHeight: 340, overflowY: 'auto' }}>
//                         {submissions.map(sub => {
//                             const checked = selectedIds.has(sub.id);
//                             return (
//                                 <div
//                                     key={sub.id}
//                                     onClick={() => toggleOne(sub.id)}
//                                     style={{
//                                         display: 'flex',
//                                         alignItems: 'center',
//                                         gap: 12,
//                                         padding: '11px 18px',
//                                         borderBottom: '1px solid var(--do-line-soft)',
//                                         cursor: 'pointer',
//                                         background: checked ? 'var(--do-accent-bg)' : 'var(--do-surface)'
//                                     }}
//                                 >
//                                     {checked
//                                         ? <CheckSquare size={16} color="var(--do-accent-deep)" />
//                                         : <Square size={16} color="var(--do-muted)" />}
//                                     <div style={{ flex: 1, minWidth: 0 }}>
//                                         <strong style={{ display: 'block', color: 'var(--do-ink)', fontSize: '0.84rem' }}>
//                                             {sub.title}
//                                         </strong>
//                                         <div style={{ fontSize: '0.74rem', color: 'var(--do-muted)', display: 'flex', gap: 8, alignItems: 'center', marginTop: 4 }}>
//                                             <span>{sub.moduleNumber || 'General'}</span>
//                                             {getTypeBadge(sub.type)}
//                                             <span>· {String(sub.status || '').replace(/_/g, ' ')}</span>
//                                         </div>
//                                     </div>
//                                 </div>
//                             );
//                         })}
//                     </div>
//                 </div>

//                 <div className="do-modal__foot">
//                     <button type="button" onClick={onClose} className="do-btn do-btn--outline">Cancel</button>
//                     <button
//                         type="button"
//                         onClick={handleExport}
//                         disabled={selectedIds.size === 0 || exporting}
//                         className="do-btn do-btn--accent"
//                     >
//                         {exporting ? <Loader2 size={14} className="spin" /> : <Download size={13} />}
//                         Export {selectedIds.size > 0 && `(${selectedIds.size})`}
//                     </button>
//                 </div>
//             </div>
//         </div>,
//         document.body
//     );
// };

// // =============================================================================
// // Main Learner Portfolio View Component
// // =============================================================================

// export const ViewPortfolio: React.FC = () => {
//     const { id: routeId } = useParams();
//     const navigate = useNavigate();
//     const location = useLocation();
//     const [searchParams, setSearchParams] = useSearchParams();
//     const toast = useToast();
//     const { dockRef } = useStickyDockOffset();

//     // Resolve target cohort ID from query parameters or route navigation state
//     const targetCohortId = searchParams.get('cohortId') || (location.state as any)?.cohortId || undefined;

//     // Global store bindings
//     const {
//         user, learners, learnersLoading, programmes, cohorts,
//         fetchLearners, fetchProgrammes, fetchCohorts,
//         employers, fetchEmployers,
//         placements, fetchPlacements,
//         staff, fetchStaff
//     } = useStore() as any;

//     const [submissions, setSubmissions] = useState<LearnerSubmission[]>([]);
//     const [loadingSubmissions, setLoadingSubmissions] = useState(true);

//     // Post-assessment survey tracking state
//     const [assessmentSurveyMap, setAssessmentSurveyMap] = useState(new Map());
//     const [completedSurveyIds, setCompletedSurveyIds] = useState<Set<string>>(new Set());
//     const [showSurveyPlayerModal, setShowSurveyPlayerModal] = useState<{ surveyId: string; assessmentId: string; cohortId?: string; submissionId?: string } | null>(null);

//     // URL-synchronized tab state
//     const urlTab = searchParams.get('tab') as TabId | null;
//     const validTabs: TabId[] = ['overview', 'knowledge', 'practical', 'workplace', 'other', 'community', 'compliance'];
//     const activeTab: TabId = urlTab && validTabs.includes(urlTab) ? urlTab : 'overview';

//     const setActiveTab = (tab: TabId) => {
//         setSearchParams((prev) => {
//             prev.set('tab', tab);
//             prev.delete('expanded');
//             return prev;
//         }, { replace: true });
//     };

//     // Filtering, sorting, and pagination state
//     const [searchTerm, setSearchTerm] = useState('');
//     const [statusFilter, setStatusFilter] = useState<string>('all');
//     const [sortBy, setSortBy] = useState<'module' | 'date' | 'status' | 'title'>('module');
//     const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');

//     // Modals and print compilation state
//     const [showLogModal, setShowLogModal] = useState(false);
//     const [selectedLog, setSelectedLog] = useState<any>(null);

//     const [bulkPrintPayload, setBulkPrintPayload] = useState<{
//         moduleCode: string;
//         moduleTopics: any[];
//         logs: any[];
//         mentorName: string;
//         assessorName: string;
//         learnerSig: string;
//         mentorSig: string;
//         assessorSig: string;
//         employerDetails: any;
//     } | null>(null);
//     const [isCompilingPrint, setIsCompilingPrint] = useState<boolean>(false);

//     const [remediationTarget, setRemediationTarget] = useState<LearnerSubmission | null>(null);
//     const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
//     const [showExportModal, setShowExportModal] = useState(false);
//     const [showScheduleModal, setShowScheduleModal] = useState(false);
//     const [scheduleContext, setScheduleContext] = useState<LearnerSubmission | null>(null);
//     const [currentPage, setCurrentPage] = useState(1);
//     const itemsPerPage = 15;

//     // Community channel unread badge counter
//     const [globalUnreadCommunityCount, setGlobalUnreadCommunityCount] = useState(0);

//     // URL-persisted accordion expansion state for module-grouped tables
//     const urlExpanded = searchParams.get('expanded');
//     const expandedModules = useMemo(() => new Set(urlExpanded ? urlExpanded.split(',') : []), [urlExpanded]);

//     const toggleModuleAccordion = (moduleCode: string) => {
//         setSearchParams((prev) => {
//             const current = new Set(prev.get('expanded') ? prev.get('expanded')!.split(',') : []);

//             if (current.has(moduleCode)) {
//                 current.delete(moduleCode);
//             } else {
//                 current.add(moduleCode);
//             }

//             if (current.size > 0) {
//                 prev.set('expanded', Array.from(current).join(','));
//             } else {
//                 prev.delete('expanded');
//             }
//             return prev;
//         }, { replace: true });
//     };

//     const [directLearnerRecord, setDirectLearnerRecord] = useState<any>(null);
//     const [loadingDirectLearner, setLoadingDirectLearner] = useState<boolean>(false);

//     // -------------------------------------------------------------------------
//     // Hydrate Core Store Collections & Own Learner Profile (POPIA-Compliant)
//     // -------------------------------------------------------------------------
//     useEffect(() => {
//         const isLearnerRole = user?.role === 'learner';

//         if (!programmes || !programmes.length) fetchProgrammes();
//         if (!cohorts || !cohorts.length) fetchCohorts();
//         if (!staff || !staff.length) fetchStaff();
//         if (!employers || !employers.length) {
//             if (typeof fetchEmployers === 'function') fetchEmployers();
//         }

//         if (!isLearnerRole) {
//             if (!learners || !learners.length) fetchLearners();
//             if (!placements || !placements.length) {
//                 if (typeof fetchPlacements === 'function') fetchPlacements();
//             }
//             return;
//         }

//         // For learner role, query only the authenticated caller's own learner document
//         if (!user?.uid) return;
//         let cancelled = false;
//         setLoadingDirectLearner(true);

//         const fetchOwnLearnerDoc = async () => {
//             try {
//                 const qAuth = query(collection(db, 'learners'), where('authUid', '==', user.uid), limit(1));
//                 const snapAuth = await getDocs(qAuth);
//                 if (!snapAuth.empty) {
//                     if (!cancelled) setDirectLearnerRecord({ id: snapAuth.docs[0].id, ...snapAuth.docs[0].data() });
//                     return;
//                 }

//                 if (routeId) {
//                     const directSnap = await getDoc(doc(db, 'learners', routeId));
//                     if (directSnap.exists()) {
//                         if (!cancelled) setDirectLearnerRecord({ id: directSnap.id, ...directSnap.data() });
//                         return;
//                     }
//                 }

//                 if (user.email) {
//                     const qEmail = query(collection(db, 'learners'), where('email', '==', user.email), limit(1));
//                     const snapEmail = await getDocs(qEmail);
//                     if (!snapEmail.empty && !cancelled) {
//                         setDirectLearnerRecord({ id: snapEmail.docs[0].id, ...snapEmail.docs[0].data() });
//                     }
//                 }
//             } catch (err) {
//                 console.warn('Direct learner lookup notice:', err);
//             } finally {
//                 if (!cancelled) setLoadingDirectLearner(false);
//             }
//         };

//         fetchOwnLearnerDoc();
//         return () => { cancelled = true; };
//     }, [user?.uid, user?.role, user?.email, routeId]);

//     // -------------------------------------------------------------------------
//     // Resolve Active Enrollment, Cohort, Assigned Faculty, and Qualification
//     // -------------------------------------------------------------------------
//     const enrollment = useMemo(() => {
//         if (!routeId) return undefined;

//         if (user?.role === 'learner' && directLearnerRecord) {
//             return targetCohortId
//                 ? { ...directLearnerRecord, cohortId: targetCohortId, cohortName: undefined }
//                 : directLearnerRecord;
//         }

//         const records = (learners || []).filter((l: any) =>
//             l.enrollmentId === routeId || l.id === routeId || l.learnerId === routeId || l.idNumber === routeId
//         );

//         if (!records.length) return undefined;

//         const base = targetCohortId ? (records.find((l: any) => l.cohortId === targetCohortId) || records[0]) : records[0];

//         return targetCohortId ? {
//             ...base,
//             cohortId: targetCohortId,
//             cohortName: undefined
//         } : base;
//     }, [learners, routeId, targetCohortId, user?.role, directLearnerRecord]);

//     const activeCohort = useMemo(() => {
//         return cohorts.find((c: any) => c.id === (targetCohortId || enrollment?.cohortId));
//     }, [cohorts, targetCohortId, enrollment]);

//     const activeCohortName = activeCohort?.name || (enrollment as any)?.cohortName || "Dormant Profile (Unassigned)";
//     const effectiveStartDate = activeCohort?.startDate || enrollment?.trainingStartDate;
//     const effectiveEndDate = activeCohort?.endDate || (enrollment as any)?.trainingEndDate;

//     // Resolve assigned Facilitator, Assistant Facilitator, Assessor, and Moderator from activeCohort & staff store
//     const assignedTeam = useMemo(() => {
//         const resolveStaffName = (staffId?: string, fallbackName?: string) => {
//             if (staffId && Array.isArray(staff)) {
//                 const match = staff.find((s: any) => s.id === staffId || s.authUid === staffId);
//                 if (match?.fullName) return match.fullName;
//                 if (match?.firstName || match?.lastName) {
//                     return `${match.firstName || ''} ${match.lastName || ''}`.trim();
//                 }
//             }
//             return fallbackName || 'Unassigned';
//         };

//         const c = activeCohort as any;
//         return {
//             facilitator: resolveStaffName(c?.facilitatorId, c?.facilitatorName),
//             assistantFacilitator: resolveStaffName(
//                 c?.assistantFacilitatorId || c?.supportFacilitatorId,
//                 c?.assistantFacilitatorName || c?.supportFacilitatorName
//             ),
//             assessor: resolveStaffName(c?.assessorId, c?.assessorName),
//             moderator: resolveStaffName(c?.moderatorId, c?.moderatorName)
//         };
//     }, [activeCohort, staff]);

//     const matchingProgramme = useMemo(() => {
//         if (!programmes || !programmes.length || !enrollment) return null;
//         const activeCohortId = targetCohortId || enrollment.cohortId;
//         if (activeCohortId && cohorts.length) {
//             const linked = cohorts.find((c: any) => c.id === activeCohortId);
//             const templateId = (linked as any)?.programmeId || (linked as any)?.qualificationId;
//             const prog = programmes.find((p: any) => p.id === templateId);
//             if (prog) return prog;
//         }
//         return programmes.find((p: any) => String(p.saqaId || '') === String(enrollment.qualification?.saqaId || '')) || null;
//     }, [programmes, cohorts, enrollment, targetCohortId]);

//     // Fetch completed survey response IDs for this learner
//     useEffect(() => {
//         if (!enrollment) return;

//         const currentUid = auth.currentUser?.uid || user?.uid;
//         if (!currentUid) return;

//         const targetIds = Array.from(new Set([currentUid, enrollment.learnerId, enrollment.authUid].filter(Boolean)));

//         const fetchResponses = async () => {
//             try {
//                 let snap;
//                 if (user?.role === 'learner') {
//                     const q = query(collection(db, 'survey_responses'), where('learnerId', '==', currentUid));
//                     snap = await getDocs(q);
//                 } else {
//                     const q = query(collection(db, 'survey_responses'), where('learnerId', 'in', targetIds));
//                     snap = await getDocs(q);
//                 }

//                 const completedSet = new Set<string>();
//                 snap.docs.forEach(d => {
//                     const data = d.data();
//                     if (data.surveyId) completedSet.add(data.surveyId);
//                 });
//                 setCompletedSurveyIds(completedSet);
//             } catch (err: any) {
//                 console.warn("Survey responses lookup bypassed:", err.message);
//             }
//         };

//         fetchResponses();
//     }, [enrollment, user?.uid, user?.role]);

//     // Resolve active host employer placement details for workplace logbooks
//     const activeEmployerDetails = useMemo(() => {
//         if (!enrollment || !employers || !placements) return null;

//         const targetId = enrollment.learnerId || enrollment.id;

//         const activePlacement = placements
//             .filter((p: any) => p.learnerId === targetId && ['Active Placement', 'Pending Match', 'active'].includes(p.status))
//             .sort((a: any, b: any) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime())[0];

//         if (activePlacement?.employerId) {
//             const matchedEmployer = employers.find((e: any) => e.id === activePlacement.employerId);
//             if (matchedEmployer) {
//                 return {
//                     companyName: matchedEmployer.name,
//                     address: matchedEmployer.physicalAddress || 'Address missing in system',
//                     workTelephone: matchedEmployer.contactPhone || 'Phone unlisted',
//                     email: matchedEmployer.contactEmail || 'Email unlisted'
//                 };
//             }
//         }
//         return null;
//     }, [enrollment, employers, placements]);

//     // Real-time unread message counter scoped to accessible cohort channels
//     useEffect(() => {
//         const resolvedCohortId = targetCohortId || enrollment?.cohortId;
//         if (!resolvedCohortId || !user?.uid) return;

//         let unsubMessages: (() => void) | null = null;

//         const channelsQ = query(
//             collection(db, 'community_channels'),
//             where('cohortId', '==', resolvedCohortId)
//         );

//         const unsubChannels = onSnapshot(
//             channelsQ,
//             (channelSnap) => {
//                 const accessibleChannelIds = channelSnap.docs
//                     .filter((d) => {
//                         const data = d.data();
//                         if (user?.role && user.role !== 'learner') return true;
//                         if (data.isDirect === true) {
//                             return Array.isArray(data.members) && data.members.includes(user.uid);
//                         }
//                         return !data.isPrivate || (Array.isArray(data.members) && data.members.includes(user.uid));
//                     })
//                     .map((d) => d.id)
//                     .slice(0, 30);

//                 if (unsubMessages) {
//                     unsubMessages();
//                     unsubMessages = null;
//                 }

//                 if (accessibleChannelIds.length === 0) {
//                     setGlobalUnreadCommunityCount(0);
//                     return;
//                 }

//                 const messagesQ = query(
//                     collection(db, 'community_messages'),
//                     where('channelId', 'in', accessibleChannelIds),
//                     limit(200)
//                 );

//                 unsubMessages = onSnapshot(
//                     messagesQ,
//                     (snapshot) => {
//                         let totalUnread = 0;

//                         const getStoredTimestamp = (channelId: string) => {
//                             try {
//                                 const raw = localStorage.getItem(`mlab_last_read_${user?.uid}`);
//                                 if (raw) return JSON.parse(raw)[channelId] || 0;
//                             } catch { }
//                             return 0;
//                         };

//                         snapshot.docs.forEach((docSnap) => {
//                             const msg = docSnap.data();
//                             if (msg.senderId === user?.uid) return;

//                             const msgTime = msg.createdAt?.seconds ? msg.createdAt.seconds * 1000 : 0;
//                             const channelId = msg.channelId;
//                             if (!channelId) return;

//                             if (msgTime > getStoredTimestamp(channelId)) {
//                                 totalUnread++;
//                             }
//                         });

//                         setGlobalUnreadCommunityCount(totalUnread);
//                     },
//                     (err) => {
//                         console.warn('[ViewPortfolio] Community messages listener notice:', err.message);
//                     }
//                 );
//             },
//             (err) => {
//                 console.warn('[ViewPortfolio] Community channels listener notice:', err.message);
//             }
//         );

//         return () => {
//             unsubChannels();
//             if (unsubMessages) unsubMessages();
//         };
//     }, [enrollment?.cohortId, targetCohortId, user?.uid, user?.role]);

//     // -------------------------------------------------------------------------
//     // Cohort-Isolated Submission Hydration & Workplace Log Aggregation
//     // -------------------------------------------------------------------------
//     useEffect(() => {
//         let mounted = true;
//         if (!enrollment || !enrollment.idNumber) return;

//         const loadSubmissions = async () => {
//             setLoadingSubmissions(true);

//             try {
//                 const subRef = collection(db, 'learner_submissions');
//                 const targetHumanId = enrollment.learnerId || enrollment.id;
//                 const targetAuthUid = enrollment.authUid || targetHumanId;
//                 const activeCohortId = targetCohortId || enrollment.cohortId;

//                 let subs: LearnerSubmission[] = [];

//                 // 1. Fetch existing submissions scoped by authUid / learnerId and cohortId
//                 try {
//                     const mergedDocs = new Map();

//                     if (user?.role === 'learner') {
//                         const snap = await getDocs(query(subRef, where('authUid', '==', user.uid)));
//                         snap.docs.forEach(d => mergedDocs.set(d.id, d));
//                     } else {
//                         const [authSnap, idSnap] = await Promise.all([
//                             getDocs(query(subRef, where('authUid', '==', targetAuthUid))),
//                             getDocs(query(subRef, where('learnerId', '==', targetHumanId)))
//                         ]);
//                         authSnap.docs.forEach(d => mergedDocs.set(d.id, d));
//                         idSnap.docs.forEach(d => mergedDocs.set(d.id, d));
//                     }

//                     subs = Array.from(mergedDocs.values())
//                         .map(d => ({ id: d.id, ...d.data() } as LearnerSubmission))
//                         .filter(s => {
//                             if (!activeCohortId) return true;
//                             return s.cohortId === activeCohortId;
//                         });

//                     // Deduplicate submissions per cohort + assessment, retaining the most advanced status
//                     const deduplicatedMap = new Map<string, LearnerSubmission>();
//                     subs.forEach(sub => {
//                         const dedupKey = `${sub.cohortId || activeCohortId}_${sub.assessmentId}`;
//                         const existing = deduplicatedMap.get(dedupKey);
//                         if (!existing) {
//                             deduplicatedMap.set(dedupKey, sub);
//                         } else {
//                             const statusWeights: Record<string, number> = {
//                                 'not_started': 0,
//                                 'in_progress': 1,
//                                 'missed': 2,
//                                 'violation': 2,
//                                 'returned': 3,
//                                 'submitted': 4,
//                                 'facilitator_reviewed': 5,
//                                 'graded': 6,
//                                 'moderated': 7
//                             };
//                             const currWeight = statusWeights[sub.status] || 0;
//                             const existWeight = statusWeights[existing.status] || 0;
//                             if (currWeight > existWeight) {
//                                 deduplicatedMap.set(dedupKey, sub);
//                             }
//                         }
//                     });

//                     subs = Array.from(deduplicatedMap.values());
//                 } catch { }

//                 // 2. Match cohort assessments and hydrate missing/virtual not_started items
//                 const activeAssessments = new Map();
//                 const draftAssessmentIds = new Set();
//                 const newSurveyMap = new Map<string, string>();

//                 try {
//                     if (activeCohortId) {
//                         const assessmentsSnap = await getDocs(collection(db, 'assessments'));
//                         assessmentsSnap.forEach(docSnap => {
//                             const assData = docSnap.data();

//                             if (assData.surveyId) {
//                                 newSurveyMap.set(docSnap.id, assData.surveyId);
//                             }

//                             const belongsToCohort = (assData.cohortIds && Array.isArray(assData.cohortIds) && assData.cohortIds.includes(activeCohortId)) ||
//                                 (assData.cohortId === activeCohortId);

//                             if (belongsToCohort) {
//                                 if (assData.status === 'active' || assData.status === 'scheduled' || assData.status === 'upcoming') {
//                                     activeAssessments.set(docSnap.id, assData);
//                                 } else if (assData.status === 'draft') {
//                                     draftAssessmentIds.add(docSnap.id);
//                                 }
//                             }
//                         });
//                     }
//                 } catch { }

//                 setAssessmentSurveyMap(newSurveyMap);

//                 subs = subs.map(sub => {
//                     const matchingAss = activeAssessments.get(sub.assessmentId);
//                     if (matchingAss) {
//                         return {
//                             ...sub,
//                             isScheduled: matchingAss.isScheduled || matchingAss.status === 'scheduled',
//                             scheduledDate: matchingAss.scheduledDate || null,
//                             timeLimit: matchingAss.moduleInfo?.timeLimit || sub.timeLimit || 0,
//                             surveyId: matchingAss.surveyId || sub.surveyId,
//                             isBootcamp: matchingAss.isBootcamp || sub.isBootcamp || false,
//                             framework: matchingAss.framework || sub.framework || (matchingAss.isBootcamp ? 'secam' : 'qcto')
//                         };
//                     }
//                     return sub;
//                 });

//                 try {
//                     if (activeCohortId && activeAssessments.size > 0 && user?.role !== 'learner') {
//                         const batch = writeBatch(db);
//                         let batchCount = 0;

//                         subs = subs.filter(sub => {
//                             if (draftAssessmentIds.has(sub.assessmentId) && sub.status === 'not_started') {
//                                 batch.delete(doc(db, 'learner_submissions', sub.id));
//                                 batchCount++;
//                                 return false;
//                             }
//                             return true;
//                         });

//                         const existingAssIds = new Set(subs.map(s => s.assessmentId));

//                         for (const [astId, assData] of activeAssessments.entries()) {
//                             if (!existingAssIds.has(astId)) {
//                                 const sid = `${activeCohortId}_${targetHumanId}_${astId}`;
//                                 const newSub = {
//                                     learnerId: targetHumanId,
//                                     enrollmentId: enrollment.enrollmentId || enrollment.id,
//                                     authUid: targetAuthUid,
//                                     qualificationName: enrollment.qualification?.name || matchingProgramme?.name || "",
//                                     assessmentId: astId,
//                                     cohortId: activeCohortId,
//                                     title: assData.title,
//                                     type: assData.type || 'formative',
//                                     moduleType: assData.moduleType || 'knowledge',
//                                     status: assData.status === 'upcoming' ? 'upcoming' : 'not_started',
//                                     assignedAt: new Date().toISOString(),
//                                     marks: 0,
//                                     totalMarks: assData.totalMarks || 0,
//                                     moduleNumber: assData.moduleInfo?.moduleNumber || "",
//                                     timeLimit: assData.moduleInfo?.timeLimit || 0,
//                                     isScheduled: assData.isScheduled || assData.status === 'scheduled' || false,
//                                     scheduledDate: assData.scheduledDate || null,
//                                     surveyId: assData.surveyId || null,
//                                     isBootcamp: assData.isBootcamp || false,
//                                     framework: assData.framework || (assData.isBootcamp ? 'secam' : 'qcto'),
//                                     createdAt: new Date().toISOString(),
//                                     createdBy: "System_AutoHydration"
//                                 };

//                                 batch.set(doc(db, "learner_submissions", sid), newSub);
//                                 subs.push({ id: sid, ...newSub } as LearnerSubmission);
//                                 batchCount++;
//                             }
//                         }

//                         if (batchCount > 0) {
//                             await batch.commit();
//                         }
//                     } else if (activeCohortId && activeAssessments.size > 0 && user?.role === 'learner') {
//                         // Learner role: surface virtual not_started entries in memory without mutating Firestore
//                         subs = subs.filter(sub => !(draftAssessmentIds.has(sub.assessmentId) && sub.status === 'not_started'));
//                         const existingAssIds = new Set(subs.map(s => s.assessmentId));

//                         for (const [astId, assData] of activeAssessments.entries()) {
//                             if (!existingAssIds.has(astId)) {
//                                 const sid = `${activeCohortId}_${targetHumanId}_${astId}`;
//                                 subs.push({
//                                     id: sid,
//                                     learnerId: targetHumanId,
//                                     enrollmentId: enrollment.enrollmentId || enrollment.id,
//                                     authUid: targetAuthUid,
//                                     qualificationName: enrollment.qualification?.name || matchingProgramme?.name || "",
//                                     assessmentId: astId,
//                                     cohortId: activeCohortId,
//                                     title: assData.title,
//                                     type: assData.type || 'formative',
//                                     moduleType: assData.moduleType || 'knowledge',
//                                     status: assData.status === 'upcoming' ? 'upcoming' : 'not_started',
//                                     assignedAt: new Date().toISOString(),
//                                     marks: 0,
//                                     totalMarks: assData.totalMarks || 0,
//                                     moduleNumber: assData.moduleInfo?.moduleNumber || "",
//                                     timeLimit: assData.moduleInfo?.timeLimit || 0,
//                                     isScheduled: assData.isScheduled || assData.status === 'scheduled' || false,
//                                     scheduledDate: assData.scheduledDate || null,
//                                     surveyId: assData.surveyId || null,
//                                     isBootcamp: assData.isBootcamp || false,
//                                     framework: assData.framework || (assData.isBootcamp ? 'secam' : 'qcto')
//                                 } as LearnerSubmission);
//                             }
//                         }
//                     }
//                 } catch { }

//                 // 3. Merge workplace_logs entries into the unified portfolio feed
//                 try {
//                     const logTargetId = enrollment.idNumber || targetHumanId;
//                     const logsRef = collection(db, 'workplace_logs');
//                     const logsQuery = query(logsRef, where('learnerId', '==', logTargetId));
//                     const logsSnap = await getDocs(logsQuery);

//                     if (!logsSnap.empty) {
//                         let mappedLogs: LearnerSubmission[] = logsSnap.docs.map(docSnap => {
//                             const data = docSnap.data();

//                             let mappedStatus: LearnerSubmission['status'] = 'submitted';
//                             if (data.status === 'Approved') mappedStatus = 'facilitator_reviewed';
//                             if (data.status === 'Rejected') mappedStatus = 'returned';
//                             if (data.status === 'Draft') mappedStatus = 'in_progress';

//                             return {
//                                 id: docSnap.id,
//                                 assessmentId: data.workActivityCode || `log-${docSnap.id}`,
//                                 learnerId: data.learnerId || targetHumanId,
//                                 enrollmentId: enrollment.enrollmentId || enrollment.id,
//                                 authUid: targetAuthUid,
//                                 cohortId: data.cohortId,
//                                 title: data.topicTitle || data.workActivityLabel || 'Workplace Log Entry',
//                                 type: 'Logbook',
//                                 status: mappedStatus,
//                                 assignedAt: data.createdAt || new Date().toISOString(),
//                                 marks: data.totalHours || 0,
//                                 totalMarks: 8,
//                                 moduleNumber: data.workActivityCode || 'Workplace',
//                                 moduleType: 'workplace',
//                                 isScheduled: false,
//                                 facilitatorName: data.mentorId ? 'Mentor Assigned' : 'Unassigned',
//                                 rawLogData: { id: docSnap.id, ...data }
//                             } as LearnerSubmission & { rawLogData?: any };
//                         });

//                         if (activeCohortId) {
//                             mappedLogs = mappedLogs.filter(log => log.cohortId === activeCohortId);
//                         }

//                         subs = [...subs, ...mappedLogs];
//                     }
//                 } catch { }

//                 if (mounted) {
//                     setSubmissions(subs.sort((a, b) => new Date(b.assignedAt).getTime() - new Date(a.assignedAt).getTime()));
//                     setLoadingSubmissions(false);
//                 }
//             } catch {
//                 if (mounted) setLoadingSubmissions(false);
//             }
//         };

//         loadSubmissions();

//         return () => { mounted = false; };
//     }, [enrollment, matchingProgramme, targetCohortId, user?.uid, user?.role]);

//     useEffect(() => {
//         setCurrentPage(1);
//     }, [activeTab, searchTerm, statusFilter]);

//     // -------------------------------------------------------------------------
//     // Pipeline Progress & Competency Distribution Metrics
//     // -------------------------------------------------------------------------
//     const pipelineStats = useMemo(() => {
//         const total = submissions.length;
//         if (total === 0) return { total: 0, submitted: 0, facReviewed: 0, graded: 0, moderated: 0 };
//         return {
//             total,
//             submitted: submissions.filter(s => !['not_started', 'in_progress', 'missed', 'violation'].includes(s.status)).length,
//             facReviewed: submissions.filter(s => ['facilitator_reviewed', 'graded', 'moderated', 'appealed', 'returned'].includes(s.status)).length,
//             graded: submissions.filter(s => ['graded', 'moderated', 'appealed'].includes(s.status)).length,
//             moderated: submissions.filter(s => s.status === 'moderated').length,
//         };
//     }, [submissions]);

//     const competencySummary = useMemo(() => {
//         let competent = 0;
//         let highlyCompetent = 0;
//         let developing = 0;
//         let nyc = 0;
//         let pendingAss = 0;
//         let activeRemediation = 0;

//         submissions.forEach(sub => {
//             const comp = String(sub.competency || '').toUpperCase();
//             const isFinal = ['graded', 'moderated', 'appealed'].includes(sub.status);

//             const pct = sub.totalMarks > 0 ? ((sub.marks || 0) / sub.totalMarks) * 100 : 0;
//             const isFormativeAutoPass = String(sub.type || '').toLowerCase().includes('formative') && pct >= 80;
//             const isFormativeAutoFail = String(sub.type || '').toLowerCase().includes('formative') && pct < 80 && !['C', 'HC', '3', '4'].includes(comp);

//             if (isFinal) {
//                 if (comp === 'HC' || comp === '4') highlyCompetent++;
//                 else if (comp === 'C' || comp === '3' || isFormativeAutoPass) competent++;
//                 else if (comp === 'DEV' || comp === '2') developing++;
//                 else if (comp === 'NYC' || comp === '1' || isFormativeAutoFail) nyc++;
//                 else competent++;
//             } else if (['submitted', 'facilitator_reviewed', 'awaiting_learner_signoff'].includes(sub.status)) {
//                 pendingAss++;
//             }

//             if ((sub.attemptNumber || 1) > 1 || sub.latestCoachingLog || sub.status === 'returned') {
//                 activeRemediation++;
//             }
//         });

//         const totalCompetent = competent + highlyCompetent;
//         const totalReassessmentDue = developing + nyc;

//         return { competent, highlyCompetent, developing, nyc, totalCompetent, totalReassessmentDue, pendingAss, activeRemediation };
//     }, [submissions]);

//     // -------------------------------------------------------------------------
//     // Filtered, Sorted, and Paginated Submissions
//     // -------------------------------------------------------------------------
//     const filteredSubmissions = useMemo(() => {
//         let filtered = submissions.filter(sub => {
//             if (activeTab === 'overview') return true;
//             const isPracticeActivity = INFORMAL_TYPES.includes(String(sub.type || '').toLowerCase());
//             if (activeTab === 'other') return isPracticeActivity;
//             return (sub.moduleType || 'knowledge') === activeTab && !isPracticeActivity;
//         });

//         if (searchTerm) {
//             const term = searchTerm.toLowerCase();
//             filtered = filtered.filter(sub =>
//                 String(sub.title || '').toLowerCase().includes(term) ||
//                 String(sub.moduleNumber || '').toLowerCase().includes(term) ||
//                 String(sub.type || '').toLowerCase().includes(term) ||
//                 String(sub.facilitatorName || '').toLowerCase().includes(term)
//             );
//         }

//         if (statusFilter !== 'all') {
//             filtered = filtered.filter(sub => {
//                 const comp = String(sub.competency || '').toUpperCase();
//                 const pct = sub.totalMarks > 0 ? ((sub.marks || 0) / sub.totalMarks) * 100 : 0;
//                 const isFormativeAutoPass = String(sub.type || '').toLowerCase().includes('formative') && pct >= 80;
//                 const isFormativeAutoFail = String(sub.type || '').toLowerCase().includes('formative') && pct < 80 && !['C', 'HC', '3', '4'].includes(comp);

//                 if (statusFilter === 'competent') return ['graded', 'moderated', 'appealed'].includes(sub.status) && (['C', 'HC', '3', '4'].includes(comp) || isFormativeAutoPass);
//                 if (statusFilter === 'reassessment_due') return (['graded', 'moderated', 'appealed'].includes(sub.status) && (['NYC', 'DEV', '1', '2'].includes(comp) || isFormativeAutoFail)) || sub.status === 'returned';
//                 if (statusFilter === 'nyc') return ['graded', 'moderated', 'appealed'].includes(sub.status) && (['NYC', '1'].includes(comp) || isFormativeAutoFail);
//                 if (statusFilter === 'pending') return ['submitted', 'facilitator_reviewed', 'graded'].includes(sub.status);
//                 if (statusFilter === 'active') return ['in_progress', 'not_started'].includes(sub.status);
//                 if (statusFilter === 'missed') return sub.status === 'missed';
//                 if (statusFilter === 'violation') return sub.status === 'violation';
//                 return sub.status === statusFilter;
//             });
//         }

//         filtered.sort((a, b) => {
//             let comparison = 0;
//             switch (sortBy) {
//                 case 'module':
//                     comparison = String(a.moduleNumber || 'ZZZ').localeCompare(String(b.moduleNumber || 'ZZZ'));
//                     break;
//                 case 'date':
//                     comparison = new Date(b.assignedAt).getTime() - new Date(a.assignedAt).getTime();
//                     break;
//                 case 'title':
//                     comparison = String(a.title || '').localeCompare(String(b.title || ''));
//                     break;
//                 case 'status': {
//                     const statusOrder = ['not_started', 'in_progress', 'submitted', 'facilitator_reviewed', 'graded', 'moderated', 'appealed', 'missed', 'violation'];
//                     comparison = statusOrder.indexOf(a.status) - statusOrder.indexOf(b.status);
//                     break;
//                 }
//             }
//             return sortOrder === 'asc' ? comparison * -1 : comparison;
//         });

//         return filtered;
//     }, [submissions, activeTab, searchTerm, statusFilter, sortBy, sortOrder]);

//     const totalPages = useMemo(() => Math.ceil(filteredSubmissions.length / itemsPerPage), [filteredSubmissions.length]);

//     const paginatedSubmissions = useMemo(() => {
//         return filteredSubmissions.slice(
//             (currentPage - 1) * itemsPerPage,
//             currentPage * itemsPerPage
//         );
//     }, [filteredSubmissions, currentPage]);

//     // Enforce Moderator Focus-Only lock (must stay above all early return statements)
//     const isModeratorRestricted = useMemo(() => {
//         if (!enrollment || user?.role !== 'moderator' || (user as any)?.isSuperAdmin) return false;
//         const sampleIds: string[] = Array.isArray((activeCohort as any)?.moderatedSampleLearnerIds)
//             ? (activeCohort as any).moderatedSampleLearnerIds
//             : [];
//         if (sampleIds.length === 0) return false;

//         const candidateIds = [
//             enrollment.id,
//             enrollment.learnerId,
//             enrollment.enrollmentId,
//             enrollment.authUid,
//             routeId,
//         ]
//             .filter(Boolean)
//             .map(String);

//         return !candidateIds.some(cid => sampleIds.includes(cid));
//     }, [user, activeCohort, enrollment, routeId]);

//     // -------------------------------------------------------------------------
//     // Remediation Unlock & Bulk Workplace Logbook Print Handlers
//     // -------------------------------------------------------------------------
//     const executeRemediation = async (date: string, notes: string) => {
//         if (!remediationTarget) return;
//         const s = remediationTarget;
//         setRemediationTarget(null);
//         try {
//             const timestampIso = new Date().toISOString();

//             // 1. Archive current attempt into submission history sub-collection
//             const historySnapshot = JSON.parse(JSON.stringify({
//                 ...s,
//                 archivedAt: timestampIso,
//                 snapshotReason: 'Remediation requested after NYC outcome',
//                 coachingLog: {
//                     date: date,
//                     notes: notes.trim(),
//                     facilitatorId: user?.uid || 'system',
//                     facilitatorName: user?.fullName || 'Facilitator',
//                     acknowledged: true,
//                     acknowledgedAt: timestampIso
//                 }
//             }));

//             const historyRef = doc(collection(db, 'learner_submissions', s.id, 'history'));
//             await setDoc(historyRef, historySnapshot);

//             // 2. Reset submission state and increment attempt number
//             await updateDoc(doc(db, 'learner_submissions', s.id), {
//                 status: 'not_started',
//                 startedAt: deleteField(),
//                 competency: deleteField(),
//                 grading: deleteField(),
//                 moderation: deleteField(),
//                 submittedAt: deleteField(),
//                 learnerDeclaration: deleteField(),
//                 coachingRequested: deleteField(),
//                 coachingRequestedAt: deleteField(),
//                 isTerminated: deleteField(),
//                 terminatedAt: deleteField(),
//                 terminationReason: deleteField(),
//                 invigilationBreached: deleteField(),
//                 isMissed: deleteField(),
//                 missedAt: deleteField(),
//                 timeExpired: deleteField(),
//                 hasOverride: true,
//                 overrideUnlock: true,
//                 attemptNumber: (s.attemptNumber || 1) + 1,
//                 remediationDate: date,
//                 remediationNotes: notes,
//                 remediatedBy: user?.uid,
//                 remediatedAt: timestampIso,
//                 latestCoachingLog: {
//                     date: date,
//                     notes: notes.trim(),
//                     facilitatorId: user?.uid || 'system',
//                     facilitatorName: user?.fullName || 'Facilitator',
//                     acknowledged: false
//                 }
//             });

//             // 3. Synchronize linked open coaching session to completed
//             try {
//                 const targetLearnerId = s.learnerId || s.authUid;
//                 if (targetLearnerId && s.assessmentId) {
//                     const sessionQ = query(
//                         collection(db, 'coaching_sessions'),
//                         where('learnerId', '==', targetLearnerId),
//                         where('assessmentId', '==', s.assessmentId)
//                     );
//                     let sessionSnap = await getDocs(sessionQ);

//                     if (sessionSnap.empty && s.authUid) {
//                         const sessionQAuth = query(
//                             collection(db, 'coaching_sessions'),
//                             where('learnerId', '==', s.authUid),
//                             where('assessmentId', '==', s.assessmentId)
//                         );
//                         sessionSnap = await getDocs(sessionQAuth);
//                     }

//                     for (const sessionDoc of sessionSnap.docs) {
//                         const sessionData = sessionDoc.data();
//                         if (sessionData.status !== 'completed' && sessionData.status !== 'cancelled') {
//                             await updateDoc(doc(db, 'coaching_sessions', sessionDoc.id), {
//                                 notes: notes.trim(),
//                                 status: 'completed',
//                                 completedAt: timestampIso
//                             });
//                         }
//                     }
//                 }
//             } catch (syncErr) {
//                 console.warn("Coaching session sync handled error:", syncErr);
//             }

//             // 4. Reflect unlocked status in local state
//             setSubmissions(p => p.map(x => x.id === s.id ? {
//                 ...x,
//                 status: 'not_started',
//                 competency: undefined,
//                 coachingRequested: undefined,
//                 coachingRequestedAt: undefined,
//                 attemptNumber: (x.attemptNumber || 1) + 1,
//                 latestCoachingLog: {
//                     date: date,
//                     notes: notes.trim(),
//                     facilitatorId: user?.uid || 'system',
//                     facilitatorName: user?.fullName || 'Facilitator',
//                     acknowledged: false
//                 }
//             } : x));

//             toast.success("Workbook unlocked for next attempt!");
//         } catch (err: any) {
//             console.error("Remediation execution failed:", err);
//             toast.error("Failed to unlock workbook: " + (err.message || "Unknown error"));
//         }
//     };

//     const handleTriggerCompiledModulePrint = async (moduleCode: string, logsList: any[]) => {
//         try {
//             setIsCompilingPrint(true);

//             const chronologicalLogs = [...logsList].sort((a, b) =>
//                 new Date(a.dateString || 0).getTime() - new Date(b.dateString || 0).getTime()
//             );
//             const lastApprovedLog = [...chronologicalLogs].reverse().find(l => l.status === 'Approved');
//             const targetLog = lastApprovedLog || chronologicalLogs[chronologicalLogs.length - 1] || {};

//             const linkedBlueprintModule = (matchingProgramme?.workExperienceModules || []).find(
//                 (m: any) => (m.code === moduleCode || m.name === moduleCode)
//             );
//             const verifiedModuleTopics = linkedBlueprintModule?.topics || [];

//             // Resolve learner signature
//             let resolvedLearnerSig = targetLog.learnerSignatureUrl || targetLog.signatureUrl || targetLog.learnerSignature || targetLog.signature || '';
//             const targetLearnerId = targetLog.learnerId || enrollment?.idNumber;

//             if (!resolvedLearnerSig && targetLearnerId) {
//                 try {
//                     const learnerQuery = query(collection(db, 'users'), where('idNumber', '==', String(targetLearnerId).trim()), limit(1));
//                     const querySnapshot = await getDocs(learnerQuery);
//                     if (!querySnapshot.empty) {
//                         resolvedLearnerSig = querySnapshot.docs[0].data().signatureUrl || '';
//                     }
//                 } catch { }
//             }

//             // Resolve mentor signature and host employer
//             let resolvedMentorSig = targetLog.mentorSignatureUrl || '';
//             let resolvedMentorName = targetLog.mentorName || 'Assigned Workplace Mentor';
//             let resolvedEmployerId = targetLog.employerId || null;

//             if (!resolvedMentorSig && (targetLog.mentorEmail || targetLog.processedBy)) {
//                 const targetEmail = String(targetLog.mentorEmail || targetLog.processedBy || '').toLowerCase().trim();
//                 if (targetEmail) {
//                     try {
//                         const sigDoc = await getDoc(doc(db, 'mentor_signatures', targetEmail));
//                         if (sigDoc.exists()) resolvedMentorSig = sigDoc.data().signatureUrl || '';
//                     } catch { }
//                 }
//             }

//             if (targetLog.mentorId) {
//                 try {
//                     const profile = await getDoc(doc(db, 'users', targetLog.mentorId));
//                     if (profile.exists()) {
//                         const data = profile.data();
//                         resolvedMentorName = data.fullName || `${data.firstName || ''} ${data.lastName || ''}`.trim();
//                         if (!resolvedMentorSig) {
//                             resolvedMentorSig = data.signatureUrl || data.existingSignatureUrl || '';
//                         }
//                         if (data.employerId) {
//                             resolvedEmployerId = data.employerId;
//                         }
//                     }
//                 } catch { }
//             }

//             // Resolve assessor signature
//             let resolvedAssessorSig = targetLog.assessorSignatureUrl || '';
//             let resolvedAssessorName = targetLog.assessorName || 'Unassigned Assessor';
//             const targetAssessorId = targetLog.assessorId || targetLog.reviewerId;

//             if (targetAssessorId && !resolvedAssessorSig) {
//                 try {
//                     const profile = await getDoc(doc(db, 'users', targetAssessorId));
//                     if (profile.exists()) {
//                         const data = profile.data();
//                         resolvedAssessorName = data.fullName || `${data.firstName || ''} ${data.lastName || ''}`.trim();
//                         resolvedAssessorSig = data.signatureUrl || '';
//                     }
//                 } catch { }
//             }

//             let finalEmployerDetails = activeEmployerDetails;

//             if (resolvedEmployerId) {
//                 let matchedEmployer = employers?.find((e: any) => e.id === resolvedEmployerId);

//                 if (!matchedEmployer) {
//                     try {
//                         const empDoc = await getDoc(doc(db, 'employers', resolvedEmployerId));
//                         if (empDoc.exists()) {
//                             matchedEmployer = { id: empDoc.id, ...empDoc.data() };
//                         }
//                     } catch { }
//                 }

//                 if (matchedEmployer) {
//                     finalEmployerDetails = {
//                         companyName: matchedEmployer.name || 'Registered Host Employer',
//                         address: matchedEmployer.physicalAddress || 'Address missing in system',
//                         workTelephone: matchedEmployer.contactPhone || 'Phone unlisted',
//                         email: matchedEmployer.contactEmail || 'Email unlisted'
//                     };
//                 }
//             }

//             setBulkPrintPayload({
//                 moduleCode,
//                 moduleTopics: verifiedModuleTopics,
//                 logs: logsList,
//                 mentorName: resolvedMentorName,
//                 assessorName: resolvedAssessorName,
//                 learnerSig: resolvedLearnerSig,
//                 mentorSig: resolvedMentorSig,
//                 assessorSig: resolvedAssessorSig,
//                 employerDetails: finalEmployerDetails
//             });

//             setTimeout(() => {
//                 window.print();
//                 setBulkPrintPayload(null);
//                 setIsCompilingPrint(false);
//             }, 1200);
//         } catch {
//             setIsCompilingPrint(false);
//         }
//     };

//     // -------------------------------------------------------------------------
//     // Status Badge, Curriculum Map, Document Row, and Table Renderers
//     // -------------------------------------------------------------------------
//     const getStatusBadge = (sub: LearnerSubmission) => {
//         if (sub.status === 'appealed' || sub.appeal?.status === 'pending') {
//             return <span className="do-status do-t-warn"><AlertTriangle size={11} /> Appeal Pending</span>;
//         }

//         const role = user?.role || 'learner';
//         const isWorkplace = sub.moduleType === 'workplace';
//         const comp = String(sub.competency || '').toUpperCase();
//         const isAttemptedAgain = (sub.attemptNumber || 1) > 1;

//         const pct = sub.totalMarks > 0 ? ((sub.marks || 0) / sub.totalMarks) * 100 : 0;
//         const isFormativeAutoPass = String(sub.type || '').toLowerCase().includes('formative') && pct >= 80;
//         const isFormativeAutoFail = String(sub.type || '').toLowerCase().includes('formative') && pct < 80 && !['C', 'HC', '3', '4'].includes(comp);

//         switch (sub.status) {
//             case 'moderated':
//             case 'graded':
//                 if (comp === 'HC' || comp === '4') {
//                     return <span className="do-status do-t-ok"><Sparkles size={11} /> L4: Highly Competent</span>;
//                 }
//                 if (comp === 'C' || comp === '3' || isFormativeAutoPass || (!sub.competency && sub.status === 'moderated')) {
//                     return <span className="do-status do-t-ok"><Award size={11} /> Competent (C)</span>;
//                 }
//                 if (comp === 'DEV' || comp === '2') {
//                     return <span className="do-status do-t-warn"><RefreshCw size={11} /> L2: Developing (Re-assessment)</span>;
//                 }
//                 if (comp === 'NYC' || comp === '1' || isFormativeAutoFail) {
//                     return <span className="do-status do-t-crit"><AlertCircle size={11} /> NYC (Re-assessment Due)</span>;
//                 }
//                 return <span className="do-status do-t-ok"><Award size={11} /> Competent (C)</span>;

//             case 'facilitator_reviewed':
//                 if (role === 'assessor') return <span className="do-status do-t-crit"><Award size={11} /> Ready for Grading</span>;
//                 if (role === 'admin' || role === 'moderator') return <span className="do-status do-t-crit"><Clock size={11} /> Awaiting Grading</span>;
//                 return <span className="do-status do-t-violet"><Eye size={11} /> {isWorkplace ? 'Verified' : 'Pre-Marked'}</span>;

//             case 'awaiting_learner_signoff':
//                 if (role === 'learner') return <span className="do-status do-t-warn"><Edit3 size={11} /> Action Required</span>;
//                 return <span className="do-status do-t-neutral"><Clock size={11} /> Awaiting Sign-off</span>;

//             case 'returned':
//                 if (role === 'learner') return <span className="do-status do-t-crit"><AlertCircle size={11} /> Revision Required</span>;
//                 return <span className="do-status do-t-neutral"><RotateCcw size={11} /> Returned for Revision</span>;

//             case 'submitted':
//                 if (role === 'facilitator') return <span className="do-status do-t-info"><Eye size={11} /> Awaiting Pre-Marking</span>;
//                 if (role === 'mentor') return <span className="do-status do-t-info"><ShieldCheck size={11} /> Awaiting Verification</span>;
//                 if (role === 'admin' || role === 'assessor') return <span className="do-status do-t-info"><Clock size={11} /> Awaiting Facilitator</span>;
//                 return <span className="do-status do-t-ok"><CheckCircle size={11} /> Submitted</span>;

//             case 'in_progress':
//                 return (
//                     <span className={`do-status ${isAttemptedAgain ? 'do-t-warn' : 'do-t-info'}`}>
//                         <Edit3 size={11} /> {isAttemptedAgain ? `Re-assessment Active (Att. #${sub.attemptNumber})` : 'In Progress'}
//                     </span>
//                 );

//             case 'not_started':
//                 if (isAttemptedAgain) {
//                     return <span className="do-status do-t-warn"><RefreshCw size={11} /> Re-assessment Unlocked (Att. #{sub.attemptNumber})</span>;
//                 }
//                 return <span className="do-status do-t-neutral"><BookOpen size={11} /> Not Started</span>;

//             case 'missed':
//                 return <span className="do-status do-t-crit"><AlertTriangle size={11} /> Missed</span>;

//             case 'violation':
//                 return <span className="do-status do-t-crit"><ShieldAlert size={11} /> Violation</span>;

//             default:
//                 if (sub.status === 'upcoming') {
//                     return <span className="do-status do-t-warn"><Lock size={11} /> Coming Soon</span>;
//                 }
//                 return <span className="do-status do-t-neutral"><BookOpen size={11} /> Not Started</span>;
//         }
//     };

//     const renderPipelineBar = (label: string, value: number, total: number, color: string) => {
//         const pct = total > 0 ? Math.round((value / total) * 100) : 0;
//         return (
//             <div key={label} style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
//                 <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.78rem' }}>
//                     <span style={{ fontWeight: 700, color: 'var(--do-ink)' }}>{label}</span>
//                     <span style={{ fontWeight: 700, color: 'var(--do-muted)' }}>{value}/{total} ({pct}%)</span>
//                 </div>
//                 <div className="do-bar">
//                     <span style={{ width: `${pct}%`, background: color }} />
//                 </div>
//             </div>
//         );
//     };

//     const renderCurriculumGroup = (modules: any[] | undefined, typeLabel: string) => {
//         if (!modules || modules.length === 0) {
//             return <p style={{ fontSize: '0.8rem', color: 'var(--do-muted)', fontStyle: 'italic', margin: 0 }}>No {typeLabel} modules defined.</p>;
//         }
//         return (
//             <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
//                 {modules.map((mod, idx) => {
//                     const moduleSubs = submissions.filter(s => s.moduleNumber === mod.code || s.moduleNumber === mod.name);

//                     let stateKey: 'done' | 'active' | 'pending' = 'pending';
//                     if (moduleSubs.length > 0) {
//                         const allDone = moduleSubs.every(s => ['graded', 'moderated', 'appealed'].includes(s.status));
//                         stateKey = allDone ? 'done' : 'active';
//                     }

//                     const borderColor = stateKey === 'done' ? 'var(--do-accent-deep)' : stateKey === 'active' ? 'var(--do-ink)' : 'var(--do-line)';

//                     return (
//                         <div
//                             key={idx}
//                             style={{
//                                 border: '1px solid var(--do-line)',
//                                 borderLeft: `3px solid ${borderColor}`,
//                                 background: 'var(--do-surface)',
//                                 padding: '10px 12px',
//                                 display: 'flex',
//                                 flexDirection: 'column',
//                                 gap: 8
//                             }}
//                         >
//                             <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
//                                 <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
//                                     {stateKey === 'done'
//                                         ? <CheckCircle size={15} color="var(--do-accent-deep)" />
//                                         : stateKey === 'active'
//                                             ? <Clock size={15} color="var(--do-ink)" />
//                                             : <AlertCircle size={15} color="var(--do-muted)" />}
//                                     <div>
//                                         <span style={{ fontFamily: 'monospace', fontSize: '0.72rem', fontWeight: 700, color: 'var(--do-accent-deep)', display: 'block' }}>
//                                             {mod.code || `M${idx + 1}`}
//                                         </span>
//                                         <strong style={{ fontSize: '0.82rem', color: 'var(--do-ink)' }}>{mod.name}</strong>
//                                     </div>
//                                 </div>

//                                 {moduleSubs.length === 0 && (
//                                     <span className="do-chip">Not Assigned</span>
//                                 )}
//                             </div>

//                             {moduleSubs.length > 0 && (
//                                 <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, paddingLeft: 25 }}>
//                                     {moduleSubs.map(sub => (
//                                         <div key={sub.id} style={{ display: 'flex', alignItems: 'center', gap: 6, background: 'var(--do-canvas)', padding: '4px 8px', border: '1px solid var(--do-line)' }}>
//                                             {getTypeBadge(sub.type)}
//                                             {getStatusBadge(sub)}
//                                         </div>
//                                     ))}
//                                 </div>
//                             )}
//                         </div>
//                     );
//                 })}
//             </div>
//         );
//     };

//     const renderDocRow = (title: string, docType: string, url?: string) => (
//         <div
//             key={docType}
//             className="do-panel"
//             style={{
//                 borderTop: `3px solid ${url ? 'var(--do-accent-deep)' : '#dc2626'}`,
//                 display: 'flex',
//                 flexDirection: 'column',
//                 justifyContent: 'space-between'
//             }}
//         >
//             <div className="do-panel__body" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
//                 <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
//                     <div className="do-card__icon" style={{ color: url ? 'var(--do-accent-deep)' : '#dc2626' }}>
//                         <FileText size={18} />
//                     </div>
//                     <div>
//                         <strong style={{ display: 'block', fontSize: '0.86rem', color: 'var(--do-ink)' }}>{title}</strong>
//                         <span className={`do-status ${url ? 'do-t-ok' : 'do-t-crit'}`} style={{ marginTop: 4 }}>
//                             {url ? 'Verified & On File' : 'Document Missing'}
//                         </span>
//                     </div>
//                 </div>

//                 {url ? (
//                     <a
//                         href={url}
//                         target="_blank"
//                         rel="noreferrer"
//                         className="do-btn do-btn--ink do-btn--xs"
//                         style={{ textDecoration: 'none' }}
//                     >
//                         <Eye size={12} /> View
//                     </a>
//                 ) : (
//                     <span className="do-chip">Pending Upload</span>
//                 )}
//             </div>
//         </div>
//     );

//     const renderTableRow = (sub: LearnerSubmission, isGrouped: boolean) => {
//         const comp = String(sub.competency || '').toUpperCase();
//         const pct = sub.totalMarks > 0 ? ((sub.marks || 0) / sub.totalMarks) * 100 : 0;
//         const isFormativeAutoFail = String(sub.type || '').toLowerCase().includes('formative') && pct < 80 && !['C', 'HC', '3', '4'].includes(comp);
//         const isNYC = (sub.status === 'moderated' || sub.status === 'graded') && (['NYC', 'DEV', '1', '2'].includes(comp) || isFormativeAutoFail);
//         const isMissed = sub.status === 'missed';
//         const isViolation = sub.status === 'violation';
//         const hasPendingAppeal = sub.status === 'appealed' || sub.appeal?.status === 'pending';
//         const isScheduledForFuture = sub.isScheduled && sub.scheduledDate && new Date(sub.scheduledDate).getTime() > Date.now();

//         const linkedSurveyId = sub.surveyId || assessmentSurveyMap.get(sub.assessmentId);
//         const isSubmittedOrGraded = ['submitted', 'facilitator_reviewed', 'graded', 'moderated', 'returned', 'appealed'].includes(sub.status);
//         const isSurveyPending = Boolean(linkedSurveyId && isSubmittedOrGraded && !completedSurveyIds.has(linkedSurveyId));

//         return (
//             <tr key={sub.id} className="do-reg-row do-t-info">
//                 <td style={isGrouped ? { paddingLeft: '2.25rem' } : {}}>
//                     <div className="do-cell-stack">
//                         <span className="do-cell-stack__main" style={isGrouped ? { fontSize: '0.84rem' } : {}}>
//                             {sub.title}
//                         </span>

//                         {sub.isScheduled && sub.scheduledDate && ['not_started', 'in_progress', 'missed', 'violation', 'upcoming'].includes(sub.status) ? (
//                             <span
//                                 className="do-cell-stack__sub"
//                                 style={{ color: (sub.status === 'missed' || sub.status === 'violation') ? '#dc2626' : '#0284c7', fontWeight: 700 }}
//                             >
//                                 <Clock size={11} />
//                                 {isScheduledForFuture
//                                     ? `Unlocks: ${moment(sub.scheduledDate).format('DD MMM YYYY [at] HH:mm')}`
//                                     : `Scheduled: ${moment(sub.scheduledDate).format('DD MMM YYYY [at] HH:mm')}`}
//                             </span>
//                         ) : (
//                             <span className="do-cell-stack__sub">
//                                 Assigned: {moment(sub.assignedAt).format('DD MMM YYYY')}
//                             </span>
//                         )}

//                         {(sub.timeLimit && sub.timeLimit > 0) ? (
//                             <span className="do-cell-stack__sub">
//                                 <Timer size={11} /> {sub.timeLimit} Min Limit
//                             </span>
//                         ) : null}
//                     </div>
//                 </td>
//                 {!isGrouped && (
//                     <td>
//                         <span style={{ fontFamily: 'monospace', fontSize: '0.78rem', color: 'var(--do-accent-deep)', fontWeight: 700 }}>
//                             {sub.moduleNumber || 'General'}
//                         </span>
//                     </td>
//                 )}
//                 <td>{getTypeBadge(sub.type)}</td>
//                 <td>{getStatusBadge(sub)}</td>
//                 <td>
//                     <span className="do-chip">#{sub.attemptNumber || 1}</span>
//                 </td>
//                 <td style={{ textAlign: 'right' }}>
//                     <div className="do-act-row">
//                         {isSurveyPending && (
//                             <button
//                                 type="button"
//                                 className="do-btn do-btn--warn do-btn--xs"
//                                 title="Post-Assessment Feedback Survey Pending"
//                                 onClick={(e) => {
//                                     e.stopPropagation();
//                                     if (user?.role === 'learner') {
//                                         setShowSurveyPlayerModal({
//                                             surveyId: linkedSurveyId!,
//                                             assessmentId: sub.assessmentId,
//                                             cohortId: sub.cohortId,
//                                             submissionId: sub.id
//                                         });
//                                     } else {
//                                         window.open(`/survey/${linkedSurveyId}`, '_blank');
//                                     }
//                                 }}
//                             >
//                                 <ClipboardList size={11} /> Survey Pending
//                             </button>
//                         )}

//                         {user?.role !== 'learner' && (
//                             <button
//                                 type="button"
//                                 className="do-btn do-btn--outline do-btn--xs"
//                                 title="Schedule Support Session for this Module"
//                                 onClick={(e) => {
//                                     e.stopPropagation();
//                                     setScheduleContext(sub);
//                                     setShowScheduleModal(true);
//                                 }}
//                             >
//                                 <Calendar size={12} />
//                             </button>
//                         )}

//                         {(() => {
//                             const handleViewClick = () => {
//                                 if (sub.moduleType === 'workplace') {
//                                     if (!(sub as any).rawLogData) {
//                                         setSelectedLog(sub);
//                                     } else {
//                                         setSelectedLog((sub as any).rawLogData);
//                                     }
//                                     setShowLogModal(true);
//                                 } else {
//                                     if (user?.role === 'learner') {
//                                         navigate(`/learner/assessment/${sub.assessmentId}`);
//                                     } else {
//                                         navigate(`/portfolio/submission/${sub.id}`);
//                                     }
//                                 }
//                             };

//                             if (isMissed) {
//                                 if (user?.role === 'learner') {
//                                     return (
//                                         <button
//                                             type="button"
//                                             className="do-btn do-btn--warn do-btn--xs"
//                                             onClick={(e) => {
//                                                 e.stopPropagation();
//                                                 setScheduleContext(sub);
//                                                 setShowScheduleModal(true);
//                                             }}
//                                         >
//                                             <AlertTriangle size={11} /> Request Re-schedule
//                                         </button>
//                                     );
//                                 }
//                                 return (
//                                     <button type="button" className="do-btn do-btn--crit do-btn--xs" onClick={handleViewClick}>
//                                         <ShieldAlert size={11} /> Review Missed
//                                     </button>
//                                 );
//                             }

//                             if (isNYC && user?.role === 'learner' && !hasPendingAppeal) {
//                                 if (sub.status === 'in_progress' || sub.status === 'not_started') {
//                                     return (
//                                         <button type="button" className="do-btn do-btn--accent do-btn--xs" onClick={handleViewClick}>
//                                             <Play size={11} /> Resume Re-assessment (Att. #{sub.attemptNumber || 2})
//                                         </button>
//                                     );
//                                 }

//                                 if ((sub as any).coachingRequested) {
//                                     return (
//                                         <>
//                                             <div className="vp-pending-tooltip-wrap">
//                                                 <button
//                                                     type="button"
//                                                     className="do-btn do-btn--warn do-btn--xs"
//                                                     disabled
//                                                     style={{ cursor: 'help' }}
//                                                 >
//                                                     <Clock size={11} /> Request Pending <Info size={11} />
//                                                 </button>

//                                                 <div className="vp-pending-popover">
//                                                     <strong><ShieldCheck size={13} /> Coaching Session Requested</strong>
//                                                     <p>
//                                                         Your request for remediation support has been received. Per QCTO compliance, your re-assessment will unlock automatically once your facilitator conducts and logs your 1-on-1 coaching session.
//                                                     </p>
//                                                     {(sub as any).coachingRequestedAt && (
//                                                         <small>
//                                                             Requested on: {moment((sub as any).coachingRequestedAt).format('DD MMM YYYY [at] HH:mm')}
//                                                         </small>
//                                                     )}
//                                                 </div>
//                                             </div>

//                                             <button type="button" className="do-btn do-btn--ink do-btn--xs" onClick={handleViewClick}>
//                                                 <Eye size={11} /> View
//                                             </button>
//                                         </>
//                                     );
//                                 }

//                                 return (
//                                     <>
//                                         <button
//                                             type="button"
//                                             className="do-btn do-btn--warn do-btn--xs"
//                                             onClick={(e) => {
//                                                 e.stopPropagation();
//                                                 setScheduleContext(sub);
//                                                 setShowScheduleModal(true);
//                                             }}
//                                         >
//                                             <Calendar size={11} /> Request Coaching
//                                         </button>
//                                         <button type="button" className="do-btn do-btn--ink do-btn--xs" onClick={handleViewClick}>
//                                             <Eye size={11} /> View
//                                         </button>
//                                     </>
//                                 );
//                             }

//                             if (isNYC && user?.role !== 'learner' && !hasPendingAppeal) {
//                                 return (
//                                     <>
//                                         <button
//                                             type="button"
//                                             className="do-btn do-btn--warn do-btn--xs"
//                                             disabled={isDropped}
//                                             onClick={() => setRemediationTarget(sub)}
//                                         >
//                                             <RefreshCw size={11} /> Unlock Att. #{(sub.attemptNumber || 1) + 1}
//                                         </button>
//                                         <button type="button" className="do-btn do-btn--ink do-btn--xs" onClick={handleViewClick}>
//                                             <Eye size={11} /> View
//                                         </button>
//                                     </>
//                                 );
//                             }

//                             if (isViolation && user?.role !== 'learner') {
//                                 return (
//                                     <button type="button" className="do-btn do-btn--crit do-btn--xs" onClick={handleViewClick}>
//                                         <ShieldAlert size={11} /> Review Issue
//                                     </button>
//                                 );
//                             }

//                             return (
//                                 <button type="button" className="do-btn do-btn--ink do-btn--xs" onClick={handleViewClick}>
//                                     <Eye size={11} /> View
//                                 </button>
//                             );
//                         })()}
//                     </div>
//                 </td>
//             </tr>
//         );
//     };

//     const renderTableBody = () => {
//         if (sortBy === 'module') {
//             const groups: Record<string, LearnerSubmission[]> = {};
//             filteredSubmissions.forEach(sub => {
//                 const mod = sub.moduleNumber || 'Unlinked Assessments';
//                 if (!groups[mod]) groups[mod] = [];
//                 groups[mod].push(sub);
//             });

//             const sortedKeys = Object.keys(groups).sort((a, b) => sortOrder === 'asc' ? a.localeCompare(b) : b.localeCompare(a));

//             return sortedKeys.map(modCode => {
//                 const actionableLogs = groups[modCode]
//                     .filter(s => s.moduleType === 'workplace' && (s as any).rawLogData)
//                     .map(s => (s as any).rawLogData);

//                 const groupSubs = groups[modCode];
//                 const isExpanded = expandedModules.has(modCode);

//                 const gradedCount = groupSubs.filter(s => ['graded', 'moderated', 'appealed'].includes(s.status)).length;
//                 const pendingCount = groupSubs.filter(s => ['submitted', 'facilitator_reviewed', 'returned'].includes(s.status)).length;
//                 const liveCount = groupSubs.filter(s => s.status === 'in_progress').length;
//                 const isAllDone = gradedCount === groupSubs.length && groupSubs.length > 0;

//                 const accentBorder = isAllDone ? 'var(--do-accent-deep)' : liveCount > 0 ? '#dc2626' : pendingCount > 0 ? '#f59e0b' : 'var(--do-ink)';

//                 return (
//                     <React.Fragment key={modCode}>
//                         <tr
//                             style={{
//                                 background: isAllDone ? 'var(--do-accent-bg)' : liveCount > 0 ? '#fef2f2' : pendingCount > 0 ? '#fffbeb' : 'var(--do-canvas)',
//                                 borderLeft: `4px solid ${accentBorder}`,
//                                 cursor: 'pointer'
//                             }}
//                             onClick={() => toggleModuleAccordion(modCode)}
//                         >
//                             <td colSpan={sortBy !== 'module' ? 6 : 5} style={{ padding: '11px 16px', borderBottom: '1px solid var(--do-line)' }}>
//                                 <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%', gap: 12 }}>
//                                     <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
//                                         <Layers size={15} color={accentBorder} />
//                                         <span style={{ fontFamily: 'var(--font-heading)', fontWeight: 700, color: 'var(--do-ink)', fontSize: '0.84rem', letterSpacing: '0.06em', textTransform: 'uppercase' }}>
//                                             {modCode}
//                                         </span>

//                                         <span className="do-chip">{groupSubs.length} Items</span>

//                                         {isAllDone && (
//                                             <span className="do-status do-t-ok">
//                                                 <CheckCircle2 size={10} /> Complete
//                                             </span>
//                                         )}
//                                         {!isAllDone && liveCount > 0 && (
//                                             <span className="do-status do-t-crit">
//                                                 <span style={{ width: 6, height: 6, background: '#ef4444', borderRadius: '50%', animation: 'live-dot-ping 1.5s infinite' }} />
//                                                 {liveCount} Live
//                                             </span>
//                                         )}
//                                         {!isAllDone && pendingCount > 0 && (
//                                             <span className="do-status do-t-warn">
//                                                 <Clock size={10} /> {pendingCount} Pending Action
//                                             </span>
//                                         )}
//                                     </div>

//                                     <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
//                                         {activeTab === 'workplace' && actionableLogs.length > 0 && (
//                                             <button
//                                                 type="button"
//                                                 onClick={(e) => { e.stopPropagation(); handleTriggerCompiledModulePrint(modCode, actionableLogs); }}
//                                                 disabled={isCompilingPrint}
//                                                 className="do-btn do-btn--outline do-btn--xs"
//                                             >
//                                                 {isCompilingPrint ? <Loader2 size={11} className="spin" /> : <Printer size={11} />}
//                                                 Print Logbook ({actionableLogs.length})
//                                             </button>
//                                         )}
//                                         <span style={{ color: 'var(--do-muted)', display: 'flex' }}>
//                                             {isExpanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
//                                         </span>
//                                     </div>
//                                 </div>
//                             </td>
//                         </tr>
//                         {isExpanded && groups[modCode].map(sub => renderTableRow(sub, true))}
//                     </React.Fragment>
//                 );
//             });
//         }
//         return paginatedSubmissions.map(sub => renderTableRow(sub, false));
//     };

//     // -------------------------------------------------------------------------
//     // Loading and Guard Renders
//     // -------------------------------------------------------------------------
//     if ((learnersLoading || loadingDirectLearner) && !enrollment) {
//         return (
//             <div className="admin-layout" style={{ alignItems: 'center', justifyContent: 'center' }}>
//                 <Loader message='Loading Portfolio...' />
//             </div>
//         );
//     }

//     if (!enrollment || !enrollment.idNumber) {
//         return (
//             <div className="admin-layout">
//                 <Sidebar role={user?.role} currentNav={user?.role === 'learner' ? 'dashboard' : 'learners'} onLogout={() => signOut(auth).then(() => navigate('/login'))} />
//                 <main className="main-wrapper" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--do-canvas)' }}>
//                     <div className="do-panel do-t-crit" style={{ maxWidth: 440, width: '100%', borderTop: '3px solid var(--t)' }}>
//                         <div className="do-panel__body" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', gap: 14, padding: '2rem' }}>
//                             <div className="do-card__icon"><AlertTriangle size={24} /></div>
//                             <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: '1.1rem', textTransform: 'uppercase', color: 'var(--do-ink)' }}>
//                                 Invalid Learner Data
//                             </h2>
//                             <p style={{ margin: 0, fontSize: '0.84rem', color: 'var(--do-muted)', lineHeight: 1.55 }}>
//                                 This learner profile is incomplete or corrupted (Missing ID or Full Name). Grading tools are disabled to prevent database errors.
//                             </p>
//                             <button type="button" onClick={() => navigate(-1)} className="do-btn do-btn--ink">
//                                 <ChevronLeft size={14} /> Return to Directory
//                             </button>
//                         </div>
//                     </div>
//                 </main>
//             </div>
//         );
//     }

//     const sidebarNav =
//         user?.role === 'learner'
//             ? 'dashboard'
//             : user?.role === 'moderator'
//                 ? 'dashboard'
//                 : 'learners';

//     if (isModeratorRestricted) {
//         return (
//             <div className="admin-layout">
//                 <Sidebar
//                     role={user?.role}
//                     currentNav="dashboard"
//                     onLogout={() => signOut(auth).then(() => navigate('/login'))}
//                 />
//                 <main
//                     className="main-wrapper"
//                     style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--do-canvas)', padding: '1.5rem' }}
//                 >
//                     <div className="do-panel do-t-crit" style={{ maxWidth: 480, width: '100%' }}>
//                         <div className="do-panel__head">
//                             <h3><Lock size={15} /> Outside Focus Sample</h3>
//                             <span className="do-status do-t-crit"><i className="do-dot" /> Locked</span>
//                         </div>
//                         <div className="do-panel__body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
//                             <p style={{ margin: 0, fontSize: '0.84rem', color: 'var(--do-ink)', lineHeight: 1.55 }}>
//                                 <strong>{enrollment.fullName}</strong> is not included in your saved moderation focus sample for <strong>{activeCohortName}</strong>.
//                             </p>
//                             <div style={{ display: 'flex', gap: 8 }}>
//                                 <button
//                                     type="button"
//                                     onClick={() => navigate('/moderation')}
//                                     className="do-btn do-btn--ink"
//                                 >
//                                     <ChevronLeft size={14} /> Return to QA Sample Registry
//                                 </button>
//                             </div>
//                         </div>
//                     </div>
//                 </main>
//             </div>
//         );
//     }

//     const isDropped = enrollment.status === 'dropped';
//     const submittedPct = pipelineStats.total > 0 ? Math.round((pipelineStats.submitted / pipelineStats.total) * 100) : 0;
//     const moderatedPct = pipelineStats.total > 0 ? Math.round((pipelineStats.moderated / pipelineStats.total) * 100) : 0;

//     return (
//         <div className="admin-layout">
//             <ToastContainer toasts={toast.toasts} onClose={toast.closeToast} />

//             <style>{`
//                 @keyframes live-dot-ping {
//                     0% { transform: scale(0.8); box-shadow: 0 0 0 0 rgba(239, 68, 68, 0.7); }
//                     50% { transform: scale(1.2); box-shadow: 0 0 0 8px rgba(239, 68, 68, 0); }
//                     100% { transform: scale(0.8); box-shadow: 0 0 0 0 rgba(239, 68, 68, 0); }
//                 }

//                 .vp-pending-tooltip-wrap {
//                     position: relative;
//                     display: inline-flex;
//                 }

//                 .vp-pending-tooltip-wrap:hover .vp-pending-popover {
//                     opacity: 1;
//                     visibility: visible;
//                     transform: translateY(0);
//                 }

//                 .vp-pending-popover {
//                     position: absolute;
//                     bottom: 125%;
//                     right: 0;
//                     width: 270px;
//                     background: var(--do-ink);
//                     color: #ffffff;
//                     padding: 10px 12px;
//                     box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.3);
//                     font-size: 0.75rem;
//                     line-height: 1.4;
//                     z-index: 999;
//                     opacity: 0;
//                     visibility: hidden;
//                     transform: translateY(4px);
//                     transition: all 0.2s ease-in-out;
//                     pointer-events: none;
//                     text-align: left;
//                     border: 1px solid rgba(255, 255, 255, 0.16);
//                     border-top: 2px solid var(--do-accent);
//                 }

//                 .vp-pending-popover strong {
//                     display: flex;
//                     align-items: center;
//                     gap: 5px;
//                     color: var(--do-accent);
//                     font-size: 0.76rem;
//                     text-transform: uppercase;
//                     letter-spacing: 0.04em;
//                     margin-bottom: 4px;
//                 }

//                 .vp-pending-popover p {
//                     margin: 0 0 6px 0;
//                     color: #e2e8f0;
//                 }

//                 .vp-pending-popover small {
//                     display: block;
//                     color: #94a3b8;
//                     font-size: 0.68rem;
//                     border-top: 1px solid rgba(255, 255, 255, 0.1);
//                     padding-top: 4px;
//                     margin-top: 4px;
//                 }
//             `}</style>

//             {remediationTarget && (
//                 <RemediationModal submissionTitle={remediationTarget.title} attemptNumber={remediationTarget.attemptNumber || 1} onClose={() => setRemediationTarget(null)} onSubmit={executeRemediation} />
//             )}

//             {showExportModal && (
//                 <ExportModal submissions={filteredSubmissions} onClose={() => setShowExportModal(false)} />
//             )}

//             {showLogModal && (
//                 <WorkplaceLogViewerModal log={selectedLog} allowEdit={false} onClose={() => { setShowLogModal(false); setSelectedLog(null); }} />
//             )}

//             {showScheduleModal && (
//                 <ScheduleSessionModal
//                     learner={enrollment}
//                     user={user}
//                     context={scheduleContext}
//                     staffList={staff || []}
//                     cohortsList={cohorts || []}
//                     toast={toast}
//                     onClose={() => {
//                         setShowScheduleModal(false);
//                         setScheduleContext(null);
//                     }}
//                 />
//             )}

//             {bulkPrintPayload && createPortal(
//                 <WorkplaceModuleBulkPrintable
//                     moduleCode={bulkPrintPayload.moduleCode}
//                     moduleTopics={bulkPrintPayload.moduleTopics}
//                     logs={bulkPrintPayload.logs}
//                     learnerName={enrollment?.fullName || 'Candidate Learner'}
//                     learnerIdNumber={enrollment?.idNumber || ''}
//                     learnerSig={bulkPrintPayload.learnerSig}
//                     mentorSig={bulkPrintPayload.mentorSig}
//                     assessorSig={bulkPrintPayload.assessorSig}
//                     mentorName={bulkPrintPayload.mentorName}
//                     assessorName={bulkPrintPayload.assessorName}
//                     employerDetails={bulkPrintPayload.employerDetails}
//                 />,
//                 document.body
//             )}

//             <div className="admin-mobile-header">
//                 <div className="admin-mobile-header-left">
//                     <button className="admin-hamburger-btn" onClick={() => setIsMobileMenuOpen(true)}>
//                         <Menu size={24} />
//                     </button>
//                     <div className="admin-mobile-title">Portfolio View</div>
//                 </div>
//                 <div className="admin-mobile-header-right">
//                     <NotificationBell />
//                 </div>
//             </div>

//             {isMobileMenuOpen && (
//                 <div className="admin-sidebar-overlay" onClick={() => setIsMobileMenuOpen(false)} />
//             )}

//             <div className={`admin-sidebar-wrapper ${isMobileMenuOpen ? 'open' : ''}`}>
//                 <button className="admin-close-btn" onClick={() => setIsMobileMenuOpen(false)}>
//                     <X size={24} />
//                 </button>
//                 <Sidebar role={user?.role} currentNav={sidebarNav} onLogout={() => signOut(auth).then(() => navigate('/login'))} />
//             </div>

//             <main
//                 className="main-wrapper"
//                 style={{
//                     padding: activeTab === 'community' ? 0 : 16,
//                     height: '100vh',
//                     display: 'flex',
//                     flexDirection: 'column',
//                     background: 'var(--do-canvas)',
//                     overflowY: activeTab === 'community' ? 'hidden' : 'auto',
//                 }}
//             >
//                 <div
//                     className="do-page do-reg-page"
//                     style={{
//                         paddingBottom: activeTab === 'community' ? 0 : '4rem',
//                         flex: 1,
//                         minHeight: activeTab === 'community' ? 0 : undefined,
//                         display: 'flex',
//                         flexDirection: 'column',
//                     }}
//                 >
//                     {/* ── LAYER 1 · HERO (Hidden on Community tab since CommunityHub renders its own hero) ── */}
//                     {activeTab !== 'community' && (
//                         <header className="do-hero">
//                             <div className="do-hero__left">
//                                 <div className="do-hero__icon" style={{ overflow: 'hidden', padding: 0 }}>
//                                     {(enrollment as any).profilePhotoUrl ? (
//                                         <img
//                                             src={(enrollment as any).profilePhotoUrl}
//                                             alt={enrollment.fullName}
//                                             crossOrigin="anonymous"
//                                             style={{ width: '100%', height: '100%', objectFit: 'cover' }}
//                                         />
//                                     ) : (
//                                         <User size={28} />
//                                     )}
//                                 </div>
//                                 <div>
//                                     <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 4 }}>
//                                         <button type="button" className="do-hero__back" onClick={() => navigate(-1)}>
//                                             <ChevronLeft size={13} /> Back
//                                         </button>
//                                         <span className="do-hero__eyebrow" style={{ margin: 0 }}>Verified Portfolio · {activeCohortName}</span>
//                                     </div>
//                                     <h1 className="do-hero__title">{enrollment.fullName}</h1>
//                                     <p className="do-hero__sub">
//                                         ID: {enrollment.idNumber} · {matchingProgramme?.name || "Qualification Portfolio"}
//                                         {effectiveStartDate && ` · ${new Date(effectiveStartDate).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric' })} — ${effectiveEndDate ? new Date(effectiveEndDate).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric' }) : 'Ongoing'}`}
//                                     </p>
//                                 </div>
//                             </div>

//                             <div className="do-hero__right">
//                                 <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
//                                     <span className={`do-pill ${isDropped ? 'is-crit' : 'is-ok'}`}>
//                                         <ShieldCheck size={12} />
//                                         {enrollment.status === 'active' ? 'IN TRAINING' : String(enrollment.status || '').toUpperCase() || 'UNKNOWN'}
//                                     </span>
//                                     <NotificationBell />
//                                 </div>

//                                 <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
//                                     <button
//                                         type="button"
//                                         onClick={() => { setScheduleContext(null); setShowScheduleModal(true); }}
//                                         disabled={isDropped}
//                                         className="do-btn do-btn--accent"
//                                     >
//                                         <Calendar size={13} /> Schedule Session
//                                     </button>
//                                     <button type="button" onClick={() => setShowExportModal(true)} className="do-btn do-btn--hero-ghost">
//                                         <Download size={13} /> Export
//                                     </button>
//                                 </div>
//                             </div>
//                         </header>
//                     )}

//                     {/* ── LAYER 2 · FLOATING KPI CARDS ── */}
//                     {activeTab !== 'community' && (
//                         <section className="do-actions" aria-label="Portfolio Competency Metrics">
//                             <PortfolioStatCard
//                                 index={0}
//                                 tone="ok"
//                                 icon={<Award size={18} />}
//                                 label="Competent (C / HC)"
//                                 status={`${submittedPct}% submitted`}
//                                 value={competencySummary.totalCompetent}
//                                 pct={submittedPct}
//                                 ofText={`of ${pipelineStats.total} items`}
//                                 hint={`${pipelineStats.submitted} submitted · ${pipelineStats.moderated} moderated (${moderatedPct}%)`}
//                                 onClick={() => {
//                                     setActiveTab('knowledge');
//                                     setStatusFilter('competent');
//                                 }}
//                             />
//                             <PortfolioStatCard
//                                 index={1}
//                                 tone={competencySummary.totalReassessmentDue > 0 ? 'warn' : 'info'}
//                                 icon={<RefreshCw size={18} />}
//                                 label="Re-assessment Due"
//                                 status={competencySummary.totalReassessmentDue > 0 ? 'NYC / DEV' : 'None due'}
//                                 value={competencySummary.totalReassessmentDue}
//                                 pct={pipelineStats.total > 0 ? Math.round((competencySummary.totalReassessmentDue / pipelineStats.total) * 100) : 0}
//                                 ofText={`(${competencySummary.activeRemediation} remediation)`}
//                                 hint="Click to view assessments needing re-attempt"
//                                 onClick={() => {
//                                     setActiveTab('knowledge');
//                                     setStatusFilter('reassessment_due');
//                                 }}
//                             />
//                             <PortfolioStatCard
//                                 index={2}
//                                 tone={competencySummary.pendingAss > 0 ? 'info' : 'ok'}
//                                 icon={<Clock size={18} />}
//                                 label="Pending Assessment"
//                                 status={competencySummary.pendingAss > 0 ? 'In review' : 'Up to date'}
//                                 value={competencySummary.pendingAss}
//                                 pct={pipelineStats.total > 0 ? Math.round((competencySummary.pendingAss / pipelineStats.total) * 100) : 0}
//                                 ofText="awaiting grading"
//                                 hint="Submitted & awaiting facilitator/assessor review"
//                                 onClick={() => {
//                                     setActiveTab('knowledge');
//                                     setStatusFilter('pending');
//                                 }}
//                             />
//                         </section>
//                     )}

//                     {/* ── LAYER 3 · STICKY CONTROL DOCK (Navigation Tabs + Assessment Toolbar) ── */}
//                     <div ref={dockRef} className="do-sticky-dock">
//                         <nav className="do-att-tabs" role="tablist">
//                             {TABS.map(tab => {
//                                 const Icon = tab.icon;
//                                 const isActive = activeTab === tab.id;
//                                 const tabCount = (tab.id !== 'overview' && tab.id !== 'compliance' && tab.id !== 'community')
//                                     ? submissions.filter(s => {
//                                         if (tab.id === 'other') return INFORMAL_TYPES.includes(String(s.type || '').toLowerCase());
//                                         return (s.moduleType || 'knowledge') === tab.id && !INFORMAL_TYPES.includes(String(s.type || '').toLowerCase());
//                                     }).length
//                                     : undefined;

//                                 return (
//                                     <button
//                                         key={tab.id}
//                                         type="button"
//                                         className={`do-att-tab ${isActive ? 'is-active' : ''}`}
//                                         onClick={() => setActiveTab(tab.id)}
//                                         role="tab"
//                                         aria-selected={isActive}
//                                     >
//                                         <Icon size={14} />
//                                         <span>{tab.label}</span>
//                                         {tabCount !== undefined && (
//                                             <span className="do-chip">{tabCount}</span>
//                                         )}
//                                         {tab.id === 'community' && globalUnreadCommunityCount > 0 && (
//                                             <span className="do-att-badge">{globalUnreadCommunityCount}</span>
//                                         )}
//                                     </button>
//                                 );
//                             })}
//                         </nav>

//                         {(activeTab === 'knowledge' || activeTab === 'practical' || activeTab === 'workplace' || activeTab === 'other') && (
//                             <div className="do-toolbar">
//                                 <div className="do-toolbar__left" style={{ flex: 1 }}>
//                                     <div className="do-field" style={{ flex: '1 1 220px', maxWidth: 320 }}>
//                                         <Search size={14} />
//                                         <input
//                                             type="text"
//                                             placeholder="Search assessments…"
//                                             value={searchTerm}
//                                             onChange={(e) => setSearchTerm(e.target.value)}
//                                             style={{ width: '100%' }}
//                                         />
//                                         {searchTerm && (
//                                             <button type="button" onClick={() => setSearchTerm('')} style={{ background: 'none', border: 'none', cursor: 'pointer', display: 'flex', padding: 0 }}>
//                                                 <X size={13} color="var(--do-muted)" />
//                                             </button>
//                                         )}
//                                     </div>

//                                     <div className="do-field">
//                                         <Filter size={13} />
//                                         <select value={statusFilter} onChange={e => setStatusFilter(e.target.value)}>
//                                             <option value="all">All Statuses</option>
//                                             <option value="competent">Competent (C / HC)</option>
//                                             <option value="reassessment_due">Re-assessment Due (NYC / DEV)</option>
//                                             <option value="pending">Pending Review</option>
//                                             <option value="in_progress">In Progress</option>
//                                             <option value="not_started">Not Started</option>
//                                             <option value="appealed">Appealed</option>
//                                             <option value="missed">Missed</option>
//                                             <option value="violation">Violation</option>
//                                         </select>
//                                     </div>

//                                     <div className="do-field">
//                                         <ArrowUpDown size={13} />
//                                         <select value={sortBy} onChange={e => setSortBy(e.target.value as any)}>
//                                             <option value="module">Module (Grouped)</option>
//                                             <option value="date">Date Assigned</option>
//                                             <option value="title">Title</option>
//                                             <option value="status">Status</option>
//                                         </select>
//                                     </div>
//                                 </div>

//                                 <div className="do-toolbar__right">
//                                     {(searchTerm !== '' || statusFilter !== 'all') && (
//                                         <button type="button" className="do-btn do-btn--crit" onClick={() => { setSearchTerm(''); setStatusFilter('all'); }}>
//                                             <X size={13} /> Clear
//                                         </button>
//                                     )}
//                                     <button
//                                         type="button"
//                                         className="do-btn do-btn--outline"
//                                         onClick={() => setSortOrder(prev => prev === 'asc' ? 'desc' : 'asc')}
//                                         title={sortOrder === 'asc' ? 'Ascending' : 'Descending'}
//                                     >
//                                         {sortOrder === 'asc' ? '↑ Asc' : '↓ Desc'}
//                                     </button>
//                                 </div>
//                             </div>
//                         )}
//                     </div>

//                     {/* ── LAYER 4 · ACTIVE TAB CONTENT ── */}
//                     <div
//                         className={activeTab === 'community' ? 'vp-community-fullheight' : undefined}
//                         style={{
//                             marginTop: activeTab === 'community' ? 0 : '1.25rem',
//                             flex: activeTab === 'community' ? 1 : undefined,
//                             minHeight: activeTab === 'community' ? 0 : undefined,
//                             display: 'flex',
//                             flexDirection: 'column',
//                             gap: '1.25rem',
//                         }}
//                     >
//                         {activeTab === 'community' && (
//                             <>
//                                 <style>{`
//                                     .vp-community-fullheight > * {
//                                         flex: 1 1 auto !important;
//                                         height: 100% !important;
//                                         max-height: 100% !important;
//                                         min-height: 0 !important;
//                                     }
//                                 `}</style>
//                                 <CommunityHub
//                                     cohortId={targetCohortId || enrollment.cohortId}
//                                     user={{
//                                         uid: user?.uid || '',
//                                         fullName: user?.fullName || '',
//                                         role: user?.role || 'learner'
//                                     }}
//                                 />
//                             </>
//                         )}

//                         {activeTab === 'overview' && (
//                             <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
//                                 {user?.role !== 'learner' && (
//                                     <PoEGenerator learnerId={enrollment.learnerId || enrollment.id} requestedByUid={user?.uid || ''} />
//                                 )}

//                                 {/* Assigned Cohort Faculty & Quality Assurance Team */}
//                                 <div className="do-panel" style={{ borderTop: '3px solid var(--do-ink)' }}>
//                                     <div className="do-panel__head">
//                                         <h3><User size={15} /> Assigned Faculty & Quality Assurance Team</h3>
//                                         <span className="do-chip">{activeCohortName}</span>
//                                     </div>
//                                     <div className="do-panel__body">
//                                         <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 10 }}>
//                                             <div className="do-modal__subject" style={{ borderLeftColor: '#0284c7' }}>
//                                                 <span>Primary Facilitator</span>
//                                                 <strong>{assignedTeam.facilitator}</strong>
//                                             </div>
//                                             <div className="do-modal__subject" style={{ borderLeftColor: '#0284c7' }}>
//                                                 <span>Assistant Facilitator</span>
//                                                 <strong>{assignedTeam.assistantFacilitator}</strong>
//                                             </div>
//                                             <div className="do-modal__subject" style={{ borderLeftColor: 'var(--do-accent-deep)' }}>
//                                                 <span>Registered Assessor</span>
//                                                 <strong>{assignedTeam.assessor}</strong>
//                                             </div>
//                                             <div className="do-modal__subject" style={{ borderLeftColor: '#7c3aed' }}>
//                                                 <span>Internal Moderator</span>
//                                                 <strong>{assignedTeam.moderator}</strong>
//                                             </div>
//                                         </div>
//                                     </div>
//                                 </div>

//                                 {/* Two-Column Pipeline & Curriculum Map */}
//                                 <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))', gap: '1.25rem', alignItems: 'start' }}>
//                                     <div className="do-panel" style={{ borderTop: '3px solid var(--do-ink)' }}>
//                                         <div className="do-panel__head">
//                                             <h3><BarChart2 size={15} /> Assessment Pipeline Progress</h3>
//                                             <span className="do-chip">{pipelineStats.total} Total</span>
//                                         </div>
//                                         <div className="do-panel__body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
//                                             {renderPipelineBar('Submissions Received', pipelineStats.submitted, pipelineStats.total, '#0284c7')}
//                                             {renderPipelineBar('Facilitator Review', pipelineStats.facReviewed, pipelineStats.total, '#7c3aed')}
//                                             {renderPipelineBar('Assessor Graded', pipelineStats.graded, pipelineStats.total, '#d97706')}
//                                             {renderPipelineBar('Moderated & Endorsed', pipelineStats.moderated, pipelineStats.total, 'var(--do-accent)')}
//                                         </div>
//                                     </div>

//                                     <div className="do-panel" style={{ borderTop: '3px solid var(--do-accent-deep)' }}>
//                                         <div className="do-panel__head">
//                                             <h3><BookOpen size={15} /> Curriculum Blueprint Map</h3>
//                                             {matchingProgramme?.saqaId && <span className="do-chip">SAQA {matchingProgramme.saqaId}</span>}
//                                         </div>
//                                         <div className="do-panel__body">
//                                             {!matchingProgramme ? (
//                                                 <div className="do-empty" style={{ flexDirection: 'column', gap: 8, minHeight: 120 }}>
//                                                     <AlertCircle size={28} color="var(--do-muted)" />
//                                                     <span>No Qualification Blueprint Linked</span>
//                                                 </div>
//                                             ) : (
//                                                 <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
//                                                     <div>
//                                                         <div style={{ fontFamily: 'var(--font-heading)', fontSize: '0.68rem', fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase', color: 'var(--do-muted)', marginBottom: 8 }}>
//                                                             Knowledge Modules
//                                                         </div>
//                                                         {renderCurriculumGroup(matchingProgramme.knowledgeModules, 'K')}
//                                                     </div>
//                                                     <div>
//                                                         <div style={{ fontFamily: 'var(--font-heading)', fontSize: '0.68rem', fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase', color: 'var(--do-muted)', marginBottom: 8 }}>
//                                                             Practical Modules
//                                                         </div>
//                                                         {renderCurriculumGroup(matchingProgramme.practicalModules, 'P')}
//                                                     </div>
//                                                     {matchingProgramme.workExperienceModules && (
//                                                         <div>
//                                                             <div style={{ fontFamily: 'var(--font-heading)', fontSize: '0.68rem', fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase', color: 'var(--do-muted)', marginBottom: 8 }}>
//                                                                 Workplace Modules
//                                                             </div>
//                                                             {renderCurriculumGroup(matchingProgramme.workExperienceModules, 'W')}
//                                                         </div>
//                                                     )}
//                                                 </div>
//                                             )}
//                                         </div>
//                                     </div>
//                                 </div>
//                             </div>
//                         )}

//                         {(activeTab === 'knowledge' || activeTab === 'practical' || activeTab === 'workplace' || activeTab === 'other') && (
//                             <div className="do-panel do-panel--sticky-table" id={`panel-${activeTab}`}>
//                                 <div className="do-panel__head">
//                                     <h3><BookOpen size={16} /> {TABS.find(t => t.id === activeTab)?.label} Assessments</h3>
//                                     <span className="do-chip">{filteredSubmissions.length} Item{filteredSubmissions.length !== 1 ? 's' : ''}</span>
//                                 </div>

//                                 {loadingSubmissions ? (
//                                     <TableSkeleton />
//                                 ) : filteredSubmissions.length === 0 ? (
//                                     <div className="do-empty" style={{ flexDirection: 'column', gap: '0.65rem', padding: '3rem' }}>
//                                         <FileText size={36} color="var(--do-ink)" />
//                                         <span>No assessments found matching your criteria</span>
//                                         <button type="button" className="do-btn do-btn--outline" onClick={() => { setSearchTerm(''); setStatusFilter('all'); }}>
//                                             Clear Filters
//                                         </button>
//                                     </div>
//                                 ) : (
//                                     <>
//                                         <div className="do-table-scroll">
//                                             <table className="mlab-table">
//                                                 <thead>
//                                                     <tr>
//                                                         <th>Assessment</th>
//                                                         {sortBy !== 'module' && <th>Module</th>}
//                                                         <th>Type</th>
//                                                         <th>Status & Outcome</th>
//                                                         <th>Attempt</th>
//                                                         <th style={{ textAlign: 'right' }}>Actions</th>
//                                                     </tr>
//                                                 </thead>
//                                                 <tbody>
//                                                     {renderTableBody()}
//                                                 </tbody>
//                                             </table>
//                                         </div>

//                                         {sortBy !== 'module' && totalPages > 1 && (
//                                             <div className="do-pagination">
//                                                 <span>
//                                                     Page <strong>{currentPage}</strong> of <strong>{totalPages}</strong> ({filteredSubmissions.length} items)
//                                                 </span>
//                                                 <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
//                                                     <button
//                                                         type="button"
//                                                         className="do-btn do-btn--outline"
//                                                         onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
//                                                         disabled={currentPage === 1}
//                                                     >
//                                                         <ChevronLeft size={14} /> Prev
//                                                     </button>
//                                                     <button
//                                                         type="button"
//                                                         className="do-btn do-btn--outline"
//                                                         onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
//                                                         disabled={currentPage === totalPages}
//                                                     >
//                                                         Next <ChevronRight size={14} />
//                                                     </button>
//                                                 </div>
//                                             </div>
//                                         )}
//                                     </>
//                                 )}
//                             </div>
//                         )}

//                         {activeTab === 'compliance' && (
//                             <div id="panel-compliance">
//                                 <QCTOPoEDossierManager
//                                     enrollment={enrollment}
//                                     activeCohort={activeCohort}
//                                     activeCohortName={activeCohortName}
//                                     matchingProgramme={matchingProgramme}
//                                     submissions={submissions}
//                                     assignedTeam={assignedTeam}
//                                     activeEmployerDetails={activeEmployerDetails}
//                                     staffList={staff || []}
//                                     currentUser={user}
//                                 />
//                             </div>
//                         )}
//                     </div>
//                 </div>
//             </main>

//             {showSurveyPlayerModal && (
//                 <SurveyEnginePlayer
//                     surveyId={showSurveyPlayerModal.surveyId}
//                     context={{
//                         assessmentId: showSurveyPlayerModal.assessmentId,
//                         cohortId: showSurveyPlayerModal.cohortId,
//                         learnerId: enrollment.learnerId || user?.uid || '',
//                         learnerName: enrollment.fullName || user?.fullName || '',
//                         submissionId: showSurveyPlayerModal.submissionId
//                     }}
//                     onComplete={() => {
//                         setShowSurveyPlayerModal(null);
//                         toast.success("Survey feedback submitted! Thank you.");
//                     }}
//                     onSkip={() => setShowSurveyPlayerModal(null)}
//                 />
//             )}
//         </div>
//     );
// };

// export default ViewPortfolio;


// // // src/components/views/ViewPortfolio/ViewPortfolio.tsx

// // import React, { useEffect, useState, useMemo, useCallback } from 'react';
// // import { useParams, useNavigate, useLocation, useSearchParams } from 'react-router-dom';
// // import {
// //     User, Calendar, FileText, CheckCircle, AlertTriangle, AlertCircle, Clock,
// //     BookOpen, Briefcase, FileBadge, Eye, Edit3,
// //     ShieldCheck, Award, Loader2, BarChart2,
// //     RotateCcw, Download, X, Menu, Search,
// //     Filter, ChevronLeft, ChevronRight,
// //     ArrowUpDown, CheckSquare, Square, Printer, Layers, ShieldAlert,
// //     Timer, Lock, ChevronDown, ChevronUp, CheckCircle2, ClipboardList, Sparkles, RefreshCw, Send,
// //     Play, Info, MessageSquare
// // } from 'lucide-react';
// // import {
// //     collection, query, where, getDocs, doc, getDoc, limit,
// //     setDoc, updateDoc, deleteField, onSnapshot, addDoc, writeBatch
// // } from 'firebase/firestore';
// // import { signOut } from 'firebase/auth';
// // import { getFunctions, httpsCallable } from 'firebase/functions';
// // import { auth, db } from '../../lib/firebase';
// // import { useStore } from '../../store/useStore';
// // import { Sidebar } from '../../components/dashboard/Sidebar/Sidebar';
// // import { ToastContainer, useToast } from '../../components/common/Toast/Toast';
// // import { NotificationBell } from '../../components/common/NotificationBell/NotificationBell';
// // import { createPortal } from 'react-dom';

// // import '../AdminDashboard/AdminDashboard.css';
// // import '../../components/views/LearnersView/LearnersView.css';
// // import './ViewPortfolio.css';
// // import Loader from '../../components/common/Loader/Loader';
// // import moment from 'moment';
// // import { WorkplaceLogViewerModal } from '../../components/views/WorkplaceLogViewerModal/WorkplaceLogViewerModal';

// // // ─── IMPORT EXTERNAL PRINT, SURVEY & COMMUNITY COMPONENTS ───
// // import { WorkplaceModuleBulkPrintable } from './WorkplaceModuleBulkPrintable';
// // import { SurveyEnginePlayer } from '../../components/common/SurveyEnginePlayer/SurveyEnginePlayer';
// // import { RemediationModal } from '../FacilitatorDashboard/SubmissionReview/SubmissionReview/SubmissionReviewModals';
// // import { CommunityHub } from './CommunityHub';

// // // ─── Interfaces & Types ────────────────────────────────────────────────────────

// // export type SECAMLevel = 1 | 2 | 3 | 4;
// // export type CompetencyStatus = 'HC' | 'C' | 'DEV' | 'NYC' | '1' | '2' | '3' | '4' | null;

// // interface LearnerSubmission {
// //     id: string;
// //     assessmentId: string;
// //     learnerId: string;
// //     enrollmentId: string;
// //     authUid?: string;
// //     cohortId?: string;
// //     title: string;
// //     type: string;
// //     status: 'not_started' | 'in_progress' | 'submitted' | 'awaiting_learner_signoff' | 'facilitator_reviewed' | 'returned' | 'graded' | 'moderated' | 'appealed' | 'missed' | 'violation' | 'upcoming' | 'scheduled';
// //     assignedAt: string;
// //     startedAt?: string;
// //     marks: number;
// //     totalMarks: number;
// //     competency?: CompetencyStatus;
// //     moduleNumber?: string;
// //     moduleType?: 'knowledge' | 'practical' | 'workplace' | 'other';
// //     timeLimit?: number;
// //     isScheduled?: boolean;
// //     scheduledDate?: string;
// //     moderation?: { outcome?: 'Endorsed' | 'Returned' };
// //     appeal?: { status?: 'pending' | 'upheld' | 'rejected', reason?: string, date?: string };
// //     qualificationName?: string;
// //     attemptNumber?: number;
// //     dueDate?: string;
// //     facilitatorName?: string;
// //     assessorName?: string;
// //     rawLogData?: any;
// //     surveyId?: string;
// //     isBootcamp?: boolean;
// //     framework?: 'secam' | 'qcto';
// //     remediationNotes?: string;
// //     latestCoachingLog?: any;
// // }

// // type TabId = 'overview' | 'knowledge' | 'practical' | 'workplace' | 'other' | 'community' | 'compliance';

// // const TABS: { id: TabId; label: string; icon: any }[] = [
// //     { id: 'overview', label: 'Overview', icon: BarChart2 },
// //     { id: 'knowledge', label: 'Knowledge', icon: BookOpen },
// //     { id: 'practical', label: 'Practical', icon: Briefcase },
// //     { id: 'workplace', label: 'Workplace', icon: Layers },
// //     { id: 'community', label: 'Community', icon: MessageSquare },
// //     { id: 'compliance', label: 'Compliance', icon: FileBadge },
// // ];

// // const INFORMAL_TYPES = ['practice', 'mock', 'informal', 'quiz'];

// // // ─── Global Independent Sub-Components ──────────────────────────────────────

// // const getTypeBadge = (type: any) => {
// //     const t = String(type || '').toLowerCase();
// //     const baseStyle: React.CSSProperties = { display: 'inline-flex', alignItems: 'center', padding: '4px 8px', borderRadius: '4px', fontSize: '0.65rem', fontWeight: 800, border: 'none', textTransform: 'uppercase', letterSpacing: '0.05em' };

// //     if (t.includes('formative')) return <span className="mlab-badge" style={{ ...baseStyle, background: '#f0fdf4', color: '#166534', border: '1px solid #bbf7d0' }}>Formative</span>;
// //     if (t.includes('summative')) return <span className="mlab-badge" style={{ ...baseStyle, background: '#f5f3ff', color: '#6d28d9', border: '1px solid #ddd6fe' }}>Summative</span>;
// //     if (t.includes('capstone') || t.includes('task')) return <span className="mlab-badge" style={{ ...baseStyle, background: '#f8fafc', color: '#475569', border: '1px solid #94a3b8' }}>Task / Capstone</span>;
// //     if (t.includes('observation')) return <span className="mlab-badge" style={{ ...baseStyle, background: '#eff6ff', color: '#1e40af', border: '1px solid #bfdbfe' }}>Observation</span>;
// //     if (t.includes('logbook')) return <span className="mlab-badge" style={{ ...baseStyle, background: '#fff7ed', color: '#c2410c', border: '1px solid #fed7aa' }}>Logbook</span>;

// //     return <span className="mlab-badge" style={{ ...baseStyle, background: '#f8fafc', color: '#475569', border: '1px solid #cbd5e1' }}>{type ? String(type) : 'Task'}</span>;
// // };

// // const SkeletonPulse: React.FC<{ className?: string, style?: React.CSSProperties }> = ({ className, style }) => (
// //     <div className={`vp-skeleton ${className || ''}`} style={style} />
// // );

// // const TableSkeleton: React.FC = () => (
// //     <div style={{ padding: '1.5rem' }}>
// //         {[...Array(5)].map((_, i) => (
// //             <div key={i} style={{ display: 'flex', gap: '1rem', marginBottom: '1rem', alignItems: 'center' }}>
// //                 <SkeletonPulse className="vp-skeleton-text" style={{ width: '40%' }} />
// //                 <SkeletonPulse className="vp-skeleton-text" style={{ width: '20%' }} />
// //                 <SkeletonPulse className="vp-skeleton-text" style={{ width: '15%' }} />
// //                 <SkeletonPulse className="vp-skeleton-text" style={{ width: '25%' }} />
// //             </div>
// //         ))}
// //     </div>
// // );

// // const ProgressRing: React.FC<{ progress: number; size?: number }> = ({ progress, size = 40 }) => {
// //     const radius = 16;
// //     const circumference = 2 * Math.PI * radius;
// //     const strokeDashoffset = circumference - (progress / 100) * circumference;

// //     return (
// //         <svg width={size} height={size} viewBox="0 0 40 40" className="vp-progress-ring">
// //             <circle cx="20" cy="20" r={radius} stroke="#e2e8f0" strokeWidth="4" fill="none" />
// //             <circle
// //                 cx="20"
// //                 cy="20"
// //                 r={radius}
// //                 stroke="#94c73d"
// //                 strokeWidth="4"
// //                 fill="none"
// //                 strokeDasharray={circumference}
// //                 strokeDashoffset={strokeDashoffset}
// //                 strokeLinecap="butt"
// //                 style={{ transition: 'stroke-dashoffset 0.5s ease-out', transform: 'rotate(-90deg)', transformOrigin: '50% 50%' }}
// //             />
// //         </svg>
// //     );
// // };

// // // ─── SUPPORT SCHEDULING MODAL ───
// // const ScheduleSessionModal: React.FC<{
// //     learner: any;
// //     user: any;
// //     context?: LearnerSubmission | null;
// //     staffList: any[];
// //     cohortsList: any[];
// //     onClose: () => void;
// //     toast: any;
// // }> = ({ learner, user, context, staffList, cohortsList, onClose, toast }) => {
// //     const isLearner = user?.role === 'learner';
// //     const isMissedContext = context?.status === 'missed';
// //     const isNYCContext = context && (context.competency === 'NYC' || context.competency === 'DEV' || context.competency === '1' || context.competency === '2');

// //     const defaultCategory = isMissedContext
// //         ? 'Missed Assessment Re-schedule Request'
// //         : isNYCContext
// //             ? 'Academic Support & Remediation'
// //             : 'General Check-in';

// //     const defaultTopic = context
// //         ? isMissedContext
// //             ? `Requesting re-schedule for missed assessment: ${context.moduleNumber || ''} - ${context.title}`
// //             : isNYCContext
// //                 ? `Remediation Coaching Request for ${context.moduleNumber || 'Module'}: ${context.title}`
// //                 : `Regarding ${context.moduleNumber || 'Assessment'}: ${context.title}`
// //         : '';

// //     const [category, setCategory] = useState(defaultCategory);
// //     const [topic, setTopic] = useState(defaultTopic);
// //     const [dateTime, setDateTime] = useState('');
// //     const [isSubmitting, setIsSubmitting] = useState(false);

// //     const activeCohort = cohortsList?.find(c => c.id === (context?.cohortId || learner.cohortId));
// //     const facilitator = staffList?.find(s => s.id === activeCohort?.facilitatorId);

// //     const resolvedStaffId = isLearner ? (facilitator?.id || 'unassigned') : user.uid;
// //     const resolvedStaffEmail = isLearner ? (facilitator?.email || 'codetribe@mlab.co.za') : user.email;
// //     const resolvedStaffName = isLearner ? (facilitator?.fullName || context?.facilitatorName || 'Facilitator') : user.fullName;

// //     const resolvedLearnerId = learner.learnerId || learner.id;
// //     const resolvedLearnerEmail = learner.email || learner.demographics?.learnerEmailAddress || 'noreply@mlab.co.za';
// //     const resolvedLearnerName = learner.fullName;

// //     const handleSubmit = async () => {
// //         if (!dateTime || !topic) {
// //             toast.error("Please fill in all fields.");
// //             return;
// //         }

// //         setIsSubmitting(true);
// //         try {
// //             const functions = getFunctions();
// //             const scheduleCoachingSession = httpsCallable(functions, 'scheduleCoachingSession');

// //             await scheduleCoachingSession({
// //                 learnerId: resolvedLearnerId,
// //                 learnerEmail: resolvedLearnerEmail,
// //                 learnerName: resolvedLearnerName,
// //                 staffId: resolvedStaffId,
// //                 staffEmail: resolvedStaffEmail,
// //                 staffName: resolvedStaffName,
// //                 dateTime,
// //                 topic,
// //                 sessionCategory: category,
// //                 assessmentId: context ? context.assessmentId : null
// //             });

// //             if (context?.id && isLearner) {
// //                 await updateDoc(doc(db, 'learner_submissions', context.id), {
// //                     coachingRequested: true,
// //                     coachingRequestedAt: new Date().toISOString()
// //                 });
// //             }

// //             toast.success(isLearner ? "Re-assessment request submitted to facilitator!" : "Support session scheduled successfully! Invites sent.");
// //             onClose();
// //         } catch (error: any) {
// //             toast.error(error.message || "Failed to schedule session.");
// //         } finally {
// //             setIsSubmitting(false);
// //         }
// //     };

// //     return createPortal(
// //         <div className="mlab-modal-overlay" onClick={onClose} style={{ zIndex: 99999 }}>
// //             <div className="mlab-modal-window mlab-modal-window--md" onClick={e => e.stopPropagation()}>
// //                 <div className="mlab-modal-header" style={{ borderBottom: '1px solid var(--mlab-border)', paddingBottom: '1rem' }}>
// //                     <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
// //                         <div style={{ background: '#e0f2fe', padding: '8px', borderRadius: '50%', color: '#0ea5e9' }}>
// //                             <Calendar size={20} />
// //                         </div>
// //                         <div>
// //                             <h2 className="mlab-modal-title" style={{ margin: 0 }}>
// //                                 {isLearner ? 'Apply for Re-assessment / Support' : 'Schedule Support Session'}
// //                             </h2>
// //                             <p style={{ margin: '4px 0 0 0', fontSize: '0.8rem', color: 'var(--mlab-grey)' }}>
// //                                 {isLearner
// //                                     ? 'Request a remediation session or re-assessment slot with your facilitator.'
// //                                     : `Set up a 1-on-1 Google Meet session with ${learner.fullName}.`}
// //                             </p>
// //                         </div>
// //                     </div>
// //                     <button className="mlab-modal-close" onClick={onClose}><X size={20} /></button>
// //                 </div>

// //                 <div className="mlab-modal-body" style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem', paddingTop: '1.5rem' }}>

// //                     {context && (
// //                         <div style={{ background: isMissedContext ? '#fef2f2' : '#f0fdf4', border: `1px solid ${isMissedContext ? '#fca5a5' : '#bbf7d0'}`, padding: '10px', borderRadius: '6px', display: 'flex', gap: '8px', alignItems: 'flex-start' }}>
// //                             {isMissedContext ? <AlertTriangle size={16} color="#dc2626" style={{ marginTop: '2px', flexShrink: 0 }} /> : <BookOpen size={16} color="#166534" style={{ marginTop: '2px', flexShrink: 0 }} />}
// //                             <div>
// //                                 <strong style={{ color: isMissedContext ? '#991b1b' : '#166534', fontSize: '0.8rem', display: 'block' }}>
// //                                     {isMissedContext ? 'Missed Assessment Linked' : 'Module Context Linked'}: {context.moduleNumber || 'Assessment'}
// //                                 </strong>
// //                                 <span style={{ color: isMissedContext ? '#b91c1c' : '#15803d', fontSize: '0.75rem', lineHeight: 1.4, display: 'inline-block', marginTop: '2px' }}>
// //                                     {context.title}
// //                                 </span>
// //                             </div>
// //                         </div>
// //                     )}

// //                     <div>
// //                         <label style={{ fontSize: '0.75rem', fontWeight: 700, color: 'var(--mlab-grey)', textTransform: 'uppercase' }}>Session Category</label>
// //                         <select className="lfm-input" value={category} onChange={e => setCategory(e.target.value)} style={{ width: '100%', padding: '10px', marginTop: '6px', fontSize: '0.85rem', border: '1px solid #cbd5e1', borderRadius: '6px' }}>
// //                             <option value="Academic Support & Remediation">📚 Academic Support & Remediation</option>
// //                             <option value="Missed Assessment Re-schedule Request">⚠️ Missed Assessment Re-schedule Request</option>
// //                             <option value="Career Guidance & Placement">💼 Career Guidance & Placement</option>
// //                             <option value="Wellness & Personal Support">🧠 Wellness & Personal Support</option>
// //                             <option value="General Check-in">💬 General Check-in</option>
// //                         </select>
// //                     </div>
// //                     <div>
// //                         <label style={{ fontSize: '0.75rem', fontWeight: 700, color: 'var(--mlab-grey)', textTransform: 'uppercase' }}>Preferred Date & Time</label>
// //                         <input type="datetime-local" className="lfm-input" value={dateTime} onChange={e => setDateTime(e.target.value)} style={{ width: '100%', padding: '10px', marginTop: '6px', fontSize: '0.85rem', border: '1px solid #cbd5e1', borderRadius: '6px' }} />
// //                     </div>
// //                     <div>
// //                         <label style={{ fontSize: '0.75rem', fontWeight: 700, color: 'var(--mlab-grey)', textTransform: 'uppercase' }}>Reason / Notes</label>
// //                         <textarea className="lfm-input" rows={3} placeholder={isLearner ? "Explain why you missed the assessment or what areas you need coaching on..." : "What will this session cover?"} value={topic} onChange={e => setTopic(e.target.value)} style={{ width: '100%', padding: '10px', marginTop: '6px', fontSize: '0.85rem', border: '1px solid #cbd5e1', borderRadius: '6px' }} />
// //                     </div>
// //                 </div>

// //                 <div className="mlab-modal-footer">
// //                     <button onClick={onClose} className="mlab-btn mlab-btn--ghost">Cancel</button>
// //                     <button onClick={handleSubmit} disabled={isSubmitting} className="mlab-btn mlab-btn--primary">
// //                         {isSubmitting ? <Loader2 size={16} className="vp-spin" /> : <Send size={16} />} {isLearner ? 'Submit Request' : 'Schedule & Invite'}
// //                     </button>
// //                 </div>
// //             </div>
// //         </div>,
// //         document.body
// //     );
// // };

// // const PoEGenerator: React.FC<{ learnerId: string; requestedByUid: string }> = ({ learnerId, requestedByUid }) => {
// //     const [generating, setGenerating] = useState(false);
// //     const [progress, setProgress] = useState(0);
// //     const [progressMsg, setProgressMsg] = useState('');
// //     const [downloadUrl, setDownloadUrl] = useState<string | null>(null);
// //     const [errorMsg, setErrorMsg] = useState<string | null>(null);
// //     const toast = useToast();

// //     useEffect(() => {
// //         if (!learnerId || !requestedByUid) return;

// //         const q = query(
// //             collection(db, 'poe_export_requests'),
// //             where('learnerId', '==', learnerId),
// //             where('requestedBy', '==', requestedByUid)
// //         );

// //         const unsubscribe = onSnapshot(q, (snapshot) => {
// //             if (!snapshot.empty) {
// //                 const docs = snapshot.docs.map(d => ({ id: d.id, ...d.data() } as any));
// //                 docs.sort((a, b) => new Date(b.requestedAt).getTime() - new Date(a.requestedAt).getTime());
// //                 const data = docs[0];

// //                 if (data.status === 'processing') {
// //                     setGenerating(true);
// //                     setErrorMsg(null);
// //                     setProgress(data.progress || 0);
// //                     setProgressMsg(data.progressMessage || 'Initializing...');
// //                 } else if (data.status === 'completed') {
// //                     setGenerating(false);
// //                     setProgress(100);
// //                     setDownloadUrl(data.downloadUrl);
// //                     if (!downloadUrl && generating) toast.success("Master PoE is ready for download!");
// //                 } else if (data.status === 'error') {
// //                     setGenerating(false);
// //                     setErrorMsg(data.errorMessage || "Unknown error occurred.");
// //                 } else if (data.status === 'dismissed') {
// //                     setErrorMsg(null);
// //                     setGenerating(false);
// //                 }
// //             }
// //         });
// //         return () => unsubscribe();
// //     }, [learnerId, requestedByUid, downloadUrl, generating, toast]);

// //     const handleGeneratePoE = async () => {
// //         setGenerating(true);
// //         setProgress(0);
// //         setProgressMsg('Preparing request...');
// //         setErrorMsg(null);
// //         try {
// //             await addDoc(collection(db, 'poe_export_requests'), {
// //                 learnerId, requestedBy: requestedByUid, status: 'processing',
// //                 progress: 0, progressMessage: 'Initializing...', requestedAt: new Date().toISOString()
// //             });
// //         } catch (error: any) {
// //             setErrorMsg(error.message);
// //             setGenerating(false);
// //         }
// //     };

// //     const handleDismissError = async () => {
// //         setErrorMsg(null);
// //         try {
// //             const q = query(collection(db, 'poe_export_requests'), where('learnerId', '==', learnerId), where('requestedBy', '==', requestedByUid));
// //             const snap = await getDocs(q);
// //             if (!snap.empty) {
// //                 const latest = snap.docs.sort((a, b) => new Date(b.data().requestedAt).getTime() - new Date(a.data().requestedAt).getTime())[0];
// //                 await updateDoc(doc(db, 'poe_export_requests', latest.id), { status: 'dismissed' });
// //             }
// //         } catch (err) { }
// //     };

// //     return (
// //         <div className="vp-poe-card">
// //             <div className="vp-poe-header">
// //                 <div className="vp-poe-title-group">
// //                     <div className="vp-poe-icon">
// //                         <FileText size={24} />
// //                     </div>
// //                     <div>
// //                         <h3 className="vp-poe-title">Master Portfolio of Evidence</h3>
// //                         <p className="vp-poe-desc">Generate a complete, QCTO / SECAM-compliant PDF PoE for this learner</p>
// //                     </div>
// //                 </div>

// //                 <div className="vp-poe-actions">
// //                     {generating ? (
// //                         <div className="vp-poe-progress">
// //                             <ProgressRing progress={progress} size={44} />
// //                             <div className="vp-poe-progress-info">
// //                                 <span className="vp-poe-progress-percent">{progress}%</span>
// //                                 <span className="vp-poe-progress-msg">{progressMsg}</span>
// //                             </div>
// //                         </div>
// //                     ) : downloadUrl ? (
// //                         <>
// //                             <a
// //                                 href={downloadUrl}
// //                                 target="_blank"
// //                                 rel="noreferrer"
// //                                 className="mlab-btn mlab-btn--success"
// //                                 style={{ color: 'green', textDecoration: 'none' }}
// //                             >
// //                                 <Download size={16} /> Download PoE
// //                             </a>
// //                             <button onClick={handleGeneratePoE} className="mlab-btn mlab-btn--ghost">
// //                                 <RotateCcw size={16} /> Regenerate
// //                             </button>
// //                         </>
// //                     ) : (
// //                         <button onClick={handleGeneratePoE} className="mlab-btn mlab-btn--primary">
// //                             <FileText size={16} /> Generate Master PoE
// //                         </button>
// //                     )}
// //                 </div>
// //             </div>

// //             {errorMsg && (
// //                 <div className="vp-alert vp-alert--error">
// //                     <div className="vp-alert-content">
// //                         <AlertTriangle size={18} />
// //                         <div>
// //                             <strong>Generation Failed</strong>
// //                             <p>{errorMsg}</p>
// //                         </div>
// //                     </div>
// //                     <button onClick={handleDismissError} className="vp-alert-close">
// //                         <X size={16} />
// //                     </button>
// //                 </div>
// //             )}

// //             <div className="vp-poe-notice">
// //                 <AlertTriangle size={16} />
// //                 <span><strong>Compliance Note:</strong> Ensure all modules are Graded or Moderated before final export for auditors.</span>
// //             </div>
// //         </div>
// //     );
// // };

// // const ExportModal: React.FC<{
// //     submissions: LearnerSubmission[];
// //     onClose: () => void;
// // }> = ({ submissions, onClose }) => {
// //     const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
// //     const [format, setFormat] = useState<'pdf' | 'csv'>('pdf');
// //     const [exporting, setExporting] = useState(false);

// //     const toggleAll = useCallback(() => {
// //         if (selectedIds.size === submissions.length) setSelectedIds(new Set());
// //         else setSelectedIds(new Set(submissions.map(s => s.id)));
// //     }, [selectedIds, submissions]);

// //     const toggleOne = useCallback((id: string) => {
// //         const next = new Set(selectedIds);
// //         if (next.has(id)) next.delete(id);
// //         else next.add(id);
// //         setSelectedIds(next);
// //     }, [selectedIds]);

// //     const handleExport = async () => {
// //         setExporting(true);
// //         await new Promise(r => setTimeout(r, 1500));
// //         setExporting(false);
// //         onClose();
// //     };

// //     return createPortal(
// //         <div className="mlab-modal-overlay" onClick={onClose}>
// //             <div className="mlab-modal-window mlab-modal-window--md" onClick={e => e.stopPropagation()}>
// //                 <div className="mlab-modal-header">
// //                     <h2 className="mlab-modal-title">
// //                         <Download size={18} /> Export Assessment Data
// //                     </h2>
// //                     <button className="mlab-modal-close" onClick={onClose}><X size={20} /></button>
// //                 </div>

// //                 <div className="mlab-modal-body" style={{ padding: 0 }}>
// //                     <div style={{ padding: '1.25rem', borderBottom: '1px solid var(--mlab-border)', background: 'var(--mlab-bg)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
// //                         <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
// //                             <span style={{ fontSize: '0.85rem', fontWeight: 'bold', textTransform: 'uppercase', color: 'var(--mlab-grey)' }}>Format:</span>
// //                             <select value={format} onChange={e => setFormat(e.target.value as any)} style={{ padding: '6px 12px', border: '1px solid var(--mlab-border)', outline: 'none' }}>
// //                                 <option value="pdf">PDF Report</option>
// //                                 <option value="csv">CSV Spreadsheet</option>
// //                             </select>
// //                         </div>
// //                         <button className="mlab-btn mlab-btn--ghost mlab-btn--sm" onClick={toggleAll}>
// //                             {selectedIds.size === submissions.length ? <CheckSquare size={14} /> : <Square size={14} />}
// //                             {selectedIds.size === submissions.length ? 'Deselect All' : 'Select All'}
// //                         </button>
// //                     </div>

// //                     <div style={{ maxHeight: 350, overflowY: 'auto' }}>
// //                         {submissions.map(sub => (
// //                             <div key={sub.id}
// //                                 style={{
// //                                     display: 'flex',
// //                                     alignItems: 'center',
// //                                     gap: '12px',
// //                                     padding: '12px 20px',
// //                                     borderBottom: '1px solid var(--mlab-border)',
// //                                     cursor: 'pointer',
// //                                     background: selectedIds.has(sub.id) ? 'var(--mlab-green-bg)' : 'white'
// //                                 }}
// //                                 onClick={() => toggleOne(sub.id)}
// //                             >
// //                                 {selectedIds.has(sub.id) ? <CheckSquare size={18} color="var(--mlab-green)" /> : <Square size={18} color="var(--mlab-grey-light)" />}
// //                                 <div style={{ flex: 1 }}>
// //                                     <div style={{ fontWeight: 600, color: 'var(--mlab-blue)', fontSize: '0.9rem', display: 'flex', gap: '8px', alignItems: 'center' }}>
// //                                         {sub.title}
// //                                     </div>
// //                                     <div style={{ fontSize: '0.8rem', color: 'var(--mlab-grey)', display: 'flex', gap: '8px', alignItems: 'center', marginTop: '4px' }}>
// //                                         <span>{sub.moduleNumber || 'General'}</span>
// //                                         {getTypeBadge(sub.type)}
// //                                         <span>• {String(sub.status || '').replace(/_/g, ' ')}</span>
// //                                     </div>
// //                                 </div>
// //                             </div>
// //                         ))}
// //                     </div>
// //                 </div>

// //                 <div className="mlab-modal-footer">
// //                     <button onClick={onClose} className="mlab-btn mlab-btn--ghost">Cancel</button>
// //                     <button
// //                         onClick={handleExport}
// //                         disabled={selectedIds.size === 0 || exporting}
// //                         className="mlab-btn mlab-btn--primary"
// //                     >
// //                         {exporting ? <Loader2 size={16} className="vp-spin" /> : <Download size={16} />}
// //                         Export {selectedIds.size > 0 && `(${selectedIds.size})`}
// //                     </button>
// //                 </div>
// //             </div>
// //         </div>,
// //         document.body
// //     );
// // };

// // // ==========================================================================
// // // MAIN APPLICATION DASHBOARD VIEW
// // // ==========================================================================
// // export const ViewPortfolio: React.FC = () => {
// //     const { id: routeId } = useParams();
// //     const navigate = useNavigate();
// //     const location = useLocation();
// //     const [searchParams, setSearchParams] = useSearchParams();
// //     const toast = useToast();

// //     // READ COHORT ID FROM URL QUERY STRING FIRST, THEN LOCATION.STATE
// //     const targetCohortId = searchParams.get('cohortId') || (location.state as any)?.cohortId || undefined;

// //     // ─── 1. REACT HOOKS AND STATES ───
// //     const {
// //         user, learners, learnersLoading, programmes, cohorts,
// //         fetchLearners, fetchProgrammes, fetchCohorts,
// //         employers, fetchEmployers,
// //         placements, fetchPlacements,
// //         staff, fetchStaff
// //     } = useStore() as any;

// //     const [submissions, setSubmissions] = useState<LearnerSubmission[]>([]);
// //     const [loadingSubmissions, setLoadingSubmissions] = useState(true);

// //     // 🚀 SURVEY LINKAGE & COMPLETION STATES
// //     const [assessmentSurveyMap, setAssessmentSurveyMap] = useState(new Map());
// //     const [completedSurveyIds, setCompletedSurveyIds] = useState<Set<string>>(new Set());
// //     const [showSurveyPlayerModal, setShowSurveyPlayerModal] = useState<{ surveyId: string; assessmentId: string; cohortId?: string; submissionId?: string } | null>(null);

// //     const urlTab = searchParams.get('tab') as TabId | null;
// //     const validTabs: TabId[] = ['overview', 'knowledge', 'practical', 'workplace', 'other', 'community', 'compliance'];
// //     const activeTab: TabId = urlTab && validTabs.includes(urlTab) ? urlTab : 'overview';

// //     const setActiveTab = (tab: TabId) => {
// //         setSearchParams((prev) => {
// //             prev.set('tab', tab);
// //             prev.delete('expanded');
// //             return prev;
// //         }, { replace: true });
// //     };

// //     const [searchTerm, setSearchTerm] = useState('');

// //     const [statusFilter, setStatusFilter] = useState<string>('all');
// //     const [sortBy, setSortBy] = useState<'module' | 'date' | 'status' | 'title'>('module');
// //     const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');

// //     const [showLogModal, setShowLogModal] = useState(false);
// //     const [selectedLog, setSelectedLog] = useState<any>(null);

// //     const [bulkPrintPayload, setBulkPrintPayload] = useState<{
// //         moduleCode: string;
// //         moduleTopics: any[];
// //         logs: any[];
// //         mentorName: string;
// //         assessorName: string;
// //         learnerSig: string;
// //         mentorSig: string;
// //         assessorSig: string;
// //         employerDetails: any;
// //     } | null>(null);
// //     const [isCompilingPrint, setIsCompilingPrint] = useState<boolean>(false);

// //     const [remediationTarget, setRemediationTarget] = useState<LearnerSubmission | null>(null);
// //     const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
// //     const [showExportModal, setShowExportModal] = useState(false);
// //     const [showScheduleModal, setShowScheduleModal] = useState(false);
// //     const [scheduleContext, setScheduleContext] = useState<LearnerSubmission | null>(null);
// //     const [currentPage, setCurrentPage] = useState(1);
// //     const itemsPerPage = 15;

// //     // --- COMMUNITY UNREAD BADGE STATE ---
// //     const [globalUnreadCommunityCount, setGlobalUnreadCommunityCount] = useState(0);

// //     const urlExpanded = searchParams.get('expanded');
// //     const expandedModules = useMemo(() => new Set(urlExpanded ? urlExpanded.split(',') : []), [urlExpanded]);

// //     const toggleModuleAccordion = (moduleCode: string) => {
// //         setSearchParams((prev) => {
// //             const current = new Set(prev.get('expanded') ? prev.get('expanded')!.split(',') : []);

// //             if (current.has(moduleCode)) {
// //                 current.delete(moduleCode);
// //             } else {
// //                 current.add(moduleCode);
// //             }

// //             if (current.size > 0) {
// //                 prev.set('expanded', Array.from(current).join(','));
// //             } else {
// //                 prev.delete('expanded');
// //             }
// //             return prev;
// //         }, { replace: true });
// //     };

// //     const [directLearnerRecord, setDirectLearnerRecord] = useState<any>(null);
// //     const [loadingDirectLearner, setLoadingDirectLearner] = useState<boolean>(false);

// //     // ─── 2. EFFECTS (DATA FETCHING — POPIA-SAFE FOR LEARNERS) ───
// //     useEffect(() => {
// //         const isLearnerRole = user?.role === 'learner';

// //         if (!programmes || !programmes.length) fetchProgrammes();
// //         if (!cohorts || !cohorts.length) fetchCohorts();
// //         if (!staff || !staff.length) fetchStaff();
// //         if (!employers || !employers.length) {
// //             if (typeof fetchEmployers === 'function') fetchEmployers();
// //         }

// //         if (!isLearnerRole) {
// //             if (!learners || !learners.length) fetchLearners();
// //             if (!placements || !placements.length) {
// //                 if (typeof fetchPlacements === 'function') fetchPlacements();
// //             }
// //             return;
// //         }

// //         // Learner role: fetch ONLY the caller's own learner record (allowed by POPIA rules)
// //         if (!user?.uid) return;
// //         let cancelled = false;
// //         setLoadingDirectLearner(true);

// //         const fetchOwnLearnerDoc = async () => {
// //             try {
// //                 const qAuth = query(collection(db, 'learners'), where('authUid', '==', user.uid), limit(1));
// //                 const snapAuth = await getDocs(qAuth);
// //                 if (!snapAuth.empty) {
// //                     if (!cancelled) setDirectLearnerRecord({ id: snapAuth.docs[0].id, ...snapAuth.docs[0].data() });
// //                     return;
// //                 }

// //                 if (routeId) {
// //                     const directSnap = await getDoc(doc(db, 'learners', routeId));
// //                     if (directSnap.exists()) {
// //                         if (!cancelled) setDirectLearnerRecord({ id: directSnap.id, ...directSnap.data() });
// //                         return;
// //                     }
// //                 }

// //                 if (user.email) {
// //                     const qEmail = query(collection(db, 'learners'), where('email', '==', user.email), limit(1));
// //                     const snapEmail = await getDocs(qEmail);
// //                     if (!snapEmail.empty && !cancelled) {
// //                         setDirectLearnerRecord({ id: snapEmail.docs[0].id, ...snapEmail.docs[0].data() });
// //                     }
// //                 }
// //             } catch (err) {
// //                 console.warn('Direct learner lookup notice:', err);
// //             } finally {
// //                 if (!cancelled) setLoadingDirectLearner(false);
// //             }
// //         };

// //         fetchOwnLearnerDoc();
// //         return () => { cancelled = true; };
// //     }, [user?.uid, user?.role, user?.email, routeId]);

// //     // ─── 3. USE MEMO MAPPINGS (DEPENDENCIES FIRST) ───
// //     const enrollment = useMemo(() => {
// //         if (!routeId) return undefined;

// //         if (user?.role === 'learner' && directLearnerRecord) {
// //             return targetCohortId
// //                 ? { ...directLearnerRecord, cohortId: targetCohortId, cohortName: undefined }
// //                 : directLearnerRecord;
// //         }

// //         const records = (learners || []).filter((l: any) =>
// //             l.enrollmentId === routeId || l.id === routeId || l.learnerId === routeId || l.idNumber === routeId
// //         );

// //         if (!records.length) return undefined;

// //         const base = targetCohortId ? (records.find((l: any) => l.cohortId === targetCohortId) || records[0]) : records[0];

// //         return targetCohortId ? {
// //             ...base,
// //             cohortId: targetCohortId,
// //             cohortName: undefined
// //         } : base;
// //     }, [learners, routeId, targetCohortId, user?.role, directLearnerRecord]);

// //     const activeCohort = useMemo(() => {
// //         return cohorts.find((c: any) => c.id === (targetCohortId || enrollment?.cohortId));
// //     }, [cohorts, targetCohortId, enrollment]);

// //     const activeCohortName = activeCohort?.name || (enrollment as any)?.cohortName || "Dormant Profile (Unassigned)";
// //     const effectiveStartDate = activeCohort?.startDate || enrollment?.trainingStartDate;
// //     const effectiveEndDate = activeCohort?.endDate || (enrollment as any)?.trainingEndDate;

// //     const matchingProgramme = useMemo(() => {
// //         if (!programmes || !programmes.length || !enrollment) return null;
// //         const activeCohortId = targetCohortId || enrollment.cohortId;
// //         if (activeCohortId && cohorts.length) {
// //             const linked = cohorts.find((c: any) => c.id === activeCohortId);
// //             const templateId = (linked as any)?.programmeId || (linked as any)?.qualificationId;
// //             const prog = programmes.find((p: any) => p.id === templateId);
// //             if (prog) return prog;
// //         }
// //         return programmes.find((p: any) => String(p.saqaId || '') === String(enrollment.qualification?.saqaId || '')) || null;
// //     }, [programmes, cohorts, enrollment, targetCohortId]);

// //     // 🚀 FETCH SURVEY RESPONSES FOR LEARNER WITH RULE ERROR SAFETY
// //     useEffect(() => {
// //         if (!enrollment) return;

// //         const currentUid = auth.currentUser?.uid || user?.uid;
// //         if (!currentUid) return;

// //         const targetIds = Array.from(new Set([currentUid, enrollment.learnerId, enrollment.authUid].filter(Boolean)));

// //         const fetchResponses = async () => {
// //             try {
// //                 let snap;
// //                 if (user?.role === 'learner') {
// //                     const q = query(collection(db, 'survey_responses'), where('learnerId', '==', currentUid));
// //                     snap = await getDocs(q);
// //                 } else {
// //                     const q = query(collection(db, 'survey_responses'), where('learnerId', 'in', targetIds));
// //                     snap = await getDocs(q);
// //                 }

// //                 const completedSet = new Set<string>();
// //                 snap.docs.forEach(d => {
// //                     const data = d.data();
// //                     if (data.surveyId) completedSet.add(data.surveyId);
// //                 });
// //                 setCompletedSurveyIds(completedSet);
// //             } catch (err: any) {
// //                 console.warn("Survey responses lookup bypassed:", err.message);
// //             }
// //         };

// //         fetchResponses();
// //     }, [enrollment, user?.uid, user?.role]);

// //     // ─── CROSS-REFERENCE PLACEMENT ENGINE DATA ───
// //     const activeEmployerDetails = useMemo(() => {
// //         if (!enrollment || !employers || !placements) return null;

// //         const targetId = enrollment.learnerId || enrollment.id;

// //         const activePlacement = placements
// //             .filter((p: any) => p.learnerId === targetId && ['Active Placement', 'Pending Match', 'active'].includes(p.status))
// //             .sort((a: any, b: any) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime())[0];

// //         if (activePlacement?.employerId) {
// //             const matchedEmployer = employers.find((e: any) => e.id === activePlacement.employerId);
// //             if (matchedEmployer) {
// //                 return {
// //                     companyName: matchedEmployer.name,
// //                     address: matchedEmployer.physicalAddress || 'Address missing in system',
// //                     workTelephone: matchedEmployer.contactPhone || 'Phone unlisted',
// //                     email: matchedEmployer.contactEmail || 'Email unlisted'
// //                 };
// //             }
// //         }
// //         return null;
// //     }, [enrollment, employers, placements]);

// //     // 🚀 GLOBAL COMMUNITY UNREAD NOTIFICATION LISTENER (CHANNEL-SCOPED + SAFE ERROR HANDLING)
// //     useEffect(() => {
// //         const resolvedCohortId = targetCohortId || enrollment?.cohortId;
// //         if (!resolvedCohortId || !user?.uid) return;

// //         let unsubMessages: (() => void) | null = null;

// //         const channelsQ = query(
// //             collection(db, 'community_channels'),
// //             where('cohortId', '==', resolvedCohortId)
// //         );

// //         const unsubChannels = onSnapshot(
// //             channelsQ,
// //             (channelSnap) => {
// //                 const accessibleChannelIds = channelSnap.docs
// //                     .filter((d) => {
// //                         const data = d.data();
// //                         if (user?.role && user.role !== 'learner') return true;
// //                         if (data.isDirect === true) {
// //                             return Array.isArray(data.members) && data.members.includes(user.uid);
// //                         }
// //                         return !data.isPrivate || (Array.isArray(data.members) && data.members.includes(user.uid));
// //                     })
// //                     .map((d) => d.id)
// //                     .slice(0, 30);

// //                 if (unsubMessages) {
// //                     unsubMessages();
// //                     unsubMessages = null;
// //                 }

// //                 if (accessibleChannelIds.length === 0) {
// //                     setGlobalUnreadCommunityCount(0);
// //                     return;
// //                 }

// //                 const messagesQ = query(
// //                     collection(db, 'community_messages'),
// //                     where('channelId', 'in', accessibleChannelIds),
// //                     limit(200)
// //                 );

// //                 unsubMessages = onSnapshot(
// //                     messagesQ,
// //                     (snapshot) => {
// //                         let totalUnread = 0;

// //                         const getStoredTimestamp = (channelId: string) => {
// //                             try {
// //                                 const raw = localStorage.getItem(`mlab_last_read_${user?.uid}`);
// //                                 if (raw) return JSON.parse(raw)[channelId] || 0;
// //                             } catch { }
// //                             return 0;
// //                         };

// //                         snapshot.docs.forEach((docSnap) => {
// //                             const msg = docSnap.data();
// //                             if (msg.senderId === user?.uid) return;

// //                             const msgTime = msg.createdAt?.seconds ? msg.createdAt.seconds * 1000 : 0;
// //                             const channelId = msg.channelId;
// //                             if (!channelId) return;

// //                             if (msgTime > getStoredTimestamp(channelId)) {
// //                                 totalUnread++;
// //                             }
// //                         });

// //                         setGlobalUnreadCommunityCount(totalUnread);
// //                     },
// //                     (err) => {
// //                         console.warn('[ViewPortfolio] Community messages listener notice:', err.message);
// //                     }
// //                 );
// //             },
// //             (err) => {
// //                 console.warn('[ViewPortfolio] Community channels listener notice:', err.message);
// //             }
// //         );

// //         return () => {
// //             unsubChannels();
// //             if (unsubMessages) unsubMessages();
// //         };
// //     }, [enrollment?.cohortId, targetCohortId, user?.uid, user?.role]);

// //     // 🚀 STRICT COHORT-ISOLATED SUBMISSION LOADING ENGINE
// //     useEffect(() => {
// //         let mounted = true;
// //         if (!enrollment || !enrollment.idNumber) return;

// //         const loadSubmissions = async () => {
// //             setLoadingSubmissions(true);

// //             try {
// //                 const subRef = collection(db, 'learner_submissions');
// //                 const targetHumanId = enrollment.learnerId || enrollment.id;
// //                 const targetAuthUid = enrollment.authUid || targetHumanId;
// //                 const activeCohortId = targetCohortId || enrollment.cohortId;

// //                 let subs: LearnerSubmission[] = [];

// //                 try {
// //                     let mergedDocs = new Map();

// //                     if (user?.role === 'learner') {
// //                         const snap = await getDocs(query(subRef, where('authUid', '==', user.uid)));
// //                         snap.docs.forEach(d => mergedDocs.set(d.id, d));
// //                     } else {
// //                         const [authSnap, idSnap] = await Promise.all([
// //                             getDocs(query(subRef, where('authUid', '==', targetAuthUid))),
// //                             getDocs(query(subRef, where('learnerId', '==', targetHumanId)))
// //                         ]);
// //                         authSnap.docs.forEach(d => mergedDocs.set(d.id, d));
// //                         idSnap.docs.forEach(d => mergedDocs.set(d.id, d));
// //                     }

// //                     subs = Array.from(mergedDocs.values())
// //                         .map(d => ({ id: d.id, ...d.data() } as LearnerSubmission))
// //                         .filter(s => {
// //                             if (!activeCohortId) return true;
// //                             return s.cohortId === activeCohortId;
// //                         });

// //                     const deduplicatedMap = new Map<string, LearnerSubmission>();
// //                     subs.forEach(sub => {
// //                         const dedupKey = `${sub.cohortId || activeCohortId}_${sub.assessmentId}`;
// //                         const existing = deduplicatedMap.get(dedupKey);
// //                         if (!existing) {
// //                             deduplicatedMap.set(dedupKey, sub);
// //                         } else {
// //                             const statusWeights: Record<string, number> = { 'not_started': 0, 'in_progress': 1, 'missed': 2, 'violation': 2, 'returned': 3, 'submitted': 4, 'facilitator_reviewed': 5, 'graded': 6, 'moderated': 7 };
// //                             const currWeight = statusWeights[sub.status] || 0;
// //                             const existWeight = statusWeights[existing.status] || 0;
// //                             if (currWeight > existWeight) {
// //                                 deduplicatedMap.set(dedupKey, sub);
// //                             }
// //                         }
// //                     });

// //                     subs = Array.from(deduplicatedMap.values());

// //                 } catch (queryErr) { }

// //                 const activeAssessments = new Map();
// //                 const draftAssessmentIds = new Set();

// //                 const newSurveyMap = new Map<string, string>();

// //                 try {
// //                     if (activeCohortId) {
// //                         const assessmentsSnap = await getDocs(collection(db, 'assessments'));
// //                         assessmentsSnap.forEach(docSnap => {
// //                             const assData = docSnap.data();

// //                             if (assData.surveyId) {
// //                                 newSurveyMap.set(docSnap.id, assData.surveyId);
// //                             }

// //                             const belongsToCohort = (assData.cohortIds && Array.isArray(assData.cohortIds) && assData.cohortIds.includes(activeCohortId)) ||
// //                                 (assData.cohortId === activeCohortId);

// //                             if (belongsToCohort) {
// //                                 if (assData.status === 'active' || assData.status === 'scheduled' || assData.status === 'upcoming') {
// //                                     activeAssessments.set(docSnap.id, assData);
// //                                 } else if (assData.status === 'draft') {
// //                                     draftAssessmentIds.add(docSnap.id);
// //                                 }
// //                             }
// //                         });
// //                     }
// //                 } catch (e) { }

// //                 setAssessmentSurveyMap(newSurveyMap);

// //                 subs = subs.map(sub => {
// //                     const matchingAss = activeAssessments.get(sub.assessmentId);
// //                     if (matchingAss) {
// //                         return {
// //                             ...sub,
// //                             isScheduled: matchingAss.isScheduled || matchingAss.status === 'scheduled',
// //                             scheduledDate: matchingAss.scheduledDate || null,
// //                             timeLimit: matchingAss.moduleInfo?.timeLimit || sub.timeLimit || 0,
// //                             surveyId: matchingAss.surveyId || sub.surveyId,
// //                             isBootcamp: matchingAss.isBootcamp || sub.isBootcamp || false,
// //                             framework: matchingAss.framework || sub.framework || (matchingAss.isBootcamp ? 'secam' : 'qcto')
// //                         };
// //                     }
// //                     return sub;
// //                 });

// //                 try {
// //                     if (activeCohortId && activeAssessments.size > 0 && user?.role !== 'learner') {
// //                         const batch = writeBatch(db);
// //                         let batchCount = 0;

// //                         subs = subs.filter(sub => {
// //                             if (draftAssessmentIds.has(sub.assessmentId) && sub.status === 'not_started') {
// //                                 batch.delete(doc(db, 'learner_submissions', sub.id));
// //                                 batchCount++;
// //                                 return false;
// //                             }
// //                             return true;
// //                         });

// //                         const existingAssIds = new Set(subs.map(s => s.assessmentId));

// //                         for (const [astId, assData] of activeAssessments.entries()) {
// //                             if (!existingAssIds.has(astId)) {
// //                                 const sid = `${activeCohortId}_${targetHumanId}_${astId}`;
// //                                 const newSub = {
// //                                     learnerId: targetHumanId,
// //                                     enrollmentId: enrollment.enrollmentId || enrollment.id,
// //                                     authUid: targetAuthUid,
// //                                     qualificationName: enrollment.qualification?.name || matchingProgramme?.name || "",
// //                                     assessmentId: astId,
// //                                     cohortId: activeCohortId,
// //                                     title: assData.title,
// //                                     type: assData.type || 'formative',
// //                                     moduleType: assData.moduleType || 'knowledge',
// //                                     status: assData.status === 'upcoming' ? 'upcoming' : 'not_started',
// //                                     assignedAt: new Date().toISOString(),
// //                                     marks: 0,
// //                                     totalMarks: assData.totalMarks || 0,
// //                                     moduleNumber: assData.moduleInfo?.moduleNumber || "",
// //                                     timeLimit: assData.moduleInfo?.timeLimit || 0,
// //                                     isScheduled: assData.isScheduled || assData.status === 'scheduled' || false,
// //                                     scheduledDate: assData.scheduledDate || null,
// //                                     surveyId: assData.surveyId || null,
// //                                     isBootcamp: assData.isBootcamp || false,
// //                                     framework: assData.framework || (assData.isBootcamp ? 'secam' : 'qcto'),
// //                                     createdAt: new Date().toISOString(),
// //                                     createdBy: "System_AutoHydration"
// //                                 };

// //                                 batch.set(doc(db, "learner_submissions", sid), newSub);
// //                                 subs.push({ id: sid, ...newSub } as LearnerSubmission);
// //                                 batchCount++;
// //                             }
// //                         }

// //                         if (batchCount > 0) {
// //                             await batch.commit();
// //                         }
// //                     } else if (activeCohortId && activeAssessments.size > 0 && user?.role === 'learner') {
// //                         // Learner role: show virtual not_started entries in memory without batch-deleting or writing
// //                         subs = subs.filter(sub => !(draftAssessmentIds.has(sub.assessmentId) && sub.status === 'not_started'));
// //                         const existingAssIds = new Set(subs.map(s => s.assessmentId));

// //                         for (const [astId, assData] of activeAssessments.entries()) {
// //                             if (!existingAssIds.has(astId)) {
// //                                 const sid = `${activeCohortId}_${targetHumanId}_${astId}`;
// //                                 subs.push({
// //                                     id: sid,
// //                                     learnerId: targetHumanId,
// //                                     enrollmentId: enrollment.enrollmentId || enrollment.id,
// //                                     authUid: targetAuthUid,
// //                                     qualificationName: enrollment.qualification?.name || matchingProgramme?.name || "",
// //                                     assessmentId: astId,
// //                                     cohortId: activeCohortId,
// //                                     title: assData.title,
// //                                     type: assData.type || 'formative',
// //                                     moduleType: assData.moduleType || 'knowledge',
// //                                     status: assData.status === 'upcoming' ? 'upcoming' : 'not_started',
// //                                     assignedAt: new Date().toISOString(),
// //                                     marks: 0,
// //                                     totalMarks: assData.totalMarks || 0,
// //                                     moduleNumber: assData.moduleInfo?.moduleNumber || "",
// //                                     timeLimit: assData.moduleInfo?.timeLimit || 0,
// //                                     isScheduled: assData.isScheduled || assData.status === 'scheduled' || false,
// //                                     scheduledDate: assData.scheduledDate || null,
// //                                     surveyId: assData.surveyId || null,
// //                                     isBootcamp: assData.isBootcamp || false,
// //                                     framework: assData.framework || (assData.isBootcamp ? 'secam' : 'qcto')
// //                                 } as LearnerSubmission);
// //                             }
// //                         }
// //                     }
// //                 } catch (hydrationError) { }

// //                 try {
// //                     const logTargetId = enrollment.idNumber || targetHumanId;
// //                     const logsRef = collection(db, 'workplace_logs');
// //                     const logsQuery = query(logsRef, where('learnerId', '==', logTargetId));
// //                     const logsSnap = await getDocs(logsQuery);

// //                     if (!logsSnap.empty) {
// //                         let mappedLogs: LearnerSubmission[] = logsSnap.docs.map(docSnap => {
// //                             const data = docSnap.data();

// //                             let mappedStatus: LearnerSubmission['status'] = 'submitted';
// //                             if (data.status === 'Approved') mappedStatus = 'facilitator_reviewed';
// //                             if (data.status === 'Rejected') mappedStatus = 'returned';
// //                             if (data.status === 'Draft') mappedStatus = 'in_progress';

// //                             return {
// //                                 id: docSnap.id,
// //                                 assessmentId: data.workActivityCode || `log-${docSnap.id}`,
// //                                 learnerId: data.learnerId || targetHumanId,
// //                                 enrollmentId: enrollment.enrollmentId || enrollment.id,
// //                                 authUid: targetAuthUid,
// //                                 cohortId: data.cohortId,
// //                                 title: data.topicTitle || data.workActivityLabel || 'Workplace Log Entry',
// //                                 type: 'Logbook',
// //                                 status: mappedStatus,
// //                                 assignedAt: data.createdAt || new Date().toISOString(),
// //                                 marks: data.totalHours || 0,
// //                                 totalMarks: 8,
// //                                 moduleNumber: data.workActivityCode || 'Workplace',
// //                                 moduleType: 'workplace',
// //                                 isScheduled: false,
// //                                 facilitatorName: data.mentorId ? 'Mentor Assigned' : 'Unassigned',
// //                                 rawLogData: { id: docSnap.id, ...data }
// //                             } as LearnerSubmission & { rawLogData?: any };
// //                         });

// //                         if (activeCohortId) {
// //                             mappedLogs = mappedLogs.filter(log => log.cohortId === activeCohortId);
// //                         }

// //                         subs = [...subs, ...mappedLogs];
// //                     }
// //                 } catch (logErr) { }

// //                 if (mounted) {
// //                     setSubmissions(subs.sort((a, b) => new Date(b.assignedAt).getTime() - new Date(a.assignedAt).getTime()));
// //                     setLoadingSubmissions(false);
// //                 }

// //             } catch (err) {
// //                 if (mounted) setLoadingSubmissions(false);
// //             }
// //         };

// //         loadSubmissions();

// //         return () => { mounted = false; };
// //     }, [enrollment, matchingProgramme, targetCohortId, user?.uid, user?.role]);

// //     useEffect(() => {
// //         setCurrentPage(1);
// //     }, [activeTab, searchTerm, statusFilter]);

// //     // ─── 3. PIPELINE AND FILTER MEMOS ───
// //     const pipelineStats = useMemo(() => {
// //         const total = submissions.length;
// //         if (total === 0) return { total: 0, submitted: 0, facReviewed: 0, graded: 0, moderated: 0 };
// //         return {
// //             total,
// //             submitted: submissions.filter(s => !['not_started', 'in_progress', 'missed', 'violation'].includes(s.status)).length,
// //             facReviewed: submissions.filter(s => ['facilitator_reviewed', 'graded', 'moderated', 'appealed', 'returned'].includes(s.status)).length,
// //             graded: submissions.filter(s => ['graded', 'moderated', 'appealed'].includes(s.status)).length,
// //             moderated: submissions.filter(s => s.status === 'moderated').length,
// //         };
// //     }, [submissions]);

// //     // 🚀 COMPETENCY SUMMARY DISTRIBUTION MEMO
// //     const competencySummary = useMemo(() => {
// //         let competent = 0;
// //         let highlyCompetent = 0;
// //         let developing = 0;
// //         let nyc = 0;
// //         let pendingAss = 0;
// //         let activeRemediation = 0;

// //         submissions.forEach(sub => {
// //             const comp = String(sub.competency || '').toUpperCase();
// //             const isFinal = ['graded', 'moderated', 'appealed'].includes(sub.status);

// //             const pct = sub.totalMarks > 0 ? ((sub.marks || 0) / sub.totalMarks) * 100 : 0;
// //             const isFormativeAutoPass = String(sub.type || '').toLowerCase().includes('formative') && pct >= 80;
// //             const isFormativeAutoFail = String(sub.type || '').toLowerCase().includes('formative') && pct < 80 && !['C', 'HC', '3', '4'].includes(comp);

// //             if (isFinal) {
// //                 if (comp === 'HC' || comp === '4') highlyCompetent++;
// //                 else if (comp === 'C' || comp === '3' || isFormativeAutoPass) competent++;
// //                 else if (comp === 'DEV' || comp === '2') developing++;
// //                 else if (comp === 'NYC' || comp === '1' || isFormativeAutoFail) nyc++;
// //                 else competent++;
// //             } else if (['submitted', 'facilitator_reviewed', 'awaiting_learner_signoff'].includes(sub.status)) {
// //                 pendingAss++;
// //             }

// //             if ((sub.attemptNumber || 1) > 1 || sub.latestCoachingLog || sub.status === 'returned') {
// //                 activeRemediation++;
// //             }
// //         });

// //         const totalCompetent = competent + highlyCompetent;
// //         const totalReassessmentDue = developing + nyc;

// //         return { competent, highlyCompetent, developing, nyc, totalCompetent, totalReassessmentDue, pendingAss, activeRemediation };
// //     }, [submissions]);

// //     const filteredSubmissions = useMemo(() => {
// //         let filtered = submissions.filter(sub => {
// //             if (activeTab === 'overview') return true;
// //             const isPracticeActivity = INFORMAL_TYPES.includes(String(sub.type || '').toLowerCase());
// //             if (activeTab === 'other') return isPracticeActivity;
// //             return (sub.moduleType || 'knowledge') === activeTab && !isPracticeActivity;
// //         });

// //         if (searchTerm) {
// //             const term = searchTerm.toLowerCase();
// //             filtered = filtered.filter(sub =>
// //                 String(sub.title || '').toLowerCase().includes(term) ||
// //                 String(sub.moduleNumber || '').toLowerCase().includes(term) ||
// //                 String(sub.type || '').toLowerCase().includes(term) ||
// //                 String(sub.facilitatorName || '').toLowerCase().includes(term)
// //             );
// //         }

// //         if (statusFilter !== 'all') {
// //             filtered = filtered.filter(sub => {
// //                 const comp = String(sub.competency || '').toUpperCase();
// //                 const pct = sub.totalMarks > 0 ? ((sub.marks || 0) / sub.totalMarks) * 100 : 0;
// //                 const isFormativeAutoPass = String(sub.type || '').toLowerCase().includes('formative') && pct >= 80;
// //                 const isFormativeAutoFail = String(sub.type || '').toLowerCase().includes('formative') && pct < 80 && !['C', 'HC', '3', '4'].includes(comp);

// //                 if (statusFilter === 'competent') return ['graded', 'moderated', 'appealed'].includes(sub.status) && (['C', 'HC', '3', '4'].includes(comp) || isFormativeAutoPass);
// //                 if (statusFilter === 'reassessment_due') return (['graded', 'moderated', 'appealed'].includes(sub.status) && (['NYC', 'DEV', '1', '2'].includes(comp) || isFormativeAutoFail)) || sub.status === 'returned';
// //                 if (statusFilter === 'nyc') return ['graded', 'moderated', 'appealed'].includes(sub.status) && (['NYC', '1'].includes(comp) || isFormativeAutoFail);
// //                 if (statusFilter === 'pending') return ['submitted', 'facilitator_reviewed', 'graded'].includes(sub.status);
// //                 if (statusFilter === 'active') return ['in_progress', 'not_started'].includes(sub.status);
// //                 if (statusFilter === 'missed') return sub.status === 'missed';
// //                 if (statusFilter === 'violation') return sub.status === 'violation';
// //                 return sub.status === statusFilter;
// //             });
// //         }

// //         filtered.sort((a, b) => {
// //             let comparison = 0;
// //             switch (sortBy) {
// //                 case 'module':
// //                     comparison = String(a.moduleNumber || 'ZZZ').localeCompare(String(b.moduleNumber || 'ZZZ'));
// //                     break;
// //                 case 'date':
// //                     comparison = new Date(b.assignedAt).getTime() - new Date(a.assignedAt).getTime();
// //                     break;
// //                 case 'title':
// //                     comparison = String(a.title || '').localeCompare(String(b.title || ''));
// //                     break;
// //                 case 'status': {
// //                     const statusOrder = ['not_started', 'in_progress', 'submitted', 'facilitator_reviewed', 'graded', 'moderated', 'appealed', 'missed', 'violation'];
// //                     comparison = statusOrder.indexOf(a.status) - statusOrder.indexOf(b.status);
// //                     break;
// //                 }
// //             }
// //             return sortOrder === 'asc' ? comparison * -1 : comparison;
// //         });

// //         return filtered;
// //     }, [submissions, activeTab, searchTerm, statusFilter, sortBy, sortOrder]);

// //     const totalPages = useMemo(() => Math.ceil(filteredSubmissions.length / itemsPerPage), [filteredSubmissions.length]);

// //     const paginatedSubmissions = useMemo(() => {
// //         return filteredSubmissions.slice(
// //             (currentPage - 1) * itemsPerPage,
// //             currentPage * itemsPerPage
// //         );
// //     }, [filteredSubmissions, currentPage]);

// //     const executeRemediation = async (date: string, notes: string) => {
// //         if (!remediationTarget) return;
// //         const s = remediationTarget;
// //         setRemediationTarget(null);
// //         try {
// //             const timestampIso = new Date().toISOString();

// //             // 1. Sanitize snapshot to prevent Firestore undefined value errors
// //             const historySnapshot = JSON.parse(JSON.stringify({
// //                 ...s,
// //                 archivedAt: timestampIso,
// //                 snapshotReason: 'Remediation requested after NYC outcome',
// //                 coachingLog: {
// //                     date: date,
// //                     notes: notes.trim(),
// //                     facilitatorId: user?.uid || 'system',
// //                     facilitatorName: user?.fullName || 'Facilitator',
// //                     acknowledged: true,
// //                     acknowledgedAt: timestampIso
// //                 }
// //             }));

// //             const historyRef = doc(collection(db, 'learner_submissions', s.id, 'history'));
// //             await setDoc(historyRef, historySnapshot);

// //             // 2. Reset the main document so learner goes back to the Gate briefing screen
// //             await updateDoc(doc(db, 'learner_submissions', s.id), {
// //                 status: 'not_started',
// //                 startedAt: deleteField(),
// //                 competency: deleteField(),
// //                 grading: deleteField(),
// //                 moderation: deleteField(),
// //                 submittedAt: deleteField(),
// //                 learnerDeclaration: deleteField(),
// //                 coachingRequested: deleteField(),
// //                 coachingRequestedAt: deleteField(),
// //                 isTerminated: deleteField(),
// //                 terminatedAt: deleteField(),
// //                 terminationReason: deleteField(),
// //                 invigilationBreached: deleteField(),
// //                 isMissed: deleteField(),
// //                 missedAt: deleteField(),
// //                 timeExpired: deleteField(),
// //                 hasOverride: true,
// //                 overrideUnlock: true,
// //                 attemptNumber: (s.attemptNumber || 1) + 1,
// //                 remediationDate: date,
// //                 remediationNotes: notes,
// //                 remediatedBy: user?.uid,
// //                 remediatedAt: timestampIso,
// //                 latestCoachingLog: {
// //                     date: date,
// //                     notes: notes.trim(),
// //                     facilitatorId: user?.uid || 'system',
// //                     facilitatorName: user?.fullName || 'Facilitator',
// //                     acknowledged: false
// //                 }
// //             });

// //             // 🚀 3. BIDIRECTIONAL SYNC: Find and update open coaching session in coaching_sessions collection
// //             try {
// //                 const targetLearnerId = s.learnerId || s.authUid;
// //                 if (targetLearnerId && s.assessmentId) {
// //                     const sessionQ = query(
// //                         collection(db, 'coaching_sessions'),
// //                         where('learnerId', '==', targetLearnerId),
// //                         where('assessmentId', '==', s.assessmentId)
// //                     );
// //                     let sessionSnap = await getDocs(sessionQ);

// //                     if (sessionSnap.empty && s.authUid) {
// //                         const sessionQAuth = query(
// //                             collection(db, 'coaching_sessions'),
// //                             where('learnerId', '==', s.authUid),
// //                             where('assessmentId', '==', s.assessmentId)
// //                         );
// //                         sessionSnap = await getDocs(sessionQAuth);
// //                     }

// //                     for (const sessionDoc of sessionSnap.docs) {
// //                         const sessionData = sessionDoc.data();
// //                         if (sessionData.status !== 'completed' && sessionData.status !== 'cancelled') {
// //                             await updateDoc(doc(db, 'coaching_sessions', sessionDoc.id), {
// //                                 notes: notes.trim(),
// //                                 status: 'completed',
// //                                 completedAt: timestampIso
// //                             });
// //                         }
// //                     }
// //                 }
// //             } catch (syncErr) {
// //                 console.warn("Coaching session sync handled error:", syncErr);
// //             }

// //             // 4. Update local state
// //             setSubmissions(p => p.map(x => x.id === s.id ? {
// //                 ...x,
// //                 status: 'not_started',
// //                 competency: undefined,
// //                 coachingRequested: undefined,
// //                 coachingRequestedAt: undefined,
// //                 attemptNumber: (x.attemptNumber || 1) + 1,
// //                 latestCoachingLog: {
// //                     date: date,
// //                     notes: notes.trim(),
// //                     facilitatorId: user?.uid || 'system',
// //                     facilitatorName: user?.fullName || 'Facilitator',
// //                     acknowledged: false
// //                 }
// //             } : x));

// //             toast.success("Workbook unlocked for next attempt!");
// //         } catch (err: any) {
// //             console.error("Remediation execution failed:", err);
// //             toast.error("Failed to unlock workbook: " + (err.message || "Unknown error"));
// //         }
// //     };

// //     const handleTriggerCompiledModulePrint = async (moduleCode: string, logsList: any[]) => {
// //         try {
// //             setIsCompilingPrint(true);

// //             const chronologicalLogs = [...logsList].sort((a, b) =>
// //                 new Date(a.dateString || 0).getTime() - new Date(b.dateString || 0).getTime()
// //             );
// //             const lastApprovedLog = [...chronologicalLogs].reverse().find(l => l.status === 'Approved');
// //             const targetLog = lastApprovedLog || chronologicalLogs[chronologicalLogs.length - 1] || {};

// //             const linkedBlueprintModule = (matchingProgramme?.workExperienceModules || []).find(
// //                 (m: any) => (m.code === moduleCode || m.name === moduleCode)
// //             );
// //             const verifiedModuleTopics = linkedBlueprintModule?.topics || [];

// //             let resolvedLearnerSig = targetLog.learnerSignatureUrl || targetLog.signatureUrl || targetLog.learnerSignature || targetLog.signature || '';
// //             const targetLearnerId = targetLog.learnerId || enrollment?.idNumber;

// //             if (!resolvedLearnerSig && targetLearnerId) {
// //                 try {
// //                     const learnerQuery = query(collection(db, 'users'), where('idNumber', '==', String(targetLearnerId).trim()), limit(1));
// //                     const querySnapshot = await getDocs(learnerQuery);
// //                     if (!querySnapshot.empty) {
// //                         resolvedLearnerSig = querySnapshot.docs[0].data().signatureUrl || '';
// //                     }
// //                 } catch (e) { }
// //             }

// //             let resolvedMentorSig = targetLog.mentorSignatureUrl || '';
// //             let resolvedMentorName = targetLog.mentorName || 'Assigned Workplace Mentor';
// //             let resolvedEmployerId = targetLog.employerId || null;

// //             if (!resolvedMentorSig && (targetLog.mentorEmail || targetLog.processedBy)) {
// //                 const targetEmail = String(targetLog.mentorEmail || targetLog.processedBy || '').toLowerCase().trim();
// //                 if (targetEmail) {
// //                     try {
// //                         const sigDoc = await getDoc(doc(db, 'mentor_signatures', targetEmail));
// //                         if (sigDoc.exists()) resolvedMentorSig = sigDoc.data().signatureUrl || '';
// //                     } catch (e) { }
// //                 }
// //             }

// //             if (targetLog.mentorId) {
// //                 try {
// //                     const profile = await getDoc(doc(db, 'users', targetLog.mentorId));
// //                     if (profile.exists()) {
// //                         const data = profile.data();
// //                         resolvedMentorName = data.fullName || `${data.firstName || ''} ${data.lastName || ''}`.trim();
// //                         if (!resolvedMentorSig) {
// //                             resolvedMentorSig = data.signatureUrl || data.existingSignatureUrl || '';
// //                         }
// //                         if (data.employerId) {
// //                             resolvedEmployerId = data.employerId;
// //                         }
// //                     }
// //                 } catch (e) { }
// //             }

// //             let resolvedAssessorSig = targetLog.assessorSignatureUrl || '';
// //             let resolvedAssessorName = targetLog.assessorName || 'Unassigned Assessor';
// //             const targetAssessorId = targetLog.assessorId || targetLog.reviewerId;

// //             if (targetAssessorId && !resolvedAssessorSig) {
// //                 try {
// //                     const profile = await getDoc(doc(db, 'users', targetAssessorId));
// //                     if (profile.exists()) {
// //                         const data = profile.data();
// //                         resolvedAssessorName = data.fullName || `${data.firstName || ''} ${data.lastName || ''}`.trim();
// //                         resolvedAssessorSig = data.signatureUrl || '';
// //                     }
// //                 } catch (e) { }
// //             }

// //             let finalEmployerDetails = activeEmployerDetails;

// //             if (resolvedEmployerId) {
// //                 let matchedEmployer = employers?.find((e: any) => e.id === resolvedEmployerId);

// //                 if (!matchedEmployer) {
// //                     try {
// //                         const empDoc = await getDoc(doc(db, 'employers', resolvedEmployerId));
// //                         if (empDoc.exists()) {
// //                             matchedEmployer = { id: empDoc.id, ...empDoc.data() };
// //                         }
// //                     } catch (e) { }
// //                 }

// //                 if (matchedEmployer) {
// //                     finalEmployerDetails = {
// //                         companyName: matchedEmployer.name || 'Registered Host Employer',
// //                         address: matchedEmployer.physicalAddress || 'Address missing in system',
// //                         workTelephone: matchedEmployer.contactPhone || 'Phone unlisted',
// //                         email: matchedEmployer.contactEmail || 'Email unlisted'
// //                     };
// //                 }
// //             }

// //             setBulkPrintPayload({
// //                 moduleCode,
// //                 moduleTopics: verifiedModuleTopics,
// //                 logs: logsList,
// //                 mentorName: resolvedMentorName,
// //                 assessorName: resolvedAssessorName,
// //                 learnerSig: resolvedLearnerSig,
// //                 mentorSig: resolvedMentorSig,
// //                 assessorSig: resolvedAssessorSig,
// //                 employerDetails: finalEmployerDetails
// //             });

// //             setTimeout(() => {
// //                 window.print();
// //                 setBulkPrintPayload(null);
// //                 setIsCompilingPrint(false);
// //             }, 1200);

// //         } catch (err) {
// //             setIsCompilingPrint(false);
// //         }
// //     };

// //     // 🚀 DYNAMIC COMPETENCY & RE-ASSESSMENT BADGE GENERATOR
// //     const getStatusBadge = (sub: LearnerSubmission) => {
// //         const baseStyle: React.CSSProperties = { display: 'inline-flex', alignItems: 'center', gap: '4px', padding: '4px 8px', borderRadius: '4px', fontSize: '0.7rem', fontWeight: 700, border: 'none', textTransform: 'uppercase' };

// //         if (sub.status === 'appealed' || sub.appeal?.status === 'pending') {
// //             return <span className="mlab-badge" style={{ ...baseStyle, background: '#fef3c7', color: '#92400e', border: '1px solid #fde68a' }}><AlertTriangle size={12} /> Appeal Pending</span>;
// //         }

// //         const role = user?.role || 'learner';
// //         const isWorkplace = sub.moduleType === 'workplace';
// //         const comp = String(sub.competency || '').toUpperCase();
// //         const isAttemptedAgain = (sub.attemptNumber || 1) > 1;

// //         const pct = sub.totalMarks > 0 ? ((sub.marks || 0) / sub.totalMarks) * 100 : 0;
// //         const isFormativeAutoPass = String(sub.type || '').toLowerCase().includes('formative') && pct >= 80;
// //         const isFormativeAutoFail = String(sub.type || '').toLowerCase().includes('formative') && pct < 80 && !['C', 'HC', '3', '4'].includes(comp);

// //         switch (sub.status) {
// //             case 'moderated':
// //             case 'graded':
// //                 if (comp === 'HC' || comp === '4') {
// //                     return <span className="mlab-badge" style={{ ...baseStyle, background: '#dcfce7', color: '#15803d', border: '1px solid #86efac' }}><Sparkles size={12} /> L4: Highly Competent</span>;
// //                 }
// //                 if (comp === 'C' || comp === '3' || isFormativeAutoPass || (!sub.competency && sub.status === 'moderated')) {
// //                     return <span className="mlab-badge" style={{ ...baseStyle, background: '#dcfce7', color: '#166534', border: '1px solid #bbf7d0' }}><Award size={12} /> Competent (C)</span>;
// //                 }
// //                 if (comp === 'DEV' || comp === '2') {
// //                     return <span className="mlab-badge" style={{ ...baseStyle, background: '#fff7ed', color: '#c2410c', border: '1px solid #fed7aa' }}><RefreshCw size={12} /> L2: Developing (Re-assessment Due)</span>;
// //                 }
// //                 if (comp === 'NYC' || comp === '1' || isFormativeAutoFail) {
// //                     return <span className="mlab-badge" style={{ ...baseStyle, background: '#fee2e2', color: '#b91c1c', border: '1px solid #fecaca' }}><AlertCircle size={12} /> NYC (Re-assessment Due)</span>;
// //                 }
// //                 return <span className="mlab-badge" style={{ ...baseStyle, background: '#dcfce7', color: '#166534', border: '1px solid #bbf7d0' }}><Award size={12} /> Competent (C)</span>;

// //             case 'facilitator_reviewed':
// //                 if (role === 'assessor') return <span className="mlab-badge" style={{ ...baseStyle, background: '#fee2e2', color: '#b91c1c', border: '1px solid #fecaca' }}><Award size={12} /> Ready for Grading</span>;
// //                 if (role === 'admin' || role === 'moderator') return <span className="mlab-badge" style={{ ...baseStyle, background: '#fee2e2', color: '#b91c1c', border: '1px solid #fecaca' }}><Clock size={12} /> Awaiting Grading</span>;
// //                 return <span className="mlab-badge" style={{ ...baseStyle, background: '#f3e8ff', color: '#6d28d9', border: '1px solid #e9d5ff' }}><Eye size={12} /> {isWorkplace ? 'Verified' : 'Pre-Marked'}</span>;

// //             case 'awaiting_learner_signoff':
// //                 if (role === 'learner') return <span className="mlab-badge" style={{ ...baseStyle, background: '#ffedd5', color: '#c2410c', border: '1px solid #fed7aa' }}><Edit3 size={12} /> Action Required</span>;
// //                 return <span className="mlab-badge" style={{ ...baseStyle, background: '#f8fafc', color: '#475569', border: '1px solid #e2e8f0' }}><Clock size={12} /> Awaiting Sign-off</span>;

// //             case 'returned':
// //                 if (role === 'learner') return <span className="mlab-badge" style={{ ...baseStyle, background: '#fee2e2', color: '#b91c1c', border: '1px solid #fecaca' }}><AlertCircle size={12} /> Revision Required</span>;
// //                 return <span className="mlab-badge" style={{ ...baseStyle, background: '#f1f5f9', color: '#475569', border: '1px solid #e2e8f0' }}><RotateCcw size={12} /> Returned for Revision</span>;

// //             case 'submitted':
// //                 if (role === 'facilitator') return <span className="mlab-badge" style={{ ...baseStyle, background: '#e0e7ff', color: '#1d4ed8', border: '1px solid #bfdbfe' }}><Eye size={12} /> Awaiting Pre-Marking</span>;
// //                 if (role === 'mentor') return <span className="mlab-badge" style={{ ...baseStyle, background: '#e0e7ff', color: '#1d4ed8', border: '1px solid #bfdbfe' }}><ShieldCheck size={12} /> Awaiting Verification</span>;
// //                 if (role === 'admin' || role === 'assessor') return <span className="mlab-badge" style={{ ...baseStyle, background: '#e0e7ff', color: '#1d4ed8', border: '1px solid #bfdbfe' }}><Clock size={12} /> Awaiting Facilitator</span>;
// //                 return <span className="mlab-badge" style={{ ...baseStyle, background: '#dcfce7', color: '#166534', border: '1px solid #bbf7d0' }}><CheckCircle size={12} /> Submitted</span>;

// //             case 'in_progress':
// //                 return (
// //                     <span className="mlab-badge" style={{ ...baseStyle, background: isAttemptedAgain ? '#ffedd5' : '#dbeafe', color: isAttemptedAgain ? '#c2410c' : '#1e40af', border: isAttemptedAgain ? '1px solid #fed7aa' : '1px solid #bfdbfe' }}>
// //                         <Edit3 size={12} /> {isAttemptedAgain ? `Re-assessment Active (Att. #${sub.attemptNumber})` : 'In Progress'}
// //                     </span>
// //                 );

// //             case 'not_started':
// //                 if (isAttemptedAgain) {
// //                     return <span className="mlab-badge" style={{ ...baseStyle, background: '#fef3c7', color: '#b45309', border: '1px solid #fde68a' }}><RefreshCw size={12} /> Re-assessment Unlocked (Att. #{sub.attemptNumber})</span>;
// //                 }
// //                 return <span className="mlab-badge" style={{ ...baseStyle, background: '#f8fafc', color: '#64748b', border: '1px solid #cbd5e1' }}><BookOpen size={12} /> Not Started</span>;

// //             case 'missed':
// //                 return <span className="mlab-badge" style={{ ...baseStyle, background: '#fee2e2', color: '#991b1b', border: '1px solid #fecaca' }}><AlertTriangle size={12} /> Missed</span>;

// //             case 'violation':
// //                 return <span className="mlab-badge" style={{ ...baseStyle, background: '#fee2e2', color: '#991b1b', border: '1px solid #fecaca' }}><ShieldAlert size={12} /> Violation</span>;

// //             default:
// //                 if (sub.status === 'upcoming') {
// //                     return <span className="mlab-badge" style={{ ...baseStyle, background: '#fffbeb', color: '#b45309', border: '1px solid #fde68a' }}><Lock size={12} /> Coming Soon</span>;
// //                 }
// //                 return <span className="mlab-badge" style={{ ...baseStyle, background: '#f8fafc', color: '#64748b', border: '1px solid #cbd5e1' }}><BookOpen size={12} /> Not Started</span>;
// //         }
// //     };

// //     const renderPipelineBar = (label: string, value: number, total: number, variant: string) => {
// //         const pct = total > 0 ? Math.round((value / total) * 100) : 0;
// //         return (
// //             <div className="vp-pipeline-item" key={label}>
// //                 <div className="vp-pipeline-header">
// //                     <span className="vp-pipeline-label">{label}</span>
// //                     <span className="vp-pipeline-stat">{value}/{total} ({pct}%)</span>
// //                 </div>
// //                 <div className="vp-pipeline-track">
// //                     <div className={`vp-pipeline-fill vp-pipeline-fill--${variant}`} style={{ width: `${pct}%` }} />
// //                 </div>
// //             </div>
// //         );
// //     };

// //     const renderCurriculumGroup = (modules: any[] | undefined, typeLabel: string) => {
// //         if (!modules || modules.length === 0) return <p className="vp-curr-empty">No {typeLabel} modules defined.</p>;
// //         return (
// //             <ul className="vp-curr-list">
// //                 {modules.map((mod, idx) => {
// //                     const moduleSubs = submissions.filter(s => s.moduleNumber === mod.code || s.moduleNumber === mod.name);

// //                     let stateKey = 'pending';
// //                     if (moduleSubs.length > 0) {
// //                         const allDone = moduleSubs.every(s => ['graded', 'moderated', 'appealed'].includes(s.status));
// //                         stateKey = allDone ? 'done' : 'active';
// //                     }

// //                     return (
// //                         <li key={idx} className={`vp-curr-item vp-curr-item--${stateKey}`} style={{ flexDirection: 'column', alignItems: 'stretch', padding: '12px 16px' }}>
// //                             <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
// //                                 <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
// //                                     <div className="vp-curr-icon">
// //                                         {stateKey === 'done' ? <CheckCircle size={16} /> : stateKey === 'active' ? <Clock size={16} /> : <AlertCircle size={16} />}
// //                                     </div>
// //                                     <div className="vp-curr-info">
// //                                         <span className="vp-curr-code">{mod.code || `M${idx + 1}`}</span>
// //                                         <span className="vp-curr-name">{mod.name}</span>
// //                                     </div>
// //                                 </div>

// //                                 {moduleSubs.length === 0 && (
// //                                     <span className="mlab-badge mlab-badge--ghost" style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', padding: '4px 8px', borderRadius: '4px', fontSize: '0.75rem', fontWeight: 600, background: '#f8fafc', color: '#64748b', border: '1px dashed #cbd5e1' }}>Not Assigned</span>
// //                                 )}
// //                             </div>

// //                             {moduleSubs.length > 0 && (
// //                                 <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginTop: '12px', paddingLeft: '28px' }}>
// //                                     {moduleSubs.map(sub => (
// //                                         <div key={sub.id} style={{ display: 'flex', alignItems: 'center', gap: '8px', background: '#f8fafc', padding: '6px 10px', borderRadius: '6px', border: '1px solid #e2e8f0' }}>
// //                                             {getTypeBadge(sub.type)}
// //                                             {getStatusBadge(sub)}
// //                                         </div>
// //                                     ))}
// //                                 </div>
// //                             )}
// //                         </li>
// //                     );
// //                 })}
// //             </ul>
// //         );
// //     };

// //     const renderDocRow = (title: string, docType: string, url?: string) => (
// //         <div className="vp-doc-card" key={docType}>
// //             <div className="vp-doc-icon-wrap">
// //                 <div className={`vp-doc-icon ${url ? 'vp-doc-icon--success' : 'vp-doc-icon--missing'}`}>
// //                     <FileText size={20} />
// //                 </div>
// //             </div>
// //             <div className="vp-doc-info">
// //                 <h4 className="vp-doc-title">{title}</h4>
// //                 <span className={`vp-doc-status ${url ? 'vp-doc-status--success' : 'vp-doc-status--missing'}`}>
// //                     {url ? 'Verified & On File' : 'Document Missing'}
// //                 </span>
// //             </div>
// //             {url ? (
// //                 <a
// //                     href={url}
// //                     target="_blank"
// //                     rel="noreferrer"
// //                     className="mlab-btn mlab-btn--outline mlab-btn--sm"
// //                     style={{ color: 'var(--mlab-midnight, #073f4e)', textDecoration: 'none', border: '1px solid var(--mlab-border, #e2e8f0)' }}
// //                 >
// //                     <Eye size={14} /> View
// //                 </a>
// //             ) : (
// //                 <span className="vp-doc-pending">Pending Upload</span>
// //             )}
// //         </div>
// //     );

// //     const renderTableRow = (sub: LearnerSubmission, isGrouped: boolean) => {
// //         const comp = String(sub.competency || '').toUpperCase();
// //         const pct = sub.totalMarks > 0 ? ((sub.marks || 0) / sub.totalMarks) * 100 : 0;
// //         const isFormativeAutoFail = String(sub.type || '').toLowerCase().includes('formative') && pct < 80 && !['C', 'HC', '3', '4'].includes(comp);
// //         const isNYC = (sub.status === 'moderated' || sub.status === 'graded') && (['NYC', 'DEV', '1', '2'].includes(comp) || isFormativeAutoFail);
// //         const isMissed = sub.status === 'missed';
// //         const isViolation = sub.status === 'violation';
// //         const hasPendingAppeal = sub.status === 'appealed' || sub.appeal?.status === 'pending';
// //         const isScheduledForFuture = sub.isScheduled && sub.scheduledDate && new Date(sub.scheduledDate).getTime() > Date.now();

// //         // 🚀 POST-ASSESSMENT SURVEY INDICATOR EVALUATION
// //         const linkedSurveyId = sub.surveyId || assessmentSurveyMap.get(sub.assessmentId);
// //         const isSubmittedOrGraded = ['submitted', 'facilitator_reviewed', 'graded', 'moderated', 'returned', 'appealed'].includes(sub.status);
// //         const isSurveyPending = Boolean(linkedSurveyId && isSubmittedOrGraded && !completedSurveyIds.has(linkedSurveyId));

// //         return (
// //             <tr key={sub.id}>
// //                 <td style={isGrouped ? { paddingLeft: '2.5rem' } : {}}>
// //                     <div className="vp-assessment-cell">
// //                         <span className="vp-assessment-title" style={isGrouped ? { fontSize: '0.9rem' } : {}}>{sub.title}</span>

// //                         <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', marginTop: '6px' }}>
// //                             {sub.isScheduled && sub.scheduledDate && ['not_started', 'in_progress', 'missed', 'violation', 'upcoming'].includes(sub.status) ? (
// //                                 <span className="vp-assessment-meta" style={{ color: (sub.status === 'missed' || sub.status === 'violation') ? '#ef4444' : '#0284c7', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '4px' }}>
// //                                     <Clock size={12} />
// //                                     {isScheduledForFuture
// //                                         ? `Unlocks: ${moment(sub.scheduledDate).format('DD MMM YYYY [at] HH:mm')}`
// //                                         : `Scheduled: ${moment(sub.scheduledDate).format('DD MMM YYYY [at] HH:mm')}`}
// //                                 </span>
// //                             ) : (
// //                                 <span className="vp-assessment-meta">
// //                                     Assigned: {moment(sub.assignedAt).format('DD MMM YYYY')}
// //                                 </span>
// //                             )}

// //                             {(sub.timeLimit && sub.timeLimit > 0) ? (
// //                                 <span className="vp-assessment-meta" style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
// //                                     <Timer size={12} /> {sub.timeLimit} Min Limit
// //                                 </span>
// //                             ) : null}
// //                         </div>
// //                     </div>
// //                 </td>
// //                 {!isGrouped && (
// //                     <td>
// //                         <span style={{ fontFamily: 'var(--font-heading)', fontSize: '0.8rem', color: 'var(--mlab-green)', fontWeight: 600 }}>
// //                             {sub.moduleNumber || 'General'}
// //                         </span>
// //                     </td>
// //                 )}
// //                 <td>{getTypeBadge(sub.type)}</td>
// //                 <td>{getStatusBadge(sub)}</td>
// //                 <td style={{ fontFamily: 'var(--font-heading)', fontSize: '0.85rem' }}>
// //                     #{sub.attemptNumber || 1}
// //                 </td>
// //                 <td style={{ textAlign: 'right' }}>
// //                     <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '8px' }}>

// //                         {/* 🚀 POST-ASSESSMENT SURVEY INDICATOR BUTTON */}
// //                         {isSurveyPending && (
// //                             <button
// //                                 className="mlab-btn mlab-btn--sm"
// //                                 style={{
// //                                     background: '#fffbeb',
// //                                     color: '#b45309',
// //                                     border: '1px solid #fde68a',
// //                                     padding: '4px 8px',
// //                                     fontSize: '0.7rem',
// //                                     fontWeight: 700,
// //                                     display: 'inline-flex',
// //                                     alignItems: 'center',
// //                                     gap: '4px',
// //                                     borderRadius: 0,
// //                                     cursor: 'pointer'
// //                                 }}
// //                                 title="Post-Assessment Feedback Survey Pending"
// //                                 onClick={(e) => {
// //                                     e.stopPropagation();
// //                                     if (user?.role === 'learner') {
// //                                         setShowSurveyPlayerModal({
// //                                             surveyId: linkedSurveyId!,
// //                                             assessmentId: sub.assessmentId,
// //                                             cohortId: sub.cohortId,
// //                                             submissionId: sub.id
// //                                         });
// //                                     } else {
// //                                         window.open(`/survey/${linkedSurveyId}`, '_blank');
// //                                     }
// //                                 }}
// //                             >
// //                                 <ClipboardList size={12} color="#b45309" /> Survey Pending
// //                             </button>
// //                         )}

// //                         {user?.role !== 'learner' && (
// //                             <button
// //                                 className="mlab-btn mlab-btn--ghost mlab-btn--sm"
// //                                 style={{ padding: '6px', color: '#0ea5e9' }}
// //                                 title="Schedule Support Session for this Module"
// //                                 onClick={(e) => {
// //                                     e.stopPropagation();
// //                                     setScheduleContext(sub);
// //                                     setShowScheduleModal(true);
// //                                 }}
// //                             >
// //                                 <Calendar size={14} />
// //                             </button>
// //                         )}

// //                         {(() => {
// //                             const handleViewClick = () => {
// //                                 if (sub.moduleType === 'workplace') {
// //                                     if (!(sub as any).rawLogData) {
// //                                         setSelectedLog(sub);
// //                                     } else {
// //                                         setSelectedLog((sub as any).rawLogData);
// //                                     }
// //                                     setShowLogModal(true);
// //                                 } else {
// //                                     if (user?.role === 'learner') {
// //                                         navigate(`/learner/assessment/${sub.assessmentId}`);
// //                                     } else {
// //                                         navigate(`/portfolio/submission/${sub.id}`);
// //                                     }
// //                                 }
// //                             };

// //                             // 🚀 1. MISSED ASSESSMENT ACTION (LEARNER VS STAFF)
// //                             if (isMissed) {
// //                                 if (user?.role === 'learner') {
// //                                     return (
// //                                         <button
// //                                             className="mlab-btn mlab-btn--warning mlab-btn--sm"
// //                                             style={{ background: '#fffbeb', borderColor: '#fde68a', color: '#b45309' }}
// //                                             onClick={(e) => {
// //                                                 e.stopPropagation();
// //                                                 setScheduleContext(sub);
// //                                                 setShowScheduleModal(true);
// //                                             }}
// //                                         >
// //                                             <AlertTriangle size={14} style={{ marginRight: '4px' }} /> Request Re-schedule
// //                                         </button>
// //                                     );
// //                                 } else {
// //                                     return (
// //                                         <button className="mlab-btn mlab-btn--outline" style={{ color: '#dc2626', borderColor: '#fecaca' }} onClick={handleViewClick}>
// //                                             <ShieldAlert size={14} /> Review Missed
// //                                         </button>
// //                                     );
// //                                 }
// //                             }

// //                             // 🚀 2. RE-ASSESSMENT / REMEDIATION ACTION FOR LEARNER (GOES VIA COACHING OR RESUME)
// //                             if (isNYC && user?.role === 'learner' && !hasPendingAppeal) {
// //                                 if (sub.status === 'in_progress' || sub.status === 'not_started') {
// //                                     return (
// //                                         <button className="mlab-btn mlab-btn--primary mlab-btn--sm" onClick={handleViewClick}>
// //                                             <Play size={14} style={{ marginRight: '4px' }} /> Resume Re-assessment (Att. #{sub.attemptNumber || 2})
// //                                         </button>
// //                                     );
// //                                 }

// //                                 if ((sub as any).coachingRequested) {
// //                                     return (
// //                                         <>
// //                                             <div className="vp-pending-tooltip-wrap">
// //                                                 <button
// //                                                     className="mlab-btn mlab-btn--sm"
// //                                                     disabled
// //                                                     style={{ background: '#fff7ed', color: '#c2410c', border: '1px solid #fed7aa', cursor: 'help' }}
// //                                                 >
// //                                                     <Clock size={14} style={{ marginRight: '4px' }} /> Request Pending
// //                                                     <Info size={12} style={{ marginLeft: '4px', opacity: 0.8 }} />
// //                                                 </button>

// //                                                 <div className="vp-pending-popover">
// //                                                     <strong><ShieldCheck size={13} /> Coaching Session Requested</strong>
// //                                                     <p>
// //                                                         Your request for remediation support has been received. Per QCTO compliance, your re-assessment will unlock automatically once your facilitator conducts and logs your 1-on-1 coaching session.
// //                                                     </p>
// //                                                     {(sub as any).coachingRequestedAt && (
// //                                                         <small>
// //                                                             Requested on: {moment((sub as any).coachingRequestedAt).format('DD MMM YYYY [at] HH:mm')}
// //                                                         </small>
// //                                                     )}
// //                                                 </div>
// //                                             </div>

// //                                             <button className="mlab-btn" style={{ color: 'green' }} onClick={handleViewClick}>
// //                                                 <Eye size={14} /> View
// //                                             </button>
// //                                         </>
// //                                     );
// //                                 }

// //                                 return (
// //                                     <>
// //                                         <button
// //                                             className="mlab-btn mlab-btn--warning mlab-btn--sm"
// //                                             style={{ color: "var(--mlab-blue)" }}
// //                                             onClick={(e) => {
// //                                                 e.stopPropagation();
// //                                                 setScheduleContext(sub);
// //                                                 setShowScheduleModal(true);
// //                                             }}
// //                                         >
// //                                             <Calendar size={14} style={{ marginRight: '4px' }} /> Request Re-assessment Coaching
// //                                         </button>
// //                                         <button className="mlab-btn" style={{ color: 'green' }} onClick={handleViewClick}>
// //                                             <Eye size={14} /> View
// //                                         </button>
// //                                     </>
// //                                 );
// //                             }

// //                             // 3. REMEDIATION ACTION FOR STAFF (FACILITATOR UNLOCKS + VIEW BUTTON)
// //                             if (isNYC && user?.role !== 'learner' && !hasPendingAppeal) {
// //                                 return (
// //                                     <>
// //                                         <button className="mlab-btn mlab-btn--warning mlab-btn--sm" style={{ color: 'var(--mlab-blue)' }} disabled={isDropped} onClick={() => setRemediationTarget(sub)}>
// //                                             <RefreshCw size={14} style={{ marginRight: '4px' }} /> Log Coaching & Unlock Att. #{(sub.attemptNumber || 1) + 1}
// //                                         </button>
// //                                         <button className="mlab-btn" style={{ color: 'green' }} onClick={handleViewClick}>
// //                                             <Eye size={14} /> View
// //                                         </button>
// //                                     </>
// //                                 );
// //                             }

// //                             if (isViolation && user?.role !== 'learner') {
// //                                 return (
// //                                     <button className="mlab-btn mlab-btn--outline" style={{ color: '#dc2626', borderColor: '#fecaca' }} onClick={handleViewClick}>
// //                                         <ShieldAlert size={14} /> Review Issue
// //                                     </button>
// //                                 );
// //                             }

// //                             return (
// //                                 <button className="mlab-btn" style={{ color: 'green' }} onClick={handleViewClick}>
// //                                     <Eye size={14} /> View
// //                                 </button>
// //                             );
// //                         })()}
// //                     </div>
// //                 </td>
// //             </tr>
// //         );
// //     };

// //     const renderTableBody = () => {
// //         if (sortBy === 'module') {
// //             const groups: Record<string, LearnerSubmission[]> = {};
// //             filteredSubmissions.forEach(sub => {
// //                 const mod = sub.moduleNumber || 'Unlinked Assessments';
// //                 if (!groups[mod]) groups[mod] = [];
// //                 groups[mod].push(sub);
// //             });

// //             const sortedKeys = Object.keys(groups).sort((a, b) => sortOrder === 'asc' ? a.localeCompare(b) : b.localeCompare(a));

// //             return sortedKeys.map(modCode => {
// //                 const actionableLogs = groups[modCode]
// //                     .filter(s => s.moduleType === 'workplace' && (s as any).rawLogData)
// //                     .map(s => (s as any).rawLogData);

// //                 const groupSubs = groups[modCode];
// //                 const isExpanded = expandedModules.has(modCode);

// //                 const gradedCount = groupSubs.filter(s => ['graded', 'moderated', 'appealed'].includes(s.status)).length;
// //                 const pendingCount = groupSubs.filter(s => ['submitted', 'facilitator_reviewed', 'returned'].includes(s.status)).length;
// //                 const liveCount = groupSubs.filter(s => s.status === 'in_progress').length;
// //                 const isAllDone = gradedCount === groupSubs.length && groupSubs.length > 0;

// //                 return (
// //                     <React.Fragment key={modCode}>
// //                         <tr
// //                             style={{
// //                                 background: isAllDone ? '#f0fdf4' : liveCount > 0 ? '#fef2f2' : pendingCount > 0 ? '#fff7ed' : '#f8fafc',
// //                                 borderLeft: isAllDone ? '4px solid #22c55e' : liveCount > 0 ? '4px solid #ef4444' : pendingCount > 0 ? '4px solid #f97316' : '4px solid transparent',
// //                                 cursor: 'pointer', transition: 'background 0.2s'
// //                             }}
// //                             onClick={() => toggleModuleAccordion(modCode)}
// //                         >
// //                             <td colSpan={sortBy !== 'module' ? 6 : 5} style={{ padding: '12px 16px', borderBottom: '2px solid #e2e8f0', borderTop: '1px solid #e2e8f0' }}>
// //                                 <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
// //                                     <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
// //                                         <Layers size={16} color={isAllDone ? "var(--mlab-green)" : liveCount > 0 ? "#ef4444" : pendingCount > 0 ? "#f97316" : "var(--mlab-blue)"} />
// //                                         <span style={{ fontWeight: 800, color: isAllDone ? 'var(--mlab-green-dark)' : liveCount > 0 ? '#b91c1c' : pendingCount > 0 ? '#c2410c' : 'var(--mlab-blue)', fontSize: '0.85rem', letterSpacing: '0.05em', textTransform: 'uppercase' }}>
// //                                             {modCode}
// //                                         </span>

// //                                         <div style={{ display: 'flex', gap: '6px', marginLeft: '12px', alignItems: 'center', flexWrap: 'wrap' }}>
// //                                             <span style={{ fontSize: '0.7rem', fontWeight: 700, background: 'rgba(0,0,0,0.05)', color: '#475569', padding: '2px 8px', borderRadius: '12px' }}>
// //                                                 {groupSubs.length} Items
// //                                             </span>
// //                                             {isAllDone && (
// //                                                 <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '0.7rem', fontWeight: 700, background: '#dcfce7', color: '#15803d', padding: '2px 8px', borderRadius: '12px', border: '1px solid #bbf7d0', textTransform: 'uppercase' }}>
// //                                                     <CheckCircle2 size={10} /> Complete
// //                                                 </span>
// //                                             )}
// //                                             {!isAllDone && liveCount > 0 && (
// //                                                 <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '0.7rem', fontWeight: 800, background: '#fee2e2', color: '#b91c1c', padding: '2px 8px', borderRadius: '12px', textTransform: 'uppercase', border: '1px solid #fca5a5' }}>
// //                                                     <span style={{ width: '6px', height: '6px', background: '#ef4444', borderRadius: '50%', animation: 'live-dot-ping 1.5s infinite' }} />
// //                                                     {liveCount} Live
// //                                                 </span>
// //                                             )}
// //                                             {!isAllDone && pendingCount > 0 && (
// //                                                 <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '0.7rem', fontWeight: 700, background: '#ffedd5', color: '#9a3412', padding: '2px 8px', borderRadius: '12px', textTransform: 'uppercase', border: '1px solid #fed7aa' }}>
// //                                                     <Clock size={10} /> {pendingCount} Pending Action
// //                                                 </span>
// //                                             )}
// //                                         </div>
// //                                     </div>

// //                                     <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
// //                                         {activeTab === 'workplace' && actionableLogs.length > 0 && (
// //                                             <button
// //                                                 onClick={(e) => { e.stopPropagation(); handleTriggerCompiledModulePrint(modCode, actionableLogs); }}
// //                                                 disabled={isCompilingPrint}
// //                                                 className="mlab-btn mlab-btn--outline mlab-btn--sm"
// //                                                 style={{ display: 'flex', alignItems: 'center', gap: '6px', background: 'white', borderColor: '#cbd5e1', color: '#073f4e', fontWeight: 600, height: '28px', padding: '0 10px', cursor: 'pointer' }}
// //                                             >
// //                                                 {isCompilingPrint ? <Loader2 size={12} className="vp-spin" /> : <Printer size={12} />}
// //                                                 Print Module Logbook ({actionableLogs.length})
// //                                             </button>
// //                                         )}
// //                                         <div style={{ color: '#94a3b8' }}>
// //                                             {isExpanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
// //                                         </div>
// //                                     </div>
// //                                 </div>
// //                             </td>
// //                         </tr>
// //                         {isExpanded && groups[modCode].map(sub => renderTableRow(sub, true))}
// //                     </React.Fragment>
// //                 );
// //             });
// //         } else {
// //             return paginatedSubmissions.map(sub => renderTableRow(sub, false));
// //         }
// //     };

// //     // ─── 5. UI RETURN RENDER BLOCK ───
// //     if ((learnersLoading || loadingDirectLearner) && !enrollment) {
// //         return (
// //             <div className="admin-layout" style={{ alignItems: 'center', justifyContent: 'center' }}>
// //                 <Loader message='Loading Portfolio...' />
// //             </div>
// //         );
// //     }

// //     if (!enrollment || !enrollment.idNumber) {
// //         return (
// //             <div className="admin-layout">
// //                 <Sidebar role={user?.role} currentNav={user?.role === 'learner' ? 'dashboard' : 'learners'} onLogout={() => signOut(auth).then(() => navigate('/login'))} />
// //                 <main className="main-wrapper" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
// //                     <div className="vp-empty-state vp-empty-state--large" style={{ padding: '3rem', border: '1px dashed #cbd5e1', background: 'white' }}>
// //                         <AlertTriangle size={64} color="#ef4444" />
// //                         <h2 style={{ marginTop: '1.5rem', color: '#0f172a' }}>Invalid Learner Data</h2>
// //                         <p style={{ maxWidth: '400px', margin: '0.5rem auto 2rem', color: '#64748b' }}>
// //                             This learner profile is incomplete or corrupted (Missing ID or Full Name). Grading tools are disabled to prevent database errors.
// //                         </p>
// //                         <button onClick={() => navigate(-1)} className="mlab-btn mlab-btn--primary">
// //                             <ChevronLeft size={16} /> Return to Directory
// //                         </button>
// //                     </div>
// //                 </main>
// //             </div>
// //         );
// //     }

// //     const isDropped = enrollment.status === 'dropped';

// //     return (
// //         <div className="admin-layout">
// //             <ToastContainer toasts={toast.toasts} onClose={toast.closeToast} />

// //             <style>{`
// //                 @keyframes live-dot-ping {
// //                     0% { transform: scale(0.8); box-shadow: 0 0 0 0 rgba(239, 68, 68, 0.7); }
// //                     50% { transform: scale(1.2); box-shadow: 0 0 0 8px rgba(239, 68, 68, 0); }
// //                     100% { transform: scale(0.8); box-shadow: 0 0 0 0 rgba(239, 68, 68, 0); }
// //                 }

// //                 .vp-pending-tooltip-wrap {
// //                     position: relative;
// //                     display: inline-flex;
// //                 }

// //                 .vp-pending-tooltip-wrap:hover .vp-pending-popover {
// //                     opacity: 1;
// //                     visibility: visible;
// //                     transform: translateY(0);
// //                 }

// //                 .vp-pending-popover {
// //                     position: absolute;
// //                     bottom: 125%;
// //                     right: 0;
// //                     width: 270px;
// //                     background: var(--mlab-blue, #073f4e);
// //                     color: #ffffff;
// //                     padding: 10px 12px;
// //                     border-radius: 6px;
// //                     box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.3);
// //                     font-size: 0.75rem;
// //                     line-height: 1.4;
// //                     z-index: 999;
// //                     opacity: 0;
// //                     visibility: hidden;
// //                     transform: translateY(4px);
// //                     transition: all 0.2s ease-in-out;
// //                     pointer-events: none;
// //                     text-align: left;
// //                     border: 1px solid rgba(255, 255, 255, 0.15);
// //                 }

// //                 .vp-pending-popover::after {
// //                     content: '';
// //                     position: absolute;
// //                     top: 100%;
// //                     right: 24px;
// //                     border-width: 6px;
// //                     border-style: solid;
// //                     border-color: var(--mlab-blue, #073f4e) transparent transparent transparent;
// //                 }

// //                 .vp-pending-popover strong {
// //                     display: flex;
// //                     align-items: center;
// //                     gap: 5px;
// //                     color: var(--mlab-green, #94c73d);
// //                     font-size: 0.78rem;
// //                     text-transform: uppercase;
// //                     letter-spacing: 0.04em;
// //                     margin-bottom: 4px;
// //                 }

// //                 .vp-pending-popover p {
// //                     margin: 0 0 6px 0;
// //                     color: #e2e8f0;
// //                 }

// //                 .vp-pending-popover small {
// //                     display: block;
// //                     color: #94a3b8;
// //                     font-size: 0.68rem;
// //                     border-top: 1px solid rgba(255, 255, 255, 0.1);
// //                     padding-top: 4px;
// //                     margin-top: 4px;
// //                 }
// //             `}</style>

// //             {remediationTarget && (
// //                 <RemediationModal submissionTitle={remediationTarget.title} attemptNumber={remediationTarget.attemptNumber || 1} onClose={() => setRemediationTarget(null)} onSubmit={executeRemediation} />
// //             )}

// //             {showExportModal && (
// //                 <ExportModal submissions={filteredSubmissions} onClose={() => setShowExportModal(false)} />
// //             )}

// //             {showLogModal && (
// //                 <WorkplaceLogViewerModal log={selectedLog} allowEdit={false} onClose={() => { setShowLogModal(false); setSelectedLog(null); }} />
// //             )}

// //             {showScheduleModal && (
// //                 <ScheduleSessionModal
// //                     learner={enrollment}
// //                     user={user}
// //                     context={scheduleContext}
// //                     staffList={staff || []}
// //                     cohortsList={cohorts || []}
// //                     toast={toast}
// //                     onClose={() => {
// //                         setShowScheduleModal(false);
// //                         setScheduleContext(null);
// //                     }}
// //                 />
// //             )}

// //             {bulkPrintPayload && createPortal(
// //                 <WorkplaceModuleBulkPrintable
// //                     moduleCode={bulkPrintPayload.moduleCode}
// //                     moduleTopics={bulkPrintPayload.moduleTopics}
// //                     logs={bulkPrintPayload.logs}
// //                     learnerName={enrollment?.fullName || 'Candidate Learner'}
// //                     learnerIdNumber={enrollment?.idNumber || ''}
// //                     learnerSig={bulkPrintPayload.learnerSig}
// //                     mentorSig={bulkPrintPayload.mentorSig}
// //                     assessorSig={bulkPrintPayload.assessorSig}
// //                     mentorName={bulkPrintPayload.mentorName}
// //                     assessorName={bulkPrintPayload.assessorName}
// //                     employerDetails={bulkPrintPayload.employerDetails}
// //                 />,
// //                 document.body
// //             )}

// //             <div className="admin-mobile-header">
// //                 <div className="admin-mobile-header-left">
// //                     <button className="admin-hamburger-btn" onClick={() => setIsMobileMenuOpen(true)}>
// //                         <Menu size={24} />
// //                     </button>
// //                     <div className="admin-mobile-title">Portfolio View</div>
// //                 </div>
// //                 <div className="admin-mobile-header-right">
// //                     <NotificationBell />
// //                 </div>
// //             </div>

// //             {isMobileMenuOpen && (
// //                 <div className="admin-sidebar-overlay" onClick={() => setIsMobileMenuOpen(false)} />
// //             )}

// //             <div className={`admin-sidebar-wrapper ${isMobileMenuOpen ? 'open' : ''}`}>
// //                 <button className="admin-close-btn" onClick={() => setIsMobileMenuOpen(false)}>
// //                     <X size={24} />
// //                 </button>
// //                 <Sidebar role={user?.role} currentNav={user?.role === 'learner' ? 'dashboard' : 'learners'} onLogout={() => signOut(auth).then(() => navigate('/login'))} />
// //             </div>

// //             <main className="main-wrapper" style={{ padding: 16, paddingBottom: '5%' }}>
// //                 <header className="dashboard-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
// //                     <div className="header-title">
// //                         <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '8px' }}>
// //                             <ShieldCheck size={18} color="var(--mlab-green)" />
// //                             <span style={{ fontFamily: 'var(--font-heading)', fontSize: '0.8rem', fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--mlab-green)' }}>
// //                                 Verified Portfolio
// //                             </span>
// //                         </div>
// //                         <h1>{enrollment.fullName}</h1>
// //                         <p>{matchingProgramme?.name || "Qualification Portfolio"} • {enrollment.idNumber}</p>
// //                     </div>
// //                     <div style={{ display: 'flex', gap: '1rem', alignItems: 'center' }}>
// //                         <button onClick={() => {
// //                             setScheduleContext(null);
// //                             setShowScheduleModal(true);
// //                         }}
// //                             disabled={isDropped}
// //                             className="mlab-btn mlab-btn--primary">
// //                             <Calendar size={16} /> Schedule Session
// //                         </button>
// //                         <button onClick={() => setShowExportModal(true)} className="mlab-btn mlab-btn--ghost">
// //                             <Download size={16} /> Export
// //                         </button>
// //                         <button onClick={() => navigate(-1)} className="mlab-btn mlab-btn--ghost">
// //                             <ChevronLeft size={16} /> Back
// //                         </button>
// //                         <NotificationBell />
// //                     </div>
// //                 </header>

// //                 <div className="admin-content">
// //                     <div className="vp-profile-card">
// //                         <div className="vp-profile-avatar">
// //                             {(enrollment as any).profilePhotoUrl ? (
// //                                 <img src={(enrollment as any).profilePhotoUrl} alt="Profile" crossOrigin="anonymous" />
// //                             ) : (
// //                                 <User size={32} />
// //                             )}
// //                         </div>
// //                         <div className="vp-profile-info">
// //                             <h2 className="vp-profile-name">{enrollment.fullName}</h2>
// //                             <div className="vp-profile-meta">
// //                                 <span><strong>ID:</strong> {enrollment.idNumber}</span>
// //                                 <span className="vp-profile-divider">|</span>
// //                                 <span>
// //                                     <Calendar size={14} /><strong>Programme Window: </strong>
// //                                     {effectiveStartDate ? new Date(effectiveStartDate).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric' }) : 'Unknown Start'}
// //                                     {' — '}
// //                                     {effectiveEndDate ? new Date(effectiveEndDate).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric' }) : 'Unknown End'}
// //                                 </span>
// //                                 <>
// //                                     <span className="vp-profile-divider">|</span>
// //                                     <span><Briefcase size={14} /> {activeCohortName}</span>
// //                                 </>
// //                             </div>
// //                         </div>
// //                         <div className="vp-profile-status">
// //                             <span className="vp-status-label">Status</span>
// //                             <span className={`vp-status-value vp-status-value--${enrollment.status}`}>
// //                                 {enrollment.status === 'active' ? 'IN TRAINING' : String(enrollment.status || '').toUpperCase() || 'UNKNOWN'}
// //                             </span>
// //                         </div>
// //                     </div>

// //                     <nav className="vp-tabs" role="tablist">
// //                         {TABS.map(tab => {
// //                             const Icon = tab.icon;
// //                             const isActive = activeTab === tab.id;
// //                             return (
// //                                 <button
// //                                     key={tab.id}
// //                                     className={`vp-tab ${isActive ? 'vp-tab--active' : ''}`}
// //                                     onClick={() => setActiveTab(tab.id)}
// //                                     role="tab"
// //                                     aria-selected={isActive}
// //                                     aria-controls={`panel-${tab.id}`}
// //                                     style={{ outline: 'none', WebkitTapHighlightColor: 'transparent', borderColor: 'transparent' }}
// //                                 >
// //                                     <Icon size={16} />
// //                                     <span>{tab.label}</span>

// //                                     {/* Submissions Count Badge for Academic Tabs */}
// //                                     {tab.id !== 'overview' && tab.id !== 'compliance' && tab.id !== 'community' && (
// //                                         <span className="vp-count-badge" style={{ marginLeft: '6px', fontSize: '0.65rem', padding: '1px 6px' }}>
// //                                             {submissions.filter(s => {
// //                                                 if (tab.id === 'other') return INFORMAL_TYPES.includes(String(s.type || '').toLowerCase());
// //                                                 return (s.moduleType || 'knowledge') === tab.id && !INFORMAL_TYPES.includes(String(s.type || '').toLowerCase());
// //                                             }).length}
// //                                         </span>
// //                                     )}

// //                                     {/* Unread Message Badge for Community Tab */}
// //                                     {tab.id === 'community' && globalUnreadCommunityCount > 0 && (
// //                                         <span style={{
// //                                             marginLeft: '6px',
// //                                             background: '#ef4444',
// //                                             color: '#ffffff',
// //                                             fontSize: '0.65rem',
// //                                             fontWeight: 800,
// //                                             padding: '1px 6px',
// //                                             borderRadius: '10px',
// //                                             display: 'inline-flex',
// //                                             alignItems: 'center',
// //                                             justifyContent: 'center',
// //                                             minWidth: '20px'
// //                                         }}>
// //                                             {globalUnreadCommunityCount}
// //                                         </span>
// //                                     )}
// //                                 </button>
// //                             );
// //                         })}
// //                     </nav>

// //                     <div className="vp-content">
// //                         {activeTab === 'community' && (
// //                             <CommunityHub
// //                                 cohortId={targetCohortId || enrollment.cohortId}
// //                                 user={{
// //                                     uid: user?.uid || '',
// //                                     fullName: user?.fullName || '',
// //                                     role: user?.role || 'learner'
// //                                 }}
// //                             />
// //                         )}

// //                         {activeTab === 'overview' && (
// //                             <div className="vp-grid vp-grid--2col">
// //                                 {user?.role !== 'learner' && (
// //                                     <div className="vp-grid-span-2">
// //                                         <PoEGenerator learnerId={enrollment.learnerId || enrollment.id} requestedByUid={user?.uid || ''} />
// //                                     </div>
// //                                 )}

// //                                 {/* 🚀 COMPETENCY SUMMARY DISTRIBUTION CARD */}
// //                                 <div className="vp-card vp-grid-span-2" style={{ background: '#f8fafc', border: '1px solid #cbd5e1' }}>
// //                                     <div className="vp-card-header" style={{ borderBottom: '1px solid #e2e8f0', paddingBottom: '0.75rem' }}>
// //                                         <Award size={18} color="var(--mlab-blue)" />
// //                                         <h3 style={{ margin: 0, fontSize: '0.95rem', color: '#0f172a' }}>Competency & Re-assessment Status</h3>
// //                                     </div>
// //                                     <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '12px', padding: '1rem 0 0 0' }}>
// //                                         <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', padding: '12px 16px', borderRadius: '8px' }}>
// //                                             <span style={{ fontSize: '0.7rem', fontWeight: 800, color: '#166534', textTransform: 'uppercase', display: 'block', marginBottom: '4px' }}>Competent (C)</span>
// //                                             <span style={{ fontSize: '1.4rem', fontWeight: 800, color: '#14532d' }}>{competencySummary.totalCompetent}</span>
// //                                             <span style={{ fontSize: '0.75rem', color: '#15803d', display: 'block', marginTop: '2px' }}>Verified Modules</span>
// //                                         </div>

// //                                         <div style={{ background: competencySummary.totalReassessmentDue > 0 ? '#fff7ed' : '#ffffff', border: `1px solid ${competencySummary.totalReassessmentDue > 0 ? '#fed7aa' : '#e2e8f0'}`, padding: '12px 16px', borderRadius: '8px' }}>
// //                                             <span style={{ fontSize: '0.7rem', fontWeight: 800, color: competencySummary.totalReassessmentDue > 0 ? '#c2410c' : '#64748b', textTransform: 'uppercase', display: 'block', marginBottom: '4px' }}>Re-assessment Due</span>
// //                                             <span style={{ fontSize: '1.4rem', fontWeight: 800, color: competencySummary.totalReassessmentDue > 0 ? '#9a3412' : '#334155' }}>{competencySummary.totalReassessmentDue}</span>
// //                                             <span style={{ fontSize: '0.75rem', color: competencySummary.totalReassessmentDue > 0 ? '#ea580c' : '#64748b', display: 'block', marginTop: '2px' }}>NYC / DEV Assessments</span>
// //                                         </div>

// //                                         <div style={{ background: '#eff6ff', border: '1px solid #bfdbfe', padding: '12px 16px', borderRadius: '8px' }}>
// //                                             <span style={{ fontSize: '0.7rem', fontWeight: 800, color: '#1e40af', textTransform: 'uppercase', display: 'block', marginBottom: '4px' }}>Pending Assessment</span>
// //                                             <span style={{ fontSize: '1.4rem', fontWeight: 800, color: '#1e3a8a' }}>{competencySummary.pendingAss}</span>
// //                                             <span style={{ fontSize: '0.75rem', color: '#1d4ed8', display: 'block', marginTop: '2px' }}>Submitted / Reviewing</span>
// //                                         </div>

// //                                         <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', padding: '12px 16px', borderRadius: '8px' }}>
// //                                             <span style={{ fontSize: '0.7rem', fontWeight: 800, color: '#475569', textTransform: 'uppercase', display: 'block', marginBottom: '4px' }}>Remediation Active</span>
// //                                             <span style={{ fontSize: '1.4rem', fontWeight: 800, color: '#0f172a' }}>{competencySummary.activeRemediation}</span>
// //                                             <span style={{ fontSize: '0.75rem', color: '#64748b', display: 'block', marginTop: '2px' }}>Re-attempts Logged</span>
// //                                         </div>
// //                                     </div>
// //                                 </div>

// //                                 <div className="vp-card">
// //                                     <div className="vp-card-header">
// //                                         <BarChart2 size={18} />
// //                                         <h3>Pipeline Progress</h3>
// //                                     </div>
// //                                     <div className="vp-pipeline">
// //                                         {renderPipelineBar('Submissions', pipelineStats.submitted, pipelineStats.total, 'blue')}
// //                                         {renderPipelineBar('Facilitator Review', pipelineStats.facReviewed, pipelineStats.total, 'purple')}
// //                                         {renderPipelineBar('Assessor Graded', pipelineStats.graded, pipelineStats.total, 'amber')}
// //                                         {renderPipelineBar('Moderated', pipelineStats.moderated, pipelineStats.total, 'green')}
// //                                     </div>
// //                                 </div>

// //                                 <div className="vp-card">
// //                                     <div className="vp-card-header">
// //                                         <BookOpen size={18} />
// //                                         <h3>Curriculum Map</h3>
// //                                     </div>
// //                                     {!matchingProgramme ? (
// //                                         <div className="vp-empty-state">
// //                                             <AlertCircle size={32} />
// //                                             <p>No Qualification Blueprint Linked</p>
// //                                         </div>
// //                                     ) : (
// //                                         <div className="vp-curr-groups">
// //                                             <div className="vp-curr-group">
// //                                                 <span className="vp-curr-group-label">Knowledge Modules</span>
// //                                                 {renderCurriculumGroup(matchingProgramme.knowledgeModules, 'K')}
// //                                             </div>
// //                                             <div className="vp-curr-group">
// //                                                 <span className="vp-curr-group-label">Practical Modules</span>
// //                                                 {renderCurriculumGroup(matchingProgramme.practicalModules, 'P')}
// //                                             </div>
// //                                             {matchingProgramme.workExperienceModules && (
// //                                                 <div className="vp-curr-group">
// //                                                     <span className="vp-curr-group-label">Workplace Modules</span>
// //                                                     {renderCurriculumGroup(matchingProgramme.workExperienceModules, 'W')}
// //                                                 </div>
// //                                             )}
// //                                         </div>
// //                                     )}
// //                                 </div>
// //                             </div>
// //                         )}

// //                         {(activeTab === 'knowledge' || activeTab === 'practical' || activeTab === 'workplace' || activeTab === 'other') && (
// //                             <div className="vp-card" id={`panel-${activeTab}`}>
// //                                 <div className="vp-card-header vp-card-header--between" style={{ borderBottom: '1px solid #cbd5e1', paddingBottom: '1rem' }}>
// //                                     <div className="vp-card-title-group">
// //                                         <h3>{TABS.find(t => t.id === activeTab)?.label} Assessments</h3>
// //                                     </div>
// //                                 </div>

// //                                 <div className="mlab-toolbar" style={{ borderTop: 'none', padding: '1.25rem', display: 'flex', gap: '1rem', flexWrap: 'wrap', alignItems: 'center', background: '#f8fafc', borderBottom: '1px solid #cbd5e1' }}>
// //                                     <div className="mlab-select-wrap" style={{ height: '38px', border: '1px solid var(--mlab-border)', borderRadius: '6px', background: 'white', display: 'flex', alignItems: 'center', flex: '1', minWidth: '220px', overflow: 'hidden' }}>
// //                                         <Search size={16} color="var(--mlab-grey)" style={{ marginLeft: '12px', flexShrink: 0 }} />
// //                                         <input
// //                                             type="text"
// //                                             placeholder="Search assessments..."
// //                                             value={searchTerm}
// //                                             onChange={(e) => setSearchTerm(e.target.value)}
// //                                             style={{ height: '100%', border: 'none', background: 'transparent', outline: 'none', padding: '0 12px', color: 'var(--mlab-blue)', width: '100%', fontSize: '0.85rem' }}
// //                                         />
// //                                     </div>

// //                                     <div className="mlab-select-wrap" style={{ height: '38px', border: '1px solid var(--mlab-border)', borderRadius: '6px', background: 'white', display: 'flex', alignItems: 'center', overflow: 'hidden' }}>
// //                                         <Filter size={16} color="var(--mlab-grey)" style={{ marginLeft: '12px', flexShrink: 0 }} />
// //                                         <select
// //                                             value={statusFilter}
// //                                             onChange={e => setStatusFilter(e.target.value)}
// //                                             style={{ height: '100%', border: 'none', background: 'transparent', outline: 'none', padding: '0 32px 0 8px', color: 'var(--mlab-blue)', cursor: 'pointer', fontSize: '0.85rem', appearance: 'none' }}
// //                                         >
// //                                             <option value="all">All Statuses</option>
// //                                             <option value="competent">Competent (C / HC)</option>
// //                                             <option value="reassessment_due">Re-assessment Due (NYC / DEV)</option>
// //                                             <option value="pending">Pending Review</option>
// //                                             <option value="in_progress">In Progress</option>
// //                                             <option value="not_started">Not Started</option>
// //                                             <option value="appealed">Appealed</option>
// //                                             <option value="missed">Missed</option>
// //                                             <option value="violation">Violation</option>
// //                                         </select>
// //                                     </div>

// //                                     <div className="mlab-select-wrap" style={{ height: '38px', border: '1px solid var(--mlab-border)', borderRadius: '6px', background: 'white', display: 'flex', alignItems: 'center', overflow: 'hidden' }}>
// //                                         <ArrowUpDown size={16} color="var(--mlab-grey)" style={{ marginLeft: '12px', flexShrink: 0 }} />
// //                                         <select
// //                                             value={sortBy}
// //                                             onChange={e => setSortBy(e.target.value as any)}
// //                                             style={{ height: '100%', border: 'none', background: 'transparent', outline: 'none', padding: '0 32px 0 8px', color: 'var(--mlab-blue)', cursor: 'pointer', fontSize: '0.85rem', appearance: 'none' }}
// //                                         >
// //                                             <option value="module">Module (Grouped)</option>
// //                                             <option value="date">Date Assigned</option>
// //                                             <option value="title">Title</option>
// //                                             <option value="status">Status</option>
// //                                         </select>
// //                                     </div>

// //                                     <button
// //                                         className="mlab-btn mlab-btn--ghost"
// //                                         onClick={() => setSortOrder(prev => prev === 'asc' ? 'desc' : 'asc')}
// //                                         title={sortOrder === 'asc' ? 'Ascending' : 'Descending'}
// //                                         style={{ height: '38px', border: '1px solid var(--mlab-border)', background: 'white', borderRadius: '6px', padding: '0 16px', display: 'flex', alignItems: 'center', outline: 'none' }}
// //                                     >
// //                                         {sortOrder === 'asc' ? '↑ Asc' : '↓ Desc'}
// //                                     </button>
// //                                 </div>

// //                                 {loadingSubmissions ? (
// //                                     <TableSkeleton />
// //                                 ) : filteredSubmissions.length === 0 ? (
// //                                     <div className="vp-empty-state">
// //                                         <FileText size={40} />
// //                                         <p>No assessments found matching your criteria</p>
// //                                         <button className="mlab-btn mlab-btn--ghost" onClick={() => { setSearchTerm(''); setStatusFilter('all'); }} style={{ marginTop: '1rem' }}>
// //                                             Clear Filters
// //                                         </button>
// //                                     </div>
// //                                 ) : (
// //                                     <>
// //                                         <div className="mlab-table-wrap">
// //                                             <table className="mlab-table">
// //                                                 <thead>
// //                                                     <tr>
// //                                                         <th>Assessment</th>
// //                                                         {sortBy !== 'module' && <th>Module</th>}
// //                                                         <th>Type</th>
// //                                                         <th>Status & Outcome</th>
// //                                                         <th>Attempt</th>
// //                                                         <th style={{ textAlign: 'right' }}>Actions</th>
// //                                                     </tr>
// //                                                 </thead>
// //                                                 <tbody>
// //                                                     {renderTableBody()}
// //                                                 </tbody>
// //                                             </table>
// //                                         </div>

// //                                         {sortBy !== 'module' && totalPages > 1 && (
// //                                             <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: '0.5rem', padding: '1rem', borderTop: '1px solid var(--mlab-border)' }}>
// //                                                 <button className="mlab-btn mlab-btn--ghost mlab-btn--sm" onClick={() => setCurrentPage(p => Math.max(1, p - 1))} disabled={currentPage === 1}>
// //                                                     <ChevronLeft size={16} /> Prev
// //                                                 </button>
// //                                                 <span style={{ fontFamily: 'var(--font-heading)', fontSize: '0.9rem', color: 'var(--mlab-blue)' }}>
// //                                                     Page {currentPage} of {totalPages}
// //                                                 </span>
// //                                                 <button className="mlab-btn mlab-btn--ghost mlab-btn--sm" onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))} disabled={currentPage === totalPages}>
// //                                                     Next <ChevronRight size={16} />
// //                                                 </button>
// //                                             </div>
// //                                         )}
// //                                     </>
// //                                 )}
// //                             </div>
// //                         )}

// //                         {activeTab === 'compliance' && (
// //                             <div className="vp-card" id="panel-compliance">
// //                                 <div className="vp-card-header vp-card-header--between">
// //                                     <div className="vp-card-title-group">
// //                                         <FileBadge size={18} />
// //                                         <h3>Compliance Documents</h3>
// //                                     </div>
// //                                     {user?.role !== 'learner' && (
// //                                         <button className="mlab-btn mlab-btn--outline mlab-btn--sm">
// //                                             <Printer size={14} /> Print Checklist
// //                                         </button>
// //                                     )}
// //                                 </div>
// //                                 <div className="vp-doc-grid">
// //                                     {(() => {
// //                                         const legacyDocs = (enrollment as any).documents || {};
// //                                         const rawUploadedDocs = (enrollment as any).uploadedDocuments;
// //                                         const uploadedDocs = Array.isArray(rawUploadedDocs) ? rawUploadedDocs : [];

// //                                         const idUrl = uploadedDocs.find((d: any) => d.id === 'id')?.url || legacyDocs.idUrl;
// //                                         const cvUrl = uploadedDocs.find((d: any) => d.id === 'cv')?.url || legacyDocs.cvUrl;
// //                                         const qualUrl = uploadedDocs.find((d: any) => d.id === 'qual')?.url || legacyDocs.qualUrl;

// //                                         const coreDocIds = ['id', 'cv', 'qual'];
// //                                         const customDocs = uploadedDocs.filter((d: any) => !coreDocIds.includes(d.id));

// //                                         return (
// //                                             <>
// //                                                 {renderDocRow('Certified ID Copy', 'id', idUrl)}
// //                                                 {renderDocRow('Highest Qualification', 'qual', qualUrl)}
// //                                                 {renderDocRow('Updated CV', 'cv', cvUrl)}

// //                                                 {customDocs.map((doc: any, idx: number) => (
// //                                                     renderDocRow(doc.name || 'Additional Document', doc.id || `custom_${idx}`, doc.url)
// //                                                 ))}

// //                                                 {!idUrl && !cvUrl && !qualUrl && customDocs.length === 0 && (
// //                                                     <div className="vp-empty-state" style={{ gridColumn: '1 / -1' }}>
// //                                                         <AlertCircle size={32} color="var(--mlab-grey)" />
// //                                                         <p>No compliance documents found on file.</p>
// //                                                     </div>
// //                                                 )}
// //                                             </>
// //                                         );
// //                                     })()}
// //                                 </div>
// //                             </div>
// //                         )}
// //                     </div>
// //                 </div>
// //             </main>

// //             {/* MODAL OVERLAY FOR SURVEY PLAYER POPUP */}
// //             {showSurveyPlayerModal && (
// //                 <SurveyEnginePlayer
// //                     surveyId={showSurveyPlayerModal.surveyId}
// //                     context={{
// //                         assessmentId: showSurveyPlayerModal.assessmentId,
// //                         cohortId: showSurveyPlayerModal.cohortId,
// //                         learnerId: enrollment.learnerId || user?.uid || '',
// //                         learnerName: enrollment.fullName || user?.fullName || '',
// //                         submissionId: showSurveyPlayerModal.submissionId
// //                     }}
// //                     onComplete={() => {
// //                         setShowSurveyPlayerModal(null);
// //                         toast.success("Survey feedback submitted! Thank you.");
// //                     }}
// //                     onSkip={() => setShowSurveyPlayerModal(null)}
// //                 />
// //             )}
// //         </div>
// //     );
// // };

// // export default ViewPortfolio;
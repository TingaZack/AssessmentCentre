// src/pages/FacilitatorDashboard/SubmissionReview/SubmissionReview.tsx

import React, { useState, useEffect, useRef, useMemo } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import {
    doc, getDoc, updateDoc, collection, setDoc, deleteField,
    getDocs, query, where, onSnapshot, writeBatch, arrayUnion
} from 'firebase/firestore';
import { db } from '../../../lib/firebase';
import { useStore } from '../../../store/useStore';
import {
    ArrowLeft, CheckCircle, AlertCircle, Clock, Award, ShieldCheck, Printer, Info, Lock,
    Loader2, Scale, Undo2, ShieldAlert, Unlock, Users, FileArchive, Timer, Video, Save, X,
    RefreshCw, Sparkles, MessageSquare, AlertTriangle, RotateCcw, Sliders, ClipboardCheck, Eye
} from 'lucide-react';
import { ToastContainer, useToast } from '../../../components/common/Toast/Toast';
import './SubmissionReview.css';
import { PastAttemptsArchive } from '../../../components/dashboard/PastAttemptsArchive/PastAttemptsArchive';
import { StatusModal, type StatusType } from '../../../components/common/StatusModal/StatusModal';
import { createPortal } from 'react-dom';
import { RemediationModal, ResolveAppealModal, ReturnToLearnerModal } from './SubmissionReview/SubmissionReviewModals';
import { RenderBlocks, type CriterionResult, type GradeData } from './SubmissionReview/SubmissionReviewBlocks';
import moment from 'moment';
import { GroupObservationMatrix } from './SubmissionReview/GroupObservationMatrix';
import { HistoryModal, type ProctorSession } from '../../../components/views/InvigilatorDashboard/InvigilatorDashboard';
import { ExcuseReopenModal } from './SubmissionReview/ExcuseReopenModal';
import type { CompetencyStatus } from '../../Portfolio/ViewPortfolio';
import {
    SecamRubricEvaluator,
    SecamPrintSummary,
    type SecamEvaluationPayload,
    type SecamLayoutMode
} from './SubmissionReview/SecamRubricEvaluator';

const getPortalTarget = (): HTMLElement => {
    const proctorRoot = document.getElementById('proctor-portal-root');
    if (proctorRoot) return proctorRoot;
    if (document.fullscreenElement) return document.fullscreenElement as HTMLElement;
    return document.body;
};

const hasValidSaqaId = (val: any): boolean => {
    const s = String(val ?? '').trim();
    if (!s || /^(n\/?a|none|null|undefined|-+|tbd|0+)$/i.test(s)) return false;
    return /^\d{5,7}$/.test(s);
};

const hasValidOccCode = (val: any): boolean => {
    const s = String(val ?? '').trim();
    if (!s || /^(n\/?a|none|null|undefined|-+|tbd|0+)$/i.test(s)) return false;
    return /\d{6}/.test(s);
};

// ─── PROCTOR EVIDENCE INSPECTOR WRAPPER ─────────────────────────────────────
const SubmissionProctorEvidenceModal = ({ submission, onClose }: { submission: any; onClose: () => void }) => {
    const [session, setSession] = useState<ProctorSession | null>(null);

    useEffect(() => {
        const fetchSession = async () => {
            try {
                const targetLearnerUid = submission?.learnerDeclaration?.learnerAuthUid || submission?.authUid || submission?.learnerId;
                const activeAssessmentId = submission?.assessmentId || 'unassigned_assessment';
                const sessionDocId = `${activeAssessmentId}_${targetLearnerUid}`;

                const sessionSnap = await getDoc(doc(db, 'live_proctor_sessions', sessionDocId));
                if (sessionSnap.exists()) {
                    setSession({ id: sessionSnap.id, ...sessionSnap.data() } as ProctorSession);
                } else {
                    setSession({
                        id: sessionDocId,
                        learnerId: targetLearnerUid,
                        learnerName: submission?.learnerDeclaration?.learnerName || 'Learner',
                        status: submission?.status === 'violation' ? 'violation' : 'offline',
                        latestWarning: submission?.systemNote || null,
                        lastHeartbeat: null,
                        violationHistory: submission?.violationHistory || []
                    });
                }
            } catch (e) {
                console.error('Failed to load proctoring session:', e);
            }
        };
        fetchSession();
    }, [submission]);

    if (!session) return null;

    return <HistoryModal session={session} onClose={onClose} />;
};

// ─── REVIEW STAGE CARD COMPONENT ─────────────────────────────────────────────
const ReviewStageCard = ({
    colorTheme, title, status, lockedMessage, awaitingTitle, awaitingMessage,
    showScore, scoreAwarded, scoreMax, scorePct, competencyStatus, activeControls,
    feedbackLabel, feedbackValue, onFeedbackChange, feedbackPlaceholder,
    signatureLabel, signatureUrl, signatureName, signatureDate, signatureMeta, signatureTagline,
    onSubmit, submitLabel, isSaving, timeOverrideValue, onTimeOverrideChange, autoTimeSeconds, autoSummedMinutes
}: any) => {
    const colorHex = colorTheme === 'blue' ? 'blue' : colorTheme === 'red' ? 'red' : '#22c55e';
    const colorHexDark = colorTheme === 'blue' ? '#1e3a8a' : colorTheme === 'red' ? '#7f1d1d' : '#14532d';
    const bgLight = colorTheme === 'blue' ? '#eff6ff' : colorTheme === 'red' ? '#fef2f2' : '#f0fdf4';
    const themeVar = colorTheme === 'blue' ? 'blue' : `var(--mlab-${colorTheme})`;

    const isPassing = ['C', 'HC', '3', '4', 'ENDORSED'].includes(String(competencyStatus || '').toUpperCase());

    const getCompLabel = (compStr: string) => {
        if (!compStr) return '';
        switch (String(compStr).toUpperCase()) {
            case 'HC': case '4': return 'Highly Competent (HC)';
            case 'C': case '3': return 'Competent (C)';
            case 'DEV': case '2': return 'Developing (DEV)';
            case 'NYC': case '1': return 'Not Yet Competent (NYC)';
            default: return compStr;
        }
    };

    return (
        <div className="sr-summary-card" style={{ marginBottom: '1.5rem', borderTop: `4px solid ${themeVar}` }}>
            <h3 className="sr-summary-title" style={{ color: themeVar }}>{title}</h3>
            {status === 'locked' && (
                <div style={{ background: '#f8fafc', padding: '1.5rem', borderRadius: '6px', textAlign: 'center', border: '1px dashed #cbd5e1', marginTop: '1rem' }}>
                    <Lock size={24} color="#94a3b8" style={{ margin: '0 auto 10px' }} />
                    <strong style={{ color: '#334155', display: 'block', fontSize: '0.9rem' }}>Locked</strong>
                    <p style={{ color: '#64748b', fontSize: '0.8rem', margin: '4px 0 0 0', lineHeight: 1.4 }}>{lockedMessage}</p>
                </div>
            )}
            {status === 'awaiting' && (
                <div style={{ background: '#f8fafc', padding: '1.5rem', borderRadius: '6px', textAlign: 'center', border: '1px dashed #cbd5e1', marginTop: '1rem' }}>
                    <Clock size={24} color={colorHex} style={{ margin: '0 auto 10px' }} />
                    <strong style={{ color: colorHexDark, display: 'block', fontSize: '0.9rem' }}>{awaitingTitle}</strong>
                    <p style={{ color: '#64748b', fontSize: '0.8rem', margin: '4px 0 0 0', lineHeight: 1.4 }}>{awaitingMessage}</p>
                </div>
            )}
            {(status === 'active' || status === 'done') && (
                <>
                    {showScore && (
                        <div className="sr-score-display" style={{ marginTop: '1rem', marginBottom: '1rem', display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                            <div className="sr-score-circle" style={{ borderColor: themeVar }}>
                                <span className="sr-score-val" style={{ color: themeVar }}>{scoreAwarded}</span>
                                <span className="sr-score-max" style={{ color: themeVar }}>/ {scoreMax}</span>
                            </div>
                            <div className="sr-score-percent" style={{ color: themeVar, marginBottom: competencyStatus ? '8px' : '0' }}>{scorePct}%</div>

                            {competencyStatus && (
                                <div style={{ marginTop: '6px' }}>
                                    <span style={{
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: '6px',
                                        padding: '4px 12px',
                                        borderRadius: '20px',
                                        fontSize: '0.78rem',
                                        fontWeight: 800,
                                        textTransform: 'uppercase',
                                        letterSpacing: '0.04em',
                                        background: isPassing ? '#dcfce7' : '#fee2e2',
                                        color: isPassing ? '#15803d' : '#b91c1c',
                                        border: `1px solid ${isPassing ? '#bbf7d0' : '#fecaca'}`
                                    }}>
                                        <Award size={13} />
                                        {getCompLabel(competencyStatus)}
                                    </span>
                                </div>
                            )}
                        </div>
                    )}
                    {activeControls}
                    <div className="sr-overall-feedback" style={{ marginTop: showScore || activeControls ? '1.5rem' : '1rem' }}>
                        <label className="sr-sidebar-label" style={{ color: themeVar }}>{feedbackLabel}</label>
                        {status === 'active' ? (
                            <textarea className="sr-textarea" rows={3} style={{ color: themeVar, fontStyle: 'italic', borderColor: themeVar, background: 'whitesmoke', fontWeight: 500 }} placeholder={feedbackPlaceholder} value={feedbackValue} onChange={e => onFeedbackChange(e.target.value)} />
                        ) : (
                            <div style={{ background: bgLight, padding: '10px', borderRadius: '6px', color: colorHexDark, fontStyle: 'italic', fontSize: '0.85rem', borderLeft: `3px solid ${colorHex}`, whiteSpace: 'pre-wrap' }}>
                                {feedbackValue || 'No overall remarks provided.'}
                            </div>
                        )}
                    </div>
                    {status === 'active' && (
                        <div style={{ marginTop: '1rem', background: bgLight, padding: '12px', borderRadius: '6px', border: `1px solid ${colorHex}40` }}>
                            <label style={{ fontSize: '0.8rem', fontWeight: 'bold', color: colorHexDark, display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '8px' }}>
                                <Clock size={14} /> Logged Grading / Review Time (Minutes)
                            </label>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '10px' }}>
                                <input type="number" min="1" style={{ width: '90px', padding: '6px', borderRadius: '4px', border: '1px solid #cbd5e1', fontSize: '0.9rem', background: autoSummedMinutes > 0 && timeOverrideValue === '' ? '#e0f2fe' : 'white' }} value={timeOverrideValue} onChange={(e) => onTimeOverrideChange(e.target.value)} placeholder={autoSummedMinutes > 0 ? autoSummedMinutes.toString() : Math.max(1, Math.floor(autoTimeSeconds / 60)).toString()} />
                            </div>
                        </div>
                    )}
                    {status === 'active' ? (
                        <div className="sr-action-area" style={{ marginTop: '1rem' }}>
                            <button className="sr-submit-btn" style={{ background: themeVar }} onClick={onSubmit} disabled={isSaving}>{submitLabel}</button>
                        </div>
                    ) : (
                        <div style={{ background: 'white', padding: '1rem', borderRadius: '8px', border: '1px solid #e2e8f0', marginTop: '1rem' }}>
                            <p style={{ margin: '0 0 8px 0', fontSize: '0.75rem', fontWeight: 'bold', color: themeVar, textTransform: 'uppercase' }}>{signatureLabel}</p>
                            {signatureUrl ? <img src={signatureUrl} alt="Signature" crossOrigin="anonymous" style={{ height: '40px', objectFit: 'contain', filter: `brightness(0) saturate(100%) ${colorTheme === 'blue' ? 'invert(31%) sepia(94%) saturate(1413%) hue-rotate(185deg) brightness(101%) contrast(101%)' : colorTheme === 'red' ? 'invert(13%) sepia(94%) saturate(7454%) hue-rotate(0deg) brightness(94%) contrast(116%)' : 'invert(29%) sepia(96%) saturate(1352%) hue-rotate(120deg) brightness(92%) contrast(101%)'}`, marginBottom: '8px' }} /> : <div style={{ height: '40px', color: themeVar, display: 'flex', alignItems: 'center', fontSize: '0.8rem', fontStyle: 'italic' }}>System Authenticated</div>}
                            <p style={{ margin: '0 0 4px 0', fontSize: '0.85rem', fontWeight: 'bold', color: themeVar }}>{signatureName}</p>
                            {signatureMeta && <p style={{ margin: '0 0 4px 0', fontSize: '0.8rem', color: themeVar }}>{signatureMeta}</p>}
                            {signatureDate && <p style={{ margin: 0, fontSize: '0.75rem', color: themeVar }}><Clock size={10} style={{ display: 'inline', verticalAlign: 'middle', marginRight: '4px' }} />{signatureDate}</p>}
                            {signatureTagline && <div className="sr-sig-line" style={{ borderTop: `1px dashed ${themeVar}`, paddingTop: '6px', marginTop: '6px', fontSize: '0.7rem', textTransform: 'uppercase', letterSpacing: '0.05em', color: themeVar }}>{signatureTagline}</div>}
                        </div>
                    )}
                </>
            )}
        </div>
    );
};

// ─── PREDEFINED AUDIT REASONS FOR TIMED ASSESSMENTS ─────────────────────────
const PRESET_EXTRA_TIME_REASONS = [
    'Network / Internet Disconnection',
    'Power Outage / Loadshedding',
    'Browser / IDE Technical Crash',
    'Hardware / Device Failure',
    'Invigilator / Facilitator Discretion',
    'Medical / Personal Emergency',
    'Accommodation for Learning Disability',
    'Other (Details specified below)'
];

// ─── EXTRA TIME MODAL WITH DROPDOWN + SUPPORTING EVIDENCE ───────────────────
const ExtraTimeModal: React.FC<{
    onClose: () => void;
    onSubmit: (minutes: number, reason: string) => void;
}> = ({ onClose, onSubmit }) => {
    const [minutes, setMinutes] = useState<number>(15);
    const [selectedPreset, setSelectedPreset] = useState<string>(PRESET_EXTRA_TIME_REASONS[0]);
    const [details, setDetails] = useState('');

    const handleSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        const combinedReason = details.trim()
            ? `${selectedPreset} — ${details.trim()}`
            : selectedPreset;
        if (minutes > 0 && combinedReason) {
            onSubmit(minutes, combinedReason);
        }
    };

    return createPortal(
        <div className="lfm-overlay" onClick={onClose} style={{ zIndex: 9999999, pointerEvents: 'auto' }}>
            <div className="lfm-modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: '520px' }}>
                <div className="lfm-header">
                    <h2 className="lfm-header__title">
                        <Timer size={16} /> Grant Extra Time
                    </h2>
                    <button className="lfm-close-btn" type="button" onClick={onClose}>
                        <X size={20} />
                    </button>
                </div>

                <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', flex: 1 }}>
                    <div className="lfm-body">
                        <div className="lfm-flags-panel" style={{ marginTop: 0 }}>
                            <p style={{ margin: 0, fontSize: '0.85rem', color: 'var(--mlab-blue)', lineHeight: 1.5 }}>
                                Add additional minutes to the learner's timer. If the assessment was locked due to time expiring or connection loss, <strong>this will automatically unlock it</strong> so they can continue.
                            </p>
                        </div>

                        <div className="lfm-fg">
                            <label>Minutes to Add *</label>
                            <input
                                className="lfm-input"
                                type="number"
                                min="1"
                                value={minutes}
                                onChange={(e) => setMinutes(Math.max(1, Number(e.target.value)))}
                                required
                            />
                        </div>

                        <div className="lfm-fg">
                            <label>Standard Audit Category *</label>
                            <select
                                className="lfm-input lfm-select"
                                value={selectedPreset}
                                onChange={(e) => setSelectedPreset(e.target.value)}
                                required
                            >
                                {PRESET_EXTRA_TIME_REASONS.map((reason, idx) => (
                                    <option key={idx} value={reason}>
                                        {reason}
                                    </option>
                                ))}
                            </select>
                        </div>

                        <div className="lfm-fg">
                            <label>Additional Notes / Supporting Evidence</label>
                            <textarea
                                className="lfm-input"
                                value={details}
                                onChange={(e) => setDetails(e.target.value)}
                                rows={3}
                                placeholder="Optional details (e.g., ticket number, invigilator notes, specific error message...)"
                                style={{ resize: 'vertical' }}
                            />
                        </div>
                    </div>

                    <div className="lfm-footer">
                        <button type="button" className="lfm-btn lfm-btn--ghost" onClick={onClose}>
                            Cancel
                        </button>
                        <button type="submit" className="lfm-btn lfm-btn--primary" disabled={minutes < 1}>
                            <Save size={13} /> Grant Time
                        </button>
                    </div>
                </form>
            </div>
        </div>,
        getPortalTarget()
    );
};

export const SubmissionReview: React.FC = () => {
    const { submissionId } = useParams<{ submissionId: string }>();
    const navigate = useNavigate();
    const { user, settings, cohorts = [], programmes = [], fetchCohorts, fetchProgrammes } = useStore();
    const toast = useToast();

    useEffect(() => {
        if (cohorts.length === 0 && fetchCohorts) fetchCohorts();
        if (programmes.length === 0 && fetchProgrammes) fetchProgrammes();
    }, [cohorts.length, programmes.length, fetchCohorts, fetchProgrammes]);

    const filterBlack = { height: '50px', objectFit: 'contain' as const, filter: 'brightness(0)', marginBottom: '8px' };
    const filterBlue = { height: '40px', objectFit: 'contain' as const, filter: 'brightness(0) saturate(100%) invert(31%) sepia(94%) saturate(1413%) hue-rotate(185deg) brightness(101%) contrast(101%)', marginBottom: '8px' };
    const filterRed = { height: '40px', objectFit: 'contain' as const, filter: 'brightness(0) saturate(100%) invert(13%) sepia(94%) saturate(7454%) hue-rotate(0deg) brightness(94%) contrast(116%)', marginBottom: '8px' };
    const filterGreen = { height: '40px', objectFit: 'contain' as const, filter: 'brightness(0) saturate(100%) invert(29%) sepia(96%) saturate(1352%) hue-rotate(120deg) brightness(92%) contrast(101%)', marginBottom: '8px' };

    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);

    const [submission, setSubmission] = useState<any>(null);
    const [assessment, setAssessment] = useState<any>(null);
    const [learner, setLearner] = useState<any>(null);

    const [proctorSession, setProctorSession] = useState<any>(null);

    const [learnerProfile, setLearnerProfile] = useState<any>(null);
    const [assessorProfile, setAssessorProfile] = useState<any>(null);
    const [moderatorProfile, setModeratorProfile] = useState<any>(null);
    const [facilitatorProfile, setFacilitatorProfile] = useState<any>(null);

    const [facBreakdown, setFacBreakdown] = useState<Record<string, GradeData>>({});
    const [assBreakdown, setAssBreakdown] = useState<Record<string, GradeData>>({});
    const [modBreakdown, setModBreakdown] = useState<Record<string, GradeData>>({});

    // SECAM RUBRIC EVALUATIONS & SPLIT-SCREEN / FLOATING LAYOUT STATE
    const [facSecamEval, setFacSecamEval] = useState<SecamEvaluationPayload | null>(null);
    const [assSecamEval, setAssSecamEval] = useState<SecamEvaluationPayload | null>(null);
    const [secamLayoutMode, setSecamLayoutMode] = useState<SecamLayoutMode>('docked');
    const [secamSidebarTab, setSecamSidebarTab] = useState<'rubric' | 'signoff'>('rubric');
    // Read-only inspector source toggle for Moderator / completed audit views
    const [modInspectSource, setModInspectSource] = useState<'assessor' | 'facilitator'>('assessor');
    const [modRecommendFrameworkSwitch, setModRecommendFrameworkSwitch] = useState<boolean>(false);

    const [facOverallFeedback, setFacOverallFeedback] = useState('');
    const [assOverallFeedback, setAssOverallFeedback] = useState('');
    const [competency, setCompetency] = useState<CompetencyStatus>(null);

    const [modFeedback, setModFeedback] = useState('');
    const [modOutcome, setModOutcome] = useState<'Endorsed' | 'Returned' | null>(null);

    const [facTimeOverride, setFacTimeOverride] = useState<number | ''>('');
    const [assTimeOverride, setAssTimeOverride] = useState<number | ''>('');
    const [modTimeOverride, setModTimeOverride] = useState<number | ''>('');
    const [learnerTimeOverride, setLearnerTimeOverride] = useState<number | ''>('');

    const [, setLiveTick] = useState(0);

    useEffect(() => {
        const interval = setInterval(() => setLiveTick(p => p + 1), 30000);
        return () => clearInterval(interval);
    }, []);

    const [historySnapshots, setHistorySnapshots] = useState<any[]>([]);

    const [modalConfig, setModalConfig] = useState<{
        isOpen: boolean;
        type: StatusType;
        title: string;
        message: string;
        onConfirm: () => void;
        onCancel?: () => void;
        confirmText?: string;
    } | null>(null);
    const [showRemediationModal, setShowRemediationModal] = useState(false);
    const [showReturnToLearnerModal, setShowReturnToLearnerModal] = useState(false);
    const [showResolveAppealModal, setShowResolveAppealModal] = useState(false);
    const [showProctorEvidenceModal, setShowProctorEvidenceModal] = useState(false);
    const [showExcuseModal, setShowExcuseModal] = useState(false);
    const [showExtraTimeModal, setShowExtraTimeModal] = useState(false);

    const [showGroupMatrix, setShowGroupMatrix] = useState(false);
    const [availablePeers, setAvailablePeers] = useState<any[]>([]);
    const [isFetchingPeers, setIsFetchingPeers] = useState(false);

    const [selectedGroupPeers, setSelectedGroupPeers] = useState<any[]>([]);
    const [groupMatrixGrades, setGroupMatrixGrades] = useState<Record<string, Record<string, boolean>>>({});
    const [groupTimeMatrix, setGroupTimeMatrix] = useState<Record<string, Record<string, { startTime?: string; endTime?: string }>>>({});
    const [groupRemarks, setGroupRemarks] = useState('');
    const [isGroupSessionActive, setIsGroupSessionActive] = useState(false);

    const [activeTabs, setActiveTabs] = useState<Record<string, string>>({});

    const saveTimeoutRef = useRef<NodeJS.Timeout | null>(null);
    const sessionStartRef = useRef<number>(performance.now());
    const initialFacTimeRef = useRef<number>(0);
    const initialAssTimeRef = useRef<number>(0);
    const initialModTimeRef = useRef<number>(0);

    const currentStatus = String(submission?.status || '').toLowerCase();
    const currentAttempt = submission?.attemptNumber || 1;

    const hasChecklists = assessment?.blocks?.some((b: any) => b.type === 'checklist');
    const hasWorkplace = assessment?.blocks?.some((b: any) => b.type === 'qcto_workplace');
    const hasLogbook = assessment?.blocks?.some((b: any) => b.type === 'logbook');
    const hasKnowledgeBlocks = assessment?.blocks?.some((b: any) => ['mcq', 'text', 'task', 'code_sandbox'].includes(b.type));
    const isWorkplaceModule = (hasWorkplace || hasLogbook) && !hasKnowledgeBlocks;

    const isPureKnowledge = hasKnowledgeBlocks && !hasChecklists && !hasWorkplace && !hasLogbook;
    const isAppealUpheld = submission?.appeal?.status === 'upheld';

    const isMissed = currentStatus === 'missed';
    const isViolation = currentStatus === 'violation';

    const hasExistingWork = Boolean(
        (submission?.answers && Object.keys(submission.answers).length > 0) ||
        submission?.startedAt ||
        submission?.rawLogData
    );

    const isAwaitingSignoff = currentStatus === 'awaiting_learner_signoff';
    const isSubmitted = ['submitted', 'awaiting_learner_signoff', 'facilitator_reviewed', 'returned', 'graded', 'moderated', 'appealed'].includes(currentStatus);
    const isFacDone = ['awaiting_learner_signoff', 'facilitator_reviewed', 'returned', 'graded', 'moderated', 'appealed'].includes(currentStatus);
    // Excluded 'returned' from isAssDone so Assessor can re-open and act when Moderator returns the script
    const isAssDone = ['graded', 'moderated', 'appealed'].includes(currentStatus);
    const isModDone = ['moderated', 'appealed'].includes(currentStatus);

    // DETECT SECAM / BOOTCAMP VS QCTO FRAMEWORK
    const matchedCohort = useMemo(
        () => cohorts.find((c: any) => c.id === (submission?.cohortId || learnerProfile?.cohortId)),
        [cohorts, submission?.cohortId, learnerProfile?.cohortId]
    );

    const matchedProg = useMemo(() => {
        const targetId =
            assessment?.linkedProgrammeId ||
            assessment?.programmeId ||
            matchedCohort?.programmeId ||
            (matchedCohort as any)?.qualificationId;
        if (targetId) {
            const byId = programmes.find((p: any) => p.id === targetId);
            if (byId) return byId;
        }
        const saqa = assessment?.moduleInfo?.saqaId || assessment?.moduleInfo?.saqaQualId;
        if (hasValidSaqaId(saqa)) {
            return programmes.find((p: any) => String(p.saqaId || '').trim() === String(saqa).trim());
        }
        return undefined;
    }, [programmes, assessment?.linkedProgrammeId, assessment?.programmeId, assessment?.moduleInfo?.saqaId, assessment?.moduleInfo?.saqaQualId, matchedCohort]);

    const qctoDetection = useMemo(() => {
        const explicitNonQcto = Boolean(
            submission?.isBootcamp === true ||
            submission?.framework === 'secam' ||
            assessment?.isBootcamp === true ||
            assessment?.framework === 'secam' ||
            (matchedCohort as any)?.isBootcamp === true ||
            (matchedCohort as any)?.framework === 'secam' ||
            (matchedProg as any)?.isBootcamp === true ||
            (matchedProg as any)?.framework === 'secam' ||
            (matchedProg as any)?.isAccredited === false
        );

        const isCodeTribeOrBootcampCohort = Boolean(
            explicitNonQcto ||
            /codetribe|bootcamp|secam/i.test(String(matchedCohort?.name || ''))
        );

        const modCode = String(submission?.moduleNumber || assessment?.moduleInfo?.moduleNumber || '');

        // Assessment-level QCTO indicators ALWAYS enforce QCTO (even inside a CodeTribe cohort)
        const isAssessmentQcto = Boolean(
            submission?.framework === 'qcto' ||
            assessment?.framework === 'qcto' ||
            (matchedCohort as any)?.framework === 'qcto' ||
            hasValidSaqaId(assessment?.moduleInfo?.saqaId || assessment?.moduleInfo?.saqaQualId) ||
            hasValidOccCode(assessment?.moduleInfo?.occupationalCode) ||
            /-(KM|PM|WM)-/i.test(modCode) ||
            hasWorkplace
        );

        // Programme-level QCTO inheritance only applies when NOT in a CodeTribe/Bootcamp cohort
        const isInheritedProgQcto = !isCodeTribeOrBootcampCohort && Boolean(
            (matchedProg as any)?.framework === 'qcto' ||
            hasValidSaqaId((matchedProg as any)?.saqaId)
        );

        const isQcto = !explicitNonQcto && (isAssessmentQcto || isInheritedProgQcto);
        return { isQcto, explicitNonQcto, isAssessmentQcto, isInheritedProgQcto, modCode };
    }, [submission, assessment, matchedCohort, matchedProg, hasWorkplace]);

    const isQctoProgramme = qctoDetection.isQcto;

    const autoDetectedSECAM = useMemo(() => {
        if (isQctoProgramme) return false;
        if (qctoDetection.explicitNonQcto) return true;

        return /bootcamp|secam/i.test(
            `${matchedCohort?.name || ''} ${matchedProg?.name || ''} ${assessment?.moduleInfo?.moduleName || ''}`
        );
    }, [isQctoProgramme, qctoDetection.explicitNonQcto, matchedCohort, matchedProg, assessment]);

    // QCTO programmes are strictly QCTO/SETA — SECAM is never permitted or shown.
    const isSECAM: boolean = isQctoProgramme
        ? false
        : typeof submission?.secamOverride === 'boolean'
            ? submission.secamOverride
            : autoDetectedSECAM;

    const isSummative = String(assessment?.type || '').toLowerCase().includes('summative');

    const isMentor = user?.role === 'mentor';
    const isFacilitator = user?.role === 'facilitator' || user?.role === 'assistant_facilitator';
    const isAssessor = user?.role === 'assessor';
    const isModerator = user?.role === 'moderator';
    const isAdmin = user?.role === 'admin' || user?.role === 'assistant_admin';
    const isSuperAdmin = Boolean(user?.isSuperAdmin);

    const secondaryRoles = Array.isArray(user?.secondaryRoles) ? user.secondaryRoles : [];
    const userAssignedCohorts = Array.isArray(user?.assignedCohortIds) ? user.assignedCohortIds : [];

    const isAssignedToCurrentCohort = Boolean(
        !submission?.cohortId ||
        userAssignedCohorts.length === 0 ||
        userAssignedCohorts.includes(submission.cohortId) ||
        isSuperAdmin
    );

    const isCertifiedAssessor = isAssessor ||
        secondaryRoles.includes('assessor') ||
        Boolean(user?.canMarkAssessments);

    const hasAssessorReg = Boolean(
        user?.assessorRegNumber ||
        user?.assessorRegistrationNumber ||
        submission?.grading?.assessorRegNumber
    );

    const hasAssessorRights = isSuperAdmin || (
        isAssignedToCurrentCohort && (
            isSECAM
                ? (isCertifiedAssessor || isFacilitator || isMentor)
                : (isCertifiedAssessor && hasAssessorReg)
        )
    );

    const hasFacilitatorRights = isSuperAdmin || (
        isAssignedToCurrentCohort && (
            isFacilitator ||
            isMentor ||
            Boolean(user?.canFacilitateCohorts) ||
            secondaryRoles.includes('facilitator')
        )
    );

    const hasModeratorRights = isSuperAdmin || (
        isAssignedToCurrentCohort && (
            isModerator ||
            secondaryRoles.includes('moderator')
        )
    );

    const isAdminOrFacilitator = isSuperAdmin || ((isAdmin || isFacilitator || hasFacilitatorRights) && isAssignedToCurrentCohort);

    const savedFacRole = submission?.grading?.facilitatorRole;
    const displayFacRole = isFacDone ? savedFacRole : user?.role;

    const facPanelTitle = displayFacRole === 'mentor' ? 'Workplace Mentor Verification' : 'Facilitator Pre-Marking';
    const facRemarksLabel = displayFacRole === 'mentor' ? 'Supervisor Comments' : 'Facilitator Remarks';
    const facSubmitLabel = displayFacRole === 'mentor' ? 'Verify & Send to Assessor' : 'Send to Assessor';
    const facReadOnlyLabel = displayFacRole === 'mentor' ? 'Workplace Mentor Verification' : 'Facilitator Pre-Mark';

    const canFacilitatorMark = !isSummative && hasFacilitatorRights && (
        currentStatus === 'submitted' ||
        (!isPureKnowledge && ['not_started', 'in_progress'].includes(currentStatus))
    );

    const canGrade = hasAssessorRights && (
        currentStatus === 'facilitator_reviewed' ||
        currentStatus === 'returned' ||
        currentStatus === 'missed' ||
        currentStatus === 'violation' ||
        (isSummative && currentStatus === 'submitted')
    );
    const canModerate = hasModeratorRights && currentStatus === 'graded';
    const canReturnToLearner = isMentor && ['submitted', 'in_progress'].includes(currentStatus);

    // FRAMEWORK LOCK & SWITCHING GOVERNANCE
    // Unlocks before Facilitator/Assessor submission, OR when Moderator returns recommending a framework switch.
    // Moderators can NEVER switch frameworks directly.
    const isReturnedForFrameworkFix =
        !isQctoProgramme &&
        currentStatus === 'returned' &&
        Boolean(submission?.moderation?.recommendFrameworkSwitch);

    const isFrameworkLocked = isQctoProgramme || ((isFacDone || isAssDone || isModDone) && !isReturnedForFrameworkFix);

    const canSwitchFramework =
        !isQctoProgramme &&
        !isFrameworkLocked &&
        !isModerator &&
        (isAdmin || isSuperAdmin || (!isSummative && hasFacilitatorRights) || canGrade);

    // // Diagnostic warning so you can immediately verify QCTO vs non-QCTO resolution in DevTools
    // useEffect(() => {
    //     if (!submission || !assessment) return;
    //     console.warn('[SECAM/QCTO Debug]', {
    //         isQctoProgramme,
    //         isSECAM,
    //         canSwitchFramework,
    //         isFrameworkLocked,
    //         reasons: qctoDetection.reasons,
    //         modCode: qctoDetection.modCode,
    //         userRole: user?.role,
    //         subFramework: submission?.framework,
    //         assFramework: assessment?.framework,
    //         assSaqaId: assessment?.moduleInfo?.saqaId,
    //         assOccCode: assessment?.moduleInfo?.occupationalCode,
    //         cohortName: matchedCohort?.name,
    //         cohortFramework: (matchedCohort as any)?.framework,
    //         progName: matchedProg?.name,
    //         progFramework: (matchedProg as any)?.framework,
    //         progSaqaId: (matchedProg as any)?.saqaId,
    //         progIsBootcamp: (matchedProg as any)?.isBootcamp,
    //     });
    // }, [submission?.id, assessment?.id, isQctoProgramme, isSECAM, canSwitchFramework, isFrameworkLocked, qctoDetection, matchedCohort, matchedProg, user?.role]);

    const isPast48Hours = useMemo(() => {
        const refDate = submission?.submittedAt || submission?.startedAt;
        if (!refDate) return false;
        const diffHours = (new Date().getTime() - new Date(refDate).getTime()) / (1000 * 60 * 60);
        return diffHours >= 48;
    }, [submission?.submittedAt, submission?.startedAt]);

    const disableExtraTime = isAssDone || isPast48Hours;

    // PROCTOR SNAPSHOT LISTENER
    useEffect(() => {
        if (!submission) return;
        const targetLearnerUid = submission?.learnerDeclaration?.learnerAuthUid || submission?.authUid || submission?.learnerId;
        const activeAssessmentId = submission?.assessmentId || 'unassigned_assessment';
        const sessionDocId = `${activeAssessmentId}_${targetLearnerUid}`;

        const unsubscribe = onSnapshot(
            doc(db, 'live_proctor_sessions', sessionDocId),
            (snap) => {
                if (snap.exists()) {
                    setProctorSession(snap.data());
                }
            },
            (err) => {
                console.warn('Live proctor session snapshot error caught:', err.message);
            }
        );
        return () => unsubscribe();
    }, [submission?.assessmentId, submission?.authUid, submission?.learnerId, submission?.learnerDeclaration]);

    // MAIN SUBMISSION SNAPSHOT LISTENER
    useEffect(() => {
        if (!submissionId) return;

        let isInitialLoad = true;

        const unsubscribe = onSnapshot(
            doc(db, 'learner_submissions', submissionId),
            async (subSnap) => {
                try {
                    if (!subSnap.exists()) throw new Error('Submission not found');
                    const subData = subSnap.data();

                    setSubmission({ id: subSnap.id, ...subData });

                    if (isInitialLoad) {
                        const assRef = doc(db, 'assessments', subData.assessmentId);
                        const assSnap = await getDoc(assRef);
                        if (!assSnap.exists()) throw new Error('Assessment template missing');
                        const assData: any = { id: assSnap.id, ...assSnap.data() };
                        setAssessment(assData);

                        const targetLearnerUid = subData.learnerDeclaration?.learnerAuthUid || subData.authUid || subData.learnerId;
                        const learnerRef = doc(db, 'learners', subData.learnerId || targetLearnerUid);
                        const learnerSnap = await getDoc(learnerRef);

                        let lData = null;
                        if (learnerSnap.exists()) {
                            lData = learnerSnap.data();
                        } else {
                            const fallbackQ = query(collection(db, 'learners'), where('authUid', '==', targetLearnerUid));
                            const fallbackSnap = await getDocs(fallbackQ);
                            if (!fallbackSnap.empty) {
                                lData = fallbackSnap.docs[0].data();
                            } else {
                                const fallbackQ2 = query(collection(db, 'learners'), where('idNumber', '==', subData.learnerId));
                                const fallbackSnap2 = await getDocs(fallbackQ2);
                                if (!fallbackSnap2.empty) lData = fallbackSnap2.docs[0].data();
                            }
                        }

                        if (lData) {
                            setLearner(lData);
                            setLearnerProfile(lData);
                        }

                        if (subData.grading?.gradedBy) {
                            const assProfSnap = await getDoc(doc(db, 'users', subData.grading.gradedBy));
                            if (assProfSnap.exists()) setAssessorProfile(assProfSnap.data());
                        }

                        if (subData.moderation?.moderatedBy) {
                            const modProfSnap = await getDoc(doc(db, 'users', subData.moderation.moderatedBy));
                            if (modProfSnap.exists()) setModeratorProfile(modProfSnap.data());
                        }

                        const facId = subData.latestCoachingLog?.facilitatorId || subData.grading?.facilitatorId;
                        if (facId) {
                            const facProfSnap = await getDoc(doc(db, 'users', facId));
                            if (facProfSnap.exists()) setFacilitatorProfile(facProfSnap.data());
                        }

                        const historyRef = collection(db, 'learner_submissions', submissionId, 'history');
                        const historySnapshotsRes = await getDocs(query(historyRef));
                        const hData = historySnapshotsRes.docs.map(d => ({ id: d.id, ...d.data() } as any));
                        hData.sort((a: any, b: any) => new Date(b.archivedAt).getTime() - new Date(a.archivedAt).getTime());
                        setHistorySnapshots(hData);

                        initialFacTimeRef.current = subData.grading?.facilitatorTimeSpent || 0;
                        initialAssTimeRef.current = subData.grading?.assessorTimeSpent || 0;
                        initialModTimeRef.current = subData.moderation?.timeSpent || 0;
                        sessionStartRef.current = performance.now();

                        let fBreakdown = subData.grading?.facilitatorBreakdown;
                        let aBreakdown = subData.grading?.assessorBreakdown;
                        let mBreakdown = subData.moderation?.breakdown;

                        const dbStatus = String(subData.status || '').toLowerCase();

                        const generateFreshBreakdown = (includeFeedback: boolean) => {
                            const fresh: Record<string, GradeData> = {};
                            assData.blocks?.forEach((block: any) => {
                                if (block.type === 'mcq') {
                                    const isCorrect = subData.answers?.[block.id] === block.correctOption;
                                    fresh[block.id] = { score: isCorrect ? (block.marks || 0) : 0, feedback: includeFeedback ? (isCorrect ? 'Auto-graded: Correct' : 'Auto-graded: Incorrect') : '', isCorrect };
                                } else if (block.type === 'text' || block.type === 'task' || block.type === 'code_sandbox') {
                                    fresh[block.id] = { score: 0, feedback: '', isCorrect: null };
                                } else if (block.type === 'checklist') {
                                    const critInit = block.criteria?.map(() => ({ status: null, comment: '', startTime: '', endTime: '' })) || [];
                                    fresh[block.id] = { score: 0, feedback: '', isCorrect: null, criteriaResults: critInit, obsDate: '', obsStartTime: '', obsEndTime: '', obsDeclaration: false };
                                } else if (block.type === 'logbook') {
                                    fresh[block.id] = { score: 0, feedback: '', isCorrect: null };
                                } else if (block.type === 'qcto_workplace') {
                                    const actInit = block.workActivities?.map(() => ({ status: null, comment: '' })) || [];
                                    fresh[block.id] = { score: 0, feedback: '', isCorrect: null, activityResults: actInit, obsDate: '', obsStartTime: '', obsEndTime: '', obsDeclaration: false };
                                }
                            });
                            return fresh;
                        };

                        if (!fBreakdown || Object.keys(fBreakdown).length === 0) {
                            if (subData.grading?.breakdown && Object.keys(subData.grading.breakdown).length > 0) fBreakdown = subData.grading.breakdown;
                            else fBreakdown = generateFreshBreakdown(true);
                        }
                        setFacBreakdown(fBreakdown);

                        if (!aBreakdown || Object.keys(aBreakdown).length === 0) {
                            if (['facilitator_reviewed', 'returned', 'graded', 'moderated', 'appealed'].includes(dbStatus)) {
                                aBreakdown = generateFreshBreakdown(false);
                                assData.blocks?.forEach((b: any) => {
                                    if ((b.type === 'checklist' || b.type === 'qcto_workplace') && fBreakdown[b.id]) {
                                        aBreakdown[b.id] = { ...JSON.parse(JSON.stringify(fBreakdown[b.id])), score: 0, feedback: '', isCorrect: null };
                                    }
                                });
                            } else {
                                aBreakdown = {};
                            }
                        }
                        setAssBreakdown(aBreakdown);

                        if (!mBreakdown || Object.keys(mBreakdown).length === 0) {
                            if (['graded', 'moderated', 'returned', 'appealed'].includes(dbStatus)) {
                                mBreakdown = generateFreshBreakdown(false);
                                assData.blocks?.forEach((b: any) => {
                                    if ((b.type === 'checklist' || b.type === 'qcto_workplace') && aBreakdown[b.id]) {
                                        mBreakdown[b.id] = { ...JSON.parse(JSON.stringify(aBreakdown[b.id])), score: 0, feedback: '', isCorrect: null };
                                    }
                                });
                            } else {
                                mBreakdown = {};
                            }
                        }
                        setModBreakdown(mBreakdown);

                        // Hydrate SECAM Rubric Evaluations (Facilitator & Assessor only — Moderator is read-only)
                        const savedFacSecam = subData.grading?.facilitatorSecamEvaluation || null;
                        const savedAssSecam = subData.grading?.assessorSecamEvaluation || savedFacSecam || null;
                        setFacSecamEval(savedFacSecam);
                        setAssSecamEval(savedAssSecam);
                        setModInspectSource(savedAssSecam ? 'assessor' : 'facilitator');
                        setModRecommendFrameworkSwitch(Boolean(subData.moderation?.recommendFrameworkSwitch));

                        setFacOverallFeedback(subData.grading?.facilitatorOverallFeedback || '');
                        setAssOverallFeedback(subData.grading?.assessorOverallFeedback || subData.grading?.overallFeedback || '');
                        setCompetency(subData.competency || null);
                        setModFeedback(subData.moderation?.feedback || '');
                        setModOutcome(subData.moderation?.outcome || null);
                        setLearnerTimeOverride(subData.learnerDurationOverride || '');

                        isInitialLoad = false;
                    }
                } catch (err: any) {
                    toast.error(err.message || 'Failed to load data.');
                } finally {
                    setLoading(false);
                }
            },
            (err) => {
                console.warn('Submission review snapshot error caught:', err.message);
                setLoading(false);
            }
        );

        return () => unsubscribe();
    }, [submissionId]);

    const groupSessionKey = useMemo(() => `group_obs_${assessment?.id}_${submission?.cohortId}_${user?.uid}`, [assessment?.id, submission?.cohortId, user?.uid]);

    useEffect(() => {
        if (!groupSessionKey) return;
        const saved = localStorage.getItem(groupSessionKey);
        if (saved) {
            try {
                const parsed = JSON.parse(saved);
                if (parsed.isGroupSessionActive) {
                    setSelectedGroupPeers(parsed.selectedGroupPeers || []);
                    setGroupMatrixGrades(parsed.groupMatrixGrades || {});
                    setGroupTimeMatrix(parsed.groupTimeMatrix || {});
                    setGroupRemarks(parsed.groupRemarks || '');
                    setIsGroupSessionActive(true);
                }
            } catch (e) {
                console.error('Failed to parse local group session cache', e);
            }
        }
    }, [groupSessionKey]);

    useEffect(() => {
        if (!groupSessionKey) return;
        if (isGroupSessionActive || selectedGroupPeers.length > 0) {
            localStorage.setItem(groupSessionKey, JSON.stringify({
                selectedGroupPeers,
                groupMatrixGrades,
                groupTimeMatrix,
                groupRemarks,
                isGroupSessionActive
            }));
        }
    }, [selectedGroupPeers, groupMatrixGrades, groupTimeMatrix, groupRemarks, isGroupSessionActive, groupSessionKey]);

    const getFacTime = () => initialFacTimeRef.current + (canFacilitatorMark ? Math.floor((performance.now() - sessionStartRef.current) / 1000) : 0);
    const getAssTime = () => initialAssTimeRef.current + (canGrade ? Math.floor((performance.now() - sessionStartRef.current) / 1000) : 0);
    const getModTime = () => initialModTimeRef.current + (canModerate ? Math.floor((performance.now() - sessionStartRef.current) / 1000) : 0);

    const resolveAssTime = () => assTimeOverride !== '' ? Number(assTimeOverride) * 60 : getAssTime();
    const resolveModTime = () => modTimeOverride !== '' ? Number(modTimeOverride) * 60 : getModTime();

    const groupCriteriaList = useMemo(() => {
        const list: any[] = [];
        if (!assessment?.blocks) return list;
        assessment.blocks.forEach((b: any) => {
            if (b.type === 'checklist') {
                const archivedSet = new Set<number>(Array.isArray(b.archivedCriteriaIndices) ? b.archivedCriteriaIndices : []);
                b.criteria?.forEach((crit: string, i: number) => {
                    if (archivedSet.has(i)) return;
                    list.push({ id: `${b.id}_${i}`, description: `[${b.title}] ${crit}`, blockId: b.id, index: i, type: 'checklist' });
                });
            } else if (b.type === 'qcto_workplace') {
                b.workActivities?.forEach((wa: any, i: number) => {
                    list.push({ id: `${b.id}_${i}`, description: `[${b.weCode}] ${wa.code}: ${wa.description}`, blockId: b.id, index: i, type: 'workplace' });
                });
            }
        });
        return list;
    }, [assessment]);

    const handleOpenGroupMode = async () => {
        setIsFetchingPeers(true);
        try {
            const q = query(
                collection(db, 'learner_submissions'),
                where('assessmentId', '==', assessment.id),
                where('cohortId', '==', submission.cohortId)
            );
            const snap = await getDocs(q);

            const peers: any[] = [];
            for (const docSnap of snap.docs) {
                if (docSnap.id === submission.id) continue;
                const subData = docSnap.data();

                const st = subData.status?.toLowerCase();
                if (['graded', 'moderated', 'appealed'].includes(st)) continue;

                let peerName = subData.learnerDeclaration?.learnerName || 'Unknown Learner';
                if (peerName === 'Unknown Learner' && subData.authUid) {
                    const uSnap = await getDoc(doc(db, 'users', subData.authUid));
                    if (uSnap.exists()) peerName = uSnap.data().fullName || peerName;
                }

                peers.push({ id: docSnap.id, name: peerName });
            }
            setAvailablePeers(peers);

            if (selectedGroupPeers.length === 0) {
                setSelectedGroupPeers([{ id: submission.id, name: learner?.fullName || 'Current Learner' }]);
            }

            setShowGroupMatrix(true);
        } catch (e) {
            toast.error('Failed to fetch available peers for group observation.');
        } finally {
            setIsFetchingPeers(false);
        }
    };

    const handleDisbandGroupSession = () => {
        setModalConfig({
            isOpen: true,
            type: 'warning',
            title: 'Disband Group Session?',
            message: 'Are you sure you want to disband this group session? Ongoing timers and unsaved grades will be cleared.',
            confirmText: 'Yes, Disband',
            onConfirm: () => {
                setModalConfig(null);
                setSelectedGroupPeers([]);
                setGroupMatrixGrades({});
                setGroupTimeMatrix({});
                setGroupRemarks('');
                setIsGroupSessionActive(false);
                localStorage.removeItem(groupSessionKey);
                setShowGroupMatrix(false);
                toast.info('Group session disbanded.');
            },
            onCancel: () => setModalConfig(null)
        });
    };

    const handleSaveGroupMatrix = async () => {
        setSaving(true);
        try {
            const nowIso = new Date().toISOString();
            const batch = writeBatch(db);

            const allSubIds = new Set<string>();
            Object.values(groupMatrixGrades).forEach(critMap => {
                Object.keys(critMap).forEach(subId => allSubIds.add(subId));
            });
            allSubIds.add(submission.id);

            for (const subId of Array.from(allSubIds)) {
                const subRef = doc(db, 'learner_submissions', subId);

                const individualSubSnap = await getDoc(subRef);
                if (!individualSubSnap.exists()) continue;
                const individualSubData = individualSubSnap.data();

                const patchPayload: Record<string, any> = {
                    'grading.facilitatorOverallFeedback': groupRemarks,
                    'grading.facilitatorId': user?.uid,
                    'grading.facilitatorName': user?.fullName,
                    'grading.facilitatorRole': user?.role,
                    'grading.facilitatorSignatureUrl': user?.signatureUrl,
                    'grading.facilitatorReviewedAt': nowIso,
                    lastStaffEditAt: nowIso
                };

                let individualTaskMinutes = 0;

                groupCriteriaList.forEach(crit => {
                    const isChecked = groupMatrixGrades[crit.id]?.[subId] || false;
                    const cellTime = groupTimeMatrix?.[crit.id]?.[subId] || {};
                    const baseBlockPath = `grading.facilitatorBreakdown.${crit.blockId}`;

                    if (crit.type === 'checklist') {
                        patchPayload[`${baseBlockPath}.criteriaResults.${crit.index}.status`] = isChecked ? 'C' : null;
                        if (cellTime.startTime) patchPayload[`${baseBlockPath}.criteriaResults.${crit.index}.startTime`] = cellTime.startTime;
                        if (cellTime.endTime) patchPayload[`${baseBlockPath}.criteriaResults.${crit.index}.endTime`] = cellTime.endTime;
                    } else if (crit.type === 'workplace') {
                        patchPayload[`${baseBlockPath}.activityResults.${crit.index}.status`] = isChecked ? 'C' : null;
                    }

                    if (isChecked) {
                        patchPayload[`${baseBlockPath}.obsDeclaration`] = true;
                    }

                    if (cellTime.startTime && cellTime.endTime) {
                        const diffMs = new Date(cellTime.endTime).getTime() - new Date(cellTime.startTime).getTime();
                        if (diffMs > 0) individualTaskMinutes += Math.floor(diffMs / 60000);
                    }
                });

                if (individualTaskMinutes > 0) {
                    patchPayload['grading.facilitatorTimeSpent'] = individualTaskMinutes * 60;
                } else if (subId === submission.id) {
                    patchPayload['grading.facilitatorTimeSpent'] = resolveFacTime();
                }

                if (!individualSubData.grading?.facilitatorStartedAt) {
                    patchPayload['grading.facilitatorStartedAt'] = nowIso;
                }

                const individualCurrentStatus = String(individualSubData.status || '').toLowerCase();
                const newStatus = ['not_started', 'in_progress'].includes(individualCurrentStatus)
                    ? 'awaiting_learner_signoff'
                    : individualSubData.status;

                patchPayload.status = newStatus;

                batch.update(subRef, patchPayload);
            }

            await batch.commit();

            const activeFacBreakdown = { ...facBreakdown };

            groupCriteriaList.forEach(crit => {
                if (!activeFacBreakdown[crit.blockId]) {
                    activeFacBreakdown[crit.blockId] = { score: 0, feedback: '', criteriaResults: [], activityResults: [] };
                }

                const isChecked = groupMatrixGrades[crit.id]?.[submission.id] || false;
                const cellTime = groupTimeMatrix?.[crit.id]?.[submission.id] || {};
                const targetBlock = activeFacBreakdown[crit.blockId];

                if (crit.type === 'checklist') {
                    if (!targetBlock.criteriaResults) {
                        targetBlock.criteriaResults = [];
                    }
                    const critResults = targetBlock.criteriaResults;
                    while (critResults.length <= crit.index) {
                        critResults.push({ status: null, comment: '', startTime: '', endTime: '' });
                    }
                    const currentItem = critResults[crit.index];
                    if (currentItem) {
                        currentItem.status = isChecked ? 'C' : null;
                        if (cellTime.startTime) currentItem.startTime = cellTime.startTime;
                        if (cellTime.endTime) currentItem.endTime = cellTime.endTime;
                    }
                }

                if (isChecked) targetBlock.obsDeclaration = true;
            });

            setFacBreakdown(activeFacBreakdown);
            setFacOverallFeedback(groupRemarks);
            toast.success('Group metrics and individual task timers synchronized successfully!');

            setSelectedGroupPeers([]);
            setGroupMatrixGrades({});
            setGroupTimeMatrix({});
            setGroupRemarks('');
            setIsGroupSessionActive(false);
            localStorage.removeItem(groupSessionKey);
            setShowGroupMatrix(false);
        } catch (e) {
            console.error(e);
            toast.error('Failed to commit group matrix update configurations.');
        } finally {
            setSaving(false);
        }
    };

    const handleFacOverallFeedbackChange = (val: string) => {
        if (!canFacilitatorMark) return;
        setFacOverallFeedback(val);
        triggerAutoSave(facBreakdown, assBreakdown, modBreakdown, val, assOverallFeedback, modFeedback, competency, modOutcome);
    };

    const handleAssOverallFeedbackChange = (val: string) => {
        if (!canGrade) return;
        setAssOverallFeedback(val);
        triggerAutoSave(facBreakdown, assBreakdown, modBreakdown, facOverallFeedback, val, modFeedback, competency, modOutcome);
    };

    const handleModFeedbackChange = (val: string) => {
        if (!canModerate) return;
        setModFeedback(val);
        triggerAutoSave(facBreakdown, assBreakdown, modBreakdown, facOverallFeedback, assOverallFeedback, val, competency, modOutcome);
    };

    const handleCompetencySelect = (val: CompetencyStatus) => {
        if (!canGrade) return;
        setCompetency(val);
        triggerAutoSave(facBreakdown, assBreakdown, modBreakdown, facOverallFeedback, assOverallFeedback, modFeedback, val, modOutcome);
    };

    const handleModOutcomeSelect = (val: 'Endorsed' | 'Returned') => {
        if (!canModerate) return;
        setModOutcome(val);
        if (val !== 'Returned') {
            setModRecommendFrameworkSwitch(false);
        }
        triggerAutoSave(facBreakdown, assBreakdown, modBreakdown, facOverallFeedback, assOverallFeedback, modFeedback, competency, val);
    };

    const handleLearnerTimeOverrideChange = (val: string) => {
        const parsedVal = val === '' ? '' : Math.max(1, parseInt(val) || 0);
        setLearnerTimeOverride(parsedVal);
        setSubmission((prev: any) => ({ ...prev, learnerDurationOverride: parsedVal }));
        triggerAutoSave(facBreakdown, assBreakdown, modBreakdown, facOverallFeedback, assOverallFeedback, modFeedback, competency, modOutcome);
    };

    // Only Facilitator (pre-mark) and Assessor (official grade) may modify SECAM rubric ratings.
    // Moderator is strictly read-only.
    const handleSecamEvaluationChange = (nextEval: SecamEvaluationPayload) => {
        if (!isSECAM) return;
        if (!canFacilitatorMark && !canGrade) return;

        let nextFacSecam = facSecamEval;
        let nextAssSecam = assSecamEval;
        let nextComp = competency;

        if (canFacilitatorMark) {
            nextFacSecam = nextEval;
            setFacSecamEval(nextEval);
        } else if (canGrade) {
            nextAssSecam = nextEval;
            setAssSecamEval(nextEval);
            if (nextEval.recommendedCompetency) {
                nextComp = nextEval.recommendedCompetency;
                setCompetency(nextEval.recommendedCompetency);
            }
        }

        triggerAutoSave(
            facBreakdown,
            assBreakdown,
            modBreakdown,
            facOverallFeedback,
            assOverallFeedback,
            modFeedback,
            nextComp,
            modOutcome,
            { facSecam: nextFacSecam, assSecam: nextAssSecam }
        );
    };

    const triggerAutoSave = (
        fBreak: any,
        aBreak: any,
        mBreak: any,
        fOverall: string,
        aOverall: string,
        updatedModFeedback: string,
        updatedCompetency: string | null,
        updatedModOutcome: string | null,
        secamOverrides?: {
            facSecam?: SecamEvaluationPayload | null;
            assSecam?: SecamEvaluationPayload | null;
        }
    ) => {
        if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current);
        setSaving(true);
        saveTimeoutRef.current = setTimeout(async () => {
            if (!submission?.id) return;
            try {
                const updatePayload: any = {
                    'grading.facilitatorBreakdown': fBreak,
                    'grading.assessorBreakdown': aBreak,
                    'moderation.breakdown': mBreak,
                    'grading.facilitatorOverallFeedback': fOverall,
                    'grading.assessorOverallFeedback': aOverall,
                    'moderation.feedback': updatedModFeedback,
                    learnerDurationOverride: learnerTimeOverride === '' ? deleteField() : Number(learnerTimeOverride),
                    lastStaffEditAt: new Date().toISOString()
                };

                if (isSECAM) {
                    const activeFacSecam = secamOverrides?.facSecam !== undefined ? secamOverrides.facSecam : facSecamEval;
                    const activeAssSecam = secamOverrides?.assSecam !== undefined ? secamOverrides.assSecam : assSecamEval;
                    if (canFacilitatorMark && activeFacSecam) updatePayload['grading.facilitatorSecamEvaluation'] = activeFacSecam;
                    if (canGrade && activeAssSecam) updatePayload['grading.assessorSecamEvaluation'] = activeAssSecam;
                }

                if (canGrade && updatedCompetency !== null) updatePayload.competency = updatedCompetency;
                if (canModerate && updatedModOutcome !== null) {
                    updatePayload['moderation.outcome'] = updatedModOutcome;
                    updatePayload['moderation.recommendFrameworkSwitch'] =
                        !isQctoProgramme && updatedModOutcome === 'Returned' ? modRecommendFrameworkSwitch : false;
                }

                if (canFacilitatorMark) updatePayload['grading.facilitatorTimeSpent'] = resolveFacTime();
                if (canGrade) updatePayload['grading.assessorTimeSpent'] = resolveAssTime();
                if (canModerate) updatePayload['moderation.timeSpent'] = resolveModTime();

                const nowIso = new Date().toISOString();
                if (canFacilitatorMark && !submission.grading?.facilitatorStartedAt) {
                    updatePayload['grading.facilitatorStartedAt'] = nowIso;
                    setSubmission((prev: any) => ({ ...prev, grading: { ...prev.grading, facilitatorStartedAt: nowIso } }));
                }
                if (canGrade && !submission.grading?.assessorStartedAt) {
                    updatePayload['grading.assessorStartedAt'] = nowIso;
                    setSubmission((prev: any) => ({ ...prev, grading: { ...prev.grading, assessorStartedAt: nowIso } }));
                }
                if (canModerate && !submission.moderation?.moderatorStartedAt) {
                    updatePayload['moderation.moderatorStartedAt'] = nowIso;
                    setSubmission((prev: any) => ({ ...prev, moderation: { ...prev.moderation, moderatorStartedAt: nowIso } }));
                }
                await updateDoc(doc(db, 'learner_submissions', submission.id), updatePayload);
            } catch (error) {
                console.error('Auto-save failed:', error);
            } finally {
                setSaving(false);
            }
        }, 1500);
    };

    const computedLearnerDurationText = useMemo(() => {
        if (submission?.learnerDurationOverride) {
            return `${submission.learnerDurationOverride}m 0s (Manually Adjusted)`;
        }
        if (submission?.startedAt && submission?.submittedAt) {
            const diffSecs = Math.floor((new Date(submission.submittedAt).getTime() - new Date(submission.startedAt).getTime()) / 1000);
            const h = Math.floor(diffSecs / 3600), m = Math.floor((diffSecs % 3600) / 60), s = diffSecs % 60;
            return h > 0 ? `${h}h ${m}m ${s}s` : `${m}m ${s}s`;
        }
        return 'N/A';
    }, [submission?.startedAt, submission?.submittedAt, submission?.learnerDurationOverride]);

    const executeZeroGrade = () => {
        setModalConfig({
            isOpen: true,
            type: 'warning',
            title: 'Assign Zero-Grade?',
            message: 'Are you sure you want to assign a Zero-Grade for this submission? This action cannot be undone.',
            confirmText: 'Yes, Assign Zero',
            onConfirm: async () => {
                setModalConfig(null);
                setSaving(true);
                try {
                    const fallbackAssessorReg =
                        (user as any)?.assessorRegNumber ||
                        (user as any)?.assessorRegistrationNumber ||
                        ((user as any)?.idNumber ? `ID: ${(user as any).idNumber}` : `ADMIN-OVERRIDE (${user?.fullName})`);

                    await updateDoc(doc(db, 'learner_submissions', submission.id), {
                        status: 'graded',
                        marks: 0,
                        competency: 'NYC',
                        'grading.assessorOverallFeedback': submission?.systemNote || 'Unexcused Absence / Security Violation: Learner failed to complete the assessment successfully.',
                        'grading.gradedBy': user?.uid,
                        'grading.assessorName': user?.fullName,
                        'grading.assessorSignatureUrl': user?.signatureUrl,
                        'grading.assessorRegNumber': fallbackAssessorReg,
                        'grading.gradedAt': new Date().toISOString(),
                        lastStaffEditAt: new Date().toISOString()
                    });
                    toast.success('Zero-Grade officially assigned.');
                    setTimeout(() => window.location.reload(), 1000);
                } catch (e) {
                    toast.error('Failed to apply zero grade.');
                } finally {
                    setSaving(false);
                }
            },
            onCancel: () => setModalConfig(null)
        });
    };

    const handleReopenMissedAssessment = () => {
        setShowExcuseModal(true);
    };

    const executeExcuseAndReopen = async (excuseReason: string) => {
        setShowExcuseModal(false);
        setSaving(true);

        try {
            const timestampIso = new Date().toISOString();

            const excuseLogEntry = {
                excusedAt: timestampIso,
                excusedBy: user?.uid,
                excusedByName: user?.fullName || 'Staff Member',
                excusedByRole: user?.role || 'facilitator',
                reason: excuseReason,
                previousStatus: currentStatus,
                previousSystemNote: submission?.systemNote || null
            };

            const historyRef = doc(collection(db, 'learner_submissions', submission.id, 'history'));
            await setDoc(historyRef, {
                ...submission,
                archivedAt: timestampIso,
                snapshotReason: 'Attempt Restarted - Internet/Tech Failure Excused'
            });

            const subRef = doc(db, 'learner_submissions', submission.id);
            await updateDoc(subRef, {
                status: 'not_started',
                overrideUnlock: true,
                hasOverride: true,
                startedAt: deleteField(),
                submittedAt: deleteField(),
                isTerminated: deleteField(),
                terminatedAt: deleteField(),
                terminationReason: deleteField(),
                invigilationBreached: deleteField(),
                isMissed: deleteField(),
                missedAt: deleteField(),
                timeExpired: deleteField(),
                attemptNumber: (submission.attemptNumber || 1) + 1,
                systemNote: `Excused & Restarted by ${user?.fullName || 'Staff'}: "${excuseReason}"`,
                excusedLogs: arrayUnion(excuseLogEntry),
                lastStaffEditAt: timestampIso
            });

            setSubmission((prev: any) => ({
                ...prev,
                status: 'not_started',
                overrideUnlock: true,
                attemptNumber: (prev.attemptNumber || 1) + 1,
                systemNote: `Excused: ${excuseReason}`
            }));

            toast.success('Assessment excused and reopened for learner. Timer reset.');
        } catch (e) {
            console.error('Failed to excuse and reopen assessment:', e);
            toast.error('Failed to update submission record.');
        } finally {
            setSaving(false);
        }
    };

    const handleRecoverToSubmitted = async () => {
        setModalConfig({
            isOpen: true,
            type: 'info',
            title: 'Recover Attempt 1 Work?',
            message: 'The system detected saved answers for Attempt 1. Because this work was never graded, recovering it will reset the counter back to Attempt 1, clear any premature remediation coaching logs, and submit the work for official grading.',
            confirmText: 'Recover as Attempt 1',
            onConfirm: async () => {
                setModalConfig(null);
                setSaving(true);
                try {
                    await updateDoc(doc(db, 'learner_submissions', submission.id), {
                        status: 'submitted',
                        submittedAt: submission.submittedAt || new Date().toISOString(),
                        isMissed: deleteField(),
                        missedAt: deleteField(),
                        attemptNumber: 1,
                        latestCoachingLog: deleteField(),
                        coachingLog: deleteField(),
                        coachingRequested: deleteField(),
                        coachingRequestedAt: deleteField(),
                        systemNote: `Attempt 1 work recovered from 'missed' state by ${user?.fullName}. Premature Attempt 2 reassessment cleared.`,
                        lastStaffEditAt: new Date().toISOString()
                    });
                    toast.success('Attempt 1 recovered and submitted for grading!');
                    setTimeout(() => window.location.reload(), 1200);
                } catch (e) {
                    toast.error('Failed to recover attempt.');
                } finally {
                    setSaving(false);
                }
            },
            onCancel: () => setModalConfig(null)
        });
    };

    const grantExtraTime = async (minutes: number, reason: string = 'Staff granted extra time') => {
        setSaving(true);
        const targetSubId = submissionId || submission?.id;

        try {
            const subRef = doc(db, 'learner_submissions', targetSubId);
            const timestampIso = new Date().toISOString();
            const nowMs = Date.now();

            const extraTimeLog = {
                grantedAt: timestampIso,
                grantedBy: user?.uid,
                grantedByName: user?.fullName || 'Staff',
                minutesAdded: minutes,
                reason
            };

            const baseLimitMins = assessment?.moduleInfo?.timeLimit || 60;

            let usedBaseMins = baseLimitMins;
            if (submission?.startedAt) {
                const startMs = new Date(submission.startedAt).getTime();
                const endMs = submission?.submittedAt ? new Date(submission.submittedAt).getTime() : nowMs;
                const diffMins = Math.floor((endMs - startMs) / 60000);
                usedBaseMins = Math.min(baseLimitMins, Math.max(0, diffMins));
            }

            const newStartIso = new Date(nowMs - (usedBaseMins * 60 * 1000)).toISOString();

            const payload: any = {
                status: 'in_progress',
                extraTimeGranted: (submission?.extraTimeGranted || 0) + minutes,
                extraTimeLogs: arrayUnion(extraTimeLog),
                startedAt: newStartIso,
                lastStaffEditAt: timestampIso
            };

            if (submission?.submittedAt || submission?.autoSubmitted) {
                payload.previousSubmissionAudit = {
                    submittedAt: submission.submittedAt || null,
                    autoSubmitted: submission.autoSubmitted || false,
                    unlockedAt: timestampIso,
                    unlockedBy: user?.uid,
                    unlockedByName: user?.fullName || 'Staff'
                };
                payload.submittedAt = deleteField();
                payload.autoSubmitted = deleteField();
            }

            await updateDoc(subRef, payload);

            setSubmission((prev: any) => {
                const next = {
                    ...prev,
                    status: 'in_progress',
                    startedAt: newStartIso,
                    extraTimeGranted: (prev?.extraTimeGranted || 0) + minutes,
                    previousSubmissionAudit: payload.previousSubmissionAudit || prev?.previousSubmissionAudit
                };
                if (payload.submittedAt) delete next.submittedAt;
                if (payload.autoSubmitted) delete next.autoSubmitted;
                return next;
            });

            toast.success(`Granted ${minutes} extra minutes! Assessment unlocked and resumed.`);
            setShowExtraTimeModal(false);
        } catch (error: any) {
            console.error('❌ Extra time update failed:', error);
            toast.error(`Failed to grant extra time: ${error.message}`);
        } finally {
            setSaving(false);
        }
    };

    const toggleDeferredAccess = async () => {
        setSaving(true);
        const newState = !submission.overrideUnlock;
        try {
            const subRef = doc(db, 'learner_submissions', submissionId!);
            await updateDoc(subRef, {
                overrideUnlock: newState,
                lastStaffEditAt: new Date().toISOString()
            });
            setSubmission((prev: any) => ({ ...prev, overrideUnlock: newState }));
            toast.success(newState ? 'Deferred access granted. Assessment unlocked!' : 'Deferred access revoked. Assessment locked.');
        } catch (error) {
            toast.error('Failed to update access settings.');
        } finally {
            setSaving(false);
        }
    };

    const getActiveBreakdownData = (blockId: string) => {
        if (canFacilitatorMark) return { ...facBreakdown[blockId] };
        if (canGrade) return { ...assBreakdown[blockId] };
        if (canModerate) return { ...modBreakdown[blockId] };
        return null;
    };

    const setActiveBreakdownData = (blockId: string, newData: GradeData) => {
        if (canFacilitatorMark) {
            const next = { ...facBreakdown, [blockId]: newData };
            setFacBreakdown(next); triggerAutoSave(next, assBreakdown, modBreakdown, facOverallFeedback, assOverallFeedback, modFeedback, competency, modOutcome);
        } else if (canGrade) {
            const next = { ...assBreakdown, [blockId]: newData };
            setAssBreakdown(next); triggerAutoSave(facBreakdown, next, modBreakdown, facOverallFeedback, assOverallFeedback, modFeedback, competency, modOutcome);
        } else if (canModerate) {
            const next = { ...modBreakdown, [blockId]: newData };
            setModBreakdown(next); triggerAutoSave(facBreakdown, assBreakdown, next, facOverallFeedback, assOverallFeedback, modFeedback, competency, modOutcome);
        }
    };

    const handleVisualMark = (blockId: string, isCorrect: boolean, maxMarks: number) => {
        const active = getActiveBreakdownData(blockId);
        if (!active) return;
        active.isCorrect = isCorrect;
        active.score = isCorrect ? maxMarks : 0;
        setActiveBreakdownData(blockId, active);
    };

    const handleScoreChange = (blockId: string, score: number, max: number) => {
        const active = getActiveBreakdownData(blockId);
        if (!active) return;
        active.score = Math.min(Math.max(0, score), max);
        setActiveBreakdownData(blockId, active);
    };

    const handleFeedbackChange = (blockId: string, feedback: string) => {
        const active = getActiveBreakdownData(blockId);
        if (!active) return;
        active.feedback = feedback;
        setActiveBreakdownData(blockId, active);
    };

    const handleCriterionChange = (blockId: string, index: number, field: keyof CriterionResult, value: any) => {
        const active = getActiveBreakdownData(blockId);
        if (!active) return;
        const crits = [...(active.criteriaResults || [])];
        if (!crits[index]) crits[index] = { status: null, comment: '', startTime: '', endTime: '' };
        crits[index] = { ...crits[index], [field]: value };
        active.criteriaResults = crits;
        const block = assessment?.blocks?.find((b: any) => b.id === blockId);
        const total = block?.criteria?.length || 0;
        const archivedSet = new Set<number>(Array.isArray(block?.archivedCriteriaIndices) ? block.archivedCriteriaIndices : []);
        const activeIndices = Array.from({ length: total }, (_, idx) => idx).filter((idx) => !archivedSet.has(idx));
        if (activeIndices.length > 0 && activeIndices.every((idx) => crits[idx]?.status)) {
            active.isCorrect = activeIndices.every((idx) => ['C', 'HC'].includes(String(crits[idx]?.status || '').toUpperCase()));
        }
        setActiveBreakdownData(blockId, active);
    };

    const handleActivityStatusChange = (blockId: string, index: number, status: CompetencyStatus) => {
        const active = getActiveBreakdownData(blockId);
        if (!active) return;
        const activities = [...(active.activityResults || [])];
        if (!activities[index]) activities[index] = { status: null, comment: '' };
        activities[index].status = status;
        active.activityResults = activities;
        const block = assessment?.blocks?.find((b: any) => b.id === blockId);
        const total = block?.workActivities?.length || 0;
        if (total > 0 && activities.length >= total && activities.slice(0, total).every((a: any) => a?.status)) {
            active.isCorrect = activities.slice(0, total).every((a: any) => ['C', 'HC'].includes(String(a?.status || '').toUpperCase()));
        }
        setActiveBreakdownData(blockId, active);
    };

    const handleActivityCommentChange = (blockId: string, index: number, comment: string) => {
        const active = getActiveBreakdownData(blockId);
        if (!active) return;
        const activities = [...(active.activityResults || [])];
        if (!activities[index]) activities[index] = { status: null, comment: '' };
        activities[index].comment = comment;
        active.activityResults = activities;
        setActiveBreakdownData(blockId, active);
    };

    const handleGlobalChecklistChange = (blockId: string, field: 'obsDate' | 'obsStartTime' | 'obsEndTime' | 'obsDeclaration', value: any) => {
        const active = getActiveBreakdownData(blockId);
        if (!active) return;
        (active as any)[field] = value;
        setActiveBreakdownData(blockId, active);
    };

    const handleSetToNow = (blockId: string, field: 'obsDate' | 'obsStartTime' | 'obsEndTime') => {
        if (field === 'obsDate') handleGlobalChecklistChange(blockId, field, moment().format('YYYY-MM-DD'));
        else handleGlobalChecklistChange(blockId, field, moment().format('HH:mm'));
    };

    const executeReturnToLearner = async (reason: string) => {
        setShowReturnToLearnerModal(false);
        setSaving(true);
        try {
            await updateDoc(doc(db, 'learner_submissions', submission.id), {
                status: 'in_progress',
                mentorReturnReason: reason,
                mentorReturnedAt: new Date().toISOString(),
                mentorReturnedBy: user?.uid,
                mentorReturnedByName: user?.fullName,
                lastStaffEditAt: new Date().toISOString(),
            });
            toast.success('Logbook returned to learner for correction.');
            setTimeout(() => navigate(-1), 1500);
        } catch (err) {
            toast.error('Failed to return logbook to learner.');
        } finally {
            setSaving(false);
        }
    };

    const executeRemediation = async (coachingDate: string, coachingNotes: string) => {
        setShowRemediationModal(false);
        setSaving(true);
        try {
            const historyRef = doc(collection(db, 'learner_submissions', submission.id, 'history'));
            await setDoc(historyRef, {
                ...submission, archivedAt: new Date().toISOString(), snapshotReason: 'Remediation requested after NYC outcome',
                coachingLog: { date: coachingDate, notes: coachingNotes, facilitatorId: user?.uid, facilitatorName: user?.fullName }
            });
            await updateDoc(doc(db, 'learner_submissions', submission.id), {
                status: 'not_started',
                startedAt: deleteField(),
                competency: deleteField(),
                grading: deleteField(),
                moderation: deleteField(),
                submittedAt: deleteField(),
                learnerDeclaration: deleteField(),
                isTerminated: deleteField(),
                terminatedAt: deleteField(),
                terminationReason: deleteField(),
                invigilationBreached: deleteField(),
                isMissed: deleteField(),
                missedAt: deleteField(),
                timeExpired: deleteField(),
                hasOverride: true,
                overrideUnlock: true,
                attemptNumber: (submission.attemptNumber || 1) + 1,
                lastStaffEditAt: new Date().toISOString(),
                latestCoachingLog: { date: coachingDate, notes: coachingNotes, facilitatorId: user?.uid, facilitatorName: user?.fullName, acknowledged: false }
            });
            toast.success('Workbook grading cleared and unlocked for learner!');
            setTimeout(() => navigate(-1), 1500);
        } catch (err) { toast.error('Failed to unlock for remediation.'); } finally { setSaving(false); }
    };

    const executeAppealResolution = async (decision: 'overturn' | 'new_attempt' | 'reject', notes: string) => {
        setShowResolveAppealModal(false);
        setSaving(true);
        try {
            const historyRef = doc(collection(db, 'learner_submissions', submission.id, 'history'));
            await setDoc(historyRef, {
                ...submission, archivedAt: new Date().toISOString(), snapshotReason: `Appeal Resolution: ${decision}`
            });

            const updatePayload: any = {
                'appeal.status': decision === 'overturn' || decision === 'new_attempt' ? 'upheld' : 'rejected',
                'appeal.resolutionNotes': notes,
                'appeal.resolvedBy': user?.uid,
                'appeal.resolvedByName': user?.fullName,
                'appeal.resolvedAt': new Date().toISOString(),
                lastStaffEditAt: new Date().toISOString()
            };

            if (decision === 'overturn') {
                updatePayload.status = 'moderated';
                updatePayload.competency = 'C';
                updatePayload['moderation.outcome'] = 'Endorsed';
                updatePayload['moderation.feedback'] = `APPEAL UPHELD: ${notes}`;
            } else if (decision === 'new_attempt') {
                updatePayload.status = 'not_started';
                updatePayload.startedAt = deleteField();
                updatePayload.competency = deleteField();
                updatePayload.grading = deleteField();
                updatePayload.moderation = deleteField();
                updatePayload.submittedAt = deleteField();
                updatePayload.learnerDeclaration = deleteField();
                updatePayload.attemptNumber = (submission.attemptNumber || 1) + 1;
            } else if (decision === 'reject') {
                updatePayload.status = 'moderated';
            }

            await updateDoc(doc(db, 'learner_submissions', submission.id), updatePayload);
            toast.success('Appeal resolved successfully!');
            setTimeout(() => window.location.reload(), 1500);
        } catch (err) {
            toast.error('Failed to resolve appeal.');
        } finally {
            setSaving(false);
        }
    };

    const getTotals = (breakdown: Record<string, GradeData>, secamEval?: SecamEvaluationPayload | null) => {
        if (isSECAM && secamEval && secamEval.activeWeightTotal > 0) {
            const max = assessment?.totalMarks || 100;
            const pct = Math.round(secamEval.normalizedPercentage);
            const score = Math.round((secamEval.normalizedPercentage / 100) * max);
            return { score, max, pct };
        }

        let score = 0;
        if (assessment?.blocks) {
            assessment.blocks.forEach((block: any) => {
                const grade = breakdown[block.id];
                if (grade) {
                    let blockScore = Number(grade.score);
                    if (isNaN(blockScore) || grade.score === null || grade.score === undefined) {
                        if (grade.isCorrect === true) blockScore = Number(block.marks) || 0;
                        else blockScore = 0;
                    }
                    score += blockScore;
                }
            });
        } else {
            score = Object.values(breakdown).reduce((sum, g) => sum + (Number(g.score) || 0), 0);
        }

        const max = assessment?.totalMarks || 0;
        const pct = max > 0 ? Math.round((score / max) * 100) : 0;
        return { score, max, pct };
    };

    const facTotals = getTotals(facBreakdown, facSecamEval);
    const assTotals = getTotals(assBreakdown, assSecamEval);
    // Moderator audits the Assessor's score under SECAM (never alters rubric scores)
    const modTotals = isSECAM ? assTotals : getTotals(modBreakdown);

    const getSafePassPercentage = () => {
        if (isSECAM) return Number((settings as any)?.secamConfig?.competencyPassThreshold ?? 80);

        const defaultPass = 80;
        let rawVal = Number(assessment?.passPercentage ?? assessment?.passMark ?? assessment?.moduleInfo?.passMark ?? defaultPass);
        if (rawVal > 100 && assessment?.totalMarks > 0) {
            return Math.round((rawVal / assessment.totalMarks) * 100);
        }
        return rawVal > 100 ? 100 : rawVal;
    };

    const minPassPercentage = getSafePassPercentage();
    const secamDistinction = Number((settings as any)?.secamConfig?.distinctionThreshold ?? 90);

    const isMathGlitchDetected = isAssDone && ['NYC', 'DEV', '1', '2'].includes(String(submission?.competency || '').toUpperCase()) && assTotals.pct >= minPassPercentage;

    useEffect(() => {
        if (!canGrade || isAssDone || isSECAM) return;

        if (assTotals.max > 0) {
            if (assTotals.pct >= minPassPercentage) {
                const recommendedComp: CompetencyStatus = 'C';
                if (!competency || ['NYC', 'DEV', '1', '2'].includes(String(competency).toUpperCase())) {
                    setCompetency(recommendedComp);
                }
            } else {
                if (competency !== 'NYC' && competency !== 'DEV') {
                    setCompetency('NYC');
                }
            }
        }
    }, [assTotals.pct, assTotals.max, canGrade, isAssDone, isSECAM, assessment, competency, minPassPercentage]);

    const autoSummedTaskMinutes = useMemo(() => {
        let totalMs = 0;
        (assessment?.blocks || []).forEach((block: any) => {
            const grade = facBreakdown[block.id];
            if (!grade?.criteriaResults) return;
            const archivedSet = new Set<number>(
                Array.isArray(block.archivedCriteriaIndices) ? block.archivedCriteriaIndices : []
            );
            grade.criteriaResults.forEach((crit: CriterionResult, idx: number) => {
                if (archivedSet.has(idx)) return;
                if (crit.startTime && crit.endTime) {
                    const st = new Date(crit.startTime).getTime();
                    const et = new Date(crit.endTime).getTime();
                    if (et > st) totalMs += (et - st);
                }
            });
        });
        return Math.floor(totalMs / 60000);
    }, [facBreakdown, assessment?.blocks]);

    const activeTotals = isSECAM
        ? (isAssDone || assSecamEval ? assTotals : facTotals)
        : (isModDone && modTotals.score > 0 ? modTotals : isAssDone ? assTotals : facTotals);

    const resolveFacTime = () => {
        if (facTimeOverride !== '') return Number(facTimeOverride) * 60;
        if (autoSummedTaskMinutes > 0) return autoSummedTaskMinutes * 60;
        return getFacTime();
    };

    const executeQuickUnlock = async (reason: string) => {
        setSaving(true);
        try {
            const timestampIso = new Date().toISOString();

            const historyRef = doc(collection(db, 'learner_submissions', submission.id, 'history'));
            await setDoc(historyRef, {
                ...submission,
                archivedAt: timestampIso,
                snapshotReason: `Quick Unlock (Coaching Waived): ${reason}`,
                coachingLog: {
                    date: timestampIso,
                    notes: `Formative Fast-Tracked (Coaching Waived): ${reason}`,
                    facilitatorId: user?.uid || 'system',
                    facilitatorName: user?.fullName || 'Facilitator',
                    acknowledged: true,
                    acknowledgedAt: timestampIso
                }
            });

            await updateDoc(doc(db, 'learner_submissions', submission.id), {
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
                overrideUnlock: true,
                attemptNumber: (submission.attemptNumber || 1) + 1,
                lastStaffEditAt: timestampIso,
                hasOverride: true,
                latestCoachingLog: {
                    date: timestampIso,
                    notes: `Formative Fast-Tracked (Coaching Waived): ${reason}`,
                    facilitatorId: user?.uid || 'system',
                    facilitatorName: user?.fullName || 'Facilitator',
                    acknowledged: true,
                    acknowledgedAt: timestampIso
                }
            });

            toast.success('Workbook quick-unlocked for the learner!');
            setTimeout(() => window.location.reload(), 1500);
        } catch (err) {
            toast.error('Failed to quick-unlock workbook.');
        } finally {
            setSaving(false);
        }
    };

    const sectionTotals: Record<string, { total: number; awarded: number }> = {};
    let currentSectionId = '';
    if (assessment?.blocks) {
        assessment.blocks.forEach((block: any) => {
            if (block.type === 'section') {
                currentSectionId = block.id;
                sectionTotals[currentSectionId] = { total: 0, awarded: 0 };
            } else if (['mcq', 'text', 'task', 'checklist', 'logbook', 'qcto_workplace', 'code_sandbox', 'mathpad', 'graph'].includes(block.type) && currentSectionId) {
                const g = submission?.grading || {}; const m = submission?.moderation || {};
                const mLayer = m.breakdown?.[block.id] || {}; const aLayer = g.assessorBreakdown?.[block.id] || {}; const fLayer = g.facilitatorBreakdown?.[block.id] || {};
                const legacyLayer = g.breakdown?.[block.id] || {};

                let activeLayer: any = {};
                if (isModDone && Object.keys(mLayer).length > 0) activeLayer = mLayer;
                else if (isAssDone && Object.keys(aLayer).length > 0) activeLayer = aLayer;
                else if (isFacDone && Object.keys(fLayer).length > 0) activeLayer = fLayer;
                else if (Object.keys(legacyLayer).length > 0) activeLayer = legacyLayer;
                else if (Object.keys(aLayer).length > 0) activeLayer = aLayer;
                else if (Object.keys(fLayer).length > 0) activeLayer = fLayer;

                sectionTotals[currentSectionId].total += (Number(block.marks) || 0);

                let blockScore = Number(activeLayer.score);
                if (isNaN(blockScore) || activeLayer.score === null || activeLayer.score === undefined) {
                    if (activeLayer.isCorrect === true) blockScore = Number(block.marks) || 0;
                    else blockScore = 0;
                }

                const isGraded = (activeLayer.score !== undefined && activeLayer.score !== null) || (activeLayer.isCorrect !== undefined && activeLayer.isCorrect !== null);

                if (isGraded) {
                    sectionTotals[currentSectionId].awarded += blockScore;
                }
            }
        });
    }

    const validateMentorVerification = (): string | null => {
        if (!assessment?.blocks) return null;
        for (const block of assessment.blocks) {
            const grade = facBreakdown[block.id];
            if (block.type === 'checklist') {
                const criteria = block.criteria || [];
                const archivedSet = new Set<number>(Array.isArray(block.archivedCriteriaIndices) ? block.archivedCriteriaIndices : []);
                const results = grade?.criteriaResults || [];
                let visibleIdx = 0;
                for (let i = 0; i < criteria.length; i++) {
                    if (archivedSet.has(i)) continue;
                    visibleIdx++;
                    if (!results[i]?.status) {
                        return `Please select "Observed ✓" or "Not Observed ✗" for every criterion in the checklist "${block.title}". Item ${visibleIdx} is still unverified.`;
                    }
                }
                if (block.requireObservationDeclaration !== false && !grade?.obsDeclaration) {
                    return `Please tick the verification declaration at the bottom of the checklist "${block.title}" before submitting.`;
                }
            }
            if (block.type === 'qcto_workplace') {
                const activities = block.workActivities || [];
                const results = grade?.activityResults || [];
                for (let i = 0; i < activities.length; i++) {
                    if (!results[i]?.status) {
                        return `Please select "Verified ✓" or "Not Verified ✗" for every Work Activity in "${block.weCode} – ${block.weTitle}". Activity ${i + 1} (${activities[i]?.code || `#${i + 1}`}) is still unverified.`;
                    }
                }
                if (block.requireObservationDeclaration !== false && !grade?.obsDeclaration) {
                    return `Please tick the workplace verification sign-off declaration at the bottom of "${block.weCode} – ${block.weTitle}" before submitting.`;
                }
            }
        }
        return null;
    };

    const validateAllMarked = (breakdown: Record<string, GradeData>, isModerating: boolean = false) => {
        if (isSECAM) {
            // Moderators audit SECAM read-only and do not edit or fill rubric items
            if (isModerating) return true;
            const activeEval = canGrade ? assSecamEval : facSecamEval;
            return Boolean(activeEval?.isComplete ?? (activeEval?.recommendedCompetency != null));
        }

        if (!assessment?.blocks) return true;
        const isAssessorGrading = canGrade;
        const unmarkedCount = assessment.blocks.filter((block: any) => {
            const grade = breakdown[block.id];

            if (isWorkplaceModule && (isAdmin || isFacilitator) && !isModerating) {
                return false;
            }

            if (['mcq', 'text', 'task', 'code_sandbox'].includes(block.type)) {
                return !grade || grade.isCorrect === null || grade.isCorrect === undefined;
            }

            if (block.type === 'checklist') {
                const declarationRequired = !isModerating && block.requireObservationDeclaration
                    && !grade?.obsDeclaration
                    && !(isAssessorGrading && savedFacRole === 'mentor');
                if (declarationRequired) return true;
                const crits = grade?.criteriaResults || [];
                const total = block.criteria?.length || 0;
                const archivedSet = new Set<number>(Array.isArray(block.archivedCriteriaIndices) ? block.archivedCriteriaIndices : []);
                for (let i = 0; i < total; i++) {
                    if (archivedSet.has(i)) continue;
                    if (!crits[i] || !crits[i].status) return true;
                }
                return false;
            }

            if (block.type === 'qcto_workplace') {
                const declarationRequired = !isModerating && block.requireObservationDeclaration
                    && !grade?.obsDeclaration
                    && !(isAssessorGrading && savedFacRole === 'mentor');
                if (declarationRequired) return true;

                if (isMentor) return false;

                const activities = grade?.activityResults || [];
                const total = block.workActivities?.length || 0;
                for (let i = 0; i < total; i++) {
                    if (!activities[i] || !activities[i].status) return true;
                }
                const allHaveStatus = activities.slice(0, total).every((a: any) => a?.status);
                if (!allHaveStatus) return true;
                return false;
            }

            return false;
        }).length;
        return unmarkedCount === 0;
    };

    const triggerSubmitFacilitator = () => {
        if (isMentor) {
            const mentorValidationError = validateMentorVerification();
            if (mentorValidationError) {
                return setModalConfig({
                    isOpen: true, type: 'warning', title: 'Incomplete Verification',
                    message: mentorValidationError,
                    confirmText: 'Got it', onConfirm: () => setModalConfig(null)
                });
            }
            if (!facOverallFeedback.trim()) {
                return setModalConfig({
                    isOpen: true, type: 'warning', title: 'Supervisor Comments Required',
                    message: 'Please add your overall Supervisor Comments before verifying this logbook.',
                    confirmText: 'Got it', onConfirm: () => setModalConfig(null)
                });
            }
        } else {
            if (!validateAllMarked(facBreakdown, false)) {
                return setModalConfig({
                    isOpen: true, type: 'warning', title: 'Incomplete Marking',
                    message: isSECAM
                        ? 'Please rate all active SECAM competencies in every project/section (or mark them N/A) before submitting.'
                        : 'You must evaluate every question and fully complete all checklists and workplace checkpoints (including declarations) before submitting.',
                    confirmText: 'Got it', onConfirm: () => setModalConfig(null)
                });
            }
            if (!facOverallFeedback.trim()) {
                return setModalConfig({
                    isOpen: true, type: 'warning', title: 'Missing Remarks',
                    message: 'You must provide Overall Facilitator Remarks before sending this script forward.',
                    confirmText: 'Got it', onConfirm: () => setModalConfig(null)
                });
            }
        }

        let newStatus = 'facilitator_reviewed';
        let confirmTitle = isWorkplaceModule ? 'Complete Mentor Verification?' : 'Complete Pre-Marking?';
        let confirmMessage = isWorkplaceModule
            ? 'This will finalize your verification, lock the grading framework, and send the logbook to the Assessor.'
            : 'This will finalize your feedback, lock the grading framework, and send the workbook to the Assessor.';
        let confirmBtnText = 'Send to Assessor';

        if (['not_started', 'in_progress'].includes(currentStatus)) {
            if (hasChecklists || hasWorkplace) {
                newStatus = 'awaiting_learner_signoff';
                confirmTitle = 'Request Learner Sign-off?';
                confirmMessage = isWorkplaceModule
                    ? 'This will save your verification and prompt the learner to log in, review your supervisor comments, and apply their signature before the logbook goes to the Assessor.'
                    : 'This will save your practical observation and prompt the learner to log in, review your feedback, and officially sign off before it goes to the Assessor.';
                confirmBtnText = isWorkplaceModule ? 'Save & Request Learner Signature' : 'Save & Request Sign-off';
            } else {
                confirmTitle = isWorkplaceModule ? 'Force Verify?' : 'Force Submission?';
                confirmMessage = isWorkplaceModule
                    ? 'The learner has not formally submitted yet. Verifying now will lock the logbook for the learner and pass it directly to the Assessor. Proceed?'
                    : 'The learner has not submitted this workbook yet. Finalising your marking now will lock the workbook and pass it to the Assessor. Proceed?';
                confirmBtnText = isWorkplaceModule ? 'Verify & Force Submit' : 'Force Submit & Send';
            }
        }

        setModalConfig({
            isOpen: true, type: 'info', title: confirmTitle, message: confirmMessage, confirmText: confirmBtnText,
            onConfirm: async () => {
                setModalConfig(null); setSaving(true);
                try {
                    const facPayload: any = {
                        status: newStatus,
                        'grading.facilitatorBreakdown': facBreakdown,
                        'grading.facilitatorOverallFeedback': facOverallFeedback,
                        'grading.facilitatorId': user?.uid,
                        'grading.facilitatorName': user?.fullName,
                        'grading.facilitatorRole': user?.role,
                        'grading.facilitatorSignatureUrl': user?.signatureUrl,
                        'grading.facilitatorReviewedAt': new Date().toISOString(),
                        'grading.facilitatorTimeSpent': resolveFacTime()
                    };
                    if (isSECAM && facSecamEval) {
                        facPayload['grading.facilitatorSecamEvaluation'] = facSecamEval;
                    }
                    await updateDoc(doc(db, 'learner_submissions', submission.id), facPayload);
                    if (newStatus === 'awaiting_learner_signoff') {
                        toast.success(isWorkplaceModule ? 'Verification saved! Learner has been requested to sign the logbook.' : 'Observation saved! Learner has been requested to sign off.');
                    } else {
                        toast.success(isWorkplaceModule ? 'Logbook verified and passed to Assessor!' : 'Script marked and passed to Assessor!');
                    }
                    setTimeout(() => navigate(-1), 2000);
                } catch (error) { toast.error('Failed to save.'); } finally { setSaving(false); }
            }, onCancel: () => setModalConfig(null)
        });
    };

    const triggerSubmitGrade = () => {
        const minPassPercentage = getSafePassPercentage();

        if (!validateAllMarked(assBreakdown, false)) return setModalConfig({ isOpen: true, type: 'warning', title: 'Incomplete Grading', message: isSECAM ? 'Please rate all active SECAM competencies in every project/section (or mark them N/A) before submitting.' : 'You must evaluate every question and fully complete all checklists and workplace checkpoints (including declarations) before submitting.', confirmText: 'Got it', onConfirm: () => setModalConfig(null) });
        if (!competency) return setModalConfig({ isOpen: true, type: 'warning', title: 'Missing Competency', message: 'You must select a Final Competency (C or NYC) before submitting.', confirmText: 'Got it', onConfirm: () => setModalConfig(null) });

        const isDeclaredCompetent = ['C', 'HC', '3', '4'].includes(String(competency).toUpperCase());
        if (isDeclaredCompetent && assTotals.pct < minPassPercentage) {
            return setModalConfig({
                isOpen: true,
                type: 'warning',
                title: 'Competency Mismatch',
                message: `The awarded score is ${assTotals.pct}% (${assTotals.score}/${assTotals.max}), which is below the required pass mark of ${minPassPercentage}%. You cannot declare the learner Competent (C). Please update the final competency to Not Yet Competent (NYC).`,
                confirmText: 'Got it',
                onConfirm: () => setModalConfig(null)
            });
        }

        if (isSECAM && String(competency).toUpperCase() === 'HC' && assTotals.pct < secamDistinction) {
            return setModalConfig({
                isOpen: true,
                type: 'warning',
                title: 'Distinction Mismatch',
                message: `Highly Competent needs at least ${secamDistinction}%. Awarded: ${assTotals.pct}%.`,
                confirmText: 'Got it',
                onConfirm: () => setModalConfig(null)
            });
        }

        if (!assOverallFeedback.trim()) return setModalConfig({ isOpen: true, type: 'warning', title: 'Missing Remarks', message: 'You must provide Assessor Remarks justifying your final outcome before submitting.', confirmText: 'Got it', onConfirm: () => setModalConfig(null) });

        setModalConfig({
            isOpen: true, type: 'warning', title: 'Finalise Grade?', message: 'This will apply your digital Red Pen signature, lock the grading framework, and notify Internal Moderation. This action cannot be undone.', confirmText: 'Apply Signature & Submit',
            onConfirm: async () => {
                setModalConfig(null); setSaving(true);
                try {
                    const fallbackAssessorReg =
                        (user as any)?.assessorRegNumber ||
                        (user as any)?.assessorRegistrationNumber ||
                        ((user as any)?.idNumber ? `ID: ${(user as any).idNumber}` : `ADMIN-OVERRIDE (${user?.fullName})`);

                    const assPayload: any = {
                        status: 'graded',
                        marks: assTotals.score,
                        competency,
                        'grading.assessorBreakdown': assBreakdown,
                        'grading.assessorOverallFeedback': assOverallFeedback,
                        'grading.gradedBy': user?.uid,
                        'grading.assessorName': user?.fullName,
                        'grading.assessorSignatureUrl': user?.signatureUrl,
                        'grading.assessorRegNumber': fallbackAssessorReg,
                        'grading.gradedAt': new Date().toISOString(),
                        'grading.assessorTimeSpent': resolveAssTime(),
                        'moderation.recommendFrameworkSwitch': false
                    };
                    if (isSECAM && assSecamEval) {
                        assPayload['grading.assessorSecamEvaluation'] = assSecamEval;
                    }

                    await updateDoc(doc(db, 'learner_submissions', submission.id), assPayload);
                    toast.success('Workbook graded and signed successfully!'); setTimeout(() => window.location.reload(), 500);
                } catch (error) { toast.error('Failed to save grades.'); } finally { setSaving(false); }
            }, onCancel: () => setModalConfig(null)
        });
    };

    const triggerSubmitModeration = () => {
        if (!modOutcome) return setModalConfig({ isOpen: true, type: 'warning', title: 'Missing Decision', message: 'You must select Endorse or Return to Assessor before submitting.', confirmText: 'Got it', onConfirm: () => setModalConfig(null) });

        if (!modFeedback.trim()) return setModalConfig({ isOpen: true, type: 'warning', title: 'Moderator Notes Required', message: 'You must provide overall Moderator QA Notes before submitting your review.', confirmText: 'Got it', onConfirm: () => setModalConfig(null) });

        if (!isWorkplaceModule && !isSECAM && !validateAllMarked(modBreakdown, true)) {
            return setModalConfig({ isOpen: true, type: 'warning', title: 'Incomplete QA', message: 'You must verify every question and fully check all blocks before endorsing.', confirmText: 'Got it', onConfirm: () => setModalConfig(null) });
        }

        const returnMsg = !isQctoProgramme && modRecommendFrameworkSwitch
            ? `This will return the workbook to the Assessor with your Green Pen instructions and unlock the grading framework toggle so they can switch to ${isSECAM ? 'Standard (QCTO/SETA)' : 'mLab SECAM'}.`
            : 'This will return the workbook to the Assessor with your Green Pen instructions. The Assessor must address your concerns before re-submitting.';

        setModalConfig({
            isOpen: true, type: 'info',
            title: modOutcome === 'Returned' ? 'Return to Assessor?' : 'Endorse & Finalise?',
            message: modOutcome === 'Returned'
                ? returnMsg
                : 'This will apply your Green Pen signature and endorse the Assessor\'s judgment. The learner\'s result will be locked in for the QCTO verifier.',
            confirmText: modOutcome === 'Returned' ? 'Confirm Return' : 'Confirm Endorsement',
            onConfirm: async () => {
                setModalConfig(null); setSaving(true);
                try {
                    const fallbackModReg =
                        (user as any)?.moderatorRegNumber ||
                        (user as any)?.assessorRegNumber ||
                        ((user as any)?.idNumber ? `ID: ${(user as any).idNumber}` : `ADMIN-OVERRIDE (${user?.fullName})`);

                    const newStatus = modOutcome === 'Returned' ? 'returned' : 'moderated';

                    const modPayload: any = {
                        status: newStatus,
                        'moderation.breakdown': modBreakdown,
                        'moderation.outcome': modOutcome,
                        'moderation.feedback': modFeedback,
                        'moderation.recommendFrameworkSwitch': !isQctoProgramme && modOutcome === 'Returned' ? modRecommendFrameworkSwitch : false,
                        'moderation.moderatedBy': user?.uid,
                        'moderation.moderatorName': user?.fullName,
                        'moderation.moderatorSignatureUrl': user?.signatureUrl,
                        'moderation.moderatorRegNumber': fallbackModReg,
                        'moderation.moderatedAt': new Date().toISOString(),
                        'moderation.timeSpent': resolveModTime()
                    };

                    await updateDoc(doc(db, 'learner_submissions', submission.id), modPayload);
                    toast.success('Moderation saved successfully!'); setTimeout(() => navigate(-1), 1000);
                } catch (error) { toast.error('Failed to save moderation.'); } finally { setSaving(false); }
            }, onCancel: () => setModalConfig(null)
        });
    };

    const handleSwitchFramework = () => {
        if (!canSwitchFramework) return;
        const nextIsSecam = !isSECAM;
        const targetLabel = nextIsSecam ? 'mLab SECAM Rubric' : 'Standard QCTO / SETA';

        setModalConfig({
            isOpen: true,
            type: 'warning',
            title: nextIsSecam ? 'Switch to SECAM Grading?' : 'Cancel SECAM & Switch to Standard?',
            message: nextIsSecam
                ? 'This submission will be evaluated using the mLab SECAM competency rubric. You can cancel and switch back anytime before submitting the grade.'
                : 'This will cancel SECAM mode and revert to Standard QCTO / SETA grading. Any unsaved SECAM competency level (HC / DEV) will be cleared.',
            confirmText: `Switch to ${targetLabel}`,
            onCancel: () => setModalConfig(null),
            onConfirm: async () => {
                setModalConfig(null);
                setSaving(true);
                try {
                    const nowIso = new Date().toISOString();
                    const payload: Record<string, any> = {
                        secamOverride: nextIsSecam === autoDetectedSECAM ? deleteField() : nextIsSecam,
                        frameworkHistory: arrayUnion({
                            from: isSECAM ? 'secam' : 'qcto',
                            to: nextIsSecam ? 'secam' : 'qcto',
                            changedBy: user?.uid || 'system',
                            changedByName: user?.fullName || 'Staff',
                            changedByRole: user?.role || 'staff',
                            changedAt: nowIso,
                            viaModeratorReturn: isReturnedForFrameworkFix
                        }),
                        lastStaffEditAt: nowIso
                    };

                    if (!nextIsSecam && ['HC', 'DEV', '1', '2', '3', '4'].includes(String(competency || '').toUpperCase())) {
                        setCompetency(null);
                        payload.competency = deleteField();
                    }

                    await updateDoc(doc(db, 'learner_submissions', submission.id), payload);
                    toast.success(`Grading framework switched to ${targetLabel}.`);
                } catch {
                    toast.error('Failed to switch grading framework.');
                } finally {
                    setSaving(false);
                }
            }
        });
    };

    if (loading) return (
        <div className="ap-fullscreen" style={{ position: 'absolute', left: 0, right: 0, bottom: 0, top: 0 }}>
            <div style={{ textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '1rem' }}>
                <div className="ap-spinner" />
                <span style={{ fontFamily: 'var(--font-heading)', fontSize: '0.8rem', letterSpacing: '0.14em', textTransform: 'uppercase', color: 'var(--mlab-grey)' }}> Loading Record...</span>
            </div>
        </div>
    );

    if (!submission || !assessment) {
        return (
            <div className="sr-root" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '60vh', padding: '2rem' }}>
                <div
                    className="animate-fade-in"
                    style={{
                        maxWidth: '460px',
                        width: '100%',
                        textAlign: 'center',
                        padding: '2.5rem 2rem',
                        background: 'white',
                        border: '1px solid var(--mlab-border)',
                        borderRadius: '8px',
                        borderTop: '4px solid var(--mlab-red, #ef4444)',
                        boxShadow: '0 10px 25px -5px rgba(0,0,0,0.05)'
                    }}
                >
                    <div style={{ background: '#fef2f2', width: '56px', height: '56px', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 1.25rem', border: '1px solid #fecaca' }}>
                        <AlertTriangle size={28} color="var(--mlab-red, #ef4444)" />
                    </div>
                    <h2 style={{ fontFamily: 'var(--font-heading)', fontSize: '1.25rem', color: 'var(--mlab-blue)', textTransform: 'uppercase', margin: '0 0 0.5rem 0', letterSpacing: '0.05em' }}>
                        Record Unavailable
                    </h2>
                    <p style={{ fontSize: '0.88rem', color: 'var(--mlab-grey)', margin: '0 0 1.5rem 0', lineHeight: 1.5 }}>
                        The requested assessment submission or template record could not be retrieved from the database.
                    </p>
                    <button
                        type="button"
                        className="lfm-btn lfm-btn--ghost"
                        onClick={() => navigate(-1)}
                        style={{ margin: '0 auto', display: 'inline-flex', alignItems: 'center', gap: '8px' }}
                    >
                        <ArrowLeft size={14} /> Return to Portfolio
                    </button>
                </div>
            </div>
        );
    }

    const printOutcomeColor = submission.competency === 'C' || submission.competency === 'HC' ? 'green' : (['NYC', 'DEV', '1', '2'].includes(String(submission.competency || '').toUpperCase()) ? 'red' : 'black');

    const getCompetencyLabelText = (compStr: string) => {
        switch (compStr.toUpperCase()) {
            case 'HC': case '4': return 'Highly Competent (HC)';
            case 'C': case '3': return 'Competent (C)';
            case 'DEV': case '2': return 'Developing (DEV)';
            case 'NYC': case '1': return 'Not Yet Competent (NYC)';
            default: return compStr;
        }
    };
    const printInkColor = isModDone ? 'green' : (isAssDone ? 'red' : 'blue');
    const canPrint = !['not_started', 'in_progress', 'missed', 'violation'].includes(currentStatus);

    const getFacilitatorStatus = () => {
        if (isFacDone) return 'done';
        if (canFacilitatorMark) return 'active';
        if (isAwaitingSignoff) return 'awaiting';
        if (['not_started', 'in_progress', 'missed', 'violation'].includes(currentStatus)) return 'locked';
        return 'awaiting';
    };

    const getAssessorStatus = () => {
        if (isAssDone) return 'done';
        if (canGrade) return 'active';
        if (['not_started', 'in_progress', 'submitted', 'awaiting_learner_signoff'].includes(currentStatus)) return 'locked';
        return 'awaiting';
    };

    const getModeratorStatus = () => {
        if (isModDone) return 'done';
        if (canModerate) return 'active';
        if (currentStatus !== 'graded') return 'locked';
        return 'awaiting';
    };

    const facPanelStatus = getFacilitatorStatus();
    const assPanelStatus = getAssessorStatus();
    const modPanelStatus = getModeratorStatus();

    const violationHistoryCount = proctorSession?.violationHistory?.length || submission?.violationHistory?.length || 0;
    const isProctoredAssessment = Boolean(
        assessment?.requiresInvigilation || assessment?.isProctored || assessment?.proctored || assessment?.isInvigilated || assessment?.proctoring
    );
    const showProctoringAuditCard = isViolation || isProctoredAssessment || violationHistoryCount > 0;

    // ACTIVE SECAM EVALUATOR STATE & ROLE PERMISSIONS
    // Strictly read-only for Moderators & post-grading inspection.
    const isSecamReadOnly = !(canFacilitatorMark || canGrade);
    const hasBothSecamEvals = Boolean(facSecamEval && assSecamEval && submission?.grading?.assessorSecamEvaluation);

    const activeSecamValue = canFacilitatorMark
        ? facSecamEval
        : canGrade
            ? assSecamEval
            : (modInspectSource === 'facilitator' && facSecamEval ? facSecamEval : (assSecamEval || facSecamEval));

    const activeSecamInk: 'blue' | 'red' | 'green' = canFacilitatorMark
        ? 'blue'
        : canGrade
            ? 'red'
            : (modInspectSource === 'facilitator' && facSecamEval ? 'blue' : 'red');

    const activeSecamRoleLabel = canFacilitatorMark
        ? 'Facilitator SECAM Pre-Assessment'
        : canGrade
            ? 'Official Assessor SECAM Evaluation'
            : (modInspectSource === 'facilitator' && facSecamEval
                ? 'Facilitator SECAM Pre-Mark (Read-Only)'
                : 'Assessor SECAM Evaluation (Read-Only)');

    const secamInspectorBar = (isSECAM && isSecamReadOnly && (facSecamEval || assSecamEval)) ? (
        <div
            style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '8px',
                padding: '8px 10px',
                marginBottom: '10px',
                borderRadius: '6px',
                background: '#f8fafc',
                border: '1px solid #cbd5e1',
                flexWrap: 'wrap'
            }}
        >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '0.73rem', fontWeight: 700, color: '#334155', textTransform: 'uppercase' }}>
                <Eye size={13} color="#0284c7" />
                {canModerate ? 'Moderator QA View (Read-Only)' : 'SECAM Record (Read-Only)'}
            </span>

            {hasBothSecamEvals && (
                <div style={{ display: 'inline-flex', background: '#e2e8f0', padding: '2px', borderRadius: '5px', gap: '2px' }}>
                    <button
                        type="button"
                        onClick={() => setModInspectSource('assessor')}
                        style={{
                            padding: '3px 8px',
                            border: 'none',
                            borderRadius: '4px',
                            fontSize: '0.7rem',
                            fontWeight: 700,
                            cursor: 'pointer',
                            background: modInspectSource === 'assessor' ? '#b91c1c' : 'transparent',
                            color: modInspectSource === 'assessor' ? 'white' : '#475569'
                        }}
                    >
                        Assessor ({assTotals.pct}%)
                    </button>
                    <button
                        type="button"
                        onClick={() => setModInspectSource('facilitator')}
                        style={{
                            padding: '3px 8px',
                            border: 'none',
                            borderRadius: '4px',
                            fontSize: '0.7rem',
                            fontWeight: 700,
                            cursor: 'pointer',
                            background: modInspectSource === 'facilitator' ? '#1d4ed8' : 'transparent',
                            color: modInspectSource === 'facilitator' ? 'white' : '#475569'
                        }}
                    >
                        Facilitator ({facTotals.pct}%)
                    </button>
                </div>
            )}
        </div>
    ) : null;

    const secamEvaluatorElement = isSECAM ? (
        <SecamRubricEvaluator
            assessment={assessment}
            submission={submission}
            value={activeSecamValue}
            readOnly={isSecamReadOnly}
            inkColor={activeSecamInk}
            roleLabel={activeSecamRoleLabel}
            layoutMode={secamLayoutMode}
            onLayoutModeChange={(mode) => {
                setSecamLayoutMode(mode);
                if (mode === 'docked') setSecamSidebarTab('rubric');
            }}
            onChange={handleSecamEvaluationChange}
            onToast={toast}
        />
    ) : null;

    const isDockedSplitScreen = isSECAM && secamLayoutMode === 'docked';

    const fixLegacyGlitch = async () => {
        setSaving(true);
        try {
            const newComp = (isSECAM && assTotals.pct >= secamDistinction) ? 'HC' : 'C';
            await updateDoc(doc(db, 'learner_submissions', submission.id), {
                competency: newComp,
                systemNote: `Competency auto-corrected from NYC to ${newComp} by ${user?.fullName} due to legacy math glitch.`,
                lastStaffEditAt: new Date().toISOString()
            });
            toast.success(`Glitch fixed! Competency updated to ${newComp}.`);
            setTimeout(() => window.location.reload(), 1200);
        } catch (err) {
            toast.error('Failed to apply fix.');
        } finally {
            setSaving(false);
        }
    };

    return (
        <div className="sr-root animate-fade-in" style={{ width: '100%', position: 'absolute', top: 0, right: 0, left: 0, bottom: 0 }}>
            <ToastContainer toasts={toast.toasts} onClose={toast.closeToast} />

            {/* Floating Portal Render when Popped Out */}
            {isSECAM && secamLayoutMode === 'floating' && secamEvaluatorElement}

            {modalConfig && modalConfig.isOpen && createPortal(
                <StatusModal type={modalConfig.type} title={modalConfig.title} message={modalConfig.message} confirmText={modalConfig.confirmText} onClose={modalConfig.onConfirm} onCancel={modalConfig.onCancel} />,
                document.body
            )}

            {showRemediationModal && createPortal(
                <RemediationModal submissionTitle={submission.title} attemptNumber={currentAttempt} onClose={() => setShowRemediationModal(false)} onSubmit={executeRemediation} />,
                document.body
            )}

            {showReturnToLearnerModal && createPortal(
                <ReturnToLearnerModal onClose={() => setShowReturnToLearnerModal(false)} onSubmit={executeReturnToLearner} />,
                document.body
            )}

            {showResolveAppealModal && createPortal(
                <ResolveAppealModal appealReason={submission.appeal?.reason || ''} onClose={() => setShowResolveAppealModal(false)} onSubmit={executeAppealResolution} />,
                document.body
            )}

            {showProctorEvidenceModal && (
                <SubmissionProctorEvidenceModal submission={submission} onClose={() => setShowProctorEvidenceModal(false)} />
            )}

            {showExcuseModal && createPortal(
                <ExcuseReopenModal
                    learnerName={learner?.fullName || submission?.learnerDeclaration?.learnerName || 'Learner'}
                    onClose={() => setShowExcuseModal(false)}
                    onSubmit={executeExcuseAndReopen}
                />,
                document.body
            )}

            {showExtraTimeModal && (
                <ExtraTimeModal
                    onClose={() => setShowExtraTimeModal(false)}
                    onSubmit={grantExtraTime}
                />
            )}

            {showGroupMatrix && createPortal(
                <GroupObservationMatrix
                    currentLearner={{ id: submission.id, name: learner?.fullName || 'Current Learner' }}
                    availablePeers={availablePeers}
                    criteria={groupCriteriaList}
                    selectedGroup={selectedGroupPeers}
                    setSelectedGroup={setSelectedGroupPeers}
                    matrix={groupMatrixGrades}
                    setMatrix={setGroupMatrixGrades}
                    groupTimeMatrix={groupTimeMatrix}
                    setGroupTimeMatrix={setGroupTimeMatrix}
                    groupRemarks={groupRemarks}
                    setGroupRemarks={setGroupRemarks}
                    isGroupSessionActive={isGroupSessionActive}
                    setIsGroupSessionActive={setIsGroupSessionActive}
                    onCancel={() => setShowGroupMatrix(false)}
                    onDisband={handleDisbandGroupSession}
                    onSaveGroup={handleSaveGroupMatrix}
                />,
                document.body
            )}

            <div className="ap-player-topbar no-print">
                <div className="ap-player-topbar__left">
                    <button className="sr-back-btn" onClick={() => navigate(-1)}><ArrowLeft size={13} /> Portfolio</button>
                    <div className="ap-player-topbar__separator" />
                    <h1 className="ap-player-topbar__title">
                        {assessment.title}
                        {isSECAM && (
                            <span style={{ marginLeft: '10px', fontSize: '0.72rem', background: 'var(--mlab-blue)', color: 'var(--mlab-green)', padding: '2px 8px', borderRadius: '12px', verticalAlign: 'middle', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                                mLab Skills SECAM
                            </span>
                        )}
                        {submission?.attemptNumber > 1 && (
                            <span style={{ marginLeft: '10px', fontSize: '0.75rem', background: '#f59e0b', color: 'white', padding: '2px 8px', borderRadius: '12px', verticalAlign: 'middle' }}>
                                Attempt {submission.attemptNumber}
                            </span>
                        )}
                        {isAppealUpheld && (
                            <span style={{ marginLeft: '8px', fontSize: '0.72rem', background: '#22c55e', color: 'white', padding: '2px 8px', borderRadius: '12px', verticalAlign: 'middle', display: 'inline-flex', alignItems: 'center', gap: '4px', fontWeight: 'bold', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                                <Scale size={12} /> Appeal Granted
                            </span>
                        )}
                        {isMentor && (
                            <span style={{ marginLeft: '8px', fontSize: '0.72rem', background: '#0284c7', color: 'white', padding: '2px 8px', borderRadius: '12px', verticalAlign: 'middle', fontFamily: 'var(--font-heading)' }}>
                                MENTOR VIEW
                            </span>
                        )}
                    </h1>
                </div>
                <div className="ap-player-topbar__right">
                    {/* FRAMEWORK SWITCHER (HIDDEN ENTIRELY ON QCTO PROGRAMMES) */}
                    {!isQctoProgramme && (canSwitchFramework ? (
                        <div
                            style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                background: '#e2e8f0',
                                padding: '2px',
                                borderRadius: '6px',
                                gap: '2px',
                                border: '1px solid #cbd5e1'
                            }}
                            title="Switch grading framework (locks once marked and submitted)"
                        >
                            <button
                                type="button"
                                disabled={saving}
                                onClick={() => { if (isSECAM) handleSwitchFramework(); }}
                                style={{
                                    padding: '4px 10px',
                                    borderRadius: '4px',
                                    border: 'none',
                                    fontSize: '0.72rem',
                                    fontWeight: 800,
                                    textTransform: 'uppercase',
                                    letterSpacing: '0.03em',
                                    cursor: isSECAM ? 'pointer' : 'default',
                                    background: !isSECAM ? '#073f4e' : 'transparent',
                                    color: !isSECAM ? '#ffffff' : '#475569',
                                    transition: 'all 0.15s ease'
                                }}
                            >
                                Standard
                            </button>
                            <button
                                type="button"
                                disabled={saving}
                                onClick={() => { if (!isSECAM) handleSwitchFramework(); }}
                                style={{
                                    padding: '4px 10px',
                                    borderRadius: '4px',
                                    border: 'none',
                                    fontSize: '0.72rem',
                                    fontWeight: 800,
                                    textTransform: 'uppercase',
                                    letterSpacing: '0.03em',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '4px',
                                    cursor: !isSECAM ? 'pointer' : 'default',
                                    background: isSECAM ? '#073f4e' : 'transparent',
                                    color: isSECAM ? '#94c73d' : '#475569',
                                    transition: 'all 0.15s ease'
                                }}
                            >
                                <Sparkles size={12} /> SECAM
                            </button>
                        </div>
                    ) : (
                        <span
                            style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '5px',
                                padding: '4px 10px',
                                borderRadius: '6px',
                                fontSize: '0.72rem',
                                fontWeight: 700,
                                textTransform: 'uppercase',
                                letterSpacing: '0.03em',
                                background: isSECAM ? '#073f4e' : '#f1f5f9',
                                color: isSECAM ? '#94c73d' : '#475569',
                                border: '1px solid #cbd5e1',
                            }}
                            title={isModerator
                                ? 'Read-only: Moderators cannot change the grading framework. Use Return to Assessor to recommend a change.'
                                : 'Grading framework is locked once marking has been submitted.'}
                        >
                            <Lock size={11} /> {isSECAM ? 'SECAM (Locked)' : 'Standard (Locked)'}
                        </span>
                    ))}

                    {assessment?.isOpenBook && assessment?.referenceManualUrl && (
                        <button className="ap-topbar-print-btn sr-print-btn" onClick={() => window.open(assessment.referenceManualUrl, '_blank', 'noopener,noreferrer')} title="Open Reference Manual">
                            <FileArchive size={13} /> View Manual
                        </button>
                    )}

                    {isAdminOrFacilitator && assessment?.moduleInfo?.timeLimit > 0 && (
                        <button
                            type="button"
                            className="ap-topbar-print-btn"
                            onClick={() => !disableExtraTime && setShowExtraTimeModal(true)}
                            disabled={disableExtraTime}
                            title={disableExtraTime ? 'Extra time cannot be granted after grading or 48 hours post-attempt.' : 'Grant extra time'}
                            style={{
                                background: disableExtraTime ? '#f1f5f9' : '#e0f2fe',
                                color: disableExtraTime ? '#94a3b8' : '#0369a1',
                                borderColor: disableExtraTime ? '#e2e8f0' : '#bae6fd',
                                fontWeight: 'bold',
                                cursor: disableExtraTime ? 'not-allowed' : 'pointer',
                                opacity: disableExtraTime ? 0.7 : 1
                            }}
                        >
                            <Timer size={14} style={{ marginRight: '4px' }} /> <span className="ap-hide-mobile">Add Time</span>
                        </button>
                    )}

                    {canPrint && (
                        <button className="ap-topbar-print-btn sr-print-btn" onClick={() => window.print()}>
                            <Printer size={13} /> Print Audit
                        </button>
                    )}

                    {(isAdmin || isSuperAdmin) && submission?.competency === 'NYC' && (
                        <button
                            type="button"
                            className="ap-topbar-print-btn"
                            style={{ background: '#10b981', color: 'white', borderColor: '#059669', fontWeight: 'bold' }}
                            onClick={async () => {
                                if (!window.confirm('Force-correct this submission to Competent (C)?')) return;
                                setSaving(true);
                                try {
                                    await updateDoc(doc(db, 'learner_submissions', submission.id), {
                                        competency: 'C',
                                        systemNote: `Competency force-corrected from NYC to C by ${user?.fullName} due to legacy glitch.`,
                                        lastStaffEditAt: new Date().toISOString()
                                    });
                                    window.location.reload();
                                } catch (e) {
                                    alert('Error fixing record in database.');
                                    setSaving(false);
                                }
                            }}
                        >
                            <Sparkles size={13} /> Force Fix NYC to C
                        </button>
                    )}

                    <span className={`ap-save-indicator${saving ? ' ap-save-indicator--saving' : ''}`}>
                        {saving ? <><Loader2 className="ap-spinner-icon animate-spin" size={12} /> Saving…</> : <><CheckCircle size={12} /> Auto-saved</>}
                    </span>
                </div>
            </div>

            {/* PRINT-ONLY COVER & AUDIT REPORT */}
            <div className="sr-print-wrap">
                <div className="print-only-cover">
                    <div className="print-page">
                        <h1 style={{ textAlign: 'center', textTransform: 'uppercase', marginBottom: '10px' }}>
                            {isSECAM ? 'mLAB SKILLS SECAM EVALUATION REPORT' : `${assessment?.moduleInfo?.moduleName || assessment?.title || 'MODULE ASSESSMENT'}, NQF LEVEL ${assessment?.moduleInfo?.nqfLevel || 'N/A'}`}
                        </h1>
                        <h2 style={{ textAlign: 'center', marginBottom: '8mm', textDecoration: 'underline' }}>
                            {isSECAM ? 'PRACTICAL COMPETENCY ASSESSMENT' : `LEARNER WORKBOOK ${submission?.attemptNumber > 1 ? `- ATTEMPT #${submission.attemptNumber}` : ''}`}
                        </h2>

                        <table className="print-table" style={{ width: '100%', marginBottom: '8mm' }}>
                            <tbody>
                                <tr><td style={{ width: '40%', fontWeight: 'bold' }}>Framework</td><td>{isSECAM ? 'mLab Skills SECAM' : 'QCTO / SETA Accredited'}</td></tr>
                                <tr><td style={{ fontWeight: 'bold' }}>Program / Module</td><td>{assessment?.title || 'Bootcamp Module'}</td></tr>
                                <tr><td style={{ fontWeight: 'bold' }}>Attempt Number</td><td>Attempt #{submission?.attemptNumber || 1}</td></tr>
                                {!isSECAM && (
                                    <>
                                        <tr><td style={{ fontWeight: 'bold' }}>Occupational Code</td><td>{assessment?.moduleInfo?.occupationalCode || 'N/A'}</td></tr>
                                        <tr><td style={{ fontWeight: 'bold' }}>SAQA QUAL ID</td><td>{assessment?.moduleInfo?.saqaId || 'N/A'}</td></tr>
                                    </>
                                )}
                            </tbody>
                        </table>
                        <h3>CONTACT INFORMATION:</h3>
                        <table className="print-table" style={{ width: '100%' }}>
                            <tbody>
                                <tr><td style={{ width: '40%', fontWeight: 'bold' }}>Name</td><td>{submission?.learnerDeclaration?.learnerName || learnerProfile?.fullName || learner?.fullName || '________________________'}</td></tr>
                                <tr><td style={{ fontWeight: 'bold' }}>Email Address</td><td>{learnerProfile?.email || learner?.email || '________________________'}</td></tr>
                                <tr><td style={{ fontWeight: 'bold' }}>Contact Address</td><td>{learnerProfile?.address || '________________________'}</td></tr>
                                <tr><td style={{ fontWeight: 'bold' }}>Telephone (H)</td><td>{learnerProfile?.telephoneHome || '________________________'}</td></tr>
                                <tr><td style={{ fontWeight: 'bold' }}>Telephone (W)</td><td>{learnerProfile?.telephoneWork || '________________________'}</td></tr>
                                <tr><td style={{ fontWeight: 'bold' }}>Cellular</td><td>{learnerProfile?.phone || learnerProfile?.cellular || '________________________'}</td></tr>
                            </tbody>
                        </table>
                    </div>

                    <div className="print-page">
                        <h3>Note to the learner</h3>
                        <p>{assessment?.instructions || 'This Learner Guide provides a comprehensive overview of the module.'}</p>
                        <h3>Purpose</h3>
                        <p>{assessment?.purpose || 'The main focus of the learning in this knowledge module is to build an understanding of the concepts related to this subject matter.'}</p>
                        <h3>Topic elements to be covered include</h3>
                        <table className="print-table no-border" style={{ width: '100%' }}>
                            <tbody>
                                {assessment?.moduleInfo?.topics && assessment.moduleInfo.topics.length > 0
                                    ? assessment.moduleInfo.topics.map((topic: any, idx: number) => (
                                        <tr key={idx}><td>{topic.code ? <strong>{topic.code}: </strong> : ''}{topic.title || topic.name}</td><td style={{ width: '15%' }}>{topic.weight || topic.percentage}%</td></tr>
                                    ))
                                    : assessment?.blocks?.filter((b: any) => b.type === 'section').map((sec: any, idx: number) => {
                                        const secTotal = sectionTotals[sec.id]?.total || 0;
                                        const pct = assessment.totalMarks ? Math.round((secTotal / assessment.totalMarks) * 100) : 0;
                                        return <tr key={idx}><td><strong>Section {idx + 1}: </strong>{sec.title}</td><td style={{ width: '15%' }}>{secTotal > 0 ? `${pct}%` : '—'}</td></tr>;
                                    })
                                }
                            </tbody>
                        </table>
                    </div>

                    <div className="print-page">
                        <h3>Entry Requirements</h3>
                        <p>{assessment?.moduleInfo?.entryRequirements || `NQF Level ${assessment?.moduleInfo?.nqfLevel || 'N/A'}`}</p>
                        <h3>Provider Accreditation Requirements</h3>
                        <p><strong>Physical Requirements:</strong><br />{assessment?.moduleInfo?.physicalRequirements || 'The provider must have structured learning material.'}</p>
                        <h3>Human Resource Requirements</h3>
                        <ul>
                            <li>Lecturer/learner ratio of {assessment?.moduleInfo?.lecturerRatio || '1:20'} (Maximum)</li>
                            <li>Assessors and moderators: accredited by the relevant SETA</li>
                        </ul>
                        <h3>Exemptions</h3>
                        <p>{assessment?.moduleInfo?.exemptions || 'No exemptions, but the module can be achieved in full through a normal RPL process.'}</p>
                        <h3>Venue, Date and Time</h3>
                        <p><strong>Venue:</strong> {assessment?.moduleInfo?.venue || 'mLab Online Assessment Platform'}</p>
                        <p><strong>Date Commenced:</strong> {submission?.startedAt ? new Date(submission.startedAt).toLocaleDateString() : 'N/A'}</p>
                    </div>

                    {submission?.attemptNumber > 1 && submission?.latestCoachingLog && (
                        <div className="print-page">
                            <h3>Record of Developmental Intervention (Remediation)</h3>
                            <p style={{ marginBottom: '15px' }}>This section serves as official evidence that a developmental intervention was conducted prior to the learner's Attempt #{submission.attemptNumber}, in compliance with QCTO and SETA remediation policies.</p>

                            <table className="print-table" style={{ width: '100%', marginBottom: '30px' }}>
                                <tbody>
                                    <tr><td style={{ width: '30%', fontWeight: 'bold' }}>Attempt Number</td><td>Attempt #{submission.attemptNumber}</td></tr>
                                    <tr><td style={{ fontWeight: 'bold' }}>Date of Coaching</td><td>{new Date(submission.latestCoachingLog.date).toLocaleDateString()}</td></tr>
                                    <tr><td style={{ fontWeight: 'bold' }}>Facilitator</td><td>{submission.latestCoachingLog.facilitatorName}</td></tr>
                                    <tr><td style={{ fontWeight: 'bold', verticalAlign: 'top' }}>Coaching Notes</td><td style={{ wordBreak: 'break-word', overflowWrap: 'anywhere' }}>{submission.latestCoachingLog.notes}</td></tr>
                                </tbody>
                            </table>

                            <div className="sr-signature-block" style={{ marginTop: '40px', justifyContent: 'flex-start', gap: '2rem' }}>
                                <div className="sr-sig-box" style={{ borderColor: 'blue', color: 'blue', flex: '0 1 300px' }}>
                                    <span style={{ color: 'blue' }}>Facilitator Declaration</span>
                                    {(submission.latestCoachingLog.facilitatorSignatureUrl || facilitatorProfile?.signatureUrl) ? (
                                        <img src={submission.latestCoachingLog.facilitatorSignatureUrl || facilitatorProfile?.signatureUrl} alt="Facilitator Signature" crossOrigin="anonymous" style={filterBlue} />
                                    ) : <div className="sr-sig-no-image" style={{ color: 'blue', height: '40px', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '0.8rem', fontStyle: 'italic' }}>System Authenticated</div>}
                                    <strong style={{ color: 'blue' }}>{submission.latestCoachingLog.facilitatorName}</strong>
                                    <em style={{ color: 'blue' }}>Logged: {new Date(submission.latestCoachingLog.date).toLocaleDateString()}</em>
                                    <div className="sr-sig-line" style={{ borderTopColor: 'blue' }}>Coaching Conducted</div>
                                </div>
                                <div className="sr-sig-box" style={{ borderColor: 'black', color: 'black', flex: '0 1 300px' }}>
                                    <span style={{ color: 'black' }}>Learner Acknowledgement</span>
                                    {submission.latestCoachingLog.acknowledged ? (
                                        <>
                                            {(submission.latestCoachingLog.learnerSignatureUrl || learnerProfile?.signatureUrl) ? (
                                                <img src={submission.latestCoachingLog.learnerSignatureUrl || learnerProfile?.signatureUrl} alt="Learner Signature" crossOrigin="anonymous" style={filterBlack} />
                                            ) : <div className="sr-sig-no-image" style={{ color: 'black', height: '40px', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '0.8rem', fontStyle: 'italic' }}>Digitally Authenticated</div>}
                                            <strong style={{ color: 'black' }}>{learner?.fullName || learnerProfile?.fullName}</strong>
                                            <em style={{ color: 'black' }}>Acknowledged: {new Date(submission.latestCoachingLog.acknowledgedAt).toLocaleDateString()}</em>
                                            <div className="sr-sig-line" style={{ borderTopColor: 'black' }}>Intervention Received</div>
                                        </>
                                    ) : (
                                        <div style={{ height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', opacity: 0.5 }}>
                                            <div className="sr-sig-no-image" style={{ color: 'black', border: 'none' }}>Pending Signature</div>
                                            <div className="sr-sig-line" style={{ borderTopColor: 'black', width: '80%', marginTop: '10px' }}>Awaiting Learner</div>
                                        </div>
                                    )}
                                </div>
                            </div>
                        </div>
                    )}
                </div>

                <div className="sr-print-header">
                    <div className="sr-print-header-info">
                        <div style={{ width: '100%', display: 'flex', justifyContent: 'space-between' }}>
                            <div>
                                <p><strong>Learner Name:</strong> {learner?.fullName}</p>
                                <p><strong>ID Number:</strong> {submission.learnerDeclaration?.learnerIdNumber || learner?.idNumber}</p>
                                <p><strong>Submitted:</strong> {isSubmitted ? new Date(submission.submittedAt).toLocaleDateString() : 'Pending Submission'}</p>
                                <p><strong>Duration:</strong> {computedLearnerDurationText}</p>
                            </div>
                            <div>
                                <p><strong>Module:</strong> {assessment?.moduleInfo?.moduleNumber}</p>
                                <p><strong>Score:</strong> <span style={{ color: isWorkplaceModule ? '#64748b' : (isFacDone ? printInkColor : '#94a3b8'), fontWeight: 'bold' }}>{isWorkplaceModule ? 'N/A (Competency Based)' : (isFacDone ? `${activeTotals.score} / ${activeTotals.max} (${activeTotals.pct}%)` : 'Pending Review')}</span></p>
                                <p><strong>Outcome:</strong> <span style={{ color: isAssDone ? printOutcomeColor : '#94a3b8', fontWeight: 'bold' }}>{isAssDone ? getCompetencyLabelText(submission.competency || 'Pending') : 'Pending Assessment'}</span></p>
                            </div>
                        </div>
                    </div>
                </div>

                <div className="sr-blocks">
                    <RenderBlocks
                        isSECAM={isSECAM}
                        assessment={assessment} submission={submission} facBreakdown={facBreakdown} assBreakdown={assBreakdown} modBreakdown={modBreakdown}
                        activeTabs={activeTabs} setActiveTabs={setActiveTabs} sectionTotals={sectionTotals} isPrintMode={true}
                        canFacilitatorMark={canFacilitatorMark} canGrade={canGrade} canModerate={canModerate}
                        isFacDone={isFacDone} isAssDone={isAssDone} isModDone={isModDone} isMentor={isMentor} isWorkplaceModule={isWorkplaceModule}
                        savedFacRole={savedFacRole} facReadOnlyLabel={facReadOnlyLabel}
                        handleVisualMark={handleVisualMark} handleScoreChange={handleScoreChange} handleFeedbackChange={handleFeedbackChange}
                        handleCriterionChange={handleCriterionChange} handleActivityStatusChange={handleActivityStatusChange}
                        handleActivityCommentChange={handleActivityCommentChange} handleGlobalChecklistChange={handleGlobalChecklistChange}
                        handleSetToNow={handleSetToNow}
                    />
                </div>

                {/* SECAM RUBRIC IN THE PRINTED AUDIT PACK (ASSESSOR / FACILITATOR RECORD) */}
                {isSECAM && <SecamPrintSummary assessment={assessment} value={assSecamEval || facSecamEval} />}

                <div className="print-page" style={{ marginTop: '20px' }}>
                    <h3 style={{ borderBottom: '2px solid black', paddingBottom: '10px', marginBottom: '15px' }}>Overall Assessment Feedback</h3>
                    {facOverallFeedback && (
                        <div style={{ borderLeft: '4px solid blue', padding: '15px', background: '#eff6ff', marginBottom: '15px', borderRadius: '4px' }}>
                            <h4 style={{ color: 'blue', margin: '0 0 8px 0', textTransform: 'uppercase', fontSize: '0.85rem' }}>{displayFacRole === 'mentor' ? 'Mentor Supervisor Comments' : 'Facilitator Pre-Marking Remarks'}</h4>
                            <p style={{ margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-word', color: '#1e3a8a', fontStyle: 'italic', lineHeight: 1.5 }}>{facOverallFeedback}</p>
                        </div>
                    )}
                    {assOverallFeedback && (
                        <div style={{ borderLeft: '4px solid red', padding: '15px', background: '#fef2f2', marginBottom: '15px', borderRadius: '4px' }}>
                            <h4 style={{ color: 'red', margin: '0 0 8px 0', textTransform: 'uppercase', fontSize: '0.85rem' }}>Assessor Grading Remarks</h4>
                            <p style={{ margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-word', color: '#7f1d1d', fontStyle: 'italic', lineHeight: 1.5 }}>{assOverallFeedback}</p>
                        </div>
                    )}
                    {modFeedback && (
                        <div style={{ borderLeft: '4px solid green', padding: '15px', background: '#f0fdf4', marginBottom: '15px', borderRadius: '4px' }}>
                            <h4 style={{ color: 'green', margin: '0 0 8px 0', textTransform: 'uppercase', fontSize: '0.85rem' }}>Moderator QA Notes</h4>
                            <p style={{ margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-word', color: '#14532d', fontStyle: 'italic', lineHeight: 1.5 }}>{modFeedback}</p>
                        </div>
                    )}

                    {submission?.appeal?.status && (
                        <div className={`print-fb print-fb--appeal-${submission.appeal.status === 'upheld' ? 'upheld' : 'rejected'}`}>
                            <h4 className={`print-fb__title print-fb__title--appeal-${submission.appeal.status === 'upheld' ? 'upheld' : 'rejected'}`}>
                                Formal Appeal Record — {submission.appeal.status === 'upheld' ? 'Appeal Granted' : submission.appeal.status === 'pending' ? 'Appeal Pending' : 'Appeal Rejected'}
                            </h4>
                            <p className="print-fb__appeal-reason"><strong>Learner's Reason:</strong> "{submission.appeal.reason}"</p>
                            {submission.appeal.status !== 'pending' && (
                                <p className={`print-fb__body print-fb__body--appeal-${submission.appeal.status === 'upheld' ? 'upheld' : 'rejected'}`}>
                                    <strong>Board Resolution:</strong> "{submission.appeal.resolutionNotes}"
                                </p>
                            )}
                        </div>
                    )}
                </div>

                <div className="sr-signature-block">
                    <div className="sr-sig-box" style={{ borderColor: 'black', color: 'black' }}>
                        <span style={{ color: 'black' }}>Learner Declaration</span>
                        {isSubmitted ? (
                            <>
                                {(submission.learnerDeclaration?.signatureUrl || learnerProfile?.signatureUrl) ? (
                                    <img src={submission.learnerDeclaration?.signatureUrl || learnerProfile?.signatureUrl} alt="Learner signature" crossOrigin="anonymous" style={filterBlack} />
                                ) : <div className="sr-sig-no-image" style={{ color: 'black', height: '40px', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '0.8rem', fontStyle: 'italic' }}>Digitally Authenticated</div>}
                                <strong style={{ color: 'black' }}>{submission.learnerDeclaration?.learnerName || learnerProfile?.fullName || learner?.fullName}</strong>
                                <em style={{ color: 'black' }}>Signed: {new Date(submission.learnerDeclaration?.timestamp || submission.submittedAt).toLocaleDateString()}</em>
                                <div className="sr-sig-line" style={{ borderTopColor: 'black' }}>Digital Timestamp Authenticated</div>
                            </>
                        ) : <div className="sr-sig-no-image" style={{ color: 'black' }}>Awaiting Submission</div>}
                    </div>
                    {!isSummative && (
                        <div className="sr-sig-box" style={{ borderColor: 'blue', color: 'blue' }}>
                            <span style={{ color: 'blue' }}>{displayFacRole === 'mentor' ? 'Mentor Verification' : 'Facilitator Pre-Marking'}</span>
                            {isFacDone ? (
                                <>
                                    {(submission.grading?.facilitatorSignatureUrl || facilitatorProfile?.signatureUrl) ? (
                                        <img src={submission.grading?.facilitatorSignatureUrl || facilitatorProfile?.signatureUrl} alt="Facilitator Signature" crossOrigin="anonymous" style={filterBlue} />
                                    ) : <div className="sr-sig-no-image" style={{ color: 'blue', height: '40px', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '0.8rem', fontStyle: 'italic' }}>System Authenticated</div>}
                                    <strong style={{ color: 'blue' }}>{submission.grading?.facilitatorName || 'Facilitator'}</strong>
                                    <em style={{ color: 'blue' }}>Signed: {new Date(submission.grading?.facilitatorReviewedAt).toLocaleDateString()}</em>
                                    <div className="sr-sig-line" style={{ borderTopColor: 'blue' }}>{displayFacRole === 'mentor' ? 'Verification Confirmed' : 'Pre-Marking Completed'}</div>
                                </>
                            ) : <div className="sr-sig-no-image" style={{ color: 'blue' }}>Awaiting Verification</div>}
                        </div>
                    )}
                    <div className="sr-sig-box" style={{ borderColor: 'red', color: 'red' }}>
                        <span style={{ color: 'red' }}>Assessor Sign-off</span>
                        {isAssDone ? (
                            <>
                                {(submission.grading?.assessorSignatureUrl || assessorProfile?.signatureUrl) ? (
                                    <img src={submission.grading?.assessorSignatureUrl || assessorProfile?.signatureUrl} alt="Assessor Signature" crossOrigin="anonymous" style={filterRed} />
                                ) : <div className="sr-sig-no-image" style={{ color: 'red', height: '40px', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '0.8rem', fontStyle: 'italic' }}>System Authenticated</div>}
                                <strong style={{ color: 'red' }}>{submission.grading?.assessorName || 'N/A'}</strong>
                                <em style={{ color: 'red' }}>Reg: {assessorProfile?.assessorRegNumber || submission.grading?.assessorRegNumber || 'N/A'}</em>
                                <em style={{ color: 'red' }}>Signed: {new Date(submission.grading.gradedAt).toLocaleDateString()}</em>
                                <div className="sr-sig-line" style={{ borderTopColor: 'red' }}>Digital Signature Confirmed</div>
                            </>
                        ) : <div className="sr-sig-no-image" style={{ color: 'red' }}>Awaiting Assessment</div>}
                    </div>
                    <div className="sr-sig-box" style={{ borderColor: 'green', color: 'green' }}>
                        <span style={{ color: 'green' }}>Internal Moderation</span>
                        {isModDone ? (
                            <>
                                {(submission.moderation?.moderatorSignatureUrl || moderatorProfile?.signatureUrl) ? (
                                    <img src={submission.moderation?.moderatorSignatureUrl || moderatorProfile?.signatureUrl} alt="Moderator Signature" crossOrigin="anonymous" style={filterGreen} />
                                ) : <div className="sr-sig-no-image" style={{ color: 'green', height: '40px', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '0.8rem', fontStyle: 'italic' }}>System Authenticated</div>}
                                <strong style={{ color: 'green' }}>{moderatorProfile?.fullName || submission.moderation?.moderatorName || '—'}</strong>
                                <em style={{ color: 'green' }}>Outcome: {submission.moderation?.outcome}</em>
                                <em style={{ color: 'green' }}>Signed: {new Date(submission.moderation.moderatedAt).toLocaleDateString()}</em>
                                <div className="sr-sig-line" style={{ borderTopColor: 'green' }}>QA Sign-off Confirmed</div>
                            </>
                        ) : <div className="sr-sig-no-image" style={{ color: 'green' }}>Awaiting Moderation</div>}
                    </div>
                </div>
            </div>

            {/* SCREEN LAYOUT (DOCKED SIDE-BY-SIDE SPLIT-SCREEN FOR SECAM, CLASSIC FOR QCTO) */}
            <div className={`sr-layout no-print${isDockedSplitScreen ? ' sr-layout--secam' : ''}`}>
                <div className="sr-content-pane">
                    {/* MODERATOR RETURN NOTICE BANNER FOR ASSESSOR */}
                    {currentStatus === 'returned' && submission?.moderation?.feedback && (
                        <div
                            style={{
                                background: isReturnedForFrameworkFix ? '#fffbeb' : '#f0fdf4',
                                border: `1px solid ${isReturnedForFrameworkFix ? '#fcd34d' : '#86efac'}`,
                                borderLeft: `4px solid ${isReturnedForFrameworkFix ? '#d97706' : '#16a34a'}`,
                                padding: '1rem 1.25rem',
                                marginBottom: '1.25rem',
                                borderRadius: '6px'
                            }}
                        >
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px', marginBottom: '6px' }}>
                                <h4 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: '7px', color: isReturnedForFrameworkFix ? '#92400e' : '#166534', fontSize: '0.88rem', textTransform: 'uppercase' }}>
                                    <Undo2 size={15} /> Returned by Internal Moderator ({submission.moderation.moderatorName || 'Moderator'})
                                </h4>
                                {isReturnedForFrameworkFix && (
                                    <span style={{ fontSize: '0.72rem', fontWeight: 800, background: '#fef3c7', color: '#92400e', border: '1px solid #fcd34d', padding: '2px 8px', borderRadius: '12px', textTransform: 'uppercase' }}>
                                        Framework Switch Recommended
                                    </span>
                                )}
                            </div>
                            <p style={{ margin: 0, fontSize: '0.84rem', color: '#334155', fontStyle: 'italic', whiteSpace: 'pre-wrap' }}>
                                "{submission.moderation.feedback}"
                            </p>
                            {isReturnedForFrameworkFix && canSwitchFramework && (
                                <p style={{ margin: '8px 0 0 0', fontSize: '0.8rem', color: '#92400e', fontWeight: 600 }}>
                                    The grading framework switcher in the top bar has been unlocked so you can switch to <strong>{isSECAM ? 'Standard (QCTO/SETA)' : 'mLab SECAM'}</strong> before re-submitting.
                                </p>
                            )}
                        </div>
                    )}

                    {canFacilitatorMark && groupCriteriaList.length > 0 && (
                        <div className="no-print" style={{ marginBottom: '1.2rem', display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: '15px' }}>
                            {isGroupSessionActive && (
                                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: '#b45309', background: '#fffbeb', padding: '6px 12px', borderRadius: '20px', fontSize: '0.75rem', fontWeight: 'bold', border: '1px solid #fef3c7' }}>
                                    <Timer size={14} className="animate-pulse" /> Active Group Session Running...
                                </div>
                            )}
                            <button className="mlab-btn mlab-btn--primary" onClick={handleOpenGroupMode} disabled={isFetchingPeers || saving} style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                {isFetchingPeers ? <Loader2 size={16} className="lfm-spin" /> : <Users size={16} />}
                                {isGroupSessionActive ? 'Resume Group Session' : 'Grade as Group'}
                            </button>
                        </div>
                    )}

                    {submission?.latestCoachingLog && currentAttempt > 1 && (
                        <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', padding: '1.25rem', marginBottom: '1.5rem', borderRadius: '8px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '1rem' }}>
                            <div>
                                <h4 style={{ margin: '0 0 8px 0', display: 'flex', alignItems: 'center', gap: '8px', color: '#166534', fontSize: '0.9rem', textTransform: 'uppercase' }}>
                                    <CheckCircle size={16} /> Remediation Coaching Logged
                                </h4>
                                <p style={{ margin: '0 0 4px 0', fontSize: '0.85rem', color: '#15803d' }}>
                                    <strong>Date:</strong> {new Date(submission.latestCoachingLog.date).toLocaleDateString()}
                                </p>
                                <p style={{ margin: 0, fontSize: '0.85rem', color: '#15803d', fontStyle: 'italic', wordBreak: 'break-word' }}>
                                    "{submission.latestCoachingLog.notes}" — {submission.latestCoachingLog.facilitatorName}
                                </p>
                            </div>

                            {(() => {
                                const isAttempt1Graded = historySnapshots.some((h: any) =>
                                    (h.attemptNumber === 1 || !h.attemptNumber) &&
                                    (['graded', 'moderated', 'appealed'].includes(h.status) || h.grading?.gradedAt)
                                );

                                if (isAttempt1Graded) return null;

                                if (isAdmin || isSuperAdmin || isFacilitator || hasAssessorRights) {
                                    return (
                                        <button
                                            className="mlab-btn mlab-btn--sm"
                                            style={{ background: '#0284c7', color: 'white', border: 'none', padding: '8px 14px', fontWeight: 'bold', display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}
                                            onClick={handleRecoverToSubmitted}
                                            disabled={saving}
                                        >
                                            <RotateCcw size={14} /> Reconcile &amp; Submit Attempt 1
                                        </button>
                                    );
                                }
                                return null;
                            })()}
                        </div>
                    )}

                    {/* INVIGILATION & PROCTORING INTEGRITY AUDIT CARD */}
                    {showProctoringAuditCard && (
                        <div style={{
                            background: isViolation ? '#fef2f2' : violationHistoryCount > 0 ? '#fffbeb' : '#f0fdf4',
                            border: `2px solid ${isViolation ? '#ef4444' : violationHistoryCount > 0 ? '#fde68a' : '#bbf7d0'}`,
                            padding: '1.25rem',
                            borderRadius: '8px',
                            marginBottom: '1.5rem',
                            boxShadow: '0 2px 4px rgba(0,0,0,0.05)'
                        }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '1rem' }}>
                                <div style={{ flex: 1, minWidth: '280px' }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '6px' }}>
                                        <ShieldAlert size={20} color={isViolation ? '#dc2626' : violationHistoryCount > 0 ? '#b45309' : '#15803d'} />
                                        <h4 style={{ margin: 0, color: isViolation ? '#991b1b' : violationHistoryCount > 0 ? '#b45309' : '#14532d', textTransform: 'uppercase', fontSize: '0.95rem', fontWeight: 'bold' }}>
                                            {isViolation ? 'Security Violation - Terminated' : violationHistoryCount > 0 ? 'Invigilation Audit: Warnings Logged' : 'Invigilation Audit: Clean Record'}
                                        </h4>
                                    </div>
                                    <p style={{ margin: 0, fontSize: '0.85rem', color: isViolation ? '#b91c1c' : violationHistoryCount > 0 ? '#78350f' : '#166534', lineHeight: 1.4 }}>
                                        {isViolation
                                            ? 'This assessment was automatically terminated due to a proctoring security breach. Webcam and screen snapshots have been captured for staff inspection.'
                                            : violationHistoryCount > 0
                                                ? `AI tracking & screen monitoring were active. A total of ${violationHistoryCount} security warning(s) were captured during this attempt.`
                                                : 'AI face tracking and screen monitoring remained active throughout this session. Zero security anomalies were recorded.'}
                                    </p>
                                    {submission?.systemNote && isViolation && (
                                        <div style={{ background: '#ffffff', border: '1px solid #fecaca', padding: '8px 12px', marginTop: '10px', borderRadius: '4px' }}>
                                            <strong style={{ fontSize: '0.75rem', color: '#991b1b', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Incident Log:</strong>
                                            <p style={{ margin: '2px 0 0 0', fontSize: '0.85rem', color: '#7f1d1d', fontStyle: 'italic' }}>
                                                "{submission.systemNote}"
                                            </p>
                                        </div>
                                    )}
                                </div>

                                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', alignItems: 'stretch' }}>
                                    <button
                                        className="mlab-btn mlab-btn--sm"
                                        style={{
                                            background: isViolation ? '#2563eb' : violationHistoryCount > 0 ? '#d97706' : '#0284c7',
                                            color: 'white',
                                            border: 'none',
                                            padding: '8px 12px',
                                            display: 'flex',
                                            alignItems: 'center',
                                            justifyContent: 'center',
                                            gap: '6px',
                                            fontWeight: 'bold',
                                            fontSize: '0.8rem'
                                        }}
                                        onClick={() => setShowProctorEvidenceModal(true)}
                                    >
                                        <Video size={14} /> View Proctoring Snapshots ({violationHistoryCount})
                                    </button>

                                    {isViolation && (isAdmin || isFacilitator) && (
                                        <button className="mlab-btn mlab-btn--sm" style={{ background: '#10b981', color: 'white', border: 'none', padding: '8px 12px', fontWeight: 'bold' }} onClick={handleReopenMissedAssessment} disabled={saving}>
                                            <Unlock size={14} style={{ marginRight: '4px' }} /> Excuse &amp; Reopen
                                        </button>
                                    )}
                                    {isViolation && canGrade && (
                                        <button className="mlab-btn mlab-btn--sm mlab-btn--error" style={{ padding: '8px 12px', fontWeight: 'bold' }} onClick={executeZeroGrade} disabled={saving}>
                                            Assign Zero Grade
                                        </button>
                                    )}
                                </div>
                            </div>
                        </div>
                    )}

                    {isMissed && !isViolation && (
                        <div style={{ background: '#fef2f2', border: '1px solid #fecaca', padding: '1.25rem', borderRadius: '8px', marginBottom: '1.5rem' }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '1rem' }}>
                                <div>
                                    <h4 style={{ margin: '0 0 8px 0', color: '#991b1b', display: 'flex', alignItems: 'center', gap: '8px', textTransform: 'uppercase', fontSize: '0.95rem' }}>
                                        <ShieldAlert size={18} /> Assessment Missed {hasExistingWork && '(Saved Answers Detected)'}
                                    </h4>
                                    <p style={{ margin: 0, fontSize: '0.9rem', color: '#b91c1c', lineHeight: 1.5, maxWidth: '600px' }}>
                                        {hasExistingWork
                                            ? 'This assessment was flagged as missed due to deadline expiration, but saved learner answers were found. You can recover and submit this work for grading, excuse the absence, or assign a zero grade.'
                                            : 'This learner failed to attend the scheduled assessment window. Please determine if this is an Excused Absence (reopen for the learner) or an Unexcused Absence (assign a zero grade).'
                                        }
                                    </p>
                                </div>
                                <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                                    {hasExistingWork && (isAdmin || isFacilitator || hasAssessorRights) && (
                                        <button className="mlab-btn mlab-btn--sm" style={{ background: '#2563eb', color: 'white', border: 'none' }} onClick={handleRecoverToSubmitted} disabled={saving}>
                                            <RotateCcw size={14} style={{ marginRight: '4px' }} /> Recover &amp; Submit Work
                                        </button>
                                    )}
                                    {(isAdmin || isFacilitator) && (
                                        <button className="mlab-btn mlab-btn--sm" style={{ background: '#10b981', color: 'white', border: 'none' }} onClick={handleReopenMissedAssessment} disabled={saving}>
                                            <Unlock size={14} style={{ marginRight: '4px' }} /> Excuse Absence &amp; Reopen
                                        </button>
                                    )}
                                    {hasAssessorRights && (
                                        <button className="mlab-btn mlab-btn--sm mlab-btn--error" onClick={executeZeroGrade} disabled={saving}>
                                            Assign Zero Grade (Unexcused)
                                        </button>
                                    )}
                                </div>
                            </div>
                        </div>
                    )}

                    <div className="sr-blocks">
                        <RenderBlocks
                            isSECAM={isSECAM}
                            assessment={assessment} submission={submission} facBreakdown={facBreakdown} assBreakdown={assBreakdown} modBreakdown={modBreakdown}
                            activeTabs={activeTabs} setActiveTabs={setActiveTabs} sectionTotals={sectionTotals} isPrintMode={false}
                            canFacilitatorMark={canFacilitatorMark} canGrade={canGrade} canModerate={canModerate}
                            isFacDone={isFacDone} isAssDone={isAssDone} isModDone={isModDone} isMentor={isMentor} isWorkplaceModule={isWorkplaceModule}
                            savedFacRole={savedFacRole} facReadOnlyLabel={facReadOnlyLabel}
                            handleVisualMark={handleVisualMark} handleScoreChange={handleScoreChange} handleFeedbackChange={handleFeedbackChange}
                            handleCriterionChange={handleCriterionChange} handleActivityStatusChange={handleActivityStatusChange}
                            handleActivityCommentChange={handleActivityCommentChange} handleGlobalChecklistChange={handleGlobalChecklistChange}
                            handleSetToNow={handleSetToNow}
                        />
                    </div>
                </div>

                <aside className="sr-sidebar no-print">
                    {/* DOCKED SECAM WORKSPACE TABS (RUBRIC MATRIX vs STAGE SIGN-OFF) */}
                    {isDockedSplitScreen && (
                        <div
                            style={{
                                display: 'flex',
                                background: '#e2e8f0',
                                padding: '4px',
                                borderRadius: '8px',
                                marginBottom: '1rem',
                                gap: '4px',
                            }}
                        >
                            <button
                                type="button"
                                onClick={() => setSecamSidebarTab('rubric')}
                                style={{
                                    flex: 1,
                                    padding: '8px 10px',
                                    borderRadius: '6px',
                                    border: 'none',
                                    background: secamSidebarTab === 'rubric' ? '#073f4e' : 'transparent',
                                    color: secamSidebarTab === 'rubric' ? '#94c73d' : '#334155',
                                    fontWeight: 800,
                                    fontSize: '0.78rem',
                                    textTransform: 'uppercase',
                                    letterSpacing: '0.04em',
                                    cursor: 'pointer',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    gap: '6px',
                                    transition: 'all 0.15s ease',
                                }}
                            >
                                <Sliders size={14} /> SECAM Rubric ({activeSecamValue?.normalizedPercentage ?? 0}%)
                            </button>
                            <button
                                type="button"
                                onClick={() => setSecamSidebarTab('signoff')}
                                style={{
                                    flex: 1,
                                    padding: '8px 10px',
                                    borderRadius: '6px',
                                    border: 'none',
                                    background: secamSidebarTab === 'signoff' ? '#073f4e' : 'transparent',
                                    color: secamSidebarTab === 'signoff' ? 'white' : '#334155',
                                    fontWeight: 800,
                                    fontSize: '0.78rem',
                                    textTransform: 'uppercase',
                                    letterSpacing: '0.04em',
                                    cursor: 'pointer',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    gap: '6px',
                                    transition: 'all 0.15s ease',
                                }}
                            >
                                <ClipboardCheck size={14} /> Stage Sign-Off {activeSecamValue?.isComplete ? '✓' : ''}
                            </button>
                        </div>
                    )}

                    {/* DOCKED SECAM RUBRIC PANE: kept mounted while on sign-off tab */}
                    {isDockedSplitScreen && (
                        <div style={{ display: secamSidebarTab === 'rubric' ? 'block' : 'none' }}>
                            {secamInspectorBar}
                            {secamEvaluatorElement}
                        </div>
                    )}

                    {/* STAGE SIGN-OFF CARDS */}
                    {(!isDockedSplitScreen || secamSidebarTab === 'signoff') && (
                        <>
                            {!isSummative && (
                                <ReviewStageCard
                                    colorTheme="blue" title={facPanelTitle} status={facPanelStatus}
                                    lockedMessage="The learner has not submitted this assessment yet. Marking and feedback are locked until they complete their attempt."
                                    awaitingTitle={isAwaitingSignoff ? 'Awaiting Learner Signature' : 'Awaiting Facilitator Review'}
                                    awaitingMessage={isAwaitingSignoff ? 'You have saved your verification. The learner must now log in, review your supervisor comments, and apply their signature before the logbook goes to the Assessor.' : 'The learner has submitted this assessment. Awaiting the Facilitator to complete their pre-marking.'}
                                    showScore={!isWorkplaceModule && displayFacRole !== 'mentor'}
                                    scoreAwarded={facTotals.score} scoreMax={facTotals.max} scorePct={facTotals.pct}
                                    feedbackLabel={facRemarksLabel} feedbackPlaceholder="Add overall coaching comments..."
                                    feedbackValue={facOverallFeedback} onFeedbackChange={handleFacOverallFeedbackChange}
                                    submitLabel={facSubmitLabel} onSubmit={triggerSubmitFacilitator} isSaving={saving}
                                    signatureLabel={displayFacRole === 'mentor' ? 'Mentor Verification' : 'Facilitator Pre-Marking'}
                                    signatureName={submission.grading?.facilitatorName || 'Facilitator'}
                                    signatureUrl={submission.grading?.facilitatorSignatureUrl || facilitatorProfile?.signatureUrl}
                                    signatureDate={submission.grading?.facilitatorReviewedAt ? new Date(submission.grading.facilitatorReviewedAt).toLocaleDateString() : undefined}
                                    signatureTagline={displayFacRole === 'mentor' ? 'Verification Confirmed' : 'Pre-Marking Completed'}
                                    timeOverrideValue={facTimeOverride} onTimeOverrideChange={setFacTimeOverride}
                                    autoTimeSeconds={getFacTime()} autoSummedMinutes={autoSummedTaskMinutes}
                                    activeControls={
                                        <>
                                            {canReturnToLearner && (
                                                <button className="mlab-btn mlab-btn--ghost" style={{ width: '100%', marginTop: '10px', borderColor: '#bfdbfe', color: '#1d4ed8' }} onClick={() => setShowReturnToLearnerModal(true)} disabled={saving}>
                                                    <Undo2 size={14} style={{ marginRight: '6px' }} /> Return to Learner for Corrections
                                                </button>
                                            )}

                                            {(isFacilitator || isAdmin) && ((submission.status === 'in_progress' && assessment?.moduleInfo?.timeLimit > 0) || ['not_started', 'submitted', 'facilitator_reviewed', 'awaiting_learner_signoff'].includes(submission.status)) && (
                                                <div className="no-print" style={{ marginTop: '10px', background: '#eff6ff', padding: '12px', borderRadius: '8px', border: '1px solid #bfdbfe' }}>
                                                    <p style={{ margin: '0 0 8px 0', fontSize: '0.85rem', color: '#1e3a8a', fontWeight: 'bold', display: 'flex', alignItems: 'center', gap: '6px' }}>
                                                        <ShieldAlert size={14} /> Facilitator Overrides
                                                    </p>

                                                    {!isPureKnowledge && (
                                                        <>
                                                            {submission.status !== 'not_started' && (
                                                                <div style={{ marginBottom: '12px', borderBottom: '1px dashed #bfdbfe', paddingBottom: '10px' }}>
                                                                    <label style={{ fontSize: '0.75rem', fontWeight: 'bold', color: '#1e40af', display: 'block', marginBottom: '4px', textTransform: 'uppercase' }}>Learner Task Timer Override (Mins)</label>
                                                                    <input type="number" min="1" placeholder="Enter true duration in minutes..." style={{ width: '100%', padding: '6px', borderRadius: '4px', border: '1px solid #cbd5e1', fontSize: '0.85rem' }} value={learnerTimeOverride} onChange={(e) => handleLearnerTimeOverrideChange(e.target.value)} disabled={saving} />
                                                                </div>
                                                            )}
                                                            {submission.status === 'in_progress' && assessment?.moduleInfo?.timeLimit > 0 && (
                                                                <div style={{ display: 'flex', gap: '8px', alignItems: 'center', marginBottom: '8px' }}>
                                                                    <button onClick={() => !disableExtraTime && grantExtraTime(15, 'Facilitator +15 min override')} disabled={disableExtraTime || saving} className="mlab-btn mlab-btn--sm" style={{ background: disableExtraTime ? '#cbd5e1' : '#3b82f6', color: 'white', padding: '6px 10px', fontSize: '0.75rem', border: 'none', cursor: disableExtraTime ? 'not-allowed' : 'pointer' }}>+15 Mins</button>
                                                                    <button onClick={() => !disableExtraTime && grantExtraTime(30, 'Facilitator +30 min override')} disabled={disableExtraTime || saving} className="mlab-btn mlab-btn--sm" style={{ background: disableExtraTime ? '#94a3b8' : '#2563eb', color: 'white', padding: '6px 10px', fontSize: '0.75rem', border: 'none', cursor: disableExtraTime ? 'not-allowed' : 'pointer' }}>+30 Mins</button>
                                                                    {submission.extraTimeGranted > 0 && <span style={{ fontSize: '0.75rem', color: '#0ea5e9', fontWeight: 'bold' }}>({submission.extraTimeGranted} min active)</span>}
                                                                </div>
                                                            )}
                                                        </>
                                                    )}

                                                    {(submission.status === 'not_started') && (
                                                        <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                                                            <button onClick={toggleDeferredAccess} className="mlab-btn mlab-btn--sm" style={{ background: submission.overrideUnlock ? '#ef4444' : '#10b981', color: 'white', padding: '6px 10px', fontSize: '0.75rem', border: 'none', display: 'flex', alignItems: 'center', gap: '4px' }}>
                                                                {submission.overrideUnlock ? <><Lock size={12} /> Revoke Access</> : <><Unlock size={12} /> Grant Deferred Access</>}
                                                            </button>
                                                            <span style={{ fontSize: '0.75rem', color: '#64748b' }}>{submission.overrideUnlock ? 'Learner can bypass scheduling locks.' : 'Bound by global schedule.'}</span>
                                                        </div>
                                                    )}
                                                </div>
                                            )}
                                        </>
                                    }
                                />
                            )}

                            <ReviewStageCard
                                colorTheme="red" title="Official Assessor Grading" status={assPanelStatus}
                                lockedMessage="Awaiting prior steps to be completed before grading can begin."
                                awaitingTitle="Awaiting Assessor Grading"
                                awaitingMessage="This submission is ready and waiting for the Assessor to assign final marks."
                                showScore={!isWorkplaceModule}
                                scoreAwarded={assTotals.score} scoreMax={assTotals.max} scorePct={assTotals.pct}
                                competencyStatus={submission?.competency || competency}
                                feedbackLabel="Assessor Remarks" feedbackPlaceholder="Provide holistic feedback..."
                                feedbackValue={assOverallFeedback} onFeedbackChange={handleAssOverallFeedbackChange}
                                submitLabel="Apply Signature & Finalise" onSubmit={triggerSubmitGrade} isSaving={saving}
                                signatureLabel="Assessor Signature" signatureName={submission.grading?.assessorName || 'Assessor'}
                                signatureUrl={submission.grading?.assessorSignatureUrl || assessorProfile?.signatureUrl}
                                signatureDate={submission.grading?.gradedAt ? new Date(submission.grading.gradedAt).toLocaleDateString() : undefined}
                                signatureMeta={`Reg: ${assessorProfile?.assessorRegNumber || submission.grading?.assessorRegNumber || 'N/A'}`}
                                signatureTagline="Digital Signature Confirmed"
                                timeOverrideValue={assTimeOverride} onTimeOverrideChange={setAssTimeOverride} autoTimeSeconds={getAssTime()}
                                activeControls={
                                    <>
                                        {canGrade && !isMissed && !isViolation && (
                                            <div className="sr-competency-section">
                                                <div className="sr-role-guide red"><Info size={16} /><div><strong>Summative Judgment</strong><br />Declare Competency. You must justify your marks.</div></div>
                                                <label className="sr-sidebar-label" style={{ color: 'red', marginTop: '1rem' }}>Final Competency</label>

                                                <div className="sr-comp-toggles" style={{ flexWrap: 'wrap', gap: '6px' }}>
                                                    {isSECAM ? (
                                                        <>
                                                            <button className={`sr-comp-btn ${competency === 'HC' ? 'active-c-red' : ''}`} onClick={() => handleCompetencySelect('HC')} style={{ fontSize: '0.75rem', padding: '6px 10px' }}><Sparkles size={14} /> L4: Highly Competent</button>
                                                            <button className={`sr-comp-btn ${competency === 'C' ? 'active-c-red' : ''}`} onClick={() => handleCompetencySelect('C')} style={{ fontSize: '0.75rem', padding: '6px 10px' }}><Award size={14} /> L3: Competent</button>
                                                            <button className={`sr-comp-btn ${competency === 'DEV' ? 'active-nyc-red' : ''}`} onClick={() => handleCompetencySelect('DEV')} style={{ fontSize: '0.75rem', padding: '6px 10px' }}><RefreshCw size={14} /> L2: Developing</button>
                                                            <button className={`sr-comp-btn ${competency === 'NYC' ? 'active-nyc-red' : ''}`} onClick={() => handleCompetencySelect('NYC')} style={{ fontSize: '0.75rem', padding: '6px 10px' }}><AlertCircle size={14} /> L1: NYC</button>
                                                        </>
                                                    ) : (
                                                        <>
                                                            <button className={`sr-comp-btn ${competency === 'C' ? 'active-c-red' : ''}`} onClick={() => handleCompetencySelect('C')}><Award size={16} /> Competent (C)</button>
                                                            <button className={`sr-comp-btn ${competency === 'NYC' ? 'active-nyc-red' : ''}`} onClick={() => handleCompetencySelect('NYC')}><AlertCircle size={16} /> Not Yet Competent (NYC)</button>
                                                        </>
                                                    )}
                                                </div>

                                                {isSECAM && assSecamEval?.recommendedCompetency && competency !== assSecamEval.recommendedCompetency && (
                                                    <button
                                                        type="button"
                                                        className="mlab-btn mlab-btn--sm mlab-btn--ghost"
                                                        style={{ marginTop: 8, width: '100%', justifyContent: 'center' }}
                                                        onClick={() => handleCompetencySelect(assSecamEval.recommendedCompetency)}
                                                    >
                                                        <Sparkles size={13} style={{ marginRight: 6 }} /> Rubric recommends {assSecamEval.recommendedCompetency} — use it
                                                    </button>
                                                )}
                                            </div>
                                        )}
                                        {isMathGlitchDetected && (
                                            <div style={{ background: '#ecfdf5', border: '2px solid #10b981', padding: '12px', borderRadius: '6px', marginTop: '1rem', textAlign: 'center' }}>
                                                <p style={{ fontSize: '0.85rem', color: '#047857', margin: '0 0 10px 0', fontWeight: 'bold' }}>
                                                    ⚠️ Math Glitch Detected: Passed but locked as NYC.
                                                </p>
                                                <button
                                                    type="button"
                                                    className="mlab-btn mlab-btn--sm"
                                                    style={{ background: '#10b981', color: 'white', border: 'none', width: '100%', justifyContent: 'center', cursor: 'pointer', padding: '8px', fontWeight: 'bold', borderRadius: '4px' }}
                                                    disabled={saving}
                                                    onClick={fixLegacyGlitch}
                                                >
                                                    <Sparkles size={14} style={{ marginRight: '6px' }} /> Auto-Correct to Competent
                                                </button>
                                            </div>
                                        )}
                                    </>
                                }
                            />

                            <ReviewStageCard
                                colorTheme="green" title="Internal Moderation (QA)" status={modPanelStatus}
                                lockedMessage="Awaiting Assessor to complete official grading before moderation can occur."
                                awaitingTitle="Awaiting Moderation"
                                awaitingMessage="This submission is ready and waiting for QA review by the Moderator."
                                showScore={true} scoreAwarded={modTotals.score} scoreMax={modTotals.max} scorePct={modTotals.pct}
                                competencyStatus={submission?.moderation?.outcome || submission?.competency}
                                feedbackLabel="Moderator Feedback" feedbackPlaceholder="Moderation feedback..."
                                feedbackValue={modFeedback} onFeedbackChange={handleModFeedbackChange}
                                submitLabel={modOutcome === 'Returned' ? 'Return to Assessor' : 'Finalise QA & Endorse'}
                                onSubmit={triggerSubmitModeration} isSaving={saving}
                                signatureLabel="Moderator QA" signatureName={submission.moderation?.moderatorName || moderatorProfile?.fullName || 'Moderator'}
                                signatureUrl={submission.moderation?.moderatorSignatureUrl || moderatorProfile?.signatureUrl}
                                signatureDate={submission.moderation?.moderatedAt ? new Date(submission.moderation.moderatedAt).toLocaleDateString() : undefined}
                                signatureMeta={`Outcome: ${submission.moderation?.outcome || modOutcome}`} signatureTagline="QA Sign-off Confirmed"
                                timeOverrideValue={modTimeOverride} onTimeOverrideChange={setModTimeOverride} autoTimeSeconds={getModTime()}
                                activeControls={
                                    <>
                                        {canModerate && (
                                            <div className="sr-competency-section">
                                                <div className="sr-role-guide green">
                                                    <ShieldCheck size={16} />
                                                    <div>
                                                        <strong>Independent QA Verification</strong><br />
                                                        Inspect the Facilitator and Assessor selections (read-only), then endorse or return with instructions.
                                                    </div>
                                                </div>
                                                <label className="sr-sidebar-label" style={{ color: 'green', marginTop: '1rem' }}>Moderation Decision</label>
                                                <div className="sr-comp-toggles" style={{ flexWrap: 'wrap', gap: '6px' }}>
                                                    <button className={`sr-comp-btn ${modOutcome === 'Endorsed' ? 'active-c-green' : ''}`} onClick={() => handleModOutcomeSelect('Endorsed')}><ShieldCheck size={16} /> Endorse</button>
                                                    <button className={`sr-comp-btn ${modOutcome === 'Returned' ? 'active-nyc-green' : ''}`} onClick={() => handleModOutcomeSelect('Returned')}><Undo2 size={16} /> Return to Assessor</button>
                                                </div>

                                                {!isQctoProgramme && modOutcome === 'Returned' && (
                                                    <label
                                                        style={{
                                                            display: 'flex',
                                                            alignItems: 'flex-start',
                                                            gap: '8px',
                                                            marginTop: '12px',
                                                            padding: '10px',
                                                            borderRadius: '6px',
                                                            background: '#fffbeb',
                                                            border: '1px solid #fde68a',
                                                            fontSize: '0.78rem',
                                                            color: '#92400e',
                                                            cursor: 'pointer',
                                                            lineHeight: 1.4
                                                        }}
                                                    >
                                                        <input
                                                            type="checkbox"
                                                            checked={modRecommendFrameworkSwitch}
                                                            onChange={(e) => setModRecommendFrameworkSwitch(e.target.checked)}
                                                            style={{ marginTop: '2px', accentColor: '#d97706' }}
                                                        />
                                                        <span>
                                                            <strong>Recommend Framework Switch:</strong> Unlock the topbar toggle so the Assessor can switch from <strong>{isSECAM ? 'SECAM' : 'Standard (QCTO)'}</strong> to <strong>{isSECAM ? 'Standard (QCTO)' : 'SECAM'}</strong> and re-grade.
                                                        </span>
                                                    </label>
                                                )}
                                            </div>
                                        )}

                                        {hasAssessorRights && !isMissed && !isViolation && isAssDone && ['NYC', 'DEV', '1', '2'].includes(String(submission?.competency || '').toUpperCase()) && !isAppealUpheld && (
                                            <div style={{ marginTop: '1.5rem', paddingTop: '1rem', borderTop: '1px dashed #fca5a5', display: 'flex', flexDirection: 'column', gap: '10px' }}>
                                                <label className="sr-sidebar-label" style={{ color: '#b91c1c' }}>Re-assessment Actions</label>

                                                <button
                                                    className="mlab-btn mlab-btn--warning mlab-btn--sm"
                                                    style={{ width: '100%', justifyContent: 'center' }}
                                                    onClick={() => setShowRemediationModal(true)}
                                                >
                                                    <MessageSquare size={14} style={{ marginRight: '6px' }} /> Log Coaching &amp; Unlock Attempt #{(submission?.attemptNumber || 1) + 1}
                                                </button>

                                                {(!isSummative || isAdmin) && (
                                                    <button
                                                        className="mlab-btn mlab-btn--outline mlab-btn--sm"
                                                        style={{ width: '100%', justifyContent: 'center', borderColor: '#fca5a5', color: '#b91c1c' }}
                                                        onClick={() => {
                                                            const reason = window.prompt("Reason for waiving the coaching session (e.g., 'Wrong file uploaded'):");
                                                            if (reason) {
                                                                executeQuickUnlock(reason);
                                                            }
                                                        }}
                                                    >
                                                        <Unlock size={14} style={{ marginRight: '6px' }} /> Quick Unlock (Waive Coaching)
                                                    </button>
                                                )}
                                            </div>
                                        )}
                                    </>
                                }
                            />

                            {/* ACADEMIC BOARD ACTIONS PANEL */}
                            {(() => {
                                const maxAllowedAttempts = assessment?.maxAttempts || 2;
                                const isMaxAttemptsExhausted = currentAttempt >= maxAllowedAttempts;
                                const isFinalizedNYC = isModDone && ['NYC', 'DEV', '1', '2'].includes(String(submission?.competency || '').toUpperCase());
                                const hasPendingAppeal = submission?.appeal?.status === 'pending';

                                const shouldShowBoardActions = (isAdmin || isSuperAdmin) && (
                                    hasPendingAppeal ||
                                    (isFinalizedNYC && isMaxAttemptsExhausted) ||
                                    isViolation ||
                                    isMathGlitchDetected
                                );

                                if (!shouldShowBoardActions) return null;

                                return (
                                    <div className="sr-panel" style={{ marginTop: '1.5rem', border: '1px solid #fca5a5', background: '#fef2f2', padding: '1.5rem', borderRadius: '8px' }}>
                                        <h3 className="sr-panel-title" style={{ color: '#b91c1c', display: 'flex', alignItems: 'center', gap: '6px', margin: '0 0 10px 0' }}>
                                            <ShieldAlert size={16} /> Academic Board Actions
                                        </h3>
                                        <p style={{ fontSize: '0.8rem', color: '#991b1b', marginBottom: '1rem', lineHeight: 1.4 }}>
                                            As an Administrator, you have the authority to override system lockouts, uphold learner appeals, grant special additional attempts, and fix data anomalies.
                                        </p>

                                        {isMathGlitchDetected && (
                                            <div style={{ background: '#fff', border: '1px solid #fca5a5', padding: '12px', borderRadius: '6px', marginBottom: '1rem' }}>
                                                <strong style={{ fontSize: '0.75rem', color: '#dc2626', textTransform: 'uppercase', display: 'flex', alignItems: 'center', gap: '4px' }}>
                                                    <AlertTriangle size={14} /> Legacy Math Glitch Detected
                                                </strong>
                                                <p style={{ fontSize: '0.85rem', color: '#475569', margin: '6px 0 10px 0', lineHeight: 1.4 }}>
                                                    The learner scored <strong>{assTotals.pct}%</strong> (Pass mark is {minPassPercentage}%), but the database incorrectly saved their outcome as <strong>Not Yet Competent (NYC)</strong> due to a previous system calculation error.
                                                </p>
                                                <button
                                                    type="button"
                                                    className="mlab-btn mlab-btn--sm"
                                                    style={{ background: '#10b981', color: 'white', border: 'none', width: '100%', justifyContent: 'center' }}
                                                    disabled={saving}
                                                    onClick={fixLegacyGlitch}
                                                >
                                                    <Sparkles size={14} style={{ marginRight: '6px' }} /> Auto-Correct Outcome to Competent
                                                </button>
                                            </div>
                                        )}

                                        {hasPendingAppeal && (
                                            <div style={{ background: '#fff', border: '1px solid #fecaca', padding: '10px', borderRadius: '6px', marginBottom: '1rem' }}>
                                                <strong style={{ fontSize: '0.75rem', color: '#dc2626', textTransform: 'uppercase' }}>Pending Learner Appeal:</strong>
                                                <p style={{ fontSize: '0.85rem', color: '#475569', margin: '4px 0 0 0', fontStyle: 'italic' }}>
                                                    "{submission.appeal.reason}"
                                                </p>
                                            </div>
                                        )}

                                        <button
                                            className="mlab-btn mlab-btn--warning"
                                            style={{ width: '100%', justifyContent: 'center', color: 'red' }}
                                            disabled={saving}
                                            onClick={() => {
                                                const overrideReason = window.prompt('Enter the official reason for granting this override (Required for QCTO Auditing):');
                                                if (overrideReason) {
                                                    setSaving(true);
                                                    const newAttemptNum = (submission.attemptNumber || 1) + 1;

                                                    setDoc(doc(collection(db, 'learner_submissions', submission.id, 'history')), {
                                                        ...submission,
                                                        archivedAt: new Date().toISOString(),
                                                        archivedReason: 'Admin Override Granted'
                                                    }).then(() => {
                                                        updateDoc(doc(db, 'learner_submissions', submission.id), {
                                                            status: 'not_started',
                                                            competency: deleteField(),
                                                            grading: deleteField(),
                                                            moderation: deleteField(),
                                                            submittedAt: deleteField(),
                                                            attemptNumber: newAttemptNum,
                                                            hasOverride: true,
                                                            'appeal.status': 'upheld',
                                                            'appeal.grantedBy': user?.uid || 'system',
                                                            'appeal.grantedReason': overrideReason,
                                                            'appeal.grantedAt': new Date().toISOString(),
                                                            lastStaffEditAt: new Date().toISOString()
                                                        }).then(() => {
                                                            toast.success(`Override granted. Attempt #${newAttemptNum} unlocked.`);
                                                            setTimeout(() => window.location.reload(), 1500);
                                                        });
                                                    }).catch(() => {
                                                        toast.error('Failed to grant override.');
                                                        setSaving(false);
                                                    });
                                                }
                                            }}
                                        >
                                            {saving ? <Loader2 size={14} className="vp-spin" style={{ marginRight: '6px' }} /> : <Unlock size={14} style={{ marginRight: '6px' }} />}
                                            {hasPendingAppeal ? 'Uphold Appeal & Unlock' : 'Grant Special Override'}
                                        </button>
                                    </div>
                                );
                            })()}

                            <PastAttemptsArchive historySnapshots={historySnapshots} assessment={assessment} />
                        </>
                    )}
                </aside>
            </div>
        </div>
    );
};

export default SubmissionReview;
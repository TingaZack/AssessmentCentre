import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import { doc, getDoc, updateDoc, collection, query, where, getDocs, setDoc, onSnapshot, runTransaction } from 'firebase/firestore';
import { getStorage, ref as fbStorageRef, uploadBytesResumable, getDownloadURL, uploadString, getBytes } from 'firebase/storage';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { getAnalytics, logEvent } from 'firebase/analytics';
import { db, auth } from '../../../lib/firebase';
import { useStore } from '../../../store/useStore';
import { useToast } from '../../../components/common/Toast/Toast';
import './AssessmentPlayer.css';
import moment from 'moment';
import { createPortal } from 'react-dom';

import { AssessmentGate } from './AssessmentGate';
import { AssessmentLockedScreen } from './AssessmentLockedScreen';
import AssessmentPlayerContent from './AssessmentPlayerContent';
import { SurveyEnginePlayer } from '../../../components/common/SurveyEnginePlayer/SurveyEnginePlayer';
import { ArrowLeft, Info, ShieldAlert, Zap, Calendar, Send, X } from 'lucide-react';

const SNAPSHOT_INLINE_LIMIT = 200_000;

const printSnapshotContents = (
    label: string,
    snapshotJson: string | undefined | null,
    opts: { includeBinary?: boolean; maxCharsPerFile?: number } = {}
): void => {
    const { includeBinary = false, maxCharsPerFile = 5000 } = opts;

    if (!snapshotJson) {
        console.log(`%c${label} — snapshot is EMPTY / undefined`, 'color:#ef4444;font-weight:bold;font-size:13px');
        return;
    }

    let files: Record<string, string>;
    try {
        files = typeof snapshotJson === 'string' ? JSON.parse(snapshotJson) : snapshotJson;
    } catch (e: any) {
        console.error(`${label} — failed to parse snapshot:`, e);
        console.log('raw (first 500 chars):', String(snapshotJson).slice(0, 500));
        return;
    }

    const paths = Object.keys(files).sort();
    console.log(
        `%c${label} — ${paths.length} files, ${snapshotJson.length.toLocaleString()} bytes total`,
        'color:#22c55e;font-weight:bold;font-size:13px;padding:4px 0'
    );

    paths.forEach((path) => {
        const content = files[path];
        const bytes = typeof content === 'string' ? content.length : 0;
        const isBinary = typeof content === 'string' && content.startsWith('__mlab_base64__');
        const isCode = /\.(js|jsx|ts|tsx|mjs|cjs|css|scss|sass|html|htm|json|md|txt|env|yml|yaml|toml|py|sql)$/i.test(path);

        if (isBinary && !includeBinary) {
            console.log(`  %c${path}%c (${bytes.toLocaleString()} bytes) — [binary, not printed]`,
                'color:#94a3b8', 'color:#64748b');
            return;
        }

        if (isCode) {
            const truncated = content.length > maxCharsPerFile;
            const preview = truncated
                ? content.slice(0, maxCharsPerFile) + `\n\n... (${(content.length - maxCharsPerFile).toLocaleString()} more bytes truncated — use __IDE_PRINT_FILE('${path}') for full)`
                : content;
            console.groupCollapsed(
                `%c${path}%c (${bytes.toLocaleString()} bytes)`,
                'color:#38bdf8;font-weight:bold',
                'color:#64748b'
            );
            console.log(preview);
            console.groupEnd();
        } else {
            console.log(`  %c${path}%c (${bytes.toLocaleString()} bytes)`,
                'color:#cbd5e1', 'color:#64748b');
        }
    });
};

const summarizeAnswerForDebug = (v: any): any => {
    if (v === undefined) return { exists: false, kind: 'undefined' };
    if (v === null) return { exists: false, kind: 'null' };
    if (typeof v === 'string') return { kind: 'string', bytes: v.length, preview: v.slice(0, 100) };
    if (typeof v !== 'object' || Array.isArray(v)) return { kind: typeof v };
    const out: any = { keys: Object.keys(v) };
    if (typeof v.snapshot === 'string') { out.snapshotBytes = v.snapshot.length; out.snapshotPreview = v.snapshot.slice(0, 100); }
    if (v.storagePath) out.storagePath = v.storagePath;
    if (v.codeData) {
        out.codeDataKeys = Object.keys(v.codeData);
        if (typeof v.codeData.snapshot === 'string') out.codeDataSnapshotBytes = v.codeData.snapshot.length;
        if (v.codeData.storagePath) out.codeDataStoragePath = v.codeData.storagePath;
    }
    if (Array.isArray(v.resourceLinks)) out.resourceLinksCount = v.resourceLinks.length;
    if (typeof v.text === 'string') out.textBytes = v.text.length;
    if (v.uploadUrl) out.uploadUrl = 'present';
    if (v.url) out.url = String(v.url).slice(0, 60);
    if (v.lastSavedAt) out.lastSavedAt = v.lastSavedAt;
    if (typeof v.code === 'string') out.codeBytes = v.code.length;
    const nested = Object.keys(v).filter(k => /^(evidence_|se_|wa_)/.test(k));
    if (nested.length) {
        out.nestedEvidence = {};
        nested.forEach(nk => { out.nestedEvidence[nk] = summarizeAnswerForDebug(v[nk]); });
    }
    return out;
};

const summarizeAllAnswersForDebug = (all: Record<string, any> | undefined | null): any => {
    if (!all) return { totalKeys: 0, keys: [], codeBearingKeys: [], codeSummary: {} };
    const keys = Object.keys(all);
    const codeBearingKeys = keys.filter(k => {
        const v = (all as any)[k];
        return v && typeof v === 'object' && (v.snapshot || v.storagePath || v.codeData);
    });
    const codeSummary: Record<string, any> = {};
    codeBearingKeys.forEach(k => { codeSummary[k] = summarizeAnswerForDebug((all as any)[k]); });
    return { totalKeys: keys.length, keys, codeBearingKeys, codeSummary };
};

const LoadingScreen: React.FC = () => (
    <div className="ap-fullscreen" style={{ position: 'absolute', left: 0, right: 0, bottom: 0, top: 0 }}>
        <div className="ap-loading-inner">
            <div className="ap-spinner" />
            <span className="ap-loading-inner__label">Loading Assessment…</span>
        </div>
    </div>
);

// ─── SUPPORT / RE-ASSESSMENT SCHEDULING MODAL ───
const ScheduleSessionModal: React.FC<{
    submission: any;
    assessment: any;
    learnerProfile: any;
    user: any;
    staffList: any[];
    cohortsList: any[];
    onClose: () => void;
    toast: any;
}> = ({ submission, assessment, learnerProfile, user, staffList, cohortsList, onClose, toast }) => {
    const isMissedContext = submission?.status === 'missed';
    const isNYCContext = ['NYC', 'DEV', '1', '2'].includes(String(submission?.competency || '').toUpperCase());

    const defaultCategory = isMissedContext
        ? 'Missed Assessment Re-schedule Request'
        : isNYCContext
            ? 'Academic Support & Remediation'
            : 'General Check-in';

    const defaultTopic = isMissedContext
        ? `Requesting re-schedule for missed assessment: ${submission?.moduleNumber || ''} - ${submission?.title || assessment?.title}`
        : `Remediation Coaching Request for ${submission?.moduleNumber || 'Module'}: ${submission?.title || assessment?.title}`;

    const [category, setCategory] = useState(defaultCategory);
    const [topic, setTopic] = useState(defaultTopic);
    const [dateTime, setDateTime] = useState('');
    const [isSubmitting, setIsSubmitting] = useState(false);

    const activeCohort = cohortsList?.find(c => c.id === submission?.cohortId);
    const facilitator = staffList?.find(s => s.id === activeCohort?.facilitatorId);

    const resolvedStaffId = facilitator?.id || 'unassigned';
    const resolvedStaffEmail = facilitator?.email || 'codetribe@mlab.co.za';
    const resolvedStaffName = facilitator?.fullName || submission?.facilitatorName || 'Facilitator';

    const resolvedLearnerId = learnerProfile?.learnerId || learnerProfile?.id || user?.uid;
    const resolvedLearnerEmail = user?.email || 'noreply@mlab.co.za';
    const resolvedLearnerName = learnerProfile?.fullName || user?.fullName || 'Learner';

    const handleSubmit = async () => {
        if (!dateTime || !topic.trim()) {
            toast.error("Please select a preferred date/time and provide a reason.");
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
                topic: topic.trim(),
                sessionCategory: category,
                assessmentId: submission?.assessmentId || assessment?.id
            });

            if (submission?.id) {
                await updateDoc(doc(db, 'learner_submissions', submission.id), {
                    coachingRequested: true,
                    coachingRequestedAt: new Date().toISOString()
                });
            }

            toast.success("Support request submitted to your facilitator!");
            onClose();
        } catch (error: any) {
            toast.error(error.message || "Failed to submit support request.");
        } finally {
            setIsSubmitting(false);
        }
    };

    return createPortal(
        <div className="lfm-overlay" onClick={onClose} style={{ zIndex: 99999 }}>
            <div className="lfm-modal animate-fade-in" onClick={e => e.stopPropagation()} style={{ maxWidth: '540px' }}>
                <div className="lfm-header">
                    <h2 className="lfm-header__title">
                        <Calendar size={16} /> Request Re-assessment Support
                    </h2>
                    <button className="lfm-close-btn" type="button" onClick={onClose} disabled={isSubmitting}><X size={20} /></button>
                </div>

                <div className="lfm-body">
                    <div className="lfm-flags-panel" style={{ marginTop: 0 }}>
                        <strong style={{ fontSize: '0.8rem', color: 'var(--mlab-blue)', textTransform: 'uppercase' }}>
                            {submission?.moduleNumber || 'Module'}: {submission?.title || assessment?.title}
                        </strong>
                        <p style={{ margin: '4px 0 0 0', fontSize: '0.82rem', color: 'var(--mlab-grey)', lineHeight: 1.4 }}>
                            Request a 1-on-1 coaching session with your facilitator ({resolvedStaffName}) to review your feedback and unlock your next attempt.
                        </p>
                    </div>

                    <div className="lfm-fg">
                        <label>Session Category *</label>
                        <select className="lfm-input lfm-select" value={category} onChange={e => setCategory(e.target.value)}>
                            <option value="Academic Support & Remediation">Academic Support & Remediation</option>
                            <option value="Missed Assessment Re-schedule Request">Missed Assessment Re-schedule Request</option>
                            <option value="General Check-in">General Check-in</option>
                        </select>
                    </div>

                    <div className="lfm-fg">
                        <label>Preferred Date & Time *</label>
                        <input type="datetime-local" className="lfm-input" value={dateTime} onChange={e => setDateTime(e.target.value)} />
                    </div>

                    <div className="lfm-fg">
                        <label>Reason / Areas Needing Guidance *</label>
                        <textarea className="lfm-input" rows={3} placeholder="Describe what areas you struggled with or need coaching on..." value={topic} onChange={e => setTopic(e.target.value)} style={{ resize: 'vertical' }} />
                    </div>
                </div>

                <div className="lfm-footer">
                    <button type="button" className="lfm-btn lfm-btn--ghost" onClick={onClose} disabled={isSubmitting}>Cancel</button>
                    <button type="button" className="lfm-btn lfm-btn--primary" onClick={handleSubmit} disabled={isSubmitting}>
                        {isSubmitting ? <><div className="ap-spinner ap-spinner--sm" /> Submitting…</> : <><Send size={13} /> Submit Support Request</>}
                    </button>
                </div>
            </div>
        </div>,
        document.body
    );
};

export const AssessmentPlayer: React.FC = () => {
    const { assessmentId } = useParams<{ assessmentId: string }>();
    const navigate = useNavigate();
    const location = useLocation();

    const {
        user,
        settings,
        employers,
        staff,
        cohorts,
        programmes = [],
        fetchEmployers,
        fetchStaff,
        fetchCohorts,
        fetchProgrammes,
        fetchSettings,
    } = useStore() as any;
    const toast = useToast();

    const searchParams = useMemo(() => new URLSearchParams(location.search), [location.search]);
    const courseIdParam = searchParams.get('courseId');
    const unitIdParam = searchParams.get('unitId');
    const instanceIdParam = searchParams.get('instanceId');

    const safeNavigateBack = useCallback(() => {
        if (location.key !== 'default' || window.history.length > 1) {
            navigate(-1);
            return;
        }

        if (window.opener && !window.opener.closed) {
            window.close();
            return;
        }

        navigate(user?.role === 'learner' ? '/portal' : '/');
    }, [location.key, navigate, user?.role]);

    // const safeNavigateBack = useCallback(() => {
    //     if (location.key !== 'default') {
    //         navigate(-1);
    //         return;
    //     }

    //     if (courseIdParam && unitIdParam) {
    //         let courseUrl = `/learner/content-hub?courseId=${courseIdParam}&unitId=${unitIdParam}&hubView=player`;
    //         if (instanceIdParam) {
    //             courseUrl += `&instanceId=${instanceIdParam}`;
    //         }
    //         navigate(courseUrl);
    //         return;
    //     }

    //     navigate(user?.role === 'learner' ? '/learner/dashboard' : '/');
    // }, [location.key, navigate, user?.role, courseIdParam, unitIdParam, instanceIdParam]);

    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [isStarting, setIsStarting] = useState(false);

    const [assessment, setAssessment] = useState<any>(null);
    const [submission, setSubmission] = useState<any>(null);
    const [answers, setAnswers] = useState<Record<string, any>>({});
    const [activeTabs, setActiveTabs] = useState<Record<string, string>>({});
    const [codeSnapshots, setCodeSnapshots] = useState<Record<string, any>>({});
    const [uploadProgress, setUploadProgress] = useState<Record<string, number>>({});
    const [learnerProfile, setLearnerProfile] = useState<any>(null);
    const [learnerEnrollment, setLearnerEnrollment] = useState<any>(null);
    const [assessorProfile, setAssessorProfile] = useState<any>(null);
    const [moderatorProfile, setModeratorProfile] = useState<any>(null);
    const [facilitatorProfile, setFacilitatorProfile] = useState<any>(null);
    const [declarationChecked, setDeclarationChecked] = useState(false);
    const [startDeclarationChecked, setStartDeclarationChecked] = useState(false);
    const [coachingAckChecked, setCoachingAckChecked] = useState(false);
    const [isAdminIntercept, setIsAdminIntercept] = useState(false);
    const [showLeaveWarning, setShowLeaveWarning] = useState(false);
    const [showSubmitConfirm, setShowSubmitConfirm] = useState(false);
    const [showAppealModal, setShowAppealModal] = useState(false);
    const [showScheduleModal, setShowScheduleModal] = useState(false);
    const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);

    const [showSurveyModal, setShowSurveyModal] = useState(false);
    const [isSurveyCompleted, setIsSurveyCompleted] = useState<boolean | null>(null);

    const [moduleLogs, setModuleLogs] = useState<any[]>([]);
    const [passedFormative, setPassedFormative] = useState(false);
    const [approvedLogs, setApprovedLogs] = useState<any[]>([]);
    const [logsLoading, setLogsLoading] = useState<boolean>(false);

    const [timeLeft, setTimeLeft] = useState<number | null>(null);
    const [timeOffset, setTimeOffset] = useState<number>(0);
    const [timeToStart, setTimeToStart] = useState<number | null>(null);

    const saveTimeoutRef = useRef<NodeJS.Timeout | null>(null);
    const answersRef = useRef(answers);
    const playerMountTimeRef = useRef(Date.now());
    useEffect(() => { answersRef.current = answers; }, [answers]);

    const currentStatus = String(submission?.status || '').toLowerCase();
    const isMissed = currentStatus === 'missed';
    const isViolation = currentStatus === 'violation' || currentStatus === 'terminated';

    const isAwaitingSignoff = currentStatus === 'awaiting_learner_signoff';
    const isAppealUpheld = submission?.appeal?.status === 'upheld';
    const isSubmitted = ['submitted', 'awaiting_learner_signoff', 'facilitator_reviewed', 'returned', 'graded', 'moderated', 'appealed'].includes(currentStatus);

    const isSummative = submission?.type?.toLowerCase().includes('summative') || assessment?.type?.toLowerCase().includes('summative') || false;

    const isFacDone = !isSummative && ['awaiting_learner_signoff', 'facilitator_reviewed', 'returned', 'graded', 'moderated', 'appealed'].includes(currentStatus);
    const isAssDone = ['graded', 'moderated', 'returned', 'appealed'].includes(currentStatus);
    const isModDone = ['moderated', 'appealed'].includes(currentStatus);

    useEffect(() => {
        (window as any).__IDE_DUMP_FIRESTORE = async (sid?: string) => {
            const target = sid || submission?.id;
            if (!target) { console.warn('[IDE-SAVE] no submission id'); return; }
            const snap = await getDoc(doc(db, 'learner_submissions', target));
            if (!snap.exists()) { console.warn('[IDE-SAVE] doc not found:', target); return; }
            const data = snap.data();
            console.log('%c=== FIRESTORE SUBMISSION ===', 'color:#22c55e;font-weight:bold;font-size:13px');
            console.log('id:', target);
            console.log('status:', data?.status);
            console.log('lastSavedAt:', data?.lastSavedAt);
            console.log('answers (raw):', data?.answers);
            console.log('answers (summary):', summarizeAllAnswersForDebug(data?.answers));
            return data;
        };

        const resolveBlocks = async (blockIdFilter?: string) => {
            const target = submission?.id;
            if (!target) { console.warn('[IDE-SAVE] no submission id'); return null; }
            const snap = await getDoc(doc(db, 'learner_submissions', target));
            if (!snap.exists()) { console.warn('[IDE-SAVE] doc not found:', target); return null; }
            const answersMap = snap.data()?.answers || {};
            const blocks = blockIdFilter
                ? Object.entries(answersMap).filter(([k]) => k === blockIdFilter)
                : Object.entries(answersMap);
            return { target, blocks };
        };

        (window as any).__IDE_DUMP_STORAGE = async (blockIdFilter?: string) => {
            const resolved = await resolveBlocks(blockIdFilter);
            if (!resolved) return;
            const { blocks } = resolved;

            let found = 0;
            for (const [blockId, entry] of blocks as any[]) {
                const storagePath = entry?.storagePath || entry?.codeData?.storagePath;
                const inlineSnapshot = entry?.snapshot || entry?.codeData?.snapshot;

                if (storagePath) {
                    found++;
                    console.log(`%c=== STORAGE SNAPSHOT: ${blockId} ===`, 'color:#22c55e;font-weight:bold;font-size:13px;padding:4px 0');
                    console.log('storagePath:', storagePath);
                    try {
                        const buffer = await getBytes(fbStorageRef(getStorage(), storagePath));
                        const jsonStr = new TextDecoder().decode(buffer);
                        printSnapshotContents(`STORAGE ${blockId}`, jsonStr);
                    } catch (e: any) {
                        console.error('Storage fetch failed:', e?.message, e?.code);
                    }
                } else if (inlineSnapshot) {
                    found++;
                    console.log(`%c=== INLINE SNAPSHOT: ${blockId} ===`, 'color:#22c55e;font-weight:bold;font-size:13px;padding:4px 0');
                    printSnapshotContents(
                        `FIRESTORE-INLINE ${blockId}`,
                        typeof inlineSnapshot === 'string' ? inlineSnapshot : JSON.stringify(inlineSnapshot)
                    );
                }
            }

            if (found === 0) {
                console.warn('[IDE-SAVE] No code snapshots found in this submission.');
            } else {
                console.log(`%c[done] Inspected ${found} code block(s).`, 'color:#22c55e;font-weight:bold');
            }
        };

        (window as any).__IDE_PRINT_FILE = async (filePath: string, blockIdFilter?: string) => {
            const resolved = await resolveBlocks(blockIdFilter);
            if (!resolved) return;
            const { blocks } = resolved;

            const cleanPath = filePath.startsWith('/') ? filePath : `/${filePath}`;
            let printed = 0;

            for (const [blockId, entry] of blocks as any[]) {
                const storagePath = entry?.storagePath || entry?.codeData?.storagePath;
                const inlineSnapshot = entry?.snapshot || entry?.codeData?.snapshot;
                if (!storagePath && !inlineSnapshot) continue;

                try {
                    let files: Record<string, string>;
                    if (storagePath) {
                        const buffer = await getBytes(fbStorageRef(getStorage(), storagePath));
                        files = JSON.parse(new TextDecoder().decode(buffer));
                    } else {
                        files = typeof inlineSnapshot === 'string' ? JSON.parse(inlineSnapshot) : inlineSnapshot;
                    }

                    if (files[cleanPath] !== undefined) {
                        printed++;
                        const content = files[cleanPath];
                        console.log(`%c=== ${blockId} :: ${cleanPath} (${content.length.toLocaleString()} bytes) ===`, 'color:#38bdf8;font-weight:bold;font-size:13px;padding:4px 0');
                        console.log(content);
                    }
                } catch (e: any) {
                    console.error(`Failed to inspect ${blockId}:`, e?.message);
                }
            }

            if (printed === 0) {
                console.warn(`[IDE-SAVE] File "${cleanPath}" not found in any code snapshot.`);
            }
        };

        (window as any).__IDE_PRINT_MEMORY = () => {
            const all = answersRef.current;
            console.log('%c=== IN-MEMORY answers (React state) ===', 'color:#f59e0b;font-weight:bold;font-size:13px');
            Object.entries(all).forEach(([blockId, v]: any) => {
                if (v?.snapshot) {
                    printSnapshotContents(`MEMORY ${blockId}`, typeof v.snapshot === 'string' ? v.snapshot : JSON.stringify(v.snapshot));
                } else if (v?.codeData?.snapshot) {
                    printSnapshotContents(`MEMORY ${blockId}.codeData`, typeof v.codeData.snapshot === 'string' ? v.codeData.snapshot : JSON.stringify(v.codeData.snapshot));
                } else if (v?.codeData?.storagePath) {
                    console.log(`%cMEMORY ${blockId}.codeData — points to storage (${v.codeData.storagePath}), run __IDE_DUMP_STORAGE('${blockId}') to inspect`, 'color:#94a3b8');
                }
            });
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [submission?.id]);

    const hasWorkplace = assessment?.blocks?.some((b: any) => b.type === 'qcto_workplace');
    const hasLogbook = assessment?.blocks?.some((b: any) => b.type === 'logbook');
    const hasKnowledgeBlocks = assessment?.blocks?.some((b: any) => ['mcq', 'text', 'task'].includes(b.type));
    const isWorkplaceModule = (hasWorkplace || hasLogbook) && !hasKnowledgeBlocks;
    const isRemediation = (submission?.attemptNumber || 1) > 1;

    // ALIGNED SECAM FRAMEWORK DETECTION (`secamOverride` + cohort/programme/assessment)
    const matchedCohort = useMemo(
        () => (cohorts || []).find((c: any) => c.id === (submission?.cohortId || learnerEnrollment?.cohortId)),
        [cohorts, submission?.cohortId, learnerEnrollment?.cohortId]
    );
    const matchedProg = useMemo(
        () => (programmes || []).find((p: any) => p.id === (assessment?.programmeId || matchedCohort?.programmeId)),
        [programmes, assessment?.programmeId, matchedCohort?.programmeId]
    );

    const autoDetectedSECAM = Boolean(
        submission?.isBootcamp ||
        submission?.framework === 'secam' ||
        assessment?.isBootcamp ||
        assessment?.framework === 'secam' ||
        learnerProfile?.isBootcamp ||
        matchedCohort?.isBootcamp ||
        matchedCohort?.framework === 'secam' ||
        matchedProg?.isBootcamp ||
        matchedProg?.framework === 'secam' ||
        /codetribe|bootcamp|secam/i.test(
            `${matchedCohort?.name || ''} ${matchedProg?.name || ''} ${assessment?.moduleInfo?.moduleName || ''}`
        )
    );

    const isSECAM = typeof submission?.secamOverride === 'boolean'
        ? submission.secamOverride
        : autoDetectedSECAM;

    const hasOverride = submission?.facilitatorOverride === true || submission?.hasOverride === true || submission?.overrideUnlock === true;

    const needsRemediationGate = isRemediation && submission?.latestCoachingLog && !submission?.latestCoachingLog?.acknowledged && !isAppealUpheld && !hasOverride;
    const isNotStarted = currentStatus === 'not_started';
    const showGate = isNotStarted || needsRemediationGate;

    const isGloballyLocked = isSubmitted || isAwaitingSignoff || isMissed || isViolation;
    const isPracticalModule = assessment?.moduleType === 'practical' || assessment?.moduleType === 'workplace';

    const isInvigilationEnabled = assessment?.requiresInvigilation !== undefined
        ? assessment.requiresInvigilation
        : !isPracticalModule;

    const willBeProctored = isInvigilationEnabled && !isGloballyLocked;

    const pendingTopics = useMemo(() => {
        if (!submission || !moduleLogs) return [];

        const possibleIds = [
            learnerProfile?.id,
            submission.learnerId,
            submission.authUid,
            user?.uid
        ].filter(Boolean);

        return moduleLogs.filter(log => {
            const isAcknowledged = possibleIds.some(id => log.acknowledgedBy?.includes(id));
            return !isAcknowledged;
        });
    }, [moduleLogs, submission, learnerProfile, user]);

    const isFullyCompliant = pendingTopics.length === 0;

    const isBlockVerified = (blockId: string) => {
        const facGrade = submission?.grading?.facilitatorBreakdown?.[blockId];
        return facGrade?.isCorrect === true || facGrade?.obsDeclaration === true;
    };

    const getSecureNow = useCallback(() => Date.now() + timeOffset, [timeOffset]);

    const getAssessmentEndMs = useCallback(() => {
        if (!assessment) return null;
        const baseLimit = assessment.moduleInfo?.timeLimit || assessment.timeLimit || 0;
        if (baseLimit <= 0) return null;

        const extraTime = submission?.extraTimeGranted || 0;
        const totalDurationMs = (baseLimit + extraTime) * 60 * 1000;

        const isReattemptOrOverride = (submission?.attemptNumber || 1) > 1 || submission?.overrideUnlock === true || submission?.hasOverride === true;

        if (assessment.isScheduled && assessment.scheduledDate && !isReattemptOrOverride) {
            const scheduledEndMs = moment(assessment.scheduledDate).valueOf() + totalDurationMs;

            if (submission?.startedAt) {
                const startMs = new Date(submission.startedAt).getTime();
                if (startMs > scheduledEndMs) {
                    return startMs + totalDurationMs;
                }
            }

            return scheduledEndMs;
        }

        if (submission?.startedAt) {
            const startMs = new Date(submission.startedAt).getTime();
            return startMs + totalDurationMs;
        }

        return null;
    }, [assessment, submission]);

    useEffect(() => {
        const checkSurveyStatus = async () => {
            const activeSurveyId = assessment?.surveyId || submission?.surveyId;

            if (!activeSurveyId || !submission?.id) {
                setIsSurveyCompleted(null);
                return;
            }

            const currentUid = auth.currentUser?.uid || user?.uid;
            if (!currentUid) {
                setIsSurveyCompleted(false);
                return;
            }

            try {
                const qSpecific = query(
                    collection(db, 'survey_responses'),
                    where('surveyId', '==', activeSurveyId),
                    where('learnerId', '==', currentUid),
                    where('assessmentId', '==', assessmentId)
                );
                const snapSpecific = await getDocs(qSpecific);

                if (!snapSpecific.empty) {
                    setIsSurveyCompleted(true);
                } else {
                    const qSub = query(
                        collection(db, 'survey_responses'),
                        where('surveyId', '==', activeSurveyId),
                        where('learnerId', '==', currentUid),
                        where('submissionId', '==', submission.id)
                    );
                    const snapSub = await getDocs(qSub);
                    setIsSurveyCompleted(!snapSub.empty);
                }
            } catch (err: any) {
                console.warn("Survey status check bypassed for legacy compatibility:", err.message);
                setIsSurveyCompleted(false);
            }
        };

        if (assessment && submission) {
            checkSurveyStatus();
        }
    }, [assessment?.surveyId, submission?.surveyId, submission?.id, assessmentId, user?.uid]);

    useEffect(() => {
        const fetchOffset = async () => {
            try {
                const reqStart = Date.now();
                const getServerTime = httpsCallable(getFunctions(undefined, 'us-central1'), 'getServerTime');
                const res = await getServerTime();
                const serverMs = Number((res.data as { serverTimeMs?: number })?.serverTimeMs);

                if (!Number.isFinite(serverMs)) {
                    setTimeOffset(0);
                    return;
                }

                const roundTripHalf = Math.round((Date.now() - reqStart) / 2);
                const calculatedOffset = (serverMs + roundTripHalf) - Date.now();
                setTimeOffset(calculatedOffset);
            } catch {
                setTimeOffset(0);
            }
        };

        fetchOffset();
    }, []);


    // useEffect(() => {
    //     const fetchOffset = async () => {
    //         try {
    //             const res = await fetch(`https://timeapi.io/api/Time/current/zone?timeZone=UTC&nocache=${Date.now()}`, {
    //                 cache: 'no-store',
    //                 headers: {
    //                     'Cache-Control': 'no-cache, no-store, must-revalidate',
    //                     'Pragma': 'no-cache'
    //                 }
    //             });

    //             if (!res.ok) throw new Error(`HTTP error! status: ${res.status}`);
    //             const data = await res.json();

    //             const secureUTCTime = new Date(data.dateTime + 'Z').getTime();
    //             const localTime = Date.now();
    //             const calculatedOffset = secureUTCTime - localTime;

    //             if (Math.abs(calculatedOffset) > 5 * 60 * 1000) {
    //                 setTimeOffset(0);
    //             } else {
    //                 setTimeOffset(calculatedOffset);
    //             }
    //         } catch {
    //             setTimeOffset(0);
    //         }
    //     };

    //     fetchOffset();
    // }, []);

    useEffect(() => {
        if (employers.length === 0 && fetchEmployers) fetchEmployers();
        if (staff.length === 0 && fetchStaff) fetchStaff();
        if (cohorts.length === 0 && fetchCohorts) fetchCohorts();
        if (programmes.length === 0 && fetchProgrammes) fetchProgrammes();
        if (!settings && fetchSettings) fetchSettings();

        const load = async () => {
            const currentUid = auth.currentUser?.uid || user?.uid;
            if (!currentUid || !assessmentId) return;

            if (user?.role && user.role !== 'learner') {
                setIsAdminIntercept(true);
                setLoading(false);
                return;
            }

            try {
                const assSnap = await getDoc(doc(db, 'assessments', assessmentId));
                if (!assSnap.exists()) {
                    toast.error('Assessment template not found.');
                    setLoading(false);
                    return;
                }
                const assData = assSnap.data();
                setAssessment(assData);

                let userProfile: any = {};
                const userDocSnap = await getDoc(doc(db, 'users', currentUid));
                if (userDocSnap.exists()) {
                    userProfile = { id: userDocSnap.id, ...userDocSnap.data() };
                }
                setLearnerProfile(userProfile);

                let targetLearnerId = currentUid;
                let learnerCohortId: string | null = null;
                let validEnrollmentId: string | null = null;

                if (user?.role === 'learner') {
                    try {
                        const enrolQ = query(
                            collection(db, 'enrollments'),
                            where('authUid', '==', currentUid),
                            where('status', '==', 'active')
                        );
                        const enrolSnap = await getDocs(enrolQ);
                        if (!enrolSnap.empty) {
                            const enrolData = enrolSnap.docs[0].data();
                            validEnrollmentId = enrolSnap.docs[0].id;
                            targetLearnerId = enrolData.learnerId || enrolData.id || currentUid;
                            learnerCohortId = enrolData.cohortId;
                        }
                    } catch (e) {
                        console.warn("Enrollment lookup failed:", e);
                    }
                }

                let activeSub: any = null;
                try {
                    const subQuery1 = query(
                        collection(db, 'learner_submissions'),
                        where('assessmentId', '==', assessmentId),
                        where('authUid', '==', currentUid)
                    );
                    const subSnap1 = await getDocs(subQuery1);
                    if (!subSnap1.empty) {
                        activeSub = subSnap1.docs
                            .map(d => ({ id: d.id, ...d.data() }))
                            .sort((a: any, b: any) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime())[0];
                    } else {
                        const subQueryLegacy = query(
                            collection(db, 'learner_submissions'),
                            where('assessmentId', '==', assessmentId),
                            where('learnerId', '==', targetLearnerId)
                        );
                        const subSnapLegacy = await getDocs(subQueryLegacy);
                        if (!subSnapLegacy.empty) {
                            activeSub = subSnapLegacy.docs
                                .map(d => ({ id: d.id, ...d.data() }))
                                .sort((a: any, b: any) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime())[0];
                        }
                    }
                } catch (qErr) {
                    console.warn("Primary submission query failed:", qErr);
                }

                if (!activeSub && user?.role === 'learner') {
                    const fallbackCohortId = learnerCohortId || assData.cohortId || (assData.cohortIds && assData.cohortIds[0]) || 'unassigned';
                    const isLive = ['active', 'scheduled', 'upcoming', 'published'].includes(assData.status);
                    if (isLive) {
                        const sid = `${fallbackCohortId}_${targetLearnerId}_${assessmentId}`;
                        const newSub = {
                            learnerId: targetLearnerId,
                            enrollmentId: validEnrollmentId || "",
                            authUid: currentUid,
                            qualificationName: userProfile.qualification?.name || "",
                            assessmentId: assessmentId,
                            cohortId: fallbackCohortId,
                            title: assData.title,
                            type: assData.type || 'formative',
                            moduleType: assData.moduleType || 'knowledge',
                            status: assData.status === 'upcoming' ? 'upcoming' : 'not_started',
                            assignedAt: new Date().toISOString(),
                            marks: 0,
                            totalMarks: assData.totalMarks || 0,
                            moduleNumber: assData.moduleInfo?.moduleNumber || "",
                            timeLimit: assData.moduleInfo?.timeLimit || assData.timeLimit || 0,
                            isScheduled: assData.isScheduled || assData.status === 'scheduled' || false,
                            scheduledDate: assData.scheduledDate || null,
                            createdAt: new Date().toISOString(),
                            createdBy: "System_Player_AutoHydration"
                        };
                        await setDoc(doc(db, "learner_submissions", sid), newSub);
                        activeSub = { id: sid, ...newSub };
                    }
                }

                if (activeSub) {
                    setSubmission(activeSub);
                    setAnswers(activeSub.answers || {});
                    answersRef.current = activeSub.answers || {};

                    if (activeSub.enrollmentId) {
                        const e = await getDoc(doc(db, 'enrollments', activeSub.enrollmentId));
                        if (e.exists()) setLearnerEnrollment(e.data());
                    }
                    if (activeSub.grading?.gradedBy) {
                        const s = await getDoc(doc(db, 'users', activeSub.grading.gradedBy));
                        if (s.exists()) setAssessorProfile(s.data());
                    }
                    if (activeSub.moderation?.moderatedBy) {
                        const s = await getDoc(doc(db, 'users', activeSub.moderation.moderatedBy));
                        if (s.exists()) setModeratorProfile(s.data());
                    }
                    const facId = activeSub.latestCoachingLog?.facilitatorId || activeSub.grading?.facilitatorId;
                    if (facId) {
                        const s = await getDoc(doc(db, 'users', facId));
                        if (s.exists()) setFacilitatorProfile(s.data());
                    }
                } else {
                    toast.error('Assessment unavailable. It may not be published yet.');
                }
            } catch (err) {
                console.error("Fatal error loading assessment data:", err);
                toast.error('Failed to load assessment data.');
            } finally {
                setLoading(false);
            }
        };

        load();
    }, [assessmentId, user?.uid]);

    useEffect(() => {
        const currentUid = auth.currentUser?.uid || user?.uid;
        if (!currentUid || !assessmentId) return;

        const q = query(
            collection(db, 'learner_submissions'),
            where('assessmentId', '==', assessmentId),
            where('authUid', '==', currentUid)
        );

        const unsub = onSnapshot(q, (snap) => {
            if (!snap.empty) {
                const activeSub: any = snap.docs
                    .map(d => ({ id: d.id, ...d.data() }))
                    .sort((a: any, b: any) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime())[0];

                setSubmission((prev: any) => {
                    if (!prev || JSON.stringify(prev) !== JSON.stringify(activeSub)) {
                        return activeSub;
                    }
                    return prev;
                });
            }
        }, (err) => {
            console.warn("Real-time submission listener handled error:", err.message);
        });

        return () => unsub();
    }, [user?.uid, assessmentId]);

    useEffect(() => {
        const currentUid = auth.currentUser?.uid || user?.uid;
        if (!submission || !currentUid || !submission.cohortId || !submission.moduleNumber) return;

        const _isSummative = submission.type?.toLowerCase().includes('summative');
        if (_isSummative) {
            const logsQ = query(
                collection(db, 'curriculum_logs'),
                where('cohortId', '==', submission.cohortId),
                where('moduleCode', '==', submission.moduleNumber)
            );

            const unsubLogs = onSnapshot(logsQ, (snap) => {
                setModuleLogs(snap.docs.map(d => ({ id: d.id, ...d.data() })));
            }, (err) => {
                console.warn("Curriculum logs snapshot handled error:", err.message);
            });

            // Include 'HC' alongside 'C' so SECAM learners who achieve Highly Competent unlock summatives
            const formQ = query(
                collection(db, 'learner_submissions'),
                where('authUid', '==', currentUid),
                where('moduleNumber', '==', submission.moduleNumber),
                where('competency', 'in', ['C', 'HC']),
                where('status', 'in', ['graded', 'moderated', 'appealed'])
            );

            const unsubForm = onSnapshot(formQ, (snap) => {
                setPassedFormative(!snap.empty);
            }, (err) => {
                console.warn("Formative status check handled error:", err.message);
            });

            return () => { unsubLogs(); unsubForm(); };
        }
    }, [submission?.id, user?.uid, submission?.type, submission?.cohortId, submission?.moduleNumber]);

    useEffect(() => {
        if (assessment?.scheduledDate && !isSubmitted && !isAdminIntercept && !submission?.overrideUnlock && !isMissed && !isViolation) {
            const interval = setInterval(() => {
                const startTime = moment(assessment.scheduledDate).valueOf();
                const now = getSecureNow();
                const difference = startTime - now;
                if (difference <= 0) {
                    setTimeToStart(0);
                    clearInterval(interval);
                } else {
                    setTimeToStart(difference);
                }
            }, 1000);
            return () => clearInterval(interval);
        }
    }, [assessment?.scheduledDate, isSubmitted, isAdminIntercept, submission?.overrideUnlock, isMissed, isViolation, getSecureNow]);

    const isReattemptOrOverride = (submission?.attemptNumber || 1) > 1 || submission?.overrideUnlock === true || submission?.hasOverride === true;
    const isScheduledLocked = assessment?.scheduledDate && moment(assessment.scheduledDate).valueOf() > getSecureNow() && !isSubmitted && !isAdminIntercept && !isReattemptOrOverride && !isMissed && !isViolation;

    useEffect(() => {
        const reattemptOrOverride = (submission?.attemptNumber || 1) > 1 || submission?.overrideUnlock === true || submission?.hasOverride === true;

        if (isNotStarted && assessment?.isScheduled && assessment?.scheduledDate && !reattemptOrOverride && !isViolation) {
            const initialEndMs = getAssessmentEndMs();
            if (initialEndMs && playerMountTimeRef.current > initialEndMs) {
                return;
            }

            const interval = setInterval(() => {
                const endMs = getAssessmentEndMs();
                if (endMs && getSecureNow() >= endMs) {
                    updateDoc(doc(db, 'learner_submissions', submission.id), {
                        status: 'missed',
                        systemNote: `Auto-swept by frontend player: Learner failed to start within the allotted timeframe.`
                    }).catch(() => { });
                    setSubmission((prev: any) => ({ ...prev, status: 'missed' }));
                    clearInterval(interval);
                }
            }, 10000);
            return () => clearInterval(interval);
        }
    }, [isNotStarted, assessment, submission, isViolation, getAssessmentEndMs, getSecureNow]);

    useEffect(() => {
        if (!assessment || !submission || isPracticalModule || isGloballyLocked || showGate || isMissed || isViolation || currentStatus !== 'in_progress') return;

        const updateTimer = () => {
            const now = getSecureNow();
            const endMs = getAssessmentEndMs();
            if (endMs) {
                const calculatedLeft = Math.max(0, Math.floor((endMs - now) / 1000));
                setTimeLeft(calculatedLeft);

                if (calculatedLeft <= 0) {
                    toast.error("Time is up! Auto-submitting.");
                    setAnswers(latestAnswers => {
                        if (submission?.id) {
                            forceAutoSubmit(submission.id, latestAnswers);
                        }
                        return latestAnswers;
                    });
                }
            }
        };

        updateTimer();
        const id = setInterval(updateTimer, 1000);
        return () => clearInterval(id);
    }, [isGloballyLocked, showGate, isPracticalModule, isMissed, isViolation, currentStatus, assessment, submission, getAssessmentEndMs, getSecureNow]);

    useEffect(() => {
        const fetchApprovedLogs = async () => {
            const currentUid = auth.currentUser?.uid || user?.uid;
            if (!currentUid || assessment?.moduleType !== 'workplace' || !assessment?.id) {
                setLogsLoading(false);
                return;
            }
            try {
                setLogsLoading(true);
                const logsRef = collection(db, 'workplace_logs');
                const q = query(
                    logsRef,
                    where('learnerId', '==', currentUid),
                    where('moduleId', '==', assessment.id),
                    where('status', '==', 'Approved')
                );
                const snapshot = await getDocs(q);
                const fetchedLogs = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
                setApprovedLogs(fetchedLogs);
            } catch (error: any) {
                console.warn('Error fetching approved workplace logs:', error.message);
            } finally {
                setLogsLoading(false);
            }
        };
        fetchApprovedLogs();
    }, [user?.uid, assessment?.id, assessment?.moduleType]);

    const getBlockGrading = (blockId: string) => {
        const g = submission?.grading || {};
        const m = submission?.moderation || {};
        const mLayer = m.breakdown?.[blockId] || {};
        const aLayer = g.assessorBreakdown?.[blockId] || {};
        const fLayer = g.facilitatorBreakdown?.[blockId] || {};
        const legacyLayer = g.breakdown?.[blockId] || {};

        let activeLayer = fLayer || legacyLayer || {};
        const hasAssessorMarks = !!g.assessorBreakdown?.[blockId];

        if (isAssDone || hasAssessorMarks) {
            activeLayer = aLayer;
        }
        if (isModDone || m.breakdown?.[blockId]) {
            activeLayer = mLayer;
        }

        return {
            score: activeLayer?.score !== undefined ? activeLayer.score : legacyLayer?.score,
            isCorrect: activeLayer?.isCorrect !== undefined ? activeLayer.isCorrect : legacyLayer?.isCorrect,
            facIsCorrect: isSummative ? undefined : (fLayer?.isCorrect !== undefined ? fLayer.isCorrect : legacyLayer?.isCorrect),
            assIsCorrect: aLayer?.isCorrect,
            modIsCorrect: mLayer?.isCorrect,
            feedback: activeLayer?.feedback || legacyLayer?.feedback || '',
            facFeedback: isSummative ? '' : (fLayer?.feedback || legacyLayer?.feedback || ''),
            assFeedback: aLayer?.feedback || '',
            modFeedback: mLayer?.feedback || '',
            criteriaResults: activeLayer?.criteriaResults || fLayer?.criteriaResults || legacyLayer?.criteriaResults || [],
        };
    };

    const activeSecamEval = useMemo(() => {
        if (!isSECAM || !submission) return null;
        if (isModDone && submission.moderation?.secamEvaluation) return submission.moderation.secamEvaluation;
        if (isAssDone && submission.grading?.assessorSecamEvaluation) return submission.grading.assessorSecamEvaluation;
        if (isFacDone && !isSummative && submission.grading?.facilitatorSecamEvaluation) return submission.grading.facilitatorSecamEvaluation;
        return null;
    }, [isSECAM, submission, isModDone, isAssDone, isFacDone, isSummative]);

    let grandTotalAwarded = 0;
    let grandTotalMax = 0;
    const sectionTotals: Record<string, { total: number; awarded: number }> = {};
    let currentSectionId = '';

    if (assessment?.blocks) {
        assessment.blocks.forEach((block: any) => {
            if (block.type === 'section') {
                currentSectionId = block.id;
                sectionTotals[currentSectionId] = { total: 0, awarded: 0 };
            } else if (['mcq', 'text', 'task', 'checklist', 'logbook', 'qcto_workplace', 'code_sandbox', 'mathpad', 'graph'].includes(block.type)) {
                const { score } = getBlockGrading(block.id);
                const maxMarks = Number(block.marks) || 0;
                const awarded = Number(score) || 0;
                grandTotalMax += maxMarks;

                if (score !== undefined && score !== null) {
                    grandTotalAwarded += awarded;
                }

                if (currentSectionId) {
                    sectionTotals[currentSectionId].total += maxMarks;
                    if (score !== undefined && score !== null) {
                        sectionTotals[currentSectionId].awarded += awarded;
                    }
                }
            }
        });
    }

    if (isSECAM && activeSecamEval && activeSecamEval.activeWeightTotal > 0) {
        grandTotalMax = assessment?.totalMarks || grandTotalMax || 100;
        grandTotalAwarded = Math.round((Number(activeSecamEval.normalizedPercentage || 0) / 100) * grandTotalMax);
    }

    const grandTotalPct = isSECAM && activeSecamEval && activeSecamEval.activeWeightTotal > 0
        ? Math.round(Number(activeSecamEval.normalizedPercentage || 0))
        : (grandTotalMax > 0 ? Math.round((grandTotalAwarded / grandTotalMax) * 100) : 0);

    const savedFacRole = submission?.grading?.facilitatorRole || null;
    const effectivePassPercentage = isSECAM
        ? Number(settings?.secamConfig?.competencyPassThreshold ?? 80)
        : (assessment?.passPercentage || 80);

    const getCompetencyStatus = () => {
        if (!isAssDone) return null;
        if (isRemediation && !isGloballyLocked) return null;

        const passDecimal = effectivePassPercentage / 100;
        const rawComp = String(submission?.competency || submission?.overallCompetency || submission?.outcome || '').toUpperCase();

        let isCompetent = ['C', 'COMPETENT', 'HC', '3', '4'].includes(rawComp);

        if (!isWorkplaceModule && !isCompetent && !rawComp && grandTotalAwarded !== undefined && (assessment?.totalMarks || grandTotalMax)) {
            isCompetent = grandTotalAwarded >= (assessment?.totalMarks || grandTotalMax) * passDecimal;
        }

        let label = isCompetent ? 'Competent (C)' : 'Not Yet Competent (NYC)';
        if (rawComp === 'HC' || rawComp === '4') label = 'Highly Competent (HC)';
        else if (rawComp === 'DEV' || rawComp === '2') label = 'Developing (DEV)';

        return {
            label,
            color: isCompetent ? (isModDone ? 'var(--mlab-green)' : '#0284c7') : 'var(--mlab-red)',
            subtext: isModDone
                ? 'Final Results Verified & Endorsed.'
                : isCompetent
                    ? 'Result pending internal moderation sign-off.'
                    : 'Remediation coaching may be required.',
            score: isWorkplaceModule ? undefined : grandTotalAwarded,
            percentage: grandTotalPct,
            isCompetent,
        };
    };

    const outcome = getCompetencyStatus();

    const handleStartAssessment = async () => {
        if (!startDeclarationChecked || (needsRemediationGate && !coachingAckChecked) || isViolation) return;
        setIsStarting(true);
        setSaving(true);

        let t = new Date(getSecureNow()).toISOString();

        try {
            const functions = getFunctions();
            const startFn = httpsCallable(functions, 'startAssessment');

            try {
                const res = await startFn({
                    submissionId: submission.id,
                    assessmentId: assessmentId,
                    learnerId: learnerProfile?.id || user?.uid || submission?.authUid || submission?.learnerId,
                    cohortId: submission.cohortId
                });
                const data = res.data as any;
                if (data?.startedAt) t = data.startedAt;
            } catch (cfErr: any) {
                if (cfErr?.code === 'functions/failed-precondition' || cfErr?.code === 'functions/permission-denied') {
                    throw cfErr;
                }
                console.warn("Cloud function fallback triggered:", cfErr.message);
            }

            let isLateSubmission = false;
            if (assessment.isScheduled && assessment.scheduledDate) {
                const baseLimit = assessment.moduleInfo?.timeLimit || assessment.timeLimit || 0;
                const scheduledEndMs = moment(assessment.scheduledDate).valueOf() + (baseLimit * 60 * 1000);

                if (new Date(t).getTime() > scheduledEndMs) {
                    isLateSubmission = true;
                }
            }

            let payload: any = {
                status: 'in_progress',
                startedAt: t
            };

            if (isLateSubmission) {
                payload.isLateSubmission = true;
                payload.lateStartDetails = {
                    acknowledgedLateStartAt: t,
                    reason: submission?.systemNote || submission?.overrideReason || 'System Override: Late Access Granted'
                };
            }

            if (needsRemediationGate) {
                payload['latestCoachingLog.acknowledged'] = true;
                payload['latestCoachingLog.acknowledgedAt'] = t;
                payload['latestCoachingLog.learnerSignatureUrl'] = learnerProfile?.signatureUrl || null;
            }

            await updateDoc(doc(db, 'learner_submissions', submission.id), payload);

            setSubmission((p: any) => ({
                ...p,
                status: 'in_progress',
                startedAt: t,
                isLateSubmission: payload.isLateSubmission || p.isLateSubmission,
                lateStartDetails: payload.lateStartDetails || p.lateStartDetails,
                latestCoachingLog: p.latestCoachingLog && needsRemediationGate
                    ? { ...p.latestCoachingLog, acknowledged: true, acknowledgedAt: t, learnerSignatureUrl: learnerProfile?.signatureUrl }
                    : p.latestCoachingLog
            }));

            try {
                const analytics = getAnalytics();
                logEvent(analytics, 'start_assessment', {
                    assessment_id: assessmentId,
                    assessment_title: assessment?.title || '',
                    cohort_id: submission?.cohortId || '',
                    learner_id: user?.uid || '',
                    attempt_number: submission?.attemptNumber || 1,
                    is_late_submission: isLateSubmission
                });
            } catch { /* Analytics blocked */ }

            const timeLim = assessment.moduleInfo?.timeLimit || assessment.timeLimit || 0;
            if (!isPracticalModule && timeLim > 0) {
                const extraTime = submission?.extraTimeGranted || 0;
                const totalDurationSecs = (timeLim + extraTime) * 60;
                let calculatedLeft = totalDurationSecs;

                const reattemptOrOverride = (submission?.attemptNumber || 1) > 1 || submission?.overrideUnlock === true || submission?.hasOverride === true;

                if (assessment.isScheduled && assessment.scheduledDate && !reattemptOrOverride) {
                    const scheduledEndMs = moment(assessment.scheduledDate).valueOf() + (totalDurationSecs * 1000);
                    const actualStartMs = new Date(t).getTime();

                    if (actualStartMs < scheduledEndMs) {
                        calculatedLeft = Math.max(0, Math.floor((scheduledEndMs - getSecureNow()) / 1000));
                    }
                }

                setTimeLeft(calculatedLeft);
            }
        } catch (err: any) {
            toast.error(err.message || 'Failed to start assessment. Please check compliance.');
        } finally {
            setSaving(false);
            setIsStarting(false);
        }
    };

    const triggerAutoSave = (_newAnswers: any) => {
        if (currentStatus !== 'in_progress') return;
        if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current);
        setSaving(true);
        saveTimeoutRef.current = setTimeout(async () => {
            if (!submission?.id) return;
            try {
                const latestAnswers = answersRef.current;
                await updateDoc(doc(db, 'learner_submissions', submission.id), {
                    answers: latestAnswers,
                    lastSavedAt: new Date(getSecureNow()).toISOString(),
                });
            } catch {
                toast.error('Auto-save failed.');
            } finally {
                setSaving(false);
            }
        }, 1200);
    };

    type CodeSaveTarget = { nestedKey?: string; wrapInCodeData?: boolean };

    const saveCodeSnapshot = useCallback(async (
        blockId: string,
        snapshot: any,
        dependencies?: Record<string, string>,
        _immediate?: boolean,
        target?: CodeSaveTarget,
    ) => {
        printSnapshotContents(
            `SAVING ${blockId}${target?.nestedKey ? `.${target.nestedKey}` : ''}${target?.wrapInCodeData ? '.codeData' : ''}`,
            typeof snapshot === 'string' ? snapshot : JSON.stringify(snapshot),
        );

        if (!submission?.id) {
            throw new Error('Save skipped: no submission id');
        }
        if (currentStatus !== 'in_progress') {
            throw new Error(`Save skipped: status=${currentStatus}`);
        }

        const mapKey = target?.nestedKey ? `${blockId}_${target.nestedKey}` : blockId;
        setCodeSnapshots(prev => ({ ...prev, [mapKey]: snapshot }));

        setSaving(true);
        try {
            const now = new Date().toISOString();
            const snapStr = typeof snapshot === 'string' ? snapshot : JSON.stringify(snapshot || {});
            let payload: any;

            if (snapStr.length > SNAPSHOT_INLINE_LIMIT) {
                const path = `code_snapshots/${submission.id}/${mapKey}.json`;
                await uploadString(fbStorageRef(getStorage(), path), snapStr);
                payload = { storagePath: path, dependencies: dependencies || {}, lastSavedAt: now };
            } else {
                payload = { snapshot: snapStr, dependencies: dependencies || {}, lastSavedAt: now };
            }

            const prev = answersRef.current[blockId];
            const base = prev && typeof prev === 'object' && !Array.isArray(prev) ? prev : {};

            let finalBlockAns: any;
            if (target?.nestedKey) {
                const nk = target.nestedKey;
                const prevNested = base[nk] && typeof base[nk] === 'object' ? base[nk] : {};
                finalBlockAns = { ...base, [nk]: { ...prevNested, codeData: payload } };
            } else if (target?.wrapInCodeData) {
                finalBlockAns = { ...base, codeData: payload };
            } else {
                const { snapshot: _s, storagePath: _p, codeData: _c, ...rest } = base as any;
                finalBlockAns = { ...rest, ...payload };
            }

            const updatedAnswers = { ...answersRef.current, [blockId]: finalBlockAns };
            answersRef.current = updatedAnswers;
            setAnswers(updatedAnswers);

            await updateDoc(doc(db, 'learner_submissions', submission.id), {
                [`answers.${blockId}`]: finalBlockAns,
                lastSavedAt: now,
            });
        } catch (err: any) {
            console.error(`Failed to save code for block [${blockId}]:`, err);
            toast.error('Failed to save your code changes.');
            throw err;
        } finally {
            setSaving(false);
        }
    }, [submission?.id, currentStatus, toast]);

    const handleAnswerChange = (blockId: string, value: any) => {
        if (isGloballyLocked || isBlockVerified(blockId) || currentStatus !== 'in_progress') return;
        setAnswers(p => { const n = { ...p, [blockId]: value }; answersRef.current = n; triggerAutoSave(n); return n; });
    };

    const handleTaskAnswerChange = (blockId: string, field: string, value: any) => {
        if (isGloballyLocked || isBlockVerified(blockId) || currentStatus !== 'in_progress') return;
        setAnswers(p => {
            const existing = typeof p[blockId] === 'string' ? { text: p[blockId] } : (p[blockId] || {});
            const n = { ...p, [blockId]: { ...existing, [field]: value } };
            answersRef.current = n;
            triggerAutoSave(n);
            return n;
        });
    };

    const handleNestedAnswerChange = (blockId: string, nestedKey: string, field: string, value: any) => {
        if (isGloballyLocked || isBlockVerified(blockId) || currentStatus !== 'in_progress') return;
        setAnswers(p => {
            const blockAns = typeof p[blockId] === 'object' ? (p[blockId] || {}) : {};
            const raw = blockAns[nestedKey];
            const itemAns = typeof raw === 'string' ? { text: raw } : (raw || {});
            const n = { ...p, [blockId]: { ...blockAns, [nestedKey]: { ...itemAns, [field]: value } } };
            answersRef.current = n;
            triggerAutoSave(n);
            return n;
        });
    };

    const handleFileUpload = (file: File, blockId: string, nestedKey?: string) => {
        if (!file || isGloballyLocked || isBlockVerified(blockId) || currentStatus !== 'in_progress') return;
        const pKey = nestedKey ? `${blockId}_${nestedKey}` : blockId;
        setUploadProgress(p => ({ ...p, [pKey]: 0 }));
        setSaving(true);
        toast.info(`Uploading ${file.name}…`);
        try {
            const storage = getStorage();
            const ref = fbStorageRef(storage, `evidence/${submission.id}/${blockId}_${Date.now()}_${file.name}`);
            const task = uploadBytesResumable(ref, file);
            task.on('state_changed',
                snap => setUploadProgress(p => ({ ...p, [pKey]: Math.round((snap.bytesTransferred / snap.totalBytes) * 100) })),
                err => {
                    console.error("Firebase Storage Upload Error:", err);
                    toast.error(`Upload failed: ${err.message}. Please try again.`);
                    if (nestedKey) handleNestedAnswerChange(blockId, nestedKey, 'uploadUrl', '');
                    else handleTaskAnswerChange(blockId, 'uploadUrl', '');
                    setUploadProgress(p => { const n = { ...p }; delete n[pKey]; return n; });
                    setSaving(false);
                },
                async () => {
                    const url = await getDownloadURL(task.snapshot.ref);
                    if (nestedKey) handleNestedAnswerChange(blockId, nestedKey, 'uploadUrl', url);
                    else handleTaskAnswerChange(blockId, 'uploadUrl', url);
                    toast.success(`Uploaded: ${file.name}`);
                    setUploadProgress(p => { const n = { ...p }; delete n[pKey]; return n; });
                    setSaving(false);
                }
            );
        } catch (err: any) {
            toast.error(`Upload failed: ${err.message}`);
            setUploadProgress(p => { const n = { ...p }; delete n[pKey]; return n; });
            setSaving(false);
        }
    };

    const forceAutoSubmit = async (subId: string, currentAnswers: any) => {
        const st = String(submission?.status || '').toLowerCase();
        if (st !== 'in_progress') return;

        setSaving(true);
        const t = new Date(getSecureNow()).toISOString();
        const activeSurveyId = assessment?.surveyId || submission?.surveyId;

        try {
            await runTransaction(db, async (transaction) => {
                const subRef = doc(db, 'learner_submissions', subId);
                const subSnap = await transaction.get(subRef);
                if (!subSnap.exists()) return;

                const txStatus = String(subSnap.data().status || '').toLowerCase();
                if (['submitted', 'facilitator_reviewed', 'graded', 'moderated', 'appealed', 'missed', 'violation', 'terminated'].includes(txStatus)) {
                    return;
                }

                transaction.update(subRef, {
                    answers: currentAnswers,
                    status: 'submitted',
                    submittedAt: t,
                    autoSubmitted: true,
                    learnerDeclaration: {
                        agreed: true,
                        timestamp: t,
                        learnerName: learnerProfile?.fullName || user?.fullName || 'Unknown',
                        learnerIdNumber: learnerProfile?.idNumber || 'Unknown',
                        signatureUrl: learnerProfile?.signatureUrl || null
                    },
                });
            });

            try {
                const analytics = getAnalytics();
                logEvent(analytics, 'submit_assessment', {
                    assessment_id: assessmentId,
                    assessment_title: assessment?.title || '',
                    cohort_id: submission?.cohortId || '',
                    learner_id: user?.uid || '',
                    attempt_number: submission?.attemptNumber || 1,
                    is_auto_submit: true
                });
            } catch { /* Analytics blocked */ }

            toast.success("Time's up! Auto-submitted.");

            if (activeSurveyId) {
                setShowSurveyModal(true);
            } else {
                safeNavigateBack();
            }
        } catch (e) {
            console.error("Auto-submit transaction failed:", e);
        } finally {
            setSaving(false);
        }
    };

    const validateChecklistEvidence = () => {
        try {
            for (const block of assessment?.blocks || []) {
                if (block.type === 'checklist' && block.requireEvidencePerCriterion !== false) {
                    for (let i = 0; i < (block.criteria?.length || 0); i++) {
                        const raw = answers?.[block.id]?.[`evidence_${i}`];
                        const ev = typeof raw === 'string' ? { text: raw } : (raw || {});
                        const textClean = typeof ev?.text === 'string' ? ev.text.replace(/<[^>]*>?/gm, '').trim() : '';
                        const has = !!(textClean || ev?.url?.trim() || ev?.code?.trim() || ev?.uploadUrl?.trim());

                        if (!has) {
                            return { valid: false, message: `Please provide evidence for task ${i + 1} in "${block.title || 'Checklist'}".` };
                        }
                    }
                }
                if (block.type === 'qcto_workplace') {
                    const bAns = answers?.[block.id] || {};
                    for (const wa of block.workActivities || []) {
                        if (!bAns[`wa_${wa.id}_declaration`]) {
                            return { valid: false, message: `Please sign the declaration for Work Activity ${wa.code}.` };
                        }
                        for (const se of wa.evidenceItems || []) {
                            const ev = bAns[`se_${se.id}`] || {};
                            const textClean = typeof ev?.text === 'string' ? ev.text.replace(/<[^>]*>?/gm, '').trim() : '';
                            const has = !!(textClean || ev?.url?.trim() || ev?.uploadUrl?.trim());
                            if (!has) {
                                return { valid: false, message: `Please provide evidence for ${se.code} in ${wa.code}.` };
                            }
                        }
                    }
                }
            }
            return { valid: true };
        } catch {
            return { valid: true };
        }
    };

    const triggerSubmitConfirm = () => {
        if (isViolation) return;
        if (!declarationChecked) {
            toast.warning('Please check the "Learner Final Declaration" box before submitting.');
            return;
        }

        if (Object.keys(uploadProgress).length > 0) {
            toast.warning("Files are currently uploading. Please wait until uploads complete.");
            return;
        }

        if (assessment?.moduleType === 'workplace' && !isSECAM) {
            const workplaceBlocks = assessment?.blocks?.filter((b: any) => b.type === 'qcto_workplace') || [];
            for (const block of workplaceBlocks) {
                for (const wa of block.workActivities || []) {
                    const hasApprovedLog = (approvedLogs || []).some(log => log.workActivityId === wa.id);
                    if (!hasApprovedLog) {
                        toast.error(`Missing approved log for Work Activity: ${wa.code}. You cannot submit until your mentor approves this task.`);
                        return;
                    }
                }
            }
        }

        if (isAwaitingSignoff || isPracticalModule) {
            const chk = validateChecklistEvidence() as any;
            if (!chk.valid) {
                toast.warning(chk.message);
                return;
            }
        }

        setShowSubmitConfirm(true);
    };

    const executeSubmit = async () => {
        if (isViolation) return;
        setShowSubmitConfirm(false);
        setSaving(true);

        const finalAnswers: Record<string, any> = { ...answersRef.current };
        const activeVMs = (window as any).__ACTIVE_VMS || {};

        for (const vmKey of Object.keys(activeVMs)) {
            try {
                const vm = activeVMs[vmKey];
                const rawSnap = await vm.getFsSnapshot();
                const snapStr = typeof rawSnap === 'string' ? rawSnap : JSON.stringify(rawSnap);
                const nowIso = new Date().toISOString();

                const taskSuffixMatch = vmKey.match(/^(.+)_task$/);
                const targetBlockId = taskSuffixMatch ? taskSuffixMatch[1] : vmKey;
                const isTaskIde = Boolean(taskSuffixMatch);

                let codePayload: any;
                if (snapStr.length > SNAPSHOT_INLINE_LIMIT) {
                    const path = `code_snapshots/${submission.id}/${vmKey}.json`;
                    await uploadString(fbStorageRef(getStorage(), path), snapStr);
                    codePayload = { storagePath: path, lastSavedAt: nowIso };
                } else {
                    codePayload = { snapshot: snapStr, lastSavedAt: nowIso };
                }

                const existingBlock = (finalAnswers[targetBlockId] && typeof finalAnswers[targetBlockId] === 'object')
                    ? finalAnswers[targetBlockId]
                    : {};

                if (isTaskIde) {
                    finalAnswers[targetBlockId] = {
                        ...existingBlock,
                        codeData: { ...(existingBlock.codeData || {}), ...codePayload },
                    };
                } else if (assessment?.blocks?.some((b: any) => b.id === targetBlockId)) {
                    const { snapshot: _s, storagePath: _p, ...preservedRest } = existingBlock;
                    finalAnswers[targetBlockId] = { ...preservedRest, ...codePayload };
                }
            } catch (err) {
                console.error(`Failed to capture snapshot for sandbox ${vmKey}:`, err);
            }
        }

        answersRef.current = finalAnswers;
        setAnswers(finalAnswers);

        const t = new Date(getSecureNow()).toISOString();
        const nextStatus = isAwaitingSignoff ? 'facilitator_reviewed' : 'submitted';
        const activeSurveyId = assessment?.surveyId || submission?.surveyId;

        try {
            await runTransaction(db, async (transaction) => {
                const subRef = doc(db, 'learner_submissions', submission.id);
                const subSnap = await transaction.get(subRef);
                if (!subSnap.exists()) throw new Error("Submission not found");

                const txStatus = String(subSnap.data().status || '').toLowerCase();
                if (['violation', 'terminated', 'missed'].includes(txStatus)) {
                    throw new Error("Assessment is locked due to a security violation.");
                }

                transaction.update(subRef, {
                    answers: finalAnswers,
                    status: nextStatus,
                    submittedAt: t,
                    learnerDeclaration: {
                        agreed: true,
                        timestamp: t,
                        learnerName: learnerProfile?.fullName || user?.fullName || 'Unknown',
                        learnerIdNumber: learnerProfile?.idNumber || 'Unknown',
                        signatureUrl: learnerProfile?.signatureUrl || null
                    }
                });
            });

            try {
                const analytics = getAnalytics();
                logEvent(analytics, 'submit_assessment', {
                    assessment_id: assessmentId,
                    assessment_title: assessment?.title || '',
                    cohort_id: submission?.cohortId || '',
                    learner_id: user?.uid || '',
                    attempt_number: submission?.attemptNumber || 1,
                    is_auto_submit: false
                });
            } catch { /* Analytics blocked */ }

            toast.success(isAwaitingSignoff ? 'Observation acknowledged and submitted!' : 'Assessment submitted successfully!');

            if (activeSurveyId) {
                setShowSurveyModal(true);
            } else {
                safeNavigateBack();
            }

            setTimeout(() => window.scrollTo(0, 0), 1000);
        } catch (error: any) {
            console.error("Submission Error:", error);
            toast.error(`Failed to submit: ${error.message}`);
        } finally {
            setSaving(false);
        }
    };

    const executeAppeal = async (reason: string) => {
        setShowAppealModal(false);
        setSaving(true);
        try {
            await updateDoc(doc(db, 'learner_submissions', submission.id), {
                status: 'appealed',
                appeal: { reason, date: new Date().toISOString(), status: 'pending' },
                lastStaffEditAt: new Date().toISOString()
            });

            try {
                const analytics = getAnalytics();
                logEvent(analytics, 'appeal_assessment', {
                    assessment_id: assessmentId,
                    cohort_id: submission?.cohortId || '',
                    learner_id: user?.uid || ''
                });
            } catch { /* Analytics blocked */ }

            toast.success("Formal appeal lodged successfully.");
            setSubmission((p: any) => ({ ...p, status: 'appealed', appeal: { reason, date: new Date().toISOString(), status: 'pending' } }));
        } catch {
            toast.error("Failed to lodge appeal.");
        } finally {
            setSaving(false);
        }
    };

    const preventCopyPasteAndDrop = (e: React.ClipboardEvent | React.DragEvent | React.KeyboardEvent, allowOverride: boolean = false) => {
        if (!isGloballyLocked && !isPracticalModule && !allowOverride) {
            if (e.type === 'keydown') {
                const keyEvent = e as React.KeyboardEvent;
                if ((keyEvent.ctrlKey || keyEvent.metaKey) && ['c', 'v', 'x'].includes(keyEvent.key.toLowerCase())) {
                    keyEvent.preventDefault();
                    keyEvent.stopPropagation();
                    if (keyEvent.nativeEvent?.stopImmediatePropagation) {
                        keyEvent.nativeEvent.stopImmediatePropagation();
                    }
                    toast.warning("Keyboard shortcuts for Copy/Paste are disabled on Knowledge Modules.", 1500);

                    try {
                        const analytics = getAnalytics();
                        logEvent(analytics, 'proctor_violation', {
                            type: 'copy_paste_attempt',
                            assessment_id: assessmentId,
                            learner_id: user?.uid || ''
                        });
                    } catch { /* Analytics blocked */ }

                    document.dispatchEvent(new CustomEvent('proctorViolation', { detail: "Academic Integrity Warning: Learner attempted to use Copy/Paste keyboard shortcuts." }));
                }
            } else {
                e.preventDefault();
                e.stopPropagation();
                if (e.nativeEvent?.stopImmediatePropagation) {
                    e.nativeEvent.stopImmediatePropagation();
                }
                toast.warning("Copying, pasting, and dropping content is disabled to ensure academic integrity.", 15000);

                try {
                    const analytics = getAnalytics();
                    logEvent(analytics, 'proctor_violation', {
                        type: 'paste_drop_attempt',
                        assessment_id: assessmentId,
                        learner_id: user?.uid || ''
                    });
                } catch { /* Analytics blocked */ }

                document.dispatchEvent(new CustomEvent('proctorViolation', { detail: "Academic Integrity Warning: Learner attempted to Paste or Drop external content into the assessment." }));
            }
        }
    };

    const generateCalendarLink = () => {
        if (!assessment?.scheduledDate) return "#";
        const formatToGCal = (date: Date) => date.toISOString().replace(/-|:|\.\d\d\d/g, "");
        const startTime = new Date(assessment.scheduledDate);
        const durationMinutes = assessment.moduleInfo?.timeLimit || assessment.timeLimit || 60;
        const endTime = new Date(startTime.getTime() + durationMinutes * 60000);
        const dtStart = formatToGCal(startTime);
        const dtEnd = formatToGCal(endTime);
        const eventTitle = encodeURIComponent(`mLab Assessment: ${assessment.title}`);
        const eventDetails = encodeURIComponent(
            `Your secure assessment module is scheduled.\n\nAccess Link: ${window.location.origin}/learner/assessment/${assessmentId}`
        );
        return `https://www.google.com/calendar/render?action=TEMPLATE&text=${eventTitle}&dates=${dtStart}/${dtEnd}&details=${eventDetails}&sf=true&output=xml`;
    };

    if (loading) return <LoadingScreen />;

    if (isAdminIntercept) {
        return (
            <AssessmentLockedScreen
                type="admin"
                assessmentId={assessmentId}
                onBack={safeNavigateBack}
                navigate={navigate}
            />
        );
    }

    if (!assessment || !submission) {
        return (
            <AssessmentLockedScreen
                type="unavailable"
                onBack={safeNavigateBack}
            />
        );
    }

    if (assessment?.status === 'upcoming' && !isAdminIntercept && !submission?.overrideUnlock) {
        return (
            <AssessmentLockedScreen
                type="upcoming"
                onBack={safeNavigateBack}
            />
        );
    }

    if (isScheduledLocked) {
        return (
            <AssessmentLockedScreen
                type="scheduled"
                assessment={assessment}
                timeToStart={timeToStart}
                getSecureNow={getSecureNow}
                generateCalendarLink={generateCalendarLink}
                onBack={safeNavigateBack}
            />
        );
    }

    if (isViolation) {
        return (
            <AssessmentViolationScreen
                assessment={assessment}
                submission={submission}
                onBack={safeNavigateBack}
            />
        );
    }

    if (isMissed) {
        return (
            <AssessmentLockedScreen
                type="missed"
                onBack={safeNavigateBack}
            />
        );
    }

    if (showGate) {
        return (
            <>
                <style>{`
                    .ap-pending-tooltip-wrap {
                        position: relative;
                        display: inline-flex;
                    }
                    .ap-pending-tooltip-wrap:hover .ap-pending-popover {
                        opacity: 1;
                        visibility: visible;
                        transform: translateX(-50%) translateY(0);
                    }
                    .ap-pending-popover {
                        position: absolute;
                        bottom: 125%;
                        left: 50%;
                        transform: translateX(-50%) translateY(4px);
                        width: 280px;
                        background: var(--mlab-blue, #073f4e);
                        color: #ffffff;
                        padding: 12px;
                        border-radius: 6px;
                        box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.3);
                        font-size: 0.78rem;
                        line-height: 1.4;
                        z-index: 9999;
                        opacity: 0;
                        visibility: hidden;
                        transition: all 0.2s ease-in-out;
                        pointer-events: none;
                        text-align: left;
                        border: 1px solid rgba(255, 255, 255, 0.15);
                    }
                    .ap-pending-popover::after {
                        content: '';
                        position: absolute;
                        top: 100%;
                        left: 50%;
                        transform: translateX(-50%);
                        border-width: 6px;
                        border-style: solid;
                        border-color: var(--mlab-blue, #073f4e) transparent transparent transparent;
                    }
                    .ap-pending-popover strong {
                        display: flex;
                        align-items: center;
                        gap: 5px;
                        color: var(--mlab-green, #94c73d);
                        font-size: 0.78rem;
                        text-transform: uppercase;
                        letter-spacing: 0.04em;
                        margin-bottom: 4px;
                    }
                    .ap-pending-popover p {
                        margin: 0 0 6px 0;
                        color: #e2e8f0;
                    }
                    .ap-pending-popover small {
                        display: block;
                        color: #94a3b8;
                        font-size: 0.68rem;
                        border-top: 1px solid rgba(255, 255, 255, 0.1);
                        padding-top: 4px;
                        margin-top: 4px;
                    }
                `}</style>

                {showScheduleModal && (
                    <ScheduleSessionModal
                        submission={submission}
                        assessment={assessment}
                        learnerProfile={learnerProfile}
                        user={user}
                        staffList={staff || []}
                        cohortsList={cohorts || []}
                        onClose={() => setShowScheduleModal(false)}
                        toast={toast}
                    />
                )}

                <AssessmentGate
                    isSECAM={isSECAM}
                    assessment={assessment}
                    submission={submission}
                    learnerProfile={learnerProfile}
                    isRemediation={isRemediation}
                    needsRemediationGate={needsRemediationGate}
                    isAppealUpheld={isAppealUpheld}
                    willBeProctored={willBeProctored}
                    isSummative={isSummative}
                    passedFormative={passedFormative}
                    hasOverride={hasOverride}
                    isFullyCompliant={isFullyCompliant}
                    pendingTopics={pendingTopics}
                    saving={saving}
                    isStarting={isStarting}
                    startDeclarationChecked={startDeclarationChecked}
                    coachingAckChecked={coachingAckChecked}
                    onStart={handleStartAssessment}
                    onBack={safeNavigateBack}
                    setStartDeclarationChecked={setStartDeclarationChecked}
                    setCoachingAckChecked={setCoachingAckChecked}
                    toast={toast}
                    onRequestSupport={() => setShowScheduleModal(true)}
                />
            </>
        );
    }

    const activeSurveyId = assessment?.surveyId || submission?.surveyId;

    return (
        <div style={{ display: 'flex', flexDirection: 'column', minHeight: '100vh', background: '#f8fafc' }}>
            <AssessmentPlayerContent
                isSECAM={isSECAM}
                isSummative={isSummative}
                user={user}
                assessment={assessment}
                submission={submission}
                answers={answers}
                learnerProfile={learnerProfile}
                learnerEnrollment={learnerEnrollment}
                assessorProfile={assessorProfile}
                moderatorProfile={moderatorProfile}
                facilitatorProfile={facilitatorProfile}
                employers={employers}
                staff={staff}
                moduleLogs={moduleLogs}
                approvedLogs={approvedLogs}
                logsLoading={logsLoading}
                saving={saving}
                setSaving={setSaving}
                uploadProgress={uploadProgress}
                setUploadProgress={setUploadProgress}
                activeTabs={activeTabs}
                setActiveTabs={setActiveTabs}
                timeLeft={timeLeft}
                isGloballyLocked={isGloballyLocked}
                isAwaitingSignoff={isAwaitingSignoff}
                isPracticalModule={isPracticalModule}
                isWorkplaceModule={isWorkplaceModule}
                isRemediation={isRemediation}
                isAppealUpheld={isAppealUpheld}
                isFacDone={isFacDone}
                isAssDone={isAssDone}
                isModDone={isModDone}
                isSubmitted={isSubmitted}
                isMissed={isMissed}
                showGate={showGate}
                showLeaveWarning={showLeaveWarning}
                setShowLeaveWarning={setShowLeaveWarning}
                showSubmitConfirm={showSubmitConfirm}
                setShowSubmitConfirm={setShowSubmitConfirm}
                showAppealModal={showAppealModal}
                setShowAppealModal={setShowAppealModal}
                declarationChecked={declarationChecked}
                setDeclarationChecked={setDeclarationChecked}
                isMobileMenuOpen={isMobileMenuOpen}
                setIsMobileMenuOpen={setIsMobileMenuOpen}
                willBeProctored={willBeProctored}
                savedFacRole={savedFacRole}
                grandTotalAwarded={grandTotalAwarded}
                grandTotalMax={grandTotalMax}
                grandTotalPct={grandTotalPct}
                sectionTotals={sectionTotals}
                outcome={outcome}
                safeNavigateBack={safeNavigateBack}
                handleAnswerChange={handleAnswerChange}
                handleTaskAnswerChange={handleTaskAnswerChange}
                handleNestedAnswerChange={handleNestedAnswerChange}
                handleFileUpload={handleFileUpload}
                triggerSubmitConfirm={triggerSubmitConfirm}
                executeSubmit={executeSubmit}
                executeAppeal={executeAppeal}
                preventCopyPasteAndDrop={preventCopyPasteAndDrop}
                getBlockGrading={getBlockGrading}
                isBlockVerified={isBlockVerified}
                getSecureNow={getSecureNow}
                toast={toast}
                codeSnapshots={codeSnapshots}
                saveCodeSnapshot={saveCodeSnapshot}
                showSurveyModalIndicator={isSubmitted && Boolean(activeSurveyId)}
                isSurveyCompleted={isSurveyCompleted}
                onOpenSurveyModal={() => setShowSurveyModal(true)}
            />

            {showSurveyModal && activeSurveyId && (
                <SurveyEnginePlayer
                    surveyId={activeSurveyId}
                    context={{
                        assessmentId: assessmentId,
                        cohortId: submission?.cohortId,
                        learnerId: submission?.learnerId || user?.uid || '',
                        learnerName: learnerProfile?.fullName || user?.fullName || '',
                        submissionId: submission?.id
                    }}
                    onComplete={() => {
                        setShowSurveyModal(false);
                        setIsSurveyCompleted(true);
                    }}
                    onSkip={() => {
                        setShowSurveyModal(false);
                    }}
                />
            )}
        </div>
    );
};

export default AssessmentPlayer;

export const AssessmentViolationScreen: React.FC<{
    assessment: any;
    submission: any;
    onBack: () => void;
}> = ({ assessment, submission, onBack }) => {
    const [liveHistory, setLiveHistory] = useState<any[]>([]);

    useEffect(() => {
        const targetLearnerUid = submission?.authUid || submission?.learnerId || submission?.learnerDeclaration?.learnerAuthUid;
        const targetAssessmentId = assessment?.id || submission?.assessmentId;

        if (!targetLearnerUid || !targetAssessmentId) return;

        const sessionDocId = `${targetAssessmentId}_${targetLearnerUid}`;
        const unsub = onSnapshot(doc(db, 'live_proctor_sessions', sessionDocId), (snap) => {
            if (snap.exists()) {
                const data = snap.data();
                if (Array.isArray(data?.violationHistory) && data.violationHistory.length > 0) {
                    setLiveHistory(data.violationHistory);
                }
            }
        }, (err) => {
            console.warn("Could not fetch live proctor session history:", err);
        });

        return () => unsub();
    }, [assessment?.id, submission]);

    const history = useMemo(() => {
        if (liveHistory.length > 0) return liveHistory;
        if (Array.isArray(submission?.violationHistory) && submission.violationHistory.length > 0) return submission.violationHistory;
        if (Array.isArray(submission?.warnings) && submission.warnings.length > 0) return submission.warnings;
        if (Array.isArray(submission?.incidents) && submission.incidents.length > 0) return submission.incidents;
        if (Array.isArray(submission?.proctorLogs) && submission.proctorLogs.length > 0) return submission.proctorLogs;

        const termReason = submission?.systemNote || submission?.latestWarning;
        if (termReason) {
            return [{
                reason: termReason,
                timestamp: submission?.updatedAt || submission?.submittedAt || new Date().toISOString()
            }];
        }

        return [];
    }, [liveHistory, submission]);

    const terminationReason = submission?.systemNote || submission?.latestWarning || "Proctoring Security Breach";

    return (
        <div className="lfm-overlay" style={{ overflowY: 'auto' }}>
            <div
                className="lfm-modal"
                style={{
                    maxWidth: '720px',
                    border: '2px solid var(--mlab-red)',
                    boxShadow: '0 25px 50px -12px rgba(239, 68, 68, 0.25)'
                }}
            >
                <div
                    className="lfm-header"
                    style={{
                        background: '#7f1d1d',
                        borderBottom: '3px solid var(--mlab-red)',
                        padding: '1.25rem 1.5rem'
                    }}
                >
                    <h2 className="lfm-header__title">
                        <ShieldAlert size={22} style={{ color: '#fca5a5' }} />
                        <span>Academic Integrity Violation • Assessment Locked</span>
                    </h2>
                </div>

                <div className="lfm-body">
                    <div className="lfm-error-banner" style={{ flexDirection: 'column', alignItems: 'stretch', gap: '0.85rem' }}>
                        <div>
                            <h3 style={{ margin: '0 0 4px 0', fontFamily: 'var(--font-heading)', fontSize: '1rem', color: '#991b1b', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                                {assessment?.title || 'Proctored Assessment'}
                            </h3>
                            <p style={{ margin: 0, fontSize: '0.82rem', color: '#b91c1c' }}>
                                <strong>Status:</strong> Security Violation Flagged • Attempt #{submission?.attemptNumber || 1}
                            </p>
                        </div>

                        <div
                            className="lfm-flags-panel"
                            style={{
                                background: 'var(--mlab-white)',
                                borderColor: '#fca5a5',
                                borderLeftColor: 'var(--mlab-red)',
                                padding: '0.75rem 1rem'
                            }}
                        >
                            <span style={{ fontSize: '0.68rem', fontWeight: 'bold', textTransform: 'uppercase', letterSpacing: '0.08em', color: '#991b1b', display: 'block', marginBottom: '3px' }}>
                                Primary Termination Cause:
                            </span>
                            <p style={{ margin: 0, fontSize: '0.88rem', color: '#7f1d1d', fontWeight: 'bold', fontStyle: 'italic', lineHeight: 1.4 }}>
                                "{terminationReason}"
                            </p>
                        </div>
                    </div>

                    <div>
                        <div className="lfm-section-hdr" style={{ color: '#991b1b', borderColor: 'var(--mlab-red)' }}>
                            <Zap size={14} style={{ color: 'var(--mlab-red)' }} />
                            <span>Recorded Breach Charges ({history.length} Incident{history.length !== 1 ? 's' : ''})</span>
                        </div>

                        {history.length === 0 ? (
                            <div className="lfm-flags-panel" style={{ fontStyle: 'italic', color: 'var(--mlab-grey)', fontSize: '0.85rem' }}>
                                Security breach was flagged and logged directly to the Invigilator Dashboard.
                            </div>
                        ) : (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', maxHeight: '240px', overflowY: 'auto', paddingRight: '4px' }}>
                                {history.map((item: any, idx: number) => (
                                    <div
                                        key={idx}
                                        className="lfm-flags-panel"
                                        style={{
                                            background: 'var(--mlab-bg)',
                                            borderColor: 'var(--mlab-border)',
                                            borderLeftColor: 'var(--mlab-red)',
                                            padding: '0.6rem 0.85rem',
                                            flexDirection: 'row',
                                            justifyContent: 'space-between',
                                            alignItems: 'flex-start'
                                        }}
                                    >
                                        <div>
                                            <span style={{ fontSize: '0.65rem', fontWeight: 'bold', color: 'var(--mlab-red)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                                                Incident #{idx + 1}
                                            </span>
                                            <p style={{ margin: '2px 0 0 0', fontSize: '0.85rem', fontWeight: 600, color: 'var(--mlab-blue)' }}>
                                                {item.reason || item.message || item.type || "Proctoring Security Warning"}
                                            </p>
                                        </div>
                                        <span style={{ fontSize: '0.72rem', color: 'var(--mlab-grey)', whiteSpace: 'nowrap', fontWeight: 500 }}>
                                            {item.timestamp ? moment(item.timestamp).format('HH:mm:ss') : ''}
                                        </span>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>

                    <div className="lfm-flags-panel" style={{ background: 'var(--mlab-light-blue)', borderLeftColor: 'var(--mlab-blue)' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '4px' }}>
                            <Info size={14} style={{ color: 'var(--mlab-blue)' }} />
                            <strong style={{ fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.08em', color: 'var(--mlab-blue)' }}>
                                What happens next?
                            </strong>
                        </div>
                        <p style={{ margin: 0, fontSize: '0.82rem', color: '#334155', lineHeight: 1.5 }}>
                            Webcam and screen capture snapshots recorded during this session have been saved to the Invigilator Dashboard. Your Assessor and Facilitator will review the incident logs.
                        </p>
                    </div>
                </div>

                <div className="lfm-footer">
                    <button
                        type="button"
                        onClick={onBack}
                        className="lfm-btn lfm-btn--primary"
                        style={{ background: '#7f1d1d' }}
                    >
                        <ArrowLeft size={14} /> Return to Portfolio
                    </button>
                </div>
            </div>
        </div>
    );
};


// // src/pages/LearnerDashboard/AssessmentPlayer/AssessmentPlayer.tsx

// import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
// import { useParams, useNavigate, useLocation } from 'react-router-dom';
// import { doc, getDoc, updateDoc, collection, query, where, getDocs, setDoc, onSnapshot, runTransaction } from 'firebase/firestore';
// import { getStorage, ref as fbStorageRef, uploadBytesResumable, getDownloadURL, uploadString, getBytes } from 'firebase/storage';
// import { getFunctions, httpsCallable } from 'firebase/functions';
// import { getAnalytics, logEvent } from 'firebase/analytics';
// import { db, auth } from '../../../lib/firebase';
// import { useStore } from '../../../store/useStore';
// import { useToast } from '../../../components/common/Toast/Toast';
// import './AssessmentPlayer.css';
// import moment from 'moment';
// import { createPortal } from 'react-dom';

// import { AssessmentGate } from './AssessmentGate';
// import { AssessmentLockedScreen } from './AssessmentLockedScreen';
// import AssessmentPlayerContent from './AssessmentPlayerContent';
// import { SurveyEnginePlayer } from '../../../components/common/SurveyEnginePlayer/SurveyEnginePlayer';
// import { ArrowLeft, Info, ShieldAlert, Zap, Calendar, Send, X } from 'lucide-react';

// // 🔍 DEBUG: print the ACTUAL source files from a snapshot JSON string.
// //   - Code files (js/css/html/json/...) get a collapsed group with full content
// //   - Base64/binary files are skipped by default (saves console bandwidth)
// //   - Pass { includeBinary: true } to print base64 too
// //   - Pass { maxCharsPerFile: N } to truncate long files
// const printSnapshotContents = (
//     label: string,
//     snapshotJson: string | undefined | null,
//     opts: { includeBinary?: boolean; maxCharsPerFile?: number } = {}
// ): void => {
//     const { includeBinary = false, maxCharsPerFile = 5000 } = opts;

//     if (!snapshotJson) {
//         console.log(`%c${label} — snapshot is EMPTY / undefined`, 'color:#ef4444;font-weight:bold;font-size:13px');
//         return;
//     }

//     let files: Record<string, string>;
//     try {
//         files = typeof snapshotJson === 'string' ? JSON.parse(snapshotJson) : snapshotJson;
//     } catch (e: any) {
//         console.error(`${label} — failed to parse snapshot:`, e);
//         console.log('raw (first 500 chars):', String(snapshotJson).slice(0, 500));
//         return;
//     }

//     const paths = Object.keys(files).sort();
//     console.log(
//         `%c${label} — ${paths.length} files, ${snapshotJson.length.toLocaleString()} bytes total`,
//         'color:#22c55e;font-weight:bold;font-size:13px;padding:4px 0'
//     );

//     paths.forEach((path) => {
//         const content = files[path];
//         const bytes = typeof content === 'string' ? content.length : 0;
//         const isBinary = typeof content === 'string' && content.startsWith('__mlab_base64__');
//         const isCode = /\.(js|jsx|ts|tsx|mjs|cjs|css|scss|sass|html|htm|json|md|txt|env|yml|yaml|toml|py|sql)$/i.test(path);

//         if (isBinary && !includeBinary) {
//             console.log(`  %c${path}%c (${bytes.toLocaleString()} bytes) — [binary, not printed]`,
//                 'color:#94a3b8', 'color:#64748b');
//             return;
//         }

//         if (isCode) {
//             const truncated = content.length > maxCharsPerFile;
//             const preview = truncated
//                 ? content.slice(0, maxCharsPerFile) + `\n\n... (${(content.length - maxCharsPerFile).toLocaleString()} more bytes truncated — use __IDE_PRINT_FILE('${path}') for full)`
//                 : content;
//             console.groupCollapsed(
//                 `%c${path}%c (${bytes.toLocaleString()} bytes)`,
//                 'color:#38bdf8;font-weight:bold',
//                 'color:#64748b'
//             );
//             console.log(preview);
//             console.groupEnd();
//         } else {
//             console.log(`  %c${path}%c (${bytes.toLocaleString()} bytes)`,
//                 'color:#cbd5e1', 'color:#64748b');
//         }
//     });
// };

// // 🔍 DEBUG: compact, readable summaries for before/after comparison.
// // Reduces any block answer to a shape you can eyeball and diff.
// const summarizeAnswerForDebug = (v: any): any => {
//     if (v === undefined) return { exists: false, kind: 'undefined' };
//     if (v === null) return { exists: false, kind: 'null' };
//     if (typeof v === 'string') return { kind: 'string', bytes: v.length, preview: v.slice(0, 100) };
//     if (typeof v !== 'object' || Array.isArray(v)) return { kind: typeof v };
//     const out: any = { keys: Object.keys(v) };
//     if (typeof v.snapshot === 'string') { out.snapshotBytes = v.snapshot.length; out.snapshotPreview = v.snapshot.slice(0, 100); }
//     if (v.storagePath) out.storagePath = v.storagePath;
//     if (v.codeData) {
//         out.codeDataKeys = Object.keys(v.codeData);
//         if (typeof v.codeData.snapshot === 'string') out.codeDataSnapshotBytes = v.codeData.snapshot.length;
//         if (v.codeData.storagePath) out.codeDataStoragePath = v.codeData.storagePath;
//     }
//     if (Array.isArray(v.resourceLinks)) out.resourceLinksCount = v.resourceLinks.length;
//     if (typeof v.text === 'string') out.textBytes = v.text.length;
//     if (v.uploadUrl) out.uploadUrl = 'present';
//     if (v.url) out.url = String(v.url).slice(0, 60);
//     if (v.lastSavedAt) out.lastSavedAt = v.lastSavedAt;
//     if (typeof v.code === 'string') out.codeBytes = v.code.length;
//     const nested = Object.keys(v).filter(k => /^(evidence_|se_|wa_)/.test(k));
//     if (nested.length) {
//         out.nestedEvidence = {};
//         nested.forEach(nk => { out.nestedEvidence[nk] = summarizeAnswerForDebug(v[nk]); });
//     }
//     return out;
// };

// const summarizeAllAnswersForDebug = (all: Record<string, any> | undefined | null): any => {
//     if (!all) return { totalKeys: 0, keys: [], codeBearingKeys: [], codeSummary: {} };
//     const keys = Object.keys(all);
//     const codeBearingKeys = keys.filter(k => {
//         const v = (all as any)[k];
//         return v && typeof v === 'object' && (v.snapshot || v.storagePath || v.codeData);
//     });
//     const codeSummary: Record<string, any> = {};
//     codeBearingKeys.forEach(k => { codeSummary[k] = summarizeAnswerForDebug((all as any)[k]); });
//     return { totalKeys: keys.length, keys, codeBearingKeys, codeSummary };
// };

// const LoadingScreen: React.FC = () => (
//     <div className="ap-fullscreen" style={{ position: 'absolute', left: 0, right: 0, bottom: 0, top: 0 }}>
//         <div className="ap-loading-inner"><div className="ap-spinner" /><span className="ap-loading-inner__label">Loading Assessment…</span></div>
//     </div>
// );

// // ─── SUPPORT / RE-ASSESSMENT SCHEDULING MODAL ───
// const ScheduleSessionModal: React.FC<{
//     submission: any;
//     assessment: any;
//     learnerProfile: any;
//     user: any;
//     staffList: any[];
//     cohortsList: any[];
//     onClose: () => void;
//     toast: any;
// }> = ({ submission, assessment, learnerProfile, user, staffList, cohortsList, onClose, toast }) => {
//     const isMissedContext = submission?.status === 'missed';
//     const isNYCContext = ['NYC', 'DEV', '1', '2'].includes(String(submission?.competency || '').toUpperCase());

//     const defaultCategory = isMissedContext
//         ? 'Missed Assessment Re-schedule Request'
//         : isNYCContext
//             ? 'Academic Support & Remediation'
//             : 'General Check-in';

//     const defaultTopic = isMissedContext
//         ? `Requesting re-schedule for missed assessment: ${submission?.moduleNumber || ''} - ${submission?.title || assessment?.title}`
//         : `Remediation Coaching Request for ${submission?.moduleNumber || 'Module'}: ${submission?.title || assessment?.title}`;

//     const [category, setCategory] = useState(defaultCategory);
//     const [topic, setTopic] = useState(defaultTopic);
//     const [dateTime, setDateTime] = useState('');
//     const [isSubmitting, setIsSubmitting] = useState(false);

//     const activeCohort = cohortsList?.find(c => c.id === submission?.cohortId);
//     const facilitator = staffList?.find(s => s.id === activeCohort?.facilitatorId);

//     const resolvedStaffId = facilitator?.id || 'unassigned';
//     const resolvedStaffEmail = facilitator?.email || 'codetribe@mlab.co.za';
//     const resolvedStaffName = facilitator?.fullName || submission?.facilitatorName || 'Facilitator';

//     const resolvedLearnerId = learnerProfile?.learnerId || learnerProfile?.id || user?.uid;
//     const resolvedLearnerEmail = user?.email || 'noreply@mlab.co.za';
//     const resolvedLearnerName = learnerProfile?.fullName || user?.fullName || 'Learner';

//     const handleSubmit = async () => {
//         if (!dateTime || !topic.trim()) {
//             toast.error("Please select a preferred date/time and provide a reason.");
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
//                 topic: topic.trim(),
//                 sessionCategory: category,
//                 assessmentId: submission?.assessmentId || assessment?.id
//             });

//             if (submission?.id) {
//                 await updateDoc(doc(db, 'learner_submissions', submission.id), {
//                     coachingRequested: true,
//                     coachingRequestedAt: new Date().toISOString()
//                 });
//             }

//             toast.success("Support request submitted to your facilitator!");
//             onClose();
//         } catch (error: any) {
//             toast.error(error.message || "Failed to submit support request.");
//         } finally {
//             setIsSubmitting(false);
//         }
//     };

//     return createPortal(
//         <div className="lfm-overlay" onClick={onClose} style={{ zIndex: 99999 }}>
//             <div className="lfm-modal animate-fade-in" onClick={e => e.stopPropagation()} style={{ maxWidth: '540px' }}>
//                 <div className="lfm-header">
//                     <h2 className="lfm-header__title">
//                         <Calendar size={16} /> Request Re-assessment Support
//                     </h2>
//                     <button className="lfm-close-btn" type="button" onClick={onClose} disabled={isSubmitting}><X size={20} /></button>
//                 </div>

//                 <div className="lfm-body">
//                     <div className="lfm-flags-panel" style={{ marginTop: 0 }}>
//                         <strong style={{ fontSize: '0.8rem', color: 'var(--mlab-blue)', textTransform: 'uppercase' }}>
//                             {submission?.moduleNumber || 'Module'}: {submission?.title || assessment?.title}
//                         </strong>
//                         <p style={{ margin: '4px 0 0 0', fontSize: '0.82rem', color: 'var(--mlab-grey)', lineHeight: 1.4 }}>
//                             Request a 1-on-1 coaching session with your facilitator ({resolvedStaffName}) to review your feedback and unlock your next attempt.
//                         </p>
//                     </div>

//                     <div className="lfm-fg">
//                         <label>Session Category *</label>
//                         <select className="lfm-input lfm-select" value={category} onChange={e => setCategory(e.target.value)}>
//                             <option value="Academic Support & Remediation">📚 Academic Support & Remediation</option>
//                             <option value="Missed Assessment Re-schedule Request">⚠️ Missed Assessment Re-schedule Request</option>
//                             <option value="General Check-in">💬 General Check-in</option>
//                         </select>
//                     </div>

//                     <div className="lfm-fg">
//                         <label>Preferred Date &amp; Time *</label>
//                         <input type="datetime-local" className="lfm-input" value={dateTime} onChange={e => setDateTime(e.target.value)} />
//                     </div>

//                     <div className="lfm-fg">
//                         <label>Reason / Areas Needing Guidance *</label>
//                         <textarea className="lfm-input" rows={3} placeholder="Describe what areas you struggled with or need coaching on..." value={topic} onChange={e => setTopic(e.target.value)} style={{ resize: 'vertical' }} />
//                     </div>
//                 </div>

//                 <div className="lfm-footer">
//                     <button type="button" className="lfm-btn lfm-btn--ghost" onClick={onClose} disabled={isSubmitting}>Cancel</button>
//                     <button type="button" className="lfm-btn lfm-btn--primary" onClick={handleSubmit} disabled={isSubmitting}>
//                         {isSubmitting ? <><div className="ap-spinner ap-spinner--sm" /> Submitting…</> : <><Send size={13} /> Submit Support Request</>}
//                     </button>
//                 </div>
//             </div>
//         </div>,
//         document.body
//     );
// };

// export const AssessmentPlayer: React.FC = () => {
//     const { assessmentId } = useParams<{ assessmentId: string }>();
//     const navigate = useNavigate();
//     const location = useLocation();

//     const { user, employers, staff, cohorts, fetchEmployers, fetchStaff, fetchCohorts } = useStore() as any;
//     const toast = useToast();

//     // Context-aware navigation back to Course Player or Dashboard/Portfolio
//     const searchParams = useMemo(() => new URLSearchParams(location.search), [location.search]);
//     const courseIdParam = searchParams.get('courseId');
//     const unitIdParam = searchParams.get('unitId');
//     const instanceIdParam = searchParams.get('instanceId');

//     const safeNavigateBack = useCallback(() => {
//         if (location.key !== 'default') {
//             navigate(-1);
//             return;
//         }

//         if (courseIdParam && unitIdParam) {
//             let courseUrl = `/learner/content-hub?courseId=${courseIdParam}&unitId=${unitIdParam}&hubView=player`;
//             if (instanceIdParam) {
//                 courseUrl += `&instanceId=${instanceIdParam}`;
//             }
//             navigate(courseUrl);
//             return;
//         }

//         navigate(user?.role === 'learner' ? '/learner/dashboard' : '/');
//     }, [location.key, navigate, user?.role, courseIdParam, unitIdParam, instanceIdParam]);

//     const [loading, setLoading] = useState(true);
//     const [saving, setSaving] = useState(false);
//     const [isStarting, setIsStarting] = useState(false);

//     const [assessment, setAssessment] = useState<any>(null);
//     const [submission, setSubmission] = useState<any>(null);
//     const [answers, setAnswers] = useState<Record<string, any>>({});
//     const [activeTabs, setActiveTabs] = useState<Record<string, string>>({});
//     const [codeSnapshots, setCodeSnapshots] = useState<Record<string, any>>({});
//     const [uploadProgress, setUploadProgress] = useState<Record<string, number>>({});
//     const [learnerProfile, setLearnerProfile] = useState<any>(null);
//     const [learnerEnrollment, setLearnerEnrollment] = useState<any>(null);
//     const [assessorProfile, setAssessorProfile] = useState<any>(null);
//     const [moderatorProfile, setModeratorProfile] = useState<any>(null);
//     const [facilitatorProfile, setFacilitatorProfile] = useState<any>(null);
//     const [declarationChecked, setDeclarationChecked] = useState(false);
//     const [startDeclarationChecked, setStartDeclarationChecked] = useState(false);
//     const [coachingAckChecked, setCoachingAckChecked] = useState(false);
//     const [isAdminIntercept, setIsAdminIntercept] = useState(false);
//     const [showLeaveWarning, setShowLeaveWarning] = useState(false);
//     const [showSubmitConfirm, setShowSubmitConfirm] = useState(false);
//     const [showAppealModal, setShowAppealModal] = useState(false);
//     const [showScheduleModal, setShowScheduleModal] = useState(false);
//     const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);

//     // SURVEY PLAYER TRIGGER & STATUS STATES
//     const [showSurveyModal, setShowSurveyModal] = useState(false);
//     const [isSurveyCompleted, setIsSurveyCompleted] = useState<boolean | null>(null);

//     const [moduleLogs, setModuleLogs] = useState<any[]>([]);
//     const [passedFormative, setPassedFormative] = useState(false);
//     const [approvedLogs, setApprovedLogs] = useState<any[]>([]);
//     const [logsLoading, setLogsLoading] = useState<boolean>(false);

//     const [timeLeft, setTimeLeft] = useState<number | null>(null);
//     const [timeOffset, setTimeOffset] = useState<number>(0);
//     const [timeToStart, setTimeToStart] = useState<number | null>(null);

//     const saveTimeoutRef = useRef<NodeJS.Timeout | null>(null);
//     const answersRef = useRef(answers);
//     const playerMountTimeRef = useRef(Date.now());
//     useEffect(() => { answersRef.current = answers; }, [answers]);

//     const currentStatus = String(submission?.status || '').toLowerCase();
//     const isMissed = currentStatus === 'missed';
//     const isViolation = currentStatus === 'violation' || currentStatus === 'terminated';

//     const isAwaitingSignoff = currentStatus === 'awaiting_learner_signoff';
//     const isAppealUpheld = submission?.appeal?.status === 'upheld';
//     const isSubmitted = ['submitted', 'awaiting_learner_signoff', 'facilitator_reviewed', 'returned', 'graded', 'moderated', 'appealed'].includes(currentStatus);

//     const hasAssessorMarksInDB = Boolean(submission?.grading?.assessorBreakdown && Object.keys(submission.grading.assessorBreakdown).length > 0);
//     const hasFacilitatorMarksInDB = Boolean(submission?.grading?.facilitatorBreakdown && Object.keys(submission.grading.facilitatorBreakdown).length > 0);
//     const hasLegacyMarksInDB = Boolean(submission?.grading?.breakdown && Object.keys(submission.grading.breakdown).length > 0);

//     const isSummative = submission?.type?.toLowerCase().includes('summative') || assessment?.type?.toLowerCase().includes('summative') || false;

//     const isFacDone = !isSummative && ['awaiting_learner_signoff', 'facilitator_reviewed', 'returned', 'graded', 'moderated', 'appealed'].includes(currentStatus);
//     const isAssDone = ['graded', 'moderated', 'returned', 'appealed'].includes(currentStatus);
//     const isModDone = ['moderated', 'appealed'].includes(currentStatus);

//     // useEffect(() => {
//     //     if (submission) {x
//     //         console.groupCollapsed(`=== GRADING DEBUG (${submission.id}) ===`);
//     //         console.log("Status:", currentStatus);
//     //         console.log("Full Grading Object:", submission.grading);
//     //         console.log("Facilitator Breakdown:", submission.grading?.facilitatorBreakdown);
//     //         console.log("Assessor Breakdown:", submission.grading?.assessorBreakdown);
//     //         console.log("isFacDone:", isFacDone, " | hasFacMarks:", hasFacilitatorMarksInDB);
//     //         console.log("isAssDone:", isAssDone, " | hasAssMarks:", hasAssessorMarksInDB);
//     //         console.log("Total Assessment Marks Possible:", assessment?.totalMarks);
//     //         console.groupEnd();
//     //     }
//     // }, [submission, isFacDone, isAssDone, isModDone, currentStatus, assessment, hasFacilitatorMarksInDB, hasAssessorMarksInDB]);

//     // 🔍 DEBUG: watch parent answers state update
//     useEffect(() => {
//         const codeKeys = Object.keys(answers || {}).filter(k => {
//             const v = (answers as any)[k];
//             return v && typeof v === 'object' && (v.snapshot || v.storagePath || v.codeData);
//         });
//     }, [answers]);

//     // 🔍 DEBUG: manual inspection helpers.
//     //   __IDE_DUMP_FIRESTORE()                    → shows Firestore doc + answers summary
//     //   __IDE_DUMP_STORAGE()                      → fetches EVERY code snapshot from Firebase Storage and prints file-by-file
//     //   __IDE_DUMP_STORAGE('blockId')             → same, for one block
//     //   __IDE_PRINT_FILE('/index.js')             → prints the FULL content of one file (no truncation)
//     //   __IDE_PRINT_FILE('/index.js', 'blockId')  → same, for a specific block
//     //   __IDE_PRINT_MEMORY()                      → prints current in-memory answers (React state)
//     useEffect(() => {
//         (window as any).__IDE_DUMP_FIRESTORE = async (sid?: string) => {
//             const target = sid || submission?.id;
//             if (!target) { console.warn('[IDE-SAVE] no submission id'); return; }
//             const snap = await getDoc(doc(db, 'learner_submissions', target));
//             if (!snap.exists()) { console.warn('[IDE-SAVE] doc not found:', target); return; }
//             const data = snap.data();
//             console.log('%c=== FIRESTORE SUBMISSION ===', 'color:#22c55e;font-weight:bold;font-size:13px');
//             console.log('id:', target);
//             console.log('status:', data?.status);
//             console.log('lastSavedAt:', data?.lastSavedAt);
//             console.log('answers (raw):', data?.answers);
//             console.log('answers (summary):', summarizeAllAnswersForDebug(data?.answers));
//             return data;
//         };

//         const resolveBlocks = async (blockIdFilter?: string) => {
//             const target = submission?.id;
//             if (!target) { console.warn('[IDE-SAVE] no submission id'); return null; }
//             const snap = await getDoc(doc(db, 'learner_submissions', target));
//             if (!snap.exists()) { console.warn('[IDE-SAVE] doc not found:', target); return null; }
//             const answers = snap.data()?.answers || {};
//             const blocks = blockIdFilter
//                 ? Object.entries(answers).filter(([k]) => k === blockIdFilter)
//                 : Object.entries(answers);
//             return { target, blocks };
//         };

//         (window as any).__IDE_DUMP_STORAGE = async (blockIdFilter?: string) => {
//             const resolved = await resolveBlocks(blockIdFilter);
//             if (!resolved) return;
//             const { blocks } = resolved;

//             let found = 0;
//             for (const [blockId, entry] of blocks as any[]) {
//                 const storagePath = entry?.storagePath || entry?.codeData?.storagePath;
//                 const inlineSnapshot = entry?.snapshot || entry?.codeData?.snapshot;

//                 if (storagePath) {
//                     found++;
//                     console.log(
//                         `%c=== STORAGE SNAPSHOT: ${blockId} ===`,
//                         'color:#22c55e;font-weight:bold;font-size:13px;padding:4px 0'
//                     );
//                     console.log('storagePath:', storagePath);
//                     try {
//                         const buffer = await getBytes(fbStorageRef(getStorage(), storagePath));
//                         const jsonStr = new TextDecoder().decode(buffer);
//                         printSnapshotContents(`STORAGE ${blockId}`, jsonStr);
//                     } catch (e: any) {
//                         console.error('Storage fetch failed:', e?.message, e?.code);
//                     }
//                 } else if (inlineSnapshot) {
//                     found++;
//                     console.log(
//                         `%c=== INLINE SNAPSHOT: ${blockId} ===`,
//                         'color:#22c55e;font-weight:bold;font-size:13px;padding:4px 0'
//                     );
//                     printSnapshotContents(
//                         `FIRESTORE-INLINE ${blockId}`,
//                         typeof inlineSnapshot === 'string' ? inlineSnapshot : JSON.stringify(inlineSnapshot)
//                     );
//                 }
//             }

//             if (found === 0) {
//                 console.warn('[IDE-SAVE] No code snapshots found in this submission.');
//             } else {
//                 console.log(`%c[done] Inspected ${found} code block(s).`, 'color:#22c55e;font-weight:bold');
//             }
//         };

//         (window as any).__IDE_PRINT_FILE = async (filePath: string, blockIdFilter?: string) => {
//             const resolved = await resolveBlocks(blockIdFilter);
//             if (!resolved) return;
//             const { blocks } = resolved;

//             const cleanPath = filePath.startsWith('/') ? filePath : `/${filePath}`;
//             let printed = 0;

//             for (const [blockId, entry] of blocks as any[]) {
//                 const storagePath = entry?.storagePath || entry?.codeData?.storagePath;
//                 const inlineSnapshot = entry?.snapshot || entry?.codeData?.snapshot;
//                 if (!storagePath && !inlineSnapshot) continue;

//                 try {
//                     let files: Record<string, string>;
//                     if (storagePath) {
//                         const buffer = await getBytes(fbStorageRef(getStorage(), storagePath));
//                         files = JSON.parse(new TextDecoder().decode(buffer));
//                     } else {
//                         files = typeof inlineSnapshot === 'string' ? JSON.parse(inlineSnapshot) : inlineSnapshot;
//                     }

//                     if (files[cleanPath] !== undefined) {
//                         printed++;
//                         const content = files[cleanPath];
//                         console.log(
//                             `%c=== ${blockId} :: ${cleanPath} (${content.length.toLocaleString()} bytes) ===`,
//                             'color:#38bdf8;font-weight:bold;font-size:13px;padding:4px 0'
//                         );
//                         console.log(content);
//                     }
//                 } catch (e: any) {
//                     console.error(`Failed to inspect ${blockId}:`, e?.message);
//                 }
//             }

//             if (printed === 0) {
//                 console.warn(`[IDE-SAVE] File "${cleanPath}" not found in any code snapshot.`);
//             }
//         };

//         (window as any).__IDE_PRINT_MEMORY = () => {
//             const all = answersRef.current;
//             console.log('%c=== IN-MEMORY answers (React state) ===', 'color:#f59e0b;font-weight:bold;font-size:13px');
//             Object.entries(all).forEach(([blockId, v]: any) => {
//                 if (v?.snapshot) {
//                     printSnapshotContents(`MEMORY ${blockId}`, typeof v.snapshot === 'string' ? v.snapshot : JSON.stringify(v.snapshot));
//                 } else if (v?.codeData?.snapshot) {
//                     printSnapshotContents(`MEMORY ${blockId}.codeData`, typeof v.codeData.snapshot === 'string' ? v.codeData.snapshot : JSON.stringify(v.codeData.snapshot));
//                 } else if (v?.codeData?.storagePath) {
//                     console.log(
//                         `%cMEMORY ${blockId}.codeData — points to storage (${v.codeData.storagePath}), run __IDE_DUMP_STORAGE('${blockId}') to inspect`,
//                         'color:#94a3b8'
//                     );
//                 }
//             });
//         };

//         console.log(
//             '%c[IDE-SAVE] Console helpers ready:\n' +
//             '  __IDE_DUMP_FIRESTORE()   — inspect Firestore doc\n' +
//             '  __IDE_DUMP_STORAGE()     — fetch + print every saved code snapshot from Storage\n' +
//             '  __IDE_PRINT_FILE("/index.js")  — print one file in full\n' +
//             '  __IDE_PRINT_MEMORY()     — print current React state',
//             'color:#22c55e;font-weight:bold'
//         );
//         // eslint-disable-next-line react-hooks/exhaustive-deps
//     }, [submission?.id]);

//     const hasWorkplace = assessment?.blocks?.some((b: any) => b.type === 'qcto_workplace');
//     const hasLogbook = assessment?.blocks?.some((b: any) => b.type === 'logbook');
//     const hasKnowledgeBlocks = assessment?.blocks?.some((b: any) => ['mcq', 'text', 'task'].includes(b.type));
//     const isWorkplaceModule = (hasWorkplace || hasLogbook) && !hasKnowledgeBlocks;
//     const isRemediation = (submission?.attemptNumber || 1) > 1;

//     const isSECAM = Boolean(
//         submission?.isBootcamp ||
//         assessment?.isBootcamp ||
//         assessment?.framework === 'secam' ||
//         learnerProfile?.isBootcamp
//     );

//     const hasOverride = submission?.facilitatorOverride === true || submission?.hasOverride === true || submission?.overrideUnlock === true;

//     const needsRemediationGate = isRemediation && submission?.latestCoachingLog && !submission?.latestCoachingLog?.acknowledged && !isAppealUpheld && !hasOverride;
//     const isNotStarted = currentStatus === 'not_started';
//     const showGate = isNotStarted || needsRemediationGate;

//     const isGloballyLocked = isSubmitted || isAwaitingSignoff || isMissed || isViolation;
//     const isPracticalModule = assessment?.moduleType === 'practical' || assessment?.moduleType === 'workplace';

//     const isInvigilationEnabled = assessment?.requiresInvigilation !== undefined
//         ? assessment.requiresInvigilation
//         : !isPracticalModule;

//     const willBeProctored = isInvigilationEnabled && !isGloballyLocked;

//     const pendingTopics = useMemo(() => {
//         if (!submission || !moduleLogs) return [];

//         const possibleIds = [
//             learnerProfile?.id,
//             submission.learnerId,
//             submission.authUid,
//             user?.uid
//         ].filter(Boolean);

//         return moduleLogs.filter(log => {
//             const isAcknowledged = possibleIds.some(id => log.acknowledgedBy?.includes(id));
//             return !isAcknowledged;
//         });
//     }, [moduleLogs, submission, learnerProfile, user]);

//     const isFullyCompliant = pendingTopics.length === 0;

//     const isBlockVerified = (blockId: string) => {
//         const facGrade = submission?.grading?.facilitatorBreakdown?.[blockId];
//         return facGrade?.isCorrect === true || facGrade?.obsDeclaration === true;
//     };

//     const getSecureNow = useCallback(() => Date.now() + timeOffset, [timeOffset]);

//     const getAssessmentEndMs = useCallback(() => {
//         if (!assessment) return null;
//         const baseLimit = assessment.moduleInfo?.timeLimit || assessment.timeLimit || 0;
//         if (baseLimit <= 0) return null;

//         const extraTime = submission?.extraTimeGranted || 0;
//         const totalDurationMs = (baseLimit + extraTime) * 60 * 1000;

//         const isReattemptOrOverride = (submission?.attemptNumber || 1) > 1 || submission?.overrideUnlock === true || submission?.hasOverride === true;

//         if (assessment.isScheduled && assessment.scheduledDate && !isReattemptOrOverride) {
//             const scheduledEndMs = moment(assessment.scheduledDate).valueOf() + totalDurationMs;

//             if (submission?.startedAt) {
//                 const startMs = new Date(submission.startedAt).getTime();
//                 if (startMs > scheduledEndMs) {
//                     return startMs + totalDurationMs;
//                 }
//             }

//             return scheduledEndMs;
//         }

//         if (submission?.startedAt) {
//             const startMs = new Date(submission.startedAt).getTime();
//             return startMs + totalDurationMs;
//         }

//         return null;
//     }, [assessment, submission]);

//     useEffect(() => {
//         const checkSurveyStatus = async () => {
//             const activeSurveyId = assessment?.surveyId || submission?.surveyId;

//             if (!activeSurveyId || !submission?.id) {
//                 setIsSurveyCompleted(null);
//                 return;
//             }

//             const currentUid = auth.currentUser?.uid || user?.uid;
//             if (!currentUid) {
//                 setIsSurveyCompleted(false);
//                 return;
//             }

//             try {
//                 const qSpecific = query(
//                     collection(db, 'survey_responses'),
//                     where('surveyId', '==', activeSurveyId),
//                     where('learnerId', '==', currentUid),
//                     where('assessmentId', '==', assessmentId)
//                 );
//                 const snapSpecific = await getDocs(qSpecific);

//                 if (!snapSpecific.empty) {
//                     setIsSurveyCompleted(true);
//                 } else {
//                     const qSub = query(
//                         collection(db, 'survey_responses'),
//                         where('surveyId', '==', activeSurveyId),
//                         where('learnerId', '==', currentUid),
//                         where('submissionId', '==', submission.id)
//                     );
//                     const snapSub = await getDocs(qSub);
//                     setIsSurveyCompleted(!snapSub.empty);
//                 }
//             } catch (err: any) {
//                 console.warn("Survey status check bypassed for legacy compatibility:", err.message);
//                 setIsSurveyCompleted(false);
//             }
//         };

//         if (assessment && submission) {
//             checkSurveyStatus();
//         }
//     }, [assessment?.surveyId, submission?.surveyId, submission?.id, assessmentId, user?.uid]);

//     useEffect(() => {
//         const fetchOffset = async () => {
//             try {
//                 const res = await fetch(`https://timeapi.io/api/Time/current/zone?timeZone=UTC&nocache=${Date.now()}`, {
//                     cache: 'no-store',
//                     headers: {
//                         'Cache-Control': 'no-cache, no-store, must-revalidate',
//                         'Pragma': 'no-cache'
//                     }
//                 });

//                 if (!res.ok) throw new Error(`HTTP error! status: ${res.status}`);
//                 const data = await res.json();

//                 const secureUTCTime = new Date(data.dateTime + 'Z').getTime();
//                 const localTime = Date.now();
//                 const calculatedOffset = secureUTCTime - localTime;

//                 if (Math.abs(calculatedOffset) > 5 * 60 * 1000) {
//                     setTimeOffset(0);
//                 } else {
//                     setTimeOffset(calculatedOffset);
//                 }
//             } catch (err) {
//                 setTimeOffset(0);
//             }
//         };

//         fetchOffset();
//     }, []);

//     useEffect(() => {
//         if (employers.length === 0) fetchEmployers();
//         if (staff.length === 0) fetchStaff();
//         if (cohorts.length === 0) fetchCohorts();

//         const load = async () => {
//             const currentUid = auth.currentUser?.uid || user?.uid;
//             if (!currentUid || !assessmentId) return;

//             if (user?.role && user.role !== 'learner') {
//                 setIsAdminIntercept(true);
//                 setLoading(false);
//                 return;
//             }

//             try {
//                 const assSnap = await getDoc(doc(db, 'assessments', assessmentId));
//                 if (!assSnap.exists()) {
//                     toast.error('Assessment template not found.');
//                     setLoading(false);
//                     return;
//                 }
//                 const assData = assSnap.data();
//                 setAssessment(assData);

//                 let userProfile: any = {};
//                 const userDocSnap = await getDoc(doc(db, 'users', currentUid));
//                 if (userDocSnap.exists()) {
//                     userProfile = { id: userDocSnap.id, ...userDocSnap.data() };
//                 }
//                 setLearnerProfile(userProfile);

//                 let targetLearnerId = currentUid;
//                 let learnerCohortId: string | null = null;
//                 let validEnrollmentId: string | null = null;

//                 if (user?.role === 'learner') {
//                     try {
//                         const enrolQ = query(
//                             collection(db, 'enrollments'),
//                             where('authUid', '==', currentUid),
//                             where('status', '==', 'active')
//                         );
//                         const enrolSnap = await getDocs(enrolQ);
//                         if (!enrolSnap.empty) {
//                             const enrolData = enrolSnap.docs[0].data();
//                             validEnrollmentId = enrolSnap.docs[0].id;
//                             targetLearnerId = enrolData.learnerId || enrolData.id || currentUid;
//                             learnerCohortId = enrolData.cohortId;
//                         }
//                     } catch (e) {
//                         console.warn("Enrollment lookup failed:", e);
//                     }
//                 }

//                 let activeSub: any = null;
//                 try {
//                     const subQuery1 = query(
//                         collection(db, 'learner_submissions'),
//                         where('assessmentId', '==', assessmentId),
//                         where('authUid', '==', currentUid)
//                     );
//                     const subSnap1 = await getDocs(subQuery1);
//                     if (!subSnap1.empty) {
//                         activeSub = subSnap1.docs
//                             .map(d => ({ id: d.id, ...d.data() }))
//                             .sort((a: any, b: any) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime())[0];
//                     } else {
//                         const subQueryLegacy = query(
//                             collection(db, 'learner_submissions'),
//                             where('assessmentId', '==', assessmentId),
//                             where('learnerId', '==', targetLearnerId)
//                         );
//                         const subSnapLegacy = await getDocs(subQueryLegacy);
//                         if (!subSnapLegacy.empty) {
//                             activeSub = subSnapLegacy.docs
//                                 .map(d => ({ id: d.id, ...d.data() }))
//                                 .sort((a: any, b: any) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime())[0];
//                         }
//                     }
//                 } catch (qErr) {
//                     console.warn("Primary submission query failed:", qErr);
//                 }

//                 if (!activeSub && user?.role === 'learner') {
//                     const fallbackCohortId = learnerCohortId || assData.cohortId || (assData.cohortIds && assData.cohortIds[0]) || 'unassigned';
//                     const isLive = ['active', 'scheduled', 'upcoming', 'published'].includes(assData.status);
//                     if (isLive) {
//                         const sid = `${fallbackCohortId}_${targetLearnerId}_${assessmentId}`;
//                         const newSub = {
//                             learnerId: targetLearnerId,
//                             enrollmentId: validEnrollmentId || "",
//                             authUid: currentUid,
//                             qualificationName: userProfile.qualification?.name || "",
//                             assessmentId: assessmentId,
//                             cohortId: fallbackCohortId,
//                             title: assData.title,
//                             type: assData.type || 'formative',
//                             moduleType: assData.moduleType || 'knowledge',
//                             status: assData.status === 'upcoming' ? 'upcoming' : 'not_started',
//                             assignedAt: new Date().toISOString(),
//                             marks: 0,
//                             totalMarks: assData.totalMarks || 0,
//                             moduleNumber: assData.moduleInfo?.moduleNumber || "",
//                             timeLimit: assData.moduleInfo?.timeLimit || assData.timeLimit || 0,
//                             isScheduled: assData.isScheduled || assData.status === 'scheduled' || false,
//                             scheduledDate: assData.scheduledDate || null,
//                             createdAt: new Date().toISOString(),
//                             createdBy: "System_Player_AutoHydration"
//                         };
//                         await setDoc(doc(db, "learner_submissions", sid), newSub);
//                         activeSub = { id: sid, ...newSub };
//                     }
//                 }

//                 if (activeSub) {
//                     setSubmission(activeSub);
//                     setAnswers(activeSub.answers || {});
//                     answersRef.current = activeSub.answers || {};

//                     // 🔍 DEBUG: what Firestore actually returned for this submission
//                     const answerKeys = Object.keys(activeSub.answers || {});
//                     const codeKeys = answerKeys.filter(k => {
//                         const v = activeSub.answers[k];
//                         return v && typeof v === 'object' && (v.snapshot || v.storagePath || v.codeData);
//                     });
//                     if (activeSub.enrollmentId) {
//                         const e = await getDoc(doc(db, 'enrollments', activeSub.enrollmentId));
//                         if (e.exists()) setLearnerEnrollment(e.data());
//                     }
//                     if (activeSub.grading?.gradedBy) {
//                         const s = await getDoc(doc(db, 'users', activeSub.grading.gradedBy));
//                         if (s.exists()) setAssessorProfile(s.data());
//                     }
//                     if (activeSub.moderation?.moderatedBy) {
//                         const s = await getDoc(doc(db, 'users', activeSub.moderation.moderatedBy));
//                         if (s.exists()) setModeratorProfile(s.data());
//                     }
//                     const facId = activeSub.latestCoachingLog?.facilitatorId || activeSub.grading?.facilitatorId;
//                     if (facId) {
//                         const s = await getDoc(doc(db, 'users', facId));
//                         if (s.exists()) setFacilitatorProfile(s.data());
//                     }
//                 } else {
//                     toast.error('Assessment unavailable. It may not be published yet.');
//                 }
//             } catch (err) {
//                 console.error("Fatal error loading assessment data:", err);
//                 toast.error('Failed to load assessment data.');
//             } finally {
//                 setLoading(false);
//             }
//         };

//         load();
//     }, [assessmentId, user?.uid]);

//     // REAL-TIME SUBMISSION LISTENER
//     useEffect(() => {
//         const currentUid = auth.currentUser?.uid || user?.uid;
//         if (!currentUid || !assessmentId) return;

//         const q = query(
//             collection(db, 'learner_submissions'),
//             where('assessmentId', '==', assessmentId),
//             where('authUid', '==', currentUid)
//         );

//         const unsub = onSnapshot(q, (snap) => {
//             if (!snap.empty) {
//                 const activeSub: any = snap.docs
//                     .map(d => ({ id: d.id, ...d.data() }))
//                     .sort((a: any, b: any) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime())[0];

//                 const answerKeys = activeSub?.answers ? Object.keys(activeSub.answers) : [];
//                 const codeBearingKeys = answerKeys.filter(k => {
//                     const v = activeSub.answers[k];
//                     return v && typeof v === 'object' && (v.snapshot || v.storagePath || v.codeData);
//                 });

//                 setSubmission((prev: any) => {
//                     const changed = !prev || JSON.stringify(prev) !== JSON.stringify(activeSub);
//                     if (changed) {
//                         return activeSub;
//                     }
//                     return prev;
//                 });
//             }
//         }, (err) => {
//             console.warn("Real-time submission listener handled error:", err.message);
//         });

//         return () => unsub();
//     }, [user?.uid, assessmentId]);

//     // SUMMATIVE COMPLIANCE & FORMATIVE CHECK LISTENER
//     useEffect(() => {
//         const currentUid = auth.currentUser?.uid || user?.uid;
//         if (!submission || !currentUid || !submission.cohortId || !submission.moduleNumber) return;

//         const _isSummative = submission.type?.toLowerCase().includes('summative');
//         if (_isSummative) {
//             const logsQ = query(
//                 collection(db, 'curriculum_logs'),
//                 where('cohortId', '==', submission.cohortId),
//                 where('moduleCode', '==', submission.moduleNumber)
//             );

//             const unsubLogs = onSnapshot(logsQ, (snap) => {
//                 setModuleLogs(snap.docs.map(d => ({ id: d.id, ...d.data() })));
//             }, (err) => {
//                 console.warn("Curriculum logs snapshot handled error:", err.message);
//             });

//             const formQ = query(
//                 collection(db, 'learner_submissions'),
//                 where('authUid', '==', currentUid),
//                 where('moduleNumber', '==', submission.moduleNumber),
//                 where('competency', '==', 'C'),
//                 where('status', 'in', ['graded', 'moderated', 'appealed'])
//             );

//             const unsubForm = onSnapshot(formQ, (snap) => {
//                 setPassedFormative(!snap.empty);
//             }, (err) => {
//                 console.warn("Formative status check handled error:", err.message);
//             });

//             return () => { unsubLogs(); unsubForm(); };
//         }
//     }, [submission?.id, user?.uid, submission?.type, submission?.cohortId, submission?.moduleNumber]);

//     useEffect(() => {
//         if (assessment?.scheduledDate && !isSubmitted && !isAdminIntercept && !submission?.overrideUnlock && !isMissed && !isViolation) {
//             const interval = setInterval(() => {
//                 const startTime = moment(assessment.scheduledDate).valueOf();
//                 const now = getSecureNow();
//                 const difference = startTime - now;
//                 if (difference <= 0) {
//                     setTimeToStart(0);
//                     clearInterval(interval);
//                 } else {
//                     setTimeToStart(difference);
//                 }
//             }, 1000);
//             return () => clearInterval(interval);
//         }
//     }, [assessment?.scheduledDate, isSubmitted, isAdminIntercept, submission?.overrideUnlock, isMissed, isViolation, getSecureNow]);

//     const isReattemptOrOverride = (submission?.attemptNumber || 1) > 1 || submission?.overrideUnlock === true || submission?.hasOverride === true;
//     const isScheduledLocked = assessment?.scheduledDate && moment(assessment.scheduledDate).valueOf() > getSecureNow() && !isSubmitted && !isAdminIntercept && !isReattemptOrOverride && !isMissed && !isViolation;

//     useEffect(() => {
//         const isReattemptOrOverride = (submission?.attemptNumber || 1) > 1 || submission?.overrideUnlock === true || submission?.hasOverride === true;

//         if (isNotStarted && assessment?.isScheduled && assessment?.scheduledDate && !isReattemptOrOverride && !isViolation) {
//             const initialEndMs = getAssessmentEndMs();
//             if (initialEndMs && playerMountTimeRef.current > initialEndMs) {
//                 return;
//             }

//             const interval = setInterval(() => {
//                 const endMs = getAssessmentEndMs();
//                 if (endMs && getSecureNow() >= endMs) {
//                     updateDoc(doc(db, 'learner_submissions', submission.id), {
//                         status: 'missed',
//                         systemNote: `Auto-swept by frontend player: Learner failed to start within the allotted timeframe.`
//                     }).catch(() => { });
//                     setSubmission((prev: any) => ({ ...prev, status: 'missed' }));
//                     clearInterval(interval);
//                 }
//             }, 10000);
//             return () => clearInterval(interval);
//         }
//     }, [isNotStarted, assessment, submission, isViolation, getAssessmentEndMs, getSecureNow]);

//     useEffect(() => {
//         if (!assessment || !submission || isPracticalModule || isGloballyLocked || showGate || isMissed || isViolation || currentStatus !== 'in_progress') return;

//         const updateTimer = () => {
//             const now = getSecureNow();
//             const endMs = getAssessmentEndMs();
//             if (endMs) {
//                 const calculatedLeft = Math.max(0, Math.floor((endMs - now) / 1000));
//                 setTimeLeft(calculatedLeft);

//                 if (calculatedLeft <= 0) {
//                     toast.error("Time is up! Auto-submitting.");
//                     setAnswers(latestAnswers => {
//                         if (submission?.id) {
//                             forceAutoSubmit(submission.id, latestAnswers);
//                         }
//                         return latestAnswers;
//                     });
//                 }
//             }
//         };

//         updateTimer();
//         const id = setInterval(updateTimer, 1000);
//         return () => clearInterval(id);
//     }, [isGloballyLocked, showGate, isPracticalModule, isMissed, isViolation, currentStatus, assessment, submission, getAssessmentEndMs, getSecureNow]);

//     useEffect(() => {
//         const fetchApprovedLogs = async () => {
//             const currentUid = auth.currentUser?.uid || user?.uid;
//             if (!currentUid || assessment?.moduleType !== 'workplace' || !assessment?.id) {
//                 setLogsLoading(false);
//                 return;
//             }
//             try {
//                 setLogsLoading(true);
//                 const logsRef = collection(db, 'workplace_logs');
//                 const q = query(
//                     logsRef,
//                     where('learnerId', '==', currentUid),
//                     where('moduleId', '==', assessment.id),
//                     where('status', '==', 'Approved')
//                 );
//                 const snapshot = await getDocs(q);
//                 const fetchedLogs = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
//                 setApprovedLogs(fetchedLogs);
//             } catch (error: any) {
//                 console.warn('Error fetching approved workplace logs:', error.message);
//             } finally {
//                 setLogsLoading(false);
//             }
//         };
//         fetchApprovedLogs();
//     }, [user?.uid, assessment?.id, assessment?.moduleType]);

//     // LEGACY & MULTI-TIER GRADING RESOLVER
//     const getBlockGrading = (blockId: string) => {
//         const g = submission?.grading || {};
//         const m = submission?.moderation || {};
//         const mLayer = m.breakdown?.[blockId] || {};
//         const aLayer = g.assessorBreakdown?.[blockId] || {};
//         const fLayer = g.facilitatorBreakdown?.[blockId] || {};
//         const legacyLayer = g.breakdown?.[blockId] || {};

//         let activeLayer = fLayer || legacyLayer || {};
//         const hasAssessorMarks = !!g.assessorBreakdown?.[blockId];

//         if (isAssDone || hasAssessorMarks) {
//             activeLayer = aLayer;
//         }
//         if (isModDone || m.breakdown?.[blockId]) {
//             activeLayer = mLayer;
//         }

//         return {
//             score: activeLayer?.score !== undefined ? activeLayer.score : legacyLayer?.score,
//             isCorrect: activeLayer?.isCorrect !== undefined ? activeLayer.isCorrect : legacyLayer?.isCorrect,
//             facIsCorrect: isSummative ? undefined : (fLayer?.isCorrect !== undefined ? fLayer.isCorrect : legacyLayer?.isCorrect),
//             assIsCorrect: aLayer?.isCorrect,
//             modIsCorrect: mLayer?.isCorrect,
//             feedback: activeLayer?.feedback || legacyLayer?.feedback || '',
//             facFeedback: isSummative ? '' : (fLayer?.feedback || legacyLayer?.feedback || ''),
//             assFeedback: aLayer?.feedback || '',
//             modFeedback: mLayer?.feedback || '',
//             criteriaResults: activeLayer?.criteriaResults || fLayer?.criteriaResults || legacyLayer?.criteriaResults || [],
//         };
//     };

//     let grandTotalAwarded = 0;
//     let grandTotalMax = 0;
//     const sectionTotals: Record<string, { total: number; awarded: number }> = {};
//     let currentSectionId = '';

//     if (assessment?.blocks) {
//         assessment.blocks.forEach((block: any) => {
//             if (block.type === 'section') {
//                 currentSectionId = block.id;
//                 sectionTotals[currentSectionId] = { total: 0, awarded: 0 };
//             } else if (['mcq', 'text', 'task', 'checklist', 'logbook', 'qcto_workplace'].includes(block.type)) {
//                 const { score } = getBlockGrading(block.id);
//                 const maxMarks = Number(block.marks) || 0;
//                 const awarded = Number(score) || 0;
//                 grandTotalMax += maxMarks;

//                 if (score !== undefined && score !== null) {
//                     grandTotalAwarded += awarded;
//                 }

//                 if (currentSectionId) {
//                     sectionTotals[currentSectionId].total += maxMarks;
//                     if (score !== undefined && score !== null) {
//                         sectionTotals[currentSectionId].awarded += awarded;
//                     }
//                 }
//             }
//         });
//     }
//     const grandTotalPct = grandTotalMax > 0 ? Math.round((grandTotalAwarded / grandTotalMax) * 100) : 0;
//     const savedFacRole = submission?.grading?.facilitatorRole || null;

//     const getCompetencyStatus = () => {
//         if (!isAssDone) return null;

//         if (isRemediation && !isGloballyLocked) return null;

//         const passPct = assessment?.passPercentage || 80;
//         const passDecimal = passPct / 100;

//         const compStr = (submission?.competency || submission?.overallCompetency || submission?.outcome || '').toString().toLowerCase();

//         let isCompetent = compStr === 'c' || compStr === 'competent' || compStr === 'hc' || compStr === '4' || compStr === '3';

//         if (!isWorkplaceModule && !isCompetent && grandTotalAwarded !== undefined && (assessment?.totalMarks || grandTotalMax)) {
//             isCompetent = grandTotalAwarded >= (assessment?.totalMarks || grandTotalMax) * passDecimal;
//         }

//         return {
//             label: isCompetent ? 'Competent (C)' : 'Not Yet Competent (NYC)',
//             color: isModDone ? 'var(--mlab-green)' : 'var(--mlab-red)',
//             subtext: isModDone ? 'Final Results Verified & Endorsed.' : isCompetent ? 'Result pending internal moderation sign-off.' : 'Remediation may be required.',
//             score: isWorkplaceModule ? undefined : grandTotalAwarded,
//             percentage: grandTotalPct,
//             isCompetent,
//         };
//     };

//     const outcome = getCompetencyStatus();

//     const handleStartAssessment = async () => {
//         if (!startDeclarationChecked || (needsRemediationGate && !coachingAckChecked) || isViolation) return;
//         setIsStarting(true);
//         setSaving(true);

//         let t = new Date(getSecureNow()).toISOString();

//         try {
//             const functions = getFunctions();
//             const startFn = httpsCallable(functions, 'startAssessment');

//             try {
//                 const res = await startFn({
//                     submissionId: submission.id,
//                     assessmentId: assessmentId,
//                     learnerId: learnerProfile?.id || user?.uid || submission?.authUid || submission?.learnerId,
//                     cohortId: submission.cohortId
//                 });
//                 const data = res.data as any;
//                 if (data?.startedAt) t = data.startedAt;
//             } catch (cfErr: any) {
//                 if (cfErr?.code === 'functions/failed-precondition' || cfErr?.code === 'functions/permission-denied') {
//                     throw cfErr;
//                 }
//                 console.warn("Cloud function fallback triggered:", cfErr.message);
//             }

//             let isLateSubmission = false;
//             if (assessment.isScheduled && assessment.scheduledDate) {
//                 const baseLimit = assessment.moduleInfo?.timeLimit || assessment.timeLimit || 0;
//                 const scheduledEndMs = moment(assessment.scheduledDate).valueOf() + (baseLimit * 60 * 1000);

//                 if (new Date(t).getTime() > scheduledEndMs) {
//                     isLateSubmission = true;
//                 }
//             }

//             let payload: any = {
//                 status: 'in_progress',
//                 startedAt: t
//             };

//             if (isLateSubmission) {
//                 payload.isLateSubmission = true;
//                 payload.lateStartDetails = {
//                     acknowledgedLateStartAt: t,
//                     reason: submission?.systemNote || submission?.overrideReason || 'System Override: Late Access Granted'
//                 };
//             }

//             if (needsRemediationGate) {
//                 payload['latestCoachingLog.acknowledged'] = true;
//                 payload['latestCoachingLog.acknowledgedAt'] = t;
//                 payload['latestCoachingLog.learnerSignatureUrl'] = learnerProfile?.signatureUrl || null;
//             }

//             await updateDoc(doc(db, 'learner_submissions', submission.id), payload);

//             setSubmission((p: any) => ({
//                 ...p,
//                 status: 'in_progress',
//                 startedAt: t,
//                 isLateSubmission: payload.isLateSubmission || p.isLateSubmission,
//                 lateStartDetails: payload.lateStartDetails || p.lateStartDetails,
//                 latestCoachingLog: p.latestCoachingLog && needsRemediationGate
//                     ? { ...p.latestCoachingLog, acknowledged: true, acknowledgedAt: t, learnerSignatureUrl: learnerProfile?.signatureUrl }
//                     : p.latestCoachingLog
//             }));

//             try {
//                 const analytics = getAnalytics();
//                 logEvent(analytics, 'start_assessment', {
//                     assessment_id: assessmentId,
//                     assessment_title: assessment?.title || '',
//                     cohort_id: submission?.cohortId || '',
//                     learner_id: user?.uid || '',
//                     attempt_number: submission?.attemptNumber || 1,
//                     is_late_submission: isLateSubmission
//                 });
//             } catch (e) { /* Analytics blocked */ }

//             const timeLim = assessment.moduleInfo?.timeLimit || assessment.timeLimit || 0;
//             if (!isPracticalModule && timeLim > 0) {
//                 const extraTime = submission?.extraTimeGranted || 0;
//                 const totalDurationSecs = (timeLim + extraTime) * 60;
//                 let calculatedLeft = totalDurationSecs;

//                 const isReattemptOrOverride = (submission?.attemptNumber || 1) > 1 || submission?.overrideUnlock === true || submission?.hasOverride === true;

//                 if (assessment.isScheduled && assessment.scheduledDate && !isReattemptOrOverride) {
//                     const scheduledEndMs = moment(assessment.scheduledDate).valueOf() + (totalDurationSecs * 1000);
//                     const actualStartMs = new Date(t).getTime();

//                     if (actualStartMs < scheduledEndMs) {
//                         calculatedLeft = Math.max(0, Math.floor((scheduledEndMs - getSecureNow()) / 1000));
//                     }
//                 }

//                 setTimeLeft(calculatedLeft);
//             }
//         } catch (err: any) {
//             toast.error(err.message || 'Failed to start assessment. Please check compliance.');
//         } finally {
//             setSaving(false);
//             setIsStarting(false);
//         }
//     };

//     // ═════════════════════════════════════════════════════════════════════════
//     // FIX: triggerAutoSave must read answersRef.current at FIRE TIME, not at
//     // schedule time. Otherwise it overwrites any code the IDE saved during the
//     // 1200ms debounce window — which is exactly why code disappears on reload.
//     //
//     // 🔍 DEBUG: also wraps the write with before/after Firestore reads so you
//     // can diff what was there → what we sent → what landed.
//     // ═════════════════════════════════════════════════════════════════════════
//     const triggerAutoSave = (newAnswers: any) => {
//         if (currentStatus !== 'in_progress') {
//             return;
//         }
//         if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current);
//         setSaving(true);
//         saveTimeoutRef.current = setTimeout(async () => {
//             if (!submission?.id) return;
//             try {
//                 // 🚀 Read the LATEST answers at fire time so we never overwrite
//                 // a concurrent saveCodeSnapshot() that ran during the debounce window.
//                 const latestAnswers = answersRef.current;

//                 // 🔍 DEBUG: full picture BEFORE the wholesale write
//                 let firestoreAnswersBefore: any = null;
//                 try {
//                     const snapBefore = await getDoc(doc(db, 'learner_submissions', submission.id));
//                     firestoreAnswersBefore = snapBefore.exists()
//                         ? summarizeAllAnswersForDebug(snapBefore.data()?.answers)
//                         : { exists: false, reason: 'doc not found' };
//                 } catch (e: any) {
//                     firestoreAnswersBefore = { error: e?.message || String(e), code: e?.code };
//                 }

//                 const t0 = performance.now();
//                 await updateDoc(doc(db, 'learner_submissions', submission.id), {
//                     answers: latestAnswers,
//                     lastSavedAt: new Date(getSecureNow()).toISOString(),
//                 });

//                 // 🔍 DEBUG: full picture AFTER the wholesale write
//                 let firestoreAnswersAfter: any = null;
//                 try {
//                     const snapAfter = await getDoc(doc(db, 'learner_submissions', submission.id));
//                     firestoreAnswersAfter = snapAfter.exists()
//                         ? summarizeAllAnswersForDebug(snapAfter.data()?.answers)
//                         : { exists: false, reason: 'doc not found' };
//                 } catch (e: any) {
//                     firestoreAnswersAfter = { error: e?.message || String(e), code: e?.code };
//                 }


//             } catch (err: any) {
//                 toast.error('Auto-save failed.');
//             } finally {
//                 setSaving(false);
//             }
//         }, 1200);
//     };

//     const SNAPSHOT_INLINE_LIMIT = 200_000;

//     // ═════════════════════════════════════════════════════════════════════════
//     // UNIFIED CODE SNAPSHOT SAVE
//     //   • standalone `code_sandbox` → merge at top level, preserve resourceLinks
//     //   • `task` block IDE          → wrap under `codeData`
//     //   • `checklist`/`qcto` IDE    → wrap under `nestedKey.codeData`
//     // Throws on failure so flushSave's .catch() keeps dirty=true and retries.
//     //
//     // 🔍 DEBUG: also wraps the write with before/after Firestore reads so you
//     // can diff what was there → what we sent → what landed.
//     // ═════════════════════════════════════════════════════════════════════════
//     type CodeSaveTarget = { nestedKey?: string; wrapInCodeData?: boolean };

//     const saveCodeSnapshot = useCallback(async (
//         blockId: string,
//         snapshot: any,
//         dependencies?: Record<string, string>,
//         immediate?: boolean,
//         target?: CodeSaveTarget,
//     ) => {
//         const snapshotBytes = typeof snapshot === 'string' ? snapshot.length : JSON.stringify(snapshot || '').length;

//         // 🔍 Print the ACTUAL source files being saved
//         printSnapshotContents(
//             `💾 SAVING ${blockId}${target?.nestedKey ? `.${target.nestedKey}` : ''}${target?.wrapInCodeData ? '.codeData' : ''}`,
//             typeof snapshot === 'string' ? snapshot : JSON.stringify(snapshot),
//         );

//         if (!submission?.id) {
//             throw new Error('Save skipped: no submission id');
//         }
//         if (currentStatus !== 'in_progress') {
//             throw new Error(`Save skipped: status=${currentStatus}`);
//         }

//         const mapKey = target?.nestedKey ? `${blockId}_${target.nestedKey}` : blockId;
//         setCodeSnapshots(prev => ({ ...prev, [mapKey]: snapshot }));

//         setSaving(true);
//         try {
//             const now = new Date().toISOString();
//             let payload: any;

//             if (typeof snapshot === 'string' && snapshot.length > SNAPSHOT_INLINE_LIMIT) {
//                 const path = `code_snapshots/${submission.id}/${mapKey}.json`;
//                 await uploadString(fbStorageRef(getStorage(), path), snapshot);
//                 payload = { storagePath: path, dependencies: dependencies || {}, lastSavedAt: now };
//             } else {
//                 payload = { snapshot, dependencies: dependencies || {}, lastSavedAt: now };
//             }

//             const prev = answersRef.current[blockId];
//             const base = prev && typeof prev === 'object' && !Array.isArray(prev) ? prev : {};

//             let finalBlockAns: any;
//             if (target?.nestedKey) {
//                 const nk = target.nestedKey;
//                 const prevNested = base[nk] && typeof base[nk] === 'object' ? base[nk] : {};
//                 finalBlockAns = { ...base, [nk]: { ...prevNested, codeData: payload } };
//             } else if (target?.wrapInCodeData) {
//                 finalBlockAns = { ...base, codeData: payload };
//             } else {
//                 const { snapshot: _s, storagePath: _p, codeData: _c, ...rest } = base as any;
//                 finalBlockAns = { ...rest, ...payload };
//             }

//             // 🔍 DEBUG: read Firestore BEFORE the write to see what's actually there
//             let firestoreBefore: any = null;
//             try {
//                 const snapBefore = await getDoc(doc(db, 'learner_submissions', submission.id));
//                 firestoreBefore = snapBefore.exists()
//                     ? summarizeAnswerForDebug(snapBefore.data()?.answers?.[blockId])
//                     : { exists: false, reason: 'doc not found' };
//             } catch (e: any) {
//                 firestoreBefore = { error: e?.message || String(e), code: e?.code };
//             }


//             // 🔑 CRITICAL: update answersRef BEFORE await so any concurrently
//             // scheduled triggerAutoSave reads the fresh answer (with code).
//             const updatedAnswers = { ...answersRef.current, [blockId]: finalBlockAns };
//             answersRef.current = updatedAnswers;
//             setAnswers(updatedAnswers);

//             const t0 = performance.now();
//             await updateDoc(doc(db, 'learner_submissions', submission.id), {
//                 [`answers.${blockId}`]: finalBlockAns,
//                 lastSavedAt: now,
//             });

//             // 🔍 DEBUG: read Firestore AFTER the write to verify what landed
//             let firestoreAfter: any = null;
//             try {
//                 const snapAfter = await getDoc(doc(db, 'learner_submissions', submission.id));
//                 firestoreAfter = snapAfter.exists()
//                     ? summarizeAnswerForDebug(snapAfter.data()?.answers?.[blockId])
//                     : { exists: false, reason: 'doc not found' };
//             } catch (e: any) {
//                 firestoreAfter = { error: e?.message || String(e), code: e?.code };
//             }
//         } catch (err: any) {
//             console.error(`Failed to save code for block [${blockId}]:`, err);
//             toast.error('Failed to save your code changes.');
//             throw err;
//         } finally {
//             setSaving(false);
//         }
//     }, [submission?.id, currentStatus, toast]);

//     const handleAnswerChange = (blockId: string, value: any) => {
//         if (isGloballyLocked || isBlockVerified(blockId) || currentStatus !== 'in_progress') return;
//         setAnswers(p => { const n = { ...p, [blockId]: value }; answersRef.current = n; triggerAutoSave(n); return n; });
//     };
//     const handleTaskAnswerChange = (blockId: string, field: string, value: any) => {
//         if (isGloballyLocked || isBlockVerified(blockId) || currentStatus !== 'in_progress') return;
//         setAnswers(p => {
//             const existing = typeof p[blockId] === 'string' ? { text: p[blockId] } : (p[blockId] || {});
//             const n = { ...p, [blockId]: { ...existing, [field]: value } };
//             answersRef.current = n;
//             triggerAutoSave(n);
//             return n;
//         });
//     };
//     const handleNestedAnswerChange = (blockId: string, nestedKey: string, field: string, value: any) => {
//         if (isGloballyLocked || isBlockVerified(blockId) || currentStatus !== 'in_progress') return;
//         setAnswers(p => {
//             const blockAns = typeof p[blockId] === 'object' ? (p[blockId] || {}) : {};
//             const raw = blockAns[nestedKey];
//             const itemAns = typeof raw === 'string' ? { text: raw } : (raw || {});
//             const n = { ...p, [blockId]: { ...blockAns, [nestedKey]: { ...itemAns, [field]: value } } };
//             answersRef.current = n;
//             triggerAutoSave(n); return n;
//         });
//     };

//     const handleFileUpload = (file: File, blockId: string, nestedKey?: string) => {
//         if (!file || isGloballyLocked || isBlockVerified(blockId) || currentStatus !== 'in_progress') return;
//         const pKey = nestedKey ? `${blockId}_${nestedKey}` : blockId;
//         setUploadProgress(p => ({ ...p, [pKey]: 0 }));
//         setSaving(true);
//         toast.info(`Uploading ${file.name}…`);
//         try {
//             const storage = getStorage();
//             const ref = fbStorageRef(storage, `evidence/${submission.id}/${blockId}_${Date.now()}_${file.name}`);
//             const task = uploadBytesResumable(ref, file);
//             task.on('state_changed',
//                 snap => setUploadProgress(p => ({ ...p, [pKey]: Math.round((snap.bytesTransferred / snap.totalBytes) * 100) })),
//                 err => {
//                     console.error("Firebase Storage Upload Error:", err);
//                     toast.error(`Upload failed: ${err.message}. Please try again.`);
//                     if (nestedKey) handleNestedAnswerChange(blockId, nestedKey, 'uploadUrl', '');
//                     else handleTaskAnswerChange(blockId, 'uploadUrl', '');
//                     setUploadProgress(p => { const n = { ...p }; delete n[pKey]; return n; });
//                     setSaving(false);
//                 },
//                 async () => {
//                     const url = await getDownloadURL(task.snapshot.ref);
//                     if (nestedKey) handleNestedAnswerChange(blockId, nestedKey, 'uploadUrl', url);
//                     else handleTaskAnswerChange(blockId, 'uploadUrl', url);
//                     toast.success(`Uploaded: ${file.name}`);
//                     setUploadProgress(p => { const n = { ...p }; delete n[pKey]; return n; });
//                     setSaving(false);
//                 }
//             );
//         } catch (err: any) {
//             toast.error(`Upload failed: ${err.message}`);
//             setUploadProgress(p => { const n = { ...p }; delete n[pKey]; return n; });
//             setSaving(false);
//         }
//     };

//     const forceAutoSubmit = async (subId: string, currentAnswers: any) => {
//         const st = String(submission?.status || '').toLowerCase();
//         if (st !== 'in_progress') return;

//         setSaving(true);
//         const t = new Date(getSecureNow()).toISOString();
//         const activeSurveyId = assessment?.surveyId || submission?.surveyId;

//         try {
//             await runTransaction(db, async (transaction) => {
//                 const subRef = doc(db, 'learner_submissions', subId);
//                 const subSnap = await transaction.get(subRef);
//                 if (!subSnap.exists()) return;

//                 const currentStatus = String(subSnap.data().status || '').toLowerCase();
//                 if (['submitted', 'facilitator_reviewed', 'graded', 'moderated', 'appealed', 'missed', 'violation', 'terminated'].includes(currentStatus)) {
//                     return;
//                 }

//                 transaction.update(subRef, {
//                     answers: currentAnswers,
//                     status: 'submitted',
//                     submittedAt: t,
//                     autoSubmitted: true,
//                     learnerDeclaration: {
//                         agreed: true,
//                         timestamp: t,
//                         learnerName: learnerProfile?.fullName || user?.fullName || 'Unknown',
//                         learnerIdNumber: learnerProfile?.idNumber || 'Unknown',
//                         signatureUrl: learnerProfile?.signatureUrl || null
//                     },
//                 });
//             });

//             try {
//                 const analytics = getAnalytics();
//                 logEvent(analytics, 'submit_assessment', {
//                     assessment_id: assessmentId,
//                     assessment_title: assessment?.title || '',
//                     cohort_id: submission?.cohortId || '',
//                     learner_id: user?.uid || '',
//                     attempt_number: submission?.attemptNumber || 1,
//                     is_auto_submit: true
//                 });
//             } catch (e) { /* Analytics blocked */ }

//             toast.success("Time's up! Auto-submitted.");

//             if (activeSurveyId) {
//                 setShowSurveyModal(true);
//             } else {
//                 safeNavigateBack();
//             }
//         } catch (e) {
//             console.error("Auto-submit transaction failed:", e);
//         } finally {
//             setSaving(false);
//         }
//     };

//     const validateChecklistEvidence = () => {
//         try {
//             for (const block of assessment?.blocks || []) {
//                 if (block.type === 'checklist' && block.requireEvidencePerCriterion !== false) {
//                     for (let i = 0; i < (block.criteria?.length || 0); i++) {
//                         const raw = answers?.[block.id]?.[`evidence_${i}`];
//                         const ev = typeof raw === 'string' ? { text: raw } : (raw || {});
//                         const textClean = typeof ev?.text === 'string' ? ev.text.replace(/<[^>]*>?/gm, '').trim() : '';
//                         const has = !!(textClean || ev?.url?.trim() || ev?.code?.trim() || ev?.uploadUrl?.trim());

//                         if (!has) {
//                             return { valid: false, message: `Please provide evidence for task ${i + 1} in "${block.title || 'Checklist'}".` };
//                         }
//                     }
//                 }
//                 if (block.type === 'qcto_workplace') {
//                     const bAns = answers?.[block.id] || {};
//                     for (const wa of block.workActivities || []) {
//                         if (!bAns[`wa_${wa.id}_declaration`]) {
//                             return { valid: false, message: `Please sign the declaration for Work Activity ${wa.code}.` };
//                         }
//                         for (const se of wa.evidenceItems || []) {
//                             const ev = bAns[`se_${se.id}`] || {};
//                             const textClean = typeof ev?.text === 'string' ? ev.text.replace(/<[^>]*>?/gm, '').trim() : '';
//                             const has = !!(textClean || ev?.url?.trim() || ev?.uploadUrl?.trim());
//                             if (!has) {
//                                 return { valid: false, message: `Please provide evidence for ${se.code} in ${wa.code}.` };
//                             }
//                         }
//                     }
//                 }
//             }
//             return { valid: true };
//         } catch (err) {
//             return { valid: true };
//         }
//     };

//     const triggerSubmitConfirm = () => {
//         if (isViolation) return;
//         if (!declarationChecked) {
//             toast.warning('Please check the "Learner Final Declaration" box before submitting.');
//             return;
//         }

//         if (Object.keys(uploadProgress).length > 0) {
//             toast.warning("Files are currently uploading. Please wait until uploads complete.");
//             return;
//         }

//         if (assessment?.moduleType === 'workplace' && !isSECAM) {
//             const workplaceBlocks = assessment?.blocks?.filter((b: any) => b.type === 'qcto_workplace') || [];
//             for (const block of workplaceBlocks) {
//                 for (const wa of block.workActivities || []) {
//                     const hasApprovedLog = (approvedLogs || []).some(log => log.workActivityId === wa.id);
//                     if (!hasApprovedLog) {
//                         toast.error(`Missing approved log for Work Activity: ${wa.code}. You cannot submit until your mentor approves this task.`);
//                         return;
//                     }
//                 }
//             }
//         }

//         if (isAwaitingSignoff || isPracticalModule) {
//             const chk = validateChecklistEvidence() as any;
//             if (!chk.valid) {
//                 toast.warning(chk.message);
//                 return;
//             }
//         }

//         setShowSubmitConfirm(true);
//     };

//     const executeSubmit = async () => {
//         if (isViolation) return;
//         setShowSubmitConfirm(false);
//         setSaving(true);

//         const activeVMs = (window as any).__ACTIVE_VMS || {};
//         for (const blockId of Object.keys(activeVMs)) {
//             try {
//                 const vm = activeVMs[blockId];
//                 const snapshot = await vm.getFsSnapshot();

//                 answers[blockId] = {
//                     snapshot,
//                     lastSavedAt: new Date().toISOString()
//                 };
//             } catch (err) {
//                 console.error(`Failed to capture snapshot for sandbox ${blockId}:`, err);
//             }
//         }

//         const t = new Date(getSecureNow()).toISOString();
//         const nextStatus = isAwaitingSignoff ? 'facilitator_reviewed' : 'submitted';
//         const activeSurveyId = assessment?.surveyId || submission?.surveyId;

//         try {
//             await runTransaction(db, async (transaction) => {
//                 const subRef = doc(db, 'learner_submissions', submission.id);
//                 const subSnap = await transaction.get(subRef);
//                 if (!subSnap.exists()) throw new Error("Submission not found");

//                 const currentStatus = String(subSnap.data().status || '').toLowerCase();
//                 if (['violation', 'terminated', 'missed'].includes(currentStatus)) {
//                     throw new Error("Assessment is locked due to a security violation.");
//                 }

//                 transaction.update(subRef, {
//                     answers,
//                     status: nextStatus,
//                     submittedAt: t,
//                     learnerDeclaration: {
//                         agreed: true,
//                         timestamp: t,
//                         learnerName: learnerProfile?.fullName || user?.fullName || 'Unknown',
//                         learnerIdNumber: learnerProfile?.idNumber || 'Unknown',
//                         signatureUrl: learnerProfile?.signatureUrl || null
//                     }
//                 });
//             });

//             try {
//                 const analytics = getAnalytics();
//                 logEvent(analytics, 'submit_assessment', {
//                     assessment_id: assessmentId,
//                     assessment_title: assessment?.title || '',
//                     cohort_id: submission?.cohortId || '',
//                     learner_id: user?.uid || '',
//                     attempt_number: submission?.attemptNumber || 1,
//                     is_auto_submit: false
//                 });
//             } catch (e) { /* Analytics blocked */ }

//             toast.success(isAwaitingSignoff ? 'Observation acknowledged and submitted!' : 'Assessment submitted successfully!');

//             if (activeSurveyId) {
//                 setShowSurveyModal(true);
//             } else {
//                 safeNavigateBack();
//             }

//             setTimeout(() => window.scrollTo(0, 0), 1000);
//         } catch (error: any) {
//             console.error("❌ Submission Error:", error);
//             toast.error(`Failed to submit: ${error.message}`);
//         } finally {
//             setSaving(false);
//         }
//     };

//     const executeAppeal = async (reason: string) => {
//         setShowAppealModal(false);
//         setSaving(true);
//         try {
//             await updateDoc(doc(db, 'learner_submissions', submission.id), {
//                 status: 'appealed',
//                 appeal: { reason, date: new Date().toISOString(), status: 'pending' },
//                 lastStaffEditAt: new Date().toISOString()
//             });

//             try {
//                 const analytics = getAnalytics();
//                 logEvent(analytics, 'appeal_assessment', {
//                     assessment_id: assessmentId,
//                     cohort_id: submission?.cohortId || '',
//                     learner_id: user?.uid || ''
//                 });
//             } catch (e) { /* Analytics blocked */ }

//             toast.success("Formal appeal lodged successfully.");
//             setSubmission((p: any) => ({ ...p, status: 'appealed', appeal: { reason, date: new Date().toISOString(), status: 'pending' } }));
//         } catch {
//             toast.error("Failed to lodge appeal.");
//         } finally { setSaving(false); }
//     };

//     const preventCopyPasteAndDrop = (e: React.ClipboardEvent | React.DragEvent | React.KeyboardEvent, allowOverride: boolean = false) => {
//         if (!isGloballyLocked && !isPracticalModule && !allowOverride) {
//             if (e.type === 'keydown') {
//                 const keyEvent = e as React.KeyboardEvent;
//                 if ((keyEvent.ctrlKey || keyEvent.metaKey) && ['c', 'v', 'x'].includes(keyEvent.key.toLowerCase())) {
//                     keyEvent.preventDefault();
//                     keyEvent.stopPropagation();
//                     if (keyEvent.nativeEvent?.stopImmediatePropagation) {
//                         keyEvent.nativeEvent.stopImmediatePropagation();
//                     }
//                     toast.warning("Keyboard shortcuts for Copy/Paste are disabled on Knowledge Modules.", 1500);

//                     try {
//                         const analytics = getAnalytics();
//                         logEvent(analytics, 'proctor_violation', {
//                             type: 'copy_paste_attempt',
//                             assessment_id: assessmentId,
//                             learner_id: user?.uid || ''
//                         });
//                     } catch (e) { /* Analytics blocked */ }

//                     document.dispatchEvent(new CustomEvent('proctorViolation', { detail: "Academic Integrity Warning: Learner attempted to use Copy/Paste keyboard shortcuts." }));
//                 }
//             } else {
//                 e.preventDefault();
//                 e.stopPropagation();
//                 if (e.nativeEvent?.stopImmediatePropagation) {
//                     e.nativeEvent.stopImmediatePropagation();
//                 }
//                 toast.warning("Copying, pasting, and dropping content is disabled to ensure academic integrity.", 15000);

//                 try {
//                     const analytics = getAnalytics();
//                     logEvent(analytics, 'proctor_violation', {
//                         type: 'paste_drop_attempt',
//                         assessment_id: assessmentId,
//                         learner_id: user?.uid || ''
//                     });
//                 } catch (e) { /* Analytics blocked */ }

//                 document.dispatchEvent(new CustomEvent('proctorViolation', { detail: "Academic Integrity Warning: Learner attempted to Paste or Drop external content into the assessment." }));
//             }
//         }
//     };

//     const generateCalendarLink = () => {
//         if (!assessment?.scheduledDate) return "#";
//         const formatToGCal = (date: Date) => date.toISOString().replace(/-|:|\.\d\d\d/g, "");
//         const startTime = new Date(assessment.scheduledDate);
//         const durationMinutes = assessment.moduleInfo?.timeLimit || assessment.timeLimit || 60;
//         const endTime = new Date(startTime.getTime() + durationMinutes * 60000);
//         const dtStart = formatToGCal(startTime);
//         const dtEnd = formatToGCal(endTime);
//         const eventTitle = encodeURIComponent(`mLab Assessment: ${assessment.title}`);
//         const eventDetails = encodeURIComponent(
//             `Your secure assessment module is scheduled.\n\nAccess Link: ${window.location.origin}/learner/assessment/${assessmentId}`
//         );
//         return `https://www.google.com/calendar/render?action=TEMPLATE&text=${eventTitle}&dates=${dtStart}/${dtEnd}&details=${eventDetails}&sf=true&output=xml`;
//     };

//     if (loading) return <LoadingScreen />;

//     if (isAdminIntercept) {
//         return (
//             <AssessmentLockedScreen
//                 type="admin"
//                 assessmentId={assessmentId}
//                 onBack={safeNavigateBack}
//                 navigate={navigate}
//             />
//         );
//     }

//     if (!assessment || !submission) {
//         return (
//             <AssessmentLockedScreen
//                 type="unavailable"
//                 onBack={safeNavigateBack}
//             />
//         );
//     }

//     if (assessment?.status === 'upcoming' && !isAdminIntercept && !submission?.overrideUnlock) {
//         return (
//             <AssessmentLockedScreen
//                 type="upcoming"
//                 onBack={safeNavigateBack}
//             />
//         );
//     }

//     if (isScheduledLocked) {
//         return (
//             <AssessmentLockedScreen
//                 type="scheduled"
//                 assessment={assessment}
//                 timeToStart={timeToStart}
//                 getSecureNow={getSecureNow}
//                 generateCalendarLink={generateCalendarLink}
//                 onBack={safeNavigateBack}
//             />
//         );
//     }

//     if (isViolation) {
//         return (
//             <AssessmentViolationScreen
//                 assessment={assessment}
//                 submission={submission}
//                 onBack={safeNavigateBack}
//             />
//         );
//     }

//     if (isMissed) {
//         return (
//             <AssessmentLockedScreen
//                 type="missed"
//                 onBack={safeNavigateBack}
//             />
//         );
//     }

//     if (showGate) {
//         return (
//             <>
//                 <style>{`
//                     .ap-pending-tooltip-wrap {
//                         position: relative;
//                         display: inline-flex;
//                     }
//                     .ap-pending-tooltip-wrap:hover .ap-pending-popover {
//                         opacity: 1;
//                         visibility: visible;
//                         transform: translateX(-50%) translateY(0);
//                     }
//                     .ap-pending-popover {
//                         position: absolute;
//                         bottom: 125%;
//                         left: 50%;
//                         transform: translateX(-50%) translateY(4px);
//                         width: 280px;
//                         background: var(--mlab-blue, #073f4e);
//                         color: #ffffff;
//                         padding: 12px;
//                         border-radius: 6px;
//                         box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.3);
//                         font-size: 0.78rem;
//                         line-height: 1.4;
//                         z-index: 9999;
//                         opacity: 0;
//                         visibility: hidden;
//                         transition: all 0.2s ease-in-out;
//                         pointer-events: none;
//                         text-align: left;
//                         border: 1px solid rgba(255, 255, 255, 0.15);
//                     }
//                     .ap-pending-popover::after {
//                         content: '';
//                         position: absolute;
//                         top: 100%;
//                         left: 50%;
//                         transform: translateX(-50%);
//                         border-width: 6px;
//                         border-style: solid;
//                         border-color: var(--mlab-blue, #073f4e) transparent transparent transparent;
//                     }
//                     .ap-pending-popover strong {
//                         display: flex;
//                         align-items: center;
//                         gap: 5px;
//                         color: var(--mlab-green, #94c73d);
//                         font-size: 0.78rem;
//                         text-transform: uppercase;
//                         letter-spacing: 0.04em;
//                         margin-bottom: 4px;
//                     }
//                     .ap-pending-popover p {
//                         margin: 0 0 6px 0;
//                         color: #e2e8f0;
//                     }
//                     .ap-pending-popover small {
//                         display: block;
//                         color: #94a3b8;
//                         font-size: 0.68rem;
//                         border-top: 1px solid rgba(255, 255, 255, 0.1);
//                         padding-top: 4px;
//                         margin-top: 4px;
//                     }
//                 `}</style>

//                 {showScheduleModal && (
//                     <ScheduleSessionModal
//                         submission={submission}
//                         assessment={assessment}
//                         learnerProfile={learnerProfile}
//                         user={user}
//                         staffList={staff || []}
//                         cohortsList={cohorts || []}
//                         onClose={() => setShowScheduleModal(false)}
//                         toast={toast}
//                     />
//                 )}

//                 <AssessmentGate
//                     isSECAM={isSECAM}
//                     assessment={assessment}
//                     submission={submission}
//                     learnerProfile={learnerProfile}
//                     isRemediation={isRemediation}
//                     needsRemediationGate={needsRemediationGate}
//                     isAppealUpheld={isAppealUpheld}
//                     willBeProctored={willBeProctored}
//                     isSummative={isSummative}
//                     passedFormative={passedFormative}
//                     hasOverride={hasOverride}
//                     isFullyCompliant={isFullyCompliant}
//                     pendingTopics={pendingTopics}
//                     saving={saving}
//                     isStarting={isStarting}
//                     startDeclarationChecked={startDeclarationChecked}
//                     coachingAckChecked={coachingAckChecked}
//                     onStart={handleStartAssessment}
//                     onBack={safeNavigateBack}
//                     setStartDeclarationChecked={setStartDeclarationChecked}
//                     setCoachingAckChecked={setCoachingAckChecked}
//                     toast={toast}
//                     onRequestSupport={() => setShowScheduleModal(true)}
//                 />
//             </>
//         );
//     }

//     const activeSurveyId = assessment?.surveyId || submission?.surveyId;

//     return (
//         <div style={{ display: 'flex', flexDirection: 'column', minHeight: '100vh', background: '#f8fafc' }}>
//             <AssessmentPlayerContent
//                 isSECAM={isSECAM}
//                 isSummative={isSummative}
//                 user={user}
//                 assessment={assessment}
//                 submission={submission}
//                 answers={answers}
//                 learnerProfile={learnerProfile}
//                 learnerEnrollment={learnerEnrollment}
//                 assessorProfile={assessorProfile}
//                 moderatorProfile={moderatorProfile}
//                 facilitatorProfile={facilitatorProfile}
//                 employers={employers}
//                 staff={staff}
//                 moduleLogs={moduleLogs}
//                 approvedLogs={approvedLogs}
//                 logsLoading={logsLoading}
//                 saving={saving}
//                 setSaving={setSaving}
//                 uploadProgress={uploadProgress}
//                 setUploadProgress={setUploadProgress}
//                 activeTabs={activeTabs}
//                 setActiveTabs={setActiveTabs}
//                 timeLeft={timeLeft}
//                 isGloballyLocked={isGloballyLocked}
//                 isAwaitingSignoff={isAwaitingSignoff}
//                 isPracticalModule={isPracticalModule}
//                 isWorkplaceModule={isWorkplaceModule}
//                 isRemediation={isRemediation}
//                 isAppealUpheld={isAppealUpheld}
//                 isFacDone={isFacDone}
//                 isAssDone={isAssDone}
//                 isModDone={isModDone}
//                 isSubmitted={isSubmitted}
//                 isMissed={isMissed}
//                 showGate={showGate}
//                 showLeaveWarning={showLeaveWarning}
//                 setShowLeaveWarning={setShowLeaveWarning}
//                 showSubmitConfirm={showSubmitConfirm}
//                 setShowSubmitConfirm={setShowSubmitConfirm}
//                 showAppealModal={showAppealModal}
//                 setShowAppealModal={setShowAppealModal}
//                 declarationChecked={declarationChecked}
//                 setDeclarationChecked={setDeclarationChecked}
//                 isMobileMenuOpen={isMobileMenuOpen}
//                 setIsMobileMenuOpen={setIsMobileMenuOpen}
//                 willBeProctored={willBeProctored}
//                 savedFacRole={savedFacRole}
//                 grandTotalAwarded={grandTotalAwarded}
//                 grandTotalMax={grandTotalMax}
//                 grandTotalPct={grandTotalPct}
//                 sectionTotals={sectionTotals}
//                 outcome={outcome}
//                 safeNavigateBack={safeNavigateBack}
//                 handleAnswerChange={handleAnswerChange}
//                 handleTaskAnswerChange={handleTaskAnswerChange}
//                 handleNestedAnswerChange={handleNestedAnswerChange}
//                 handleFileUpload={handleFileUpload}
//                 triggerSubmitConfirm={triggerSubmitConfirm}
//                 executeSubmit={executeSubmit}
//                 executeAppeal={executeAppeal}
//                 preventCopyPasteAndDrop={preventCopyPasteAndDrop}
//                 getBlockGrading={getBlockGrading}
//                 isBlockVerified={isBlockVerified}
//                 getSecureNow={getSecureNow}
//                 toast={toast}
//                 codeSnapshots={codeSnapshots}
//                 saveCodeSnapshot={saveCodeSnapshot}
//                 showSurveyModalIndicator={isSubmitted && Boolean(activeSurveyId)}
//                 isSurveyCompleted={isSurveyCompleted}
//                 onOpenSurveyModal={() => setShowSurveyModal(true)}
//             />

//             {showSurveyModal && activeSurveyId && (
//                 <SurveyEnginePlayer
//                     surveyId={activeSurveyId}
//                     context={{
//                         assessmentId: assessmentId,
//                         cohortId: submission?.cohortId,
//                         learnerId: submission?.learnerId || user?.uid || '',
//                         learnerName: learnerProfile?.fullName || user?.fullName || '',
//                         submissionId: submission?.id
//                     }}
//                     onComplete={() => {
//                         setShowSurveyModal(false);
//                         setIsSurveyCompleted(true);
//                     }}
//                     onSkip={() => {
//                         setShowSurveyModal(false);
//                     }}
//                 />
//             )}
//         </div>
//     );
// };

// export default AssessmentPlayer;

// export const AssessmentViolationScreen: React.FC<{
//     assessment: any;
//     submission: any;
//     onBack: () => void;
// }> = ({ assessment, submission, onBack }) => {
//     const [liveHistory, setLiveHistory] = useState<any[]>([]);

//     useEffect(() => {
//         const targetLearnerUid = submission?.authUid || submission?.learnerId || submission?.learnerDeclaration?.learnerAuthUid;
//         const targetAssessmentId = assessment?.id || submission?.assessmentId;

//         if (!targetLearnerUid || !targetAssessmentId) return;

//         const sessionDocId = `${targetAssessmentId}_${targetLearnerUid}`;
//         const unsub = onSnapshot(doc(db, 'live_proctor_sessions', sessionDocId), (snap) => {
//             if (snap.exists()) {
//                 const data = snap.data();
//                 if (Array.isArray(data?.violationHistory) && data.violationHistory.length > 0) {
//                     setLiveHistory(data.violationHistory);
//                 }
//             }
//         }, (err) => {
//             console.warn("Could not fetch live proctor session history:", err);
//         });

//         return () => unsub();
//     }, [assessment?.id, submission]);

//     const history = useMemo(() => {
//         if (liveHistory.length > 0) return liveHistory;
//         if (Array.isArray(submission?.violationHistory) && submission.violationHistory.length > 0) return submission.violationHistory;
//         if (Array.isArray(submission?.warnings) && submission.warnings.length > 0) return submission.warnings;
//         if (Array.isArray(submission?.incidents) && submission.incidents.length > 0) return submission.incidents;
//         if (Array.isArray(submission?.proctorLogs) && submission.proctorLogs.length > 0) return submission.proctorLogs;

//         const termReason = submission?.systemNote || submission?.latestWarning;
//         if (termReason) {
//             return [{
//                 reason: termReason,
//                 timestamp: submission?.updatedAt || submission?.submittedAt || new Date().toISOString()
//             }];
//         }

//         return [];
//     }, [liveHistory, submission]);

//     const terminationReason = submission?.systemNote || submission?.latestWarning || "Proctoring Security Breach";

//     return (
//         <div className="lfm-overlay" style={{ overflowY: 'auto' }}>
//             <div
//                 className="lfm-modal"
//                 style={{
//                     maxWidth: '720px',
//                     border: '2px solid var(--mlab-red)',
//                     boxShadow: '0 25px 50px -12px rgba(239, 68, 68, 0.25)'
//                 }}
//             >
//                 <div
//                     className="lfm-header"
//                     style={{
//                         background: '#7f1d1d',
//                         borderBottom: '3px solid var(--mlab-red)',
//                         padding: '1.25rem 1.5rem'
//                     }}
//                 >
//                     <h2 className="lfm-header__title">
//                         <ShieldAlert size={22} style={{ color: '#fca5a5' }} />
//                         <span>Academic Integrity Violation &bull; Assessment Locked</span>
//                     </h2>
//                 </div>

//                 <div className="lfm-body">
//                     <div className="lfm-error-banner" style={{ flexDirection: 'column', alignItems: 'stretch', gap: '0.85rem' }}>
//                         <div>
//                             <h3 style={{ margin: '0 0 4px 0', fontFamily: 'var(--font-heading)', fontSize: '1rem', color: '#991b1b', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
//                                 {assessment?.title || 'Proctored Assessment'}
//                             </h3>
//                             <p style={{ margin: 0, fontSize: '0.82rem', color: '#b91c1c' }}>
//                                 <strong>Status:</strong> Security Violation Flagged &bull; Attempt #{submission?.attemptNumber || 1}
//                             </p>
//                         </div>

//                         <div
//                             className="lfm-flags-panel"
//                             style={{
//                                 background: 'var(--mlab-white)',
//                                 borderColor: '#fca5a5',
//                                 borderLeftColor: 'var(--mlab-red)',
//                                 padding: '0.75rem 1rem'
//                             }}
//                         >
//                             <span style={{ fontSize: '0.68rem', fontWeight: 'bold', textTransform: 'uppercase', letterSpacing: '0.08em', color: '#991b1b', display: 'block', marginBottom: '3px' }}>
//                                 Primary Termination Cause:
//                             </span>
//                             <p style={{ margin: 0, fontSize: '0.88rem', color: '#7f1d1d', fontWeight: 'bold', fontStyle: 'italic', lineHeight: 1.4 }}>
//                                 "{terminationReason}"
//                             </p>
//                         </div>
//                     </div>

//                     <div>
//                         <div className="lfm-section-hdr" style={{ color: '#991b1b', borderColor: 'var(--mlab-red)' }}>
//                             <Zap size={14} style={{ color: 'var(--mlab-red)' }} />
//                             <span>Recorded Breach Charges ({history.length} Incident{history.length !== 1 ? 's' : ''})</span>
//                         </div>

//                         {history.length === 0 ? (
//                             <div className="lfm-flags-panel" style={{ fontStyle: 'italic', color: 'var(--mlab-grey)', fontSize: '0.85rem' }}>
//                                 Security breach was flagged and logged directly to the Invigilator Dashboard.
//                             </div>
//                         ) : (
//                             <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', maxHeight: '240px', overflowY: 'auto', paddingRight: '4px' }}>
//                                 {history.map((item: any, idx: number) => (
//                                     <div
//                                         key={idx}
//                                         className="lfm-flags-panel"
//                                         style={{
//                                             background: 'var(--mlab-bg)',
//                                             borderColor: 'var(--mlab-border)',
//                                             borderLeftColor: 'var(--mlab-red)',
//                                             padding: '0.6rem 0.85rem',
//                                             flexDirection: 'row',
//                                             justifyContent: 'space-between',
//                                             alignItems: 'flex-start'
//                                         }}
//                                     >
//                                         <div>
//                                             <span style={{ fontSize: '0.65rem', fontWeight: 'bold', color: 'var(--mlab-red)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
//                                                 Incident #{idx + 1}
//                                             </span>
//                                             <p style={{ margin: '2px 0 0 0', fontSize: '0.85rem', fontWeight: 600, color: 'var(--mlab-blue)' }}>
//                                                 {item.reason || item.message || item.type || "Proctoring Security Warning"}
//                                             </p>
//                                         </div>
//                                         <span style={{ fontSize: '0.72rem', color: 'var(--mlab-grey)', whiteSpace: 'nowrap', fontWeight: 500 }}>
//                                             {item.timestamp ? moment(item.timestamp).format('HH:mm:ss') : ''}
//                                         </span>
//                                     </div>
//                                 ))}
//                             </div>
//                         )}
//                     </div>

//                     <div className="lfm-flags-panel" style={{ background: 'var(--mlab-light-blue)', borderLeftColor: 'var(--mlab-blue)' }}>
//                         <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '4px' }}>
//                             <Info size={14} style={{ color: 'var(--mlab-blue)' }} />
//                             <strong style={{ fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.08em', color: 'var(--mlab-blue)' }}>
//                                 What happens next?
//                             </strong>
//                         </div>
//                         <p style={{ margin: 0, fontSize: '0.82rem', color: '#334155', lineHeight: 1.5 }}>
//                             Webcam and screen capture snapshots recorded during this session have been saved to the Invigilator Dashboard. Your Assessor and Facilitator will review the incident logs.
//                         </p>
//                     </div>
//                 </div>

//                 <div className="lfm-footer">
//                     <button
//                         type="button"
//                         onClick={onBack}
//                         className="lfm-btn lfm-btn--primary"
//                         style={{ background: '#7f1d1d' }}
//                     >
//                         <ArrowLeft size={14} /> Return to Portfolio
//                     </button>
//                 </div>
//             </div>
//         </div>
//     );
// };




// // // src/pages/LearnerDashboard/AssessmentPlayer/AssessmentPlayer.tsx

// // import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
// // import { useParams, useNavigate, useLocation } from 'react-router-dom';
// // import { doc, getDoc, updateDoc, collection, query, where, getDocs, setDoc, onSnapshot, runTransaction } from 'firebase/firestore';
// // import { getStorage, ref as fbStorageRef, uploadBytesResumable, getDownloadURL, uploadString } from 'firebase/storage';
// // import { getFunctions, httpsCallable } from 'firebase/functions';
// // import { getAnalytics, logEvent } from 'firebase/analytics';
// // import { db, auth } from '../../../lib/firebase';
// // import { useStore } from '../../../store/useStore';
// // import { useToast } from '../../../components/common/Toast/Toast';
// // import './AssessmentPlayer.css';
// // import moment from 'moment';
// // import { createPortal } from 'react-dom';

// // import { AssessmentGate } from './AssessmentGate';
// // import { AssessmentLockedScreen } from './AssessmentLockedScreen';
// // import AssessmentPlayerContent from './AssessmentPlayerContent';
// // import { SurveyEnginePlayer } from '../../../components/common/SurveyEnginePlayer/SurveyEnginePlayer';
// // import { ArrowLeft, Info, ShieldAlert, Zap, Calendar, Send, X } from 'lucide-react';

// // const LoadingScreen: React.FC = () => (
// //     <div className="ap-fullscreen" style={{ position: 'absolute', left: 0, right: 0, bottom: 0, top: 0 }}>
// //         <div className="ap-loading-inner"><div className="ap-spinner" /><span className="ap-loading-inner__label">Loading Assessment…</span></div>
// //     </div>
// // );

// // // ─── SUPPORT / RE-ASSESSMENT SCHEDULING MODAL ───
// // const ScheduleSessionModal: React.FC<{
// //     submission: any;
// //     assessment: any;
// //     learnerProfile: any;
// //     user: any;
// //     staffList: any[];
// //     cohortsList: any[];
// //     onClose: () => void;
// //     toast: any;
// // }> = ({ submission, assessment, learnerProfile, user, staffList, cohortsList, onClose, toast }) => {
// //     const isMissedContext = submission?.status === 'missed';
// //     const isNYCContext = ['NYC', 'DEV', '1', '2'].includes(String(submission?.competency || '').toUpperCase());

// //     const defaultCategory = isMissedContext
// //         ? 'Missed Assessment Re-schedule Request'
// //         : isNYCContext
// //             ? 'Academic Support & Remediation'
// //             : 'General Check-in';

// //     const defaultTopic = isMissedContext
// //         ? `Requesting re-schedule for missed assessment: ${submission?.moduleNumber || ''} - ${submission?.title || assessment?.title}`
// //         : `Remediation Coaching Request for ${submission?.moduleNumber || 'Module'}: ${submission?.title || assessment?.title}`;

// //     const [category, setCategory] = useState(defaultCategory);
// //     const [topic, setTopic] = useState(defaultTopic);
// //     const [dateTime, setDateTime] = useState('');
// //     const [isSubmitting, setIsSubmitting] = useState(false);

// //     const activeCohort = cohortsList?.find(c => c.id === submission?.cohortId);
// //     const facilitator = staffList?.find(s => s.id === activeCohort?.facilitatorId);

// //     const resolvedStaffId = facilitator?.id || 'unassigned';
// //     const resolvedStaffEmail = facilitator?.email || 'codetribe@mlab.co.za';
// //     const resolvedStaffName = facilitator?.fullName || submission?.facilitatorName || 'Facilitator';

// //     const resolvedLearnerId = learnerProfile?.learnerId || learnerProfile?.id || user?.uid;
// //     const resolvedLearnerEmail = user?.email || 'noreply@mlab.co.za';
// //     const resolvedLearnerName = learnerProfile?.fullName || user?.fullName || 'Learner';

// //     const handleSubmit = async () => {
// //         if (!dateTime || !topic.trim()) {
// //             toast.error("Please select a preferred date/time and provide a reason.");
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
// //                 topic: topic.trim(),
// //                 sessionCategory: category,
// //                 assessmentId: submission?.assessmentId || assessment?.id
// //             });

// //             if (submission?.id) {
// //                 await updateDoc(doc(db, 'learner_submissions', submission.id), {
// //                     coachingRequested: true,
// //                     coachingRequestedAt: new Date().toISOString()
// //                 });
// //             }

// //             toast.success("Support request submitted to your facilitator!");
// //             onClose();
// //         } catch (error: any) {
// //             toast.error(error.message || "Failed to submit support request.");
// //         } finally {
// //             setIsSubmitting(false);
// //         }
// //     };

// //     return createPortal(
// //         <div className="lfm-overlay" onClick={onClose} style={{ zIndex: 99999 }}>
// //             <div className="lfm-modal animate-fade-in" onClick={e => e.stopPropagation()} style={{ maxWidth: '540px' }}>
// //                 <div className="lfm-header">
// //                     <h2 className="lfm-header__title">
// //                         <Calendar size={16} /> Request Re-assessment Support
// //                     </h2>
// //                     <button className="lfm-close-btn" type="button" onClick={onClose} disabled={isSubmitting}><X size={20} /></button>
// //                 </div>

// //                 <div className="lfm-body">
// //                     <div className="lfm-flags-panel" style={{ marginTop: 0 }}>
// //                         <strong style={{ fontSize: '0.8rem', color: 'var(--mlab-blue)', textTransform: 'uppercase' }}>
// //                             {submission?.moduleNumber || 'Module'}: {submission?.title || assessment?.title}
// //                         </strong>
// //                         <p style={{ margin: '4px 0 0 0', fontSize: '0.82rem', color: 'var(--mlab-grey)', lineHeight: 1.4 }}>
// //                             Request a 1-on-1 coaching session with your facilitator ({resolvedStaffName}) to review your feedback and unlock your next attempt.
// //                         </p>
// //                     </div>

// //                     <div className="lfm-fg">
// //                         <label>Session Category *</label>
// //                         <select className="lfm-input lfm-select" value={category} onChange={e => setCategory(e.target.value)}>
// //                             <option value="Academic Support & Remediation">📚 Academic Support & Remediation</option>
// //                             <option value="Missed Assessment Re-schedule Request">⚠️ Missed Assessment Re-schedule Request</option>
// //                             <option value="General Check-in">💬 General Check-in</option>
// //                         </select>
// //                     </div>

// //                     <div className="lfm-fg">
// //                         <label>Preferred Date &amp; Time *</label>
// //                         <input type="datetime-local" className="lfm-input" value={dateTime} onChange={e => setDateTime(e.target.value)} />
// //                     </div>

// //                     <div className="lfm-fg">
// //                         <label>Reason / Areas Needing Guidance *</label>
// //                         <textarea className="lfm-input" rows={3} placeholder="Describe what areas you struggled with or need coaching on..." value={topic} onChange={e => setTopic(e.target.value)} style={{ resize: 'vertical' }} />
// //                     </div>
// //                 </div>

// //                 <div className="lfm-footer">
// //                     <button type="button" className="lfm-btn lfm-btn--ghost" onClick={onClose} disabled={isSubmitting}>Cancel</button>
// //                     <button type="button" className="lfm-btn lfm-btn--primary" onClick={handleSubmit} disabled={isSubmitting}>
// //                         {isSubmitting ? <><div className="ap-spinner ap-spinner--sm" /> Submitting…</> : <><Send size={13} /> Submit Support Request</>}
// //                     </button>
// //                 </div>
// //             </div>
// //         </div>,
// //         document.body
// //     );
// // };

// // export const AssessmentPlayer: React.FC = () => {
// //     const { assessmentId } = useParams<{ assessmentId: string }>();
// //     const navigate = useNavigate();
// //     const location = useLocation();

// //     const { user, employers, staff, cohorts, fetchEmployers, fetchStaff, fetchCohorts } = useStore() as any;
// //     const toast = useToast();

// //     // Context-aware navigation back to Course Player or Dashboard/Portfolio
// //     const searchParams = useMemo(() => new URLSearchParams(location.search), [location.search]);
// //     const courseIdParam = searchParams.get('courseId');
// //     const unitIdParam = searchParams.get('unitId');
// //     const instanceIdParam = searchParams.get('instanceId');

// //     const safeNavigateBack = useCallback(() => {
// //         if (location.key !== 'default') {
// //             navigate(-1);
// //             return;
// //         }

// //         if (courseIdParam && unitIdParam) {
// //             let courseUrl = `/learner/content-hub?courseId=${courseIdParam}&unitId=${unitIdParam}&hubView=player`;
// //             if (instanceIdParam) {
// //                 courseUrl += `&instanceId=${instanceIdParam}`;
// //             }
// //             navigate(courseUrl);
// //             return;
// //         }

// //         navigate(user?.role === 'learner' ? '/learner/dashboard' : '/');
// //     }, [location.key, navigate, user?.role, courseIdParam, unitIdParam, instanceIdParam]);

// //     const [loading, setLoading] = useState(true);
// //     const [saving, setSaving] = useState(false);
// //     const [isStarting, setIsStarting] = useState(false);

// //     const [assessment, setAssessment] = useState<any>(null);
// //     const [submission, setSubmission] = useState<any>(null);
// //     const [answers, setAnswers] = useState<Record<string, any>>({});
// //     const [activeTabs, setActiveTabs] = useState<Record<string, string>>({});
// //     const [codeSnapshots, setCodeSnapshots] = useState<Record<string, any>>({});
// //     const [uploadProgress, setUploadProgress] = useState<Record<string, number>>({});
// //     const [learnerProfile, setLearnerProfile] = useState<any>(null);
// //     const [learnerEnrollment, setLearnerEnrollment] = useState<any>(null);
// //     const [assessorProfile, setAssessorProfile] = useState<any>(null);
// //     const [moderatorProfile, setModeratorProfile] = useState<any>(null);
// //     const [facilitatorProfile, setFacilitatorProfile] = useState<any>(null);
// //     const [declarationChecked, setDeclarationChecked] = useState(false);
// //     const [startDeclarationChecked, setStartDeclarationChecked] = useState(false);
// //     const [coachingAckChecked, setCoachingAckChecked] = useState(false);
// //     const [isAdminIntercept, setIsAdminIntercept] = useState(false);
// //     const [showLeaveWarning, setShowLeaveWarning] = useState(false);
// //     const [showSubmitConfirm, setShowSubmitConfirm] = useState(false);
// //     const [showAppealModal, setShowAppealModal] = useState(false);
// //     const [showScheduleModal, setShowScheduleModal] = useState(false);
// //     const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);

// //     // SURVEY PLAYER TRIGGER & STATUS STATES
// //     const [showSurveyModal, setShowSurveyModal] = useState(false);
// //     const [isSurveyCompleted, setIsSurveyCompleted] = useState<boolean | null>(null);

// //     const [moduleLogs, setModuleLogs] = useState<any[]>([]);
// //     const [passedFormative, setPassedFormative] = useState(false);
// //     const [approvedLogs, setApprovedLogs] = useState<any[]>([]);
// //     const [logsLoading, setLogsLoading] = useState<boolean>(false);

// //     const [timeLeft, setTimeLeft] = useState<number | null>(null);
// //     const [timeOffset, setTimeOffset] = useState<number>(0);
// //     const [timeToStart, setTimeToStart] = useState<number | null>(null);

// //     const saveTimeoutRef = useRef<NodeJS.Timeout | null>(null);
// //     const answersRef = useRef(answers);
// //     const playerMountTimeRef = useRef(Date.now());
// //     //     const answersRef = useRef(answers);
// //     useEffect(() => { answersRef.current = answers; }, [answers]);

// //     const currentStatus = String(submission?.status || '').toLowerCase();
// //     const isMissed = currentStatus === 'missed';
// //     const isViolation = currentStatus === 'violation' || currentStatus === 'terminated';

// //     const isAwaitingSignoff = currentStatus === 'awaiting_learner_signoff';
// //     const isAppealUpheld = submission?.appeal?.status === 'upheld';
// //     const isSubmitted = ['submitted', 'awaiting_learner_signoff', 'facilitator_reviewed', 'returned', 'graded', 'moderated', 'appealed'].includes(currentStatus);

// //     // SMART GRADING CHECK: Detects if any tier of grading has actually occurred, regardless of status string
// //     const hasAssessorMarksInDB = Boolean(submission?.grading?.assessorBreakdown && Object.keys(submission.grading.assessorBreakdown).length > 0);
// //     const hasFacilitatorMarksInDB = Boolean(submission?.grading?.facilitatorBreakdown && Object.keys(submission.grading.facilitatorBreakdown).length > 0);
// //     const hasLegacyMarksInDB = Boolean(submission?.grading?.breakdown && Object.keys(submission.grading.breakdown).length > 0);

// //     // 🚀 SUMMATIVE BYPASS: Define this early so we can hide Facilitator UI
// //     const isSummative = submission?.type?.toLowerCase().includes('summative') || assessment?.type?.toLowerCase().includes('summative') || false;

// //     // 🚀 THE FIX: STRICT STATUS CHECK ONLY (Ignoring auto-saved DB drafts)
// //     const isFacDone = !isSummative && ['awaiting_learner_signoff', 'facilitator_reviewed', 'returned', 'graded', 'moderated', 'appealed'].includes(currentStatus);
// //     const isAssDone = ['graded', 'moderated', 'returned', 'appealed'].includes(currentStatus);
// //     const isModDone = ['moderated', 'appealed'].includes(currentStatus);

// //     // 🚀 DEBUG LOG: Print exactly what Firebase holds and what the variables resolved to
// //     useEffect(() => {
// //         if (submission) {
// //             console.groupCollapsed(`=== GRADING DEBUG (${submission.id}) ===`);
// //             console.log("Status:", currentStatus);
// //             console.log("Full Grading Object:", submission.grading);
// //             console.log("Facilitator Breakdown:", submission.grading?.facilitatorBreakdown);
// //             console.log("Assessor Breakdown:", submission.grading?.assessorBreakdown);
// //             console.log("isFacDone:", isFacDone, " | hasFacMarks:", hasFacilitatorMarksInDB);
// //             console.log("isAssDone:", isAssDone, " | hasAssMarks:", hasAssessorMarksInDB);
// //             console.log("Total Assessment Marks Possible:", assessment?.totalMarks);
// //             console.groupEnd();
// //         }
// //     }, [submission, isFacDone, isAssDone, isModDone, currentStatus, assessment, hasFacilitatorMarksInDB, hasAssessorMarksInDB]);

// //     const hasWorkplace = assessment?.blocks?.some((b: any) => b.type === 'qcto_workplace');
// //     const hasLogbook = assessment?.blocks?.some((b: any) => b.type === 'logbook');
// //     const hasKnowledgeBlocks = assessment?.blocks?.some((b: any) => ['mcq', 'text', 'task'].includes(b.type));
// //     const isWorkplaceModule = (hasWorkplace || hasLogbook) && !hasKnowledgeBlocks;
// //     const isRemediation = (submission?.attemptNumber || 1) > 1;

// //     // DETECT SECAM / BOOTCAMP FRAMEWORK
// //     const isSECAM = Boolean(
// //         submission?.isBootcamp ||
// //         assessment?.isBootcamp ||
// //         assessment?.framework === 'secam' ||
// //         learnerProfile?.isBootcamp
// //     );

// //     const hasOverride = submission?.facilitatorOverride === true || submission?.hasOverride === true || submission?.overrideUnlock === true;

// //     const needsRemediationGate = isRemediation && submission?.latestCoachingLog && !submission?.latestCoachingLog?.acknowledged && !isAppealUpheld && !hasOverride;
// //     const isNotStarted = currentStatus === 'not_started';
// //     const showGate = isNotStarted || needsRemediationGate;

// //     const isGloballyLocked = isSubmitted || isAwaitingSignoff || isMissed || isViolation;
// //     const isPracticalModule = assessment?.moduleType === 'practical' || assessment?.moduleType === 'workplace';

// //     const isInvigilationEnabled = assessment?.requiresInvigilation !== undefined
// //         ? assessment.requiresInvigilation
// //         : !isPracticalModule;

// //     const willBeProctored = isInvigilationEnabled && !isGloballyLocked;

// //     const pendingTopics = useMemo(() => {
// //         if (!submission || !moduleLogs) return [];

// //         const possibleIds = [
// //             learnerProfile?.id,
// //             submission.learnerId,
// //             submission.authUid,
// //             user?.uid
// //         ].filter(Boolean);

// //         return moduleLogs.filter(log => {
// //             const isAcknowledged = possibleIds.some(id => log.acknowledgedBy?.includes(id));
// //             return !isAcknowledged;
// //         });
// //     }, [moduleLogs, submission, learnerProfile, user]);

// //     const isFullyCompliant = pendingTopics.length === 0;

// //     const isBlockVerified = (blockId: string) => {
// //         const facGrade = submission?.grading?.facilitatorBreakdown?.[blockId];
// //         return facGrade?.isCorrect === true || facGrade?.obsDeclaration === true;
// //     };

// //     const getSecureNow = useCallback(() => Date.now() + timeOffset, [timeOffset]);

// //     const getAssessmentEndMs = useCallback(() => {
// //         if (!assessment) return null;
// //         const baseLimit = assessment.moduleInfo?.timeLimit || assessment.timeLimit || 0;
// //         if (baseLimit <= 0) return null;

// //         const extraTime = submission?.extraTimeGranted || 0;
// //         const totalDurationMs = (baseLimit + extraTime) * 60 * 1000;

// //         const isReattemptOrOverride = (submission?.attemptNumber || 1) > 1 || submission?.overrideUnlock === true || submission?.hasOverride === true;

// //         // SCENARIO 1: Strict Scheduled Window
// //         if (assessment.isScheduled && assessment.scheduledDate && !isReattemptOrOverride) {
// //             const scheduledEndMs = moment(assessment.scheduledDate).valueOf() + totalDurationMs;

// //             // 🚀 THE FIX (LATE-START CATCHER): 
// //             // If an admin allowed them to start late but forgot to set the override flag, 
// //             // the start time will be AFTER the scheduled end time. 
// //             // We must fall back to a duration-based timer so they don't get instantly booted.
// //             if (submission?.startedAt) {
// //                 const startMs = new Date(submission.startedAt).getTime();
// //                 if (startMs > scheduledEndMs) {
// //                     return startMs + totalDurationMs;
// //                 }
// //             }

// //             return scheduledEndMs;
// //         }

// //         // SCENARIO 2: Duration-based (Self-paced, Overrides, Re-attempts, or Late Starts)
// //         if (submission?.startedAt) {
// //             const startMs = new Date(submission.startedAt).getTime();
// //             return startMs + totalDurationMs;
// //         }

// //         return null;
// //     }, [assessment, submission]);

// //     // STRICT SCOPED SURVEY COMPLETION CHECK
// //     useEffect(() => {
// //         const checkSurveyStatus = async () => {
// //             const activeSurveyId = assessment?.surveyId || submission?.surveyId;

// //             if (!activeSurveyId || !submission?.id) {
// //                 setIsSurveyCompleted(null);
// //                 return;
// //             }

// //             const currentUid = auth.currentUser?.uid || user?.uid;
// //             if (!currentUid) {
// //                 setIsSurveyCompleted(false);
// //                 return;
// //             }

// //             try {
// //                 const qSpecific = query(
// //                     collection(db, 'survey_responses'),
// //                     where('surveyId', '==', activeSurveyId),
// //                     where('learnerId', '==', currentUid),
// //                     where('assessmentId', '==', assessmentId)
// //                 );
// //                 const snapSpecific = await getDocs(qSpecific);

// //                 if (!snapSpecific.empty) {
// //                     setIsSurveyCompleted(true);
// //                 } else {
// //                     const qSub = query(
// //                         collection(db, 'survey_responses'),
// //                         where('surveyId', '==', activeSurveyId),
// //                         where('learnerId', '==', currentUid),
// //                         where('submissionId', '==', submission.id)
// //                     );
// //                     const snapSub = await getDocs(qSub);
// //                     setIsSurveyCompleted(!snapSub.empty);
// //                 }
// //             } catch (err: any) {
// //                 console.warn("Survey status check bypassed for legacy compatibility:", err.message);
// //                 setIsSurveyCompleted(false);
// //             }
// //         };

// //         if (assessment && submission) {
// //             checkSurveyStatus();
// //         }
// //     }, [assessment?.surveyId, submission?.surveyId, submission?.id, assessmentId, user?.uid]);

// //     useEffect(() => {
// //         const fetchOffset = async () => {
// //             try {
// //                 const res = await fetch(`https://timeapi.io/api/Time/current/zone?timeZone=UTC&nocache=${Date.now()}`, {
// //                     cache: 'no-store',
// //                     headers: {
// //                         'Cache-Control': 'no-cache, no-store, must-revalidate',
// //                         'Pragma': 'no-cache'
// //                     }
// //                 });

// //                 if (!res.ok) throw new Error(`HTTP error! status: ${res.status}`);
// //                 const data = await res.json();

// //                 const secureUTCTime = new Date(data.dateTime + 'Z').getTime();
// //                 const localTime = Date.now();
// //                 const calculatedOffset = secureUTCTime - localTime;

// //                 if (Math.abs(calculatedOffset) > 5 * 60 * 1000) {
// //                     setTimeOffset(0);
// //                 } else {
// //                     setTimeOffset(calculatedOffset);
// //                 }
// //             } catch (err) {
// //                 setTimeOffset(0);
// //             }
// //         };

// //         fetchOffset();
// //     }, []);

// //     useEffect(() => {
// //         if (employers.length === 0) fetchEmployers();
// //         if (staff.length === 0) fetchStaff();
// //         if (cohorts.length === 0) fetchCohorts();

// //         const load = async () => {
// //             const currentUid = auth.currentUser?.uid || user?.uid;
// //             if (!currentUid || !assessmentId) return;

// //             if (user?.role && user.role !== 'learner') {
// //                 setIsAdminIntercept(true);
// //                 setLoading(false);
// //                 return;
// //             }

// //             try {
// //                 const assSnap = await getDoc(doc(db, 'assessments', assessmentId));
// //                 if (!assSnap.exists()) {
// //                     toast.error('Assessment template not found.');
// //                     setLoading(false);
// //                     return;
// //                 }
// //                 const assData = assSnap.data();
// //                 setAssessment(assData);

// //                 let userProfile: any = {};
// //                 const userDocSnap = await getDoc(doc(db, 'users', currentUid));
// //                 if (userDocSnap.exists()) {
// //                     userProfile = { id: userDocSnap.id, ...userDocSnap.data() };
// //                 }
// //                 setLearnerProfile(userProfile);

// //                 let targetLearnerId = currentUid;
// //                 let learnerCohortId: string | null = null;
// //                 let validEnrollmentId: string | null = null;

// //                 if (user?.role === 'learner') {
// //                     try {
// //                         const enrolQ = query(
// //                             collection(db, 'enrollments'),
// //                             where('authUid', '==', currentUid),
// //                             where('status', '==', 'active')
// //                         );
// //                         const enrolSnap = await getDocs(enrolQ);
// //                         if (!enrolSnap.empty) {
// //                             const enrolData = enrolSnap.docs[0].data();
// //                             validEnrollmentId = enrolSnap.docs[0].id;
// //                             targetLearnerId = enrolData.learnerId || enrolData.id || currentUid;
// //                             learnerCohortId = enrolData.cohortId;
// //                         }
// //                     } catch (e) {
// //                         console.warn("Enrollment lookup failed:", e);
// //                     }
// //                 }

// //                 let activeSub: any = null;
// //                 try {
// //                     const subQuery1 = query(
// //                         collection(db, 'learner_submissions'),
// //                         where('assessmentId', '==', assessmentId),
// //                         where('authUid', '==', currentUid)
// //                     );
// //                     const subSnap1 = await getDocs(subQuery1);
// //                     if (!subSnap1.empty) {
// //                         activeSub = subSnap1.docs
// //                             .map(d => ({ id: d.id, ...d.data() }))
// //                             .sort((a: any, b: any) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime())[0];
// //                     } else {
// //                         const subQueryLegacy = query(
// //                             collection(db, 'learner_submissions'),
// //                             where('assessmentId', '==', assessmentId),
// //                             where('learnerId', '==', targetLearnerId)
// //                         );
// //                         const subSnapLegacy = await getDocs(subQueryLegacy);
// //                         if (!subSnapLegacy.empty) {
// //                             activeSub = subSnapLegacy.docs
// //                                 .map(d => ({ id: d.id, ...d.data() }))
// //                                 .sort((a: any, b: any) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime())[0];
// //                         }
// //                     }
// //                 } catch (qErr) {
// //                     console.warn("Primary submission query failed:", qErr);
// //                 }

// //                 if (!activeSub && user?.role === 'learner') {
// //                     const fallbackCohortId = learnerCohortId || assData.cohortId || (assData.cohortIds && assData.cohortIds[0]) || 'unassigned';
// //                     const isLive = ['active', 'scheduled', 'upcoming', 'published'].includes(assData.status);
// //                     if (isLive) {
// //                         const sid = `${fallbackCohortId}_${targetLearnerId}_${assessmentId}`;
// //                         const newSub = {
// //                             learnerId: targetLearnerId,
// //                             enrollmentId: validEnrollmentId || "",
// //                             authUid: currentUid,
// //                             qualificationName: userProfile.qualification?.name || "",
// //                             assessmentId: assessmentId,
// //                             cohortId: fallbackCohortId,
// //                             title: assData.title,
// //                             type: assData.type || 'formative',
// //                             moduleType: assData.moduleType || 'knowledge',
// //                             status: assData.status === 'upcoming' ? 'upcoming' : 'not_started',
// //                             assignedAt: new Date().toISOString(),
// //                             marks: 0,
// //                             totalMarks: assData.totalMarks || 0,
// //                             moduleNumber: assData.moduleInfo?.moduleNumber || "",
// //                             timeLimit: assData.moduleInfo?.timeLimit || assData.timeLimit || 0,
// //                             isScheduled: assData.isScheduled || assData.status === 'scheduled' || false,
// //                             scheduledDate: assData.scheduledDate || null,
// //                             createdAt: new Date().toISOString(),
// //                             createdBy: "System_Player_AutoHydration"
// //                         };
// //                         await setDoc(doc(db, "learner_submissions", sid), newSub);
// //                         activeSub = { id: sid, ...newSub };
// //                     }
// //                 }

// //                 if (activeSub) {
// //                     setSubmission(activeSub);
// //                     setAnswers(activeSub.answers || {});
// //                     answersRef.current = activeSub.answers || {};
// //                     if (activeSub.enrollmentId) {
// //                         const e = await getDoc(doc(db, 'enrollments', activeSub.enrollmentId));
// //                         if (e.exists()) setLearnerEnrollment(e.data());
// //                     }
// //                     if (activeSub.grading?.gradedBy) {
// //                         const s = await getDoc(doc(db, 'users', activeSub.grading.gradedBy));
// //                         if (s.exists()) setAssessorProfile(s.data());
// //                     }
// //                     if (activeSub.moderation?.moderatedBy) {
// //                         const s = await getDoc(doc(db, 'users', activeSub.moderation.moderatedBy));
// //                         if (s.exists()) setModeratorProfile(s.data());
// //                     }
// //                     const facId = activeSub.latestCoachingLog?.facilitatorId || activeSub.grading?.facilitatorId;
// //                     if (facId) {
// //                         const s = await getDoc(doc(db, 'users', facId));
// //                         if (s.exists()) setFacilitatorProfile(s.data());
// //                     }
// //                 } else {
// //                     toast.error('Assessment unavailable. It may not be published yet.');
// //                 }
// //             } catch (err) {
// //                 console.error("Fatal error loading assessment data:", err);
// //                 toast.error('Failed to load assessment data.');
// //             } finally {
// //                 setLoading(false);
// //             }
// //         };

// //         if (timeOffset !== null) load();
// //     }, [assessmentId, user?.uid, timeOffset]);

// //     // REAL-TIME SUBMISSION LISTENER
// //     useEffect(() => {
// //         const currentUid = auth.currentUser?.uid || user?.uid;
// //         if (!currentUid || !assessmentId) return;

// //         const q = query(
// //             collection(db, 'learner_submissions'),
// //             where('assessmentId', '==', assessmentId),
// //             where('authUid', '==', currentUid)
// //         );

// //         const unsub = onSnapshot(q, (snap) => {
// //             if (!snap.empty) {
// //                 const activeSub: any = snap.docs
// //                     .map(d => ({ id: d.id, ...d.data() }))
// //                     .sort((a: any, b: any) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime())[0];

// //                 setSubmission((prev: any) => {
// //                     if (!prev || JSON.stringify(prev) !== JSON.stringify(activeSub)) {
// //                         return activeSub;
// //                     }
// //                     return prev;
// //                 });
// //             }
// //         }, (err) => {
// //             console.warn("Real-time submission listener handled error:", err.message);
// //         });

// //         return () => unsub();
// //     }, [user?.uid, assessmentId]);

// //     // SUMMATIVE COMPLIANCE & FORMATIVE CHECK LISTENER
// //     useEffect(() => {
// //         const currentUid = auth.currentUser?.uid || user?.uid;
// //         if (!submission || !currentUid || !submission.cohortId || !submission.moduleNumber) return;

// //         const _isSummative = submission.type?.toLowerCase().includes('summative');
// //         if (_isSummative) {
// //             const logsQ = query(
// //                 collection(db, 'curriculum_logs'),
// //                 where('cohortId', '==', submission.cohortId),
// //                 where('moduleCode', '==', submission.moduleNumber)
// //             );

// //             const unsubLogs = onSnapshot(logsQ, (snap) => {
// //                 setModuleLogs(snap.docs.map(d => ({ id: d.id, ...d.data() })));
// //             }, (err) => {
// //                 console.warn("Curriculum logs snapshot handled error:", err.message);
// //             });

// //             const formQ = query(
// //                 collection(db, 'learner_submissions'),
// //                 where('authUid', '==', currentUid),
// //                 where('moduleNumber', '==', submission.moduleNumber),
// //                 where('competency', '==', 'C'),
// //                 where('status', 'in', ['graded', 'moderated', 'appealed'])
// //             );

// //             const unsubForm = onSnapshot(formQ, (snap) => {
// //                 setPassedFormative(!snap.empty);
// //             }, (err) => {
// //                 console.warn("Formative status check handled error:", err.message);
// //             });

// //             return () => { unsubLogs(); unsubForm(); };
// //         }
// //     }, [submission?.id, user?.uid, submission?.type, submission?.cohortId, submission?.moduleNumber]);

// //     useEffect(() => {
// //         if (assessment?.scheduledDate && !isSubmitted && !isAdminIntercept && !submission?.overrideUnlock && !isMissed && !isViolation) {
// //             const interval = setInterval(() => {
// //                 const startTime = moment(assessment.scheduledDate).valueOf();
// //                 const now = getSecureNow();
// //                 const difference = startTime - now;
// //                 if (difference <= 0) {
// //                     setTimeToStart(0);
// //                     clearInterval(interval);
// //                 } else {
// //                     setTimeToStart(difference);
// //                 }
// //             }, 1000);
// //             return () => clearInterval(interval);
// //         }
// //     }, [assessment?.scheduledDate, isSubmitted, isAdminIntercept, submission?.overrideUnlock, isMissed, isViolation, getSecureNow]);

// //     const isReattemptOrOverride = (submission?.attemptNumber || 1) > 1 || submission?.overrideUnlock === true || submission?.hasOverride === true;
// //     const isScheduledLocked = assessment?.scheduledDate && moment(assessment.scheduledDate).valueOf() > getSecureNow() && !isSubmitted && !isAdminIntercept && !isReattemptOrOverride && !isMissed && !isViolation;

// //     useEffect(() => {
// //         const isReattemptOrOverride = (submission?.attemptNumber || 1) > 1 || submission?.overrideUnlock === true || submission?.hasOverride === true;

// //         if (isNotStarted && assessment?.isScheduled && assessment?.scheduledDate && !isReattemptOrOverride && !isViolation) {

// //             // 🚀 THE FIX: If the deadline had ALREADY passed when the page loaded, 
// //             // an admin intentionally reset this submission to let them take it late. 
// //             // Do not auto-sweep them!
// //             const initialEndMs = getAssessmentEndMs();
// //             if (initialEndMs && playerMountTimeRef.current > initialEndMs) {
// //                 return; // Bail out of the auto-sweep interval completely
// //             }

// //             const interval = setInterval(() => {
// //                 const endMs = getAssessmentEndMs();
// //                 if (endMs && getSecureNow() >= endMs) {
// //                     updateDoc(doc(db, 'learner_submissions', submission.id), {
// //                         status: 'missed',
// //                         systemNote: `Auto-swept by frontend player: Learner failed to start within the allotted timeframe.`
// //                     }).catch(() => { });
// //                     setSubmission((prev: any) => ({ ...prev, status: 'missed' }));
// //                     clearInterval(interval);
// //                 }
// //             }, 10000);
// //             return () => clearInterval(interval);
// //         }
// //     }, [isNotStarted, assessment, submission, isViolation, getAssessmentEndMs, getSecureNow]);

// //     useEffect(() => {
// //         if (!assessment || !submission || isPracticalModule || isGloballyLocked || showGate || isMissed || isViolation || currentStatus !== 'in_progress') return;

// //         const updateTimer = () => {
// //             const now = getSecureNow();
// //             const endMs = getAssessmentEndMs();
// //             if (endMs) {
// //                 const calculatedLeft = Math.max(0, Math.floor((endMs - now) / 1000));
// //                 setTimeLeft(calculatedLeft);

// //                 if (calculatedLeft <= 0) {
// //                     toast.error("Time is up! Auto-submitting.");
// //                     setAnswers(latestAnswers => {
// //                         if (submission?.id) {
// //                             forceAutoSubmit(submission.id, latestAnswers);
// //                         }
// //                         return latestAnswers;
// //                     });
// //                 }
// //             }
// //         };

// //         updateTimer();
// //         const id = setInterval(updateTimer, 1000);
// //         return () => clearInterval(id);
// //     }, [isGloballyLocked, showGate, isPracticalModule, isMissed, isViolation, currentStatus, assessment, submission, getAssessmentEndMs, getSecureNow]);

// //     useEffect(() => {
// //         const fetchApprovedLogs = async () => {
// //             const currentUid = auth.currentUser?.uid || user?.uid;
// //             if (!currentUid || assessment?.moduleType !== 'workplace' || !assessment?.id) {
// //                 setLogsLoading(false);
// //                 return;
// //             }
// //             try {
// //                 setLogsLoading(true);
// //                 const logsRef = collection(db, 'workplace_logs');
// //                 const q = query(
// //                     logsRef,
// //                     where('learnerId', '==', currentUid),
// //                     where('moduleId', '==', assessment.id),
// //                     where('status', '==', 'Approved')
// //                 );
// //                 const snapshot = await getDocs(q);
// //                 const fetchedLogs = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
// //                 setApprovedLogs(fetchedLogs);
// //             } catch (error: any) {
// //                 console.warn('Error fetching approved workplace logs:', error.message);
// //             } finally {
// //                 setLogsLoading(false);
// //             }
// //         };
// //         fetchApprovedLogs();
// //     }, [user?.uid, assessment?.id, assessment?.moduleType]);

// //     // LEGACY & MULTI-TIER GRADING RESOLVER
// //     const getBlockGrading = (blockId: string) => {
// //         const g = submission?.grading || {};
// //         const m = submission?.moderation || {};
// //         const mLayer = m.breakdown?.[blockId] || {};
// //         const aLayer = g.assessorBreakdown?.[blockId] || {};
// //         const fLayer = g.facilitatorBreakdown?.[blockId] || {};
// //         const legacyLayer = g.breakdown?.[blockId] || {};

// //         let activeLayer = fLayer || legacyLayer || {};
// //         const hasAssessorMarks = !!g.assessorBreakdown?.[blockId];

// //         if (isAssDone || hasAssessorMarks) {
// //             activeLayer = aLayer;
// //         }
// //         if (isModDone || m.breakdown?.[blockId]) {
// //             activeLayer = mLayer;
// //         }

// //         return {
// //             score: activeLayer?.score !== undefined ? activeLayer.score : legacyLayer?.score,
// //             isCorrect: activeLayer?.isCorrect !== undefined ? activeLayer.isCorrect : legacyLayer?.isCorrect,
// //             // 🚀 SUMMATIVE BYPASS: Hide facilitator feedback & marks from learner
// //             facIsCorrect: isSummative ? undefined : (fLayer?.isCorrect !== undefined ? fLayer.isCorrect : legacyLayer?.isCorrect),
// //             assIsCorrect: aLayer?.isCorrect,
// //             modIsCorrect: mLayer?.isCorrect,
// //             feedback: activeLayer?.feedback || legacyLayer?.feedback || '',
// //             facFeedback: isSummative ? '' : (fLayer?.feedback || legacyLayer?.feedback || ''),
// //             assFeedback: aLayer?.feedback || '',
// //             modFeedback: mLayer?.feedback || '',
// //             criteriaResults: activeLayer?.criteriaResults || fLayer?.criteriaResults || legacyLayer?.criteriaResults || [],
// //         };
// //     };

// //     let grandTotalAwarded = 0;
// //     let grandTotalMax = 0;
// //     const sectionTotals: Record<string, { total: number; awarded: number }> = {};
// //     let currentSectionId = '';

// //     if (assessment?.blocks) {
// //         assessment.blocks.forEach((block: any) => {
// //             if (block.type === 'section') {
// //                 currentSectionId = block.id;
// //                 sectionTotals[currentSectionId] = { total: 0, awarded: 0 };
// //             } else if (['mcq', 'text', 'task', 'checklist', 'logbook', 'qcto_workplace'].includes(block.type)) {
// //                 const { score } = getBlockGrading(block.id);
// //                 const maxMarks = Number(block.marks) || 0;
// //                 const awarded = Number(score) || 0;
// //                 grandTotalMax += maxMarks;

// //                 if (score !== undefined && score !== null) {
// //                     grandTotalAwarded += awarded;
// //                 }

// //                 if (currentSectionId) {
// //                     sectionTotals[currentSectionId].total += maxMarks;
// //                     if (score !== undefined && score !== null) {
// //                         sectionTotals[currentSectionId].awarded += awarded;
// //                     }
// //                 }
// //             }
// //         });
// //     }
// //     const grandTotalPct = grandTotalMax > 0 ? Math.round((grandTotalAwarded / grandTotalMax) * 100) : 0;
// //     const savedFacRole = submission?.grading?.facilitatorRole || null;

// //     const getCompetencyStatus = () => {
// //         if (!isAssDone) return null;

// //         if (isRemediation && !isGloballyLocked) return null;

// //         const passPct = assessment?.passPercentage || 80;
// //         const passDecimal = passPct / 100;

// //         const compStr = (submission?.competency || submission?.overallCompetency || submission?.outcome || '').toString().toLowerCase();

// //         let isCompetent = compStr === 'c' || compStr === 'competent' || compStr === 'hc' || compStr === '4' || compStr === '3';

// //         if (!isWorkplaceModule && !isCompetent && grandTotalAwarded !== undefined && (assessment?.totalMarks || grandTotalMax)) {
// //             isCompetent = grandTotalAwarded >= (assessment?.totalMarks || grandTotalMax) * passDecimal;
// //         }

// //         return {
// //             label: isCompetent ? 'Competent (C)' : 'Not Yet Competent (NYC)',
// //             color: isModDone ? 'var(--mlab-green)' : 'var(--mlab-red)',
// //             subtext: isModDone ? 'Final Results Verified & Endorsed.' : isCompetent ? 'Result pending internal moderation sign-off.' : 'Remediation may be required.',
// //             score: isWorkplaceModule ? undefined : grandTotalAwarded,
// //             percentage: grandTotalPct,
// //             isCompetent,
// //         };
// //     };

// //     const outcome = getCompetencyStatus();

// //     const handleStartAssessment = async () => {
// //         if (!startDeclarationChecked || (needsRemediationGate && !coachingAckChecked) || isViolation) return;
// //         setIsStarting(true);
// //         setSaving(true);

// //         let t = new Date(getSecureNow()).toISOString();

// //         try {
// //             const functions = getFunctions();
// //             const startFn = httpsCallable(functions, 'startAssessment');

// //             try {
// //                 const res = await startFn({
// //                     submissionId: submission.id,
// //                     assessmentId: assessmentId,
// //                     learnerId: learnerProfile?.id || user?.uid || submission?.authUid || submission?.learnerId,
// //                     cohortId: submission.cohortId
// //                 });
// //                 const data = res.data as any;
// //                 if (data?.startedAt) t = data.startedAt;
// //             } catch (cfErr: any) {
// //                 if (cfErr?.code === 'functions/failed-precondition' || cfErr?.code === 'functions/permission-denied') {
// //                     throw cfErr;
// //                 }
// //                 console.warn("Cloud function fallback triggered:", cfErr.message);
// //             }

// //             // --- Determine if the learner is starting late ---
// //             let isLateSubmission = false;
// //             if (assessment.isScheduled && assessment.scheduledDate) {
// //                 const baseLimit = assessment.moduleInfo?.timeLimit || assessment.timeLimit || 0;
// //                 const scheduledEndMs = moment(assessment.scheduledDate).valueOf() + (baseLimit * 60 * 1000);

// //                 // If they are starting after the strict window closed, flag it as late
// //                 if (new Date(t).getTime() > scheduledEndMs) {
// //                     isLateSubmission = true;
// //                 }
// //             }

// //             // --- Build the payload ---
// //             let payload: any = {
// //                 status: 'in_progress',
// //                 startedAt: t
// //             };

// //             // 🚀 Explicitly log the late status and capture any existing admin override notes
// //             if (isLateSubmission) {
// //                 payload.isLateSubmission = true;
// //                 payload.lateStartDetails = {
// //                     acknowledgedLateStartAt: t,
// //                     reason: submission?.systemNote || submission?.overrideReason || 'System Override: Late Access Granted'
// //                 };
// //             }

// //             if (needsRemediationGate) {
// //                 payload['latestCoachingLog.acknowledged'] = true;
// //                 payload['latestCoachingLog.acknowledgedAt'] = t;
// //                 payload['latestCoachingLog.learnerSignatureUrl'] = learnerProfile?.signatureUrl || null;
// //             }

// //             await updateDoc(doc(db, 'learner_submissions', submission.id), payload);

// //             setSubmission((p: any) => ({
// //                 ...p,
// //                 status: 'in_progress',
// //                 startedAt: t,
// //                 isLateSubmission: payload.isLateSubmission || p.isLateSubmission,
// //                 lateStartDetails: payload.lateStartDetails || p.lateStartDetails,
// //                 latestCoachingLog: p.latestCoachingLog && needsRemediationGate
// //                     ? { ...p.latestCoachingLog, acknowledged: true, acknowledgedAt: t, learnerSignatureUrl: learnerProfile?.signatureUrl }
// //                     : p.latestCoachingLog
// //             }));

// //             try {
// //                 const analytics = getAnalytics();
// //                 logEvent(analytics, 'start_assessment', {
// //                     assessment_id: assessmentId,
// //                     assessment_title: assessment?.title || '',
// //                     cohort_id: submission?.cohortId || '',
// //                     learner_id: user?.uid || '',
// //                     attempt_number: submission?.attemptNumber || 1,
// //                     is_late_submission: isLateSubmission
// //                 });
// //             } catch (e) { /* Analytics blocked */ }

// //             const timeLim = assessment.moduleInfo?.timeLimit || assessment.timeLimit || 0;
// //             if (!isPracticalModule && timeLim > 0) {
// //                 const extraTime = submission?.extraTimeGranted || 0;
// //                 const totalDurationSecs = (timeLim + extraTime) * 60;
// //                 let calculatedLeft = totalDurationSecs;

// //                 const isReattemptOrOverride = (submission?.attemptNumber || 1) > 1 || submission?.overrideUnlock === true || submission?.hasOverride === true;

// //                 if (assessment.isScheduled && assessment.scheduledDate && !isReattemptOrOverride) {
// //                     const scheduledEndMs = moment(assessment.scheduledDate).valueOf() + (totalDurationSecs * 1000);
// //                     const actualStartMs = new Date(t).getTime();

// //                     // Enforce strict window ONLY if they started before the deadline expired.
// //                     // If they are starting late (e.g. sick learner next day), give them the full duration.
// //                     if (actualStartMs < scheduledEndMs) {
// //                         calculatedLeft = Math.max(0, Math.floor((scheduledEndMs - getSecureNow()) / 1000));
// //                     }
// //                 }

// //                 setTimeLeft(calculatedLeft);
// //             }
// //         } catch (err: any) {
// //             toast.error(err.message || 'Failed to start assessment. Please check compliance.');
// //         } finally {
// //             setSaving(false);
// //             setIsStarting(false);
// //         }
// //     };

// //     const triggerAutoSave = (newAnswers: any) => {
// //         if (currentStatus !== 'in_progress') return;
// //         if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current);
// //         setSaving(true);
// //         saveTimeoutRef.current = setTimeout(async () => {
// //             if (!submission?.id) return;
// //             try {
// //                 await updateDoc(doc(db, 'learner_submissions', submission.id), { answers: newAnswers, lastSavedAt: new Date(getSecureNow()).toISOString() });
// //             } catch {
// //                 toast.error('Auto-save failed.');
// //             } finally {
// //                 setSaving(false);
// //             }
// //         }, 1200);
// //     };

// //     const SNAPSHOT_INLINE_LIMIT = 200_000;
// //     const codeSaveTimeoutRef = useRef<NodeJS.Timeout | null>(null);

// //     const saveCodeSnapshot = useCallback(async (blockId: string, snapshot: any, dependencies?: Record<string, string>, immediate?: boolean) => {
// //         if (currentStatus !== 'in_progress') return;

// //         setCodeSnapshots(prev => ({ ...prev, [blockId]: snapshot }));

// //         const doWrite = async () => {
// //             if (!submission?.id || currentStatus !== 'in_progress') return;
// //             setSaving(true);
// //             try {
// //                 let fieldPayload: any;

// //                 if (typeof snapshot === 'string' && snapshot.length > SNAPSHOT_INLINE_LIMIT) {
// //                     const path = `code_snapshots/${submission.id}/${blockId}.json`;
// //                     await uploadString(fbStorageRef(getStorage(), path), snapshot);
// //                     fieldPayload = { storagePath: path, dependencies: dependencies || {}, lastSavedAt: new Date().toISOString() };
// //                 } else {
// //                     fieldPayload = { snapshot, dependencies: dependencies || {}, lastSavedAt: new Date().toISOString() };
// //                 }

// //                 const existingBlockAns = answersRef.current[blockId];
// //                 let finalBlockAns: any;

// //                 if (existingBlockAns && typeof existingBlockAns === 'object' && ('text' in existingBlockAns || 'uploadUrl' in existingBlockAns || 'url' in existingBlockAns || 'codeData' in existingBlockAns)) {
// //                     finalBlockAns = { ...existingBlockAns, codeData: fieldPayload };
// //                 } else {
// //                     finalBlockAns = fieldPayload;
// //                 }

// //                 const updatedAnswers = { ...answersRef.current, [blockId]: finalBlockAns };
// //                 answersRef.current = updatedAnswers;
// //                 setAnswers(updatedAnswers);

// //                 await updateDoc(doc(db, 'learner_submissions', submission.id), {
// //                     [`answers.${blockId}`]: finalBlockAns,
// //                     lastSavedAt: new Date().toISOString()
// //                 });
// //             } catch (err) {
// //                 console.error(`Failed to save code for block [${blockId}]:`, err);
// //                 toast.error('Failed to save your code changes.');
// //                 throw err;
// //             } finally {
// //                 setSaving(false);
// //             }
// //         };

// //         if (immediate) {
// //             if (codeSaveTimeoutRef.current) clearTimeout(codeSaveTimeoutRef.current);
// //             await doWrite();
// //         } else {
// //             if (codeSaveTimeoutRef.current) clearTimeout(codeSaveTimeoutRef.current);
// //             codeSaveTimeoutRef.current = setTimeout(() => { doWrite(); }, 1200);
// //         }
// //     }, [submission?.id, currentStatus, toast]);

// //     const handleAnswerChange = (blockId: string, value: any) => {
// //         if (isGloballyLocked || isBlockVerified(blockId) || currentStatus !== 'in_progress') return;
// //         setAnswers(p => { const n = { ...p, [blockId]: value }; answersRef.current = n; triggerAutoSave(n); return n; });
// //     };
// //     const handleTaskAnswerChange = (blockId: string, field: string, value: any) => {
// //         if (isGloballyLocked || isBlockVerified(blockId) || currentStatus !== 'in_progress') return;
// //         setAnswers(p => {
// //             const existing = typeof p[blockId] === 'string' ? { text: p[blockId] } : (p[blockId] || {});
// //             const n = { ...p, [blockId]: { ...existing, [field]: value } };
// //             answersRef.current = n;
// //             triggerAutoSave(n);
// //             return n;
// //         });
// //     };
// //     const handleNestedAnswerChange = (blockId: string, nestedKey: string, field: string, value: any) => {
// //         if (isGloballyLocked || isBlockVerified(blockId) || currentStatus !== 'in_progress') return;
// //         setAnswers(p => {
// //             const blockAns = typeof p[blockId] === 'object' ? (p[blockId] || {}) : {};
// //             const raw = blockAns[nestedKey];
// //             const itemAns = typeof raw === 'string' ? { text: raw } : (raw || {});
// //             const n = { ...p, [blockId]: { ...blockAns, [nestedKey]: { ...itemAns, [field]: value } } };
// //             answersRef.current = n;
// //             triggerAutoSave(n); return n;
// //         });
// //     };

// //     const handleFileUpload = (file: File, blockId: string, nestedKey?: string) => {
// //         if (!file || isGloballyLocked || isBlockVerified(blockId) || currentStatus !== 'in_progress') return;
// //         const pKey = nestedKey ? `${blockId}_${nestedKey}` : blockId;
// //         setUploadProgress(p => ({ ...p, [pKey]: 0 }));
// //         setSaving(true);
// //         toast.info(`Uploading ${file.name}…`);
// //         try {
// //             const storage = getStorage();
// //             const ref = fbStorageRef(storage, `evidence/${submission.id}/${blockId}_${Date.now()}_${file.name}`);
// //             const task = uploadBytesResumable(ref, file);
// //             task.on('state_changed',
// //                 snap => setUploadProgress(p => ({ ...p, [pKey]: Math.round((snap.bytesTransferred / snap.totalBytes) * 100) })),
// //                 err => {
// //                     console.error("Firebase Storage Upload Error:", err);
// //                     toast.error(`Upload failed: ${err.message}. Please try again.`);
// //                     if (nestedKey) handleNestedAnswerChange(blockId, nestedKey, 'uploadUrl', '');
// //                     else handleTaskAnswerChange(blockId, 'uploadUrl', '');
// //                     setUploadProgress(p => { const n = { ...p }; delete n[pKey]; return n; });
// //                     setSaving(false);
// //                 },
// //                 async () => {
// //                     const url = await getDownloadURL(task.snapshot.ref);
// //                     if (nestedKey) handleNestedAnswerChange(blockId, nestedKey, 'uploadUrl', url);
// //                     else handleTaskAnswerChange(blockId, 'uploadUrl', url);
// //                     toast.success(`Uploaded: ${file.name}`);
// //                     setUploadProgress(p => { const n = { ...p }; delete n[pKey]; return n; });
// //                     setSaving(false);
// //                 }
// //             );
// //         } catch (err: any) {
// //             toast.error(`Upload failed: ${err.message}`);
// //             setUploadProgress(p => { const n = { ...p }; delete n[pKey]; return n; });
// //             setSaving(false);
// //         }
// //     };

// //     const forceAutoSubmit = async (subId: string, currentAnswers: any) => {
// //         const st = String(submission?.status || '').toLowerCase();
// //         if (st !== 'in_progress') return;

// //         setSaving(true);
// //         const t = new Date(getSecureNow()).toISOString();
// //         const activeSurveyId = assessment?.surveyId || submission?.surveyId;

// //         try {
// //             await runTransaction(db, async (transaction) => {
// //                 const subRef = doc(db, 'learner_submissions', subId);
// //                 const subSnap = await transaction.get(subRef);
// //                 if (!subSnap.exists()) return;

// //                 const currentStatus = String(subSnap.data().status || '').toLowerCase();
// //                 if (['submitted', 'facilitator_reviewed', 'graded', 'moderated', 'appealed', 'missed', 'violation', 'terminated'].includes(currentStatus)) {
// //                     return;
// //                 }

// //                 transaction.update(subRef, {
// //                     answers: currentAnswers,
// //                     status: 'submitted',
// //                     submittedAt: t,
// //                     autoSubmitted: true,
// //                     learnerDeclaration: {
// //                         agreed: true,
// //                         timestamp: t,
// //                         learnerName: learnerProfile?.fullName || user?.fullName || 'Unknown',
// //                         learnerIdNumber: learnerProfile?.idNumber || 'Unknown',
// //                         signatureUrl: learnerProfile?.signatureUrl || null
// //                     },
// //                 });
// //             });

// //             try {
// //                 const analytics = getAnalytics();
// //                 logEvent(analytics, 'submit_assessment', {
// //                     assessment_id: assessmentId,
// //                     assessment_title: assessment?.title || '',
// //                     cohort_id: submission?.cohortId || '',
// //                     learner_id: user?.uid || '',
// //                     attempt_number: submission?.attemptNumber || 1,
// //                     is_auto_submit: true
// //                 });
// //             } catch (e) { /* Analytics blocked */ }

// //             toast.success("Time's up! Auto-submitted.");

// //             if (activeSurveyId) {
// //                 setShowSurveyModal(true);
// //             } else {
// //                 safeNavigateBack();
// //             }
// //         } catch (e) {
// //             console.error("Auto-submit transaction failed:", e);
// //         } finally {
// //             setSaving(false);
// //         }
// //     };

// //     const validateChecklistEvidence = () => {
// //         try {
// //             for (const block of assessment?.blocks || []) {
// //                 if (block.type === 'checklist' && block.requireEvidencePerCriterion !== false) {
// //                     for (let i = 0; i < (block.criteria?.length || 0); i++) {
// //                         const raw = answers?.[block.id]?.[`evidence_${i}`];
// //                         const ev = typeof raw === 'string' ? { text: raw } : (raw || {});
// //                         const textClean = typeof ev?.text === 'string' ? ev.text.replace(/<[^>]*>?/gm, '').trim() : '';
// //                         const has = !!(textClean || ev?.url?.trim() || ev?.code?.trim() || ev?.uploadUrl?.trim());

// //                         if (!has) {
// //                             return { valid: false, message: `Please provide evidence for task ${i + 1} in "${block.title || 'Checklist'}".` };
// //                         }
// //                     }
// //                 }
// //                 if (block.type === 'qcto_workplace') {
// //                     const bAns = answers?.[block.id] || {};
// //                     for (const wa of block.workActivities || []) {
// //                         if (!bAns[`wa_${wa.id}_declaration`]) {
// //                             return { valid: false, message: `Please sign the declaration for Work Activity ${wa.code}.` };
// //                         }
// //                         for (const se of wa.evidenceItems || []) {
// //                             const ev = bAns[`se_${se.id}`] || {};
// //                             const textClean = typeof ev?.text === 'string' ? ev.text.replace(/<[^>]*>?/gm, '').trim() : '';
// //                             const has = !!(textClean || ev?.url?.trim() || ev?.uploadUrl?.trim());
// //                             if (!has) {
// //                                 return { valid: false, message: `Please provide evidence for ${se.code} in ${wa.code}.` };
// //                             }
// //                         }
// //                     }
// //                 }
// //             }
// //             return { valid: true };
// //         } catch (err) {
// //             return { valid: true };
// //         }
// //     };

// //     const triggerSubmitConfirm = () => {
// //         if (isViolation) return;
// //         if (!declarationChecked) {
// //             toast.warning('Please check the "Learner Final Declaration" box before submitting.');
// //             return;
// //         }

// //         if (Object.keys(uploadProgress).length > 0) {
// //             toast.warning("Files are currently uploading. Please wait until uploads complete.");
// //             return;
// //         }

// //         if (assessment?.moduleType === 'workplace' && !isSECAM) {
// //             const workplaceBlocks = assessment?.blocks?.filter((b: any) => b.type === 'qcto_workplace') || [];
// //             for (const block of workplaceBlocks) {
// //                 for (const wa of block.workActivities || []) {
// //                     const hasApprovedLog = (approvedLogs || []).some(log => log.workActivityId === wa.id);
// //                     if (!hasApprovedLog) {
// //                         toast.error(`Missing approved log for Work Activity: ${wa.code}. You cannot submit until your mentor approves this task.`);
// //                         return;
// //                     }
// //                 }
// //             }
// //         }

// //         if (isAwaitingSignoff || isPracticalModule) {
// //             const chk = validateChecklistEvidence() as any;
// //             if (!chk.valid) {
// //                 toast.warning(chk.message);
// //                 return;
// //             }
// //         }

// //         setShowSubmitConfirm(true);
// //     };

// //     const executeSubmit = async () => {
// //         if (isViolation) return;
// //         setShowSubmitConfirm(false);
// //         setSaving(true);

// //         const activeVMs = (window as any).__ACTIVE_VMS || {};
// //         for (const blockId of Object.keys(activeVMs)) {
// //             try {
// //                 const vm = activeVMs[blockId];
// //                 const snapshot = await vm.getFsSnapshot();

// //                 answers[blockId] = {
// //                     snapshot,
// //                     lastSavedAt: new Date().toISOString()
// //                 };
// //             } catch (err) {
// //                 console.error(`Failed to capture snapshot for sandbox ${blockId}:`, err);
// //             }
// //         }

// //         const t = new Date(getSecureNow()).toISOString();
// //         const nextStatus = isAwaitingSignoff ? 'facilitator_reviewed' : 'submitted';
// //         const activeSurveyId = assessment?.surveyId || submission?.surveyId;

// //         try {
// //             await runTransaction(db, async (transaction) => {
// //                 const subRef = doc(db, 'learner_submissions', submission.id);
// //                 const subSnap = await transaction.get(subRef);
// //                 if (!subSnap.exists()) throw new Error("Submission not found");

// //                 const currentStatus = String(subSnap.data().status || '').toLowerCase();
// //                 if (['violation', 'terminated', 'missed'].includes(currentStatus)) {
// //                     throw new Error("Assessment is locked due to a security violation.");
// //                 }

// //                 transaction.update(subRef, {
// //                     answers,
// //                     status: nextStatus,
// //                     submittedAt: t,
// //                     learnerDeclaration: {
// //                         agreed: true,
// //                         timestamp: t,
// //                         learnerName: learnerProfile?.fullName || user?.fullName || 'Unknown',
// //                         learnerIdNumber: learnerProfile?.idNumber || 'Unknown',
// //                         signatureUrl: learnerProfile?.signatureUrl || null
// //                     }
// //                 });
// //             });

// //             try {
// //                 const analytics = getAnalytics();
// //                 logEvent(analytics, 'submit_assessment', {
// //                     assessment_id: assessmentId,
// //                     assessment_title: assessment?.title || '',
// //                     cohort_id: submission?.cohortId || '',
// //                     learner_id: user?.uid || '',
// //                     attempt_number: submission?.attemptNumber || 1,
// //                     is_auto_submit: false
// //                 });
// //             } catch (e) { /* Analytics blocked */ }

// //             toast.success(isAwaitingSignoff ? 'Observation acknowledged and submitted!' : 'Assessment submitted successfully!');

// //             if (activeSurveyId) {
// //                 setShowSurveyModal(true);
// //             } else {
// //                 safeNavigateBack();
// //             }

// //             setTimeout(() => window.scrollTo(0, 0), 1000);
// //         } catch (error: any) {
// //             console.error("❌ Submission Error:", error);
// //             toast.error(`Failed to submit: ${error.message}`);
// //         } finally {
// //             setSaving(false);
// //         }
// //     };

// //     const executeAppeal = async (reason: string) => {
// //         setShowAppealModal(false);
// //         setSaving(true);
// //         try {
// //             await updateDoc(doc(db, 'learner_submissions', submission.id), {
// //                 status: 'appealed',
// //                 appeal: { reason, date: new Date().toISOString(), status: 'pending' },
// //                 lastStaffEditAt: new Date().toISOString()
// //             });

// //             try {
// //                 const analytics = getAnalytics();
// //                 logEvent(analytics, 'appeal_assessment', {
// //                     assessment_id: assessmentId,
// //                     cohort_id: submission?.cohortId || '',
// //                     learner_id: user?.uid || ''
// //                 });
// //             } catch (e) { /* Analytics blocked */ }

// //             toast.success("Formal appeal lodged successfully.");
// //             setSubmission((p: any) => ({ ...p, status: 'appealed', appeal: { reason, date: new Date().toISOString(), status: 'pending' } }));
// //         } catch {
// //             toast.error("Failed to lodge appeal.");
// //         } finally { setSaving(false); }
// //     };

// //     const preventCopyPasteAndDrop = (e: React.ClipboardEvent | React.DragEvent | React.KeyboardEvent, allowOverride: boolean = false) => {
// //         if (!isGloballyLocked && !isPracticalModule && !allowOverride) {
// //             if (e.type === 'keydown') {
// //                 const keyEvent = e as React.KeyboardEvent;
// //                 if ((keyEvent.ctrlKey || keyEvent.metaKey) && ['c', 'v', 'x'].includes(keyEvent.key.toLowerCase())) {
// //                     keyEvent.preventDefault();
// //                     keyEvent.stopPropagation();
// //                     if (keyEvent.nativeEvent?.stopImmediatePropagation) {
// //                         keyEvent.nativeEvent.stopImmediatePropagation();
// //                     }
// //                     toast.warning("Keyboard shortcuts for Copy/Paste are disabled on Knowledge Modules.", 1500);

// //                     try {
// //                         const analytics = getAnalytics();
// //                         logEvent(analytics, 'proctor_violation', {
// //                             type: 'copy_paste_attempt',
// //                             assessment_id: assessmentId,
// //                             learner_id: user?.uid || ''
// //                         });
// //                     } catch (e) { /* Analytics blocked */ }

// //                     document.dispatchEvent(new CustomEvent('proctorViolation', { detail: "Academic Integrity Warning: Learner attempted to use Copy/Paste keyboard shortcuts." }));
// //                 }
// //             } else {
// //                 e.preventDefault();
// //                 e.stopPropagation();
// //                 if (e.nativeEvent?.stopImmediatePropagation) {
// //                     e.nativeEvent.stopImmediatePropagation();
// //                 }
// //                 toast.warning("Copying, pasting, and dropping content is disabled to ensure academic integrity.", 15000);

// //                 try {
// //                     const analytics = getAnalytics();
// //                     logEvent(analytics, 'proctor_violation', {
// //                         type: 'paste_drop_attempt',
// //                         assessment_id: assessmentId,
// //                         learner_id: user?.uid || ''
// //                     });
// //                 } catch (e) { /* Analytics blocked */ }

// //                 document.dispatchEvent(new CustomEvent('proctorViolation', { detail: "Academic Integrity Warning: Learner attempted to Paste or Drop external content into the assessment." }));
// //             }
// //         }
// //     };

// //     const generateCalendarLink = () => {
// //         if (!assessment?.scheduledDate) return "#";
// //         const formatToGCal = (date: Date) => date.toISOString().replace(/-|:|\.\d\d\d/g, "");
// //         const startTime = new Date(assessment.scheduledDate);
// //         const durationMinutes = assessment.moduleInfo?.timeLimit || assessment.timeLimit || 60;
// //         const endTime = new Date(startTime.getTime() + durationMinutes * 60000);
// //         const dtStart = formatToGCal(startTime);
// //         const dtEnd = formatToGCal(endTime);
// //         const eventTitle = encodeURIComponent(`mLab Assessment: ${assessment.title}`);
// //         const eventDetails = encodeURIComponent(
// //             `Your secure assessment module is scheduled.\n\nAccess Link: ${window.location.origin}/learner/assessment/${assessmentId}`
// //         );
// //         return `https://www.google.com/calendar/render?action=TEMPLATE&text=${eventTitle}&dates=${dtStart}/${dtEnd}&details=${eventDetails}&sf=true&output=xml`;
// //     };

// //     if (loading) return <LoadingScreen />;

// //     if (isAdminIntercept) {
// //         return (
// //             <AssessmentLockedScreen
// //                 type="admin"
// //                 assessmentId={assessmentId}
// //                 onBack={safeNavigateBack}
// //                 navigate={navigate}
// //             />
// //         );
// //     }

// //     if (!assessment || !submission) {
// //         return (
// //             <AssessmentLockedScreen
// //                 type="unavailable"
// //                 onBack={safeNavigateBack}
// //             />
// //         );
// //     }

// //     if (assessment?.status === 'upcoming' && !isAdminIntercept && !submission?.overrideUnlock) {
// //         return (
// //             <AssessmentLockedScreen
// //                 type="upcoming"
// //                 onBack={safeNavigateBack}
// //             />
// //         );
// //     }

// //     if (isScheduledLocked) {
// //         return (
// //             <AssessmentLockedScreen
// //                 type="scheduled"
// //                 assessment={assessment}
// //                 timeToStart={timeToStart}
// //                 getSecureNow={getSecureNow}
// //                 generateCalendarLink={generateCalendarLink}
// //                 onBack={safeNavigateBack}
// //             />
// //         );
// //     }

// //     if (isViolation) {
// //         return (
// //             <AssessmentViolationScreen
// //                 assessment={assessment}
// //                 submission={submission}
// //                 onBack={safeNavigateBack}
// //             />
// //         );
// //     }

// //     if (isMissed) {
// //         return (
// //             <AssessmentLockedScreen
// //                 type="missed"
// //                 onBack={safeNavigateBack}
// //             />
// //         );
// //     }

// //     if (showGate) {
// //         return (
// //             <>
// //                 <style>{`
// //                     .ap-pending-tooltip-wrap {
// //                         position: relative;
// //                         display: inline-flex;
// //                     }
// //                     .ap-pending-tooltip-wrap:hover .ap-pending-popover {
// //                         opacity: 1;
// //                         visibility: visible;
// //                         transform: translateX(-50%) translateY(0);
// //                     }
// //                     .ap-pending-popover {
// //                         position: absolute;
// //                         bottom: 125%;
// //                         left: 50%;
// //                         transform: translateX(-50%) translateY(4px);
// //                         width: 280px;
// //                         background: var(--mlab-blue, #073f4e);
// //                         color: #ffffff;
// //                         padding: 12px;
// //                         border-radius: 6px;
// //                         box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.3);
// //                         font-size: 0.78rem;
// //                         line-height: 1.4;
// //                         z-index: 9999;
// //                         opacity: 0;
// //                         visibility: hidden;
// //                         transition: all 0.2s ease-in-out;
// //                         pointer-events: none;
// //                         text-align: left;
// //                         border: 1px solid rgba(255, 255, 255, 0.15);
// //                     }
// //                     .ap-pending-popover::after {
// //                         content: '';
// //                         position: absolute;
// //                         top: 100%;
// //                         left: 50%;
// //                         transform: translateX(-50%);
// //                         border-width: 6px;
// //                         border-style: solid;
// //                         border-color: var(--mlab-blue, #073f4e) transparent transparent transparent;
// //                     }
// //                     .ap-pending-popover strong {
// //                         display: flex;
// //                         align-items: center;
// //                         gap: 5px;
// //                         color: var(--mlab-green, #94c73d);
// //                         font-size: 0.78rem;
// //                         text-transform: uppercase;
// //                         letter-spacing: 0.04em;
// //                         margin-bottom: 4px;
// //                     }
// //                     .ap-pending-popover p {
// //                         margin: 0 0 6px 0;
// //                         color: #e2e8f0;
// //                     }
// //                     .ap-pending-popover small {
// //                         display: block;
// //                         color: #94a3b8;
// //                         font-size: 0.68rem;
// //                         border-top: 1px solid rgba(255, 255, 255, 0.1);
// //                         padding-top: 4px;
// //                         margin-top: 4px;
// //                     }
// //                 `}</style>

// //                 {showScheduleModal && (
// //                     <ScheduleSessionModal
// //                         submission={submission}
// //                         assessment={assessment}
// //                         learnerProfile={learnerProfile}
// //                         user={user}
// //                         staffList={staff || []}
// //                         cohortsList={cohorts || []}
// //                         onClose={() => setShowScheduleModal(false)}
// //                         toast={toast}
// //                     />
// //                 )}

// //                 <AssessmentGate
// //                     isSECAM={isSECAM}
// //                     assessment={assessment}
// //                     submission={submission}
// //                     learnerProfile={learnerProfile}
// //                     isRemediation={isRemediation}
// //                     needsRemediationGate={needsRemediationGate}
// //                     isAppealUpheld={isAppealUpheld}
// //                     willBeProctored={willBeProctored}
// //                     isSummative={isSummative}
// //                     passedFormative={passedFormative}
// //                     hasOverride={hasOverride}
// //                     isFullyCompliant={isFullyCompliant}
// //                     pendingTopics={pendingTopics}
// //                     saving={saving}
// //                     isStarting={isStarting}
// //                     startDeclarationChecked={startDeclarationChecked}
// //                     coachingAckChecked={coachingAckChecked}
// //                     onStart={handleStartAssessment}
// //                     onBack={safeNavigateBack}
// //                     setStartDeclarationChecked={setStartDeclarationChecked}
// //                     setCoachingAckChecked={setCoachingAckChecked}
// //                     toast={toast}
// //                     onRequestSupport={() => setShowScheduleModal(true)}
// //                 />
// //             </>
// //         );
// //     }

// //     const activeSurveyId = assessment?.surveyId || submission?.surveyId;

// //     return (
// //         <div style={{ display: 'flex', flexDirection: 'column', minHeight: '100vh', background: '#f8fafc' }}>
// //             <AssessmentPlayerContent
// //                 isSECAM={isSECAM}
// //                 isSummative={isSummative}
// //                 user={user}
// //                 assessment={assessment}
// //                 submission={submission}
// //                 answers={answers}
// //                 learnerProfile={learnerProfile}
// //                 learnerEnrollment={learnerEnrollment}
// //                 assessorProfile={assessorProfile}
// //                 moderatorProfile={moderatorProfile}
// //                 facilitatorProfile={facilitatorProfile}
// //                 employers={employers}
// //                 staff={staff}
// //                 moduleLogs={moduleLogs}
// //                 approvedLogs={approvedLogs}
// //                 logsLoading={logsLoading}
// //                 saving={saving}
// //                 setSaving={setSaving}
// //                 uploadProgress={uploadProgress}
// //                 setUploadProgress={setUploadProgress}
// //                 activeTabs={activeTabs}
// //                 setActiveTabs={setActiveTabs}
// //                 timeLeft={timeLeft}
// //                 isGloballyLocked={isGloballyLocked}
// //                 isAwaitingSignoff={isAwaitingSignoff}
// //                 isPracticalModule={isPracticalModule}
// //                 isWorkplaceModule={isWorkplaceModule}
// //                 isRemediation={isRemediation}
// //                 isAppealUpheld={isAppealUpheld}
// //                 isFacDone={isFacDone}
// //                 isAssDone={isAssDone}
// //                 isModDone={isModDone}
// //                 isSubmitted={isSubmitted}
// //                 isMissed={isMissed}
// //                 showGate={showGate}
// //                 showLeaveWarning={showLeaveWarning}
// //                 setShowLeaveWarning={setShowLeaveWarning}
// //                 showSubmitConfirm={showSubmitConfirm}
// //                 setShowSubmitConfirm={setShowSubmitConfirm}
// //                 showAppealModal={showAppealModal}
// //                 setShowAppealModal={setShowAppealModal}
// //                 declarationChecked={declarationChecked}
// //                 setDeclarationChecked={setDeclarationChecked}
// //                 isMobileMenuOpen={isMobileMenuOpen}
// //                 setIsMobileMenuOpen={setIsMobileMenuOpen}
// //                 willBeProctored={willBeProctored}
// //                 savedFacRole={savedFacRole}
// //                 grandTotalAwarded={grandTotalAwarded}
// //                 grandTotalMax={grandTotalMax}
// //                 grandTotalPct={grandTotalPct}
// //                 sectionTotals={sectionTotals}
// //                 outcome={outcome}
// //                 safeNavigateBack={safeNavigateBack}
// //                 handleAnswerChange={handleAnswerChange}
// //                 handleTaskAnswerChange={handleTaskAnswerChange}
// //                 handleNestedAnswerChange={handleNestedAnswerChange}
// //                 handleFileUpload={handleFileUpload}
// //                 triggerSubmitConfirm={triggerSubmitConfirm}
// //                 executeSubmit={executeSubmit}
// //                 executeAppeal={executeAppeal}
// //                 preventCopyPasteAndDrop={preventCopyPasteAndDrop}
// //                 getBlockGrading={getBlockGrading}
// //                 isBlockVerified={isBlockVerified}
// //                 getSecureNow={getSecureNow}
// //                 toast={toast}
// //                 codeSnapshots={codeSnapshots}
// //                 saveCodeSnapshot={saveCodeSnapshot}
// //                 showSurveyModalIndicator={isSubmitted && Boolean(activeSurveyId)}
// //                 isSurveyCompleted={isSurveyCompleted}
// //                 onOpenSurveyModal={() => setShowSurveyModal(true)}
// //             />

// //             {showSurveyModal && activeSurveyId && (
// //                 <SurveyEnginePlayer
// //                     surveyId={activeSurveyId}
// //                     context={{
// //                         assessmentId: assessmentId,
// //                         cohortId: submission?.cohortId,
// //                         learnerId: submission?.learnerId || user?.uid || '',
// //                         learnerName: learnerProfile?.fullName || user?.fullName || '',
// //                         submissionId: submission?.id
// //                     }}
// //                     onComplete={() => {
// //                         setShowSurveyModal(false);
// //                         setIsSurveyCompleted(true);
// //                     }}
// //                     onSkip={() => {
// //                         setShowSurveyModal(false);
// //                     }}
// //                 />
// //             )}
// //         </div>
// //     );
// // };

// // export default AssessmentPlayer;

// // export const AssessmentViolationScreen: React.FC<{
// //     assessment: any;
// //     submission: any;
// //     onBack: () => void;
// // }> = ({ assessment, submission, onBack }) => {
// //     const [liveHistory, setLiveHistory] = useState<any[]>([]);

// //     useEffect(() => {
// //         const targetLearnerUid = submission?.authUid || submission?.learnerId || submission?.learnerDeclaration?.learnerAuthUid;
// //         const targetAssessmentId = assessment?.id || submission?.assessmentId;

// //         if (!targetLearnerUid || !targetAssessmentId) return;

// //         const sessionDocId = `${targetAssessmentId}_${targetLearnerUid}`;
// //         const unsub = onSnapshot(doc(db, 'live_proctor_sessions', sessionDocId), (snap) => {
// //             if (snap.exists()) {
// //                 const data = snap.data();
// //                 if (Array.isArray(data?.violationHistory) && data.violationHistory.length > 0) {
// //                     setLiveHistory(data.violationHistory);
// //                 }
// //             }
// //         }, (err) => {
// //             console.warn("Could not fetch live proctor session history:", err);
// //         });

// //         return () => unsub();
// //     }, [assessment?.id, submission]);

// //     const history = useMemo(() => {
// //         if (liveHistory.length > 0) return liveHistory;
// //         if (Array.isArray(submission?.violationHistory) && submission.violationHistory.length > 0) return submission.violationHistory;
// //         if (Array.isArray(submission?.warnings) && submission.warnings.length > 0) return submission.warnings;
// //         if (Array.isArray(submission?.incidents) && submission.incidents.length > 0) return submission.incidents;
// //         if (Array.isArray(submission?.proctorLogs) && submission.proctorLogs.length > 0) return submission.proctorLogs;

// //         const termReason = submission?.systemNote || submission?.latestWarning;
// //         if (termReason) {
// //             return [{
// //                 reason: termReason,
// //                 timestamp: submission?.updatedAt || submission?.submittedAt || new Date().toISOString()
// //             }];
// //         }

// //         return [];
// //     }, [liveHistory, submission]);

// //     const terminationReason = submission?.systemNote || submission?.latestWarning || "Proctoring Security Breach";

// //     return (
// //         <div className="lfm-overlay" style={{ overflowY: 'auto' }}>
// //             <div
// //                 className="lfm-modal"
// //                 style={{
// //                     maxWidth: '720px',
// //                     border: '2px solid var(--mlab-red)',
// //                     boxShadow: '0 25px 50px -12px rgba(239, 68, 68, 0.25)'
// //                 }}
// //             >
// //                 <div
// //                     className="lfm-header"
// //                     style={{
// //                         background: '#7f1d1d',
// //                         borderBottom: '3px solid var(--mlab-red)',
// //                         padding: '1.25rem 1.5rem'
// //                     }}
// //                 >
// //                     <h2 className="lfm-header__title">
// //                         <ShieldAlert size={22} style={{ color: '#fca5a5' }} />
// //                         <span>Academic Integrity Violation &bull; Assessment Locked</span>
// //                     </h2>
// //                 </div>

// //                 <div className="lfm-body">
// //                     <div className="lfm-error-banner" style={{ flexDirection: 'column', alignItems: 'stretch', gap: '0.85rem' }}>
// //                         <div>
// //                             <h3 style={{ margin: '0 0 4px 0', fontFamily: 'var(--font-heading)', fontSize: '1rem', color: '#991b1b', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
// //                                 {assessment?.title || 'Proctored Assessment'}
// //                             </h3>
// //                             <p style={{ margin: 0, fontSize: '0.82rem', color: '#b91c1c' }}>
// //                                 <strong>Status:</strong> Security Violation Flagged &bull; Attempt #{submission?.attemptNumber || 1}
// //                             </p>
// //                         </div>

// //                         <div
// //                             className="lfm-flags-panel"
// //                             style={{
// //                                 background: 'var(--mlab-white)',
// //                                 borderColor: '#fca5a5',
// //                                 borderLeftColor: 'var(--mlab-red)',
// //                                 padding: '0.75rem 1rem'
// //                             }}
// //                         >
// //                             <span style={{ fontSize: '0.68rem', fontWeight: 'bold', textTransform: 'uppercase', letterSpacing: '0.08em', color: '#991b1b', display: 'block', marginBottom: '3px' }}>
// //                                 Primary Termination Cause:
// //                             </span>
// //                             <p style={{ margin: 0, fontSize: '0.88rem', color: '#7f1d1d', fontWeight: 'bold', fontStyle: 'italic', lineHeight: 1.4 }}>
// //                                 "{terminationReason}"
// //                             </p>
// //                         </div>
// //                     </div>

// //                     <div>
// //                         <div className="lfm-section-hdr" style={{ color: '#991b1b', borderColor: 'var(--mlab-red)' }}>
// //                             <Zap size={14} style={{ color: 'var(--mlab-red)' }} />
// //                             <span>Recorded Breach Charges ({history.length} Incident{history.length !== 1 ? 's' : ''})</span>
// //                         </div>

// //                         {history.length === 0 ? (
// //                             <div className="lfm-flags-panel" style={{ fontStyle: 'italic', color: 'var(--mlab-grey)', fontSize: '0.85rem' }}>
// //                                 Security breach was flagged and logged directly to the Invigilator Dashboard.
// //                             </div>
// //                         ) : (
// //                             <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', maxHeight: '240px', overflowY: 'auto', paddingRight: '4px' }}>
// //                                 {history.map((item: any, idx: number) => (
// //                                     <div
// //                                         key={idx}
// //                                         className="lfm-flags-panel"
// //                                         style={{
// //                                             background: 'var(--mlab-bg)',
// //                                             borderColor: 'var(--mlab-border)',
// //                                             borderLeftColor: 'var(--mlab-red)',
// //                                             padding: '0.6rem 0.85rem',
// //                                             flexDirection: 'row',
// //                                             justifyContent: 'space-between',
// //                                             alignItems: 'flex-start'
// //                                         }}
// //                                     >
// //                                         <div>
// //                                             <span style={{ fontSize: '0.65rem', fontWeight: 'bold', color: 'var(--mlab-red)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
// //                                                 Incident #{idx + 1}
// //                                             </span>
// //                                             <p style={{ margin: '2px 0 0 0', fontSize: '0.85rem', fontWeight: 600, color: 'var(--mlab-blue)' }}>
// //                                                 {item.reason || item.message || item.type || "Proctoring Security Warning"}
// //                                             </p>
// //                                         </div>
// //                                         <span style={{ fontSize: '0.72rem', color: 'var(--mlab-grey)', whiteSpace: 'nowrap', fontWeight: 500 }}>
// //                                             {item.timestamp ? moment(item.timestamp).format('HH:mm:ss') : ''}
// //                                         </span>
// //                                     </div>
// //                                 ))}
// //                             </div>
// //                         )}
// //                     </div>

// //                     <div className="lfm-flags-panel" style={{ background: 'var(--mlab-light-blue)', borderLeftColor: 'var(--mlab-blue)' }}>
// //                         <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '4px' }}>
// //                             <Info size={14} style={{ color: 'var(--mlab-blue)' }} />
// //                             <strong style={{ fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.08em', color: 'var(--mlab-blue)' }}>
// //                                 What happens next?
// //                             </strong>
// //                         </div>
// //                         <p style={{ margin: 0, fontSize: '0.82rem', color: '#334155', lineHeight: 1.5 }}>
// //                             Webcam and screen capture snapshots recorded during this session have been saved to the Invigilator Dashboard. Your Assessor and Facilitator will review the incident logs.
// //                         </p>
// //                     </div>
// //                 </div>

// //                 <div className="lfm-footer">
// //                     <button
// //                         type="button"
// //                         onClick={onBack}
// //                         className="lfm-btn lfm-btn--primary"
// //                         style={{ background: '#7f1d1d' }}
// //                     >
// //                         <ArrowLeft size={14} /> Return to Portfolio
// //                     </button>
// //                 </div>
// //             </div>
// //         </div>
// //     );
// // };




// // // // src/pages/LearnerDashboard/AssessmentPlayer/AssessmentPlayer.tsx

// // // import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
// // // import { useParams, useNavigate, useLocation } from 'react-router-dom';
// // // import { doc, getDoc, updateDoc, collection, query, where, getDocs, setDoc, onSnapshot, runTransaction } from 'firebase/firestore';
// // // import { getStorage, ref as fbStorageRef, uploadBytesResumable, getDownloadURL, uploadString } from 'firebase/storage';
// // // import { getFunctions, httpsCallable } from 'firebase/functions';
// // // import { getAnalytics, logEvent } from 'firebase/analytics';
// // // import { db, auth } from '../../../lib/firebase';
// // // import { useStore } from '../../../store/useStore';
// // // import { useToast } from '../../../components/common/Toast/Toast';
// // // import './AssessmentPlayer.css';
// // // import moment from 'moment';
// // // import { createPortal } from 'react-dom';

// // // import { AssessmentGate } from './AssessmentGate';
// // // import { AssessmentLockedScreen } from './AssessmentLockedScreen';
// // // import AssessmentPlayerContent from './AssessmentPlayerContent';
// // // import { SurveyEnginePlayer } from '../../../components/common/SurveyEnginePlayer/SurveyEnginePlayer';
// // // import { ArrowLeft, Info, ShieldAlert, Zap, Calendar, Send, X } from 'lucide-react';

// // // const LoadingScreen: React.FC = () => (
// // //     <div className="ap-fullscreen" style={{ position: 'absolute', left: 0, right: 0, bottom: 0, top: 0 }}>
// // //         <div className="ap-loading-inner"><div className="ap-spinner" /><span className="ap-loading-inner__label">Loading Assessment…</span></div>
// // //     </div>
// // // );

// // // // ─── SUPPORT / RE-ASSESSMENT SCHEDULING MODAL ───
// // // const ScheduleSessionModal: React.FC<{
// // //     submission: any;
// // //     assessment: any;
// // //     learnerProfile: any;
// // //     user: any;
// // //     staffList: any[];
// // //     cohortsList: any[];
// // //     onClose: () => void;
// // //     toast: any;
// // // }> = ({ submission, assessment, learnerProfile, user, staffList, cohortsList, onClose, toast }) => {
// // //     const isMissedContext = submission?.status === 'missed';
// // //     const isNYCContext = ['NYC', 'DEV', '1', '2'].includes(String(submission?.competency || '').toUpperCase());

// // //     const defaultCategory = isMissedContext
// // //         ? 'Missed Assessment Re-schedule Request'
// // //         : isNYCContext
// // //             ? 'Academic Support & Remediation'
// // //             : 'General Check-in';

// // //     const defaultTopic = isMissedContext
// // //         ? `Requesting re-schedule for missed assessment: ${submission?.moduleNumber || ''} - ${submission?.title || assessment?.title}`
// // //         : `Remediation Coaching Request for ${submission?.moduleNumber || 'Module'}: ${submission?.title || assessment?.title}`;

// // //     const [category, setCategory] = useState(defaultCategory);
// // //     const [topic, setTopic] = useState(defaultTopic);
// // //     const [dateTime, setDateTime] = useState('');
// // //     const [isSubmitting, setIsSubmitting] = useState(false);

// // //     const activeCohort = cohortsList?.find(c => c.id === submission?.cohortId);
// // //     const facilitator = staffList?.find(s => s.id === activeCohort?.facilitatorId);

// // //     const resolvedStaffId = facilitator?.id || 'unassigned';
// // //     const resolvedStaffEmail = facilitator?.email || 'codetribe@mlab.co.za';
// // //     const resolvedStaffName = facilitator?.fullName || submission?.facilitatorName || 'Facilitator';

// // //     const resolvedLearnerId = learnerProfile?.learnerId || learnerProfile?.id || user?.uid;
// // //     const resolvedLearnerEmail = user?.email || 'noreply@mlab.co.za';
// // //     const resolvedLearnerName = learnerProfile?.fullName || user?.fullName || 'Learner';

// // //     const handleSubmit = async () => {
// // //         if (!dateTime || !topic.trim()) {
// // //             toast.error("Please select a preferred date/time and provide a reason.");
// // //             return;
// // //         }

// // //         setIsSubmitting(true);
// // //         try {
// // //             const functions = getFunctions();
// // //             const scheduleCoachingSession = httpsCallable(functions, 'scheduleCoachingSession');

// // //             await scheduleCoachingSession({
// // //                 learnerId: resolvedLearnerId,
// // //                 learnerEmail: resolvedLearnerEmail,
// // //                 learnerName: resolvedLearnerName,
// // //                 staffId: resolvedStaffId,
// // //                 staffEmail: resolvedStaffEmail,
// // //                 staffName: resolvedStaffName,
// // //                 dateTime,
// // //                 topic: topic.trim(),
// // //                 sessionCategory: category,
// // //                 assessmentId: submission?.assessmentId || assessment?.id
// // //             });

// // //             if (submission?.id) {
// // //                 await updateDoc(doc(db, 'learner_submissions', submission.id), {
// // //                     coachingRequested: true,
// // //                     coachingRequestedAt: new Date().toISOString()
// // //                 });
// // //             }

// // //             toast.success("Support request submitted to your facilitator!");
// // //             onClose();
// // //         } catch (error: any) {
// // //             toast.error(error.message || "Failed to submit support request.");
// // //         } finally {
// // //             setIsSubmitting(false);
// // //         }
// // //     };

// // //     return createPortal(
// // //         <div className="lfm-overlay" onClick={onClose} style={{ zIndex: 99999 }}>
// // //             <div className="lfm-modal animate-fade-in" onClick={e => e.stopPropagation()} style={{ maxWidth: '540px' }}>
// // //                 <div className="lfm-header">
// // //                     <h2 className="lfm-header__title">
// // //                         <Calendar size={16} /> Request Re-assessment Support
// // //                     </h2>
// // //                     <button className="lfm-close-btn" type="button" onClick={onClose} disabled={isSubmitting}><X size={20} /></button>
// // //                 </div>

// // //                 <div className="lfm-body">
// // //                     <div className="lfm-flags-panel" style={{ marginTop: 0 }}>
// // //                         <strong style={{ fontSize: '0.8rem', color: 'var(--mlab-blue)', textTransform: 'uppercase' }}>
// // //                             {submission?.moduleNumber || 'Module'}: {submission?.title || assessment?.title}
// // //                         </strong>
// // //                         <p style={{ margin: '4px 0 0 0', fontSize: '0.82rem', color: 'var(--mlab-grey)', lineHeight: 1.4 }}>
// // //                             Request a 1-on-1 coaching session with your facilitator ({resolvedStaffName}) to review your feedback and unlock your next attempt.
// // //                         </p>
// // //                     </div>

// // //                     <div className="lfm-fg">
// // //                         <label>Session Category *</label>
// // //                         <select className="lfm-input lfm-select" value={category} onChange={e => setCategory(e.target.value)}>
// // //                             <option value="Academic Support & Remediation">📚 Academic Support & Remediation</option>
// // //                             <option value="Missed Assessment Re-schedule Request">⚠️ Missed Assessment Re-schedule Request</option>
// // //                             <option value="General Check-in">💬 General Check-in</option>
// // //                         </select>
// // //                     </div>

// // //                     <div className="lfm-fg">
// // //                         <label>Preferred Date &amp; Time *</label>
// // //                         <input type="datetime-local" className="lfm-input" value={dateTime} onChange={e => setDateTime(e.target.value)} />
// // //                     </div>

// // //                     <div className="lfm-fg">
// // //                         <label>Reason / Areas Needing Guidance *</label>
// // //                         <textarea className="lfm-input" rows={3} placeholder="Describe what areas you struggled with or need coaching on..." value={topic} onChange={e => setTopic(e.target.value)} style={{ resize: 'vertical' }} />
// // //                     </div>
// // //                 </div>

// // //                 <div className="lfm-footer">
// // //                     <button type="button" className="lfm-btn lfm-btn--ghost" onClick={onClose} disabled={isSubmitting}>Cancel</button>
// // //                     <button type="button" className="lfm-btn lfm-btn--primary" onClick={handleSubmit} disabled={isSubmitting}>
// // //                         {isSubmitting ? <><div className="ap-spinner ap-spinner--sm" /> Submitting…</> : <><Send size={13} /> Submit Support Request</>}
// // //                     </button>
// // //                 </div>
// // //             </div>
// // //         </div>,
// // //         document.body
// // //     );
// // // };

// // // export const AssessmentPlayer: React.FC = () => {
// // //     const { assessmentId } = useParams<{ assessmentId: string }>();
// // //     const navigate = useNavigate();
// // //     const location = useLocation();

// // //     const { user, employers, staff, cohorts, fetchEmployers, fetchStaff, fetchCohorts } = useStore() as any;
// // //     const toast = useToast();

// // //     // Context-aware navigation back to Course Player or Dashboard/Portfolio
// // //     const searchParams = useMemo(() => new URLSearchParams(location.search), [location.search]);
// // //     const courseIdParam = searchParams.get('courseId');
// // //     const unitIdParam = searchParams.get('unitId');
// // //     const instanceIdParam = searchParams.get('instanceId');

// // //     const safeNavigateBack = useCallback(() => {
// // //         if (location.key !== 'default') {
// // //             navigate(-1);
// // //             return;
// // //         }

// // //         if (courseIdParam && unitIdParam) {
// // //             let courseUrl = `/learner/content-hub?courseId=${courseIdParam}&unitId=${unitIdParam}&hubView=player`;
// // //             if (instanceIdParam) {
// // //                 courseUrl += `&instanceId=${instanceIdParam}`;
// // //             }
// // //             navigate(courseUrl);
// // //             return;
// // //         }

// // //         navigate(user?.role === 'learner' ? '/learner/dashboard' : '/');
// // //     }, [location.key, navigate, user?.role, courseIdParam, unitIdParam, instanceIdParam]);

// // //     const [loading, setLoading] = useState(true);
// // //     const [saving, setSaving] = useState(false);
// // //     const [isStarting, setIsStarting] = useState(false);

// // //     const [assessment, setAssessment] = useState<any>(null);
// // //     const [submission, setSubmission] = useState<any>(null);
// // //     const [answers, setAnswers] = useState<Record<string, any>>({});
// // //     const [activeTabs, setActiveTabs] = useState<Record<string, string>>({});
// // //     const [codeSnapshots, setCodeSnapshots] = useState<Record<string, any>>({});
// // //     const [uploadProgress, setUploadProgress] = useState<Record<string, number>>({});
// // //     const [learnerProfile, setLearnerProfile] = useState<any>(null);
// // //     const [learnerEnrollment, setLearnerEnrollment] = useState<any>(null);
// // //     const [assessorProfile, setAssessorProfile] = useState<any>(null);
// // //     const [moderatorProfile, setModeratorProfile] = useState<any>(null);
// // //     const [facilitatorProfile, setFacilitatorProfile] = useState<any>(null);
// // //     const [declarationChecked, setDeclarationChecked] = useState(false);
// // //     const [startDeclarationChecked, setStartDeclarationChecked] = useState(false);
// // //     const [coachingAckChecked, setCoachingAckChecked] = useState(false);
// // //     const [isAdminIntercept, setIsAdminIntercept] = useState(false);
// // //     const [showLeaveWarning, setShowLeaveWarning] = useState(false);
// // //     const [showSubmitConfirm, setShowSubmitConfirm] = useState(false);
// // //     const [showAppealModal, setShowAppealModal] = useState(false);
// // //     const [showScheduleModal, setShowScheduleModal] = useState(false);
// // //     const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);

// // //     // SURVEY PLAYER TRIGGER & STATUS STATES
// // //     const [showSurveyModal, setShowSurveyModal] = useState(false);
// // //     const [isSurveyCompleted, setIsSurveyCompleted] = useState<boolean | null>(null);

// // //     const [moduleLogs, setModuleLogs] = useState<any[]>([]);
// // //     const [passedFormative, setPassedFormative] = useState(false);
// // //     const [approvedLogs, setApprovedLogs] = useState<any[]>([]);
// // //     const [logsLoading, setLogsLoading] = useState<boolean>(false);

// // //     const [timeLeft, setTimeLeft] = useState<number | null>(null);
// // //     const [timeOffset, setTimeOffset] = useState<number>(0);
// // //     const [timeToStart, setTimeToStart] = useState<number | null>(null);

// // //     const saveTimeoutRef = useRef<NodeJS.Timeout | null>(null);
// // //     const answersRef = useRef(answers);
// // //     useEffect(() => { answersRef.current = answers; }, [answers]);

// // //     const currentStatus = String(submission?.status || '').toLowerCase();
// // //     const isMissed = currentStatus === 'missed';
// // //     const isViolation = currentStatus === 'violation' || currentStatus === 'terminated';

// // //     const isAwaitingSignoff = currentStatus === 'awaiting_learner_signoff';
// // //     const isAppealUpheld = submission?.appeal?.status === 'upheld';
// // //     const isSubmitted = ['submitted', 'awaiting_learner_signoff', 'facilitator_reviewed', 'returned', 'graded', 'moderated', 'appealed'].includes(currentStatus);
// // //     const isFacDone = ['awaiting_learner_signoff', 'facilitator_reviewed', 'returned', 'graded', 'moderated', 'appealed'].includes(currentStatus);
// // //     const isAssDone = ['graded', 'moderated', 'returned', 'appealed'].includes(currentStatus);
// // //     const isModDone = ['moderated', 'appealed'].includes(currentStatus);
// // //     const hasWorkplace = assessment?.blocks?.some((b: any) => b.type === 'qcto_workplace');
// // //     const hasLogbook = assessment?.blocks?.some((b: any) => b.type === 'logbook');
// // //     const hasKnowledgeBlocks = assessment?.blocks?.some((b: any) => ['mcq', 'text', 'task'].includes(b.type));
// // //     const isWorkplaceModule = (hasWorkplace || hasLogbook) && !hasKnowledgeBlocks;
// // //     const isRemediation = (submission?.attemptNumber || 1) > 1;

// // //     // DETECT SECAM / BOOTCAMP FRAMEWORK
// // //     const isSECAM = Boolean(
// // //         submission?.isBootcamp ||
// // //         assessment?.isBootcamp ||
// // //         assessment?.framework === 'secam' ||
// // //         learnerProfile?.isBootcamp
// // //     );

// // //     const isSummative = submission?.type?.toLowerCase().includes('summative') || assessment?.type?.toLowerCase().includes('summative') || false;
// // //     const hasOverride = submission?.facilitatorOverride === true || submission?.hasOverride === true || submission?.overrideUnlock === true;

// // //     const needsRemediationGate = isRemediation && submission?.latestCoachingLog && !submission?.latestCoachingLog?.acknowledged && !isAppealUpheld && !hasOverride;
// // //     const isNotStarted = currentStatus === 'not_started';
// // //     const showGate = isNotStarted || needsRemediationGate;

// // //     const isGloballyLocked = isSubmitted || isAwaitingSignoff || isMissed || isViolation;
// // //     const isPracticalModule = assessment?.moduleType === 'practical' || assessment?.moduleType === 'workplace';

// // //     const isInvigilationEnabled = assessment?.requiresInvigilation !== undefined
// // //         ? assessment.requiresInvigilation
// // //         : !isPracticalModule;

// // //     const willBeProctored = isInvigilationEnabled && !isGloballyLocked;

// // //     const pendingTopics = useMemo(() => {
// // //         if (!submission || !moduleLogs) return [];

// // //         const possibleIds = [
// // //             learnerProfile?.id,
// // //             submission.learnerId,
// // //             submission.authUid,
// // //             user?.uid
// // //         ].filter(Boolean);

// // //         return moduleLogs.filter(log => {
// // //             const isAcknowledged = possibleIds.some(id => log.acknowledgedBy?.includes(id));
// // //             return !isAcknowledged;
// // //         });
// // //     }, [moduleLogs, submission, learnerProfile, user]);

// // //     const isFullyCompliant = pendingTopics.length === 0;

// // //     const isBlockVerified = (blockId: string) => {
// // //         const facGrade = submission?.grading?.facilitatorBreakdown?.[blockId];
// // //         return facGrade?.isCorrect === true || facGrade?.obsDeclaration === true;
// // //     };

// // //     const getSecureNow = useCallback(() => Date.now() + timeOffset, [timeOffset]);

// // //     const getAssessmentEndMs = useCallback(() => {
// // //         if (!assessment) return null;
// // //         const baseLimit = assessment.moduleInfo?.timeLimit || assessment.timeLimit || 0;
// // //         if (baseLimit <= 0) return null;

// // //         const extraTime = submission?.extraTimeGranted || 0;
// // //         const isReattemptOrOverride = (submission?.attemptNumber || 1) > 1 || submission?.overrideUnlock === true || submission?.hasOverride === true;

// // //         if (assessment.isScheduled && assessment.scheduledDate && !isReattemptOrOverride) {
// // //             return moment(assessment.scheduledDate).valueOf() + ((baseLimit + extraTime) * 60 * 1000);
// // //         }

// // //         if (submission?.startedAt) {
// // //             const startMs = new Date(submission.startedAt).getTime();
// // //             return startMs + ((baseLimit + extraTime) * 60 * 1000);
// // //         }

// // //         return null;
// // //     }, [assessment, submission]);

// // //     // STRICT SCOPED SURVEY COMPLETION CHECK
// // //     useEffect(() => {
// // //         const checkSurveyStatus = async () => {
// // //             const activeSurveyId = assessment?.surveyId || submission?.surveyId;

// // //             if (!activeSurveyId || !submission?.id) {
// // //                 setIsSurveyCompleted(null);
// // //                 return;
// // //             }

// // //             const currentUid = auth.currentUser?.uid || user?.uid;
// // //             if (!currentUid) {
// // //                 setIsSurveyCompleted(false);
// // //                 return;
// // //             }

// // //             try {
// // //                 const qSpecific = query(
// // //                     collection(db, 'survey_responses'),
// // //                     where('surveyId', '==', activeSurveyId),
// // //                     where('learnerId', '==', currentUid),
// // //                     where('assessmentId', '==', assessmentId)
// // //                 );
// // //                 const snapSpecific = await getDocs(qSpecific);

// // //                 if (!snapSpecific.empty) {
// // //                     setIsSurveyCompleted(true);
// // //                 } else {
// // //                     const qSub = query(
// // //                         collection(db, 'survey_responses'),
// // //                         where('surveyId', '==', activeSurveyId),
// // //                         where('learnerId', '==', currentUid),
// // //                         where('submissionId', '==', submission.id)
// // //                     );
// // //                     const snapSub = await getDocs(qSub);
// // //                     setIsSurveyCompleted(!snapSub.empty);
// // //                 }
// // //             } catch (err: any) {
// // //                 console.warn("Survey status check bypassed for legacy compatibility:", err.message);
// // //                 setIsSurveyCompleted(false);
// // //             }
// // //         };

// // //         if (assessment && submission) {
// // //             checkSurveyStatus();
// // //         }
// // //     }, [assessment?.surveyId, submission?.surveyId, submission?.id, assessmentId, user?.uid]);

// // //     useEffect(() => {
// // //         const fetchOffset = async () => {
// // //             try {
// // //                 const res = await fetch(`https://timeapi.io/api/Time/current/zone?timeZone=UTC&nocache=${Date.now()}`, {
// // //                     cache: 'no-store',
// // //                     headers: {
// // //                         'Cache-Control': 'no-cache, no-store, must-revalidate',
// // //                         'Pragma': 'no-cache'
// // //                     }
// // //                 });

// // //                 if (!res.ok) throw new Error(`HTTP error! status: ${res.status}`);
// // //                 const data = await res.json();

// // //                 const secureUTCTime = new Date(data.dateTime + 'Z').getTime();
// // //                 const localTime = Date.now();
// // //                 const calculatedOffset = secureUTCTime - localTime;

// // //                 if (Math.abs(calculatedOffset) > 5 * 60 * 1000) {
// // //                     setTimeOffset(0);
// // //                 } else {
// // //                     setTimeOffset(calculatedOffset);
// // //                 }
// // //             } catch (err) {
// // //                 setTimeOffset(0);
// // //             }
// // //         };

// // //         fetchOffset();
// // //     }, []);

// // //     useEffect(() => {
// // //         if (employers.length === 0) fetchEmployers();
// // //         if (staff.length === 0) fetchStaff();
// // //         if (cohorts.length === 0) fetchCohorts();

// // //         const load = async () => {
// // //             const currentUid = auth.currentUser?.uid || user?.uid;
// // //             if (!currentUid || !assessmentId) return;

// // //             if (user?.role && user.role !== 'learner') {
// // //                 setIsAdminIntercept(true);
// // //                 setLoading(false);
// // //                 return;
// // //             }

// // //             try {
// // //                 const assSnap = await getDoc(doc(db, 'assessments', assessmentId));
// // //                 if (!assSnap.exists()) {
// // //                     toast.error('Assessment template not found.');
// // //                     setLoading(false);
// // //                     return;
// // //                 }
// // //                 const assData = assSnap.data();
// // //                 setAssessment(assData);

// // //                 let userProfile: any = {};
// // //                 const userDocSnap = await getDoc(doc(db, 'users', currentUid));
// // //                 if (userDocSnap.exists()) {
// // //                     userProfile = { id: userDocSnap.id, ...userDocSnap.data() };
// // //                 }
// // //                 setLearnerProfile(userProfile);

// // //                 let targetLearnerId = currentUid;
// // //                 let learnerCohortId: string | null = null;
// // //                 let validEnrollmentId: string | null = null;

// // //                 if (user?.role === 'learner') {
// // //                     try {
// // //                         const enrolQ = query(
// // //                             collection(db, 'enrollments'),
// // //                             where('authUid', '==', currentUid),
// // //                             where('status', '==', 'active')
// // //                         );
// // //                         const enrolSnap = await getDocs(enrolQ);
// // //                         if (!enrolSnap.empty) {
// // //                             const enrolData = enrolSnap.docs[0].data();
// // //                             validEnrollmentId = enrolSnap.docs[0].id;
// // //                             targetLearnerId = enrolData.learnerId || enrolData.id || currentUid;
// // //                             learnerCohortId = enrolData.cohortId;
// // //                         }
// // //                     } catch (e) {
// // //                         console.warn("Enrollment lookup failed:", e);
// // //                     }
// // //                 }

// // //                 let activeSub: any = null;
// // //                 try {
// // //                     const subQuery1 = query(
// // //                         collection(db, 'learner_submissions'),
// // //                         where('assessmentId', '==', assessmentId),
// // //                         where('authUid', '==', currentUid)
// // //                     );
// // //                     const subSnap1 = await getDocs(subQuery1);
// // //                     if (!subSnap1.empty) {
// // //                         activeSub = subSnap1.docs
// // //                             .map(d => ({ id: d.id, ...d.data() }))
// // //                             .sort((a: any, b: any) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime())[0];
// // //                     } else {
// // //                         const subQueryLegacy = query(
// // //                             collection(db, 'learner_submissions'),
// // //                             where('assessmentId', '==', assessmentId),
// // //                             where('learnerId', '==', targetLearnerId)
// // //                         );
// // //                         const subSnapLegacy = await getDocs(subQueryLegacy);
// // //                         if (!subSnapLegacy.empty) {
// // //                             activeSub = subSnapLegacy.docs
// // //                                 .map(d => ({ id: d.id, ...d.data() }))
// // //                                 .sort((a: any, b: any) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime())[0];
// // //                         }
// // //                     }
// // //                 } catch (qErr) {
// // //                     console.warn("Primary submission query failed:", qErr);
// // //                 }

// // //                 if (!activeSub && user?.role === 'learner') {
// // //                     const fallbackCohortId = learnerCohortId || assData.cohortId || (assData.cohortIds && assData.cohortIds[0]) || 'unassigned';
// // //                     const isLive = ['active', 'scheduled', 'upcoming', 'published'].includes(assData.status);
// // //                     if (isLive) {
// // //                         const sid = `${fallbackCohortId}_${targetLearnerId}_${assessmentId}`;
// // //                         const newSub = {
// // //                             learnerId: targetLearnerId,
// // //                             enrollmentId: validEnrollmentId || "",
// // //                             authUid: currentUid,
// // //                             qualificationName: userProfile.qualification?.name || "",
// // //                             assessmentId: assessmentId,
// // //                             cohortId: fallbackCohortId,
// // //                             title: assData.title,
// // //                             type: assData.type || 'formative',
// // //                             moduleType: assData.moduleType || 'knowledge',
// // //                             status: assData.status === 'upcoming' ? 'upcoming' : 'not_started',
// // //                             assignedAt: new Date().toISOString(),
// // //                             marks: 0,
// // //                             totalMarks: assData.totalMarks || 0,
// // //                             moduleNumber: assData.moduleInfo?.moduleNumber || "",
// // //                             timeLimit: assData.moduleInfo?.timeLimit || assData.timeLimit || 0,
// // //                             isScheduled: assData.isScheduled || assData.status === 'scheduled' || false,
// // //                             scheduledDate: assData.scheduledDate || null,
// // //                             createdAt: new Date().toISOString(),
// // //                             createdBy: "System_Player_AutoHydration"
// // //                         };
// // //                         await setDoc(doc(db, "learner_submissions", sid), newSub);
// // //                         activeSub = { id: sid, ...newSub };
// // //                     }
// // //                 }

// // //                 if (activeSub) {
// // //                     setSubmission(activeSub);
// // //                     setAnswers(activeSub.answers || {});
// // //                     answersRef.current = activeSub.answers || {};
// // //                     if (activeSub.enrollmentId) {
// // //                         const e = await getDoc(doc(db, 'enrollments', activeSub.enrollmentId));
// // //                         if (e.exists()) setLearnerEnrollment(e.data());
// // //                     }
// // //                     if (activeSub.grading?.gradedBy) {
// // //                         const s = await getDoc(doc(db, 'users', activeSub.grading.gradedBy));
// // //                         if (s.exists()) setAssessorProfile(s.data());
// // //                     }
// // //                     if (activeSub.moderation?.moderatedBy) {
// // //                         const s = await getDoc(doc(db, 'users', activeSub.moderation.moderatedBy));
// // //                         if (s.exists()) setModeratorProfile(s.data());
// // //                     }
// // //                     const facId = activeSub.latestCoachingLog?.facilitatorId || activeSub.grading?.facilitatorId;
// // //                     if (facId) {
// // //                         const s = await getDoc(doc(db, 'users', facId));
// // //                         if (s.exists()) setFacilitatorProfile(s.data());
// // //                     }
// // //                 } else {
// // //                     toast.error('Assessment unavailable. It may not be published yet.');
// // //                 }
// // //             } catch (err) {
// // //                 console.error("Fatal error loading assessment data:", err);
// // //                 toast.error('Failed to load assessment data.');
// // //             } finally {
// // //                 setLoading(false);
// // //             }
// // //         };

// // //         if (timeOffset !== null) load();
// // //     }, [assessmentId, user?.uid, timeOffset]);

// // //     // REAL-TIME SUBMISSION LISTENER
// // //     useEffect(() => {
// // //         const currentUid = auth.currentUser?.uid || user?.uid;
// // //         if (!currentUid || !assessmentId) return;

// // //         const q = query(
// // //             collection(db, 'learner_submissions'),
// // //             where('assessmentId', '==', assessmentId),
// // //             where('authUid', '==', currentUid)
// // //         );

// // //         const unsub = onSnapshot(q, (snap) => {
// // //             if (!snap.empty) {
// // //                 const activeSub: any = snap.docs
// // //                     .map(d => ({ id: d.id, ...d.data() }))
// // //                     .sort((a: any, b: any) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime())[0];

// // //                 setSubmission((prev: any) => {
// // //                     if (!prev || JSON.stringify(prev) !== JSON.stringify(activeSub)) {
// // //                         return activeSub;
// // //                     }
// // //                     return prev;
// // //                 });
// // //             }
// // //         }, (err) => {
// // //             console.warn("Real-time submission listener handled error:", err.message);
// // //         });

// // //         return () => unsub();
// // //     }, [user?.uid, assessmentId]);

// // //     // SUMMATIVE COMPLIANCE & FORMATIVE CHECK LISTENER
// // //     useEffect(() => {
// // //         const currentUid = auth.currentUser?.uid || user?.uid;
// // //         if (!submission || !currentUid || !submission.cohortId || !submission.moduleNumber) return;

// // //         const _isSummative = submission.type?.toLowerCase().includes('summative');
// // //         if (_isSummative) {
// // //             const logsQ = query(
// // //                 collection(db, 'curriculum_logs'),
// // //                 where('cohortId', '==', submission.cohortId),
// // //                 where('moduleCode', '==', submission.moduleNumber)
// // //             );

// // //             const unsubLogs = onSnapshot(logsQ, (snap) => {
// // //                 setModuleLogs(snap.docs.map(d => ({ id: d.id, ...d.data() })));
// // //             }, (err) => {
// // //                 console.warn("Curriculum logs snapshot handled error:", err.message);
// // //             });

// // //             const formQ = query(
// // //                 collection(db, 'learner_submissions'),
// // //                 where('authUid', '==', currentUid),
// // //                 where('moduleNumber', '==', submission.moduleNumber),
// // //                 where('competency', '==', 'C'),
// // //                 where('status', 'in', ['graded', 'moderated', 'appealed'])
// // //             );

// // //             const unsubForm = onSnapshot(formQ, (snap) => {
// // //                 setPassedFormative(!snap.empty);
// // //             }, (err) => {
// // //                 console.warn("Formative status check handled error:", err.message);
// // //             });

// // //             return () => { unsubLogs(); unsubForm(); };
// // //         }
// // //     }, [submission?.id, user?.uid, submission?.type, submission?.cohortId, submission?.moduleNumber]);

// // //     useEffect(() => {
// // //         if (assessment?.scheduledDate && !isSubmitted && !isAdminIntercept && !submission?.overrideUnlock && !isMissed && !isViolation) {
// // //             const interval = setInterval(() => {
// // //                 const startTime = moment(assessment.scheduledDate).valueOf();
// // //                 const now = getSecureNow();
// // //                 const difference = startTime - now;
// // //                 if (difference <= 0) {
// // //                     setTimeToStart(0);
// // //                     clearInterval(interval);
// // //                 } else {
// // //                     setTimeToStart(difference);
// // //                 }
// // //             }, 1000);
// // //             return () => clearInterval(interval);
// // //         }
// // //     }, [assessment?.scheduledDate, isSubmitted, isAdminIntercept, submission?.overrideUnlock, isMissed, isViolation, getSecureNow]);

// // //     const isReattemptOrOverride = (submission?.attemptNumber || 1) > 1 || submission?.overrideUnlock === true || submission?.hasOverride === true;
// // //     const isScheduledLocked = assessment?.scheduledDate && moment(assessment.scheduledDate).valueOf() > getSecureNow() && !isSubmitted && !isAdminIntercept && !isReattemptOrOverride && !isMissed && !isViolation;

// // //     useEffect(() => {
// // //         const isReattemptOrOverride = (submission?.attemptNumber || 1) > 1 || submission?.overrideUnlock === true || submission?.hasOverride === true;

// // //         if (isNotStarted && assessment?.isScheduled && assessment?.scheduledDate && !isReattemptOrOverride && !isViolation) {
// // //             const interval = setInterval(() => {
// // //                 const endMs = getAssessmentEndMs();
// // //                 if (endMs && getSecureNow() >= endMs) {
// // //                     updateDoc(doc(db, 'learner_submissions', submission.id), {
// // //                         status: 'missed',
// // //                         systemNote: `Auto-swept by frontend player: Learner failed to start within the allotted timeframe.`
// // //                     }).catch(() => { });
// // //                     setSubmission((prev: any) => ({ ...prev, status: 'missed' }));
// // //                     clearInterval(interval);
// // //                 }
// // //             }, 10000);
// // //             return () => clearInterval(interval);
// // //         }
// // //     }, [isNotStarted, assessment, submission, isViolation, getAssessmentEndMs, getSecureNow]);

// // //     useEffect(() => {
// // //         if (!assessment || !submission || isPracticalModule || isGloballyLocked || showGate || isMissed || isViolation || currentStatus !== 'in_progress') return;

// // //         const updateTimer = () => {
// // //             const now = getSecureNow();
// // //             const endMs = getAssessmentEndMs();
// // //             if (endMs) {
// // //                 const calculatedLeft = Math.max(0, Math.floor((endMs - now) / 1000));
// // //                 setTimeLeft(calculatedLeft);

// // //                 if (calculatedLeft <= 0) {
// // //                     console.warn("⏰ Assessment time expired. Executing auto-submit...");
// // //                     toast.error("Time is up! Auto-submitting.");
// // //                     setAnswers(latestAnswers => {
// // //                         if (submission?.id) {
// // //                             forceAutoSubmit(submission.id, latestAnswers);
// // //                         }
// // //                         return latestAnswers;
// // //                     });
// // //                 }
// // //             }
// // //         };

// // //         updateTimer();
// // //         const id = setInterval(updateTimer, 1000);
// // //         return () => clearInterval(id);
// // //     }, [isGloballyLocked, showGate, isPracticalModule, isMissed, isViolation, currentStatus, assessment, submission, getAssessmentEndMs, getSecureNow]);

// // //     useEffect(() => {
// // //         const fetchApprovedLogs = async () => {
// // //             const currentUid = auth.currentUser?.uid || user?.uid;
// // //             if (!currentUid || assessment?.moduleType !== 'workplace' || !assessment?.id) {
// // //                 setLogsLoading(false);
// // //                 return;
// // //             }
// // //             try {
// // //                 setLogsLoading(true);
// // //                 const logsRef = collection(db, 'workplace_logs');
// // //                 const q = query(
// // //                     logsRef,
// // //                     where('learnerId', '==', currentUid),
// // //                     where('moduleId', '==', assessment.id),
// // //                     where('status', '==', 'Approved')
// // //                 );
// // //                 const snapshot = await getDocs(q);
// // //                 const fetchedLogs = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
// // //                 setApprovedLogs(fetchedLogs);
// // //             } catch (error: any) {
// // //                 console.warn('Error fetching approved workplace logs:', error.message);
// // //             } finally {
// // //                 setLogsLoading(false);
// // //             }
// // //         };
// // //         fetchApprovedLogs();
// // //     }, [user?.uid, assessment?.id, assessment?.moduleType]);

// // //     // LEGACY & MULTI-TIER GRADING RESOLVER
// // //     const getBlockGrading = (blockId: string) => {
// // //         const g = submission?.grading || {};
// // //         const m = submission?.moderation || {};
// // //         const mLayer = m.breakdown?.[blockId] || {};
// // //         const aLayer = g.assessorBreakdown?.[blockId] || {};
// // //         const fLayer = g.facilitatorBreakdown?.[blockId] || {};
// // //         const legacyLayer = g.breakdown?.[blockId] || {};

// // //         let activeLayer = fLayer || legacyLayer || {};
// // //         if (isAssDone || g.assessorBreakdown?.[blockId]) activeLayer = aLayer;
// // //         if (isModDone || m.breakdown?.[blockId]) activeLayer = mLayer;

// // //         return {
// // //             score: activeLayer?.score !== undefined ? activeLayer.score : legacyLayer?.score,
// // //             isCorrect: activeLayer?.isCorrect !== undefined ? activeLayer.isCorrect : legacyLayer?.isCorrect,
// // //             facIsCorrect: fLayer?.isCorrect !== undefined ? fLayer.isCorrect : legacyLayer?.isCorrect,
// // //             assIsCorrect: aLayer?.isCorrect,
// // //             modIsCorrect: mLayer?.isCorrect,
// // //             feedback: activeLayer?.feedback || legacyLayer?.feedback || '',
// // //             facFeedback: fLayer?.feedback || legacyLayer?.feedback || '',
// // //             assFeedback: aLayer?.feedback || '',
// // //             modFeedback: mLayer?.feedback || '',
// // //             criteriaResults: activeLayer?.criteriaResults || fLayer?.criteriaResults || legacyLayer?.criteriaResults || [],
// // //         };
// // //     };

// // //     let grandTotalAwarded = 0;
// // //     let grandTotalMax = 0;
// // //     const sectionTotals: Record<string, { total: number; awarded: number }> = {};
// // //     let currentSectionId = '';
// // //     if (assessment?.blocks) {
// // //         assessment.blocks.forEach((block: any) => {
// // //             if (block.type === 'section') {
// // //                 currentSectionId = block.id;
// // //                 sectionTotals[currentSectionId] = { total: 0, awarded: 0 };
// // //             } else if (['mcq', 'text', 'task', 'checklist', 'logbook', 'qcto_workplace'].includes(block.type)) {
// // //                 const { score } = getBlockGrading(block.id);
// // //                 const maxMarks = Number(block.marks) || 0;
// // //                 const awarded = Number(score) || 0;
// // //                 grandTotalMax += maxMarks;
// // //                 if (score !== undefined && score !== null) {
// // //                     grandTotalAwarded += awarded;
// // //                 }
// // //                 if (currentSectionId) {
// // //                     sectionTotals[currentSectionId].total += maxMarks;
// // //                     if (score !== undefined && score !== null) {
// // //                         sectionTotals[currentSectionId].awarded += awarded;
// // //                     }
// // //                 }
// // //             }
// // //         });
// // //     }
// // //     const grandTotalPct = grandTotalMax > 0 ? Math.round((grandTotalAwarded / grandTotalMax) * 100) : 0;
// // //     const savedFacRole = submission?.grading?.facilitatorRole || null;

// // //     const getCompetencyStatus = () => {
// // //         if (!isAssDone) return null;
// // //         if (isRemediation && !isGloballyLocked) return null;

// // //         const passPct = assessment?.passPercentage || 80;
// // //         const passDecimal = passPct / 100;

// // //         const compStr = (submission?.competency || submission?.overallCompetency || submission?.outcome || '').toString().toLowerCase();

// // //         let isCompetent = compStr === 'c' || compStr === 'competent' || compStr === 'hc' || compStr === '4' || compStr === '3';

// // //         if (!isWorkplaceModule && !isCompetent && grandTotalAwarded !== undefined && (assessment?.totalMarks || grandTotalMax)) {
// // //             isCompetent = grandTotalAwarded >= (assessment?.totalMarks || grandTotalMax) * passDecimal;
// // //         }

// // //         return {
// // //             label: isCompetent ? 'Competent (C)' : 'Not Yet Competent (NYC)',
// // //             color: isModDone ? 'var(--mlab-green)' : 'var(--mlab-red)',
// // //             subtext: isModDone ? 'Final Results Verified & Endorsed.' : isCompetent ? 'Result pending internal moderation sign-off.' : 'Remediation may be required.',
// // //             score: isWorkplaceModule ? undefined : grandTotalAwarded,
// // //             percentage: grandTotalPct,
// // //             isCompetent,
// // //         };
// // //     };

// // //     const outcome = getCompetencyStatus();

// // //     const handleStartAssessment = async () => {
// // //         if (!startDeclarationChecked || (needsRemediationGate && !coachingAckChecked) || isViolation) return;
// // //         setIsStarting(true);
// // //         setSaving(true);

// // //         let t = new Date(getSecureNow()).toISOString();

// // //         try {
// // //             const functions = getFunctions();
// // //             const startFn = httpsCallable(functions, 'startAssessment');

// // //             try {
// // //                 const res = await startFn({
// // //                     submissionId: submission.id,
// // //                     assessmentId: assessmentId,
// // //                     learnerId: learnerProfile?.id || user?.uid || submission?.authUid || submission?.learnerId,
// // //                     cohortId: submission.cohortId
// // //                 });
// // //                 const data = res.data as any;
// // //                 if (data?.startedAt) t = data.startedAt;
// // //             } catch (cfErr: any) {
// // //                 if (cfErr?.code === 'functions/failed-precondition' || cfErr?.code === 'functions/permission-denied') {
// // //                     throw cfErr;
// // //                 }
// // //                 console.warn("Cloud function fallback triggered:", cfErr.message);
// // //             }

// // //             let payload: any = {
// // //                 status: 'in_progress',
// // //                 startedAt: t
// // //             };

// // //             if (needsRemediationGate) {
// // //                 payload['latestCoachingLog.acknowledged'] = true;
// // //                 payload['latestCoachingLog.acknowledgedAt'] = t;
// // //                 payload['latestCoachingLog.learnerSignatureUrl'] = learnerProfile?.signatureUrl || null;
// // //             }

// // //             await updateDoc(doc(db, 'learner_submissions', submission.id), payload);

// // //             setSubmission((p: any) => ({
// // //                 ...p,
// // //                 status: 'in_progress',
// // //                 startedAt: t,
// // //                 latestCoachingLog: p.latestCoachingLog && needsRemediationGate
// // //                     ? { ...p.latestCoachingLog, acknowledged: true, acknowledgedAt: t, learnerSignatureUrl: learnerProfile?.signatureUrl }
// // //                     : p.latestCoachingLog
// // //             }));

// // //             try {
// // //                 const analytics = getAnalytics();
// // //                 logEvent(analytics, 'start_assessment', {
// // //                     assessment_id: assessmentId,
// // //                     assessment_title: assessment?.title || '',
// // //                     cohort_id: submission?.cohortId || '',
// // //                     learner_id: user?.uid || '',
// // //                     attempt_number: submission?.attemptNumber || 1
// // //                 });
// // //             } catch (e) { /* Analytics blocked */ }

// // //             const timeLim = assessment.moduleInfo?.timeLimit || assessment.timeLimit || 0;
// // //             if (!isPracticalModule && timeLim > 0) {
// // //                 const endMs = getAssessmentEndMs();
// // //                 if (endMs) {
// // //                     setTimeLeft(Math.max(0, Math.floor((endMs - getSecureNow()) / 1000)));
// // //                 } else {
// // //                     const extraTime = submission?.extraTimeGranted || 0;
// // //                     setTimeLeft((timeLim + extraTime) * 60);
// // //                 }
// // //             }
// // //         } catch (err: any) {
// // //             toast.error(err.message || 'Failed to start assessment. Please check compliance.');
// // //         } finally {
// // //             setSaving(false);
// // //             setIsStarting(false);
// // //         }
// // //     };

// // //     const triggerAutoSave = (newAnswers: any) => {
// // //         if (currentStatus !== 'in_progress') return;
// // //         if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current);
// // //         setSaving(true);
// // //         saveTimeoutRef.current = setTimeout(async () => {
// // //             if (!submission?.id) return;
// // //             try {
// // //                 await updateDoc(doc(db, 'learner_submissions', submission.id), { answers: newAnswers, lastSavedAt: new Date(getSecureNow()).toISOString() });
// // //             } catch {
// // //                 toast.error('Auto-save failed.');
// // //             } finally {
// // //                 setSaving(false);
// // //             }
// // //         }, 1200);
// // //     };

// // //     const SNAPSHOT_INLINE_LIMIT = 200_000;
// // //     const codeSaveTimeoutRef = useRef<NodeJS.Timeout | null>(null);

// // //     const saveCodeSnapshot = useCallback(async (blockId: string, snapshot: any, dependencies?: Record<string, string>, immediate?: boolean) => {
// // //         if (currentStatus !== 'in_progress') return;

// // //         setCodeSnapshots(prev => ({ ...prev, [blockId]: snapshot }));

// // //         const doWrite = async () => {
// // //             if (!submission?.id || currentStatus !== 'in_progress') return;
// // //             setSaving(true);
// // //             try {
// // //                 let fieldPayload: any;

// // //                 if (typeof snapshot === 'string' && snapshot.length > SNAPSHOT_INLINE_LIMIT) {
// // //                     const path = `code_snapshots/${submission.id}/${blockId}.json`;
// // //                     await uploadString(fbStorageRef(getStorage(), path), snapshot);
// // //                     fieldPayload = { storagePath: path, dependencies: dependencies || {}, lastSavedAt: new Date().toISOString() };
// // //                 } else {
// // //                     fieldPayload = { snapshot, dependencies: dependencies || {}, lastSavedAt: new Date().toISOString() };
// // //                 }

// // //                 const existingBlockAns = answersRef.current[blockId];
// // //                 let finalBlockAns: any;

// // //                 if (existingBlockAns && typeof existingBlockAns === 'object' && ('text' in existingBlockAns || 'uploadUrl' in existingBlockAns || 'url' in existingBlockAns || 'codeData' in existingBlockAns)) {
// // //                     finalBlockAns = { ...existingBlockAns, codeData: fieldPayload };
// // //                 } else {
// // //                     finalBlockAns = fieldPayload;
// // //                 }

// // //                 const updatedAnswers = { ...answersRef.current, [blockId]: finalBlockAns };
// // //                 answersRef.current = updatedAnswers;
// // //                 setAnswers(updatedAnswers);

// // //                 await updateDoc(doc(db, 'learner_submissions', submission.id), {
// // //                     [`answers.${blockId}`]: finalBlockAns,
// // //                     lastSavedAt: new Date().toISOString()
// // //                 });
// // //             } catch (err) {
// // //                 console.error(`Failed to save code for block [${blockId}]:`, err);
// // //                 toast.error('Failed to save your code changes.');
// // //                 throw err;
// // //             } finally {
// // //                 setSaving(false);
// // //             }
// // //         };

// // //         if (immediate) {
// // //             if (codeSaveTimeoutRef.current) clearTimeout(codeSaveTimeoutRef.current);
// // //             await doWrite();
// // //         } else {
// // //             if (codeSaveTimeoutRef.current) clearTimeout(codeSaveTimeoutRef.current);
// // //             codeSaveTimeoutRef.current = setTimeout(() => { doWrite(); }, 1200);
// // //         }
// // //     }, [submission?.id, currentStatus, toast]);

// // //     const handleAnswerChange = (blockId: string, value: any) => {
// // //         if (isGloballyLocked || isBlockVerified(blockId) || currentStatus !== 'in_progress') return;
// // //         setAnswers(p => { const n = { ...p, [blockId]: value }; answersRef.current = n; triggerAutoSave(n); return n; });
// // //     };
// // //     const handleTaskAnswerChange = (blockId: string, field: string, value: any) => {
// // //         if (isGloballyLocked || isBlockVerified(blockId) || currentStatus !== 'in_progress') return;
// // //         setAnswers(p => {
// // //             const existing = typeof p[blockId] === 'string' ? { text: p[blockId] } : (p[blockId] || {});
// // //             const n = { ...p, [blockId]: { ...existing, [field]: value } };
// // //             answersRef.current = n;
// // //             triggerAutoSave(n);
// // //             return n;
// // //         });
// // //     };
// // //     const handleNestedAnswerChange = (blockId: string, nestedKey: string, field: string, value: any) => {
// // //         if (isGloballyLocked || isBlockVerified(blockId) || currentStatus !== 'in_progress') return;
// // //         setAnswers(p => {
// // //             const blockAns = typeof p[blockId] === 'object' ? (p[blockId] || {}) : {};
// // //             const raw = blockAns[nestedKey];
// // //             const itemAns = typeof raw === 'string' ? { text: raw } : (raw || {});
// // //             const n = { ...p, [blockId]: { ...blockAns, [nestedKey]: { ...itemAns, [field]: value } } };
// // //             answersRef.current = n;
// // //             triggerAutoSave(n); return n;
// // //         });
// // //     };

// // //     const handleFileUpload = (file: File, blockId: string, nestedKey?: string) => {
// // //         if (!file || isGloballyLocked || isBlockVerified(blockId) || currentStatus !== 'in_progress') return;
// // //         const pKey = nestedKey ? `${blockId}_${nestedKey}` : blockId;
// // //         setUploadProgress(p => ({ ...p, [pKey]: 0 }));
// // //         setSaving(true);
// // //         toast.info(`Uploading ${file.name}…`);
// // //         try {
// // //             const storage = getStorage();
// // //             const ref = fbStorageRef(storage, `evidence/${submission.id}/${blockId}_${Date.now()}_${file.name}`);
// // //             const task = uploadBytesResumable(ref, file);
// // //             task.on('state_changed',
// // //                 snap => setUploadProgress(p => ({ ...p, [pKey]: Math.round((snap.bytesTransferred / snap.totalBytes) * 100) })),
// // //                 err => {
// // //                     console.error("Firebase Storage Upload Error:", err);
// // //                     toast.error(`Upload failed: ${err.message}. Please try again.`);
// // //                     if (nestedKey) handleNestedAnswerChange(blockId, nestedKey, 'uploadUrl', '');
// // //                     else handleTaskAnswerChange(blockId, 'uploadUrl', '');
// // //                     setUploadProgress(p => { const n = { ...p }; delete n[pKey]; return n; });
// // //                     setSaving(false);
// // //                 },
// // //                 async () => {
// // //                     const url = await getDownloadURL(task.snapshot.ref);
// // //                     if (nestedKey) handleNestedAnswerChange(blockId, nestedKey, 'uploadUrl', url);
// // //                     else handleTaskAnswerChange(blockId, 'uploadUrl', url);
// // //                     toast.success(`Uploaded: ${file.name}`);
// // //                     setUploadProgress(p => { const n = { ...p }; delete n[pKey]; return n; });
// // //                     setSaving(false);
// // //                 }
// // //             );
// // //         } catch (err: any) {
// // //             toast.error(`Upload failed: ${err.message}`);
// // //             setUploadProgress(p => { const n = { ...p }; delete n[pKey]; return n; });
// // //             setSaving(false);
// // //         }
// // //     };

// // //     const forceAutoSubmit = async (subId: string, currentAnswers: any) => {
// // //         const st = String(submission?.status || '').toLowerCase();
// // //         if (st !== 'in_progress') return;

// // //         setSaving(true);
// // //         const t = new Date(getSecureNow()).toISOString();
// // //         const activeSurveyId = assessment?.surveyId || submission?.surveyId;

// // //         try {
// // //             await runTransaction(db, async (transaction) => {
// // //                 const subRef = doc(db, 'learner_submissions', subId);
// // //                 const subSnap = await transaction.get(subRef);
// // //                 if (!subSnap.exists()) return;

// // //                 const currentStatus = String(subSnap.data().status || '').toLowerCase();
// // //                 if (['submitted', 'facilitator_reviewed', 'graded', 'moderated', 'appealed', 'missed', 'violation', 'terminated'].includes(currentStatus)) {
// // //                     return;
// // //                 }

// // //                 transaction.update(subRef, {
// // //                     answers: currentAnswers,
// // //                     status: 'submitted',
// // //                     submittedAt: t,
// // //                     autoSubmitted: true,
// // //                     learnerDeclaration: {
// // //                         agreed: true,
// // //                         timestamp: t,
// // //                         learnerName: learnerProfile?.fullName || user?.fullName || 'Unknown',
// // //                         learnerIdNumber: learnerProfile?.idNumber || 'Unknown',
// // //                         signatureUrl: learnerProfile?.signatureUrl || null
// // //                     },
// // //                 });
// // //             });

// // //             try {
// // //                 const analytics = getAnalytics();
// // //                 logEvent(analytics, 'submit_assessment', {
// // //                     assessment_id: assessmentId,
// // //                     assessment_title: assessment?.title || '',
// // //                     cohort_id: submission?.cohortId || '',
// // //                     learner_id: user?.uid || '',
// // //                     attempt_number: submission?.attemptNumber || 1,
// // //                     is_auto_submit: true
// // //                 });
// // //             } catch (e) { /* Analytics blocked */ }

// // //             toast.success("Time's up! Auto-submitted.");

// // //             if (activeSurveyId) {
// // //                 setShowSurveyModal(true);
// // //             } else {
// // //                 safeNavigateBack();
// // //             }
// // //         } catch (e) {
// // //             console.error("Auto-submit transaction failed:", e);
// // //         } finally {
// // //             setSaving(false);
// // //         }
// // //     };

// // //     const validateChecklistEvidence = () => {
// // //         try {
// // //             for (const block of assessment?.blocks || []) {
// // //                 if (block.type === 'checklist' && block.requireEvidencePerCriterion !== false) {
// // //                     for (let i = 0; i < (block.criteria?.length || 0); i++) {
// // //                         const raw = answers?.[block.id]?.[`evidence_${i}`];
// // //                         const ev = typeof raw === 'string' ? { text: raw } : (raw || {});
// // //                         const textClean = typeof ev?.text === 'string' ? ev.text.replace(/<[^>]*>?/gm, '').trim() : '';
// // //                         const has = !!(textClean || ev?.url?.trim() || ev?.code?.trim() || ev?.uploadUrl?.trim());

// // //                         if (!has) {
// // //                             return { valid: false, message: `Please provide evidence for task ${i + 1} in "${block.title || 'Checklist'}".` };
// // //                         }
// // //                     }
// // //                 }
// // //                 if (block.type === 'qcto_workplace') {
// // //                     const bAns = answers?.[block.id] || {};
// // //                     for (const wa of block.workActivities || []) {
// // //                         if (!bAns[`wa_${wa.id}_declaration`]) {
// // //                             return { valid: false, message: `Please sign the declaration for Work Activity ${wa.code}.` };
// // //                         }
// // //                         for (const se of wa.evidenceItems || []) {
// // //                             const ev = bAns[`se_${se.id}`] || {};
// // //                             const textClean = typeof ev?.text === 'string' ? ev.text.replace(/<[^>]*>?/gm, '').trim() : '';
// // //                             const has = !!(textClean || ev?.url?.trim() || ev?.uploadUrl?.trim());
// // //                             if (!has) {
// // //                                 return { valid: false, message: `Please provide evidence for ${se.code} in ${wa.code}.` };
// // //                             }
// // //                         }
// // //                     }
// // //                 }
// // //             }
// // //             return { valid: true };
// // //         } catch (err) {
// // //             return { valid: true };
// // //         }
// // //     };

// // //     const triggerSubmitConfirm = () => {
// // //         if (isViolation) return;
// // //         if (!declarationChecked) {
// // //             toast.warning('Please check the "Learner Final Declaration" box before submitting.');
// // //             return;
// // //         }

// // //         if (Object.keys(uploadProgress).length > 0) {
// // //             toast.warning("Files are currently uploading. Please wait until uploads complete.");
// // //             return;
// // //         }

// // //         if (assessment?.moduleType === 'workplace' && !isSECAM) {
// // //             const workplaceBlocks = assessment?.blocks?.filter((b: any) => b.type === 'qcto_workplace') || [];
// // //             for (const block of workplaceBlocks) {
// // //                 for (const wa of block.workActivities || []) {
// // //                     const hasApprovedLog = (approvedLogs || []).some(log => log.workActivityId === wa.id);
// // //                     if (!hasApprovedLog) {
// // //                         toast.error(`Missing approved log for Work Activity: ${wa.code}. You cannot submit until your mentor approves this task.`);
// // //                         return;
// // //                     }
// // //                 }
// // //             }
// // //         }

// // //         if (isAwaitingSignoff || isPracticalModule) {
// // //             const chk = validateChecklistEvidence() as any;
// // //             if (!chk.valid) {
// // //                 toast.warning(chk.message);
// // //                 return;
// // //             }
// // //         }

// // //         setShowSubmitConfirm(true);
// // //     };

// // //     const executeSubmit = async () => {
// // //         if (isViolation) return;
// // //         setShowSubmitConfirm(false);
// // //         setSaving(true);

// // //         const activeVMs = (window as any).__ACTIVE_VMS || {};
// // //         for (const blockId of Object.keys(activeVMs)) {
// // //             try {
// // //                 const vm = activeVMs[blockId];
// // //                 const snapshot = await vm.getFsSnapshot();

// // //                 answers[blockId] = {
// // //                     snapshot,
// // //                     lastSavedAt: new Date().toISOString()
// // //                 };
// // //             } catch (err) {
// // //                 console.error(`Failed to capture snapshot for sandbox ${blockId}:`, err);
// // //             }
// // //         }

// // //         const t = new Date(getSecureNow()).toISOString();
// // //         const nextStatus = isAwaitingSignoff ? 'facilitator_reviewed' : 'submitted';
// // //         const activeSurveyId = assessment?.surveyId || submission?.surveyId;

// // //         try {
// // //             await runTransaction(db, async (transaction) => {
// // //                 const subRef = doc(db, 'learner_submissions', submission.id);
// // //                 const subSnap = await transaction.get(subRef);
// // //                 if (!subSnap.exists()) throw new Error("Submission not found");

// // //                 const currentStatus = String(subSnap.data().status || '').toLowerCase();
// // //                 if (['violation', 'terminated', 'missed'].includes(currentStatus)) {
// // //                     throw new Error("Assessment is locked due to a security violation.");
// // //                 }

// // //                 transaction.update(subRef, {
// // //                     answers,
// // //                     status: nextStatus,
// // //                     submittedAt: t,
// // //                     learnerDeclaration: {
// // //                         agreed: true,
// // //                         timestamp: t,
// // //                         learnerName: learnerProfile?.fullName || user?.fullName || 'Unknown',
// // //                         learnerIdNumber: learnerProfile?.idNumber || 'Unknown',
// // //                         signatureUrl: learnerProfile?.signatureUrl || null
// // //                     }
// // //                 });
// // //             });

// // //             try {
// // //                 const analytics = getAnalytics();
// // //                 logEvent(analytics, 'submit_assessment', {
// // //                     assessment_id: assessmentId,
// // //                     assessment_title: assessment?.title || '',
// // //                     cohort_id: submission?.cohortId || '',
// // //                     learner_id: user?.uid || '',
// // //                     attempt_number: submission?.attemptNumber || 1,
// // //                     is_auto_submit: false
// // //                 });
// // //             } catch (e) { /* Analytics blocked */ }

// // //             toast.success(isAwaitingSignoff ? 'Observation acknowledged and submitted!' : 'Assessment submitted successfully!');

// // //             if (activeSurveyId) {
// // //                 setShowSurveyModal(true);
// // //             } else {
// // //                 safeNavigateBack();
// // //             }

// // //             setTimeout(() => window.scrollTo(0, 0), 1000);
// // //         } catch (error: any) {
// // //             console.error("❌ Submission Error:", error);
// // //             toast.error(`Failed to submit: ${error.message}`);
// // //         } finally {
// // //             setSaving(false);
// // //         }
// // //     };

// // //     const executeAppeal = async (reason: string) => {
// // //         setShowAppealModal(false);
// // //         setSaving(true);
// // //         try {
// // //             await updateDoc(doc(db, 'learner_submissions', submission.id), {
// // //                 status: 'appealed',
// // //                 appeal: { reason, date: new Date().toISOString(), status: 'pending' },
// // //                 lastStaffEditAt: new Date().toISOString()
// // //             });

// // //             try {
// // //                 const analytics = getAnalytics();
// // //                 logEvent(analytics, 'appeal_assessment', {
// // //                     assessment_id: assessmentId,
// // //                     cohort_id: submission?.cohortId || '',
// // //                     learner_id: user?.uid || ''
// // //                 });
// // //             } catch (e) { /* Analytics blocked */ }

// // //             toast.success("Formal appeal lodged successfully.");
// // //             setSubmission((p: any) => ({ ...p, status: 'appealed', appeal: { reason, date: new Date().toISOString(), status: 'pending' } }));
// // //         } catch {
// // //             toast.error("Failed to lodge appeal.");
// // //         } finally { setSaving(false); }
// // //     };

// // //     const preventCopyPasteAndDrop = (e: React.ClipboardEvent | React.DragEvent | React.KeyboardEvent, allowOverride: boolean = false) => {
// // //         if (!isGloballyLocked && !isPracticalModule && !allowOverride) {
// // //             if (e.type === 'keydown') {
// // //                 const keyEvent = e as React.KeyboardEvent;
// // //                 if ((keyEvent.ctrlKey || keyEvent.metaKey) && ['c', 'v', 'x'].includes(keyEvent.key.toLowerCase())) {
// // //                     keyEvent.preventDefault();
// // //                     keyEvent.stopPropagation();
// // //                     if (keyEvent.nativeEvent?.stopImmediatePropagation) {
// // //                         keyEvent.nativeEvent.stopImmediatePropagation();
// // //                     }
// // //                     toast.warning("Keyboard shortcuts for Copy/Paste are disabled on Knowledge Modules.", 1500);

// // //                     try {
// // //                         const analytics = getAnalytics();
// // //                         logEvent(analytics, 'proctor_violation', {
// // //                             type: 'copy_paste_attempt',
// // //                             assessment_id: assessmentId,
// // //                             learner_id: user?.uid || ''
// // //                         });
// // //                     } catch (e) { /* Analytics blocked */ }

// // //                     document.dispatchEvent(new CustomEvent('proctorViolation', { detail: "Academic Integrity Warning: Learner attempted to use Copy/Paste keyboard shortcuts." }));
// // //                 }
// // //             } else {
// // //                 e.preventDefault();
// // //                 e.stopPropagation();
// // //                 if (e.nativeEvent?.stopImmediatePropagation) {
// // //                     e.nativeEvent.stopImmediatePropagation();
// // //                 }
// // //                 toast.warning("Copying, pasting, and dropping content is disabled to ensure academic integrity.", 15000);

// // //                 try {
// // //                     const analytics = getAnalytics();
// // //                     logEvent(analytics, 'proctor_violation', {
// // //                         type: 'paste_drop_attempt',
// // //                         assessment_id: assessmentId,
// // //                         learner_id: user?.uid || ''
// // //                     });
// // //                 } catch (e) { /* Analytics blocked */ }

// // //                 document.dispatchEvent(new CustomEvent('proctorViolation', { detail: "Academic Integrity Warning: Learner attempted to Paste or Drop external content into the assessment." }));
// // //             }
// // //         }
// // //     };

// // //     const generateCalendarLink = () => {
// // //         if (!assessment?.scheduledDate) return "#";
// // //         const formatToGCal = (date: Date) => date.toISOString().replace(/-|:|\.\d\d\d/g, "");
// // //         const startTime = new Date(assessment.scheduledDate);
// // //         const durationMinutes = assessment.moduleInfo?.timeLimit || assessment.timeLimit || 60;
// // //         const endTime = new Date(startTime.getTime() + durationMinutes * 60000);
// // //         const dtStart = formatToGCal(startTime);
// // //         const dtEnd = formatToGCal(endTime);
// // //         const eventTitle = encodeURIComponent(`mLab Assessment: ${assessment.title}`);
// // //         const eventDetails = encodeURIComponent(
// // //             `Your secure assessment module is scheduled.\n\nAccess Link: ${window.location.origin}/learner/assessment/${assessmentId}`
// // //         );
// // //         return `https://www.google.com/calendar/render?action=TEMPLATE&text=${eventTitle}&dates=${dtStart}/${dtEnd}&details=${eventDetails}&sf=true&output=xml`;
// // //     };

// // //     if (loading) return <LoadingScreen />;

// // //     if (isAdminIntercept) {
// // //         return (
// // //             <AssessmentLockedScreen
// // //                 type="admin"
// // //                 assessmentId={assessmentId}
// // //                 onBack={safeNavigateBack}
// // //                 navigate={navigate}
// // //             />
// // //         );
// // //     }

// // //     if (!assessment || !submission) {
// // //         return (
// // //             <AssessmentLockedScreen
// // //                 type="unavailable"
// // //                 onBack={safeNavigateBack}
// // //             />
// // //         );
// // //     }

// // //     if (assessment?.status === 'upcoming' && !isAdminIntercept && !submission?.overrideUnlock) {
// // //         return (
// // //             <AssessmentLockedScreen
// // //                 type="upcoming"
// // //                 onBack={safeNavigateBack}
// // //             />
// // //         );
// // //     }

// // //     if (isScheduledLocked) {
// // //         return (
// // //             <AssessmentLockedScreen
// // //                 type="scheduled"
// // //                 assessment={assessment}
// // //                 timeToStart={timeToStart}
// // //                 getSecureNow={getSecureNow}
// // //                 generateCalendarLink={generateCalendarLink}
// // //                 onBack={safeNavigateBack}
// // //             />
// // //         );
// // //     }

// // //     if (isViolation) {
// // //         return (
// // //             <AssessmentViolationScreen
// // //                 assessment={assessment}
// // //                 submission={submission}
// // //                 onBack={safeNavigateBack}
// // //             />
// // //         );
// // //     }

// // //     if (isMissed) {
// // //         return (
// // //             <AssessmentLockedScreen
// // //                 type="missed"
// // //                 onBack={safeNavigateBack}
// // //             />
// // //         );
// // //     }

// // //     if (showGate) {
// // //         return (
// // //             <>
// // //                 <style>{`
// // //                     .ap-pending-tooltip-wrap {
// // //                         position: relative;
// // //                         display: inline-flex;
// // //                     }
// // //                     .ap-pending-tooltip-wrap:hover .ap-pending-popover {
// // //                         opacity: 1;
// // //                         visibility: visible;
// // //                         transform: translateX(-50%) translateY(0);
// // //                     }
// // //                     .ap-pending-popover {
// // //                         position: absolute;
// // //                         bottom: 125%;
// // //                         left: 50%;
// // //                         transform: translateX(-50%) translateY(4px);
// // //                         width: 280px;
// // //                         background: var(--mlab-blue, #073f4e);
// // //                         color: #ffffff;
// // //                         padding: 12px;
// // //                         border-radius: 6px;
// // //                         box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.3);
// // //                         font-size: 0.78rem;
// // //                         line-height: 1.4;
// // //                         z-index: 9999;
// // //                         opacity: 0;
// // //                         visibility: hidden;
// // //                         transition: all 0.2s ease-in-out;
// // //                         pointer-events: none;
// // //                         text-align: left;
// // //                         border: 1px solid rgba(255, 255, 255, 0.15);
// // //                     }
// // //                     .ap-pending-popover::after {
// // //                         content: '';
// // //                         position: absolute;
// // //                         top: 100%;
// // //                         left: 50%;
// // //                         transform: translateX(-50%);
// // //                         border-width: 6px;
// // //                         border-style: solid;
// // //                         border-color: var(--mlab-blue, #073f4e) transparent transparent transparent;
// // //                     }
// // //                     .ap-pending-popover strong {
// // //                         display: flex;
// // //                         align-items: center;
// // //                         gap: 5px;
// // //                         color: var(--mlab-green, #94c73d);
// // //                         font-size: 0.78rem;
// // //                         text-transform: uppercase;
// // //                         letter-spacing: 0.04em;
// // //                         margin-bottom: 4px;
// // //                     }
// // //                     .ap-pending-popover p {
// // //                         margin: 0 0 6px 0;
// // //                         color: #e2e8f0;
// // //                     }
// // //                     .ap-pending-popover small {
// // //                         display: block;
// // //                         color: #94a3b8;
// // //                         font-size: 0.68rem;
// // //                         border-top: 1px solid rgba(255, 255, 255, 0.1);
// // //                         padding-top: 4px;
// // //                         margin-top: 4px;
// // //                     }
// // //                 `}</style>

// // //                 {showScheduleModal && (
// // //                     <ScheduleSessionModal
// // //                         submission={submission}
// // //                         assessment={assessment}
// // //                         learnerProfile={learnerProfile}
// // //                         user={user}
// // //                         staffList={staff || []}
// // //                         cohortsList={cohorts || []}
// // //                         onClose={() => setShowScheduleModal(false)}
// // //                         toast={toast}
// // //                     />
// // //                 )}

// // //                 <AssessmentGate
// // //                     isSECAM={isSECAM}
// // //                     assessment={assessment}
// // //                     submission={submission}
// // //                     learnerProfile={learnerProfile}
// // //                     isRemediation={isRemediation}
// // //                     needsRemediationGate={needsRemediationGate}
// // //                     isAppealUpheld={isAppealUpheld}
// // //                     willBeProctored={willBeProctored}
// // //                     isSummative={isSummative}
// // //                     passedFormative={passedFormative}
// // //                     hasOverride={hasOverride}
// // //                     isFullyCompliant={isFullyCompliant}
// // //                     pendingTopics={pendingTopics}
// // //                     saving={saving}
// // //                     isStarting={isStarting}
// // //                     startDeclarationChecked={startDeclarationChecked}
// // //                     coachingAckChecked={coachingAckChecked}
// // //                     onStart={handleStartAssessment}
// // //                     onBack={safeNavigateBack}
// // //                     setStartDeclarationChecked={setStartDeclarationChecked}
// // //                     setCoachingAckChecked={setCoachingAckChecked}
// // //                     toast={toast}
// // //                     onRequestSupport={() => setShowScheduleModal(true)}
// // //                 />
// // //             </>
// // //         );
// // //     }

// // //     const activeSurveyId = assessment?.surveyId || submission?.surveyId;

// // //     return (
// // //         <div style={{ display: 'flex', flexDirection: 'column', minHeight: '100vh', background: '#f8fafc' }}>
// // //             <AssessmentPlayerContent
// // //                 isSECAM={isSECAM}
// // //                 user={user}
// // //                 assessment={assessment}
// // //                 submission={submission}
// // //                 answers={answers}
// // //                 learnerProfile={learnerProfile}
// // //                 learnerEnrollment={learnerEnrollment}
// // //                 assessorProfile={assessorProfile}
// // //                 moderatorProfile={moderatorProfile}
// // //                 facilitatorProfile={facilitatorProfile}
// // //                 employers={employers}
// // //                 staff={staff}
// // //                 moduleLogs={moduleLogs}
// // //                 approvedLogs={approvedLogs}
// // //                 logsLoading={logsLoading}
// // //                 saving={saving}
// // //                 setSaving={setSaving}
// // //                 uploadProgress={uploadProgress}
// // //                 setUploadProgress={setUploadProgress}
// // //                 activeTabs={activeTabs}
// // //                 setActiveTabs={setActiveTabs}
// // //                 timeLeft={timeLeft}
// // //                 isGloballyLocked={isGloballyLocked}
// // //                 isAwaitingSignoff={isAwaitingSignoff}
// // //                 isPracticalModule={isPracticalModule}
// // //                 isWorkplaceModule={isWorkplaceModule}
// // //                 isRemediation={isRemediation}
// // //                 isAppealUpheld={isAppealUpheld}
// // //                 isFacDone={isFacDone}
// // //                 isAssDone={isAssDone}
// // //                 isModDone={isModDone}
// // //                 isSubmitted={isSubmitted}
// // //                 isMissed={isMissed}
// // //                 showGate={showGate}
// // //                 showLeaveWarning={showLeaveWarning}
// // //                 setShowLeaveWarning={setShowLeaveWarning}
// // //                 showSubmitConfirm={showSubmitConfirm}
// // //                 setShowSubmitConfirm={setShowSubmitConfirm}
// // //                 showAppealModal={showAppealModal}
// // //                 setShowAppealModal={setShowAppealModal}
// // //                 declarationChecked={declarationChecked}
// // //                 setDeclarationChecked={setDeclarationChecked}
// // //                 isMobileMenuOpen={isMobileMenuOpen}
// // //                 setIsMobileMenuOpen={setIsMobileMenuOpen}
// // //                 willBeProctored={willBeProctored}
// // //                 savedFacRole={savedFacRole}
// // //                 grandTotalAwarded={grandTotalAwarded}
// // //                 grandTotalMax={grandTotalMax}
// // //                 grandTotalPct={grandTotalPct}
// // //                 sectionTotals={sectionTotals}
// // //                 outcome={outcome}
// // //                 safeNavigateBack={safeNavigateBack}
// // //                 handleAnswerChange={handleAnswerChange}
// // //                 handleTaskAnswerChange={handleTaskAnswerChange}
// // //                 handleNestedAnswerChange={handleNestedAnswerChange}
// // //                 handleFileUpload={handleFileUpload}
// // //                 triggerSubmitConfirm={triggerSubmitConfirm}
// // //                 executeSubmit={executeSubmit}
// // //                 executeAppeal={executeAppeal}
// // //                 preventCopyPasteAndDrop={preventCopyPasteAndDrop}
// // //                 getBlockGrading={getBlockGrading}
// // //                 isBlockVerified={isBlockVerified}
// // //                 getSecureNow={getSecureNow}
// // //                 toast={toast}
// // //                 codeSnapshots={codeSnapshots}
// // //                 saveCodeSnapshot={saveCodeSnapshot}
// // //                 showSurveyModalIndicator={isSubmitted && Boolean(activeSurveyId)}
// // //                 isSurveyCompleted={isSurveyCompleted}
// // //                 onOpenSurveyModal={() => setShowSurveyModal(true)}
// // //             />

// // //             {showSurveyModal && activeSurveyId && (
// // //                 <SurveyEnginePlayer
// // //                     surveyId={activeSurveyId}
// // //                     context={{
// // //                         assessmentId: assessmentId,
// // //                         cohortId: submission?.cohortId,
// // //                         learnerId: submission?.learnerId || user?.uid || '',
// // //                         learnerName: learnerProfile?.fullName || user?.fullName || '',
// // //                         submissionId: submission?.id
// // //                     }}
// // //                     onComplete={() => {
// // //                         setShowSurveyModal(false);
// // //                         setIsSurveyCompleted(true);
// // //                     }}
// // //                     onSkip={() => {
// // //                         setShowSurveyModal(false);
// // //                     }}
// // //                 />
// // //             )}
// // //         </div>
// // //     );
// // // };

// // // export default AssessmentPlayer;

// // // export const AssessmentViolationScreen: React.FC<{
// // //     assessment: any;
// // //     submission: any;
// // //     onBack: () => void;
// // // }> = ({ assessment, submission, onBack }) => {
// // //     const [liveHistory, setLiveHistory] = useState<any[]>([]);

// // //     useEffect(() => {
// // //         const targetLearnerUid = submission?.authUid || submission?.learnerId || submission?.learnerDeclaration?.learnerAuthUid;
// // //         const targetAssessmentId = assessment?.id || submission?.assessmentId;

// // //         if (!targetLearnerUid || !targetAssessmentId) return;

// // //         const sessionDocId = `${targetAssessmentId}_${targetLearnerUid}`;
// // //         const unsub = onSnapshot(doc(db, 'live_proctor_sessions', sessionDocId), (snap) => {
// // //             if (snap.exists()) {
// // //                 const data = snap.data();
// // //                 if (Array.isArray(data?.violationHistory) && data.violationHistory.length > 0) {
// // //                     setLiveHistory(data.violationHistory);
// // //                 }
// // //             }
// // //         }, (err) => {
// // //             console.warn("Could not fetch live proctor session history:", err);
// // //         });

// // //         return () => unsub();
// // //     }, [assessment?.id, submission]);

// // //     const history = useMemo(() => {
// // //         if (liveHistory.length > 0) return liveHistory;
// // //         if (Array.isArray(submission?.violationHistory) && submission.violationHistory.length > 0) return submission.violationHistory;
// // //         if (Array.isArray(submission?.warnings) && submission.warnings.length > 0) return submission.warnings;
// // //         if (Array.isArray(submission?.incidents) && submission.incidents.length > 0) return submission.incidents;
// // //         if (Array.isArray(submission?.proctorLogs) && submission.proctorLogs.length > 0) return submission.proctorLogs;

// // //         const termReason = submission?.systemNote || submission?.latestWarning;
// // //         if (termReason) {
// // //             return [{
// // //                 reason: termReason,
// // //                 timestamp: submission?.updatedAt || submission?.submittedAt || new Date().toISOString()
// // //             }];
// // //         }

// // //         return [];
// // //     }, [liveHistory, submission]);

// // //     const terminationReason = submission?.systemNote || submission?.latestWarning || "Proctoring Security Breach";

// // //     return (
// // //         <div className="lfm-overlay" style={{ overflowY: 'auto' }}>
// // //             <div
// // //                 className="lfm-modal"
// // //                 style={{
// // //                     maxWidth: '720px',
// // //                     border: '2px solid var(--mlab-red)',
// // //                     boxShadow: '0 25px 50px -12px rgba(239, 68, 68, 0.25)'
// // //                 }}
// // //             >
// // //                 <div
// // //                     className="lfm-header"
// // //                     style={{
// // //                         background: '#7f1d1d',
// // //                         borderBottom: '3px solid var(--mlab-red)',
// // //                         padding: '1.25rem 1.5rem'
// // //                     }}
// // //                 >
// // //                     <h2 className="lfm-header__title">
// // //                         <ShieldAlert size={22} style={{ color: '#fca5a5' }} />
// // //                         <span>Academic Integrity Violation &bull; Assessment Locked</span>
// // //                     </h2>
// // //                 </div>

// // //                 <div className="lfm-body">
// // //                     <div className="lfm-error-banner" style={{ flexDirection: 'column', alignItems: 'stretch', gap: '0.85rem' }}>
// // //                         <div>
// // //                             <h3 style={{ margin: '0 0 4px 0', fontFamily: 'var(--font-heading)', fontSize: '1rem', color: '#991b1b', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
// // //                                 {assessment?.title || 'Proctored Assessment'}
// // //                             </h3>
// // //                             <p style={{ margin: 0, fontSize: '0.82rem', color: '#b91c1c' }}>
// // //                                 <strong>Status:</strong> Security Violation Flagged &bull; Attempt #{submission?.attemptNumber || 1}
// // //                             </p>
// // //                         </div>

// // //                         <div
// // //                             className="lfm-flags-panel"
// // //                             style={{
// // //                                 background: 'var(--mlab-white)',
// // //                                 borderColor: '#fca5a5',
// // //                                 borderLeftColor: 'var(--mlab-red)',
// // //                                 padding: '0.75rem 1rem'
// // //                             }}
// // //                         >
// // //                             <span style={{ fontSize: '0.68rem', fontWeight: 'bold', textTransform: 'uppercase', letterSpacing: '0.08em', color: '#991b1b', display: 'block', marginBottom: '3px' }}>
// // //                                 Primary Termination Cause:
// // //                             </span>
// // //                             <p style={{ margin: 0, fontSize: '0.88rem', color: '#7f1d1d', fontWeight: 'bold', fontStyle: 'italic', lineHeight: 1.4 }}>
// // //                                 "{terminationReason}"
// // //                             </p>
// // //                         </div>
// // //                     </div>

// // //                     <div>
// // //                         <div className="lfm-section-hdr" style={{ color: '#991b1b', borderColor: 'var(--mlab-red)' }}>
// // //                             <Zap size={14} style={{ color: 'var(--mlab-red)' }} />
// // //                             <span>Recorded Breach Charges ({history.length} Incident{history.length !== 1 ? 's' : ''})</span>
// // //                         </div>

// // //                         {history.length === 0 ? (
// // //                             <div className="lfm-flags-panel" style={{ fontStyle: 'italic', color: 'var(--mlab-grey)', fontSize: '0.85rem' }}>
// // //                                 Security breach was flagged and logged directly to the Invigilator Dashboard.
// // //                             </div>
// // //                         ) : (
// // //                             <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', maxHeight: '240px', overflowY: 'auto', paddingRight: '4px' }}>
// // //                                 {history.map((item: any, idx: number) => (
// // //                                     <div
// // //                                         key={idx}
// // //                                         className="lfm-flags-panel"
// // //                                         style={{
// // //                                             background: 'var(--mlab-bg)',
// // //                                             borderColor: 'var(--mlab-border)',
// // //                                             borderLeftColor: 'var(--mlab-red)',
// // //                                             padding: '0.6rem 0.85rem',
// // //                                             flexDirection: 'row',
// // //                                             justifyContent: 'space-between',
// // //                                             alignItems: 'flex-start'
// // //                                         }}
// // //                                     >
// // //                                         <div>
// // //                                             <span style={{ fontSize: '0.65rem', fontWeight: 'bold', color: 'var(--mlab-red)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
// // //                                                 Incident #{idx + 1}
// // //                                             </span>
// // //                                             <p style={{ margin: '2px 0 0 0', fontSize: '0.85rem', fontWeight: 600, color: 'var(--mlab-blue)' }}>
// // //                                                 {item.reason || item.message || item.type || "Proctoring Security Warning"}
// // //                                             </p>
// // //                                         </div>
// // //                                         <span style={{ fontSize: '0.72rem', color: 'var(--mlab-grey)', whiteSpace: 'nowrap', fontWeight: 500 }}>
// // //                                             {item.timestamp ? moment(item.timestamp).format('HH:mm:ss') : ''}
// // //                                         </span>
// // //                                     </div>
// // //                                 ))}
// // //                             </div>
// // //                         )}
// // //                     </div>

// // //                     <div className="lfm-flags-panel" style={{ background: 'var(--mlab-light-blue)', borderLeftColor: 'var(--mlab-blue)' }}>
// // //                         <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '4px' }}>
// // //                             <Info size={14} style={{ color: 'var(--mlab-blue)' }} />
// // //                             <strong style={{ fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.08em', color: 'var(--mlab-blue)' }}>
// // //                                 What happens next?
// // //                             </strong>
// // //                         </div>
// // //                         <p style={{ margin: 0, fontSize: '0.82rem', color: '#334155', lineHeight: 1.5 }}>
// // //                             Webcam and screen capture snapshots recorded during this session have been saved to the Invigilator Dashboard. Your Assessor and Facilitator will review the incident logs.
// // //                         </p>
// // //                     </div>
// // //                 </div>

// // //                 <div className="lfm-footer">
// // //                     <button
// // //                         type="button"
// // //                         onClick={onBack}
// // //                         className="lfm-btn lfm-btn--primary"
// // //                         style={{ background: '#7f1d1d' }}
// // //                     >
// // //                         <ArrowLeft size={14} /> Return to Portfolio
// // //                     </button>
// // //                 </div>
// // //             </div>
// // //         </div>
// // //     );
// // // };


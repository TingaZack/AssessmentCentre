// src/pages/LearnerPortal/LearnerContentHub/CoursePlayerView.tsx

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import moment from 'moment';
import {
    ArrowLeft, Share2, Bookmark, ChevronRight, Tv, FileText, Send,
    PartyPopper, Timer, CheckCircle2, Check, Sparkles, Bug, Bot,
    MessageSquare, Paperclip, HelpCircle, ChevronDown, Pause,
    Lock, ExternalLink, Loader2, Plus, MessageCircle, Zap,
    Award, RotateCcw, Download, FileSpreadsheet, FileCode, X, History, Code,
    ShieldCheck, Eye, Trash2, Mic, AlertTriangle,
    ClipboardCheck, Calendar
} from 'lucide-react';
import {
    doc, getDoc, setDoc, collection, query, where,
    onSnapshot, addDoc, serverTimestamp, updateDoc, deleteDoc, increment, getDocs, limit, writeBatch
} from 'firebase/firestore';
import { auth, db, storage } from '../../../lib/firebase';
import { onAuthStateChanged } from 'firebase/auth';
import ReactQuill from 'react-quill-new';
import 'react-quill-new/dist/quill.snow.css';
import katex from 'katex';
import 'katex/dist/katex.min.css';

import ReactPlayer from 'react-player';

// Media Chrome imports for custom React controls
import {
    MediaController,
    MediaControlBar,
    MediaTimeRange,
    MediaTimeDisplay,
    MediaVolumeRange,
    MediaPlaybackRateButton,
    MediaPlayButton,
    MediaSeekBackwardButton,
    MediaSeekForwardButton,
    MediaMuteButton,
    MediaFullscreenButton,
} from 'media-chrome/react';

import { QuillHTMLViewer } from '../../../components/common/QuillHTMLViewer/QuillHTMLViewer';
import Tooltip from '../../../components/common/Tooltip/Tooltip';

import {
    type CoursePackage,
    type LearnerUnitProgress,
    type QuizAttemptDoc
} from './types';

// Strict Types from content types
import type {
    InteractiveCheckConfig,
    MCQOption,
    MCQQuestion,
    RunScheduleEntry
} from '../../../types/content.types';

import { StatusModal, type StatusType } from '../../../components/common/StatusModal/StatusModal';
import { ref, uploadBytes, getDownloadURL } from 'firebase/storage';
import LearningFlow, { type Stage, type StageStatus } from './LearningFlow';
import './LearnerContentHub.css';

// DEV DEBUGGING TOGGLE
const DEV_VERBOSE_LOGGING = true;

if (typeof window !== 'undefined' && !(window as unknown as { katex: typeof katex }).katex) {
    (window as unknown as { katex: typeof katex }).katex = katex;
}

export interface AttachmentItem {
    id?: string;
    url?: string;
    name?: string;
    containerId?: string;
    timelineId?: string;
    cohortRunId?: string;
    fileType?: string;
    fileSize?: number;
    description?: string;
}

export interface RelatedLinkItem {
    title?: string;
    url: string;
    type?: string;
}

interface FlexibleTimeBoundConfig {
    isTimeBound?: boolean;
    startDate?: string | null;
    endDate?: string | null;
    enforceStrictDeadline?: boolean;
}

export interface ExtendedCoursePackage extends Omit<
    CoursePackage,
    'startDate' | 'endDate' | 'applicationStartDate' | 'applicationEndDate' | 'timeBoundConfig'
> {
    timelineId?: string;
    placementId?: string;
    allowedProgressKeys?: string[];
    checkpointScope?: 'per_lesson' | 'per_day' | 'per_sprint';
    timeBoundConfig?: FlexibleTimeBoundConfig | CoursePackage['timeBoundConfig'];
    generatedSchedule?: RunScheduleEntry[];
    enforceStrictDeadline?: boolean;
    cohortIds?: string[];
    startDate?: string | null;
    endDate?: string | null;
    applicationStartDate?: string | null;
    applicationEndDate?: string | null;
    attachments?: AttachmentItem[];
    secamStructure?: Array<{
        title?: string;
        sprintCheckpoint?: Record<string, unknown>;
        days?: Array<{ title?: string; dayCheckpoint?: Record<string, unknown>;[key: string]: unknown }>;
        [key: string]: unknown;
    }>;
    checkpointMetadata?: {
        timeBoundConfig?: FlexibleTimeBoundConfig;
        secamStructure?: Array<{
            title?: string;
            sprintCheckpoint?: Record<string, unknown>;
            days?: Array<{ title?: string; dayCheckpoint?: Record<string, unknown>;[key: string]: unknown }>;
            [key: string]: unknown;
        }>;
        qctoModuleCheckpoints?: Record<string, Record<string, unknown>>;
        qctoTopicCheckpoints?: Record<string, Record<string, unknown>>;
        previewVideoUrl?: string;
        materialIncludes?: string[];
        attachments?: AttachmentItem[];
        courseAttachments?: AttachmentItem[];
        instructors?: Array<{ id?: string; name: string; role?: string; initials?: string }>;
        pacingScheduleBreakdown?: Array<{ moduleOrSprintTitle?: string; title?: string; targetDate?: string; targetHours?: number }>;
        [key: string]: unknown;
    };
    pacingScheduleBreakdown?: Array<{ moduleOrSprintTitle?: string; title?: string; targetDate?: string; targetHours?: number }>;
    pacingModel?: 'cohort_scheduled' | 'individual_self_paced';
    contentVersion?: string;
    currentVersion?: string;
    [key: string]: unknown;
}

export interface ExtendedLearnerUnitProgress extends LearnerUnitProgress {
    progressPercent?: number;
    watchPercentage?: number;
    cohortRunId?: string;
    linkedAssessmentId?: string | null;
    assessmentId?: string | null;
    linkedAssessment?: string | Record<string, unknown> | null;
    formalAssessmentId?: string | null;
    unlinkedPolicy?: 'soft_gate' | 'hard_gate';
    dueDate?: string;
    isOverdue?: boolean;
    isDeadlineLocked?: boolean;
    isReadOnlyReview?: boolean;
    deadlineLockReason?: string;
    files?: AttachmentItem[];
    lessonAttachments?: AttachmentItem[];
    relatedLinks?: RelatedLinkItem[];
}

interface LiveCohortRunTimeline {
    contentVersion?: string;
    currentVersion?: string;
    timeBoundConfig?: FlexibleTimeBoundConfig;
    generatedSchedule?: RunScheduleEntry[];
    startDate?: string | null;
    endDate?: string | null;
    cohortIds?: string[];
    [key: string]: unknown;
}

export interface LearnerCommentDoc {
    id: string;
    unitId: string;
    containerId?: string;
    timelineId?: string;
    cohortRunId?: string;
    userId: string;
    userName: string;
    userInitials?: string;
    text: string;
    createdAt?: { toDate?: () => Date; seconds?: number };
    isStaff?: boolean;
    isFlagged?: boolean;
    flagReason?: string;
}

export interface LearnerQuestionDoc {
    id: string;
    unitId: string;
    unitTitle?: string;
    containerId: string;
    timelineId?: string;
    cohortRunId?: string;
    courseId: string;
    userId: string;
    userName: string;
    userInitials?: string;
    title: string;
    contentHtml: string;
    answersCount: number;
    hasStaffReply: boolean;
    isResolved: boolean;
    createdAt: any;
    lastActivityAt?: any;
}

export interface LearnerAnswerDoc {
    id: string;
    questionId: string;
    unitId: string;
    containerId?: string;
    userId: string;
    userName: string;
    userInitials?: string;
    contentHtml: string;
    createdAt?: { toDate?: () => Date; seconds?: number };
    isStaff?: boolean;
}

interface CertificateData {
    id?: string;
    courseName?: string;
    pdfUrl: string;
    [key: string]: unknown;
}

interface CoursePlayerViewProps {
    selectedCourse: CoursePackage;
    selectedUnit: LearnerUnitProgress;
    courseUnits: LearnerUnitProgress[];
    groupedSyllabus: Record<string, LearnerUnitProgress[]>;
    onBackToOverview: () => void;
    onSelectUnit: (unit: LearnerUnitProgress) => void;
}

const getCourseInstanceId = (c?: CoursePackage | ExtendedCoursePackage | null) => {
    if (!c) return '';
    const ext = c as ExtendedCoursePackage;
    return ext.cohortRunId || ext.timelineId || ext.placementId || ext.id;
};

const extractYouTubeId = (url: string): string | null => {
    const cleanUrl = url.trim();
    if (cleanUrl.includes('youtu.be/')) {
        return cleanUrl.split('youtu.be/')[1]?.split('?')[0]?.split('&')[0] || null;
    } else if (cleanUrl.includes('youtube.com/shorts/')) {
        return cleanUrl.split('youtube.com/shorts/')[1]?.split('?')[0]?.split('&')[0] || null;
    } else if (cleanUrl.includes('youtube.com/live/')) {
        return cleanUrl.split('youtube.com/live/')[1]?.split('?')[0]?.split('&')[0] || null;
    } else if (cleanUrl.includes('youtube.com/embed/')) {
        return cleanUrl.split('youtube.com/embed/')[1]?.split('?')[0]?.split('&')[0] || null;
    } else if (cleanUrl.includes('youtube.com')) {
        try {
            const urlObj = new URL(cleanUrl.startsWith('http') ? cleanUrl : `https://${cleanUrl}`);
            return urlObj.searchParams.get('v');
        } catch (e) {
            return null;
        }
    }
    return null;
};

const formatTime = (secs: number) => {
    const safeSecs = typeof secs === 'number' && !isNaN(secs) && secs > 0 ? Math.floor(secs) : 0;
    if (safeSecs <= 0) return '0:00';

    const h = Math.floor(safeSecs / 3600);
    const m = Math.floor((safeSecs % 3600) / 60);
    const s = safeSecs % 60;

    if (h > 0) {
        return `${h}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
    }
    return `${m}:${s.toString().padStart(2, '0')}`;
};

const getUnitAssessmentGates = (unit?: LearnerUnitProgress | null) => {
    if (!unit) return { formativeId: null, summativeId: null, otherId: null, gates: null };
    const ext = unit as any;
    const gates = ext.assessmentGates;

    const formativeId = (gates?.formative?.enabled && gates?.formative?.assessmentId) ? String(gates.formative.assessmentId).trim() : null;

    let summativeId = (gates?.summative?.enabled && gates?.summative?.assessmentId) ? String(gates.summative.assessmentId).trim() : null;
    if (!summativeId && ext.linkedAssessmentId) summativeId = String(ext.linkedAssessmentId).trim();
    if (!summativeId && ext.assessmentId) summativeId = String(ext.assessmentId).trim();
    if (!summativeId && ext.formalAssessmentId) summativeId = String(ext.formalAssessmentId).trim();

    const otherId = (gates?.other?.enabled && gates?.other?.assessmentId) ? String(gates.other.assessmentId).trim() : null;

    return { formativeId, summativeId, otherId, gates };
};

const getUnitLinkedAssessmentId = (unit?: LearnerUnitProgress | null): string | null => {
    const { summativeId, formativeId, otherId } = getUnitAssessmentGates(unit);
    return summativeId || formativeId || otherId || null;
};

/** Dynamically resolves assessment titles, badges, and lifecycle text based on course framework */
const getAssessmentMeta = (course?: CoursePackage | ExtendedCoursePackage | null, unit?: LearnerUnitProgress | null) => {
    const extCourse = course as ExtendedCoursePackage;
    const extUnit = unit as any;
    const framework = String(
        extCourse?.framework || extCourse?.type || extUnit?.framework || extUnit?.assessmentFramework || ''
    ).toLowerCase();

    if (framework.includes('secam') || framework.includes('seta') || framework.includes('qcto')) {
        return {
            title: 'Formal SETA / QCTO Exam',
            shortTitle: 'SETA / QCTO Exam',
            badge: 'Official',
            lifecycleTitle: 'Official SETA / QCTO Assessment Lifecycle',
            overviewTitle: 'Official SETA / QCTO Examination Overview',
            defaultReg: 'Reg: SETA'
        };
    }
    if (framework.includes('codetribe') || framework.includes('bootcamp')) {
        return {
            title: 'CodeTribe Formal Assessment',
            shortTitle: 'CodeTribe Assessment',
            badge: 'CodeTribe',
            lifecycleTitle: 'CodeTribe Assessment Lifecycle',
            overviewTitle: 'CodeTribe Examination Overview',
            defaultReg: 'Reg: CodeTribe'
        };
    }
    return {
        title: 'Formal Assessment',
        shortTitle: 'Formal Assessment',
        badge: 'Official',
        lifecycleTitle: 'Official Assessment Lifecycle',
        overviewTitle: 'Official Examination Overview',
        defaultReg: 'Reg: Official'
    };
};

const QUILL_QA_MODULES = {
    toolbar: [
        ['bold', 'italic', 'underline', 'code-block'],
        ['formula'],
        [{ 'list': 'ordered' }, { 'list': 'bullet' }],
        ['link'],
        ['clean']
    ],
};

const MAX_SEGMENTS = 30;

/** Chevron-segmented progress (supports fractional completion); solid bar for long courses. */
const SegBar: React.FC<{ done: number; total: number }> = ({ done, total }) => {
    const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
    if (total > 0 && total <= MAX_SEGMENTS) {
        return (
            <div className="cov-seg" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
                {Array.from({ length: total }, (_, i) => (
                    <i key={i}><b style={{ width: `${Math.max(0, Math.min(1, done - i)) * 100}%` }} /></i>
                ))}
            </div>
        );
    }
    return (
        <div className="cov-solid" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
            <div style={{ width: `${pct}%` }} />
        </div>
    );
};

const CertificateModal: React.FC<{ certificate: CertificateData; onClose: () => void }> = ({ certificate, onClose }) => {
    return createPortal(
        <div className="lfm-overlay animate-fade-in" onClick={onClose} style={{ zIndex: 100000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px' }}>
            <div className="cov-cert" onClick={e => e.stopPropagation()}>
                <div className="cov-cert__head">
                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                        <Award size={22} color="var(--mlab-green)" />
                        <div>
                            <h3>Your certificate of completion</h3>
                            <small>{certificate.courseName || 'Course verification'}</small>
                        </div>
                    </div>
                    <div className="cov-cert__btns">
                        <Tooltip content="Open the official certificate PDF." placement="bottom">
                            <button type="button" className="is-primary" onClick={() => window.open(certificate.pdfUrl, '_blank')}>
                                <Download size={14} /> Download PDF
                            </button>
                        </Tooltip>
                        <Tooltip content="Close certificate viewer" placement="bottom">
                            <button type="button" onClick={onClose} aria-label="Close">
                                <X size={16} />
                            </button>
                        </Tooltip>
                    </div>
                </div>
                <div className="cov-cert__body">
                    <object data={`${certificate.pdfUrl}#toolbar=0&navpanes=0`} type="application/pdf" width="100%" height="100%">
                        <iframe src={`${certificate.pdfUrl}#toolbar=0&navpanes=0`} width="100%" height="100%" style={{ border: 'none' }} title="Certificate Preview">
                            <p>It appears you don't have a PDF plugin for this browser. <a href={certificate.pdfUrl} target="_blank" rel="noopener noreferrer">Click here to download the PDF.</a></p>
                        </iframe>
                    </object>
                </div>
            </div>
        </div>,
        document.body
    );
};

export const CoursePlayerView: React.FC<CoursePlayerViewProps> = ({
    selectedCourse,
    selectedUnit,
    courseUnits,
    onBackToOverview,
    onSelectUnit
}) => {
    const navigate = useNavigate();

    const targetInstanceId = useMemo(() => {
        const fromCourse = getCourseInstanceId(selectedCourse);
        if (fromCourse && fromCourse !== selectedCourse?.id) return fromCourse;
        if (typeof window !== 'undefined') {
            const urlRunId = new URLSearchParams(window.location.search).get('cohortRunId')
                || new URLSearchParams(window.location.search).get('timelineId');
            if (urlRunId) return urlRunId;
        }
        return fromCourse;
    }, [selectedCourse]);

    const extCourse = selectedCourse as ExtendedCoursePackage;

    const targetKeys = useMemo(() => {
        const keys = new Set<string>();
        if (selectedCourse?.id) keys.add(selectedCourse.id);
        if (targetInstanceId) keys.add(targetInstanceId);
        if (extCourse?.cohortRunId) keys.add(extCourse.cohortRunId);
        if (extCourse?.timelineId) keys.add(extCourse.timelineId);
        if (extCourse?.placementId) keys.add(extCourse.placementId);
        if (Array.isArray(extCourse?.allowedProgressKeys)) {
            extCourse.allowedProgressKeys.forEach(k => k && keys.add(k));
        }
        return Array.from(keys);
    }, [selectedCourse, targetInstanceId, extCourse]);

    const targetKeysString = useMemo(() => targetKeys.join(','), [targetKeys]);
    const primaryProgressKey = useMemo(() => targetInstanceId || selectedCourse.id, [targetInstanceId, selectedCourse.id]);
    const checkpointScope = extCourse.checkpointScope || extCourse.checkpointMetadata?.checkpointScope || 'per_lesson';

    const [liveRunTimeline, setLiveRunTimeline] = useState<LiveCohortRunTimeline | null>(null);

    const activeContentVersion = useMemo(() => {
        return (
            liveRunTimeline?.contentVersion ||
            liveRunTimeline?.currentVersion ||
            extCourse.contentVersion ||
            extCourse.currentVersion ||
            null
        );
    }, [liveRunTimeline, extCourse]);
    const [isLessonCompleted, setIsLessonCompleted] = useState(false);

    const [isExamMode, setIsExamMode] = useState(() => {
        if (typeof window === 'undefined') return false;
        const params = new URLSearchParams(window.location.search);
        return params.get('exam') === 'true';
    });

    const [isQuizMode, setIsQuizMode] = useState(() => {
        if (typeof window === 'undefined') return false;
        const params = new URLSearchParams(window.location.search);
        return params.get('quiz') === 'true';
    });

    const currentViewMode = useMemo<'exam' | 'quiz' | 'lesson'>(() => {
        if (isExamMode) return 'exam';
        if (isQuizMode) return 'quiz';
        return 'lesson';
    }, [isExamMode, isQuizMode]);

    const setViewMode = (mode: 'exam' | 'quiz' | 'lesson') => {
        if (mode === 'exam') {
            setIsQuizMode(false);
            setIsExamMode(true);
        } else if (mode === 'quiz') {
            setIsQuizMode(true);
            setIsExamMode(false);
        } else {
            setIsQuizMode(false);
            setIsExamMode(false);
        }
    };

    const [expandedMainGroups, setExpandedMainGroups] = useState<Record<string, boolean>>({});
    const [expandedSubGroups, setExpandedSubGroups] = useState<Record<string, boolean>>({});
    const [activeLessonTab, setActiveLessonTab] = useState<'notes' | 'comments' | 'attachments' | 'qa' | 'related'>('notes');
    const [formalAssessmentPassed, setFormalAssessmentPassed] = useState(false);

    // Checkpoint States
    const [socraticInput, setSocraticInput] = useState('');
    const [mcqAnswers, setMcqAnswers] = useState<Record<string, string>>({});

    const [hasBegunAttempt, setHasBegunAttempt] = useState(false);
    const [timerRemaining, setTimerRemaining] = useState<number | null>(null);
    const [isRecording, setIsRecording] = useState(false);
    const [isProcessingAudio, setIsProcessingAudio] = useState(false);

    const [liveTranscript, setLiveTranscript] = useState('');
    const [audioReviewUrl, setAudioReviewUrl] = useState<string | null>(null);
    const [isReviewingAudio, setIsReviewingAudio] = useState(false);
    const [isRecordingPaused, setIsRecordingPaused] = useState(false);
    const manualSubmitFromReviewRef = useRef<boolean>(false);

    const [showGateCelebration, setShowGateCelebration] = useState(false);
    const [attemptHistory, setAttemptHistory] = useState<QuizAttemptDoc[]>([]);
    const [showAttemptDrawer, setShowAttemptDrawer] = useState(false);
    const [graderNames, setGraderNames] = useState<Record<string, string>>({});

    const [learnerNotes, setLearnerNotes] = useState('');
    const [isNotesLoading, setIsNotesLoading] = useState(false);
    const [isSavingNotes, setIsSavingNotes] = useState(false);
    const [noteSavedFeedback, setNoteSavedFeedback] = useState(false);

    const [comments, setComments] = useState<LearnerCommentDoc[]>([]);
    const [newComment, setNewComment] = useState('');
    const [isPostingComment, setIsPostingComment] = useState(false);

    const [questions, setQuestions] = useState<LearnerQuestionDoc[]>([]);
    const [qaViewMode, setQaViewMode] = useState<'list' | 'ask' | 'detail'>('list');
    const [selectedQuestion, setSelectedQuestion] = useState<LearnerQuestionDoc | null>(null);
    const [questionAnswers, setQuestionAnswers] = useState<LearnerAnswerDoc[]>([]);
    const [showMockAiAnswer, setShowMockAiAnswer] = useState(false);
    const [isAiThinking, setIsAiThinking] = useState(false);
    const [questionTitle, setQuestionTitle] = useState('');
    const [questionBody, setQuestionTitleBody] = useState('');
    const [answerBody, setAnswerBody] = useState('');
    const [isSubmittingQA, setIsSubmittingQA] = useState(false);

    const [currentWatchPct, setCurrentWatchPct] = useState(0);
    const [currentWatchedMins, setCurrentWatchedMins] = useState(0);
    const [isBookmarked, setIsBookmarked] = useState(false);
    const [isBookmarking, setIsBookmarking] = useState(false);
    const [learnerCertificate, setLearnerCertificate] = useState<CertificateData | null>(null);
    const [isCertModalOpen, setIsCertModalOpen] = useState(false);
    const [isSearchingCert, setIsSearchingCert] = useState(false);
    const [shareCopied, setShareCopied] = useState(false);
    const [statusModal, setStatusModal] = useState<{ type: StatusType; title: string; message: string } | null>(null);
    const [resumeTime, setResumeTime] = useState<number | null>(null);
    const [autoNext, setAutoNext] = useState(() => localStorage.getItem('mlab_autonext') === 'true');
    const [isPlayerReady, setIsPlayerReady] = useState(false);
    const [isVideoBuffering, setIsVideoBuffering] = useState(false);
    const [isPlaying, setIsPlaying] = useState(false);
    const [isAutoTransitioning, setIsAutoTransitioning] = useState(false);
    const [formativeSubmission, setFormativeSubmission] = useState<any>(null);
    const [summativeSubmission, setSummativeSubmission] = useState<any>(null);
    const [otherSubmission, setOtherSubmission] = useState<any>(null);
    const [duration, setDuration] = useState(0);

    const playerRef = useRef<any>(null);
    const hasSoughtRef = useRef(false);
    const lastSavedTimeRef = useRef<number>(0);
    const lastRenderTimeRef = useRef<number>(0);
    const maxWatchedSecondsRef = useRef<number>(0);
    const isHydratedRef = useRef<boolean>(false);
    const debugWipedRef = useRef<boolean>(false);
    const mediaRecorderRef = useRef<MediaRecorder | null>(null);
    const audioChunksRef = useRef<Blob[]>([]);
    const audioBlobRef = useRef<Blob | null>(null);
    const timerDiscardRef = useRef<boolean>(false);

    const recognitionRef = useRef<any>(null);
    const transcriptRef = useRef<string>('');
    const accumulatedTranscriptRef = useRef<string>('');
    const autoSubmitRef = useRef<boolean>(false);
    const ignoreResultRef = useRef<boolean>(false);

    // Live sync with cohort_runs for timeBoundConfig, generatedSchedule, and enforceStrictDeadline
    useEffect(() => {
        if (!targetInstanceId) return;
        const runRef = doc(db, 'cohort_runs', targetInstanceId);
        const unsub = onSnapshot(
            runRef,
            (snap) => {
                if (snap.exists()) {
                    setLiveRunTimeline(snap.data() as LiveCohortRunTimeline);
                }
            },
            (err) => {
                console.warn('[CoursePlayerView] cohort_runs listener notice:', err.message);
            }
        );
        return () => unsub();
    }, [targetInstanceId]);

    const [linkedAssessmentDueDate, setLinkedAssessmentDueDate] = useState<string | null>(null);

    useEffect(() => {
        const { summativeId: sId, formativeId: fId, otherId: oId } = getUnitAssessmentGates(selectedUnit);
        const primaryAssId = sId || fId || oId;
        if (!primaryAssId) {
            setLinkedAssessmentDueDate(null);
            return;
        }

        const unsub = onSnapshot(
            doc(db, 'assessments', primaryAssId),
            (snap) => {
                if (!snap.exists()) {
                    setLinkedAssessmentDueDate(null);
                    return;
                }
                const data = snap.data();
                const rawDue = data.dueDate || data.closeDate || data.endDate || null;
                if (!rawDue) {
                    setLinkedAssessmentDueDate(null);
                    return;
                }
                const parsed = rawDue?.toDate
                    ? moment(rawDue.toDate()).format('YYYY-MM-DD')
                    : moment(rawDue).format('YYYY-MM-DD');
                setLinkedAssessmentDueDate(moment(parsed).isValid() ? parsed : null);
            },
            (err) => {
                console.warn('[CoursePlayerView] Assessment dueDate listener notice:', err.message);
            }
        );

        return () => unsub();
    }, [selectedUnit]);

    const resolvedTimeConfig: FlexibleTimeBoundConfig = useMemo(() => {
        return (
            liveRunTimeline?.timeBoundConfig ||
            (extCourse.timeBoundConfig as FlexibleTimeBoundConfig | undefined) ||
            extCourse.checkpointMetadata?.timeBoundConfig ||
            {}
        );
    }, [liveRunTimeline, extCourse]);

    const courseStartDate = useMemo(() => {
        return (
            resolvedTimeConfig.startDate ||
            liveRunTimeline?.startDate ||
            extCourse.startDate ||
            undefined
        ) as string | undefined;
    }, [resolvedTimeConfig.startDate, liveRunTimeline?.startDate, extCourse.startDate]);

    const courseEndDate = useMemo(() => {
        return (
            resolvedTimeConfig.endDate ||
            liveRunTimeline?.endDate ||
            extCourse.endDate ||
            undefined
        ) as string | undefined;
    }, [resolvedTimeConfig.endDate, liveRunTimeline?.endDate, extCourse.endDate]);

    const isCourseTimeBound = useMemo(() => {
        return resolvedTimeConfig.isTimeBound !== undefined
            ? Boolean(resolvedTimeConfig.isTimeBound)
            : Boolean(courseStartDate || courseEndDate);
    }, [resolvedTimeConfig.isTimeBound, courseStartDate, courseEndDate]);

    const enforceStrictDeadline = useMemo(() => {
        return isCourseTimeBound && (
            resolvedTimeConfig.enforceStrictDeadline ?? extCourse.enforceStrictDeadline ?? true
        );
    }, [isCourseTimeBound, resolvedTimeConfig.enforceStrictDeadline, extCourse.enforceStrictDeadline]);

    const generatedScheduleMap = useMemo(() => {
        const map = new Map<string, string>();
        const rawSchedule: RunScheduleEntry[] =
            liveRunTimeline?.generatedSchedule ||
            extCourse.generatedSchedule ||
            [];
        rawSchedule.forEach(entry => {
            if (entry?.unitId && entry?.dueDate) {
                map.set(entry.unitId, entry.dueDate);
            }
        });
        return map;
    }, [liveRunTimeline?.generatedSchedule, extCourse.generatedSchedule]);

    // Standalone Player Popout Function
    const openPopoutPlayer = () => {
        if (!currentActiveUnit.videoUrl) return;
        let targetUrl = currentActiveUnit.videoUrl;
        const ytId = extractYouTubeId(currentActiveUnit.videoUrl);
        if (ytId) targetUrl = `https://www.youtube.com/watch?v=${ytId}`;
        const width = 960;
        const height = 540;
        const left = (window.innerWidth - width) / 2;
        const top = (window.innerHeight - height) / 2;
        window.open(targetUrl, '_blank', `width=${width},height=${height},top=${top},left=${left},resizable=yes,scrollbars=yes,status=no`);
    };

    const handleLaunchSandbox = () => {
        if (isCurrentUnitDeadlineLocked) return;
        const checkConfig = (currentActiveUnit?.interactiveCheck as unknown as InteractiveCheckConfig) || {};
        const blockId = (checkConfig as any)?.blockId;
        const timeLimit = Number(checkConfig.timeLimitSeconds) || 0;
        const targetParam = blockId ? `blockId=${blockId}` : `unitId=${currentActiveUnit.id}`;
        const timerParam = timeLimit > 0 ? `&timer=${timeLimit}` : '';
        window.open(`/sandbox.html?${targetParam}${timerParam}`, '_blank', 'width=1024,height=768');
    };

    const enrichedCourseUnits = useMemo((): ExtendedLearnerUnitProgress[] => {
        const todayMoment = moment().startOf('day');
        const batchEndMoment = courseEndDate ? moment(courseEndDate).endOf('day') : null;
        const isBatchExpired = Boolean(
            isCourseTimeBound &&
            batchEndMoment &&
            batchEndMoment.isValid() &&
            todayMoment.isAfter(batchEndMoment, 'day')
        );

        return courseUnits.map(u => {
            const extUnit = u as ExtendedLearnerUnitProgress;
            const completedLocal = Boolean(u.isCompleted || (u.id === selectedUnit.id && isLessonCompleted));
            const unitDueDate = generatedScheduleMap.get(u.id) || extUnit.dueDate;
            const dueMoment = unitDueDate ? moment(unitDueDate).startOf('day') : null;

            const isPastUnitDue = Boolean(
                isCourseTimeBound &&
                !completedLocal &&
                dueMoment &&
                dueMoment.isValid() &&
                todayMoment.isAfter(dueMoment, 'day')
            );

            const isOverdue = isPastUnitDue || (isBatchExpired && !completedLocal);
            const isDeadlineLocked = enforceStrictDeadline && isOverdue;

            const deadlineLockReason = isDeadlineLocked
                ? unitDueDate && isPastUnitDue
                    ? `Due date (${moment(unitDueDate).format('DD MMM YYYY')}) has passed. Read-only mode: watching is allowed, but submissions & quizzes are locked.`
                    : `Batch end date (${moment(courseEndDate).format('DD MMM YYYY')}) has passed. Read-only mode: watching is allowed, but submissions & quizzes are locked.`
                : undefined;

            return {
                ...extUnit,
                isCompleted: completedLocal,
                progressPercent: completedLocal ? 100 : extUnit.progressPercent,
                watchPercentage: completedLocal ? 100 : extUnit.watchPercentage,
                dueDate: unitDueDate,
                isOverdue,
                isDeadlineLocked,
                isReadOnlyReview: isDeadlineLocked,
                deadlineLockReason
            };
        });
    }, [
        courseUnits,
        selectedUnit.id,
        isLessonCompleted,
        generatedScheduleMap,
        isCourseTimeBound,
        courseEndDate,
        enforceStrictDeadline
    ]);

    const currentActiveUnit = useMemo((): ExtendedLearnerUnitProgress => {
        return enrichedCourseUnits.find(u => u.id === selectedUnit.id) || (selectedUnit as ExtendedLearnerUnitProgress);
    }, [enrichedCourseUnits, selectedUnit]);

    const isAssessmentDatePassed = useMemo(() => {
        if (!linkedAssessmentDueDate) return false;
        const assDueM = moment(linkedAssessmentDueDate).startOf('day');
        return assDueM.isValid() && moment().startOf('day').isAfter(assDueM, 'day');
    }, [linkedAssessmentDueDate]);

    const isCurrentUnitDeadlineLocked = useMemo(() => {
        if (currentActiveUnit.isCompleted) return false;
        if (currentActiveUnit.isDeadlineLocked) return true;
        if (isAssessmentDatePassed && (enforceStrictDeadline || isCourseTimeBound)) return true;
        if (typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('readOnlyReview') === 'true') {
            return true;
        }
        return false;
    }, [currentActiveUnit, isAssessmentDatePassed, enforceStrictDeadline, isCourseTimeBound]);

    const currentUnitIndex = useMemo(() => {
        return enrichedCourseUnits.findIndex(u => u.id === currentActiveUnit.id);
    }, [enrichedCourseUnits, currentActiveUnit.id]);

    const nextUnitPreview = useMemo(() => {
        return currentUnitIndex >= 0 ? enrichedCourseUnits[currentUnitIndex + 1] : null;
    }, [currentUnitIndex, enrichedCourseUnits]);

    const hasInteractiveCheck = useMemo(() => {
        return Boolean(
            currentActiveUnit?.interactiveCheck?.checkType &&
            (currentActiveUnit.interactiveCheck.checkType as string) !== 'none'
        );
    }, [currentActiveUnit]);

    const activeMcqQuestions = useMemo<MCQQuestion[]>(() => {
        if (!hasInteractiveCheck || currentActiveUnit.interactiveCheck?.checkType !== 'mcq') return [];
        const check = currentActiveUnit.interactiveCheck as unknown as InteractiveCheckConfig;

        if (check.mcqQuestions && Array.isArray(check.mcqQuestions) && check.mcqQuestions.length > 0) {
            return check.mcqQuestions;
        }
        if (check.mcqQuestion) {
            return [{
                id: 'legacy_q1',
                question: check.mcqQuestion,
                options: check.mcqOptions || []
            }];
        }
        return [];
    }, [hasInteractiveCheck, currentActiveUnit.interactiveCheck]);

    const { formativeId, summativeId, otherId } = useMemo(() => {
        return getUnitAssessmentGates(currentActiveUnit);
    }, [currentActiveUnit]);

    const hasFormativeGate = Boolean(formativeId);
    const hasSummativeGate = Boolean(summativeId);
    const hasOtherGate = Boolean(otherId);
    const hasLinkedAssessment = hasFormativeGate || hasSummativeGate || hasOtherGate;
    const linkedAssessmentId = summativeId || formativeId || otherId || null;

    // Format submitted MCQ responses into structured readable JSX
    const renderSubmittedContent = (att: QuizAttemptDoc) => {
        const rawText = att.submittedCodeOrAnswer || att.submittedAnswer || '';
        if (!rawText) return <span style={{ color: '#64748b', fontStyle: 'italic' }}>No submission content recorded</span>;

        if (att.checkType === 'mcq' || rawText.includes('Responses: {')) {
            try {
                const jsonStart = rawText.indexOf('{');
                const jsonEnd = rawText.lastIndexOf('}');
                if (jsonStart !== -1 && jsonEnd !== -1) {
                    const jsonStr = rawText.substring(jsonStart, jsonEnd + 1);
                    const parsedAnswers = JSON.parse(jsonStr) as Record<string, string>;
                    const questions = activeMcqQuestions;

                    if (questions.length > 0) {
                        return (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', fontFamily: 'sans-serif' }}>
                                {questions.map((q, idx) => {
                                    const selOptId = parsedAnswers[q.id || idx];
                                    const selOpt = q.options.find(o => o.id === selOptId);
                                    const isCorrect = selOpt?.isCorrect;

                                    return (
                                        <div key={q.id || idx} style={{ background: '#0f172a', border: '1px solid #1e293b', padding: '8px 10px' }}>
                                            <div style={{ color: '#f8fafc', fontWeight: 700, fontSize: '0.75rem', marginBottom: '4px' }}>
                                                {idx + 1}. {q.question}
                                            </div>
                                            <div style={{
                                                fontSize: '0.72rem',
                                                color: selOpt ? (isCorrect ? '#4ade80' : '#fca5a5') : '#94a3b8',
                                                fontWeight: 600,
                                                display: 'flex',
                                                alignItems: 'center',
                                                gap: '4px'
                                            }}>
                                                Selected: {selOpt ? `"${selOpt.text}"` : 'No Answer Selected'}
                                                {selOpt && (isCorrect ? ' ✓ (Correct)' : ' ✗ (Incorrect)')}
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        );
                    }
                }
            } catch (e) {
                // Fall back to text if JSON parsing fails
            }
        }

        return (
            <pre style={{ margin: 0, fontSize: '0.72rem', color: '#38bdf8', fontFamily: 'monospace', whiteSpace: 'pre-wrap' }}>
                {rawText}
            </pre>
        );
    };

    // Automatically fetch display names for gradedBy UIDs
    useEffect(() => {
        const uidsToFetch = Array.from(
            new Set(
                attemptHistory
                    .map(a => a.gradedBy)
                    .filter((uid): uid is string => typeof uid === 'string' && uid.trim().length > 0 && !graderNames[uid])
            )
        );

        if (uidsToFetch.length === 0) return;

        const fetchGraderNames = async () => {
            const newNames: Record<string, string> = {};
            await Promise.all(
                uidsToFetch.map(async (uid) => {
                    try {
                        const userSnap = await getDoc(doc(db, 'users', uid));
                        if (userSnap.exists()) {
                            const data = userSnap.data();
                            newNames[uid] = data.displayName || data.fullName || data.name || data.email || uid;
                        } else {
                            newNames[uid] = uid;
                        }
                    } catch (e) {
                        console.warn(`[CoursePlayerView] Failed to fetch user name for UID ${uid}:`, e);
                        newNames[uid] = uid;
                    }
                })
            );
            setGraderNames(prev => ({ ...prev, ...newNames }));
        };

        fetchGraderNames();
    }, [attemptHistory]);

    const isQuizPendingReview = useMemo(() => {
        if (attemptHistory.length === 0) return false;
        const latestAttempt = attemptHistory[attemptHistory.length - 1];
        if (!latestAttempt) return false;

        const isOral = currentActiveUnit.interactiveCheck?.checkType === 'oral_defense';
        if (isOral && !latestAttempt.gradedBy && !(latestAttempt as any).isGraded) {
            return true;
        }
        return false;
    }, [attemptHistory, currentActiveUnit.interactiveCheck?.checkType]);

    const isQuizPassed = useMemo(() => {
        if (attemptHistory.length === 0) return false;
        const latestAttempt = attemptHistory[attemptHistory.length - 1];
        if (!latestAttempt || latestAttempt.passed !== true) return false;

        if (currentActiveUnit.interactiveCheck?.checkType === 'oral_defense') {
            const text = (latestAttempt.submittedCodeOrAnswer || latestAttempt.submittedAnswer || '').trim();
            if (text.length < 5 || text === 'Submitted Answer' || text === 'Submitted Answer (Bypass)') {
                return false;
            }
            if (!latestAttempt.gradedBy && !(latestAttempt as any).isGraded) {
                return false;
            }
        }
        return true;
    }, [attemptHistory, currentActiveUnit.interactiveCheck?.checkType]);

    const hasFailedAttempts = useMemo(() => {
        return attemptHistory.length > 0 && !isQuizPassed;
    }, [attemptHistory, isQuizPassed]);

    const isLatestAudioEmpty = useMemo(() => {
        if (currentActiveUnit.interactiveCheck?.checkType !== 'oral_defense') return false;
        if (attemptHistory.length === 0) return false;
        const latestAtt = attemptHistory[attemptHistory.length - 1];
        if (!latestAtt.passed) return false;
        const text = (latestAtt.submittedCodeOrAnswer || '').trim();
        return text.length < 5 || text === 'Submitted Answer' || text === 'Submitted Answer (Bypass)';
    }, [attemptHistory, currentActiveUnit.interactiveCheck?.checkType]);

    const isFormativePassed = useMemo(() => {
        if (!hasFormativeGate) return true;
        if (!formativeSubmission) return false;
        const status = String(formativeSubmission.status || '').toLowerCase();
        const comp = String(formativeSubmission.competency || '').toUpperCase();
        const score = formativeSubmission.totalMarks > 0 ? ((formativeSubmission.marks || 0) / formativeSubmission.totalMarks) * 100 : 0;
        return ['C', 'HC', '3', '4'].includes(comp) || score >= 80 || status === 'graded';
    }, [hasFormativeGate, formativeSubmission]);

    const isSummativeSubmitted = useMemo(() => {
        if (!hasSummativeGate) return false;
        if (!summativeSubmission) return false;
        const status = String(summativeSubmission.status || '').toLowerCase();
        return ['submitted', 'facilitator_reviewed', 'graded', 'moderated', 'appealed'].includes(status);
    }, [hasSummativeGate, summativeSubmission]);

    const isSummativeCompetent = useMemo(() => {
        if (!hasSummativeGate) return true;
        if (!summativeSubmission) return false;
        const comp = String(summativeSubmission.competency || '').toUpperCase();
        return ['C', 'HC', '3', '4'].includes(comp);
    }, [hasSummativeGate, summativeSubmission]);

    const isSummativeLockedByFormative = useMemo(() => {
        const reqFormative = currentActiveUnit.assessmentGates?.formative?.requirePassToUnlockSummative !== false;
        return hasFormativeGate && reqFormative && !isFormativePassed;
    }, [currentActiveUnit, hasFormativeGate, isFormativePassed]);

    const isVideo = useMemo(() => currentActiveUnit.unitType === 'video', [currentActiveUnit.unitType]);
    const reqProgress = useMemo(() => currentActiveUnit.requiredWatchPercentage || 90, [currentActiveUnit.requiredWatchPercentage]);

    const isWatchRequirementMet = useMemo(() => {
        return isLessonCompleted || (!isVideo) || (currentWatchPct >= reqProgress);
    }, [isLessonCompleted, isVideo, currentWatchPct, reqProgress]);

    const formattedVideoUrl = useMemo(() => {
        if (!currentActiveUnit?.videoUrl) return '';
        const cleanUrl = currentActiveUnit.videoUrl.trim();
        const ytId = extractYouTubeId(cleanUrl);
        if (ytId) {
            return `https://www.youtube-nocookie.com/watch?v=${ytId}`;
        }
        return cleanUrl;
    }, [currentActiveUnit?.videoUrl]);

    const unlockedUnitIds = useMemo(() => {
        const unlocked = new Set<string>();
        let activeLockEnforced = false;
        const sorted = [...enrichedCourseUnits].sort((a, b) => (a.orderIndex || 0) - (b.orderIndex || 0));

        for (const u of sorted) {
            if (!activeLockEnforced) {
                unlocked.add(u.id);
            }
            const unitAssessment = getUnitLinkedAssessmentId(u);
            const requiresNextLock = u.isRequiredForNextUnit === true || Boolean(unitAssessment && u.unlinkedPolicy === 'hard_gate');
            const isUnitCompletedLocal = u.isCompleted || (u.id === currentActiveUnit.id && (isLessonCompleted || currentActiveUnit.isCompleted));

            if (!isUnitCompletedLocal && !u.isDeadlineLocked && requiresNextLock) {
                activeLockEnforced = true;
            }
        }
        return unlocked;
    }, [enrichedCourseUnits, currentActiveUnit.id, isLessonCompleted, currentActiveUnit.isCompleted]);

    const completedCountForLabel = useMemo(() => {
        return enrichedCourseUnits.filter(u => u.isCompleted || (u.id === currentActiveUnit.id && isLessonCompleted)).length;
    }, [enrichedCourseUnits, currentActiveUnit.id, isLessonCompleted]);

    const dynamicCompletedCount = useMemo(() => {
        return enrichedCourseUnits.reduce((sum, u) => {
            const isDone = u.isCompleted || (u.id === currentActiveUnit.id && isLessonCompleted);
            if (isDone) return sum + 1;
            const pct = Math.max(0, u.progressPercent ?? u.watchPercentage ?? 0);
            return sum + (pct / 100);
        }, 0);
    }, [enrichedCourseUnits, currentActiveUnit.id, isLessonCompleted]);

    const isCourseComplete = useMemo(() => {
        const total = selectedCourse.totalUnitsCount || enrichedCourseUnits.length;
        const fullCompletedCount = enrichedCourseUnits.filter(u => u.isCompleted || (u.id === currentActiveUnit.id && isLessonCompleted)).length;
        return total > 0 && fullCompletedCount >= total;
    }, [enrichedCourseUnits, selectedCourse.totalUnitsCount, currentActiveUnit.id, isLessonCompleted]);

    const facilitators = useMemo(() => {
        if (selectedCourse.instructors && selectedCourse.instructors.length > 0) return selectedCourse.instructors;
        if (extCourse.checkpointMetadata?.instructors && extCourse.checkpointMetadata.instructors.length > 0) return extCourse.checkpointMetadata.instructors;
        return [];
    }, [selectedCourse, extCourse]);

    const allAttachments = useMemo(() => {
        const parseAtts = (raw: unknown): AttachmentItem[] => {
            if (!raw) return [];
            if (Array.isArray(raw)) return raw as AttachmentItem[];
            if (typeof raw === 'string') {
                try {
                    const parsed = JSON.parse(raw);
                    return Array.isArray(parsed) ? parsed : [];
                } catch (e) {
                    return [];
                }
            }
            return [];
        };
        const lessonAtts = parseAtts(currentActiveUnit.attachments || currentActiveUnit.lessonAttachments || currentActiveUnit.files);
        const courseAtts = parseAtts(extCourse.attachments || extCourse.checkpointMetadata?.attachments || extCourse.checkpointMetadata?.courseAttachments);
        const combined = [...lessonAtts, ...courseAtts];
        const uniqueMap = new Map<string, AttachmentItem>();

        combined.forEach((att, index) => {
            if (att && (att.url || att.name)) {
                const attContainer = att.containerId || att.timelineId || att.cohortRunId;
                if (attContainer && attContainer !== targetInstanceId && attContainer !== selectedCourse.id) return;
                const key = att.id || att.url || att.name || `att_${index}`;
                uniqueMap.set(key, att);
            }
        });
        return Array.from(uniqueMap.values());
    }, [currentActiveUnit, selectedCourse, targetInstanceId, extCourse]);

    const nestedSyllabus = useMemo(() => {
        const isSecam = selectedCourse.framework === 'secam';
        const sortedUnits = [...enrichedCourseUnits].sort((a, b) => (a.orderIndex || 0) - (b.orderIndex || 0));
        const mainGroupMap = new Map<string, Map<string, ExtendedLearnerUnitProgress[]>>();
        const secamMeta = extCourse.secamStructure || extCourse.checkpointMetadata?.secamStructure || [];
        const qctoModules = extCourse.checkpointMetadata?.qctoModuleCheckpoints || {};
        const qctoTopics = extCourse.checkpointMetadata?.qctoTopicCheckpoints || {};

        if (isSecam && Array.isArray(secamMeta) && secamMeta.length > 0) {
            secamMeta.forEach((sprint) => {
                if (sprint.title) {
                    const subMap = new Map<string, ExtendedLearnerUnitProgress[]>();
                    if (Array.isArray(sprint.days)) {
                        sprint.days.forEach((day) => {
                            if (day.title) subMap.set(day.title, []);
                        });
                    }
                    mainGroupMap.set(sprint.title, subMap);
                }
            });
        }

        sortedUnits.forEach((unit) => {
            let mainKey = '';
            let subKey = '';

            if (isSecam) {
                mainKey = unit.sprintTitle || 'Sprint 1: Core Fundamentals';
                subKey = unit.dayOrLessonTitle || 'Day 1: Core Lessons';
            } else {
                const modType = unit.moduleType ? unit.moduleType.toUpperCase() : 'KNOWLEDGE';
                mainKey = unit.moduleCode ? `${unit.moduleCode} • ${modType}` : 'General Module';
                subKey = unit.topicId || 'General Topics';
            }

            if (!mainGroupMap.has(mainKey)) mainGroupMap.set(mainKey, new Map());
            const subMap = mainGroupMap.get(mainKey)!;
            if (!subMap.has(subKey)) subMap.set(subKey, []);
            subMap.get(subKey)!.push(unit);
        });

        return Array.from(mainGroupMap.entries())
            .map(([mainTitle, subMap]) => {
                const subGroups = Array.from(subMap.entries())
                    .map(([subTitle, units]) => {
                        const sorted = units.sort((a, b) => (a.orderIndex || 0) - (b.orderIndex || 0));
                        const isDayComplete = sorted.length > 0 && sorted.every(u => u.isCompleted);

                        let dayCheckpoint: Record<string, unknown> | null = null;
                        if (checkpointScope === 'per_day') {
                            if (isSecam) {
                                const sprintMeta = secamMeta.find((s) => s.title === mainTitle);
                                dayCheckpoint = (sprintMeta?.days?.find((d) => d.title === subTitle)?.dayCheckpoint as Record<string, unknown>) || null;
                            } else {
                                const modCode = sorted[0]?.moduleCode;
                                if (modCode) dayCheckpoint = qctoTopics[`${modCode}_${subTitle}`] || null;
                            }
                            if ((dayCheckpoint as { checkType?: string })?.checkType === 'none') dayCheckpoint = null;
                        }

                        return { title: subTitle, units: sorted, isDayComplete, dayCheckpoint };
                    })
                    .filter(sg => sg.units.length > 0);

                const allGroupUnits = subGroups.flatMap(sg => sg.units);
                const completedCount = allGroupUnits.filter(u => u.isCompleted).length;
                const isSprintComplete = allGroupUnits.length > 0 && completedCount === allGroupUnits.length;

                let sprintCheckpoint: Record<string, unknown> | null = null;
                if (checkpointScope === 'per_sprint') {
                    if (isSecam) {
                        const sprintMeta = secamMeta.find((s) => s.title === mainTitle);
                        sprintCheckpoint = (sprintMeta?.sprintCheckpoint as Record<string, unknown>) || null;
                    } else {
                        const modCode = allGroupUnits[0]?.moduleCode;
                        if (modCode) sprintCheckpoint = qctoModules[modCode] || null;
                    }
                    if ((sprintCheckpoint as { checkType?: string })?.checkType === 'none') sprintCheckpoint = null;
                }

                return { title: mainTitle, subGroups, totalUnits: allGroupUnits.length, completedUnits: completedCount, isComplete: isSprintComplete, sprintCheckpoint };
            })
            .filter(mg => mg.subGroups.length > 0);
    }, [enrichedCourseUnits, selectedCourse, extCourse, checkpointScope]);

    const getGateAccent = (checkType?: string) => {
        switch (checkType) {
            case 'spot_the_bug': return { color: '#d97706', bg: '#78350f', border: '#d97706', icon: Bug, label: 'Code Repair Check' };
            case 'oral_defense': return { color: '#7c3aed', bg: '#3b0764', border: '#7c3aed', icon: Bot, label: 'AI Audio Check' };
            case 'socratic_dialogue': return { color: '#6d28d9', bg: '#2e1065', border: '#6d28d9', icon: Bot, label: 'AI Dialogue Check' };
            case 'mcq': return { color: '#15803d', bg: '#064e3b', border: '#15803d', icon: HelpCircle, label: 'Interactive Quiz' };
            default: return { color: '#0284c7', bg: '#073f4e', border: '#0284c7', icon: Sparkles, label: 'Interactive Check' };
        }
    };

    const gateAccent = getGateAccent(currentActiveUnit.interactiveCheck?.checkType as string | undefined);
    const GateIcon = gateAccent.icon;
    const isTimerUrgent = timerRemaining !== null && timerRemaining <= 30;

    const LESSON_TABS: { key: typeof activeLessonTab; label: string; icon: typeof FileText }[] = [
        { key: 'notes', label: 'Notes', icon: FileText },
        { key: 'comments', label: `Comments (${comments.length})`, icon: MessageSquare },
        { key: 'qa', label: `Questions (${questions.length})`, icon: HelpCircle },
        { key: 'attachments', label: `Attachments (${allAttachments.length})`, icon: Paperclip },
        { key: 'related', label: 'Related', icon: Sparkles }
    ];

    const isQuizActiveOrPaused = hasBegunAttempt && !isQuizPassed && timerRemaining !== null && timerRemaining > 0;
    const isKnowledgeCheckLocked = isCurrentUnitDeadlineLocked || (!isWatchRequirementMet && !isQuizPassed && !isQuizActiveOrPaused && !hasFailedAttempts);

    let stage2BtnText = "Launch Knowledge Check";
    if (isCurrentUnitDeadlineLocked) stage2BtnText = "Deadline Passed (Locked)";
    else if (isQuizPassed) stage2BtnText = "Check Cleared ✓";
    else if (isQuizPendingReview) stage2BtnText = "Pending Review ⏳";
    else if (isQuizActiveOrPaused) stage2BtnText = "Resume Check";
    else if (hasFailedAttempts) stage2BtnText = "Retry Knowledge Check";

    // Dynamic LearningFlow Stages (Watch -> Knowledge Check -> Assessment)
    const learningFlowStages = useMemo<Stage[]>(() => {
        const meta = getAssessmentMeta(selectedCourse, currentActiveUnit);
        const isHardGate = currentActiveUnit.unlinkedPolicy === 'hard_gate';

        const lessonDueStr = currentActiveUnit.dueDate || courseEndDate || undefined;
        const lessonDueFormatted = lessonDueStr ? moment(lessonDueStr).format('DD MMM YYYY') : undefined;
        const lessonDuePassed = Boolean(
            lessonDueStr &&
            moment(lessonDueStr).isValid() &&
            moment().startOf('day').isAfter(moment(lessonDueStr).startOf('day'), 'day')
        );

        const assDueStr = linkedAssessmentDueDate || lessonDueStr;
        const assDueFormatted = assDueStr ? moment(assDueStr).format('DD MMM YYYY') : undefined;
        const assDuePassed = Boolean(
            assDueStr &&
            moment(assDueStr).isValid() &&
            moment().startOf('day').isAfter(moment(assDueStr).startOf('day'), 'day')
        );

        const list: Stage[] = [
            {
                key: 'watch',
                label: 'Watch',
                hint: isCurrentUnitDeadlineLocked ? 'Read-only review mode' : (isVideo ? 'Video & lesson content' : 'Reading Guide'),
                icon: 'play',
                from: '#0284c7',
                to: '#0369a1',
                title: isCurrentUnitDeadlineLocked ? 'Study material (Read-Only)' : 'Learn the lesson material',
                body: isCurrentUnitDeadlineLocked
                    ? 'The due date has passed. You can still watch and study this content, though submissions are locked.'
                    : lessonDueFormatted
                        ? `Complete watching and studying this lesson on or before ${lessonDueFormatted}.`
                        : 'Study the content at your own pace. Rewind, pause, or revisit anytime.',
                cta: isPlaying ? 'Pause lesson' : 'Resume lesson',
                isLocked: false,
                dueDateLabel: lessonDueFormatted
                    ? (isWatchRequirementMet ? `Done • Due ${lessonDueFormatted}` : lessonDuePassed ? `Watch Only • Due ${lessonDueFormatted}` : `Watch by ${lessonDueFormatted}`)
                    : 'Self-Paced • Flexible',
                isOverdue: lessonDuePassed && !isWatchRequirementMet
            }
        ];

        if (hasInteractiveCheck) {
            const isQuizLocked = isCurrentUnitDeadlineLocked || (!isWatchRequirementMet && !isQuizPassed && !hasFailedAttempts);
            list.push({
                key: 'quiz',
                label: 'Knowledge check',
                hint: isCurrentUnitDeadlineLocked ? 'Locked (Deadline passed)' : (gateAccent.label || 'Interactive check'),
                icon: 'quiz',
                from: '#4f46e5',
                to: '#4338ca',
                title: isCurrentUnitDeadlineLocked ? 'Knowledge Check Locked' : (hasFailedAttempts ? 'Re-attempt Knowledge Check' : 'In-lesson verification'),
                body: isCurrentUnitDeadlineLocked
                    ? (currentActiveUnit.deadlineLockReason || 'Submissions are closed because the strict deadline for this lesson/assessment has passed.')
                    : lessonDueFormatted
                        ? `Complete and pass this knowledge check by ${lessonDueFormatted}.`
                        : (hasFailedAttempts ? 'Review feedback on previous attempt and submit a revised response.' : 'Complete the interactive check to confirm your understanding.'),
                cta: stage2BtnText,
                isLocked: isQuizLocked,
                dueDateLabel: lessonDueFormatted
                    ? (isQuizPassed ? `Cleared • Due ${lessonDueFormatted}` : (lessonDuePassed || isCurrentUnitDeadlineLocked) ? `Locked • Passed ${lessonDueFormatted}` : `Complete by ${lessonDueFormatted}`)
                    : (isCurrentUnitDeadlineLocked ? 'Deadline Passed' : isQuizPassed ? 'Cleared' : 'Self-Paced • No Deadline'),
                isOverdue: (lessonDuePassed || isCurrentUnitDeadlineLocked) && !isQuizPassed
            });
        }

        if (hasLinkedAssessment) {
            const isExamLocked = (isCurrentUnitDeadlineLocked && !isSummativeSubmitted && !formalAssessmentPassed) ||
                ((!isWatchRequirementMet || (isHardGate && hasInteractiveCheck && !isQuizPassed)) && !formalAssessmentPassed);
            list.push({
                key: 'exam',
                label: 'Assessment',
                hint: isCurrentUnitDeadlineLocked && !isSummativeSubmitted ? 'Locked (Deadline passed)' : meta.shortTitle,
                icon: 'exam',
                from: '#7c3aed',
                to: '#6d28d9',
                title: 'Formal examination module',
                body: isCurrentUnitDeadlineLocked && !isSummativeSubmitted
                    ? 'New assessment submissions are locked because the due date has passed.'
                    : assDueFormatted
                        ? `Submit your formal assessment on or before ${assDueFormatted}.`
                        : (isSummativeSubmitted ? 'View your submission record and accreditation audit logs.' : 'Prepare and launch the formal examination workspace.'),
                cta: isSummativeSubmitted ? 'View Submission' : (isCurrentUnitDeadlineLocked ? 'Deadline Passed' : 'Open Assessment Hub'),
                isLocked: isExamLocked,
                dueDateLabel: assDueFormatted
                    ? (formalAssessmentPassed ? `Passed • Due ${assDueFormatted}` : (assDuePassed || isCurrentUnitDeadlineLocked) ? `Closed • Due ${assDueFormatted}` : `Submit by ${assDueFormatted}`)
                    : (isCurrentUnitDeadlineLocked ? 'Deadline Passed' : formalAssessmentPassed ? 'Passed' : 'Self-Paced • No Deadline'),
                isOverdue: (assDuePassed || isCurrentUnitDeadlineLocked) && !formalAssessmentPassed
            });
        }

        return list;
    }, [
        selectedCourse,
        currentActiveUnit,
        courseEndDate,
        linkedAssessmentDueDate,
        isCurrentUnitDeadlineLocked,
        isVideo,
        isPlaying,
        isWatchRequirementMet,
        hasInteractiveCheck,
        gateAccent.label,
        hasFailedAttempts,
        isQuizPassed,
        stage2BtnText,
        hasLinkedAssessment,
        isSummativeSubmitted,
        formalAssessmentPassed
    ]);

    const learningFlowStatuses = useMemo<Record<string, StageStatus>>(() => ({
        watch: isWatchRequirementMet ? 'done' : 'todo',
        quiz: isQuizPassed ? 'done' : (isQuizPendingReview ? 'pending' : (hasFailedAttempts ? 'failed' : 'todo')),
        exam: formalAssessmentPassed ? 'done' : (isSummativeSubmitted ? 'pending' : 'todo')
    }), [isWatchRequirementMet, isQuizPassed, isQuizPendingReview, hasFailedAttempts, formalAssessmentPassed, isSummativeSubmitted]);

    const learningFlowSelectedIndex = useMemo(() => {
        if (isQuizMode) return learningFlowStages.findIndex(s => s.key === 'quiz');
        if (isExamMode) return learningFlowStages.findIndex(s => s.key === 'exam');
        return 0;
    }, [isQuizMode, isExamMode, learningFlowStages]);

    const handleLearningFlowSelect = (_index: number, stage: Stage) => {
        if (stage.isLocked) return;

        if (stage.key === 'watch') setViewMode('lesson');
        else if (stage.key === 'quiz') setViewMode('quiz');
        else if (stage.key === 'exam') setViewMode('exam');
    };

    const handleLearningFlowAction = (stage: Stage) => {
        if (stage.isLocked) return;

        if (stage.key === 'watch') {
            setViewMode('lesson');
            if (playerRef.current) seekPlayer(maxWatchedSecondsRef.current || 0);
        } else if (stage.key === 'quiz') {
            setViewMode('quiz');
        } else if (stage.key === 'exam') {
            setViewMode('exam');
        }
    };

    const handleStartOralDefense = async () => {
        if (isCurrentUnitDeadlineLocked) {
            setStatusModal({
                type: 'warning',
                title: 'Deadline Passed',
                message: currentActiveUnit.deadlineLockReason || 'Submissions are locked because the due date for this lesson has passed.'
            });
            return;
        }
        if (isQuizPassed || isQuizPendingReview) return;
        try {
            const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
            const mediaRecorder = new MediaRecorder(stream);
            mediaRecorderRef.current = mediaRecorder;
            audioChunksRef.current = [];

            localStorage.removeItem(`mlab_transcript_${currentActiveUnit.id}`);
            setLiveTranscript('');
            transcriptRef.current = '';
            accumulatedTranscriptRef.current = '';
            ignoreResultRef.current = false;
            setAudioReviewUrl(null);
            setIsReviewingAudio(false);
            setIsRecordingPaused(false);
            autoSubmitRef.current = false;
            manualSubmitFromReviewRef.current = false;

            const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
            if (SpeechRecognition) {
                try {
                    const recognition = new SpeechRecognition();
                    recognition.continuous = true;
                    recognition.interimResults = true;
                    recognition.lang = 'en-US';

                    let hasStarted = false;
                    const silentFailTimeout = setTimeout(() => {
                        if (!hasStarted) {
                            const fallbackMsg = "[Live transcription unavailable in this browser. Your audio is still being recorded securely.]";
                            if (!transcriptRef.current) {
                                transcriptRef.current = fallbackMsg;
                                setLiveTranscript(fallbackMsg);
                            }
                        }
                    }, 4000);

                    recognition.onstart = () => {
                        hasStarted = true;
                        clearTimeout(silentFailTimeout);
                    };

                    recognition.onresult = (event: any) => {
                        if (ignoreResultRef.current) return;

                        let interimTranscript = '';
                        for (let i = event.resultIndex; i < event.results.length; ++i) {
                            if (event.results[i].isFinal) {
                                accumulatedTranscriptRef.current = (accumulatedTranscriptRef.current + " " + event.results[i][0].transcript).trim();
                            } else {
                                interimTranscript += event.results[i][0].transcript;
                            }
                        }

                        const fullText = (accumulatedTranscriptRef.current + " " + interimTranscript).replace(/\s+/g, ' ').trim();
                        transcriptRef.current = fullText;
                        setLiveTranscript(fullText);
                        localStorage.setItem(`mlab_transcript_${currentActiveUnit.id}`, fullText);
                    };

                    recognition.onerror = (event: any) => {
                        hasStarted = true;
                        clearTimeout(silentFailTimeout);
                        if (event.error === 'network' || event.error === 'not-allowed') {
                            const fallbackMsg = `[Live transcription unavailable (${event.error}). Your audio is still being recorded securely.]`;
                            if (!transcriptRef.current) {
                                transcriptRef.current = fallbackMsg;
                                setLiveTranscript(fallbackMsg);
                            }
                        }
                    };

                    recognitionRef.current = recognition;
                    recognition.start();
                } catch (e) {
                    console.error("🎙️ [Speech API] Failed to initialize:", e);
                }
            } else {
                const fallbackMsg = "Browser does not natively support live transcription. Your audio is still being recorded.";
                transcriptRef.current = fallbackMsg;
                setLiveTranscript(fallbackMsg);
            }

            mediaRecorder.ondataavailable = (event) => {
                if (event.data && event.data.size > 0) {
                    audioChunksRef.current.push(event.data);
                }
            };

            mediaRecorder.onstop = async () => {
                stream.getTracks().forEach(track => track.stop());

                if (timerDiscardRef.current) return;

                let mimeType = mediaRecorder.mimeType;
                if (!mimeType) {
                    mimeType = (window as any).MediaRecorder?.isTypeSupported?.('audio/mp4') ? 'audio/mp4' : 'audio/webm';
                }
                const audioBlob = new Blob(audioChunksRef.current, { type: mimeType });
                audioBlobRef.current = audioBlob;

                if (manualSubmitFromReviewRef.current) {
                    manualSubmitFromReviewRef.current = false;
                    await processAndSubmitAudio(audioBlob);
                } else {
                    const url = URL.createObjectURL(audioBlob);
                    setAudioReviewUrl(url);
                    setIsReviewingAudio(true);
                }
            };

            setHasBegunAttempt(true);
            const checkConfig = currentActiveUnit.interactiveCheck as unknown as InteractiveCheckConfig;
            const limitSecs = Number(checkConfig?.timeLimitSeconds) || 0;
            setTimerRemaining(limitSecs > 0 ? limitSecs : null);

            mediaRecorder.start(500);
            setIsRecording(true);
            timerDiscardRef.current = false;
        } catch (err) {
            console.error("Microphone access denied or error:", err);
            setStatusModal({
                type: 'error',
                title: 'Microphone Access Required',
                message: 'Please allow microphone permissions in your browser to complete this audio assessment.'
            });
        }
    };

    const processAndSubmitAudio = async (blob: Blob) => {
        setIsProcessingAudio(true);
        let uploadedAudioUrl = '';
        const currentUser = auth.currentUser;

        try {
            if (blob && currentUser && storage) {
                const mime = blob.type || 'audio/webm';
                const ext = mime.includes('mp4') ? 'mp4' : 'webm';
                const storagePath = `oral_defenses/${currentUser.uid}/${currentActiveUnit.id}_${Date.now()}.${ext}`;

                const fileRef = ref(storage, storagePath);
                await uploadBytes(fileRef, blob);
                uploadedAudioUrl = await getDownloadURL(fileRef);
            }
        } catch (uploadErr) {
            console.error('❌ [Storage] Failed to upload audio recording:', uploadErr);
        } finally {
            setIsProcessingAudio(false);
            await handleCompleteVerificationCheck(
                transcriptRef.current || "[No speech detected in audio file. Please re-record.]",
                uploadedAudioUrl
            );
        }
    };

    const handlePauseAndReview = () => {
        if (mediaRecorderRef.current && isRecording && mediaRecorderRef.current.state === 'recording') {
            ignoreResultRef.current = true;
            mediaRecorderRef.current.requestData();
            mediaRecorderRef.current.pause();
            if (recognitionRef.current) recognitionRef.current.stop();

            let currentText = transcriptRef.current.trim();
            if (currentText.length > 0 && !/[.!?]$/.test(currentText)) {
                currentText += ".";
            }

            accumulatedTranscriptRef.current = currentText;
            transcriptRef.current = currentText;
            setLiveTranscript(currentText);
            localStorage.setItem(`mlab_transcript_${currentActiveUnit.id}`, currentText);

            setIsRecordingPaused(true);

            setTimeout(() => {
                let mimeType = mediaRecorderRef.current?.mimeType;
                if (!mimeType) {
                    mimeType = (window as any).MediaRecorder?.isTypeSupported?.('audio/mp4') ? 'audio/mp4' : 'audio/webm';
                }
                const audioBlob = new Blob(audioChunksRef.current, { type: mimeType });
                const url = URL.createObjectURL(audioBlob);
                setAudioReviewUrl(url);
                setIsReviewingAudio(true);
            }, 150);
        }
    };

    const handleResumeRecording = () => {
        if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'paused') {
            ignoreResultRef.current = false;
            mediaRecorderRef.current.resume();

            accumulatedTranscriptRef.current = transcriptRef.current;

            try {
                if (recognitionRef.current) recognitionRef.current.start();
            } catch (e) { }

            setIsRecordingPaused(false);
            setIsReviewingAudio(false);
        }
    };

    const handleConfirmAudioSubmission = async () => {
        setIsReviewingAudio(false);
        setHasBegunAttempt(false);
        setTimerRemaining(null);

        manualSubmitFromReviewRef.current = true;
        if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
            mediaRecorderRef.current.stop();
        } else if (audioBlobRef.current) {
            await processAndSubmitAudio(audioBlobRef.current);
        } else {
            handleCompleteVerificationCheck(transcriptRef.current || "[No speech detected in audio file. Please re-record.]");
        }
    };

    const handleDiscardAndRerecord = () => {
        setIsReviewingAudio(false);
        setIsRecordingPaused(false);
        setAudioReviewUrl(null);

        setLiveTranscript('');
        transcriptRef.current = '';
        accumulatedTranscriptRef.current = '';
        localStorage.removeItem(`mlab_transcript_${currentActiveUnit.id}`);

        if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
            timerDiscardRef.current = true;
            mediaRecorderRef.current.stop();
            mediaRecorderRef.current.stream.getTracks().forEach(track => track.stop());
        }
        handleStartOralDefense();
    };

    const handleBeginGenericAttempt = () => {
        if (isCurrentUnitDeadlineLocked) {
            setStatusModal({
                type: 'warning',
                title: 'Deadline Passed',
                message: currentActiveUnit.deadlineLockReason || 'Submissions are locked because the due date for this lesson has passed.'
            });
            return;
        }
        if (isQuizPassed || isQuizPendingReview) return;
        setHasBegunAttempt(true);
        const checkConfig = currentActiveUnit.interactiveCheck as unknown as InteractiveCheckConfig;
        const limitSecs = Number(checkConfig?.timeLimitSeconds) || 0;
        setTimerRemaining(limitSecs > 0 ? limitSecs : null);
    };

    const handleClearAttemptsDebug = async () => {
        if (!DEV_VERBOSE_LOGGING) return;
        const currentUser = auth.currentUser;
        if (!currentUser || !currentActiveUnit?.id) return;

        debugWipedRef.current = true;
        setAttemptHistory([]);
        setIsLessonCompleted(false);
        setFormalAssessmentPassed(false);
        setCurrentWatchPct(0);
        setCurrentWatchedMins(0);
        setTimerRemaining(null);
        setHasBegunAttempt(false);
        maxWatchedSecondsRef.current = 0;

        if (playerRef.current) seekPlayer(0);

        if (mediaRecorderRef.current && isRecording) {
            timerDiscardRef.current = true;
            mediaRecorderRef.current.stop();
            mediaRecorderRef.current.stream.getTracks().forEach(track => track.stop());
            setIsRecording(false);
        }

        setStatusModal({ type: 'success', title: 'Local Progress Wiped', message: 'Local UI reset for testing.' });

        try {
            const attemptsQuery = query(
                collection(db, 'learner_quiz_attempts'),
                where('userId', '==', currentUser.uid),
                where('unitId', '==', currentActiveUnit.id)
            );
            const snap = await getDocs(attemptsQuery);
            const batch = writeBatch(db);
            snap.docs.forEach(docSnap => batch.delete(docSnap.ref));

            const validTargetKeys = targetKeys.filter(k => typeof k === 'string' && k.trim().length > 0);
            if (validTargetKeys.length > 0) {
                const progQuery = query(
                    collection(db, 'learner_content_progress'),
                    where('userId', '==', currentUser.uid),
                    where('unitId', '==', currentActiveUnit.id),
                    where('containerId', 'in', validTargetKeys)
                );
                const progSnap = await getDocs(progQuery);
                progSnap.docs.forEach(docSnap => {
                    batch.update(docSnap.ref, {
                        isCompleted: false,
                        watchPct: 0,
                        watchedMins: 0,
                        lastPlayedSeconds: 0
                    });
                });
            }

            await batch.commit();
        } catch (e) {
            console.warn("⚠️ DEBUG: Database wipe blocked by rules.", e);
        }
    };

    const getPlayerDuration = (): number => {
        const player = playerRef.current;
        if (!player) return duration || 0;
        try {
            if (typeof player.duration === 'number' && isFinite(player.duration) && player.duration > 0) return player.duration;
            if (typeof player.getDuration === 'function') {
                const d = player.getDuration();
                if (typeof d === 'number' && d > 0) return d;
            }
        } catch (e) { }
        return duration || 0;
    };

    const seekPlayer = (seconds: number) => {
        const player = playerRef.current;
        if (!player) return;
        try {
            if (typeof player.currentTime !== 'undefined') {
                player.currentTime = seconds;
                return;
            }
            if (typeof player.seekTo === 'function') {
                player.seekTo(seconds, 'seconds');
                return;
            }
        } catch (e) { }
    };

    const logQuizAttempt = async (
        checkType: string,
        passed: boolean,
        answerText: string,
        failureReason?: string,
        audioUrl?: string,
        score?: number
    ) => {
        if (isCurrentUnitDeadlineLocked) return;
        const currentUser = auth.currentUser;
        if (!currentUser || !currentActiveUnit?.id) return;
        const nextNum = attemptHistory.length + 1;
        const payload = {
            userId: currentUser.uid,
            unitId: currentActiveUnit.id,
            containerId: targetInstanceId || selectedCourse.id,
            contentVersion: activeContentVersion || 'v1',
            checkType: checkType,
            passed: passed,
            submittedCodeOrAnswer: answerText,
            audioUrl: audioUrl || null,
            recordingUrl: audioUrl || null,
            failureReason: failureReason || null,
            attemptNumber: nextNum,
        };

        try {
            await addDoc(collection(db, 'learner_quiz_attempts'), {
                ...payload,
                score: score !== undefined ? score : null,
                attemptedAt: serverTimestamp()
            });
        } catch (err) {
            console.error('❌ [logQuizAttempt] Failed to write attempt doc:', err);
        }
    };

    const syncProgressToFirebase = async (pct: number, playedSecondsInput?: number, forceMarkCompleted?: boolean) => {
        const currentUser = auth.currentUser;
        if (!currentUser || !currentActiveUnit?.id) return;

        const effectiveSeconds = Math.max(typeof playedSecondsInput === 'number' && !isNaN(playedSecondsInput) ? playedSecondsInput : 0, maxWatchedSecondsRef.current || 0);
        const safeSecs = Math.floor(effectiveSeconds);
        const safeMins = safeSecs > 0 ? Number((safeSecs / 60).toFixed(2)) : 0;
        const safePct = isNaN(pct) ? 0 : Math.min(100, Math.floor(pct));

        const hasQuiz = currentActiveUnit.interactiveCheck?.checkType && (currentActiveUnit.interactiveCheck.checkType as string) !== 'none';
        const hasPassedFormal = hasLinkedAssessment ? formalAssessmentPassed : true;
        const hasPassedQuiz = hasQuiz ? isQuizPassed : true;

        const isAlreadyCompleted = Boolean(currentActiveUnit.isCompleted) || isLessonCompleted;
        const markCompletedInDb = isCurrentUnitDeadlineLocked
            ? Boolean(currentActiveUnit.isCompleted)
            : forceMarkCompleted !== undefined
                ? forceMarkCompleted
                : (isAlreadyCompleted || ((safePct >= (currentActiveUnit.requiredWatchPercentage || 90)) && hasPassedQuiz && hasPassedFormal));

        const keysToWrite = Array.from(new Set([primaryProgressKey, targetInstanceId, selectedCourse.id])).filter(Boolean);

        try {
            const batch = writeBatch(db);
            keysToWrite.forEach(key => {
                const docId = `${currentUser.uid}_${key}_${currentActiveUnit.id}`;
                const docRef = doc(db, 'learner_content_progress', docId);
                batch.set(docRef, {
                    userId: currentUser.uid,
                    containerId: key,
                    unitId: currentActiveUnit.id,
                    contentVersion: activeContentVersion || 'v1',
                    watchPct: safePct,
                    watchedMins: safeMins,
                    lastPlayedSeconds: safeSecs,
                    isCompleted: markCompletedInDb,
                    updatedAt: serverTimestamp()
                }, { merge: true });
            });
            await batch.commit();
        } catch (error) {
            console.error("[WatchTracking] Save FAILED:", error);
        }
    };

    const handleCompleteVerificationCheck = async (
        bypassText = 'Submitted Answer (Bypass)',
        audioUrlInput?: string,
        explicitPassed?: boolean,
        explicitScore?: number
    ) => {
        if (isCurrentUnitDeadlineLocked) {
            setStatusModal({
                type: 'warning',
                title: 'Deadline Passed',
                message: currentActiveUnit.deadlineLockReason || 'Submissions are closed because the due date for this lesson has passed.'
            });
            return;
        }

        const checkType = currentActiveUnit.interactiveCheck?.checkType || 'socratic_dialogue';
        const isOral = checkType === 'oral_defense';

        const initialPassedState = explicitPassed !== undefined ? explicitPassed : !isOral;
        const initialFailureReason = isOral ? 'Awaiting Assessor Marking' : (!initialPassedState ? 'Did not meet minimum passing score.' : undefined);

        if (initialPassedState) setShowGateCelebration(true);

        await logQuizAttempt(checkType, initialPassedState, socraticInput || bypassText, initialFailureReason, audioUrlInput, explicitScore);

        setHasBegunAttempt(false);
        setTimerRemaining(null);
        setMcqAnswers({});
        setSocraticInput('');

        if (initialPassedState) {
            if (!hasLinkedAssessment || formalAssessmentPassed) {
                setIsLessonCompleted(true);
                syncProgressToFirebase(currentWatchPct || 100, maxWatchedSecondsRef.current, true);
            } else {
                syncProgressToFirebase(currentWatchPct || 100, maxWatchedSecondsRef.current, false);
            }
        } else {
            setStatusModal({
                type: 'error',
                title: 'Knowledge Check Failed',
                message: `You scored ${explicitScore !== undefined ? explicitScore : 0}%. You need at least 80% to pass. Please review the material and try again.`
            });
        }
    };

    const handleNextLesson = async (e?: React.SyntheticEvent, forceProceed = false) => {
        if (e) {
            e.preventDefault();
            e.stopPropagation();
        }

        if (!isCurrentUnitDeadlineLocked) {
            if (!isWatchRequirementMet) {
                setStatusModal({
                    type: 'warning',
                    title: 'Watch Requirement Not Met',
                    message: `Please watch at least ${reqProgress}% of the video to proceed.`
                });
                return;
            }

            if (!forceProceed && hasInteractiveCheck && !isQuizPassed && !isQuizPendingReview) {
                setIsQuizMode(true);
                return;
            }

            if (hasLinkedAssessment && !formalAssessmentPassed && !forceProceed) {
                setIsQuizMode(false);
                setIsExamMode(true);
                return;
            }
        }

        await syncProgressToFirebase(currentWatchPct || 100, maxWatchedSecondsRef.current, false);

        if (!nextUnitPreview) {
            onBackToOverview();
            return;
        }

        const isHardGate = currentActiveUnit.unlinkedPolicy === 'hard_gate';

        if (!isCurrentUnitDeadlineLocked && isHardGate && !isQuizPassed && !formalAssessmentPassed && !forceProceed) {
            setStatusModal({
                type: 'warning',
                title: 'Hard Gate Requirement',
                message: 'This lesson requires passing the knowledge check before unlocking the next module.'
            });
            return;
        }

        handleSelectUnitWrapper(nextUnitPreview);
    };

    const handlePlayerReady = () => {
        setIsPlayerReady(true);
        setIsVideoBuffering(false);

        if (resumeTime !== null && !hasSoughtRef.current && playerRef.current) {
            try {
                seekPlayer(resumeTime);
                hasSoughtRef.current = true;
            } catch (e) { }
        }
    };

    useEffect(() => {
        if (!formattedVideoUrl || currentActiveUnit?.unitType !== 'video') return;

        const applyCredentiallessToYouTubeIframe = () => {
            const stage = document.querySelector('.cpl-video__stage');
            if (!stage) return false;

            const directIframe = stage.querySelector('iframe');
            const ytCustomEl = stage.querySelector('youtube-video, media-youtube-video') as (HTMLElement & { shadowRoot?: ShadowRoot | null }) | null;
            const shadowIframe = ytCustomEl?.shadowRoot?.querySelector('iframe') || null;
            const iframe = (shadowIframe || directIframe) as HTMLIFrameElement | null;

            if (!iframe) return false;

            if (!iframe.hasAttribute('credentialless')) {
                iframe.setAttribute('credentialless', 'true');
                if (iframe.src) {
                    const currentSrc = iframe.src;
                    iframe.src = 'about:blank';
                    requestAnimationFrame(() => {
                        iframe.src = currentSrc;
                    });
                }
            }
            return true;
        };

        if (applyCredentiallessToYouTubeIframe()) return;

        const observer = new MutationObserver(() => {
            if (applyCredentiallessToYouTubeIframe()) {
                observer.disconnect();
            }
        });

        const stageEl = document.querySelector('.cpl-video__stage');
        if (stageEl) {
            observer.observe(stageEl, { childList: true, subtree: true });
        }

        const interval = setInterval(() => {
            if (applyCredentiallessToYouTubeIframe()) {
                clearInterval(interval);
                observer.disconnect();
            }
        }, 250);

        return () => {
            observer.disconnect();
            clearInterval(interval);
        };
    }, [formattedVideoUrl, currentActiveUnit?.id, currentActiveUnit?.unitType]);

    const handleVideoPlay = () => {
        setIsPlayerReady(true);
        setIsPlaying(true);

        if (resumeTime !== null && !hasSoughtRef.current && playerRef.current) {
            try {
                seekPlayer(resumeTime);
                hasSoughtRef.current = true;
            } catch (e) { }
        }
    };

    const handlePlayerTimeUpdate = (e: any) => {
        if (!isHydratedRef.current) return;

        let playedSeconds = 0;
        if (typeof e === 'number' && !isNaN(e)) {
            playedSeconds = e;
        } else if (e?.playedSeconds && typeof e.playedSeconds === 'number') {
            playedSeconds = e.playedSeconds;
        } else if (e?.target?.currentTime && typeof e.target.currentTime === 'number') {
            playedSeconds = e.target.currentTime;
        } else if (playerRef.current && typeof playerRef.current.currentTime === 'number') {
            playedSeconds = playerRef.current.currentTime || 0;
        } else if (playerRef.current && typeof playerRef.current.getCurrentTime === 'function') {
            playedSeconds = playerRef.current.getCurrentTime() || 0;
        }

        let currentDuration = duration;
        if (currentDuration <= 0) {
            currentDuration = getPlayerDuration();
            if (currentDuration > 0) setDuration(currentDuration);
        }

        const safeMaxWatched = typeof maxWatchedSecondsRef.current === 'number' && !isNaN(maxWatchedSecondsRef.current) ? maxWatchedSecondsRef.current : 0;

        if (playedSeconds <= 0 && safeMaxWatched > 0) return;

        if (resumeTime !== null && !hasSoughtRef.current) {
            if (playedSeconds < resumeTime - 2) {
                seekPlayer(resumeTime);
                return;
            } else {
                hasSoughtRef.current = true;
            }
        }

        if (currentActiveUnit.isCompleted || isLessonCompleted || isCurrentUnitDeadlineLocked) {
            if (playedSeconds > safeMaxWatched) {
                maxWatchedSecondsRef.current = playedSeconds;
                const now = Date.now();
                if (now - lastSavedTimeRef.current > 3000) {
                    lastSavedTimeRef.current = now;
                    syncProgressToFirebase(isCurrentUnitDeadlineLocked ? currentWatchPct : 100, playedSeconds);
                }
            }
            return;
        }

        if (playedSeconds > safeMaxWatched + 3.0) {
            seekPlayer(safeMaxWatched);
            return;
        }

        if (playedSeconds > safeMaxWatched) {
            maxWatchedSecondsRef.current = playedSeconds;
        }

        const effectiveMaxWatched = maxWatchedSecondsRef.current || 0;
        if (currentDuration <= 0) return;

        const pct = Math.min(100, Math.floor((effectiveMaxWatched / currentDuration) * 100));
        const watchedMins = Number((effectiveMaxWatched / 60).toFixed(2));
        const now = Date.now();

        if (now - lastRenderTimeRef.current > 1000) {
            lastRenderTimeRef.current = now;
            setCurrentWatchPct(pct);
            setCurrentWatchedMins(watchedMins);
        }

        const justCompleted = pct >= reqProgress && !isLessonCompleted;

        if (now - lastSavedTimeRef.current > 3000 || justCompleted) {
            lastSavedTimeRef.current = now;
            if (justCompleted) {
                setIsLessonCompleted(true);
            }
            syncProgressToFirebase(pct, effectiveMaxWatched);
        }
    };

    const handleVideoPause = () => {
        setIsPlaying(false);
        const safeMaxWatched = maxWatchedSecondsRef.current || 0;
        const currentDuration = getPlayerDuration();
        const pct = currentDuration > 0 ? Math.min(100, Math.floor((safeMaxWatched / currentDuration) * 100)) : currentWatchPct;
        syncProgressToFirebase(pct, safeMaxWatched);
    };

    const handleVideoEnded = () => {
        setIsPlaying(false);
        const realDuration = getPlayerDuration() || maxWatchedSecondsRef.current || 60;

        if (isCurrentUnitDeadlineLocked) {
            setCurrentWatchPct(100);
            maxWatchedSecondsRef.current = realDuration;
            syncProgressToFirebase(100, realDuration, false);
            if (autoNext && nextUnitPreview) {
                setIsAutoTransitioning(true);
                setTimeout(() => {
                    setIsAutoTransitioning(false);
                    handleSelectUnitWrapper(nextUnitPreview);
                }, 3000);
            }
            return;
        }

        if (!isLessonCompleted && !currentActiveUnit.isCompleted) {
            if (realDuration > 0 && maxWatchedSecondsRef.current < realDuration * 0.9) {
                seekPlayer(maxWatchedSecondsRef.current);
                return;
            }
        }

        setIsLessonCompleted(true);
        setCurrentWatchPct(100);
        maxWatchedSecondsRef.current = realDuration;

        const hasQuiz = currentActiveUnit.interactiveCheck?.checkType && (currentActiveUnit.interactiveCheck.checkType as string) !== 'none';
        if (!hasQuiz && !hasLinkedAssessment) {
            handleCompleteVerificationCheck();
            if (autoNext && nextUnitPreview) {
                setIsAutoTransitioning(true);
                setTimeout(() => {
                    setIsAutoTransitioning(false);
                    handleSelectUnitWrapper(nextUnitPreview);
                }, 3000);
            }
        } else {
            syncProgressToFirebase(100, realDuration);
        }
    };

    const handleRestartVideo = () => {
        seekPlayer(0);
        setResumeTime(null);
        hasSoughtRef.current = true;
        setIsPlaying(true);
    };

    const toggleAutoNext = () => {
        const newVal = !autoNext;
        setAutoNext(newVal);
        localStorage.setItem('mlab_autonext', String(newVal));
    };

    const handleLaunchAssessment = (e: React.SyntheticEvent | React.MouseEvent | undefined, assessmentId: string, allowReadOnly = false) => {
        if (e) {
            if (typeof e.preventDefault === 'function') e.preventDefault();
            if (typeof e.stopPropagation === 'function') e.stopPropagation();
        }
        if (isCurrentUnitDeadlineLocked && !allowReadOnly) {
            setStatusModal({
                type: 'warning',
                title: 'Deadline Passed',
                message: currentActiveUnit.deadlineLockReason || 'Assessment submissions are locked because the due date for this lesson has passed.'
            });
            return;
        }
        if (!assessmentId) return;
        const targetUrl = `/assessment-player/${assessmentId}?courseId=${selectedCourse.id}&instanceId=${targetInstanceId || selectedCourse.id}&unitId=${currentActiveUnit.id}`;
        navigate(targetUrl);
    };

    const handleToggleBookmark = async () => {
        const currentUser = auth.currentUser;
        if (!currentUser || !currentActiveUnit?.id) return;
        setIsBookmarking(true);
        const docId = `${currentUser.uid}_${currentActiveUnit.id}`;
        const bookmarkRef = doc(db, 'learnerBookmarks', docId);

        try {
            if (isBookmarked) {
                await deleteDoc(bookmarkRef);
                setIsBookmarked(false);
            } else {
                await setDoc(bookmarkRef, {
                    userId: currentUser.uid,
                    courseId: selectedCourse.id,
                    containerId: primaryProgressKey,
                    unitId: currentActiveUnit.id,
                    unitTitle: currentActiveUnit.title,
                    createdAt: serverTimestamp()
                });
                setIsBookmarked(true);
            }
        } catch (error) {
            console.error('[FirebaseBookmarks] Error toggling bookmark:', error);
        } finally {
            setIsBookmarking(false);
        }
    };

    const handleShare = async () => {
        const shareData = {
            title: currentActiveUnit.title,
            text: `Check out "${currentActiveUnit.title}" on ${selectedCourse.title}!`,
            url: window.location.href,
        };
        if (navigator.share && navigator.canShare && navigator.canShare(shareData)) {
            try {
                await navigator.share(shareData);
                return;
            } catch (err: unknown) {
                return;
            }
        }
        try {
            await navigator.clipboard.writeText(window.location.href);
            setShareCopied(true);
            setTimeout(() => setShareCopied(false), 2000);
        } catch (err) {
            console.error('[Share] Clipboard write failed:', err);
        }
    };

    const handleSaveNotes = async () => {
        const currentUser = auth.currentUser;
        if (!currentUser || !currentActiveUnit?.id) return;
        setIsSavingNotes(true);
        try {
            const docRef = doc(db, 'learnerNotes', `${currentUser.uid}_${currentActiveUnit.id}`);
            await setDoc(docRef, {
                userId: currentUser.uid,
                courseId: selectedCourse.id,
                containerId: primaryProgressKey,
                unitId: currentActiveUnit.id,
                content: learnerNotes,
                updatedAt: serverTimestamp()
            }, { merge: true });
            setNoteSavedFeedback(true);
            setTimeout(() => setNoteSavedFeedback(false), 2000);
        } catch (err) {
            console.error('[FirebaseNotes] Error saving notes:', err);
        } finally {
            setIsSavingNotes(false);
        }
    };

    const handlePostComment = async () => {
        const currentUser = auth.currentUser;
        if (!newComment.trim() || !currentUser || !currentActiveUnit?.id || !targetInstanceId) return;
        setIsPostingComment(true);
        try {
            const userEmail = currentUser.email || 'Learner';
            const userName = currentUser.displayName || userEmail.split('@')[0];
            const initials = userName.substring(0, 2).toUpperCase();
            await addDoc(collection(db, 'lessonComments'), {
                unitId: currentActiveUnit.id,
                containerId: targetInstanceId,
                courseId: selectedCourse.id,
                userId: currentUser.uid,
                userName: userName,
                userInitials: initials,
                text: newComment.trim(),
                createdAt: serverTimestamp()
            });
            setNewComment('');
        } catch (error) {
            console.error('[FirebaseComments] Error posting comment:', error);
        } finally {
            setIsPostingComment(false);
        }
    };

    const handlePostQuestion = async () => {
        const currentUser = auth.currentUser;
        if (!questionTitle.trim() || !questionBody.trim() || !currentUser || !currentActiveUnit?.id || !targetInstanceId) return;
        setIsSubmittingQA(true);
        try {
            const userEmail = currentUser.email || 'Learner';
            const userName = currentUser.displayName || userEmail.split('@')[0];
            const initials = userName.substring(0, 2).toUpperCase();
            await addDoc(collection(db, 'lessonQuestions'), {
                unitId: currentActiveUnit.id,
                containerId: targetInstanceId,
                courseId: selectedCourse.id,
                userId: currentUser.uid,
                userName: userName,
                userInitials: initials,
                title: questionTitle.trim(),
                contentHtml: questionBody,
                answersCount: 0,
                isResolved: false,
                createdAt: serverTimestamp()
            });
            setQuestionTitle('');
            setQuestionTitleBody('');
            setQaViewMode('list');
        } catch (error) {
            console.error('[FirebaseQA] Error posting question:', error);
        } finally {
            setIsSubmittingQA(false);
        }
    };

    const handlePostAnswer = async () => {
        const currentUser = auth.currentUser;
        if (!answerBody.trim() || !currentUser || !selectedQuestion?.id || !targetInstanceId) return;

        setIsSubmittingQA(true);
        try {
            const userEmail = currentUser.email || 'Staff';
            const userName = currentUser.displayName || userEmail.split('@')[0];
            const initials = userName.substring(0, 2).toUpperCase();

            const userDocRef = doc(db, 'users', currentUser.uid);
            const userSnap = await getDoc(userDocRef);
            const isStaffUser = userSnap.exists() && ['admin', 'facilitator', 'assessor', 'moderator'].includes(userSnap.data().role);

            await addDoc(collection(db, 'lessonQuestionAnswers'), {
                questionId: selectedQuestion.id,
                unitId: currentActiveUnit.id,
                containerId: targetInstanceId,
                userId: currentUser.uid,
                userName: userName,
                userInitials: initials,
                contentHtml: answerBody,
                isStaff: isStaffUser,
                createdAt: serverTimestamp()
            });

            const qRef = doc(db, 'lessonQuestions', selectedQuestion.id);
            const updatePayload: Record<string, any> = {
                answersCount: increment(1),
                lastActivityAt: serverTimestamp()
            };

            if (isStaffUser) {
                updatePayload.hasStaffReply = true;
            }

            await updateDoc(qRef, updatePayload);
            setAnswerBody('');
        } catch (error) {
            console.error('[FirebaseQA] Error posting answer:', error);
        } finally {
            setIsSubmittingQA(false);
        }
    };

    const handleTriggerMockAi = () => {
        setIsAiThinking(true);
        setTimeout(() => {
            setIsAiThinking(false);
            setShowMockAiAnswer(true);
        }, 1500);
    };

    const handleSelectUnitWrapper = (unit: LearnerUnitProgress) => {
        const extU = unit as ExtendedLearnerUnitProgress;
        const url = new URL(window.location.href);
        url.searchParams.delete('quiz');
        url.searchParams.delete('exam');
        url.searchParams.set('unitId', unit.id);
        url.searchParams.set('hubView', 'player');
        if (extU.isReadOnlyReview || extU.isDeadlineLocked) {
            url.searchParams.set('readOnlyReview', 'true');
        } else {
            url.searchParams.delete('readOnlyReview');
        }
        window.history.replaceState({}, '', url.toString());
        setIsQuizMode(false);
        setIsExamMode(false);
        onSelectUnit(unit);
    };

    const generateSyntheticQuizUnit = (
        title: string,
        interactiveCheck: Record<string, unknown> | null | undefined,
        isLocked: boolean
    ): LearnerUnitProgress => ({
        id: `synthetic_${title.replace(/\s+/g, '_')}`,
        containerId: primaryProgressKey,
        framework: selectedCourse.framework,
        title: title,
        unitType: 'reading',
        estimatedMinutes: Math.max(1, Math.ceil((((interactiveCheck?.timeLimitSeconds as number) || 600) / 60))),
        isRequired: true,
        orderIndex: 9999,
        isCompleted: false,
        isLocked: isLocked,
        contentHtml: `<div style="text-align:center; padding: 40px; background:#f8fafc; border: 1px solid #e2e8f0;">
            <h3 style="color:#073f4e; margin-bottom:12px; font-family: var(--font-heading); text-transform: uppercase;">Assessment Verification Required</h3>
            <p style="color:#475569; font-size: 0.9rem;">You have reached a critical progression milestone. Please complete the interactive verification check below to finalize your progress for this group.</p>
        </div>`,
        interactiveCheck: (interactiveCheck || {}) as unknown as LearnerUnitProgress['interactiveCheck']
    });


    const renderAssessmentWorkspace = () => {
        const meta = getAssessmentMeta(selectedCourse, currentActiveUnit);
        const formativeOff = isCurrentUnitDeadlineLocked && !formativeSubmission;
        const summativeOff = isSummativeLockedByFormative || (isCurrentUnitDeadlineLocked && !isSummativeSubmitted);
        const otherOff = isCurrentUnitDeadlineLocked && !otherSubmission;

        return (
            <section className="cov-panel cpl-gate animate-fade-in" style={{ '--accent': '#7c3aed' } as React.CSSProperties}>
                <div className="cpl-gate__head">
                    <div>
                        <div className="cpl-gate__kicker"><Award size={15} /> {meta.overviewTitle}</div>
                        <h2 className="cpl-gate__title">{currentActiveUnit.title}: assessment hub</h2>
                    </div>
                    <div className="cpl-gate__tools">
                        <button type="button" className="cpl-btn cpl-btn--ghost" onClick={() => setViewMode('lesson')}>
                            <ArrowLeft size={14} /> Back to lesson
                        </button>
                    </div>
                </div>

                <div className="cpl-console">
                    {isCurrentUnitDeadlineLocked && (
                        <div className="cpl-box cpl-box--danger" style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                            <Lock size={16} style={{ flex: 'none' }} />
                            <span>
                                <strong>Strict deadline enforced.</strong>{' '}
                                {currentActiveUnit.deadlineLockReason || 'New submissions are closed, but you can still view work you already submitted.'}
                            </span>
                        </div>
                    )}

                    {hasFormativeGate && (
                        <div className="cpl-gatecard">
                            <div>
                                <small><ShieldCheck size={14} /> Formative assessment (practice drill)</small>
                                <strong>Formative competency verification</strong>
                                <span>
                                    {isFormativePassed ? 'Passed (competent)'
                                        : formativeSubmission ? 'Submitted, under review'
                                            : isCurrentUnitDeadlineLocked ? 'Locked: deadline passed'
                                                : 'Required practice drill before the official exam'}
                                </span>
                            </div>
                            <button
                                type="button"
                                className={`cpl-btn ${formativeOff ? 'cpl-btn--slate' : 'cpl-btn--blue'}`}
                                disabled={formativeOff}
                                onClick={(e) => handleLaunchAssessment(e, formativeId!, Boolean(formativeSubmission))}
                            >
                                {isFormativePassed ? 'Review submission' : formativeSubmission ? 'View status' : isCurrentUnitDeadlineLocked ? 'Deadline passed' : 'Launch formative drill'}
                            </button>
                        </div>
                    )}

                    {hasSummativeGate && (
                        <div className={`cpl-gatecard cpl-gatecard--official ${summativeOff ? 'is-dim' : ''}`}>
                            <div>
                                <small><Award size={14} /> Official summative assessment</small>
                                <strong>Accredited formal examination</strong>
                                <span>
                                    {isCurrentUnitDeadlineLocked && !isSummativeSubmitted ? 'Locked: strict deadline has passed'
                                        : isSummativeLockedByFormative ? 'Locked: pass the formative drill first'
                                            : isSummativeCompetent ? 'Endorsed competent (C)'
                                                : isSummativeSubmitted ? 'Submitted, pending facilitator and assessor marking'
                                                    : 'Required milestone'}
                                </span>
                            </div>
                            <button
                                type="button"
                                className={`cpl-btn ${summativeOff ? 'cpl-btn--slate' : 'cpl-btn--violet'}`}
                                disabled={summativeOff}
                                onClick={(e) => handleLaunchAssessment(e, summativeId!, isSummativeSubmitted)}
                            >
                                {isSummativeSubmitted ? 'View submission & feedback' : isCurrentUnitDeadlineLocked ? 'Deadline passed' : 'Launch official exam'}
                            </button>
                        </div>
                    )}

                    {hasOtherGate && (
                        <div className={`cpl-gatecard cpl-gatecard--task ${otherOff ? 'is-dim' : ''}`}>
                            <div>
                                <small><ClipboardCheck size={14} /> Capstone assignment / task</small>
                                <strong>Practical coursework task</strong>
                            </div>
                            <button
                                type="button"
                                className="cpl-btn cpl-btn--slate"
                                disabled={otherOff}
                                onClick={(e) => handleLaunchAssessment(e, otherId!, Boolean(otherSubmission))}
                            >
                                {otherSubmission ? 'View submission' : isCurrentUnitDeadlineLocked ? 'Deadline passed' : 'Launch task workspace'}
                            </button>
                        </div>
                    )}
                </div>
            </section>
        );
    };

    useEffect(() => {
        if (!DEV_VERBOSE_LOGGING || !courseUnits || courseUnits.length === 0) return;
        const map = courseUnits.map(u => ({
            id: u.id,
            title: u.title,
            resolvedAssessmentId: getUnitLinkedAssessmentId(u),
            interactiveCheckType: u.interactiveCheck?.checkType || 'none',
        }));
    }, [courseUnits]);

    useEffect(() => {
        if (typeof window === 'undefined') return;
        const url = new URL(window.location.href);

        if (isQuizMode) url.searchParams.set('quiz', 'true');
        else url.searchParams.delete('quiz');

        if (isExamMode) url.searchParams.set('exam', 'true');
        else url.searchParams.delete('exam');

        window.history.replaceState({}, '', url.toString());
    }, [isQuizMode, isExamMode, currentActiveUnit?.id]);

    useEffect(() => {
        const params = new URLSearchParams(window.location.search);
        const urlQuizParam = params.get('quiz') === 'true';
        const urlExamParam = params.get('exam') === 'true';

        const standaloneQuiz = currentActiveUnit?.unitType !== 'video' &&
            currentActiveUnit?.unitType !== 'reading' &&
            currentActiveUnit?.interactiveCheck?.checkType &&
            (currentActiveUnit.interactiveCheck.checkType as string) !== 'none';

        setIsQuizMode(urlQuizParam || Boolean(standaloneQuiz));
        setIsExamMode(urlExamParam);
        setShowAttemptDrawer(false);
        debugWipedRef.current = false;
    }, [currentActiveUnit?.id, hasLinkedAssessment, hasInteractiveCheck]);

    useEffect(() => {
        if (!currentActiveUnit?.id) {
            setAttemptHistory([]);
            return;
        }

        let unsubAttempts: (() => void) | null = null;
        const unsubAuth = onAuthStateChanged(auth, (currentUser) => {
            if (unsubAttempts) {
                unsubAttempts();
                unsubAttempts = null;
            }
            if (!currentUser) {
                setAttemptHistory([]);
                return;
            }
            try {
                const attemptsQuery = query(
                    collection(db, 'learner_quiz_attempts'),
                    where('userId', '==', currentUser.uid),
                    where('unitId', '==', currentActiveUnit.id)
                );

                unsubAttempts = onSnapshot(attemptsQuery, (snap) => {
                    if (debugWipedRef.current) return;

                    const list = snap.docs.map(d => ({ id: d.id, ...d.data() } as QuizAttemptDoc));
                    list.sort((a, b) => (a.attemptNumber || 0) - (b.attemptNumber || 0));

                    setAttemptHistory(list);
                }, (err) => {
                    console.warn('[CoursePlayerView] Attempt history listener warning:', err);
                });
            } catch (e) {
                console.warn('[CoursePlayerView] Failed setting up attempt listener:', e);
            }
        });

        return () => {
            unsubAuth();
            if (unsubAttempts) unsubAttempts();
        };
    }, [currentActiveUnit?.id]);

    useEffect(() => {
        const currentUser = auth.currentUser;
        if (!currentUser) {
            setFormativeSubmission(null);
            setSummativeSubmission(null);
            setOtherSubmission(null);
            return;
        }

        const validIds = [formativeId, summativeId, otherId].filter(Boolean) as string[];
        if (validIds.length === 0) {
            setFormativeSubmission(null);
            setSummativeSubmission(null);
            setOtherSubmission(null);
            return;
        }

        const q = query(
            collection(db, 'learner_submissions'),
            where('assessmentId', 'in', validIds),
            where('authUid', '==', currentUser.uid)
        );

        const unsub = onSnapshot(q, (snap) => {
            if (debugWipedRef.current) return;

            let fSub: any = null;
            let sSub: any = null;
            let oSub: any = null;

            snap.docs.forEach(docSnap => {
                const data = { id: docSnap.id, ...docSnap.data() } as any;
                if (data.assessmentId === formativeId) {
                    if (!fSub || moment(data.createdAt || 0).valueOf() > moment(fSub.createdAt || 0).valueOf()) fSub = data;
                }
                if (data.assessmentId === summativeId) {
                    if (!sSub || moment(data.createdAt || 0).valueOf() > moment(sSub.createdAt || 0).valueOf()) sSub = data;
                }
                if (data.assessmentId === otherId) {
                    if (!oSub || moment(data.createdAt || 0).valueOf() > moment(oSub.createdAt || 0).valueOf()) oSub = data;
                }
            });

            setFormativeSubmission(fSub);
            setSummativeSubmission(sSub);
            setOtherSubmission(oSub);
        }, (err) => {
            console.warn("[CoursePlayerView] Submissions snapshot notice:", err.message);
        });

        return () => unsub();
    }, [formativeId, summativeId, otherId]);

    useEffect(() => {
        if (!hasLinkedAssessment) {
            setFormalAssessmentPassed(true);
            return;
        }
        if (hasFormativeGate && !isFormativePassed) {
            setFormalAssessmentPassed(false);
            return;
        }
        if (hasSummativeGate) {
            const requiresGrading = currentActiveUnit.assessmentGates?.summative?.unlockNextOn === 'grading' || currentActiveUnit.unlinkedPolicy === 'hard_gate';
            setFormalAssessmentPassed(requiresGrading ? isSummativeCompetent : isSummativeSubmitted);
            return;
        }
        setFormalAssessmentPassed(true);
    }, [hasLinkedAssessment, hasFormativeGate, isFormativePassed, hasSummativeGate, isSummativeCompetent, isSummativeSubmitted, currentActiveUnit]);

    useEffect(() => {
        const handleSandboxMessage = (event: MessageEvent) => {
            if (event.data?.type === 'SANDBOX_COMPLETED') {
                const targetUnitId = event.data.unitId;

                if (targetUnitId === currentActiveUnit.id && !isCurrentUnitDeadlineLocked) {
                    setShowGateCelebration(true);
                    setIsLessonCompleted(true);
                    syncProgressToFirebase(100, maxWatchedSecondsRef.current, true);
                }
            }
        };

        window.addEventListener('message', handleSandboxMessage);
        return () => window.removeEventListener('message', handleSandboxMessage);
    }, [currentActiveUnit.id, isCurrentUnitDeadlineLocked]);

    useEffect(() => {
        setIsPlayerReady(false);
        setIsVideoBuffering(false);
        setIsPlaying(false);

        const timer = setTimeout(() => setIsPlayerReady(true), 3000);
        return () => clearTimeout(timer);
    }, [currentActiveUnit?.id, currentActiveUnit?.videoUrl]);

    useEffect(() => {
        if (resumeTime !== null && resumeTime > 0 && isPlayerReady && !hasSoughtRef.current && playerRef.current) {
            try {
                seekPlayer(resumeTime);
                hasSoughtRef.current = true;
            } catch (e) {
                console.error('[ReactPlayer] Early seek failed:', e);
            }
        }
    }, [resumeTime, isPlayerReady]);

    useEffect(() => {
        if (!isQuizMode || !hasBegunAttempt || isQuizPassed || timerRemaining === null) return;

        const interval = setInterval(() => {
            setTimerRemaining(prev => {
                if (prev === null) return null;
                if (prev <= 1) {
                    clearInterval(interval);
                    return 0;
                }
                return prev - 1;
            });
        }, 1000);

        return () => clearInterval(interval);
    }, [isQuizMode, hasBegunAttempt, isQuizPassed, timerRemaining]);

    useEffect(() => {
        if (timerRemaining === 0 && !isQuizPassed && hasBegunAttempt && isQuizMode) {
            const handleTimeout = async () => {
                const checkType = currentActiveUnit.interactiveCheck?.checkType || 'unknown';

                if (checkType === 'oral_defense') {
                    setIsRecording(false);
                    setIsRecordingPaused(false);
                    setHasBegunAttempt(false);
                    setTimerRemaining(null);

                    if (recognitionRef.current) recognitionRef.current.stop();

                    manualSubmitFromReviewRef.current = true;

                    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
                        mediaRecorderRef.current.stop();
                    } else if (audioBlobRef.current) {
                        await processAndSubmitAudio(audioBlobRef.current);
                    } else {
                        await handleCompleteVerificationCheck(
                            transcriptRef.current || "[Timeout - No speech detected]",
                            ""
                        );
                    }
                } else if (checkType === 'mcq') {
                    const questions = activeMcqQuestions;
                    let correctCount = 0;
                    questions.forEach((q: MCQQuestion, idx: number) => {
                        const selectedOptId = mcqAnswers[q.id || idx];
                        const selectedOpt = q.options.find((o: MCQOption) => o.id === selectedOptId);
                        if (selectedOpt?.isCorrect) correctCount++;
                    });
                    const score = questions.length > 0 ? Math.round((correctCount / questions.length) * 100) : 0;
                    const passed = score >= 80;

                    await handleCompleteVerificationCheck(
                        `MCQ Timeout Submitted. Score: ${score}% (${correctCount}/${questions.length} correct). Responses: ${JSON.stringify(mcqAnswers)}`,
                        undefined,
                        passed,
                        score
                    );

                    setIsRecording(false);
                    setIsRecordingPaused(false);
                    setIsQuizMode(false);
                    setHasBegunAttempt(false);
                    setTimerRemaining(null);
                } else {
                    timerDiscardRef.current = true;
                    await logQuizAttempt(checkType, false, 'Timeout (Auto-Failed)', 'Time limit exceeded.');

                    setStatusModal({
                        type: 'error',
                        title: 'Time Expired ⏱',
                        message: 'You ran out of time for this knowledge check. A failed attempt has been recorded.'
                    });

                    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
                        mediaRecorderRef.current.stop();
                    }

                    setIsRecording(false);
                    setIsRecordingPaused(false);
                    setIsQuizMode(false);
                    setHasBegunAttempt(false);
                    setTimerRemaining(null);
                }
            };
            handleTimeout();
        }
    }, [timerRemaining, isQuizPassed, hasBegunAttempt, isQuizMode, currentActiveUnit.interactiveCheck?.checkType, isRecording, mcqAnswers, activeMcqQuestions]);

    useEffect(() => {
        setHasBegunAttempt(false);
        setTimerRemaining(null);
        setIsReviewingAudio(false);
        setAudioReviewUrl(null);
        if (mediaRecorderRef.current && isRecording) {
            timerDiscardRef.current = true;
            mediaRecorderRef.current.stop();
            mediaRecorderRef.current.stream.getTracks().forEach(track => track.stop());
            if (recognitionRef.current) recognitionRef.current.stop();
            setIsRecording(false);
        }
    }, [currentActiveUnit?.id]);

    useEffect(() => {
        setIsLessonCompleted(currentActiveUnit.isCompleted || false);
        setCurrentWatchPct(currentActiveUnit.progressPercent || 0);

        setResumeTime(null);
        hasSoughtRef.current = false;
        setIsPlayerReady(false);
        setIsVideoBuffering(false);
        setIsBookmarked(false);
        setShareCopied(false);
        setIsPlaying(false);
        setIsAutoTransitioning(false);
        isHydratedRef.current = false;
        setMcqAnswers({});
        setSocraticInput('');

        const fetchLearnerData = async () => {
            const currentUser = auth.currentUser;
            if (!currentUser || !currentActiveUnit?.id) {
                setLearnerNotes('');
                isHydratedRef.current = true;
                setIsNotesLoading(false);
                return;
            }

            setIsNotesLoading(true);

            try {
                const noteRef = doc(db, 'learnerNotes', `${currentUser.uid}_${currentActiveUnit.id}`);
                const noteSnap = await getDoc(noteRef);
                if (noteSnap.exists()) {
                    setLearnerNotes(noteSnap.data().content || '');
                } else {
                    setLearnerNotes('');
                }
            } catch (err) {
                console.warn('[Firebase] Learner notes fetch notice:', err);
                setLearnerNotes('');
            }

            let cleanSavedSeconds = 0;
            let savedPct = 0;
            let completed = false;
            const validTargetKeys = targetKeys.filter(k => typeof k === 'string' && k.trim().length > 0);

            try {
                if (validTargetKeys.length > 0) {
                    const progressQuery = query(
                        collection(db, 'learner_content_progress'),
                        where('userId', '==', currentUser.uid),
                        where('unitId', '==', currentActiveUnit.id),
                        where('containerId', 'in', validTargetKeys)
                    );
                    const progressSnap = await getDocs(progressQuery);

                    if (!progressSnap.empty) {
                        progressSnap.docs.forEach(docSnap => {
                            const d = docSnap.data();
                            if (d.isCompleted) completed = true;
                            if ((Number(d.watchPct) || 0) > savedPct) savedPct = Number(d.watchPct) || 0;
                            if ((Number(d.lastPlayedSeconds) || 0) > cleanSavedSeconds) cleanSavedSeconds = Number(d.lastPlayedSeconds) || 0;
                        });
                    }
                }

                if (!completed && primaryProgressKey) {
                    const progressRef = doc(db, 'learner_content_progress', `${currentUser.uid}_${primaryProgressKey}_${currentActiveUnit.id}`);
                    const directSnap = await getDoc(progressRef);
                    if (directSnap.exists()) {
                        const d = directSnap.data();
                        if (d.isCompleted) completed = true;
                        if ((Number(d.watchPct) || 0) > savedPct) savedPct = Number(d.watchPct) || 0;
                        if ((Number(d.lastPlayedSeconds) || 0) > cleanSavedSeconds) cleanSavedSeconds = Number(d.lastPlayedSeconds) || 0;
                    }
                }
            } catch (err) {
                console.warn('[Firebase] Content progress fetch notice:', err);
            }

            if (cleanSavedSeconds > 86400) {
                cleanSavedSeconds = 0;
            }

            if (completed) {
                maxWatchedSecondsRef.current = cleanSavedSeconds;
                setIsLessonCompleted(true);
                setCurrentWatchPct(100);
                setCurrentWatchedMins(Number((cleanSavedSeconds / 60).toFixed(2)));
                setResumeTime(null);
                hasSoughtRef.current = true;
            } else if (cleanSavedSeconds > 3) {
                setResumeTime(cleanSavedSeconds);
                maxWatchedSecondsRef.current = cleanSavedSeconds;
                setCurrentWatchPct(savedPct);
                setCurrentWatchedMins(Number((cleanSavedSeconds / 60).toFixed(2)));

                if (!isCurrentUnitDeadlineLocked && savedPct >= (currentActiveUnit.requiredWatchPercentage || 90)) {
                    setIsLessonCompleted(true);
                }
            } else {
                maxWatchedSecondsRef.current = 0;
                setCurrentWatchPct(savedPct);
                setCurrentWatchedMins(0);
                setResumeTime(null);
                hasSoughtRef.current = true;
            }

            try {
                const bookmarkRef = doc(db, 'learnerBookmarks', `${currentUser.uid}_${currentActiveUnit.id}`);
                const bookmarkSnap = await getDoc(bookmarkRef);
                setIsBookmarked(bookmarkSnap.exists());
            } catch (err) {
                console.warn('[Firebase] Bookmarks fetch notice:', err);
                setIsBookmarked(false);
            } finally {
                isHydratedRef.current = true;
                setIsNotesLoading(false);
            }
        };

        fetchLearnerData();
    }, [currentActiveUnit.id, primaryProgressKey, targetKeysString, hasInteractiveCheck, isCurrentUnitDeadlineLocked]);

    useEffect(() => {
        if (!currentActiveUnit?.id || !targetInstanceId) return;

        const q = query(
            collection(db, 'lessonComments'),
            where('unitId', '==', currentActiveUnit.id),
            limit(50)
        );

        const unsubscribe = onSnapshot(q, (snapshot) => {
            const rawComments = snapshot.docs.map(docSnap => ({ id: docSnap.id, ...docSnap.data() } as LearnerCommentDoc));

            const filtered = rawComments.filter((c) => {
                const docContainer = c.containerId || c.timelineId || c.cohortRunId;
                return docContainer === targetInstanceId;
            });

            filtered.sort((a, b) => {
                const timeA = a.createdAt?.toDate ? a.createdAt.toDate().getTime() : (a.createdAt?.seconds ? a.createdAt.seconds * 1000 : 0);
                const timeB = b.createdAt?.toDate ? b.createdAt.toDate().getTime() : (b.createdAt?.seconds ? b.createdAt.seconds * 1000 : 0);
                return timeA - timeB;
            });

            setComments(filtered);
        }, (error) => {
            console.error('[DEBUG Comments] Firestore error in comments snapshot:', error);
        });

        return () => unsubscribe();
    }, [currentActiveUnit?.id, targetInstanceId]);

    useEffect(() => {
        if (!currentActiveUnit?.id || !targetInstanceId) return;

        const q = query(
            collection(db, 'lessonQuestions'),
            where('unitId', '==', currentActiveUnit.id),
            limit(50)
        );

        const unsubscribe = onSnapshot(q, (snapshot) => {
            const rawQuestions = snapshot.docs.map(docSnap => ({ id: docSnap.id, ...docSnap.data() } as LearnerQuestionDoc));

            const filtered = rawQuestions.filter((qData) => {
                const docContainer = qData.containerId || qData.timelineId || qData.cohortRunId;
                return docContainer === targetInstanceId;
            });

            filtered.sort((a, b) => {
                const timeA = a.createdAt?.toDate ? a.createdAt.toDate().getTime() : (a.createdAt?.seconds ? a.createdAt.seconds * 1000 : 0);
                const timeB = b.createdAt?.toDate ? b.createdAt.toDate().getTime() : (b.createdAt?.seconds ? b.createdAt.seconds * 1000 : 0);
                return timeB - timeA;
            });

            setQuestions(filtered);
        }, (error) => {
            console.error('[DEBUG Questions] Firestore error in questions snapshot:', error);
        });

        return () => unsubscribe();
    }, [currentActiveUnit?.id, targetInstanceId]);

    useEffect(() => {
        if (!selectedQuestion?.id) {
            setQuestionAnswers([]);
            return;
        }

        const q = query(
            collection(db, 'lessonQuestionAnswers'),
            where('questionId', '==', selectedQuestion.id)
        );

        const unsubscribe = onSnapshot(q, (snapshot) => {
            const fetchedAnswers = snapshot.docs.map(docSnap => ({ id: docSnap.id, ...docSnap.data() } as LearnerAnswerDoc));

            fetchedAnswers.sort((a, b) => {
                const timeA = a.createdAt?.toDate ? a.createdAt.toDate().getTime() : (a.createdAt?.seconds ? a.createdAt.seconds * 1000 : 0);
                const timeB = b.createdAt?.toDate ? b.createdAt.toDate().getTime() : (b.createdAt?.seconds ? b.createdAt.seconds * 1000 : 0);
                return timeA - timeB;
            });

            setQuestionAnswers(fetchedAnswers);
        }, (error) => {
            console.error('[DEBUG Answers] Firestore error in answers snapshot:', error);
        });

        return () => unsubscribe();
    }, [selectedQuestion?.id]);

    useEffect(() => {
        const handleBeforeUnload = () => {
            const maxSecs = maxWatchedSecondsRef.current;
            if (maxSecs <= 0) return;
            const pct = duration > 0 ? Math.min(100, Math.floor((maxSecs / duration) * 100)) : 0;
            if (pct <= 0) return;
            syncProgressToFirebase(pct, maxSecs);
        };

        window.addEventListener('beforeunload', handleBeforeUnload);

        return () => {
            const maxSecs = maxWatchedSecondsRef.current;
            if (maxSecs <= 0) return;
            const pct = duration > 0 ? Math.min(100, Math.floor((maxSecs / duration) * 100)) : 0;
            if (pct <= 0) return;
            syncProgressToFirebase(pct, maxSecs);
            window.removeEventListener('beforeunload', handleBeforeUnload);
        };
    }, [duration, currentActiveUnit.id]);

    useEffect(() => {
        const currentUser = auth.currentUser;
        if (isCourseComplete && currentUser && !learnerCertificate) {
            setIsSearchingCert(true);

            const fetchCertificate = async () => {
                if (targetKeys.length === 0) {
                    setIsSearchingCert(false);
                    return;
                }
                try {
                    const q = query(
                        collection(db, 'ad_hoc_certificates'),
                        where('learnerId', '==', currentUser.uid),
                        where('courseId', 'in', targetKeys)
                    );
                    const snap = await getDocs(q);

                    if (!snap.empty) {
                        setLearnerCertificate({ id: snap.docs[0].id, ...snap.docs[0].data() } as CertificateData);
                    }
                } catch (error) {
                    console.error("Failed to fetch learner certificate:", error);
                } finally {
                    setIsSearchingCert(false);
                }
            };

            const timeoutId = setTimeout(fetchCertificate, 1500);
            return () => clearTimeout(timeoutId);
        }
    }, [isCourseComplete, selectedCourse.id, learnerCertificate, targetKeysString]);

    /* ---------- derived view flags ---------- */
    const dueLabelDate = currentActiveUnit.dueDate || linkedAssessmentDueDate;
    const isLate = currentActiveUnit.isOverdue || isAssessmentDatePassed;
    const totalForProgress = selectedCourse.totalUnitsCount || enrichedCourseUnits.length;
    const checkType = currentActiveUnit.interactiveCheck?.checkType;
    const attemptsLabel = isQuizPassed ? attemptHistory.length : attemptHistory.length + 1;
    const noNextAndNoExam = !(hasLinkedAssessment && !formalAssessmentPassed && !isCurrentUnitDeadlineLocked);

    const watchStep = isWatchRequirementMet ? 'is-done' : 'is-active';
    const quizStep = isCurrentUnitDeadlineLocked ? 'is-late'
        : isQuizPassed ? 'is-done'
            : isQuizMode ? 'is-active'
                : isWatchRequirementMet ? 'is-todo' : 'is-locked';
    const examReady = isWatchRequirementMet && (!hasInteractiveCheck || isQuizPassed);
    const examStep = formalAssessmentPassed ? 'is-done'
        : (isCurrentUnitDeadlineLocked && !isSummativeSubmitted) ? 'is-late'
            : examReady ? 'is-exam' : 'is-locked';

    /* ---------- sub-renders ---------- */

    const renderRoadmap = () => (
        <div className="cpl-steps" aria-label="Lesson completion roadmap">
            <span className="cpl-steps__label">Lesson roadmap</span>
            <span className={`cpl-step ${watchStep}`}>
                {isWatchRequirementMet ? <Check size={14} /> : <Tv size={14} />}
                {isCurrentUnitDeadlineLocked ? 'Study (watch only)' : isVideo ? 'Study video' : 'Read guide'}
            </span>
            {hasInteractiveCheck && (
                <span className={`cpl-step ${quizStep}`}>
                    {isCurrentUnitDeadlineLocked ? <Lock size={13} /> : isQuizPassed ? <Check size={14} /> : <GateIcon size={14} />}
                    Knowledge check
                </span>
            )}
            {hasLinkedAssessment && (
                <span className={`cpl-step ${examStep}`}>
                    {formalAssessmentPassed ? <Check size={14} /> : (isCurrentUnitDeadlineLocked && !isSummativeSubmitted) ? <Lock size={13} /> : <Award size={14} />}
                    {getAssessmentMeta(selectedCourse, currentActiveUnit).shortTitle}
                </span>
            )}
        </div>
    );

    const renderAttemptHistory = () => (
        <div className="cpl-history animate-fade-in">
            <div className="cpl-history__head">
                <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <History size={14} /> Submission history ({attemptHistory.length} recorded)
                </span>
                <div>
                    {DEV_VERBOSE_LOGGING && attemptHistory.length > 0 && (
                        <button type="button" className="cpl-btn cpl-btn--danger" style={{ padding: '4px 10px', fontSize: '0.72rem' }} onClick={handleClearAttemptsDebug}>
                            <Trash2 size={11} /> Reset progress (debug)
                        </button>
                    )}
                    <button type="button" onClick={() => setShowAttemptDrawer(false)} aria-label="Close history" style={{ background: 'none', border: 0, color: '#94a3b8', cursor: 'pointer' }}>
                        <X size={15} />
                    </button>
                </div>
            </div>

            {attemptHistory.length === 0 ? (
                <div style={{ padding: '10px 0', textAlign: 'center', fontSize: '0.82rem', color: '#94a3b8', fontStyle: 'italic' }}>
                    No attempts recorded yet.
                </div>
            ) : (
                <div className="cpl-history__list">
                    {attemptHistory.map((att, idx) => {
                        const attemptTime = att.attemptedAt?.toDate
                            ? moment(att.attemptedAt.toDate()).format('DD MMM YYYY, HH:mm')
                            : (typeof att.attemptedAt === 'string' ? moment(att.attemptedAt).format('DD MMM YYYY, HH:mm') : 'Recorded');
                        const isOral = att.checkType === 'oral_defense' || checkType === 'oral_defense';
                        const isGraded = Boolean(att.gradedBy || (att as any).isGraded);
                        const isPending = isOral && !isGraded;
                        const isPassed = att.passed === true && !isPending;
                        const hasFeedback = Boolean(att.feedback || att.aiFeedback || att.overallFeedback || att.facilitatorFeedback || att.feedbackHtml);

                        return (
                            <div key={att.id || idx} className={`cpl-attempt ${isPassed ? 'is-pass' : isPending ? 'is-pending' : ''}`}>
                                <div className="cpl-attempt__top">
                                    <div>
                                        <strong style={{ color: '#fff' }}>Attempt #{idx + 1}</strong>
                                        <span className={`cov-chip ${isPassed ? 'cov-chip--done' : isPending ? 'cov-chip--warn' : 'cov-chip--danger'}`}>
                                            {isPassed ? <Check size={10} /> : isPending ? <Timer size={10} /> : <X size={10} />}
                                            {isPassed ? 'Passed and verified' : isPending ? 'Pending review' : 'Failed, retry required'}
                                        </span>
                                        {att.score !== undefined && att.score !== null && (
                                            <span className="cov-chip cov-chip--formative">Score {att.score}%</span>
                                        )}
                                    </div>
                                    <time>{attemptTime}</time>
                                </div>

                                {att.failureReason && (
                                    <div className="cpl-fb" style={{ color: '#fca5a5', borderColor: '#7f1d1d' }}>
                                        <AlertTriangle size={12} style={{ verticalAlign: '-2px' }} /> {att.failureReason}
                                    </div>
                                )}

                                <div>
                                    <div style={{ marginBottom: 4, fontSize: '0.75rem', fontWeight: 700, color: '#64748b', display: 'flex', alignItems: 'center', gap: 4 }}>
                                        <Code size={11} /> Submitted response
                                    </div>
                                    <div className="cpl-code">{renderSubmittedContent(att)}</div>
                                </div>

                                {hasFeedback && (
                                    <div className="cpl-fb">
                                        <div style={{ marginBottom: 6, fontWeight: 800, color: '#c084fc', display: 'flex', alignItems: 'center', gap: 5 }}>
                                            <Sparkles size={12} /> Feedback and review notes
                                        </div>
                                        {att.facilitatorFeedback && (
                                            <div><strong style={{ color: '#38bdf8' }}>Facilitator note:</strong> {att.facilitatorFeedback}</div>
                                        )}
                                        {(att.aiFeedback || att.feedback || att.overallFeedback) && (
                                            <div style={{ fontStyle: 'italic' }}>{att.aiFeedback || att.feedback || att.overallFeedback}</div>
                                        )}
                                        {att.feedbackHtml && <div dangerouslySetInnerHTML={{ __html: att.feedbackHtml }} />}
                                        {att.gradedBy && (
                                            <div style={{ marginTop: 4, fontSize: '0.72rem', color: '#64748b' }}>
                                                Graded by <code style={{ color: '#94a3b8' }}>{graderNames[att.gradedBy] || att.gradedBy}</code>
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
    );

    const renderOralDefense = () => (
        <>
            {(hasBegunAttempt || isQuizPassed || isReviewingAudio) && (
                <div className="cpl-box animate-fade-in">
                    <h5><Bot size={14} /> AI audio prompt</h5>
                    “{currentActiveUnit.interactiveCheck?.defenseQuestion || currentActiveUnit.interactiveCheck?.instructions}”
                </div>
            )}

            <div className="cpl-box cpl-box--dashed">
                {isQuizPassed ? (
                    <div style={{ color: '#4ade80', fontWeight: 800 }}>You have successfully completed this audio assessment.</div>
                ) : isReviewingAudio ? (
                    <div className="animate-fade-in" style={{ textAlign: 'left' }}>
                        <div style={{ marginBottom: 16, textAlign: 'center', color: '#cbd5e1', fontWeight: 600 }}>
                            Recording complete. Review your audio and transcript before submitting.
                        </div>
                        {audioReviewUrl && (
                            <audio controls src={audioReviewUrl} style={{ width: '100%', height: 40, marginBottom: 16, outline: 'none' }} />
                        )}
                        <div className="cpl-box" style={{ marginBottom: 20 }}>
                            <h5 style={{ color: '#94a3b8' }}><Mic size={13} /> Captured transcript</h5>
                            <div className="cpl-transcript">
                                {liveTranscript ? `“${liveTranscript}”` : 'No speech detected in this recording.'}
                            </div>
                        </div>
                        <div className="cpl-btnrow">
                            <button type="button" className="cpl-btn cpl-btn--ghost" onClick={handleDiscardAndRerecord}>
                                <RotateCcw size={14} /> Discard and re-record
                            </button>
                            {timerRemaining !== null && timerRemaining > 0 && (
                                <button type="button" className="cpl-btn cpl-btn--blue" onClick={handleResumeRecording}>
                                    <Mic size={14} /> Resume recording
                                </button>
                            )}
                            <button type="button" className="cpl-btn cpl-btn--green" onClick={handleConfirmAudioSubmission} disabled={isCurrentUnitDeadlineLocked}>
                                {isProcessingAudio ? <Loader2 size={14} className="lfm-spin" /> : <Send size={14} />} Submit final audio
                            </button>
                        </div>
                    </div>
                ) : (
                    <div className="animate-fade-in">
                        <div style={{ marginBottom: 16 }}>Recording in progress. Speak your answer clearly.</div>
                        {isRecording && !isRecordingPaused && (
                            <div className="cpl-box" style={{ marginBottom: 16, textAlign: 'left', background: '#020617' }}>
                                <div className="cpl-rec"><i /> Listening…</div>
                                <div className="cpl-transcript" style={{ minHeight: 40 }}>
                                    {liveTranscript ? `“${liveTranscript}”` : 'Waiting for speech…'}
                                </div>
                            </div>
                        )}
                        {isProcessingAudio ? (
                            <button type="button" className="cpl-btn cpl-btn--violet" disabled>
                                <Loader2 size={15} className="lfm-spin" /> Processing audio…
                            </button>
                        ) : isRecording && !isRecordingPaused ? (
                            <button type="button" className="cpl-btn cpl-btn--amber" onClick={handlePauseAndReview}>
                                <Pause size={14} fill="currentColor" /> Pause and review
                            </button>
                        ) : null}
                    </div>
                )}
            </div>
        </>
    );

    const renderMcq = () => (
        <>
            <div className="cpl-box" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                <h5 style={{ color: '#4ade80', fontSize: '0.85rem' }}><HelpCircle size={15} /> Multiple choice quiz</h5>
                {activeMcqQuestions.map((q: MCQQuestion, qIdx: number) => (
                    <div key={q.id || qIdx} className="cpl-q">
                        <div className="cpl-q__text"><span>{qIdx + 1}.</span>{q.question}</div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                            {(q.options || []).map((opt: MCQOption, oIdx: number) => {
                                const isSelected = mcqAnswers[q.id || qIdx] === opt.id;
                                const isDisabled = isQuizPassed || isCurrentUnitDeadlineLocked;
                                return (
                                    <label key={opt.id || oIdx} className={`cpl-opt ${isSelected ? 'is-selected' : ''} ${isDisabled ? 'is-disabled' : ''}`}>
                                        <input
                                            type="radio"
                                            name={`mcq_${q.id || qIdx}`}
                                            value={opt.id}
                                            checked={isSelected}
                                            disabled={isDisabled}
                                            onChange={() => {
                                                if (!isDisabled) setMcqAnswers(prev => ({ ...prev, [q.id || qIdx]: opt.id }));
                                            }}
                                            style={{ margin: 0 }}
                                        />
                                        <span style={{ flex: 1 }}>{opt.text}</span>
                                    </label>
                                );
                            })}
                        </div>
                    </div>
                ))}
            </div>

            {!isQuizPassed && !isCurrentUnitDeadlineLocked && (
                <button
                    type="button"
                    className="cpl-btn cpl-btn--green"
                    style={{ alignSelf: 'flex-start' }}
                    onClick={() => {
                        const questions = activeMcqQuestions;
                        if (Object.keys(mcqAnswers).length < questions.length) {
                            setStatusModal({ type: 'warning', title: 'Incomplete Quiz', message: 'Please answer all questions before submitting.' });
                            return;
                        }
                        let correctCount = 0;
                        const responseDetails: string[] = [];
                        questions.forEach((q: MCQQuestion, idx: number) => {
                            const selectedOptId = mcqAnswers[q.id || idx];
                            const selectedOpt = q.options.find((o: MCQOption) => o.id === selectedOptId);
                            const isCorrect = selectedOpt?.isCorrect;
                            if (isCorrect) correctCount++;
                            responseDetails.push(`Q${idx + 1}: ${q.question} | Selected: "${selectedOpt ? selectedOpt.text : 'None'}" [${isCorrect ? 'Correct ✓' : 'Incorrect ✗'}]`);
                        });
                        const score = questions.length > 0 ? Math.round((correctCount / questions.length) * 100) : 0;
                        const passed = score >= 80;
                        const summaryText = `MCQ Submitted. Score: ${score}% (${correctCount}/${questions.length} correct).\n` + responseDetails.join('\n') + `\nResponses: ${JSON.stringify(mcqAnswers)}`;
                        handleCompleteVerificationCheck(summaryText, undefined, passed, score);
                    }}
                >
                    <Send size={14} /> Submit quiz answers
                </button>
            )}
        </>
    );

    const renderQuizView = () => (
        <section className="cov-panel cpl-gate" style={{ '--accent': isCurrentUnitDeadlineLocked ? '#dc2626' : gateAccent.color } as React.CSSProperties}>
            <div className="cpl-gate__head">
                <div>
                    <div className="cpl-gate__kicker">
                        <GateIcon size={15} /> {gateAccent.label}
                        {isQuizPassed && <span className="cov-chip cov-chip--done"><Check size={10} /> Cleared</span>}
                        {isCurrentUnitDeadlineLocked && <span className="cov-chip cov-chip--danger"><Lock size={10} /> Deadline passed</span>}
                        <button type="button" className="cov-chip cov-chip--formative" style={{ cursor: 'pointer' }} onClick={() => setShowAttemptDrawer(prev => !prev)}>
                            <History size={10} /> Attempt #{attemptsLabel} · {showAttemptDrawer ? 'hide history' : 'view history'}
                        </button>
                    </div>
                    <h2 className="cpl-gate__title">{currentActiveUnit.title}</h2>
                    <div className="cpl-gate__sub">
                        {isCurrentUnitDeadlineLocked
                            ? 'This knowledge check is closed for new submissions because the strict deadline has passed.'
                            : 'Complete the interactive check below to finish this stage.'}
                    </div>
                </div>

                <div className="cpl-gate__tools">
                    {timerRemaining !== null && hasBegunAttempt && !isQuizPassed && (
                        <span className={`cpl-timer ${isTimerUrgent ? 'is-urgent' : ''}`}>
                            <Timer size={14} /> {isTimerUrgent ? 'Urgent ' : ''}{formatTime(timerRemaining)}
                        </span>
                    )}
                    <button type="button" className="cpl-btn cpl-btn--ghost" onClick={() => setViewMode('lesson')}>
                        <ArrowLeft size={14} /> {isVideo ? 'Review video' : 'Back to lesson'}
                    </button>
                </div>
            </div>

            {showAttemptDrawer && renderAttemptHistory()}

            <div className="cpl-console">
                {/* BEGIN-ATTEMPT GATE */}
                {!isQuizPassed && !hasBegunAttempt && !isReviewingAudio ? (
                    isCurrentUnitDeadlineLocked ? (
                        <div className="cpl-box cpl-box--danger cpl-center animate-fade-in">
                            <div className="cpl-lock"><Lock size={24} /></div>
                            <h3 style={{ color: '#fecaca' }}>Deadline passed: submissions locked</h3>
                            <p style={{ color: '#fca5a5' }}>
                                {currentActiveUnit.deadlineLockReason || 'The due date has passed. You can still watch the video and review the study guide in read-only mode.'}
                            </p>
                            <div className="cpl-btnrow">
                                <button type="button" className="cpl-btn cpl-btn--ghost" onClick={() => setViewMode('lesson')}>
                                    <Eye size={14} /> Watch lesson (read-only)
                                </button>
                                {nextUnitPreview && (
                                    <button type="button" className="cpl-btn cpl-btn--green" onClick={(e) => handleNextLesson(e, true)}>
                                        Next lesson <ChevronRight size={14} />
                                    </button>
                                )}
                            </div>
                        </div>
                    ) : isQuizPendingReview ? (
                        <div className="cpl-box cpl-box--info cpl-center animate-fade-in">
                            <div className="cpl-lock cpl-lock--wait"><Timer size={24} /></div>
                            <h3 style={{ color: '#c7d2fe' }}>Submission under assessor review</h3>
                            <p style={{ color: '#cbd5e1' }}>
                                Your response has been recorded and submitted for grading. Re-recording is locked while an assessor reviews it. If it is marked Not Yet Competent, a retry unlocks automatically with the assessor's notes.
                            </p>
                        </div>
                    ) : (
                        <div className="cpl-box cpl-box--dashed cpl-center">
                            {isLatestAudioEmpty && (
                                <div className="cpl-box cpl-box--danger animate-fade-in" style={{ textAlign: 'left', width: '100%' }}>
                                    <strong style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 4 }}>
                                        <AlertTriangle size={14} /> Empty transcript detected
                                    </strong>
                                    Your audio was submitted but no speech was detected (or a default bypass answer was recorded). Check your microphone and try again.
                                </div>
                            )}

                            {hasFailedAttempts && (
                                <div className="cpl-box cpl-box--danger animate-fade-in" style={{ textAlign: 'left', width: '100%' }}>
                                    <strong style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                                        <AlertTriangle size={14} /> Attempt #{attemptHistory.length} needs re-submission
                                    </strong>
                                    {attemptHistory[attemptHistory.length - 1]?.facilitatorFeedback && (
                                        <div style={{ marginTop: 6 }}>
                                            <strong>Facilitator note:</strong> “{attemptHistory[attemptHistory.length - 1].facilitatorFeedback}”
                                        </div>
                                    )}
                                    <div style={{ marginTop: 6, fontSize: '0.8rem', color: '#f87171' }}>
                                        Review your previous response in the history log, then start attempt #{attemptHistory.length + 1}.
                                    </div>
                                </div>
                            )}

                            <h3>{attemptHistory.length > 0 ? `Ready for attempt #${attemptHistory.length + 1}?` : 'Ready to begin your attempt?'}</h3>
                            <p>
                                {checkType === 'oral_defense'
                                    ? 'Grant microphone permission to begin. The prompt and timer are revealed once recording starts.'
                                    : 'Once you begin, the timer starts and you must complete the check.'}
                            </p>

                            <div className="cpl-btnrow">
                                <button
                                    type="button"
                                    className="cpl-btn cpl-btn--green"
                                    style={{ padding: '11px 24px', fontSize: '0.9rem' }}
                                    onClick={checkType === 'oral_defense' ? handleStartOralDefense : handleBeginGenericAttempt}
                                    disabled={isKnowledgeCheckLocked || isQuizPendingReview || isQuizPassed}
                                >
                                    {checkType === 'oral_defense' ? <><Mic size={15} /> Grant access and begin</> : attemptHistory.length > 0 ? `Begin attempt #${attemptHistory.length + 1}` : 'Begin attempt'}
                                </button>

                                {attemptHistory.length > 0 && (
                                    hasLinkedAssessment && !formalAssessmentPassed ? (
                                        <button type="button" className="cpl-btn cpl-btn--violet" onClick={() => setViewMode('exam')}>
                                            Proceed to formal exam <ChevronRight size={14} />
                                        </button>
                                    ) : nextUnitPreview ? (
                                        <button type="button" className="cpl-btn cpl-btn--ghost" onClick={(e) => handleNextLesson(e, true)}>
                                            Continue to next lesson <ChevronRight size={14} />
                                        </button>
                                    ) : null
                                )}
                            </div>

                            {DEV_VERBOSE_LOGGING && !isCurrentUnitDeadlineLocked && (
                                <button type="button" className="cpl-btn cpl-btn--ghost" style={{ fontSize: '0.72rem' }} onClick={() => handleCompleteVerificationCheck('Bypassed via Debug')}>
                                    <Check size={13} /> Bypass check (debug)
                                </button>
                            )}
                        </div>
                    )
                ) : (
                    <>
                        {checkType === 'oral_defense' && renderOralDefense()}

                        {checkType === 'spot_the_bug' && (
                            <>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                                    <p style={{ margin: 0, fontSize: '0.88rem', color: '#cbd5e1' }}>{currentActiveUnit.interactiveCheck?.instructions}</p>
                                    <button type="button" className="cpl-btn cpl-btn--green" onClick={handleLaunchSandbox} disabled={isQuizPassed || isCurrentUnitDeadlineLocked}>
                                        <ExternalLink size={13} /> Launch IDE sandbox
                                    </button>
                                </div>
                                <div className="cpl-box cpl-box--dashed">
                                    {isQuizPassed ? 'Code repaired and verified.' : 'Open the IDE sandbox in its own window. Once you fix the bug and submit your code there, this check completes automatically.'}
                                </div>
                                {!isQuizPassed && !isCurrentUnitDeadlineLocked && (
                                    <button type="button" className="cpl-btn" style={{ alignSelf: 'flex-start', background: '#334155', borderColor: '#334155' }} onClick={() => handleCompleteVerificationCheck()}>
                                        <Check size={13} /> Bypass and mark submitted
                                    </button>
                                )}
                            </>
                        )}

                        {checkType === 'socratic_dialogue' && (
                            <>
                                <div className="cpl-box" style={{ color: '#fbbf24' }}>
                                    <Bot size={14} style={{ verticalAlign: '-2px' }} /> <strong>AI persona prompt:</strong> “{currentActiveUnit.interactiveCheck?.instructions}”
                                </div>
                                <textarea
                                    className="cpl-socratic"
                                    rows={4}
                                    placeholder={isQuizPassed ? 'Answer submitted.' : isCurrentUnitDeadlineLocked ? 'Submissions locked (deadline passed).' : 'Type your explanation to the AI assessor…'}
                                    value={socraticInput}
                                    onChange={e => setSocraticInput(e.target.value)}
                                    disabled={isQuizPassed || isCurrentUnitDeadlineLocked}
                                />
                                {!isQuizPassed && !isCurrentUnitDeadlineLocked && (
                                    <button type="button" className="cpl-btn cpl-btn--green" style={{ alignSelf: 'flex-start' }} onClick={() => handleCompleteVerificationCheck()}>
                                        <Send size={13} /> Send answer to AI assessor
                                    </button>
                                )}
                            </>
                        )}

                        {checkType === 'mcq' && renderMcq()}
                    </>
                )}

                {/* FOOTER ACTIONS */}
                <div className="cpl-gate__foot">
                    <div>
                        {hasFailedAttempts && !isQuizPassed && !isCurrentUnitDeadlineLocked && (
                            <small><AlertTriangle size={12} style={{ verticalAlign: '-2px' }} /> You can re-attempt this check or continue to the next stage.</small>
                        )}
                    </div>
                    <div className="cpl-btnrow">
                        {(isQuizPassed || attemptHistory.length > 0 || isCurrentUnitDeadlineLocked) && (
                            !noNextAndNoExam ? (
                                <button type="button" className="cpl-btn cpl-btn--violet" onClick={() => setViewMode('exam')}>
                                    {isQuizPassed ? 'Proceed to formal exam' : 'Continue to formal exam'} <ChevronRight size={14} />
                                </button>
                            ) : nextUnitPreview ? (
                                <button type="button" className="cpl-btn cpl-btn--green" onClick={(e) => handleNextLesson(e, true)}>
                                    {isQuizPassed ? 'Proceed to next lesson' : 'Continue to next lesson'} <ChevronRight size={14} />
                                </button>
                            ) : (
                                <button type="button" className="cpl-btn cpl-btn--ghost" onClick={onBackToOverview}>
                                    Return to course overview
                                </button>
                            )
                        )}
                    </div>
                </div>
            </div>
        </section>
    );

    const renderVideo = () => (
        <section className="cov-panel">
            <div className="cpl-video__head">
                <span className="cpl-video__title">
                    <Tv size={15} /> Video lesson
                    {isWatchRequirementMet && !isCurrentUnitDeadlineLocked && <span className="cov-chip cov-chip--done"><CheckCircle2 size={10} /> Completed</span>}
                    {isCurrentUnitDeadlineLocked && <span className="cov-chip cov-chip--danger"><Eye size={10} /> Watch only</span>}
                    {resumeTime && resumeTime > 0 && <span className="cov-chip cov-chip--warn"><RotateCcw size={10} /> Resumed at {formatTime(resumeTime)}</span>}
                    {currentWatchedMins > 0 && <span style={{ fontSize: '0.72rem', color: '#94a3b8', fontWeight: 500 }}>{currentWatchedMins}m watched</span>}
                </span>
                <span className="cpl-video__tools">
                    <button type="button" className={`cpl-hbtn ${autoNext ? 'is-on' : ''}`} onClick={toggleAutoNext} title="Automatically open the next lesson when the video ends">
                        Auto-next {autoNext ? 'on' : 'off'}
                    </button>
                    {currentActiveUnit.videoUrl && (
                        <>
                            {(resumeTime || isLessonCompleted || currentActiveUnit.isCompleted || maxWatchedSecondsRef.current > 0) && (
                                <button type="button" className="cpl-hbtn" onClick={handleRestartVideo} title="Restart from the beginning">
                                    <RotateCcw size={11} /> Restart
                                </button>
                            )}
                            <button type="button" className="cpl-hbtn" onClick={openPopoutPlayer} title="Open in a separate window if the video fails to load">
                                <ExternalLink size={11} /> Pop out
                            </button>
                        </>
                    )}
                    <span>{currentActiveUnit.estimatedMinutes} min</span>
                </span>
            </div>

            <div className="cpl-video__stage">
                {formattedVideoUrl ? (
                    <>
                        {(!isPlayerReady || isVideoBuffering) && (
                            <div className="cpl-overlay">
                                <div style={{ position: 'relative', width: 68, height: 68, display: 'grid', placeItems: 'center' }}>
                                    <div className="lfm-spin" style={{ position: 'absolute', inset: 0, borderRadius: '50%', border: '3px solid rgba(56,189,248,0.15)', borderTopColor: '#38bdf8' }} />
                                    <Tv size={26} color="#38bdf8" />
                                </div>
                                <div>
                                    <h4><Loader2 size={13} className="lfm-spin" /> {isVideoBuffering ? 'Buffering stream…' : 'Initializing video stream…'}</h4>
                                    <p>Preparing playback for {currentActiveUnit.title}</p>
                                </div>
                            </div>
                        )}

                        <MediaController style={{ width: '100%', aspectRatio: '16 / 9', position: 'absolute', top: 0, left: 0, background: '#000' }}>
                            <ReactPlayer
                                ref={playerRef}
                                slot="media"
                                src={formattedVideoUrl}
                                playing={isPlaying}
                                controls={false}
                                width="100%"
                                height="100%"
                                style={{ width: '100%', height: '100%', '--controls': 'none' } as React.CSSProperties}
                                config={{ youtube: { playerVars: { disablekb: 1, modestbranding: 1, rel: 0, controls: 0 } } }}
                                onReady={handlePlayerReady}
                                onStart={handleVideoPlay}
                                onPlay={handleVideoPlay}
                                onPause={handleVideoPause}
                                onEnded={handleVideoEnded}
                                onProgress={(e) => handlePlayerTimeUpdate(e)}
                                onTimeUpdate={(e) => handlePlayerTimeUpdate(e)}
                                onError={(err: any) => {
                                    console.warn('[ReactPlayer] Stream load error:', err);
                                    setIsPlayerReady(true);
                                    setIsVideoBuffering(false);
                                }}
                                onBuffer={() => setIsVideoBuffering(true)}
                                onBufferEnd={() => setIsVideoBuffering(false)}
                            />
                            <MediaControlBar>
                                <MediaPlayButton />
                                <MediaSeekBackwardButton seekOffset={10} />
                                <MediaSeekForwardButton seekOffset={10} />
                                <MediaTimeRange />
                                <MediaTimeDisplay showDuration />
                                <MediaMuteButton />
                                <MediaVolumeRange />
                                <MediaPlaybackRateButton />
                                <MediaFullscreenButton />
                            </MediaControlBar>
                        </MediaController>

                        {isAutoTransitioning && nextUnitPreview && (
                            <div className="cpl-overlay cpl-overlay--next animate-fade-in">
                                <Loader2 size={42} className="lfm-spin" style={{ color: '#cbd5e1' }} />
                                <div style={{ fontFamily: 'var(--font-heading)', fontSize: '1.15rem', fontWeight: 800, textTransform: 'uppercase' }}>
                                    Opening next lesson…
                                </div>
                                <div style={{ fontSize: '0.9rem', color: '#94a3b8', display: 'flex', alignItems: 'center', gap: 6 }}>
                                    <Tv size={14} /> {nextUnitPreview.title}
                                </div>
                            </div>
                        )}
                    </>
                ) : (
                    <div className="cpl-empty-video">
                        <Tv size={48} style={{ opacity: 0.4 }} />
                        Video stream unavailable
                    </div>
                )}
            </div>
        </section>
    );

    const renderReading = () => (
        <section className="cov-panel">
            <div className="cov-panel__head">
                <h2 className="cov-panel__title">
                    <FileText size={16} /> Reading guide
                    {isCurrentUnitDeadlineLocked && <span className="cov-chip cov-chip--danger">Read-only</span>}
                </h2>
                <span className="cov-count">{currentActiveUnit.estimatedMinutes} min read</span>
            </div>
            <div className="cpl-reading ql-editor" style={{ padding: 24 }}>
                <div dangerouslySetInnerHTML={{ __html: currentActiveUnit.contentHtml || '<p>Reading content loading…</p>' }} />
            </div>
        </section>
    );

    const renderFacilitators = () => facilitators.length > 0 && (
        <section className="cov-panel">
            <ul className="cov-people">
                {facilitators.map((inst, idx) => {
                    const displayName = inst.name || 'mLab Facilitator';
                    const initials = inst.initials || displayName.split(' ').map((n: string) => n[0]).join('').substring(0, 2).toUpperCase() || 'FC';
                    return (
                        <li key={(inst as any).id || `inst_${idx}`}>
                            <span className="cov-avatar">{initials}</span>
                            <span>
                                <small style={{ display: 'block', fontWeight: 700 }}>{idx === 0 ? 'Lead facilitator' : 'Co-facilitator'}</small>
                                <strong>{displayName}</strong>
                                <small>{inst.role || 'Course instructor'}</small>
                            </span>
                        </li>
                    );
                })}
            </ul>
        </section>
    );

    const renderTabs = () => (
        <section className="cov-panel">
            <div className="cpl-tabs" role="tablist">
                {LESSON_TABS.map(tab => {
                    const TabIcon = tab.icon;
                    return (
                        <button
                            key={tab.key}
                            type="button"
                            role="tab"
                            aria-selected={activeLessonTab === tab.key}
                            className={`cpl-tab ${activeLessonTab === tab.key ? 'is-active' : ''}`}
                            onClick={() => setActiveLessonTab(tab.key)}
                        >
                            <TabIcon size={14} /> {tab.label}
                        </button>
                    );
                })}
            </div>

            <div className="cpl-pane">
                {activeLessonTab === 'notes' && (
                    <>
                        <div className="cpl-pane__head">
                            <span>Your personal workspace</span>
                            <button type="button" className="cpl-textlink" onClick={handleSaveNotes} disabled={isSavingNotes || isNotesLoading} style={{ color: noteSavedFeedback ? 'var(--mlab-green-dark)' : undefined }}>
                                {isSavingNotes ? 'Saving…' : noteSavedFeedback ? '✓ Saved' : 'Save note'}
                            </button>
                        </div>
                        {isNotesLoading ? (
                            <div className="cpl-state"><Loader2 size={16} className="lfm-spin" /> Fetching your notes…</div>
                        ) : (
                            <textarea
                                className="cpl-textarea"
                                value={learnerNotes}
                                onChange={(e) => setLearnerNotes(e.target.value)}
                                placeholder="Type your notes while you learn. They are private to you."
                            />
                        )}
                    </>
                )}

                {activeLessonTab === 'comments' && (
                    <>
                        <div className="cpl-scroll" style={{ flex: 1 }}>
                            {comments.length === 0 ? (
                                <div className="cpl-state">No comments yet for this timeline. Start the discussion.</div>
                            ) : comments.map(comment => (
                                <div key={comment.id} className="cpl-msg">
                                    <div className="cpl-msg__avatar">{comment.userInitials}</div>
                                    <div className="cpl-msg__body">
                                        <div className="cpl-msg__top">
                                            <strong>{comment.userName}</strong>
                                            <span>{comment.createdAt?.toDate ? moment(comment.createdAt.toDate()).format('DD MMM YYYY') : 'Just now'}</span>
                                        </div>
                                        {comment.text}
                                    </div>
                                </div>
                            ))}
                        </div>
                        <div className="cpl-composer">
                            <div className="cpl-msg__avatar cpl-msg__avatar--me">YOU</div>
                            <input
                                type="text"
                                className="cpl-input"
                                placeholder="Ask a question or leave a comment…"
                                value={newComment}
                                onChange={(e) => setNewComment(e.target.value)}
                                onKeyDown={(e) => e.key === 'Enter' && handlePostComment()}
                                disabled={isPostingComment}
                            />
                            <button type="button" className="cpl-btn" onClick={handlePostComment} disabled={isPostingComment || !newComment.trim()} aria-label="Post comment">
                                {isPostingComment ? <Loader2 size={14} className="lfm-spin" /> : <Send size={14} />}
                            </button>
                        </div>
                    </>
                )}

                {activeLessonTab === 'qa' && (
                    <>
                        {qaViewMode === 'list' && (
                            <>
                                <div className="cpl-pane__head">
                                    <span>Lesson discussion ({questions.length})</span>
                                    <button type="button" className="cpl-btn" onClick={() => setQaViewMode('ask')}><Plus size={14} /> Ask question</button>
                                </div>
                                <div className="cpl-scroll">
                                    {questions.length === 0 ? (
                                        <div className="cpl-state"><HelpCircle size={28} style={{ opacity: 0.4 }} /> Have a question about this lesson? Be the first to ask.</div>
                                    ) : questions.map(q => (
                                        <div
                                            key={q.id}
                                            className="cpl-row"
                                            role="button"
                                            tabIndex={0}
                                            onClick={() => { setSelectedQuestion(q); setShowMockAiAnswer(false); setQaViewMode('detail'); }}
                                            onKeyDown={(e) => {
                                                if (e.key === 'Enter') { setSelectedQuestion(q); setShowMockAiAnswer(false); setQaViewMode('detail'); }
                                            }}
                                        >
                                            <div className="cpl-row__main">
                                                <div className="cpl-row__title" style={{ whiteSpace: 'normal' }}>{q.title}</div>
                                                <div className="cpl-row__sub">
                                                    Asked by <strong>{q.userName}</strong> · {q.createdAt?.toDate ? moment(q.createdAt.toDate()).format('DD MMM YYYY') : 'Recently'}
                                                </div>
                                            </div>
                                            <span className={`cpl-qcount ${(q.answersCount || 0) > 0 ? 'has' : ''}`}>{q.answersCount || 0} answers</span>
                                        </div>
                                    ))}
                                </div>
                            </>
                        )}

                        {qaViewMode === 'ask' && (
                            <>
                                <div className="cpl-pane__head">
                                    <span>Draft your question</span>
                                    <button type="button" className="cpl-textlink" style={{ color: 'var(--cov-muted)' }} onClick={() => setQaViewMode('list')}>Cancel</button>
                                </div>
                                <div>
                                    <label className="cpl-label">Question title</label>
                                    <input
                                        type="text"
                                        className="cpl-input"
                                        placeholder="e.g. How does useEffect cleanup work here?"
                                        value={questionTitle}
                                        onChange={(e) => setQuestionTitle(e.target.value)}
                                    />
                                </div>
                                <div>
                                    <label className="cpl-label">Details and code snippets</label>
                                    <ReactQuill
                                        theme="snow"
                                        value={questionBody}
                                        onChange={setQuestionTitleBody}
                                        modules={QUILL_QA_MODULES}
                                        placeholder="Provide context, error messages, or code samples…"
                                        style={{ height: '180px', marginBottom: '44px', background: '#fff' }}
                                    />
                                </div>
                                <button
                                    type="button"
                                    className="cpl-btn cpl-btn--green"
                                    style={{ alignSelf: 'flex-end' }}
                                    onClick={handlePostQuestion}
                                    disabled={isSubmittingQA || !questionTitle.trim() || !questionBody.trim()}
                                >
                                    {isSubmittingQA ? <Loader2 size={14} className="lfm-spin" /> : <Send size={14} />} Submit question
                                </button>
                            </>
                        )}

                        {qaViewMode === 'detail' && selectedQuestion && (
                            <div className="cpl-scroll" style={{ maxHeight: 460 }}>
                                <div className="cpl-pane__head">
                                    <button
                                        type="button"
                                        className="cpl-textlink"
                                        style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
                                        onClick={() => { setSelectedQuestion(null); setShowMockAiAnswer(false); setQaViewMode('list'); }}
                                    >
                                        <ArrowLeft size={13} /> Back
                                    </button>
                                    {!showMockAiAnswer && (
                                        <button type="button" className="cpl-btn cpl-btn--ghost" style={{ color: '#6d28d9', borderColor: '#c4b5fd' }} onClick={handleTriggerMockAi} disabled={isAiThinking}>
                                            {isAiThinking ? <><Loader2 size={13} className="lfm-spin" /> Analyzing…</> : <><Zap size={13} /> Ask AI assistant</>}
                                        </button>
                                    )}
                                </div>

                                <div className="cpl-msg__body">
                                    <div style={{ fontSize: '1rem', fontWeight: 800, color: 'var(--cov-ink)', marginBottom: 6 }}>{selectedQuestion.title}</div>
                                    <div className="cpl-row__sub" style={{ marginBottom: 12 }}>
                                        Asked by <strong>{selectedQuestion.userName}</strong> · {selectedQuestion.createdAt?.toDate ? moment(selectedQuestion.createdAt.toDate()).format('DD MMM YYYY') : 'Recently'}
                                    </div>
                                    <QuillHTMLViewer html={selectedQuestion.contentHtml} />
                                </div>

                                <div className="cpl-pane__head" style={{ marginTop: 4 }}>
                                    <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}><MessageCircle size={14} /> Answers ({questionAnswers.length})</span>
                                </div>

                                {showMockAiAnswer && (
                                    <div className="cpl-answer cpl-answer--ai">
                                        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8, fontSize: '0.8rem', fontWeight: 800 }}>
                                            <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}><Bot size={14} /> mLab AI assistant</span>
                                            <span style={{ color: '#8b5cf6' }}>Instant reply</span>
                                        </div>
                                        <p style={{ margin: '0 0 8px' }}>Hi <strong>{selectedQuestion.userName}</strong>, it looks like you are asking about <strong>{selectedQuestion.title}</strong>.</p>
                                        <div style={{ background: '#ede9fe', border: '1px dashed #c4b5fd', padding: 10, marginBottom: 8, fontFamily: 'monospace', fontSize: '0.78rem' }}>
                                            // Interactive code execution block
                                        </div>
                                        <p style={{ margin: 0 }}>Does this resolve your issue? A human facilitator has also been notified.</p>
                                    </div>
                                )}

                                {questionAnswers.length === 0 && !showMockAiAnswer ? (
                                    <div style={{ fontSize: '0.85rem', color: '#94a3b8', fontStyle: 'italic' }}>No replies posted yet.</div>
                                ) : questionAnswers.map(ans => (
                                    <div key={ans.id} className="cpl-answer">
                                        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6, fontSize: '0.8rem' }}>
                                            <strong style={{ color: 'var(--cov-ink)' }}>{ans.userName}</strong>
                                            <span style={{ color: 'var(--cov-muted)' }}>{ans.createdAt?.toDate ? moment(ans.createdAt.toDate()).format('DD MMM YYYY') : 'Just now'}</span>
                                        </div>
                                        <QuillHTMLViewer html={ans.contentHtml} />
                                    </div>
                                ))}

                                <div style={{ paddingTop: 14, borderTop: '1px solid var(--cov-line-soft)' }}>
                                    <label className="cpl-label">Post your reply or solution</label>
                                    <ReactQuill
                                        theme="snow"
                                        value={answerBody}
                                        onChange={setAnswerBody}
                                        modules={QUILL_QA_MODULES}
                                        placeholder="Type your response here…"
                                        style={{ height: '120px', marginBottom: '44px', background: '#fff' }}
                                    />
                                    <button type="button" className="cpl-btn" onClick={handlePostAnswer} disabled={isSubmittingQA || !answerBody.trim()}>
                                        {isSubmittingQA ? <Loader2 size={14} className="lfm-spin" /> : <Send size={14} />} Post reply
                                    </button>
                                </div>
                            </div>
                        )}
                    </>
                )}

                {activeLessonTab === 'attachments' && (
                    <>
                        <div className="cpl-pane__head"><span>Lesson and course resources ({allAttachments.length})</span></div>
                        {allAttachments.length === 0 ? (
                            <div className="cpl-state" style={{ flex: 1 }}>
                                <Paperclip size={28} style={{ opacity: 0.4 }} /> No attachments for this lesson or course timeline.
                            </div>
                        ) : (
                            <div className="cpl-scroll">
                                {allAttachments.map((att, idx) => {
                                    const ext = (att.fileType || att.name?.split('.').pop() || 'file').toLowerCase();
                                    const isSheet = ['xls', 'xlsx', 'csv'].includes(ext);
                                    const isCode = ['js', 'ts', 'jsx', 'tsx', 'py', 'json', 'zip'].includes(ext);
                                    return (
                                        <a key={att.id || idx} className="cpl-row" href={att.url} target="_blank" rel="noopener noreferrer">
                                            <span className={`cpl-row__icon ${isSheet ? 'cpl-row__icon--sheet' : isCode ? 'cpl-row__icon--code' : ''}`}>
                                                {isSheet ? <FileSpreadsheet size={18} /> : isCode ? <FileCode size={18} /> : <FileText size={18} />}
                                            </span>
                                            <span className="cpl-row__main">
                                                <div className="cpl-row__title">{att.name}</div>
                                                {att.description && <div className="cpl-row__sub">{att.description}</div>}
                                                <div className="cpl-row__sub">{ext.toUpperCase()} · {att.fileSize ? `${(att.fileSize / 1024 / 1024).toFixed(2)} MB` : 'Downloadable file'}</div>
                                            </span>
                                            <span className="cpl-row__go"><Download size={12} /> Download</span>
                                        </a>
                                    );
                                })}
                            </div>
                        )}
                    </>
                )}

                {activeLessonTab === 'related' && (
                    <>
                        <div className="cpl-pane__head"><span>Supplemental resources</span></div>
                        {!currentActiveUnit.relatedLinks || currentActiveUnit.relatedLinks.length === 0 ? (
                            <div className="cpl-state" style={{ flex: 1 }}>
                                <Sparkles size={28} style={{ opacity: 0.4 }} /> No supplemental resources have been added to this lesson yet.
                            </div>
                        ) : (
                            <div className="cpl-scroll">
                                {currentActiveUnit.relatedLinks.map((link, idx) => {
                                    let domain = 'External link';
                                    try { domain = new URL(link.url).hostname.replace('www.', ''); } catch (e) { }
                                    return (
                                        <a key={idx} className="cpl-row" href={link.url} target="_blank" rel="noopener noreferrer">
                                            <span className="cpl-row__icon"><ExternalLink size={16} /></span>
                                            <span className="cpl-row__main">
                                                <div className="cpl-row__title">{link.title || 'Supplemental resource'}</div>
                                                <div className="cpl-row__sub">{link.type || 'Resource'} · {domain}</div>
                                            </span>
                                        </a>
                                    );
                                })}
                            </div>
                        )}
                    </>
                )}
            </div>
        </section>
    );

    const renderSidebar = () => (
        <aside className="cov-aside">
            <section className="cov-panel">
                <div className="cov-panel__head" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <h2 className="cov-panel__title" style={{ fontSize: '0.85rem' }}>{selectedCourse.title}</h2>
                    {activeContentVersion && (
                        <span className="cov-chip cov-chip--formative" style={{ flexShrink: 0 }}>
                            {activeContentVersion}
                        </span>
                    )}
                </div>
                <div className="cov-panel__body">
                    {(courseStartDate || courseEndDate) && (
                        <div className="cpl-datebar">
                            <span><Calendar size={12} style={{ verticalAlign: '-2px' }} /> {courseStartDate ? moment(courseStartDate).format('DD MMM YY') : 'Start'} → {courseEndDate ? moment(courseEndDate).format('DD MMM YY') : 'End'}</span>
                            <span className={`cov-chip ${enforceStrictDeadline ? 'cov-chip--danger' : 'cov-chip--formative'}`}>
                                {!isCourseTimeBound ? 'Self-paced' : enforceStrictDeadline ? 'Strict deadlines' : 'Scheduled'}
                            </span>
                        </div>
                    )}

                    <div className="cpl-progress-top">
                        <span>Course progress</span>
                        <strong>{completedCountForLabel} of {totalForProgress} lessons</strong>
                    </div>
                    <SegBar done={dynamicCompletedCount} total={totalForProgress} />

                    {isCourseComplete && (
                        <div style={{ marginTop: 14, paddingTop: 12, borderTop: '1px solid var(--cov-line-soft)' }}>
                            {learnerCertificate ? (
                                <button type="button" className="cpl-btn cpl-btn--green" style={{ width: '100%' }} onClick={() => setIsCertModalOpen(true)}>
                                    <Award size={14} /> View certificate
                                </button>
                            ) : isSearchingCert ? (
                                <div style={{ fontSize: '0.8rem', color: '#0284c7', fontWeight: 700, display: 'flex', alignItems: 'center', gap: 6 }}>
                                    <Loader2 size={13} className="lfm-spin" /> Verifying certificate records…
                                </div>
                            ) : null}
                        </div>
                    )}
                </div>
            </section>

            {nestedSyllabus.map((mainGroup, mainIdx) => {
                const hasSelectedUnitMain = mainGroup.subGroups.some(sg => sg.units.some(u => u.id === currentActiveUnit.id) || (sg.dayCheckpoint && `synthetic_${sg.title}` === currentActiveUnit.id));
                const isMainOpen = expandedMainGroups[mainGroup.title] !== undefined ? expandedMainGroups[mainGroup.title] : hasSelectedUnitMain;
                const capstoneId = `synthetic_${mainGroup.title.replace(/\s+/g, '_')}`;

                return (
                    <div key={mainGroup.title} className="cpl-mod">
                        <button
                            type="button"
                            className={`cpl-mod__head ${hasSelectedUnitMain ? 'is-current' : ''}`}
                            onClick={() => setExpandedMainGroups(prev => ({ ...prev, [mainGroup.title]: !isMainOpen }))}
                            aria-expanded={isMainOpen}
                        >
                            <span>
                                <small>Module {String(mainIdx + 1).padStart(2, '0')}</small>
                                <strong>{mainGroup.title}</strong>
                            </span>
                            <span className="cpl-mod__side">
                                {mainGroup.completedUnits}/{mainGroup.totalUnits}
                                <ChevronDown size={15} style={{ transform: isMainOpen ? 'rotate(180deg)' : 'none', transition: 'transform 0.2s ease' }} />
                            </span>
                        </button>

                        {isMainOpen && (
                            <div className="cpl-mod__body">
                                {mainGroup.subGroups.map(subGroup => {
                                    const subKey = `${mainGroup.title}__${subGroup.title}`;
                                    const hasSelectedUnitSub = subGroup.units.some(u => u.id === currentActiveUnit.id) || Boolean(subGroup.dayCheckpoint && `synthetic_${subGroup.title}` === currentActiveUnit.id);
                                    const isSubOpen = expandedSubGroups[subKey] !== undefined ? expandedSubGroups[subKey] : hasSelectedUnitSub;
                                    const subDone = subGroup.units.filter(u => u.isCompleted).length;
                                    const topicId = `synthetic_${subGroup.title.replace(/\s+/g, '_')}`;

                                    return (
                                        <div key={subKey} className="cpl-sub">
                                            <button
                                                type="button"
                                                className={`cpl-sub__head ${hasSelectedUnitSub ? 'is-current' : ''}`}
                                                onClick={() => setExpandedSubGroups(prev => ({ ...prev, [subKey]: !isSubOpen }))}
                                                aria-expanded={isSubOpen}
                                            >
                                                <span><Bookmark size={12} /> {subGroup.title}</span>
                                                <span style={{ color: 'var(--cov-muted)', fontSize: '0.72rem' }}>
                                                    {subDone}/{subGroup.units.length}
                                                    <ChevronDown size={14} style={{ transform: isSubOpen ? 'rotate(180deg)' : 'none', transition: 'transform 0.2s ease' }} />
                                                </span>
                                            </button>

                                            {isSubOpen && (
                                                <div>
                                                    {subGroup.units.map(u => {
                                                        const isCurrent = u.id === currentActiveUnit.id;
                                                        const isClickable = isCurrent || unlockedUnitIds.has(u.id);
                                                        const isUnitWatchOnly = Boolean(u.isDeadlineLocked);
                                                        const unitAssessment = getUnitLinkedAssessmentId(u);
                                                        const unitMeta = getAssessmentMeta(selectedCourse, u);
                                                        const hasUnitQuiz = Boolean(u.interactiveCheck?.checkType && u.interactiveCheck.checkType !== 'none');

                                                        return (
                                                            <div
                                                                key={u.id}
                                                                className={`cpl-item ${isCurrent ? 'is-current' : ''} ${isUnitWatchOnly ? 'is-watch' : ''} ${!isClickable ? 'is-locked' : ''}`}
                                                                title={isUnitWatchOnly ? u.deadlineLockReason : undefined}
                                                                role="button"
                                                                tabIndex={isClickable ? 0 : -1}
                                                                aria-disabled={!isClickable}
                                                                onClick={() => { if (isClickable) handleSelectUnitWrapper(u); }}
                                                                onKeyDown={(e) => { if (isClickable && e.key === 'Enter') handleSelectUnitWrapper(u); }}
                                                            >
                                                                <div className="cpl-item__main">
                                                                    {u.isCompleted ? <CheckCircle2 size={15} color="#15803d" style={{ flex: 'none' }} />
                                                                        : !isClickable ? <Lock size={13} color="#94a3b8" style={{ flex: 'none' }} />
                                                                            : isUnitWatchOnly ? <Eye size={13} color="#dc2626" style={{ flex: 'none' }} />
                                                                                : isCurrent ? <Pause size={13} color="var(--mlab-blue)" style={{ flex: 'none' }} />
                                                                                    : <span className="cpl-dot" />}

                                                                    <div style={{ minWidth: 0, flex: 1 }}>
                                                                        <div className="cpl-item__title">{u.title}</div>
                                                                        {isCourseTimeBound && u.dueDate && (
                                                                            <div className={`cpl-item__due ${u.isCompleted ? 'is-done' : u.isOverdue ? 'is-late' : ''}`}>
                                                                                Due {moment(u.dueDate).format('DD MMM')}
                                                                                {isUnitWatchOnly ? ' · Watch only' : u.isOverdue && !u.isCompleted ? ' · Past due' : ''}
                                                                            </div>
                                                                        )}
                                                                    </div>

                                                                    {hasUnitQuiz && (
                                                                        <Tooltip content={isUnitWatchOnly ? 'Knowledge check locked (deadline passed)' : 'Includes a knowledge check'} placement="top">
                                                                            <span className={`cov-chip ${isUnitWatchOnly ? 'cov-chip--danger' : 'cov-chip--quiz'}`}>
                                                                                {isUnitWatchOnly ? <Lock size={9} /> : <Zap size={9} />} Quiz
                                                                            </span>
                                                                        </Tooltip>
                                                                    )}
                                                                    {Boolean(unitAssessment) && (
                                                                        <Tooltip content={`Includes ${unitMeta.title}`} placement="top">
                                                                            <span className="cov-chip cov-chip--official"><Award size={9} /> {unitMeta.badge}</span>
                                                                        </Tooltip>
                                                                    )}
                                                                </div>
                                                                <span className="cpl-item__min">{u.estimatedMinutes}m</span>
                                                            </div>
                                                        );
                                                    })}

                                                    {subGroup.dayCheckpoint && (
                                                        <button
                                                            type="button"
                                                            className={`cpl-gateitem ${currentActiveUnit.id === topicId ? 'is-current' : ''} ${!subGroup.isDayComplete ? 'is-off' : ''}`}
                                                            onClick={() => {
                                                                if (subGroup.isDayComplete && subGroup.dayCheckpoint) {
                                                                    handleSelectUnitWrapper(generateSyntheticQuizUnit(`${subGroup.title} Assessment`, subGroup.dayCheckpoint, false));
                                                                }
                                                            }}
                                                        >
                                                            {subGroup.isDayComplete ? <Sparkles size={14} color="#f59e0b" /> : <Lock size={13} />}
                                                            Topic assessment
                                                        </button>
                                                    )}
                                                </div>
                                            )}
                                        </div>
                                    );
                                })}

                                {mainGroup.sprintCheckpoint && (
                                    <button
                                        type="button"
                                        className={`cpl-gateitem is-capstone ${currentActiveUnit.id === capstoneId ? 'is-current' : ''} ${!mainGroup.isComplete ? 'is-off' : ''}`}
                                        onClick={() => {
                                            if (mainGroup.isComplete && mainGroup.sprintCheckpoint) {
                                                handleSelectUnitWrapper(generateSyntheticQuizUnit(`${mainGroup.title} Capstone`, mainGroup.sprintCheckpoint, false));
                                            }
                                        }}
                                    >
                                        {mainGroup.isComplete ? <Award size={15} color="#9333ea" /> : <Lock size={13} />}
                                        Module capstone gate
                                    </button>
                                )}
                            </div>
                        )}
                    </div>
                );
            })}
        </aside>
    );

    /* ---------- final render ---------- */

    return (
        <div className="cov cpl-root animate-fade-in">

            {isCertModalOpen && learnerCertificate && <CertificateModal certificate={learnerCertificate} onClose={() => setIsCertModalOpen(false)} />}

            {statusModal && createPortal(
                <StatusModal
                    type={statusModal.type}
                    title={statusModal.title}
                    message={statusModal.message}
                    onClose={() => setStatusModal(null)}
                    confirmText="Got It"
                />,
                document.body
            )}

            {showGateCelebration && (
                <div className="cpl-toast" role="status">
                    <PartyPopper size={20} />
                    <div>
                        <strong>Milestone cleared</strong>
                        <span>Assessment requirement verified</span>
                    </div>
                </div>
            )}

            {/* BREADCRUMB + ACTIONS */}
            <nav className="cov-crumbs" aria-label="Breadcrumb" style={{ flexWrap: 'wrap' }}>
                <button type="button" onClick={onBackToOverview}><ArrowLeft size={15} /> Overview</button>
                <ChevronRight size={14} />
                <span style={{ whiteSpace: 'nowrap' }}>{selectedCourse.title}</span>
                <ChevronRight size={14} />
                <span className="cov-crumbs__current">{currentActiveUnit.title}</span>

                <div className="cpl-actions">
                    {dueLabelDate && (
                        <span className={`cov-chip ${isCurrentUnitDeadlineLocked ? 'cov-chip--danger' : isLate ? 'cov-chip--warn' : 'cov-chip--formative'}`}>
                            <Calendar size={11} /> Due {moment(dueLabelDate).format('DD MMM YYYY')}{isCurrentUnitDeadlineLocked ? ' · locked' : ''}
                        </span>
                    )}
                    <button type="button" className={`cpl-iconbtn ${isBookmarked ? 'is-on' : ''}`} onClick={handleToggleBookmark} disabled={isBookmarking} title="Bookmark this lesson">
                        <Bookmark size={15} fill={isBookmarked ? 'currentColor' : 'none'} /> {isBookmarked ? 'Bookmarked' : 'Bookmark'}
                    </button>
                    <button type="button" className="cpl-iconbtn" onClick={handleShare} title="Share lesson link">
                        <Share2 size={15} /> {shareCopied ? 'Link copied' : 'Share'}
                    </button>
                </div>
            </nav>

            {(selectedCourse.tags || []).length > 0 && (
                <div className="cpl-meta">
                    {(selectedCourse.tags || []).map(tag => (
                        <span key={tag} className="cov-chip">#{tag.replace(/\s+/g, '').toLowerCase()}</span>
                    ))}
                </div>
            )}

            {/* READ-ONLY BANNER */}
            {isCurrentUnitDeadlineLocked && (
                <div className="cov-alert cpl-alert">
                    <div>
                        <AlertTriangle size={18} color="#dc2626" />
                        <span>
                            <strong>Deadline passed, read-only review.</strong>{' '}
                            {currentActiveUnit.deadlineLockReason || 'You can still watch the video and study the guide, but quizzes and assessment submissions are locked.'}
                        </span>
                    </div>
                    {nextUnitPreview && (
                        <button type="button" className="cpl-btn" onClick={(e) => handleNextLesson(e, true)}>
                            Next lesson <ChevronRight size={14} />
                        </button>
                    )}
                </div>
            )}

            {renderRoadmap()}

            <div className="cov-layout" style={currentViewMode !== 'lesson' ? { gridTemplateColumns: '1fr' } : undefined}>
                <div className="cov-main">
                    {currentViewMode === 'exam' && hasLinkedAssessment && renderAssessmentWorkspace()}
                    {currentViewMode === 'quiz' && hasInteractiveCheck && renderQuizView()}

                    {currentViewMode === 'lesson' && (
                        <>
                            {currentActiveUnit.unitType === 'video' && renderVideo()}
                            {currentActiveUnit.unitType === 'reading' && renderReading()}

                            <LearningFlow
                                stages={learningFlowStages}
                                statuses={learningFlowStatuses}
                                selected={learningFlowSelectedIndex}
                                onSelect={handleLearningFlowSelect}
                                onAction={handleLearningFlowAction}
                            />

                            {renderFacilitators()}
                            {renderTabs()}
                        </>
                    )}
                </div>

                {currentViewMode === 'lesson' && renderSidebar()}
            </div>
        </div>
    );
};

export default CoursePlayerView;
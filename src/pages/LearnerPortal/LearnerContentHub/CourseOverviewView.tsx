// src/pages/LearnerPortal/LearnerContentHub/CourseOverviewView.tsx

import React, { useState, useMemo, useEffect } from 'react';
import { createPortal } from 'react-dom';
import moment from 'moment';
import {
    ArrowLeft, Play, Sparkles, Clock, CheckCircle2, ChevronDown, ChevronRight, Check,
    Layers, BarChart3, Users, Calendar, Award, Zap, GraduationCap,
    Bookmark, Lock, X, ExternalLink, PartyPopper, Download, Loader2,
    ShieldCheck, ClipboardCheck, Eye, AlertTriangle
} from 'lucide-react';
import {
    CourseIllustrationGraphic, getThemeStyles,
    type CoursePackage,
    type LearnerUnitProgress
} from './types';
import { QuillHTMLViewer } from '../../../components/common/QuillHTMLViewer/QuillHTMLViewer';
import Tooltip from '../../../components/common/Tooltip/Tooltip';

import { auth, db } from '../../../lib/firebase';
import { doc, collection, query, where, onSnapshot, getDocs } from 'firebase/firestore';
import type { RunScheduleEntry } from '../../../types/content.types';
import './LearnerContentHub.css';

interface CertificateData {
    id?: string;
    courseName?: string;
    pdfUrl: string;
    [key: string]: unknown;
}

interface CertificateModalProps {
    certificate: CertificateData;
    onClose: () => void;
}

interface FlexibleTimeBoundConfig {
    isTimeBound?: boolean;
    startDate?: string | null;
    endDate?: string | null;
    enforceStrictDeadline?: boolean;
}

type PacingBreakdownItem = { moduleOrSprintTitle?: string; title?: string; targetDate?: string; targetHours?: number };

type SecamStructure = Array<{
    title?: string;
    sprintCheckpoint?: Record<string, unknown>;
    days?: Array<{ title?: string; dayCheckpoint?: Record<string, unknown>;[key: string]: unknown }>;
    [key: string]: unknown;
}>;

interface ExtendedCoursePackage extends Omit<
    CoursePackage,
    'startDate' | 'endDate' | 'applicationStartDate' | 'applicationEndDate' | 'timeBoundConfig'
> {
    allowedProgressKeys?: string[];
    checkpointScope?: 'per_lesson' | 'per_day' | 'per_sprint';
    allowFreeNavigation?: boolean;
    navigationMode?: 'free' | 'sequential';
    timeBoundConfig?: FlexibleTimeBoundConfig | CoursePackage['timeBoundConfig'];
    generatedSchedule?: RunScheduleEntry[];
    enforceStrictDeadline?: boolean;
    cohortIds?: string[];
    startDate?: string | null;
    endDate?: string | null;
    applicationStartDate?: string | null;
    applicationEndDate?: string | null;
    secamStructure?: SecamStructure;
    checkpointMetadata?: {
        checkpointScope?: 'per_lesson' | 'per_day' | 'per_sprint';
        allowFreeNavigation?: boolean;
        timeBoundConfig?: FlexibleTimeBoundConfig;
        secamStructure?: SecamStructure;
        qctoModuleCheckpoints?: Record<string, Record<string, unknown>>;
        qctoTopicCheckpoints?: Record<string, Record<string, unknown>>;
        previewVideoUrl?: string;
        materialIncludes?: string[];
        pacingScheduleBreakdown?: PacingBreakdownItem[];
        [key: string]: unknown;
    };
    timelineStartDate?: string | null;
    runStartDate?: string | null;
    timelineEndDate?: string | null;
    runEndDate?: string | null;
    contentVersion?: string;
    currentVersion?: string;
    pacingScheduleBreakdown?: PacingBreakdownItem[];
    [key: string]: unknown;
}

type BaseLearnerUnitWithoutGates = Omit<LearnerUnitProgress, 'assessmentGates'>;

interface ExtendedLearnerUnitProgress extends BaseLearnerUnitWithoutGates {
    progressPercent?: number;
    watchPercentage?: number;
    linkedAssessmentId?: string | null;
    unlinkedPolicy?: 'soft_gate' | 'hard_gate';
    dueDate?: string;
    isOverdue?: boolean;
    isDeadlineLocked?: boolean;
    isReadOnlyReview?: boolean;
    deadlineLockReason?: string;
    assessmentGates?: {
        formative?: { enabled?: boolean; assessmentId?: string | null; requirePassToUnlockSummative?: boolean };
        summative?: { enabled?: boolean; assessmentId?: string | null; unlockNextOn?: 'submission' | 'grading' };
        other?: { enabled?: boolean; assessmentId?: string | null; unlockNextOn?: 'submission' | 'grading' };
    };
    [key: string]: unknown;
}

interface DirectTimelineData {
    contentVersion?: string;
    currentVersion?: string;
    timeBoundConfig?: FlexibleTimeBoundConfig;
    generatedSchedule?: RunScheduleEntry[];
    cohortIds?: string[];
    cohortId?: string;
    startDate?: string | null;
    endDate?: string | null;
    applicationStartDate?: string | null;
    applicationEndDate?: string | null;
    pacingScheduleBreakdown?: PacingBreakdownItem[];
    checkpointMetadata?: {
        checkpointScope?: 'per_lesson' | 'per_day' | 'per_sprint';
        pacingScheduleBreakdown?: PacingBreakdownItem[];
        [key: string]: unknown;
    };
    [key: string]: unknown;
}

interface CourseOverviewViewProps {
    selectedCourse: CoursePackage;
    courseUnits: LearnerUnitProgress[];
    groupedSyllabus?: Record<string, LearnerUnitProgress[]>;
    minutesToNextMilestone: number;
    onBackToCatalog: () => void;
    onStartOrResume: () => void;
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

const getEmbedVideoUrl = (url?: string | null): string | null => {
    if (!url) return null;
    try {
        const cleanUrl = url.trim();

        if (cleanUrl.includes('youtube.com') || cleanUrl.includes('youtu.be')) {
            const sanitizedId = extractYouTubeId(cleanUrl)?.replace(/[^a-zA-Z0-9_-]/g, '');
            if (sanitizedId && sanitizedId.length >= 10) {
                return `https://www.youtube.com/embed/${sanitizedId}?controls=0&rel=0&autoplay=1&modestbranding=1`;
            }
        }

        if (cleanUrl.includes('vimeo.com')) {
            let videoId = '';
            let hash = '';

            const unlistedMatch = cleanUrl.match(/vimeo\.com\/(\d+)\/([a-zA-Z0-9]+)/);
            if (unlistedMatch) {
                videoId = unlistedMatch[1];
                hash = unlistedMatch[2];
            } else if (cleanUrl.includes('player.vimeo.com/video/')) {
                const parts = cleanUrl.split('player.vimeo.com/video/')[1]?.split('?')[0]?.split('/');
                videoId = parts[0] || '';
                const searchParams = new URLSearchParams(cleanUrl.split('?')[1] || '');
                hash = searchParams.get('h') || parts[1] || '';
            } else {
                const match = cleanUrl.match(/(?:vimeo\.com\/)(?:channels\/(?:\w+\/)?|groups\/[^\/]*\/videos\/|album\/\d+\/video\/|video\/|manage\/videos\/)?(\d+)/);
                if (match && match[1]) {
                    videoId = match[1];
                }
            }

            if (videoId) {
                return `https://player.vimeo.com/video/${videoId}?controls=0&autopause=0${hash ? `&h=${hash}` : ''}&autoplay=1`;
            }
        }

        return cleanUrl;
    } catch (e) {
        return url;
    }
};

/* ───────────── unit helpers ───────────── */

const unitHasQuiz = (u: LearnerUnitProgress) =>
    Boolean(u.interactiveCheck?.checkType && (u.interactiveCheck.checkType as string) !== 'none');

const unitHasFormative = (u: LearnerUnitProgress) => {
    const g = (u as ExtendedLearnerUnitProgress).assessmentGates;
    return Boolean(g?.formative?.enabled && g?.formative?.assessmentId);
};

const unitHasSummative = (u: LearnerUnitProgress) => {
    const ext = u as ExtendedLearnerUnitProgress;
    return Boolean((ext.assessmentGates?.summative?.enabled && ext.assessmentGates?.summative?.assessmentId) || ext.linkedAssessmentId);
};

const unitHasOther = (u: LearnerUnitProgress) => {
    const g = (u as ExtendedLearnerUnitProgress).assessmentGates;
    return Boolean(g?.other?.enabled && g?.other?.assessmentId);
};

const countGates = (units: LearnerUnitProgress[]) => ({
    quiz: units.filter(unitHasQuiz).length,
    formative: units.filter(unitHasFormative).length,
    official: units.filter(unitHasSummative).length,
    task: units.filter(unitHasOther).length
});

const unitFraction = (u: LearnerUnitProgress) => {
    if (u.isCompleted) return 1;
    const ext = u as ExtendedLearnerUnitProgress;
    return Math.max(0, ext.progressPercent ?? ext.watchPercentage ?? 0) / 100;
};

/* ───────────── small presentational pieces ───────────── */

const GateChips: React.FC<{ quiz: number; formative: number; official: number; task: number; compact?: boolean }> = ({
    quiz, formative, official, task, compact
}) => {
    const label = (n: number, one: string, many: string) => (compact ? one : `${n} ${n > 1 ? many : one}`);
    return (
        <>
            {quiz > 0 && (
                <span className="cov-chip cov-chip--quiz" title="Interactive knowledge check">
                    <Sparkles size={10} /> {label(quiz, 'Quiz', 'Quizzes')}
                </span>
            )}
            {formative > 0 && (
                <span className="cov-chip cov-chip--formative" title="Linked formative assessment">
                    <ShieldCheck size={10} /> {label(formative, 'Formative', 'Formative')}
                </span>
            )}
            {official > 0 && (
                <span className="cov-chip cov-chip--official" title="Linked official summative assessment">
                    <Award size={10} /> {label(official, 'Official', 'Official')}
                </span>
            )}
            {task > 0 && (
                <span className="cov-chip cov-chip--task" title="Linked capstone project or task">
                    <ClipboardCheck size={10} /> {label(task, 'Task', 'Tasks')}
                </span>
            )}
        </>
    );
};

const MAX_SEGMENTS = 30;

/** Chevron-segmented progress (supports fractional completion); solid bar for very long courses. */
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

const CertificateModal: React.FC<CertificateModalProps> = ({ certificate, onClose }) => {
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

export const CourseOverviewView: React.FC<CourseOverviewViewProps> = ({
    selectedCourse,
    courseUnits = [],
    groupedSyllabus: _groupedSyllabus = {},
    minutesToNextMilestone = 0,
    onBackToCatalog,
    onStartOrResume,
    onSelectUnit
}) => {
    const [isAboutExpanded, setIsAboutExpanded] = useState(false);
    const [isPreviewPlaying, setIsPreviewPlaying] = useState(false);

    const [collapsedMainKeys, setCollapsedMainKeys] = useState<Set<string>>(new Set());
    const [collapsedSubKeys, setCollapsedSubKeys] = useState<Set<string>>(new Set());

    const [enrichedCourseUnits, setEnrichedCourseUnits] = useState<LearnerUnitProgress[]>(courseUnits);

    const [learnerCertificate, setLearnerCertificate] = useState<CertificateData | null>(null);
    const [isCertModalOpen, setIsCertModalOpen] = useState(false);
    const [isSearchingCert, setIsSearchingCert] = useState(false);

    const [directTimelineData, setDirectTimelineData] = useState<DirectTimelineData | null>(null);

    const targetInstanceId = useMemo(() => getCourseInstanceId(selectedCourse), [selectedCourse]);

    const [assessmentDueDatesMap, setAssessmentDueDatesMap] = useState(() => new Map());

    useEffect(() => {
        const ids = new Set<string>();
        courseUnits.forEach(u => {
            const ext = u as ExtendedLearnerUnitProgress;
            if (ext.linkedAssessmentId) ids.add(String(ext.linkedAssessmentId).trim());
            if (ext.assessmentGates?.summative?.assessmentId) ids.add(String(ext.assessmentGates.summative.assessmentId).trim());
            if (ext.assessmentGates?.formative?.assessmentId) ids.add(String(ext.assessmentGates.formative.assessmentId).trim());
            if (ext.assessmentGates?.other?.assessmentId) ids.add(String(ext.assessmentGates.other.assessmentId).trim());
        });

        const uniqueIds = Array.from(ids).filter(Boolean);
        if (uniqueIds.length === 0) {
            setAssessmentDueDatesMap(new Map());
            return;
        }

        const unsubs = uniqueIds.map(assId =>
            onSnapshot(
                doc(db, 'assessments', assId),
                (snap) => {
                    setAssessmentDueDatesMap(prev => {
                        const next = new Map(prev);
                        if (!snap.exists()) {
                            next.delete(assId);
                            return next;
                        }
                        const data = snap.data();
                        const rawDue = data.dueDate || data.closeDate || data.endDate || null;
                        if (!rawDue) {
                            next.delete(assId);
                            return next;
                        }
                        const parsed = rawDue?.toDate
                            ? moment(rawDue.toDate()).format('YYYY-MM-DD')
                            : moment(rawDue).format('YYYY-MM-DD');
                        if (moment(parsed).isValid()) {
                            next.set(assId, parsed);
                        } else {
                            next.delete(assId);
                        }
                        return next;
                    });
                },
                (err) => {
                    console.warn('[CourseOverviewView] Assessment dueDate listener notice:', err.message);
                }
            )
        );

        return () => unsubs.forEach(u => u());
    }, [courseUnits]);

    const theme = getThemeStyles(selectedCourse.themeColor, selectedCourse.framework);
    const accentColor = selectedCourse.themeColor || theme.borderTopColor || '#94c73d';

    // 1. Live real-time listener for cohort_runs timeline, schedule, and strict deadline rules
    useEffect(() => {
        if (!targetInstanceId) return;

        let unsubFallback: (() => void) | null = null;
        const runRef = doc(db, 'cohort_runs', targetInstanceId);

        const unsubRun = onSnapshot(
            runRef,
            (snap) => {
                if (snap.exists()) {
                    setDirectTimelineData(snap.data() as DirectTimelineData);
                } else if (!unsubFallback && selectedCourse.id) {
                    const containerRef = doc(db, 'content_containers', selectedCourse.id);
                    unsubFallback = onSnapshot(containerRef, (cSnap) => {
                        if (cSnap.exists()) {
                            setDirectTimelineData(cSnap.data() as DirectTimelineData);
                        }
                    });
                }
            },
            (err) => {
                console.warn('[Direct Firebase Timeline] Listener notice:', err.message);
            }
        );

        return () => {
            unsubRun();
            if (unsubFallback) unsubFallback();
        };
    }, [targetInstanceId, selectedCourse.id]);

    // 2. Real-time progress snapshot
    useEffect(() => {
        const currentUser = auth.currentUser;
        if (!currentUser?.uid || !selectedCourse) {
            setEnrichedCourseUnits(courseUnits.map(u => ({ ...u, isCompleted: false, progressPercent: 0, watchPercentage: 0 })));
            return;
        }

        const extCourse = selectedCourse as ExtendedCoursePackage;
        const targetKeys = extCourse.allowedProgressKeys || [targetInstanceId];

        const q = query(
            collection(db, 'learner_content_progress'),
            where('userId', '==', currentUser.uid),
            where('containerId', 'in', targetKeys)
        );

        const unsubscribe = onSnapshot(q, (snapshot) => {
            const progressMap = new Map<string, { isCompleted?: boolean; watchPct?: number }>();
            snapshot.docs.forEach(d => {
                const data = d.data();
                progressMap.set(data.unitId as string, data);
            });

            setEnrichedCourseUnits(courseUnits.map(unit => {
                const prog = progressMap.get(unit.id);
                if (prog) {
                    return {
                        ...unit,
                        isCompleted: Boolean(prog.isCompleted),
                        progressPercent: prog.watchPct || 0,
                        watchPercentage: prog.watchPct || 0,
                    };
                }
                return {
                    ...unit,
                    isCompleted: false,
                    progressPercent: 0,
                    watchPercentage: 0,
                };
            }));
        }, (error) => {
            console.warn('[OverviewProgress] Query notice:', error.message);
        });

        return () => unsubscribe();
    }, [courseUnits, selectedCourse, targetInstanceId]);

    const extCourse = selectedCourse as ExtendedCoursePackage;
    const timeConfig: FlexibleTimeBoundConfig =
        directTimelineData?.timeBoundConfig ||
        (extCourse.timeBoundConfig as FlexibleTimeBoundConfig | undefined) ||
        extCourse.checkpointMetadata?.timeBoundConfig ||
        {};

    const startDateVal = (timeConfig.startDate ||
        directTimelineData?.startDate ||
        selectedCourse.startDate ||
        extCourse.timelineStartDate ||
        extCourse.runStartDate ||
        undefined) as string | undefined;

    const endDateVal = (timeConfig.endDate ||
        directTimelineData?.endDate ||
        selectedCourse.endDate ||
        extCourse.timelineEndDate ||
        extCourse.runEndDate ||
        undefined) as string | undefined;

    const isTimeBoundVal = timeConfig.isTimeBound !== undefined
        ? Boolean(timeConfig.isTimeBound)
        : Boolean(startDateVal || endDateVal);

    const enforceStrictDeadlineVal = isTimeBoundVal && (
        timeConfig.enforceStrictDeadline ?? extCourse.enforceStrictDeadline ?? true
    );

    const pacingModelVal = isTimeBoundVal ? 'cohort_scheduled' : 'individual_self_paced';
    const activeVersionLabel =
        directTimelineData?.contentVersion ||
        directTimelineData?.currentVersion ||
        extCourse.contentVersion ||
        extCourse.currentVersion ||
        null;

    const generatedScheduleMap = useMemo(() => {
        const map = new Map<string, string>();
        const rawSchedule: RunScheduleEntry[] =
            directTimelineData?.generatedSchedule ||
            extCourse.generatedSchedule ||
            [];
        rawSchedule.forEach(entry => {
            if (entry?.unitId && entry?.dueDate) {
                map.set(entry.unitId, entry.dueDate);
            }
        });
        return map;
    }, [directTimelineData?.generatedSchedule, extCourse.generatedSchedule]);

    const isBeforeCourseStart = useMemo(() => {
        if (!isTimeBoundVal || !startDateVal) return false;
        const startM = moment(startDateVal).startOf('day');
        return startM.isValid() && moment().startOf('day').isBefore(startM, 'day');
    }, [isTimeBoundVal, startDateVal]);

    const isCourseBatchExpired = useMemo(() => {
        if (!isTimeBoundVal || !endDateVal) return false;
        const endM = moment(endDateVal).endOf('day');
        return endM.isValid() && moment().startOf('day').isAfter(endM, 'day');
    }, [isTimeBoundVal, endDateVal]);

    // 3. Dynamic prerequisite gating + strict deadline read-only enforcement
    const gatedCourseUnits = useMemo((): ExtendedLearnerUnitProgress[] => {
        const sorted = [...enrichedCourseUnits].sort((a, b) => (a.orderIndex || 0) - (b.orderIndex || 0));
        const todayMoment = moment().startOf('day');

        const scope = directTimelineData?.checkpointMetadata?.checkpointScope ||
            extCourse.checkpointScope ||
            extCourse.checkpointMetadata?.checkpointScope ||
            'per_lesson';

        const allowFreeNav = extCourse.allowFreeNavigation === true ||
            extCourse.checkpointMetadata?.allowFreeNavigation === true ||
            extCourse.navigationMode === 'free';

        let activeLockEnforced = false;

        return sorted.map((unit, index) => {
            const extUnit = unit as ExtendedLearnerUnitProgress;
            const linkedAssId =
                extUnit.assessmentGates?.summative?.assessmentId ||
                extUnit.linkedAssessmentId ||
                extUnit.assessmentGates?.formative?.assessmentId ||
                extUnit.assessmentGates?.other?.assessmentId ||
                '';
            const assDueDate = linkedAssId ? assessmentDueDatesMap.get(String(linkedAssId).trim()) : undefined;

            const unitDueDate = generatedScheduleMap.get(unit.id) || extUnit.dueDate || assDueDate;
            const dueMoment = unitDueDate ? moment(unitDueDate).startOf('day') : null;
            const assDueMoment = assDueDate ? moment(assDueDate).startOf('day') : null;

            const isPastUnitDue = Boolean(
                (isTimeBoundVal || assDueDate) &&
                !unit.isCompleted &&
                ((dueMoment && dueMoment.isValid() && todayMoment.isAfter(dueMoment, 'day')) ||
                    (assDueMoment && assDueMoment.isValid() && todayMoment.isAfter(assDueMoment, 'day')))
            );

            const isOverdue = isPastUnitDue || (isCourseBatchExpired && !unit.isCompleted);
            const isDeadlineLocked = (enforceStrictDeadlineVal || Boolean(assDueDate && isTimeBoundVal)) && isOverdue;

            const effectivePassedDate = assDueMoment && assDueMoment.isValid() && todayMoment.isAfter(assDueMoment, 'day')
                ? assDueDate
                : unitDueDate;

            const deadlineLockReason = isDeadlineLocked
                ? effectivePassedDate && isPastUnitDue
                    ? `Due date (${moment(effectivePassedDate).format('DD MMM YYYY')}) has passed. Read-only mode: watching is allowed, but submissions & quizzes are locked.`
                    : `Batch end date (${moment(endDateVal).format('DD MMM YYYY')}) has passed. Read-only mode: watching is allowed, but submissions & quizzes are locked.`
                : undefined;

            const isPreStartLocked = Boolean(enforceStrictDeadlineVal && isBeforeCourseStart && !unit.isCompleted);
            const isLocked = isPreStartLocked || activeLockEnforced;

            const gates = extUnit.assessmentGates;
            const isExplicitGate = unit.isRequiredForNextUnit === true;

            const hasFormativeGate = Boolean(gates?.formative?.enabled && gates?.formative?.assessmentId);
            const hasSummativeGate = Boolean((gates?.summative?.enabled && gates?.summative?.assessmentId) || extUnit.linkedAssessmentId);
            const hasOtherGate = Boolean(gates?.other?.enabled && gates?.other?.assessmentId);
            const hasAssessmentGate = hasFormativeGate || hasSummativeGate || hasOtherGate;

            const hasInteractiveQuiz = Boolean(
                unit.interactiveCheck?.checkType &&
                (unit.interactiveCheck.checkType as string) !== 'none'
            );

            let shouldTriggerLock = false;

            if (!unit.isCompleted && !isDeadlineLocked) {
                if (!allowFreeNav) {
                    shouldTriggerLock = true;
                } else if (scope === 'per_lesson') {
                    shouldTriggerLock = isExplicitGate || hasAssessmentGate || hasInteractiveQuiz;
                } else if (scope === 'per_day') {
                    const nextUnit = sorted[index + 1];
                    const isLastInDay = nextUnit && (
                        nextUnit.dayOrLessonTitle !== unit.dayOrLessonTitle ||
                        nextUnit.topicId !== unit.topicId
                    );
                    shouldTriggerLock = isExplicitGate || hasAssessmentGate || Boolean(isLastInDay);
                } else if (scope === 'per_sprint') {
                    const nextUnit = sorted[index + 1];
                    const isLastInSprint = nextUnit && (
                        nextUnit.sprintTitle !== unit.sprintTitle ||
                        nextUnit.moduleCode !== unit.moduleCode
                    );
                    shouldTriggerLock = isExplicitGate || hasAssessmentGate || Boolean(isLastInSprint);
                }
            }

            if (shouldTriggerLock) {
                activeLockEnforced = true;
            }

            return {
                ...extUnit,
                dueDate: unitDueDate,
                isOverdue,
                isDeadlineLocked,
                isReadOnlyReview: isDeadlineLocked,
                deadlineLockReason,
                isLocked
            };
        });
    }, [
        enrichedCourseUnits,
        directTimelineData,
        extCourse,
        generatedScheduleMap,
        assessmentDueDatesMap,
        isTimeBoundVal,
        enforceStrictDeadlineVal,
        isBeforeCourseStart,
        isCourseBatchExpired,
        endDateVal
    ]);

    const overdueSummary = useMemo(() => ({
        overdueCount: gatedCourseUnits.filter(u => u.isOverdue).length,
        lockedCount: gatedCourseUnits.filter(u => u.isDeadlineLocked).length
    }), [gatedCourseUnits]);

    const dynamicCompletedCount = useMemo(
        () => gatedCourseUnits.reduce((sum, u: any) => sum + unitFraction(u), 0),
        [gatedCourseUnits]
    );

    const hasCourseProgress = dynamicCompletedCount > 0;

    const isCourseComplete = useMemo(() => {
        const total = selectedCourse.totalUnitsCount || gatedCourseUnits.length;
        const fullCompletedCount = gatedCourseUnits.filter(u => u.isCompleted).length;
        return total > 0 && fullCompletedCount >= total;
    }, [gatedCourseUnits, selectedCourse.totalUnitsCount]);

    useEffect(() => {
        const currentUser = auth.currentUser;
        if (isCourseComplete && currentUser && !learnerCertificate) {
            setIsSearchingCert(true);

            const extCourse = selectedCourse as ExtendedCoursePackage;
            const targetKeys = extCourse.allowedProgressKeys || [targetInstanceId];

            const fetchCertificate = async () => {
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
    }, [isCourseComplete, selectedCourse, learnerCertificate, targetInstanceId]);

    const toggleMainKey = (key: string) => {
        setCollapsedMainKeys(prev => {
            const next = new Set(prev);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            return next;
        });
    };

    const toggleSubKey = (key: string) => {
        setCollapsedSubKeys(prev => {
            const next = new Set(prev);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            return next;
        });
    };

    const handleOverviewUnitSelect = (unit: LearnerUnitProgress) => {
        if (unit.isLocked) return;

        const url = new URL(window.location.href);
        url.searchParams.set('hubView', 'player');
        url.searchParams.set('unitId', unit.id);
        url.searchParams.set('courseId', selectedCourse.id);
        const extCrs = selectedCourse as ExtendedCoursePackage;
        if (extCrs.cohortRunId) url.searchParams.set('cohortRunId', extCrs.cohortRunId);
        if (extCrs.timelineId) url.searchParams.set('timelineId', extCrs.timelineId);
        const extUnit = unit as ExtendedLearnerUnitProgress;
        if (extUnit.isReadOnlyReview || extUnit.isDeadlineLocked) {
            url.searchParams.set('readOnlyReview', 'true');
        } else {
            url.searchParams.delete('readOnlyReview');
        }
        window.history.replaceState({}, '', url.toString());

        onSelectUnit(unit);
    };

    const handleStartOrResumeFromOverview = () => {
        const url = new URL(window.location.href);
        url.searchParams.set('hubView', 'player');
        url.searchParams.set('courseId', selectedCourse.id);
        const extCrs = selectedCourse as ExtendedCoursePackage;
        if (extCrs.cohortRunId) url.searchParams.set('cohortRunId', extCrs.cohortRunId);
        if (extCrs.timelineId) url.searchParams.set('timelineId', extCrs.timelineId);
        window.history.replaceState({}, '', url.toString());

        onStartOrResume();
    };

    const previewVideoUrl = selectedCourse.previewVideoUrl || extCourse.checkpointMetadata?.previewVideoUrl || null;

    const openPopoutPlayer = (videoUrl: string) => {
        const cleanUrl = videoUrl.trim();
        const embedUrl = getEmbedVideoUrl(cleanUrl);

        if (!embedUrl) {
            if (cleanUrl.includes('vimeo.com')) window.open(cleanUrl, '_blank');
            return;
        }

        const width = 880;
        const height = 500;
        const left = (window.innerWidth - width) / 2;
        const top = (window.innerHeight - height) / 2;
        window.open(
            embedUrl,
            '_blank',
            `width=${width},height=${height},top=${top},left=${left},resizable=yes,scrollbars=no,status=no`
        );
    };

    const targetAudienceList = selectedCourse.targetAudience || [];
    const requirementsList = selectedCourse.requirements || extCourse.prerequisites || [];
    const learningOutcomesList = selectedCourse.whatYouWillLearn || [];
    const instructorsList = selectedCourse.instructors || [];

    const rawMaterials = selectedCourse.materialIncludes || extCourse.checkpointMetadata?.materialIncludes;
    const materialsList = (Array.isArray(rawMaterials) && rawMaterials.length > 0)
        ? rawMaterials
        : [
            `${selectedCourse.estimatedTotalHours || 0} Hours Total Learning Content`,
            'Downloadable Lab Guides & Starter Code',
            'Interactive AI Peer Reviews & Quizzes',
            'Verified Certificate of Completion'
        ];

    const pacingScheduleBreakdownVal = useMemo(() => {
        const raw = directTimelineData?.pacingScheduleBreakdown ||
            directTimelineData?.checkpointMetadata?.pacingScheduleBreakdown ||
            extCourse.pacingScheduleBreakdown ||
            extCourse.checkpointMetadata?.pacingScheduleBreakdown ||
            [];
        return Array.isArray(raw) ? raw : [];
    }, [directTimelineData, extCourse]);

    // Where "today" sits between the batch start and end dates
    const timelineTrack = useMemo(() => {
        if (!startDateVal || !endDateVal) return null;
        const s = moment(startDateVal).startOf('day');
        const e = moment(endDateVal).endOf('day');
        if (!s.isValid() || !e.isValid() || !e.isAfter(s)) return null;
        const today = moment().startOf('day');
        const totalDays = e.diff(s, 'days');
        const pct = Math.max(0, Math.min(100, (today.diff(s, 'days') / totalDays) * 100));
        let label: string;
        if (today.isBefore(s, 'day')) {
            const n = s.diff(today, 'days');
            label = `Starts in ${n} day${n === 1 ? '' : 's'}`;
        } else if (today.isAfter(e, 'day')) {
            label = 'Batch ended';
        } else {
            const n = e.diff(today, 'days');
            label = n === 0 ? 'Ends today' : `${n} day${n === 1 ? '' : 's'} left`;
        }
        return { pct, label };
    }, [startDateVal, endDateVal]);

    const nestedSyllabus = useMemo(() => {
        const isSecam = selectedCourse.framework === 'secam';
        const sortedUnits = [...gatedCourseUnits].sort((a, b) => (a.orderIndex || 0) - (b.orderIndex || 0));
        const mainGroupMap = new Map<string, Map<string, LearnerUnitProgress[]>>();

        const secamMeta = extCourse.secamStructure || extCourse.checkpointMetadata?.secamStructure;
        if (isSecam && Array.isArray(secamMeta) && secamMeta.length > 0) {
            secamMeta.forEach((sprint) => {
                if (sprint.title) {
                    const subMap = new Map<string, LearnerUnitProgress[]>();
                    if (Array.isArray(sprint.days)) {
                        sprint.days.forEach((day) => {
                            if (day.title) {
                                subMap.set(day.title, []);
                            }
                        });
                    }
                    mainGroupMap.set(sprint.title, subMap);
                }
            });
        }

        sortedUnits.forEach((unit: any) => {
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

            if (!mainGroupMap.has(mainKey)) {
                mainGroupMap.set(mainKey, new Map());
            }
            const subMap = mainGroupMap.get(mainKey)!;

            if (!subMap.has(subKey)) {
                subMap.set(subKey, []);
            }
            subMap.get(subKey)!.push(unit);
        });

        return Array.from(mainGroupMap.entries())
            .map(([mainTitle, subMap]) => {
                const subGroups = Array.from(subMap.entries())
                    .map(([subTitle, units]) => {
                        const sortedSubUnits = units.sort((a, b) => (a.orderIndex || 0) - (b.orderIndex || 0));
                        return {
                            title: subTitle,
                            units: sortedSubUnits,
                            gates: countGates(sortedSubUnits)
                        };
                    })
                    .filter(sg => sg.units.length > 0);

                const allGroupUnits = subGroups.flatMap(sg => sg.units);
                const fullCompletedCount = allGroupUnits.filter(u => u.isCompleted).length;

                return {
                    title: mainTitle,
                    subGroups,
                    totalUnits: allGroupUnits.length,
                    completedUnits: fullCompletedCount,
                    completedFraction: allGroupUnits.reduce((sum, u) => sum + unitFraction(u), 0),
                    gates: countGates(allGroupUnits),
                    isComplete: allGroupUnits.length > 0 && fullCompletedCount === allGroupUnits.length
                };
            })
            .filter(mg => mg.subGroups.length > 0);
    }, [gatedCourseUnits, selectedCourse, extCourse]);

    const isSecam = selectedCourse.framework === 'secam';
    const totalForProgress = selectedCourse.totalUnitsCount || gatedCourseUnits.length;
    const overallPct = totalForProgress > 0
        ? Math.min(100, Math.round((dynamicCompletedCount / totalForProgress) * 100))
        : 0;

    /* ───────────── lesson row ───────────── */

    const renderLesson = (raw: LearnerUnitProgress) => {
        const u: any = raw as ExtendedLearnerUnitProgress;
        const pct = u.isCompleted ? 100 : Math.min(100, Math.max(0, u.progressPercent ?? u.watchPercentage ?? 0));
        const hasStartedUnit = pct > 0 && pct < 100;
        const isClickable = !u.isLocked;
        const isReadOnly = Boolean(u.isDeadlineLocked);

        const rowClass = [
            'cov-lesson',
            u.isCompleted ? 'is-done' : '',
            u.isLocked ? 'is-locked' : '',
            !u.isCompleted && u.isOverdue && !u.isLocked ? 'is-late' : ''
        ].filter(Boolean).join(' ');

        const stop = (fn: () => void) => (e: React.MouseEvent) => {
            e.stopPropagation();
            fn();
        };

        return (
            <div
                key={u.id}
                className={rowClass}
                role="button"
                tabIndex={isClickable ? 0 : -1}
                aria-disabled={!isClickable}
                title={u.isLocked ? 'Complete the preceding required lessons to unlock this one.' : undefined}
                onClick={() => { if (isClickable) handleOverviewUnitSelect(u); }}
                onKeyDown={(e) => {
                    if (isClickable && e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                        e.preventDefault();
                        handleOverviewUnitSelect(u);
                    }
                }}
            >
                <div className={`cov-node ${u.isCompleted ? 'cov-node--done' : u.isLocked ? 'cov-node--locked' : ''}`}>
                    {u.isCompleted ? <Check size={15} /> : u.isLocked ? <Lock size={13} /> : u.orderIndex}
                </div>

                <div style={{ minWidth: 0 }}>
                    <div className="cov-lesson__title">
                        <span>{u.title}</span>
                        {isReadOnly && (
                            <span className="cov-chip cov-chip--danger" title={u.deadlineLockReason}>
                                <Lock size={9} /> Watch only
                            </span>
                        )}
                        {!isReadOnly && u.isOverdue && (
                            <span className="cov-chip cov-chip--warn"><AlertTriangle size={9} /> Past due</span>
                        )}
                        <GateChips
                            compact
                            quiz={unitHasQuiz(u) ? 1 : 0}
                            formative={unitHasFormative(u) ? 1 : 0}
                            official={unitHasSummative(u) ? 1 : 0}
                            task={unitHasOther(u) ? 1 : 0}
                        />
                    </div>
                    <div className="cov-lesson__meta">
                        <b>{u.unitType}</b>
                        <span>{u.estimatedMinutes} min</span>
                        {u.dueDate && !u.isCompleted && (
                            <span className="cov-lesson__due"><Calendar size={11} /> Due {moment(u.dueDate).format('DD MMM')}</span>
                        )}
                    </div>
                </div>

                {!u.isLocked ? (
                    <div className="cov-lesson__prog">
                        <div className="cov-solid"><div style={{ width: `${pct}%`, background: u.isCompleted ? 'var(--mlab-green-dark)' : undefined }} /></div>
                        <span className={`cov-lesson__pct ${u.isCompleted ? 'is-done' : hasStartedUnit ? 'is-active' : ''}`}>
                            {Math.floor(pct)}%
                        </span>
                    </div>
                ) : <div />}

                <div>
                    {u.isCompleted ? (
                        <span className="cov-chip cov-chip--done"><Check size={10} /> Done</span>
                    ) : u.isLocked ? (
                        <span className="cov-chip cov-chip--locked"><Lock size={10} /> Locked</span>
                    ) : isReadOnly ? (
                        <button type="button" className="cov-act cov-act--watch" onClick={stop(() => handleOverviewUnitSelect(u))}>
                            <Eye size={12} /> Watch
                        </button>
                    ) : hasStartedUnit ? (
                        <button type="button" className="cov-act cov-act--resume" onClick={stop(() => handleOverviewUnitSelect(u))}>
                            Resume
                        </button>
                    ) : (
                        <button type="button" className="cov-act" onClick={stop(() => handleOverviewUnitSelect(u))}>
                            Start
                        </button>
                    )}
                </div>
            </div>
        );
    };

    /* ───────────── render ───────────── */

    return (
        <div className="cov animate-fade-in" style={{ '--accent': accentColor } as React.CSSProperties}>

            {isCertModalOpen && learnerCertificate && (
                <CertificateModal certificate={learnerCertificate} onClose={() => setIsCertModalOpen(false)} />
            )}

            {/* BREADCRUMB */}
            <nav className="cov-crumbs" aria-label="Breadcrumb">
                <Tooltip content="Return to the course catalog." placement="right">
                    <button type="button" onClick={onBackToCatalog}>
                        <ArrowLeft size={15} /> Catalog
                    </button>
                </Tooltip>
                <ChevronRight size={14} />
                <span className="cov-crumbs__current">{selectedCourse.title}</span>
            </nav>

            {/* HERO */}
            <section className={`cov-hero ${isCourseComplete ? 'cov-hero--done' : ''}`}>
                <div className="cov-hero__info">
                    <div className="cov-hero__kicker">
                        <span>{isCourseComplete ? 'Course completed' : isSecam ? 'SECAM Agile Bootcamp' : 'QCTO Qualification'}</span>
                        {selectedCourse.referenceId && <span className="cov-hero__ref">Ref: {selectedCourse.referenceId}</span>}
                        {activeVersionLabel && <span className="cov-hero__ref">{activeVersionLabel}</span>}
                    </div>

                    <h1 className="cov-hero__title">{selectedCourse.title}</h1>

                    {isCourseComplete ? (
                        <>
                            <p className="cov-hero__lede">
                                You have completed every module and assessment in this course. Your competency has been verified.
                            </p>
                            <div className="cov-hero__actions">
                                {learnerCertificate ? (
                                    <Tooltip content="Open and download your official PDF certificate." placement="top">
                                        <button type="button" className="cov-btn cov-btn--gold" onClick={() => setIsCertModalOpen(true)}>
                                            <Award size={16} /> View certificate
                                        </button>
                                    </Tooltip>
                                ) : isSearchingCert ? (
                                    <span className="cov-hero__note">
                                        <Loader2 size={14} className="lfm-spin" /> Generating your certificate…
                                    </span>
                                ) : (
                                    <span className="cov-hero__note">
                                        <CheckCircle2 size={14} /> Completion logged. External qualifications can take longer to issue.
                                    </span>
                                )}
                                <PartyPopper size={28} color="rgba(255,255,255,0.35)" />
                            </div>
                        </>
                    ) : (
                        <>
                            <div className="cov-hero__facts">
                                <span><BarChart3 size={14} /> <span style={{ textTransform: 'capitalize' }}>{selectedCourse.level || 'Beginner'}</span></span>
                                <span><Clock size={14} /> {selectedCourse.estimatedTotalHours || 0}h total</span>
                                <span><Users size={14} /> {(selectedCourse.enrolledCount || 0).toLocaleString()} enrolled</span>
                            </div>

                            <div className="cov-hero__progress">
                                <div className="cov-hero__progress-head">
                                    <span>{Math.floor(dynamicCompletedCount)} of {totalForProgress} lessons</span>
                                    <strong>{overallPct}%</strong>
                                </div>
                                <SegBar done={dynamicCompletedCount} total={totalForProgress} />
                            </div>

                            <div className="cov-hero__actions">
                                <Tooltip content={hasCourseProgress ? 'Continue with your next uncompleted lesson.' : 'Start lesson 1 in the course player.'} placement="top">
                                    <button type="button" className="cov-btn" onClick={handleStartOrResumeFromOverview}>
                                        <Play size={16} fill="currentColor" />
                                        {hasCourseProgress ? 'Resume lesson' : 'Begin course'}
                                    </button>
                                </Tooltip>
                                {minutesToNextMilestone > 0 && (
                                    <span className="cov-hero__hint">
                                        <Clock size={14} /> About {minutesToNextMilestone} min to your next milestone
                                    </span>
                                )}
                            </div>
                        </>
                    )}
                </div>

                <div className="cov-hero__media">
                    {isPreviewPlaying && previewVideoUrl ? (
                        <>
                            <iframe
                                className="cov-media__frame"
                                src={getEmbedVideoUrl(previewVideoUrl) || ''}
                                title="Course preview trailer"
                                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
                            />
                            <div className="cov-media__tools">
                                <Tooltip content="Open the preview in its own window." placement="bottom">
                                    <button type="button" onClick={() => openPopoutPlayer(previewVideoUrl)}>
                                        <ExternalLink size={12} /> Pop out
                                    </button>
                                </Tooltip>
                                <Tooltip content="Close the trailer" placement="bottom">
                                    <button type="button" onClick={() => setIsPreviewPlaying(false)}>
                                        <X size={13} /> Close
                                    </button>
                                </Tooltip>
                            </div>
                        </>
                    ) : (
                        <button
                            type="button"
                            className={`cov-media ${previewVideoUrl ? 'cov-media--play' : ''}`}
                            style={{ background: theme.gradient }}
                            onClick={() => { if (previewVideoUrl) setIsPreviewPlaying(true); }}
                            aria-label={previewVideoUrl ? 'Play course trailer' : 'Course artwork'}
                        >
                            <div className="cov-media__dots" />
                            <div className="cov-media__shade" />
                            <div className="cov-media__art">
                                <CourseIllustrationGraphic
                                    type={selectedCourse.illustrationType}
                                    themeColor={selectedCourse.themeColor}
                                    framework={selectedCourse.framework}
                                    size={48}
                                />
                            </div>
                            {previewVideoUrl && (
                                <>
                                    <span className="cov-media__play"><Play size={26} fill="var(--mlab-blue)" color="var(--mlab-blue)" style={{ marginLeft: 3 }} /></span>
                                    <span className="cov-media__label">Watch the trailer</span>
                                </>
                            )}
                        </button>
                    )}
                </div>
            </section>

            <div className="cov-layout">
                {/* MAIN COLUMN */}
                <div className="cov-main">

                    {/* ABOUT */}
                    <section className="cov-panel">
                        <div className="cov-panel__head">
                            <h2 className="cov-panel__title">About this course</h2>
                        </div>
                        <div className="cov-panel__body">
                            <QuillHTMLViewer html={selectedCourse.description} textColor="var(--mlab-blue)" />

                            {isAboutExpanded && (
                                <p className="cov-more">
                                    This course is built for {targetAudienceList[0]?.toLowerCase() || 'all learners'}, and continues on for {targetAudienceList.slice(1).join(', ').toLowerCase() || 'related skill tracks'}. Prerequisites: {requirementsList.join('; ').toLowerCase() || 'None'}.
                                </p>
                            )}

                            <button type="button" className="cov-link" onClick={() => setIsAboutExpanded(prev => !prev)} aria-expanded={isAboutExpanded}>
                                {isAboutExpanded ? 'Show less' : 'Show more'}
                                <ChevronDown size={14} style={{ transform: isAboutExpanded ? 'rotate(180deg)' : 'none', transition: 'transform 0.2s ease' }} />
                            </button>
                        </div>
                    </section>

                    {/* OUTCOMES */}
                    {learningOutcomesList.length > 0 && (
                        <section className="cov-panel">
                            <div className="cov-panel__head">
                                <h2 className="cov-panel__title">What you will learn</h2>
                            </div>
                            <div className="cov-panel__body">
                                <div className="cov-outcomes">
                                    {learningOutcomesList.map(point => (
                                        <div key={point} className="cov-outcome">
                                            <CheckCircle2 size={16} />
                                            <span>{point}</span>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        </section>
                    )}

                    {/* CURRICULUM */}
                    <section className="cov-panel">
                        <div className="cov-panel__head">
                            <h2 className="cov-panel__title"><Layers size={18} /> Curriculum</h2>
                            <span className="cov-count">{gatedCourseUnits.length} units</span>
                        </div>

                        {overdueSummary.overdueCount > 0 && (
                            <div className="cov-alert">
                                <AlertTriangle size={16} />
                                <span>
                                    {overdueSummary.overdueCount} lesson{overdueSummary.overdueCount === 1 ? ' is' : 's are'} past due
                                    {overdueSummary.lockedCount > 0 ? `. ${overdueSummary.lockedCount} are now watch-only.` : '.'}
                                </span>
                            </div>
                        )}

                        <div className="cov-curriculum">
                            {nestedSyllabus.length === 0 ? (
                                <div className="cov-empty">
                                    <Layers size={28} style={{ opacity: 0.4 }} />
                                    <span>No learning units have been published for this course yet.</span>
                                </div>
                            ) : (
                                nestedSyllabus.map((mainGroup) => {
                                    const isMainCollapsed = collapsedMainKeys.has(mainGroup.title);
                                    const mainPercent = mainGroup.totalUnits > 0
                                        ? Math.min(100, Math.round((mainGroup.completedFraction / mainGroup.totalUnits) * 100))
                                        : 0;

                                    return (
                                        <div key={mainGroup.title} className={`cov-mod ${mainGroup.isComplete ? 'cov-mod--done' : ''}`}>
                                            <button
                                                type="button"
                                                className={`cov-mod__head ${isMainCollapsed ? '' : 'is-open'}`}
                                                onClick={() => toggleMainKey(mainGroup.title)}
                                                aria-expanded={!isMainCollapsed}
                                            >
                                                <span className="cov-mod__icon">
                                                    {mainGroup.isComplete ? (
                                                        <Check size={18} color="var(--mlab-blue)" />
                                                    ) : isSecam ? (
                                                        <Zap size={18} color="var(--mlab-blue)" />
                                                    ) : (
                                                        <GraduationCap size={18} color="var(--mlab-blue)" />
                                                    )}
                                                </span>

                                                <span style={{ minWidth: 0 }}>
                                                    <span className="cov-mod__title">{mainGroup.title}</span>
                                                    <span className="cov-mod__chips">
                                                        <GateChips {...mainGroup.gates} />
                                                    </span>
                                                </span>

                                                <span className="cov-mod__side">
                                                    <span className="cov-mod__meter">
                                                        <span className="cov-mod__meter-top">
                                                            <span>{mainGroup.completedUnits} / {mainGroup.totalUnits} done</span>
                                                            <strong>{mainPercent}%</strong>
                                                        </span>
                                                        <SegBar done={mainGroup.completedFraction} total={mainGroup.totalUnits} />
                                                    </span>
                                                    <ChevronDown size={18} className={`cov-mod__chev ${isMainCollapsed ? 'is-closed' : ''}`} />
                                                </span>
                                            </button>

                                            {!isMainCollapsed && (
                                                <div className="cov-mod__body">
                                                    {mainGroup.subGroups.map((subGroup) => {
                                                        const subKey = `${mainGroup.title}__${subGroup.title}`;
                                                        const isSubCollapsed = collapsedSubKeys.has(subKey);
                                                        const subDone = subGroup.units.filter(u => u.isCompleted).length;

                                                        return (
                                                            <div key={subKey} className="cov-sub">
                                                                <button
                                                                    type="button"
                                                                    className={`cov-sub__head ${isSubCollapsed ? '' : 'is-open'}`}
                                                                    onClick={() => toggleSubKey(subKey)}
                                                                    aria-expanded={!isSubCollapsed}
                                                                >
                                                                    <span className="cov-sub__title">
                                                                        <Bookmark size={14} />
                                                                        {subGroup.title}
                                                                    </span>
                                                                    <span className="cov-sub__meta">
                                                                        <GateChips {...subGroup.gates} />
                                                                        <span>
                                                                            {subGroup.units.length} lesson{subGroup.units.length === 1 ? '' : 's'} · {subDone} done
                                                                        </span>
                                                                        <ChevronDown size={16} className={`cov-mod__chev ${isSubCollapsed ? 'is-closed' : ''}`} />
                                                                    </span>
                                                                </button>

                                                                {!isSubCollapsed && (
                                                                    <div>{subGroup.units.map(renderLesson)}</div>
                                                                )}
                                                            </div>
                                                        );
                                                    })}
                                                </div>
                                            )}
                                        </div>
                                    );
                                })
                            )}
                        </div>
                    </section>
                </div>

                {/* SIDEBAR */}
                <aside className="cov-aside">

                    <section className="cov-panel">
                        <div className="cov-panel__head">
                            <h2 className="cov-panel__title"><Calendar size={16} /> Timeline</h2>
                            <span className="cov-chip cov-chip--formative">
                                {pacingModelVal === 'individual_self_paced' ? 'Self-paced' : 'Cohort scheduled'}
                            </span>
                        </div>
                        <div className="cov-panel__body">
                            <div className="cov-dates">
                                <div>
                                    <small>Start date</small>
                                    <strong>{startDateVal ? moment(startDateVal).format('DD MMM YYYY') : 'Flexible start'}</strong>
                                </div>
                                <div>
                                    <small>Target end</small>
                                    <strong className={endDateVal && moment(endDateVal).isBefore(moment()) ? 'is-late' : ''}>
                                        {endDateVal ? moment(endDateVal).format('DD MMM YYYY') : 'Open ending'}
                                    </strong>
                                </div>
                            </div>

                            {timelineTrack && (
                                <div className="cov-track">
                                    <div className="cov-track__bar">
                                        <div className="cov-track__fill" style={{ width: `${timelineTrack.pct}%` }} />
                                        <div className="cov-track__now" style={{ left: `${timelineTrack.pct}%` }} />
                                    </div>
                                    <div className="cov-track__label">
                                        <span>Today</span>
                                        <span>{timelineTrack.label}</span>
                                    </div>
                                </div>
                            )}

                            <div className="cov-model">
                                {pacingModelVal === 'individual_self_paced' ? <Zap size={15} /> : <Lock size={15} />}
                                <span>
                                    {pacingModelVal === 'individual_self_paced'
                                        ? 'Work at your own speed. Gated lessons must be completed before the next one unlocks.'
                                        : 'Lessons unlock on the cohort delivery timetable.'}
                                </span>
                            </div>

                            {pacingScheduleBreakdownVal.length > 0 && (
                                <ul className="cov-miles">
                                    {pacingScheduleBreakdownVal.map((item, idx) => (
                                        <li key={idx}>
                                            <span>{item.moduleOrSprintTitle || item.title || `Module ${idx + 1}`}</span>
                                            <span>{item.targetDate ? moment(item.targetDate).format('DD MMM') : `${item.targetHours || 0}h target`}</span>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </div>
                    </section>

                    <section className="cov-panel">
                        <div className="cov-panel__head">
                            <h2 className="cov-panel__title">Course details</h2>
                        </div>
                        <dl className="cov-specs">
                            <div>
                                <dt><BarChart3 size={15} /> Level</dt>
                                <dd>{selectedCourse.level || 'Beginner'}</dd>
                            </div>
                            <div>
                                <dt><Users size={15} /> Enrolled</dt>
                                <dd>{(selectedCourse.enrolledCount || 0).toLocaleString()}</dd>
                            </div>
                            <div>
                                <dt><Clock size={15} /> Duration</dt>
                                <dd>
                                    {selectedCourse.courseworkHours && selectedCourse.courseworkHours > 0 ? (
                                        <>
                                            {selectedCourse.estimatedTotalHours} hours
                                            <small>{selectedCourse.contentHours}h content + {selectedCourse.courseworkHours}h projects</small>
                                        </>
                                    ) : (
                                        <>{selectedCourse.estimatedTotalHours || 0} hours</>
                                    )}
                                </dd>
                            </div>
                            {activeVersionLabel && (
                                <div>
                                    <dt><Layers size={15} /> Version</dt>
                                    <dd>{activeVersionLabel}</dd>
                                </div>
                            )}
                            <div>
                                <dt><Calendar size={15} /> Updated</dt>
                                <dd>{selectedCourse.lastUpdatedLabel || 'Recently'}</dd>
                            </div>
                            {selectedCourse.hasCertificate && (
                                <div>
                                    <dt><Award size={15} /> Certificate</dt>
                                    <dd>Included</dd>
                                </div>
                            )}
                        </dl>
                    </section>

                    {instructorsList.length > 0 && (
                        <section className="cov-panel">
                            <div className="cov-panel__head">
                                <h2 className="cov-panel__title">Your facilitators</h2>
                            </div>
                            <ul className="cov-people">
                                {instructorsList.map((instructor) => (
                                    <li key={instructor.name}>
                                        <span className="cov-avatar">
                                            {instructor.initials || instructor.name.split(' ').map((n: string) => n[0]).join('')}
                                        </span>
                                        <span>
                                            <strong>{instructor.name}</strong>
                                            <small>{instructor.role}</small>
                                        </span>
                                    </li>
                                ))}
                            </ul>
                        </section>
                    )}

                    {materialsList.length > 0 && (
                        <section className="cov-panel">
                            <div className="cov-panel__head">
                                <h2 className="cov-panel__title">What is included</h2>
                            </div>
                            <ul className="cov-checks">
                                {materialsList.map((item: string) => (
                                    <li key={item}><Check size={15} /> {item}</li>
                                ))}
                            </ul>
                        </section>
                    )}
                </aside>
            </div>
        </div>
    );
};
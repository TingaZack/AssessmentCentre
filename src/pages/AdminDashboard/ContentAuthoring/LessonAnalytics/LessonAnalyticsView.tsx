// src/pages/AdminDashboard/ContentAuthoring/LessonAnalytics/LessonAnalyticsView.tsx
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { collection, doc, onSnapshot, query, updateDoc, where } from 'firebase/firestore';
import {
    ArrowLeft, ChevronLeft, ChevronRight, MailCheck, Search, X,
    MessageSquare, Award, PlayCircle, Tv, Users, Layers, Clock
} from 'lucide-react';
import { db } from '../../../../lib/firebase';
import { useToast } from '../../../../components/common/Toast/Toast';
import { useStore } from '../../../../store/useStore';
import { StatusModal, type StatusType } from '../../../../components/common/StatusModal/StatusModal';
import type { LearningUnit, CohortRun } from '../../../../types/content.types';
import type { ExtendedLearningUnit } from '../ContentAuthoring';
import type { EnrollmentDoc, LearnerRow, LessonComment, LessonQuestion, ProgressDoc, RiskLevel, Stage } from './types';
import { LearnerTable, type SortKey, type SortState } from './LearnerTable';
import { useChunkedQuery } from './hooks';
import { assessRisk, attemptNeedsReview, buildSteps, checkTypeLabel, inScope, isDone, isManualCheck, mergeProgress, RISK_RANK, toDate } from './utils';
import { DiscussionPanel } from './DiscussionPanel';
import { LearnerDrawer } from './LearnerDrawer';

import '../ContentAuthoring.css';
import type { QuizAttemptDoc } from '../../../LearnerPortal/LearnerContentHub/types';

type Unit = LearningUnit | ExtendedLearningUnit;
type StatusFilter = 'all' | RiskLevel | 'awaiting';

export type LearnerRowExtended = LearnerRow & {
    examStatus?: string | null;
    examCompetency?: string | null;
    examSubmissionId?: string | null;
    activeLinkedAssessmentId?: string | null;
    quizAttempted?: boolean;
    quizPassed?: boolean;
    quizAwaiting?: boolean;
    examSubmitted?: boolean;
    examPassed?: boolean;
    examAwaiting?: boolean;
};

interface Props {
    containerId: string;
    cohortRunId?: string;
    unit: Unit;
    allUnits: LearningUnit[] | ExtendedLearningUnit[];
    onSelectUnit: (unit: Unit | null) => void;
    cohorts: { id: string; name: string }[];
    initialCohortId?: string;
    onBack: () => void;
}

const getUnitLinkedAssessmentId = (u?: Unit | null): string | null => {
    if (!u) return null;
    const ext = u as any;
    const candidates = [
        ext.linkedAssessmentId,
        ext.assessmentId,
        ext.formalAssessmentId,
        ext.linkedAssessment,
        ext.assessment,
        ext.examId,
        ext.linkedExamId,
        ext.checkpointMetadata?.linkedAssessmentId,
        ext.checkpointMetadata?.assessmentId
    ];
    for (const candidate of candidates) {
        if (candidate && typeof candidate === 'string' && candidate.trim().length > 0) {
            return candidate.trim();
        }
        if (candidate && typeof candidate === 'object' && candidate !== null && candidate.id) {
            return String(candidate.id).trim();
        }
    }
    return null;
};

/** Dynamically resolves the assessment body title and badge based on the course framework */
const getAssessmentMeta = (u?: Unit | null) => {
    if (!u) return { title: 'Formal Assessment', badge: 'Official' };
    const ext = u as any;
    const framework = String(ext.framework || ext.assessmentFramework || ext.type || '').toLowerCase();

    if (framework.includes('secam') || framework.includes('seta') || framework.includes('qcto')) {
        return { title: 'Formal SETA / QCTO Exam', badge: 'Official' };
    }
    if (framework.includes('codetribe') || framework.includes('bootcamp')) {
        return { title: 'CodeTribe Formal Assessment', badge: 'CodeTribe' };
    }
    return { title: 'Formal Assessment', badge: 'Official' };
};

/* ── Exact Stat Card matching ContentAuthoring.tsx ── */
const Skel: React.FC<{ w?: number | string; h?: number | string; style?: React.CSSProperties }> = ({ w = '100%', h = 12, style }) => (
    <div className="skeleton-box" style={{ width: w, height: h, ...style }} />
);

const Stat: React.FC<{
    icon: React.ReactNode;
    label: string;
    value: React.ReactNode;
    hint: string;
    loading?: boolean;
    active?: boolean;
    onClick?: () => void;
}> = ({ icon, label, value, hint, loading, active, onClick }) => {
    const Tag: any = onClick ? 'button' : 'div';
    return (
        <Tag
            type={onClick ? 'button' : undefined}
            onClick={onClick}
            className={`ca-stat ${onClick ? 'is-link' : ''} ${active ? 'is-active' : ''}`}
            aria-pressed={onClick ? !!active : undefined}
        >
            <span className="ca-stat__icon">{icon}</span>
            <span className="ca-stat__body">
                <span className="ca-stat__label">{label}</span>
                {loading ? <Skel w={52} h={24} style={{ margin: '4px 0' }} /> : <span className="ca-stat__value">{value}</span>}
                <span className="ca-stat__hint">{hint}</span>
            </span>
        </Tag>
    );
};

export const LessonAnalyticsView: React.FC<Props> = ({
    containerId, unit, allUnits, onSelectUnit, cohorts, initialCohortId, onBack
}) => {
    const toast = useToast();
    const { learners = [] } = useStore();

    // ── UI state ────────────────────────────────────────────────────────────
    const [selectedRunId, setSelectedRunId] = useState<string>(
        initialCohortId && initialCohortId !== 'all' ? initialCohortId : 'all'
    );
    const [stage, setStage] = useState<Stage>('all');
    const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
    const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
    const [search, setSearch] = useState('');
    const [sort, setSort] = useState<SortState>({ key: 'risk', dir: 'asc' });
    const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
    const [drawerId, setDrawerId] = useState<string | null>(null);
    const [focusQuestionId, setFocusQuestionId] = useState<string | null>(null);
    const [blockedOverride, setBlockedOverride] = useState<Record<string, boolean>>({});
    const [isNudging, setIsNudging] = useState(false);
    const [availableRuns, setAvailableRuns] = useState<CohortRun[]>([]);
    const [statusModal, setStatusModal] = useState<{
        isOpen: boolean; type: StatusType; title: string; message: string;
        onConfirm?: () => void; confirmText?: string; cancelText?: string;
    }>({ isOpen: false, type: 'info', title: '', message: '' });

    useEffect(() => {
        setSelectedRunId(initialCohortId && initialCohortId !== 'all' ? initialCohortId : 'all');
    }, [initialCohortId]);

    useEffect(() => {
        setStage('all');
        setActiveTaskId(null);
        setSelectedIds(new Set());
        setDrawerId(null);
        setFocusQuestionId(null);
    }, [unit.id]);

    useEffect(() => {
        if (!containerId || containerId === 'all') {
            setAvailableRuns([]);
            return;
        }
        const q = query(collection(db, 'cohort_runs'), where('containerId', '==', containerId));
        const unsub = onSnapshot(q, snap =>
            setAvailableRuns(snap.docs.map(d => ({ id: d.id, ...d.data() }) as CohortRun))
        );
        return () => unsub();
    }, [containerId]);

    // ── Units & scope ───────────────────────────────────────────────────────
    const sortedUnits = useMemo<Unit[]>(
        () => [...allUnits].sort((a, b) => (Number(a.orderIndex) || 0) - (Number(b.orderIndex) || 0)),
        [allUnits]
    );
    const activeUnitKey = useMemo(() => (unit.id ? [unit.id] : []), [unit.id]);
    const unitIdx = sortedUnits.findIndex(u => u.id === unit.id);

    const activeLinkedAssessmentIds = useMemo(() => {
        const aid = getUnitLinkedAssessmentId(unit);
        return aid ? [aid] : [];
    }, [unit]);

    const targetKeys = useMemo(() => {
        if (selectedRunId !== 'all') return [selectedRunId];
        return Array.from(new Set([containerId, ...availableRuns.map(r => r.id)].filter(k => k && k !== 'all')));
    }, [selectedRunId, availableRuns, containerId]);

    // ── Scoped Data Subscriptions (active lesson + active container only) ───
    const { data: unitProgressDocs, loading: progLoading } = useChunkedQuery<ProgressDoc>('learner_content_progress', 'unitId', activeUnitKey);
    const { data: enrollments, loading: enrLoading } = useChunkedQuery<EnrollmentDoc>('enrollments', 'containerId', targetKeys);
    const { data: rawAttempts } = useChunkedQuery<QuizAttemptDoc>('learner_quiz_attempts', 'unitId', activeUnitKey);
    const { data: rawSubmissions } = useChunkedQuery<any>('learner_submissions', 'assessmentId', activeLinkedAssessmentIds);
    const { data: rawComments } = useChunkedQuery<LessonComment>('lessonComments', 'unitId', activeUnitKey);
    const { data: rawQuestions } = useChunkedQuery<LessonQuestion>('lessonQuestions', 'unitId', activeUnitKey);

    // Full-package progress is fetched ONLY when a learner drawer is opened
    const drawerTargetKeys = useMemo(() => (drawerId ? targetKeys : []), [drawerId, targetKeys]);
    const { data: drawerProgressDocs } = useChunkedQuery<ProgressDoc>('learner_content_progress', 'containerId', drawerTargetKeys);

    const progressDocs = useMemo(
        () => unitProgressDocs.filter(p => !p.containerId || targetKeys.includes(p.containerId)),
        [unitProgressDocs, targetKeys]
    );

    const attempts = useMemo(
        () => rawAttempts.filter(a => !a.containerId || targetKeys.includes(a.containerId)),
        [rawAttempts, targetKeys]
    );

    const submissions = useMemo(
        () => rawSubmissions.filter(s => !s.containerId || targetKeys.includes(s.containerId) || targetKeys.includes(s.instanceId) || targetKeys.includes(s.courseId)),
        [rawSubmissions, targetKeys]
    );

    const comments = useMemo(() => rawComments.filter(c => inScope(targetKeys, c)), [rawComments, targetKeys]);
    const questions = useMemo(() => rawQuestions.filter(q => inScope(targetKeys, q)), [rawQuestions, targetKeys]);

    const unitComments = useMemo(() => comments.filter(c => c.unitId === unit.id), [comments, unit.id]);
    const unitQuestions = useMemo(() => questions.filter(q => q.unitId === unit.id), [questions, unit.id]);

    const activeLinkedAssessmentId = useMemo(() => getUnitLinkedAssessmentId(unit), [unit]);
    const hasQuiz = Boolean(unit.interactiveCheck && (unit.interactiveCheck.checkType as string) !== 'none');
    const hasExam = Boolean(activeLinkedAssessmentId);
    const examMeta = useMemo(() => getAssessmentMeta(unit), [unit]);

    // ── Join everything into one row per learner ────────────────────────────
    const baseRows = useMemo<LearnerRowExtended[]>(() => {
        const ids = new Set<string>();
        enrollments.forEach(e => e.userId && ids.add(e.userId));
        progressDocs.forEach(p => p.userId && ids.add(p.userId));

        const checkType = hasQuiz ? String(unit.interactiveCheck?.checkType ?? 'spot_the_bug') : (hasExam ? 'formal_assessment' : '');
        const manual = isManualCheck(checkType) || hasExam;
        const durationMins = unit.estimatedMinutes || 15;

        return Array.from(ids).map(uid => {
            const profile = learners.find(l => l.id === uid || l.learnerId === uid || l.authUid === uid);
            const aliases = Array.from(new Set([uid, profile?.id, profile?.learnerId, profile?.authUid].filter(Boolean) as string[]));
            const isMine = (id?: string) => !!id && aliases.includes(id);

            const enrol = enrollments.find(e => isMine(e.userId));
            const userProgDocs = progressDocs.filter(p => isMine(p.userId) && p.unitId === unit.id);
            const best = mergeProgress(userProgDocs);

            const quizHistory = attempts
                .filter(a => isMine(a.userId) && a.unitId === unit.id)
                .sort((a, b) => (a.attemptNumber || 0) - (b.attemptNumber || 0));

            const examSubmissions = submissions.filter(s =>
                isMine(s.authUid || s.userId) &&
                (s.unitId === unit.id || (activeLinkedAssessmentId && s.assessmentId === activeLinkedAssessmentId))
            );

            const examAttemptsMapped: QuizAttemptDoc[] = examSubmissions.map(s => {
                const status = String(s.status || '').toLowerCase();
                const comp = String(s.competency || '').toLowerCase();
                const isGraded = ['graded', 'moderated', 'appealed'].includes(status);
                const isPassed = isGraded && ['c', 'hc', '3', '4'].includes(comp);
                const isAwaiting = ['submitted', 'facilitator_reviewed'].includes(status);
                const pctScore = s.totalMarks > 0 ? Math.round(((s.marks || 0) / s.totalMarks) * 100) : (isPassed ? 100 : 0);

                return {
                    id: s.id,
                    userId: s.authUid || s.userId,
                    unitId: unit.id,
                    containerId: s.containerId || s.instanceId || s.courseId,
                    checkType: 'formal_assessment',
                    passed: isPassed,
                    score: pctScore,
                    attemptNumber: s.attemptNumber || 1,
                    attemptedAt: s.submittedAt || s.createdAt,
                    gradedBy: s.grading?.assessorName || s.assessorId,
                    feedback: s.grading?.assessorOverallFeedback || s.feedback,
                    awaitingReview: isAwaiting
                } as any;
            });

            const latestExamSub = examSubmissions.sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime())[0];
            const examStatus = latestExamSub ? String(latestExamSub.status || 'draft').toLowerCase() : null;
            const examCompetency = latestExamSub ? String(latestExamSub.competency || '').toUpperCase() : null;
            const examSubmissionId = latestExamSub ? latestExamSub.id : null;

            const quizPassed = !hasQuiz || quizHistory.some(a => a.passed === true) || Boolean(best?.passed);
            const examPassed = !hasExam || examAttemptsMapped.some(a => a.passed === true);

            const quizAwaiting = hasQuiz && !quizPassed && quizHistory.length > 0 && attemptNeedsReview(quizHistory[quizHistory.length - 1], checkType);
            const examAwaiting = hasExam && !examPassed && examAttemptsMapped.some(a => (a as any).awaitingReview === true);

            const passed = (quizPassed && examPassed) && (hasQuiz || hasExam ? (quizHistory.length > 0 || examAttemptsMapped.length > 0) : true);
            const awaitingReview = quizAwaiting || examAwaiting;

            const history = [...quizHistory, ...examAttemptsMapped].sort((a, b) => {
                const timeA = toDate(a.attemptedAt)?.getTime() || 0;
                const timeB = toDate(b.attemptedAt)?.getTime() || 0;
                return timeA - timeB;
            });

            const latest = history[history.length - 1];
            const watchPct = best?.watchPct || 0;
            const completed = isDone(best);
            const started = watchPct > 0 || completed || history.length > 0;
            const attemptCount = Math.max(best?.attempts || 0, history.length);

            const score = best?.score !== undefined ? best.score : (latest?.score ?? (passed ? 100 : 0));

            const mineComments = comments.filter(c => c.unitId === unit.id && isMine(c.userId));
            const mineQuestions = questions.filter(q => q.unitId === unit.id && isMine(q.userId));

            const { level, reason } = assessRisk({ started, watchPct, attempts: attemptCount, score, passed, awaitingReview });
            const lastTimes = [toDate(best?.updatedAt), toDate(latest?.attemptedAt)].filter(Boolean) as Date[];

            return {
                learnerId: uid,
                aliases,
                name: profile?.fullName || best?.userName || enrol?.userName || `Learner ${uid.substring(0, 6)}`,
                email: profile?.email || best?.userEmail || enrol?.userEmail || '',
                cohortName:
                    cohorts.find(c => c.id === (best?.cohortId || profile?.cohortId))?.name ||
                    best?.cohortName || enrol?.cohortName || 'Active cohort',
                isBlockedFromForum: Boolean(profile?.isBlockedFromForum),
                watchPct,
                watchedMins: best?.watchedMins || 0,
                durationMins,
                started,
                completed,
                hasCheck: hasQuiz || hasExam,
                checkType,
                attempts: attemptCount,
                score,
                passed,
                awaitingReview,
                quizAttempted: quizHistory.length > 0,
                quizPassed,
                quizAwaiting,
                examSubmitted: examSubmissions.length > 0,
                examPassed,
                examAwaiting,
                examStatus,
                examCompetency,
                examSubmissionId,
                activeLinkedAssessmentId,
                attemptHistory: history,
                commentCount: mineComments.length,
                questionCount: mineQuestions.length,
                unansweredQuestions: mineQuestions.filter(q => !(q.answersCount && q.answersCount > 0)).length,
                steps: buildSteps({ hasCheck: hasQuiz || hasExam, manual, completed, watchPct, attempts: attemptCount, passed, awaitingReview }),
                risk: level,
                riskReason: reason,
                lastActivity: lastTimes.length ? new Date(Math.max(...lastTimes.map(d => d.getTime()))) : null
            };
        });
    }, [enrollments, progressDocs, attempts, submissions, comments, questions, learners, cohorts, unit, activeLinkedAssessmentId, hasQuiz, hasExam]);

    const rows = useMemo(
        () => baseRows.map(r => (r.learnerId in blockedOverride ? { ...r, isBlockedFromForum: blockedOverride[r.learnerId] } : r)),
        [baseRows, blockedOverride]
    );

    // ── Task Metrics Breakdown ─────────────────────────────────────────────
    const metrics = useMemo(() => {
        const started = rows.filter(r => r.started).length;
        const finished = rows.filter(r => r.completed).length;
        const stopped = rows.filter(r => r.started && !r.completed).length;
        const avgWatch = rows.length ? Math.round(rows.reduce((s, r) => s + r.watchPct, 0) / rows.length) : 0;

        const quizAttempted = rows.filter(r => r.quizAttempted).length;
        const quizPassed = rows.filter(r => r.quizPassed).length;
        const quizAwaiting = rows.filter(r => r.quizAwaiting).length;
        const quizFailing = rows.filter(r => r.quizAttempted && !r.quizPassed && !r.quizAwaiting).length;

        const examSubmitted = rows.filter(r => r.examSubmitted).length;
        const examCompetent = rows.filter(r => r.examPassed).length;
        const examAwaiting = rows.filter(r => r.examAwaiting).length;
        const examNYC = rows.filter(r => r.examSubmitted && !r.examPassed && !r.examAwaiting).length;

        const unanswered = unitQuestions.filter(q => !(q.answersCount && q.answersCount > 0)).length;

        return {
            started, finished, stopped, avgWatch, unanswered,
            quiz: { attempted: quizAttempted, passed: quizPassed, awaiting: quizAwaiting, failing: quizFailing },
            exam: { submitted: examSubmitted, competent: examCompetent, awaiting: examAwaiting, nyc: examNYC }
        };
    }, [rows, unitQuestions]);

    const counts = useMemo(() => ({
        high: rows.filter(r => r.risk === 'high_risk').length,
        moderate: rows.filter(r => r.risk === 'moderate_risk').length,
        onTrack: rows.filter(r => r.risk === 'on_track').length,
        awaiting: rows.filter(r => r.awaitingReview).length
    }), [rows]);

    // ── Filter + sort ───────────────────────────────────────────────────────
    const visibleRows = useMemo(() => {
        const term = search.trim().toLowerCase();
        const list = rows.filter(r => {
            if (stage === 'watch' && !r.started) return false;
            if (stage === 'quiz' && activeTaskId === 'quiz' && !r.quizAttempted) return false;
            if (stage === 'quiz' && activeTaskId === 'exam' && !r.examSubmitted) return false;
            if (statusFilter === 'awaiting' && !r.awaitingReview) return false;
            if (statusFilter !== 'all' && statusFilter !== 'awaiting' && r.risk !== statusFilter) return false;
            if (term && !r.name.toLowerCase().includes(term) && !r.email.toLowerCase().includes(term)) return false;
            return true;
        });

        const dir = sort.dir === 'asc' ? 1 : -1;
        list.sort((a, b) => {
            let d = 0;
            switch (sort.key) {
                case 'name': d = a.name.localeCompare(b.name); break;
                case 'watch': d = a.watchPct - b.watchPct; break;
                case 'score': d = (a.attempts ? a.score : -1) - (b.attempts ? b.score : -1); break;
                case 'activity': d = (a.lastActivity?.getTime() || 0) - (b.lastActivity?.getTime() || 0); break;
                default:
                    d = RISK_RANK[a.risk as RiskLevel] - RISK_RANK[b.risk as RiskLevel]
                        || Number(b.awaitingReview) - Number(a.awaitingReview)
                        || a.name.localeCompare(b.name);
            }
            return d * dir;
        });
        return list;
    }, [rows, stage, activeTaskId, statusFilter, search, sort]);

    const drawerRow = drawerId ? rows.find(r => r.learnerId === drawerId) ?? null : null;

    // ── Actions ─────────────────────────────────────────────────────────────
    const toggleStage = (s: Stage, taskId?: string) => {
        if (stage === s && activeTaskId === (taskId || null)) {
            setStage('all');
            setActiveTaskId(null);
        } else {
            setStage(s);
            setActiveTaskId(taskId || null);
        }
    };

    const onSort = (key: SortKey) =>
        setSort(prev => (prev.key === key ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'asc' }));

    const toggleSelect = (id: string) =>
        setSelectedIds(prev => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id); else next.add(id);
            return next;
        });

    const toggleAll = (checked: boolean) =>
        setSelectedIds(prev => {
            const next = new Set(prev);
            visibleRows.forEach(r => (checked ? next.add(r.learnerId) : next.delete(r.learnerId)));
            return next;
        });

    const toggleBlock = useCallback(async (learnerId: string, currentlyBlocked: boolean) => {
        setBlockedOverride(prev => ({ ...prev, [learnerId]: !currentlyBlocked }));
        try {
            await updateDoc(doc(db, 'learners', learnerId), { isBlockedFromForum: !currentlyBlocked });
            toast.success(currentlyBlocked ? 'Forum access restored.' : 'Learner blocked from the forum.');
        } catch {
            setBlockedOverride(prev => ({ ...prev, [learnerId]: currentlyBlocked }));
            toast.error('Could not update forum access.');
        }
    }, [toast]);

    const nudgeTargets = useMemo(
        () => (selectedIds.size > 0 ? rows.filter(r => selectedIds.has(r.learnerId)) : rows.filter(r => r.risk === 'high_risk')),
        [rows, selectedIds]
    );

    const handleNudge = () => {
        if (nudgeTargets.length === 0) {
            toast.info('No learners to nudge.');
            return;
        }
        setStatusModal({
            isOpen: true,
            type: 'warning',
            title: `Nudge ${nudgeTargets.length} ${nudgeTargets.length === 1 ? 'learner' : 'learners'}`,
            message: `Send an email and portal notification to ${nudgeTargets.map(l => l.name).join(', ')}?`,
            confirmText: 'Send nudges',
            cancelText: 'Cancel',
            onConfirm: () => {
                setStatusModal(prev => ({ ...prev, isOpen: false }));
                setIsNudging(true);
                setTimeout(() => {
                    setIsNudging(false);
                    setSelectedIds(new Set());
                    toast.success('Nudges sent.');
                }, 1200);
            }
        });
    };

    const handleOpenThread = (q: LessonQuestion) => {
        setDrawerId(null);
        setStage('discussion');
        setFocusQuestionId(q.id);
    };

    const intakeLabel =
        selectedRunId === 'all'
            ? 'all intakes'
            : (availableRuns.find(r => r.id === selectedRunId)?.cohortName || availableRuns.find(r => r.id === selectedRunId)?.name || 'this intake');

    const checkLabel = useMemo(() => {
        const parts: string[] = [];
        if (hasQuiz) parts.push(checkTypeLabel(String(unit.interactiveCheck?.checkType)));
        if (hasExam) parts.push(examMeta.title);
        return parts.length > 0 ? parts.join(' + ') : 'no quiz';
    }, [unit, hasQuiz, hasExam, examMeta]);

    const stageNote =
        stage === 'watch' ? 'Showing learners who have started or completed watching this lesson.'
            : stage === 'quiz' && activeTaskId === 'exam' ? 'Showing learners with formal assessment submissions.'
                : stage === 'quiz' ? 'Showing learners who have attempted the quiz.'
                    : '';

    const isLoading = progLoading || enrLoading;
    const isWatchActive = stage === 'watch';
    const isQuizActive = stage === 'quiz' && activeTaskId === 'quiz';
    const isExamActive = stage === 'quiz' && activeTaskId === 'exam';
    const isDiscActive = stage === 'discussion';

    return (
        <div className="ca-page mlab-staff">
            {statusModal.isOpen && createPortal(
                <StatusModal
                    type={statusModal.type}
                    title={statusModal.title}
                    message={statusModal.message}
                    confirmText={statusModal.confirmText}
                    cancelText={statusModal.cancelText}
                    onClose={() => {
                        if (statusModal.onConfirm) statusModal.onConfirm();
                        else setStatusModal(prev => ({ ...prev, isOpen: false }));
                    }}
                    onCancel={() => setStatusModal(prev => ({ ...prev, isOpen: false }))}
                />,
                document.body
            )}

            {/* ── LAYER 1 · HERO (matching ContentAuthoring.tsx) ── */}
            <header className="ca-hero">
                <div className="ca-hero__top">
                    <div className="ca-hero__left">
                        <div className="ca-hero__icon"><PlayCircle size={28} /></div>
                        <div>
                            <span className="ca-hero__eyebrow">
                                Lesson Analytics · Unit #{unit.orderIndex || (unitIdx + 1)} of {sortedUnits.length}
                            </span>
                            <h1 className="ca-hero__title">{unit.title || 'Untitled lesson'}</h1>
                            <p className="ca-hero__sub">
                                {rows.length} {rows.length === 1 ? 'learner' : 'learners'} in {intakeLabel} • {unit.estimatedMinutes || 15} min lesson • Verification: {checkLabel}
                            </p>
                        </div>
                    </div>

                    <div className="ca-hero__actions">
                        <button type="button" className="lfm-btn ca-btn-glass" onClick={onBack}>
                            <ArrowLeft size={14} /> Package Overview
                        </button>
                        <button
                            type="button"
                            className="lfm-btn lfm-btn--green"
                            onClick={handleNudge}
                            disabled={isNudging || nudgeTargets.length === 0}
                        >
                            <MailCheck size={14} />
                            {isNudging
                                ? 'Sending…'
                                : selectedIds.size > 0
                                    ? `Nudge ${nudgeTargets.length} Selected`
                                    : `Nudge ${nudgeTargets.length} At Risk`}
                        </button>
                    </div>
                </div>

                {/* Stage Tabs & Lesson Stepper inside ca-hero__nav */}
                <div className="ca-hero__nav">
                    <div className="ca-tabs" role="tablist" aria-label="Lesson analytics stages">
                        <button
                            type="button"
                            role="tab"
                            aria-selected={stage === 'all'}
                            className={`ca-tab ${stage === 'all' ? 'is-active' : ''}`}
                            onClick={() => { setStage('all'); setActiveTaskId(null); }}
                        >
                            <Users size={13} /> All Learners <span className="ca-tab__count">{isLoading ? '–' : rows.length}</span>
                        </button>

                        <button
                            type="button"
                            role="tab"
                            aria-selected={isWatchActive}
                            className={`ca-tab ${isWatchActive ? 'is-active' : ''}`}
                            onClick={() => toggleStage('watch')}
                        >
                            <Tv size={13} /> Watch Progress <span className="ca-tab__count">{isLoading ? '–' : `${metrics.finished}/${rows.length}`}</span>
                        </button>

                        {hasQuiz && (
                            <button
                                type="button"
                                role="tab"
                                aria-selected={isQuizActive}
                                className={`ca-tab ${isQuizActive ? 'is-active' : ''}`}
                                onClick={() => toggleStage('quiz', 'quiz')}
                            >
                                <Award size={13} /> Quiz Gate <span className="ca-tab__count">{isLoading ? '–' : `${metrics.quiz.passed}/${metrics.quiz.attempted}`}</span>
                            </button>
                        )}

                        {hasExam && (
                            <button
                                type="button"
                                role="tab"
                                aria-selected={isExamActive}
                                className={`ca-tab ${isExamActive ? 'is-active' : ''}`}
                                onClick={() => toggleStage('quiz', 'exam')}
                            >
                                <Award size={13} /> {examMeta.badge} Exam <span className="ca-tab__count">{isLoading ? '–' : `${metrics.exam.competent}/${metrics.exam.submitted}`}</span>
                            </button>
                        )}

                        <button
                            type="button"
                            role="tab"
                            aria-selected={isDiscActive}
                            className={`ca-tab ${isDiscActive ? 'is-active' : ''}`}
                            onClick={() => toggleStage('discussion')}
                        >
                            <MessageSquare size={13} /> Discussion & Q&A <span className="ca-tab__count">{unitComments.length + unitQuestions.length}</span>
                        </button>
                    </div>

                    {/* Lesson Prev / Next Stepper */}
                    {(() => {
                        const isFirstUnit = unitIdx <= 0;
                        const isLastUnit = unitIdx < 0 || unitIdx >= sortedUnits.length - 1;
                        return (
                            <div className="ca-fw" role="group" aria-label="Lesson navigation">
                                <button
                                    type="button"
                                    className={`ca-fw__btn ${isFirstUnit ? 'is-disabled' : ''}`}
                                    disabled={isFirstUnit}
                                    aria-disabled={isFirstUnit}
                                    onClick={() => !isFirstUnit && onSelectUnit(sortedUnits[unitIdx - 1])}
                                    title={isFirstUnit ? 'Already at the first lesson' : 'Previous lesson'}
                                >
                                    <ChevronLeft size={14} /> Prev
                                </button>
                                <button
                                    type="button"
                                    className={`ca-fw__btn ${isLastUnit ? 'is-disabled' : ''}`}
                                    disabled={isLastUnit}
                                    aria-disabled={isLastUnit}
                                    onClick={() => !isLastUnit && onSelectUnit(sortedUnits[unitIdx + 1])}
                                    title={isLastUnit ? 'Already at the last lesson' : 'Next lesson'}
                                >
                                    Next <ChevronRight size={14} />
                                </button>
                            </div>
                        );
                    })()}
                </div>
            </header>

            {/* ── LAYER 2 · STAT BAND (overlapping KPI cards matching ContentAuthoring.tsx) ── */}
            <section className="ca-stats" aria-label="Lesson performance overview">
                <Stat
                    icon={<Tv size={19} />}
                    label="Watch Completion"
                    value={`${metrics.finished} / ${rows.length}`}
                    hint={`${metrics.avgWatch}% avg watch • ${metrics.stopped} in progress`}
                    loading={isLoading}
                    active={isWatchActive}
                    onClick={() => toggleStage('watch')}
                />

                {hasQuiz && (
                    <Stat
                        icon={<Award size={19} />}
                        label="Quiz Gate Passed"
                        value={`${metrics.quiz.passed} / ${metrics.quiz.attempted}`}
                        hint={metrics.quiz.awaiting > 0 ? `${metrics.quiz.awaiting} awaiting grading` : checkTypeLabel(String(unit.interactiveCheck?.checkType))}
                        loading={isLoading}
                        active={isQuizActive}
                        onClick={() => toggleStage('quiz', 'quiz')}
                    />
                )}

                {hasExam && (
                    <Stat
                        icon={<Award size={19} />}
                        label={`${examMeta.badge} Exam`}
                        value={`${metrics.exam.competent} / ${metrics.exam.submitted}`}
                        hint={metrics.exam.awaiting > 0 ? `${metrics.exam.awaiting} awaiting marking` : `${metrics.exam.nyc} NYC`}
                        loading={isLoading}
                        active={isExamActive}
                        onClick={() => toggleStage('quiz', 'exam')}
                    />
                )}

                <Stat
                    icon={<Clock size={19} />}
                    label="Awaiting Review"
                    value={counts.awaiting}
                    hint={`${counts.high} high risk • ${counts.onTrack} on track`}
                    loading={isLoading}
                    active={statusFilter === 'awaiting'}
                    onClick={() => setStatusFilter(prev => (prev === 'awaiting' ? 'all' : 'awaiting'))}
                />

                <Stat
                    icon={<MessageSquare size={19} />}
                    label="Discussion & Q&A"
                    value={unitComments.length + unitQuestions.length}
                    hint={metrics.unanswered > 0 ? `${metrics.unanswered} unanswered Q&A` : 'All Q&A answered'}
                    loading={isLoading}
                    active={isDiscActive}
                    onClick={() => toggleStage('discussion')}
                />
            </section>

            {/* ── LAYER 3 · MAIN CARD (filters → stage banner → results bar → table / discussion) ── */}
            <section className="ca-card">
                <div className="ca-card__filters">
                    <div className="ca-field">
                        <label htmlFor="la-intake-select">Delivery Intake</label>
                        <select
                            id="la-intake-select"
                            className="lfm-input lfm-select ca-select"
                            value={selectedRunId}
                            onChange={e => setSelectedRunId(e.target.value)}
                        >
                            <option value="all">All Cohort Intakes ({availableRuns.length})</option>
                            {availableRuns.map(run => (
                                <option key={run.id} value={run.id}>
                                    {run.cohortName || run.name || run.id}
                                </option>
                            ))}
                        </select>
                    </div>

                    <div className="ca-field">
                        <label htmlFor="la-lesson-select">Active Lesson</label>
                        <select
                            id="la-lesson-select"
                            className="lfm-input lfm-select ca-select"
                            value={unit.id}
                            onChange={e => onSelectUnit(sortedUnits.find(u => u.id === e.target.value) ?? null)}
                        >
                            {sortedUnits.map((u, i) => (
                                <option key={u.id} value={u.id}>
                                    #{u.orderIndex || (i + 1)} • {u.title || 'Untitled lesson'}
                                </option>
                            ))}
                        </select>
                    </div>

                    {stage !== 'discussion' && (
                        <>
                            <div className="ca-field">
                                <label htmlFor="la-status-select">Risk & Status</label>
                                <select
                                    id="la-status-select"
                                    className="lfm-input lfm-select ca-select"
                                    value={statusFilter}
                                    onChange={e => setStatusFilter(e.target.value as StatusFilter)}
                                >
                                    <option value="all">Everyone ({rows.length})</option>
                                    <option value="high_risk">High Risk ({counts.high})</option>
                                    <option value="moderate_risk">Needs Attention ({counts.moderate})</option>
                                    <option value="on_track">On Track ({counts.onTrack})</option>
                                    <option value="awaiting">Awaiting Grading ({counts.awaiting})</option>
                                </select>
                            </div>

                            <div className="ca-field" style={{ flex: 1, minWidth: 240 }}>
                                <label htmlFor="la-search">Search learners</label>
                                <div className="ca-search">
                                    <Search size={15} className="ca-search__icon" />
                                    <input
                                        id="la-search"
                                        type="text"
                                        className="lfm-input"
                                        placeholder="Search learner by name or email…"
                                        value={search}
                                        onChange={e => setSearch(e.target.value)}
                                    />
                                    {search && (
                                        <button type="button" className="ca-search__clear" onClick={() => setSearch('')} aria-label="Clear search">
                                            <X size={14} />
                                        </button>
                                    )}
                                </div>
                            </div>
                        </>
                    )}
                </div>

                {stageNote && (
                    <div className="ca-banner" role="status">
                        <span><strong>Stage filter active:</strong> {stageNote}</span>
                        <button
                            type="button"
                            className="lfm-btn lfm-btn--ghost"
                            onClick={() => { setStage('all'); setActiveTaskId(null); }}
                        >
                            <X size={13} /> Clear Filter
                        </button>
                    </div>
                )}

                {stage === 'discussion' ? (
                    <div style={{ padding: '1.25rem 1.5rem' }}>
                        <DiscussionPanel
                            unitId={unit.id}
                            postContainerId={selectedRunId !== 'all' ? selectedRunId : containerId}
                            courseId={containerId}
                            comments={unitComments}
                            questions={unitQuestions}
                            focusQuestionId={focusQuestionId}
                            onFocusHandled={() => setFocusQuestionId(null)}
                        />
                    </div>
                ) : (
                    <>
                        <div className="ca-resultsbar">
                            <h2>
                                <Layers size={15} /> Learner Roster & Progress · {intakeLabel.toUpperCase()}
                            </h2>
                            <div className="ca-resultsbar__tools">
                                <span style={{ fontSize: '0.78rem', color: 'var(--mlab-grey, #6b6b6b)', fontWeight: 600 }}>
                                    Click any learner row to inspect full history
                                </span>
                                <span className="ca-chip ca-chip--blue">
                                    {isLoading ? '…' : visibleRows.length} learners
                                </span>
                            </div>
                        </div>

                        <div className="ca-table-wrap">
                            {!isLoading && rows.length === 0 ? (
                                <div className="ca-empty">
                                    <div className="ca-empty__icon"><Users size={32} /></div>
                                    <h3>No learner activity recorded yet</h3>
                                    <p>
                                        {availableRuns.length === 0
                                            ? 'No cohort intakes have been launched for this package yet.'
                                            : `No learners are enrolled or have started "${unit.title || 'this lesson'}" in ${intakeLabel}.`}
                                    </p>
                                </div>
                            ) : (
                                <LearnerTable
                                    rows={visibleRows as any}
                                    loading={isLoading}
                                    showCohort={selectedRunId === 'all'}
                                    selectedIds={selectedIds}
                                    activeId={drawerId}
                                    sort={sort}
                                    onSort={onSort}
                                    onToggleSelect={toggleSelect}
                                    onToggleAll={toggleAll}
                                    onOpen={setDrawerId}
                                />
                            )}
                        </div>
                    </>
                )}
            </section>

            {drawerRow && (
                <LearnerDrawer
                    key={drawerRow.learnerId}
                    learner={drawerRow as any}
                    units={sortedUnits}
                    currentUnitId={unit.id}
                    progressDocs={drawerProgressDocs.length > 0 ? drawerProgressDocs : progressDocs}
                    attempts={attempts}
                    comments={comments}
                    questions={questions}
                    onClose={() => setDrawerId(null)}
                    onToggleBlock={toggleBlock}
                    onOpenThread={handleOpenThread}
                />
            )}
        </div>
    );
};
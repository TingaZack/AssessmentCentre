// src/pages/LearnerPortal/LearnerContentHub/CourseCatalogView.tsx

import React, { useState, useMemo, useEffect } from 'react';
import {
    Clock, Bookmark, ChevronRight, Search, Layers, Zap, PlayCircle, HelpCircle,
    Send, Loader2, GraduationCap, BookOpen, Calendar, Lock, Infinity as InfinityIcon,
    AlertTriangle, LayoutGrid, List, ArrowRight, X, BarChart3, Timer, TrendingUp
} from 'lucide-react';
import moment from 'moment';
import { collection, query, where, onSnapshot, doc, setDoc, deleteDoc, serverTimestamp } from 'firebase/firestore';
import { auth, db } from '../../../lib/firebase';
import { useToast } from '../../../components/common/Toast/Toast';
import Tooltip from '../../../components/common/Tooltip/Tooltip';
import type { RunScheduleEntry } from '../../../types/content.types';
import {
    CourseIllustrationGraphic,
    getThemeStyles,
    type CoursePackage,
    type LearnerUnitProgress,
    type CohortRunStatus
} from './types';
import './LearnerContentHub.css';

interface FlexibleTimeConfig {
    isTimeBound?: boolean;
    startDate?: string | null;
    endDate?: string | null;
    enforceStrictDeadline?: boolean;
}

interface ExtendedCatalogCourse extends Omit<
    CoursePackage,
    'startDate' | 'endDate' | 'applicationStartDate' | 'applicationEndDate' | 'timeBoundConfig'
> {
    checkpointMetadata?: {
        timeBoundConfig?: FlexibleTimeConfig;
        [key: string]: unknown;
    };
    timeBoundConfig?: FlexibleTimeConfig | CoursePackage['timeBoundConfig'];
    startDate?: string | null;
    endDate?: string | null;
    contentVersion?: string;
    currentVersion?: string;
    timelineStartDate?: string | null;
    runStartDate?: string | null;
    applicationStartDate?: string | null;
    applicationEndDate?: string | null;
    start?: string | null;
    timelineEndDate?: string | null;
    runEndDate?: string | null;
    end?: string | null;
    totalHours?: number;
    totalNotionalHours?: number;
    timelineId?: string;
    placementId?: string;
    status?: string;
    isBookmarked?: boolean;
    cohortIds?: string[];
    cohortId?: string;
    generatedSchedule?: RunScheduleEntry[];
    enforceStrictDeadline?: boolean;
    overdueLessonsCount?: number;
    nextDueDate?: string;
    parentCourseTitle?: string;
}

interface LiveCohortRunDoc {
    id: string;
    name?: string;
    containerId?: string;
    cohortId?: string;
    cohortIds?: string[];
    status?: string;
    runStatus?: string;
    timeBoundConfig?: FlexibleTimeConfig;
    generatedSchedule?: RunScheduleEntry[];
    startDate?: string | null;
    endDate?: string | null;
    applicationStartDate?: string | null;
    applicationEndDate?: string | null;
    themeColor?: string;
    contentVersion?: string;
    currentVersion?: string;
    illustrationType?: string;
    level?: string;
    tags?: string[];
    [key: string]: unknown;
}

interface CourseCatalogViewProps {
    courses: CoursePackage[];
    continueLearningCourse: CoursePackage | null;
    continueLearningUnit: LearnerUnitProgress | null;
    onSelectCourse: (course: CoursePackage) => void;
    onContinueLearning: () => void;
    learnerCohortIds?: string[];
    onNavigateTab?: (tab: string) => void;
}

type CategoryKey = 'ALL' | 'SECAM' | 'QCTO' | 'OPEN' | 'SAVED';
type ViewMode = 'grid' | 'list';

const safeArray = <T,>(val: unknown, fallback: T[] = []): T[] =>
    Array.isArray(val) ? (val as T[]) : fallback;

// Robust Timeline Duration Calculator using Moment.js
export const calculateDurationWeeks = (course: CoursePackage | ExtendedCatalogCourse): number => {
    if (!course) return 1;

    const extCourse = course as ExtendedCatalogCourse;
    const timeConfig: FlexibleTimeConfig =
        (extCourse.timeBoundConfig as FlexibleTimeConfig | undefined) ||
        extCourse.checkpointMetadata?.timeBoundConfig ||
        {};

    const startStr =
        course.startDate ||
        timeConfig.startDate ||
        extCourse.timelineStartDate ||
        extCourse.runStartDate ||
        extCourse.applicationStartDate ||
        extCourse.start ||
        undefined;

    const endStr =
        course.endDate ||
        timeConfig.endDate ||
        extCourse.timelineEndDate ||
        extCourse.runEndDate ||
        extCourse.applicationEndDate ||
        extCourse.end ||
        undefined;

    if (startStr && endStr) {
        const start = moment(startStr);
        const end = moment(endStr);

        if (start.isValid() && end.isValid() && end.isAfter(start)) {
            const diffDays = Math.abs(end.diff(start, 'days'));
            const weeks = Math.round(diffDays / 7);
            return Math.max(1, weeks);
        }
    }

    const totalHours = Number(course.estimatedTotalHours || extCourse.totalHours || extCourse.totalNotionalHours) ||
        (Number(course.contentHours || 0) + Number(course.courseworkHours || 0));

    if (totalHours > 0) {
        return Math.max(1, Math.ceil(totalHours / 10));
    }

    return 1;
};

const formatDisplayDate = (dateVal?: string | null): string => {
    if (!dateVal) return '';
    const m = moment(dateVal);
    return m.isValid() ? m.format('DD MMM YYYY') : String(dateVal);
};

const isApplicationWindowOpen = (c: ExtendedCatalogCourse): boolean => {
    const appStart = c.applicationStartDate;
    const appEnd = c.applicationEndDate;
    if (!appStart && !appEnd) return false;
    const today = moment().startOf('day');
    const afterStart = !appStart || today.isSameOrAfter(moment(appStart).startOf('day'));
    const beforeEnd = !appEnd || today.isSameOrBefore(moment(appEnd).endOf('day'));
    return afterStart && beforeEnd;
};

const MAX_SEGMENTS = 24;

/** Chevron-style segmented progress; falls back to a solid bar for very long courses. */
const LessonProgress: React.FC<{ done: number; total: number }> = ({ done, total }) => {
    const pct = total > 0 ? Math.round((done / total) * 100) : 0;
    return (
        <div className="ccv-progress">
            <div className="ccv-progress__head">
                <span><strong>{done}</strong> of {total} lessons</span>
                <span className="ccv-progress__pct">{pct}%</span>
            </div>
            {total > 0 && total <= MAX_SEGMENTS ? (
                <div className="ccv-seg" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
                    {Array.from({ length: total }, (_, i) => (
                        <i key={i} className={i < done ? 'on' : ''} />
                    ))}
                </div>
            ) : (
                <div className="ccv-bar-solid" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
                    <div style={{ width: `${pct}%` }} />
                </div>
            )}
        </div>
    );
};

export const CourseCatalogView: React.FC<CourseCatalogViewProps> = ({
    courses,
    continueLearningCourse,
    continueLearningUnit,
    onSelectCourse,
    onContinueLearning,
    learnerCohortIds: propLearnerCohortIds,
    onNavigateTab
}) => {
    const toast = useToast();
    const [searchQuery, setSearchQuery] = useState('');
    const [activeCategory, setActiveCategory] = useState<CategoryKey>('ALL');
    const [durationFilter, setDurationFilter] = useState<string>('ALL');
    const [levelFilter, setLevelFilter] = useState<string>('ALL');
    const [viewMode, setViewMode] = useState<ViewMode>('grid');

    const [savingCourseIds, setSavingCourseIds] = useState<Set<string>>(() => new Set());
    const [liveCohortRunsMap, setLiveCohortRunsMap] = useState(() => new Map<string, LiveCohortRunDoc>());
    const [savedCourseIds, setSavedCourseIds] = useState<Set<string>>(() => new Set());
    const [resolvedCohortIds, setResolvedCohortIds] = useState<string[]>(() =>
        safeArray<string>(propLearnerCohortIds).map(id => String(id).trim().toLowerCase()).filter(Boolean)
    );
    const [completedUnitsByCourse, setCompletedUnitsByCourse] = useState(() => new Map<string, Set<string>>());

    // Auto-resolve and merge all signed-in learner's cohort identifiers across `learners` and `enrollments`
    useEffect(() => {
        const currentUser = auth.currentUser;
        const collected = new Set<string>(
            safeArray<string>(propLearnerCohortIds).map(id => String(id).trim().toLowerCase()).filter(Boolean)
        );
        setResolvedCohortIds(Array.from(collected));

        if (!currentUser?.uid && !currentUser?.email) return;

        const unsubs: (() => void)[] = [];
        const queriedEnrollmentKeys = new Set<string>();
        const syncCollected = () => setResolvedCohortIds(Array.from(collected));

        const extractCohortRefs = (data: Record<string, any>) => {
            if (typeof data.cohortId === 'string' && data.cohortId) {
                collected.add(data.cohortId.trim().toLowerCase());
            }
            if (typeof data.cohortName === 'string' && data.cohortName) {
                collected.add(data.cohortName.trim().toLowerCase());
            }
            if (Array.isArray(data.enrolledCohortIds)) {
                data.enrolledCohortIds.forEach((id: unknown) => {
                    if (typeof id === 'string' && id) collected.add(id.trim().toLowerCase());
                });
            }
            if (Array.isArray(data.enrollments)) {
                data.enrollments.forEach((e: { cohortId?: string; cohortName?: string }) => {
                    if (typeof e?.cohortId === 'string' && e.cohortId) collected.add(e.cohortId.trim().toLowerCase());
                    if (typeof e?.cohortName === 'string' && e.cohortName) collected.add(e.cohortName.trim().toLowerCase());
                });
            }
        };

        const subscribeEnrollmentsForKey = (learnerKey: string) => {
            const cleanKey = String(learnerKey || '').trim();
            if (!cleanKey || queriedEnrollmentKeys.has(cleanKey)) return;
            queriedEnrollmentKeys.add(cleanKey);

            unsubs.push(onSnapshot(
                query(collection(db, 'enrollments'), where('learnerId', '==', cleanKey)),
                snap => {
                    snap.docs.forEach(d => {
                        const data = d.data();
                        const status = String(data.status || '').toLowerCase();
                        if (!status.includes('drop') && status !== 'transferred') {
                            extractCohortRefs(data);
                        }
                    });
                    syncCollected();
                },
                err => console.warn('[CourseCatalogView] enrollments listener notice:', err)
            ));
        };

        const handleLearnerDoc = (docId: string, data: Record<string, any>) => {
            extractCohortRefs(data);
            subscribeEnrollmentsForKey(docId);
            if (typeof data.idNumber === 'string' && data.idNumber) subscribeEnrollmentsForKey(data.idNumber);
            if (typeof data.learnerId === 'string' && data.learnerId) subscribeEnrollmentsForKey(data.learnerId);
            syncCollected();
        };

        if (currentUser.uid) {
            subscribeEnrollmentsForKey(currentUser.uid);
            unsubs.push(onSnapshot(
                query(collection(db, 'learners'), where('authUid', '==', currentUser.uid)),
                snap => snap.docs.forEach(d => handleLearnerDoc(d.id, d.data())),
                err => console.warn('[CourseCatalogView] learners authUid listener notice:', err)
            ));
        }

        if (currentUser.email) {
            unsubs.push(onSnapshot(
                query(collection(db, 'learners'), where('email', '==', currentUser.email.toLowerCase().trim())),
                snap => snap.docs.forEach(d => handleLearnerDoc(d.id, d.data())),
                err => console.warn('[CourseCatalogView] learners email listener notice:', err)
            ));
        }

        return () => unsubs.forEach(u => u());
    }, [propLearnerCohortIds]);

    // Real-time listener for cohort_runs (pacing schedules, strict deadlines, cohort targeting)
    useEffect(() => {
        const q = query(
            collection(db, 'cohort_runs'),
            where('status', 'not-in', ['paused', 'draft', 'archived', 'cancelled'])
        );
        const unsubscribe = onSnapshot(q, (snapshot) => {
            const map = new Map<string, LiveCohortRunDoc>();
            snapshot.docs.forEach(docSnap => {
                const data = docSnap.data();
                const runData: LiveCohortRunDoc = { id: docSnap.id, ...data };
                map.set(docSnap.id, runData);
                if (data.containerId) {
                    map.set(`container_${data.containerId}`, runData);
                }
            });
            setLiveCohortRunsMap(map);
        }, (err) => {
            console.warn('[CourseCatalogView] cohort_runs listener notice:', err);
        });

        return () => unsubscribe();
    }, []);

    // Real-time learner unit progress listener to evaluate strict deadline overdue counts
    useEffect(() => {
        const currentUser = auth.currentUser;
        if (!currentUser?.uid) return;

        const q = query(collection(db, 'learner_content_progress'), where('userId', '==', currentUser.uid));
        const unsubscribe = onSnapshot(q, (snapshot) => {
            const map = new Map<string, Set<string>>();
            snapshot.docs.forEach(docSnap => {
                const data = docSnap.data();
                const keys = [data.cohortRunId, data.containerId, data.courseId].filter(Boolean) as string[];
                const completedIds: string[] = Array.isArray(data.completedUnitIds) ? [...data.completedUnitIds] : [];
                if (data.unitId && (data.completed === true || data.status === 'completed' || (data.watchPct || 0) >= 90)) {
                    completedIds.push(data.unitId);
                }
                keys.forEach(k => {
                    const existing = map.get(k) || new Set<string>();
                    completedIds.forEach(id => existing.add(id));
                    map.set(k, existing);
                });
            });
            setCompletedUnitsByCourse(map);
        }, (err) => {
            console.warn('[CourseCatalogView] learner_content_progress listener notice:', err);
        });

        return () => unsubscribe();
    }, []);

    // Real-time saved bookmarks listener
    useEffect(() => {
        const currentUser = auth.currentUser;
        if (!currentUser?.uid) return;

        const q = query(
            collection(db, 'learnerBookmarks'),
            where('userId', '==', currentUser.uid)
        );

        const unsubscribe = onSnapshot(q, (snapshot) => {
            const ids = new Set<string>();
            const prefix = `${currentUser.uid}_`;

            snapshot.docs.forEach(docSnap => {
                const data = docSnap.data();
                if (data.targetId) ids.add(data.targetId);
                if (data.cohortRunId) ids.add(data.cohortRunId);

                if (docSnap.id.startsWith(prefix)) {
                    ids.add(docSnap.id.substring(prefix.length));
                }
            });
            setSavedCourseIds(ids);
        }, (err) => {
            console.warn('[CourseCatalogView] Bookmarks listener notice:', err);
        });

        return () => unsubscribe();
    }, []);

    const enrichedCourses = useMemo((): ExtendedCatalogCourse[] => {
        const todayMoment = moment().startOf('day');
        const safeCourses = safeArray<CoursePackage>(courses);

        return safeCourses
            .map((course): ExtendedCatalogCourse | null => {
                const extCourse = course as ExtendedCatalogCourse;
                const runId = course.cohortRunId || extCourse.timelineId || extCourse.placementId || course.id;
                const liveRun = liveCohortRunsMap.get(runId) || liveCohortRunsMap.get(`container_${course.id}`);

                const rawRunStatus = String(
                    liveRun?.runStatus || liveRun?.status || extCourse.status || course.runStatus || ''
                ).toLowerCase();
                if (['paused', 'draft', 'archived', 'cancelled'].includes(rawRunStatus)) {
                    return null;
                }

                // 1. Cohort targeting check (case-insensitive across cohort IDs and names)
                const liveCohortIds = safeArray<string>(liveRun?.cohortIds);
                const extCohortIds = safeArray<string>(extCourse.cohortIds);
                const targetCohortIds: string[] =
                    liveCohortIds.length > 0 ? liveCohortIds
                        : typeof liveRun?.cohortId === 'string' && liveRun.cohortId ? [liveRun.cohortId]
                            : extCohortIds.length > 0 ? extCohortIds
                                : typeof extCourse.cohortId === 'string' && extCourse.cohortId ? [extCourse.cohortId]
                                    : [];

                const normalizedTargets = targetCohortIds.map(id => String(id).trim().toLowerCase()).filter(Boolean);
                const hasExistingProgress = (course.completedUnitsCount || 0) > 0 || Boolean(course.hasStarted);

                if (normalizedTargets.length > 0 && !normalizedTargets.includes('all') && !hasExistingProgress) {
                    const isUnassignedOnly = normalizedTargets.length === 1 && normalizedTargets[0] === 'unassigned';
                    const matchesLearnerCohort = resolvedCohortIds.some(cId => normalizedTargets.includes(cId));

                    if (isUnassignedOnly) {
                        if (resolvedCohortIds.length > 0) return null;
                    } else if (resolvedCohortIds.length > 0 && !matchesLearnerCohort) {
                        return null;
                    }
                }

                const timeConfig: FlexibleTimeConfig =
                    liveRun?.timeBoundConfig ||
                    (extCourse.timeBoundConfig as FlexibleTimeConfig | undefined) ||
                    {};

                const isTimeBound = timeConfig.isTimeBound !== undefined
                    ? Boolean(timeConfig.isTimeBound)
                    : Boolean(timeConfig.startDate || liveRun?.startDate || course.startDate);

                const startDate = isTimeBound
                    ? (timeConfig.startDate || liveRun?.startDate || course.startDate || undefined)
                    : undefined;
                const endDate = isTimeBound
                    ? (timeConfig.endDate || liveRun?.endDate || course.endDate || undefined)
                    : undefined;

                const appStartDate = liveRun?.applicationStartDate || course.applicationStartDate || extCourse.applicationStartDate || undefined;
                const appEndDate = liveRun?.applicationEndDate || course.applicationEndDate || extCourse.applicationEndDate || undefined;

                const enforceStrictDeadline = isTimeBound && (timeConfig.enforceStrictDeadline ?? extCourse.enforceStrictDeadline ?? true);
                const generatedSchedule: RunScheduleEntry[] = Array.isArray(liveRun?.generatedSchedule)
                    ? liveRun.generatedSchedule
                    : Array.isArray(extCourse.generatedSchedule)
                        ? extCourse.generatedSchedule
                        : [];

                const startMoment = startDate ? moment(startDate).startOf('day') : null;
                const endMoment = endDate ? moment(endDate).endOf('day') : null;
                const appStartMoment = appStartDate ? moment(appStartDate).startOf('day') : null;
                const appEndMoment = appEndDate ? moment(appEndDate).endOf('day') : null;

                // 2. Compute derived run status using Moment.js
                let derivedRunStatus: CohortRunStatus = (liveRun?.runStatus || liveRun?.status || course.runStatus || 'active') as CohortRunStatus;
                const isBeforeCourseStart = !startMoment || !startMoment.isValid() || todayMoment.isBefore(startMoment, 'day');

                if (
                    appStartMoment?.isValid() &&
                    appEndMoment?.isValid() &&
                    todayMoment.isBetween(appStartMoment, appEndMoment, 'day', '[]') &&
                    isBeforeCourseStart
                ) {
                    derivedRunStatus = 'open_for_applications';
                } else if (appEndMoment?.isValid() && todayMoment.isAfter(appEndMoment, 'day') && isBeforeCourseStart) {
                    derivedRunStatus = 'applications_closed';
                } else if (isTimeBound && startMoment?.isValid() && todayMoment.isBefore(startMoment, 'day')) {
                    derivedRunStatus = 'upcoming';
                } else if (isTimeBound && endMoment?.isValid() && todayMoment.isAfter(endMoment, 'day')) {
                    derivedRunStatus = 'ended';
                } else if (!isTimeBound || (startMoment?.isValid() && todayMoment.isSameOrAfter(startMoment, 'day'))) {
                    derivedRunStatus = 'active';
                }

                // 3. Evaluate overdue lessons & next upcoming due date from generatedSchedule via Moment.js
                const completedSet = completedUnitsByCourse.get(runId) || completedUnitsByCourse.get(course.id) || new Set<string>();
                let overdueLessonsCount = 0;
                let nextDueDate: string | undefined;

                if (isTimeBound && generatedSchedule.length > 0) {
                    const sortedSchedule = [...generatedSchedule].sort(
                        (a, b) => moment(a.dueDate).valueOf() - moment(b.dueDate).valueOf()
                    );
                    for (const entry of sortedSchedule) {
                        const isDone = completedSet.has(entry.unitId);
                        const dueMoment = moment(entry.dueDate).startOf('day');
                        if (!dueMoment.isValid()) continue;

                        if (!isDone && dueMoment.isBefore(todayMoment, 'day')) {
                            overdueLessonsCount++;
                        } else if (!isDone && !nextDueDate && dueMoment.isSameOrAfter(todayMoment, 'day')) {
                            nextDueDate = entry.dueDate;
                        }
                    }
                }

                const pacingModel: 'cohort_scheduled' | 'individual_self_paced' =
                    isTimeBound ? 'cohort_scheduled' : 'individual_self_paced';

                const resolvedTags = Array.isArray(liveRun?.tags) && liveRun.tags.length > 0
                    ? liveRun.tags
                    : safeArray<string>(course.tags);

                return {
                    ...extCourse,
                    title: liveRun?.name || course.title,
                    level: liveRun?.level || course.level,
                    tags: resolvedTags,
                    startDate,
                    endDate,
                    applicationStartDate: appStartDate,
                    applicationEndDate: appEndDate,
                    themeColor: liveRun?.themeColor || course.themeColor,
                    illustrationType: liveRun?.illustrationType || course.illustrationType,
                    timeBoundConfig: {
                        ...timeConfig,
                        isTimeBound,
                        startDate,
                        endDate,
                        enforceStrictDeadline
                    },
                    pacingModel,
                    runStatus: derivedRunStatus,
                    cohortIds: targetCohortIds,
                    generatedSchedule,
                    enforceStrictDeadline,
                    overdueLessonsCount,
                    nextDueDate,
                    contentVersion: liveRun?.contentVersion || liveRun?.currentVersion || extCourse.contentVersion || extCourse.currentVersion
                };
            })
            .filter((c): c is ExtendedCatalogCourse => c !== null);
    }, [courses, liveCohortRunsMap, resolvedCohortIds, completedUnitsByCourse]);

    const secamCount = useMemo(() => enrichedCourses.filter(c => c.framework === 'secam').length, [enrichedCourses]);
    const qctoCount = useMemo(() => enrichedCourses.filter(c => c.framework === 'qcto').length, [enrichedCourses]);
    const openCount = useMemo(() => enrichedCourses.filter(isApplicationWindowOpen).length, [enrichedCourses]);
    const inProgressCount = useMemo(
        () => enrichedCourses.filter(c => (c.completedUnitsCount || 0) > 0 || Boolean(c.hasStarted)).length,
        [enrichedCourses]
    );

    const savedCount = useMemo(() => enrichedCourses.filter(c => {
        const uniqueKey = c.cohortRunId || c.timelineId || c.id;
        return savedCourseIds.has(uniqueKey);
    }).length, [enrichedCourses, savedCourseIds]);

    const filteredCourses = useMemo(() => {
        let filtered = enrichedCourses;

        if (searchQuery.trim()) {
            const lowerQ = searchQuery.toLowerCase();
            filtered = filtered.filter(c =>
                c.title.toLowerCase().includes(lowerQ) ||
                safeArray<string>(c.tags).some(t => String(t).toLowerCase().includes(lowerQ))
            );
        }

        if (activeCategory === 'SECAM') {
            filtered = filtered.filter(c => c.framework === 'secam');
        } else if (activeCategory === 'QCTO') {
            filtered = filtered.filter(c => c.framework === 'qcto');
        } else if (activeCategory === 'OPEN') {
            filtered = filtered.filter(isApplicationWindowOpen);
        } else if (activeCategory === 'SAVED') {
            filtered = filtered.filter(c => {
                const uniqueKey = c.cohortRunId || c.timelineId || c.id;
                return savedCourseIds.has(uniqueKey);
            });
        }

        if (durationFilter !== 'ALL') {
            filtered = filtered.filter(c => {
                const w = calculateDurationWeeks(c);
                if (durationFilter === 'LESS_THAN_4') return w < 4;
                if (durationFilter === '1_TO_3_MONTHS') return w >= 4 && w <= 12;
                if (durationFilter === '3_PLUS_MONTHS') return w > 12;
                return true;
            });
        }

        if (levelFilter !== 'ALL') {
            filtered = filtered.filter(c =>
                String(c.level || 'beginner').toLowerCase() === levelFilter.toLowerCase()
            );
        }

        return [...filtered].sort((a, b) => {
            const aProgress = a.completedUnitsCount ? 1 : 0;
            const bProgress = b.completedUnitsCount ? 1 : 0;
            return bProgress - aProgress;
        });
    }, [enrichedCourses, searchQuery, activeCategory, durationFilter, levelFilter, savedCourseIds]);

    const hasActiveFilters =
        activeCategory !== 'ALL' || durationFilter !== 'ALL' || levelFilter !== 'ALL' || searchQuery !== '';

    const resetFilters = () => {
        setActiveCategory('ALL');
        setDurationFilter('ALL');
        setLevelFilter('ALL');
        setSearchQuery('');
    };

    const handleToggleBookmark = async (e: React.MouseEvent, course: ExtendedCatalogCourse) => {
        e.stopPropagation();
        const currentUser = auth.currentUser;
        if (!currentUser?.uid) {
            toast.warning("Please sign in to bookmark courses.");
            return;
        }

        const uniqueKey = course.cohortRunId || course.timelineId || course.id;

        setSavingCourseIds(prev => new Set(prev).add(uniqueKey));

        const isSaved = savedCourseIds.has(uniqueKey);
        const docId = `${currentUser.uid}_${uniqueKey}`;
        const bookmarkRef = doc(db, 'learnerBookmarks', docId);

        try {
            if (isSaved) {
                await deleteDoc(bookmarkRef);
                toast.info(`Removed "${course.title}" from saved courses.`);
            } else {
                await setDoc(bookmarkRef, {
                    userId: currentUser.uid,
                    targetId: uniqueKey,
                    courseId: course.id,
                    cohortRunId: course.cohortRunId || null,
                    unitTitle: course.title,
                    createdAt: serverTimestamp()
                });
                toast.success(`Saved "${course.title}" to bookmarks!`);
            }
        } catch (err) {
            console.error('[CourseCatalogView] Error toggling bookmark:', err);
            toast.error("Failed to update saved course.");
        } finally {
            setSavingCourseIds(prev => {
                const next = new Set(prev);
                next.delete(uniqueKey);
                return next;
            });
        }
    };

    const handleContinueLearningWrapper = () => {
        if (!continueLearningCourse || !continueLearningUnit) return;

        const url = new URL(window.location.href);
        url.searchParams.set('hubView', 'player');
        url.searchParams.set('courseId', continueLearningCourse.id);
        const extCrs = continueLearningCourse as ExtendedCatalogCourse;
        if (extCrs.cohortRunId) url.searchParams.set('cohortRunId', extCrs.cohortRunId);
        if (extCrs.timelineId) url.searchParams.set('timelineId', extCrs.timelineId);
        url.searchParams.set('unitId', continueLearningUnit.id);
        window.history.replaceState({}, '', url.toString());

        onContinueLearning();
    };

    const renderRunStatusBadge = (course: ExtendedCatalogCourse) => {
        if (course.pacingModel !== 'cohort_scheduled') {
            return (
                <span className="ccv-badge ccv-badge--self">
                    <InfinityIcon size={12} /> Self-paced
                </span>
            );
        }

        switch (course.runStatus) {
            case 'open_for_applications':
                return <span className="ccv-badge ccv-badge--open"><Send size={11} /> Applications open</span>;
            case 'applications_closed':
                return <span className="ccv-badge ccv-badge--closed"><Lock size={11} /> Applications closed</span>;
            case 'upcoming':
                return <span className="ccv-badge ccv-badge--soon"><Calendar size={11} /> Starts {formatDisplayDate(course.startDate)}</span>;
            case 'ended':
                return <span className="ccv-badge ccv-badge--ended">Ended {formatDisplayDate(course.endDate)}</span>;
            default:
                return <span className="ccv-badge ccv-badge--active"><span className="ccv-badge__dot" /> Active batch</span>;
        }
    };

    const tabs: { key: CategoryKey; label: string; icon: React.ReactNode; count: number; hot?: boolean }[] = [
        { key: 'ALL', label: 'All batches', icon: <BookOpen size={16} />, count: enrichedCourses.length },
        { key: 'SECAM', label: 'SECAM bootcamps', icon: <Zap size={16} />, count: secamCount },
        { key: 'QCTO', label: 'QCTO qualifications', icon: <GraduationCap size={16} />, count: qctoCount },
        { key: 'OPEN', label: 'Applications open', icon: <Send size={16} />, count: openCount, hot: openCount > 0 },
        { key: 'SAVED', label: 'Saved', icon: <Bookmark size={16} />, count: savedCount }
    ];

    return (
        <div className="ccv" style={{ display: 'flex', flexDirection: 'column', minHeight: '100%' }}>

            {/* ───── CONTINUE LEARNING ───── */}
            {continueLearningCourse && continueLearningUnit && (
                <section className="ccv-hero" aria-label="Continue learning">
                    <div className="ccv-hero__main">
                        <div className="ccv-hero__icon"><PlayCircle size={30} /></div>
                        <div style={{ minWidth: 0 }}>
                            <div className="ccv-hero__kicker">Pick up where you left off</div>
                            <h2 className="ccv-hero__title">{continueLearningCourse.title}</h2>
                            <div className="ccv-hero__unit">{continueLearningUnit.title}</div>
                        </div>
                    </div>
                    <Tooltip content="Jump straight into your current lesson in the player." placement="left">
                        <button type="button" className="ccv-hero__cta" onClick={handleContinueLearningWrapper}>
                            <span className="ccv-hero__cta-meta">
                                <Clock size={14} /> About {continueLearningUnit.estimatedMinutes || 15} min left
                            </span>
                            <span className="ccv-hero__cta-action">
                                Resume lesson <ChevronRight size={20} />
                            </span>
                        </button>
                    </Tooltip>
                </section>
            )}

            {/* ───── LIVE STATS ───── */}
            <section className="ccv-stats" aria-label="Catalog summary">
                <button type="button" className="ccv-stat" onClick={() => setActiveCategory('ALL')}>
                    <span className="ccv-stat__icon"><Layers size={20} /></span>
                    <span>
                        <div className="ccv-stat__value">{enrichedCourses.length}</div>
                        <div className="ccv-stat__label">Batches available</div>
                    </span>
                </button>
                <div className="ccv-stat">
                    <span className="ccv-stat__icon"><TrendingUp size={20} /></span>
                    <span>
                        <div className="ccv-stat__value">{inProgressCount}</div>
                        <div className="ccv-stat__label">In progress</div>
                    </span>
                </div>
                <button type="button" className={`ccv-stat ${openCount > 0 ? 'ccv-stat--hot' : ''}`} onClick={() => setActiveCategory('OPEN')}>
                    <span className="ccv-stat__icon"><Send size={20} /></span>
                    <span>
                        <div className="ccv-stat__value">{openCount}</div>
                        <div className="ccv-stat__label">Open for applications</div>
                    </span>
                </button>
                <button type="button" className="ccv-stat" onClick={() => setActiveCategory('SAVED')}>
                    <span className="ccv-stat__icon"><Bookmark size={20} /></span>
                    <span>
                        <div className="ccv-stat__value">{savedCount}</div>
                        <div className="ccv-stat__label">Saved for later</div>
                    </span>
                </button>
            </section>

            {/* ───── COMMAND BAR ───── */}
            <section className="ccv-bar" aria-label="Browse and filter">
                <div className="ccv-tabs" role="tablist">
                    {tabs.map(t => (
                        <button
                            key={t.key}
                            type="button"
                            role="tab"
                            aria-selected={activeCategory === t.key}
                            className={`ccv-tab ${activeCategory === t.key ? 'is-active' : ''}`}
                            onClick={() => setActiveCategory(t.key)}
                        >
                            {t.icon}
                            {t.label}
                            <span className={`ccv-tab__count ${t.hot ? 'ccv-tab__count--hot' : ''}`}>{t.count}</span>
                        </button>
                    ))}
                </div>

                <div className="ccv-tools">
                    <label className="ccv-search">
                        <Search size={16} />
                        <input
                            type="text"
                            placeholder="Search by title or tag"
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                            aria-label="Search courses"
                        />
                        {searchQuery && (
                            <button
                                type="button"
                                onClick={() => setSearchQuery('')}
                                aria-label="Clear search"
                                style={{ background: 'none', border: 0, cursor: 'pointer', color: 'inherit', display: 'grid', placeItems: 'center' }}
                            >
                                <X size={14} />
                            </button>
                        )}
                    </label>

                    <label className="ccv-select">
                        <span>Duration</span>
                        <select value={durationFilter} onChange={(e) => setDurationFilter(e.target.value)}>
                            <option value="ALL">Any</option>
                            <option value="LESS_THAN_4">Under 4 weeks</option>
                            <option value="1_TO_3_MONTHS">4 – 12 weeks</option>
                            <option value="3_PLUS_MONTHS">Over 12 weeks</option>
                        </select>
                    </label>

                    <label className="ccv-select">
                        <span>Level</span>
                        <select value={levelFilter} onChange={(e) => setLevelFilter(e.target.value)}>
                            <option value="ALL">All</option>
                            <option value="BEGINNER">Beginner</option>
                            <option value="INTERMEDIATE">Intermediate</option>
                            <option value="ADVANCED">Advanced</option>
                        </select>
                    </label>

                    <div className="ccv-view" role="group" aria-label="Layout">
                        <button type="button" className={viewMode === 'grid' ? 'is-active' : ''} onClick={() => setViewMode('grid')} aria-label="Grid view" aria-pressed={viewMode === 'grid'}>
                            <LayoutGrid size={16} />
                        </button>
                        <button type="button" className={viewMode === 'list' ? 'is-active' : ''} onClick={() => setViewMode('list')} aria-label="List view" aria-pressed={viewMode === 'list'}>
                            <List size={16} />
                        </button>
                    </div>

                    {hasActiveFilters && (
                        <button type="button" className="ccv-reset" onClick={resetFilters}>
                            <X size={14} /> Reset filters
                        </button>
                    )}
                </div>
            </section>

            <div className="ccv-resultline">
                <span>
                    Showing <strong>{filteredCourses.length}</strong> of {enrichedCourses.length} batches
                </span>
            </div>

            {/* ───── COURSE CARDS ───── */}
            <div className={`ccv-grid ${viewMode === 'list' ? 'ccv-grid--list' : ''}`}>
                {filteredCourses.length === 0 ? (
                    <div className="ccv-empty">
                        <Layers size={36} style={{ opacity: 0.4 }} />
                        <h3>No courses match</h3>
                        <p>
                            {hasActiveFilters
                                ? 'Try a different category or clear your filters to see every batch.'
                                : 'There are no batches assigned to you yet. Check back soon or contact your facilitator.'}
                        </p>
                        {hasActiveFilters && (
                            <button type="button" className="lfm-btn lfm-btn--primary" onClick={resetFilters}>
                                Reset filters
                            </button>
                        )}
                    </div>
                ) : (
                    filteredCourses.map(course => {
                        const uniqueKey = course.cohortRunId || course.timelineId || course.id;
                        const isSecam = course.framework === 'secam';
                        const totalUnits = course.totalUnitsCount || 0;
                        const completedUnits = course.completedUnitsCount || 0;
                        const progressPct = totalUnits > 0 ? Math.round((completedUnits / totalUnits) * 100) : 0;
                        const hasStarted = progressPct > 0 || Boolean(course.hasStarted);
                        const durationWeeks = calculateDurationWeeks(course);
                        const isTimeBound = course.pacingModel === 'cohort_scheduled';
                        const overdueCount = course.overdueLessonsCount || 0;
                        const tags = safeArray<string>(course.tags).slice(0, 4);

                        const theme = getThemeStyles(course.themeColor, course.framework);
                        const accentColor = course.themeColor || theme.borderTopColor || '#0284c7';

                        const isSaved = savedCourseIds.has(uniqueKey);
                        const isSaving = savingCourseIds.has(uniqueKey);

                        const open = () => onSelectCourse(course as unknown as CoursePackage);

                        return (
                            <article
                                key={uniqueKey}
                                className="ccv-card"
                                style={{ '--accent': accentColor } as React.CSSProperties}
                                tabIndex={0}
                                onClick={open}
                                onKeyDown={(e) => {
                                    if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                                        e.preventDefault();
                                        open();
                                    }
                                }}
                            >
                                {/* COVER */}
                                <div
                                    className="ccv-cover"
                                    style={{ background: theme.gradient || 'linear-gradient(135deg, #0284c7 0%, #073f4e 100%)' }}
                                >
                                    <div className="ccv-cover__dots" />
                                    <div className="ccv-cover__shade" />

                                    <div className="ccv-cover__art">
                                        <CourseIllustrationGraphic
                                            type={course.illustrationType || 'code'}
                                            themeColor={accentColor}
                                            framework={course.framework}
                                            size={64}
                                        />
                                    </div>

                                    <div className="ccv-cover__top">
                                        <div className="ccv-cover__badges">
                                            {renderRunStatusBadge(course)}
                                            {isTimeBound && course.enforceStrictDeadline && (
                                                <Tooltip content="Strict deadlines: lessons lock after their due date." placement="top">
                                                    <span className="ccv-badge ccv-badge--strict"><Lock size={10} /> Strict pacing</span>
                                                </Tooltip>
                                            )}
                                        </div>

                                        <Tooltip content={isSaved ? 'Remove from saved courses' : 'Save this course'} placement="left">
                                            <button
                                                type="button"
                                                className="ccv-bookmark"
                                                onClick={(e) => handleToggleBookmark(e, course)}
                                                disabled={isSaving}
                                                aria-label={isSaved ? 'Remove bookmark' : 'Save course'}
                                                aria-pressed={isSaved}
                                            >
                                                {isSaving ? (
                                                    <Loader2 size={16} className="lfm-spin" color={accentColor} />
                                                ) : (
                                                    <Bookmark
                                                        size={16}
                                                        fill={isSaved ? accentColor : 'none'}
                                                        color={isSaved ? accentColor : '#64748b'}
                                                    />
                                                )}
                                            </button>
                                        </Tooltip>
                                    </div>

                                    <span className="ccv-cover__fw">{isSecam ? 'SECAM Agile' : 'QCTO Accredited'}</span>
                                </div>

                                {/* BODY */}
                                <div className="ccv-body">
                                    <div>
                                        <div className="ccv-blueprint">
                                            {course.parentCourseTitle || (isSecam ? 'CodeTribe Academy' : 'QCTO standard specification')}
                                            {course.contentVersion ? ` • ${course.contentVersion}` : ''}
                                        </div>
                                        <h3 className="ccv-title">{course.title}</h3>
                                    </div>

                                    <dl className="ccv-facts">
                                        <div className="ccv-fact">
                                            <dt><Clock size={12} /> Duration</dt>
                                            <dd>{durationWeeks} {durationWeeks === 1 ? 'week' : 'weeks'}</dd>
                                        </div>
                                        <div className="ccv-fact">
                                            <dt><BarChart3 size={12} /> Level</dt>
                                            <dd>{course.level || 'Beginner'}</dd>
                                        </div>
                                        <div className="ccv-fact">
                                            <dt><Timer size={12} /> Workload</dt>
                                            <dd>{(course.contentHours || 0) + (course.courseworkHours || 0)}h total</dd>
                                        </div>
                                    </dl>

                                    {isTimeBound && (course.startDate || course.endDate) && (
                                        <div className="ccv-note">
                                            <Calendar size={14} />
                                            <span>{formatDisplayDate(course.startDate) || 'TBD'} → {formatDisplayDate(course.endDate) || 'TBD'}</span>
                                        </div>
                                    )}

                                    {isTimeBound && overdueCount > 0 ? (
                                        <div className={`ccv-note ${course.enforceStrictDeadline ? 'ccv-note--danger' : 'ccv-note--warn'}`}>
                                            <AlertTriangle size={14} />
                                            <span>
                                                {overdueCount} lesson{overdueCount === 1 ? '' : 's'} past due
                                                {course.enforceStrictDeadline ? ' and locked' : ''}
                                            </span>
                                        </div>
                                    ) : isTimeBound && course.nextDueDate ? (
                                        <div className="ccv-note">
                                            <Clock size={14} />
                                            <span>Next lesson due {formatDisplayDate(course.nextDueDate)}</span>
                                        </div>
                                    ) : null}

                                    {tags.length > 0 && (
                                        <div className="ccv-tags">
                                            {tags.map(tag => (
                                                <span key={tag} className="ccv-tag">{tag}</span>
                                            ))}
                                        </div>
                                    )}

                                    <LessonProgress done={completedUnits} total={totalUnits} />
                                </div>

                                {/* FOOTER CTA */}
                                <div className="ccv-foot">
                                    <button
                                        type="button"
                                        className={`ccv-cta ${hasStarted ? 'ccv-cta--resume' : 'ccv-cta--start'}`}
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            open();
                                        }}
                                    >
                                        {hasStarted ? 'Resume course' : 'Start course'}
                                        <ArrowRight size={16} />
                                    </button>
                                </div>
                            </article>
                        );
                    })
                )}
            </div>

            {/* ───── PERSISTENT FOOTER ───── */}
            <footer
                className="ccv-help"
                style={{
                    marginTop: 'auto',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: '1rem'
                }}
            >
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.85rem' }}>
                    <HelpCircle size={28} style={{ flexShrink: 0 }} />
                    <div>
                        <h4>Stuck on a lesson?</h4>
                        <p>
                            Message your facilitator directly, ask peers in your cohort channel, or use the AI Sandbox inside any lesson for instant debugging help.
                        </p>
                    </div>
                </div>

                {onNavigateTab && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
                        <button
                            type="button"
                            className="lfm-btn lfm-btn--green"
                            onClick={() => onNavigateTab('coaching')}
                        >
                            Coaching &amp; Support
                        </button>
                        <button
                            type="button"
                            className="lfm-btn lfm-btn--ghost"
                            style={{ background: 'rgba(255,255,255,0.1)', color: '#ffffff', borderColor: 'rgba(255,255,255,0.28)' }}
                            onClick={() => onNavigateTab('community')}
                        >
                            Cohort Community
                        </button>
                    </div>
                )}
            </footer>
        </div>
    );
};
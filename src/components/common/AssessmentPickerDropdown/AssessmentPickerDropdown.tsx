// src/components/common/AssessmentPickerDropdown/AssessmentPickerDropdown.tsx

import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { collection, getDocs, query } from 'firebase/firestore';
import { db } from '../../../lib/firebase';
import {
    Search, ChevronDown, X, Calendar, Users, Filter,
    Check, Award, ShieldCheck, ClipboardCheck, RotateCcw
} from 'lucide-react';


export interface AssessmentPickerCohort {
    id: string;
    name: string;
}

export interface AssessmentPickerItem {
    id: string;
    title?: string;
    type?: string;
    moduleType?: string;
    totalMarks?: number;
    status?: string;
    cohortId?: string;
    cohortIds?: string[];
    linkedModuleCode?: string;
    moduleInfo?: {
        moduleNumber?: string;
        title?: string;
        qualificationTitle?: string;
    };
    scheduledDate?: any;
    createdAt?: any;
    lastUpdated?: any;
}

interface AssessmentPickerDropdownProps {
    assessments: AssessmentPickerItem[];
    cohorts?: AssessmentPickerCohort[];
    selectedId: string | null;
    onSelect: (id: string | null) => void;
    slotType: 'formative' | 'summative' | 'other';
    loading?: boolean;
    disabled?: boolean;
    placeholder?: string;
}

type DateFilterPreset = 'all' | 'today' | 'this_week' | 'this_month' | 'last_30_days' | 'this_year' | 'custom';
type Tone = 'ok' | 'info' | 'warn' | 'crit' | 'neutral' | 'violet';

const FORMATIVE_TYPES = ['formative', 'Developmental Activity', 'Practice Set'];
const SUMMATIVE_TYPES = ['summative', 'Practical Observation', 'Workplace Logbook'];

// Module-level cache so multiple dropdowns share one Firestore read
let cachedFirestoreCohorts: AssessmentPickerCohort[] | null = null;
let cohortsFetchPromise: Promise<AssessmentPickerCohort[]> | null = null;

async function loadAllCohortsFromFirestore(): Promise<AssessmentPickerCohort[]> {
    if (cachedFirestoreCohorts && cachedFirestoreCohorts.length > 0) {
        return cachedFirestoreCohorts;
    }
    if (cohortsFetchPromise) {
        return cohortsFetchPromise;
    }
    cohortsFetchPromise = getDocs(query(collection(db, 'cohorts')))
        .then((snap) => {
            const list: AssessmentPickerCohort[] = snap.docs
                .map((d) => {
                    const data = d.data() as any;
                    const resolvedName = (
                        data.name ||
                        data.cohortName ||
                        data.title ||
                        data.className ||
                        ''
                    )
                        .toString()
                        .trim();
                    return { id: d.id, name: resolvedName };
                })
                .filter((c) => Boolean(c.name));
            cachedFirestoreCohorts = list;
            return list;
        })
        .catch((err) => {
            console.error('[AssessmentPickerDropdown] Failed to fetch cohorts:', err);
            cohortsFetchPromise = null;
            return [];
        });
    return cohortsFetchPromise;
}

const parseDateMs = (val: any): number | null => {
    if (!val) return null;
    if (typeof val?.toMillis === 'function') return val.toMillis();
    if (typeof val?.seconds === 'number') return val.seconds * 1000;
    if (val instanceof Date) return Number.isNaN(val.getTime()) ? null : val.getTime();
    const parsed = new Date(val).getTime();
    return Number.isNaN(parsed) ? null : parsed;
};

const formatDisplayDate = (ms: number | null): string => {
    if (!ms) return '';
    return new Date(ms).toLocaleDateString('en-ZA', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
    });
};

const getAssessmentCohortIds = (a: AssessmentPickerItem): string[] => {
    const ids = new Set<string>();
    if (Array.isArray(a.cohortIds)) {
        a.cohortIds.forEach((id) => {
            if (id) ids.add(String(id));
        });
    }
    if (a.cohortId) {
        ids.add(String(a.cohortId));
    }
    return Array.from(ids);
};

const getRelevantDateMs = (a: AssessmentPickerItem): { ms: number | null; kind: 'Scheduled' | 'Created' } => {
    const sched = parseDateMs(a.scheduledDate);
    if (sched) return { ms: sched, kind: 'Scheduled' };
    const created = parseDateMs(a.createdAt) || parseDateMs(a.lastUpdated);
    return { ms: created, kind: 'Created' };
};

const getStatusTone = (status?: string): { tone: Tone; isLive: boolean; label: string } => {
    const s = (status || 'draft').toLowerCase();
    if (s === 'active' || s === 'published') {
        return { tone: 'ok', isLive: true, label: status || 'Active' };
    }
    if (s === 'scheduled' || s === 'upcoming') {
        return { tone: 'warn', isLive: false, label: status || 'Scheduled' };
    }
    return { tone: 'neutral', isLive: false, label: status || 'Draft' };
};

const getModuleTone = (moduleType?: string): Tone => {
    const m = (moduleType || '').toLowerCase();
    if (m === 'practical') return 'violet';
    if (m === 'workplace') return 'warn';
    return 'info';
};

export const AssessmentPickerDropdown: React.FC<AssessmentPickerDropdownProps> = ({
    assessments,
    cohorts = [],
    selectedId,
    onSelect,
    slotType,
    loading = false,
    disabled = false,
    placeholder = 'Select Assessment Instrument',
}) => {
    const [isOpen, setIsOpen] = useState(false);
    const [searchTerm, setSearchTerm] = useState('');
    const [selectedCohortId, setSelectedCohortId] = useState<string>('all');
    const [moduleTypeFilter, setModuleTypeFilter] = useState<string>('all');
    const [datePreset, setDatePreset] = useState<DateFilterPreset>('all');
    const [customDateFrom, setCustomDateFrom] = useState<string>('');
    const [customDateTo, setCustomDateTo] = useState<string>('');
    const [includeAllSlotTypes, setIncludeAllSlotTypes] = useState<boolean>(false);

    const [internalCohorts, setInternalCohorts] = useState<AssessmentPickerCohort[]>(
        () => cachedFirestoreCohorts || []
    );

    useEffect(() => {
        if (cohorts && cohorts.length > 0) return;
        let isMounted = true;
        loadAllCohortsFromFirestore().then((list) => {
            if (isMounted && list.length > 0) {
                setInternalCohorts(list);
            }
        });
        return () => {
            isMounted = false;
        };
    }, [cohorts]);

    const effectiveCohorts = useMemo(() => {
        const map = new Map<string, AssessmentPickerCohort>();
        internalCohorts.forEach((c) => {
            if (c?.id && c?.name?.trim()) {
                map.set(String(c.id), { id: String(c.id), name: c.name.trim() });
            }
        });
        (cohorts || []).forEach((c: any) => {
            const resolvedName = (c?.name || c?.cohortName || c?.title || '').toString().trim();
            if (c?.id && resolvedName) {
                map.set(String(c.id), { id: String(c.id), name: resolvedName });
            }
        });
        return Array.from(map.values());
    }, [internalCohorts, cohorts]);

    const triggerRef = useRef<HTMLDivElement>(null);
    const menuRef = useRef<HTMLDivElement>(null);
    const searchInputRef = useRef<HTMLInputElement>(null);

    const [menuPos, setMenuPos] = useState<{
        top?: number;
        bottom?: number;
        left: number;
        width: number;
        maxHeight: number;
    }>({ top: 0, left: 0, width: 540, maxHeight: 460 });

    const cohortNameMap = useMemo(() => {
        const map = new Map<string, string>();
        effectiveCohorts.forEach((c) => {
            if (c?.id && c?.name) {
                map.set(c.id, c.name);
            }
        });
        return map;
    }, [effectiveCohorts]);

    const cohortOptions = useMemo(() => {
        return [...effectiveCohorts].sort((a, b) => a.name.localeCompare(b.name));
    }, [effectiveCohorts]);

    const resolveCohortSummary = useCallback(
        (a: AssessmentPickerItem): { label: string; hasCohorts: boolean } => {
            const cIds = getAssessmentCohortIds(a);
            if (cIds.length === 0) {
                return { label: 'No cohort', hasCohorts: false };
            }
            const resolvedNames = cIds
                .map((id) => cohortNameMap.get(id))
                .filter((name): name is string => Boolean(name));

            if (resolvedNames.length === 0) {
                return {
                    label: `${cIds.length} Assigned Cohort${cIds.length === 1 ? '' : 's'}`,
                    hasCohorts: true,
                };
            }

            const visible = resolvedNames.slice(0, 2);
            const remaining = cIds.length - visible.length;
            return {
                label: `${visible.join(', ')}${remaining > 0 ? ` +${remaining}` : ''}`,
                hasCohorts: true,
            };
        },
        [cohortNameMap]
    );

    const selectedAssessment = useMemo(
        () => assessments.find((a) => a.id === selectedId) || null,
        [assessments, selectedId]
    );

    const matchesSlotType = useCallback(
        (a: AssessmentPickerItem) => {
            if (includeAllSlotTypes) return true;
            const t = a.type || '';
            if (slotType === 'formative') return FORMATIVE_TYPES.includes(t);
            if (slotType === 'summative') return SUMMATIVE_TYPES.includes(t);
            return !FORMATIVE_TYPES.includes(t) && !SUMMATIVE_TYPES.includes(t);
        },
        [includeAllSlotTypes, slotType]
    );

    const slotPoolCount = useMemo(
        () => assessments.filter(matchesSlotType).length,
        [assessments, matchesSlotType]
    );

    const filteredAssessments = useMemo(() => {
        const now = new Date();
        const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
        const endOfToday = startOfToday + 86400000 - 1;

        const dayOfWeek = now.getDay();
        const startOfWeek = startOfToday - dayOfWeek * 86400000;
        const endOfWeek = startOfWeek + 7 * 86400000 - 1;

        const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
        const endOfMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999).getTime();

        const startOfYear = new Date(now.getFullYear(), 0, 1).getTime();
        const endOfYear = new Date(now.getFullYear(), 11, 31, 23, 59, 59, 999).getTime();

        const fromCustomMs = customDateFrom ? new Date(`${customDateFrom}T00:00:00`).getTime() : null;
        const toCustomMs = customDateTo ? new Date(`${customDateTo}T23:59:59.999`).getTime() : null;

        const term = searchTerm.trim().toLowerCase();

        return assessments
            .filter((a) => {
                if (!matchesSlotType(a)) return false;

                if (moduleTypeFilter !== 'all') {
                    const modT = (a.moduleType || '').toLowerCase();
                    if (modT !== moduleTypeFilter) return false;
                }

                const cIds = getAssessmentCohortIds(a);
                if (selectedCohortId === 'unassigned') {
                    if (cIds.length > 0) return false;
                } else if (selectedCohortId !== 'all') {
                    if (!cIds.includes(selectedCohortId)) return false;
                }

                if (datePreset !== 'all') {
                    const { ms } = getRelevantDateMs(a);
                    if (!ms) return false;

                    if (datePreset === 'today' && (ms < startOfToday || ms > endOfToday)) return false;
                    if (datePreset === 'this_week' && (ms < startOfWeek || ms > endOfWeek)) return false;
                    if (datePreset === 'this_month' && (ms < startOfMonth || ms > endOfMonth)) return false;
                    if (datePreset === 'last_30_days' && ms < now.getTime() - 30 * 86400000) return false;
                    if (datePreset === 'this_year' && (ms < startOfYear || ms > endOfYear)) return false;
                    if (datePreset === 'custom') {
                        if (fromCustomMs && ms < fromCustomMs) return false;
                        if (toCustomMs && ms > toCustomMs) return false;
                    }
                }

                if (term) {
                    const cohortNamesJoined = cIds
                        .map((id) => cohortNameMap.get(id) || '')
                        .filter(Boolean)
                        .join(' ')
                        .toLowerCase();
                    const modNum = (a.moduleInfo?.moduleNumber || a.linkedModuleCode || '').toLowerCase();
                    const qualTitle = (a.moduleInfo?.qualificationTitle || '').toLowerCase();
                    const title = (a.title || '').toLowerCase();
                    const typeStr = (a.type || '').toLowerCase();

                    const hit =
                        title.includes(term) ||
                        modNum.includes(term) ||
                        qualTitle.includes(term) ||
                        cohortNamesJoined.includes(term) ||
                        typeStr.includes(term);

                    if (!hit) return false;
                }

                return true;
            })
            .sort((a, b) => {
                const dA = getRelevantDateMs(a).ms || 0;
                const dB = getRelevantDateMs(b).ms || 0;
                return dB - dA;
            });
    }, [
        assessments,
        matchesSlotType,
        moduleTypeFilter,
        selectedCohortId,
        datePreset,
        customDateFrom,
        customDateTo,
        searchTerm,
        cohortNameMap,
    ]);

    const updatePosition = useCallback(() => {
        const el = triggerRef.current;
        if (!el) return;
        const rect = el.getBoundingClientRect();
        const viewportH = window.innerHeight;
        const viewportW = window.innerWidth;

        const spaceBelow = viewportH - rect.bottom - 12;
        const spaceAbove = rect.top - 12;
        const desiredWidth = Math.max(rect.width, 540);
        const clampedWidth = Math.min(desiredWidth, viewportW - 24);
        const clampedLeft = Math.max(12, Math.min(rect.left, viewportW - clampedWidth - 12));

        if (spaceBelow >= 340 || spaceBelow >= spaceAbove) {
            setMenuPos({
                top: rect.bottom + 4,
                left: clampedLeft,
                width: clampedWidth,
                maxHeight: Math.max(260, Math.min(480, spaceBelow)),
            });
        } else {
            setMenuPos({
                bottom: viewportH - rect.top + 4,
                left: clampedLeft,
                width: clampedWidth,
                maxHeight: Math.max(260, Math.min(480, spaceAbove)),
            });
        }
    }, []);

    useEffect(() => {
        if (!isOpen) return;
        updatePosition();
        const timer = window.setTimeout(() => searchInputRef.current?.focus(), 30);

        const handleOutsideClick = (e: MouseEvent) => {
            const target = e.target as Node;
            if (
                triggerRef.current &&
                !triggerRef.current.contains(target) &&
                menuRef.current &&
                !menuRef.current.contains(target)
            ) {
                setIsOpen(false);
            }
        };

        const handleEscape = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                e.stopPropagation();
                setIsOpen(false);
            }
        };

        window.addEventListener('resize', updatePosition);
        window.addEventListener('scroll', updatePosition, true);
        document.addEventListener('mousedown', handleOutsideClick);
        document.addEventListener('keydown', handleEscape, true);

        return () => {
            window.clearTimeout(timer);
            window.removeEventListener('resize', updatePosition);
            window.removeEventListener('scroll', updatePosition, true);
            document.removeEventListener('mousedown', handleOutsideClick);
            document.removeEventListener('keydown', handleEscape, true);
        };
    }, [isOpen, updatePosition]);

    const hasActiveFilters =
        searchTerm.trim() !== '' ||
        selectedCohortId !== 'all' ||
        moduleTypeFilter !== 'all' ||
        datePreset !== 'all' ||
        includeAllSlotTypes;

    const resetFilters = () => {
        setSearchTerm('');
        setSelectedCohortId('all');
        setModuleTypeFilter('all');
        setDatePreset('all');
        setCustomDateFrom('');
        setCustomDateTo('');
        setIncludeAllSlotTypes(false);
    };

    const SlotIcon =
        slotType === 'summative'
            ? Award
            : slotType === 'formative'
                ? ShieldCheck
                : ClipboardCheck;

    const slotHeading =
        slotType === 'summative'
            ? 'Summative Instruments'
            : slotType === 'formative'
                ? 'Formative Practice Drills'
                : 'Assignments & Tasks';

    const selectedCohortSummary = selectedAssessment ? resolveCohortSummary(selectedAssessment) : null;
    const selectedDateMeta = selectedAssessment ? getRelevantDateMs(selectedAssessment) : null;
    const selectedStatusMeta = selectedAssessment ? getStatusTone(selectedAssessment.status) : null;
    const triggerTone: Tone = selectedAssessment ? (selectedStatusMeta?.tone || 'ok') : 'info';

    return (
        <div ref={triggerRef} className="do-page do-dir-page" style={{ background: 'transparent', padding: 0 }}>
            {/* ── TRIGGER ── */}
            <div
                role="button"
                tabIndex={disabled || loading ? -1 : 0}
                aria-expanded={isOpen}
                onClick={() => {
                    if (!disabled && !loading) setIsOpen((prev) => !prev);
                }}
                onKeyDown={(e) => {
                    if ((e.key === 'Enter' || e.key === ' ') && !disabled && !loading) {
                        e.preventDefault();
                        setIsOpen((prev) => !prev);
                    }
                }}
                className={`do-panel do-reg-row do-t-${triggerTone}`}
                style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '10px',
                    padding: '8px 12px',
                    borderTopWidth: '1px',
                    borderColor: isOpen ? 'var(--mlab-blue)' : 'var(--mlab-border)',
                    cursor: disabled || loading ? 'not-allowed' : 'pointer',
                    opacity: disabled ? 0.65 : 1,
                }}
            >
                <div className="do-reg-learner" style={{ flex: 1, minWidth: 0 }}>
                    <span className="do-reg-avatar">
                        <SlotIcon size={16} />
                    </span>

                    {loading ? (
                        <div className="do-reg-learner__meta">
                            <span>Loading assessments…</span>
                        </div>
                    ) : selectedAssessment ? (
                        <div className="do-reg-learner__meta" style={{ flex: 1 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0 }}>
                                <span className="do-chip" style={{ flexShrink: 0 }}>
                                    {(selectedAssessment.moduleType || 'KM').toUpperCase()}
                                </span>
                                <strong style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                    {selectedAssessment.title || 'Untitled Assessment'}
                                </strong>
                                <span className="do-chip" style={{ flexShrink: 0 }}>
                                    {selectedAssessment.totalMarks || 0} Marks
                                </span>
                            </div>

                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', fontSize: '0.72rem', color: 'var(--do-muted)' }}>
                                {(selectedAssessment.moduleInfo?.moduleNumber || selectedAssessment.linkedModuleCode) && (
                                    <span style={{ fontWeight: 700, color: 'var(--do-ink)' }}>
                                        {selectedAssessment.moduleInfo?.moduleNumber || selectedAssessment.linkedModuleCode}
                                    </span>
                                )}
                                {selectedCohortSummary?.hasCohorts && (
                                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                                        <Users size={11} />
                                        {selectedCohortSummary.label}
                                    </span>
                                )}
                                {selectedDateMeta?.ms && (
                                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                                        <Calendar size={11} />
                                        {selectedDateMeta.kind}: {formatDisplayDate(selectedDateMeta.ms)}
                                    </span>
                                )}
                            </div>
                        </div>
                    ) : (
                        <div className="do-reg-learner__meta">
                            <span>{placeholder}</span>
                        </div>
                    )}
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0 }}>
                    {selectedStatusMeta && (
                        <span className={`do-status do-t-${selectedStatusMeta.tone}`}>
                            {selectedStatusMeta.isLive && <i className="do-dot" />}
                            {selectedStatusMeta.label}
                        </span>
                    )}
                    {selectedAssessment && !disabled && (
                        <button
                            type="button"
                            className="do-btn do-btn--crit do-btn--xs"
                            onClick={(e) => {
                                e.stopPropagation();
                                onSelect(null);
                            }}
                            title="Clear selected assessment"
                            aria-label="Clear selected assessment"
                        >
                            <X size={12} />
                        </button>
                    )}
                    <span className="do-btn do-btn--outline do-btn--xs">
                        <ChevronDown
                            size={14}
                            style={{
                                transform: isOpen ? 'rotate(180deg)' : 'rotate(0deg)',
                                transition: 'transform 0.16s ease',
                            }}
                        />
                    </span>
                </div>
            </div>

            {/* ── PORTAL POPOVER (Matches LearnerDirectoryView .do-hero + .do-toolbar + .do-field) ── */}
            {isOpen &&
                createPortal(
                    <div
                        ref={menuRef}
                        className="do-page do-dir-page do-panel"
                        onClick={(e) => e.stopPropagation()}
                        style={{
                            position: 'fixed',
                            top: menuPos.top,
                            bottom: menuPos.bottom,
                            left: menuPos.left,
                            width: menuPos.width,
                            maxHeight: menuPos.maxHeight,
                            zIndex: 10050,
                            padding: 0,
                            border: '1px solid var(--do-ink)',
                            boxShadow: 'var(--do-sh-3)',
                            overflow: 'hidden',
                        }}
                    >
                        {/* ── HERO HEADER BAND (.do-hero) ── */}
                        <div className="do-hero" style={{ padding: '0.75rem 1rem', flexShrink: 0 }}>
                            <div className="do-hero__left" style={{ gap: '0.75rem' }}>
                                <div className="do-hero__icon" style={{ width: 34, height: 34 }}>
                                    <SlotIcon size={16} />
                                </div>
                                <div>
                                    <span className="do-hero__eyebrow">Assessment Registry · Selector</span>
                                    <h4 className="do-hero__title" style={{ fontSize: '0.92rem' }}>{slotHeading}</h4>
                                </div>
                            </div>
                            <span className="do-pill is-ok">
                                {filteredAssessments.length} / {slotPoolCount} Available
                            </span>
                        </div>

                        {/* ── MASTER DIRECTORY TOOLBAR (.do-toolbar + .do-field) ── */}
                        <div className="do-toolbar" style={{ margin: 0, borderLeft: 'none', borderRight: 'none', borderTop: 'none', flexShrink: 0 }}>
                            <div className="do-toolbar__left" style={{ flex: 1 }}>
                                <div className="do-field" style={{ flex: 1, minWidth: 220 }}>
                                    <Search size={14} />
                                    <input
                                        ref={searchInputRef}
                                        type="text"
                                        placeholder="Search by title, module code or cohort…"
                                        value={searchTerm}
                                        onChange={(e) => setSearchTerm(e.target.value)}
                                        style={{ width: '100%' }}
                                    />
                                    {searchTerm && (
                                        <button
                                            type="button"
                                            onClick={() => setSearchTerm('')}
                                            aria-label="Clear search"
                                            style={{ background: 'none', border: 'none', cursor: 'pointer', display: 'flex', padding: 0 }}
                                        >
                                            <X size={13} color="var(--do-muted)" />
                                        </button>
                                    )}
                                </div>

                                <div className="do-field">
                                    <Users size={13} />
                                    <span>Cohort:</span>
                                    <select
                                        value={selectedCohortId}
                                        onChange={(e) => setSelectedCohortId(e.target.value)}
                                    >
                                        <option value="all">All Cohorts ({cohortOptions.length})</option>
                                        <option value="unassigned">Unassigned / No Cohort</option>
                                        {cohortOptions.map((c) => (
                                            <option key={c.id} value={c.id}>
                                                {c.name}
                                            </option>
                                        ))}
                                    </select>
                                </div>

                                <div className="do-field">
                                    <Calendar size={13} />
                                    <span>Date:</span>
                                    <select
                                        value={datePreset}
                                        onChange={(e) => setDatePreset(e.target.value as DateFilterPreset)}
                                    >
                                        <option value="all">All Dates</option>
                                        <option value="today">Today</option>
                                        <option value="this_week">This Week</option>
                                        <option value="this_month">This Month</option>
                                        <option value="last_30_days">Last 30 Days</option>
                                        <option value="this_year">This Year ({new Date().getFullYear()})</option>
                                        <option value="custom">Custom Range…</option>
                                    </select>
                                </div>
                            </div>

                            <div className="do-toolbar__right">
                                {hasActiveFilters && (
                                    <button
                                        type="button"
                                        className="do-btn do-btn--crit do-btn--xs"
                                        onClick={resetFilters}
                                        title="Clear all filters"
                                    >
                                        <RotateCcw size={12} /> Clear Filters
                                    </button>
                                )}
                                <span className="do-chip">
                                    {filteredAssessments.length} assessment{filteredAssessments.length !== 1 ? 's' : ''}
                                </span>
                            </div>
                        </div>

                        {/* ── SECONDARY FILTER BAR (.do-toolbar) ── */}
                        <div className="do-toolbar" style={{ margin: 0, borderLeft: 'none', borderRight: 'none', borderTop: 'none', paddingTop: '0.5rem', paddingBottom: '0.5rem', flexShrink: 0 }}>
                            <div className="do-toolbar__left" style={{ flex: 1 }}>
                                <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', flexWrap: 'wrap' }}>
                                    <Filter size={12} color="var(--do-muted)" style={{ marginRight: '2px' }} />
                                    {([
                                        { id: 'all', label: 'All Modules' },
                                        { id: 'knowledge', label: 'Knowledge (KM)' },
                                        { id: 'practical', label: 'Practical (PM)' },
                                        { id: 'workplace', label: 'Workplace (WM)' },
                                    ] as const).map((chip) => {
                                        const isActive = moduleTypeFilter === chip.id;
                                        return (
                                            <button
                                                key={chip.id}
                                                type="button"
                                                onClick={() => setModuleTypeFilter(chip.id)}
                                                className="do-btn do-btn--outline do-btn--xs"
                                                style={
                                                    isActive
                                                        ? {
                                                            background: 'var(--do-ink)',
                                                            borderColor: 'var(--do-ink)',
                                                            color: 'var(--do-surface)',
                                                        }
                                                        : undefined
                                                }
                                            >
                                                {chip.label}
                                            </button>
                                        );
                                    })}
                                </div>

                                {datePreset === 'custom' && (
                                    <>
                                        <div className="do-field">
                                            <span>From:</span>
                                            <input
                                                type="date"
                                                value={customDateFrom}
                                                onChange={(e) => setCustomDateFrom(e.target.value)}
                                            />
                                        </div>
                                        <div className="do-field">
                                            <span>To:</span>
                                            <input
                                                type="date"
                                                value={customDateTo}
                                                onChange={(e) => setCustomDateTo(e.target.value)}
                                            />
                                        </div>
                                    </>
                                )}
                            </div>

                            <div className="do-toolbar__right">
                                <label style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '0.72rem', fontWeight: 700, color: 'var(--do-ink)', cursor: 'pointer' }}>
                                    <input
                                        type="checkbox"
                                        checked={includeAllSlotTypes}
                                        onChange={(e) => setIncludeAllSlotTypes(e.target.checked)}
                                        style={{ accentColor: 'var(--do-ink)' }}
                                    />
                                    Show all categories
                                </label>
                            </div>
                        </div>

                        {/* ── SCROLLABLE RESULTS LIST ── */}
                        <div style={{ flex: 1, overflowY: 'auto', background: 'var(--do-surface)' }}>
                            {filteredAssessments.length === 0 ? (
                                <div className="do-empty" style={{ flexDirection: 'column', gap: '8px', padding: '2rem 1rem' }}>
                                    <strong style={{ fontStyle: 'normal', color: 'var(--do-ink)' }}>No Matching Assessments Found</strong>
                                    <span>Adjust your search query, Cohort filter, Date range, or enable “Show all categories”.</span>
                                    {hasActiveFilters && (
                                        <button
                                            type="button"
                                            className="do-btn do-btn--outline do-btn--xs"
                                            onClick={resetFilters}
                                            style={{
                                                background: 'var(--do-ink)',
                                                borderColor: 'var(--do-ink)',
                                                color: 'var(--do-surface)',
                                            }}
                                        >
                                            <RotateCcw size={12} /> Clear All Filters
                                        </button>
                                    )}
                                </div>
                            ) : (
                                filteredAssessments.map((ast) => {
                                    const isSelected = ast.id === selectedId;
                                    const cohortSummary = resolveCohortSummary(ast);
                                    const dateMeta = getRelevantDateMs(ast);
                                    const modCode = ast.moduleInfo?.moduleNumber || ast.linkedModuleCode;
                                    const statusMeta = getStatusTone(ast.status);
                                    const modTone = getModuleTone(ast.moduleType);

                                    return (
                                        <div
                                            key={ast.id}
                                            role="option"
                                            aria-selected={isSelected}
                                            className={`do-hub do-reg-row do-t-${isSelected ? 'ok' : modTone} ${isSelected ? 'is-top' : ''}`}
                                            style={{
                                                display: 'flex',
                                                alignItems: 'flex-start',
                                                justifyContent: 'space-between',
                                                gap: '10px',
                                                cursor: 'pointer',
                                            }}
                                            onClick={() => {
                                                onSelect(ast.id);
                                                setIsOpen(false);
                                            }}
                                        >
                                            <div className="do-reg-learner" style={{ flex: 1, minWidth: 0 }}>
                                                <span className="do-reg-avatar">
                                                    <SlotIcon size={15} />
                                                </span>

                                                <div className="do-reg-learner__meta" style={{ flex: 1 }}>
                                                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                                                        <strong style={{ whiteSpace: 'normal' }}>
                                                            {ast.title || 'Untitled Assessment'}
                                                        </strong>
                                                        {modCode && (
                                                            <span className="do-chip">
                                                                {modCode}
                                                            </span>
                                                        )}
                                                    </div>

                                                    <div style={{ display: 'flex', alignItems: 'center', gap: '7px', flexWrap: 'wrap', fontSize: '0.72rem', color: 'var(--do-muted)', marginTop: '2px' }}>
                                                        <span style={{ fontWeight: 700, color: 'var(--do-ink)' }}>
                                                            {(ast.moduleType || 'KM').toUpperCase()} · {ast.type || 'Assessment'}
                                                        </span>
                                                        <span>•</span>
                                                        <strong style={{ color: 'var(--do-ink)' }}>
                                                            {ast.totalMarks || 0} Marks
                                                        </strong>

                                                        {cohortSummary.hasCohorts ? (
                                                            <>
                                                                <span>•</span>
                                                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontWeight: 700, color: 'var(--do-ink)' }}>
                                                                    <Users size={11} />
                                                                    {cohortSummary.label}
                                                                </span>
                                                            </>
                                                        ) : (
                                                            <>
                                                                <span>•</span>
                                                                <span style={{ fontStyle: 'italic' }}>No cohort</span>
                                                            </>
                                                        )}

                                                        {dateMeta.ms && (
                                                            <>
                                                                <span>•</span>
                                                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                                                                    <Calendar size={11} />
                                                                    {dateMeta.kind}: {formatDisplayDate(dateMeta.ms)}
                                                                </span>
                                                            </>
                                                        )}
                                                    </div>
                                                </div>
                                            </div>

                                            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0 }}>
                                                <span className={`do-status do-t-${statusMeta.tone}`}>
                                                    {statusMeta.isLive && <i className="do-dot" />}
                                                    {statusMeta.label}
                                                </span>
                                                {isSelected && (
                                                    <span
                                                        className="do-btn do-btn--outline do-btn--xs"
                                                        title="Selected"
                                                        style={{
                                                            background: 'var(--do-ink)',
                                                            borderColor: 'var(--do-ink)',
                                                            color: 'var(--do-accent)',
                                                        }}
                                                    >
                                                        <Check size={13} strokeWidth={2.75} />
                                                    </span>
                                                )}
                                            </div>
                                        </div>
                                    );
                                })
                            )}
                        </div>
                    </div>,
                    document.body
                )}
        </div>
    );
};

export default AssessmentPickerDropdown;
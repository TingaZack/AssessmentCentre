// src/pages/AdminDashboard/AdminInterviewStudioView/AdminInterviewStudioView.tsx

import React, { useEffect, useState, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { collection, getDocs, doc, updateDoc, query, orderBy } from 'firebase/firestore';
import { db } from '../../../lib/firebase';
import {
    Search, ThumbsUp, ThumbsDown, Eye, X, Loader2, MessageSquare, Video,
    Calendar, UserCheck, ShieldAlert, Award, Layers, Flame, Zap, Sprout,
    Lock, Filter, ChevronRight, ChevronDown, AlertTriangle, ArrowUpDown,
    ChevronLeft, Users, TrendingUp, ChevronsDown, ChevronsUp
} from 'lucide-react';
import { useToast, ToastContainer } from '../../../components/common/Toast/Toast';
import { useStickyDockOffset } from '../../../hooks/useStickyDockOffset';
import moment from 'moment';

import '../../../components/views/DashboardOverview/DashboardOverview.css';
import Loader from '../../../components/common/Loader/Loader';

const AUDIT_ITEMS_PER_PAGE = 25;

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

const StudioStatCard: React.FC<{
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
            style={{ ['--i' as any]: index }}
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

export const AdminInterviewStudioView: React.FC = () => {
    const toast = useToast();
    const { dockRef } = useStickyDockOffset();

    const [activeSubTab, setActiveTab] = useState<'progression' | 'audit'>('progression');
    const [interviews, setInterviews] = useState<any[]>([]);
    const [learners, setLearners] = useState<any[]>([]);
    const [cohorts, setCohorts] = useState<any[]>([]);
    const [loading, setLoading] = useState(true);

    // Filters & Pagination States
    const [searchTerm, setSearchTerm] = useState('');
    const [selectedCohortFilter, setSelectedCohortFilter] = useState('all');
    const [selectedTierFilter, setSelectedTierFilter] = useState('all');
    const [sortBy, setSortBy] = useState<'name' | 'score' | 'tier'>('score');
    const [auditPage, setAuditPage] = useState(1);

    // Accordion State for Cohorts
    const [expandedCohorts, setExpandedCohorts] = useState<Record<string, boolean>>({});

    const [selectedInterview, setSelectedInterview] = useState<any | null>(null);
    const [adminNotes, setAdminNotes] = useState('');

    useEffect(() => {
        let isMounted = true;

        const fetchStudioData = async () => {
            try {
                const [intSnap, learnerSnap, cohortSnap] = await Promise.all([
                    getDocs(query(collection(db, 'ai_interviews'), orderBy('completedAt', 'desc'))),
                    getDocs(collection(db, 'learners')),
                    getDocs(collection(db, 'cohorts'))
                ]);

                if (!isMounted) return;

                setInterviews(intSnap.docs.map(d => ({ id: d.id, ...d.data() })));
                setLearners(learnerSnap.docs.map(d => ({ id: d.id, ...d.data() })));

                const cohortList = cohortSnap.docs.map(d => ({ id: d.id, ...d.data() }));
                setCohorts(cohortList);

                if (cohortList.length > 0) {
                    setExpandedCohorts({ [(cohortList[0] as any).name || 'Unassigned Cohort']: true });
                }
            } catch (err) {
                console.error("Failed to fetch studio data:", err);
                toast.error("Could not load AI interview matrix.");
            } finally {
                if (isMounted) setLoading(false);
            }
        };

        fetchStudioData();

        return () => {
            isMounted = false;
        };
    }, []);

    const handleSessionRating = async (interviewId: string, rating: 'up' | 'down') => {
        try {
            const ref = doc(db, 'ai_interviews', interviewId);
            await updateDoc(ref, {
                'adminFeedback.rating': rating,
                'adminFeedback.notes': adminNotes,
                'adminFeedback.updatedAt': new Date().toISOString()
            });

            setInterviews(prev => prev.map(item => item.id === interviewId ? {
                ...item,
                adminFeedback: { ...(item.adminFeedback || {}), rating, notes: adminNotes }
            } : item));

            if (selectedInterview?.id === interviewId) {
                setSelectedInterview((prev: any) => ({
                    ...prev,
                    adminFeedback: { ...(prev?.adminFeedback || {}), rating, notes: adminNotes }
                }));
            }

            toast.success(`Session Rated: Thumbs ${rating === 'up' ? 'Up' : 'Down'}`);
        } catch (err: any) {
            toast.error("Failed to save feedback: " + err.message);
        }
    };

    const handleTurnRating = async (interviewId: string, turnIndex: number, rating: 'up' | 'down') => {
        try {
            const updatedTranscript = [...(selectedInterview.transcript || [])];
            updatedTranscript[turnIndex] = {
                ...updatedTranscript[turnIndex],
                adminRating: rating
            };

            const ref = doc(db, 'ai_interviews', interviewId);
            await updateDoc(ref, { transcript: updatedTranscript });

            setSelectedInterview((prev: any) => ({ ...prev, transcript: updatedTranscript }));
            setInterviews(prev => prev.map(item => item.id === interviewId ? { ...item, transcript: updatedTranscript } : item));

            toast.success(`Turn #${turnIndex + 1} rated Thumbs ${rating === 'up' ? 'Up' : 'Down'}`);
        } catch (err: any) {
            toast.error("Failed to rate turn: " + err.message);
        }
    };

    const toggleCohortExpand = (cohortName: string) => {
        setExpandedCohorts(prev => ({ ...prev, [cohortName]: !prev[cohortName] }));
    };

    // ── EXECUTIVE KPI METRICS ──────────────────
    const studioMetrics = useMemo(() => {
        let t1Count = 0, t2Count = 0, t3Count = 0;
        let totalScoreSum = 0, ratedSessionsCount = 0;

        learners.forEach(l => {
            const p = l.interviewProgress || {};
            if (p.unlockedTier === 'hard') t3Count++;
            else if (p.unlockedTier === 'mid') t2Count++;
            else t1Count++;
        });

        interviews.forEach(i => {
            if (i.scorecard?.overallScore) {
                totalScoreSum += Number(i.scorecard.overallScore);
                ratedSessionsCount++;
            }
        });

        return {
            totalLearners: learners.length,
            t1Count,
            t2Count,
            t3Count,
            totalInterviews: interviews.length,
            avgScore: ratedSessionsCount > 0 ? Math.round(totalScoreSum / ratedSessionsCount) : 0
        };
    }, [learners, interviews]);

    // ── COHORT GROUPING & PROGRESSION MATRIX ──────────────────
    const groupedCohortMatrix = useMemo(() => {
        const cohortMap = new Map<string, { cohortName: string; learners: any[] }>();

        cohorts.forEach(c => {
            cohortMap.set(c.id, { cohortName: c.name || 'Unassigned Cohort', learners: [] });
        });
        cohortMap.set('unassigned', { cohortName: 'Unassigned / Independent', learners: [] });

        learners.forEach(l => {
            if (!l.fullName) return;

            const progress = l.interviewProgress || {};
            const learnerCohortId = l.cohortId && cohortMap.has(l.cohortId) ? l.cohortId : 'unassigned';

            const learnerSessions = interviews.filter(i => i.learnerId === l.id || i.learnerName === l.fullName);
            const latestSession = learnerSessions[0];

            const item = {
                id: l.id,
                fullName: l.fullName,
                idNumber: l.idNumber,
                email: l.email,
                cohortId: learnerCohortId,
                currentTier: progress.currentTier || 'simple',
                unlockedTier: progress.unlockedTier || 'simple',
                t1Score: progress.tier1HighScore || 0,
                t2Score: progress.tier2HighScore || 0,
                t3Score: progress.tier3HighScore || 0,
                readinessStatus: l.readinessStatus || progress.readinessStatus || 'NOT_READY',
                unresolvedGaps: progress.unresolvedGaps || [],
                totalSessions: learnerSessions.length,
                lastSession: latestSession
            };

            if (searchTerm) {
                const s = searchTerm.toLowerCase();
                if (!item.fullName.toLowerCase().includes(s) && !item.email?.toLowerCase().includes(s)) return;
            }

            if (selectedTierFilter !== 'all' && item.unlockedTier !== selectedTierFilter) return;

            cohortMap.get(learnerCohortId)?.learners.push(item);
        });

        const result = Array.from(cohortMap.values())
            .filter(group => group.learners.length > 0)
            .filter(group => selectedCohortFilter === 'all' || group.cohortName === selectedCohortFilter);

        result.forEach(group => {
            group.learners.sort((a, b) => {
                if (sortBy === 'name') return a.fullName.localeCompare(b.fullName);
                if (sortBy === 'score') return (b.t1Score + b.t2Score + b.t3Score) - (a.t1Score + a.t2Score + a.t3Score);
                const tierRank = { simple: 1, mid: 2, hard: 3 };
                return (tierRank[b.unlockedTier as keyof typeof tierRank] || 1) - (tierRank[a.unlockedTier as keyof typeof tierRank] || 1);
            });
        });

        return result;
    }, [learners, cohorts, interviews, searchTerm, selectedCohortFilter, selectedTierFilter, sortBy]);

    const toggleAllCohorts = (expand: boolean) => {
        const nextState: Record<string, boolean> = {};
        groupedCohortMatrix.forEach(g => { nextState[g.cohortName] = expand; });
        setExpandedCohorts(nextState);
    };

    // ── AUDIT TAB PAGINATION ──────────────────
    const filteredAudits = useMemo(() => {
        return interviews.filter(item =>
            item.learnerName?.toLowerCase().includes(searchTerm.toLowerCase()) ||
            item.targetRole?.toLowerCase().includes(searchTerm.toLowerCase())
        );
    }, [interviews, searchTerm]);

    const totalAuditPages = Math.max(1, Math.ceil(filteredAudits.length / AUDIT_ITEMS_PER_PAGE));
    const safeAuditPage = Math.min(auditPage, totalAuditPages);

    const paginatedAudits = useMemo(() => {
        const start = (safeAuditPage - 1) * AUDIT_ITEMS_PER_PAGE;
        return filteredAudits.slice(start, start + AUDIT_ITEMS_PER_PAGE);
    }, [filteredAudits, safeAuditPage]);

    if (loading) {
        return (
            <div className="do-page" style={{ minHeight: '40vh', alignItems: 'center', justifyContent: 'center' }}>
                {/* <div className="do-panel" style={{ maxWidth: 420, width: '100%', borderTop: '3px solid var(--do-ink)' }}>
                    <div className="do-panel__body" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', gap: '0.85rem', padding: '2rem 1.5rem' }}>
                        <div className="do-card__icon"><Loader2 size={22} className="spin" /></div>
                        <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: '0.95rem', fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--do-ink)' }}>
                            Loading AI Interview Matrix…
                        </h2>
                    </div>
                </div> */}
                <Loader message='Loading AI Interview Matrix…' />
            </div>
        );
    }

    const advancedPct = studioMetrics.totalLearners > 0
        ? Math.round(((studioMetrics.t2Count + studioMetrics.t3Count) / studioMetrics.totalLearners) * 100)
        : 0;
    const t3Pct = studioMetrics.totalLearners > 0
        ? Math.round((studioMetrics.t3Count / studioMetrics.totalLearners) * 100)
        : 0;

    const hasActiveFilters = searchTerm !== '' || selectedCohortFilter !== 'all' || selectedTierFilter !== 'all';

    return (
        <div className="do-page do-reg-page" style={{ padding: 0 }}>
            <ToastContainer toasts={toast.toasts} onClose={toast.closeToast} />

            {/* ── LAYER 1 · HERO ── */}
            <header className="do-hero">
                <div className="do-hero__left">
                    <div className="do-hero__icon"><Video size={28} /></div>
                    <div>
                        <span className="do-hero__eyebrow">Career Readiness · AI Assessment Studio</span>
                        <h1 className="do-hero__title">AI Interview Studio &amp; Employability Matrix</h1>
                        <p className="do-hero__sub">
                            Track learner tier progression, inspect session transcripts, and audit AI evaluation metrics.
                        </p>
                    </div>
                </div>

                <div className="do-hero__right">
                    <span className="do-pill is-ok">
                        <TrendingUp size={12} /> {studioMetrics.avgScore}% Avg Readiness
                    </span>
                    <span className="do-pill">
                        {studioMetrics.totalLearners} Learners · {studioMetrics.totalInterviews} Total Runs
                    </span>
                </div>
            </header>

            {/* ── LAYER 2 · FLOATING KPI CARDS ── */}
            <section className="do-actions" aria-label="AI Interview Studio Metrics">
                <StudioStatCard
                    index={0}
                    tone="info"
                    icon={<Users size={18} />}
                    label="Evaluated Learners"
                    status={`${cohorts.length} cohorts`}
                    value={studioMetrics.totalLearners}
                    pct={100}
                    ofText="candidates"
                    hint={`${studioMetrics.totalInterviews} total AI mock interviews completed`}
                />
                <StudioStatCard
                    index={1}
                    tone="ok"
                    icon={<Zap size={18} />}
                    label="Tier 2 & 3 Unlocked"
                    status={`${advancedPct}% progressed`}
                    value={studioMetrics.t2Count + studioMetrics.t3Count}
                    pct={advancedPct}
                    ofText={`of ${studioMetrics.totalLearners}`}
                    hint={`${studioMetrics.t1Count} Novice · ${studioMetrics.t2Count} Mid · ${studioMetrics.t3Count} Master`}
                    onClick={() => {
                        setActiveTab('progression');
                        setSelectedTierFilter(selectedTierFilter === 'mid' ? 'all' : 'mid');
                    }}
                />
                <StudioStatCard
                    index={2}
                    tone={studioMetrics.t3Count > 0 ? 'crit' : 'violet'}
                    icon={<Flame size={18} />}
                    label="Tier 3 • Master Gate"
                    status={`${t3Pct}% industry-ready`}
                    value={studioMetrics.t3Count}
                    pct={studioMetrics.avgScore}
                    ofText={`(${studioMetrics.avgScore}% avg score)`}
                    hint="Click to filter Tier 3 industry-ready candidates"
                    onClick={() => {
                        setActiveTab('progression');
                        setSelectedTierFilter(selectedTierFilter === 'hard' ? 'all' : 'hard');
                    }}
                />
            </section>

            {/* ── LAYER 3 · STICKY CONTROL DOCK (Tabs + Filter Toolbar) ── */}
            <div ref={dockRef} className="do-sticky-dock">
                <div className="do-att-tabs" role="tablist">
                    <button
                        type="button"
                        className={`do-att-tab ${activeSubTab === 'progression' ? 'is-active' : ''}`}
                        onClick={() => setActiveTab('progression')}
                    >
                        <Layers size={14} /> Cohort Progression Matrix <span className="do-chip">{groupedCohortMatrix.length}</span>
                    </button>
                    <button
                        type="button"
                        className={`do-att-tab ${activeSubTab === 'audit' ? 'is-active' : ''}`}
                        onClick={() => setActiveTab('audit')}
                    >
                        <Video size={14} /> Session Turn Audit Logs <span className="do-chip">{interviews.length}</span>
                    </button>
                </div>

                <div className="do-toolbar">
                    <div className="do-toolbar__left" style={{ flex: 1 }}>
                        <div className="do-field" style={{ flex: '1 1 220px', maxWidth: 320 }}>
                            <Search size={14} />
                            <input
                                type="text"
                                placeholder={activeSubTab === 'progression' ? 'Search candidate name or email…' : 'Search candidate or target role…'}
                                value={searchTerm}
                                onChange={e => {
                                    setSearchTerm(e.target.value);
                                    setAuditPage(1);
                                }}
                                style={{ width: '100%' }}
                            />
                            {searchTerm && (
                                <button
                                    type="button"
                                    onClick={() => { setSearchTerm(''); setAuditPage(1); }}
                                    style={{ background: 'none', border: 'none', cursor: 'pointer', display: 'flex', padding: 0 }}
                                >
                                    <X size={13} color="var(--do-muted)" />
                                </button>
                            )}
                        </div>

                        {activeSubTab === 'progression' && (
                            <>
                                <div className="do-field">
                                    <Filter size={13} />
                                    <select value={selectedCohortFilter} onChange={e => setSelectedCohortFilter(e.target.value)}>
                                        <option value="all">All Classes / Cohorts</option>
                                        {cohorts.map(c => <option key={c.id} value={c.name}>{c.name}</option>)}
                                    </select>
                                </div>

                                <div className="do-field">
                                    <Filter size={13} />
                                    <select value={selectedTierFilter} onChange={e => setSelectedTierFilter(e.target.value)}>
                                        <option value="all">All Unlocked Tiers</option>
                                        <option value="simple">Tier 1 • Novice</option>
                                        <option value="mid">Tier 2 • Mid</option>
                                        <option value="hard">Tier 3 • Hard</option>
                                    </select>
                                </div>

                                <div className="do-field">
                                    <ArrowUpDown size={13} />
                                    <select value={sortBy} onChange={e => setSortBy(e.target.value as any)}>
                                        <option value="score">Sort by High Score</option>
                                        <option value="tier">Sort by Unlocked Tier</option>
                                        <option value="name">Sort by Name</option>
                                    </select>
                                </div>
                            </>
                        )}
                    </div>

                    <div className="do-toolbar__right">
                        {hasActiveFilters && (
                            <button
                                type="button"
                                className="do-btn do-btn--crit"
                                onClick={() => {
                                    setSearchTerm('');
                                    setSelectedCohortFilter('all');
                                    setSelectedTierFilter('all');
                                    setAuditPage(1);
                                }}
                            >
                                <X size={13} /> Clear
                            </button>
                        )}

                        {activeSubTab === 'progression' ? (
                            <>
                                <button type="button" className="do-btn do-btn--outline do-btn--xs" onClick={() => toggleAllCohorts(true)}>
                                    <ChevronsDown size={12} /> Expand All
                                </button>
                                <button type="button" className="do-btn do-btn--outline do-btn--xs" onClick={() => toggleAllCohorts(false)}>
                                    <ChevronsUp size={12} /> Collapse All
                                </button>
                            </>
                        ) : (
                            <span className="do-chip">
                                Showing {paginatedAudits.length} of {filteredAudits.length}
                            </span>
                        )}
                    </div>
                </div>
            </div>

            {/* ── TAB 1: COHORT PROGRESSION MATRIX ── */}
            {activeSubTab === 'progression' && (
                <div style={{ marginTop: '1rem', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                    {groupedCohortMatrix.length === 0 ? (
                        <div className="do-panel">
                            <div className="do-empty" style={{ flexDirection: 'column', gap: '0.65rem', padding: '3.5rem 1.5rem' }}>
                                <Video size={38} color="var(--do-ink)" />
                                <strong style={{ fontFamily: 'var(--font-heading)', fontSize: '0.95rem', letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--do-ink)', fontStyle: 'normal' }}>
                                    No Matching Candidates Found
                                </strong>
                                <span>Try adjusting your cohort, tier, or search query filters.</span>
                            </div>
                        </div>
                    ) : (
                        groupedCohortMatrix.map(group => {
                            const isExpanded = Boolean(expandedCohorts[group.cohortName]);
                            const t2MasteredCount = group.learners.filter(l => l.unlockedTier === 'mid' || l.unlockedTier === 'hard').length;
                            const t3MasteredCount = group.learners.filter(l => l.unlockedTier === 'hard').length;

                            return (
                                <div
                                    key={group.cohortName}
                                    className={`do-acc-panel ${t3MasteredCount > 0 ? 'do-t-ok' : 'do-t-info'}`}
                                >
                                    <button
                                        type="button"
                                        className="do-acc-trigger"
                                        aria-expanded={isExpanded}
                                        onClick={() => toggleCohortExpand(group.cohortName)}
                                    >
                                        <div className="do-acc-trigger__left">
                                            <span className="do-card__icon"><Layers size={16} /></span>
                                            <div>
                                                <h3 className="do-acc-trigger__title">
                                                    {group.cohortName}
                                                </h3>
                                                <span className="do-acc-trigger__sub">
                                                    {group.learners.length} Candidate{group.learners.length !== 1 ? 's' : ''} Evaluated
                                                </span>
                                            </div>
                                        </div>

                                        <div className="do-acc-trigger__right">
                                            <span className="do-status do-t-info">
                                                <Zap size={10} /> {t2MasteredCount} Tier 2 Mid
                                            </span>
                                            <span className="do-status do-t-crit">
                                                <Flame size={10} /> {t3MasteredCount} Tier 3 Master
                                            </span>
                                            <span className="do-acc-cue">
                                                {isExpanded ? <>Collapse <ChevronDown size={13} /></> : <>Expand <ChevronRight size={13} /></>}
                                            </span>
                                        </div>
                                    </button>

                                    {isExpanded && (
                                        <div className="do-table-scroll" style={{ maxHeight: 500 }}>
                                            <table className="mlab-table do-table--fixed">
                                                <colgroup>
                                                    <col style={{ width: '21%' }} />
                                                    <col style={{ width: '12%' }} />
                                                    <col style={{ width: '13%' }} />
                                                    <col style={{ width: '13%' }} />
                                                    <col style={{ width: '17%' }} />
                                                    <col style={{ width: '15%' }} />
                                                    <col style={{ width: '9%' }} />
                                                </colgroup>
                                                <thead>
                                                    <tr>
                                                        <th>Learner Candidate</th>
                                                        <th>Tier 1 (Simple)</th>
                                                        <th>Tier 2 (Mid)</th>
                                                        <th>Tier 3 (Hard)</th>
                                                        <th>Progression State</th>
                                                        <th>Priority Gaps</th>
                                                        <th style={{ textAlign: 'right' }}>Action</th>
                                                    </tr>
                                                </thead>
                                                <tbody>
                                                    {group.learners.map(l => {
                                                        const isT2Unlocked = l.unlockedTier === 'mid' || l.unlockedTier === 'hard';
                                                        const isT3Unlocked = l.unlockedTier === 'hard';
                                                        const rowTone: Tone = isT3Unlocked ? 'crit' : isT2Unlocked ? 'info' : 'ok';

                                                        return (
                                                            <tr key={l.id} className={`do-reg-row do-t-${rowTone}`}>
                                                                {/* Learner Candidate */}
                                                                <td>
                                                                    <div className="do-reg-learner">
                                                                        <span className="do-reg-avatar">
                                                                            {l.fullName.charAt(0).toUpperCase()}
                                                                        </span>
                                                                        <div className="do-reg-learner__meta">
                                                                            <strong title={l.fullName}>{l.fullName}</strong>
                                                                            <span title={l.email || l.idNumber}>{l.email || l.idNumber}</span>
                                                                        </div>
                                                                    </div>
                                                                </td>

                                                                {/* Tier 1 */}
                                                                <td>
                                                                    <div className="do-cell-stack">
                                                                        <span className="do-cell-stack__main" style={{ color: l.t1Score >= 90 ? 'var(--do-accent-deep)' : 'var(--do-ink)' }}>
                                                                            <Sprout size={12} color="#16a34a" /> {l.t1Score}%
                                                                        </span>
                                                                        {l.t1Score >= 90 && (
                                                                            <span className="do-status do-t-ok" style={{ alignSelf: 'flex-start', padding: '1px 5px', fontSize: '0.56rem' }}>
                                                                                Mastered
                                                                            </span>
                                                                        )}
                                                                    </div>
                                                                </td>

                                                                {/* Tier 2 */}
                                                                <td>
                                                                    {isT2Unlocked ? (
                                                                        <div className="do-cell-stack">
                                                                            <span className="do-cell-stack__main" style={{ color: l.t2Score >= 90 ? '#0284c7' : 'var(--do-ink)' }}>
                                                                                <Zap size={12} color="#0284c7" /> {l.t2Score}%
                                                                            </span>
                                                                            {l.t2Score >= 90 && (
                                                                                <span className="do-status do-t-info" style={{ alignSelf: 'flex-start', padding: '1px 5px', fontSize: '0.56rem' }}>
                                                                                    Mastered
                                                                                </span>
                                                                            )}
                                                                        </div>
                                                                    ) : (
                                                                        <span className="do-cell-stack__sub">
                                                                            <Lock size={11} /> Locked (90% T1)
                                                                        </span>
                                                                    )}
                                                                </td>

                                                                {/* Tier 3 */}
                                                                <td>
                                                                    {isT3Unlocked ? (
                                                                        <span className="do-cell-stack__main" style={{ color: l.t3Score >= 90 ? '#dc2626' : 'var(--do-ink)' }}>
                                                                            <Flame size={12} color="#dc2626" /> {l.t3Score}%
                                                                        </span>
                                                                    ) : (
                                                                        <span className="do-cell-stack__sub">
                                                                            <Lock size={11} /> Locked (90% T2)
                                                                        </span>
                                                                    )}
                                                                </td>

                                                                {/* Progression State */}
                                                                <td>
                                                                    {isT3Unlocked ? (
                                                                        <span className="do-status do-t-crit">
                                                                            <Flame size={10} /> Tier 3 Master
                                                                        </span>
                                                                    ) : isT2Unlocked ? (
                                                                        <span className="do-status do-t-info">
                                                                            <Zap size={10} /> Tier 2 Mid
                                                                        </span>
                                                                    ) : (
                                                                        <span className="do-status do-t-ok">
                                                                            <Sprout size={10} /> Tier 1 Novice
                                                                        </span>
                                                                    )}
                                                                </td>

                                                                {/* Priority Gaps */}
                                                                <td>
                                                                    {l.unresolvedGaps.length > 0 ? (
                                                                        <span className="do-status do-t-warn" title={l.unresolvedGaps.join(', ')} style={{ maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                                                            <AlertTriangle size={10} /> {l.unresolvedGaps.slice(0, 2).join(', ')}
                                                                        </span>
                                                                    ) : (
                                                                        <span className="do-cell-stack__sub" style={{ fontStyle: 'italic' }}>No critical gaps</span>
                                                                    )}
                                                                </td>

                                                                {/* Action */}
                                                                <td style={{ textAlign: 'right' }}>
                                                                    <div className="do-act-row">
                                                                        {l.lastSession ? (
                                                                            <button
                                                                                type="button"
                                                                                className="do-btn do-btn--outline"
                                                                                onClick={(e) => {
                                                                                    e.stopPropagation();
                                                                                    setSelectedInterview(l.lastSession);
                                                                                    setAdminNotes(l.lastSession.adminFeedback?.notes || '');
                                                                                }}
                                                                            >
                                                                                <Eye size={12} /> Inspect
                                                                            </button>
                                                                        ) : (
                                                                            <span className="do-cell-stack__sub">No Runs</span>
                                                                        )}
                                                                    </div>
                                                                </td>
                                                            </tr>
                                                        );
                                                    })}
                                                </tbody>
                                            </table>
                                        </div>
                                    )}
                                </div>
                            );
                        })
                    )}
                </div>
            )}

            {/* ── TAB 2: AUDIT LOG TABLE ── */}
            {activeSubTab === 'audit' && (
                <div className="do-panel do-panel--sticky-table">
                    <div className="do-panel__head">
                        <h3><Video size={16} /> Session Turn Audit Logs</h3>
                        <span className="do-chip">{filteredAudits.length} Session{filteredAudits.length !== 1 ? 's' : ''}</span>
                    </div>

                    <div className="do-table-scroll">
                        <table className="mlab-table do-table--fixed">
                            <colgroup>
                                <col style={{ width: '16%' }} />
                                <col style={{ width: '20%' }} />
                                <col style={{ width: '18%' }} />
                                <col style={{ width: '11%' }} />
                                <col style={{ width: '14%' }} />
                                <col style={{ width: '11%' }} />
                                <col style={{ width: '10%' }} />
                            </colgroup>
                            <thead>
                                <tr>
                                    <th>Date &amp; Time</th>
                                    <th>Candidate</th>
                                    <th>Target Role</th>
                                    <th>Difficulty</th>
                                    <th>Score &amp; Readiness</th>
                                    <th>Session Audit</th>
                                    <th style={{ textAlign: 'right' }}>Actions</th>
                                </tr>
                            </thead>
                            <tbody>
                                {paginatedAudits.length > 0 ? (
                                    paginatedAudits.map(item => {
                                        const sc = item.scorecard || {};
                                        const score = sc.overallScore ?? '—';
                                        const status = sc.readinessStatus || 'NOT_EVALUATED';
                                        const rating = item.adminFeedback?.rating;
                                        const rowTone: Tone = rating === 'up' ? 'ok' : rating === 'down' ? 'crit' : 'info';

                                        return (
                                            <tr key={item.id} className={`do-reg-row do-t-${rowTone}`}>
                                                <td>
                                                    <span className="do-cell-stack__main">
                                                        <Calendar size={11} color="var(--do-muted)" />
                                                        {moment(item.completedAt).format('D MMM YYYY, HH:mm')}
                                                    </span>
                                                </td>
                                                <td>
                                                    <div className="do-reg-learner">
                                                        <span className="do-reg-avatar" style={{ width: 28, height: 28, fontSize: '0.75rem' }}>
                                                            {(item.learnerName || 'C').charAt(0).toUpperCase()}
                                                        </span>
                                                        <div className="do-reg-learner__meta">
                                                            <strong title={item.learnerName}>{item.learnerName || 'Unknown Candidate'}</strong>
                                                        </div>
                                                    </div>
                                                </td>
                                                <td>
                                                    <span className="do-cell-stack__main" title={item.targetRole} style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                                        {item.targetRole}
                                                    </span>
                                                </td>
                                                <td>
                                                    <span className="do-chip">{item.difficulty}</span>
                                                </td>
                                                <td>
                                                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                                        <strong style={{ fontFamily: 'var(--font-heading)', fontSize: '0.88rem', color: 'var(--do-ink)' }}>{score}%</strong>
                                                        <span className={`do-status ${status === 'READY' ? 'do-t-ok' : 'do-t-warn'}`} style={{ padding: '1px 5px', fontSize: '0.56rem' }}>
                                                            {status}
                                                        </span>
                                                    </div>
                                                </td>
                                                <td>
                                                    {rating === 'up' && (
                                                        <span className="do-status do-t-ok"><UserCheck size={10} /> Approved</span>
                                                    )}
                                                    {rating === 'down' && (
                                                        <span className="do-status do-t-crit"><ShieldAlert size={10} /> Flagged</span>
                                                    )}
                                                    {!rating && (
                                                        <span className="do-status do-t-neutral">Unreviewed</span>
                                                    )}
                                                </td>
                                                <td style={{ textAlign: 'right' }}>
                                                    <div className="do-act-row">
                                                        <button
                                                            type="button"
                                                            className="do-btn do-btn--ink"
                                                            onClick={() => {
                                                                setSelectedInterview(item);
                                                                setAdminNotes(item.adminFeedback?.notes || '');
                                                            }}
                                                        >
                                                            <Eye size={12} /> Audit
                                                        </button>
                                                    </div>
                                                </td>
                                            </tr>
                                        );
                                    })
                                ) : (
                                    <tr>
                                        <td colSpan={7}>
                                            <div className="do-empty">
                                                {searchTerm ? 'No matching interview logs found.' : 'Completed learner AI mock interviews will appear here for audit.'}
                                            </div>
                                        </td>
                                    </tr>
                                )}
                            </tbody>
                        </table>
                    </div>

                    {totalAuditPages > 1 && (
                        <div className="do-pagination">
                            <span>
                                Page <strong>{safeAuditPage}</strong> of <strong>{totalAuditPages}</strong> ({filteredAudits.length} total sessions)
                            </span>

                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                <button
                                    type="button"
                                    className="do-btn do-btn--outline"
                                    onClick={() => setAuditPage(p => Math.max(1, p - 1))}
                                    disabled={safeAuditPage === 1}
                                >
                                    <ChevronLeft size={14} /> Prev
                                </button>
                                <button
                                    type="button"
                                    className="do-btn do-btn--outline"
                                    onClick={() => setAuditPage(p => Math.min(totalAuditPages, p + 1))}
                                    disabled={safeAuditPage >= totalAuditPages}
                                >
                                    Next <ChevronRight size={14} />
                                </button>
                            </div>
                        </div>
                    )}
                </div>
            )}

            {/* ── TURN-BY-TURN AUDIT MODAL ── */}
            {selectedInterview && createPortal(
                <div className="do-page do-modal-overlay" onClick={() => setSelectedInterview(null)}>
                    <div className="do-modal do-t-info" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 820 }}>
                        <div className="do-modal__head">
                            <div className="do-card__icon"><Video size={18} /></div>
                            <div className="do-modal__titles">
                                <h2>Turn-by-Turn AI Audit · {selectedInterview.targetRole}</h2>
                                <p>
                                    Candidate: <strong>{selectedInterview.learnerName}</strong> · {moment(selectedInterview.completedAt).format('D MMM YYYY, HH:mm')}
                                </p>
                            </div>
                            <button type="button" className="do-modal__close" onClick={() => setSelectedInterview(null)}>
                                <X size={16} />
                            </button>
                        </div>

                        <div className="do-modal__body" style={{ maxHeight: '76vh', overflowY: 'auto' }}>
                            {/* SECTION 1: OVERALL SESSION RATING */}
                            <div className="do-modal__subject" style={{ gap: 10 }}>
                                <span>1. Overall Session Audit Rating</span>
                                <div className="do-act-row" style={{ justifyContent: 'flex-start', gap: 8 }}>
                                    <button
                                        type="button"
                                        onClick={() => handleSessionRating(selectedInterview.id, 'up')}
                                        className="do-btn"
                                        style={{
                                            background: selectedInterview.adminFeedback?.rating === 'up' ? '#dcfce7' : '#f1f8e3',
                                            borderColor: selectedInterview.adminFeedback?.rating === 'up' ? '#16a34a' : 'rgba(148, 199, 61, 0.55)',
                                            color: 'var(--do-accent-deep)',
                                            boxShadow: selectedInterview.adminFeedback?.rating === 'up' ? 'inset 0 0 0 1px #16a34a' : 'none'
                                        }}
                                    >
                                        <ThumbsUp size={13} /> Approve Session
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => handleSessionRating(selectedInterview.id, 'down')}
                                        className="do-btn"
                                        style={{
                                            background: selectedInterview.adminFeedback?.rating === 'down' ? '#fee2e2' : '#fef2f2',
                                            borderColor: selectedInterview.adminFeedback?.rating === 'down' ? '#dc2626' : '#fca5a5',
                                            color: '#b91c1c',
                                            boxShadow: selectedInterview.adminFeedback?.rating === 'down' ? 'inset 0 0 0 1px #dc2626' : 'none'
                                        }}
                                    >
                                        <ThumbsDown size={13} /> Flag Session Issues
                                    </button>
                                </div>

                                <div className="do-modal__field" style={{ marginTop: 4 }}>
                                    <label>Audit Notes</label>
                                    <input
                                        type="text"
                                        className="do-field"
                                        style={{ width: '100%', height: 36 }}
                                        placeholder="Audit notes (e.g., 'Solid pacing, but React state question was too lenient')..."
                                        value={adminNotes}
                                        onChange={e => setAdminNotes(e.target.value)}
                                    />
                                </div>
                            </div>

                            {/* SECTION 2: GRANULAR TURN-BY-TURN REVIEW */}
                            <div className="do-modal__field">
                                <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                    <MessageSquare size={12} /> 2. Granular Turn-by-Turn Review
                                </label>
                                <span className="do-modal__hint">
                                    Rate individual AI turns. Approved AI questions enter the Global Gold Standard Library.
                                </span>

                                <div style={{ background: 'var(--do-ink-deep)', padding: '1.15rem', maxHeight: 340, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 12, border: '1px solid var(--do-line)' }}>
                                    {selectedInterview.transcript?.map((t: any, idx: number) => {
                                        const isAi = t.speaker === 'interviewer';

                                        return (
                                            <div key={idx} style={{ alignSelf: isAi ? 'flex-start' : 'flex-end', maxWidth: '85%', width: '100%' }}>
                                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                                                    <span style={{ fontSize: '0.64rem', color: '#94a3b8', fontFamily: 'var(--font-heading)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                                                        Turn #{idx + 1} · {isAi ? 'AI Interviewer' : selectedInterview.learnerName}
                                                    </span>
                                                    {isAi && (
                                                        <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                                                            <button
                                                                type="button"
                                                                onClick={() => handleTurnRating(selectedInterview.id, idx, 'up')}
                                                                style={{ background: t.adminRating === 'up' ? '#16a34a' : 'transparent', color: t.adminRating === 'up' ? 'white' : '#94a3b8', border: 'none', cursor: 'pointer', padding: '2px 6px' }}
                                                                title="Approve AI Turn (Gold Standard)"
                                                            >
                                                                <ThumbsUp size={12} />
                                                            </button>
                                                            <button
                                                                type="button"
                                                                onClick={() => handleTurnRating(selectedInterview.id, idx, 'down')}
                                                                style={{ background: t.adminRating === 'down' ? '#dc2626' : 'transparent', color: t.adminRating === 'down' ? 'white' : '#94a3b8', border: 'none', cursor: 'pointer', padding: '2px 6px' }}
                                                                title="Flag AI Turn (Bad Question / Loop)"
                                                            >
                                                                <ThumbsDown size={12} />
                                                            </button>
                                                        </div>
                                                    )}
                                                </div>

                                                <div style={{
                                                    padding: '10px 14px',
                                                    background: isAi ? '#1e293b' : 'var(--do-accent)',
                                                    color: isAi ? 'white' : 'var(--do-ink)',
                                                    fontWeight: isAi ? 400 : 700,
                                                    fontSize: '0.82rem',
                                                    lineHeight: 1.5,
                                                    borderLeft: t.adminRating === 'up' ? '4px solid #16a34a' : t.adminRating === 'down' ? '4px solid #dc2626' : 'none'
                                                }}>
                                                    {t.text}
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>

                            {/* SECTION 3: SCORECARD SUMMARY */}
                            <div className="do-modal__subject" style={{ borderLeftColor: 'var(--do-accent-deep)', gap: 6 }}>
                                <span style={{ color: 'var(--do-accent-deep)', display: 'flex', alignItems: 'center', gap: 5 }}>
                                    <Award size={12} /> 3. AI Generated Scorecard Summary
                                </span>
                                <div style={{ fontSize: '0.82rem', lineHeight: 1.6, color: 'var(--do-ink)' }}>
                                    <div><strong>Overall Score:</strong> {selectedInterview.scorecard?.overallScore}% ({selectedInterview.scorecard?.readinessStatus})</div>
                                    <div><strong>Technical Score:</strong> {selectedInterview.scorecard?.technicalScore}% · <strong>Communication:</strong> {selectedInterview.scorecard?.communicationScore}%</div>
                                    <div><strong>Summary:</strong> {selectedInterview.scorecard?.readinessSummary}</div>
                                    <div><strong>Priority Gaps:</strong> {selectedInterview.scorecard?.priorityGaps?.join(', ') || 'None'}</div>
                                </div>
                            </div>
                        </div>

                        <div className="do-modal__foot">
                            <button type="button" className="do-btn do-btn--outline" onClick={() => setSelectedInterview(null)}>
                                Close Audit
                            </button>
                        </div>
                    </div>
                </div>,
                document.body
            )}
        </div>
    );
};
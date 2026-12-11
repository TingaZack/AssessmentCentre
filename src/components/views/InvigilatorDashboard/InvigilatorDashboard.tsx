// src/pages/FacilitatorDashboard/AssessmentManager/InvigilatorDashboard.tsx

import React, { useState, useEffect, useRef, useMemo } from 'react';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { collection, query, where, onSnapshot, doc, getDoc, updateDoc } from 'firebase/firestore';
import { getStorage, ref as fbStorageRef, deleteObject } from 'firebase/storage';
import { createPortal } from 'react-dom';
import {
    ArrowLeft, ShieldCheck, AlertTriangle, MonitorPlay,
    WifiOff, Clock, Camera, X, CheckCircle,
    Activity, Eye, Zap, Monitor, Ban,
    ShieldAlert, Loader2, Trash2, Search, Filter, ArrowUpDown
} from 'lucide-react';
import moment from 'moment';
import { db } from '../../../lib/firebase';
import { useStickyDockOffset } from '../../../hooks/useStickyDockOffset';
import '../../../components/views/DashboardOverview/DashboardOverview.css';
import './InvigilatorDashboard.css';

export interface ProctorSession {
    id: string;
    learnerId: string;
    learnerName: string;
    status: 'active' | 'violation' | 'offline' | 'terminated';
    latestWarning: string | null;
    lastHeartbeat: any;
    violationCount?: number;
    violationHistory?: Array<{
        timestamp: string;
        reason: string;
        imageUrl: string | null;
        screenUrl?: string | null;
    }>;
}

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

const InvigilatorStatCard: React.FC<{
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

/* ─── HISTORY MODAL WITH INFINITE SCROLL & DELETE ALL LOGS ───────────────────── */
const PAGE_SIZE = 5;

export const HistoryModal: React.FC<{ session: ProctorSession; onClose: () => void }> = ({ session, onClose }) => {
    const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
    const [isDeleting, setIsDeleting] = useState(false);
    const observerTarget = useRef<HTMLDivElement | null>(null);

    const vCount = session.violationHistory?.length || 0;

    const reversedHistory = useMemo(() => {
        return [...(session.violationHistory || [])].reverse();
    }, [session.violationHistory]);

    const displayedHistory = useMemo(() => {
        return reversedHistory.slice(0, visibleCount);
    }, [reversedHistory, visibleCount]);

    const hasMore = visibleCount < reversedHistory.length;

    useEffect(() => {
        const target = observerTarget.current;
        if (!target || !hasMore) return;

        const observer = new IntersectionObserver(
            (entries) => {
                if (entries[0].isIntersecting) {
                    setVisibleCount((prev) => Math.min(prev + PAGE_SIZE, reversedHistory.length));
                }
            },
            { root: null, threshold: 0.1 }
        );

        observer.observe(target);
        return () => {
            if (target) observer.unobserve(target);
        };
    }, [hasMore, reversedHistory.length]);

    const handleDeleteAllLogs = async () => {
        if (!window.confirm(`Are you sure you want to permanently delete all ${vCount} incident log(s) and evidence images for ${session.learnerName}? This action cannot be undone.`)) {
            return;
        }

        setIsDeleting(true);
        try {
            const storage = getStorage();
            const history = session.violationHistory || [];

            const deletePromises: Promise<void>[] = [];
            history.forEach((v) => {
                if (v.imageUrl) {
                    try {
                        const imgRef = fbStorageRef(storage, v.imageUrl);
                        deletePromises.push(deleteObject(imgRef).catch((e) => console.warn("Image delete skipped:", e)));
                    } catch (e) {
                        console.warn("Invalid image URL:", e);
                    }
                }
                if (v.screenUrl) {
                    try {
                        const screenRef = fbStorageRef(storage, v.screenUrl);
                        deletePromises.push(deleteObject(screenRef).catch((e) => console.warn("Screen capture delete skipped:", e)));
                    } catch (e) {
                        console.warn("Invalid screen URL:", e);
                    }
                }
            });

            await Promise.all(deletePromises);

            const sessionRef = doc(db, 'live_proctor_sessions', session.id);
            await updateDoc(sessionRef, {
                violationHistory: [],
                violationCount: 0,
                latestWarning: null,
                status: session.status === 'violation' ? 'active' : session.status
            });

            setIsDeleting(false);
            onClose();
        } catch (error) {
            console.error("Failed to delete proctor logs:", error);
            alert("An error occurred while deleting incident logs.");
            setIsDeleting(false);
        }
    };

    return createPortal(
        <div className="do-page do-modal-overlay" onClick={onClose}>
            <div className="do-modal do-t-crit" onClick={e => e.stopPropagation()} style={{ maxWidth: 720 }}>
                <div className="do-modal__head">
                    <div className="do-card__icon"><ShieldAlert size={18} /></div>
                    <div className="do-modal__titles">
                        <h2>{session.learnerName}</h2>
                        <p>Security Incident Log · {vCount} incident{vCount !== 1 ? 's' : ''}</p>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        {vCount > 0 && (
                            <button
                                type="button"
                                className="do-btn do-btn--crit do-btn--xs"
                                onClick={handleDeleteAllLogs}
                                disabled={isDeleting}
                            >
                                {isDeleting ? <Loader2 size={12} className="spin" /> : <Trash2 size={12} />}
                                {isDeleting ? 'Deleting…' : 'Delete All Logs'}
                            </button>
                        )}
                        <button type="button" className="do-modal__close" onClick={onClose}>
                            <X size={16} />
                        </button>
                    </div>
                </div>

                <div className="do-modal__body" style={{ maxHeight: '76vh', overflowY: 'auto' }}>
                    {!session.violationHistory || session.violationHistory.length === 0 ? (
                        <div className="do-empty">
                            No violations recorded for this session.
                        </div>
                    ) : (
                        <div className="invig-history-list">
                            {displayedHistory.map((v, i) => {
                                const incidentNumber = reversedHistory.length - i;
                                return (
                                    <div key={`${v.timestamp}-${i}`} className="invig-history-item">
                                        <div className="invig-history-item__header">
                                            <span className="do-status do-t-crit">
                                                <Zap size={11} /> Incident #{incidentNumber}
                                            </span>
                                            <span className="do-chip">
                                                <Clock size={11} style={{ marginRight: 4 }} />
                                                {moment(v.timestamp).format('DD MMM YYYY, HH:mm:ss')}
                                            </span>
                                        </div>
                                        <strong className="invig-history-item__reason">{v.reason}</strong>

                                        <div className="invig-evidence-grid">
                                            <div className="invig-evidence-box">
                                                <div className="invig-evidence-box__label"><Camera size={12} /> Webcam Snapshot</div>
                                                {v.imageUrl ? (
                                                    <img src={v.imageUrl} alt="Webcam Evidence" crossOrigin="anonymous" className="invig-evidence-box__img" loading="lazy" />
                                                ) : (
                                                    <div className="invig-evidence-box__empty"><Camera size={16} /> No photo</div>
                                                )}
                                            </div>

                                            <div className="invig-evidence-box">
                                                <div className="invig-evidence-box__label"><Monitor size={12} /> Full Screen Capture</div>
                                                {v.screenUrl ? (
                                                    <img src={v.screenUrl} alt="Screen Evidence" crossOrigin="anonymous" className="invig-evidence-box__img" loading="lazy" />
                                                ) : (
                                                    <div className="invig-evidence-box__empty"><Monitor size={16} /> No screen capture</div>
                                                )}
                                            </div>
                                        </div>
                                    </div>
                                );
                            })}

                            {hasMore && (
                                <div
                                    ref={observerTarget}
                                    style={{
                                        display: 'flex',
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                        padding: '1rem',
                                        gap: 8,
                                        color: 'var(--do-muted)',
                                        fontSize: '0.78rem',
                                        fontWeight: 700,
                                        textTransform: 'uppercase'
                                    }}
                                >
                                    <Loader2 size={16} className="spin" />
                                    <span>Loading older incidents…</span>
                                </div>
                            )}
                        </div>
                    )}
                </div>

                <div className="do-modal__foot">
                    <button type="button" className="do-btn do-btn--outline" onClick={onClose}>Close Log</button>
                </div>
            </div>
        </div>,
        document.body
    );
};

/* ═══════════════════════════════════════════════════════════════════════════
   MAIN COMPONENT
═══════════════════════════════════════════════════════════════════════════ */
const InvigilatorDashboard: React.FC = () => {
    const { assessmentId } = useParams<{ assessmentId: string }>();
    const navigate = useNavigate();
    const [searchParams, setSearchParams] = useSearchParams();
    const { dockRef } = useStickyDockOffset();

    const [assessmentTitle, setAssessmentTitle] = useState('Loading Assessment...');
    const [sessions, setSessions] = useState<ProctorSession[]>([]);
    const [selectedSession, setSelectedSession] = useState<ProctorSession | null>(null);

    // ─── URL-SYNCED FILTER & SORT STATES ───
    const urlSearch = searchParams.get('q') || '';
    const statusFilter = (searchParams.get('status') as 'all' | 'active' | 'violation' | 'terminated' | 'offline') || 'all';
    const incidentFilter = (searchParams.get('incidents') as 'all' | 'flagged' | 'clean') || 'all';
    const sortBy = (searchParams.get('sort') as 'severity' | 'violations' | 'name' | 'heartbeat') || 'severity';

    const [localSearch, setLocalSearch] = useState(urlSearch);

    const hasActiveFilters =
        urlSearch !== '' ||
        statusFilter !== 'all' ||
        incidentFilter !== 'all' ||
        sortBy !== 'severity';

    const updateUrlParam = (key: string, value: string | null) => {
        const nextParams = new URLSearchParams(searchParams);
        const isDefault =
            !value ||
            value === 'all' ||
            (key === 'sort' && value === 'severity');

        if (isDefault) nextParams.delete(key);
        else nextParams.set(key, value);

        setSearchParams(nextParams, { replace: true });
    };

    useEffect(() => {
        setLocalSearch(urlSearch);
    }, [urlSearch]);

    useEffect(() => {
        const timer = setTimeout(() => {
            if (localSearch !== urlSearch) {
                updateUrlParam('q', localSearch || null);
            }
        }, 250);
        return () => clearTimeout(timer);
    }, [localSearch, urlSearch]);

    const handleClearFilters = () => {
        const nextParams = new URLSearchParams(searchParams);
        ['q', 'status', 'incidents', 'sort'].forEach(k => nextParams.delete(k));
        setLocalSearch('');
        setSearchParams(nextParams, { replace: true });
    };

    // Fetch Assessment Title
    useEffect(() => {
        if (!assessmentId) return;
        const fetchAss = async () => {
            try {
                const snap = await getDoc(doc(db, 'assessments', assessmentId));
                if (snap.exists()) setAssessmentTitle(snap.data().title);
            } catch (e) {
                console.error(e);
                setAssessmentTitle('Assessment Details Unavailable');
            }
        };
        fetchAss();
    }, [assessmentId]);

    // Real-time listener for live proctor sessions
    useEffect(() => {
        if (!assessmentId) return;
        const q = query(collection(db, 'live_proctor_sessions'), where('assessmentId', '==', assessmentId));
        const unsubscribe = onSnapshot(q, (snapshot) => {
            const activeSessions: ProctorSession[] = [];
            snapshot.forEach((docSnap) => activeSessions.push({ id: docSnap.id, ...docSnap.data() } as ProctorSession));
            setSessions(activeSessions);
        });
        return () => unsubscribe();
    }, [assessmentId]);

    const getStatus = (session: ProctorSession): 'active' | 'violation' | 'offline' | 'terminated' => {
        if (session.status === 'terminated') return 'terminated';
        if (session.status === 'offline') return 'offline';
        const now = new Date().getTime();
        const lastPing = session.lastHeartbeat?.toDate?.()?.getTime() || 0;
        if (now - lastPing > 60000) return 'offline';
        return session.status;
    };

    // Keep modal session synced in real time if open
    const liveSelectedSession = useMemo(() => {
        if (!selectedSession) return null;
        return sessions.find(s => s.id === selectedSession.id) || selectedSession;
    }, [sessions, selectedSession]);

    const metrics = useMemo(() => {
        let active = 0;
        let violation = 0;
        let terminated = 0;
        let offline = 0;
        let totalViolations = 0;

        sessions.forEach(s => {
            const st = getStatus(s);
            if (st === 'active') active++;
            else if (st === 'violation') violation++;
            else if (st === 'terminated') terminated++;
            else offline++;

            totalViolations += (s.violationHistory?.length || s.violationCount || 0);
        });

        const total = sessions.length;
        const activePct = total > 0 ? Math.round((active / total) * 100) : 0;
        const flaggedSessions = sessions.filter(s => (s.violationHistory?.length || s.violationCount || 0) > 0).length;
        const flaggedPct = total > 0 ? Math.round((flaggedSessions / total) * 100) : 0;

        return { active, violation, terminated, offline, total, totalViolations, activePct, flaggedSessions, flaggedPct };
    }, [sessions]);

    const filteredSessions = useMemo(() => {
        const searchLower = urlSearch.toLowerCase().trim();

        const filtered = sessions.filter(session => {
            const st = getStatus(session);
            const vCount = session.violationHistory?.length || session.violationCount || 0;

            const matchesSearch =
                !searchLower ||
                (session.learnerName || '').toLowerCase().includes(searchLower) ||
                (session.latestWarning || '').toLowerCase().includes(searchLower);

            const matchesStatus = statusFilter === 'all' || st === statusFilter;

            const matchesIncidents =
                incidentFilter === 'all' ||
                (incidentFilter === 'flagged' && vCount > 0) ||
                (incidentFilter === 'clean' && vCount === 0);

            return matchesSearch && matchesStatus && matchesIncidents;
        });

        const severityOrder: Record<string, number> = {
            violation: 0,
            terminated: 1,
            active: 2,
            offline: 3
        };

        filtered.sort((a, b) => {
            const stA = getStatus(a);
            const stB = getStatus(b);
            const vA = a.violationHistory?.length || a.violationCount || 0;
            const vB = b.violationHistory?.length || b.violationCount || 0;

            switch (sortBy) {
                case 'violations':
                    return vB - vA;
                case 'name':
                    return (a.learnerName || '').localeCompare(b.learnerName || '');
                case 'heartbeat': {
                    const tA = a.lastHeartbeat?.toDate?.()?.getTime() || 0;
                    const tB = b.lastHeartbeat?.toDate?.()?.getTime() || 0;
                    return tB - tA;
                }
                case 'severity':
                default: {
                    if (severityOrder[stA] !== severityOrder[stB]) {
                        return severityOrder[stA] - severityOrder[stB];
                    }
                    return vB - vA;
                }
            }
        });

        return filtered;
    }, [sessions, urlSearch, statusFilter, incidentFilter, sortBy]);

    return (
        <div
            className="do-page do-reg-page"
            style={{
                width: '100%',
                maxWidth: '100%',
                minHeight: '100vh',
                boxSizing: 'border-box',
                padding: '1.5rem 2rem 3rem',
                position: 'absolute',
                right: 0,
                left: 0,
                top: 0,
                bottom: 0,
            }}
        >
            {liveSelectedSession && (
                <HistoryModal session={liveSelectedSession} onClose={() => setSelectedSession(null)} />
            )}

            {/* ── LAYER 1 · HERO ── */}
            <header className="do-hero">
                <div className="do-hero__left">
                    <div className="do-hero__icon"><MonitorPlay size={28} /></div>
                    <div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 4 }}>
                            <button type="button" onClick={() => navigate(-1)} className="do-hero__back">
                                <ArrowLeft size={13} /> Back to Management
                            </button>
                            <span className="do-hero__eyebrow" style={{ margin: 0 }}>Invigilator Control Center</span>
                        </div>
                        <h1 className="do-hero__title">{assessmentTitle}</h1>
                        <p className="do-hero__sub">
                            Real-time learner telemetry, AI gaze & tab-switch alerts, and dual webcam/screen evidence captures.
                        </p>
                    </div>
                </div>

                <div className="do-hero__right">
                    <span className="do-pill is-ok">
                        <span className="do-dot" style={{ background: '#94c73d' }} /> Live Invigilation Feed
                    </span>
                    <span className={`do-pill ${metrics.totalViolations > 0 ? 'is-warn' : ''}`}>
                        {metrics.total} Connected · {metrics.offline} Offline · {metrics.terminated} Terminated
                    </span>
                </div>
            </header>

            {/* ── LAYER 2 · FLOATING KPI CARDS ── */}
            <section className="do-actions" aria-label="Invigilation Metrics">
                <InvigilatorStatCard
                    index={0}
                    tone="ok"
                    icon={<Activity size={18} />}
                    label="Active Sessions"
                    status={`${metrics.activePct}% online`}
                    value={metrics.active}
                    pct={metrics.activePct}
                    ofText={`of ${metrics.total} learners`}
                    hint={`${metrics.offline} offline · ${metrics.terminated} terminated`}
                    onClick={() => updateUrlParam('status', statusFilter === 'active' ? 'all' : 'active')}
                />
                <InvigilatorStatCard
                    index={1}
                    tone={metrics.totalViolations > 0 ? 'crit' : 'ok'}
                    icon={<AlertTriangle size={18} />}
                    label="Security Violations"
                    status={metrics.totalViolations > 0 ? `${metrics.flaggedSessions} flagged` : 'Clear'}
                    value={metrics.totalViolations}
                    pct={metrics.flaggedPct}
                    ofText="total incidents"
                    hint={metrics.violation > 0 ? `${metrics.violation} session(s) currently in violation state` : 'Click to inspect flagged learners'}
                    onClick={() => updateUrlParam('incidents', incidentFilter === 'flagged' ? 'all' : 'flagged')}
                />
                <InvigilatorStatCard
                    index={2}
                    tone={metrics.terminated > 0 ? 'warn' : 'info'}
                    icon={<Ban size={18} />}
                    label="Terminated / Offline"
                    status={`${metrics.terminated} terminated`}
                    value={metrics.terminated + metrics.offline}
                    pct={metrics.total > 0 ? Math.round(((metrics.terminated + metrics.offline) / metrics.total) * 100) : 0}
                    ofText="disconnected"
                    hint={`${metrics.offline} timed out (>60s heartbeat)`}
                    onClick={() => updateUrlParam('status', statusFilter === 'terminated' ? 'all' : 'terminated')}
                />
            </section>

            {/* ── LAYER 3 · STICKY FILTER & SEARCH DOCK ── */}
            <div ref={dockRef} className="do-sticky-dock" style={{ marginBottom: '1.25rem' }}>
                <div className="do-toolbar">
                    <div className="do-toolbar__left" style={{ flex: 1 }}>
                        <div className="do-field" style={{ flex: '1 1 220px', maxWidth: 340 }}>
                            <Search size={14} />
                            <input
                                type="text"
                                placeholder="Search learner name or warning…"
                                value={localSearch}
                                onChange={e => setLocalSearch(e.target.value)}
                                style={{ width: '100%' }}
                            />
                            {localSearch && (
                                <button
                                    type="button"
                                    onClick={() => updateUrlParam('q', null)}
                                    aria-label="Clear search"
                                    style={{ background: 'none', border: 'none', cursor: 'pointer', display: 'flex', padding: 0 }}
                                >
                                    <X size={13} color="var(--do-muted)" />
                                </button>
                            )}
                        </div>

                        <div className="do-field">
                            <Filter size={13} />
                            <span>Status:</span>
                            <select value={statusFilter} onChange={e => updateUrlParam('status', e.target.value)}>
                                <option value="all">All Statuses ({metrics.total})</option>
                                <option value="active">Active ({metrics.active})</option>
                                <option value="violation">Violation ({metrics.violation})</option>
                                <option value="terminated">Terminated ({metrics.terminated})</option>
                                <option value="offline">Offline ({metrics.offline})</option>
                            </select>
                        </div>

                        <div className="do-field">
                            <ShieldAlert size={13} />
                            <span>Incidents:</span>
                            <select value={incidentFilter} onChange={e => updateUrlParam('incidents', e.target.value)}>
                                <option value="all">All Learners</option>
                                <option value="flagged">Has Violations ({metrics.flaggedSessions})</option>
                                <option value="clean">Clean / 0 Incidents</option>
                            </select>
                        </div>

                        <div className="do-field">
                            <ArrowUpDown size={13} />
                            <span>Sort:</span>
                            <select value={sortBy} onChange={e => updateUrlParam('sort', e.target.value)}>
                                <option value="severity">Risk Severity</option>
                                <option value="violations">Most Violations</option>
                                <option value="heartbeat">Latest Heartbeat</option>
                                <option value="name">Learner Name (A–Z)</option>
                            </select>
                        </div>
                    </div>

                    <div className="do-toolbar__right">
                        {hasActiveFilters && (
                            <button type="button" className="do-btn do-btn--crit" onClick={handleClearFilters}>
                                <X size={13} /> Clear
                            </button>
                        )}
                        <span className="do-chip">
                            Showing {filteredSessions.length} of {metrics.total}
                        </span>
                    </div>
                </div>
            </div>

            {/* ── LAYER 4 · FULL-WIDTH LIVE TELEMETRY GRID ── */}
            {sessions.length === 0 ? (
                <div className="do-panel" style={{ width: '100%' }}>
                    <div className="do-empty" style={{ flexDirection: 'column', gap: '0.65rem', padding: '3.5rem 1.5rem' }}>
                        <ShieldCheck size={42} color="var(--do-ink)" />
                        <strong style={{ fontFamily: 'var(--font-heading)', fontSize: '0.95rem', letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--do-ink)', fontStyle: 'normal' }}>
                            Awaiting Active Learners
                        </strong>
                        <span style={{ maxWidth: '52ch' }}>
                            When learners launch this proctored assessment, their real-time telemetry, AI gaze alerts, and dual screenshots will appear here.
                        </span>
                    </div>
                </div>
            ) : filteredSessions.length === 0 ? (
                <div className="do-panel" style={{ width: '100%' }}>
                    <div className="do-empty" style={{ flexDirection: 'column', gap: '0.75rem', padding: '3rem 1.5rem' }}>
                        <span>No learner proctor sessions match your current search or filter criteria.</span>
                        <button type="button" className="do-btn do-btn--outline" onClick={handleClearFilters}>
                            Clear Filters
                        </button>
                    </div>
                </div>
            ) : (
                <div
                    className="invig-grid"
                    style={{
                        display: 'grid',
                        width: '100%',
                        gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))',
                        gap: '1.15rem'
                    }}
                >
                    {filteredSessions.map(session => {
                        const currentStatus = getStatus(session);
                        const isViolation = currentStatus === 'violation';
                        const isTerminated = currentStatus === 'terminated';
                        const isOffline = currentStatus === 'offline';
                        const isActive = currentStatus === 'active';

                        const latestEvent = session.violationHistory?.length
                            ? session.violationHistory[session.violationHistory.length - 1]
                            : null;
                        const latestImage = latestEvent?.screenUrl || latestEvent?.imageUrl || null;
                        const vCount = session.violationHistory?.length || session.violationCount || 0;

                        const cardTone = isTerminated || isViolation
                            ? 'do-t-crit'
                            : isActive
                                ? 'do-t-ok'
                                : 'do-t-neutral';

                        return (
                            <div
                                key={session.id}
                                className={`do-panel ${cardTone}`}
                                style={{ borderTop: '3px solid var(--t)' }}
                            >
                                {/* Card Header */}
                                <div className="do-panel__head" style={{ padding: '0.8rem 1rem' }}>
                                    <div className="do-reg-learner" style={{ minWidth: 0, flex: 1 }}>
                                        <span className="do-reg-avatar">
                                            {session.learnerName.charAt(0).toUpperCase()}
                                        </span>
                                        <div className="do-reg-learner__meta" style={{ minWidth: 0 }}>
                                            <strong title={session.learnerName}>{session.learnerName}</strong>
                                            {session.latestWarning && (isViolation || isTerminated) ? (
                                                <span style={{ color: '#dc2626', fontWeight: 700 }} title={session.latestWarning}>
                                                    {session.latestWarning}
                                                </span>
                                            ) : (
                                                <span>ID: {session.learnerId?.slice(0, 10) || 'Session'}</span>
                                            )}
                                        </div>
                                    </div>

                                    <span className={`do-status ${cardTone}`}>
                                        {isTerminated && <><Ban size={10} /> Terminated</>}
                                        {isViolation && <><AlertTriangle size={10} /> Violation</>}
                                        {isActive && <><CheckCircle size={10} /> Active</>}
                                        {isOffline && <><WifiOff size={10} /> Offline</>}
                                    </span>
                                </div>

                                {/* Evidence Preview */}
                                <div className="invig-card__content">
                                    {latestImage ? (
                                        <>
                                            <img src={latestImage} alt="Latest Evidence Snapshot" crossOrigin="anonymous" className="invig-card__snapshot" />
                                            <div className="invig-card__snapshot-label">
                                                {latestEvent?.screenUrl ? <Monitor size={11} /> : <Camera size={11} />}
                                                {latestEvent?.screenUrl ? 'Screen Capture' : 'Webcam Capture'}
                                            </div>
                                        </>
                                    ) : (
                                        <div className={`invig-card__placeholder invig-card__placeholder--${currentStatus}`}>
                                            {isTerminated ? <Ban size={30} /> : isOffline ? <WifiOff size={30} /> : <ShieldCheck size={30} />}
                                            <span>{isTerminated ? 'Assessment Terminated' : isOffline ? 'Session Closed / Offline' : 'Environment Secure'}</span>
                                        </div>
                                    )}
                                </div>

                                {/* Card Footer */}
                                <div
                                    style={{
                                        display: 'flex',
                                        alignItems: 'center',
                                        justifyContent: 'space-between',
                                        gap: 8,
                                        padding: '0.7rem 1rem',
                                        background: 'var(--do-canvas)',
                                        borderTop: '1px solid var(--do-line)'
                                    }}
                                >
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                        <span className={`do-status ${vCount > 0 ? 'do-t-crit' : 'do-t-neutral'}`}>
                                            <AlertTriangle size={10} /> {vCount} incident{vCount !== 1 ? 's' : ''}
                                        </span>
                                        {session.lastHeartbeat && (
                                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: '0.72rem', color: 'var(--do-muted)' }}>
                                                <Clock size={11} />
                                                {moment(session.lastHeartbeat?.toDate?.() || session.lastHeartbeat).fromNow()}
                                            </span>
                                        )}
                                    </div>

                                    <button
                                        type="button"
                                        className={`do-btn do-btn--xs ${vCount > 0 ? 'do-btn--crit' : 'do-btn--outline'}`}
                                        disabled={vCount === 0}
                                        onClick={() => setSelectedSession(session)}
                                    >
                                        <Eye size={12} /> View Logs ({vCount})
                                    </button>
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}
        </div>
    );
};

export default InvigilatorDashboard;
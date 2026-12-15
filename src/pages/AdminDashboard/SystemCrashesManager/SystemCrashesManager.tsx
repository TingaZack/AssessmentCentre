// src/pages/AdminDashboard/SystemCrashesManager/SystemCrashesManager.tsx

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { createPortal } from 'react-dom';
import {
    Bug, Search, Trash2, CheckCircle2,
    Terminal, Clock, Loader2, AlertTriangle, X,
    Filter, Cpu, Activity, RefreshCw, Copy, Check, ArrowUpRight, ExternalLink
} from 'lucide-react';
import {
    collection, query, orderBy, limit, getDocs,
    doc, deleteDoc, updateDoc, type Query
} from 'firebase/firestore';
import { auth, db } from '../../../lib/firebase';
import { useToast } from '../../../components/common/Toast/Toast';
import '../../../components/views/DashboardOverview/DashboardOverview.css';
interface CrashLog {
    id: string;
    errorName?: string;
    errorMessage?: string;
    errorStack?: string;
    componentStack?: string;
    url?: string;
    userAgent?: string;
    resolved?: boolean;
    createdAt?: any;
    timestamp?: any;
}

interface AiUsageLog {
    id: string;
    feature?: string;
    provider?: 'OpenRouter' | 'HuggingFace';
    model?: string;
    success?: boolean;
    fallbackUsed?: boolean;
    fallbackAttempts?: number;
    durationMs?: number;
    userId?: string;
    sessionId?: string;
    createdAt?: any;
}

const SEGMENTS = 24;
const CRASH_FETCH_LIMIT = 40;
const AI_FETCH_LIMIT = 60;
const MAX_TABLE_TEXT_LEN = 220;
const MAX_TRACE_DISPLAY_LEN = 20000;

const pctOf = (value: number, total: number) =>
    total > 0 ? Math.min(100, Math.round((value / total) * 100)) : 0;

const parseTimestampMs = (val: any): number => {
    if (!val) return 0;
    if (typeof val?.toMillis === 'function') return val.toMillis();
    if (typeof val?.seconds === 'number') return val.seconds * 1000;
    const ms = new Date(val).getTime();
    return Number.isNaN(ms) ? 0 : ms;
};

const decodeFirestoreValue = (val: any): any => {
    if (!val || typeof val !== 'object') return val;
    if ('stringValue' in val) return val.stringValue;
    if ('booleanValue' in val) return val.booleanValue;
    if ('integerValue' in val) return Number(val.integerValue);
    if ('doubleValue' in val) return Number(val.doubleValue);
    if ('timestampValue' in val) return val.timestampValue;
    if ('nullValue' in val) return null;
    if ('arrayValue' in val) return (val.arrayValue.values || []).map(decodeFirestoreValue);
    if ('mapValue' in val) {
        const out: Record<string, any> = {};
        Object.entries(val.mapValue.fields || {}).forEach(([k, v]) => {
            out[k] = decodeFirestoreValue(v);
        });
        return out;
    }
    return null;
};

async function fetchViaFirestoreRest<T>(
    collectionId: string,
    orderField: string,
    maxDocs: number
): Promise<T[]> {
    const projectId = db.app.options.projectId;
    const user = auth.currentUser;
    if (!projectId || !user) {
        throw new Error('Missing Firebase projectId or authenticated user for REST fallback.');
    }

    const token = await user.getIdToken();
    const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents:runQuery`;

    const res = await fetch(url, {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({
            structuredQuery: {
                from: [{ collectionId }],
                orderBy: [{ field: { fieldPath: orderField }, direction: 'DESCENDING' }],
                limit: maxDocs
            }
        })
    });

    if (!res.ok) {
        const errText = await res.text();
        throw new Error(`Firestore REST ${res.status}: ${errText}`);
    }

    const rows = await res.json();
    if (!Array.isArray(rows)) return [];

    return rows
        .filter((r: any) => r?.document?.name)
        .map((r: any) => {
            const docName: string = r.document.name;
            const id = docName.substring(docName.lastIndexOf('/') + 1);
            const decoded: Record<string, any> = { id };
            Object.entries(r.document.fields || {}).forEach(([k, v]) => {
                decoded[k] = decodeFirestoreValue(v);
            });
            return decoded as T;
        });
}

async function fetchWithSdkOrRest<T>(
    sdkQuery: Query,
    collectionId: string,
    orderField: string,
    maxDocs: number
): Promise<T[]> {
    let timerId: number | undefined;
    const timeoutPromise = new Promise<never>((_, reject) => {
        timerId = window.setTimeout(() => reject(new Error('SDK_TIMEOUT')), 4000);
    });

    try {
        const snap = await Promise.race([getDocs(sdkQuery), timeoutPromise]);
        if (timerId) window.clearTimeout(timerId);
        return snap.docs.map(d => ({ id: d.id, ...d.data() }) as T);
    } catch (err: any) {
        if (timerId) window.clearTimeout(timerId);
        if (err?.message === 'SDK_TIMEOUT') {
            console.warn(`[SCM] Firestore SDK stalled on "${collectionId}" (>4s) — using REST fallback.`);
            return await fetchViaFirestoreRest<T>(collectionId, orderField, maxDocs);
        }
        throw err;
    }
}

const SegmentedMeter: React.FC<{ pct: number; value: number; loading?: boolean }> = ({ pct, value, loading }) => {
    const filled = loading ? 0 : value > 0 ? Math.max(1, Math.round((pct / 100) * SEGMENTS)) : 0;
    return (
        <div className="do-meter" role="img" aria-label={`${pct} percent`}>
            {Array.from({ length: SEGMENTS }).map((_, i) => (
                <span
                    key={i}
                    className={`do-meter__seg ${i < filled ? 'is-on' : ''}`}
                    style={{ ['--i' as any]: i }}
                />
            ))}
        </div>
    );
};

export const SystemCrashesManager: React.FC = () => {
    const toast = useToast();
    const [activeTab, setActiveTab] = useState<'crashes' | 'ai_telemetry'>('crashes');

    // System Crashes State
    const [crashes, setCrashes] = useState<CrashLog[]>([]);
    const [loadingCrashes, setLoadingCrashes] = useState(true);
    const [crashSearch, setCrashSearch] = useState('');
    const [filterStatus, setFilterStatus] = useState<'all' | 'unresolved' | 'resolved'>('unresolved');
    const [selectedCrash, setSelectedCrash] = useState<CrashLog | null>(null);
    const [copied, setCopied] = useState(false);

    // AI Telemetry State
    const [aiLogs, setAiLogs] = useState<AiUsageLog[]>([]);
    const [loadingAi, setLoadingAi] = useState(true);
    const [aiSearch, setAiSearch] = useState('');
    const [aiFeatureFilter, setAiFeatureFilter] = useState<string>('all');

    const loadCrashes = useCallback(async () => {
        setLoadingCrashes(true);
        try {
            const q = query(
                collection(db, 'system_crashes'),
                orderBy('timestamp', 'desc'),
                limit(CRASH_FETCH_LIMIT)
            );
            const list = await fetchWithSdkOrRest<CrashLog>(
                q,
                'system_crashes',
                'timestamp',
                CRASH_FETCH_LIMIT
            );
            list.sort((a, b) => parseTimestampMs(b.timestamp || b.createdAt) - parseTimestampMs(a.timestamp || a.createdAt));
            setCrashes(list);
        } catch (err: any) {
            console.error('[SCM] Failed to fetch crashes:', err);
            toast.error(`Failed to load crash logs: ${err?.message || 'Unknown error'}`);
        } finally {
            setLoadingCrashes(false);
        }
    }, []);

    const loadAiTelemetry = useCallback(async () => {
        setLoadingAi(true);
        try {
            const q = query(
                collection(db, 'ai_usage'),
                orderBy('createdAt', 'desc'),
                limit(AI_FETCH_LIMIT)
            );
            const list = await fetchWithSdkOrRest<AiUsageLog>(
                q,
                'ai_usage',
                'createdAt',
                AI_FETCH_LIMIT
            );
            list.sort((a, b) => parseTimestampMs(b.createdAt) - parseTimestampMs(a.createdAt));
            setAiLogs(list);
        } catch (err: any) {
            console.error('[SCM] Failed to fetch AI telemetry:', err);
        } finally {
            setLoadingAi(false);
        }
    }, []);

    useEffect(() => {
        loadCrashes();
        loadAiTelemetry();
    }, [loadCrashes, loadAiTelemetry]);

    // Crash Filtering & Stats
    const filteredCrashes = useMemo(() => {
        return crashes.filter(c => {
            const matchesStatus =
                filterStatus === 'all' ? true :
                    filterStatus === 'resolved' ? c.resolved === true :
                        !c.resolved;

            if (!matchesStatus) return false;
            if (!crashSearch.trim()) return true;
            const term = crashSearch.toLowerCase();
            return (
                c.errorName?.toLowerCase().includes(term) ||
                c.errorMessage?.toLowerCase().includes(term) ||
                c.url?.toLowerCase().includes(term)
            );
        });
    }, [crashes, filterStatus, crashSearch]);

    const crashStats = useMemo(() => {
        const total = crashes.length;
        const unresolved = crashes.filter(c => !c.resolved).length;
        const resolved = total - unresolved;
        return { total, unresolved, resolved };
    }, [crashes]);

    // AI Telemetry Filtering & Stats
    const filteredAiLogs = useMemo(() => {
        return aiLogs.filter(log => {
            const matchesFeature = aiFeatureFilter === 'all' ? true : log.feature === aiFeatureFilter;
            if (!matchesFeature) return false;

            if (!aiSearch.trim()) return true;
            const term = aiSearch.toLowerCase();
            return (
                log.feature?.toLowerCase().includes(term) ||
                log.model?.toLowerCase().includes(term) ||
                log.provider?.toLowerCase().includes(term) ||
                log.sessionId?.toLowerCase().includes(term)
            );
        });
    }, [aiLogs, aiFeatureFilter, aiSearch]);

    const aiStats = useMemo(() => {
        const total = aiLogs.length;
        const openRouterCount = aiLogs.filter(l => l.provider === 'OpenRouter').length;
        const hfCount = aiLogs.filter(l => l.provider === 'HuggingFace').length;
        const fallbackCount = aiLogs.filter(l => l.fallbackUsed).length;
        const fallbackRate = total > 0 ? Math.round((fallbackCount / total) * 100) : 0;
        const avgDuration = total > 0 ? Math.round(aiLogs.reduce((acc, l) => acc + (l.durationMs || 0), 0) / total) : 0;

        return { total, openRouterCount, hfCount, fallbackCount, fallbackRate, avgDuration };
    }, [aiLogs]);

    // Crash Actions
    const handleToggleResolve = async (crash: CrashLog, e?: React.MouseEvent) => {
        if (e) e.stopPropagation();
        try {
            const crashRef = doc(db, 'system_crashes', crash.id);
            const nextResolved = !crash.resolved;
            await updateDoc(crashRef, {
                resolved: nextResolved,
                resolvedAt: new Date().toISOString()
            });
            setCrashes(prev => prev.map(item => (item.id === crash.id ? { ...item, resolved: nextResolved } : item)));
            if (selectedCrash?.id === crash.id) {
                setSelectedCrash({ ...crash, resolved: nextResolved });
            }
            toast.success(nextResolved ? 'Crash marked as resolved.' : 'Crash reopened.');
        } catch (err) {
            console.error('[SCM] Toggle resolve failed:', err);
            toast.error('Failed to update status.');
        }
    };

    const handleDeleteCrash = async (crashId: string, e?: React.MouseEvent) => {
        if (e) e.stopPropagation();
        try {
            await deleteDoc(doc(db, 'system_crashes', crashId));
            setCrashes(prev => prev.filter(item => item.id !== crashId));
            if (selectedCrash?.id === crashId) setSelectedCrash(null);
            toast.success('Crash log deleted.');
        } catch (err) {
            console.error('[SCM] Delete crash failed:', err);
            toast.error('Failed to delete log.');
        }
    };

    const handleCopyLog = () => {
        if (!selectedCrash) return;
        const payload = `Error: ${selectedCrash.errorName}\nMessage: ${selectedCrash.errorMessage}\nURL: ${selectedCrash.url}\nTime: ${selectedCrash.createdAt || ''}\n\nStack:\n${selectedCrash.errorStack || ''}\n\nComponent Stack:\n${selectedCrash.componentStack || ''}`;
        navigator.clipboard.writeText(payload);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
    };

    const formatDateParts = (dateVal?: any) => {
        const ms = parseTimestampMs(dateVal);
        if (!ms) return { date: 'N/A', time: '' };
        const d = new Date(ms);
        return {
            date: d.toLocaleDateString('en-ZA', { day: '2-digit', month: 'short', year: 'numeric' }),
            time: d.toLocaleTimeString('en-ZA', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
        };
    };

    const dateLabel = new Date().toLocaleDateString('en-ZA', {
        weekday: 'long',
        day: 'numeric',
        month: 'long',
        year: 'numeric'
    });

    const unresolvedPct = pctOf(crashStats.unresolved, crashStats.total);
    const resolvedPct = pctOf(crashStats.resolved, crashStats.total);
    const openRouterPct = pctOf(aiStats.openRouterCount, aiStats.total);
    const latencyPct = Math.min(100, Math.round((aiStats.avgDuration / 5000) * 100));

    return (
        <div className="do-page scm-page">

            {/* ── LAYER 1 · HERO ── */}
            <header className="do-hero">
                <div className="do-hero__left">
                    <div className="do-hero__icon"><Terminal size={28} /></div>
                    <div>
                        <span className="do-hero__eyebrow">Observability · Super Admin Restricted</span>
                        <h1 className="do-hero__title">System Observability &amp; Telemetry</h1>
                        <p className="do-hero__sub">
                            Monitor runtime client exceptions, React component traces and AI gateway inference latency.
                        </p>
                    </div>
                </div>

                <div className="do-hero__right">
                    <span className="do-hero__date">{dateLabel}</span>
                    <div className="scm-hero-tabs" role="tablist" aria-label="Observability views">
                        <button
                            type="button"
                            role="tab"
                            aria-selected={activeTab === 'crashes'}
                            className={`scm-hero-tab ${activeTab === 'crashes' ? 'is-active' : ''}`}
                            onClick={() => setActiveTab('crashes')}
                        >
                            <Bug size={14} /> Runtime Crashlytics
                            {crashStats.unresolved > 0 && (
                                <span className="scm-hero-count">{crashStats.unresolved}</span>
                            )}
                        </button>

                        <button
                            type="button"
                            role="tab"
                            aria-selected={activeTab === 'ai_telemetry'}
                            className={`scm-hero-tab ${activeTab === 'ai_telemetry' ? 'is-active' : ''}`}
                            onClick={() => setActiveTab('ai_telemetry')}
                        >
                            <Cpu size={14} /> AI Gateway Telemetry ({aiStats.total})
                        </button>
                    </div>
                </div>
            </header>

            {/* ── LAYER 2 · OVERLAPPING KPI ACTION CARDS ── */}
            {activeTab === 'crashes' ? (
                <section className="do-actions" aria-label="Runtime crash summary">
                    <button
                        type="button"
                        onClick={() => setFilterStatus('all')}
                        className="do-card do-t-info is-link"
                        style={{ ['--i' as any]: 0 }}
                    >
                        <span className="do-card__top">
                            <span className="do-card__icon"><Bug size={18} /></span>
                            <span className="do-card__label">Total Crashes Logged</span>
                            <span className="do-status">Latest {CRASH_FETCH_LIMIT}</span>
                        </span>
                        <span className="do-card__figure">
                            {loadingCrashes ? (
                                <span className="do-skel" style={{ width: 72, height: 38 }} />
                            ) : (
                                <>
                                    <span className="do-card__value">{crashStats.total.toLocaleString()}</span>
                                    <span className="do-card__of">captured client incidents</span>
                                </>
                            )}
                        </span>
                        <SegmentedMeter pct={crashStats.total > 0 ? 100 : 0} value={crashStats.total} loading={loadingCrashes} />
                        <span className="do-card__foot">
                            <span>View complete diagnostic history</span>
                            <span className="do-card__go">All Logs <ArrowUpRight size={13} /></span>
                        </span>
                    </button>

                    <button
                        type="button"
                        onClick={() => setFilterStatus('unresolved')}
                        className={`do-card ${crashStats.unresolved > 0 ? 'do-t-crit' : 'do-t-ok'} is-link`}
                        style={{ ['--i' as any]: 1 }}
                    >
                        <span className="do-card__top">
                            <span className="do-card__icon"><AlertTriangle size={18} /></span>
                            <span className="do-card__label">Unresolved Anomalies</span>
                            <span className="do-status">
                                {crashStats.unresolved > 0 && <i className="do-dot" />}
                                {crashStats.unresolved > 0 ? 'Active bugs' : 'All clear'}
                            </span>
                        </span>
                        <span className="do-card__figure">
                            {loadingCrashes ? (
                                <span className="do-skel" style={{ width: 72, height: 38 }} />
                            ) : (
                                <>
                                    <span className="do-card__value">{crashStats.unresolved.toLocaleString()}</span>
                                    <span className="do-card__of">of {crashStats.total.toLocaleString()} logged</span>
                                </>
                            )}
                        </span>
                        <SegmentedMeter pct={unresolvedPct} value={crashStats.unresolved} loading={loadingCrashes} />
                        <span className="do-card__foot">
                            <span>{unresolvedPct}% of loaded incidents remain open</span>
                            <span className="do-card__go">Triage <ArrowUpRight size={13} /></span>
                        </span>
                    </button>

                    <button
                        type="button"
                        onClick={() => setFilterStatus('resolved')}
                        className="do-card do-t-ok is-link"
                        style={{ ['--i' as any]: 2 }}
                    >
                        <span className="do-card__top">
                            <span className="do-card__icon"><CheckCircle2 size={18} /></span>
                            <span className="do-card__label">Resolved Issues</span>
                            <span className="do-status">{resolvedPct}% rate</span>
                        </span>
                        <span className="do-card__figure">
                            {loadingCrashes ? (
                                <span className="do-skel" style={{ width: 72, height: 38 }} />
                            ) : (
                                <>
                                    <span className="do-card__value">{crashStats.resolved.toLocaleString()}</span>
                                    <span className="do-card__of">of {crashStats.total.toLocaleString()} closed</span>
                                </>
                            )}
                        </span>
                        <SegmentedMeter pct={resolvedPct} value={crashStats.resolved} loading={loadingCrashes} />
                        <span className="do-card__foot">
                            <span>Verified &amp; closed runtime exceptions</span>
                            <span className="do-card__go">Resolved <ArrowUpRight size={13} /></span>
                        </span>
                    </button>
                </section>
            ) : (
                <section className="do-actions" aria-label="AI gateway telemetry summary">
                    <div className="do-card do-t-info" style={{ ['--i' as any]: 0 }}>
                        <span className="do-card__top">
                            <span className="do-card__icon"><Cpu size={18} /></span>
                            <span className="do-card__label">Total AI Gateway Calls</span>
                            <span className="do-status">Primary · {openRouterPct}%</span>
                        </span>
                        <span className="do-card__figure">
                            {loadingAi ? (
                                <span className="do-skel" style={{ width: 72, height: 38 }} />
                            ) : (
                                <>
                                    <span className="do-card__value">{aiStats.total.toLocaleString()}</span>
                                    <span className="do-card__of">
                                        {aiStats.openRouterCount} OpenRouter · {aiStats.hfCount} HuggingFace
                                    </span>
                                </>
                            )}
                        </span>
                        <SegmentedMeter pct={openRouterPct || (aiStats.total > 0 ? 100 : 0)} value={aiStats.total} loading={loadingAi} />
                        <span className="do-card__foot">
                            <span>Provider distribution across inference requests</span>
                        </span>
                    </div>

                    <div
                        className={`do-card ${aiStats.fallbackRate > 15 ? 'do-t-warn' : 'do-t-ok'}`}
                        style={{ ['--i' as any]: 1 }}
                    >
                        <span className="do-card__top">
                            <span className="do-card__icon"><RefreshCw size={18} /></span>
                            <span className="do-card__label">Fallback Rate</span>
                            <span className="do-status">
                                {aiStats.fallbackRate > 15 ? 'Elevated' : 'Nominal'}
                            </span>
                        </span>
                        <span className="do-card__figure">
                            {loadingAi ? (
                                <span className="do-skel" style={{ width: 72, height: 38 }} />
                            ) : (
                                <>
                                    <span className="do-card__value">{aiStats.fallbackRate}%</span>
                                    <span className="do-card__of">
                                        {aiStats.fallbackCount.toLocaleString()} of {aiStats.total.toLocaleString()} calls
                                    </span>
                                </>
                            )}
                        </span>
                        <SegmentedMeter pct={aiStats.fallbackRate} value={aiStats.fallbackCount} loading={loadingAi} />
                        <span className="do-card__foot">
                            <span>Secondary model failover invocations</span>
                        </span>
                    </div>

                    <div
                        className={`do-card ${aiStats.avgDuration > 4000 ? 'do-t-warn' : 'do-t-violet'}`}
                        style={{ ['--i' as any]: 2 }}
                    >
                        <span className="do-card__top">
                            <span className="do-card__icon"><Activity size={18} /></span>
                            <span className="do-card__label">Average Latency</span>
                            <span className="do-status">
                                {aiStats.avgDuration > 4000 ? 'Slow' : 'Healthy'}
                            </span>
                        </span>
                        <span className="do-card__figure">
                            {loadingAi ? (
                                <span className="do-skel" style={{ width: 72, height: 38 }} />
                            ) : (
                                <>
                                    <span className="do-card__value">{aiStats.avgDuration.toLocaleString()}</span>
                                    <span className="do-card__of">ms mean turnaround</span>
                                </>
                            )}
                        </span>
                        <SegmentedMeter pct={latencyPct} value={aiStats.avgDuration} loading={loadingAi} />
                        <span className="do-card__foot">
                            <span>End-to-end inference response duration</span>
                        </span>
                    </div>
                </section>
            )}

            {/* ════ TAB 1: RUNTIME CRASHES ════ */}
            {activeTab === 'crashes' && (
                <>
                    <div className="do-sticky-dock scm-dock">
                        <div className="scm-dock__inner">
                            <div className="scm-search-box">
                                <Search size={15} />
                                <input
                                    type="text"
                                    placeholder="Search crash logs by error message, title, or URL..."
                                    value={crashSearch}
                                    onChange={e => setCrashSearch(e.target.value)}
                                />
                                {crashSearch && (
                                    <button
                                        type="button"
                                        className="scm-clear-inline"
                                        onClick={() => setCrashSearch('')}
                                        aria-label="Clear search"
                                    >
                                        <X size={13} />
                                    </button>
                                )}
                            </div>

                            <div className="scm-dock__right">
                                <Filter size={14} color="var(--do-muted)" />
                                <select
                                    className="scm-select"
                                    value={filterStatus}
                                    onChange={(e) => setFilterStatus(e.target.value as any)}
                                    aria-label="Filter crash status"
                                >
                                    <option value="unresolved">Unresolved Only ({crashStats.unresolved})</option>
                                    <option value="resolved">Resolved Only ({crashStats.resolved})</option>
                                    <option value="all">All Logs ({crashStats.total})</option>
                                </select>
                                <button
                                    type="button"
                                    onClick={loadCrashes}
                                    disabled={loadingCrashes}
                                    className="scm-btn scm-btn--primary"
                                    title="Refresh crash logs"
                                >
                                    <RefreshCw size={13} className={loadingCrashes ? 'scm-spin' : ''} /> Refresh
                                </button>
                            </div>
                        </div>
                    </div>

                    <section className="do-section">
                        <div className="do-panel do-panel--sticky-table">
                            <div className="do-panel__head">
                                <h3>
                                    <Bug size={16} />
                                    Incident Log Stream
                                </h3>
                                <span className="do-chip">
                                    {filteredCrashes.length} Incident{filteredCrashes.length !== 1 ? 's' : ''}
                                </span>
                            </div>

                            <div className="do-table-scroll">
                                <table className="mlab-table do-table--fixed">
                                    <colgroup>
                                        <col style={{ width: '17%' }} />
                                        <col style={{ width: '34%' }} />
                                        <col style={{ width: '21%' }} />
                                        <col style={{ width: '13%' }} />
                                        <col style={{ width: '15%' }} />
                                    </colgroup>
                                    <thead>
                                        <tr>
                                            <th>Timestamp</th>
                                            <th>Error Title &amp; Message</th>
                                            <th>Location (URL)</th>
                                            <th>Status</th>
                                            <th style={{ textAlign: 'right' }}>Actions</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {loadingCrashes ? (
                                            <tr>
                                                <td colSpan={5}>
                                                    <div className="do-empty scm-loading-cell">
                                                        <Loader2 size={24} className="scm-spin" color="var(--do-ink)" />
                                                        <span>Syncing Diagnostic Logs…</span>
                                                    </div>
                                                </td>
                                            </tr>
                                        ) : filteredCrashes.length === 0 ? (
                                            <tr>
                                                <td colSpan={5}>
                                                    <div className="do-empty scm-empty-cell">
                                                        <CheckCircle2 size={32} color="var(--do-accent-deep)" style={{ opacity: 0.6 }} />
                                                        <strong>Zero Crashes Found</strong>
                                                    </div>
                                                </td>
                                            </tr>
                                        ) : (
                                            filteredCrashes.map(crash => {
                                                const ts = formatDateParts(crash.createdAt || crash.timestamp);
                                                const rowTone = crash.resolved ? 'do-t-ok' : 'do-t-crit';
                                                const shortMsg = (crash.errorMessage || 'No error message available.').slice(0, MAX_TABLE_TEXT_LEN);
                                                const shortUrl = crash.url
                                                    ? crash.url.replace(/^https?:\/\/[^/]+/, '').slice(0, MAX_TABLE_TEXT_LEN)
                                                    : 'N/A';

                                                return (
                                                    <tr
                                                        key={crash.id}
                                                        onClick={() => setSelectedCrash(crash)}
                                                        className={`do-reg-row scm-clickable-row ${rowTone} ${crash.resolved ? 'is-resolved' : ''}`}
                                                    >
                                                        <td>
                                                            <div className="do-cell-stack">
                                                                <span className="do-cell-stack__main">
                                                                    <Clock size={12} color="var(--do-muted)" />
                                                                    {ts.date}
                                                                </span>
                                                                {ts.time && <span className="do-cell-stack__sub">{ts.time}</span>}
                                                            </div>
                                                        </td>

                                                        <td>
                                                            <div className="scm-err-cell">
                                                                <strong className={crash.resolved ? 'is-resolved' : ''}>
                                                                    {crash.errorName || 'Runtime Error'}
                                                                </strong>
                                                                <span>{shortMsg}</span>
                                                            </div>
                                                        </td>

                                                        <td>
                                                            <span className="scm-url-pill" title={shortUrl}>
                                                                {shortUrl}
                                                            </span>
                                                        </td>

                                                        <td>
                                                            {crash.resolved ? (
                                                                <span className="do-status do-t-ok">
                                                                    <CheckCircle2 size={11} /> Resolved
                                                                </span>
                                                            ) : (
                                                                <span className="do-status do-t-crit">
                                                                    <i className="do-dot" /> Active Bug
                                                                </span>
                                                            )}
                                                        </td>

                                                        <td style={{ textAlign: 'right' }}>
                                                            <div className="do-act-row">
                                                                <button
                                                                    type="button"
                                                                    onClick={(e) => handleToggleResolve(crash, e)}
                                                                    className={`scm-icon-btn ${crash.resolved ? 'scm-icon-btn--neutral' : 'scm-icon-btn--ok'}`}
                                                                >
                                                                    {crash.resolved ? 'Reopen' : 'Resolve'}
                                                                </button>
                                                                <button
                                                                    type="button"
                                                                    onClick={(e) => handleDeleteCrash(crash.id, e)}
                                                                    className="scm-icon-btn scm-icon-btn--crit"
                                                                    title="Delete Log"
                                                                >
                                                                    <Trash2 size={12} />
                                                                </button>
                                                            </div>
                                                        </td>
                                                    </tr>
                                                );
                                            })
                                        )}
                                    </tbody>
                                </table>
                            </div>
                        </div>
                    </section>
                </>
            )}

            {/* ════ TAB 2: AI GATEWAY TELEMETRY ════ */}
            {activeTab === 'ai_telemetry' && (
                <>
                    <div className="do-sticky-dock scm-dock">
                        <div className="scm-dock__inner">
                            <div className="scm-search-box">
                                <Search size={15} />
                                <input
                                    type="text"
                                    placeholder="Search by model, feature, provider, session ID..."
                                    value={aiSearch}
                                    onChange={e => setAiSearch(e.target.value)}
                                />
                                {aiSearch && (
                                    <button
                                        type="button"
                                        className="scm-clear-inline"
                                        onClick={() => setAiSearch('')}
                                        aria-label="Clear search"
                                    >
                                        <X size={13} />
                                    </button>
                                )}
                            </div>

                            <div className="scm-dock__right">
                                <Filter size={14} color="var(--do-muted)" />
                                <select
                                    className="scm-select"
                                    value={aiFeatureFilter}
                                    onChange={(e) => setAiFeatureFilter(e.target.value)}
                                    aria-label="Filter AI feature"
                                >
                                    <option value="all">All Features ({aiLogs.length})</option>
                                    <option value="mock_interview_turn">Mock Interview Turn</option>
                                    <option value="mock_interview_evaluation">Mock Interview Evaluation</option>
                                </select>
                                <button
                                    type="button"
                                    onClick={loadAiTelemetry}
                                    disabled={loadingAi}
                                    className="scm-btn scm-btn--primary"
                                    title="Refresh telemetry"
                                >
                                    <RefreshCw size={13} className={loadingAi ? 'scm-spin' : ''} /> Refresh
                                </button>
                            </div>
                        </div>
                    </div>

                    <section className="do-section">
                        <div className="do-panel do-panel--sticky-table">
                            <div className="do-panel__head">
                                <h3>
                                    <Cpu size={16} />
                                    Inference Request Ledger
                                </h3>
                                <span className="do-chip">
                                    {filteredAiLogs.length} Record{filteredAiLogs.length !== 1 ? 's' : ''}
                                </span>
                            </div>

                            <div className="do-table-scroll">
                                <table className="mlab-table do-table--fixed">
                                    <colgroup>
                                        <col style={{ width: '18%' }} />
                                        <col style={{ width: '24%' }} />
                                        <col style={{ width: '30%' }} />
                                        <col style={{ width: '12%' }} />
                                        <col style={{ width: '16%' }} />
                                    </colgroup>
                                    <thead>
                                        <tr>
                                            <th>Timestamp</th>
                                            <th>Feature</th>
                                            <th>Provider &amp; Model</th>
                                            <th>Duration</th>
                                            <th>Fallback Status</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {loadingAi ? (
                                            <tr>
                                                <td colSpan={5}>
                                                    <div className="do-empty scm-loading-cell">
                                                        <Loader2 size={24} className="scm-spin" color="var(--do-ink)" />
                                                        <span>Loading Telemetry Logs…</span>
                                                    </div>
                                                </td>
                                            </tr>
                                        ) : filteredAiLogs.length === 0 ? (
                                            <tr>
                                                <td colSpan={5}>
                                                    <div className="do-empty scm-empty-cell">
                                                        <Activity size={32} color="var(--do-muted)" style={{ opacity: 0.6 }} />
                                                        <strong>No AI Logs Recorded</strong>
                                                    </div>
                                                </td>
                                            </tr>
                                        ) : (
                                            filteredAiLogs.map(log => {
                                                const ts = formatDateParts(log.createdAt);
                                                const rowTone = log.fallbackUsed ? 'do-t-warn' : 'do-t-ok';

                                                return (
                                                    <tr key={log.id} className={`do-reg-row ${rowTone}`}>
                                                        <td>
                                                            <div className="do-cell-stack">
                                                                <span className="do-cell-stack__main">
                                                                    <Clock size={12} color="var(--do-muted)" />
                                                                    {ts.date}
                                                                </span>
                                                                {ts.time && <span className="do-cell-stack__sub">{ts.time}</span>}
                                                            </div>
                                                        </td>

                                                        <td>
                                                            <span className="do-chip">
                                                                {log.feature || 'unknown'}
                                                            </span>
                                                        </td>

                                                        <td>
                                                            <div className="do-cell-stack">
                                                                <span className="do-cell-stack__main">{log.provider || 'Unknown'}</span>
                                                                <span className="do-cell-stack__sub scm-mono">{log.model || 'N/A'}</span>
                                                            </div>
                                                        </td>

                                                        <td>
                                                            <span className="do-cell-stack__main">
                                                                {(log.durationMs || 0).toLocaleString()} ms
                                                            </span>
                                                        </td>

                                                        <td>
                                                            {log.fallbackUsed ? (
                                                                <span className="do-status do-t-warn">
                                                                    <RefreshCw size={10} /> Fallback ({log.fallbackAttempts || 1} att)
                                                                </span>
                                                            ) : (
                                                                <span className="do-status do-t-ok">
                                                                    <CheckCircle2 size={10} /> Primary Model
                                                                </span>
                                                            )}
                                                        </td>
                                                    </tr>
                                                );
                                            })
                                        )}
                                    </tbody>
                                </table>
                            </div>
                        </div>
                    </section>
                </>
            )}

            {/* ── CRASH DIAGNOSTIC INSPECTOR MODAL (FROSTED DO-MODAL) ── */}
            {selectedCrash && createPortal(
                <div className="do-page do-modal-overlay" onClick={() => setSelectedCrash(null)}>
                    <div
                        className={`do-modal ${selectedCrash.resolved ? 'do-t-ok' : 'do-t-crit'} scm-modal--lg`}
                        onClick={(e) => e.stopPropagation()}
                    >
                        <div className="do-modal__head">
                            <span className={`do-card__icon ${selectedCrash.resolved ? 'do-t-ok' : 'do-t-crit'}`}>
                                <Terminal size={18} />
                            </span>
                            <div className="do-modal__titles">
                                <h2>Crash Diagnostic Inspector</h2>
                                <p>
                                    Captured {formatDateParts(selectedCrash.createdAt || selectedCrash.timestamp).date}{' '}
                                    {formatDateParts(selectedCrash.createdAt || selectedCrash.timestamp).time}
                                </p>
                            </div>
                            <button
                                className="do-modal__close"
                                type="button"
                                onClick={() => setSelectedCrash(null)}
                                aria-label="Close modal"
                            >
                                <X size={16} />
                            </button>
                        </div>

                        <div className="do-modal__body scm-modal-scroll">
                            <div className={`scm-exception-box ${selectedCrash.resolved ? 'is-resolved' : ''}`}>
                                <div className="scm-exception-box__top">
                                    <span>{selectedCrash.errorName || 'Exception'}</span>
                                    {selectedCrash.resolved ? (
                                        <span className="do-status do-t-ok"><CheckCircle2 size={11} /> Resolved</span>
                                    ) : (
                                        <span className="do-status do-t-crit"><i className="do-dot" /> Active Bug</span>
                                    )}
                                </div>
                                <strong>{(selectedCrash.errorMessage || 'No error message available').slice(0, 2000)}</strong>
                            </div>

                            <div className="scm-meta-grid">
                                <div className="do-modal__subject">
                                    <span>Timestamp</span>
                                    <strong>
                                        {formatDateParts(selectedCrash.createdAt || selectedCrash.timestamp).date}{' '}
                                        {formatDateParts(selectedCrash.createdAt || selectedCrash.timestamp).time}
                                    </strong>
                                </div>

                                <div className="do-modal__subject">
                                    <span>Page URL</span>
                                    {selectedCrash.url ? (
                                        <a href={selectedCrash.url} target="_blank" rel="noreferrer" className="scm-url-link">
                                            {selectedCrash.url} <ExternalLink size={12} />
                                        </a>
                                    ) : (
                                        <strong>N/A</strong>
                                    )}
                                </div>
                            </div>

                            {selectedCrash.userAgent && (
                                <div className="do-modal__field">
                                    <label>User Agent / Browser Environment</label>
                                    <div className="scm-ua-box">{selectedCrash.userAgent}</div>
                                </div>
                            )}

                            <div className="do-modal__field">
                                <div className="scm-trace-head">
                                    <label style={{ margin: 0 }}>JavaScript Stack Trace</label>
                                    <button
                                        type="button"
                                        onClick={handleCopyLog}
                                        className="scm-icon-btn scm-icon-btn--info"
                                    >
                                        {copied ? <Check size={12} /> : <Copy size={12} />}
                                        {copied ? 'Copied' : 'Copy Full Trace'}
                                    </button>
                                </div>
                                <pre className="scm-code-box">
                                    {selectedCrash.errorStack
                                        ? selectedCrash.errorStack.slice(0, MAX_TRACE_DISPLAY_LEN)
                                        : 'No JavaScript stack trace captured.'}
                                </pre>
                            </div>

                            {selectedCrash.componentStack && (
                                <div className="do-modal__field">
                                    <label>React Component Tree</label>
                                    <pre className="scm-code-box scm-code-box--muted">
                                        {selectedCrash.componentStack.slice(0, MAX_TRACE_DISPLAY_LEN)}
                                    </pre>
                                </div>
                            )}
                        </div>

                        <div className="do-modal__foot" style={{ justifyContent: 'space-between' }}>
                            <button
                                type="button"
                                className="scm-btn scm-btn--crit"
                                onClick={() => handleDeleteCrash(selectedCrash.id)}
                            >
                                <Trash2 size={13} /> Delete Log
                            </button>
                            <button
                                type="button"
                                className="scm-btn scm-btn--primary"
                                onClick={() => handleToggleResolve(selectedCrash)}
                            >
                                <CheckCircle2 size={13} />
                                {selectedCrash.resolved ? 'Reopen Bug' : 'Mark as Resolved'}
                            </button>
                        </div>
                    </div>
                </div>,
                document.body
            )}
        </div>
    );
};



// // src/pages/AdminDashboard/SystemCrashesManager/SystemCrashesManager.tsx

// import React, { useState, useEffect, useMemo } from 'react';
// import {
//     Bug, Search, Shield, Trash2, CheckCircle2,
//     Terminal, Clock, Loader2, AlertTriangle, X,
//     Filter, Cpu, Activity, RefreshCw, Copy, Check
// } from 'lucide-react';
// import { collection, query, orderBy, onSnapshot, doc, deleteDoc, updateDoc } from 'firebase/firestore';
// import { db } from '../../../lib/firebase';
// import { useToast } from '../../../components/common/Toast/Toast';
// import '../../../components/views/StaffView/StaffView.css';
// import '../../../components/admin/LearnerFormModal/LearnerFormModal.css';
// import { createPortal } from 'react-dom';

// interface CrashLog {
//     id: string;
//     errorName?: string;
//     errorMessage?: string;
//     errorStack?: string;
//     componentStack?: string;
//     url?: string;
//     userAgent?: string;
//     resolved?: boolean;
//     createdAt?: string;
//     timestamp?: any;
// }

// interface AiUsageLog {
//     id: string;
//     feature?: string;
//     provider?: 'OpenRouter' | 'HuggingFace';
//     model?: string;
//     success?: boolean;
//     fallbackUsed?: boolean;
//     fallbackAttempts?: number;
//     durationMs?: number;
//     userId?: string;
//     sessionId?: string;
//     createdAt?: any;
// }

// export const SystemCrashesManager: React.FC = () => {
//     const toast = useToast();
//     const [activeTab, setActiveTab] = useState<'crashes' | 'ai_telemetry'>('crashes');

//     // System Crashes State
//     const [crashes, setCrashes] = useState<CrashLog[]>([]);
//     const [loadingCrashes, setLoadingCrashes] = useState(true);
//     const [crashSearch, setCrashSearch] = useState('');
//     const [filterStatus, setFilterStatus] = useState<'all' | 'unresolved' | 'resolved'>('unresolved');
//     const [selectedCrash, setSelectedCrash] = useState<CrashLog | null>(null);
//     const [copied, setCopied] = useState(false);

//     // AI Telemetry State
//     const [aiLogs, setAiLogs] = useState<AiUsageLog[]>([]);
//     const [loadingAi, setLoadingAi] = useState(true);
//     const [aiSearch, setAiSearch] = useState('');
//     const [aiFeatureFilter, setAiFeatureFilter] = useState<string>('all');

//     // Real-time Listener: System Crashes
//     useEffect(() => {
//         setLoadingCrashes(true);
//         const q = query(collection(db, 'system_crashes'), orderBy('timestamp', 'desc'));

//         const unsubscribe = onSnapshot(q, (snapshot) => {
//             const list = snapshot.docs.map(d => ({ id: d.id, ...d.data() })) as CrashLog[];
//             setCrashes(list);
//             setLoadingCrashes(false);
//         }, (err) => {
//             console.error("Failed to fetch crashes:", err);
//             toast.error("Failed to sync crash logs from database.");
//             setLoadingCrashes(false);
//         });

//         return () => unsubscribe();
//     }, []);

//     // Real-time Listener: AI Telemetry
//     useEffect(() => {
//         setLoadingAi(true);
//         const q = query(collection(db, 'ai_usage'), orderBy('createdAt', 'desc'));

//         const unsubscribe = onSnapshot(q, (snapshot) => {
//             const list = snapshot.docs.map(d => ({ id: d.id, ...d.data() })) as AiUsageLog[];
//             setAiLogs(list);
//             setLoadingAi(false);
//         }, (err) => {
//             console.warn("AI telemetry query skipped:", err?.message || err);
//             setLoadingAi(false);
//         });

//         return () => unsubscribe();
//     }, []);

//     // Crash Filtering & Stats
//     const filteredCrashes = useMemo(() => {
//         return crashes.filter(c => {
//             const matchesStatus =
//                 filterStatus === 'all' ? true :
//                     filterStatus === 'resolved' ? c.resolved === true :
//                         !c.resolved;

//             if (!matchesStatus) return false;
//             if (!crashSearch.trim()) return true;
//             const term = crashSearch.toLowerCase();
//             return (
//                 c.errorName?.toLowerCase().includes(term) ||
//                 c.errorMessage?.toLowerCase().includes(term) ||
//                 c.url?.toLowerCase().includes(term)
//             );
//         });
//     }, [crashes, filterStatus, crashSearch]);

//     const crashStats = useMemo(() => {
//         const total = crashes.length;
//         const unresolved = crashes.filter(c => !c.resolved).length;
//         const resolved = total - unresolved;
//         return { total, unresolved, resolved };
//     }, [crashes]);

//     // AI Telemetry Filtering & Stats
//     const filteredAiLogs = useMemo(() => {
//         return aiLogs.filter(log => {
//             const matchesFeature = aiFeatureFilter === 'all' ? true : log.feature === aiFeatureFilter;
//             if (!matchesFeature) return false;

//             if (!aiSearch.trim()) return true;
//             const term = aiSearch.toLowerCase();
//             return (
//                 log.feature?.toLowerCase().includes(term) ||
//                 log.model?.toLowerCase().includes(term) ||
//                 log.provider?.toLowerCase().includes(term) ||
//                 log.sessionId?.toLowerCase().includes(term)
//             );
//         });
//     }, [aiLogs, aiFeatureFilter, aiSearch]);

//     const aiStats = useMemo(() => {
//         const total = aiLogs.length;
//         const openRouterCount = aiLogs.filter(l => l.provider === 'OpenRouter').length;
//         const hfCount = aiLogs.filter(l => l.provider === 'HuggingFace').length;
//         const fallbackCount = aiLogs.filter(l => l.fallbackUsed).length;
//         const fallbackRate = total > 0 ? Math.round((fallbackCount / total) * 100) : 0;
//         const avgDuration = total > 0 ? Math.round(aiLogs.reduce((acc, l) => acc + (l.durationMs || 0), 0) / total) : 0;

//         return { total, openRouterCount, hfCount, fallbackRate, avgDuration };
//     }, [aiLogs]);

//     // Crash Actions
//     const handleToggleResolve = async (crash: CrashLog, e?: React.MouseEvent) => {
//         if (e) e.stopPropagation();
//         try {
//             const crashRef = doc(db, 'system_crashes', crash.id);
//             await updateDoc(crashRef, {
//                 resolved: !crash.resolved,
//                 resolvedAt: new Date().toISOString()
//             });
//             toast.success(!crash.resolved ? "Crash marked as resolved." : "Crash reopened.");
//         } catch (err) {
//             toast.error("Failed to update status.");
//         }
//     };

//     const handleDeleteCrash = async (crashId: string, e?: React.MouseEvent) => {
//         if (e) e.stopPropagation();
//         try {
//             await deleteDoc(doc(db, 'system_crashes', crashId));
//             if (selectedCrash?.id === crashId) setSelectedCrash(null);
//             toast.success("Crash log deleted.");
//         } catch (err) {
//             toast.error("Failed to delete log.");
//         }
//     };

//     const handleCopyLog = () => {
//         if (!selectedCrash) return;
//         const payload = `Error: ${selectedCrash.errorName}\nMessage: ${selectedCrash.errorMessage}\nURL: ${selectedCrash.url}\nTime: ${selectedCrash.createdAt}\n\nStack:\n${selectedCrash.errorStack}\n\nComponent Stack:\n${selectedCrash.componentStack}`;
//         navigator.clipboard.writeText(payload);
//         setCopied(true);
//         setTimeout(() => setCopied(false), 2000);
//     };

//     const formatDate = (dateVal?: any) => {
//         if (!dateVal) return 'N/A';
//         const d = dateVal?.toDate ? dateVal.toDate() : new Date(dateVal);
//         return isNaN(d.getTime()) ? 'N/A' : d.toLocaleString('en-ZA', {
//             day: '2-digit', month: 'short', year: 'numeric',
//             hour: '2-digit', minute: '2-digit', second: '2-digit'
//         });
//     };

//     return (
//         <div className="mlab-staff animate-fade-in">
//             {/* Header */}
//             <div className="mlab-staff__header">
//                 <h2 className="mlab-staff__title" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
//                     <Shield size={24} color="var(--mlab-blue)" />
//                     System Observability & Telemetry Center
//                 </h2>
//                 <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.75rem', background: '#e0f2fe', color: '#0369a1', border: '1px solid #bae6fd', padding: '6px 12px', borderRadius: '20px', fontWeight: 'bold' }}>
//                     <Shield size={14} /> Super Admin Security Restricted
//                 </div>
//             </div>

//             {/* TAB NAVIGATION HEADER */}
//             <div style={{ display: 'flex', gap: '1.5rem', borderBottom: '1px solid #cbd5e1', marginBottom: '1.5rem' }}>
//                 <button
//                     type="button"
//                     onClick={() => setActiveTab('crashes')}
//                     style={{
//                         padding: '12px 4px', background: 'none', border: 'none',
//                         color: activeTab === 'crashes' ? '#dc2626' : '#64748b',
//                         fontWeight: activeTab === 'crashes' ? 800 : 600, fontSize: '0.9rem',
//                         cursor: 'pointer', borderBottom: activeTab === 'crashes' ? '3px solid #dc2626' : '3px solid transparent',
//                         display: 'flex', alignItems: 'center', gap: '8px'
//                     }}
//                 >
//                     <Bug size={18} /> Runtime Crashlytics
//                     {crashStats.unresolved > 0 && (
//                         <span style={{ background: '#dc2626', color: 'white', padding: '2px 8px', borderRadius: '10px', fontSize: '0.7rem' }}>
//                             {crashStats.unresolved}
//                         </span>
//                     )}
//                 </button>

//                 <button
//                     type="button"
//                     onClick={() => setActiveTab('ai_telemetry')}
//                     style={{
//                         padding: '12px 4px', background: 'none', border: 'none',
//                         color: activeTab === 'ai_telemetry' ? '#0284c7' : '#64748b',
//                         fontWeight: activeTab === 'ai_telemetry' ? 800 : 600, fontSize: '0.9rem',
//                         cursor: 'pointer', borderBottom: activeTab === 'ai_telemetry' ? '3px solid #0284c7' : '3px solid transparent',
//                         display: 'flex', alignItems: 'center', gap: '8px'
//                     }}
//                 >
//                     <Cpu size={18} /> AI Gateway Telemetry
//                     <span style={{ background: '#e0f2fe', color: '#0369a1', padding: '2px 8px', borderRadius: '10px', fontSize: '0.7rem' }}>
//                         {aiStats.total}
//                     </span>
//                 </button>
//             </div>

//             {/* ════ TAB 1: RUNTIME CRASHES ════ */}
//             {activeTab === 'crashes' && (
//                 <div className="animate-fade-in">
//                     <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '1rem', marginBottom: '1.5rem' }}>
//                         <div style={{ background: 'white', padding: '1rem', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
//                             <span style={{ fontSize: '0.75rem', textTransform: 'uppercase', color: '#64748b', fontWeight: 'bold' }}>Total Crashes Logged</span>
//                             <div style={{ fontSize: '1.75rem', fontWeight: 'bold', color: '#0f172a', marginTop: '4px' }}>{crashStats.total}</div>
//                         </div>
//                         <div style={{ background: '#fef2f2', padding: '1rem', borderRadius: '8px', border: '1px solid #fca5a5' }}>
//                             <span style={{ fontSize: '0.75rem', textTransform: 'uppercase', color: '#991b1b', fontWeight: 'bold' }}>Unresolved Anomalies</span>
//                             <div style={{ fontSize: '1.75rem', fontWeight: 'bold', color: '#dc2626', marginTop: '4px' }}>{crashStats.unresolved}</div>
//                         </div>
//                         <div style={{ background: '#f0fdf4', padding: '1rem', borderRadius: '8px', border: '1px solid #bbf7d0' }}>
//                             <span style={{ fontSize: '0.75rem', textTransform: 'uppercase', color: '#166534', fontWeight: 'bold' }}>Resolved Issues</span>
//                             <div style={{ fontSize: '1.75rem', fontWeight: 'bold', color: '#16a34a', marginTop: '4px' }}>{crashStats.resolved}</div>
//                         </div>
//                     </div>

//                     <div className="mlab-staff__toolbar">
//                         <div className="mlab-search" style={{ flex: 1 }}>
//                             <Search size={17} color="var(--mlab-grey)" />
//                             <input
//                                 type="text"
//                                 placeholder="Search crash logs by error message, title, or URL..."
//                                 value={crashSearch}
//                                 onChange={e => setCrashSearch(e.target.value)}
//                             />
//                         </div>
//                         <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
//                             <Filter size={15} color="var(--mlab-grey)" />
//                             <select
//                                 className="lp-input"
//                                 value={filterStatus}
//                                 onChange={(e) => setFilterStatus(e.target.value as any)}
//                                 style={{ margin: 0, height: '40px', padding: '0 12px', borderRadius: '6px', fontSize: '0.85rem' }}
//                             >
//                                 <option value="unresolved">Unresolved Only</option>
//                                 <option value="resolved">Resolved Only</option>
//                                 <option value="all">All Logs</option>
//                             </select>
//                         </div>
//                     </div>

//                     <div className="mlab-table-wrap">
//                         <table className="mlab-table">
//                             <thead>
//                                 <tr>
//                                     <th>Timestamp</th>
//                                     <th>Error Title</th>
//                                     <th>Location (URL)</th>
//                                     <th>Status</th>
//                                     <th>Actions</th>
//                                 </tr>
//                             </thead>
//                             <tbody>
//                                 {loadingCrashes ? (
//                                     <tr>
//                                         <td colSpan={5} className="mlab-table-empty">
//                                             <Loader2 size={24} className="lfm-spin" color="var(--mlab-blue)" />
//                                         </td>
//                                     </tr>
//                                 ) : filteredCrashes.map(crash => (
//                                     <tr key={crash.id} onClick={() => setSelectedCrash(crash)} style={{ cursor: 'pointer', background: crash.resolved ? '#f8fafc' : 'white' }}>
//                                         <td style={{ whiteSpace: 'nowrap', fontSize: '0.8rem', color: '#64748b' }}>
//                                             <Clock size={12} style={{ display: 'inline', marginRight: '4px' }} />
//                                             {formatDate(crash.createdAt)}
//                                         </td>
//                                         <td style={{ maxWidth: '280px' }}>
//                                             <span style={{ fontWeight: 'bold', color: crash.resolved ? '#64748b' : '#dc2626', display: 'block', fontSize: '0.85rem' }}>
//                                                 {crash.errorName || 'Runtime Error'}
//                                             </span>
//                                             <span style={{ fontSize: '0.78rem', color: '#475569', overflow: 'hidden', textOverflow: 'ellipsis', display: '-webkit-box', WebkitLineClamp: 1, WebkitBoxOrient: 'vertical' }}>
//                                                 {crash.errorMessage || 'No error message available.'}
//                                             </span>
//                                         </td>
//                                         <td style={{ maxWidth: '220px', fontSize: '0.8rem', color: '#0369a1' }}>
//                                             <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', display: '-webkit-box', WebkitLineClamp: 1, WebkitBoxOrient: 'vertical', fontFamily: 'monospace' }}>
//                                                 {crash.url ? crash.url.replace(/^https?:\/\/[^\/]+/, '') : 'N/A'}
//                                             </span>
//                                         </td>
//                                         <td>
//                                             {crash.resolved ? (
//                                                 <span style={{ fontSize: '0.7rem', fontWeight: 'bold', color: '#15803d', background: '#dcfce7', padding: '2px 8px', borderRadius: '4px', border: '1px solid #bbf7d0', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
//                                                     <CheckCircle2 size={11} /> Resolved
//                                                 </span>
//                                             ) : (
//                                                 <span style={{ fontSize: '0.7rem', fontWeight: 'bold', color: '#b91c1c', background: '#fef2f2', padding: '2px 8px', borderRadius: '4px', border: '1px solid #fca5a5', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
//                                                     <AlertTriangle size={11} /> Active Bug
//                                                 </span>
//                                             )}
//                                         </td>
//                                         <td>
//                                             <div style={{ display: 'flex', gap: '8px' }}>
//                                                 <button type="button" onClick={(e) => handleToggleResolve(crash, e)} style={{ background: 'none', border: 'none', color: crash.resolved ? '#64748b' : '#16a34a', cursor: 'pointer', fontWeight: 'bold', fontSize: '0.75rem', textTransform: 'uppercase' }}>
//                                                     {crash.resolved ? 'Reopen' : 'Resolve'}
//                                                 </button>
//                                                 <button type="button" onClick={(e) => handleDeleteCrash(crash.id, e)} style={{ background: 'none', border: 'none', color: '#ef4444', cursor: 'pointer' }} title="Delete Log">
//                                                     <Trash2 size={14} />
//                                                 </button>
//                                             </div>
//                                         </td>
//                                     </tr>
//                                 ))}
//                             </tbody>
//                         </table>
//                     </div>
//                 </div>
//             )}

//             {/* ════ TAB 2: AI GATEWAY TELEMETRY ════ */}
//             {activeTab === 'ai_telemetry' && (
//                 <div className="animate-fade-in">
//                     <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '1rem', marginBottom: '1.5rem' }}>
//                         <div style={{ background: 'white', padding: '1rem', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
//                             <span style={{ fontSize: '0.75rem', textTransform: 'uppercase', color: '#64748b', fontWeight: 'bold' }}>Total AI Calls</span>
//                             <div style={{ fontSize: '1.75rem', fontWeight: 'bold', color: '#0f172a', marginTop: '4px' }}>{aiStats.total}</div>
//                         </div>

//                         <div style={{ background: '#f0f9ff', padding: '1rem', borderRadius: '8px', border: '1px solid #bae6fd' }}>
//                             <span style={{ fontSize: '0.75rem', textTransform: 'uppercase', color: '#0369a1', fontWeight: 'bold' }}>OpenRouter / Gemini</span>
//                             <div style={{ fontSize: '1.75rem', fontWeight: 'bold', color: '#0284c7', marginTop: '4px' }}>{aiStats.openRouterCount}</div>
//                         </div>

//                         <div style={{ background: '#fffbeb', padding: '1rem', borderRadius: '8px', border: '1px solid #fde68a' }}>
//                             <span style={{ fontSize: '0.75rem', textTransform: 'uppercase', color: '#b45309', fontWeight: 'bold' }}>Fallback Rate</span>
//                             <div style={{ fontSize: '1.75rem', fontWeight: 'bold', color: '#d97706', marginTop: '4px' }}>{aiStats.fallbackRate}%</div>
//                         </div>

//                         <div style={{ background: '#f8fafc', padding: '1rem', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
//                             <span style={{ fontSize: '0.75rem', textTransform: 'uppercase', color: '#475569', fontWeight: 'bold' }}>Avg Latency</span>
//                             <div style={{ fontSize: '1.75rem', fontWeight: 'bold', color: '#334155', marginTop: '4px' }}>{aiStats.avgDuration}ms</div>
//                         </div>
//                     </div>

//                     <div className="mlab-staff__toolbar">
//                         <div className="mlab-search" style={{ flex: 1 }}>
//                             <Search size={17} color="var(--mlab-grey)" />
//                             <input
//                                 type="text"
//                                 placeholder="Search by model, feature, provider, session ID..."
//                                 value={aiSearch}
//                                 onChange={e => setAiSearch(e.target.value)}
//                             />
//                         </div>

//                         <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
//                             <Filter size={15} color="var(--mlab-grey)" />
//                             <select
//                                 className="lp-input"
//                                 value={aiFeatureFilter}
//                                 onChange={(e) => setAiFeatureFilter(e.target.value)}
//                                 style={{ margin: 0, height: '40px', padding: '0 12px', borderRadius: '6px', fontSize: '0.85rem' }}
//                             >
//                                 <option value="all">All Features</option>
//                                 <option value="mock_interview_turn">Mock Interview Turn</option>
//                                 <option value="mock_interview_evaluation">Mock Interview Evaluation</option>
//                             </select>
//                         </div>
//                     </div>

//                     <div className="mlab-table-wrap">
//                         <table className="mlab-table">
//                             <thead>
//                                 <tr>
//                                     <th>Timestamp</th>
//                                     <th>Feature</th>
//                                     <th>Provider & Model</th>
//                                     <th>Duration</th>
//                                     <th>Fallback Status</th>
//                                 </tr>
//                             </thead>
//                             <tbody>
//                                 {loadingAi ? (
//                                     <tr>
//                                         <td colSpan={5} className="mlab-table-empty">
//                                             <Loader2 size={24} className="lfm-spin" color="var(--mlab-blue)" />
//                                         </td>
//                                     </tr>
//                                 ) : filteredAiLogs.map(log => (
//                                     <tr key={log.id}>
//                                         <td style={{ whiteSpace: 'nowrap', fontSize: '0.8rem', color: '#64748b' }}>
//                                             <Clock size={12} style={{ display: 'inline', marginRight: '4px' }} />
//                                             {formatDate(log.createdAt)}
//                                         </td>
//                                         <td>
//                                             <span style={{ fontWeight: 700, color: 'var(--mlab-midnight)', fontSize: '0.82rem', background: '#f1f5f9', padding: '2px 8px', borderRadius: '4px' }}>
//                                                 {log.feature || 'unknown'}
//                                             </span>
//                                         </td>
//                                         <td>
//                                             <div style={{ display: 'flex', flexDirection: 'column' }}>
//                                                 <strong style={{ fontSize: '0.85rem', color: '#0284c7' }}>{log.provider}</strong>
//                                                 <span style={{ fontSize: '0.75rem', color: '#64748b', fontFamily: 'monospace' }}>{log.model}</span>
//                                             </div>
//                                         </td>
//                                         <td style={{ fontWeight: 700, fontSize: '0.85rem', color: '#334155' }}>
//                                             {log.durationMs || 0} ms
//                                         </td>
//                                         <td>
//                                             {log.fallbackUsed ? (
//                                                 <span style={{ fontSize: '0.7rem', fontWeight: 800, color: '#b45309', background: '#fffbeb', border: '1px solid #fde68a', padding: '2px 8px', borderRadius: '4px', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
//                                                     <RefreshCw size={10} /> Fallback ({log.fallbackAttempts} att)
//                                                 </span>
//                                             ) : (
//                                                 <span style={{ fontSize: '0.7rem', fontWeight: 800, color: '#15803d', background: '#f0fdf4', border: '1px solid #bbf7d0', padding: '2px 8px', borderRadius: '4px', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
//                                                     <CheckCircle2 size={10} /> Primary Model
//                                                 </span>
//                                             )}
//                                         </td>
//                                     </tr>
//                                 ))}

//                                 {!loadingAi && filteredAiLogs.length === 0 && (
//                                     <tr>
//                                         <td colSpan={5} className="mlab-table-empty">
//                                             <Activity size={36} color="var(--mlab-grey)" style={{ opacity: 0.5 }} />
//                                             <span className="mlab-table-empty__title">No AI Logs Recorded</span>
//                                         </td>
//                                     </tr>
//                                 )}
//                             </tbody>
//                         </table>
//                     </div>
//                 </div>
//             )}

//             {/* Crash Inspector Modal */}
//             {selectedCrash && createPortal(
//                 <div className="lfm-overlay" onClick={() => setSelectedCrash(null)} style={{ zIndex: 99999 }}>
//                     <div className="lfm-modal animate-fade-in" onClick={(e) => e.stopPropagation()} style={{ maxWidth: '800px' }}>
//                         <div className="lfm-header">
//                             <h2 className="lfm-header__title" style={{ color: '#dc2626' }}>
//                                 <Terminal size={16} /> Crash Diagnostic Inspector
//                             </h2>
//                             <button className="lfm-close-btn" type="button" onClick={() => setSelectedCrash(null)}>
//                                 <X size={20} />
//                             </button>
//                         </div>

//                         <div className="lfm-body" style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
//                             <div style={{ background: '#fef2f2', border: '1px solid #fca5a5', padding: '1rem', borderRadius: '6px' }}>
//                                 <div style={{ fontSize: '0.75rem', textTransform: 'uppercase', color: '#991b1b', fontWeight: 'bold' }}>
//                                     {selectedCrash.errorName || 'Exception'}
//                                 </div>
//                                 <div style={{ fontSize: '1rem', color: '#7f1d1d', fontWeight: 'bold', marginTop: '4px', wordBreak: 'break-word' }}>
//                                     {selectedCrash.errorMessage || 'No error message available'}
//                                 </div>
//                             </div>

//                             <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem', fontSize: '0.85rem' }}>
//                                 <div>
//                                     <span style={{ color: '#64748b', display: 'block', fontWeight: 'bold' }}>Timestamp:</span>
//                                     <span>{formatDate(selectedCrash.createdAt)}</span>
//                                 </div>
//                                 <div>
//                                     <span style={{ color: '#64748b', display: 'block', fontWeight: 'bold' }}>Page URL:</span>
//                                     <a href={selectedCrash.url} target="_blank" rel="noreferrer" style={{ color: '#0284c7', wordBreak: 'break-all' }}>
//                                         {selectedCrash.url || 'N/A'}
//                                     </a>
//                                 </div>
//                             </div>

//                             <div>
//                                 <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
//                                     <span style={{ fontSize: '0.8rem', fontWeight: 'bold', color: '#0f172a' }}>JavaScript Stack Trace</span>
//                                     <button
//                                         type="button"
//                                         onClick={handleCopyLog}
//                                         style={{ background: '#e2e8f0', border: 'none', padding: '4px 8px', borderRadius: '4px', fontSize: '0.75rem', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '4px' }}
//                                     >
//                                         {copied ? <Check size={12} color="#16a34a" /> : <Copy size={12} />}
//                                         {copied ? 'Copied' : 'Copy Full Trace'}
//                                     </button>
//                                 </div>
//                                 <div style={{ background: '#1e293b', color: '#f8fafc', padding: '1rem', borderRadius: '6px', fontSize: '0.75rem', fontFamily: 'monospace', overflowX: 'auto', maxHeight: '220px', whiteSpace: 'pre-wrap' }}>
//                                     {selectedCrash.errorStack || 'No stack trace captured.'}
//                                 </div>
//                             </div>
//                         </div>

//                         <div className="lfm-footer">
//                             <button type="button" className="lfm-btn lfm-btn--ghost" style={{ color: '#ef4444' }} onClick={() => handleDeleteCrash(selectedCrash.id)}>
//                                 Delete Log
//                             </button>
//                             <button type="button" className="lfm-btn lfm-btn--primary" onClick={() => handleToggleResolve(selectedCrash)}>
//                                 {selectedCrash.resolved ? 'Reopen Bug' : 'Mark as Resolved'}
//                             </button>
//                         </div>
//                     </div>
//                 </div>,
//                 document.body
//             )}
//         </div>
//     );
// };


// // // src/pages/AdminDashboard/SystemCrashesManager/SystemCrashesManager.tsx

// // import React, { useState, useEffect, useMemo } from 'react';
// // import {
// //     Bug, Search, Shield, Trash2, CheckCircle2,
// //     Terminal, Clock, Loader2,
// //     AlertTriangle, X, Copy, Check, Filter
// // } from 'lucide-react';
// // import { collection, query, orderBy, onSnapshot, doc, deleteDoc, updateDoc } from 'firebase/firestore';
// // import { db } from '../../../lib/firebase';
// // import { useToast } from '../../../components/common/Toast/Toast';
// // import '../../../components/views/StaffView/StaffView.css';
// // import '../../../components/admin/LearnerFormModal/LearnerFormModal.css';
// // import { createPortal } from 'react-dom';

// // interface CrashLog {
// //     id: string;
// //     errorName?: string;
// //     errorMessage?: string;
// //     errorStack?: string;
// //     componentStack?: string;
// //     url?: string;
// //     userAgent?: string;
// //     resolved?: boolean;
// //     createdAt?: string;
// //     timestamp?: any;
// // }

// // export const SystemCrashesManager: React.FC = () => {
// //     const toast = useToast();
// //     const [crashes, setCrashes] = useState<CrashLog[]>([]);
// //     const [loading, setLoading] = useState(true);
// //     const [searchTerm, setSearchTerm] = useState('');
// //     const [filterStatus, setFilterStatus] = useState<'all' | 'unresolved' | 'resolved'>('unresolved');
// //     const [selectedCrash, setSelectedCrash] = useState<CrashLog | null>(null);
// //     const [copied, setCopied] = useState(false);

// //     // Real-time Listener for Crashes
// //     useEffect(() => {
// //         setLoading(true);
// //         const q = query(collection(db, 'system_crashes'), orderBy('timestamp', 'desc'));

// //         const unsubscribe = onSnapshot(q, (snapshot) => {
// //             const list = snapshot.docs.map(d => ({
// //                 id: d.id,
// //                 ...d.data()
// //             })) as CrashLog[];
// //             setCrashes(list);
// //             setLoading(false);
// //         }, (err) => {
// //             console.error("Failed to fetch crashes:", err);
// //             toast.error("Failed to sync crash logs from database.");
// //             setLoading(false);
// //         });

// //         return () => unsubscribe();
// //     }, []);

// //     // Filter & Search Logic
// //     const filteredCrashes = useMemo(() => {
// //         return crashes.filter(c => {
// //             const matchesStatus =
// //                 filterStatus === 'all' ? true :
// //                     filterStatus === 'resolved' ? c.resolved === true :
// //                         !c.resolved;

// //             if (!matchesStatus) return false;

// //             if (!searchTerm.trim()) return true;
// //             const term = searchTerm.toLowerCase();
// //             return (
// //                 c.errorName?.toLowerCase().includes(term) ||
// //                 c.errorMessage?.toLowerCase().includes(term) ||
// //                 c.url?.toLowerCase().includes(term)
// //             );
// //         });
// //     }, [crashes, filterStatus, searchTerm]);

// //     // Stats Counter
// //     const stats = useMemo(() => {
// //         const total = crashes.length;
// //         const unresolved = crashes.filter(c => !c.resolved).length;
// //         const resolved = total - unresolved;
// //         return { total, unresolved, resolved };
// //     }, [crashes]);

// //     // Toggle Resolved Status
// //     const handleToggleResolve = async (crash: CrashLog, e?: React.MouseEvent) => {
// //         if (e) e.stopPropagation();
// //         try {
// //             const crashRef = doc(db, 'system_crashes', crash.id);
// //             await updateDoc(crashRef, {
// //                 resolved: !crash.resolved,
// //                 resolvedAt: new Date().toISOString()
// //             });
// //             toast.success(!crash.resolved ? "Crash marked as resolved." : "Crash reopened.");
// //         } catch (err) {
// //             toast.error("Failed to update status.");
// //         }
// //     };

// //     // Delete Single Crash
// //     const handleDeleteCrash = async (crashId: string, e?: React.MouseEvent) => {
// //         if (e) e.stopPropagation();
// //         try {
// //             await deleteDoc(doc(db, 'system_crashes', crashId));
// //             if (selectedCrash?.id === crashId) setSelectedCrash(null);
// //             toast.success("Crash log deleted.");
// //         } catch (err) {
// //             toast.error("Failed to delete log.");
// //         }
// //     };

// //     // Copy Full Stack Details
// //     const handleCopyLog = () => {
// //         if (!selectedCrash) return;
// //         const payload = `Error: ${selectedCrash.errorName}\nMessage: ${selectedCrash.errorMessage}\nURL: ${selectedCrash.url}\nTime: ${selectedCrash.createdAt}\n\nStack:\n${selectedCrash.errorStack}\n\nComponent Stack:\n${selectedCrash.componentStack}`;
// //         navigator.clipboard.writeText(payload);
// //         setCopied(true);
// //         setTimeout(() => setCopied(false), 2000);
// //     };

// //     const formatDate = (dateStr?: string) => {
// //         if (!dateStr) return 'N/A';
// //         const d = new Date(dateStr);
// //         return isNaN(d.getTime()) ? dateStr : d.toLocaleString('en-ZA', {
// //             day: '2-digit', month: 'short', year: 'numeric',
// //             hour: '2-digit', minute: '2-digit', second: '2-digit'
// //         });
// //     };

// //     return (
// //         <div className="mlab-staff animate-fade-in">
// //             {/* Header */}
// //             <div className="mlab-staff__header">
// //                 <h2 className="mlab-staff__title" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
// //                     <Bug size={24} color="var(--mlab-red)" />
// //                     System Crashlytics & Bug Tracker
// //                 </h2>
// //                 <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.75rem', background: '#fef2f2', color: '#b91c1c', border: '1px solid #fca5a5', padding: '6px 12px', borderRadius: '20px', fontWeight: 'bold' }}>
// //                     <Shield size={14} /> Super Admin Security Restricted
// //                 </div>
// //             </div>

// //             {/* Metric KPI Cards */}
// //             <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '1rem', marginBottom: '1.5rem' }}>
// //                 <div style={{ background: 'white', padding: '1rem', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
// //                     <span style={{ fontSize: '0.75rem', textTransform: 'uppercase', color: '#64748b', fontWeight: 'bold' }}>Total Crashes Logged</span>
// //                     <div style={{ fontSize: '1.75rem', fontWeight: 'bold', color: '#0f172a', marginTop: '4px' }}>{stats.total}</div>
// //                 </div>
// //                 <div style={{ background: '#fef2f2', padding: '1rem', borderRadius: '8px', border: '1px solid #fca5a5' }}>
// //                     <span style={{ fontSize: '0.75rem', textTransform: 'uppercase', color: '#991b1b', fontWeight: 'bold' }}>Unresolved Anomalies</span>
// //                     <div style={{ fontSize: '1.75rem', fontWeight: 'bold', color: '#dc2626', marginTop: '4px' }}>{stats.unresolved}</div>
// //                 </div>
// //                 <div style={{ background: '#f0fdf4', padding: '1rem', borderRadius: '8px', border: '1px solid #bbf7d0' }}>
// //                     <span style={{ fontSize: '0.75rem', textTransform: 'uppercase', color: '#166534', fontWeight: 'bold' }}>Resolved Issues</span>
// //                     <div style={{ fontSize: '1.75rem', fontWeight: 'bold', color: '#16a34a', marginTop: '4px' }}>{stats.resolved}</div>
// //                 </div>
// //             </div>

// //             {/* Filter Toolbar */}
// //             <div className="mlab-staff__toolbar">
// //                 <div className="mlab-search" style={{ flex: 1 }}>
// //                     <Search size={17} color="var(--mlab-grey)" />
// //                     <input
// //                         type="text"
// //                         placeholder="Search crash logs by error message, title, or URL..."
// //                         value={searchTerm}
// //                         onChange={e => setSearchTerm(e.target.value)}
// //                     />
// //                 </div>
// //                 <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
// //                     <Filter size={15} color="var(--mlab-grey)" />
// //                     <select
// //                         className="lp-input"
// //                         value={filterStatus}
// //                         onChange={(e) => setFilterStatus(e.target.value as any)}
// //                         style={{ margin: 0, height: '40px', padding: '0 12px', borderRadius: '6px', fontSize: '0.85rem' }}
// //                     >
// //                         <option value="unresolved">Unresolved Only</option>
// //                         <option value="resolved">Resolved Only</option>
// //                         <option value="all">All Logs</option>
// //                     </select>
// //                 </div>
// //             </div>

// //             <p className="mlab-staff__count">
// //                 Showing <strong>{filteredCrashes.length}</strong> incident logs
// //             </p>

// //             {/* Crash Logs Table */}
// //             <div className="mlab-table-wrap">
// //                 <table className="mlab-table">
// //                     <thead>
// //                         <tr>
// //                             <th>Timestamp</th>
// //                             <th>Error Title</th>
// //                             <th>Incident Location (URL)</th>
// //                             <th>Status</th>
// //                             <th>Actions</th>
// //                         </tr>
// //                     </thead>
// //                     <tbody>
// //                         {loading ? (
// //                             <tr>
// //                                 <td colSpan={5} className="mlab-table-empty">
// //                                     <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '1rem', padding: '2rem' }}>
// //                                         <Loader2 size={24} className="lfm-spin" color="var(--mlab-blue)" />
// //                                         <span style={{ fontSize: '0.8rem', color: '#64748b' }}>Syncing Diagnostic Logs...</span>
// //                                     </div>
// //                                 </td>
// //                             </tr>
// //                         ) : filteredCrashes.map(crash => (
// //                             <tr key={crash.id} onClick={() => setSelectedCrash(crash)} style={{ cursor: 'pointer', background: crash.resolved ? '#f8fafc' : 'white' }}>
// //                                 <td style={{ whiteSpace: 'nowrap', fontSize: '0.8rem', color: '#64748b' }}>
// //                                     <Clock size={12} style={{ display: 'inline', marginRight: '4px' }} />
// //                                     {formatDate(crash.createdAt)}
// //                                 </td>
// //                                 <td style={{ maxWidth: '280px' }}>
// //                                     <span style={{ fontWeight: 'bold', color: crash.resolved ? '#64748b' : '#dc2626', display: 'block', fontSize: '0.85rem' }}>
// //                                         {crash.errorName || 'Runtime Error'}
// //                                     </span>
// //                                     <span style={{ fontSize: '0.78rem', color: '#475569', overflow: 'hidden', textOverflow: 'ellipsis', display: '-webkit-box', WebkitLineClamp: 1, WebkitBoxOrient: 'vertical' }}>
// //                                         {crash.errorMessage || 'No error message available.'}
// //                                     </span>
// //                                 </td>
// //                                 <td style={{ maxWidth: '220px', fontSize: '0.8rem', color: '#0369a1' }}>
// //                                     <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', display: '-webkit-box', WebkitLineClamp: 1, WebkitBoxOrient: 'vertical', fontFamily: 'monospace' }}>
// //                                         {crash.url ? crash.url.replace(/^https?:\/\/[^\/]+/, '') : 'N/A'}
// //                                     </span>
// //                                 </td>
// //                                 <td>
// //                                     {crash.resolved ? (
// //                                         <span style={{ fontSize: '0.7rem', fontWeight: 'bold', color: '#15803d', background: '#dcfce7', padding: '2px 8px', borderRadius: '4px', border: '1px solid #bbf7d0', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
// //                                             <CheckCircle2 size={11} /> Resolved
// //                                         </span>
// //                                     ) : (
// //                                         <span style={{ fontSize: '0.7rem', fontWeight: 'bold', color: '#b91c1c', background: '#fef2f2', padding: '2px 8px', borderRadius: '4px', border: '1px solid #fca5a5', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
// //                                             <AlertTriangle size={11} /> Active Bug
// //                                         </span>
// //                                     )}
// //                                 </td>
// //                                 <td>
// //                                     <div style={{ display: 'flex', gap: '8px' }}>
// //                                         <button
// //                                             type="button"
// //                                             onClick={(e) => handleToggleResolve(crash, e)}
// //                                             style={{ background: 'none', border: 'none', color: crash.resolved ? '#64748b' : '#16a34a', cursor: 'pointer', fontWeight: 'bold', fontSize: '0.75rem', textTransform: 'uppercase' }}
// //                                         >
// //                                             {crash.resolved ? 'Reopen' : 'Resolve'}
// //                                         </button>
// //                                         <button
// //                                             type="button"
// //                                             onClick={(e) => handleDeleteCrash(crash.id, e)}
// //                                             style={{ background: 'none', border: 'none', color: '#ef4444', cursor: 'pointer' }}
// //                                             title="Delete Log"
// //                                         >
// //                                             <Trash2 size={14} />
// //                                         </button>
// //                                     </div>
// //                                 </td>
// //                             </tr>
// //                         ))}

// //                         {!loading && filteredCrashes.length === 0 && (
// //                             <tr>
// //                                 <td colSpan={5} className="mlab-table-empty">
// //                                     <CheckCircle2 size={36} color="var(--mlab-green)" style={{ opacity: 0.5 }} />
// //                                     <span className="mlab-table-empty__title">Zero Crashes Found</span>
// //                                 </td>
// //                             </tr>
// //                         )}
// //                     </tbody>
// //                 </table>
// //             </div>

// //             {/* Crash Detail Modal */}
// //             {selectedCrash && createPortal(
// //                 <div className="lfm-overlay" onClick={() => setSelectedCrash(null)} style={{ zIndex: 99999 }}>
// //                     <div className="lfm-modal animate-fade-in" onClick={(e) => e.stopPropagation()} style={{ maxWidth: '800px' }}>
// //                         <div className="lfm-header">
// //                             <h2 className="lfm-header__title" style={{ color: '#dc2626' }}>
// //                                 <Terminal size={16} /> Crash Diagnostic Inspector
// //                             </h2>
// //                             <button className="lfm-close-btn" type="button" onClick={() => setSelectedCrash(null)}>
// //                                 <X size={20} />
// //                             </button>
// //                         </div>

// //                         <div className="lfm-body" style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
// //                             <div style={{ background: '#fef2f2', border: '1px solid #fca5a5', padding: '1rem', borderRadius: '6px' }}>
// //                                 <div style={{ fontSize: '0.75rem', textTransform: 'uppercase', color: '#991b1b', fontWeight: 'bold' }}>
// //                                     {selectedCrash.errorName || 'Exception'}
// //                                 </div>
// //                                 <div style={{ fontSize: '1rem', color: '#7f1d1d', fontWeight: 'bold', marginTop: '4px', wordBreak: 'break-word' }}>
// //                                     {selectedCrash.errorMessage || 'No error message available'}
// //                                 </div>
// //                             </div>

// //                             <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem', fontSize: '0.85rem' }}>
// //                                 <div>
// //                                     <span style={{ color: '#64748b', display: 'block', fontWeight: 'bold' }}>Timestamp:</span>
// //                                     <span>{formatDate(selectedCrash.createdAt)}</span>
// //                                 </div>
// //                                 <div>
// //                                     <span style={{ color: '#64748b', display: 'block', fontWeight: 'bold' }}>Page URL:</span>
// //                                     <a href={selectedCrash.url} target="_blank" rel="noreferrer" style={{ color: '#0284c7', wordBreak: 'break-all' }}>
// //                                         {selectedCrash.url || 'N/A'}
// //                                     </a>
// //                                 </div>
// //                             </div>

// //                             <div>
// //                                 <span style={{ color: '#64748b', display: 'block', fontWeight: 'bold', fontSize: '0.85rem', marginBottom: '4px' }}>User Agent / Browser:</span>
// //                                 <div style={{ background: '#f1f5f9', padding: '6px 10px', borderRadius: '4px', fontSize: '0.75rem', fontFamily: 'monospace', color: '#334155' }}>
// //                                     {selectedCrash.userAgent || 'Unknown'}
// //                                 </div>
// //                             </div>

// //                             {/* Stack Trace Code Box */}
// //                             <div>
// //                                 <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
// //                                     <span style={{ fontSize: '0.8rem', fontWeight: 'bold', color: '#0f172a' }}>JavaScript Stack Trace</span>
// //                                     <button
// //                                         type="button"
// //                                         onClick={handleCopyLog}
// //                                         style={{ background: '#e2e8f0', border: 'none', padding: '4px 8px', borderRadius: '4px', fontSize: '0.75rem', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '4px' }}
// //                                     >
// //                                         {copied ? <Check size={12} color="#16a34a" /> : <Copy size={12} />}
// //                                         {copied ? 'Copied' : 'Copy Full Trace'}
// //                                     </button>
// //                                 </div>
// //                                 <div style={{ background: '#1e293b', color: '#f8fafc', padding: '1rem', borderRadius: '6px', fontSize: '0.75rem', fontFamily: 'monospace', overflowX: 'auto', maxHeight: '220px', whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>
// //                                     {selectedCrash.errorStack || 'No JavaScript stack trace captured.'}
// //                                 </div>
// //                             </div>

// //                             {/* React Component Stack */}
// //                             {selectedCrash.componentStack && (
// //                                 <div>
// //                                     <span style={{ fontSize: '0.8rem', fontWeight: 'bold', color: '#0f172a', display: 'block', marginBottom: '4px' }}>React Component Tree</span>
// //                                     <div style={{ background: '#0f172a', color: '#94a3b8', padding: '1rem', borderRadius: '6px', fontSize: '0.75rem', fontFamily: 'monospace', overflowX: 'auto', maxHeight: '160px', whiteSpace: 'pre-wrap' }}>
// //                                         {selectedCrash.componentStack}
// //                                     </div>
// //                                 </div>
// //                             )}
// //                         </div>

// //                         <div className="lfm-footer">
// //                             <button
// //                                 type="button"
// //                                 className="lfm-btn lfm-btn--ghost"
// //                                 style={{ color: '#ef4444' }}
// //                                 onClick={() => handleDeleteCrash(selectedCrash.id)}
// //                             >
// //                                 Delete Log
// //                             </button>
// //                             <button
// //                                 type="button"
// //                                 className="lfm-btn lfm-btn--primary"
// //                                 onClick={() => handleToggleResolve(selectedCrash)}
// //                             >
// //                                 {selectedCrash.resolved ? 'Reopen Bug' : 'Mark as Resolved'}
// //                             </button>
// //                         </div>
// //                     </div>
// //                 </div>,
// //                 document.body
// //             )}
// //         </div>
// //     );
// // };
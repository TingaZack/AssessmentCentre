// src/components/views/LearnerDirectoryView/LearnerDirectoryView.tsx

import React, { useState, useMemo, useEffect } from 'react';
import {
    Search, Mail, Phone, Eye, UserCheck, Users, ShieldAlert,
    GraduationCap, X, Filter, ChevronLeft, ChevronRight, Clock,
    CheckCircle2, Layers
} from 'lucide-react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import type { DashboardLearner } from '../../../types';
import '../DashboardOverview/DashboardOverview.css';
import '../LearnersView/LearnersView.css';
import './LearnerDirectoryView.css';

interface LearnerDirectoryViewProps {
    learners: DashboardLearner[];
}

const PAGE_SIZE_OPTIONS = [10, 25, 50, 100] as const;
const DEFAULT_PAGE_SIZE = 25;

// Helper to convert Firestore Timestamps, ISO strings, or numbers safely to milliseconds
const getTimestampMs = (val: any): number => {
    if (!val) return 0;
    if (typeof val?.toDate === 'function') return val.toDate().getTime();
    if (val?.seconds) return val.seconds * 1000;
    const t = new Date(val).getTime();
    return isNaN(t) ? 0 : t;
};

// Formats timestamp into a clean, human-readable South African date & time
const formatLastLogin = (lastLoginAt: any): string => {
    const ms = getTimestampMs(lastLoginAt);
    if (!ms) return 'Never';

    const date = new Date(ms);
    return date.toLocaleString('en-ZA', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
    });
};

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

const DirectoryStatCard: React.FC<{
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

export const LearnerDirectoryView: React.FC<LearnerDirectoryViewProps> = ({ learners }) => {
    const navigate = useNavigate();
    const [searchParams, setSearchParams] = useSearchParams();

    // ─── URL-BOUND VIEW & FILTER PARAMETERS ───
    const urlSearchTerm = searchParams.get('q') || '';
    const filterStatus = searchParams.get('status') || 'all';

    const rawLimit = parseInt(searchParams.get('limit') || String(DEFAULT_PAGE_SIZE), 10);
    const itemsPerPage = PAGE_SIZE_OPTIONS.includes(rawLimit as any) ? rawLimit : DEFAULT_PAGE_SIZE;

    const rawPage = parseInt(searchParams.get('page') || '1', 10);
    const currentPage = Number.isFinite(rawPage) && rawPage >= 1 ? rawPage : 1;

    const [localSearch, setLocalSearch] = useState(urlSearchTerm);

    useEffect(() => {
        if (localSearch !== urlSearchTerm) {
            setLocalSearch(urlSearchTerm);
        }
    }, [urlSearchTerm]);

    useEffect(() => {
        const timer = setTimeout(() => {
            if (localSearch !== searchParams.get('q') && !(localSearch === '' && !searchParams.get('q'))) {
                updateUrlParam('q', localSearch);
            }
        }, 300);
        return () => clearTimeout(timer);
    }, [localSearch]);

    const updateUrlParam = (key: string, value: string | number | null) => {
        const nextParams = new URLSearchParams(searchParams);

        if (!value || value === 'all' || (key === 'limit' && Number(value) === DEFAULT_PAGE_SIZE)) {
            nextParams.delete(key);
        } else {
            nextParams.set(key, String(value));
        }

        if (key !== 'page') {
            nextParams.delete('page');
        }

        setSearchParams(nextParams, { replace: true });
    };

    const handleClearFilters = () => {
        const nextParams = new URLSearchParams(searchParams);
        ['q', 'status', 'page'].forEach(k => nextParams.delete(k));
        setLocalSearch('');
        setSearchParams(nextParams, { replace: true });
    };

    const hasActiveFilters = urlSearchTerm !== '' || filterStatus !== 'all';

    // ─── SMART GROUPING: EXTRACT UNIQUE HUMANS & RECENT LOGIN ───────────────────────────────
    const uniqueProfiles = useMemo(() => {
        const profileMap = new Map<string, any>();

        learners.forEach(l => {
            if (!l.fullName || l.fullName.trim() === '' || !l.idNumber || l.idNumber.trim() === '') {
                return;
            }

            const humanId = l.learnerId || l.id;
            const learnerLogin = (l as any).lastLoginAt || null;

            if (!profileMap.has(humanId)) {
                profileMap.set(humanId, {
                    learnerId: humanId,
                    fullName: l.fullName,
                    idNumber: l.idNumber,
                    email: l.email,
                    phone: l.phone || l.mobile,
                    authStatus: l.authStatus || 'pending',
                    isArchived: l.isArchived,
                    enrollmentCount: 1,
                    latestCohort: l.cohortId,
                    lastLoginAt: learnerLogin,
                });
            } else {
                const existing = profileMap.get(humanId);
                existing.enrollmentCount += 1;
                if (!l.isArchived) existing.isArchived = false;

                if (getTimestampMs(learnerLogin) > getTimestampMs(existing.lastLoginAt)) {
                    existing.lastLoginAt = learnerLogin;
                }
            }
        });

        return Array.from(profileMap.values()).sort((a, b) =>
            String(a.fullName || '').localeCompare(String(b.fullName || ''))
        );
    }, [learners]);

    const directoryStats = useMemo(() => {
        const total = uniqueProfiles.length;
        let activeAccounts = 0;
        let pendingAccounts = 0;

        uniqueProfiles.forEach(p => {
            if (p.authStatus === 'active') activeAccounts++;
            else pendingAccounts++;
        });

        return {
            total,
            activeAccounts,
            pendingAccounts,
            activePct: total > 0 ? Math.round((activeAccounts / total) * 100) : 0,
            pendingPct: total > 0 ? Math.round((pendingAccounts / total) * 100) : 0,
        };
    }, [uniqueProfiles]);

    const directoryData = useMemo(() => {
        let results = uniqueProfiles;

        if (filterStatus !== 'all') {
            if (filterStatus === 'active') {
                results = results.filter(p => p.authStatus === 'active');
            } else if (filterStatus === 'pending') {
                results = results.filter(p => p.authStatus !== 'active');
            }
        }

        if (urlSearchTerm.trim()) {
            const s = urlSearchTerm.toLowerCase();
            results = results.filter(p =>
                (p.fullName && p.fullName.toLowerCase().includes(s)) ||
                (p.idNumber && p.idNumber.includes(s)) ||
                (p.email && p.email.toLowerCase().includes(s))
            );
        }

        return results;
    }, [uniqueProfiles, urlSearchTerm, filterStatus]);

    // ─── PAGINATION LOGIC ───
    const totalPages = Math.max(1, Math.ceil(directoryData.length / itemsPerPage));
    const safePage = Math.min(currentPage, totalPages);

    useEffect(() => {
        if (currentPage > totalPages && directoryData.length > 0) {
            updateUrlParam('page', totalPages);
        }
    }, [currentPage, totalPages, directoryData.length]);

    const paginatedData = useMemo(() => {
        const startIdx = (safePage - 1) * itemsPerPage;
        return directoryData.slice(startIdx, startIdx + itemsPerPage);
    }, [directoryData, safePage, itemsPerPage]);

    const rangeStart = directoryData.length === 0 ? 0 : (safePage - 1) * itemsPerPage + 1;
    const rangeEnd = Math.min(safePage * itemsPerPage, directoryData.length);

    const dateLabel = useMemo(
        () => new Date().toLocaleDateString('en-ZA', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }),
        []
    );

    return (
        <div className="do-page do-dir-page" style={{ padding: 0 }}>

            {/* ── LAYER 1 · HERO ── */}
            <header className="do-hero">
                <div className="do-hero__left">
                    <div className="do-hero__icon"><Users size={28} /></div>
                    <div>
                        <span className="do-hero__eyebrow">People & Cohorts · Registry</span>
                        <h1 className="do-hero__title">Master Directory</h1>
                        <p className="do-hero__sub">
                            {directoryStats.total.toLocaleString()} unique individual{directoryStats.total !== 1 ? 's' : ''} registered across all cohorts and programmes.
                        </p>
                    </div>
                </div>

                <div className="do-hero__right">
                    <span className="do-hero__date">{dateLabel}</span>
                    <span className={`do-pill ${directoryStats.pendingAccounts > 0 ? 'is-warn' : 'is-ok'}`}>
                        {directoryStats.pendingAccounts > 0
                            ? <><ShieldAlert size={13} /> {directoryStats.pendingAccounts} pending activation</>
                            : <><CheckCircle2 size={13} /> All accounts activated</>}
                    </span>
                </div>
            </header>

            {/* ── LAYER 2 · FLOATING KPI CARDS ── */}
            <section className="do-actions" aria-label="Directory Metrics">
                <DirectoryStatCard
                    index={0}
                    tone="info"
                    icon={<Users size={18} />}
                    label="Unique Profiles"
                    status="Deduplicated"
                    value={directoryStats.total}
                    pct={100}
                    ofText="registered learners"
                    hint="Consolidated across duplicate cohort enrolments"
                    onClick={() => updateUrlParam('status', 'all')}
                />
                <DirectoryStatCard
                    index={1}
                    tone="ok"
                    icon={<UserCheck size={18} />}
                    label="Active Portals"
                    status={`${directoryStats.activePct}% active`}
                    value={directoryStats.activeAccounts}
                    pct={directoryStats.activePct}
                    ofText={`of ${directoryStats.total} learners`}
                    hint="Learners with activated portal credentials"
                    onClick={() => updateUrlParam('status', 'active')}
                />
                <DirectoryStatCard
                    index={2}
                    tone={directoryStats.pendingAccounts > 0 ? 'warn' : 'neutral'}
                    icon={<ShieldAlert size={18} />}
                    label="Pending / Invited"
                    status={directoryStats.pendingAccounts > 0 ? 'Awaiting setup' : 'All clear'}
                    value={directoryStats.pendingAccounts}
                    pct={directoryStats.pendingPct}
                    ofText="unactivated accounts"
                    hint="Invited learners yet to set portal passwords"
                    onClick={() => updateUrlParam('status', 'pending')}
                />
            </section>

            {/* ── TOOLBAR ── */}
            <div className="do-toolbar">
                <div className="do-toolbar__left" style={{ flex: 1 }}>
                    <div className="do-field" style={{ flex: 1, minWidth: 260, maxWidth: 420 }}>
                        <Search size={14} />
                        <input
                            type="text"
                            placeholder="Search by name, ID or email…"
                            value={localSearch}
                            onChange={e => setLocalSearch(e.target.value)}
                            style={{ width: '100%' }}
                        />
                        {localSearch && (
                            <button
                                type="button"
                                onClick={() => updateUrlParam('q', '')}
                                aria-label="Clear search"
                                style={{ background: 'none', border: 'none', cursor: 'pointer', display: 'flex', padding: 0 }}
                            >
                                <X size={13} color="var(--do-muted)" />
                            </button>
                        )}
                    </div>

                    <div className="do-field">
                        <Filter size={13} />
                        <span>Auth Status:</span>
                        <select
                            value={filterStatus}
                            onChange={e => updateUrlParam('status', e.target.value)}
                        >
                            <option value="all">All Statuses</option>
                            <option value="active">Active</option>
                            <option value="pending">Pending / Invited</option>
                        </select>
                    </div>
                </div>

                <div className="do-toolbar__right">
                    {hasActiveFilters && (
                        <button
                            type="button"
                            className="do-btn do-btn--crit"
                            onClick={handleClearFilters}
                            title="Clear all filters"
                        >
                            <X size={13} /> Clear Filters
                        </button>
                    )}

                    <div className="do-field">
                        <span>Rows:</span>
                        <select
                            value={itemsPerPage}
                            onChange={e => updateUrlParam('limit', Number(e.target.value))}
                            aria-label="Rows per page"
                        >
                            {PAGE_SIZE_OPTIONS.map(opt => (
                                <option key={opt} value={opt}>{opt} / page</option>
                            ))}
                        </select>
                    </div>

                    <span className="do-chip">
                        {directoryData.length.toLocaleString()} learner{directoryData.length !== 1 ? 's' : ''}
                    </span>
                </div>
            </div>

            {/* ── DIRECTORY LEDGER PANEL ── */}
            <div className="do-panel">
                <div className="do-panel__head">
                    <h3><Layers size={16} /> Registered Learner Profiles</h3>
                    <span className="do-chip">
                        Showing {rangeStart}–{rangeEnd} of {directoryData.length.toLocaleString()}
                    </span>
                </div>

                <div className="mlab-table-wrap" style={{ border: 'none', borderRadius: 0 }}>
                    <table className="mlab-table">
                        <thead>
                            <tr>
                                <th>Learner Identity</th>
                                <th>Contact Info</th>
                                <th>Auth Status</th>
                                <th>Last Active</th>
                                <th>History</th>
                                <th style={{ textAlign: 'right' }}>Actions</th>
                            </tr>
                        </thead>
                        <tbody>
                            {paginatedData.length > 0 ? paginatedData.map(profile => {
                                const isActive = profile.authStatus === 'active';
                                const rowTone = isActive ? 'do-t-ok' : 'do-t-warn';

                                return (
                                    <tr key={profile.learnerId} className={`do-reg-row ${rowTone}`}>
                                        {/* Identity */}
                                        <td>
                                            <div className="do-reg-learner">
                                                <span className="do-reg-avatar">
                                                    {profile.fullName.charAt(0)}
                                                </span>
                                                <div className="do-reg-learner__meta">
                                                    <strong>{profile.fullName}</strong>
                                                    <span style={{ fontFamily: 'monospace' }}>ID: {profile.idNumber}</span>
                                                </div>
                                            </div>
                                        </td>

                                        {/* Contact */}
                                        <td>
                                            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                                                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.8rem', color: 'var(--do-ink)' }}>
                                                    <Mail size={12} color="var(--do-muted)" />
                                                    <span>{profile.email || <em style={{ color: 'var(--do-muted)' }}>No email</em>}</span>
                                                </div>
                                                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.8rem', color: 'var(--do-ink)' }}>
                                                    <Phone size={12} color="var(--do-muted)" />
                                                    <span>{profile.phone || <em style={{ color: 'var(--do-muted)' }}>No phone</em>}</span>
                                                </div>
                                            </div>
                                        </td>

                                        {/* Auth Status */}
                                        <td>
                                            {isActive ? (
                                                <span className="do-status do-t-ok">
                                                    <UserCheck size={11} /> Active
                                                </span>
                                            ) : (
                                                <span className="do-status do-t-warn">
                                                    <ShieldAlert size={11} /> Pending / Invited
                                                </span>
                                            )}
                                        </td>

                                        {/* Last Active */}
                                        <td>
                                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.8rem', color: profile.lastLoginAt ? 'var(--do-ink)' : 'var(--do-muted)' }}>
                                                <Clock size={12} color={profile.lastLoginAt ? 'var(--do-ink)' : 'var(--do-muted)'} />
                                                <span style={{ fontWeight: profile.lastLoginAt ? 600 : 400 }}>
                                                    {formatLastLogin(profile.lastLoginAt)}
                                                </span>
                                            </div>
                                        </td>

                                        {/* Enrollments */}
                                        <td>
                                            <span className={`do-status ${profile.enrollmentCount > 1 ? 'do-t-info' : 'do-t-neutral'}`}>
                                                <GraduationCap size={12} />
                                                {profile.enrollmentCount} {profile.enrollmentCount === 1 ? 'Enrollment' : 'Enrollments'}
                                            </span>
                                        </td>

                                        {/* Actions */}
                                        <td style={{ textAlign: 'right' }}>
                                            <button
                                                type="button"
                                                className="do-btn do-btn--outline do-btn--xs"
                                                onClick={() => navigate(`/admin/learners/${profile.learnerId}`)}
                                            >
                                                <Eye size={12} /> View 360° Profile
                                            </button>
                                        </td>
                                    </tr>
                                );
                            }) : (
                                <tr>
                                    <td colSpan={6}>
                                        <div className="do-empty">
                                            {urlSearchTerm || filterStatus !== 'all'
                                                ? 'No learner profiles match your search or filter criteria.'
                                                : 'No learners have registered on the platform yet.'}
                                        </div>
                                    </td>
                                </tr>
                            )}
                        </tbody>
                    </table>
                </div>

                {/* ── PAGINATION FOOTER (Always visible when records exist so page size can be changed anytime) ── */}
                {directoryData.length > 0 && (
                    <div className="do-pagination">
                        <span>
                            Showing <strong>{rangeStart}</strong>–<strong>{rangeEnd}</strong> of <strong>{directoryData.length.toLocaleString()}</strong> unique learners
                        </span>

                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                            <div className="do-field" style={{ height: 32 }}>
                                <span>Per page:</span>
                                <select
                                    value={itemsPerPage}
                                    onChange={e => updateUrlParam('limit', Number(e.target.value))}
                                    aria-label="Select items per page"
                                >
                                    {PAGE_SIZE_OPTIONS.map(opt => (
                                        <option key={opt} value={opt}>{opt}</option>
                                    ))}
                                </select>
                            </div>

                            <button
                                type="button"
                                className="do-btn do-btn--outline"
                                onClick={() => updateUrlParam('page', safePage - 1)}
                                disabled={safePage <= 1}
                            >
                                <ChevronLeft size={14} /> Prev
                            </button>

                            <span style={{ fontFamily: 'var(--font-heading)', fontSize: '0.78rem', fontWeight: 700, padding: '0 6px', color: 'var(--do-ink)' }}>
                                Page {safePage} of {totalPages}
                            </span>

                            <button
                                type="button"
                                className="do-btn do-btn--outline"
                                onClick={() => updateUrlParam('page', safePage + 1)}
                                disabled={safePage >= totalPages}
                            >
                                Next <ChevronRight size={14} />
                            </button>
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
};
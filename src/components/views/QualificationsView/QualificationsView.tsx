// src/components/views/QualificationsView.tsx

import React, { useState, useMemo, useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
    Plus, Edit, Archive, GraduationCap, Search, X, Filter,
    ChevronLeft, ChevronRight, Layers, CheckCircle2, BookOpen
} from 'lucide-react';
import type { ProgrammeTemplate } from '../../../types';
// import './DashboardOverview/DashboardOverview.css';
// import './LearnersView/LearnersView.css';
import './QualificationsView.css';
import { useStickyDockOffset } from '../../../hooks/useStickyDockOffset';

interface QualificationsViewProps {
    programmes: ProgrammeTemplate[];
    onAdd: () => void;
    onUpload: () => void;
    onEdit: (prog: ProgrammeTemplate) => void;
    onArchive: (prog: ProgrammeTemplate) => void;
}

const PAGE_SIZE_OPTIONS = [10, 25, 50, 100] as const;
const DEFAULT_PAGE_SIZE = 25;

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

const QualificationStatCard: React.FC<{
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

export const QualificationsView: React.FC<QualificationsViewProps> = ({
    programmes, onAdd, onEdit, onArchive
}) => {
    const [searchParams, setSearchParams] = useSearchParams();
    const { dockRef } = useStickyDockOffset();

    // ─── URL-BOUND FILTER & PAGINATION PARAMETERS ───
    const urlSearch = searchParams.get('q') || '';
    const filterNqf = searchParams.get('nqf') || 'all';
    const rawLimit = parseInt(searchParams.get('limit') || String(DEFAULT_PAGE_SIZE), 10);
    const itemsPerPage = PAGE_SIZE_OPTIONS.includes(rawLimit as any) ? rawLimit : DEFAULT_PAGE_SIZE;
    const rawPage = parseInt(searchParams.get('page') || '1', 10);
    const currentPage = Number.isFinite(rawPage) && rawPage >= 1 ? rawPage : 1;

    const [localSearch, setLocalSearch] = useState(urlSearch);

    const updateUrlParam = (key: string, value: string | number | null) => {
        const nextParams = new URLSearchParams(searchParams);
        const isDefaultLimit = key === 'limit' && Number(value) === DEFAULT_PAGE_SIZE;
        const isDefaultPage = key === 'page' && Number(value) <= 1;

        if (!value || value === 'all' || isDefaultLimit || isDefaultPage) {
            nextParams.delete(key);
        } else {
            nextParams.set(key, String(value));
        }

        if (key !== 'page') {
            nextParams.delete('page');
        }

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
        }, 300);
        return () => clearTimeout(timer);
    }, [localSearch, urlSearch]);

    const handleClearFilters = () => {
        const nextParams = new URLSearchParams(searchParams);
        ['q', 'nqf', 'page'].forEach(k => nextParams.delete(k));
        setLocalSearch('');
        setSearchParams(nextParams, { replace: true });
    };

    const hasActiveFilters = urlSearch !== '' || filterNqf !== 'all';

    // ─── ACTIVE TEMPLATES & METRICS ───
    const allActiveTemplates = useMemo(
        () => programmes.filter(p => !p.isArchived),
        [programmes]
    );

    const availableNqfLevels = useMemo(() => {
        const levels = new Set<string>();
        allActiveTemplates.forEach(p => {
            if (p.nqfLevel) levels.add(p.nqfLevel.toString());
        });
        return Array.from(levels).sort((a, b) => parseInt(a, 10) - parseInt(b, 10));
    }, [allActiveTemplates]);

    const templateStats = useMemo(() => {
        let totalKnowledge = 0;
        let totalPractical = 0;
        let totalWorkplace = 0;
        let saqaRegistered = 0;

        allActiveTemplates.forEach(p => {
            totalKnowledge += p.knowledgeModules?.length || 0;
            totalPractical += p.practicalModules?.length || 0;
            totalWorkplace += p.workExperienceModules?.length || 0;
            if (p.saqaId && String(p.saqaId).trim() !== '') saqaRegistered++;
        });

        const totalModules = totalKnowledge + totalPractical + totalWorkplace;
        const saqaPct = allActiveTemplates.length > 0
            ? Math.round((saqaRegistered / allActiveTemplates.length) * 100)
            : 0;

        return {
            totalTemplates: allActiveTemplates.length,
            totalModules,
            totalKnowledge,
            totalPractical,
            totalWorkplace,
            saqaRegistered,
            saqaPct,
            nqfSpreadCount: availableNqfLevels.length
        };
    }, [allActiveTemplates, availableNqfLevels]);

    const filteredTemplates = useMemo(() => {
        return allActiveTemplates.filter(p => {
            if (filterNqf !== 'all' && p.nqfLevel?.toString() !== filterNqf) {
                return false;
            }
            if (urlSearch.trim()) {
                const q = urlSearch.toLowerCase();
                return (
                    (p.name || '').toLowerCase().includes(q) ||
                    (p.saqaId || '').toLowerCase().includes(q)
                );
            }
            return true;
        });
    }, [allActiveTemplates, urlSearch, filterNqf]);

    // ─── PAGINATION ───
    const totalPages = Math.max(1, Math.ceil(filteredTemplates.length / itemsPerPage));
    const safePage = Math.min(currentPage, totalPages);

    useEffect(() => {
        if (currentPage > totalPages && filteredTemplates.length > 0) {
            updateUrlParam('page', totalPages);
        }
    }, [currentPage, totalPages, filteredTemplates.length]);

    const paginatedTemplates = useMemo(() => {
        const startIdx = (safePage - 1) * itemsPerPage;
        return filteredTemplates.slice(startIdx, startIdx + itemsPerPage);
    }, [filteredTemplates, safePage, itemsPerPage]);

    const rangeStart = filteredTemplates.length === 0 ? 0 : (safePage - 1) * itemsPerPage + 1;
    const rangeEnd = Math.min(safePage * itemsPerPage, filteredTemplates.length);

    return (
        <div className="do-page do-reg-page" style={{ padding: 0 }}>

            {/* ── LAYER 1 · HERO ── */}
            <header className="do-hero">
                <div className="do-hero__left">
                    <div className="do-hero__icon"><GraduationCap size={28} /></div>
                    <div>
                        <span className="do-hero__eyebrow">Curriculum & Grading · Blueprints</span>
                        <h1 className="do-hero__title">Programme Templates</h1>
                        <p className="do-hero__sub">
                            Manage SAQA accredited qualifications, NQF levels, and K/P/W curriculum module structures.
                        </p>
                    </div>
                </div>

                <div className="do-hero__right">
                    <button type="button" className="do-btn do-btn--accent" onClick={onAdd}>
                        <Plus size={14} /> Create Template
                    </button>
                    <span className="do-pill is-ok">
                        <CheckCircle2 size={12} /> {templateStats.totalTemplates} Active Template{templateStats.totalTemplates !== 1 ? 's' : ''}
                    </span>
                </div>
            </header>

            {/* ── LAYER 2 · FLOATING KPI CARDS ── */}
            <section className="do-actions" aria-label="Programme Template Metrics">
                <QualificationStatCard
                    index={0}
                    tone="info"
                    icon={<GraduationCap size={18} />}
                    label="Active Qualifications"
                    status={`${templateStats.nqfSpreadCount} NQF levels`}
                    value={templateStats.totalTemplates}
                    pct={100}
                    ofText="accredited blueprints"
                    hint={`Levels ${availableNqfLevels.join(', ') || '—'} configured`}
                    onClick={() => updateUrlParam('nqf', 'all')}
                />
                <QualificationStatCard
                    index={1}
                    tone="ok"
                    icon={<CheckCircle2 size={18} />}
                    label="SAQA Linked"
                    status={`${templateStats.saqaPct}% mapped`}
                    value={templateStats.saqaRegistered}
                    pct={templateStats.saqaPct}
                    ofText={`of ${templateStats.totalTemplates} templates`}
                    hint="Verified SAQA IDs for QCTO LEISA exports"
                />
                <QualificationStatCard
                    index={2}
                    tone="violet"
                    icon={<Layers size={18} />}
                    label="Curriculum Modules"
                    status="K · P · W total"
                    value={templateStats.totalModules}
                    pct={templateStats.totalModules > 0 ? 100 : 0}
                    ofText="structured units"
                    hint={`${templateStats.totalKnowledge} Knowledge · ${templateStats.totalPractical} Practical · ${templateStats.totalWorkplace} Workplace`}
                />
            </section>

            {/* ── LAYER 3 · STICKY CONTROL DOCK ── */}
            <div ref={dockRef} className="do-sticky-dock">
                <div className="do-toolbar">
                    <div className="do-toolbar__left" style={{ flex: 1 }}>
                        <div className="do-field" style={{ flex: 1, minWidth: 250, maxWidth: 420 }}>
                            <Search size={14} />
                            <input
                                type="text"
                                placeholder="Search by programme name or SAQA ID…"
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
                            <span>NQF Level:</span>
                            <select
                                value={filterNqf}
                                onChange={e => updateUrlParam('nqf', e.target.value)}
                            >
                                <option value="all">All NQF Levels</option>
                                {availableNqfLevels.map(level => (
                                    <option key={level} value={level}>NQF Level {level}</option>
                                ))}
                            </select>
                        </div>
                    </div>

                    <div className="do-toolbar__right">
                        {hasActiveFilters && (
                            <button type="button" className="do-btn do-btn--crit" onClick={handleClearFilters}>
                                <X size={13} /> Clear Filters
                            </button>
                        )}

                        <div className="do-field">
                            <span>Per page:</span>
                            <select
                                value={itemsPerPage}
                                onChange={e => updateUrlParam('limit', Number(e.target.value))}
                                aria-label="Templates per page"
                            >
                                {PAGE_SIZE_OPTIONS.map(opt => (
                                    <option key={opt} value={opt}>{opt}</option>
                                ))}
                            </select>
                        </div>

                        <span className="do-chip">
                            {filteredTemplates.length} template{filteredTemplates.length !== 1 ? 's' : ''}
                        </span>
                    </div>
                </div>
            </div>

            {/* ── LAYER 4 · QUALIFICATIONS LEDGER PANEL ── */}
            <div className="do-panel do-panel--sticky-table">
                <div className="do-panel__head">
                    <h3><BookOpen size={16} /> Accredited Qualification Blueprints</h3>
                    <span className="do-chip">
                        Showing {rangeStart}–{rangeEnd} of {filteredTemplates.length}
                    </span>
                </div>

                <div className="do-table-scroll">
                    <table className="mlab-table">
                        <thead>
                            <tr>
                                <th>Programme Name</th>
                                <th>SAQA ID</th>
                                <th>NQF Level</th>
                                <th>Curriculum Modules</th>
                                <th style={{ textAlign: 'right', width: '170px' }}>Actions</th>
                            </tr>
                        </thead>
                        <tbody>
                            {paginatedTemplates.map(prog => {
                                const kCount = prog.knowledgeModules?.length || 0;
                                const pCount = prog.practicalModules?.length || 0;
                                const wCount = prog.workExperienceModules?.length || 0;
                                const hasSaqa = Boolean(prog.saqaId && String(prog.saqaId).trim());

                                return (
                                    <tr key={prog.id} className={`do-reg-row ${hasSaqa ? 'do-t-ok' : 'do-t-warn'}`}>
                                        {/* Programme Name */}
                                        <td>
                                            <div className="do-reg-learner">
                                                <span className="do-reg-avatar">
                                                    {(prog.name || 'P').charAt(0)}
                                                </span>
                                                <div className="do-reg-learner__meta">
                                                    <strong>{prog.name}</strong>
                                                    <span>{kCount + pCount + wCount} Total Curriculum Units</span>
                                                </div>
                                            </div>
                                        </td>

                                        {/* SAQA ID */}
                                        <td>
                                            <span className="do-reg-id">
                                                {prog.saqaId || '—'}
                                            </span>
                                        </td>

                                        {/* NQF Level */}
                                        <td>
                                            <span className="do-status do-t-info">
                                                Level {prog.nqfLevel}
                                            </span>
                                        </td>

                                        {/* Module Breakdown */}
                                        <td>
                                            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                                                <span className="do-status do-t-ok">K: {kCount}</span>
                                                <span className="do-status do-t-info">P: {pCount}</span>
                                                <span className="do-status do-t-warn">W: {wCount}</span>
                                            </div>
                                        </td>

                                        {/* Actions */}
                                        <td style={{ textAlign: 'right' }}>
                                            <div className="do-act-row">
                                                <button
                                                    type="button"
                                                    className="do-btn do-btn--outline"
                                                    onClick={() => onEdit(prog)}
                                                    title="Edit Programme"
                                                >
                                                    <Edit size={12} /> Edit
                                                </button>
                                                <button
                                                    type="button"
                                                    className="do-btn do-btn--warn"
                                                    onClick={() => onArchive(prog)}
                                                    title="Archive Programme"
                                                >
                                                    <Archive size={12} /> Archive
                                                </button>
                                            </div>
                                        </td>
                                    </tr>
                                );
                            })}

                            {filteredTemplates.length === 0 && (
                                <tr>
                                    <td colSpan={5}>
                                        <div className="do-empty" style={{ flexDirection: 'column', gap: '0.75rem', padding: '2.5rem 1rem' }}>
                                            <span>
                                                {hasActiveFilters
                                                    ? 'No programme templates match your search or NQF filter criteria.'
                                                    : 'No programme templates configured yet. Create a template to get started.'}
                                            </span>
                                            {!hasActiveFilters && (
                                                <button type="button" className="do-btn do-btn--accent" onClick={onAdd}>
                                                    <Plus size={14} /> Create Template
                                                </button>
                                            )}
                                        </div>
                                    </td>
                                </tr>
                            )}
                        </tbody>
                    </table>
                </div>

                {/* ── PAGINATION FOOTER ── */}
                {filteredTemplates.length > 0 && (
                    <div className="do-pagination">
                        <span>
                            Showing <strong>{rangeStart}</strong>–<strong>{rangeEnd}</strong> of <strong>{filteredTemplates.length}</strong> template{filteredTemplates.length !== 1 ? 's' : ''}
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
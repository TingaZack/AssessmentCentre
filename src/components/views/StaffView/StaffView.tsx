// src/components/views/StaffView/StaffView.tsx

import React, { useState, useMemo, useEffect } from 'react';
import { Plus, Trash2, Edit2, Search, Users, Building2, X, Filter, Eye, Award, ShieldCheck } from 'lucide-react';
import { useStore, type StaffMember } from '../../../store/useStore';
import { useStickyDockOffset } from '../../../hooks/useStickyDockOffset';
import '../../views/DashboardOverview/DashboardOverview.css';
import './StaffView.css';

type RoleFilter = 'all' | 'facilitator' | 'assistant_facilitator' | 'assessor' | 'moderator' | 'mentor';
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

const StaffStatCard: React.FC<{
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

const ROLE_CONFIG: Record<string, { label: string; tone: Tone }> = {
    facilitator: { label: 'Primary Facilitator', tone: 'info' },
    assistant_facilitator: { label: 'Assistant Facilitator', tone: 'info' },
    support_facilitator: { label: 'Assistant Facilitator', tone: 'info' },
    assessor: { label: 'Assessor', tone: 'ok' },
    moderator: { label: 'Moderator', tone: 'violet' },
    mentor: { label: 'Mentor', tone: 'warn' },
};

const formatDate = (dateString?: string) => {
    if (!dateString) return '—';
    const d = new Date(dateString);
    return isNaN(d.getTime()) ? '—' : d.toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric' });
};

export const StaffView: React.FC<{
    staff: StaffMember[];
    onAdd: () => void;
    onEdit: (s: StaffMember) => void;
    onDelete: (s: StaffMember) => void;
    onView: (s: StaffMember) => void;
}> = ({ staff, onAdd, onEdit, onDelete, onView }) => {
    const [searchTerm, setSearchTerm] = useState('');
    const [roleFilter, setRoleFilter] = useState<RoleFilter>('all');
    const { dockRef } = useStickyDockOffset();

    const { employers, fetchEmployers } = useStore();

    useEffect(() => {
        if (employers.length === 0) fetchEmployers();
    }, [employers.length, fetchEmployers]);

    // Base educational faculty pool (excluding admins & super admins)
    const educationalStaff = useMemo(() => {
        return staff.filter(s => s.role !== 'admin' && !(s as any).isSuperAdmin);
    }, [staff]);

    const filtered = useMemo(() => {
        return educationalStaff.filter(s => {
            if (roleFilter !== 'all') {
                if (roleFilter === 'assistant_facilitator' && s.role !== 'assistant_facilitator' && s.role !== 'support_facilitator') return false;
                if (roleFilter !== 'assistant_facilitator' && s.role !== roleFilter) return false;
            }
            if (searchTerm) {
                const q = searchTerm.toLowerCase();
                if (!(s.fullName?.toLowerCase().includes(q) || s.email?.toLowerCase().includes(q) || s.phone?.includes(searchTerm))) return false;
            }
            return true;
        });
    }, [educationalStaff, roleFilter, searchTerm]);

    const counts = useMemo(() => ({
        all: educationalStaff.length,
        facilitator: educationalStaff.filter(s => s.role === 'facilitator').length,
        assistant_facilitator: educationalStaff.filter(s => s.role === 'assistant_facilitator' || s.role === 'support_facilitator').length,
        assessor: educationalStaff.filter(s => s.role === 'assessor').length,
        moderator: educationalStaff.filter(s => s.role === 'moderator').length,
        mentor: educationalStaff.filter(s => s.role === 'mentor').length,
    }), [educationalStaff]);

    const getEmployerName = (employerId?: string) => {
        if (!employerId) return '—';
        const emp = employers.find(e => e.id === employerId);
        return emp ? emp.name : 'Unknown Company';
    };

    const facilitatorsTotal = counts.facilitator + counts.assistant_facilitator;
    const qaTotal = counts.assessor + counts.moderator;
    const facilitatorsPct = counts.all > 0 ? Math.round((facilitatorsTotal / counts.all) * 100) : 0;
    const qaPct = counts.all > 0 ? Math.round((qaTotal / counts.all) * 100) : 0;
    const mentorsPct = counts.all > 0 ? Math.round((counts.mentor / counts.all) * 100) : 0;

    const hasActiveFilters = searchTerm !== '' || roleFilter !== 'all';

    return (
        <div className="do-page do-reg-page" style={{ padding: 0 }}>

            {/* ── LAYER 1 · HERO ── */}
            <header className="do-hero">
                <div className="do-hero__left">
                    <div className="do-hero__icon"><Users size={28} /></div>
                    <div>
                        <span className="do-hero__eyebrow">Faculty & Workplace Supervision</span>
                        <h1 className="do-hero__title">Faculty & Staff</h1>
                        <p className="do-hero__sub">
                            Manage system access for primary facilitators, assistant facilitators, assessors, moderators, and workplace mentors.
                        </p>
                    </div>
                </div>

                <div className="do-hero__right">
                    <span className="do-pill is-ok">
                        <ShieldCheck size={12} /> {counts.all} Educational Staff
                    </span>

                    <button type="button" className="do-btn do-btn--accent" onClick={onAdd}>
                        <Plus size={14} /> Add Educational Staff
                    </button>
                </div>
            </header>

            {/* ── LAYER 2 · FLOATING KPI CARDS ── */}
            <section className="do-actions" aria-label="Faculty Role Breakdown">
                <StaffStatCard
                    index={0}
                    tone="info"
                    icon={<Users size={18} />}
                    label="Facilitators"
                    status={`${facilitatorsPct}% of faculty`}
                    value={facilitatorsTotal}
                    pct={facilitatorsPct}
                    ofText={`(${counts.facilitator} Primary · ${counts.assistant_facilitator} Asst)`}
                    hint="Click to filter primary facilitators"
                    onClick={() => setRoleFilter(roleFilter === 'facilitator' ? 'all' : 'facilitator')}
                />
                <StaffStatCard
                    index={1}
                    tone="ok"
                    icon={<Award size={18} />}
                    label="Assessors & Moderators"
                    status={`${qaPct}% of faculty`}
                    value={qaTotal}
                    pct={qaPct}
                    ofText={`(${counts.assessor} Ass · ${counts.moderator} Mod)`}
                    hint="Click to filter registered assessors"
                    onClick={() => setRoleFilter(roleFilter === 'assessor' ? 'all' : 'assessor')}
                />
                <StaffStatCard
                    index={2}
                    tone="warn"
                    icon={<Building2 size={18} />}
                    label="Workplace Mentors"
                    status={`${mentorsPct}% of faculty`}
                    value={counts.mentor}
                    pct={mentorsPct}
                    ofText="host supervisors"
                    hint="Click to filter host company mentors"
                    onClick={() => setRoleFilter(roleFilter === 'mentor' ? 'all' : 'mentor')}
                />
            </section>

            {/* ── LAYER 3 · STICKY CONTROL DOCK (Role Tabs + Search Toolbar) ── */}
            <div ref={dockRef} className="do-sticky-dock">
                <div className="do-att-tabs" role="tablist">
                    {[
                        { id: 'all', label: 'All Roles', count: counts.all },
                        { id: 'facilitator', label: 'Primary Facilitator', count: counts.facilitator },
                        { id: 'assistant_facilitator', label: 'Assistant Facilitator', count: counts.assistant_facilitator },
                        { id: 'assessor', label: 'Assessor', count: counts.assessor },
                        { id: 'moderator', label: 'Moderator', count: counts.moderator },
                        { id: 'mentor', label: 'Mentor', count: counts.mentor },
                    ].map(tab => (
                        <button
                            key={tab.id}
                            type="button"
                            className={`do-att-tab ${roleFilter === tab.id ? 'is-active' : ''}`}
                            onClick={() => setRoleFilter(tab.id as RoleFilter)}
                        >
                            <span>{tab.label}</span>
                            <span className="do-chip">{tab.count}</span>
                        </button>
                    ))}
                </div>

                <div className="do-toolbar">
                    <div className="do-toolbar__left" style={{ flex: 1 }}>
                        <div className="do-field" style={{ flex: '1 1 240px', maxWidth: 340 }}>
                            <Search size={14} />
                            <input
                                type="text"
                                placeholder="Search by name, email or phone…"
                                value={searchTerm}
                                onChange={e => setSearchTerm(e.target.value)}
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
                            <Filter size={13} />
                            <select
                                value={roleFilter}
                                onChange={e => setRoleFilter(e.target.value as RoleFilter)}
                            >
                                <option value="all">All Educational Roles ({counts.all})</option>
                                <option value="facilitator">Primary Facilitator ({counts.facilitator})</option>
                                <option value="assistant_facilitator">Assistant Facilitator ({counts.assistant_facilitator})</option>
                                <option value="assessor">Assessor ({counts.assessor})</option>
                                <option value="moderator">Moderator ({counts.moderator})</option>
                                <option value="mentor">Mentor ({counts.mentor})</option>
                            </select>
                        </div>
                    </div>

                    <div className="do-toolbar__right">
                        {hasActiveFilters && (
                            <button
                                type="button"
                                className="do-btn do-btn--crit"
                                onClick={() => {
                                    setSearchTerm('');
                                    setRoleFilter('all');
                                }}
                            >
                                <X size={13} /> Clear
                            </button>
                        )}
                        <span className="do-chip">
                            {filtered.length} member{filtered.length !== 1 ? 's' : ''}
                        </span>
                    </div>
                </div>
            </div>

            {/* ── LAYER 4 · FACULTY & STAFF TABLE PANEL ── */}
            <div className="do-panel do-panel--sticky-table">
                <div className="do-panel__head">
                    <h3><Users size={16} /> Faculty & Staff Directory</h3>
                    <span className="do-chip">{filtered.length} Active Record{filtered.length !== 1 ? 's' : ''}</span>
                </div>

                <div className="do-table-scroll">
                    <table className="mlab-table do-table--fixed">
                        <colgroup>
                            <col style={{ width: '21%' }} />
                            <col style={{ width: '16%' }} />
                            <col style={{ width: '21%' }} />
                            <col style={{ width: '17%' }} />
                            <col style={{ width: '13%' }} />
                            <col style={{ width: '12%' }} />
                        </colgroup>
                        <thead>
                            <tr>
                                <th>Full Name</th>
                                <th>Role</th>
                                <th>Contact Info</th>
                                <th>Workplace / Registry</th>
                                <th>Added / Updated</th>
                                <th style={{ textAlign: 'right' }}>Actions</th>
                            </tr>
                        </thead>
                        <tbody>
                            {filtered.map(s => {
                                const cfg = ROLE_CONFIG[s.role] || { label: 'Unknown', tone: 'neutral' as Tone };
                                return (
                                    <tr key={s.id} className={`do-reg-row do-t-${cfg.tone}`}>
                                        <td>
                                            <div className="do-reg-learner">
                                                <span className="do-reg-avatar">
                                                    {(s.fullName || 'S').charAt(0).toUpperCase()}
                                                </span>
                                                <div className="do-reg-learner__meta">
                                                    <strong title={s.fullName}>{s.fullName}</strong>
                                                </div>
                                            </div>
                                        </td>

                                        <td>
                                            <span className={`do-status do-t-${cfg.tone}`}>
                                                {cfg.label}
                                            </span>
                                        </td>

                                        <td>
                                            <div className="do-cell-stack">
                                                <span className="do-cell-stack__main" title={s.email} style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                                    {s.email}
                                                </span>
                                                <span className="do-cell-stack__sub">
                                                    {s.phone || 'No phone provided'}
                                                </span>
                                            </div>
                                        </td>

                                        <td>
                                            {s.role === 'mentor' ? (
                                                <span className="do-status do-t-warn" title={getEmployerName(s.employerId)} style={{ maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                                    <Building2 size={11} />
                                                    {getEmployerName(s.employerId)}
                                                </span>
                                            ) : ['assessor', 'moderator'].includes(s.role) ? (
                                                <span className="do-cell-stack__sub">
                                                    <strong>Reg:</strong> {s.assessorRegNumber || <em>Pending</em>}
                                                </span>
                                            ) : (
                                                <span className="do-cell-stack__sub">—</span>
                                            )}
                                        </td>

                                        <td>
                                            <div className="do-cell-stack">
                                                <span className="do-cell-stack__sub">
                                                    <strong>Added:</strong> {formatDate(s.createdAt)}
                                                </span>
                                                {s.updatedAt && s.updatedAt !== s.createdAt && (
                                                    <span className="do-cell-stack__sub">
                                                        <strong>Updated:</strong> {formatDate(s.updatedAt)}
                                                    </span>
                                                )}
                                            </div>
                                        </td>

                                        <td style={{ textAlign: 'right' }}>
                                            <div className="do-act-row">
                                                <button
                                                    type="button"
                                                    className="do-btn do-btn--outline do-btn--xs"
                                                    onClick={() => onView(s)}
                                                    title="View Staff Profile"
                                                >
                                                    <Eye size={12} />
                                                </button>
                                                <button
                                                    type="button"
                                                    className="do-btn do-btn--ink do-btn--xs"
                                                    onClick={() => onEdit(s)}
                                                    title="Edit Staff Member"
                                                >
                                                    <Edit2 size={12} />
                                                </button>
                                                <button
                                                    type="button"
                                                    className="do-btn do-btn--crit do-btn--xs"
                                                    onClick={() => onDelete(s)}
                                                    title="Remove Staff Member"
                                                >
                                                    <Trash2 size={12} />
                                                </button>
                                            </div>
                                        </td>
                                    </tr>
                                );
                            })}

                            {filtered.length === 0 && (
                                <tr>
                                    <td colSpan={6}>
                                        <div className="do-empty" style={{ flexDirection: 'column', gap: '0.65rem', padding: '3rem' }}>
                                            <Users size={38} color="var(--do-ink)" />
                                            <strong style={{ fontFamily: 'var(--font-heading)', fontSize: '0.92rem', textTransform: 'uppercase', letterSpacing: '0.08em', color: 'var(--do-ink)', fontStyle: 'normal' }}>
                                                {educationalStaff.length === 0 ? 'No Staff Found' : 'No Results Match Your Filters'}
                                            </strong>
                                            <span>
                                                {educationalStaff.length === 0 ? 'Add a staff member to get started.' : 'Try adjusting your search or role filter.'}
                                            </span>
                                        </div>
                                    </td>
                                </tr>
                            )}
                        </tbody>
                    </table>
                </div>
            </div>
        </div>
    );
};
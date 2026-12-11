// src/components/admin/LearnerProfileView/LearnerProfileView.tsx

import React, { useState, useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import {
    User, Mail, Phone, FileText, Edit3, Save, X,
    Fingerprint, GraduationCap, AlertCircle, Loader2,
    BookOpen, Calendar, CheckCircle, Users,
    ExternalLink, History, Code, TrendingUp, ChevronDown, ChevronUp, Plus, Clock, Award, ArrowLeft
} from 'lucide-react';
import type { DashboardLearner } from '../../../types';
import '../../../components/views/DashboardOverview/DashboardOverview.css';
import './LearnerProfileView.css';
import { useStore } from '../../../store/useStore';
import { Sidebar } from '../../dashboard/Sidebar/Sidebar';
import { NotificationBell } from '../../common/NotificationBell/NotificationBell';

/* ─── SKILL PROGRESSION TYPES ──────────────────────────────────────────────── */

export type CompetencyLevel = 'Novice' | 'Intermediate' | 'Advanced' | 'Expert';

export interface SkillHistoryLog {
    level: CompetencyLevel;
    updatedAt: string;
    updatedByName?: string;
    note?: string;
}

export interface SkillItemWithTimeline {
    id: string;
    name: string;
    category?: string;
    initialLevel: CompetencyLevel;
    currentLevel: CompetencyLevel;
    history?: SkillHistoryLog[];
}

type Tone = 'ok' | 'info' | 'warn' | 'crit' | 'neutral' | 'violet';

const LEVEL_WEIGHTS: Record<CompetencyLevel, number> = {
    Novice: 25,
    Intermediate: 50,
    Advanced: 75,
    Expert: 100
};

const LEVEL_ORDER: CompetencyLevel[] = ['Novice', 'Intermediate', 'Advanced', 'Expert'];

export const LearnerProfileView: React.FC = () => {
    const { learnerId } = useParams<{ learnerId: string }>();
    const navigate = useNavigate();

    const { user, learners, cohorts, learnersLoading, fetchLearners, fetchCohorts, updateLearner } = useStore();
    const [isEditing, setIsEditing] = useState(false);
    const [saving, setSaving] = useState(false);
    const [formData, setFormData] = useState<Partial<DashboardLearner & { skills: SkillItemWithTimeline[] }>>({});

    const [expandedSkillId, setExpandedSkillId] = useState<string | null>(null);
    const [newSkillName, setNewSkillName] = useState('');
    const [newSkillInitial, setNewSkillInitial] = useState<CompetencyLevel>('Novice');
    const [newSkillCurrent, setNewSkillCurrent] = useState<CompetencyLevel>('Novice');
    const [showAddSkillForm, setShowAddSkillForm] = useState(false);

    useEffect(() => {
        if (learners.length === 0) fetchLearners();
        if (cohorts.length === 0) fetchCohorts();
    }, [learners.length, cohorts.length, fetchLearners, fetchCohorts]);

    const learnerEnrollments = React.useMemo(() => {
        if (!learnerId) return [];
        return learners.filter(l => l.learnerId === learnerId || l.id === learnerId);
    }, [learners, learnerId]);

    const profile = learnerEnrollments.length > 0 ? learnerEnrollments[0] : null;

    useEffect(() => {
        if (profile && !isEditing) {
            setFormData({
                fullName: profile.fullName,
                idNumber: profile.idNumber,
                email: profile.email,
                phone: profile.phone || profile.mobile,
                dateOfBirth: profile.dateOfBirth,
                skills: (profile as any)?.skills || [
                    {
                        id: 'sk_1',
                        name: 'React / Frontend Development',
                        category: 'Software Engineering',
                        initialLevel: 'Novice',
                        currentLevel: 'Advanced',
                        history: [
                            { level: 'Novice', updatedAt: '2025-10-15T08:00:00.000Z', note: 'Baseline assessment upon enrollment' },
                            { level: 'Intermediate', updatedAt: '2026-02-10T10:30:00.000Z', note: 'Passed Formative Practical Assessment' },
                            { level: 'Advanced', updatedAt: '2026-08-20T14:15:00.000Z', note: 'Completed Workplace Internship Project' }
                        ]
                    },
                    {
                        id: 'sk_2',
                        name: 'TypeScript',
                        category: 'Languages',
                        initialLevel: 'Novice',
                        currentLevel: 'Intermediate',
                        history: [
                            { level: 'Novice', updatedAt: '2025-10-15T08:00:00.000Z', note: 'Baseline assessment' },
                            { level: 'Intermediate', updatedAt: '2026-04-05T09:00:00.000Z', note: 'Mid-term code evaluation' }
                        ]
                    }
                ],
            });
        }
    }, [profile, isEditing]);

    const handleSave = async () => {
        if (!learnerId || !profile) return;
        setSaving(true);
        try {
            await updateLearner(profile.id, formData);
            setIsEditing(false);
        } catch (err) {
            console.error('Update failed', err);
            alert('Failed to update identity details.');
        } finally {
            setSaving(false);
        }
    };

    const update = (field: keyof (DashboardLearner & { skills: SkillItemWithTimeline[] }), val: any) =>
        setFormData(prev => ({ ...prev, [field]: val }));

    const handleAddSkill = () => {
        if (!newSkillName.trim()) return;
        const newSkill: SkillItemWithTimeline = {
            id: `sk_${Date.now()}`,
            name: newSkillName.trim(),
            category: 'Technical Competency',
            initialLevel: newSkillInitial,
            currentLevel: newSkillCurrent,
            history: [
                { level: newSkillInitial, updatedAt: new Date().toISOString(), note: 'Initial skill baseline logged' },
                ...(newSkillInitial !== newSkillCurrent ? [{ level: newSkillCurrent, updatedAt: new Date().toISOString(), note: 'Current updated level' }] : [])
            ]
        };

        const updatedSkills = [...(formData.skills || []), newSkill];
        update('skills', updatedSkills);
        setNewSkillName('');
        setShowAddSkillForm(false);
    };

    const handleUpdateSkillCurrentLevel = (skillId: string, nextLevel: CompetencyLevel) => {
        const updatedSkills = (formData.skills || []).map(skill => {
            if (skill.id !== skillId) return skill;
            const history = skill.history || [];
            return {
                ...skill,
                currentLevel: nextLevel,
                history: [
                    ...history,
                    {
                        level: nextLevel,
                        updatedAt: new Date().toISOString(),
                        updatedByName: user?.fullName || 'Assessor',
                        note: `Upgraded proficiency to ${nextLevel}`
                    }
                ]
            };
        });
        update('skills', updatedSkills);
    };

    const getDemo = (rootKey: string, nestedKey: string) =>
        (profile as any)?.[rootKey] ||
        profile?.demographics?.[nestedKey as keyof typeof profile.demographics] ||
        'N/A';

    /* ── Loading ── */
    if (learnersLoading && !profile) {
        return (
            <div className="admin-layout lpv-full-screen">
                <Sidebar currentNav="directory" onLogout={() => { }} />
                <main className="main-wrapper lpv-centered" style={{ background: 'var(--do-canvas)' }}>
                    <div className="do-panel" style={{ maxWidth: 400, width: '100%', borderTop: '3px solid var(--do-ink)' }}>
                        <div className="do-panel__body" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12, padding: '2rem' }}>
                            <div className="do-card__icon"><Loader2 size={22} className="spin" /></div>
                            <span style={{ fontFamily: 'var(--font-heading)', fontSize: '0.88rem', fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--do-ink)' }}>
                                Loading 360° Profile…
                            </span>
                        </div>
                    </div>
                </main>
            </div>
        );
    }

    /* ── 404 ── */
    if (!profile) {
        return (
            <div className="admin-layout lpv-full-screen">
                <Sidebar currentNav="directory" onLogout={() => { }} />
                <main className="main-wrapper" style={{ background: 'var(--do-canvas)', overflowY: 'auto' }}>
                    <div className="do-page do-reg-page">
                        <header className="do-hero" style={{ paddingBottom: '1.75rem', marginBottom: '1.25rem' }}>
                            <div className="do-hero__left">
                                <div className="do-hero__icon"><AlertCircle size={28} /></div>
                                <div>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 4 }}>
                                        <button type="button" className="do-hero__back" onClick={() => navigate('/admin', { state: { activeTab: 'directory' } })}>
                                            <ArrowLeft size={13} /> Back to Directory
                                        </button>
                                        <span className="do-hero__eyebrow" style={{ margin: 0 }}>Learner Directory</span>
                                    </div>
                                    <h1 className="do-hero__title">Profile Not Found</h1>
                                    <p className="do-hero__sub">The requested learner profile does not exist or has been deleted.</p>
                                </div>
                            </div>
                        </header>
                    </div>
                </main>
            </div>
        );
    }

    const isVerified = profile.authStatus === 'active';
    const distinctClassesCount = new Set(learnerEnrollments.map(e => e.cohortId)).size;

    return (
        <div className="admin-layout lpv-full-screen">
            <Sidebar currentNav="directory" onLogout={() => { }} />

            <main className="main-wrapper" style={{ display: 'flex', flexDirection: 'column', width: '100%', background: 'var(--do-canvas)', overflowY: 'auto' }}>
                <div className="do-page do-reg-page">

                    {/* ── LAYER 1 · HERO (Compact, no floating card overlap) ── */}
                    <header className="do-hero" style={{ paddingBottom: '1.75rem', marginBottom: '1.25rem' }}>
                        <div className="do-hero__left">
                            <div className="do-hero__icon"><User size={28} /></div>
                            <div>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 4 }}>
                                    <button
                                        type="button"
                                        className="do-hero__back"
                                        onClick={() => navigate('/admin', { state: { activeTab: 'directory' } })}
                                    >
                                        <ArrowLeft size={13} /> Back to Master Directory
                                    </button>
                                    <span className="do-hero__eyebrow" style={{ margin: 0 }}>Student 360° Record</span>
                                </div>
                                <h1 className="do-hero__title">{profile.fullName}</h1>
                                <p className="do-hero__sub">
                                    ID: {profile.idNumber} · {profile.email}
                                </p>
                            </div>
                        </div>

                        <div className="do-hero__right">
                            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                                <span className={`do-pill ${isVerified ? 'is-ok' : 'is-warn'}`}>
                                    <CheckCircle size={12} /> {isVerified ? 'Active User' : 'Pending Invite'}
                                </span>
                                <NotificationBell />
                            </div>

                            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                                {isEditing ? (
                                    <>
                                        <button type="button" className="do-btn do-btn--hero-ghost" onClick={() => setIsEditing(false)}>
                                            <X size={13} /> Cancel
                                        </button>
                                        <button type="button" className="do-btn do-btn--accent" onClick={handleSave} disabled={saving}>
                                            {saving ? <><Loader2 size={13} className="spin" /> Saving…</> : <><Save size={13} /> Save Identity</>}
                                        </button>
                                    </>
                                ) : (
                                    <button type="button" className="do-btn do-btn--accent" onClick={() => setIsEditing(true)}>
                                        <Edit3 size={13} /> Edit Identity
                                    </button>
                                )}
                            </div>
                        </div>
                    </header>

                    {/* ── LAYER 2 · TWO-COLUMN WORKSPACE ── */}
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '1.25rem', alignItems: 'flex-start' }}>

                        {/* ══ MAIN STACK ══ */}
                        <div style={{ flex: '1 1 60%', minWidth: 340, display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>

                            {/* ── Identity & Contact ── */}
                            <section className="do-panel">
                                <div className="do-panel__head">
                                    <h3><User size={15} /> Identity & Contact</h3>
                                    {!isEditing && (
                                        <button type="button" className="do-btn do-btn--outline do-btn--xs" onClick={() => setIsEditing(true)}>
                                            <Edit3 size={11} /> Edit
                                        </button>
                                    )}
                                </div>

                                <div className="do-panel__body" style={{ display: 'flex', flexDirection: 'column', gap: '1.15rem' }}>
                                    {/* Avatar + name banner */}
                                    <div className="lpv-identity-banner" style={{ margin: 0, borderRadius: 0, border: '1px solid var(--do-line)', background: 'var(--do-canvas)' }}>
                                        <div className="lpv-avatar" style={{ borderRadius: 0, border: '2px solid var(--do-ink)' }}>
                                            {(profile as any).profilePhotoUrl ? (
                                                <img
                                                    src={(profile as any).profilePhotoUrl}
                                                    alt="Profile"
                                                    className="lpv-avatar__img"
                                                />
                                            ) : (
                                                <User size={32} className="lpv-avatar__placeholder" />
                                            )}
                                        </div>
                                        <div className="lpv-identity-banner__info">
                                            <p className="lpv-identity-banner__name" style={{ fontFamily: 'var(--font-heading)', color: 'var(--do-ink)', textTransform: 'uppercase' }}>
                                                {formData.fullName || profile.fullName}
                                            </p>
                                            <p className="lpv-identity-banner__email" style={{ color: 'var(--do-muted)' }}>{profile.email}</p>
                                        </div>
                                        <span className={`do-status ${isVerified ? 'do-t-ok' : 'do-t-warn'}`}>
                                            <CheckCircle size={11} />
                                            {isVerified ? 'Verified' : 'Pending'}
                                        </span>
                                    </div>

                                    {/* Editable fields */}
                                    <div className="lpv-grid-2">
                                        <EditField label="Full Legal Name" value={formData.fullName} icon={<User size={12} />} isEditing={isEditing} onChange={v => update('fullName', v)} />
                                        <EditField label="National ID / Passport" value={formData.idNumber} icon={<Fingerprint size={12} />} isEditing={isEditing} onChange={v => update('idNumber', v)} />
                                        <EditField label="Contact Number" value={formData.phone} icon={<Phone size={12} />} isEditing={isEditing} onChange={v => update('phone', v)} />
                                        <EditField label="Email Address" value={formData.email} icon={<Mail size={12} />} isEditing={isEditing} onChange={v => update('email', v)} />
                                        <EditField label="Date of Birth" value={formData.dateOfBirth} icon={<Calendar size={12} />} isEditing={isEditing} onChange={v => update('dateOfBirth', v)} type="date" />
                                    </div>

                                    {isEditing && (
                                        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, paddingTop: 8, borderTop: '1px solid var(--do-line-soft)' }}>
                                            <button type="button" className="do-btn do-btn--outline" onClick={() => setIsEditing(false)}>
                                                <X size={13} /> Cancel
                                            </button>
                                            <button type="button" className="do-btn do-btn--accent" onClick={handleSave} disabled={saving}>
                                                {saving
                                                    ? <><Loader2 size={13} className="spin" /> Saving…</>
                                                    : <><Save size={13} /> Save Identity</>
                                                }
                                            </button>
                                        </div>
                                    )}
                                </div>
                            </section>

                            {/* ── Technical Skills & Progression Timeline ── */}
                            <section className="do-panel" style={{ borderTopColor: 'var(--do-accent-deep)' }}>
                                <div className="do-panel__head">
                                    <h3><Code size={15} /> Technical Competencies & Growth Timeline</h3>
                                    {isEditing ? (
                                        <button
                                            type="button"
                                            className="do-btn do-btn--ink do-btn--xs"
                                            onClick={() => setShowAddSkillForm(true)}
                                        >
                                            <Plus size={12} /> Add Skill
                                        </button>
                                    ) : (
                                        <span className="do-chip">{(formData.skills || []).length} Skill{(formData.skills || []).length !== 1 ? 's' : ''}</span>
                                    )}
                                </div>

                                <div className="do-panel__body" style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                                    {/* Form to Add Skill */}
                                    {showAddSkillForm && (
                                        <div style={{ background: 'var(--do-canvas)', padding: '1rem', border: '1px solid var(--do-line)', borderLeft: '3px solid var(--do-ink)', display: 'flex', flexDirection: 'column', gap: 10 }}>
                                            <div style={{ fontFamily: 'var(--font-heading)', fontWeight: 700, fontSize: '0.72rem', letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--do-ink)' }}>
                                                Add New Skill Baseline
                                            </div>
                                            <input
                                                type="text"
                                                className="do-field"
                                                style={{ width: '100%', height: 36 }}
                                                placeholder="Skill Name (e.g. Node.js, Python, Figma)"
                                                value={newSkillName}
                                                onChange={e => setNewSkillName(e.target.value)}
                                            />
                                            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                                                <div className="do-modal__field">
                                                    <label>Initial Level (Onboard)</label>
                                                    <select value={newSkillInitial} onChange={e => setNewSkillInitial(e.target.value as CompetencyLevel)}>
                                                        {LEVEL_ORDER.map(l => <option key={l} value={l}>{l}</option>)}
                                                    </select>
                                                </div>
                                                <div className="do-modal__field">
                                                    <label>Current Level</label>
                                                    <select value={newSkillCurrent} onChange={e => setNewSkillCurrent(e.target.value as CompetencyLevel)}>
                                                        {LEVEL_ORDER.map(l => <option key={l} value={l}>{l}</option>)}
                                                    </select>
                                                </div>
                                            </div>
                                            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                                                <button type="button" className="do-btn do-btn--outline do-btn--xs" onClick={() => setShowAddSkillForm(false)}>Cancel</button>
                                                <button type="button" className="do-btn do-btn--accent do-btn--xs" onClick={handleAddSkill}>Add Skill</button>
                                            </div>
                                        </div>
                                    )}

                                    {/* Skills List with Growth Trackers */}
                                    {(formData.skills || []).length === 0 ? (
                                        <div className="do-empty" style={{ minHeight: 80 }}>
                                            No technical skills or timeline markers logged for this student.
                                        </div>
                                    ) : (
                                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
                                            {(formData.skills || []).map(skill => {
                                                const initialWeight = LEVEL_WEIGHTS[skill.initialLevel] || 25;
                                                const currentWeight = LEVEL_WEIGHTS[skill.currentLevel] || 25;
                                                const growth = currentWeight - initialWeight;
                                                const isExpanded = expandedSkillId === skill.id;

                                                return (
                                                    <div
                                                        key={skill.id}
                                                        style={{
                                                            background: 'var(--do-surface)',
                                                            border: '1px solid var(--do-line)',
                                                            borderLeft: `3px solid ${growth > 0 ? 'var(--do-accent-deep)' : 'var(--do-ink)'}`,
                                                            padding: '0.9rem 1rem'
                                                        }}
                                                    >
                                                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8, marginBottom: 8 }}>
                                                            <div>
                                                                <strong style={{ fontSize: '0.9rem', color: 'var(--do-ink)', display: 'block' }}>
                                                                    {skill.name}
                                                                </strong>
                                                                <span style={{ fontSize: '0.72rem', color: 'var(--do-muted)', fontWeight: 600 }}>
                                                                    {skill.category || 'Technical Skill'}
                                                                </span>
                                                            </div>

                                                            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                                                {growth > 0 ? (
                                                                    <span className="do-status do-t-ok">
                                                                        <TrendingUp size={11} /> +{growth}% Growth
                                                                    </span>
                                                                ) : (
                                                                    <span className="do-status do-t-neutral">
                                                                        Baseline Maintained
                                                                    </span>
                                                                )}

                                                                <button
                                                                    type="button"
                                                                    className="do-btn do-btn--outline do-btn--xs"
                                                                    style={{ padding: '0 6px' }}
                                                                    onClick={() => setExpandedSkillId(isExpanded ? null : skill.id)}
                                                                    title="Toggle Milestone History"
                                                                >
                                                                    {isExpanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                                                                </button>
                                                            </div>
                                                        </div>

                                                        {/* Dual Layer Progress Bar */}
                                                        <div>
                                                            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.72rem', fontWeight: 600, color: 'var(--do-muted)', marginBottom: 4 }}>
                                                                <span>Started: <strong style={{ color: 'var(--do-ink)' }}>{skill.initialLevel}</strong></span>
                                                                <span>Current: <strong style={{ color: growth > 0 ? 'var(--do-accent-deep)' : 'var(--do-ink)' }}>{skill.currentLevel}</strong></span>
                                                            </div>

                                                            <div style={{ position: 'relative', width: '100%', height: 8, background: 'var(--do-canvas)', border: '1px solid var(--do-line-soft)', overflow: 'hidden' }}>
                                                                <div
                                                                    style={{
                                                                        position: 'absolute', top: 0, left: 0, bottom: 0,
                                                                        width: `${initialWeight}%`,
                                                                        background: '#94a3b8',
                                                                        opacity: 0.55
                                                                    }}
                                                                    title={`Started at ${skill.initialLevel}`}
                                                                />
                                                                <div
                                                                    style={{
                                                                        position: 'absolute', top: 0, left: 0, bottom: 0,
                                                                        width: `${currentWeight}%`,
                                                                        background: growth > 0 ? 'var(--do-accent)' : 'var(--do-ink)',
                                                                        transition: 'width 0.4s ease'
                                                                    }}
                                                                    title={`Current level: ${skill.currentLevel}`}
                                                                />
                                                            </div>
                                                        </div>

                                                        {/* Quick Level Update Dropdown (Edit Mode) */}
                                                        {isEditing && (
                                                            <div style={{ marginTop: 10, paddingTop: 8, borderTop: '1px dashed var(--do-line)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                                                                <span style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--do-muted)' }}>Promote Skill Competency:</span>
                                                                <select
                                                                    className="do-field"
                                                                    style={{ height: 30, fontSize: '0.75rem', fontWeight: 700 }}
                                                                    value={skill.currentLevel}
                                                                    onChange={e => handleUpdateSkillCurrentLevel(skill.id, e.target.value as CompetencyLevel)}
                                                                >
                                                                    {LEVEL_ORDER.map((lvl, indx) => <option key={indx} value={lvl}>{lvl}</option>)}
                                                                </select>
                                                            </div>
                                                        )}

                                                        {/* EXPANDABLE TIMELINE DRAWER */}
                                                        {isExpanded && (
                                                            <div style={{ marginTop: 10, padding: 10, borderTop: '1px solid var(--do-line)', background: 'var(--do-canvas)' }}>
                                                                <div style={{ fontFamily: 'var(--font-heading)', fontSize: '0.66rem', fontWeight: 700, color: 'var(--do-ink)', textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 8, display: 'flex', alignItems: 'center', gap: 5 }}>
                                                                    <Clock size={11} color="var(--do-accent-deep)" /> Historical Milestone Logs
                                                                </div>

                                                                {(skill.history || []).length === 0 ? (
                                                                    <div style={{ fontSize: '0.75rem', color: 'var(--do-muted)' }}>No historical milestone updates recorded yet.</div>
                                                                ) : (
                                                                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                                                                        {skill.history?.map((log, lIdx) => (
                                                                            <div key={lIdx} style={{ display: 'flex', alignItems: 'flex-start', gap: 8, fontSize: '0.78rem', color: 'var(--do-ink)', background: 'var(--do-surface)', padding: '6px 10px', border: '1px solid var(--do-line)' }}>
                                                                                <Award size={13} color="var(--do-accent-deep)" style={{ flexShrink: 0, marginTop: 2 }} />
                                                                                <div style={{ flex: 1 }}>
                                                                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                                                                        <strong>{log.level}</strong>
                                                                                        <span style={{ fontSize: '0.68rem', color: 'var(--do-muted)' }}>{new Date(log.updatedAt).toLocaleDateString()}</span>
                                                                                    </div>
                                                                                    {log.note && <div style={{ fontSize: '0.72rem', color: 'var(--do-muted)', marginTop: 2 }}>{log.note}</div>}
                                                                                </div>
                                                                            </div>
                                                                        ))}
                                                                    </div>
                                                                )}
                                                            </div>
                                                        )}
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    )}
                                </div>
                            </section>

                            {/* ── QCTO Demographics ── */}
                            <section className="do-panel">
                                <div className="do-panel__head">
                                    <h3><BookOpen size={15} /> QCTO Demographics</h3>
                                    <span className="do-chip">NLRD Fields</span>
                                </div>
                                <div className="do-panel__body">
                                    <div className="lpv-grid-3">
                                        <ROField label="Equity" value={getDemo('equity', 'equityCode')} />
                                        <ROField label="Gender" value={getDemo('gender', 'genderCode')} />
                                        <ROField label="Nationality" value={getDemo('nationality', 'nationalityCode')} />
                                        <ROField label="Home Language" value={getDemo('homeLanguage', 'homeLanguageCode')} />
                                        <ROField label="City" value={getDemo('city', 'city')} />
                                        <ROField label="Province" value={getDemo('province', 'provinceCode')} />
                                        <ROField label="Employment Status" value={getDemo('employmentStatus', 'employmentStatus')} />
                                    </div>
                                </div>
                            </section>
                        </div>

                        {/* ══ ASIDE ══ */}
                        <aside style={{ flex: '1 1 32%', minWidth: 300, display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>

                            {/* Academic history overview */}
                            <div
                                className="do-panel"
                                style={{
                                    background: 'var(--do-ink)',
                                    borderTop: '3px solid var(--do-accent)',
                                    color: 'var(--do-surface)'
                                }}
                            >
                                <div className="do-panel__body" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                                    <div style={{ fontFamily: 'var(--font-heading)', fontSize: '0.66rem', textTransform: 'uppercase', letterSpacing: '0.12em', color: 'var(--do-accent)', display: 'flex', alignItems: 'center', gap: 6 }}>
                                        <History size={12} /> Academic History Overview
                                    </div>
                                    <p style={{ margin: 0, fontSize: '1.25rem', fontWeight: 700, fontFamily: 'var(--font-heading)', letterSpacing: '0.04em', textTransform: 'uppercase' }}>
                                        {learnerEnrollments.length} Total {learnerEnrollments.length === 1 ? 'Enrollment' : 'Enrollments'}
                                    </p>
                                    <span style={{ fontSize: '0.76rem', color: 'rgba(255,255,255,0.72)' }}>
                                        Across {distinctClassesCount} distinct {distinctClassesCount === 1 ? 'class' : 'classes'}
                                    </span>
                                </div>
                            </div>

                            {/* Compliance vault */}
                            <div className="do-panel">
                                <div className="do-panel__head">
                                    <h3><FileText size={15} /> Compliance Vault</h3>
                                    <span className="do-chip">3 Docs</span>
                                </div>
                                <div className="do-panel__body" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                                    <DocVaultLink label="ID Document" url={(profile as any)?.documents?.idUrl || null} />
                                    <DocVaultLink label="Highest Qualification" url={(profile as any)?.documents?.qualUrl || null} />
                                    <DocVaultLink label="Comprehensive CV" url={(profile as any)?.documents?.cvUrl || null} />
                                </div>
                            </div>

                            {/* Course enrollments */}
                            <div className="do-panel">
                                <div className="do-panel__head">
                                    <h3><GraduationCap size={15} /> Course Enrollments</h3>
                                    <span className="do-chip">{learnerEnrollments.length}</span>
                                </div>
                                <div className="do-panel__body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                                    {learnerEnrollments.map((enrollment, idx) => {
                                        const cohortObj = cohorts.find(c => c.id === enrollment.cohortId);
                                        const cohortName = cohortObj
                                            ? cohortObj.name
                                            : enrollment.cohortId === 'Unassigned'
                                                ? 'Unassigned'
                                                : 'Unknown Class';

                                        const isCompleted = enrollment.status === 'completed';
                                        const isDropped = enrollment.status === 'dropped';
                                        const tone: Tone = isCompleted ? 'ok' : isDropped ? 'crit' : 'info';

                                        return (
                                            <div
                                                key={enrollment.enrollmentId || idx}
                                                className="do-modal__subject"
                                                style={{
                                                    borderLeftColor: isCompleted ? 'var(--do-accent-deep)' : isDropped ? '#dc2626' : 'var(--do-ink)',
                                                    gap: 6
                                                }}
                                            >
                                                <strong style={{ fontSize: '0.84rem' }}>
                                                    {enrollment.qualification?.name || 'Unknown Qualification'}
                                                </strong>

                                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, fontSize: '0.73rem', color: 'var(--do-muted)' }}>
                                                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                                        <Users size={11} /> {cohortName}
                                                    </span>
                                                    {enrollment.trainingStartDate && (
                                                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                                            <Calendar size={11} /> {enrollment.trainingStartDate}
                                                        </span>
                                                    )}
                                                </div>

                                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 4, paddingTop: 6, borderTop: '1px solid var(--do-line-soft)' }}>
                                                    <span className={`do-status do-t-${tone}`}>
                                                        {isCompleted ? 'Completed' : isDropped ? 'Dropped' : 'In Progress'}
                                                    </span>
                                                    <button
                                                        type="button"
                                                        className="do-btn do-btn--outline do-btn--xs"
                                                        onClick={() => navigate(`/sor/${enrollment.enrollmentId}`)}
                                                    >
                                                        View SoR <ExternalLink size={11} />
                                                    </button>
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>
                        </aside>
                    </div>
                </div>
            </main>
        </div>
    );
};

/* ── Sub-components ─────────────────────────────────────────────────────── */

const ROField = ({
    label, value, icon,
}: { label: string; value?: string; icon?: React.ReactNode }) => (
    <div className="do-modal__subject">
        <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}>{icon}{label}</span>
        <strong style={{ color: value && value !== 'N/A' ? 'var(--do-ink)' : 'var(--do-muted)', fontWeight: value && value !== 'N/A' ? 700 : 500 }}>
            {value || '—'}
        </strong>
    </div>
);

const EditField = ({
    label, value, isEditing, onChange, icon, type = 'text',
}: {
    label: string; value?: string; isEditing: boolean;
    onChange: (val: string) => void; icon?: React.ReactNode; type?: string;
}) => {
    if (!isEditing) {
        return <ROField label={label} value={value} icon={icon} />;
    }
    return (
        <div className="do-modal__field">
            <label style={{ display: 'flex', alignItems: 'center', gap: 5 }}>{icon}{label}</label>
            <input
                type={type}
                className="do-field"
                style={{ width: '100%', height: 36 }}
                value={value || ''}
                onChange={e => onChange(e.target.value)}
            />
        </div>
    );
};

const DocVaultLink = ({ label, url }: { label: string; url?: string | null }) => (
    <a
        href={url || '#'}
        target={url ? '_blank' : '_self'}
        rel="noopener noreferrer"
        className="do-modal__subject"
        style={{
            flexDirection: 'row',
            justifyContent: 'space-between',
            alignItems: 'center',
            textDecoration: 'none',
            borderLeftColor: url ? 'var(--do-accent-deep)' : '#dc2626',
            background: url ? 'var(--do-canvas)' : '#fef2f2',
            pointerEvents: url ? 'auto' : 'none'
        }}
    >
        <strong style={{ fontSize: '0.8rem', display: 'flex', alignItems: 'center', gap: 6, color: url ? 'var(--do-ink)' : '#b91c1c' }}>
            <FileText size={13} color={url ? 'var(--do-accent-deep)' : '#dc2626'} /> {label}
        </strong>
        {url
            ? <ExternalLink size={12} color="var(--do-ink)" />
            : <AlertCircle size={12} color="#dc2626" />
        }
    </a>
);
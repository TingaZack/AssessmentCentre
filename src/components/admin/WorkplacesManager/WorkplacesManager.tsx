// src/components/admin/WorkplacesManager/WorkplacesManager.tsx

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import { collection, doc, updateDoc, setDoc, query, where, getDocs } from 'firebase/firestore';
import { db } from '../../../lib/firebase';
import * as XLSX from 'xlsx';
import {
    Building2, MapPin, User, Search, Plus, Edit2, Trash2,
    X, Briefcase, ExternalLink, Mail, Phone, UserPlus,
    AlertTriangle, Users, LinkIcon, CheckCircle, ListPlus, LayoutTemplate, UploadCloud,
    Loader2, ShieldAlert, Filter, ChevronLeft, ChevronRight
} from 'lucide-react';

import { ToastContainer, useToast } from '../../../components/common/Toast/Toast';
import { useStore, type StaffMember } from '../../../store/useStore';
import type { Employer } from '../../../types';
import { useStickyDockOffset } from '../../../hooks/useStickyDockOffset';

// Modals & Sub-views
import { EmployerModal } from './EmployerModal';
import { MentorModal } from './MentorModal';
import { EmployerFormBuilderModal } from './EmployerFormBuilderPage';

import '../../views/DashboardOverview/DashboardOverview.css';
import './WorkplacesManager.css';

const PAGE_SIZE_OPTIONS = [9, 18, 36] as const;
const DEFAULT_PAGE_SIZE = 9;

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

const WorkplaceStatCard: React.FC<{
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

export const WorkplacesManager: React.FC = () => {
    const { employers, fetchEmployers, addStaff, fetchLearners } = useStore();

    const placements = ((useStore(s => (s as any).placements) || []) as any[]);
    const fetchPlacements = (useStore(s => (s as any).fetchPlacements) || (async () => { })) as any;
    const fetchAttendanceRecords = (useStore(s => (s as any).fetchAttendanceRecords) || (async () => { })) as any;
    const fetchAttendanceLogs = (useStore(s => (s as any).fetchAttendanceLogs) || (async () => { })) as any;
    const fetchWorkplaceLogs = (useStore(s => (s as any).fetchWorkplaceLogs) || (async () => { })) as any;

    const toast = useToast();
    const fileInputRef = useRef<HTMLInputElement>(null);
    const [searchParams, setSearchParams] = useSearchParams();
    const { dockRef } = useStickyDockOffset();

    const [isInitialLoad, setIsInitialLoad] = useState(employers.length === 0);
    const [isImporting, setIsImporting] = useState(false);
    const [mentors, setMentors] = useState<StaffMember[]>([]);

    // URL-Synced Filter, Tab & Pagination States
    const activeTab = (searchParams.get('wtab') === 'pending' ? 'pending' : 'approved') as 'approved' | 'pending';
    const urlSearch = searchParams.get('wq') || '';
    const riskFilter = searchParams.get('risk') || 'all';
    const rawLimit = parseInt(searchParams.get('wlimit') || String(DEFAULT_PAGE_SIZE), 10);
    const itemsPerPage = PAGE_SIZE_OPTIONS.includes(rawLimit as any) ? rawLimit : DEFAULT_PAGE_SIZE;
    const rawPage = parseInt(searchParams.get('wpage') || '1', 10);
    const currentPage = Number.isFinite(rawPage) && rawPage >= 1 ? rawPage : 1;

    const [localSearch, setLocalSearch] = useState(urlSearch);
    const [showFormBuilder, setShowFormBuilder] = useState(false);

    // Modals State
    const [employerModalOpen, setEmployerModalOpen] = useState(false);
    const [editingEmployer, setEditingEmployer] = useState<Employer | null>(null);

    const [mentorModalOpen, setMentorModalOpen] = useState(false);
    const [editingMentor, setEditingMentor] = useState<StaffMember | null>(null);
    const [activeMentorEmpId, setActiveMentorEmpId] = useState('');

    const updateUrlParam = (key: string, value: string | number | null) => {
        const nextParams = new URLSearchParams(searchParams);
        const isDefaultLimit = key === 'wlimit' && Number(value) === DEFAULT_PAGE_SIZE;
        const isDefaultPage = key === 'wpage' && Number(value) <= 1;
        const isDefaultTab = key === 'wtab' && value === 'approved';

        if (!value || value === 'all' || isDefaultLimit || isDefaultPage || isDefaultTab) {
            nextParams.delete(key);
        } else {
            nextParams.set(key, String(value));
        }

        if (key !== 'wpage') {
            nextParams.delete('wpage');
        }

        setSearchParams(nextParams, { replace: true });
    };

    useEffect(() => {
        setLocalSearch(urlSearch);
    }, [urlSearch]);

    useEffect(() => {
        const timer = setTimeout(() => {
            if (localSearch !== urlSearch) {
                updateUrlParam('wq', localSearch || null);
            }
        }, 250);
        return () => clearTimeout(timer);
    }, [localSearch, urlSearch]);

    const handleClearFilters = () => {
        const nextParams = new URLSearchParams(searchParams);
        ['wq', 'risk', 'wpage'].forEach(k => nextParams.delete(k));
        setLocalSearch('');
        setSearchParams(nextParams, { replace: true });
    };

    // DUAL-ROLE PRESERVING FETCH LOGIC
    const fetchAllMentorsPreservingRoles = async (): Promise<StaffMember[]> => {
        const primarySnap = await getDocs(query(collection(db, 'users'), where('role', '==', 'mentor')));
        const dualRoleSnap = await getDocs(query(collection(db, 'users'), where('isMentor', '==', true)));

        const mentorMap = new Map<string, StaffMember>();
        primarySnap.docs.forEach(d => mentorMap.set(d.id, { id: d.id, ...d.data() } as StaffMember));
        dualRoleSnap.docs.forEach(d => mentorMap.set(d.id, { id: d.id, ...d.data() } as StaffMember));

        return Array.from(mentorMap.values());
    };

    const loadData = async () => {
        try {
            await Promise.all([
                fetchEmployers(),
                fetchLearners(),
                fetchPlacements(),
                fetchAttendanceRecords(),
                fetchAttendanceLogs(),
                fetchWorkplaceLogs()
            ]);

            const fetchedMentors = await fetchAllMentorsPreservingRoles();
            setMentors(fetchedMentors);
        } catch {
            toast.error('Failed to load workplace tracking data.');
        } finally {
            setIsInitialLoad(false);
        }
    };

    useEffect(() => { loadData(); }, []);

    const refreshMentors = async () => {
        const fetchedMentors = await fetchAllMentorsPreservingRoles();
        setMentors(fetchedMentors);
    };

    const handleCopyPublicLink = () => {
        const url = `${window.location.origin}/apply/host-learners`;
        navigator.clipboard.writeText(url);
        toast.success('Public Application Link copied to clipboard!');
    };

    const handleArchiveEmployer = async (id: string, name: string) => {
        if (!window.confirm(`Archive ${name}? Assigned mentors and learners will remain linked.`)) return;
        try {
            await updateDoc(doc(db, 'employers', id), { status: 'archived' });
            toast.info(`${name} archived.`);
            await fetchEmployers();
        } catch { toast.error('Failed to archive partner.'); }
    };

    const handleApproveEmployer = async (id: string, name: string) => {
        if (!window.confirm(`Approve ${name} as a Host Employer Partner?`)) return;
        try {
            await updateDoc(doc(db, 'employers', id), { status: 'active' });
            toast.success(`${name} approved successfully!`);
            await fetchEmployers();
        } catch { toast.error('Failed to approve partner.'); }
    };

    const handleArchiveMentor = async (id: string, name: string) => {
        if (!window.confirm(`Remove mentor access for ${name}?`)) return;
        try {
            await updateDoc(doc(db, 'users', id), { status: 'archived', isMentor: false });
            setMentors(p => p.filter(m => m.id !== id));
            toast.info('Mentor access removed.');
        } catch { toast.error('Failed to remove mentor.'); }
    };

    const openEmployerModal = (emp?: Employer) => {
        setEditingEmployer(emp || null);
        setEmployerModalOpen(true);
    };

    const openMentorModal = (empId: string, mentor?: StaffMember) => {
        setActiveMentorEmpId(empId);
        setEditingMentor(mentor || null);
        setMentorModalOpen(true);
    };

    const handleViewCompanyInsights = (company: Employer) => {
        const event = new CustomEvent('openCompanyInsights', { detail: company });
        window.dispatchEvent(event);
    };

    // BULK IMPORT EXCEL/CSV LOGIC
    const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;

        setIsImporting(true);
        const reader = new FileReader();

        reader.onload = async (event) => {
            try {
                const data = new Uint8Array(event.target?.result as ArrayBuffer);
                const workbook = XLSX.read(data, { type: 'array' });
                const firstSheetName = workbook.SheetNames[0];
                const worksheet = workbook.Sheets[firstSheetName];

                const rows = XLSX.utils.sheet_to_json(worksheet, { defval: "" }) as Record<string, any>[];
                let importCount = 0;

                for (const row of rows) {
                    const getVal = (keywords: string[]) => {
                        const key = Object.keys(row).find(k => keywords.some(kw => k.toLowerCase().includes(kw)));
                        return key ? String(row[key]).trim() : "";
                    };

                    const companyName = getVal(['company', 'organisation', 'business', 'employer']);
                    if (!companyName) continue;

                    const contactName = getVal(['contact', 'person', 'name', 'representative']);
                    const contactEmail = getVal(['email', 'e-mail']);
                    const contactPhone = getVal(['phone', 'mobile', 'cell', 'tel']);
                    const physicalAddress = getVal(['address', 'location', 'physical']);
                    const regNumber = getVal(['registration', 'cipc', 'reg']);

                    const newEmployer = {
                        name: companyName,
                        contactPerson: contactName || "TBC",
                        contactEmail: contactEmail || "",
                        contactPhone: contactPhone || "",
                        physicalAddress: physicalAddress || "",
                        registrationNumber: regNumber || "",
                        status: 'active',
                        internCapacity: 1,
                        mlabTier: 'Tier 2 (Established SME)',
                        mlabRiskRating: 'Medium',
                        internalNotes: 'Bulk imported via spreadsheet.',
                        createdAt: new Date().toISOString()
                    };

                    const ref = doc(collection(db, 'employers'));
                    await setDoc(ref, { ...newEmployer, id: ref.id });
                    importCount++;
                }

                toast.success(`Successfully imported ${importCount} Employer Partners!`);
                await fetchEmployers();
            } catch (err) {
                console.error("Import Error", err);
                toast.error("Failed to parse file. Ensure it is a valid CSV or Excel document with a 'Company Name' column.");
            } finally {
                setIsImporting(false);
                if (fileInputRef.current) fileInputRef.current.value = "";
            }
        };

        reader.readAsArrayBuffer(file);
    };

    const allNonArchivedEmployers = useMemo(
        () => employers.filter(emp => emp.status !== 'archived'),
        [employers]
    );

    const totalApprovedCount = useMemo(
        () => allNonArchivedEmployers.filter(emp => emp.status === 'active' || emp.status === 'Approved').length,
        [allNonArchivedEmployers]
    );

    const totalPendingCount = useMemo(
        () => allNonArchivedEmployers.filter(emp => emp.status === 'Pending Review').length,
        [allNonArchivedEmployers]
    );

    const ecosystemMetrics = useMemo(() => {
        const approved = allNonArchivedEmployers.filter(emp => emp.status === 'active' || emp.status === 'Approved');
        let totalCapacity = 0;
        let highRiskCount = 0;

        approved.forEach(emp => {
            totalCapacity += ((emp as any).internCapacity || 1);
            const rating = (emp as any).mlabRiskRating;
            if (rating === 'High' || rating === 'Critical') {
                highRiskCount++;
            }
        });

        const activePlacementsCount = placements.filter(p => p.status === 'active').length;
        const occupancyPct = totalCapacity > 0
            ? Math.min(100, Math.round((activePlacementsCount / totalCapacity) * 100))
            : 0;
        const lowRiskPct = approved.length > 0
            ? Math.round(((approved.length - highRiskCount) / approved.length) * 100)
            : 100;

        return {
            approvedCount: approved.length,
            totalCapacity,
            activePlacementsCount,
            occupancyPct,
            highRiskCount,
            lowRiskPct
        };
    }, [allNonArchivedEmployers, placements]);

    const filteredEmployers = useMemo(() => {
        const q = urlSearch.toLowerCase().trim();

        return allNonArchivedEmployers.filter(emp => {
            const isApproved = emp.status === 'active' || emp.status === 'Approved';
            const isPending = emp.status === 'Pending Review';

            if (activeTab === 'approved' && !isApproved) return false;
            if (activeTab === 'pending' && !isPending) return false;

            if (activeTab === 'approved' && riskFilter !== 'all') {
                const rating = ((emp as any).mlabRiskRating || 'Pending').toLowerCase();
                if (riskFilter === 'high' && rating !== 'high' && rating !== 'critical') return false;
                if (riskFilter === 'medium' && rating !== 'medium') return false;
                if (riskFilter === 'low' && rating !== 'low') return false;
            }

            if (q) {
                const matchesName = emp.name.toLowerCase().includes(q);
                const matchesContact = (emp.contactPerson || '').toLowerCase().includes(q);
                const matchesAddress = (emp.physicalAddress || '').toLowerCase().includes(q);
                if (!matchesName && !matchesContact && !matchesAddress) return false;
            }

            return true;
        });
    }, [allNonArchivedEmployers, activeTab, riskFilter, urlSearch]);

    // Pagination
    const totalPages = Math.max(1, Math.ceil(filteredEmployers.length / itemsPerPage));
    const safePage = Math.min(currentPage, totalPages);

    useEffect(() => {
        if (currentPage > totalPages && filteredEmployers.length > 0) {
            updateUrlParam('wpage', totalPages);
        }
    }, [currentPage, totalPages, filteredEmployers.length]);

    const paginatedEmployers = useMemo(() => {
        const startIdx = (safePage - 1) * itemsPerPage;
        return filteredEmployers.slice(startIdx, startIdx + itemsPerPage);
    }, [filteredEmployers, safePage, itemsPerPage]);

    const rangeStart = filteredEmployers.length === 0 ? 0 : (safePage - 1) * itemsPerPage + 1;
    const rangeEnd = Math.min(safePage * itemsPerPage, filteredEmployers.length);
    const hasActiveFilters = urlSearch !== '' || riskFilter !== 'all';

    return (
        <div className="do-page do-reg-page" style={{ padding: 0 }}>
            <ToastContainer toasts={toast.toasts} onClose={toast.closeToast} />

            <input
                type="file"
                accept=".csv, application/vnd.openxmlformats-officedocument.spreadsheetml.sheet, application/vnd.ms-excel"
                ref={fileInputRef}
                onChange={handleFileUpload}
                style={{ display: 'none' }}
            />

            {/* MODALS */}
            {employerModalOpen && (
                <EmployerModal
                    editing={editingEmployer}
                    onClose={() => setEmployerModalOpen(false)}
                    onSaved={fetchEmployers}
                />
            )}
            {mentorModalOpen && (
                <MentorModal
                    editing={editingMentor}
                    employerId={activeMentorEmpId}
                    onClose={() => setMentorModalOpen(false)}
                    onSaved={refreshMentors}
                    addStaff={addStaff}
                />
            )}
            {showFormBuilder && (
                <EmployerFormBuilderModal onClose={() => setShowFormBuilder(false)} />
            )}

            {/* ── LAYER 1 · HERO ── */}
            <header className="do-hero">
                <div className="do-hero__left">
                    <div className="do-hero__icon"><Building2 size={28} /></div>
                    <div>
                        <span className="do-hero__eyebrow">Workplace & Support · Host Network</span>
                        <h1 className="do-hero__title">Employer Partner Ecosystem</h1>
                        <p className="do-hero__sub">
                            Manage approved host companies, inbound partner applications, mentors, and intern seat capacity.
                        </p>
                    </div>
                </div>

                <div className="do-hero__right">
                    <span className={`do-pill ${totalPendingCount > 0 ? 'is-warn' : 'is-ok'}`}>
                        {totalPendingCount > 0
                            ? <><ListPlus size={12} /> {totalPendingCount} Pending Application{totalPendingCount !== 1 ? 's' : ''}</>
                            : <><CheckCircle size={12} /> {ecosystemMetrics.approvedCount} Approved Host Partner{ecosystemMetrics.approvedCount !== 1 ? 's' : ''}</>}
                    </span>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <button
                            type="button"
                            className="do-btn do-btn--hero-ghost"
                            onClick={handleCopyPublicLink}
                            disabled={isImporting}
                        >
                            <LinkIcon size={13} /> Public Link
                        </button>

                        <button
                            type="button"
                            className="do-btn do-btn--hero-ghost"
                            onClick={() => setShowFormBuilder(true)}
                            disabled={isImporting}
                        >
                            <LayoutTemplate size={13} /> Form Builder
                        </button>

                        <button
                            type="button"
                            className="do-btn do-btn--hero-ghost"
                            onClick={() => fileInputRef.current?.click()}
                            disabled={isImporting}
                        >
                            {isImporting ? <Loader2 size={13} className="spin" /> : <UploadCloud size={13} />}
                            {isImporting ? 'Importing…' : 'Bulk Import'}
                        </button>

                        <button
                            type="button"
                            className="do-btn do-btn--accent"
                            onClick={() => openEmployerModal()}
                            disabled={isImporting}
                        >
                            <Plus size={14} /> Add Partner
                        </button>
                    </div>
                </div>
            </header>

            {/* ── LAYER 2 · FLOATING KPI CARDS ── */}
            <section className="do-actions" aria-label="Host Ecosystem Metrics">
                <WorkplaceStatCard
                    index={0}
                    tone="info"
                    icon={<Building2 size={18} />}
                    label="Approved Partners"
                    status={`${totalPendingCount} pending`}
                    value={ecosystemMetrics.approvedCount}
                    pct={100}
                    ofText="verified hosts"
                    hint={`${mentors.filter(m => m.status !== 'archived').length} active workplace mentors linked`}
                    onClick={() => updateUrlParam('wtab', 'approved')}
                />
                <WorkplaceStatCard
                    index={1}
                    tone="ok"
                    icon={<Users size={18} />}
                    label="Network Capacity"
                    status={`${ecosystemMetrics.occupancyPct}% utilized`}
                    value={ecosystemMetrics.activePlacementsCount}
                    pct={ecosystemMetrics.occupancyPct}
                    ofText={`of ${ecosystemMetrics.totalCapacity} seats`}
                    hint={`${Math.max(ecosystemMetrics.totalCapacity - ecosystemMetrics.activePlacementsCount, 0)} open seats available for placement`}
                />
                <WorkplaceStatCard
                    index={2}
                    tone={ecosystemMetrics.highRiskCount > 0 ? 'crit' : 'ok'}
                    icon={<ShieldAlert size={18} />}
                    label="High-Risk Workplaces"
                    status={ecosystemMetrics.highRiskCount > 0 ? 'Audit attention' : 'Compliant'}
                    value={ecosystemMetrics.highRiskCount}
                    pct={ecosystemMetrics.lowRiskPct}
                    ofText="flagged hosts"
                    hint="Click to filter high/critical risk partners"
                    onClick={() => {
                        updateUrlParam('wtab', 'approved');
                        updateUrlParam('risk', riskFilter === 'high' ? 'all' : 'high');
                    }}
                />
            </section>

            {/* ── LAYER 3 · STICKY CONTROL DOCK (Tabs + Search & Risk Filters) ── */}
            <div ref={dockRef} className="do-sticky-dock">
                <div className="do-att-tabs" role="tablist">
                    <button
                        type="button"
                        className={`do-att-tab ${activeTab === 'approved' ? 'is-active' : ''}`}
                        onClick={() => updateUrlParam('wtab', 'approved')}
                    >
                        <Building2 size={14} /> Approved Partners <span className="do-chip">{totalApprovedCount}</span>
                    </button>
                    <button
                        type="button"
                        className={`do-att-tab ${activeTab === 'pending' ? 'is-active' : ''}`}
                        onClick={() => updateUrlParam('wtab', 'pending')}
                    >
                        <ListPlus size={14} /> Pending Applications
                        {totalPendingCount > 0 ? (
                            <span className="do-att-badge">{totalPendingCount}</span>
                        ) : (
                            <span className="do-chip">0</span>
                        )}
                    </button>
                </div>

                <div className="do-toolbar">
                    <div className="do-toolbar__left" style={{ flex: 1 }}>
                        <div className="do-field" style={{ flex: '1 1 240px', maxWidth: 360 }}>
                            <Search size={14} />
                            <input
                                type="text"
                                placeholder="Search company, contact or address…"
                                value={localSearch}
                                onChange={e => setLocalSearch(e.target.value)}
                                style={{ width: '100%' }}
                            />
                            {localSearch && (
                                <button
                                    type="button"
                                    onClick={() => updateUrlParam('wq', null)}
                                    aria-label="Clear search"
                                    style={{ background: 'none', border: 'none', cursor: 'pointer', display: 'flex', padding: 0 }}
                                >
                                    <X size={13} color="var(--do-muted)" />
                                </button>
                            )}
                        </div>

                        {activeTab === 'approved' && (
                            <div className="do-field">
                                <Filter size={13} />
                                <span>Risk Rating:</span>
                                <select value={riskFilter} onChange={e => updateUrlParam('risk', e.target.value)}>
                                    <option value="all">All Risk Levels</option>
                                    <option value="low">Low Risk</option>
                                    <option value="medium">Medium Risk</option>
                                    <option value="high">High / Critical Risk</option>
                                </select>
                            </div>
                        )}
                    </div>

                    <div className="do-toolbar__right">
                        {hasActiveFilters && (
                            <button type="button" className="do-btn do-btn--crit" onClick={handleClearFilters}>
                                <X size={13} /> Clear
                            </button>
                        )}

                        <div className="do-field">
                            <span>Per page:</span>
                            <select
                                value={itemsPerPage}
                                onChange={e => updateUrlParam('wlimit', Number(e.target.value))}
                                aria-label="Partners per page"
                            >
                                {PAGE_SIZE_OPTIONS.map(opt => (
                                    <option key={opt} value={opt}>{opt}</option>
                                ))}
                            </select>
                        </div>

                        <span className="do-chip">
                            {filteredEmployers.length} {activeTab === 'pending' ? 'Application' : 'Partner'}{filteredEmployers.length !== 1 ? 's' : ''}
                        </span>
                    </div>
                </div>
            </div>

            {/* ── LAYER 4 · HOST PARTNER CARDS GRID ── */}
            <div style={{ marginTop: '1.25rem' }}>
                {isInitialLoad ? (
                    <div className="do-panel">
                        <div className="do-empty" style={{ flexDirection: 'column', gap: '0.75rem', padding: '3rem' }}>
                            <Loader2 size={28} className="spin" color="var(--do-ink)" />
                            <span>Loading Ecosystem Blueprint…</span>
                        </div>
                    </div>
                ) : paginatedEmployers.length === 0 ? (
                    <div className="do-panel">
                        <div className="do-empty" style={{ flexDirection: 'column', gap: '0.75rem', padding: '3.5rem 1.5rem' }}>
                            {activeTab === 'pending' ? <ListPlus size={38} color="var(--do-ink)" /> : <Building2 size={38} color="var(--do-ink)" />}
                            <strong style={{ fontFamily: 'var(--font-heading)', fontSize: '0.95rem', letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--do-ink)', fontStyle: 'normal' }}>
                                {hasActiveFilters ? 'No Results Found' : activeTab === 'pending' ? 'No Pending Applications' : 'No Approved Partners'}
                            </strong>
                            <span style={{ maxWidth: '52ch' }}>
                                {hasActiveFilters
                                    ? 'Try adjusting your search query or risk rating filter.'
                                    : activeTab === 'pending'
                                        ? 'Share your public application link to start receiving inbound host company applications.'
                                        : 'Onboard your first host company to unlock the placement matchmaking engine.'}
                            </span>
                            {hasActiveFilters && (
                                <button type="button" className="do-btn do-btn--outline" onClick={handleClearFilters}>
                                    Clear Filters
                                </button>
                            )}
                        </div>
                    </div>
                ) : (
                    <>
                        <div
                            style={{
                                display: 'grid',
                                width: '100%',
                                gridTemplateColumns: 'repeat(auto-fill, minmax(360px, 1fr))',
                                gap: '1.25rem'
                            }}
                        >
                            {paginatedEmployers.map(emp => {
                                const isPending = emp.status === 'Pending Review';

                                const companyMentors = isPending ? [] : mentors.filter(m => m.employerId === emp.id && m.status !== 'archived');
                                const companyPlacements = isPending ? [] : placements.filter(p => p.employerId === emp.id);
                                const activePlacements = isPending ? [] : companyPlacements.filter(p => p.status === 'active');

                                const internCapacity = (emp as any).internCapacity || 1;
                                const isOverCapacity = activePlacements.length > internCapacity;
                                const riskRating = (emp as any).mlabRiskRating || 'Pending';
                                const capacityPct = Math.min(100, Math.round((activePlacements.length / internCapacity) * 100));

                                const cardTone: Tone = isPending
                                    ? 'warn'
                                    : riskRating === 'High' || riskRating === 'Critical'
                                        ? 'crit'
                                        : riskRating === 'Medium'
                                            ? 'warn'
                                            : 'info';

                                return (
                                    <div
                                        key={emp.id}
                                        className={`do-panel ${cardTone}`}
                                        style={{
                                            borderTop: '3px solid var(--t)',
                                            display: 'flex',
                                            flexDirection: 'column',
                                            justifyContent: 'space-between'
                                        }}
                                    >
                                        <div>
                                            {/* Card Header */}
                                            <div className="do-panel__head" style={{ alignItems: 'flex-start', gap: 10 }}>
                                                <div className="do-reg-learner" style={{ minWidth: 0, flex: 1 }}>
                                                    <span className="do-reg-avatar">
                                                        {emp.name.charAt(0).toUpperCase()}
                                                    </span>
                                                    <div className="do-reg-learner__meta" style={{ minWidth: 0 }}>
                                                        <strong title={emp.name}>{emp.name}</strong>
                                                        <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', marginTop: 3 }}>
                                                            {isPending ? (
                                                                <span className="do-status do-t-warn">New Application</span>
                                                            ) : (
                                                                <>
                                                                    <span className="do-chip" style={{ padding: '1px 6px', fontSize: '0.58rem' }}>
                                                                        {(emp as any).mlabTier || 'Tier 2 SME'}
                                                                    </span>
                                                                    <span
                                                                        className={`do-status ${riskRating === 'Low' ? 'do-t-ok' : riskRating === 'Medium' ? 'do-t-warn' : 'do-t-crit'}`}
                                                                        style={{ padding: '1px 6px', fontSize: '0.58rem' }}
                                                                    >
                                                                        {riskRating} Risk
                                                                    </span>
                                                                </>
                                                            )}
                                                        </div>
                                                    </div>
                                                </div>

                                                <div className="do-act-row" style={{ flexShrink: 0 }}>
                                                    {!isPending && (
                                                        <button
                                                            type="button"
                                                            onClick={() => handleViewCompanyInsights(emp)}
                                                            className="do-btn do-btn--accent"
                                                            title="View Company Insights & Ledger"
                                                        >
                                                            <Briefcase size={12} /> Insights
                                                        </button>
                                                    )}
                                                    {!isPending && (
                                                        <button
                                                            type="button"
                                                            className="do-btn do-btn--outline"
                                                            onClick={() => openEmployerModal(emp)}
                                                            title="Edit Profile"
                                                        >
                                                            <Edit2 size={12} />
                                                        </button>
                                                    )}
                                                    <button
                                                        type="button"
                                                        className="do-btn do-btn--crit"
                                                        onClick={() => handleArchiveEmployer(emp.id, emp.name)}
                                                        title="Archive / Reject"
                                                    >
                                                        <Trash2 size={12} />
                                                    </button>
                                                </div>
                                            </div>

                                            {/* Body: Address & Contact Details */}
                                            <div className="do-panel__body" style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
                                                <div className="do-cell-stack">
                                                    <span className="do-cell-stack__sub" style={{ whiteSpace: 'normal', lineHeight: 1.4 }}>
                                                        <MapPin size={12} color="var(--do-accent-deep)" style={{ flexShrink: 0 }} />
                                                        <span>{emp.physicalAddress || 'No address on record'}</span>
                                                        {emp.lat && emp.lng && (
                                                            <button
                                                                type="button"
                                                                className="do-btn do-btn--outline do-btn--xs"
                                                                style={{ height: 20, padding: '0 5px', marginLeft: 4 }}
                                                                onClick={() => window.open(`https://www.google.com/maps?q=${emp.lat},${emp.lng}`, '_blank', 'noopener')}
                                                                title="Open in Google Maps"
                                                            >
                                                                <ExternalLink size={10} />
                                                            </button>
                                                        )}
                                                    </span>
                                                </div>

                                                <div
                                                    style={{
                                                        display: 'flex',
                                                        flexDirection: 'column',
                                                        gap: 5,
                                                        padding: '0.65rem 0.85rem',
                                                        background: 'var(--do-canvas)',
                                                        border: '1px solid var(--do-line)',
                                                        borderLeft: '3px solid var(--do-ink)',
                                                        fontSize: '0.78rem'
                                                    }}
                                                >
                                                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700, color: 'var(--do-ink)' }}>
                                                        <User size={12} color="var(--do-muted)" />
                                                        <span>{emp.contactPerson || 'TBC'}</span>
                                                    </div>
                                                    {emp.contactEmail && (
                                                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--do-muted)' }}>
                                                            <Mail size={12} />
                                                            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{emp.contactEmail}</span>
                                                        </div>
                                                    )}
                                                    {emp.contactPhone && (
                                                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--do-muted)' }}>
                                                            <Phone size={12} />
                                                            <span>{emp.contactPhone}</span>
                                                        </div>
                                                    )}
                                                </div>

                                                {!isPending && (
                                                    <>
                                                        {/* Capacity Meter */}
                                                        <div
                                                            className={isOverCapacity ? 'do-t-crit' : 'do-t-ok'}
                                                            style={{
                                                                padding: '0.75rem 0.9rem',
                                                                background: isOverCapacity ? '#fef2f2' : 'var(--do-canvas)',
                                                                border: `1px solid ${isOverCapacity ? '#fca5a5' : 'var(--do-line)'}`,
                                                                borderLeft: `3px solid ${isOverCapacity ? '#dc2626' : 'var(--do-accent-deep)'}`
                                                            }}
                                                        >
                                                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                                                                <span style={{ fontFamily: 'var(--font-heading)', fontSize: '0.66rem', fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase', color: isOverCapacity ? '#b91c1c' : 'var(--do-ink)' }}>
                                                                    Active Placements
                                                                </span>
                                                                {companyPlacements.length > 0 && (
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => handleViewCompanyInsights(emp)}
                                                                        style={{ background: 'none', border: 'none', color: 'var(--do-ink)', fontFamily: 'var(--font-heading)', fontSize: '0.64rem', fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', cursor: 'pointer', padding: 0 }}
                                                                    >
                                                                        View Ledger →
                                                                    </button>
                                                                )}
                                                            </div>

                                                            <div style={{ display: 'flex', alignItems: 'baseline', gap: 6, marginBottom: 6 }}>
                                                                <strong style={{ fontFamily: 'var(--font-heading)', fontSize: '1.35rem', color: isOverCapacity ? '#dc2626' : 'var(--do-ink)' }}>
                                                                    {activePlacements.length}
                                                                </strong>
                                                                <span style={{ fontSize: '0.74rem', color: 'var(--do-muted)' }}>
                                                                    / {internCapacity} Max Capacity
                                                                </span>
                                                            </div>

                                                            <div className="do-bar">
                                                                <span style={{ width: `${capacityPct}%`, background: isOverCapacity ? '#dc2626' : 'var(--do-accent)' }} />
                                                            </div>

                                                            {isOverCapacity && (
                                                                <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 6, fontSize: '0.7rem', fontWeight: 700, color: '#b91c1c' }}>
                                                                    <AlertTriangle size={11} /> Overcapacity Warning
                                                                </div>
                                                            )}
                                                        </div>

                                                        {/* Workplace Mentors */}
                                                        <div>
                                                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                                                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontFamily: 'var(--font-heading)', fontSize: '0.68rem', fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase', color: 'var(--do-ink)' }}>
                                                                    <Users size={12} color="var(--do-accent-deep)" />
                                                                    Workplace Mentors
                                                                    <span className="do-chip" style={{ padding: '1px 6px', fontSize: '0.6rem' }}>{companyMentors.length}</span>
                                                                </span>
                                                                <button
                                                                    type="button"
                                                                    className="do-btn do-btn--outline do-btn--xs"
                                                                    onClick={() => openMentorModal(emp.id)}
                                                                >
                                                                    <UserPlus size={11} /> Add
                                                                </button>
                                                            </div>

                                                            {companyMentors.length === 0 ? (
                                                                <div style={{ padding: '0.65rem', background: 'var(--do-canvas)', border: '1px dashed var(--do-line)', fontSize: '0.75rem', fontStyle: 'italic', color: 'var(--do-muted)', textAlign: 'center' }}>
                                                                    No mentors assigned yet. Add a mentor before placing learners.
                                                                </div>
                                                            ) : (
                                                                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                                                                    {companyMentors.map(mentor => {
                                                                        const mentorLoad = activePlacements.filter(p => p.mentorId === mentor.id).length;
                                                                        const isOverloaded = mentorLoad >= 5;

                                                                        return (
                                                                            <div
                                                                                key={mentor.id}
                                                                                className={isOverloaded ? 'do-t-crit' : 'do-t-info'}
                                                                                style={{
                                                                                    display: 'flex',
                                                                                    alignItems: 'center',
                                                                                    justifyContent: 'space-between',
                                                                                    gap: 8,
                                                                                    padding: '6px 10px',
                                                                                    background: 'var(--do-canvas)',
                                                                                    border: '1px solid var(--do-line)',
                                                                                    borderLeft: `3px solid ${isOverloaded ? '#dc2626' : 'var(--do-ink)'}`
                                                                                }}
                                                                            >
                                                                                <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                                                                                    <span className="do-reg-avatar" style={{ width: 28, height: 28, fontSize: '0.75rem' }}>
                                                                                        {mentor.fullName.charAt(0).toUpperCase()}
                                                                                    </span>
                                                                                    <div style={{ minWidth: 0 }}>
                                                                                        <div style={{ fontSize: '0.8rem', fontWeight: 700, color: 'var(--do-ink)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                                                                            {mentor.fullName}
                                                                                        </div>
                                                                                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.68rem', color: isOverloaded ? '#dc2626' : 'var(--do-muted)', fontWeight: isOverloaded ? 700 : 500 }}>
                                                                                            <span>Supervising: {mentorLoad} Intern(s)</span>
                                                                                            {isOverloaded && (
                                                                                                <span className="do-status do-t-crit" style={{ padding: '0 4px', fontSize: '0.55rem' }}>
                                                                                                    RATIO HIGH
                                                                                                </span>
                                                                                            )}
                                                                                        </div>
                                                                                    </div>
                                                                                </div>

                                                                                <div className="do-act-row">
                                                                                    <button
                                                                                        type="button"
                                                                                        className="do-btn do-btn--outline do-btn--xs"
                                                                                        onClick={() => openMentorModal(emp.id, mentor)}
                                                                                        title="Edit mentor"
                                                                                    >
                                                                                        <Edit2 size={11} />
                                                                                    </button>
                                                                                    <button
                                                                                        type="button"
                                                                                        className="do-btn do-btn--crit do-btn--xs"
                                                                                        onClick={() => handleArchiveMentor(mentor.id, mentor.fullName)}
                                                                                        title="Remove mentor"
                                                                                    >
                                                                                        <Trash2 size={11} />
                                                                                    </button>
                                                                                </div>
                                                                            </div>
                                                                        );
                                                                    })}
                                                                </div>
                                                            )}
                                                        </div>
                                                    </>
                                                )}
                                            </div>
                                        </div>

                                        {/* Footer for Pending Applications */}
                                        {isPending && (
                                            <div
                                                style={{
                                                    display: 'flex',
                                                    gap: 8,
                                                    padding: '0.75rem 1.25rem',
                                                    background: 'var(--do-canvas)',
                                                    borderTop: '1px solid var(--do-line)'
                                                }}
                                            >
                                                <button
                                                    type="button"
                                                    className="do-btn do-btn--accent"
                                                    style={{ flex: 1, justifyContent: 'center' }}
                                                    onClick={() => handleApproveEmployer(emp.id, emp.name)}
                                                >
                                                    <CheckCircle size={13} /> Approve
                                                </button>
                                                <button
                                                    type="button"
                                                    className="do-btn do-btn--outline"
                                                    style={{ flex: 1, justifyContent: 'center' }}
                                                    onClick={() => openEmployerModal(emp)}
                                                >
                                                    <Search size={13} /> Review Data
                                                </button>
                                            </div>
                                        )}
                                    </div>
                                );
                            })}
                        </div>

                        {/* ── PAGINATION BAR ── */}
                        {filteredEmployers.length > 0 && (
                            <div className="do-panel" style={{ marginTop: '1.25rem' }}>
                                <div className="do-pagination" style={{ borderTop: 'none' }}>
                                    <span>
                                        Showing <strong>{rangeStart}</strong>–<strong>{rangeEnd}</strong> of <strong>{filteredEmployers.length}</strong> {activeTab === 'pending' ? 'application' : 'partner'}{filteredEmployers.length !== 1 ? 's' : ''}
                                    </span>

                                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                        <div className="do-field" style={{ height: 32 }}>
                                            <span>Per page:</span>
                                            <select
                                                value={itemsPerPage}
                                                onChange={e => updateUrlParam('wlimit', Number(e.target.value))}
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
                                            onClick={() => updateUrlParam('wpage', safePage - 1)}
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
                                            onClick={() => updateUrlParam('wpage', safePage + 1)}
                                            disabled={safePage >= totalPages}
                                        >
                                            Next <ChevronRight size={14} />
                                        </button>
                                    </div>
                                </div>
                            </div>
                        )}
                    </>
                )}
            </div>
        </div>
    );
};
// src/components/admin/PlacementsDashboard/PlacementsDashboard.tsx

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useSearchParams } from 'react-router-dom';
import { doc, updateDoc, deleteDoc } from 'firebase/firestore';
import {
    Briefcase, Search, Plus, AlertTriangle,
    CheckCircle, Clock, Building2, User, FileText,
    MoreVertical, Edit, X, DownloadCloud, AlertCircle,
    ShieldAlert, Trash2, FileSpreadsheet, ShieldCheck,
    Coins, Landmark, Layers, Users, ChevronDown, ChevronUp,
    Calendar, Award, Filter
} from 'lucide-react';
import moment from 'moment';
import * as XLSX from 'xlsx';

import { db } from '../../../lib/firebase';
import { useStore, type StaffMember } from '../../../store/useStore';
import type { DashboardLearner, Employer, PlacementContract } from '../../../types';
import { useToast, ToastContainer } from '../../common/Toast/Toast';
import Loader from '../../common/Loader/Loader';
import { useStickyDockOffset } from '../../../hooks/useStickyDockOffset';

import type { EnrichedPlacement } from '../WorkplacesManager/CompanyInsightsView/CompanyInsightsView';
import MentorModal from '../WorkplacesManager/MentorModal';
import { PlacementMasterModal } from '../WorkplacesManager/CompanyInsightsView/PlacementMasterModal';

import '../../views/DashboardOverview/DashboardOverview.css';

/* ─── INTERFACES & DESIGN SYSTEM HELPERS ─────────────────────────────────── */

export interface UploadedEvidence {
    url: string;
    uploadedAt: string;
    fileName: string;
    uploadedByUid?: string;
    uploadedByName?: string;
    isLinked?: boolean;
    linkedAt?: string;
    history?: UploadedEvidence[];
}

type EnrichedPlacementWithMeta = EnrichedPlacement & {
    secondaryMentorNames?: string[];
    resolvedFramework?: 'SFIA 9' | 'QCTO / SETA' | 'General';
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

const PlacementStatCard: React.FC<{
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

/* ─── ETI BREAKDOWN MODAL ────────────────────────────────────────────────── */
const EtiBreakdownModal: React.FC<{
    learner: EnrichedPlacement;
    onClose: () => void;
}> = ({ learner, onClose }) => {
    const formatCurrency = (val: number) =>
        new Intl.NumberFormat('en-ZA', { style: 'currency', currency: 'ZAR', maximumFractionDigits: 0 }).format(val);

    const wage = Number(learner.stipendAmount) || 0;
    const eti = learner.etiMonthlyValue;
    const annualEti = eti * 12;

    let mathString = '';
    if (wage < 2500) {
        mathString = `${formatCurrency(wage)} (Stipend) × 60% = ${formatCurrency(eti)}/mo`;
    } else if (wage >= 2500 && wage <= 5499) {
        mathString = `${formatCurrency(wage)} falls in Bracket 2 → Maximized Claim = ${formatCurrency(eti)}/mo`;
    } else if (wage >= 5500 && wage < 7500) {
        mathString = `R1,500 - (75% × (${formatCurrency(wage)} - R5,500)) = ${formatCurrency(eti)}/mo`;
    } else {
        mathString = `Stipend exceeds R7,500 upper limit. ETI Claim = R0`;
    }

    return createPortal(
        <div className="do-page do-modal-overlay" onClick={onClose}>
            <div className="do-modal do-t-ok" onClick={e => e.stopPropagation()} style={{ maxWidth: 480 }}>
                <div className="do-modal__head">
                    <div className="do-card__icon"><Landmark size={18} /></div>
                    <div className="do-modal__titles">
                        <h2>SARS ETI Tax Rebate Audit</h2>
                        <p>Calculated for {learner.learnerName}</p>
                    </div>
                    <button type="button" className="do-modal__close" onClick={onClose}>
                        <X size={16} />
                    </button>
                </div>

                <div className="do-modal__body">
                    <div className="do-modal__subject">
                        <div style={{ display: 'flex', justifyContent: 'space-between', borderBottom: '1px solid var(--do-line)', paddingBottom: 6, marginBottom: 6 }}>
                            <span>Database Stipend Value</span>
                            <strong>{formatCurrency(wage)}</strong>
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', borderBottom: '1px solid var(--do-line)', paddingBottom: 6, marginBottom: 6 }}>
                            <span>Official ETI Calculation</span>
                            <strong style={{ color: 'var(--do-accent-deep)', fontSize: '1.05rem' }}>{formatCurrency(eti)} /mo</strong>
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                            <span>Annualized Projection</span>
                            <strong>{formatCurrency(annualEti)}</strong>
                        </div>
                    </div>

                    <div className="do-modal__field">
                        <label>Mathematical Formula Check</label>
                        <div style={{ background: 'var(--do-tint)', border: '1px solid #c5d9e0', padding: '10px 12px', fontSize: '0.82rem', color: 'var(--do-ink)', fontFamily: 'monospace', fontWeight: 700 }}>
                            {mathString}
                        </div>
                    </div>

                    <div className="do-modal__field">
                        <label>SARS 2025/2026 Rules (Ages 18–29)</label>
                        <ul style={{ margin: 0, paddingLeft: '1.15rem', fontSize: '0.76rem', color: 'var(--do-muted)', display: 'flex', flexDirection: 'column', gap: 5 }}>
                            <li style={{ color: wage > 0 && wage < 2500 ? 'var(--do-accent-deep)' : 'inherit', fontWeight: wage > 0 && wage < 2500 ? 700 : 400 }}>
                                If stipend is R0 – R2,499: ETI = 60% of stipend
                            </li>
                            <li style={{ color: wage >= 2500 && wage <= 5499 ? 'var(--do-accent-deep)' : 'inherit', fontWeight: wage >= 2500 && wage <= 5499 ? 700 : 400 }}>
                                If stipend is R2,500 – R5,499: ETI = R1,500 (Maximized)
                            </li>
                            <li style={{ color: wage >= 5500 && wage < 7500 ? 'var(--do-accent-deep)' : 'inherit', fontWeight: wage >= 5500 && wage < 7500 ? 700 : 400 }}>
                                If stipend is R5,500 – R7,499: ETI = R1,500 − (75% of [Stipend − R5,500])
                            </li>
                            <li style={{ color: wage >= 7500 ? '#dc2626' : 'inherit', fontWeight: wage >= 7500 ? 700 : 400 }}>
                                If stipend is R7,500 or more: ETI = R0
                            </li>
                        </ul>
                    </div>
                </div>

                <div className="do-modal__foot">
                    <button type="button" onClick={onClose} className="do-btn do-btn--outline">
                        Close Audit Trail
                    </button>
                </div>
            </div>
        </div>,
        document.body
    );
};

/* ─── PLACEMENT OPTIONS MODAL ────────────────────────────────────────────────── */
const PlacementOptionsModal: React.FC<{ placement: any; onClose: () => void; onSaved: () => void; }> = ({ placement, onClose, onSaved }) => {
    const toast = useToast();
    const [processing, setProcessing] = useState(false);

    const handleChangeStatus = async (newStatus: string) => {
        if (!window.confirm(`Change this placement status to ${newStatus.replace('_', ' ')}?`)) return;
        setProcessing(true);
        try {
            await updateDoc(doc(db, 'placements', placement.id), { status: newStatus, updatedAt: new Date().toISOString() });
            toast.success(`Status updated to ${newStatus.replace('_', ' ')}`);
            onSaved();
            onClose();
        } catch (err: any) {
            console.error(`[PlacementOptionsModal] ERROR updating status for placement ${placement.id}:`, err);
            toast.error(err.message || 'Failed to update status.');
        } finally {
            setProcessing(false);
        }
    };

    const handleDeleteRecord = async () => {
        if (!window.confirm('CRITICAL: Delete this placement record completely? This cannot be undone.')) return;
        setProcessing(true);
        try {
            await deleteDoc(doc(db, 'placements', placement.id));
            toast.success('Placement record permanently deleted.');
            onSaved();
            onClose();
        } catch (err: any) {
            console.error(`[PlacementOptionsModal] ERROR deleting placement record ${placement.id}:`, err);
            toast.error(err.message || 'Failed to delete record.');
        } finally {
            setProcessing(false);
        }
    };

    return createPortal(
        <div className="do-page do-modal-overlay" onClick={onClose}>
            <div className="do-modal do-t-warn" onClick={e => e.stopPropagation()} style={{ maxWidth: 440 }}>
                <div className="do-modal__head">
                    <div className="do-card__icon"><MoreVertical size={18} /></div>
                    <div className="do-modal__titles">
                        <h2>Placement Options</h2>
                        <p>{placement.learnerName}</p>
                    </div>
                    <button type="button" className="do-modal__close" onClick={onClose} disabled={processing}>
                        <X size={16} />
                    </button>
                </div>

                <div className="do-modal__body">
                    <button
                        type="button"
                        className="do-btn do-btn--outline"
                        style={{ width: '100%', justifyContent: 'flex-start', height: 38 }}
                        disabled={processing || placement.status === 'Completed'}
                        onClick={() => handleChangeStatus('Completed')}
                    >
                        <CheckCircle size={15} color="#16a34a" /> Mark as Completed
                    </button>

                    <button
                        type="button"
                        className="do-btn do-btn--outline"
                        style={{ width: '100%', justifyContent: 'flex-start', height: 38 }}
                        disabled={processing || placement.status === 'Pending Match'}
                        onClick={() => handleChangeStatus('Pending Match')}
                    >
                        <Clock size={15} color="#d97706" /> Revert to Pending Match
                    </button>

                    <button
                        type="button"
                        className="do-btn do-btn--crit"
                        style={{ width: '100%', justifyContent: 'flex-start', height: 38 }}
                        disabled={processing || placement.status === 'Terminated'}
                        onClick={() => handleChangeStatus('Terminated')}
                    >
                        <AlertTriangle size={15} /> Terminate Placement (Drop Intern)
                    </button>

                    <div style={{ height: 1, background: 'var(--do-line)', margin: '4px 0' }} />

                    <button
                        type="button"
                        className="do-btn do-btn--outline"
                        style={{ width: '100%', justifyContent: 'flex-start', height: 38, color: 'var(--do-muted)' }}
                        disabled={processing}
                        onClick={handleDeleteRecord}
                    >
                        <Trash2 size={15} /> Delete Record Permanently
                    </button>
                </div>

                <div className="do-modal__foot">
                    <button type="button" className="do-btn do-btn--outline" onClick={onClose} disabled={processing}>
                        Close
                    </button>
                </div>
            </div>
        </div>,
        document.body
    );
};

/* ═══════════════════════════════════════════════════════════════════════════
   MAIN COMPONENT: PLACEMENTS DASHBOARD 
═══════════════════════════════════════════════════════════════════════════ */
export const PlacementsDashboard: React.FC = () => {
    const toast = useToast();
    const [searchParams, setSearchParams] = useSearchParams();
    const { dockRef } = useStickyDockOffset();

    const employerUrlParam = searchParams.get('employer');

    const { employers, fetchEmployers, learners, fetchLearners, staff, fetchStaff, addStaff } = useStore();

    const cohorts = (useStore(s => (s as any).cohorts) || []) as any[];
    const fetchCohorts = (useStore(s => (s as any).fetchCohorts) || (async () => { })) as any;

    const programmes = (useStore(s => (s as any).programmes) || []) as any[];
    const fetchProgrammes = (useStore(s => (s as any).fetchProgrammes) || (async () => { })) as any;

    const placements = (useStore(s => (s as unknown as { placements?: PlacementContract[] }).placements) || []);
    const fetchPlacements = (useStore(s => (s as any).fetchPlacements) || (async () => { })) as any;
    const createPlacement = (useStore(s => (s as any).createPlacement) || (async () => { })) as any;
    const placementsLoading = (useStore(s => (s as any).placementsLoading) || false) as boolean;

    const [isInitialLoad, setIsInitialLoad] = useState(placements.length === 0);

    const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
    const [isMentorModalOpen, setIsMentorModalOpen] = useState(false);
    const [activeMentorEmpId, setActiveMentorEmpId] = useState('');
    const [editingPlacement, setEditingPlacement] = useState<any | null>(null);
    const [optionsPlacement, setOptionsPlacement] = useState<any | null>(null);

    const [etiBreakdownLearner, setEtiBreakdownLearner] = useState<EnrichedPlacement | null>(null);

    const [searchQuery, setSearchQuery] = useState('');
    const [filterType, setFilterType] = useState('all');
    const [filterEmployer, setFilterEmployer] = useState(employerUrlParam || 'all');
    const [activeTab, setActiveTab] = useState<'active' | 'history' | 'all'>('active');

    // ACCORDION COLLAPSE TRACKER
    const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());

    const toggleGroupAccordion = (groupKey: string) => {
        setExpandedGroups(prev => {
            const next = new Set(prev);
            if (next.has(groupKey)) next.delete(groupKey);
            else next.add(groupKey);
            return next;
        });
    };

    const [showExportMenu, setShowExportMenu] = useState(false);
    const exportMenuRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const handleClickOutside = (event: MouseEvent) => {
            if (exportMenuRef.current && !exportMenuRef.current.contains(event.target as Node)) {
                setShowExportMenu(false);
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, []);

    useEffect(() => {
        setSearchParams(prev => {
            const params = new URLSearchParams(prev);
            if (filterEmployer !== 'all') params.set('employer', filterEmployer);
            else params.delete('employer');
            return params;
        }, { replace: true });
    }, [filterEmployer, setSearchParams]);

    useEffect(() => {
        const loadEcosystem = async () => {
            try {
                await Promise.all([
                    fetchPlacements(), fetchEmployers(), fetchLearners(),
                    fetchStaff(), fetchCohorts(), fetchProgrammes()
                ]);
            } catch (err) {
                console.error('[PlacementsDashboard] ERROR synchronizing ecosystem data:', err);
                toast.error('Failed to synchronize placement ecosystem data.');
            } finally {
                setIsInitialLoad(false);
            }
        };
        loadEcosystem();
    }, [fetchPlacements, fetchEmployers, fetchLearners, fetchStaff, fetchCohorts, fetchProgrammes]);

    const mentors = useMemo(
        () => staff.filter(s => (s.role === 'mentor' || !!s.employerId) && s.status !== 'archived'),
        [staff]
    );

    const formatCurrency = (val: number) =>
        new Intl.NumberFormat('en-ZA', { style: 'currency', currency: 'ZAR', maximumFractionDigits: 0 }).format(val);

    const enrichedAndFilteredPlacements = useMemo<EnrichedPlacementWithMeta[]>(() => {
        return placements.map(p => {
            const learner = learners.find(l => l.id === p.learnerId) || ({} as Partial<DashboardLearner>);
            const employer = employers.find(e => e.id === p.employerId) || ({} as Partial<Employer>);

            const placementRecord = p as PlacementContract & {
                placementType?: string;
                framework?: string;
                compliance?: { isAgreementFullyExecuted?: boolean; wblpaAgreementUrl?: string; bbbeeSpendCategory?: string };
                bbbeeSpendCategory?: string;
                mentorId?: string;
                secondaryMentorIds?: string[];
                cohortId?: string;
            };

            const matchedCohort = cohorts.find(c => c.id === placementRecord.cohortId);
            const mentor = mentors.find(
                m => (p.assignedMentorName && m.fullName === p.assignedMentorName) ||
                    (placementRecord.mentorId && m.id === placementRecord.mentorId)
            ) || ({} as Partial<StaffMember>);

            const secondaryMentorNames = (placementRecord.secondaryMentorIds || []).map(secId => {
                const secM = mentors.find(m => m.id === secId);
                return secM?.fullName || 'Co-Mentor';
            });

            const combinedLabel = `${placementRecord.placementType || ''} ${matchedCohort?.name || ''} ${matchedCohort?.cohortName || ''}`;
            const isExplicitQcto =
                placementRecord.framework === 'qcto' ||
                matchedCohort?.framework === 'qcto' ||
                /qcto|seta/i.test(combinedLabel);
            const isSfiaTrack = !isExplicitQcto && Boolean(
                placementRecord.framework === 'sfia' ||
                matchedCohort?.framework === 'sfia' ||
                matchedCohort?.framework === 'secam' ||
                matchedCohort?.isBootcamp === true ||
                placementRecord.placementType === 'SFIA / Skills WIL' ||
                /stepup|cloud|codetribe|bootcamp|sfia|secam/i.test(combinedLabel)
            );
            const resolvedFramework: 'SFIA 9' | 'QCTO / SETA' | 'General' = isSfiaTrack
                ? 'SFIA 9'
                : (isExplicitQcto || placementRecord.cohortId ? 'QCTO / SETA' : 'General');

            const extendedLearner = learner as Partial<DashboardLearner> & { equityGroup?: string; disabilityStatus?: string };
            const equity = learner.demographics?.equityCode || extendedLearner.equityGroup || 'Unknown';
            const disability = learner.demographics?.disabilityStatusCode || extendedLearner.disabilityStatus || 'No Disability';

            let isEtiEligible = false;
            let isFemale = false;
            let isYouth = true;

            if (learner.idNumber && learner.idNumber.length >= 6) {
                const yearNum = parseInt(learner.idNumber.substring(0, 2), 10);
                const birthYear = yearNum > 30 ? 1900 + yearNum : 2000 + yearNum;
                const age = new Date().getFullYear() - birthYear;
                if (age >= 18 && age <= 29) isEtiEligible = true;
                if (age > 35) isYouth = false;
                const genderDigit = parseInt(learner.idNumber.substring(6, 7), 10);
                if (genderDigit >= 0 && genderDigit <= 4) isFemale = true;
            } else if ((learner.demographics as any)?.genderCode === 'F' || (extendedLearner as any).gender === 'Female') {
                isFemale = true;
            }

            const monthsDuration = moment(p.endDate).diff(moment(p.startDate), 'months', true);
            const verifiedTimeline = monthsDuration > 0 ? monthsDuration : 0;

            let etiMonthlyValue = 0;
            const wage = Number(p.stipendAmount) || 0;

            if (isEtiEligible && wage > 0) {
                if (wage < 2500) etiMonthlyValue = wage * 0.60;
                else if (wage >= 2500 && wage <= 5499) etiMonthlyValue = 1500;
                else if (wage >= 5500 && wage < 7500) etiMonthlyValue = Math.max(1500 - (0.75 * (wage - 5500)), 0);
                else etiMonthlyValue = 0;
            }

            const hasAnyMentor = !!(
                p.assignedMentorName ||
                placementRecord.mentorId ||
                mentor.id ||
                (placementRecord.secondaryMentorIds && placementRecord.secondaryMentorIds.length > 0)
            );

            return {
                ...p,
                placementType: placementRecord.placementType || 'QCTO Workplace Module',
                resolvedFramework,
                bbbeeSpendCategory: placementRecord.compliance?.bbbeeSpendCategory || placementRecord.bbbeeSpendCategory || 'Uncategorized',
                compliance: {
                    isAgreementFullyExecuted: typeof placementRecord.compliance?.isAgreementFullyExecuted === 'boolean'
                        ? placementRecord.compliance.isAgreementFullyExecuted
                        : p.wblAgreementSigned,
                    wblpaAgreementUrl: placementRecord.compliance?.wblpaAgreementUrl || p.wblAgreementUrl
                },
                learnerName: learner.fullName || 'Unknown Learner',
                idNumber: learner.idNumber || '—',
                equityGroup: equity,
                isFemale,
                isYouth,
                hasDisability: disability !== 'No Disability' && disability !== 'None' && disability !== 'N/A' && disability !== 'No',
                employerName: employer.name || 'Unknown Company',
                mentorName: mentor.fullName || p.assignedMentorName || 'Unassigned',
                secondaryMentorNames,
                isEtiEligible,
                etiMonthlyValue,
                projectedStipendSpend: wage * verifiedTimeline,
                hasMentor: hasAnyMentor
            } as EnrichedPlacementWithMeta;
        });
    }, [placements, learners, employers, mentors, cohorts]);

    const displayedPlacements = useMemo(() => {
        return enrichedAndFilteredPlacements
            .filter(p => {
                const sLower = p.status.toLowerCase();
                if (activeTab === 'active' && !sLower.includes('active') && !sLower.includes('pending') && !sLower.includes('interview')) return false;
                if (activeTab === 'history' && !sLower.includes('complete') && !sLower.includes('terminate') && !sLower.includes('absorb')) return false;
                if (searchQuery) {
                    const q = searchQuery.toLowerCase();
                    if (!(p.learnerName.toLowerCase().includes(q) || p.idNumber.includes(q) || p.employerName.toLowerCase().includes(q))) return false;
                }
                if (filterType !== 'all') {
                    if (filterType === 'SFIA / Skills WIL') {
                        if (p.placementType !== 'SFIA / Skills WIL' && p.resolvedFramework !== 'SFIA 9') return false;
                    } else if (p.placementType !== filterType) {
                        return false;
                    }
                }
                if (filterEmployer !== 'all' && p.employerId !== filterEmployer) return false;
                return true;
            })
            .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    }, [enrichedAndFilteredPlacements, searchQuery, filterType, filterEmployer, activeTab]);

    const groupedPlacementsByProgramme = useMemo(() => {
        const groups: Record<string, {
            key: string;
            employerName: string;
            programmeTitle: string;
            intakeLabel: string;
            items: EnrichedPlacementWithMeta[];
            compliantCount: number;
            totalStipends: number;
            isUnassigned?: boolean;
        }> = {};

        displayedPlacements.forEach(p => {
            const empName = p.employerName || 'Unknown Organization';
            const matchedCohort = cohorts.find(c => c.id === p.cohortId);
            const schemaTitle = (p as any).complianceSchema?.schemaName;
            const progTitle = matchedCohort?.name || schemaTitle || p.placementType || 'Unassigned Track';
            const intakeLabel = p.startDate ? moment(p.startDate).format('MMM YYYY Term') : 'Open Timeline';
            const isFloating = !p.cohortId && !p.complianceSchema;
            const groupKey = isFloating ? `UNassigned_${p.employerId}` : `${p.employerId}_${progTitle}_${intakeLabel}`.replace(/\s+/g, '_');

            if (!groups[groupKey]) {
                groups[groupKey] = {
                    key: groupKey,
                    employerName: empName,
                    programmeTitle: isFloating ? 'Unassigned / Legacy Placements' : progTitle,
                    intakeLabel: isFloating ? 'Needs Programme Mapping' : intakeLabel,
                    items: [],
                    compliantCount: 0,
                    totalStipends: 0,
                    isUnassigned: isFloating
                };
            }

            groups[groupKey].items.push(p);
            if (p.hasMentor && p.compliance.isAgreementFullyExecuted) groups[groupKey].compliantCount++;
            groups[groupKey].totalStipends += Number(p.stipendAmount) || 0;
        });

        return Object.values(groups).sort((a, b) => (a.isUnassigned ? 1 : -1));
    }, [displayedPlacements, cohorts]);

    useEffect(() => {
        if (groupedPlacementsByProgramme.length > 0) {
            setExpandedGroups(new Set(groupedPlacementsByProgramme.map(g => g.key)));
        }
    }, [groupedPlacementsByProgramme]);

    // GLOBAL OVERALL ECOSYSTEM METRICS
    const globalEcosystemMetrics = useMemo(() => {
        let monthlyEtiSum = 0;
        let accumulatedSpend = 0;

        let africanCount = 0;
        let colouredCount = 0;
        let indianCount = 0;
        let youthCount = 0;
        let etiEligibleCount = 0;

        let activeCount = 0;
        let nonCompliantCount = 0;
        let compliantCount = 0;
        let completedCount = 0;
        let droppedCount = 0;

        const totalPlacementsCount = enrichedAndFilteredPlacements.length;
        const today = moment().startOf('day');

        enrichedAndFilteredPlacements.forEach(p => {
            const statusLower = p.status.toLowerCase();
            const isLive = statusLower.includes('active') || statusLower.includes('pending') || statusLower.includes('interview');
            const end = moment(p.endDate).startOf('day');
            const isExpired = end.isBefore(today);

            if (isLive) {
                activeCount++;
                if (!p.compliance.isAgreementFullyExecuted || !p.hasMentor || isExpired) {
                    nonCompliantCount++;
                } else {
                    compliantCount++;
                }
            } else if (statusLower.includes('complete') || statusLower.includes('absorb')) {
                completedCount++;
            } else if (statusLower.includes('terminate') || statusLower.includes('drop')) {
                droppedCount++;
            }

            const eq = (p.equityGroup || '').trim().toLowerCase();
            if (eq.includes('african') || eq === 'black' || eq === 'ba') africanCount++;
            else if (eq.includes('coloured') || eq === 'bc') colouredCount++;
            else if (eq.includes('indian') || eq === 'bi' || eq.includes('asian')) indianCount++;

            if (p.isYouth) youthCount++;

            if (isLive) {
                if (p.isEtiEligible && p.etiMonthlyValue > 0) etiEligibleCount++;
                monthlyEtiSum += p.etiMonthlyValue || 0;
            }

            accumulatedSpend += p.projectedStipendSpend || 0;
        });

        const blackACICount = africanCount + colouredCount + indianCount;
        const approvedEmployers = employers.filter(e => e.status === 'active' || e.status === 'Approved');
        const totalEcosystemCapacity = approvedEmployers.reduce((acc, emp) => acc + ((emp as any).internCapacity || 1), 0);
        const occupancyPct = totalEcosystemCapacity > 0
            ? Math.min(100, Math.round((activeCount / totalEcosystemCapacity) * 100))
            : 0;
        const compliancePct = activeCount > 0 ? Math.round((compliantCount / activeCount) * 100) : 100;
        const etiPct = activeCount > 0 ? Math.round((etiEligibleCount / activeCount) * 100) : 0;

        return {
            activeCount,
            compliantCount,
            nonCompliantCount,
            completedCount,
            droppedCount,
            totalEcosystemCapacity,
            openSeatsCount: Math.max(totalEcosystemCapacity - activeCount, 0),
            occupancyPct,
            compliancePct,
            etiPct,
            monthlyETITotal: monthlyEtiSum,
            annualizedETIEstimate: monthlyEtiSum * 12,
            totalProjectedSpend: accumulatedSpend,
            transformationPercentage: totalPlacementsCount > 0 ? Math.round((blackACICount / totalPlacementsCount) * 100) : 0,
            youthPercentage: totalPlacementsCount > 0 ? Math.round((youthCount / totalPlacementsCount) * 100) : 0,
            blackACICount,
            africanCount,
            colouredCount,
            indianCount,
            youthCount,
            etiEligibleCount,
            totalPlacementsCount
        };
    }, [enrichedAndFilteredPlacements, employers]);

    const formatDate = (dateStr: string) => dateStr ? moment(dateStr).format('DD MMM YYYY') : '—';

    const getExportData = () => {
        return displayedPlacements.map(p => ({
            'Learner Name': p.learnerName,
            'ID Number': p.idNumber,
            'Host Company': p.employerName,
            'Demographic': p.equityGroup,
            'Framework': p.resolvedFramework || 'QCTO / SETA',
            'Placement Type': p.placementType,
            'Monthly Stipend': p.stipendAmount || 0,
            'ETI Claim Value': p.etiMonthlyValue > 0 ? `Yes (R${p.etiMonthlyValue}/mo)` : 'No',
            'Start Date': moment(p.startDate).format('YYYY-MM-DD'),
            'Expected End Date': moment(p.endDate).format('YYYY-MM-DD'),
            'Assigned Primary Mentor': p.mentorName,
            'Assigned Co-Mentors': p.secondaryMentorNames ? p.secondaryMentorNames.join(', ') : 'None',
            'WBLPA Contract Status': p.compliance.isAgreementFullyExecuted ? 'Signed & On File' : 'Missing Contract',
            'Operational Status': p.status.toUpperCase()
        }));
    };

    const handleExportCSV = () => {
        const data = getExportData();
        if (data.length === 0) return;
        try {
            const headers = Object.keys(data[0]);
            const csvRows = data.map(row => headers.map(header => `"${(row as Record<string, unknown>)[header]}"`).join(','));
            const blob = new Blob([[headers.join(','), ...csvRows].join('\n')], { type: 'text/csv;charset=utf-8;' });
            const link = document.createElement('a');
            link.href = URL.createObjectURL(blob);
            link.setAttribute('download', `Master_Placements_Ledger_${activeTab}_${moment().format('YYYYMMDD')}.csv`);
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);
        } catch (err) {
            console.error('[PlacementsDashboard] ERROR generating CSV Export:', err);
        } finally {
            setShowExportMenu(false);
        }
    };

    const handleExportExcel = () => {
        const data = getExportData();
        if (data.length === 0) return;
        try {
            const worksheet = XLSX.utils.json_to_sheet(data);
            const workbook = XLSX.utils.book_new();
            XLSX.utils.book_append_sheet(workbook, worksheet, 'Master Ledger');
            XLSX.writeFile(workbook, `Master_Placements_Ledger_${activeTab}_${moment().format('YYYYMMDD')}.xlsx`);
        } catch (err) {
            console.error('[PlacementsDashboard] ERROR generating Excel Export:', err);
        } finally {
            setShowExportMenu(false);
        }
    };

    const hasActiveFilters = searchQuery !== '' || filterType !== 'all' || filterEmployer !== 'all';

    if (isInitialLoad || placementsLoading) {
        return <div className="wm-loading"><Loader message="Synchronizing Tripartite Placements Ledger..." /></div>;
    }

    return (
        <div className="do-page do-reg-page" style={{ padding: 0 }}>
            <ToastContainer toasts={toast.toasts} onClose={toast.closeToast} />

            {etiBreakdownLearner && <EtiBreakdownModal learner={etiBreakdownLearner} onClose={() => setEtiBreakdownLearner(null)} />}

            {/* UNIFIED MASTER MODAL FOR CREATE & EDIT */}
            {(isCreateModalOpen || editingPlacement) && (
                <PlacementMasterModal
                    editPlacement={editingPlacement}
                    employers={employers}
                    mentors={mentors}
                    learners={learners.filter(l => !l.isArchived)}
                    placements={placements}
                    cohorts={cohorts}
                    programmes={programmes}
                    onClose={() => {
                        setIsCreateModalOpen(false);
                        setEditingPlacement(null);
                    }}
                    onSaved={async () => {
                        await fetchPlacements(true);
                    }}
                    onCreate={createPlacement}
                    onAddNewMentor={(empId) => {
                        setActiveMentorEmpId(empId);
                        setIsMentorModalOpen(true);
                    }}
                />
            )}

            {optionsPlacement && (
                <PlacementOptionsModal
                    placement={optionsPlacement}
                    onClose={() => setOptionsPlacement(null)}
                    onSaved={() => fetchPlacements(true)}
                />
            )}

            {isMentorModalOpen && (
                <MentorModal
                    employerId={activeMentorEmpId}
                    onClose={() => setIsMentorModalOpen(false)}
                    onSaved={async () => { await fetchStaff(true); }}
                    addStaff={addStaff}
                />
            )}

            {/* ── LAYER 1 · HERO ── */}
            <header className="do-hero">
                <div className="do-hero__left">
                    <div className="do-hero__icon"><Briefcase size={28} /></div>
                    <div>
                        <span className="do-hero__eyebrow">Workplace & Support · Tripartite Ledger</span>
                        <h1 className="do-hero__title">Workplace Placements</h1>
                        <p className="do-hero__sub">
                            Manage host company allocations, WBLPA compliance contracts, mentors, and SARS ETI tax rebates.
                        </p>
                    </div>
                </div>

                <div className="do-hero__right">
                    <span className={`do-pill ${globalEcosystemMetrics.nonCompliantCount > 0 ? 'is-warn' : 'is-ok'}`}>
                        {globalEcosystemMetrics.nonCompliantCount > 0
                            ? <><AlertTriangle size={12} /> {globalEcosystemMetrics.nonCompliantCount} non-compliant file{globalEcosystemMetrics.nonCompliantCount !== 1 ? 's' : ''}</>
                            : <><CheckCircle size={12} /> {globalEcosystemMetrics.totalPlacementsCount} System Placements</>}
                    </span>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                        <div style={{ position: 'relative' }} ref={exportMenuRef}>
                            <button
                                type="button"
                                className="do-btn do-btn--hero-ghost"
                                onClick={() => setShowExportMenu(!showExportMenu)}
                                disabled={enrichedAndFilteredPlacements.length === 0}
                            >
                                <DownloadCloud size={14} /> Export Ledger
                            </button>
                            {showExportMenu && enrichedAndFilteredPlacements.length > 0 && (
                                <div
                                    style={{
                                        position: 'absolute',
                                        top: 'calc(100% + 4px)',
                                        right: 0,
                                        background: 'var(--do-surface)',
                                        border: '1px solid var(--do-line)',
                                        borderTop: '3px solid var(--do-ink)',
                                        boxShadow: 'var(--do-sh-2)',
                                        zIndex: 60,
                                        minWidth: 195
                                    }}
                                >
                                    <button
                                        type="button"
                                        onClick={handleExportCSV}
                                        style={{
                                            width: '100%',
                                            textAlign: 'left',
                                            padding: '9px 12px',
                                            background: 'none',
                                            border: 'none',
                                            borderBottom: '1px solid var(--do-line-soft)',
                                            cursor: 'pointer',
                                            display: 'flex',
                                            alignItems: 'center',
                                            gap: 8,
                                            fontSize: '0.78rem',
                                            color: 'var(--do-ink)',
                                            fontWeight: 600
                                        }}
                                    >
                                        <FileText size={14} color="#0284c7" /> Download as CSV
                                    </button>
                                    <button
                                        type="button"
                                        onClick={handleExportExcel}
                                        style={{
                                            width: '100%',
                                            textAlign: 'left',
                                            padding: '9px 12px',
                                            background: 'none',
                                            border: 'none',
                                            cursor: 'pointer',
                                            display: 'flex',
                                            alignItems: 'center',
                                            gap: 8,
                                            fontSize: '0.78rem',
                                            color: 'var(--do-ink)',
                                            fontWeight: 600
                                        }}
                                    >
                                        <FileSpreadsheet size={14} color="var(--do-accent-deep)" /> Download as Excel (.xlsx)
                                    </button>
                                </div>
                            )}
                        </div>

                        <button
                            type="button"
                            className="do-btn do-btn--accent"
                            onClick={() => {
                                setEditingPlacement(null);
                                setIsCreateModalOpen(true);
                            }}
                        >
                            <Plus size={14} /> New Placement
                        </button>
                    </div>
                </div>
            </header>

            {/* ── LAYER 2 · FLOATING KPI CARDS ── */}
            <section className="do-actions" aria-label="Placement Ecosystem Metrics">
                <PlacementStatCard
                    index={0}
                    tone="ok"
                    icon={<Briefcase size={18} />}
                    label="Workplace Placements"
                    status={`${globalEcosystemMetrics.occupancyPct}% filled`}
                    value={globalEcosystemMetrics.activeCount}
                    pct={globalEcosystemMetrics.occupancyPct}
                    ofText={`of ${globalEcosystemMetrics.totalEcosystemCapacity} seats`}
                    hint={`${globalEcosystemMetrics.openSeatsCount} open seats across approved hosts`}
                    onClick={() => setActiveTab('active')}
                />
                <PlacementStatCard
                    index={1}
                    tone={globalEcosystemMetrics.nonCompliantCount > 0 ? 'crit' : 'ok'}
                    icon={<ShieldCheck size={18} />}
                    label="Audit Readiness"
                    status={`${globalEcosystemMetrics.compliancePct}% compliant`}
                    value={globalEcosystemMetrics.compliantCount}
                    pct={globalEcosystemMetrics.compliancePct}
                    ofText={`of ${globalEcosystemMetrics.activeCount} active`}
                    hint={`${globalEcosystemMetrics.nonCompliantCount} missing WBLPA contract, mentor, or expired`}
                />
                <PlacementStatCard
                    index={2}
                    tone="info"
                    icon={<Landmark size={18} />}
                    label="ETI Tax Rebates"
                    status={`${globalEcosystemMetrics.etiEligibleCount} eligible`}
                    value={formatCurrency(globalEcosystemMetrics.monthlyETITotal)}
                    pct={globalEcosystemMetrics.etiPct}
                    ofText="/ month"
                    hint={`${formatCurrency(globalEcosystemMetrics.annualizedETIEstimate)} annualized · ${formatCurrency(globalEcosystemMetrics.totalProjectedSpend)} spend`}
                />
            </section>

            {/* ── B-BBEE & DEMOGRAPHIC SUMMARY STRIP ── */}
            <div className="do-strip" style={{ marginBottom: '1.25rem' }}>
                <div className="do-cell do-t-info">
                    <span className="do-cell__icon"><Coins size={18} /></span>
                    <span className="do-cell__body">
                        <span className="do-cell__label">Recognized Spend</span>
                        <span className="do-cell__figure">
                            <span className="do-cell__value" style={{ fontSize: '1.25rem' }}>{formatCurrency(globalEcosystemMetrics.totalProjectedSpend)}</span>
                        </span>
                        <span className="do-cell__hint">Cumulative contract stipend commitment</span>
                    </span>
                </div>
                <div className="do-cell do-t-warn">
                    <span className="do-cell__icon"><Users size={18} /></span>
                    <span className="do-cell__body">
                        <span className="do-cell__label">ACI Demographics</span>
                        <span className="do-cell__figure">
                            <span className="do-cell__value" style={{ fontSize: '1.25rem' }}>{globalEcosystemMetrics.transformationPercentage}%</span>
                            <span className="do-cell__of">({globalEcosystemMetrics.blackACICount} / {globalEcosystemMetrics.totalPlacementsCount})</span>
                        </span>
                        <span className="do-cell__hint">
                            {globalEcosystemMetrics.africanCount} African · {globalEcosystemMetrics.colouredCount} Coloured · {globalEcosystemMetrics.indianCount} Indian
                        </span>
                    </span>
                </div>
                <div className="do-cell do-t-ok">
                    <span className="do-cell__icon"><Award size={18} /></span>
                    <span className="do-cell__body">
                        <span className="do-cell__label">Youth Representation</span>
                        <span className="do-cell__figure">
                            <span className="do-cell__value" style={{ fontSize: '1.25rem' }}>{globalEcosystemMetrics.youthPercentage}%</span>
                            <span className="do-cell__of">({globalEcosystemMetrics.youthCount} learners)</span>
                        </span>
                        <span className="do-cell__hint">Learners under 35 years of age</span>
                    </span>
                </div>
                <div className="do-cell do-t-violet">
                    <span className="do-cell__icon"><Layers size={18} /></span>
                    <span className="do-cell__body">
                        <span className="do-cell__label">Programme Tracks</span>
                        <span className="do-cell__figure">
                            <span className="do-cell__value" style={{ fontSize: '1.25rem' }}>{groupedPlacementsByProgramme.length}</span>
                            <span className="do-cell__of">active tracks</span>
                        </span>
                        <span className="do-cell__hint">{globalEcosystemMetrics.completedCount} completed · {globalEcosystemMetrics.droppedCount} terminated</span>
                    </span>
                </div>
            </div>

            {/* ── LAYER 3 · STICKY CONTROL DOCK (Tabs + Filter Toolbar) ── */}
            <div ref={dockRef} className="do-sticky-dock">
                <div className="do-att-tabs" role="tablist">
                    <button
                        type="button"
                        className={`do-att-tab ${activeTab === 'active' ? 'is-active' : ''}`}
                        onClick={() => setActiveTab('active')}
                    >
                        <Briefcase size={14} /> Active Interns <span className="do-chip">{globalEcosystemMetrics.activeCount}</span>
                    </button>
                    <button
                        type="button"
                        className={`do-att-tab ${activeTab === 'history' ? 'is-active' : ''}`}
                        onClick={() => setActiveTab('history')}
                    >
                        <Clock size={14} /> History (Completed / Dropped) <span className="do-chip">{globalEcosystemMetrics.completedCount + globalEcosystemMetrics.droppedCount}</span>
                    </button>
                    <button
                        type="button"
                        className={`do-att-tab ${activeTab === 'all' ? 'is-active' : ''}`}
                        onClick={() => setActiveTab('all')}
                    >
                        <Layers size={14} /> All Records <span className="do-chip">{enrichedAndFilteredPlacements.length}</span>
                    </button>
                </div>

                <div className="do-toolbar">
                    <div className="do-toolbar__left" style={{ flex: 1 }}>
                        <div className="do-field" style={{ flex: '1 1 240px', maxWidth: 360 }}>
                            <Search size={14} />
                            <input
                                type="text"
                                placeholder="Search learner name, ID or host company…"
                                value={searchQuery}
                                onChange={e => setSearchQuery(e.target.value)}
                                style={{ width: '100%' }}
                            />
                            {searchQuery && (
                                <button
                                    type="button"
                                    onClick={() => setSearchQuery('')}
                                    style={{ background: 'none', border: 'none', cursor: 'pointer', display: 'flex', padding: 0 }}
                                >
                                    <X size={13} color="var(--do-muted)" />
                                </button>
                            )}
                        </div>

                        <div className="do-field">
                            <Filter size={13} />
                            <select value={filterType} onChange={e => setFilterType(e.target.value)}>
                                <option value="all">All Placement Types</option>
                                <option value="QCTO Workplace Module">QCTO Practicals</option>
                                <option value="SFIA / Skills WIL">SFIA / Skills WIL</option>
                                <option value="Alumni Internship">Alumni Internships</option>
                                <option value="External WIL">External WIL</option>
                            </select>
                        </div>

                        <div className="do-field">
                            <Building2 size={13} />
                            <select value={filterEmployer} onChange={e => setFilterEmployer(e.target.value)}>
                                <option value="all">All Host Companies</option>
                                {employers.filter(e => e.status !== 'archived').map(e => (
                                    <option key={e.id} value={e.id}>{e.name}</option>
                                ))}
                            </select>
                        </div>
                    </div>

                    <div className="do-toolbar__right">
                        {hasActiveFilters && (
                            <button
                                type="button"
                                className="do-btn do-btn--crit"
                                onClick={() => {
                                    setSearchQuery('');
                                    setFilterType('all');
                                    setFilterEmployer('all');
                                }}
                            >
                                <X size={13} /> Clear Filters
                            </button>
                        )}
                        <span className="do-chip">
                            {groupedPlacementsByProgramme.length} Track{groupedPlacementsByProgramme.length !== 1 ? 's' : ''} · {displayedPlacements.length} Learner{displayedPlacements.length !== 1 ? 's' : ''}
                        </span>
                    </div>
                </div>
            </div>

            {/* ── LAYER 4 · PROGRAMME-BOUND ACCORDION LEDGER ── */}
            <div style={{ marginTop: '1rem', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                {groupedPlacementsByProgramme.length > 0 ? (
                    groupedPlacementsByProgramme.map(group => {
                        const isOpen = expandedGroups.has(group.key);
                        const isCompliant = group.compliantCount === group.items.length;

                        return (
                            <div
                                key={group.key}
                                className={`do-acc-panel ${group.isUnassigned ? 'do-t-crit' : isCompliant ? 'do-t-ok' : 'do-t-warn'}`}
                            >
                                <button
                                    type="button"
                                    className="do-acc-trigger"
                                    aria-expanded={isOpen}
                                    onClick={() => toggleGroupAccordion(group.key)}
                                >
                                    <div className="do-acc-trigger__left">
                                        <span className="do-card__icon">
                                            {group.isUnassigned ? <AlertTriangle size={16} /> : <Layers size={16} />}
                                        </span>
                                        <div>
                                            <h3 className="do-acc-trigger__title">
                                                {group.employerName} — <span style={{ color: 'var(--do-accent-deep)' }}>{group.programmeTitle}</span>
                                            </h3>
                                            <span className="do-acc-trigger__sub">
                                                {group.intakeLabel} · {group.items.length} Learner{group.items.length !== 1 ? 's' : ''} Enrolled
                                            </span>
                                        </div>
                                    </div>

                                    <div className="do-acc-trigger__right">
                                        <span className={`do-status ${isCompliant ? 'do-t-ok' : 'do-t-warn'}`}>
                                            {group.compliantCount}/{group.items.length} Audit Ready
                                        </span>
                                        {group.totalStipends > 0 && (
                                            <span className="do-chip">
                                                {formatCurrency(group.totalStipends)}/mo Payroll
                                            </span>
                                        )}
                                        <span className="do-acc-cue">
                                            {isOpen ? <>Collapse <ChevronUp size={13} /></> : <>Expand <ChevronDown size={13} /></>}
                                        </span>
                                    </div>
                                </button>

                                {isOpen && (
                                    <div className="do-table-scroll" style={{ maxHeight: 460 }}>
                                        <table className="mlab-table do-table--fixed">
                                            <colgroup>
                                                <col style={{ width: '21%' }} />
                                                <col style={{ width: '18%' }} />
                                                <col style={{ width: '19%' }} />
                                                <col style={{ width: '15%' }} />
                                                <col style={{ width: '18%' }} />
                                                <col style={{ width: '9%' }} />
                                            </colgroup>
                                            <thead>
                                                <tr>
                                                    <th>Learner Profile</th>
                                                    <th>Supervision & Mentors</th>
                                                    <th>Track & Stipend</th>
                                                    <th>Contract Timeline</th>
                                                    <th>Compliance Readiness</th>
                                                    <th style={{ textAlign: 'right' }}>Actions</th>
                                                </tr>
                                            </thead>
                                            <tbody>
                                                {group.items.map(p => {
                                                    const today = moment().startOf('day');
                                                    const thirtyDaysFromNow = moment().add(30, 'days').startOf('day');
                                                    const end = moment(p.endDate).startOf('day');

                                                    const isExpired = end.isBefore(today);
                                                    const isExpiringSoon = !isExpired && end.isBefore(thirtyDaysFromNow);

                                                    const isAuditReady = p.hasMentor && p.compliance.isAgreementFullyExecuted;
                                                    const missingItems: string[] = [];
                                                    if (!p.compliance.isAgreementFullyExecuted) missingItems.push('WBLPA Contract');
                                                    if (!p.hasMentor) missingItems.push('Workplace Mentor');

                                                    const secNames = p.secondaryMentorNames || [];
                                                    const statusLower = p.status.toLowerCase();
                                                    const rowTone = isExpired || !isAuditReady
                                                        ? 'do-t-crit'
                                                        : statusLower.includes('active')
                                                            ? 'do-t-ok'
                                                            : 'do-t-neutral';

                                                    return (
                                                        <tr key={p.id} className={`do-reg-row ${rowTone}`}>
                                                            {/* 1. Learner Profile */}
                                                            <td>
                                                                <div className="do-reg-learner">
                                                                    <span className="do-reg-avatar">
                                                                        {p.learnerName.charAt(0)}
                                                                    </span>
                                                                    <div className="do-reg-learner__meta">
                                                                        <strong title={p.learnerName}>{p.learnerName}</strong>
                                                                        <span style={{ fontFamily: 'monospace' }}>{p.idNumber}</span>
                                                                    </div>
                                                                </div>
                                                            </td>

                                                            {/* 2. Supervision & Mentors */}
                                                            <td>
                                                                <div className="do-cell-stack">
                                                                    {p.hasMentor ? (
                                                                        <>
                                                                            <span className="do-cell-stack__main" title={p.mentorName}>
                                                                                <User size={11} color="var(--do-accent-deep)" /> {p.mentorName}
                                                                            </span>
                                                                            {secNames.length > 0 ? (
                                                                                <span className="do-cell-stack__sub" title={secNames.join(', ')}>
                                                                                    <Users size={11} /> +{secNames.length} Co-Mentor{secNames.length !== 1 ? 's' : ''}
                                                                                </span>
                                                                            ) : (
                                                                                <span className="do-cell-stack__sub">Primary Mentor</span>
                                                                            )}
                                                                        </>
                                                                    ) : (
                                                                        <span className="do-status do-t-crit" style={{ alignSelf: 'flex-start' }}>
                                                                            <AlertTriangle size={10} /> No Mentor
                                                                        </span>
                                                                    )}
                                                                </div>
                                                            </td>

                                                            {/* 3. Track & Stipend */}
                                                            <td>
                                                                <div className="do-cell-stack" style={{ alignItems: 'flex-start' }}>
                                                                    <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                                                                        <span className="do-status do-t-info">{p.placementType}</span>
                                                                        {p.resolvedFramework === 'SFIA 9' && (
                                                                            <span className="do-status do-t-ok">
                                                                                <Award size={9} /> SFIA 9
                                                                            </span>
                                                                        )}
                                                                    </div>
                                                                    <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap', marginTop: 2 }}>
                                                                        {p.stipendAmount && p.stipendAmount > 0 ? (
                                                                            <span className="do-chip" style={{ padding: '1px 6px', fontSize: '0.6rem' }}>
                                                                                R{p.stipendAmount}/mo
                                                                            </span>
                                                                        ) : null}
                                                                        {p.isEtiEligible && p.etiMonthlyValue > 0 ? (
                                                                            <button
                                                                                type="button"
                                                                                onClick={() => setEtiBreakdownLearner(p)}
                                                                                className="do-status do-t-ok"
                                                                                style={{ cursor: 'pointer', padding: '1px 6px', fontSize: '0.58rem' }}
                                                                                title="Click to view SARS ETI mathematical breakdown"
                                                                            >
                                                                                <Coins size={9} /> ETI {formatCurrency(p.etiMonthlyValue)}
                                                                            </button>
                                                                        ) : (
                                                                            <span className="do-status do-t-neutral" style={{ padding: '1px 6px', fontSize: '0.58rem' }}>
                                                                                ETI Ineligible
                                                                            </span>
                                                                        )}
                                                                    </div>
                                                                </div>
                                                            </td>

                                                            {/* 4. Contract Timeline */}
                                                            <td>
                                                                <div className="do-cell-stack">
                                                                    <span className="do-cell-stack__main">
                                                                        {formatDate(p.startDate)} → {formatDate(p.endDate)}
                                                                    </span>
                                                                    {isExpired ? (
                                                                        <span className="do-status do-t-crit" style={{ alignSelf: 'flex-start' }}>
                                                                            <AlertTriangle size={10} /> Expired
                                                                        </span>
                                                                    ) : isExpiringSoon ? (
                                                                        <span className="do-status do-t-warn" style={{ alignSelf: 'flex-start' }}>
                                                                            <Clock size={10} /> Ends {'< 30d'}
                                                                        </span>
                                                                    ) : (
                                                                        <span className="do-cell-stack__sub">Active term</span>
                                                                    )}
                                                                </div>
                                                            </td>

                                                            {/* 5. Compliance Readiness */}
                                                            <td>
                                                                <div className="do-cell-stack" style={{ alignItems: 'flex-start' }}>
                                                                    <span className={`do-status ${statusLower.includes('active') ? 'do-t-ok' : statusLower.includes('terminate') ? 'do-t-crit' : 'do-t-warn'}`}>
                                                                        {p.status.replace('_', ' ')}
                                                                    </span>

                                                                    {isAuditReady ? (
                                                                        <span className="do-status do-t-ok">
                                                                            <ShieldCheck size={10} /> Audit Ready
                                                                        </span>
                                                                    ) : (
                                                                        <span
                                                                            className="do-status do-t-crit"
                                                                            title={`Missing: ${missingItems.join(', ')}`}
                                                                        >
                                                                            <ShieldAlert size={10} /> Missing: {missingItems.join(' + ')}
                                                                        </span>
                                                                    )}
                                                                </div>
                                                            </td>

                                                            {/* 6. Actions */}
                                                            <td style={{ textAlign: 'right' }}>
                                                                <div className="do-act-row">
                                                                    <button
                                                                        type="button"
                                                                        className="do-btn do-btn--outline"
                                                                        onClick={() => setEditingPlacement(p)}
                                                                        title="Edit Placement Details"
                                                                    >
                                                                        <Edit size={12} />
                                                                    </button>
                                                                    <button
                                                                        type="button"
                                                                        className="do-btn do-btn--outline"
                                                                        onClick={() => setOptionsPlacement(p)}
                                                                        title="Placement Options"
                                                                    >
                                                                        <MoreVertical size={12} />
                                                                    </button>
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
                ) : (
                    <div className="do-panel">
                        <div className="do-empty" style={{ flexDirection: 'column', gap: '0.75rem', padding: '3rem 1.5rem' }}>
                            <Briefcase size={38} color="var(--do-ink)" />
                            <strong style={{ fontFamily: 'var(--font-heading)', fontSize: '0.95rem', letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--do-ink)', fontStyle: 'normal' }}>
                                No Placements Found
                            </strong>
                            <span>
                                {hasActiveFilters || activeTab !== 'active'
                                    ? 'Try adjusting your filters, status tab, or search query.'
                                    : "You haven't assigned any learners to host companies yet."}
                            </span>
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
};
// src/components/views/CohortsView.tsx

import React, { useState, useMemo, useEffect } from 'react';
import {
    Plus, Archive, Calendar, Layers, ArrowRight,
    Edit, DownloadCloud, Loader2, FileSpreadsheet, Zap,
    Search, Filter, Users, GraduationCap, MapPin,
    ChevronLeft, ChevronRight, X, CheckCircle2
} from 'lucide-react';
import { collection, query, where, documentId, getDocs } from 'firebase/firestore';
import * as XLSX from 'xlsx';
import { useNavigate, useSearchParams } from 'react-router-dom';
import type { StaffMember } from '../../../store/useStore';
import type { Cohort } from '../../../types';
import { db } from '../../../lib/firebase';
import { useStore } from '../../../store/useStore';
import { useToast } from '../../common/Toast/Toast';
import { useStickyDockOffset } from '../../../hooks/useStickyDockOffset';
import './CohortsView.css';

interface CohortsViewProps {
    cohorts: Cohort[];
    staff: StaffMember[];
    onAdd: () => void;
    onEdit: (cohort: Cohort) => void;
    onArchive: (cohort: Cohort) => void;
}

export interface CohortCardProps {
    cohort: Cohort;
    facilitatorName: string;
    assessorName?: string;
    moderatorName?: string;
    campusName?: string;
    statusBadge?: React.ReactNode;
    headerActions?: React.ReactNode;
    extraContent?: React.ReactNode;
    footerActions?: React.ReactNode;
}

/* ── REUSABLE ARCHITECTURAL COHORT CARD ── */
export const CohortCard: React.FC<CohortCardProps> = ({
    cohort,
    facilitatorName,
    assessorName,
    moderatorName,
    campusName = 'Online / Hybrid',
    statusBadge,
    headerActions,
    extraContent,
    footerActions,
}) => {
    const isBootcamp = (cohort as any).type === 'bootcamp' || (cohort as any).isBootcamp === true;
    const seatCount = cohort.learnerIds?.length || 0;

    return (
        <article className={`do-cohort-card ${isBootcamp ? 'do-t-warn' : 'do-t-ok'}`}>
            <div className="do-cohort-card__head">
                <div className="do-cohort-card__title-wrap">
                    {statusBadge || (
                        <span className={`do-status ${isBootcamp ? 'do-t-warn' : 'do-t-ok'}`}>
                            {isBootcamp ? <><Zap size={10} /> Bootcamp</> : <><GraduationCap size={10} /> QCTO</>}
                        </span>
                    )}
                    <h3 className="do-cohort-card__name">{cohort.name}</h3>
                </div>

                {headerActions && (
                    <div className="do-cohort-card__icon-actions">
                        {headerActions}
                    </div>
                )}
            </div>

            <div className="do-cohort-card__dates">
                <Calendar size={13} />
                <span>{cohort.startDate} — {cohort.endDate}</span>
            </div>

            <div className="do-cohort-card__roles">
                <div className="do-cohort-role">
                    <span className="do-cohort-role__dot" style={{ background: 'var(--do-ink)' }} />
                    <span className="do-cohort-role__label">Facilitator</span>
                    <span className="do-cohort-role__val">{facilitatorName}</span>
                </div>

                {!isBootcamp ? (
                    <>
                        {assessorName !== undefined && (
                            <div className="do-cohort-role">
                                <span className="do-cohort-role__dot" style={{ background: '#dc2626' }} />
                                <span className="do-cohort-role__label">Assessor</span>
                                <span className="do-cohort-role__val">{assessorName}</span>
                            </div>
                        )}
                        {moderatorName !== undefined && (
                            <div className="do-cohort-role">
                                <span className="do-cohort-role__dot" style={{ background: 'var(--do-accent-deep)' }} />
                                <span className="do-cohort-role__label">Moderator</span>
                                <span className="do-cohort-role__val">{moderatorName}</span>
                            </div>
                        )}
                    </>
                ) : (
                    <>
                        <div className="do-cohort-role">
                            <MapPin size={12} color="#7c3aed" />
                            <span className="do-cohort-role__label">Location</span>
                            <span className="do-cohort-role__val">{campusName}</span>
                        </div>
                        <div className="do-cohort-role">
                            <Users size={12} color="#d97706" />
                            <span className="do-cohort-role__label">Applicants</span>
                            <span className="do-cohort-role__val">{seatCount} Registered</span>
                        </div>
                    </>
                )}
            </div>

            {extraContent}

            {footerActions && (
                <div className="do-cohort-card__foot">
                    {footerActions}
                </div>
            )}
        </article>
    );
};

const PAGE_SIZE_OPTIONS = [12, 24, 48] as const;
const DEFAULT_PAGE_SIZE = 12;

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

const CohortOverviewStatCard: React.FC<{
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

// ─── QCTO HELPERS ────────────────────────────────────────────────────────

const formatQCTODate = (dateString?: string) => {
    if (!dateString) return '';
    const d = new Date(dateString);
    if (isNaN(d.getTime())) return '';
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}${month}${day}`;
};

const getDOBFromID = (idNumber: string) => {
    const cleanId = String(idNumber || '').replace(/\s/g, '');
    if (cleanId.length !== 13) return '';
    try {
        let year = parseInt(cleanId.substring(0, 2), 10);
        const month = cleanId.substring(2, 4);
        const day = cleanId.substring(4, 6);
        const currentYearShort = new Date().getFullYear() % 100;
        year += year <= currentYearShort ? 2000 : 1900;
        return `${year}${month}${day}`;
    } catch {
        return '';
    }
};

const createTextCell = (val: any) => ({
    t: 's',
    v: String(val === null || val === undefined ? '' : val),
    z: '@'
});

export const CohortsView: React.FC<CohortsViewProps> = ({ cohorts, staff, onAdd, onEdit, onArchive }) => {
    const navigate = useNavigate();
    const toast = useToast();
    const [searchParams, setSearchParams] = useSearchParams();
    const { settings, user, programmes } = useStore();
    const { dockRef } = useStickyDockOffset();

    const [exportingCohort, setExportingCohort] = useState<string | null>(null);
    const [isMasterExporting, setIsMasterExporting] = useState(false);

    // ─── URL-BOUND FILTER & PAGINATION STATE ───
    const urlSearch = searchParams.get('q') || '';
    const typeFilter = (searchParams.get('type') as 'all' | 'qcto' | 'bootcamp') || 'all';
    const rawLimit = parseInt(searchParams.get('limit') || String(DEFAULT_PAGE_SIZE), 10);
    const itemsPerPage = PAGE_SIZE_OPTIONS.includes(rawLimit as any) ? rawLimit : DEFAULT_PAGE_SIZE;
    const rawPage = parseInt(searchParams.get('page') || '1', 10);
    const currentPage = Number.isFinite(rawPage) && rawPage >= 1 ? rawPage : 1;

    const [localSearch, setLocalSearch] = useState(urlSearch);

    const updateUrlParam = (key: string, value: string | number | null) => {
        const nextParams = new URLSearchParams(searchParams);
        const isDefaultLimit = key === 'limit' && Number(value) === DEFAULT_PAGE_SIZE;

        if (!value || value === 'all' || isDefaultLimit) {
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
    }, [localSearch]);

    const handleClearFilters = () => {
        const nextParams = new URLSearchParams(searchParams);
        ['q', 'type', 'page'].forEach(k => nextParams.delete(k));
        setLocalSearch('');
        setSearchParams(nextParams, { replace: true });
    };

    const hasActiveFilters = urlSearch !== '' || typeFilter !== 'all';

    const getStaffName = (id: string) => staff.find(s => s.id === id)?.fullName || 'Unassigned';

    // ─── AGGREGATE METRICS & FILTERING ───
    const cohortMetrics = useMemo(() => {
        const total = cohorts.length;
        let bootcampCount = 0;
        let qctoCount = 0;
        let totalLearnerSeats = 0;

        cohorts.forEach(c => {
            const isBc = (c as any).type === 'bootcamp' || (c as any).isBootcamp === true;
            if (isBc) bootcampCount++;
            else qctoCount++;
            totalLearnerSeats += c.learnerIds?.length || 0;
        });

        return {
            total,
            qctoCount,
            bootcampCount,
            totalLearnerSeats,
            qctoPct: total > 0 ? Math.round((qctoCount / total) * 100) : 0,
            bootcampPct: total > 0 ? Math.round((bootcampCount / total) * 100) : 0,
        };
    }, [cohorts]);

    const filteredCohorts = useMemo(() => {
        const s = urlSearch.trim().toLowerCase();
        return cohorts.filter(cohort => {
            const isBc = (cohort as any).type === 'bootcamp' || (cohort as any).isBootcamp === true;
            if (typeFilter === 'bootcamp' && !isBc) return false;
            if (typeFilter === 'qcto' && isBc) return false;

            if (s) {
                const facilitatorName = getStaffName(cohort.facilitatorId).toLowerCase();
                const campusName = (settings?.campuses?.find((c: any) => c.id === cohort.campusId)?.name || '').toLowerCase();
                return (
                    (cohort.name || '').toLowerCase().includes(s) ||
                    facilitatorName.includes(s) ||
                    campusName.includes(s)
                );
            }

            return true;
        });
    }, [cohorts, typeFilter, urlSearch, staff, settings?.campuses]);

    const totalPages = Math.max(1, Math.ceil(filteredCohorts.length / itemsPerPage));
    const safePage = Math.min(currentPage, totalPages);

    useEffect(() => {
        if (currentPage > totalPages && filteredCohorts.length > 0) {
            updateUrlParam('page', totalPages);
        }
    }, [currentPage, totalPages, filteredCohorts.length]);

    const paginatedCohorts = useMemo(() => {
        const startIdx = (safePage - 1) * itemsPerPage;
        return filteredCohorts.slice(startIdx, startIdx + itemsPerPage);
    }, [filteredCohorts, safePage, itemsPerPage]);

    const rangeStart = filteredCohorts.length === 0 ? 0 : (safePage - 1) * itemsPerPage + 1;
    const rangeEnd = Math.min(safePage * itemsPerPage, filteredCohorts.length);

    const handleMasterInstitutionalExport = async () => {
        const allLearnerIds = Array.from(new Set(cohorts.flatMap(c => c.learnerIds)));
        if (allLearnerIds.length === 0) {
            toast.error("No learners found to export.");
            return;
        }

        setIsMasterExporting(true);
        try {
            const learners: any[] = [];
            const chunks = [];
            for (let i = 0; i < allLearnerIds.length; i += 10) {
                chunks.push(allLearnerIds.slice(i, i + 10));
            }

            for (const chunk of chunks) {
                const q = query(collection(db, 'learners'), where(documentId(), 'in', chunk));
                const snap = await getDocs(q);
                snap.forEach(doc => learners.push({ id: doc.id, ...doc.data() }));
            }

            const rows = [
                ["Full Name", "ID Number", "Email", "Phone", "Equity", "Gender", "Province", "Compliance Status"].map(createTextCell)
            ];

            learners.forEach(l => {
                rows.push([
                    l.fullName,
                    l.idNumber,
                    l.email,
                    l.phone,
                    l.demographics?.equityCode,
                    l.demographics?.genderCode,
                    l.demographics?.provinceCode,
                    l.profileCompleted ? "Verified" : "Pending"
                ].map(createTextCell));
            });

            const wb = XLSX.utils.book_new();
            const ws = XLSX.utils.aoa_to_sheet(rows);
            XLSX.utils.book_append_sheet(wb, ws, "Master Learner Registry");

            const today = formatQCTODate(new Date().toISOString());
            const instName = (settings?.institutionName || 'Institution').replace(/[^a-zA-Z0-9]/g, '_');
            XLSX.writeFile(wb, `Master_Registry_${today}_${instName}.xlsx`);
            toast.success("Master spreadsheet generated.");
        } catch (err) {
            console.error(err);
            toast.error("Institutional export failed.");
        } finally {
            setIsMasterExporting(false);
        }
    };

    const handleQCTOExport = async (cohort: Cohort) => {
        if (!cohort.learnerIds || cohort.learnerIds.length === 0) {
            toast.error('Cannot export an empty cohort.');
            return;
        }

        setExportingCohort(cohort.id);
        toast.info('Generating QCTO LEISA file...');

        try {
            const learners: any[] = [];
            const chunks = [];
            for (let i = 0; i < cohort.learnerIds.length; i += 10) {
                chunks.push(cohort.learnerIds.slice(i, i + 10));
            }

            for (const chunk of chunks) {
                const q = query(collection(db, 'learners'), where(documentId(), 'in', chunk));
                const snap = await getDocs(q);
                snap.forEach(doc => learners.push({ id: doc.id, ...doc.data() }));
            }

            const activeCampus = settings?.campuses?.find((c: any) => c.id === cohort.campusId)
                || settings?.campuses?.find((c: any) => c.isDefault)
                || settings?.campuses?.[0];

            const mainInstitutionName = settings?.institutionName || 'mLab Southern Africa';
            const rawSdpCode = activeCampus?.siteAccreditationNumber?.trim() || 'SDP_PENDING';

            const targetProgId = (cohort as any).programmeId || (cohort as any).qualificationId;
            const qualObj = programmes.find(p => p.id === targetProgId || (p as any).saqaId === targetProgId);

            const saqaId = String((qualObj as any)?.saqaId || targetProgId || '000000');
            const qualNameForHeader = qualObj?.name || 'Qualification Name Missing';

            const todayQCTO = formatQCTODate(new Date().toISOString());
            const expectedCompletion = formatQCTODate(cohort.endDate);

            const headers = [
                "SDP Code", "Qualification Id", "National Id", "Learner Alternate ID", "Alternative Id Type",
                "Equity Code", "Nationality Code", "Home Language Code", "Gender Code", "Citizen Resident Status Code",
                "Socioeconomic Status Code", "Disability Status Code", "Disability Rating", "Immigrant Status",
                "Learner Last Name", "Learner First Name", "Learner Middle Name", "Learner Title", "Learner Birth Date",
                "Learner Home Address 1", "Learner Home Address 2", "Learner Home Address 3",
                "Learner Postal Address 1", "Learner Postal Address 2", "Learner Postal Address 3",
                "Learner Home Address Postal Code", "Learner Postal Address Post Code",
                "Learner Phone Number", "Learner Cell Phone Number", "Learner Fax Number", "Learner Email Address",
                "Province Code", "STATSSA Area Code", "POPI Act Agree", "POPI Act Date",
                "Expected Training Completion Date", "Statement of Results Status", "Statement of Results Issue Date",
                "Assessment Centre Code", "Learner Readiness for EISA Type Id", "FLC", "FLC Statement of result number", "Date Stamp"
            ];

            const dataRows = [headers.map(createTextCell)];

            learners.forEach(learner => {
                const d = learner.demographics || {};
                const names = (learner.fullName || '').trim().split(' ');
                const lastName = names.length > 1 ? names.pop() : '';
                const firstNames = names.join(' ');
                const title = d.learnerTitle || (d.genderCode === 'F' ? 'Ms' : 'Mr');

                const actualSorStatus = d.statementOfResultsStatus || (d as any).sorStatus || "02";
                const actualSorDate = d.statementOfResultsIssueDate || (d as any).sorIssueDate || "";
                const actualEisaId = d.learnerReadinessForEISATypeId || (d as any).eisaReadinessId || "1";
                const actualFlcStatus = d.flc || (d as any).flcStatus || "06";
                const actualFlcResultNumber = d.flcStatementOfResultNumber || (d as any).flcResultNumber || "";

                let formattedSorDate = "";
                if (actualSorDate) {
                    const dateParts = actualSorDate.split('-');
                    if (dateParts.length === 3) {
                        if (dateParts[0].length === 4 && dateParts[1].length === 2 && dateParts[2].length === 2) {
                            formattedSorDate = `${dateParts[0]}${dateParts[1]}${dateParts[2]}`;
                        } else if (dateParts[2].length === 4) {
                            formattedSorDate = `${dateParts[2]}${dateParts[1]}${dateParts[0]}`;
                        }
                    }
                }

                let formattedPopiDate = todayQCTO;
                if (d.popiActDate) {
                    const popiParts = d.popiActDate.split('-');
                    if (popiParts.length === 3) {
                        if (popiParts[0].length === 4) formattedPopiDate = `${popiParts[0]}${popiParts[1]}${popiParts[2]}`;
                        else if (popiParts[2].length === 4) formattedPopiDate = `${popiParts[2]}${popiParts[1]}${popiParts[0]}`;
                    }
                }

                let formattedExpCompletion = expectedCompletion;
                if (d.expectedTrainingCompletionDate) {
                    const expParts = d.expectedTrainingCompletionDate.split('-');
                    if (expParts.length === 3) {
                        if (expParts[0].length === 4) formattedExpCompletion = `${expParts[0]}${expParts[1]}${expParts[2]}`;
                        else if (expParts[2].length === 4) formattedExpCompletion = `${expParts[2]}${expParts[1]}${expParts[0]}`;
                    }
                }

                dataRows.push([
                    rawSdpCode,
                    saqaId,
                    learner.idNumber,
                    d.learnerAlternateId || "",
                    d.alternativeIdType || "533",
                    d.equityCode || "",
                    d.nationalityCode || (d.citizenResidentStatusCode === 'SA' ? 'SA' : 'O'),
                    d.homeLanguageCode || "",
                    d.genderCode || "",
                    d.citizenResidentStatusCode || 'SA',
                    d.socioeconomicStatusCode || "01",
                    d.disabilityStatusCode || 'N',
                    d.disabilityRating || "",
                    d.immigrantStatus || "03",
                    lastName,
                    firstNames,
                    d.learnerMiddleName || "",
                    title,
                    getDOBFromID(learner.idNumber),
                    d.learnerHomeAddress1 || "",
                    d.learnerHomeAddress2 || "",
                    d.learnerHomeAddress3 || "",
                    d.learnerPostalAddress1 || d.learnerHomeAddress1 || "",
                    d.learnerPostalAddress2 || d.learnerHomeAddress2 || "",
                    d.learnerPostalAddress3 || "",
                    d.learnerHomeAddressPostalCode || "",
                    d.learnerPostalAddressPostCode || d.learnerHomeAddressPostalCode || "",
                    d.learnerPhoneNumber || learner.phone || "",
                    d.learnerPhoneNumber || learner.phone || "",
                    d.learnerFaxNumber || "",
                    d.learnerEmailAddress || learner.email || "",
                    d.provinceCode || "",
                    d.statsaaAreaCode || (d as any).statssaAreaCode || "",
                    d.popiActAgree === 'No' ? 'N' : 'Y',
                    formattedPopiDate,
                    formattedExpCompletion,
                    actualSorStatus,
                    actualSorStatus === "01" ? formattedSorDate : "",
                    d.assessmentCentreCode || "",
                    actualEisaId,
                    actualFlcStatus,
                    actualFlcResultNumber,
                    d.dateStamp || todayQCTO
                ].map(createTextCell));
            });

            const wb = XLSX.utils.book_new();

            const instructions = [
                ["DETAILS: (COMPULSORY INFORMATION)"],
                ["Name and Surname of Compiler:", user?.fullName || ''],
                ["Email address:", user?.email || ''],
                ["Contact Number of Compiler:", (user as any)?.phone || ''],
                ["Contact Number of Institution:", settings?.phone || ''],
                ["Name of Qualification:", qualNameForHeader],
                ["Start Date:", cohort.startDate],
                ["Expected Completion Date:", cohort.endDate],
                ["Name of SDP:", mainInstitutionName],
                ["Address of SDP:", activeCampus?.address || (settings as any)?.institutionAddress || ''],
                ["Province:", activeCampus?.province || (settings as any)?.institutionProvince || ''],
                [],
                ["-------------------------------------------------"],
                ["QCTO LEISA Data Load File (Text Encapsulated)"],
                ["SDP Code:", rawSdpCode],
                ["SAQA Qualification ID:", saqaId],
                ["Total Learners:", learners.length],
                ["Export Date:", new Date().toLocaleDateString()]
            ].map(row => row.map(createTextCell));

            const wsInstructions = XLSX.utils.aoa_to_sheet(instructions);
            wsInstructions['!cols'] = [{ wch: 35 }, { wch: 65 }];
            XLSX.utils.book_append_sheet(wb, wsInstructions, "Instructions");

            const wsData = XLSX.utils.aoa_to_sheet(dataRows);
            XLSX.utils.book_append_sheet(wb, wsData, "Learner Enrolment and EISA");

            const safeInstitutionName = mainInstitutionName.replace(/[^a-zA-Z0-9]/g, '_');
            const fileName = `LEISA${todayQCTO}-${safeInstitutionName}.xlsx`;

            XLSX.writeFile(wb, fileName);
            toast.success(`QCTO Compliant file generated: ${fileName}`);
        } catch (error) {
            console.error(error);
            toast.error("Export failed. Ensure institutional settings are configured.");
        } finally {
            setExportingCohort(null);
        }
    };

    return (
        <div className="do-page do-cohorts-page" style={{ padding: 0 }}>

            {/* ── LAYER 1 · HERO (Scrolls away naturally) ── */}
            <header className="do-hero">
                <div className="do-hero__left">
                    <div className="do-hero__icon"><Layers size={28} /></div>
                    <div>
                        <span className="do-hero__eyebrow">People & Cohorts · Delivery</span>
                        <h1 className="do-hero__title">Active Classes (Cohorts)</h1>
                        <p className="do-hero__sub">
                            Manage training groups, facilitator assignments, and compliant QCTO LEISA reporting.
                        </p>
                    </div>
                </div>

                <div className="do-hero__right">
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                        <button
                            type="button"
                            className="do-btn do-btn--hero-ghost"
                            onClick={handleMasterInstitutionalExport}
                            disabled={isMasterExporting}
                        >
                            {isMasterExporting ? <Loader2 size={14} className="spin" /> : <FileSpreadsheet size={14} />}
                            Master Export
                        </button>
                        <button
                            type="button"
                            className="do-btn do-btn--accent"
                            onClick={onAdd}
                        >
                            <Plus size={14} /> Create New Cohort
                        </button>
                    </div>
                    <span className="do-pill is-ok">
                        <CheckCircle2 size={12} /> {cohortMetrics.total} Active Cohort{cohortMetrics.total !== 1 ? 's' : ''}
                    </span>
                </div>
            </header>

            {/* ── LAYER 2 · FLOATING KPI CARDS (Scrolls away naturally) ── */}
            <section className="do-actions" aria-label="Cohort Overview Metrics">
                <CohortOverviewStatCard
                    index={0}
                    tone="info"
                    icon={<Layers size={18} />}
                    label="Active Classes"
                    status="In delivery"
                    value={cohortMetrics.total}
                    pct={100}
                    ofText="total cohorts"
                    hint={`${cohortMetrics.totalLearnerSeats.toLocaleString()} total assigned learner seats`}
                    onClick={() => updateUrlParam('type', 'all')}
                />
                <CohortOverviewStatCard
                    index={1}
                    tone="ok"
                    icon={<GraduationCap size={18} />}
                    label="QCTO Programmes"
                    status={`${cohortMetrics.qctoPct}% of classes`}
                    value={cohortMetrics.qctoCount}
                    pct={cohortMetrics.qctoPct}
                    ofText={`of ${cohortMetrics.total} cohorts`}
                    hint="Accredited full qualifications with LEISA export"
                    onClick={() => updateUrlParam('type', 'qcto')}
                />
                <CohortOverviewStatCard
                    index={2}
                    tone="warn"
                    icon={<Zap size={18} />}
                    label="Bootcamp Cohorts"
                    status={`${cohortMetrics.bootcampPct}% of classes`}
                    value={cohortMetrics.bootcampCount}
                    pct={cohortMetrics.bootcampPct}
                    ofText={`of ${cohortMetrics.total} cohorts`}
                    hint="Pre-selection & short-course delivery tracks"
                    onClick={() => updateUrlParam('type', 'bootcamp')}
                />
            </section>

            {/* ── LAYER 3 · STICKY CONTROL DOCK (Locks cleanly at top: 0) ── */}
            <div ref={dockRef} className="do-sticky-dock">
                <div className="do-toolbar">
                    <div className="do-toolbar__left" style={{ flex: 1 }}>
                        <div className="do-field" style={{ flex: 1, minWidth: 260, maxWidth: 420 }}>
                            <Search size={14} />
                            <input
                                type="text"
                                placeholder="Search by cohort name, facilitator, or location…"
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
                            <span>Track:</span>
                            <select
                                value={typeFilter}
                                onChange={e => updateUrlParam('type', e.target.value)}
                            >
                                <option value="all">All Tracks ({cohortMetrics.total})</option>
                                <option value="qcto">QCTO Programmes ({cohortMetrics.qctoCount})</option>
                                <option value="bootcamp">Bootcamps ({cohortMetrics.bootcampCount})</option>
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
                                aria-label="Cohorts per page"
                            >
                                {PAGE_SIZE_OPTIONS.map(opt => (
                                    <option key={opt} value={opt}>{opt}</option>
                                ))}
                            </select>
                        </div>

                        <span className="do-chip">
                            Showing {rangeStart}–{rangeEnd} of {filteredCohorts.length}
                        </span>
                    </div>
                </div>
            </div>

            {/* ── LAYER 4 · SCROLLING COHORT CARDS GRID ── */}
            {paginatedCohorts.length > 0 ? (
                <div className="do-cohort-grid" style={{ marginTop: '1rem' }}>
                    {paginatedCohorts.map(cohort => {
                        const isBootcamp = (cohort as any).type === 'bootcamp' || (cohort as any).isBootcamp === true;
                        const campusName = settings?.campuses?.find((c: any) => c.id === cohort.campusId)?.name || 'Online / Hybrid';

                        return (
                            <CohortCard
                                key={cohort.id}
                                cohort={cohort}
                                facilitatorName={getStaffName(cohort.facilitatorId)}
                                assessorName={getStaffName(cohort.assessorId)}
                                moderatorName={getStaffName(cohort.moderatorId)}
                                campusName={campusName}
                                headerActions={
                                    <>
                                        <button
                                            type="button"
                                            className="do-btn do-btn--outline do-btn--xs"
                                            onClick={() => onEdit(cohort)}
                                            title="Edit Details"
                                            aria-label="Edit Details"
                                        >
                                            <Edit size={13} />
                                        </button>
                                        <button
                                            type="button"
                                            className="do-btn do-btn--outline do-btn--xs"
                                            onClick={() => onArchive(cohort)}
                                            title="Archive Class"
                                            aria-label="Archive Class"
                                        >
                                            <Archive size={13} />
                                        </button>
                                    </>
                                }
                                footerActions={
                                    <>
                                        {!isBootcamp && (
                                            <button
                                                type="button"
                                                className="do-btn do-btn--outline"
                                                style={{ flex: 1, justifyContent: 'center' }}
                                                onClick={() => handleQCTOExport(cohort)}
                                                disabled={exportingCohort === cohort.id}
                                            >
                                                {exportingCohort === cohort.id
                                                    ? <><Loader2 className="spin" size={13} /> Compiling…</>
                                                    : <><DownloadCloud size={13} /> Export LEISA</>}
                                            </button>
                                        )}
                                        <button
                                            type="button"
                                            className="do-btn do-btn--ink"
                                            style={{ flex: 1, justifyContent: 'center' }}
                                            onClick={() => navigate(`/cohorts/${cohort.id}`)}
                                        >
                                            Manage <ArrowRight size={13} />
                                        </button>
                                    </>
                                }
                            />
                        );
                    })}
                </div>
            ) : (
                <div className="do-panel" style={{ marginTop: '1rem' }}>
                    <div className="do-empty">
                        {hasActiveFilters
                            ? 'No cohorts match your current search or filter criteria.'
                            : 'No cohorts yet. Create a class to get started with learner tracking.'}
                    </div>
                </div>
            )}

            {/* ── PAGINATION BAR ── */}
            {filteredCohorts.length > 0 && (
                <div className="do-panel" style={{ marginTop: '1.25rem' }}>
                    <div className="do-pagination">
                        <span>
                            Showing <strong>{rangeStart}</strong>–<strong>{rangeEnd}</strong> of <strong>{filteredCohorts.length}</strong> cohort{filteredCohorts.length !== 1 ? 's' : ''}
                        </span>

                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                            <div className="do-field" style={{ height: 32 }}>
                                <span>Per page:</span>
                                <select
                                    value={itemsPerPage}
                                    onChange={e => updateUrlParam('limit', Number(e.target.value))}
                                    aria-label="Select cohorts per page"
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
                </div>
            )}
        </div>
    );
};



// // src/components/views/CohortsView.tsx

// import React, { useState, useMemo, useEffect } from 'react';
// import {
//     Plus, Archive, Calendar, Layers, ArrowRight,
//     Edit, DownloadCloud, Loader2, FileSpreadsheet, Zap,
//     Search, Filter, Users, GraduationCap, MapPin,
//     ChevronLeft, ChevronRight, X, CheckCircle2
// } from 'lucide-react';
// import { collection, query, where, documentId, getDocs } from 'firebase/firestore';
// import * as XLSX from 'xlsx';
// import { useNavigate, useSearchParams } from 'react-router-dom';
// import type { StaffMember } from '../../../store/useStore';
// import type { Cohort } from '../../../types';
// import { db } from '../../../lib/firebase';
// import { useStore } from '../../../store/useStore';
// import { useToast } from '../../common/Toast/Toast';
// import { useStickyDockOffset } from '../../../hooks/useStickyDockOffset';
// // import './DashboardOverview/DashboardOverview.css';
// import './CohortsView.css';

// interface CohortsViewProps {
//     cohorts: Cohort[];
//     staff: StaffMember[];
//     onAdd: () => void;
//     onEdit: (cohort: Cohort) => void;
//     onArchive: (cohort: Cohort) => void;
// }

// const PAGE_SIZE_OPTIONS = [12, 24, 48] as const;
// const DEFAULT_PAGE_SIZE = 12;

// type Tone = 'ok' | 'info' | 'warn' | 'crit' | 'neutral' | 'violet';

// const SEGMENTS = 24;

// const SegmentedMeter: React.FC<{ pct: number; value: number }> = ({ pct, value }) => {
//     const clamped = Math.max(0, Math.min(100, pct));
//     const filled = value > 0 ? Math.max(1, Math.round((clamped / 100) * SEGMENTS)) : 0;
//     return (
//         <div className="do-meter" role="img" aria-label={`${clamped} percent`}>
//             {Array.from({ length: SEGMENTS }).map((_, i) => (
//                 <span key={i} className={`do-meter__seg ${i < filled ? 'is-on' : ''}`} style={{ ['--i' as any]: i }} />
//             ))}
//         </div>
//     );
// };

// const CohortOverviewStatCard: React.FC<{
//     index?: number;
//     tone: Tone;
//     icon: React.ReactNode;
//     label: string;
//     status: string;
//     value: number | string;
//     pct: number;
//     ofText?: string;
//     hint: string;
//     onClick?: () => void;
// }> = ({ index = 0, tone, icon, label, status, value, pct, ofText, hint, onClick }) => {
//     const Tag: any = onClick ? 'button' : 'div';
//     const numericVal = typeof value === 'number' ? value : pct;

//     return (
//         <Tag
//             type={onClick ? 'button' : undefined}
//             onClick={onClick}
//             className={`do-card do-t-${tone} ${onClick ? 'is-link' : ''}`}
//             style={{ ['--i' as any]: index }}
//         >
//             <span className="do-card__top">
//                 <span className="do-card__icon">{icon}</span>
//                 <span className="do-card__label">{label}</span>
//                 <span className="do-status">{status}</span>
//             </span>

//             <span className="do-card__figure">
//                 <span className="do-card__value">{typeof value === 'number' ? value.toLocaleString() : value}</span>
//                 {ofText && <span className="do-card__of">{ofText}</span>}
//             </span>

//             <SegmentedMeter pct={pct} value={numericVal} />

//             <span className="do-card__foot">
//                 <span>{hint}</span>
//             </span>
//         </Tag>
//     );
// };

// // ─── QCTO HELPERS ────────────────────────────────────────────────────────

// const formatQCTODate = (dateString?: string) => {
//     if (!dateString) return '';
//     const d = new Date(dateString);
//     if (isNaN(d.getTime())) return '';
//     const year = d.getFullYear();
//     const month = String(d.getMonth() + 1).padStart(2, '0');
//     const day = String(d.getDate()).padStart(2, '0');
//     return `${year}${month}${day}`;
// };

// const getDOBFromID = (idNumber: string) => {
//     const cleanId = String(idNumber || '').replace(/\s/g, '');
//     if (cleanId.length !== 13) return '';
//     try {
//         let year = parseInt(cleanId.substring(0, 2), 10);
//         const month = cleanId.substring(2, 4);
//         const day = cleanId.substring(4, 6);
//         const currentYearShort = new Date().getFullYear() % 100;
//         year += year <= currentYearShort ? 2000 : 1900;
//         return `${year}${month}${day}`;
//     } catch {
//         return '';
//     }
// };

// const createTextCell = (val: any) => ({
//     t: 's',
//     v: String(val === null || val === undefined ? '' : val),
//     z: '@'
// });

// export const CohortsView: React.FC<CohortsViewProps> = ({ cohorts, staff, onAdd, onEdit, onArchive }) => {
//     const navigate = useNavigate();
//     const toast = useToast();
//     const [searchParams, setSearchParams] = useSearchParams();
//     const { settings, user, programmes } = useStore();
//     const { dockRef } = useStickyDockOffset();

//     const [exportingCohort, setExportingCohort] = useState<string | null>(null);
//     const [isMasterExporting, setIsMasterExporting] = useState(false);

//     // ─── URL-BOUND FILTER & PAGINATION STATE ───
//     const urlSearch = searchParams.get('q') || '';
//     const typeFilter = (searchParams.get('type') as 'all' | 'qcto' | 'bootcamp') || 'all';
//     const rawLimit = parseInt(searchParams.get('limit') || String(DEFAULT_PAGE_SIZE), 10);
//     const itemsPerPage = PAGE_SIZE_OPTIONS.includes(rawLimit as any) ? rawLimit : DEFAULT_PAGE_SIZE;
//     const rawPage = parseInt(searchParams.get('page') || '1', 10);
//     const currentPage = Number.isFinite(rawPage) && rawPage >= 1 ? rawPage : 1;

//     const [localSearch, setLocalSearch] = useState(urlSearch);

//     const updateUrlParam = (key: string, value: string | number | null) => {
//         const nextParams = new URLSearchParams(searchParams);
//         const isDefaultLimit = key === 'limit' && Number(value) === DEFAULT_PAGE_SIZE;

//         if (!value || value === 'all' || isDefaultLimit) {
//             nextParams.delete(key);
//         } else {
//             nextParams.set(key, String(value));
//         }

//         if (key !== 'page') {
//             nextParams.delete('page');
//         }

//         setSearchParams(nextParams, { replace: true });
//     };

//     useEffect(() => {
//         setLocalSearch(urlSearch);
//     }, [urlSearch]);

//     useEffect(() => {
//         const timer = setTimeout(() => {
//             if (localSearch !== urlSearch) {
//                 updateUrlParam('q', localSearch || null);
//             }
//         }, 300);
//         return () => clearTimeout(timer);
//     }, [localSearch]);

//     const handleClearFilters = () => {
//         const nextParams = new URLSearchParams(searchParams);
//         ['q', 'type', 'page'].forEach(k => nextParams.delete(k));
//         setLocalSearch('');
//         setSearchParams(nextParams, { replace: true });
//     };

//     const hasActiveFilters = urlSearch !== '' || typeFilter !== 'all';

//     const getStaffName = (id: string) => staff.find(s => s.id === id)?.fullName || 'Unassigned';

//     // ─── AGGREGATE METRICS & FILTERING ───
//     const cohortMetrics = useMemo(() => {
//         const total = cohorts.length;
//         let bootcampCount = 0;
//         let qctoCount = 0;
//         let totalLearnerSeats = 0;

//         cohorts.forEach(c => {
//             const isBc = (c as any).type === 'bootcamp' || (c as any).isBootcamp === true;
//             if (isBc) bootcampCount++;
//             else qctoCount++;
//             totalLearnerSeats += c.learnerIds?.length || 0;
//         });

//         return {
//             total,
//             qctoCount,
//             bootcampCount,
//             totalLearnerSeats,
//             qctoPct: total > 0 ? Math.round((qctoCount / total) * 100) : 0,
//             bootcampPct: total > 0 ? Math.round((bootcampCount / total) * 100) : 0,
//         };
//     }, [cohorts]);

//     const filteredCohorts = useMemo(() => {
//         const s = urlSearch.trim().toLowerCase();
//         return cohorts.filter(cohort => {
//             const isBc = (cohort as any).type === 'bootcamp' || (cohort as any).isBootcamp === true;
//             if (typeFilter === 'bootcamp' && !isBc) return false;
//             if (typeFilter === 'qcto' && isBc) return false;

//             if (s) {
//                 const facilitatorName = getStaffName(cohort.facilitatorId).toLowerCase();
//                 const campusName = (settings?.campuses?.find((c: any) => c.id === cohort.campusId)?.name || '').toLowerCase();
//                 return (
//                     (cohort.name || '').toLowerCase().includes(s) ||
//                     facilitatorName.includes(s) ||
//                     campusName.includes(s)
//                 );
//             }

//             return true;
//         });
//     }, [cohorts, typeFilter, urlSearch, staff, settings?.campuses]);

//     const totalPages = Math.max(1, Math.ceil(filteredCohorts.length / itemsPerPage));
//     const safePage = Math.min(currentPage, totalPages);

//     useEffect(() => {
//         if (currentPage > totalPages && filteredCohorts.length > 0) {
//             updateUrlParam('page', totalPages);
//         }
//     }, [currentPage, totalPages, filteredCohorts.length]);

//     const paginatedCohorts = useMemo(() => {
//         const startIdx = (safePage - 1) * itemsPerPage;
//         return filteredCohorts.slice(startIdx, startIdx + itemsPerPage);
//     }, [filteredCohorts, safePage, itemsPerPage]);

//     const rangeStart = filteredCohorts.length === 0 ? 0 : (safePage - 1) * itemsPerPage + 1;
//     const rangeEnd = Math.min(safePage * itemsPerPage, filteredCohorts.length);

//     const handleMasterInstitutionalExport = async () => {
//         const allLearnerIds = Array.from(new Set(cohorts.flatMap(c => c.learnerIds)));
//         if (allLearnerIds.length === 0) {
//             toast.error("No learners found to export.");
//             return;
//         }

//         setIsMasterExporting(true);
//         try {
//             const learners: any[] = [];
//             const chunks = [];
//             for (let i = 0; i < allLearnerIds.length; i += 10) {
//                 chunks.push(allLearnerIds.slice(i, i + 10));
//             }

//             for (const chunk of chunks) {
//                 const q = query(collection(db, 'learners'), where(documentId(), 'in', chunk));
//                 const snap = await getDocs(q);
//                 snap.forEach(doc => learners.push({ id: doc.id, ...doc.data() }));
//             }

//             const rows = [
//                 ["Full Name", "ID Number", "Email", "Phone", "Equity", "Gender", "Province", "Compliance Status"].map(createTextCell)
//             ];

//             learners.forEach(l => {
//                 rows.push([
//                     l.fullName,
//                     l.idNumber,
//                     l.email,
//                     l.phone,
//                     l.demographics?.equityCode,
//                     l.demographics?.genderCode,
//                     l.demographics?.provinceCode,
//                     l.profileCompleted ? "Verified" : "Pending"
//                 ].map(createTextCell));
//             });

//             const wb = XLSX.utils.book_new();
//             const ws = XLSX.utils.aoa_to_sheet(rows);
//             XLSX.utils.book_append_sheet(wb, ws, "Master Learner Registry");

//             const today = formatQCTODate(new Date().toISOString());
//             const instName = (settings?.institutionName || 'Institution').replace(/[^a-zA-Z0-9]/g, '_');
//             XLSX.writeFile(wb, `Master_Registry_${today}_${instName}.xlsx`);
//             toast.success("Master spreadsheet generated.");
//         } catch (err) {
//             console.error(err);
//             toast.error("Institutional export failed.");
//         } finally {
//             setIsMasterExporting(false);
//         }
//     };

//     const handleQCTOExport = async (cohort: Cohort) => {
//         if (!cohort.learnerIds || cohort.learnerIds.length === 0) {
//             toast.error('Cannot export an empty cohort.');
//             return;
//         }

//         setExportingCohort(cohort.id);
//         toast.info('Generating QCTO LEISA file...');

//         try {
//             const learners: any[] = [];
//             const chunks = [];
//             for (let i = 0; i < cohort.learnerIds.length; i += 10) {
//                 chunks.push(cohort.learnerIds.slice(i, i + 10));
//             }

//             for (const chunk of chunks) {
//                 const q = query(collection(db, 'learners'), where(documentId(), 'in', chunk));
//                 const snap = await getDocs(q);
//                 snap.forEach(doc => learners.push({ id: doc.id, ...doc.data() }));
//             }

//             const activeCampus = settings?.campuses?.find((c: any) => c.id === cohort.campusId)
//                 || settings?.campuses?.find((c: any) => c.isDefault)
//                 || settings?.campuses?.[0];

//             const mainInstitutionName = settings?.institutionName || 'mLab Southern Africa';
//             const rawSdpCode = activeCampus?.siteAccreditationNumber?.trim() || 'SDP_PENDING';

//             const targetProgId = (cohort as any).programmeId || (cohort as any).qualificationId;
//             const qualObj = programmes.find(p => p.id === targetProgId || (p as any).saqaId === targetProgId);

//             const saqaId = String((qualObj as any)?.saqaId || targetProgId || '000000');
//             const qualNameForHeader = qualObj?.name || 'Qualification Name Missing';

//             const todayQCTO = formatQCTODate(new Date().toISOString());
//             const expectedCompletion = formatQCTODate(cohort.endDate);

//             const headers = [
//                 "SDP Code", "Qualification Id", "National Id", "Learner Alternate ID", "Alternative Id Type",
//                 "Equity Code", "Nationality Code", "Home Language Code", "Gender Code", "Citizen Resident Status Code",
//                 "Socioeconomic Status Code", "Disability Status Code", "Disability Rating", "Immigrant Status",
//                 "Learner Last Name", "Learner First Name", "Learner Middle Name", "Learner Title", "Learner Birth Date",
//                 "Learner Home Address 1", "Learner Home Address 2", "Learner Home Address 3",
//                 "Learner Postal Address 1", "Learner Postal Address 2", "Learner Postal Address 3",
//                 "Learner Home Address Postal Code", "Learner Postal Address Post Code",
//                 "Learner Phone Number", "Learner Cell Phone Number", "Learner Fax Number", "Learner Email Address",
//                 "Province Code", "STATSSA Area Code", "POPI Act Agree", "POPI Act Date",
//                 "Expected Training Completion Date", "Statement of Results Status", "Statement of Results Issue Date",
//                 "Assessment Centre Code", "Learner Readiness for EISA Type Id", "FLC", "FLC Statement of result number", "Date Stamp"
//             ];

//             const dataRows = [headers.map(createTextCell)];

//             learners.forEach(learner => {
//                 const d = learner.demographics || {};
//                 const names = (learner.fullName || '').trim().split(' ');
//                 const lastName = names.length > 1 ? names.pop() : '';
//                 const firstNames = names.join(' ');
//                 const title = d.learnerTitle || (d.genderCode === 'F' ? 'Ms' : 'Mr');

//                 const actualSorStatus = d.statementOfResultsStatus || (d as any).sorStatus || "02";
//                 const actualSorDate = d.statementOfResultsIssueDate || (d as any).sorIssueDate || "";
//                 const actualEisaId = d.learnerReadinessForEISATypeId || (d as any).eisaReadinessId || "1";
//                 const actualFlcStatus = d.flc || (d as any).flcStatus || "06";
//                 const actualFlcResultNumber = d.flcStatementOfResultNumber || (d as any).flcResultNumber || "";

//                 let formattedSorDate = "";
//                 if (actualSorDate) {
//                     const dateParts = actualSorDate.split('-');
//                     if (dateParts.length === 3) {
//                         if (dateParts[0].length === 4 && dateParts[1].length === 2 && dateParts[2].length === 2) {
//                             formattedSorDate = `${dateParts[0]}${dateParts[1]}${dateParts[2]}`;
//                         } else if (dateParts[2].length === 4) {
//                             formattedSorDate = `${dateParts[2]}${dateParts[1]}${dateParts[0]}`;
//                         }
//                     }
//                 }

//                 let formattedPopiDate = todayQCTO;
//                 if (d.popiActDate) {
//                     const popiParts = d.popiActDate.split('-');
//                     if (popiParts.length === 3) {
//                         if (popiParts[0].length === 4) formattedPopiDate = `${popiParts[0]}${popiParts[1]}${popiParts[2]}`;
//                         else if (popiParts[2].length === 4) formattedPopiDate = `${popiParts[2]}${popiParts[1]}${popiParts[0]}`;
//                     }
//                 }

//                 let formattedExpCompletion = expectedCompletion;
//                 if (d.expectedTrainingCompletionDate) {
//                     const expParts = d.expectedTrainingCompletionDate.split('-');
//                     if (expParts.length === 3) {
//                         if (expParts[0].length === 4) formattedExpCompletion = `${expParts[0]}${expParts[1]}${expParts[2]}`;
//                         else if (expParts[2].length === 4) formattedExpCompletion = `${expParts[2]}${expParts[1]}${expParts[0]}`;
//                     }
//                 }

//                 dataRows.push([
//                     rawSdpCode,
//                     saqaId,
//                     learner.idNumber,
//                     d.learnerAlternateId || "",
//                     d.alternativeIdType || "533",
//                     d.equityCode || "",
//                     d.nationalityCode || (d.citizenResidentStatusCode === 'SA' ? 'SA' : 'O'),
//                     d.homeLanguageCode || "",
//                     d.genderCode || "",
//                     d.citizenResidentStatusCode || 'SA',
//                     d.socioeconomicStatusCode || "01",
//                     d.disabilityStatusCode || 'N',
//                     d.disabilityRating || "",
//                     d.immigrantStatus || "03",
//                     lastName,
//                     firstNames,
//                     d.learnerMiddleName || "",
//                     title,
//                     getDOBFromID(learner.idNumber),
//                     d.learnerHomeAddress1 || "",
//                     d.learnerHomeAddress2 || "",
//                     d.learnerHomeAddress3 || "",
//                     d.learnerPostalAddress1 || d.learnerHomeAddress1 || "",
//                     d.learnerPostalAddress2 || d.learnerHomeAddress2 || "",
//                     d.learnerPostalAddress3 || "",
//                     d.learnerHomeAddressPostalCode || "",
//                     d.learnerPostalAddressPostCode || d.learnerHomeAddressPostalCode || "",
//                     d.learnerPhoneNumber || learner.phone || "",
//                     d.learnerPhoneNumber || learner.phone || "",
//                     d.learnerFaxNumber || "",
//                     d.learnerEmailAddress || learner.email || "",
//                     d.provinceCode || "",
//                     d.statsaaAreaCode || (d as any).statssaAreaCode || "",
//                     d.popiActAgree === 'No' ? 'N' : 'Y',
//                     formattedPopiDate,
//                     formattedExpCompletion,
//                     actualSorStatus,
//                     actualSorStatus === "01" ? formattedSorDate : "",
//                     d.assessmentCentreCode || "",
//                     actualEisaId,
//                     actualFlcStatus,
//                     actualFlcResultNumber,
//                     d.dateStamp || todayQCTO
//                 ].map(createTextCell));
//             });

//             const wb = XLSX.utils.book_new();

//             const instructions = [
//                 ["DETAILS: (COMPULSORY INFORMATION)"],
//                 ["Name and Surname of Compiler:", user?.fullName || ''],
//                 ["Email address:", user?.email || ''],
//                 ["Contact Number of Compiler:", (user as any)?.phone || ''],
//                 ["Contact Number of Institution:", settings?.phone || ''],
//                 ["Name of Qualification:", qualNameForHeader],
//                 ["Start Date:", cohort.startDate],
//                 ["Expected Completion Date:", cohort.endDate],
//                 ["Name of SDP:", mainInstitutionName],
//                 ["Address of SDP:", activeCampus?.address || (settings as any)?.institutionAddress || ''],
//                 ["Province:", activeCampus?.province || (settings as any)?.institutionProvince || ''],
//                 [],
//                 ["-------------------------------------------------"],
//                 ["QCTO LEISA Data Load File (Text Encapsulated)"],
//                 ["SDP Code:", rawSdpCode],
//                 ["SAQA Qualification ID:", saqaId],
//                 ["Total Learners:", learners.length],
//                 ["Export Date:", new Date().toLocaleDateString()]
//             ].map(row => row.map(createTextCell));

//             const wsInstructions = XLSX.utils.aoa_to_sheet(instructions);
//             wsInstructions['!cols'] = [{ wch: 35 }, { wch: 65 }];
//             XLSX.utils.book_append_sheet(wb, wsInstructions, "Instructions");

//             const wsData = XLSX.utils.aoa_to_sheet(dataRows);
//             XLSX.utils.book_append_sheet(wb, wsData, "Learner Enrolment and EISA");

//             const safeInstitutionName = mainInstitutionName.replace(/[^a-zA-Z0-9]/g, '_');
//             const fileName = `LEISA${todayQCTO}-${safeInstitutionName}.xlsx`;

//             XLSX.writeFile(wb, fileName);
//             toast.success(`QCTO Compliant file generated: ${fileName}`);
//         } catch (error) {
//             console.error(error);
//             toast.error("Export failed. Ensure institutional settings are configured.");
//         } finally {
//             setExportingCohort(null);
//         }
//     };

//     return (
//         <div className="do-page do-cohorts-page" style={{ padding: 0 }}>

//             {/* ── LAYER 1 · HERO (Scrolls away naturally) ── */}
//             <header className="do-hero">
//                 <div className="do-hero__left">
//                     <div className="do-hero__icon"><Layers size={28} /></div>
//                     <div>
//                         <span className="do-hero__eyebrow">People & Cohorts · Delivery</span>
//                         <h1 className="do-hero__title">Active Classes (Cohorts)</h1>
//                         <p className="do-hero__sub">
//                             Manage training groups, facilitator assignments, and compliant QCTO LEISA reporting.
//                         </p>
//                     </div>
//                 </div>

//                 <div className="do-hero__right">
//                     <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
//                         <button
//                             type="button"
//                             className="do-btn do-btn--hero-ghost"
//                             onClick={handleMasterInstitutionalExport}
//                             disabled={isMasterExporting}
//                         >
//                             {isMasterExporting ? <Loader2 size={14} className="spin" /> : <FileSpreadsheet size={14} />}
//                             Master Export
//                         </button>
//                         <button
//                             type="button"
//                             className="do-btn do-btn--accent"
//                             onClick={onAdd}
//                         >
//                             <Plus size={14} /> Create New Cohort
//                         </button>
//                     </div>
//                     <span className="do-pill is-ok">
//                         <CheckCircle2 size={12} /> {cohortMetrics.total} Active Cohort{cohortMetrics.total !== 1 ? 's' : ''}
//                     </span>
//                 </div>
//             </header>

//             {/* ── LAYER 2 · FLOATING KPI CARDS (Scrolls away naturally) ── */}
//             <section className="do-actions" aria-label="Cohort Overview Metrics">
//                 <CohortOverviewStatCard
//                     index={0}
//                     tone="info"
//                     icon={<Layers size={18} />}
//                     label="Active Classes"
//                     status="In delivery"
//                     value={cohortMetrics.total}
//                     pct={100}
//                     ofText="total cohorts"
//                     hint={`${cohortMetrics.totalLearnerSeats.toLocaleString()} total assigned learner seats`}
//                     onClick={() => updateUrlParam('type', 'all')}
//                 />
//                 <CohortOverviewStatCard
//                     index={1}
//                     tone="ok"
//                     icon={<GraduationCap size={18} />}
//                     label="QCTO Programmes"
//                     status={`${cohortMetrics.qctoPct}% of classes`}
//                     value={cohortMetrics.qctoCount}
//                     pct={cohortMetrics.qctoPct}
//                     ofText={`of ${cohortMetrics.total} cohorts`}
//                     hint="Accredited full qualifications with LEISA export"
//                     onClick={() => updateUrlParam('type', 'qcto')}
//                 />
//                 <CohortOverviewStatCard
//                     index={2}
//                     tone="warn"
//                     icon={<Zap size={18} />}
//                     label="Bootcamp Cohorts"
//                     status={`${cohortMetrics.bootcampPct}% of classes`}
//                     value={cohortMetrics.bootcampCount}
//                     pct={cohortMetrics.bootcampPct}
//                     ofText={`of ${cohortMetrics.total} cohorts`}
//                     hint="Pre-selection & short-course delivery tracks"
//                     onClick={() => updateUrlParam('type', 'bootcamp')}
//                 />
//             </section>

//             {/* ── LAYER 3 · STICKY CONTROL DOCK (Locks cleanly at top: 0) ── */}
//             <div ref={dockRef} className="do-sticky-dock">
//                 <div className="do-toolbar">
//                     <div className="do-toolbar__left" style={{ flex: 1 }}>
//                         <div className="do-field" style={{ flex: 1, minWidth: 260, maxWidth: 420 }}>
//                             <Search size={14} />
//                             <input
//                                 type="text"
//                                 placeholder="Search by cohort name, facilitator, or location…"
//                                 value={localSearch}
//                                 onChange={e => setLocalSearch(e.target.value)}
//                                 style={{ width: '100%' }}
//                             />
//                             {localSearch && (
//                                 <button
//                                     type="button"
//                                     onClick={() => updateUrlParam('q', null)}
//                                     aria-label="Clear search"
//                                     style={{ background: 'none', border: 'none', cursor: 'pointer', display: 'flex', padding: 0 }}
//                                 >
//                                     <X size={13} color="var(--do-muted)" />
//                                 </button>
//                             )}
//                         </div>

//                         <div className="do-field">
//                             <Filter size={13} />
//                             <span>Track:</span>
//                             <select
//                                 value={typeFilter}
//                                 onChange={e => updateUrlParam('type', e.target.value)}
//                             >
//                                 <option value="all">All Tracks ({cohortMetrics.total})</option>
//                                 <option value="qcto">QCTO Programmes ({cohortMetrics.qctoCount})</option>
//                                 <option value="bootcamp">Bootcamps ({cohortMetrics.bootcampCount})</option>
//                             </select>
//                         </div>
//                     </div>

//                     <div className="do-toolbar__right">
//                         {hasActiveFilters && (
//                             <button type="button" className="do-btn do-btn--crit" onClick={handleClearFilters}>
//                                 <X size={13} /> Clear Filters
//                             </button>
//                         )}

//                         <div className="do-field">
//                             <span>Per page:</span>
//                             <select
//                                 value={itemsPerPage}
//                                 onChange={e => updateUrlParam('limit', Number(e.target.value))}
//                                 aria-label="Cohorts per page"
//                             >
//                                 {PAGE_SIZE_OPTIONS.map(opt => (
//                                     <option key={opt} value={opt}>{opt}</option>
//                                 ))}
//                             </select>
//                         </div>

//                         <span className="do-chip">
//                             Showing {rangeStart}–{rangeEnd} of {filteredCohorts.length}
//                         </span>
//                     </div>
//                 </div>
//             </div>

//             {/* ── LAYER 4 · SCROLLING COHORT CARDS GRID ── */}
//             {paginatedCohorts.length > 0 ? (
//                 <div className="do-cohort-grid" style={{ marginTop: '1rem' }}>
//                     {paginatedCohorts.map(cohort => {
//                         const isBootcamp = (cohort as any).type === 'bootcamp' || (cohort as any).isBootcamp === true;
//                         const campusName = settings?.campuses?.find((c: any) => c.id === cohort.campusId)?.name || 'Online / Hybrid';
//                         const seatCount = cohort.learnerIds?.length || 0;

//                         return (
//                             <article
//                                 key={cohort.id}
//                                 className={`do-cohort-card ${isBootcamp ? 'do-t-warn' : 'do-t-ok'}`}
//                             >
//                                 <div className="do-cohort-card__head">
//                                     <div className="do-cohort-card__title-wrap">
//                                         <span className={`do-status ${isBootcamp ? 'do-t-warn' : 'do-t-ok'}`}>
//                                             {isBootcamp ? <><Zap size={10} /> Bootcamp</> : <><GraduationCap size={10} /> QCTO</>}
//                                         </span>
//                                         <h3 className="do-cohort-card__name">{cohort.name}</h3>
//                                     </div>

//                                     <div className="do-cohort-card__icon-actions">
//                                         <button
//                                             type="button"
//                                             className="do-btn do-btn--outline do-btn--xs"
//                                             onClick={() => onEdit(cohort)}
//                                             title="Edit Details"
//                                             aria-label="Edit Details"
//                                         >
//                                             <Edit size={13} />
//                                         </button>
//                                         <button
//                                             type="button"
//                                             className="do-btn do-btn--outline do-btn--xs"
//                                             onClick={() => onArchive(cohort)}
//                                             title="Archive Class"
//                                             aria-label="Archive Class"
//                                         >
//                                             <Archive size={13} />
//                                         </button>
//                                     </div>
//                                 </div>

//                                 <div className="do-cohort-card__dates">
//                                     <Calendar size={13} />
//                                     <span>{cohort.startDate} — {cohort.endDate}</span>
//                                 </div>

//                                 <div className="do-cohort-card__roles">
//                                     <div className="do-cohort-role">
//                                         <span className="do-cohort-role__dot" style={{ background: 'var(--do-ink)' }} />
//                                         <span className="do-cohort-role__label">Facilitator</span>
//                                         <span className="do-cohort-role__val">{getStaffName(cohort.facilitatorId)}</span>
//                                     </div>

//                                     {!isBootcamp ? (
//                                         <>
//                                             <div className="do-cohort-role">
//                                                 <span className="do-cohort-role__dot" style={{ background: '#dc2626' }} />
//                                                 <span className="do-cohort-role__label">Assessor</span>
//                                                 <span className="do-cohort-role__val">{getStaffName(cohort.assessorId)}</span>
//                                             </div>
//                                             <div className="do-cohort-role">
//                                                 <span className="do-cohort-role__dot" style={{ background: 'var(--do-accent-deep)' }} />
//                                                 <span className="do-cohort-role__label">Moderator</span>
//                                                 <span className="do-cohort-role__val">{getStaffName(cohort.moderatorId)}</span>
//                                             </div>
//                                         </>
//                                     ) : (
//                                         <>
//                                             <div className="do-cohort-role">
//                                                 <MapPin size={12} color="#7c3aed" />
//                                                 <span className="do-cohort-role__label">Location</span>
//                                                 <span className="do-cohort-role__val">{campusName}</span>
//                                             </div>
//                                             <div className="do-cohort-role">
//                                                 <Users size={12} color="#d97706" />
//                                                 <span className="do-cohort-role__label">Applicants</span>
//                                                 <span className="do-cohort-role__val">{seatCount} Registered</span>
//                                             </div>
//                                         </>
//                                     )}
//                                 </div>

//                                 <div className="do-cohort-card__foot">
//                                     {!isBootcamp && (
//                                         <button
//                                             type="button"
//                                             className="do-btn do-btn--outline"
//                                             style={{ flex: 1, justifyContent: 'center' }}
//                                             onClick={() => handleQCTOExport(cohort)}
//                                             disabled={exportingCohort === cohort.id}
//                                         >
//                                             {exportingCohort === cohort.id
//                                                 ? <><Loader2 className="spin" size={13} /> Compiling…</>
//                                                 : <><DownloadCloud size={13} /> Export LEISA</>}
//                                         </button>
//                                     )}
//                                     <button
//                                         type="button"
//                                         className="do-btn do-btn--ink"
//                                         style={{ flex: 1, justifyContent: 'center' }}
//                                         onClick={() => navigate(`/cohorts/${cohort.id}`)}
//                                     >
//                                         Manage <ArrowRight size={13} />
//                                     </button>
//                                 </div>
//                             </article>
//                         );
//                     })}
//                 </div>
//             ) : (
//                 <div className="do-panel" style={{ marginTop: '1rem' }}>
//                     <div className="do-empty">
//                         {hasActiveFilters
//                             ? 'No cohorts match your current search or filter criteria.'
//                             : 'No cohorts yet. Create a class to get started with learner tracking.'}
//                     </div>
//                 </div>
//             )}

//             {/* ── PAGINATION BAR ── */}
//             {filteredCohorts.length > 0 && (
//                 <div className="do-panel" style={{ marginTop: '1.25rem' }}>
//                     <div className="do-pagination">
//                         <span>
//                             Showing <strong>{rangeStart}</strong>–<strong>{rangeEnd}</strong> of <strong>{filteredCohorts.length}</strong> cohort{filteredCohorts.length !== 1 ? 's' : ''}
//                         </span>

//                         <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
//                             <div className="do-field" style={{ height: 32 }}>
//                                 <span>Per page:</span>
//                                 <select
//                                     value={itemsPerPage}
//                                     onChange={e => updateUrlParam('limit', Number(e.target.value))}
//                                     aria-label="Select cohorts per page"
//                                 >
//                                     {PAGE_SIZE_OPTIONS.map(opt => (
//                                         <option key={opt} value={opt}>{opt}</option>
//                                     ))}
//                                 </select>
//                             </div>

//                             <button
//                                 type="button"
//                                 className="do-btn do-btn--outline"
//                                 onClick={() => updateUrlParam('page', safePage - 1)}
//                                 disabled={safePage <= 1}
//                             >
//                                 <ChevronLeft size={14} /> Prev
//                             </button>

//                             <span style={{ fontFamily: 'var(--font-heading)', fontSize: '0.78rem', fontWeight: 700, padding: '0 6px', color: 'var(--do-ink)' }}>
//                                 Page {safePage} of {totalPages}
//                             </span>

//                             <button
//                                 type="button"
//                                 className="do-btn do-btn--outline"
//                                 onClick={() => updateUrlParam('page', safePage + 1)}
//                                 disabled={safePage >= totalPages}
//                             >
//                                 Next <ChevronRight size={14} />
//                             </button>
//                         </div>
//                     </div>
//                 </div>
//             )}
//         </div>
//     );
// };